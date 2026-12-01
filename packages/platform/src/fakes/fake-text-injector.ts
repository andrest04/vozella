import {
  graphemes,
  isBackspaceCount,
  type ForegroundTarget,
  type TextInjectorPort,
  type TypeTextResult,
  type TypingEdit,
} from '@vozella/core';

/** A foreign, unblocked Notepad with a focused edit control. */
export const FAKE_NOTEPAD_TARGET: ForegroundTarget = {
  windowHandle: 1001,
  focusHandle: 1002,
  processId: 4242,
  processName: 'notepad.exe',
  isOwnProcess: false,
  menuOpen: false,
  modifiersHeld: false,
  blocked: false,
};

/**
 * Fake: records every typed string and replacement, types nothing, and keeps the text the
 * focused field would hold. The result counts two key events per Backspace and UTF-16 unit, as
 * the real injector does; set `respond` to simulate a short count for `typeText`.
 */
export class FakeTextInjector implements TextInjectorPort {
  readonly typed: string[] = [];

  /** Every non-empty `replaceText` call, in order. */
  readonly replacements: TypingEdit[] = [];

  /**
   * The text the focused field holds: typed text appended, replacements applied with one
   * grapheme erased per Backspace. A test may reset it.
   */
  fieldText = '';

  /** The current foreground window; null means no window is in the foreground. */
  target: ForegroundTarget | null = FAKE_NOTEPAD_TARGET;

  /** Overrides the result of each non-empty `typeText` call. */
  respond: ((text: string) => TypeTextResult) | null = null;

  foregroundTarget(): ForegroundTarget | null {
    return this.target;
  }

  typeText(text: string): TypeTextResult {
    // The real injector makes no OS call for an empty string, so there is nothing to record.
    if (text === '') return { sent: 0, expected: 0 };
    this.typed.push(text);
    this.fieldText += text;
    if (this.respond) return this.respond(text);
    const expected = text.length * 2;
    return { sent: expected, expected };
  }

  replaceText(backspaces: number, text: string): TypeTextResult {
    if (!isBackspaceCount(backspaces)) {
      throw new RangeError(`cannot press ${String(backspaces)} backspaces`);
    }
    if (backspaces === 0 && text === '') return { sent: 0, expected: 0 };
    this.replacements.push({ backspaces, text });
    // A field erases nothing before its start, so extra Backspaces only empty it.
    const kept = graphemes(this.fieldText);
    this.fieldText = kept.slice(0, Math.max(0, kept.length - backspaces)).join('') + text;
    const expected = (backspaces + text.length) * 2;
    return { sent: expected, expected };
  }
}
