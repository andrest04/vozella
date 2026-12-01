import {
  DICTATION_OVERLAY_FADE_MS,
  dictationOverlayHold,
  type DictationState,
} from '@vozella/core';

/** The overlay window as the controller drives it (`DictationOverlayWindow` in the app). */
export interface DictationOverlayWindowPort {
  /** Shows without focus; a no-op while it is visible. */
  show(): void;
  hide(): void;
  isVisible(): boolean;
  dispose(): void;
}

export interface DictationOverlayTimers {
  /** Runs `run` after `ms`; the returned function cancels it. */
  after(ms: number, run: () => void): () => void;
}

export interface DictationOverlayDeps {
  readonly window: DictationOverlayWindowPort;
  readonly timers: DictationOverlayTimers;
}

/**
 * When the overlay window is on screen: from the first press while a dictation listens or
 * transcribes, a short while for a typed result or an error, and not at all after Esc. The page
 * draws the state itself from `dictation.state`; this only shows and hides the window.
 */
export class DictationOverlay {
  private cancelHide: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: DictationOverlayDeps) {}

  onState(state: DictationState): void {
    if (this.disposed) return;
    const hold = dictationOverlayHold(state);
    this.clearHide();
    if (hold === 'hidden') {
      if (this.deps.window.isVisible()) this.deps.window.hide();
      return;
    }
    if (!this.deps.window.isVisible()) this.deps.window.show();
    if (hold === 'open') return;
    // The page fades the capsule out when the hold ends; the window goes once the fade is over.
    this.cancelHide = this.deps.timers.after(hold + DICTATION_OVERLAY_FADE_MS, () => {
      this.cancelHide = null;
      this.deps.window.hide();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHide();
    this.deps.window.dispose();
  }

  private clearHide(): void {
    this.cancelHide?.();
    this.cancelHide = null;
  }
}
