// @vitest-environment jsdom
import type {
  AppSettingsDto,
  DictationHistoryEntryDto,
  DictationStatusDto,
  SourcePickerStateDto,
} from '@vozella/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../../app/test-providers';
import { installVozella } from '../../test-support/vozella-mock';
import { DictationSection } from './DictationSection';

type Saved = Pick<
  AppSettingsDto,
  | 'dictationEnabled'
  | 'dictationShortcut'
  | 'dictationSource'
  | 'dictationAppExePath'
  | 'dictationAppName'
  | 'dictationMicrophoneDeviceId'
  | 'dictationSoundsEnabled'
  | 'dictationActivation'
>;

const SHORTCUT = 'CommandOrControl+Shift+Space';

const status = (over: Partial<DictationStatusDto['shortcut']> = {}): DictationStatusDto => ({
  state: { status: 'idle' },
  shortcut: { status: 'registered', accelerator: SHORTCUT, ...over },
});

const zoom = {
  processId: 41,
  exePath: 'C:\\Zoom\\Zoom.exe',
  friendlyName: 'Zoom',
  isBrowser: false,
  isKnownMeetingApp: true,
  peak: 0.4,
};

const picker = (apps: (typeof zoom)[] = [zoom]): SourcePickerStateDto => ({
  cards: [
    { processId: null, app: null, isAvailable: true, level: 0 },
    ...apps.map((app) => ({ processId: app.processId, app, isAvailable: true, level: 30 })),
  ],
  selectedProcessId: null,
  noAppsPlaying: apps.length === 0,
  fallbackAppName: null,
});

const entry = (over: Partial<DictationHistoryEntryDto> = {}): DictationHistoryEntryDto => ({
  id: 1,
  text: 'hola desde el micrófono',
  atMs: new Date(2026, 10, 30, 14, 5).getTime(),
  appName: 'chrome.exe',
  outcome: 'typed',
  ...over,
});

function setup(
  initial: Partial<Saved> = {},
  options: {
    first?: DictationStatusDto;
    history?: DictationHistoryEntryDto[];
    apps?: (typeof zoom)[];
  } = {},
) {
  let saved: Saved = {
    dictationEnabled: true,
    dictationShortcut: null,
    dictationSource: null,
    dictationAppExePath: null,
    dictationAppName: null,
    dictationMicrophoneDeviceId: null,
    dictationSoundsEnabled: true,
    dictationActivation: null,
    ...initial,
  };
  const vozella = installVozella({
    'settings.get': () => saved as AppSettingsDto,
    'settings.update': ({ patch }) => {
      saved = { ...saved, ...patch };
      return saved as AppSettingsDto;
    },
    'dictation.getStatus': () => options.first ?? status(),
    'dictation.getHistory': () => ({ entries: options.history ?? [] }),
    'audio.microphones.load': () => ({
      options: [
        { kind: 'None', deviceId: null, name: null },
        { kind: 'SystemDefault', deviceId: null, name: null },
        { kind: 'Device', deviceId: 'usb-1', name: 'USB headset' },
      ],
      selected: { kind: 'SystemDefault', deviceId: null },
    }),
    'audio.sources.start': () => picker(options.apps),
    'audio.sources.stop': () => ({ stopped: true }),
    'audio.apps.icon': () => ({ dataUrl: null }),
    'summaries.writeClipboard': () => ({ status: 'written' }),
  });
  render(
    <Providers>
      <DictationSection />
    </Providers>,
  );
  const updates = () => vozella.inputsOf('settings.update');
  return { vozella, updates };
}

afterEach(() => {
  // Unmount first: the app list stops its poller on the way out.
  cleanup();
  Reflect.deleteProperty(window, 'vozella');
});

const enable = () => screen.getByRole('switch', { name: 'Dictate into any app' });
const shortcutButton = () => screen.getByRole('button', { name: /^Change shortcut, now/ });
const sourceGroup = () => screen.getByRole('radiogroup', { name: 'Listen to' });
const activationGroup = () => screen.getByRole('radiogroup', { name: 'Activation' });

