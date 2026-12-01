import { z } from 'zod';
import { defineEvent, defineRequest } from './channel';
import { guidSchema } from './ids';

/** Library, settings storage and workspace channels (module: library-storage). */

const empty = z.object({}).strict();
const guid = z.string().min(1);

export const meetingListItemSchema = z.object({
  id: guid,
  title: z.string(),
  /** Round-trip text with offset; the UI formats it in the user's locale. */
  recordedAt: z.string(),
  endedAt: z.string().nullable(),
  /** Null, or an id the project list does not know, is "no project". */
  projectId: z.string().nullable(),
  snippet: z.string(),
  hasSummary: z.boolean(),
  hasTranscript: z.boolean(),
  /** A summary is being generated for this meeting. */
  busy: z.boolean(),
});
export type MeetingListItemDto = z.infer<typeof meetingListItemSchema>;

const jevSchema = z.object({
  meetingType: z.string().nullable(),
  meetingTypeConfidence: z.number().nullable(),
  spokenLanguage: z.string().nullable(),
  urgencyScore: z.number(),
  urgencyConfidence: z.number().nullable(),
  containsDecisions: z.number(),
  containsCommitments: z.number(),
  piiRisk: z.number(),
  summaryFaithful: z.number().nullable(),
  suggestedFolderId: z.string().nullable(),
  folderConfidence: z.number().nullable(),
  actionItems: z
    .array(z.object({ text: z.string(), relation: z.string(), confidence: z.number().nullable() }))
    .readonly(),
  model: z.string(),
  analyzedAt: z.string(),
});

/** How a spoken deadline relates to the meeting day (core `DeadlineKind`). */
export const deadlineKindSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('date'), date: z.iso.date() }),
  z.object({
    type: z.literal('weekday'),
    weekday: z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']),
  }),
  z.object({ type: z.literal('in_days'), days: z.number().int().min(0).max(3650) }),
  z.object({ type: z.literal('next_week') }),
  z.object({ type: z.literal('next_meeting') }),
  z.object({ type: z.literal('unknown') }),
]);

export const actionItemDeadlineSchema = z.object({
  quote: z.string(),
  kind: deadlineKindSchema,
  /** `YYYY-MM-DD` in the meeting's calendar, once resolved or confirmed. */
  date: z.iso.date().optional(),
});

export const actionItemSchema = z.object({
  text: z.string(),
  isDone: z.boolean(),
  owner: z.string().optional(),
  deadline: actionItemDeadlineSchema.optional(),
});
export type ActionItemDto = z.infer<typeof actionItemSchema>;

/** The full meeting, for the session screens. */
export const meetingRecordSchema = z.object({
  id: guid,
  title: z.string(),
  recordedAt: z.string(),
  endedAt: z.string().nullable(),
  audioFilePath: z.string(),
  sourcePath: z.string().nullable(),
  /** Null, or an id the project list does not know, is "no project". */
  projectId: z.string().nullable(),
  summaryProvider: z.string().nullable(),
  calendarEventId: z.string().nullable(),
  calendarId: z.string().nullable(),
  seriesId: z.string().nullable(),
  joinUrl: z.string().nullable(),
  noteTemplateId: z.string().nullable(),
  attendees: z.array(z.string()).readonly(),
  brief: z.string().nullable(),
  transcript: z.string().nullable(),
  summary: z.string().nullable(),
  actionItems: z.array(actionItemSchema).readonly(),
  jevAnalysis: jevSchema.nullable(),
  notes: z.string().nullable(),
  followUp: z.string().nullable(),
  projectPlan: z.string().nullable(),
});
export type MeetingRecordDto = z.infer<typeof meetingRecordSchema>;

export const failureReasonSchema = z.enum([
  'empty-name',
  'name-taken',
  'not-found',
  /** Folder-era reason: core still returns it until the storage lane removes the folder code. */
  'not-empty',
  'busy',
  'corrupt',
  'io-failed',
  'trash-failed',
  /** Projects are not available right now, so a meeting cannot be placed in one. */
  'storage-migrating',
  'storage-error',
  'storage-newer',
]);
export type FailureReasonDto = z.infer<typeof failureReasonSchema>;

