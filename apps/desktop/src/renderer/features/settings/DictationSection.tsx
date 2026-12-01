import {
  DEFAULT_DICTATION_SHORTCUT,
  DICTATION_ACTIVATIONS,
  DICTATION_SOURCES,
  resolveDictationActivation,
  resolveDictationAppTarget,
  resolveDictationMicrophoneDeviceId,
  resolveDictationShortcut,
  resolveDictationSource,
  type AppSettings,
  type DictationActivation,
  type DictationAppTarget,
  type DictationSource,
} from '@vozella/core';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { StringKey } from '../../i18n/translate';
import { Button, Icon, RadioGroup, SectionHeader, Select, SettingRow, Switch } from '../../ui';
import { AppGlyph } from '../audio/SourcesPanel';
import { useMicrophoneDevices } from '../audio/use-microphone-devices';
import { useSourcePicker } from '../audio/use-source-picker';
import { DictationAppPicker, type DictationAppOption } from '../dictation/DictationAppPicker';
import { DictationHistoryList } from '../dictation/DictationHistoryList';
import { DICTATION_SOURCE_LABELS } from '../dictation/overlay-model';
import { ShortcutCapture, type ShortcutProblem } from '../dictation/ShortcutCapture';
import { acceleratorLabel, usesAltGr } from '../dictation/shortcut-keys';
import { dictationHistoryRows, useDictationHistory } from '../dictation/use-dictation-history';
import { useDictationStatus } from '../dictation/use-dictation-status';

type DictationFields = Pick<
  AppSettings,
  | 'dictationEnabled'
  | 'dictationShortcut'
  | 'dictationSource'
  | 'dictationAppExePath'
  | 'dictationAppName'
  | 'dictationMicrophoneDeviceId'
  | 'dictationSoundsEnabled'
  | 'dictationActivation'
>;

interface Prefs {
  readonly enabled: boolean;
  readonly shortcut: string;
  readonly source: DictationSource;
  readonly app: DictationAppTarget | null;
  /** Null is the system default device. */
  readonly microphone: string | null;
  readonly sounds: boolean;
  readonly activation: DictationActivation;
}

const fromSettings = (settings: DictationFields): Prefs => ({
  enabled: settings.dictationEnabled,
  shortcut: resolveDictationShortcut(settings),
  source: resolveDictationSource(settings),
  app: resolveDictationAppTarget(settings),
  microphone: resolveDictationMicrophoneDeviceId(settings),
  sounds: settings.dictationSoundsEnabled,
  activation: resolveDictationActivation(settings),
});

const PROBLEMS: Record<ShortcutProblem, StringKey> = {
  'needs-modifier': 'Ui_DictationShortcutNeedsModifier',
  unsupported: 'Ui_DictationShortcutUnsupported',
};

/** The "System default" row has no device id; the select needs a non-empty value for it. */
const DEFAULT_MICROPHONE = '__system-default__';
/** How long a copy button's row says "Copied". */
const COPY_FEEDBACK_MS = 2000;

/** Each activation's name, and what it does, said under the row for the one chosen. */
const ACTIVATIONS: Readonly<
  Record<DictationActivation, { readonly label: StringKey; readonly description: StringKey }>
> = {
  'hold-or-tap': {
    label: 'Ui_DictationActivationHoldOrTap',
    description: 'Ui_DictationActivationHoldOrTapDescription',
  },
  toggle: {
    label: 'Ui_DictationActivationToggle',
    description: 'Ui_DictationActivationToggleDescription',
  },
};

const isSource = (value: string): value is DictationSource =>
  (DICTATION_SOURCES as readonly string[]).includes(value);

const isActivation = (value: string): value is DictationActivation =>
  (DICTATION_ACTIVATIONS as readonly string[]).includes(value);

const samePath = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Dictation in Settings: the switch, the shortcut (with what would stop it from working), how the
 * shortcut starts and stops a dictation, what to listen to, the sounds, and the last dictations with a copy button. It reads the saved fields
 * and writes only the one that changed. The microphone and the app are dictation's own: picking
 * them never changes what a recording uses.
 */
