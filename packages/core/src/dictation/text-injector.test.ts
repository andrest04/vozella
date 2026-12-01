import { describe, expect, it } from 'vitest';
import {
  fieldHoldReason,
  isBackspaceCount,
  MAX_BACKSPACES,
  typingRefusal,
  type ForegroundTarget,
} from './text-injector';

const notepad: ForegroundTarget = {
  windowHandle: 1001,
  focusHandle: 1002,
  processId: 4242,
  processName: 'notepad.exe',
  isOwnProcess: false,
  menuOpen: false,
  modifiersHeld: false,
  blocked: false,
};

describe('typingRefusal', () => {
  it('accepts a foreign, unblocked window', () => {
    expect(typingRefusal(notepad)).toBeNull();
  });

  it('refuses no window, our own window and an elevated one, in that order', () => {
    expect(typingRefusal(null)).toBe('no-target');
    expect(typingRefusal({ ...notepad, isOwnProcess: true, blocked: true })).toBe('own-window');
    expect(typingRefusal({ ...notepad, blocked: true })).toBe('blocked');
  });

  it('does not refuse for held modifiers or an open menu: those only make typing wait', () => {
    expect(typingRefusal({ ...notepad, modifiersHeld: true, menuOpen: true })).toBeNull();
  });
});

describe('fieldHoldReason', () => {
  const field = { windowHandle: 1001, focusHandle: 1002 };

  it('is null while the same window and control have focus', () => {
    expect(fieldHoldReason(field, notepad)).toBeNull();
  });

  it('is focus-changed for no window, another window or another control', () => {
    expect(fieldHoldReason(field, null)).toBe('focus-changed');
    expect(fieldHoldReason(field, { ...notepad, windowHandle: 2001 })).toBe('focus-changed');
    expect(fieldHoldReason(field, { ...notepad, focusHandle: 3003 })).toBe('focus-changed');
  });

  it('ignores the control when either side does not report one', () => {
    expect(fieldHoldReason({ ...field, focusHandle: null }, notepad)).toBeNull();
    expect(fieldHoldReason(field, { ...notepad, focusHandle: null })).toBeNull();
  });

  it('is own-window before anything else, and blocked for the same field made elevated', () => {
    expect(fieldHoldReason(field, { ...notepad, windowHandle: 9, isOwnProcess: true })).toBe(
      'own-window',
    );
    expect(fieldHoldReason(field, { ...notepad, blocked: true })).toBe('blocked');
  });
});

describe('isBackspaceCount', () => {
  it('accepts zero through the maximum', () => {
    expect(isBackspaceCount(0)).toBe(true);
    expect(isBackspaceCount(7)).toBe(true);
    expect(isBackspaceCount(MAX_BACKSPACES)).toBe(true);
  });

  it('refuses negative, fractional, non-finite and over-the-maximum counts', () => {
    for (const n of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_BACKSPACES + 1]) {
      expect(isBackspaceCount(n)).toBe(false);
    }
  });

  it('matches the native addon cap', () => {
    expect(MAX_BACKSPACES).toBe(1024);
  });
});
