/**
 * The window that would receive typed keys right now. Typing goes to whatever has focus, so the
 * caller compares this against the target it armed before every line.
 */
export interface ForegroundTarget {
  readonly windowHandle: number;
  /** The focused control inside the foreground window's thread; null when none is reported. */
  readonly focusHandle: number | null;
  readonly processId: number;
  /** Executable file name, such as `notepad.exe`; null when the process cannot be queried. */
  readonly processName: string | null;
  /** The foreground window belongs to this app, which must never type into itself. */
  readonly isOwnProcess: boolean;
  /** A menu is open: typed keys would pick menu items instead of reaching the field. */
  readonly menuOpen: boolean;
  /** Shift, Ctrl, Alt or Win is held: typed keys would turn into shortcuts. */
  readonly modifiersHeld: boolean;
  /**
   * The target runs at a higher integrity level (an admin window) or could not be checked.
   * Windows drops the keys silently in that case (UIPI) and still reports them as sent.
   */
  readonly blocked: boolean;
}

/** Key events delivered versus the number needed; fewer means the line was cut off. */
export interface TypeTextResult {
  readonly sent: number;
  readonly expected: number;
}

/** Why there is nothing safe to type into: no window, this app's own, or an elevated one. */
export type TypingRefusal = 'no-target' | 'own-window' | 'blocked';

/** The refusal for a target about to be typed into, or null when it can be. */
export function typingRefusal(target: ForegroundTarget | null): TypingRefusal | null {
  if (target === null) return 'no-target';
  if (target.isOwnProcess) return 'own-window';
  if (target.blocked) return 'blocked';
  return null;
}

/** The field typing was aimed at: its window and, when reported, its focused control. */
export interface TypingField {
  readonly windowHandle: number;
  readonly focusHandle: number | null;
}

/** Why typing must wait: keys would land somewhere other than the field it was aimed at. */
export type FieldHoldReason = 'focus-changed' | 'own-window' | 'blocked';

/**
 * Null when `current` is still the field typing was aimed at; otherwise why it is not. The
 * control is compared only when both sides report one.
 */
export function fieldHoldReason(
  field: TypingField,
  current: ForegroundTarget | null,
): FieldHoldReason | null {
  if (current === null) return 'focus-changed';
  if (current.isOwnProcess) return 'own-window';
  if (current.windowHandle !== field.windowHandle) return 'focus-changed';
  if (
    field.focusHandle !== null &&
    current.focusHandle !== null &&
    current.focusHandle !== field.focusHandle
  ) {
    return 'focus-changed';
  }
  if (current.blocked) return 'blocked';
  return null;
}

/** Types text into the focused field of another app. Never uses the clipboard. */
export interface TextInjectorPort {
  /** Null when no window is in the foreground. */
  foregroundTarget(): ForegroundTarget | null;
  /**
   * Types one line in a single OS call, so the user's own keystrokes cannot interleave with it.
   * Control characters are typed as spaces: a line never presses Enter or Tab.
   */
  typeText(text: string): TypeTextResult;
}
