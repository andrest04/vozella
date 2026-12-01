import type { DictationSound } from '@vozella/core';

/** Plays the start and stop cues of a dictation. */
export interface DictationSoundPlayer {
  play(sound: DictationSound): void;
}

/** Two short sine notes: rising to start, falling to stop. Quiet enough to sit under speech. */
const NOTES: Readonly<Record<DictationSound, readonly [number, number]>> = {
  start: [587.33, 880],
  stop: [880, 587.33],
};
const NOTE_SECONDS = 0.07;
const GAP_SECONDS = 0.02;
const PEAK_GAIN = 0.05;

/**
 * The cues, made with WebAudio so no sound file ships. The overlay window allows audio without a
 * user gesture (it can never be clicked). Where WebAudio is missing, nothing plays.
 */
export function createToneSounds(): DictationSoundPlayer {
  let context: AudioContext | null = null;
  const contextOf = (): AudioContext | null => {
    if (typeof AudioContext === 'undefined') return null;
    context ??= new AudioContext();
    return context;
  };
  return {
    play(sound) {
      const audio = contextOf();
      if (!audio) return;
      if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
      const startAt = audio.currentTime + 0.01;
      NOTES[sound].forEach((frequency, index) => {
        const at = startAt + index * (NOTE_SECONDS + GAP_SECONDS);
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, at);
        // A soft attack and an exponential tail, so the note never clicks.
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(PEAK_GAIN, at + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_SECONDS);
        oscillator.connect(gain).connect(audio.destination);
        oscillator.start(at);
        oscillator.stop(at + NOTE_SECONDS + 0.01);
      });
    },
  };
}
