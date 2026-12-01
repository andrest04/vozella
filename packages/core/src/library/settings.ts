import {
  API_ENGINE_LIST,
  API_PROVIDER_KINDS,
  type ApiProviderKind,
} from '../settings/api-engine-table';
import { resolveMeetingLanguageCode, resolveSummaryLanguageCode } from '../settings/languages';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_EFFORT,
} from '../settings/inference-options';
import { stripBom } from './text-bom';
import { LibraryFileCorruptError } from './errors';

/** JSON names are these names. This module owns the file; others own the meaning. */
export interface AppSettings {
  readonly selectedSummaryModelId: string | null;
  readonly selectedSummaryProvider: string | null;
  readonly selectedClaudeModelId: string | null;
  readonly selectedClaudeEffort: string | null;
  readonly selectedCodexModelId: string | null;
  readonly selectedCodexEffort: string | null;
  readonly transcriptionLanguage: string | null;
  readonly summaryLanguage: string | null;
  readonly selectedMicrophoneDeviceId: string | null;
  readonly recordMicrophoneKind: string | null;
  readonly recordMicrophoneDeviceId: string | null;
  readonly recordOutputKind: string | null;
  readonly recordAppExePath: string | null;
  readonly recordAppName: string | null;
  readonly liveTranscriptionEnabled: boolean;
  readonly speakerDiarizationEnabled: boolean;
  readonly meetingPopupEnabled: boolean;
  readonly uiLanguage: string | null;
  readonly liveCopilotPillEdge: string | null;
  readonly liveCopilotPillAlong: number | null;
  /** Live question detection, `off`, `rules` or `rules+ai`. Null is the default. */
  readonly liveQuestions: string | null;
  /** The model per API key engine, and the compatible endpoint URL. */
  readonly selectedOpenAiModelId: string | null;
  readonly selectedAnthropicModelId: string | null;
  readonly selectedGeminiModelId: string | null;
  readonly selectedOpenAiCompatibleModelId: string | null;
  readonly openAiCompatibleBaseUrl: string | null;
  /** The Groq chat model. Declared last so existing files keep their order. */
  readonly selectedGroqModelId: string | null;
  /**
   * The engine that transcribes. `Local` (also the meaning of null and of any
   * unknown value) or a cloud transcription kind (`Groq`, `OpenAi`). Read it through
   * `resolveTranscriptionEngine`.
   */
  readonly transcriptionEngine: string | null;
  /** The model of the cloud transcription engine; null is the provider's default. */
  readonly cloudTranscriptionModelId: string | null;
  /**
   * The user's own note template, the text sent as the template instructions when
   * the `custom` template is picked. Null or blank means there is no custom template.
   */
  readonly customNoteTemplate: string | null;
  /**
   * Windows starts Vozella at sign in, hidden in the tray, so call detection runs without a manual
   * start. Off by default; the main process mirrors it into the OS login items.
   */
  readonly openAtLogin: boolean;
  /** Type at cursor is offered while recording. On by default; read the others through resolvers. */
  readonly cursorTypingEnabled: boolean;
  /** The Electron accelerator that arms type at cursor; null or blank is the default. */
  readonly cursorTypingShortcut: string | null;
  /** `others` or `all`; null or unknown is `others`. */
  readonly cursorTypingSource: string | null;
  /**
   * Dictation (speak into any app's focused field) is offered. On by default. It replaces type at
   * cursor: a file that turned that off or chose its shortcut carries both over (see `readSettings`).
   */
  readonly dictationEnabled: boolean;
  /** The Electron accelerator that toggles dictation; null or blank is the default. */
  readonly dictationShortcut: string | null;
  /** `mic`, `system` or `app`; null or unknown is `mic`. Read it through `resolveDictationSource`. */
  readonly dictationSource: string | null;
  /** The app whose audio the `app` source captures, like `recordAppExePath`; null is none chosen. */
  readonly dictationAppExePath: string | null;
  readonly dictationAppName: string | null;
  /** The microphone the `mic` source captures; null or blank is the system default device. */
  readonly dictationMicrophoneDeviceId: string | null;
  /** Start and stop sounds while dictating. On by default. */
  readonly dictationSoundsEnabled: boolean;
}

type Kind = 'string' | 'bool-true' | 'bool-false' | 'number';

