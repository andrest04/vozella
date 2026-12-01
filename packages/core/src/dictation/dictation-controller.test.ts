import { describe, expect, it } from 'vitest';
import type { CancelSignal } from '../cancel';
import type { ForegroundTarget, TextInjectorPort, TypeTextResult } from './text-injector';
import { InMemorySettingsStore } from '../library/in-memory-library';
import type { AppSettings } from '../library/settings';
import {
  DictationCaptureError,
  type DictationCaptureEvents,
  type DictationCaptureSource,
  type DictationClip,
  type DictationStartOptions,
} from './dictation-capture';
import { DICTATION_BACKLOG_MS } from './dictation-backlog';
import {
  DICTATION_HISTORY_LIMIT,
  DictationController,
  type DictationState,
  type DictationTimers,
} from './dictation-controller';
import type {
  DictationClipResult,
  DictationMode,
  DictationStream,
  DictationStreamListener,
} from './dictation-transcriber';

const NOTEPAD: ForegroundTarget = {
  windowHandle: 1001,
  focusHandle: 1002,
  processId: 4242,
  processName: 'notepad.exe',
  isOwnProcess: false,
  menuOpen: false,
  modifiersHeld: false,
  blocked: false,
};

class FakeInjector implements TextInjectorPort {
  readonly typed: string[] = [];
  target: ForegroundTarget | null = NOTEPAD;
  /** Targets returned by the next probes, before `target`. */
  readonly next: (ForegroundTarget | null)[] = [];
  respond: ((text: string) => TypeTextResult) | null = null;

  foregroundTarget(): ForegroundTarget | null {
    return this.next.length > 0 ? (this.next.shift() ?? null) : this.target;
  }
  typeText(text: string): TypeTextResult {
    this.typed.push(text);
    if (this.respond) return this.respond(text);
    return { sent: text.length * 2, expected: text.length * 2 };
  }
  replaceText(backspaces: number, text: string): TypeTextResult {
    const expected = (backspaces + text.length) * 2;
    return { sent: expected, expected };
  }
}

/** A gate the test opens by hand. */
const openable = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

class FakeCapture {
  readonly started: { source: DictationCaptureSource; options: DictationStartOptions }[] = [];
  stopped = 0;
  cancelled = 0;
  startError: Error | null = null;
  startGate: Promise<void> | null = null;
  clip: DictationClip = { pcm: new Uint8Array(32_000), durationMs: 1000, lost: null };
  private readonly subscribers = new Set<DictationCaptureEvents>();

  async start(source: DictationCaptureSource, options: DictationStartOptions = {}): Promise<void> {
    this.started.push({ source, options });
    if (this.startGate) await this.startGate;
    if (this.startError) throw this.startError;
  }
  stop(): Promise<DictationClip | null> {
    this.stopped += 1;
    return Promise.resolve(this.clip);
  }
  cancel(): Promise<void> {
    this.cancelled += 1;
    return Promise.resolve();
  }
  subscribe(events: DictationCaptureEvents): () => void {
    this.subscribers.add(events);
    return () => this.subscribers.delete(events);
  }
  level(value: number): void {
    for (const events of [...this.subscribers]) events.onLevel?.(value);
  }
  frame(pcm: Uint8Array): void {
    for (const events of [...this.subscribers]) events.onFrame?.({ pcm } as never);
  }
  lose(message: string): void {
    this.clip = { ...this.clip, lost: message };
    for (const events of [...this.subscribers]) {
      events.onEnded?.(new DictationCaptureError('source-lost', message));
    }
  }
  get listening(): number {
    return this.subscribers.size;
  }
}

