import { describe, expect, it } from 'vitest';
import { parseKeyChord } from './key-chord';

const chord = (keyCode: number, mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'win', true>>) => ({
  keyCode,
  ctrl: mods.ctrl ?? false,
  alt: mods.alt ?? false,
  shift: mods.shift ?? false,
  win: mods.win ?? false,
});

describe('parseKeyChord', () => {
  it.each([
    ['CommandOrControl+Shift+Space', chord(0x20, { ctrl: true, shift: true })],
    ['Ctrl+Space', chord(0x20, { ctrl: true })],
    ['F9', chord(0x78, {})],
    ['Alt+Z', chord(0x5a, { alt: true })],
    ['CmdOrCtrl+Alt+Shift+Super+A', chord(0x41, { ctrl: true, alt: true, shift: true, win: true })],
    ['Control+7', chord(0x37, { ctrl: true })],
    ['Meta+F1', chord(0x70, { win: true })],
    ['Shift+F24', chord(0x87, { shift: true })],
    ['Ctrl+num5', chord(0x65, { ctrl: true })],
    ['Ctrl+Up', chord(0x26, { ctrl: true })],
    ['Alt+PageDown', chord(0x22, { alt: true })],
    ['Ctrl+Return', chord(0x0d, { ctrl: true })],
    ['Ctrl+Backspace', chord(0x08, { ctrl: true })],
  ])('reads %s', (accelerator, expected) => {
    expect(parseKeyChord(accelerator)).toEqual(expected);
  });

  it('ignores case and spaces around the parts', () => {
    expect(parseKeyChord(' commandorcontrol + shift + space ')).toEqual(
      chord(0x20, { ctrl: true, shift: true }),
    );
  });

  it.each([
    ['', 'nothing'],
    ['Ctrl+Shift', 'no main key'],
    ['Ctrl+A+B', 'two main keys'],
    ['Escape', 'Esc cancels dictation'],
    ['Ctrl+Esc', 'Esc cancels dictation'],
    ['A', 'a letter alone types'],
    ['Space', 'Space alone types'],
    ['Shift+A', 'Shift alone still types'],
    ['Ctrl+;', 'punctuation depends on the layout'],
    ['Ctrl+Plus', 'punctuation depends on the layout'],
    ['AltGr+E', 'AltGr is a character key'],
    ['F25', 'no such key'],
    ['Ctrl+', 'empty part'],
  ])('refuses %j (%s)', (accelerator) => {
    expect(parseKeyChord(accelerator)).toBeNull();
  });
});