/**
 * Declaration order is the order in the file, so a new field goes last. The model field of an API
 * key engine is named by its row in `API_ENGINES` and still listed here by hand, because its
 * position is the persisted order (`api-provider-derivation.test.ts` names a missing one).
 */
const FIELDS: readonly (readonly [keyof AppSettings, Kind])[] = [
  ['selectedSummaryModelId', 'string'],
  ['selectedSummaryProvider', 'string'],
  ['selectedClaudeModelId', 'string'],
  ['selectedClaudeEffort', 'string'],
  ['selectedCodexModelId', 'string'],
  ['selectedCodexEffort', 'string'],
  ['transcriptionLanguage', 'string'],
  ['summaryLanguage', 'string'],
  ['selectedMicrophoneDeviceId', 'string'],
  ['recordMicrophoneKind', 'string'],
  ['recordMicrophoneDeviceId', 'string'],
  ['recordOutputKind', 'string'],
  ['recordAppExePath', 'string'],
  ['recordAppName', 'string'],
  ['liveTranscriptionEnabled', 'bool-true'],
  ['speakerDiarizationEnabled', 'bool-false'],
  ['meetingPopupEnabled', 'bool-true'],
  ['uiLanguage', 'string'],
  ['liveCopilotPillEdge', 'string'],
  ['liveCopilotPillAlong', 'number'],
  ['liveQuestions', 'string'],
  ['selectedOpenAiModelId', 'string'],
  ['selectedAnthropicModelId', 'string'],
  ['selectedGeminiModelId', 'string'],
  ['selectedOpenAiCompatibleModelId', 'string'],
  ['openAiCompatibleBaseUrl', 'string'],
  ['selectedGroqModelId', 'string'],
  ['transcriptionEngine', 'string'],
  ['cloudTranscriptionModelId', 'string'],
  ['customNoteTemplate', 'string'],
  ['openAtLogin', 'bool-false'],
  ['cursorTypingEnabled', 'bool-true'],
  ['cursorTypingShortcut', 'string'],
  ['cursorTypingSource', 'string'],
  ['dictationEnabled', 'bool-true'],
  ['dictationShortcut', 'string'],
  ['dictationSource', 'string'],
  ['dictationAppExePath', 'string'],
  ['dictationAppName', 'string'],
  ['dictationMicrophoneDeviceId', 'string'],
  ['dictationSoundsEnabled', 'bool-true'],
];

/**
 * Later additions. They are written only once set, so a file the user never changed them in keeps
 * the property set it had. Every API key engine's model is one.
 */
const OMITTED_WHEN_NULL: ReadonlySet<string> = new Set([
  'liveQuestions',
  ...API_ENGINE_LIST.map((engine) => engine.modelSetting),
  'openAiCompatibleBaseUrl',
  'transcriptionEngine',
  'cloudTranscriptionModelId',
  'customNoteTemplate',
  'cursorTypingShortcut',
  'cursorTypingSource',
  'dictationShortcut',
  'dictationSource',
  'dictationAppExePath',
  'dictationAppName',
  'dictationMicrophoneDeviceId',
]);

/** Later boolean additions, written only while they are on, for the same reason. */
const OMITTED_WHEN_FALSE: ReadonlySet<string> = new Set(['openAtLogin']);

/** Later boolean additions that default to on, written only while they are off. */
const OMITTED_WHEN_TRUE: ReadonlySet<string> = new Set([
  'cursorTypingEnabled',
  'dictationEnabled',
  'dictationSoundsEnabled',
]);

/**
 * Dictation replaced type at cursor. A dictation field missing from the file takes the type at cursor
 * value the user chose (turned off, or a shortcut of their own). The old key is read from the raw
 * document, so the carry-over keeps working once type at cursor leaves `FIELDS`.
 */
const CARRIED_FROM_TYPE_AT_CURSOR: readonly {
  readonly field: keyof AppSettings;
  readonly from: string;
  readonly chosen: (value: unknown) => boolean;
}[] = [
  { field: 'dictationEnabled', from: 'cursorTypingEnabled', chosen: (value) => value === false },
  {
    field: 'dictationShortcut',
    from: 'cursorTypingShortcut',
    chosen: (value) => typeof value === 'string' && value.trim() !== '',
  },
];

const lowerKeys = (raw: RawSettings): Map<string, unknown> =>
  new Map(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));

