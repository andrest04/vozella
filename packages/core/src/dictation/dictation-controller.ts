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
import type { DictationMode, DictationStream, DictationTranscriber } from './dictation-transcriber';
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
/** Keys still held after this long: the text goes to the history instead of turning into shortcuts. */
export const DICTATION_MODIFIER_WAIT_MS = 3000;
/** While a streamed dictation waits for its field to have focus again, it looks this often. */
export const DICTATION_FOCUS_RETRY_MS = 500;

export type DictationTimers = WarmTimers;

export interface DictationControllerDeps {
  readonly capture: Pick<DictationCapture, 'start' | 'stop' | 'cancel' | 'subscribe'>;
  readonly transcriber: Pick<
    DictationTranscriber,
    'isReady' | 'warm' | 'transcribeClip' | 'startStream'
  >;
  readonly injector: TextInjectorPort;
  readonly settings: Pick<SettingsStore, 'load'>;
  readonly timers: DictationTimers;
  readonly nowMs: () => number;
  /** Failures that are shown as a reason, for the log. */
  readonly onError?: (error: unknown) => void;
  /**
   * A streamed dictation heard more than the backlog keeps before its engine was ready, and the
   * oldest audio was dropped. Called once per dictation, for the log.
   */
  readonly onBacklogDropped?: (droppedMs: number) => void;
}

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';

interface Session {
  readonly mode: DictationMode;
  readonly source: DictationCaptureSource;
  readonly target: ForegroundTarget;
  readonly cancel: CancelSource;
  stream: DictationStream | null;
  /** A streamed source's frames until its session is open; null for a clip, which keeps them all. */
  readonly backlog: DictationBacklog | null;
  /** Text waiting to be typed, exactly as it will be typed. */
  readonly queue: string[];
  readonly typed: string[];
  /** Text that was sent and cut off. */
  readonly cutOff: string[];
  held: FieldHoldReason | null;
  retry: (() => void) | null;
  unsubscribe: () => void;
}

const captureReason = (error: unknown): DictationErrorReason =>
  error instanceof DictationCaptureError ? error.code : 'start-failed';

