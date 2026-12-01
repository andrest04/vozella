import type { TextInjectorPort } from '@vozella/core';
import { FAKE_NOTEPAD_TARGET, FakeTextInjector } from '@vozella/platform';
import { describe, expect, it } from 'vitest';
import { DICTATION_PROBE_KEY, installDictationProbe, type FakeForeground } from './dictation-probe';

describe('installDictationProbe', () => {
  it('exposes what the fake injector typed, as a copy, and can forget it', () => {
    const injector = new FakeTextInjector();
    const host: Record<string, unknown> = {};
    const probe = installDictationProbe(injector, host);
    expect(host[DICTATION_PROBE_KEY]).toBe(probe);

    injector.typeText('first');
    injector.typeText(' second');
    const typed = probe?.typed();
    expect(typed).toEqual(['first', ' second']);
    typed?.push('not typed');
    expect(injector.typed).toEqual(['first', ' second']);

    probe?.clearTyped();
    expect(probe?.typed()).toEqual([]);
    expect(injector.typed).toEqual([]);
  });

  it('exposes the text the fake field holds after corrections, and forgets it with the rest', () => {
    const injector = new FakeTextInjector();
    const probe = installDictationProbe(injector, {});

    injector.typeText('I want to by');
    injector.replaceText(1, 'uy');
    expect(probe?.fieldText()).toBe('I want to buy');
    expect(probe?.replacements()).toEqual([{ backspaces: 1, text: 'uy' }]);

    probe?.clearTyped();
    expect(probe?.fieldText()).toBe('');
    expect(injector.replacements).toEqual([]);
  });

  it('puts each fake window in the foreground', () => {
    const injector = new FakeTextInjector();
    const probe = installDictationProbe(injector, {});

    probe?.setForeground('none');
    expect(injector.foregroundTarget()).toBeNull();
    probe?.setForeground('own-window');
    expect(injector.foregroundTarget()).toMatchObject({ isOwnProcess: true });
    probe?.setForeground('blocked');
    expect(injector.foregroundTarget()).toMatchObject({ blocked: true, isOwnProcess: false });
    probe?.setForeground('other-window');
    const other = injector.foregroundTarget();
    expect(other?.windowHandle).not.toBe(FAKE_NOTEPAD_TARGET.windowHandle);
    expect(other).toMatchObject({ isOwnProcess: false, blocked: false });
    probe?.setForeground('notepad');
    expect(injector.foregroundTarget()).toEqual(FAKE_NOTEPAD_TARGET);
  });

  it('refuses a foreground it does not know', () => {
    const probe = installDictationProbe(new FakeTextInjector(), {});
    expect(() => {
      probe?.setForeground('toString' as FakeForeground);
    }).toThrow(/unknown fake foreground/);
  });

  it('installs nothing over a real injector', () => {
    const real: TextInjectorPort = {
      foregroundTarget: () => null,
      typeText: () => ({ sent: 0, expected: 0 }),
      replaceText: () => ({ sent: 0, expected: 0 }),
    };
    const host: Record<string, unknown> = {};
    expect(installDictationProbe(real, host)).toBeUndefined();
    expect(host).toEqual({});
  });
});