/** The carried fields whose old value the user chose; a save always writes these. */
const carriedFields = (lowered: ReadonlyMap<string, unknown>): Set<string> =>
  new Set(
    CARRIED_FROM_TYPE_AT_CURSOR.filter(({ from, chosen }) =>
      chosen(lowered.get(from.toLowerCase())),
    ).map(({ field }) => field),
  );

/** The raw document: every key in the file, known or not. */
export type RawSettings = Readonly<Record<string, unknown>>;

function coerce(kind: Kind, value: unknown): unknown {
  switch (kind) {
    case 'string':
      return typeof value === 'string' ? value : null;
    case 'bool-true':
      return typeof value === 'boolean' ? value : true;
    case 'bool-false':
      return typeof value === 'boolean' ? value : false;
    case 'number': {
      // Files written by earlier versions may hold numbers as strings; read those too.
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      return typeof n === 'number' && Number.isFinite(n) ? n : null;
    }
  }
}

/** Typed settings from a raw document. Missing or wrong-typed fields take their defaults. */
export function readSettings(raw: RawSettings): AppSettings {
  const lowered = lowerKeys(raw);
  const out: Record<string, unknown> = {};
  for (const [key, kind] of FIELDS) out[key] = coerce(kind, lowered.get(key.toLowerCase()));
  const carried = carriedFields(lowered);
  for (const { field, from } of CARRIED_FROM_TYPE_AT_CURSOR) {
    if (!lowered.has(field.toLowerCase()) && carried.has(field)) {
      out[field] = lowered.get(from.toLowerCase());
    }
  }
  return out as unknown as AppSettings;
}

export interface ParsedSettings {
  readonly settings: AppSettings;
  readonly raw: RawSettings;
}

/** Parses `settings.json`. Damage raises LibraryFileCorruptError; `null` is the defaults. */
export function parseSettingsJson(text: string): ParsedSettings {
  let value: unknown;
  try {
    value = JSON.parse(stripBom(text));
  } catch (error) {
    throw new LibraryFileCorruptError(
      'settings',
      error instanceof Error ? error.message : 'invalid JSON',
    );
  }
  if (value === null) return { settings: readSettings({}), raw: {} };
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new LibraryFileCorruptError('settings', 'expected a JSON object');
  }
  const raw = value as RawSettings;
  return { settings: readSettings(raw), raw };
}

/**
 * Returns a new raw document with the patched fields replaced. Keys this version does not
 * know are kept, so a newer file survives an older writer.
 */
export function applySettingsPatch(raw: RawSettings, patch: Partial<AppSettings>): RawSettings {
  const known = new Set(FIELDS.map(([key]) => key.toLowerCase()));
  const replaced = new Set(
    Object.keys(patch)
      .filter(
        (key) => known.has(key.toLowerCase()) && patch[key as keyof AppSettings] !== undefined,
      )
      .map((key) => key.toLowerCase()),
  );
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!replaced.has(key.toLowerCase())) next[key] = value;
  }
  for (const [key, value] of Object.entries(patch)) {
    if ((value as unknown) !== undefined && known.has(key.toLowerCase())) next[key] = value;
  }
  return next;
}

/**
 * Writes every known property in order (nulls included, except unset or off later additions), then any
 * unknown keys. Plain UTF-8 JSON: two-space indent, LF, no escaping. The reader also accepts a BOM,
 * CRLF, any key case and numbers written as text, because files written by earlier versions have them.
 */
export function serializeSettings(raw: RawSettings): string {
  const settings = readSettings(raw);
  const known = new Set(FIELDS.map(([key]) => key.toLowerCase()));
  const doc: Record<string, unknown> = { ...settings };
  // A field carried from type at cursor is always written: omitted, the next read would carry the
  // old value over again and undo a change back to the default.
  const carried = carriedFields(lowerKeys(raw));
  const omit = (key: string): void => {
    if (!carried.has(key)) Reflect.deleteProperty(doc, key);
  };
  for (const key of OMITTED_WHEN_NULL) {
    if (doc[key] === null) omit(key);
  }
  for (const key of OMITTED_WHEN_FALSE) {
    if (doc[key] === false) omit(key);
  }
  for (const key of OMITTED_WHEN_TRUE) {
    if (doc[key] === true) omit(key);
  }
  for (const [key, value] of Object.entries(raw)) {
    if (!known.has(key.toLowerCase())) doc[key] = value;
  }
  return JSON.stringify(doc, null, 2);
}

