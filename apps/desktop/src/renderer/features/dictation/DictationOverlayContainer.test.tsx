// @vitest-environment jsdom
import type { AppSettingsDto, DictationStatusDto } from '@vozella/contracts';
import { DICTATION_OVERLAY_TYPED_MS, DICTATION_OVERLAY_ERROR_MS } from '@vozella/core';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import { installVozella, type VozellaMock } from '../../test-support/vozella-mock';
import { DictationOverlayContainer } from './DictationOverlayContainer';
import type { DictationSoundPlayer } from './dictation-sounds';

const status = (
  state: DictationStatusDto['state'],
  hold?: DictationStatusDto['hold'],
): DictationStatusDto => ({
  state,
  shortcut: { status: 'registered', accelerator: 'CommandOrControl+Shift+Space' },
  ...(hold ? { hold } : {}),
});

const listening = (level = 0.2, hold: DictationStatusDto['hold'] = 'latched') =>
  status({ status: 'listening', source: 'mic', level }, hold);

function setup(initial: DictationStatusDto, soundsOn = true) {
  const vozella: VozellaMock = installVozella({
    'dictation.getStatus': () => initial,
    'settings.get': () => ({ dictationSoundsEnabled: soundsOn }) as AppSettingsDto,
  });
  const played: string[] = [];
  const sounds: DictationSoundPlayer = { play: (sound) => played.push(sound) };
  render(
    <I18nProvider initialLocale="en">
      <DictationOverlayContainer sounds={sounds} />
    </I18nProvider>,
  );
  const emit = (next: DictationStatusDto): void => {
    act(() => {
      vozella.emit('dictation.state', next);
    });
  };
  return { vozella, played, emit };
}

const politeRegion = (): HTMLElement => screen.getByRole('status');
const alertRegion = (): HTMLElement => screen.getByRole('alert');
const capsule = (): HTMLElement | null => document.querySelector('[data-overlay-capsule]');

describe('DictationOverlayContainer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws nothing while idle', async () => {
    setup(status({ status: 'idle' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(capsule()).toBeNull();
    expect(politeRegion()).toHaveTextContent('');
  });

  it('shows listening with the stop shortcut and Esc, and says the source once', async () => {
    const { emit } = setup(listening());
    expect(await screen.findByText('Listening')).toBeInTheDocument();
    expect(capsule()).toHaveTextContent(/Stop\s*Ctrl\s*\+\s*Shift\s*\+\s*Space/);
    expect(capsule()).toHaveTextContent(/Cancel\s*Esc/);
    expect(politeRegion()).toHaveTextContent('Listening to your microphone');
    const announced = politeRegion().textContent;
    emit(listening(0.9));
    expect(politeRegion().textContent).toBe(announced);
    expect(alertRegion()).toHaveTextContent('');
  });

  it('says to let go while the shortcut is held, and to press it once it keeps listening', async () => {
    const { emit } = setup(listening(0.2, 'held'));
    expect(await screen.findByText('Release to stop')).toBeInTheDocument();
    expect(capsule()).not.toHaveTextContent(/Stop\s*Ctrl/);
    expect(capsule()).toHaveTextContent(/Cancel\s*Esc/);
    emit(listening(0.4, 'latched'));
    expect(capsule()).toHaveTextContent(/Stop\s*Ctrl\s*\+\s*Shift\s*\+\s*Space/);
    expect(screen.queryByText('Release to stop')).toBeNull();
  });

  it('hides the visible capsule from screen readers, which hear the live regions instead', async () => {
    setup(listening());
    await screen.findByText('Listening');
    expect(capsule()).toHaveAttribute('aria-hidden', 'true');
  });

  it('says transcribing, then the app the text went to, and fades out after the hold', async () => {
    const { emit } = setup(listening());
    await screen.findByText('Listening');
    emit(status({ status: 'transcribing' }));
    expect(capsule()).toHaveTextContent('Transcribing');
    expect(politeRegion()).toHaveTextContent('Transcribing');
    emit(status({ status: 'typed', appName: 'chrome.exe' }));
    expect(politeRegion()).toHaveTextContent('Typed in Chrome');
    expect(capsule()).toHaveAttribute('data-phase', 'in');
    act(() => {
      vi.advanceTimersByTime(DICTATION_OVERLAY_TYPED_MS);
    });
    expect(capsule()).toHaveAttribute('data-phase', 'out');
  });

  it('announces an error assertively and keeps it for the longer hold', async () => {
    const { emit } = setup(status({ status: 'idle' }));
    await act(async () => {
      await Promise.resolve();
    });
    emit(status({ status: 'error', reason: 'blocked', appName: 'regedit.exe' }));
    expect(alertRegion()).toHaveTextContent("Can't type into apps running as administrator");
    expect(politeRegion()).toHaveTextContent('');
    act(() => {
      vi.advanceTimersByTime(DICTATION_OVERLAY_TYPED_MS);
    });
    expect(capsule()).toHaveAttribute('data-phase', 'in');
    act(() => {
      vi.advanceTimersByTime(DICTATION_OVERLAY_ERROR_MS - DICTATION_OVERLAY_TYPED_MS);
    });
    expect(capsule()).toHaveAttribute('data-phase', 'out');
  });

  it('a new dictation brings the capsule back after a faded result', async () => {
    const { emit } = setup(status({ status: 'typed', appName: null }));
    await vi.waitFor(() => {
      expect(capsule()).toHaveTextContent('Typed in the app');
    });
    act(() => {
      vi.advanceTimersByTime(DICTATION_OVERLAY_TYPED_MS);
    });
    emit(listening());
    expect(capsule()).toHaveAttribute('data-phase', 'in');
  });

  it('plays the start and stop sounds when they are on', async () => {
    const { emit, played } = setup(status({ status: 'idle' }));
    await act(async () => {
      await Promise.resolve();
    });
    emit(listening());
    await vi.waitFor(() => {
      expect(played).toEqual(['start']);
    });
    emit(listening(0.7));
    emit(status({ status: 'transcribing' }));
    expect(played).toEqual(['start', 'stop']);
  });

  it('stays silent when the sounds are off in Settings', async () => {
    const { emit, played, vozella } = setup(status({ status: 'idle' }), false);
    await act(async () => {
      await Promise.resolve();
    });
    emit(listening());
    await vi.waitFor(() => {
      expect(vozella.inputsOf('settings.get')).toHaveLength(1);
    });
    emit(status({ status: 'idle' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(played).toEqual([]);
  });
});
