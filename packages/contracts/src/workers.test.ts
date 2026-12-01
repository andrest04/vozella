import { describe, expect, it } from 'vitest';
import { asrRecognizerSettingsSchema } from './workers';

const settings = (latency: string) => ({
  modelPath: 'C:/models/nemotron.gguf',
  binDirectory: 'C:/nemo/bin',
  gpu: -1,
  diarizationModelPath: null,
  geometry: {
    chunkFrames: 6,
    rightContextFrames: 7,
    leftContextFrames: -1,
    fifoFrames: 188,
    speakerCacheFrames: 188,
    updatePeriodFrames: 144,
  },
  latency,
});

describe('asrRecognizerSettingsSchema', () => {
  it.each(['live', 'offline', 'dictation'])('accepts the %s latency profile', (latency) => {
    expect(asrRecognizerSettingsSchema.safeParse(settings(latency)).success).toBe(true);
  });

  it('refuses a latency profile the worker does not know', () => {
    expect(asrRecognizerSettingsSchema.safeParse(settings('instant')).success).toBe(false);
  });
});
