import { describe, expect, it, vi } from 'vitest';
import { CancelSource, type CancelSignal } from '../cancel';
import type { ApiKeyKind } from '../api-keys/api-key-store';
import { ApiProviderError } from '../summaries/api-failure';
import { AsrBackendStatus } from './backend-status';
import { LIVE_STOP_DEADLINE_MS, LiveTranscriptionService } from './live-service';
import { MicActivityTimeline } from './mic-activity';
import { TranscriptionService } from './offline-service';
import { TranscriptionCancelledError } from './ports';
import { NemoSpeechRecognizerFactory } from './recognizer-factory';
import { CloudSpeechEngineProvider, LocalSpeechEngineProvider } from './speech-engine-provider';
import {
  FakeAsrEngine,
  FakeAudioReader,
  FakeModelStore,
  FakeRuntimeStore,
  FakeSpeechTimer,
  ManualSpeechTimer,
  ScriptedSpeechToTextClient,
  ScriptedStreamingSpeechProvider,
  type ScriptedStreamingSpeechSession,
} from './test-kit';

const RATE = 16_000;
const seconds = (count: number): Float32Array => new Float32Array(count * RATE).fill(0.25);

/** Answers for all the audio a session was sent with one word, `word<n>` for session `n`. */
class AnsweringStreamingProvider extends ScriptedStreamingSpeechProvider {
  /** When set, a finished session never answers (a provider that is behind). */
  silent = false;

  override open(
    ...[options, listener]: Parameters<ScriptedStreamingSpeechProvider['open']>
  ): ScriptedStreamingSpeechSession {
    super.open(options, listener);
    const session = this.last;
    session.finish = () => {
      session.finished = true;
      if (this.silent) return;
      this.answer(session);
      listener.closed(null);
    };
    listener.opened();
    return session;
  }

  get last(): ScriptedStreamingSpeechSession {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error('no session was opened');
    return session;
  }

  answer(session = this.last): void {
    const text = `word${String(this.sessions.indexOf(session))}`;
    session.listener.final({
      text,
      words: [{ text, startMs: 100, endMs: 200 }],
      processedMs: (session.sentSamples * 1000) / session.options.sampleRate,
    });
  }
}

function cloud(keys: readonly ApiKeyKind[] = ['ElevenLabs']) {
  const client = new ScriptedSpeechToTextClient();
  const timer = new FakeSpeechTimer();
  const streaming = new AnsweringStreamingProvider();
  const clients = vi.fn(() => client);
  const provider = new CloudSpeechEngineProvider({
    kind: 'ElevenLabs',
    keys: { has: (kind) => Promise.resolve(keys.includes(kind)) },
    client: clients,
    streaming: () => streaming,
    timer,
    streamingTimer: new ManualSpeechTimer(),
  });
  return { client, clients, streaming, provider };
}

function local() {
  const engine = new FakeAsrEngine();
  const models = new FakeModelStore();
  const runtimes = new FakeRuntimeStore();
  const factory = new NemoSpeechRecognizerFactory({
    engine,
    models,
    runtimes,
    hardware: () => Promise.resolve({ gpuName: null }),
  });
  const installer = { isReady: () => models.model && runtimes.ready.has('cpu') };
  return {
    engine,
    models,
    runtimes,
    factory,
    provider: new LocalSpeechEngineProvider({ installer, factory }),
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 80; i += 1) await Promise.resolve();
};

/** Waits for something the services do on their own time. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i += 1) await settle();
  expect(condition()).toBe(true);
}

/**
 * Feeds `totalSeconds` of audio as the capture does: 200 ms frames, one at a time, so the frame
 * queue is emptied between them as it is in a recording.
 */
async function feed(live: LiveTranscriptionService, totalSeconds: number): Promise<void> {
  const frame = new Float32Array(RATE / 5).fill(0.25);
  for (let i = 0; i < totalSeconds * 5; i += 1) {
    live.pushFrame(frame, RATE);
    await settle();
  }
}

