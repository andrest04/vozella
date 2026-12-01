import { describe, expect, it } from 'vitest';
import { acceleratorFromKeys, acceleratorKeys, usesAltGr } from './shortcut-keys';

describe('acceleratorKeys', () => {
  it('shows CommandOrControl as Ctrl on Windows', () => {
    expect(acceleratorKeys('CommandOrControl+Alt+Space')).toEqual(['Ctrl', 'Alt', 'Space']);
    expect(acceleratorKeys('CmdOrCtrl+Shift+K')).toEqual(['Ctrl', 'Shift', 'K']);
  });

  it('shows Super as Win and keeps other keys, ignoring blanks', () => {
    expect(acceleratorKeys('Super+Alt+f5')).toEqual(['Win', 'Alt', 'F5']);
    expect(acceleratorKeys(' Control + Up ')).toEqual(['Ctrl', 'Up']);
    expect(acceleratorKeys('')).toEqual([]);
  });
});

describe('acceleratorFromKeys', () => {
  const press = (code: string, mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', boolean>>) =>
    acceleratorFromKeys({
      code,
      key: code,
      ctrlKey: mods.ctrl ?? false,
      altKey: mods.alt ?? false,
      shiftKey: mods.shift ?? false,
      metaKey: mods.meta ?? false,
    });

  it('builds an Electron accelerator with the modifiers in a fixed order', () => {
    expect(press('Space', { ctrl: true, alt: true })).toEqual({
      kind: 'accelerator',
      value: 'CommandOrControl+Alt+Space',
    });
    expect(press('KeyK', { shift: true, ctrl: true })).toEqual({
      kind: 'accelerator',
      value: 'CommandOrControl+Shift+K',
    });
    expect(press('Digit7', { meta: true })).toEqual({ kind: 'accelerator', value: 'Super+7' });
    expect(press('F9', { alt: true })).toEqual({ kind: 'accelerator', value: 'Alt+F9' });
    expect(press('ArrowUp', { alt: true })).toEqual({ kind: 'accelerator', value: 'Alt+Up' });
  });

  it('cancels on Escape without modifiers', () => {
    expect(press('Escape', {})).toEqual({ kind: 'cancel' });
  });

  it('waits while only modifiers are down', () => {
    expect(press('ControlLeft', { ctrl: true })).toEqual({ kind: 'waiting' });
    expect(press('AltRight', { alt: true, ctrl: true })).toEqual({ kind: 'waiting' });
  });

  it('refuses a key without Ctrl, Alt or Win; Shift alone does not count', () => {
    expect(press('KeyA', {})).toEqual({ kind: 'needs-modifier' });
    expect(press('KeyA', { shift: true })).toEqual({ kind: 'needs-modifier' });
    expect(press('Space', {})).toEqual({ kind: 'needs-modifier' });
  });

  it('refuses keys an accelerator cannot name safely', () => {
    expect(press('Semicolon', { ctrl: true })).toEqual({ kind: 'unsupported' });
    expect(press('Tab', { alt: true })).toEqual({ kind: 'unsupported' });
  });
});

describe('usesAltGr', () => {
  it('flags Ctrl with Alt, which many keyboards type as AltGr', () => {
    expect(usesAltGr('CommandOrControl+Alt+Space')).toBe(true);
    expect(usesAltGr('Alt+Control+Shift+K')).toBe(true);
    expect(usesAltGr('CmdOrCtrl+Option+D')).toBe(true);
  });

  it('leaves other combinations alone', () => {
    expect(usesAltGr('CommandOrControl+Shift+Space')).toBe(false);
    expect(usesAltGr('Alt+F9')).toBe(false);
    expect(usesAltGr('Super+Alt+D')).toBe(false);
  });
});
