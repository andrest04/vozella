import { FakeTextInjector } from '@vozella/platform';
import { describe, expect, it, vi } from 'vitest';
import { dictationInjector } from './dictation-injector';

describe('dictationInjector', () => {
  it('uses the fake injector in the fake native build and never loads the addon', () => {
    const loadInjector = vi.fn(() => {
      throw new Error('must not load');
    });
    const injector = dictationInjector({
      fakeNative: true,
      loadInjector,
      logger: { warn: vi.fn() },
    });
    expect(injector).toBeInstanceOf(FakeTextInjector);
    expect(loadInjector).not.toHaveBeenCalled();
  });

  it('uses the native injector when it loads', () => {
    const native = new FakeTextInjector();
    expect(
      dictationInjector({
        fakeNative: false,
        loadInjector: () => native,
        logger: { warn: vi.fn() },
      }),
    ).toBe(native);
  });

  it('without the addon there is no target and nothing is typed', () => {
    const warn = vi.fn();
    const injector = dictationInjector({
      fakeNative: false,
      loadInjector: () => {
        throw new Error('type_text is missing');
      },
      logger: { warn },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unavailable'), {
      error: 'type_text is missing',
    });
    expect(injector.foregroundTarget()).toBeNull();
    expect(injector.typeText('hola')).toEqual({ sent: 0, expected: 8 });
    expect(injector.replaceText(2, 'sí')).toEqual({ sent: 0, expected: 8 });
  });
});