const failureShape = {
  ok: z.literal(false),
  reason: failureReasonSchema,
  /** Error text for `io-failed` and `corrupt`; show it after a localized lead-in. */
  message: z.string().optional(),
};

const done = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object(failureShape),
]);
export const libraryLoad = defineRequest('library.load', {
  input: empty,
  output: z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      meetings: z.array(meetingListItemSchema).readonly(),
      /** Files that could not be read as meetings. */
      skipped: z.array(z.object({ path: z.string(), reason: z.string() })).readonly(),
      /** Meeting ids found in two files: the newest wins, the other copy is never touched. */
      shadowed: z
        .array(z.object({ id: guid, keptPath: z.string(), shadowedPath: z.string() }))
        .readonly(),
    }),
    z.object(failureShape),
  ]),
});

export const libraryGetMeeting = defineRequest('library.getMeeting', {
  input: z.object({ id: guid }),
  output: z.object({ record: meetingRecordSchema.nullable() }),
});

export const libraryMoveMeeting = defineRequest('library.moveMeeting', {
  input: z.object({ meetingId: guid, projectId: guidSchema.nullable() }),
  output: done,
});

export const meetingDeleteModeSchema = z.enum(['trash', 'permanent']);
export type MeetingDeleteModeDto = z.infer<typeof meetingDeleteModeSchema>;

export const libraryDeleteMeeting = defineRequest('library.deleteMeeting', {
  /** The mode defaults to `trash`, which keeps the files recoverable. */
  input: z.object({ meetingId: guid, mode: meetingDeleteModeSchema.optional() }),
  output: done,
});

const bulkMeetingIds = z.array(guid).min(1).max(10_000).readonly();
const meetingOutcome = z.discriminatedUnion('ok', [
  z.object({ meetingId: guid, ok: z.literal(true) }),
  z.object({ meetingId: guid, ...failureShape }),
]);
const bulkResult = z.object({ results: z.array(meetingOutcome).readonly() });

/** One result per meeting; a meeting that cannot move does not stop the others. */
export const libraryMoveMeetings = defineRequest('library.moveMeetings', {
  input: z.object({ meetingIds: bulkMeetingIds, projectId: guidSchema.nullable() }),
  output: bulkResult,
});

/** One result per meeting; a meeting that cannot go does not stop the others. */
export const libraryDeleteMeetings = defineRequest('library.deleteMeetings', {
  input: z.object({ meetingIds: bulkMeetingIds, mode: meetingDeleteModeSchema }),
  output: bulkResult,
});

/** Which meetings a search covers: all, those with no project, or one project's. */
export const libraryViewSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('project'), id: guidSchema }),
]);
export type LibraryViewDto = z.infer<typeof libraryViewSchema>;

export const searchHitSchema = z.object({
  meetingId: guid,
  field: z.enum(['title', 'summary', 'notes', 'transcript']),
  /** Null for a title hit and past the newest hits: show the list's own snippet then. */
  snippet: z.string().nullable(),
});
export type SearchHitDto = z.infer<typeof searchHitSchema>;

/** Full text across a view. A newer request abandons this one, which then reports `stale`. */
export const librarySearch = defineRequest('library.search', {
  input: z.object({
    query: z.string().max(500),
    scope: libraryViewSchema,
    requestId: z.number().int().nonnegative(),
  }),
  output: z.object({
    requestId: z.number(),
    stale: z.boolean(),
    hits: z.array(searchHitSchema).readonly(),
  }),
});

export const libraryIsMeetingBusy = defineRequest('library.isMeetingBusy', {
  input: z.object({ meetingId: guid }),
  output: z.object({ busy: z.boolean() }),
});

export const locationSchema = z.object({
  libraryRoot: z.string(),
  appDataRoot: z.string(),
  source: z.enum(['env', 'default', 'dev-fallback', 'chosen']),
  version: z.string(),
  startupError: z.string().nullable(),
});
export type LocationDto = z.infer<typeof locationSchema>;

