import type { CursorTypingRefusalDto, CursorTypingStatusDto } from '@vozella/contracts';
import type { StringKey, Translate } from '../../i18n/translate';
import { friendlyAppName } from '../dictation/app-name';
import { acceleratorLabel } from '../dictation/shortcut-keys';

// Shared with dictation, which outlives type at cursor.
export { friendlyAppName } from '../dictation/app-name';
export {
  acceleratorFromKeys,
  acceleratorKeys,
  acceleratorLabel,
  type CapturedShortcut,
  type KeyPress,
} from '../dictation/shortcut-keys';

const appName = (processName: string | null, t: Translate): string =>
  friendlyAppName(processName) ?? t('Ui_CursorTypingAppGeneric');

const PAUSED: Readonly<Record<'own-window' | 'blocked' | 'interrupted', StringKey>> = {
  'own-window': 'Ui_CursorTypingPausedOwnWindow',
  blocked: 'Ui_CursorTypingPausedBlocked',
  interrupted: 'Ui_CursorTypingPausedInterrupted',
};

/**
 * The lasting line of the status: a shortcut another app holds, then what typing is doing. Null
 * while it is off and nothing is wrong. Refusals are separate: they answer one press.
 */
export function cursorTypingStateText(status: CursorTypingStatusDto, t: Translate): string | null {
  if (status.shortcut.status === 'unavailable') {
    return t('Ui_CursorTypingShortcutTakenShort', acceleratorLabel(status.shortcut.accelerator));
  }
  return cursorTypingTargetText(status.state, t);
}

/** What typing is doing with its target, without the shortcut: the pill mark's tooltip. */
export function cursorTypingTargetText(
  state: CursorTypingStatusDto['state'],
  t: Translate,
): string | null {
  switch (state.status) {
    case 'off':
      return null;
    case 'armed':
      return state.warning === 'speaker-unknown'
        ? t('Ui_CursorTypingSpeakerUnknown')
        : t('Ui_CursorTypingArmed', appName(state.processName, t));
    case 'paused':
      return state.reason === 'focus-changed'
        ? t('Ui_CursorTypingPausedFocus', appName(state.processName, t))
        : t(PAUSED[state.reason]);
  }
}

const REFUSALS: Readonly<Record<CursorTypingRefusalDto, StringKey>> = {
  'no-target': 'Ui_CursorTypingRefusalTarget',
  'own-window': 'Ui_CursorTypingRefusalTarget',
  blocked: 'Ui_CursorTypingPausedBlocked',
  inactive: 'Ui_CursorTypingRefusalInactive',
};

/** What to do after a press that armed nothing. */
export const cursorTypingRefusalText = (
  refusal: CursorTypingRefusalDto | null,
  t: Translate,
): string | null => (refusal === null ? null : t(REFUSALS[refusal]));

/** The discoverability line: "Ctrl+Alt+Space types at your cursor". */
export const cursorTypingHint = (accelerator: string, t: Translate): string =>
  t('Ui_CursorTypingHint', acceleratorLabel(accelerator));
