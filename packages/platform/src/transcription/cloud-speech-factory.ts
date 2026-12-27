import {
  CLOUD_TRANSCRIPTION_ENGINES,
  resolveCloudTranscriptionModel,
  type ApiKeyStore,
  type CloudSpeechTimer,
  type CloudTranscriptionKind,
  type SpeechToTextClient,
  type StreamingSpeechProvider,
} from '@vozella/core';
import { verifyTranscriptionProviderKey } from '../api-keys/transcription-provider-keys';
import {
  ELEVENLABS_DICTATION_PAUSE_MS,
  ElevenLabsLiveSpeechProvider,
} from './elevenlabs-live-speech-provider';
import { elevenLabsLiveModel } from './elevenlabs-scribe';
import { ElevenLabsSpeechToTextClient } from './elevenlabs-speech-to-text-client';
import type { LiveKeyCheckRequest } from './live-key-check';
import type { LiveSocketFactory } from './live-socket';

/**
 * How long the key check of a live session that never opened may take. Short, so the reason
 * reaches the user while the recording is young, and under the time the streaming engine gives a
 * session to open.
 */
export const LIVE_KEY_CHECK_TIMEOUT_MS = 8_000;

export interface CloudSpeechToTextDeps {
  readonly keys: Pick<ApiKeyStore, 'get'>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface CloudSpeechToTextChoice {
  readonly kind: CloudTranscriptionKind;
  /**
   * The saved transcription model. It is used only when this engine lists it: one setting holds
   * the model of whichever engine was selected when it was saved, so anything else (null, blank, a
   * model of another provider) is the default of this one.
   */
  readonly model?: string | null;
}

/**
 * The `SpeechToTextClient` of a cloud transcription engine, for audio that is already recorded:
 * the endpoint, name and key of its provider, the chosen model, and its adapter.
 * The key is the one saved for that kind; a missing key fails with `KeyMissing` before any request.
 */
export function createCloudSpeechToTextClient(
  deps: CloudSpeechToTextDeps,
  choice: CloudSpeechToTextChoice,
): SpeechToTextClient {
  const { displayName, baseUrl } = CLOUD_TRANSCRIPTION_ENGINES[choice.kind];
  // One provider today. Another one switches on `choice.kind` here to pick its adapter.
  return new ElevenLabsSpeechToTextClient({
    displayName,
    baseUrl,
    model: resolveCloudTranscriptionModel(choice.kind, choice.model),
    apiKey: () => deps.keys.get(choice.kind),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
  });
}

export interface StreamingSpeechDeps {
  readonly keys: Pick<ApiKeyStore, 'get'>;
  /** The wait between KeepAlives; the app passes its real timer. */
  readonly timer: CloudSpeechTimer;
  /** The HTTP client of the key check. Tests replace it; production uses the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Tests replace it; production uses the runtime's `WebSocket`. */
  readonly socket?: LiveSocketFactory;
}

/**
 * The key check of a live session of `kind` that never opened: the same request Verify sends in
 * Settings for that provider, which says whether it takes the key.
 */
function liveKeyCheck(
  deps: StreamingSpeechDeps,
  kind: CloudTranscriptionKind,
): LiveKeyCheckRequest {
  const provider = CLOUD_TRANSCRIPTION_ENGINES[kind];
  return (key, cancel) =>
    verifyTranscriptionProviderKey(provider, key, deps.fetch, {
      cancel,
      timeoutMs: LIVE_KEY_CHECK_TIMEOUT_MS,
    });
}

export interface StreamingSpeechChoice extends CloudSpeechToTextChoice {
  /**
   * A dictation's session: its words become final at each short pause, since they are typed as
   * they are heard. Left out, the session commits the way a meeting's live pass needs.
   */
  readonly dictation?: boolean;
}

/**
 * The `StreamingSpeechProvider` of a cloud transcription engine, for the live pass.
 */
export function createStreamingSpeechProvider(
  deps: StreamingSpeechDeps,
  choice: StreamingSpeechChoice,
): StreamingSpeechProvider {
  const { kind } = choice;
  const { displayName, baseUrl } = CLOUD_TRANSCRIPTION_ENGINES[kind];
  return new ElevenLabsLiveSpeechProvider({
    displayName,
    baseUrl,
    apiKey: () => deps.keys.get(kind),
    timer: deps.timer,
    checkKey: liveKeyCheck(deps, kind),
    ...(deps.socket ? { socket: deps.socket } : {}),
    // The setting names the batch model; the stream uses its realtime pair.
    model: elevenLabsLiveModel(resolveCloudTranscriptionModel(kind, choice.model)),
    ...(choice.dictation === true ? { pauseCommitMs: ELEVENLABS_DICTATION_PAUSE_MS } : {}),
  });
}