export function DictationSection() {
  const { t, locale } = useI18n();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [problem, setProblem] = useState<ShortcutProblem | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ id: number; label: string } | null>(null);
  const status = useDictationStatus();
  const history = useDictationHistory();
  const microphones = useMicrophoneDevices();
  const appSource = prefs !== null && prefs.enabled && prefs.source === 'app';
  // The apps playing audio are polled only while "One app" is chosen and on screen.
  const picker = useSourcePicker(appSource);
  const problemId = useId();
  const alive = useRef(true);

  const read = useCallback(async () => {
    try {
      const settings = await window.vozella.invoke('settings.get', {});
      if (alive.current) setPrefs(fromSettings(settings));
    } catch {
      // The controls stay disabled until a read works.
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void read();
    return () => {
      alive.current = false;
    };
  }, [read]);

  useEffect(() => {
    if (copyFeedback === null) return;
    const timer = window.setTimeout(() => {
      setCopyFeedback(null);
    }, COPY_FEEDBACK_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copyFeedback]);

  const save = (patch: Partial<DictationFields>, optimistic: Prefs): void => {
    setPrefs(optimistic);
    window.vozella
      .invoke('settings.update', { patch })
      .then(
        (saved) => {
          if (alive.current) setPrefs(fromSettings(saved));
        },
        () => read(),
      )
      .catch(() => undefined);
  };

  const copy = (id: number): void => {
    const entry = history.find((item) => item.id === id);
    if (!entry) return;
    window.vozella
      .invoke('summaries.writeClipboard', { text: entry.text })
      .then(
        (answer) => answer.status === 'written',
        () => false,
      )
      .then((written) => {
        if (!alive.current) return;
        setCopyFeedback({
          id,
          label: written ? t('Ui_DictationCopied') : t('Ui_DictationCopyFailed'),
        });
      })
      .catch(() => undefined);
  };

  const off = !prefs?.enabled;
  const shortcut = prefs?.shortcut ?? DEFAULT_DICTATION_SHORTCUT;
  const custom = prefs !== null && prefs.shortcut !== DEFAULT_DICTATION_SHORTCUT;
  const taken =
    prefs !== null &&
    status?.shortcut.status === 'unavailable' &&
    samePath(status.shortcut.accelerator, prefs.shortcut);
  const shortcutNote: { text: string; icon: typeof CircleAlert } | null =
    problem !== null
      ? { text: t(PROBLEMS[problem]), icon: CircleAlert }
      : taken
        ? { text: t('Ui_DictationShortcutTaken', acceleratorLabel(shortcut)), icon: CircleAlert }
        : prefs !== null && usesAltGr(prefs.shortcut)
          ? { text: t('Ui_DictationShortcutAltGr'), icon: TriangleAlert }
          : null;

  // A saved device that is not plugged in reads as System default, as the list shows it.
  const microphoneValue =
    prefs?.microphone != null &&
    microphones.devices.some((device) => device.deviceId === prefs.microphone)
      ? prefs.microphone
      : DEFAULT_MICROPHONE;
  const microphoneOptions = [
    { value: DEFAULT_MICROPHONE, label: t('Microphone_SystemDefault') },
    ...microphones.devices.map((device) => ({
      value: device.deviceId ?? '',
      label: device.name ?? '',
    })),
  ];

  const appOptions: DictationAppOption[] = [];
  for (const card of picker.state?.cards ?? []) {
    const exePath = card.app?.exePath ?? null;
    if (card.app === null || exePath === null) continue;
    if (appOptions.some((option) => samePath(option.exePath, exePath))) continue;
    appOptions.push({
      exePath,
      name: card.app.friendlyName,
      playing: card.isAvailable,
      level: card.level,
      glyph: <AppGlyph exePath={exePath} />,
    });
  }
  const savedApp = prefs?.app ?? null;
  if (
    savedApp !== null &&
    !appOptions.some((option) => samePath(option.exePath, savedApp.exePath))
  ) {
    appOptions.unshift({
      exePath: savedApp.exePath,
      name: savedApp.name,
      playing: false,
      level: 0,
      glyph: <AppGlyph exePath={savedApp.exePath} />,
    });
  }

  return (
    <div data-testid="dictation-section">
      <SectionHeader level={2} compact title={t('Ui_DictationHeader')} className="pb-2" />
      <SettingRow title={t('Ui_DictationToggle')} description={t('Ui_DictationDescription')}>
        {({ titleId }) => (
          <Switch
            id="ToggleDictation"
            aria-labelledby={titleId}
            label={prefs?.enabled ? t('Ui_SwitchOn') : t('Ui_SwitchOff')}
            checked={prefs?.enabled ?? false}
            disabled={prefs === null}
            onCheckedChange={(enabled) => {
              if (prefs) save({ dictationEnabled: enabled }, { ...prefs, enabled });
            }}
          />
        )}
      </SettingRow>
      <SettingRow
        title={t('Ui_DictationShortcut')}
        description={
          <span className="flex flex-col gap-1">
            <span>{t('Ui_DictationShortcutDescription')}</span>
            {/* Always mounted, so a refused, taken or AltGr combination is announced. */}
            <span id={problemId} role="status" data-testid="dictation-shortcut-status">
              {shortcutNote !== null ? (
                <span className="flex items-start gap-1.5 text-ink">
                  <Icon icon={shortcutNote.icon} size={14} className="mt-[3px]" />
                  {shortcutNote.text}
                </span>
              ) : null}
            </span>
          </span>
        }
      >
        {custom ? (
          <Button
            variant="quiet"
            size="sm"
            data-testid="BtnDictationShortcutReset"
            disabled={off}
            onClick={() => {
              save({ dictationShortcut: null }, { ...prefs, shortcut: DEFAULT_DICTATION_SHORTCUT });
            }}
          >
            {t('Ui_DictationShortcutReset')}
          </Button>
        ) : null}
        <ShortcutCapture
          accelerator={shortcut}
          disabled={off}
          changeLabel={t('Ui_DictationShortcutChange', acceleratorLabel(shortcut))}
          captureLabel={t('Ui_DictationShortcutCaptureName')}
          prompt={t('Ui_DictationShortcutPrompt')}
          problemId={problemId}
          problem={problem}
          onProblem={setProblem}
          buttonTestId="BtnDictationShortcut"
          inputTestId="InputDictationShortcut"
          onCapture={(next) => {
            if (prefs && next !== prefs.shortcut) {
              save({ dictationShortcut: next }, { ...prefs, shortcut: next });
            }
          }}
        />
      </SettingRow>
      <SettingRow
        title={t('Ui_DictationActivation')}
        description={t(ACTIVATIONS[prefs?.activation ?? 'hold-or-tap'].description)}
      >
        <RadioGroup
          label={t('Ui_DictationActivation')}
          value={prefs?.activation ?? ''}
          options={DICTATION_ACTIVATIONS.map((value) => ({
            value,
            label: t(ACTIVATIONS[value].label),
            disabled: off,
          }))}
          onValueChange={(value) => {
            if (prefs && isActivation(value) && value !== prefs.activation) {
              save({ dictationActivation: value }, { ...prefs, activation: value });
            }
          }}
        />
      </SettingRow>
      <SettingRow title={t('Ui_DictationSource')} description={t('Ui_DictationSourceDescription')}>
        <RadioGroup
          label={t('Ui_DictationSource')}
          value={prefs?.source ?? ''}
          options={DICTATION_SOURCES.map((value) => ({
            value,
            label: t(DICTATION_SOURCE_LABELS[value]),
            disabled: off,
          }))}
          onValueChange={(value) => {
            if (prefs && isSource(value) && value !== prefs.source) {
              save({ dictationSource: value }, { ...prefs, source: value });
            }
          }}
        />
      </SettingRow>
      {prefs?.source === 'mic' ? (
        <SettingRow
          title={t('Ui_DictationSourceMic')}
          description={t('Ui_DictationMicrophoneDescription')}
        >
          <Select
            testId="SelectDictationMicrophone"
            label={t('Ui_DictationSourceMic')}
            value={microphones.read ? microphoneValue : null}
            options={microphoneOptions}
            disabled={off}
            placeholder={t('ComboMicrophoneDevice.PlaceholderText')}
            onOpenChange={(open) => {
              if (open) microphones.reload();
            }}
            onValueChange={(next) => {
              if (next === microphoneValue) return;
              const microphone = next === DEFAULT_MICROPHONE ? null : next;
              save({ dictationMicrophoneDeviceId: microphone }, { ...prefs, microphone });
            }}
            className="w-64"
          />
        </SettingRow>
      ) : null}
      {prefs?.source === 'app' ? (
        <div className="flex flex-col gap-2 border-b border-hairline py-3.5">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-ui-lg font-medium text-ink">{t('Ui_DictationApp')}</h3>
            <p className="max-w-prose text-ui text-ink-muted">{t('Ui_DictationAppDescription')}</p>
          </div>
          <DictationAppPicker
            label={t('Ui_DictationApp')}
            options={appOptions}
            value={savedApp?.exePath ?? null}
            disabled={off}
            notPlayingLabel={t('RecordPage_AppNotPlaying.Text')}
            emptyLabel={t('Ui_DictationAppNone')}
            onChange={(option) => {
              save(
                { dictationAppExePath: option.exePath, dictationAppName: option.name },
                { ...prefs, app: { exePath: option.exePath, name: option.name } },
              );
            }}
          />
        </div>
      ) : null}
      <SettingRow title={t('Ui_DictationSounds')} description={t('Ui_DictationSoundsDescription')}>
        {({ titleId }) => (
          <Switch
            id="ToggleDictationSounds"
            aria-labelledby={titleId}
            label={prefs?.sounds ? t('Ui_SwitchOn') : t('Ui_SwitchOff')}
            checked={prefs?.sounds ?? false}
            disabled={off}
            onCheckedChange={(sounds) => {
              if (prefs) save({ dictationSoundsEnabled: sounds }, { ...prefs, sounds });
            }}
          />
        )}
      </SettingRow>
      <p className="max-w-prose pt-3 text-ui text-ink-muted">{t('Ui_DictationAdminLimit')}</p>

      <div className="flex flex-col gap-2 pt-8">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-ui-lg font-medium text-ink">{t('Ui_DictationHistory')}</h3>
          <p className="max-w-prose text-ui text-ink-muted">
            {t('Ui_DictationHistoryDescription')}
          </p>
        </div>
        <DictationHistoryList
          rows={dictationHistoryRows(history, locale, t)}
          emptyLabel={t('Ui_DictationHistoryEmpty')}
          copyLabel={t('Ui_DictationCopy')}
          feedback={copyFeedback}
          onCopy={copy}
        />
      </div>
    </div>
  );
}
