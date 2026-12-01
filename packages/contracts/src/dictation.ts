import { z } from 'zod';
import { defineEvent, defineRequest } from './channel';

/**
 * Dictation channels (module: dictation). A global shortcut, registered whenever dictation is on,
 * starts and stops a dictation from the chosen source; main types the text into the field that
 * was in front. Pages and the overlay draw the status they receive.
 */

const empty = z.object({}).strict();

export const dictationSourceKindSchema = z.enum(['mic', 'system', 'app']);

/** Mirrors `DictationErrorReason` of the core controller. */
export const dictationErrorReasonSchema = z.enum([
  'no-target',
  'own-window',
  'blocked',
  'app-not-chosen',
  'engine-not-ready',
  'app-not-playing',
  'busy',
  'start-failed',
  'source-lost',
  'transcription-failed',
  'nothing-heard',
  'focus-changed',
  'interrupted',
]);
export type DictationErrorReasonDto = z.infer<typeof dictationErrorReasonSchema>;

/** Mirrors `DictationState` of the core controller. `level` is 0..1 on the meter's dB scale. */
export const dictationStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  z.object({
    status: z.literal('listening'),
    source: dictationSourceKindSchema,
    level: z.number().min(0).max(1),
  }),
  z.object({ status: z.literal('transcribing') }),
  z.object({ status: z.literal('typed'), appName: z.string().nullable() }),
  z.object({
    status: z.literal('error'),
    reason: dictationErrorReasonSchema,
    appName: z.string().nullable(),
  }),
]);
export type DictationStateDto = z.infer<typeof dictationStateSchema>;

/**
 * `inactive`: dictation is off in Settings. `registered`: the shortcut is ours. `unavailable`:
 * Windows refused it (another app owns it) or the accelerator is not valid.
 */
export const dictationShortcutStatusSchema = z.enum(['inactive', 'registered', 'unavailable']);

/**
 * How a running dictation ends. `held`: the shortcut is held down and letting go stops it.
 * `latched`: it keeps listening by itself (a quick tap, the toggle setting, or a command) until
 * the shortcut is pressed again.
 */
export const dictationHoldSchema = z.enum(['held', 'latched']);
export type DictationHoldDto = z.infer<typeof dictationHoldSchema>;

export const dictationStatusSchema = z.object({
  state: dictationStateSchema,
  shortcut: z.object({
    status: dictationShortcutStatusSchema,
    /** The resolved accelerator from Settings, held or not. */
    accelerator: z.string(),
  }),
  /** Absent while no dictation runs. */
  hold: dictationHoldSchema.optional(),
});
export type DictationStatusDto = z.infer<typeof dictationStatusSchema>;

export const dictationOutcomeSchema = z.enum([
  'typed',
  'focus-changed',
  'own-window',
  'blocked',
  'interrupted',
]);

/** One of the last dictations, typed or kept because it could not be. Memory only. */
export const dictationHistoryEntrySchema = z.object({
  id: z.number().int().positive(),
  text: z.string(),
  atMs: z.number(),
  /** The process of the field it was aimed at, such as `chrome.exe`. */
  appName: z.string().nullable(),
  outcome: dictationOutcomeSchema,
});
export type DictationHistoryEntryDto = z.infer<typeof dictationHistoryEntrySchema>;

export const dictationHistorySchema = z.object({
  /** Newest first, at most ten. */
  entries: z.array(dictationHistoryEntrySchema),
});

export const dictationGetStatus = defineRequest('dictation.getStatus', {
  input: empty,
  output: dictationStatusSchema,
});

export const dictationGetHistory = defineRequest('dictation.getHistory', {
  input: empty,
  output: dictationHistorySchema,
});

/**
 * The same as the shortcut: starts, or stops while listening. It answers at once; the progress
 * arrives as `dictation.state`. From a Vozella window the start is refused with `own-window`,
 * since Vozella is then in front; it serves tests and the fake native build.
 */
export const dictationToggle = defineRequest('dictation.toggle', {
  input: empty,
  output: dictationStatusSchema,
});

/** The same as Esc during a dictation: ends it and types nothing more. */
export const dictationCancel = defineRequest('dictation.cancel', {
  input: empty,
  output: dictationStatusSchema,
});

/** Every change of the state or the shortcut status; levels at most about twenty times a second. */
export const dictationStateChanged = defineEvent('dictation.state', {
  payload: dictationStatusSchema,
});

export const dictationHistoryChanged = defineEvent('dictation.history', {
  payload: dictationHistorySchema,
});