describe('DictationSection', () => {
  it('shows the saved settings: on, the default shortcut, the microphone and the sounds', async () => {
    setup();
    await waitFor(() => {
      expect(enable()).toBeChecked();
    });
    expect(shortcutButton()).toHaveAccessibleName('Change shortcut, now Ctrl+Shift+Space');
    expect(within(sourceGroup()).getByRole('radio', { name: 'Microphone' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Start and stop sounds' })).toBeChecked();
  });

  it('writes only the field that changed', async () => {
    const { updates } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(enable()).toBeChecked();
    });
    await user.click(screen.getByRole('switch', { name: 'Start and stop sounds' }));
    await user.click(enable());
    await waitFor(() => {
      expect(updates()).toEqual([
        { patch: { dictationSoundsEnabled: false } },
        { patch: { dictationEnabled: false } },
      ]);
    });
    // Off: the rest waits until dictation is on again.
    await waitFor(() => {
      expect(shortcutButton()).toBeDisabled();
    });
    expect(screen.getByRole('switch', { name: 'Start and stop sounds' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('holds or taps by default and saves the toggle choice alone', async () => {
    const { updates } = setup();
    const user = userEvent.setup();
    const holdOrTap = () => within(activationGroup()).getByRole('radio', { name: 'Hold or tap' });
    await waitFor(() => {
      expect(holdOrTap()).toBeChecked();
    });
    expect(
      screen.getByText(
        'Hold the shortcut while you speak and let go to stop. A quick tap keeps listening until you press it again.',
      ),
    ).toBeInTheDocument();
    await user.click(
      within(activationGroup()).getByRole('radio', { name: 'Press to start and stop' }),
    );
    await waitFor(() => {
      expect(updates()).toEqual([{ patch: { dictationActivation: 'toggle' } }]);
    });
    expect(
      screen.getByText('Press the shortcut to start listening and press it again to stop.'),
    ).toBeInTheDocument();
  });

  it('shows a saved toggle choice and waits while dictation is off', async () => {
    setup({ dictationActivation: 'toggle', dictationEnabled: false });
    const toggle = await screen.findByRole('radio', { name: 'Press to start and stop' });
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
    for (const radio of within(activationGroup()).getAllByRole('radio')) {
      expect(radio).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('saves a captured shortcut and warns when it holds Ctrl+Alt (AltGr)', async () => {
    const { updates } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(shortcutButton()).toBeEnabled();
    });
    await user.click(shortcutButton());
    await user.keyboard('{Control>}{Alt>}d{/Alt}{/Control}');
    await waitFor(() => {
      expect(updates()).toEqual([{ patch: { dictationShortcut: 'CommandOrControl+Alt+D' } }]);
    });
    expect(screen.getByTestId('dictation-shortcut-status')).toHaveTextContent(
      'Ctrl+Alt is AltGr on many keyboards',
    );
  });

  it('says so when another app holds the shortcut', async () => {
    setup({}, { first: status({ status: 'unavailable' }) });
    await waitFor(() => {
      expect(screen.getByTestId('dictation-shortcut-status')).toHaveTextContent(
        'Another app is using Ctrl+Shift+Space. Choose a different shortcut.',
      );
    });
  });

  it('picks a microphone for dictation without touching the recording microphone', async () => {
    const { updates, vozella } = setup();
    const user = userEvent.setup();
    const select = await screen.findByRole('combobox', { name: 'Microphone' });
    await waitFor(() => {
      expect(select).toHaveTextContent('System default');
    });
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'USB headset' }));
    await waitFor(() => {
      expect(updates()).toEqual([{ patch: { dictationMicrophoneDeviceId: 'usb-1' } }]);
    });
    expect(vozella.inputsOf('audio.microphones.remember')).toEqual([]);
  });

  it('lists the apps playing audio for "One app" and saves the chosen one for dictation only', async () => {
    const { updates, vozella } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(enable()).toBeChecked();
    });
    await user.click(within(sourceGroup()).getByRole('radio', { name: 'One app' }));
    expect(screen.getByText('It must be playing audio when you start dictating.')).toBeVisible();
    const apps = await screen.findByRole('radiogroup', { name: 'App' });
    await user.click(within(apps).getByRole('radio', { name: /Zoom/ }));
    await waitFor(() => {
      expect(updates()).toEqual([
        { patch: { dictationSource: 'app' } },
        { patch: { dictationAppExePath: 'C:\\Zoom\\Zoom.exe', dictationAppName: 'Zoom' } },
      ]);
    });
    expect(vozella.inputsOf('audio.sources.select')).toEqual([]);
  });

  it('keeps the saved app in the list while it is not playing', async () => {
    setup(
      {
        dictationSource: 'app',
        dictationAppExePath: 'C:\\Slack\\slack.exe',
        dictationAppName: 'Slack',
      },
      { apps: [] },
    );
    const apps = await screen.findByRole('radiogroup', { name: 'App' });
    const slack = within(apps).getByRole('radio', { name: /Slack/ });
    expect(slack).toBeChecked();
    expect(within(apps).getByText('Not playing')).toBeInTheDocument();
  });

  it('lists the last dictations, updates them live and copies one', async () => {
    const { vozella } = setup({}, { history: [entry()] });
    const user = userEvent.setup();
    expect(await screen.findByText('hola desde el micrófono')).toBeInTheDocument();
    expect(screen.getByText('Typed in Chrome')).toBeInTheDocument();
    act(() => {
      vozella.emit('dictation.history', {
        entries: [
          entry({
            id: 2,
            text: 'texto guardado',
            atMs: new Date(2026, 10, 30, 14, 7).getTime(),
            appName: 'notepad.exe',
            outcome: 'focus-changed',
          }),
          entry(),
        ],
      });
    });
    expect(screen.getByText('Not typed in Notepad')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy the dictation from 14:07' }));
    await waitFor(() => {
      expect(vozella.inputsOf('summaries.writeClipboard')[0]).toEqual({ text: 'texto guardado' });
    });
  });

  it('says when nothing was dictated yet', async () => {
    setup();
    expect(await screen.findByText('No dictations yet.')).toBeInTheDocument();
  });
});
