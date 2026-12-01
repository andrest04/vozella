import { CancelSource } from '../cancel';
import {
  fieldHoldReason,
  typingRefusal,
  type FieldHoldReason,
  type ForegroundTarget,
  type TextInjectorPort,
} from './text-injector';
import type { SettingsStore } from '../library/ports';
import {
  DictationCaptureError,
  resolveDictationCaptureSource,
  type DictationCapture,
  type DictationCaptureSource,
} from './dictation-capture';
import { DictationBacklog } from './dictation-backlog';
import type { DictationStream, DictationTranscriber } from './dictation-transcriber';
import { LiveField } from './live-field';
import type { TypingEdit } from './typing-edit';
import type { WarmTimers } from './warm-recognizer';

export type DictationSourceKind = DictationCaptureSource['kind'];

/** Why a dictation typed nothing, or not everything. Plain data: it crosses IPC as is. */
export type DictationErrorReason =
  /** Refused at the first press: nothing safe to type into. */
  | 'no-target'
  | 'own-window'
  | 'blocked'
  /** The `app` source is chosen with no app. */
  | 'app-not-chosen'
  /** The selected engine is not installed, or its key is not stored. */
  | 'engine-not-ready'
  /** The capture could not open, or its source went away. */
  | 'app-not-playing'
  | 'busy'
  | 'start-failed'
  | 'source-lost'
  | 'transcription-failed'
  /** Too short, no speech, or no words heard. */
  | 'nothing-heard'
  /** Text was heard but not typed; it is in the history. */
  | 'focus-changed'
  /** Typing was cut off (held keys, or the field took fewer keys than sent); it is in the history. */
  | 'interrupted';

export type DictationState =
  | { readonly status: 'idle' }
  | { readonly status: 'listening'; readonly source: DictationSourceKind; readonly level: number }
  | { readonly status: 'transcribing' }
  | { readonly status: 'typed'; readonly appName: string | null }
  | {
      readonly status: 'error';
      readonly reason: DictationErrorReason;
      /** The app the reason is about (the target, or the app source), when there is one. */
      readonly appName: string | null;
    };

/** What became of a dictation's text. */
export type DictationOutcome = 'typed' | FieldHoldReason | 'interrupted';

export interface DictationHistoryEntry {
  readonly id: number;
  /** The whole final text of the dictation, whether or not all of it reached the field. */
  readonly text: string;
  readonly atMs: number;
  /** The process of the field it was aimed at, such as `chrome.exe`. */
  readonly appName: string | null;
  readonly outcome: DictationOutcome;
}

/** How many dictations the history keeps, newest first. */
export const DICTATION_HISTORY_LIMIT = 10;
/** While typing waits for the shortcut keys to be released, it looks again this often. */
export const DICTATION_MODIFIER_RETRY_MS = 100;
/** Keys still held this long after the stop: the rest goes to the history, not into shortcuts. */
export const DICTATION_MODIFIER_WAIT_MS = 3000;
/** While a dictation waits for its field to have focus again, it looks this often. */
export const DICTATION_FOCUS_RETRY_MS = 500;

export type DictationTimers = WarmTimers;

export interface DictationControllerDeps {
  readonly capture: Pick<DictationCapture, 'start' | 'stop' | 'cancel' | 'subscribe'>;
  readonly transcriber: Pick<DictationTranscriber, 'isReady' | 'warm' | 'startStream'>;
  readonly injector: TextInjectorPort;
  readonly settings: Pick<SettingsStore, 'load'>;
  readonly timers: DictationTimers;
  readonly nowMs: () => number;
  /** Failures that are shown as a reason, for the log. */
  readonly onError?: (error: unknown) => void;
  /**
   * A dictation heard more than the backlog keeps before its engine was ready, and the oldest
   * audio was dropped. Called once per dictation, for the log.
   */
  readonly onBacklogDropped?: (droppedMs: number) => void;
}

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';

interface Session {
  readonly source: DictationCaptureSource;
  readonly target: ForegroundTarget;
  readonly cancel: CancelSource;
  stream: DictationStream | null;
  /** The source's frames until its session is open. */
  readonly backlog: DictationBacklog;
  /** What the field should show, and what dictation typed into it. */
  readonly field: LiveField;
  /** Every finished utterance, in order: the text the history keeps. */
  readonly heard: string[];
  /**
   * The field took fewer keys than were sent: what it holds is unknown, so nothing more is
   * edited in this dictation.
   */
  broken: boolean;
  held: FieldHoldReason | null;
  retry: (() => void) | null;
  unsubscribe: () => void;
}

