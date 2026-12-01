import type { NativeKeyChord } from './addon';

type ModifierName = 'ctrl' | 'alt' | 'shift' | 'win';

const MODIFIERS: ReadonlyMap<string, ModifierName> = new Map<string, ModifierName>([
  ['commandorcontrol', 'ctrl'],
  ['cmdorctrl', 'ctrl'],
  ['control', 'ctrl'],
  ['ctrl', 'ctrl'],
  ['alt', 'alt'],
  ['option', 'alt'],
  ['shift', 'shift'],
  ['super', 'win'],
  ['meta', 'win'],
  ['command', 'win'],
  ['cmd', 'win'],
]);

/** Named Electron accelerator keys and their Windows virtual-key codes. */
const NAMED_KEYS: ReadonlyMap<string, number> = new Map([
  ['space', 0x20],
  ['tab', 0x09],
  ['backspace', 0x08],
  ['delete', 0x2e],
  ['insert', 0x2d],
  ['return', 0x0d],
  ['enter', 0x0d],
  ['up', 0x26],
  ['down', 0x28],
  ['left', 0x25],
  ['right', 0x27],
  ['home', 0x24],
  ['end', 0x23],
  ['pageup', 0x21],
  ['pagedown', 0x22],
]);

const F1 = 0x70;
const NUMPAD0 = 0x60;

/**
 * The virtual-key code of an accelerator key. Letters, digits, F1–F24, numpad digits and the
 * named keys above. Punctuation is refused because its key depends on the keyboard layout,
 * and Esc because it cancels dictation.
 */
function keyCodeOf(part: string): number | null {
  if (/^[a-z]$/.test(part) || /^[0-9]$/.test(part)) return part.toUpperCase().charCodeAt(0);
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(part);
  if (fn) return F1 + Number(fn[1]) - 1;
  const numpad = /^num([0-9])$/.exec(part);
  if (numpad) return NUMPAD0 + Number(numpad[1]);
  return NAMED_KEYS.get(part) ?? null;
}

const isFunctionKey = (keyCode: number): boolean => keyCode >= F1 && keyCode < F1 + 24;

/**
 * Reads an Electron accelerator into the chord the Windows key hook holds, or null when it
 * cannot be held: no main key or more than one, an unknown key, or a key that would type a
 * character in every app because neither Ctrl, Alt nor Win is part of it (function keys can
 * be held alone). Case and spaces around the parts do not matter.
 */
export function parseKeyChord(accelerator: string): NativeKeyChord | null {
  const chord = { keyCode: 0, ctrl: false, alt: false, shift: false, win: false };
  for (const raw of accelerator.split('+')) {
    const part = raw.trim().toLowerCase();
    const modifier = MODIFIERS.get(part);
    if (modifier) {
      chord[modifier] = true;
      continue;
    }
    const keyCode = keyCodeOf(part);
    if (keyCode === null || chord.keyCode !== 0) return null;
    chord.keyCode = keyCode;
  }
  if (chord.keyCode === 0) return null;
  if (!chord.ctrl && !chord.alt && !chord.win && !isFunctionKey(chord.keyCode)) return null;
  return chord;
}