describe('speech engine providers', () => {
  it('local: ready follows the installed engine and passes go to the local factory', async () => {
    const { models, runtimes, provider, engine } = local();
    expect(provider.kind).toBe('Local');
    expect(await provider.isReady()).toBe(false);
    models.model = true;
    runtimes.ready.add('cpu');
    expect(await provider.isReady()).toBe(true);
    await provider.create({ latency: 'offline' });
    expect(engine.recognizers).toHaveLength(1);
    expect(engine.recognizers[0]?.settings.latency).toBe('offline');
  });

  it('cloud: ready when the key of that provider is stored, with nothing to install', async () => {
    expect(await cloud(['ElevenLabs']).provider.isReady()).toBe(true);
    expect(await cloud([]).provider.isReady()).toBe(false);
    // Another provider's key is not this provider's key.
    expect(await cloud(['OpenAi']).provider.isReady()).toBe(false);
    expect(cloud().provider.kind).toBe('ElevenLabs');
  });

  it('cloud: speaker labels are off whatever the pass asks for', async () => {
    const { provider } = cloud();
    const created = await provider.create({ enableDiarization: true, latency: 'live' });
    expect(created.diarization).toBe(false);
  });

  it('cloud: builds its client when a pass starts, one per pass', async () => {
    const { provider, clients } = cloud();
    expect(clients).not.toHaveBeenCalled();
    await provider.create({ latency: 'offline' });
    await provider.create({ latency: 'offline' });
    expect(clients).toHaveBeenCalledTimes(2);
  });
});

describe('offline pass over a cloud engine', () => {
  it('transcribes the tail when the file ends and waits for it before finishing', async () => {
    const { client, provider } = cloud();
    const audio = new FakeAudioReader(seconds(25));
    const progress: number[] = [];
    const text = await new TranscriptionService({ factory: provider, audio }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: false,
      onProgress: (percent) => progress.push(percent),
    });
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]?.samples.length).toBe(25 * RATE);
    expect(client.requests[0]?.language).toBe('es-US');
    expect(text).toBe('[00:00.10-00:00.20] piece0');
    expect(progress.at(-1)).toBe(100);
  });

  it('stamps every piece of a long file at its place in the recording', async () => {
    const { client, provider } = cloud();
    const audio = new FakeAudioReader(seconds(130));
    const text = await new TranscriptionService({ factory: provider, audio }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: false,
    });
    expect(client.maxInFlight).toBe(1);
    expect(client.requests.map((request) => request.samples.length / RATE)).toEqual([60, 60, 10]);
    expect(text.split('\n')).toEqual([
      '[00:00.10-00:00.20] piece0',
      '[01:00.10-01:00.20] piece1',
      '[02:00.10-02:00.20] piece2',
    ]);
  });

  it('a failed piece fails the pass with the API failure, and closes the stream', async () => {
    const { client, provider } = cloud();
    client.errors = [new ApiProviderError('ElevenLabs', 'KeyInvalid')];
    const audio = new FakeAudioReader(seconds(5));
    const run = new TranscriptionService({ factory: provider, audio }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: false,
    });
    await expect(run).rejects.toBeInstanceOf(ApiProviderError);
    await expect(run).rejects.toMatchObject({ kind: 'KeyInvalid', displayName: 'ElevenLabs' });
    expect(audio.closed).toBe(1);
  });

  it('cancel aborts the upload in flight', async () => {
    const { client, provider } = cloud();
    client.hold();
    const cancel = new CancelSource();
    const audio = new FakeAudioReader(seconds(130));
    const run = new TranscriptionService({ factory: provider, audio }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: false,
      cancel: cancel.signal,
    });
    run.catch(() => undefined);
    await until(() => client.inFlight === 1);
    cancel.cancel();
    await expect(run).rejects.toBeInstanceOf(TranscriptionCancelledError);
    expect(client.cancels[0]?.cancelled).toBe(true);
    expect(client.requests).toHaveLength(1);
  });

  it('speaker labels stay off: no Speaker or You label even with the switch on', async () => {
    const { provider } = cloud();
    const micActivity = {
      read: vi.fn(() => new MicActivityTimeline([{ startMs: 0, endMs: 60_000 }])),
    };
    const audio = new FakeAudioReader(seconds(5));
    const text = await new TranscriptionService({
      factory: provider,
      audio,
      micActivity,
    }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: true,
    });
    expect(text).toBe('[00:00.10-00:00.20] piece0');
    expect(micActivity.read).not.toHaveBeenCalled();
  });
});