// ---------------------------------------------------------------- resolvers

const blank = (value: string | null): boolean => value === null || value.trim() === '';

/** Local, the CLI engines, the removed Xai, then the API key engines in their table's order. */
export const SUMMARY_PROVIDERS = [
  'Local',
  'ClaudeCode',
  'Codex',
  'Xai',
  ...API_PROVIDER_KINDS,
] as const;
export type SummaryProviderKind = (typeof SUMMARY_PROVIDERS)[number];

/**
 * The summary kinds backed by a CLI engine. Their per-engine facts live in the `CLI_ENGINES` table
 * (settings/cli-providers), which is type-checked against this list. The list sits here, not
 * there, because that table imports the model and effort resolvers from this module.
 */
export const CLI_PROVIDER_KINDS = [
  'ClaudeCode',
  'Codex',
] as const satisfies readonly SummaryProviderKind[];
export type CliProviderKind = (typeof CLI_PROVIDER_KINDS)[number];

export const isCliProvider = (kind: string | null | undefined): kind is CliProviderKind =>
  CLI_PROVIDER_KINDS.some((cli) => cli === kind);

/**
 * The summary kinds backed by an HTTP API with the user's own key (BYOK). Their per-engine facts
 * live in the `API_ENGINES` table (settings/api-engine-table); this list is that table's kinds, in
 * its order.
 */
export { API_PROVIDER_KINDS, type ApiProviderKind };

export const isApiProvider = (kind: string | null | undefined): kind is ApiProviderKind =>
  API_PROVIDER_KINDS.some((api) => api === kind);

/** A remote engine runs off the device: a CLI or an API key engine. */
export const isRemoteProvider = (
  kind: string | null | undefined,
): kind is CliProviderKind | ApiProviderKind => isCliProvider(kind) || isApiProvider(kind);
/**
 * 'Xai' stays a known value so an old settings file still loads and re-saves, but the provider was
 * removed (owner decision 2026-11-03, may return later). It is never mapped to Local.
 */
export const UNAVAILABLE_SUMMARY_PROVIDERS = ['Xai'] as const;
export type AvailableSummaryProviderKind = Exclude<
  SummaryProviderKind,
  (typeof UNAVAILABLE_SUMMARY_PROVIDERS)[number]
>;
export const isProviderAvailable = (
  kind: SummaryProviderKind,
): kind is AvailableSummaryProviderKind =>
  !(UNAVAILABLE_SUMMARY_PROVIDERS as readonly string[]).includes(kind);
export const PILL_EDGES = ['Left', 'Right', 'Top', 'Bottom'] as const;
export type PillEdge = (typeof PILL_EDGES)[number];

/** Case and spaces are ignored; a code the catalog does not know is `auto`. */
export const resolveTranscriptionLanguage = (s: AppSettings): string =>
  resolveMeetingLanguageCode(s.transcriptionLanguage);
/** Case and spaces are ignored; a code the catalog does not know is `es`. */
export const resolveSummaryLanguage = (s: AppSettings): string =>
  resolveSummaryLanguageCode(s.summaryLanguage);
export const resolveClaudeModelId = (s: AppSettings): string =>
  blank(s.selectedClaudeModelId)
    ? DEFAULT_CLAUDE_MODEL
    : (s.selectedClaudeModelId ?? DEFAULT_CLAUDE_MODEL);
export const resolveClaudeEffort = (s: AppSettings): string =>
  blank(s.selectedClaudeEffort) ? DEFAULT_EFFORT : (s.selectedClaudeEffort ?? DEFAULT_EFFORT);
export const resolveCodexModelId = (s: AppSettings): string =>
  blank(s.selectedCodexModelId)
    ? DEFAULT_CODEX_MODEL
    : (s.selectedCodexModelId ?? DEFAULT_CODEX_MODEL);
export const resolveCodexEffort = (s: AppSettings): string =>
  blank(s.selectedCodexEffort) ? DEFAULT_EFFORT : (s.selectedCodexEffort ?? DEFAULT_EFFORT);

/** Case-sensitive name match only; numeric text no longer maps to an undefined value. */
export function resolveSummaryProviderKind(s: AppSettings): SummaryProviderKind {
  return SUMMARY_PROVIDERS.find((kind) => kind === s.selectedSummaryProvider) ?? 'Local';
}