export const libraryGetLocation = defineRequest('library.getLocation', {
  input: empty,
  output: locationSchema,
});

export const libraryOpenFolder = defineRequest('library.openFolder', {
  input: empty,
  output: z.object({ opened: z.boolean(), error: z.string().nullable() }),
});

const setLocationResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('changed'), location: locationSchema }),
  z.object({ status: z.literal('cancelled') }),
  z.object({
    status: z.literal('refused'),
    reason: z.enum(['not-absolute', 'forbidden', 'unusable']),
    message: z.string(),
  }),
]);

/** Opens the folder picker and applies the choice. */
export const libraryChooseLocation = defineRequest('library.chooseLocation', {
  input: empty,
  output: setLocationResult,
});

/** Sets the Library root to a path, or back to the default with `null`. */
export const librarySetLocation = defineRequest('library.setLocation', {
  input: z.object({ path: z.string().nullable() }),
  output: setLocationResult,
});

export const libraryChanged = defineEvent('library.changed', {
  payload: z.object({ reason: z.enum(['meeting', 'project', 'location']) }),
});

// ---------------------------------------------------------------- settings

export const appSettingsSchema = z.object({
  selectedSummaryModelId: z.string().nullable(),
  selectedSummaryProvider: z.string().nullable(),
  selectedClaudeModelId: z.string().nullable(),
  selectedClaudeEffort: z.string().nullable(),
  selectedCodexModelId: z.string().nullable(),
  selectedCodexEffort: z.string().nullable(),
  transcriptionLanguage: z.string().nullable(),
  summaryLanguage: z.string().nullable(),
  selectedMicrophoneDeviceId: z.string().nullable(),
  recordMicrophoneKind: z.string().nullable(),
  recordMicrophoneDeviceId: z.string().nullable(),
  recordOutputKind: z.string().nullable(),
  recordAppExePath: z.string().nullable(),
  recordAppName: z.string().nullable(),
  liveTranscriptionEnabled: z.boolean(),
  speakerDiarizationEnabled: z.boolean(),
  meetingPopupEnabled: z.boolean(),
  uiLanguage: z.string().nullable(),
  liveCopilotPillEdge: z.string().nullable(),
  liveCopilotPillAlong: z.number().nullable(),
  /** `off`, `rules` or `rules+ai`; null takes the default for the summary engine. */
  liveQuestions: z.string().nullable(),
  /** The model per API key engine (BYOK); null takes the engine's default. */
  selectedOpenAiModelId: z.string().nullable(),
  selectedAnthropicModelId: z.string().nullable(),
  selectedGeminiModelId: z.string().nullable(),
  selectedOpenAiCompatibleModelId: z.string().nullable(),
  /** The endpoint of the OpenAI-compatible engine. Keys are never part of the settings. */
  openAiCompatibleBaseUrl: z.string().nullable(),
  /** The Groq chat model (BYOK); null takes the engine's default. */
  selectedGroqModelId: z.string().nullable(),
  /** The engine that transcribes: `Local` (also null or unknown) or a cloud kind (`Groq`, `OpenAi`). */
  transcriptionEngine: z.string().nullable(),
  /** The model of the cloud transcription engine; null takes the provider's default. */
  cloudTranscriptionModelId: z.string().nullable(),
  /** The user's own note template text; null or blank means none. */
  customNoteTemplate: z.string().nullable(),
  /** Windows starts Vozella at sign in, hidden in the tray. Off by default. */
  openAtLogin: z.boolean(),
  /** Type at cursor is offered while recording. On by default. */
  cursorTypingEnabled: z.boolean(),
  /** The Electron accelerator that arms it; null or blank is `CommandOrControl+Alt+Space`. */
  cursorTypingShortcut: z.string().nullable(),
  /** `others` or `all`; null or unknown is `others`. */
  cursorTypingSource: z.string().nullable(),
  /** Dictation into any app's focused field is offered. On by default. */
  dictationEnabled: z.boolean(),
  /** The Electron accelerator that toggles dictation; null or blank is `CommandOrControl+Shift+Space`. */
  dictationShortcut: z.string().nullable(),
  /** `mic`, `system` or `app`; null or unknown is `mic`. */
  dictationSource: z.string().nullable(),
  /** The app the `app` source captures; null is none chosen. */
  dictationAppExePath: z.string().nullable(),
  dictationAppName: z.string().nullable(),
  /** The microphone the `mic` source captures; null is the system default device. */
  dictationMicrophoneDeviceId: z.string().nullable(),
  /** Start and stop sounds while dictating. On by default. */
  dictationSoundsEnabled: z.boolean(),
});
export type AppSettingsDto = z.infer<typeof appSettingsSchema>;