class FakeStream implements DictationStream {
  readonly pushed: Uint8Array[] = [];
  finished = 0;
  cancelled = 0;
  /** Lines the session commits while it stops. */
  atFinish: string[] = [];
  constructor(private readonly onLine: (text: string) => void) {}
  push(pcm: Uint8Array): void {
    this.pushed.push(pcm);
  }
  /** How many pushes came before the first finish. */
  pushedBeforeFinish: number | null = null;
  finish(): Promise<void> {
    this.finished += 1;
    this.pushedBeforeFinish ??= this.pushed.length;
    for (const line of this.atFinish) this.onLine(line);
    return Promise.resolve();
  }
  cancel(): Promise<void> {
    this.cancelled += 1;
    return Promise.resolve();
  }
  line(text: string): void {
    this.onLine(text);
  }
}

class FakeTranscriber {
  ready = true;
  readonly warmed: DictationMode[] = [];
  result: DictationClipResult | Error = { kind: 'text', text: 'hola mundo' };
  gate: Promise<void> | null = null;
  readonly clips: DictationClip[] = [];
  cancel: CancelSignal | null = null;
  streams: FakeStream[] = [];
  streamError: Error | null = null;
  /** The session opens when this resolves: an engine still loading its model. */
  streamGate: Promise<void> | null = null;

