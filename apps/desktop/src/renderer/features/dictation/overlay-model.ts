import type {
  DictationErrorReasonDto,
  DictationHoldDto,
  DictationStateDto,
} from '@vozella/contracts';
import type { StringKey, Translate } from '../../i18n/translate';
import { friendlyAppName } from './app-name';

type SourceKind = Extract<DictationStateDto, { status: 'listening' }>['source'];

/** What the overlay draws and says for one dictation state. */
export type DictationOverlayModel =
  | {
      readonly kind: 'listening';
      readonly source: SourceKind;
      /** 0..100, the scale of the audio bars. */
      readonly level: number;
      readonly label: string;
      readonly announcement: string;
      readonly urgent: false;
      /** `release`: letting go of the held shortcut stops; `press`: the next press stops. */
      readonly stop: 'release' | 'press';
    }
  | {
      readonly kind: 'transcribing' | 'typed' | 'error';
      readonly label: string;
      /** What a screen reader hears; it never changes with the level, so it is said once. */
      readonly announcement: string;
      /** Errors interrupt (assertive); everything else waits its turn (polite). */
      readonly urgent: boolean;
    };

const LISTENING: Readonly<Record<SourceKind, StringKey>> = {
  mic: 'Ui_DictationListeningMic',
  system: 'Ui_DictationListeningSystem',
  app: 'Ui_DictationListeningApp',
};

/** The name of each source, for the icon and for Settings. */
export const DICTATION_SOURCE_LABELS: Readonly<Record<SourceKind, StringKey>> = {
  mic: 'Ui_DictationSourceMic',
  system: 'Ui_DictationSourceSystem',
  app: 'Ui_DictationSourceApp',
};

const ERRORS: Readonly<Record<DictationErrorReasonDto, StringKey>> = {
  'no-target': 'Ui_DictationErrorNoTarget',
  'own-window': 'Ui_DictationErrorOwnWindow',
  blocked: 'Ui_DictationErrorBlocked',
  'app-not-chosen': 'Ui_DictationErrorAppNotChosen',
  'engine-not-ready': 'Ui_DictationErrorEngineNotReady',
  'app-not-playing': 'Ui_DictationErrorAppNotPlaying',
  busy: 'Ui_DictationErrorBusy',
  'start-failed': 'Ui_DictationErrorStartFailed',
  'source-lost': 'Ui_DictationErrorSourceLost',
  'transcription-failed': 'Ui_DictationErrorTranscriptionFailed',
  'nothing-heard': 'Ui_DictationErrorNothingHeard',
  'focus-changed': 'Ui_DictationErrorFocusChanged',
  interrupted: 'Ui_DictationErrorInterrupted',
};

/** The sentence for an error reason; the app is named where the sentence needs it. */
export function dictationErrorText(
  reason: DictationErrorReasonDto,
  appName: string | null,
  t: Translate,
): string {
  if (reason === 'app-not-playing') {
    const app = friendlyAppName(appName);
    return app === null ? t('Ui_DictationErrorAppNotPlayingGeneric') : t(ERRORS[reason], app);
  }
  return t(ERRORS[reason]);
}

/** Null while idle: the overlay draws nothing. `hold` says how the running dictation stops. */
export function dictationOverlayModel(
  state: DictationStateDto,
  t: Translate,
  hold?: DictationHoldDto,
): DictationOverlayModel | null {
  switch (state.status) {
    case 'idle':
      return null;
    case 'listening':
      return {
        kind: 'listening',
        source: state.source,
        level: Math.round(Math.min(1, Math.max(0, state.level)) * 100),
        label: t('Ui_DictationListening'),
        announcement: t(LISTENING[state.source]),
        urgent: false,
        stop: hold === 'held' ? 'release' : 'press',
      };
    case 'transcribing': {
      const label = t('Ui_DictationTranscribing');
      return { kind: 'transcribing', label, announcement: label, urgent: false };
    }
    case 'typed': {
      const app = friendlyAppName(state.appName) ?? t('Ui_DictationAppGeneric');
      const label = t('Ui_DictationTyped', app);
      return { kind: 'typed', label, announcement: label, urgent: false };
    }
    case 'error': {
      const label = dictationErrorText(state.reason, state.appName, t);
      return { kind: 'error', label, announcement: label, urgent: true };
    }
  }
}
