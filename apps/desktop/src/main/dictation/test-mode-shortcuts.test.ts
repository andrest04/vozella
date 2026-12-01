import type { HoldKeyEvent, HoldKeyPort } from '@vozella/core';
import { FakeHoldKey } from '@vozella/platform';
import { describe, expect, it, vi } from 'vitest';
import {
  DICTATION_SHORTCUT_OPT_IN_ENV,
  DICTATION_SHORTCUT_PROBE_KEY,
  dictationHoldsOsShortcuts,
  dictationKeys,
  dictationShortcutRegistry,
  InMemoryShortcutRegistry,
  type DictationShortcutProbe,
} from './test-mode-shortcuts';

const osRegistry = () => ({ register: vi.fn(() => true), unregister: vi.fn() });
const logger = () => ({ info: vi.fn(), warn: vi.fn() });
const SHORTCUT = 'CommandOrControl+Shift+Space';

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

describe('dictationKeys', () => {
  const nativeHook: HoldKeyPort = { start: vi.fn() };

  it('the app and development use the OS registry and the native key hook', () => {
    const os = osRegistry();
    const target: Record<string, unknown> = {};
    const keys = dictationKeys({
      mode: 'production',
      env: {},
      os,
      fakeNative: false,
      loadHoldKey: () => nativeHook,
      logger: logger(),
      target,
    });
    expect(keys).toEqual({ shortcuts: os, holdKey: nativeHook });
    expect(target).toEqual({});
  });

  it('an opted-in test run gets them too', () => {
    const os = osRegistry();
    const keys = dictationKeys({
      mode: 'test',
      env: { [DICTATION_SHORTCUT_OPT_IN_ENV]: '1' },
      os,
      fakeNative: false,
      loadHoldKey: () => nativeHook,
      logger: logger(),
      target: {},
    });
    expect(keys.holdKey).toBe(nativeHook);
  });

  it('a hook that cannot load leaves the global shortcut, and says why', () => {
    const log = logger();
    const keys = dictationKeys({
      mode: 'development',
      env: {},
      os: osRegistry(),
      fakeNative: false,
      loadHoldKey: () => {
        throw new Error('no addon');
      },
      logger: log,
      target: {},
    });
    expect(keys.holdKey).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      'dictation key hook unavailable; the shortcut toggles',
      expect.objectContaining({ error: 'no addon' }),
    );
  });

  it('the fake native build outside tests never loads the hook', () => {
    const loadHoldKey = vi.fn(() => nativeHook);
    const keys = dictationKeys({
      mode: 'development',
      env: {},
      os: osRegistry(),
      fakeNative: true,
      loadHoldKey,
      logger: logger(),
      target: {},
    });
    expect(keys.holdKey).toBeNull();
    expect(loadHoldKey).not.toHaveBeenCalled();
  });

  it('a test run installs no hook: a fake one the e2e plays through the probe', () => {
    const os = osRegistry();
    const loadHoldKey = vi.fn(() => nativeHook);
    const target: Record<string, unknown> = {};
    const keys = dictationKeys({
      mode: 'test',
      env: {},
      os,
      fakeNative: false,
      loadHoldKey,
      logger: logger(),
      target,
    });
    expect(loadHoldKey).not.toHaveBeenCalled();
    expect(keys.holdKey).toBeInstanceOf(FakeHoldKey);
    const events: HoldKeyEvent[] = [];
    const session = keys.holdKey?.start(SHORTCUT, (event) => events.push(event));
    const probe = target[DICTATION_SHORTCUT_PROBE_KEY] as DictationShortcutProbe;

    expect(probe.held()).toEqual([SHORTCUT]);
    // A press is a tap: down, then up.
    expect(probe.press(SHORTCUT)).toBe(true);
    expect(events).toEqual(['down', 'up']);
    expect(probe.press('Escape')).toBe(false);
    session?.setEscapeCapture(true);
    expect(probe.held()).toEqual([SHORTCUT, 'Escape']);
    expect(probe.press('Escape')).toBe(true);
    // A hold is played one event at a time.
    expect(probe.hold('down')).toBe(true);
    expect(probe.hold('up')).toBe(true);
    expect(events).toEqual(['down', 'up', 'escape', 'down', 'up']);

    session?.stop();
    expect(probe.held()).toEqual([]);
    expect(probe.press(SHORTCUT)).toBe(false);
    expect(probe.hold('down')).toBe(false);
    expect(os.register).not.toHaveBeenCalled();
  });

  it('a test run still presses a global shortcut held in memory when the hook is refused', () => {
    const target: Record<string, unknown> = {};
    const keys = dictationKeys({
      mode: 'test',
      env: {},
      os: osRegistry(),
      fakeNative: true,
      loadHoldKey: () => nativeHook,
      logger: logger(),
      target,
    });
    const pressed = vi.fn();
    keys.shortcuts.register('CommandOrControl+Shift+/', pressed);
    const probe = target[DICTATION_SHORTCUT_PROBE_KEY] as DictationShortcutProbe;
    expect(probe.held()).toEqual(['CommandOrControl+Shift+/']);
    expect(probe.press('CommandOrControl+Shift+/')).toBe(true);
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});
