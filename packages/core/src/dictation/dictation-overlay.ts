import { clamp, type Rect } from '../meeting-detection/popup-placement';
import type { DictationState } from './dictation-controller';

/**
 * The dictation overlay: a small capsule that floats at the bottom center of the screen while a
 * dictation runs, and briefly after it ends. Pure rules shared by the window (main) and the page.
 */

/** The overlay window, in DIP: the capsule plus a transparent gutter for its shadow. */
export const DICTATION_OVERLAY_WIDTH_DIP = 560;
export const DICTATION_OVERLAY_HEIGHT_DIP = 88;
/** Space between the window and the bottom of the work area (above the taskbar). */
export const DICTATION_OVERLAY_MARGIN_DIP = 24;
/** How long "Typed in …" stays: long enough to notice, short enough not to linger. */
export const DICTATION_OVERLAY_TYPED_MS = 1500;
/** How long an error stays: long enough to read a sentence. */
export const DICTATION_OVERLAY_ERROR_MS = 4000;
/** The page fades the capsule out over this long before the window hides. */
export const DICTATION_OVERLAY_FADE_MS = 150;

/** `hidden`: gone now. `open`: stays while the state lasts. A number: shown, then gone after it. */
export type DictationOverlayHold = 'hidden' | 'open' | number;

export function dictationOverlayHold(state: DictationState): DictationOverlayHold {
  switch (state.status) {
    case 'idle':
      return 'hidden';
    case 'listening':
    case 'transcribing':
      return 'open';
    case 'typed':
      return DICTATION_OVERLAY_TYPED_MS;
    case 'error':
      return DICTATION_OVERLAY_ERROR_MS;
  }
}

/** Bottom center of the work area, inset by the margin, kept inside it. */
export function dictationOverlayBounds(area: Rect): Rect {
  const width = DICTATION_OVERLAY_WIDTH_DIP;
  const height = DICTATION_OVERLAY_HEIGHT_DIP;
  const { x, y } = clamp(
    area.x + Math.round((area.width - width) / 2),
    area.y + area.height - height - DICTATION_OVERLAY_MARGIN_DIP,
    width,
    height,
    area,
  );
  return { x, y, width, height };
}

export type DictationSound = 'start' | 'stop';

/**
 * The sound a change of state plays: `start` when listening begins, `stop` when it ends (stopped,
 * cancelled or failed). Level updates and states that never listened are silent. `previous` is
 * null before the page knew any state.
 */
export function dictationSoundFor(
  previous: DictationState | null,
  next: DictationState,
): DictationSound | null {
  const wasListening = previous?.status === 'listening';
  const isListening = next.status === 'listening';
  if (isListening && !wasListening) return 'start';
  if (wasListening && !isListening) return 'stop';
  return null;
}
