import type { Logger, TextInjectorPort } from '@vozella/core';
import { FakeTextInjector } from '@vozella/platform';

export interface DictationInjectorDeps {
  readonly fakeNative: boolean;
  /** The native injector; throws when the addon or its exports cannot be loaded. */
  readonly loadInjector: () => TextInjectorPort;
  readonly logger: Pick<Logger, 'warn'>;
}

/** Without the addon there is no foreground window to type into: every dictation is refused. */
const unavailableInjector: TextInjectorPort = {
  foregroundTarget: () => null,
  typeText: (text) => ({ sent: 0, expected: text.length * 2 }),
  replaceText: (backspaces, text) => ({ sent: 0, expected: (backspaces + text.length) * 2 }),
};

/**
 * The injector dictation types with: the fake in the fake native build (the addon is never
 * loaded), the native one otherwise, or one with no target when the addon cannot be loaded.
 */
export function dictationInjector(deps: DictationInjectorDeps): TextInjectorPort {
  if (deps.fakeNative) return new FakeTextInjector();
  try {
    return deps.loadInjector();
  } catch (error) {
    deps.logger.warn('text injector unavailable; dictation cannot type', {
      error: error instanceof Error ? error.message : String(error),
    });
    return unavailableInjector;
  }
}
