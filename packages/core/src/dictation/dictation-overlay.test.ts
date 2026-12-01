import { describe, expect, it } from 'vitest';
import {
  DICTATION_OVERLAY_ERROR_MS,
  DICTATION_OVERLAY_HEIGHT_DIP,
  DICTATION_OVERLAY_MARGIN_DIP,
  DICTATION_OVERLAY_TYPED_MS,
  DICTATION_OVERLAY_WIDTH_DIP,
  dictationOverlayBounds,
  dictationOverlayHold,
  dictationSoundFor,
} from './dictation-overlay';

describe('dictationOverlayHold', () => {
  it('hides at once when nothing runs', () => {
    expect(dictationOverlayHold({ status: 'idle' })).toBe('hidden');
  });

  it('stays while a dictation listens or transcribes', () => {
    expect(dictationOverlayHold({ status: 'listening', source: 'mic', level: 0.4 })).toBe('open');
    expect(dictationOverlayHold({ status: 'transcribing' })).toBe('open');
  });

  it('shows a typed result briefly and an error long enough to read', () => {
    expect(dictationOverlayHold({ status: 'typed', appName: 'chrome.exe' })).toBe(
      DICTATION_OVERLAY_TYPED_MS,
    );
    expect(dictationOverlayHold({ status: 'error', reason: 'nothing-heard', appName: null })).toBe(
      DICTATION_OVERLAY_ERROR_MS,
    );
    expect(DICTATION_OVERLAY_TYPED_MS).toBe(1500);
    expect(DICTATION_OVERLAY_ERROR_MS).toBe(4000);
  });
});

describe('dictationOverlayBounds', () => {
  it('sits centered at the bottom of the work area, above the margin', () => {
    const area = { x: 1920, y: 0, width: 1920, height: 1040 };
    expect(dictationOverlayBounds(area)).toEqual({
      x: 1920 + (1920 - DICTATION_OVERLAY_WIDTH_DIP) / 2,
      y: 1040 - DICTATION_OVERLAY_HEIGHT_DIP - DICTATION_OVERLAY_MARGIN_DIP,
      width: DICTATION_OVERLAY_WIDTH_DIP,
      height: DICTATION_OVERLAY_HEIGHT_DIP,
    });
  });

  it('rounds to whole DIP and stays inside a work area that does not start at zero', () => {
    const bounds = dictationOverlayBounds({ x: -1281, y: 40, width: 1281, height: 700 });
    expect(Number.isInteger(bounds.x)).toBe(true);
    expect(bounds.x).toBeGreaterThanOrEqual(-1281);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(740);
  });

  it('pins to the area origin when the area is smaller than the overlay', () => {
    const bounds = dictationOverlayBounds({ x: 10, y: 20, width: 100, height: 30 });
    expect(bounds).toMatchObject({ x: 10, y: 20 });
  });
});

describe('dictationSoundFor', () => {
  const listening = { status: 'listening', source: 'mic', level: 0 } as const;

  it('plays the start sound when a dictation begins to listen', () => {
    expect(dictationSoundFor({ status: 'idle' }, listening)).toBe('start');
    expect(dictationSoundFor({ status: 'typed', appName: null }, listening)).toBe('start');
    // The overlay page loads on the first dictation, after it already listens.
    expect(dictationSoundFor(null, listening)).toBe('start');
  });

  it('plays the stop sound when listening ends, whatever comes next', () => {
    expect(dictationSoundFor(listening, { status: 'transcribing' })).toBe('stop');
    expect(dictationSoundFor(listening, { status: 'idle' })).toBe('stop');
    expect(
      dictationSoundFor(listening, { status: 'error', reason: 'source-lost', appName: null }),
    ).toBe('stop');
  });

  it('stays quiet for level updates and for states that never listened', () => {
    expect(dictationSoundFor(listening, { ...listening, level: 0.8 })).toBeNull();
    expect(dictationSoundFor(null, { status: 'transcribing' })).toBeNull();
    expect(
      dictationSoundFor(
        { status: 'idle' },
        { status: 'error', reason: 'no-target', appName: null },
      ),
    ).toBeNull();
    expect(
      dictationSoundFor({ status: 'transcribing' }, { status: 'typed', appName: null }),
    ).toBeNull();
  });
});