/**
 * Dictation from the first press to the typed text. The first press takes the field in front,
 * then opens the source and warms the engine; the second stops and types. A microphone clip is
 * transcribed at the stop and typed once; a streamed source types each finished line as it comes.
 * Before every insert the same window and control must still have focus: text that cannot be
 * typed is kept in a short history instead.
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

  /** The shortcut: starts when nothing runs, stops while listening, is ignored while it types. */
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

  /** Esc: ends the session and types nothing more. */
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

    const mode: DictationMode = source.kind === 'mic' ? 'clip' : 'stream';
    const session: Session = {
      mode,
      source,
      target,
      cancel: new CancelSource(),
      stream: null,
      backlog: mode === 'stream' ? new DictationBacklog() : null,
      queue: [],
      typed: [],
      cutOff: [],
      held: null,
      retry: null,
      unsubscribe: () => undefined,
    };
    this.session = session;
    this.deps.transcriber.warm(mode);
    session.unsubscribe = this.deps.capture.subscribe({
      onFrame: (frame) => {
        if (this.session !== session) return;
        // Until the engine is ready (a model loading, a socket connecting) the frames wait.
        if (session.stream !== null) session.stream.push(frame.pcm);
        else session.backlog?.add(frame.pcm);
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
      this.deps.capture.start(source, { retainAudio: mode === 'clip' }),
      mode === 'stream'
        ? this.deps.transcriber.startStream({
            onLine: (line) => {
              this.onLine(session, line);
            },
            onInterim: () => undefined,
          })
        : Promise.resolve(null),
    ]);
    if (this.session !== session) {
      // Cancelled while it opened.
      if (streaming.status === 'fulfilled') await streaming.value?.cancel().catch(() => undefined);
      return;
    }
    if (capturing.status === 'rejected' || streaming.status === 'rejected') {
      this.release(session);
      if (streaming.status === 'fulfilled') await streaming.value?.cancel().catch(() => undefined);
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
    if (session.backlog === null || session.stream === null) return;
    const { pcm, droppedMs } = session.backlog.take();
    if (pcm.byteLength > 0) session.stream.push(pcm);
    if (droppedMs > 0) this.deps.onBacklogDropped?.(droppedMs);
  }

  private stopWasRequested(): boolean {
    return this.stopRequested;
  }

  private async stop(session: Session): Promise<void> {
    if (this.session !== session || this.phase !== 'listening') return;
    this.phase = 'stopping';
    this.emit({ status: 'transcribing' });
    const clip = await this.deps.capture.stop().catch((error: unknown) => {
      this.deps.onError?.(error);
      return null;
    });
    const lost = clip?.lost != null;
    if (session.mode === 'clip') {
      if (clip === null) {
        this.finish(session, 'start-failed');
        return;
      }
      let result: Awaited<ReturnType<DictationTranscriber['transcribeClip']>>;
      try {
        result = await this.deps.transcriber.transcribeClip(clip, session.cancel.signal);
      } catch (error) {
        this.deps.onError?.(error);
        this.finish(session, 'transcription-failed');
        return;
      }
      if (this.session !== session) return;
      if (result.kind === 'text') session.queue.push(result.text);
    } else {
      try {
        await session.stream?.finish();
      } catch (error) {
        this.deps.onError?.(error);
      }
      if (this.session !== session) return;
    }
    this.cancelRetry(session);
    await this.typeQueued(session);
    if (this.session !== session) return;
    this.finish(session, lost ? 'source-lost' : 'nothing-heard');
  }

  /** A streamed line: typed now when the field has focus, or kept until it does. */
  private onLine(session: Session, line: string): void {
    if (this.session !== session) return;
    session.queue.push(`${line} `);
    if (this.phase === 'listening') this.drain(session);
  }

  /** Types while listening; a field that is not ready is tried again later, never waited on. */
  private drain(session: Session): void {
    if (session.retry !== null) return;
    const wait = this.typeReady(session);
    if (wait === null) return;
    session.retry = this.deps.timers.after(wait, () => {
      session.retry = null;
      if (this.session === session && this.phase === 'listening') this.drain(session);
    });
  }

  /**
   * At the stop: types what is queued, waiting a little for the shortcut keys to be released.
   * A field without focus is not waited for; its text goes to the history.
   */
  private async typeQueued(session: Session): Promise<void> {
    for (let waited = 0; ; waited += DICTATION_MODIFIER_RETRY_MS) {
      const wait = this.typeReady(session);
      if (wait === null || session.held !== null) return;
      if (waited >= DICTATION_MODIFIER_WAIT_MS) {
        session.cutOff.push(...session.queue.splice(0));
        return;
      }
      await new Promise<void>((resolve) => {
        this.deps.timers.after(DICTATION_MODIFIER_RETRY_MS, resolve);
      });
      if (this.session !== session) return;
    }
  }

  /**
   * Types queued text while the field is ready. Returns null when the queue is empty, or how long
   * to wait before trying again: held keys or an open menu briefly, a field without focus longer.
   */
  private typeReady(session: Session): number | null {
    while (session.queue.length > 0) {
      const wait = this.injectionWait(session);
      if (wait !== null) return wait;
      const text = session.queue.shift() ?? '';
      if (this.type(text)) session.typed.push(text);
      else session.cutOff.push(text);
    }
    return null;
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

  private type(text: string): boolean {
    try {
      const result = this.deps.injector.typeText(text);
      return result.sent >= result.expected;
    } catch (error) {
      this.deps.onError?.(error);
      return false;
    }
  }

  /** Ends the session: typed, or the reason with what was not typed kept in the history. */
  private finish(session: Session, nothing: DictationErrorReason): void {
    if (this.session !== session) return;
    this.release(session);
    this.session = null;
    this.phase = 'idle';
    const appName = session.target.processName;
    const join = (parts: readonly string[]): string => parts.join(' ').replace(/\s+/g, ' ').trim();
    const untyped = join([...session.cutOff, ...session.queue]);
    if (untyped !== '') {
      const outcome: DictationOutcome =
        session.queue.length > 0 && session.held !== null ? session.held : 'interrupted';
      this.remember(untyped, appName, outcome);
      this.emit({ status: 'error', reason: outcome, appName });
      return;
    }
    const typed = join(session.typed);
    if (typed !== '') {
      this.remember(typed, appName, 'typed');
      this.emit({ status: 'typed', appName });
      return;
    }
    this.emit({ status: 'error', reason: nothing, appName: null });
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
