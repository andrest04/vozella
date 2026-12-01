import {
  AsrBackendStatus,
  CLOUD_TRANSCRIPTION_ENGINES,
  CloudRequestPacer,
  CloudSpeechEngineProvider,
  DICTATION_KEEP_WARM_MS,
  isFatalSpeechFailure,
  LiveTranscriptionService,
  LocalSpeechEngineProvider,
  MEETING_GEOMETRY,
  NemoSpeechRecognizerFactory,
  resolveTranscriptionEngine,
  STREAMING_GEOMETRY,
  StreamingSpeechEngineProvider,
  TranscriptionEngineInstaller,
  TranscriptionService,
  WarmRecognizerPool,
  type ApiKeyStore,
  type AppSettings,
  type AsrEngine,
  type AudioFrameReader,
  type CloudSpeechEngineProviderDeps,
  type CloudSpeechTimer,
  type CloudTranscriptionEngine,
  type CloudTranscriptionKind,
  type CreateRecognizerOptions,
  type DictationMode,
  type EngineModelStore,
  type HardwareProfile,
  type Logger,
  type MicActivityReader,
  type RecognizerSource,
  type RuntimeStore,
  type SettingsStore,
  type SpeechEngineProvider,
  type SpeechToTextClient,
  type StreamingSpeechProvider,
  type WarmTimers,
} from '@vozella/core';
import { SidecarMicActivityReader } from './mic-activity-sidecar';
import { NemotronModelStore, type ModelStoreOptions } from './model-store';
import { NemoSpeechRuntimeManager, type RuntimeManagerOptions } from './runtime-manager';
import { WavFrameReader } from './wav-frame-reader';

/** The cloud engine's clock in the app: the system time and real waits that a cancel cuts short. */
export const systemSpeechTimer: CloudSpeechTimer = {
  nowMs: () => Date.now(),
  wait: (ms, cancel) =>
    new Promise<void>((resolve) => {
      if (cancel.cancelled) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(done, ms);
      const stop = cancel.onCancel(done);
    }),
};

/**
 * Whose live pass a streaming session serves: a recording's, or a dictation's, whose words are
 * typed as they are heard and so must become final at each short pause.
 */
export type LiveTranscriptionUse = 'meeting' | 'dictation';

/** What the cloud transcription engines need from the app. */
export interface CloudTranscriptionOptions {
  /** A cloud engine is ready when the key of its provider is stored. */
  readonly keys: Pick<ApiKeyStore, 'has'>;
  /** The client of a cloud engine, built with the settings read when the pass starts. */
  readonly client: (kind: CloudTranscriptionKind, settings: AppSettings) => SpeechToTextClient;
  /**
   * The streaming provider of a cloud engine whose live text is streamed, built with the settings
   * read when the live pass starts. Asked only for an engine the table marks `streaming`; null, or
   * leaving this out, makes that engine's live text arrive in pieces through `client`.
   */
  readonly streaming?: (
    kind: CloudTranscriptionKind,
    settings: AppSettings,
    use: LiveTranscriptionUse,
  ) => StreamingSpeechProvider | null;
  /**
   * The clock of the uploads: their pacing, backoff and rate limit waits. Tests replace it with
   * one that never sleeps; the app uses {@link systemSpeechTimer}.
   */
  readonly timer?: CloudSpeechTimer;
  /**
   * The wait of a streaming session's open timeout. It must really wait, so it is not `timer`: a
   * clock that resolves every wait at once would give a session up the moment it was asked for.
   * Tests drive it by hand; the app uses {@link systemSpeechTimer}.
   */
  readonly streamingTimer?: CloudSpeechTimer;
}

export interface TranscriptionRuntimeOptions {
  readonly transcriptionModelsDirectory: string;
  readonly nemoSpeechDirectory: string;
  /** The speech engine. In the app it is the proxy to the ASR utility process. */
  readonly engine: AsrEngine;
  readonly hardware: () => Promise<Pick<HardwareProfile, 'gpuName'>>;
  readonly logger: Logger;
  readonly audio?: AudioFrameReader;
  /** When the local user spoke in a recording; defaults to the sidecar next to the WAV. */
  readonly micActivity?: MicActivityReader;
  /** Test seams for the stores. */
  readonly models?: Partial<ModelStoreOptions>;
  readonly runtimes?: Partial<RuntimeManagerOptions>;
  /** Replaces the file based stores (the fake native build). */
  readonly stores?: { readonly models: EngineModelStore; readonly runtimes: RuntimeStore };
  /** Where the transcription engine setting is read. Without it the engine is always local. */
  readonly settings?: Pick<SettingsStore, 'load'>;
  /** The cloud transcription engines. Without it the engine is always local. */
  readonly cloud?: CloudTranscriptionOptions;
  /**
   * The wait of the live pass's stop deadline. Tests replace it; the app waits in real time,
   * whatever clock the uploads use.
   */
  readonly liveStopWait?: CloudSpeechTimer['wait'];
  /** The keep-warm clock of dictation's local engine. Tests replace it; the app uses `setTimeout`. */
  readonly dictationTimers?: WarmTimers;
}