const captureReason = (error: unknown): DictationErrorReason =>
  error instanceof DictationCaptureError ? error.code : 'start-failed';

/**
 * Dictation from the first press to the typed text, typed live. The first press takes the field
 * in front, then opens the source and the engine's live session; the stop finishes the session.
 * Words go into the field as they are heard and are corrected in place when the engine revises
 * them: each edit erases only the changed end of the utterance being heard and types the new
 * end. A finished utterance gets a space after it and is never touched again, so no edit reaches
 * text that was in the field before. Edits wait while keys are held (Backspace with Ctrl held
 * would erase a word) and while the field is not the one the dictation started in; they go on
 * only in that same field, with the newest words. Esc stops at once and leaves what is already
 * in the field as it is: erasing it would need many Backspaces into a field that may have moved.
 * The history keeps the whole text of each dictation.
 */
export class DictationController {
  private phase: Phase = 'idle';
  private session: Session | null = null;
  /** Bumped by every start and every cancel, so a start that was cancelled stops where it is. */
  private attempts = 0;
  private stopRequested = false;
  private current: DictationState = { status: 'idle' };
  private entries: DictationHistoryEntry[] = [];
  private nextId = 1;
  private readonly stateListeners = new Set<(state: DictationState) => void>();
  private readonly historyListeners = new Set<
    (entries: readonly DictationHistoryEntry[]) => void
  >();

  constructor(private readonly deps: DictationControllerDeps) {}

  get state(): DictationState {
    return this.current;
  }

  /** From the first press until the session has typed or failed. Esc cancels while it is true. */
  get isActive(): boolean {
    return this.phase !== 'idle';
  }

  history(): readonly DictationHistoryEntry[] {
    return this.entries;
  }