describe('live pass over a cloud engine', () => {
  it('stop waits for the last words, and the draft is complete', async () => {
    const { client, streaming, provider } = cloud();
    const live = new LiveTranscriptionService({ factory: provider });
    const updates: string[] = [];
    live.onTranscriptUpdated((update) => updates.push(update.committedText));
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: true });
    await feed(live, 3);
    expect(updates).toEqual([]);
    const text = await live.stop();
    expect(streaming.sessions).toHaveLength(1);
    expect(client.requests).toHaveLength(0);
    expect(text).toBe('[00:00.10-00:00.20] word0');
    expect(updates.at(-1)).toBe(text);
    expect(live.lastDraftIsComplete).toBe(true);
  });

  it('a new session forgets the result of the one before', async () => {
    const { provider } = cloud();
    const live = new LiveTranscriptionService({ factory: provider });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 2);
    await live.stop();
    expect(live.lastDraftIsComplete).toBe(true);
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    expect(live.lastDraftIsComplete).toBe(false);
    await live.stop();
  });

  it('a Stop with no session forgets the draft of the take before it', async () => {
    const { provider } = cloud();
    const live = new LiveTranscriptionService({ factory: provider });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 2);
    await live.stop();
    expect(live.lastDraftIsComplete).toBe(true);
    // The next take runs with live transcription off: its Stop finds no session.
    expect(await live.stop()).toBe('');
    expect(live.lastDraftIsComplete).toBe(false);
  });

  it('the punctuation of the provider reaches the stamped lines of a long piece', async () => {
    const { client, provider } = cloud();
    client.answer = (_call, request) => ({
      text: 'Buenos días, equipo. Empezamos ya.',
      words: [
        { text: 'buenos', startMs: 0, endMs: 400 },
        { text: 'días', startMs: 500, endMs: 900 },
        { text: 'equipo', startMs: 1_000, endMs: 1_400 },
        // More than 30 s later: the piece cannot be one line, so the lines come from the words.
        { text: 'empezamos', startMs: 40_000, endMs: 40_400 },
        { text: 'ya', startMs: 40_500, endMs: 40_900 },
      ],
      durationMs: (request.samples.length * 1000) / request.sampleRate,
    });
    const audio = new FakeAudioReader(seconds(45));
    const text = await new TranscriptionService({ factory: provider, audio }).transcribe({
      audioPath: 'C:/a.wav',
      language: 'es',
      recordedAtMs: null,
      speakerDiarization: false,
    });
    expect(text.split('\n')).toEqual([
      '[00:00.00-00:01.40] Buenos días, equipo.',
      '[00:40.00-00:40.90] Empezamos ya.',
    ]);
  });

  it('the local engine never vouches for its draft: the pass after Stop still runs', async () => {
    const { models, runtimes, provider, engine } = local();
    models.model = true;
    runtimes.ready.add('cpu');
    engine.script = {
      afterPush: [
        [
          {
            isFinal: true,
            transcript: 'hola',
            audioProcessedSeconds: 1,
            words: [{ startMs: 0, endMs: 1000, speakerTag: 0, text: null }],
          },
        ],
      ],
    };
    const live = new LiveTranscriptionService({ factory: provider });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 1);
    expect(await live.stop()).toBe('[00:00.00-00:01.00] hola');
    expect(live.lastDraftIsComplete).toBe(false);
  });
});

