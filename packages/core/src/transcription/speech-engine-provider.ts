import type { ApiKeyStore } from '../api-keys/api-key-store';
import {
  LOCAL_TRANSCRIPTION_ENGINE,
  type CloudTranscriptionKind,
  type TranscriptionEngineKind,
} from '../settings/cloud-transcription-engines';
import { CloudSpeechEngine, type CloudSpeechTimer } from './cloud-speech-engine';
import type {
  CreateRecognizerOptions,
  RecognizerSource,
  SessionRecognizer,
} from './recognizer-factory';
import { isLiveProfile } from './asr-types';
import type { SpeechToTextClient } from './speech-to-text';
import type { StreamingSpeechProvider } from './streaming-speech';
import { StreamingSpeechEngine } from './streaming-speech-engine';

/**
 * One way to transcribe: the engine on this device or a cloud provider. The transcription module
 * asks the selected one whether it can run and for the recognizer of a pass, so nothing else
 * branches on which engine is chosen.
 */
export interface SpeechEngineProvider extends RecognizerSource {
  readonly kind: TranscriptionEngineKind;
  /** True when a pass can start now: the engine is installed, or the provider's key is stored. */
  isReady(): Promise<boolean>;
}

export interface LocalSpeechEngineDeps {
  /** The model and a runtime are on disk. */
  readonly installer: { isReady(): boolean };
  readonly factory: RecognizerSource;
}

/** The Nemotron engine on this device. */
export class LocalSpeechEngineProvider implements SpeechEngineProvider {
  readonly kind = LOCAL_TRANSCRIPTION_ENGINE;

  constructor(private readonly deps: LocalSpeechEngineDeps) {}

  isReady(): Promise<boolean> {
    return Promise.resolve(this.deps.installer.isReady());
  }

  create(options?: CreateRecognizerOptions): Promise<SessionRecognizer> {
    return this.deps.factory.create(options);
  }
}

export interface CloudSpeechEngineProviderDeps {
  /** The backoff and rate limit waits of the uploads. */
  readonly timer: CloudSpeechTimer;
  /**
   * The wait of a session's open timeout. Apart from `timer`: this one must really wait (a clock
   * that resolves every wait at once would give a session up at once).
   */
  readonly streamingTimer: CloudSpeechTimer;
  readonly kind: CloudTranscriptionKind;
  readonly keys: Pick<ApiKeyStore, 'has'>;
  /** The upload client of this provider, built when a pass over recorded audio starts. */
  readonly client: () => SpeechToTextClient;
  /** The streaming provider of this kind, built when a live pass starts. */
  readonly streaming: () => StreamingSpeechProvider;
  /**
   * A live pass lost audio: the failure (null for a full buffer, the cancellation for a stream
   * closed before it finished) and how much. For the log.
   */
  readonly onLost?: (error: unknown, lostMs: number) => void;
}

/**
 * A cloud transcription engine. The profile of the pass picks the way the audio travels: a live
 * pass opens one streaming session and hears the words as they are said; an `offline` pass (the
 * pass after Stop, an imported file, a re-transcription) uploads the finished recording through
 * the provider's `SpeechToTextClient`. Ready when its key is stored, with nothing to install.
 * Speaker labels are always off, whatever the pass asks for: the endpoint returns no speakers.
 */
export class CloudSpeechEngineProvider implements SpeechEngineProvider {
  constructor(private readonly deps: CloudSpeechEngineProviderDeps) {}

  get kind(): CloudTranscriptionKind {
    return this.deps.kind;
  }

  isReady(): Promise<boolean> {
    return this.deps.keys.has(this.deps.kind);
  }

  async create(options: CreateRecognizerOptions = {}): Promise<SessionRecognizer> {
    const live = isLiveProfile(options.latency ?? 'live');
    const recognizer = live
      ? await this.streamingEngine().createRecognizer({ latency: 'live' }, options.cancel)
      : await this.uploadEngine().createRecognizer({ latency: 'offline' }, options.cancel);
    return { recognizer, diarization: false };
  }

  private streamingEngine(): StreamingSpeechEngine {
    const { streaming, streamingTimer, onLost } = this.deps;
    return new StreamingSpeechEngine({
      provider: streaming(),
      timer: streamingTimer,
      ...(onLost ? { onLost } : {}),
    });
  }

  private uploadEngine(): CloudSpeechEngine {
    return new CloudSpeechEngine({ client: this.deps.client(), timer: this.deps.timer });
  }
}
