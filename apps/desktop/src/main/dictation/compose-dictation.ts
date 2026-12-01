import {
  DictationController,
  DictationTranscriber,
  type DictationTimers,
  type HoldKeyPort,
  type Logger,
  type SettingsStore,
  type TextInjectorPort,
} from '@vozella/core';
import type { IpcServerDeps } from '../ipc/ipc-server';
import type { Broadcast } from '../ipc/library-handlers';
import { registerDictationHandlers } from '../ipc/dictation-handlers';
import type { TranscriptionController } from '../transcription/transcription-controller';
import { createDictationCapture, type DictationAudioHost } from './dictation-audio';
import { DictationClipFolder } from './dictation-clip-files';
import { DictationOverlay, type DictationOverlayWindowPort } from './dictation-overlay';
import { DictationShortcuts, type ShortcutRegistry } from './dictation-shortcuts';

export interface ComposeDictationDeps {
  /** The audio worker host: dictation opens its own single-source capture on it. */
  readonly audio: DictationAudioHost;
  readonly transcription: Pick<TranscriptionController, 'dictationSpeech'>;
  /** The injector (`dictationInjector`): the native one, or the fake in the fake native build. */
  readonly injector: TextInjectorPort;
  readonly settings: Pick<SettingsStore, 'load'>;
  /** Electron's `globalShortcut` in the app; the stand-in when the key hook cannot hold the shortcut. */
  readonly shortcuts: ShortcutRegistry;
  /** The key hook for hold to talk (`dictationKeys`); null when there is none. */
  readonly holdKey?: HoldKeyPort | null;
  /** Where clips wait for the engine: a folder under the app data root. */
  readonly clipsDirectory: string;
  readonly broadcast: Broadcast;
  /** Already scoped (`logger.child('dictation')`). */
  readonly logger: Logger;
  readonly server: IpcServerDeps;
  readonly stopOnExit: (stop: () => void) => void;
  /** The overlay window (`DictationOverlayWindow`); made on the first dictation. */
  readonly overlay?: DictationOverlayWindowPort;
}

const systemDictationTimers: DictationTimers = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Dictation: capture, transcription, typing, the shortcut (key hook or global shortcut), its IPC
 * and its quit cleanup, which stops the key hook.
 */
export function composeDictation(deps: ComposeDictationDeps): DictationShortcuts {
  const { logger } = deps;
  const clips = new DictationClipFolder(deps.clipsDirectory);
  clips
    .sweep()
    .then((count) => {
      if (count > 0) logger.info('removed leftover dictation clips', { count });
    })
    .catch((error: unknown) => {
      logger.warn('could not sweep dictation clips', { error: messageOf(error) });
    });
  const session = new DictationController({
    capture: createDictationCapture(deps.audio),
    transcriber: new DictationTranscriber({
      speech: deps.transcription.dictationSpeech(),
      files: clips,
    }),
    injector: deps.injector,
    settings: deps.settings,
    timers: systemDictationTimers,
    nowMs: () => Date.now(),
    onError: (error) => {
      logger.warn('dictation failed', { error: messageOf(error) });
    },
    onBacklogDropped: (droppedMs) => {
      logger.warn('dictation dropped audio heard while the engine loaded', {
        droppedMs: Math.round(droppedMs),
      });
    },
  });
  // The overlay follows every state at once; the broadcast its page draws is throttled.
  const overlay = deps.overlay
    ? new DictationOverlay({ window: deps.overlay, timers: systemDictationTimers })
    : null;
  const offOverlay = overlay ? session.onState((state) => overlay.onState(state)) : null;
  const dictation = new DictationShortcuts({
    session,
    settings: deps.settings,
    shortcuts: deps.shortcuts,
    holdKey: deps.holdKey ?? null,
    broadcast: deps.broadcast,
    logger,
  });
  registerDictationHandlers({ server: deps.server, dictation });
  refreshDictationSettings(dictation, logger);
  deps.stopOnExit(() => {
    offOverlay?.();
    overlay?.dispose();
    void dictation.dispose();
  });
  return dictation;
}

/** Reads the settings into dictation; a failed read keeps the previous ones. */
export function refreshDictationSettings(
  dictation: Pick<DictationShortcuts, 'refreshSettings'>,
  logger: Pick<Logger, 'warn'>,
): void {
  dictation.refreshSettings().catch((error: unknown) => {
    logger.warn('could not read the dictation settings', { error: String(error) });
  });
}

/** True when a saved settings patch names a dictation setting. */
export const changesDictation = (patch: Readonly<Record<string, unknown>>): boolean =>
  Object.keys(patch).some((key) => key.startsWith('dictation'));
