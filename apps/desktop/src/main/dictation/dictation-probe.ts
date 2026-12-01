import type { ForegroundTarget, TextInjectorPort, TypingEdit } from '@vozella/core';
import { FAKE_NOTEPAD_TARGET, FakeTextInjector } from '@vozella/platform';

/** The fake windows a test can put in the foreground. */
export type FakeForeground = 'notepad' | 'none' | 'own-window' | 'blocked' | 'other-window';

/**
 * What the dictation e2e reads and drives through `app.evaluate`: the text the fake injector typed
 * and the fake foreground window. Installed only in test mode on the fake native build, so
 * a production build exposes nothing and the real injector is never reachable from a test.
 */
export interface DictationProbe {
  /** Every string typed so far, in order, as dictation sent it. */
  typed(): string[];
  /** The text the fake focused field holds now, corrections applied. */
  fieldText(): string;
  /** Every Backspace-and-type edit sent so far, in order. */
  replacements(): TypingEdit[];
  /** Forgets what was typed and corrected and empties the field, so a test starts from nothing. */
  clearTyped(): void;
  /** Puts one of the fake windows in the foreground, or none. */
  setForeground(foreground: FakeForeground): void;
}

export const DICTATION_PROBE_KEY = '__vozellaDictationProbe';

const FOREGROUNDS: Readonly<Record<FakeForeground, ForegroundTarget | null>> = {
  notepad: FAKE_NOTEPAD_TARGET,
  none: null,
  'own-window': { ...FAKE_NOTEPAD_TARGET, processName: 'Vozella.exe', isOwnProcess: true },
  blocked: { ...FAKE_NOTEPAD_TARGET, blocked: true },
  'other-window': {
    ...FAKE_NOTEPAD_TARGET,
    windowHandle: 2001,
    focusHandle: 2002,
    processId: 5151,
    processName: 'chrome.exe',
  },
};

/** Installs the probe when the injector is the fake one; the real injector gets none. */
export function installDictationProbe(
  injector: TextInjectorPort,
  target: Record<string, unknown> = globalThis,
): DictationProbe | undefined {
  if (!(injector instanceof FakeTextInjector)) return undefined;
  const probe: DictationProbe = {
    typed: () => [...injector.typed],
    fieldText: () => injector.fieldText,
    replacements: () => injector.replacements.map((edit) => ({ ...edit })),
    clearTyped: () => {
      injector.typed.length = 0;
      injector.replacements.length = 0;
      injector.fieldText = '';
    },
    setForeground: (foreground) => {
      if (!Object.hasOwn(FOREGROUNDS, foreground)) {
        throw new Error(`unknown fake foreground: ${foreground}`);
      }
      injector.target = FOREGROUNDS[foreground];
    },
  };
  target[DICTATION_PROBE_KEY] = probe;
  return probe;
}