  isReady(): Promise<boolean> {
    return Promise.resolve(this.ready);
  }
  warm(mode: DictationMode): void {
    this.warmed.push(mode);
  }
  async transcribeClip(clip: DictationClip, cancel?: CancelSignal): Promise<DictationClipResult> {
    this.clips.push(clip);
    this.cancel = cancel ?? null;
    if (this.gate) await this.gate;
    if (cancel?.cancelled) return { kind: 'empty' };
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
  async startStream(listener: DictationStreamListener): Promise<DictationStream> {
    if (this.streamGate) await this.streamGate;
    if (this.streamError) throw this.streamError;
    const stream = new FakeStream((text) => {
      listener.onLine(text);
    });
    this.streams.push(stream);
    return stream;
  }
  get stream(): FakeStream {
    const stream = this.streams.at(-1);
    if (!stream) throw new Error('no stream');
    return stream;
  }
}

class ManualTimers implements DictationTimers {
  readonly pending: { ms: number; run: () => void }[] = [];
  after(ms: number, run: () => void): () => void {
    const entry = { ms, run };
    this.pending.push(entry);
    return () => {
      const index = this.pending.indexOf(entry);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }
  elapse(): void {
    for (const entry of this.pending.splice(0)) entry.run();
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

async function setup(settings: Partial<AppSettings> = {}) {
  const store = new InMemorySettingsStore();
  await store.update(settings);
  const capture = new FakeCapture();
  const transcriber = new FakeTranscriber();
  const injector = new FakeInjector();
  const timers = new ManualTimers();
  let now = 1_000;
  const dropped: number[] = [];
  const controller = new DictationController({
    capture,
    transcriber,
    injector,
    settings: store,
    timers,
    nowMs: () => (now += 1000),
    onBacklogDropped: (droppedMs) => dropped.push(droppedMs),
  });
  const states: DictationState[] = [];
  controller.onState((state) => states.push(state));
  return { controller, capture, transcriber, injector, timers, states, store, dropped };
}

describe('DictationController: starting', () => {
  it('a first press takes the target, then opens the microphone and warms the engine for a clip', async () => {
    const { controller, capture, transcriber } = await setup({ dictationMicrophoneDeviceId: 'm2' });
    await controller.toggle();
    expect(capture.started).toEqual([
      { source: { kind: 'mic', deviceId: 'm2' }, options: { retainAudio: true } },
    ]);
    expect(transcriber.warmed).toEqual(['clip']);
    expect(controller.state).toEqual({ status: 'listening', source: 'mic', level: 0 });
    expect(controller.isActive).toBe(true);
  });

  it('refuses with a reason when there is nothing safe to type into, and opens nothing', async () => {
    for (const [target, reason] of [
      [null, 'no-target'],
      [{ ...NOTEPAD, isOwnProcess: true, processName: 'Vozella.exe' }, 'own-window'],
      [{ ...NOTEPAD, blocked: true }, 'blocked'],
    ] as const) {
      const { controller, capture, injector } = await setup();
      injector.target = target;
      await controller.toggle();
      expect(controller.state).toMatchObject({ status: 'error', reason });
      expect(capture.started).toHaveLength(0);
      expect(controller.isActive).toBe(false);
    }
  });

  it('refuses the app source when no app is chosen', async () => {
    const { controller, capture } = await setup({ dictationSource: 'app' });
    await controller.toggle();
    expect(controller.state).toEqual({ status: 'error', reason: 'app-not-chosen', appName: null });
    expect(capture.started).toHaveLength(0);
  });

  it('refuses before capturing when the selected engine cannot run', async () => {
    const { controller, capture, transcriber } = await setup();
    transcriber.ready = false;
    await controller.toggle();
    expect(controller.state).toMatchObject({ status: 'error', reason: 'engine-not-ready' });
    expect(capture.started).toHaveLength(0);
  });

  it('a capture that cannot start shows its reason with the app it names', async () => {
    const { controller, capture } = await setup({
      dictationSource: 'app',
      dictationAppExePath: 'C:/Apps/Zoom.exe',
      dictationAppName: 'Zoom',
    });
    capture.startError = new DictationCaptureError('app-not-playing', 'silent', 'Zoom');
    await controller.toggle();
    expect(controller.state).toEqual({
      status: 'error',
      reason: 'app-not-playing',
      appName: 'Zoom',
    });
    expect(controller.isActive).toBe(false);
  });

  it('each level while listening is in the state', async () => {
    const { controller, capture } = await setup();
    await controller.toggle();
    capture.level(0.4);
    expect(controller.state).toEqual({ status: 'listening', source: 'mic', level: 0.4 });
  });

  it('a second press while still starting stops as soon as the capture is open', async () => {
    const { controller, capture, injector } = await setup();
    const gate = openable();
    capture.startGate = gate.promise;
    const starting = controller.toggle();
    await flush();
    const stopping = controller.toggle();
    gate.open();
    await Promise.all([starting, stopping]);
    await flush();
    expect(capture.stopped).toBe(1);
    expect(injector.typed).toEqual(['hola mundo']);
  });
});

describe('DictationController: a microphone dictation', () => {
  it('a second press transcribes the clip and types it once into the same field', async () => {
    const { controller, capture, transcriber, injector, states } = await setup();
    await controller.toggle();
    await controller.toggle();
    expect(transcriber.clips).toEqual([capture.clip]);
    expect(injector.typed).toEqual(['hola mundo']);
    expect(states.map((s) => s.status)).toContain('transcribing');
    expect(controller.state).toEqual({ status: 'typed', appName: 'notepad.exe' });
    expect(controller.isActive).toBe(false);
    expect(controller.history()).toEqual([
      { id: 1, text: 'hola mundo', atMs: 2000, appName: 'notepad.exe', outcome: 'typed' },
    ]);
  });

  it('a press while transcribing is ignored', async () => {
    const { controller, capture, transcriber, injector } = await setup();
    const gate = openable();
    transcriber.gate = gate.promise;
    await controller.toggle();
    const stopping = controller.toggle();
    await flush();
    expect(controller.state).toEqual({ status: 'transcribing' });
    await controller.toggle();
    expect(capture.started).toHaveLength(1);
    gate.open();
    await stopping;
    expect(injector.typed).toEqual(['hola mundo']);
  });

  it('a clip with nothing heard shows so and types nothing', async () => {
    const { controller, transcriber, injector } = await setup();
    transcriber.result = { kind: 'empty' };
    await controller.toggle();
    await controller.toggle();
    expect(controller.state).toEqual({ status: 'error', reason: 'nothing-heard', appName: null });
    expect(injector.typed).toEqual([]);
    expect(controller.history()).toEqual([]);
  });

  it('a transcription that fails shows so', async () => {
    const { controller, transcriber } = await setup();
    transcriber.result = new Error('engine down');
    await controller.toggle();
    await controller.toggle();
    expect(controller.state).toMatchObject({ status: 'error', reason: 'transcription-failed' });
  });

  it('a field that lost focus gets nothing; the text is kept in the history', async () => {
    const { controller, injector } = await setup();
    await controller.toggle();
    injector.target = { ...NOTEPAD, windowHandle: 2001, processName: 'chrome.exe' };
    await controller.toggle();
    expect(injector.typed).toEqual([]);
    expect(controller.state).toEqual({
      status: 'error',
      reason: 'focus-changed',
      appName: 'notepad.exe',
    });
    expect(controller.history()[0]).toMatchObject({ text: 'hola mundo', outcome: 'focus-changed' });
  });

  it('waits for the shortcut keys to be released before typing', async () => {
    const { controller, injector, timers } = await setup();
    await controller.toggle();
    injector.next.push({ ...NOTEPAD, modifiersHeld: true });
    const stopping = controller.toggle();
    await flush();
    expect(injector.typed).toEqual([]);
    expect(timers.pending).toHaveLength(1);
    timers.elapse();
    await stopping;
    expect(injector.typed).toEqual(['hola mundo']);
  });

  it('keys that stay held past the wait keep the text in the history as interrupted', async () => {
    const { controller, injector, timers } = await setup();
    await controller.toggle();
    injector.target = { ...NOTEPAD, modifiersHeld: true };
    const stopping = controller.toggle();
    await flush();
    for (let i = 0; i < 100 && timers.pending.length > 0; i += 1) {
      timers.elapse();
      await flush();
    }
    await stopping;
    expect(injector.typed).toEqual([]);
    expect(controller.state).toMatchObject({ status: 'error', reason: 'interrupted' });
    expect(controller.history()[0]).toMatchObject({ outcome: 'interrupted' });
  });

  it('a cut-off insert is kept in the history as interrupted', async () => {
    const { controller, injector } = await setup();
    injector.respond = (text) => ({ sent: 2, expected: text.length * 2 });
    await controller.toggle();
    await controller.toggle();
    expect(controller.state).toMatchObject({ status: 'error', reason: 'interrupted' });
    expect(controller.history()[0]).toMatchObject({ text: 'hola mundo', outcome: 'interrupted' });
  });

  it('a source lost while listening ends the session like a stop', async () => {
    const { controller, capture, transcriber } = await setup();
    transcriber.result = { kind: 'empty' };
    await controller.toggle();
    capture.lose('device unplugged');
    await flush();
    expect(capture.stopped).toBe(1);
    expect(controller.state).toEqual({ status: 'error', reason: 'source-lost', appName: null });
  });
});

describe('DictationController: cancel', () => {
  it('cancel while listening closes the capture, types nothing and goes idle', async () => {
    const { controller, capture, injector } = await setup();
    await controller.toggle();
    await controller.cancel();
    expect(capture.cancelled).toBe(1);
    expect(capture.listening).toBe(0);
    expect(controller.state).toEqual({ status: 'idle' });
    expect(controller.isActive).toBe(false);
    expect(injector.typed).toEqual([]);
  });

  it('cancel while transcribing discards the text', async () => {
    const { controller, transcriber, injector } = await setup();
    const gate = openable();
    transcriber.gate = gate.promise;
    await controller.toggle();
    const stopping = controller.toggle();
    await flush();
    await controller.cancel();
    expect(transcriber.cancel?.cancelled).toBe(true);
    gate.open();
    await stopping;
    expect(injector.typed).toEqual([]);
    expect(controller.state).toEqual({ status: 'idle' });
  });

  it('cancel with nothing running does nothing', async () => {
    const { controller, states } = await setup();
    await controller.cancel();
    expect(states).toEqual([]);
  });
});

describe('DictationController: a streamed dictation (all computer audio, one app)', () => {
  it('opens the source without keeping its audio and types each finished line with a space', async () => {
    const { controller, capture, transcriber, injector } = await setup({
      dictationSource: 'system',
    });
    await controller.toggle();
    expect(capture.started[0]?.options).toEqual({ retainAudio: false });
    expect(transcriber.warmed).toEqual(['stream']);
    expect(controller.state).toEqual({ status: 'listening', source: 'system', level: 0 });
    const frame = new Uint8Array(640);
    capture.frame(frame);
    expect(transcriber.stream.pushed).toEqual([frame]);
    transcriber.stream.line('uno');
    transcriber.stream.line('dos');
    expect(injector.typed).toEqual(['uno ', 'dos ']);
    transcriber.stream.atFinish = ['tres'];
    await controller.toggle();
    expect(injector.typed).toEqual(['uno ', 'dos ', 'tres ']);
    expect(capture.stopped).toBe(1);
    expect(controller.state).toEqual({ status: 'typed', appName: 'notepad.exe' });
    expect(controller.history()[0]).toMatchObject({ text: 'uno dos tres', outcome: 'typed' });
  });

  it('pauses while the field has lost focus and goes on with the kept lines when it is back', async () => {
    const { controller, transcriber, injector, timers } = await setup({
      dictationSource: 'system',
    });
    await controller.toggle();
    injector.target = { ...NOTEPAD, windowHandle: 2001 };
    transcriber.stream.line('uno');
    transcriber.stream.line('dos');
    expect(injector.typed).toEqual([]);
    injector.target = NOTEPAD;
    timers.elapse();
    expect(injector.typed).toEqual(['uno ', 'dos ']);
    await controller.toggle();
  });

  it('lines still waiting for the field at the stop are kept in the history', async () => {
    const { controller, transcriber, injector } = await setup({ dictationSource: 'system' });
    await controller.toggle();
    transcriber.stream.line('uno');
    injector.target = { ...NOTEPAD, focusHandle: 3003 };
    transcriber.stream.line('dos');
    await controller.toggle();
    expect(injector.typed).toEqual(['uno ']);
    expect(controller.state).toMatchObject({ status: 'error', reason: 'focus-changed' });
    expect(controller.history()[0]).toMatchObject({ text: 'dos', outcome: 'focus-changed' });
  });

  it('a stream with no lines at all shows nothing heard', async () => {
    const { controller } = await setup({ dictationSource: 'system' });
    await controller.toggle();
    await controller.toggle();
    expect(controller.state).toMatchObject({ status: 'error', reason: 'nothing-heard' });
  });

  it('a session that cannot open closes the capture and shows the failure', async () => {
    const { controller, capture, transcriber } = await setup({ dictationSource: 'system' });
    transcriber.streamError = new Error('key refused');
    await controller.toggle();
    expect(capture.cancelled).toBe(1);
    expect(controller.state).toMatchObject({ status: 'error', reason: 'transcription-failed' });
  });

  it('cancel drops the session: nothing more is typed', async () => {
    const { controller, transcriber, injector } = await setup({ dictationSource: 'system' });
    await controller.toggle();
    const stream = transcriber.stream;
    await controller.cancel();
    stream.line('tarde');
    expect(stream.cancelled).toBe(1);
    expect(injector.typed).toEqual([]);
  });
});

describe('DictationController: audio heard while the engine loads', () => {
  /** `ms` of PCM16 16 kHz mono, every byte `fill`. */
  const audio = (ms: number, fill: number): Uint8Array => new Uint8Array(ms * 32).fill(fill);
  const joined = (...parts: Uint8Array[]): Uint8Array => {
    const all = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      all.set(part, offset);
      offset += part.byteLength;
    }
    return all;
  };

  it('feeds the frames heard before the engine was ready first, in order, then the live ones', async () => {
    const { controller, capture, transcriber, dropped } = await setup({
      dictationSource: 'app',
      dictationAppExePath: 'C:/Apps/Zoom.exe',
      dictationAppName: 'Zoom',
    });
    const loaded = openable();
    transcriber.streamGate = loaded.promise;
    const starting = controller.toggle();
    await flush();
    const [a, b, c] = [audio(20, 1), audio(20, 2), audio(20, 3)];
    capture.frame(a);
    capture.frame(b);
    capture.frame(c);
    expect(transcriber.streams).toHaveLength(0);
    loaded.open();
    await starting;
    // One push: the live pass queues a few frames only, a single piece is never cut short.
    expect(transcriber.stream.pushed).toEqual([joined(a, b, c)]);
    const d = audio(20, 4);
    capture.frame(d);
    expect(transcriber.stream.pushed).toEqual([joined(a, b, c), d]);
    expect(dropped).toEqual([]);
  });

  it(`keeps at most ${String(DICTATION_BACKLOG_MS)} ms, drops the oldest past it, and reports the drop once`, async () => {
    const { controller, capture, transcriber, dropped } = await setup({
      dictationSource: 'system',
    });
    const loaded = openable();
    transcriber.streamGate = loaded.promise;
    const starting = controller.toggle();
    await flush();
    const seconds = DICTATION_BACKLOG_MS / 1000 + 2;
    const frames = Array.from({ length: seconds }, (_, i) => audio(1000, i + 1));
    for (const frame of frames) capture.frame(frame);
    loaded.open();
    await starting;
    expect(transcriber.stream.pushed).toEqual([joined(...frames.slice(2))]);
    expect(dropped).toEqual([2000]);
  });

  it('a stop pressed while the engine loads feeds what was heard before the session finishes', async () => {
    const { controller, capture, transcriber } = await setup({ dictationSource: 'system' });
    const loaded = openable();
    transcriber.streamGate = loaded.promise;
    const starting = controller.toggle();
    await flush();
    capture.frame(audio(20, 7));
    const stopping = controller.toggle();
    loaded.open();
    await Promise.all([starting, stopping]);
    await flush();
    expect(transcriber.stream.pushed).toEqual([audio(20, 7)]);
    expect(transcriber.stream.pushedBeforeFinish).toBe(1);
  });

  it('Esc while the engine loads drops what was held: nothing reaches the engine', async () => {
    const { controller, capture, transcriber } = await setup({ dictationSource: 'system' });
    const loaded = openable();
    transcriber.streamGate = loaded.promise;
    const starting = controller.toggle();
    await flush();
    capture.frame(audio(20, 7));
    await controller.cancel();
    loaded.open();
    await starting;
    expect(transcriber.stream.pushed).toEqual([]);
    expect(transcriber.stream.cancelled).toBe(1);
  });

  it('a microphone dictation holds nothing back: its whole clip is transcribed at the stop', async () => {
    const { controller, capture, transcriber, injector } = await setup();
    const opened = openable();
    capture.startGate = opened.promise;
    const starting = controller.toggle();
    await flush();
    capture.frame(audio(20, 7));
    opened.open();
    await starting;
    await controller.toggle();
    expect(transcriber.streams).toHaveLength(0);
    expect(transcriber.clips).toEqual([capture.clip]);
    expect(injector.typed).toEqual(['hola mundo']);
  });
});

describe('DictationController: history', () => {
  it(`keeps the last ${String(DICTATION_HISTORY_LIMIT)} dictations, newest first`, async () => {
    const { controller, transcriber } = await setup();
    const seen: number[] = [];
    controller.onHistory((entries) => seen.push(entries.length));
    for (let i = 1; i <= DICTATION_HISTORY_LIMIT + 2; i += 1) {
      transcriber.result = { kind: 'text', text: `frase ${String(i)}` };
      await controller.toggle();
      await controller.toggle();
    }
    const history = controller.history();
    expect(history).toHaveLength(DICTATION_HISTORY_LIMIT);
    expect(history[0]?.text).toBe(`frase ${String(DICTATION_HISTORY_LIMIT + 2)}`);
    expect(seen.at(-1)).toBe(DICTATION_HISTORY_LIMIT);
  });
});