/** The stop deadline as a wait the test ends by hand, as the app's timer ends it after the time. */
function stopDeadline() {
  const state: { requestedMs: number | null; released: boolean; elapse: () => void } = {
    requestedMs: null,
    released: false,
    elapse: () => undefined,
  };
  const wait = (ms: number, cancel: CancelSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      state.requestedMs = ms;
      state.elapse = resolve;
      cancel.onCancel(() => {
        state.released = true;
        resolve();
      });
    });
  return { state, wait };
}

/** Starts Stop and reports the draft once it has one, without waiting for it. */
function stopping(live: LiveTranscriptionService) {
  const state: { draft: string | null } = { draft: null };
  void live.stop().then((draft) => {
    state.draft = draft;
  });
  return state;
}

describe('Stop with a cloud engine that is behind', () => {
  it('waits for the session no longer than the deadline, then closes it', async () => {
    const { streaming, provider } = cloud();
    const status = new AsrBackendStatus();
    const deadline = stopDeadline();
    const errors: unknown[] = [];
    const live = new LiveTranscriptionService({
      factory: provider,
      status,
      stopWait: deadline.wait,
      onError: (error) => errors.push(error),
    });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    streaming.silent = true;
    await feed(live, 40);
    const stop = stopping(live);
    await settle();
    // The provider is behind: Stop is waiting, with the deadline running.
    expect(stop.draft).toBeNull();
    expect(deadline.state.requestedMs).toBe(LIVE_STOP_DEADLINE_MS);
    expect(LIVE_STOP_DEADLINE_MS).toBe(25_000);

    deadline.state.elapse();
    await settle();
    expect(stop.draft).toBe('');
    expect(streaming.last.closed).toBe(true);
    expect(streaming.sessions).toHaveLength(1);
    expect(live.lastDraftIsComplete).toBe(false);
    // Nothing of the take was transcribed, and the status says so.
    expect(status.lastLiveDrops).toEqual({ droppedMs: 40_000, totalMs: 40_000 });
    expect(errors).toHaveLength(1);
  });

  it('a draft whose last words were cut off at the deadline is not complete', async () => {
    const { streaming, provider } = cloud();
    const status = new AsrBackendStatus();
    const deadline = stopDeadline();
    const live = new LiveTranscriptionService({
      factory: provider,
      status,
      stopWait: deadline.wait,
    });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 16);
    streaming.answer();
    await settle();
    streaming.silent = true;
    await feed(live, 20);
    const stop = stopping(live);
    await settle();
    deadline.state.elapse();
    await settle();
    // The draft has text and looks whole, but 20 s of the take never came back: the pass after
    // Stop must run.
    expect(stop.draft).toBe('[00:00.10-00:00.20] word0');
    expect(live.lastDraftIsComplete).toBe(false);
    expect(status.lastLiveDrops).toEqual({ droppedMs: 20_000, totalMs: 36_000 });
  });

  it('a Stop that ends in time is not cut, and releases the deadline', async () => {
    const { streaming, provider } = cloud();
    const deadline = stopDeadline();
    const errors: unknown[] = [];
    const live = new LiveTranscriptionService({
      factory: provider,
      stopWait: deadline.wait,
      onError: (error) => errors.push(error),
    });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 3);
    expect(await live.stop()).toBe('[00:00.10-00:00.20] word0');
    expect(deadline.state.released).toBe(true);
    expect(streaming.sessions).toHaveLength(1);
    expect(live.lastDraftIsComplete).toBe(true);
    // A deadline that elapses after the Stop is over does nothing.
    deadline.state.elapse();
    await settle();
    expect(errors).toEqual([]);
  });

  it('the local engine has nothing to drain: no deadline is started for it', async () => {
    const { models, runtimes, provider } = local();
    models.model = true;
    runtimes.ready.add('cpu');
    const deadline = stopDeadline();
    const live = new LiveTranscriptionService({ factory: provider, stopWait: deadline.wait });
    await live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
    await feed(live, 1);
    await live.stop();
    expect(deadline.state.requestedMs).toBeNull();
  });
});
