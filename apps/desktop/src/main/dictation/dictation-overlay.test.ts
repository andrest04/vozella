import {
  DICTATION_OVERLAY_ERROR_MS,
  DICTATION_OVERLAY_FADE_MS,
  DICTATION_OVERLAY_TYPED_MS,
  type DictationState,
} from '@vozella/core';
import { describe, expect, it } from 'vitest';
import { DictationOverlay, type DictationOverlayWindowPort } from './dictation-overlay';

function setup() {
  const calls: string[] = [];
  let visible = false;
  const window: DictationOverlayWindowPort = {
    show: () => {
      calls.push('show');
      visible = true;
    },
    hide: () => {
      calls.push('hide');
      visible = false;
    },
    isVisible: () => visible,
    dispose: () => {
      calls.push('dispose');
      visible = false;
    },
  };
  const pending: { at: number; run: () => void; cancelled: boolean }[] = [];
  let now = 0;
  const overlay = new DictationOverlay({
    window,
    timers: {
      after: (ms, run) => {
        const timer = { at: now + ms, run, cancelled: false };
        pending.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const timer of pending.splice(0)) {
      if (timer.cancelled) continue;
      if (timer.at <= now) timer.run();
      else pending.push(timer);
    }
  };
  return { overlay, calls, advance, isVisible: () => visible };
}

const listening = (level = 0): DictationState => ({ status: 'listening', source: 'mic', level });

describe('DictationOverlay', () => {
  it('creates nothing and shows nothing before a dictation', () => {
    const { overlay, calls } = setup();
    overlay.onState({ status: 'idle' });
    expect(calls).toEqual([]);
  });

  it('shows once when a dictation listens, not again on every level', () => {
    const { overlay, calls } = setup();
    overlay.onState(listening());
    overlay.onState(listening(0.3));
    overlay.onState(listening(0.6));
    overlay.onState({ status: 'transcribing' });
    expect(calls).toEqual(['show']);
  });

  it('hides a typed result after its hold plus the fade', () => {
    const { overlay, advance, isVisible } = setup();
    overlay.onState(listening());
    overlay.onState({ status: 'typed', appName: 'chrome.exe' });
    advance(DICTATION_OVERLAY_TYPED_MS + DICTATION_OVERLAY_FADE_MS - 1);
    expect(isVisible()).toBe(true);
    advance(1);
    expect(isVisible()).toBe(false);
  });

  it('shows an error refused at the first press, then hides it after its hold', () => {
    const { overlay, advance, isVisible, calls } = setup();
    overlay.onState({ status: 'error', reason: 'no-target', appName: null });
    expect(calls).toEqual(['show']);
    advance(DICTATION_OVERLAY_ERROR_MS + DICTATION_OVERLAY_FADE_MS);
    expect(isVisible()).toBe(false);
  });

  it('keeps the overlay when a new dictation starts before the last result hid', () => {
    const { overlay, advance, isVisible } = setup();
    overlay.onState({ status: 'typed', appName: null });
    advance(500);
    overlay.onState(listening());
    advance(DICTATION_OVERLAY_TYPED_MS + DICTATION_OVERLAY_FADE_MS);
    expect(isVisible()).toBe(true);
  });

  it('hides at once on Esc', () => {
    const { overlay, isVisible } = setup();
    overlay.onState(listening());
    overlay.onState({ status: 'idle' });
    expect(isVisible()).toBe(false);
  });

  it('closes the window on dispose and ignores later states', () => {
    const { overlay, calls, advance } = setup();
    overlay.onState({ status: 'typed', appName: null });
    overlay.dispose();
    advance(10_000);
    overlay.onState(listening());
    expect(calls).toEqual(['show', 'dispose']);
  });
});