/** Real time for the keep-warm wait; it never keeps the process alive on its own. */
const systemWarmTimers: WarmTimers = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => {
      clearTimeout(timer);
    };
  },
};

/**
 * The recognizer profile of each dictation mode: a clip is transcribed whole, a stream live with
 * the low-latency dictation profile (its words are typed as they are spoken).
 */
const DICTATION_PROFILES: Readonly<Record<DictationMode, CreateRecognizerOptions>> = {
  clip: { enableDiarization: false, geometry: MEETING_GEOMETRY, latency: 'offline' },
  stream: { enableDiarization: false, geometry: STREAMING_GEOMETRY, latency: 'dictation' },
};

/** A live pass on a cloud engine ended early: which engine, and the failure the provider gave. */
export interface LiveTranscriptionFailure {
  readonly engine: CloudTranscriptionKind;
  readonly error: unknown;
}

/** Everything the transcription module builds from paths and an engine. */
export class TranscriptionRuntime {
  private readonly liveFailureListeners = new Set<(failure: LiveTranscriptionFailure) => void>();
  /**
   * One pacer per provider for the life of the app: the provider counts the requests of a key,
   * so the live pass, the pass after Stop and a re-transcription take turns from the same one.
   */
  private readonly pacers = new Map<CloudTranscriptionKind, CloudRequestPacer>();
  readonly status = new AsrBackendStatus();
  readonly models: EngineModelStore;
  readonly runtimes: RuntimeStore;
  readonly installer: TranscriptionEngineInstaller;
  readonly factory: NemoSpeechRecognizerFactory;
  /** The engine on this device. */
  readonly local: SpeechEngineProvider;
  readonly offline: TranscriptionService;
  readonly live: LiveTranscriptionService;
  /**
   * Dictation's own passes, apart from the recording's. Their own instances, not the recording's
   * live pass: that one has a single session, so a dictation would end a running take's live text,
   * and its updates go to the meeting windows. These report no engine status and no live failure,
   * and the local engine they use is kept loaded between dictations by `dictationWarm`.
   */
  readonly dictationLive: LiveTranscriptionService;
  readonly dictationOffline: TranscriptionService;
  private readonly dictationWarm: WarmRecognizerPool;
  private readonly dictationLocal: SpeechEngineProvider;

  constructor(private readonly options: TranscriptionRuntimeOptions) {
    this.models =
      options.stores?.models ??
      new NemotronModelStore({
        directory: options.transcriptionModelsDirectory,
        ...options.models,
      });
    this.runtimes =
      options.stores?.runtimes ??
      new NemoSpeechRuntimeManager({
        root: options.nemoSpeechDirectory,
        ...options.runtimes,
      });
    this.installer = new TranscriptionEngineInstaller({
      models: this.models,
      runtimes: this.runtimes,
      hardware: options.hardware,
    });
    this.factory = new NemoSpeechRecognizerFactory({
      engine: options.engine,
      models: this.models,
      runtimes: this.runtimes,
      hardware: options.hardware,
      status: this.status,
    });
    this.local = new LocalSpeechEngineProvider({
      installer: this.installer,
      factory: this.factory,
    });
    // Each pass asks for its engine when it starts: a changed setting applies to the next pass,
    // never to one that is running.
    const selected: RecognizerSource = {
      create: async (create) => (await this.engine()).create(create),
    };
    this.offline = new TranscriptionService({
      factory: selected,
      audio: options.audio ?? new WavFrameReader(),
      micActivity: options.micActivity ?? new SidecarMicActivityReader(),
    });
    this.live = new LiveTranscriptionService({
      factory: selected,
      status: this.status,
      onError: (error) => {
        options.logger.warn('live transcription error', { error: String(error) });
      },
      // Stop never waits for a cloud engine longer than the deadline.
      stopWait: (ms, cancel) =>
        options.liveStopWait
          ? options.liveStopWait(ms, cancel)
          : systemSpeechTimer.wait(ms, cancel),
    });

    // Dictation: a factory without the status, so the backend the meeting pages show stays the
    // recording's; the local recognizer stays loaded a few minutes after the last dictation,
    // except while the recording's live pass holds its own copy on the GPU.
    this.dictationWarm = new WarmRecognizerPool({
      source: new NemoSpeechRecognizerFactory({
        engine: options.engine,
        models: this.models,
        runtimes: this.runtimes,
        hardware: options.hardware,
      }),
      timers: options.dictationTimers ?? systemWarmTimers,
      keepWarmMs: () => (this.live.isRunning ? 0 : DICTATION_KEEP_WARM_MS),
      onError: (error) => {
        options.logger.warn('dictation engine warm-up failed', { error: String(error) });
      },
    });
    this.dictationLocal = new LocalSpeechEngineProvider({
      installer: this.installer,
      factory: this.dictationWarm,
    });
    const dictationSelected: RecognizerSource = {
      create: async (create) => (await this.dictationEngine()).create(create),
    };
    this.dictationOffline = new TranscriptionService({
      factory: dictationSelected,
      audio: options.audio ?? new WavFrameReader(),
    });
    this.dictationLive = new LiveTranscriptionService({
      factory: dictationSelected,
      latency: 'dictation',
      onError: (error) => {
        options.logger.warn('dictation transcription error', { error: String(error) });
      },
      stopWait: (ms, cancel) =>
        options.liveStopWait
          ? options.liveStopWait(ms, cancel)
          : systemSpeechTimer.wait(ms, cancel),
    });
  }