export const settingsGet = defineRequest('settings.get', {
  input: empty,
  output: appSettingsSchema,
});

/** Changes only the fields named in the patch; other fields and unknown keys are untouched. */
export const settingsUpdate = defineRequest('settings.update', {
  input: z.object({ patch: appSettingsSchema.partial().strict() }),
  output: appSettingsSchema,
});

// --------------------------------------------------------------- workspace

export const shellTagSchema = z.enum(['Recording', 'Projects', 'History', 'Settings', 'Session']);
export const sessionTabSchema = z.enum(['Transcript', 'Summary']);

export const workspaceStateSchema = z.object({
  selectedMeetingId: z.string().nullable(),
  lastProcessedMeetingId: z.string().nullable(),
  sessionTab: sessionTabSchema,
  currentShellTag: shellTagSchema,
  /** The project whose page is open; null on every other route. */
  selectedProjectId: z.string().nullable(),
  liveTranscript: z.string(),
  isCaptureActive: z.boolean(),
});
export type WorkspaceStateDto = z.infer<typeof workspaceStateSchema>;

export const workspaceActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('selectMeeting'), id: z.string().nullable() }),
  z.object({ type: z.literal('clearSelection') }),
  z.object({ type: z.literal('setLastProcessed'), id: guid }),
  z.object({ type: z.literal('setSessionTab'), tab: sessionTabSchema }),
  z.object({ type: z.literal('setCurrentShellTag'), tag: shellTagSchema }),
  z.object({ type: z.literal('navigateTo'), tag: shellTagSchema }),
  z.object({ type: z.literal('openSession'), tab: sessionTabSchema }),
  z.object({ type: z.literal('publishSelectedProject'), projectId: guidSchema.nullable() }),
  z.object({ type: z.literal('setLiveTranscript'), text: z.string() }),
  z.object({ type: z.literal('setCaptureActive'), active: z.boolean() }),
  z.object({ type: z.literal('requestTakeNotes') }),
  z.object({ type: z.literal('consumeTakeNotes') }),
  z.object({ type: z.literal('notifyMeetingChanged'), id: guid }),
]);
export type WorkspaceActionDto = z.infer<typeof workspaceActionSchema>;

export const workspaceGetState = defineRequest('workspace.getState', {
  input: empty,
  output: workspaceStateSchema,
});

export const workspaceDispatch = defineRequest('workspace.dispatch', {
  input: z.object({ action: workspaceActionSchema }),
  output: z.object({
    state: workspaceStateSchema,
    /** Only for `consumeTakeNotes`. */
    takeNotes: z.object({ pending: z.boolean() }).optional(),
  }),
});

/** The shell is the only listener that navigates; pages ask through `navigateTo`. */
export const workspaceNavigationRequested = defineEvent('workspace.navigationRequested', {
  payload: z.object({ tag: shellTagSchema }),
});

export const workspaceChanged = defineEvent('workspace.changed', {
  payload: z.object({ state: workspaceStateSchema }),
});

export const workspaceMeetingDeleted = defineEvent('workspace.meetingDeleted', {
  payload: z.object({ id: guid }),
});

export const workspaceMeetingChanged = defineEvent('workspace.meetingChanged', {
  payload: z.object({ id: guid }),
});

export const workspaceTakeNotesRequested = defineEvent('workspace.takeNotesRequested', {
  payload: z.object({}).strict(),
});
