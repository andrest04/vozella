import type { AppSettings } from '../library/settings';

/*
 * This module imports types only, like `api-engine-table`, so `api-keys` can read the table without
 * an import cycle.
 */

/**
 * How a stored key is checked without transcribing anything: a request of `method` to `path` under
 * the provider's endpoint, with no body, that carries the key in `header`, after `authScheme` and
 * a space when there is one (`Authorization: Token <key>`), else bare (`xi-api-key: <key>`). Any
 * 2xx answer means the key is accepted.
 */
export interface TranscriptionKeyCheck {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  /** The header name in lower case, as `fetch` sends it. */
  readonly header: string;
  readonly authScheme: string | null;
}

/** What one row declares. The saved `kind` (also the row's key) never changes. */
interface CloudTranscriptionEngineDeclaration {
  readonly kind: string;
  /** The product name in errors and status lines. */
  readonly displayName: string;
  /** Catalog key of the product name in the UI. */
  readonly nameKey: `Ui_${string}Name`;
  /** The endpoint without a trailing slash. */
  readonly baseUrl: string;
  readonly keyCheck: TranscriptionKeyCheck;
  /** The models the app can ask this provider for. A saved id outside the list is not sent. */
  readonly models: readonly string[];
  /** The readable name of each suggested model, in the same order. */
  readonly modelNames: Readonly<Record<string, string>>;
  readonly defaultModel: string;
  /** The provider's own page where a signed-in user creates an API key. Always https. */
  readonly keyPageUrl: string;
}

/**
 * The providers that transcribe in the cloud, each with the user's own key (BYOK), in the order the
 * app offers them. They are not summary or chat engines, so they are not rows of `API_ENGINES`:
 * nothing that lists the API engines ever shows them. What they share is the `ApiKeyStore`, which
 * keeps one key per kind of either table, never in settings. What a new provider still needs by
 * hand is listed in `api-provider-edit-points.test.tsx` (apps/desktop).
 *
 * Models follow each provider's own docs.
 *
 * ElevenLabs (checked 2026-11-26): elevenlabs.io/docs/api-reference/speech-to-text/convert and
 * .../speech-to-text/v-1-speech-to-text-realtime. The setting names the batch model (`scribe_v2`,
 * `scribe_v3`); the live pass streams with its realtime pair (`scribe_v2_realtime`,
 * `scribe_v3_live`). `scribe_v2` is the default because the docs do not confirm `scribe_v3` as a
 * batch id yet. A file may be up to 15 h or 5 GB, far over the pieces the app uploads, and the docs
 * give no request or audio quota and no minimum billed length.
 *
 * The key goes bare in `xi-api-key` (elevenlabs.io/docs/api-reference/authentication). The key check
 * asks for a single-use token of the realtime transcription
 * (`POST /v1/single-use-token/realtime_scribe`, elevenlabs.io/docs/api-reference/tokens/create): the
 * token is what opens a realtime Scribe session, so a key that can mint one can stream, and minting
 * transcribes nothing (an unused token expires after 15 minutes). The docs do not say which scope of
 * a restricted key the endpoint requires, nor which status a refused key gets: unverified until
 * tried with a real key. `GET /v1/models` was the alternative; nothing says it needs the
 * speech-to-text scope.
 */
export const CLOUD_TRANSCRIPTION_ENGINES = {
  ElevenLabs: {
    kind: 'ElevenLabs',
    displayName: 'ElevenLabs',
    nameKey: 'Ui_ElevenLabsName',
    baseUrl: 'https://api.elevenlabs.io/v1',
    keyCheck: {
      method: 'POST',
      path: '/single-use-token/realtime_scribe',
      header: 'xi-api-key',
      authScheme: null,
    },
    models: ['scribe_v2', 'scribe_v3'],
    modelNames: { scribe_v2: 'Scribe v2', scribe_v3: 'Scribe v3' },
    defaultModel: 'scribe_v2',
    keyPageUrl: 'https://elevenlabs.io/app/settings/api-keys',
  },
} as const satisfies Readonly<Record<string, CloudTranscriptionEngineDeclaration>>;

/** The kinds that can transcribe in the cloud. */
export type CloudTranscriptionKind = keyof typeof CLOUD_TRANSCRIPTION_ENGINES;

export interface CloudTranscriptionEngine extends CloudTranscriptionEngineDeclaration {
  readonly kind: CloudTranscriptionKind;
  readonly nameKey: (typeof CLOUD_TRANSCRIPTION_ENGINES)[CloudTranscriptionKind]['nameKey'];
}

export const CLOUD_TRANSCRIPTION_ENGINE_LIST: readonly CloudTranscriptionEngine[] = Object.values(
  CLOUD_TRANSCRIPTION_ENGINES,
);
export const CLOUD_TRANSCRIPTION_KINDS: readonly CloudTranscriptionKind[] =
  CLOUD_TRANSCRIPTION_ENGINE_LIST.map((engine) => engine.kind);

export const isCloudTranscriptionKind = (
  kind: string | null | undefined,
): kind is CloudTranscriptionKind =>
  kind !== null && kind !== undefined && Object.hasOwn(CLOUD_TRANSCRIPTION_ENGINES, kind);

/**
 * The model an engine is asked for: the saved one, trimmed, when this engine lists it, else the
 * engine's default. One setting holds the model whatever engine is selected, so an id saved while
 * another engine was in use (or one no engine lists) is never sent to this one.
 */
export function resolveCloudTranscriptionModel(
  kind: CloudTranscriptionKind,
  saved: string | null | undefined,
): string {
  const engine: CloudTranscriptionEngineDeclaration = CLOUD_TRANSCRIPTION_ENGINES[kind];
  const model = saved?.trim() ?? '';
  return engine.models.includes(model) ? model : engine.defaultModel;
}

/** The engine on this device (Nemotron): the default, and what a missing or unknown value means. */
export const LOCAL_TRANSCRIPTION_ENGINE = 'Local';

/** What can transcribe: the local engine or a cloud transcription engine. */
export type TranscriptionEngineKind = typeof LOCAL_TRANSCRIPTION_ENGINE | CloudTranscriptionKind;

/** The values of the `transcriptionEngine` setting, in the order the app offers them. */
export const TRANSCRIPTION_ENGINE_KINDS: readonly TranscriptionEngineKind[] = [
  LOCAL_TRANSCRIPTION_ENGINE,
  ...CLOUD_TRANSCRIPTION_KINDS,
];

/**
 * Cloud transcription kinds an earlier version offered (owner decision 2026-11-28: ElevenLabs is
 * the only cloud provider). A settings file that still names one loads as it is and transcribes on
 * this PC: it never moves to another cloud provider on its own. The saved value and the stored key
 * are left alone; the next engine the user picks replaces the value.
 */
export const REMOVED_CLOUD_TRANSCRIPTION_KINDS = ['Groq', 'OpenAi', 'Deepgram'] as const;

const isRemovedCloudTranscriptionKind = (kind: string | null): boolean =>
  (REMOVED_CLOUD_TRANSCRIPTION_KINDS as readonly (string | null)[]).includes(kind);

/** The saved transcription engine: an exact cloud kind still offered, else `Local`. */
export const resolveTranscriptionEngine = (
  settings: Pick<AppSettings, 'transcriptionEngine'>,
): TranscriptionEngineKind =>
  isCloudTranscriptionKind(settings.transcriptionEngine) &&
  !isRemovedCloudTranscriptionKind(settings.transcriptionEngine)
    ? settings.transcriptionEngine
    : LOCAL_TRANSCRIPTION_ENGINE;
