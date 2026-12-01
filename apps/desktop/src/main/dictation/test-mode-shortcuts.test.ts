import { describe, expect, it, vi } from 'vitest';
import {
  DICTATION_SHORTCUT_OPT_IN_ENV,
  DICTATION_SHORTCUT_PROBE_KEY,
  dictationHoldsOsShortcuts,
  dictationShortcutRegistry,
  InMemoryShortcutRegistry,
  type DictationShortcutProbe,
} from './test-mode-shortcuts';

const osRegistry = () => ({ register: vi.fn(() => true), unregister: vi.fn() });

describe('dictationHoldsOsShortcuts', () => {
  it('holds them in the app and in development', () => {
    expect(dictationHoldsOsShortcuts('production', {})).toBe(true);
    expect(dictationHoldsOsShortcuts('development', {})).toBe(true);
  });

  it('an automated run holds none unless a spec opts in', () => {
    expect(dictationHoldsOsShortcuts('test', {})).toBe(false);
    expect(dictationHoldsOsShortcuts('test', { [DICTATION_SHORTCUT_OPT_IN_ENV]: '0' })).toBe(false);
    expect(dictationHoldsOsShortcuts('test', { [DICTATION_SHORTCUT_OPT_IN_ENV]: '1' })).toBe(true);
  });
});

describe('dictationShortcutRegistry', () => {
  it('outside test mode it is the OS registry, and no probe is installed', () => {
    const os = osRegistry();
    const target: Record<string, unknown> = {};
    expect(dictationShortcutRegistry('development', {}, os, target)).toBe(os);
    expect(target).toEqual({});
  });

  it('an opted-in test run gets the OS registry too', () => {
    const os = osRegistry();
    const env = { [DICTATION_SHORTCUT_OPT_IN_ENV]: '1' };
    expect(dictationShortcutRegistry('test', env, os, {})).toBe(os);
  });

  it('a test run keeps the shortcuts in memory, never asks Windows, and lets the e2e press them', () => {
    const os = osRegistry();
    const target: Record<string, unknown> = {};
    const registry = dictationShortcutRegistry('test', {}, os, target);
    const pressed = vi.fn();
    expect(registry.register('CommandOrControl+Shift+Space', pressed)).toBe(true);
    registry.register('Escape', () => undefined);
    expect(os.register).not.toHaveBeenCalled();

    const probe = target[DICTATION_SHORTCUT_PROBE_KEY] as DictationShortcutProbe;
    expect(probe.held()).toEqual(['CommandOrControl+Shift+Space', 'Escape']);
    expect(probe.press('CommandOrControl+Shift+Space')).toBe(true);
    expect(pressed).toHaveBeenCalledTimes(1);

    registry.unregister('Escape');
    expect(probe.held()).toEqual(['CommandOrControl+Shift+Space']);
    expect(probe.press('Escape')).toBe(false);
    expect(os.unregister).not.toHaveBeenCalled();
  });
});

describe('InMemoryShortcutRegistry', () => {
  it('refuses an accelerator it already holds: one callback per combination', () => {
    const registry = new InMemoryShortcutRegistry();
    expect(registry.register('Escape', () => undefined)).toBe(true);
    expect(registry.register('Escape', () => undefined)).toBe(false);
  });
});
