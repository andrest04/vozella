/**
 * What a held shortcut reports. `down`: the whole chord is pressed (once per hold, auto-repeat
 * never repeats it). `up`: its key or one of its modifiers was released. `escape`: Esc was
 * pressed while escape capture is on.
 */
export type HoldKeyEvent = 'down' | 'up' | 'escape';

/** A shortcut being watched for press and release. */
export interface HoldKeySession {
  /** Watches another accelerator from now on. Throws when it cannot be held or after `stop`. */
  setAccelerator(accelerator: string): void;
  /** While on, Esc reports `escape` and never reaches the app in front. Off at start. */
  setEscapeCapture(on: boolean): void;
  /** Stops watching. Idempotent; no event is reported once it returns. */
  stop(): void;
}

/**
 * Hold-to-talk: reports when a global shortcut goes down and comes back up, which a plain
 * global shortcut cannot. While the chord is held its key never reaches the app in front, and
 * its modifiers are released for that app, so text can be typed during the hold.
 */
export interface HoldKeyPort {
  /**
   * Starts watching an Electron accelerator such as `CommandOrControl+Shift+Space` or `F9`.
   * Throws when the accelerator cannot be held (no key, Esc, punctuation, or a key that types
   * a character without Ctrl, Alt or Win) or the OS refuses the hook.
   */
  start(accelerator: string, onEvent: (event: HoldKeyEvent) => void): HoldKeySession;
}