export const LIVE_QUESTIONS_MODES = ['off', 'rules', 'rules+ai'] as const;
export type LiveQuestionsMode = (typeof LIVE_QUESTIONS_MODES)[number];

/**
 * Live question detection. An unset or unknown value is `rules+ai` when a remote engine (a CLI or
 * an API key engine) is the summary engine, so the check costs a few seconds of a tool already in
 * use, and `rules` otherwise, so a local model is never loaded just to check a question.
 */
export function resolveLiveQuestionsMode(
  s: Pick<AppSettings, 'liveQuestions' | 'selectedSummaryProvider'>,
): LiveQuestionsMode {
  const chosen = LIVE_QUESTIONS_MODES.find((mode) => mode === s.liveQuestions);
  if (chosen !== undefined) return chosen;
  return isRemoteProvider(s.selectedSummaryProvider) ? 'rules+ai' : 'rules';
}

/** Ctrl+Alt+Space: rarely bound by other apps, and pressed with one hand. */
export const DEFAULT_CURSOR_TYPING_SHORTCUT = 'CommandOrControl+Alt+Space';

/** The accelerator that arms type at cursor, trimmed; blank is the default. */
export const resolveCursorTypingShortcut = (
  s: Pick<AppSettings, 'cursorTypingShortcut'>,
): string =>
  blank(s.cursorTypingShortcut)
    ? DEFAULT_CURSOR_TYPING_SHORTCUT
    : (s.cursorTypingShortcut ?? DEFAULT_CURSOR_TYPING_SHORTCUT).trim();

export const CURSOR_TYPING_SOURCES = ['others', 'all'] as const;

/** Which lines type at cursor types; an unset or unknown value is only the other participants. */
export const resolveCursorTypingSource = (
  s: Pick<AppSettings, 'cursorTypingSource'>,
): (typeof CURSOR_TYPING_SOURCES)[number] =>
  CURSOR_TYPING_SOURCES.find((source) => source === s.cursorTypingSource) ?? 'others';

/**
 * Ctrl+Shift+Space: one hand, no Vozella shortcut uses it, and no Ctrl+Alt, because Windows reads
 * Ctrl+Alt as AltGr on Spanish and most European layouts, where it types characters such as @ and [.
 * It does shadow Word's non-breaking space while registered; the user can pick another one.
 */
export const DEFAULT_DICTATION_SHORTCUT = 'CommandOrControl+Shift+Space';

/** The accelerator that toggles dictation, trimmed; blank is the default. */
export const resolveDictationShortcut = (s: Pick<AppSettings, 'dictationShortcut'>): string =>
  blank(s.dictationShortcut)
    ? DEFAULT_DICTATION_SHORTCUT
    : (s.dictationShortcut ?? DEFAULT_DICTATION_SHORTCUT).trim();

/** The microphone, all computer audio (system loopback), or one chosen app (process loopback). */
export const DICTATION_SOURCES = ['mic', 'system', 'app'] as const;
export type DictationSource = (typeof DICTATION_SOURCES)[number];

/** What dictation captures; an unset or unknown value is the microphone. */
export const resolveDictationSource = (s: Pick<AppSettings, 'dictationSource'>): DictationSource =>
  DICTATION_SOURCES.find((source) => source === s.dictationSource) ?? 'mic';

/** The chosen microphone's device id; null is the system default device. */
export const resolveDictationMicrophoneDeviceId = (
  s: Pick<AppSettings, 'dictationMicrophoneDeviceId'>,
): string | null =>
  blank(s.dictationMicrophoneDeviceId) ? null : (s.dictationMicrophoneDeviceId?.trim() ?? null);

export interface DictationAppTarget {
  readonly exePath: string;
  readonly name: string;
}

/** The app the `app` source captures, or null when none was chosen. A missing name is the file name. */
export function resolveDictationAppTarget(
  s: Pick<AppSettings, 'dictationAppExePath' | 'dictationAppName'>,
): DictationAppTarget | null {
  const exePath = s.dictationAppExePath?.trim() ?? '';
  if (exePath === '') return null;
  const name = s.dictationAppName?.trim() ?? '';
  return { exePath, name: name === '' ? (exePath.split(/[\\/]/).pop() ?? exePath) : name };
}