  /**
   * Starts loading the local engine for a dictation in this mode, so it is ready when the audio
   * is. Nothing happens for a cloud engine or a local one that is not installed.
   */
  async warmDictation(mode: DictationMode): Promise<void> {
    const engine = await this.dictationEngine();
    if (engine.kind !== 'Local' || !(await engine.isReady())) return;
    this.dictationWarm.warm(DICTATION_PROFILES[mode]);
  }

  /** On quit: unloads dictation's idle local recognizer. */
  disposeDictation(): Promise<void> {
    return this.dictationWarm.dispose();
  }

  /**
   * The engine the settings select for a dictation: the same choice as {@link engine}, with the
   * kept-warm local engine and lost audio only logged, never reported to the recording.
   */
  async dictationEngine(): Promise<SpeechEngineProvider> {
    return this.engineFor(
      this.dictationLocal,
      (kind, error, lostMs) => {
        this.options.logger.warn('dictation transcription lost audio', {
          engine: kind,
          lostMs: Math.round(lostMs),
          cause:
            error === null ? 'buffer full' : error instanceof Error ? error.message : 'failure',
        });
      },
      'dictation',
    );
  }

  private pacerOf(kind: CloudTranscriptionKind): CloudRequestPacer {
    let pacer = this.pacers.get(kind);
    if (pacer === undefined) {
      pacer = new CloudRequestPacer();
      this.pacers.set(kind, pacer);
    }
    return pacer;
  }

  /**
   * A live pass on a cloud engine stopped uploading because of a failure waiting cannot fix (the
   * key was refused, the account is out of credit, the model is unknown). The recording itself
   * goes on. A failed piece that only leaves a gap is not reported here. Returns the unsubscribe.
   */
  onLiveFailure(listener: (failure: LiveTranscriptionFailure) => void): () => void {
    this.liveFailureListeners.add(listener);
    return () => {
      this.liveFailureListeners.delete(listener);
    };
  }

  /**
   * The engine the settings select right now: the local one, or a cloud engine with the client
   * for these settings. Readiness, the Record gate and every pass go through it.
   *
   * How the live text of a cloud engine arrives is a column of the engine table, and it picks the
   * provider here: `streaming` is one session per live pass with the recording uploaded for every
   * other pass; `pieces` uploads the live audio a few seconds at a time. Both are ready with the
   * key alone and report lost audio the same way.
   */
  async engine(): Promise<SpeechEngineProvider> {
    const { logger } = this.options;
    return this.engineFor(
      this.local,
      (kind, error, lostMs) => {
        logger.warn('live transcription lost audio', {
          engine: kind,
          lostMs: Math.round(lostMs),
          cause:
            error === null ? 'buffer full' : error instanceof Error ? error.message : 'failure',
        });
        if (!isFatalSpeechFailure(error)) return;
        for (const listener of [...this.liveFailureListeners]) {
          try {
            listener({ engine: kind, error });
          } catch (thrown) {
            // A throwing listener must not reach the engine, which is still holding the take.
            logger.warn('live failure listener threw', { error: String(thrown) });
          }
        }
      },
      'meeting',
    );
  }

  /**
   * The selected engine, with `local` for this device, `onLost` for a cloud engine's gaps and
   * `use` for the streaming session of its live pass.
   */
  private async engineFor(
    local: SpeechEngineProvider,
    onLost: (kind: CloudTranscriptionKind, error: unknown, lostMs: number) => void,
    use: LiveTranscriptionUse,
  ): Promise<SpeechEngineProvider> {
    const { settings, cloud } = this.options;
    if (settings === undefined || cloud === undefined) return local;
    const saved = await settings.load();
    const kind = resolveTranscriptionEngine(saved);
    if (kind === 'Local') return local;
    const uploads: CloudSpeechEngineProviderDeps = {
      kind,
      keys: cloud.keys,
      client: () => cloud.client(kind, saved),
      timer: cloud.timer ?? systemSpeechTimer,
      pacer: this.pacerOf(kind),
      onLost: (error, lostMs) => {
        onLost(kind, error, lostMs);
      },
    };
    // Read through the row's declared type: a value no row uses today is still handled.
    const engine: CloudTranscriptionEngine = CLOUD_TRANSCRIPTION_ENGINES[kind];
    switch (engine.liveText) {
      case 'pieces':
        return new CloudSpeechEngineProvider(uploads);
      case 'streaming':
        return new StreamingSpeechEngineProvider({
          ...uploads,
          streaming: () => cloud.streaming?.(kind, saved, use) ?? null,
          streamingTimer: cloud.streamingTimer ?? systemSpeechTimer,
        });
    }
  }
}
