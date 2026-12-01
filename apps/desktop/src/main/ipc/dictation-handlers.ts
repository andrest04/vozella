import {
  dictationCancel,
  dictationGetHistory,
  dictationGetStatus,
  dictationToggle,
} from '@vozella/contracts';
import type { DictationShortcuts } from '../dictation/dictation-shortcuts';
import { registerRequest, type IpcServerDeps } from './ipc-server';

export type DictationService = Pick<DictationShortcuts, 'status' | 'history' | 'toggle' | 'cancel'>;

export interface DictationHandlerDeps {
  readonly server: IpcServerDeps;
  readonly dictation: DictationService;
}

/** Wires the dictation channels. State and history pushes go through their events. */
export function registerDictationHandlers({ server, dictation }: DictationHandlerDeps): void {
  registerRequest(server, dictationGetStatus, () => dictation.status());
  registerRequest(server, dictationGetHistory, () => dictation.history());
  // Same as the shortcut; it answers at once and the progress arrives as `dictation.state`.
  registerRequest(server, dictationToggle, () => {
    dictation.toggle();
    return dictation.status();
  });
  registerRequest(server, dictationCancel, async () => {
    await dictation.cancel();
    return dictation.status();
  });
}
