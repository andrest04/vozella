import type { DictationStateDto } from '@vozella/contracts';
import { dictationOverlayHold, dictationSoundFor } from '@vozella/core';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n/I18nProvider';
import { DictationOverlayView } from './DictationOverlayView';
import { createToneSounds, type DictationSoundPlayer } from './dictation-sounds';
import { dictationOverlayModel } from './overlay-model';
import { acceleratorKeys } from './shortcut-keys';
import { useDictationStatus } from './use-dictation-status';

/** Everything about a state except its level: a new key restarts the hold and the fade. */
function stateKey(state: DictationStateDto | null): string {
  if (state === null) return 'none';
  switch (state.status) {
    case 'listening':
      return `listening:${state.source}`;
    case 'typed':
      return `typed:${state.appName ?? ''}`;
    case 'error':
      return `error:${state.reason}:${state.appName ?? ''}`;
    default:
      return state.status;
  }
}

const defaultSounds = createToneSounds();

export interface DictationOverlayContainerProps {
  /** The start and stop cues; tests pass a recorder. */
  readonly sounds?: DictationSoundPlayer;
}

/**
 * The overlay page: draws `dictation.state`, fades a typed result or an error out when its hold
 * ends (main hides the window right after), and plays the start and stop cues when Settings
 * has them on. It never asks for focus and has nothing to click.
 */
export function DictationOverlayContainer({
  sounds = defaultSounds,
}: DictationOverlayContainerProps) {
  const t = useT();
  const status = useDictationStatus();
  const state = status?.state ?? null;
  // Each new state (not each level) starts a new showing; its hold may end in a fade.
  const key = stateKey(state);
  const [showing, setShowing] = useState({ key, serial: 0 });
  if (showing.key !== key) setShowing({ key, serial: showing.serial + 1 });
  const [faded, setFaded] = useState(-1);
  const hold = state ? dictationOverlayHold(state) : 'hidden';
  const serial = showing.serial;

  useEffect(() => {
    if (typeof hold !== 'number') return;
    const timer = window.setTimeout(() => {
      setFaded(serial);
    }, hold);
    return () => {
      window.clearTimeout(timer);
    };
  }, [serial, hold]);

  const previous = useRef<DictationStateDto | null>(null);
  const soundsOn = useRef(false);
  useEffect(() => {
    if (state === null) return;
    const sound = dictationSoundFor(previous.current, state);
    previous.current = state;
    if (sound === 'stop') {
      if (soundsOn.current) sounds.play('stop');
      return;
    }
    if (sound !== 'start') return;
    // Read on every start, so a change in Settings counts from the next dictation.
    window.vozella
      .invoke('settings.get', {})
      .then((settings) => {
        soundsOn.current = settings.dictationSoundsEnabled;
        // A dictation that already ended (a quick Esc) gets no late start cue.
        if (soundsOn.current && previous.current?.status === 'listening') sounds.play('start');
      })
      .catch(() => undefined);
  }, [state, sounds]);

  const model = state ? dictationOverlayModel(state, t, status?.hold) : null;
  return (
    <DictationOverlayView
      model={model}
      phase={faded === serial ? 'out' : 'in'}
      stopKeys={status ? acceleratorKeys(status.shortcut.accelerator) : []}
      labels={{
        stop: t('Ui_DictationStopHint'),
        release: t('Ui_DictationReleaseHint'),
        cancel: t('Ui_DictationCancelHint'),
      }}
    />
  );
}