  onState(listener: (state: DictationState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onHistory(listener: (entries: readonly DictationHistoryEntry[]) => void): () => void {
    this.historyListeners.add(listener);
    return () => this.historyListeners.delete(listener);
  }

  /** The shortcut: starts when nothing runs, stops while listening, is ignored while it stops. */
  async toggle(): Promise<void> {
    switch (this.phase) {
      case 'idle':
        await this.start();
        return;
      case 'starting':
        // A quick second press: stop as soon as the source is open.
        this.stopRequested = true;
        return;
      case 'listening':
        if (this.session) await this.stop(this.session);
        return;
      case 'stopping':
        return;
    }
  }

  /** Esc: ends the session at once. What is already in the field stays; nothing more is typed. */
  async cancel(): Promise<void> {
    const session = this.session;
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.attempts += 1;
    this.session = null;
    this.emit({ status: 'idle' });
    if (session === null) return;
    session.cancel.cancel();
    this.release(session);
    await Promise.all([
      this.deps.capture.cancel().catch(() => undefined),
      session.stream?.cancel().catch(() => undefined),
    ]);
  }

  /** On quit or when dictation is turned off. */
  async dispose(): Promise<void> {
    await this.cancel();
  }

  private async start(): Promise<void> {
    this.phase = 'starting';
    this.stopRequested = false;
    const attempt = ++this.attempts;
    const fail = (reason: DictationErrorReason, appName: string | null = null): void => {
      if (this.attempts !== attempt) return;
      this.session = null;
      this.phase = 'idle';
      this.emit({ status: 'error', reason, appName });
    };
    // The field first: whatever the user does next, the text is aimed at what was in front now.
    const target = this.deps.injector.foregroundTarget();
    const refusal = typingRefusal(target);
    if (refusal !== null || target === null) {
      fail(refusal ?? 'no-target', target?.processName ?? null);
      return;
    }
    let source: DictationCaptureSource | null;
    let ready: boolean;
    try {
      [source, ready] = await Promise.all([
        this.deps.settings.load().then(resolveDictationCaptureSource),
        this.deps.transcriber.isReady(),
      ]);
    } catch (error) {
      this.deps.onError?.(error);
      fail('start-failed');
      return;
    }
    if (source === null) {
      fail('app-not-chosen');
      return;
    }
    if (!ready) {
      fail('engine-not-ready');
      return;
    }
    if (this.attempts !== attempt) return;

    const session: Session = {
      source,
      target,
      cancel: new CancelSource(),
      stream: null,
      backlog: new DictationBacklog(),
      field: new LiveField(),
      heard: [],
      broken: false,
      held: null,
      retry: null,
      unsubscribe: () => undefined,
    };
    this.session = session;
    // Every source is heard live, the microphone too: its words are typed while it speaks.
    this.deps.transcriber.warm('stream');
    session.unsubscribe = this.deps.capture.subscribe({
      onFrame: (frame) => {
        if (this.session !== session) return;
        // Until the engine is ready (a model loading, a socket connecting) the frames wait.
        if (session.stream !== null) session.stream.push(frame.pcm);
        else session.backlog.add(frame.pcm);
      },
      onLevel: (level) => {
        if (this.session === session && this.phase === 'listening') {
          this.emit({ status: 'listening', source: source.kind, level });
        }
      },
      onEnded: () => {
        if (this.session === session && this.phase === 'listening') void this.stop(session);
      },
    });
    const [capturing, streaming] = await Promise.allSettled([
      this.deps.capture.start(source, { retainAudio: false }),
      this.deps.transcriber.startStream({
        onLine: (line) => {
          this.onLine(session, line);
        },
        onInterim: (text) => {
          this.onInterim(session, text);
        },
      }),
    ]);
    if (this.session !== session) {
      // Cancelled while it opened.
      if (streaming.status === 'fulfilled') await streaming.value.cancel().catch(() => undefined);
      return;
    }
    if (capturing.status === 'rejected' || streaming.status === 'rejected') {
      this.release(session);
      if (streaming.status === 'fulfilled') await streaming.value.cancel().catch(() => undefined);
      if (capturing.status === 'fulfilled') await this.deps.capture.cancel().catch(() => undefined);
      this.session = null;
      this.phase = 'idle';
      if (capturing.status === 'rejected') {
        this.deps.onError?.(capturing.reason);
        const appName =
          capturing.reason instanceof DictationCaptureError ? capturing.reason.appName : null;
        this.emit({ status: 'error', reason: captureReason(capturing.reason), appName });
      } else {
        this.deps.onError?.(streaming.status === 'rejected' ? streaming.reason : null);
        this.emit({ status: 'error', reason: 'transcription-failed', appName: null });
      }
      return;
    }
    session.stream = streaming.value;
    this.feedBacklog(session);
    this.phase = 'listening';
    this.emit({ status: 'listening', source: source.kind, level: 0 });
    // Read through a method: a second press may have set it while the source opened.
    if (this.stopWasRequested()) await this.stop(session);
  }

  /**
   * What was heard before the session opened goes in first, as one piece: the live pass queues
   * only a few frames, so a burst of small ones would lose all but the last.
   */
  private feedBacklog(session: Session): void {
    if (session.stream === null) return;
    const { pcm, droppedMs } = session.backlog.take();
    if (pcm.byteLength > 0) session.stream.push(pcm);
    if (droppedMs > 0) this.deps.onBacklogDropped?.(droppedMs);
  }

  private stopWasRequested(): boolean {
    return this.stopRequested;
  }

  /** Finishes the session, brings its last words into the field, then ends. */
  private async stop(session: Session): Promise<void> {
    if (this.session !== session || this.phase !== 'listening') return;
    this.phase = 'stopping';
    this.emit({ status: 'transcribing' });
    const clip = await this.deps.capture.stop().catch((error: unknown) => {
      this.deps.onError?.(error);
      return null;
    });
    const lost = clip?.lost != null;
    try {
      // The session commits what it still held as an interim; its lines arrive before this ends.
      await session.stream?.finish();
    } catch (error) {
      this.deps.onError?.(error);
    }
    if (this.session !== session) return;
    this.cancelRetry(session);
    await this.typeRest(session);
    if (this.session !== session) return;
    this.finish(session, lost ? 'source-lost' : 'nothing-heard');
  }

  /** A finished utterance: settled in the field now when it can be, or as soon as it can. */
  private onLine(session: Session, line: string): void {
    if (this.session !== session) return;
    session.heard.push(line);
    session.field.finish(line);
    if (this.phase === 'listening') this.drain(session);
  }

  /** The utterance being heard changed: the field follows when it can. */
  private onInterim(session: Session, text: string): void {
    if (this.session !== session) return;
    session.field.hear(text);
    if (this.phase === 'listening') this.drain(session);
  }

  /**
   * Edits the field while listening. A field that is not ready is tried again later, never
   * waited on; meanwhile new words only change what the next edit aims at, so one edit at a time
   * reaches the field, always towards the newest words.
   */
  private drain(session: Session): void {
    if (session.retry !== null) return;
    const wait = this.typeLive(session);
    if (wait === null) return;
    session.retry = this.deps.timers.after(wait, () => {
      session.retry = null;
      if (this.session === session && this.phase === 'listening') this.drain(session);
    });
  }

  /**
   * At the stop: brings the field to the final text, waiting a little for the shortcut keys to
   * be released. A field without focus is not waited for; the text is in the history.
   */
  private async typeRest(session: Session): Promise<void> {
    for (let waited = 0; ; waited += DICTATION_MODIFIER_RETRY_MS) {
      const wait = this.typeLive(session);
      if (wait === null || session.held !== null) return;
      if (waited >= DICTATION_MODIFIER_WAIT_MS) return;
      await new Promise<void>((resolve) => {
        this.deps.timers.after(DICTATION_MODIFIER_RETRY_MS, resolve);
      });
      if (this.session !== session) return;
    }
  }

  /**
   * Applies the edits the field needs while it is ready. Returns null when it shows everything
   * heard (or can no longer be edited), or how long to wait before trying again: held keys or an
   * open menu briefly, a field without focus longer.
   */
  private typeLive(session: Session): number | null {
    for (;;) {
      if (session.broken) return null;
      const edit = session.field.next();
      if (edit === null) return null;
      const wait = this.injectionWait(session);
      if (wait !== null) return wait;
      if (!this.replace(edit)) {
        session.broken = true;
        return null;
      }
      session.field.applied(edit);
    }
  }

  /**
   * The one check before any key reaches the field in front, typed text and corrections alike:
   * null when it may receive keys now, or how long to wait. A held modifier would turn the keys
   * into shortcuts (Ctrl+Backspace deletes a word). The hold-to-talk hook releases its own chord's
   * modifiers for the app when the chord goes down, so a held shortcut reads as released here.
   */
  private injectionWait(session: Session): number | null {
    const current = this.deps.injector.foregroundTarget();
    const hold = fieldHoldReason(session.target, current);
    if (hold !== null) {
      session.held = hold;
      return DICTATION_FOCUS_RETRY_MS;
    }
    session.held = null;
    if (current?.modifiersHeld === true || current?.menuOpen === true) {
      return DICTATION_MODIFIER_RETRY_MS;
    }
    return null;
  }

  /** One edit in one OS call. False when the field did not take all of it. */
  private replace(edit: TypingEdit): boolean {
    try {
      const result = this.deps.injector.replaceText(edit.backspaces, edit.text);
      return result.sent >= result.expected;
    } catch (error) {
      this.deps.onError?.(error);
      return false;
    }
  }

  /** Ends the session: typed, or the reason; the history keeps the whole text either way. */
  private finish(session: Session, nothing: DictationErrorReason): void {
    if (this.session !== session) return;
    this.release(session);
    this.session = null;
    this.phase = 'idle';
    const appName = session.target.processName;
    const text = session.heard.join(' ').replace(/\s+/g, ' ').trim();
    if (text === '') {
      this.emit({ status: 'error', reason: nothing, appName: null });
      return;
    }
    if (!session.broken && session.field.settled) {
      this.remember(text, appName, 'typed');
      this.emit({ status: 'typed', appName });
      return;
    }
    const outcome: DictationOutcome = session.broken
      ? 'interrupted'
      : (session.held ?? 'interrupted');
    this.remember(text, appName, outcome);
    this.emit({ status: 'error', reason: outcome, appName });
  }

  private remember(text: string, appName: string | null, outcome: DictationOutcome): void {
    const entry: DictationHistoryEntry = {
      id: this.nextId++,
      text,
      atMs: this.deps.nowMs(),
      appName,
      outcome,
    };
    this.entries = [entry, ...this.entries].slice(0, DICTATION_HISTORY_LIMIT);
    for (const listener of [...this.historyListeners]) listener(this.entries);
  }

  private release(session: Session): void {
    this.cancelRetry(session);
    session.unsubscribe();
  }

  private cancelRetry(session: Session): void {
    session.retry?.();
    session.retry = null;
  }

  private emit(state: DictationState): void {
    this.current = state;
    for (const listener of [...this.stateListeners]) listener(state);
  }
}
