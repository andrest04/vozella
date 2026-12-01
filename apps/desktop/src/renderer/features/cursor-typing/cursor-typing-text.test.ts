import type { CursorTypingStatusDto } from '@vozella/contracts';
import { describe, expect, it } from 'vitest';
import { createTranslator } from '../../i18n/translate';
import {
  cursorTypingHint,
  cursorTypingRefusalText,
  cursorTypingStateText,
} from './cursor-typing-text';

const en = createTranslator('en');
const es = createTranslator('es');

const status = (over: Partial<CursorTypingStatusDto> = {}): CursorTypingStatusDto => ({
  state: { status: 'off' },
  shortcut: { status: 'registered', accelerator: 'CommandOrControl+Alt+Space' },
  lastRefusal: null,
  ...over,
});

const armed = (processName: string | null, warning: 'speaker-unknown' | null = null) =>
  ({ status: 'armed', source: 'others', processName, warning }) as const;

const paused = (
  reason: 'focus-changed' | 'own-window' | 'blocked' | 'interrupted',
  processName: string | null = 'chrome.exe',
) => ({ status: 'paused', source: 'others', processName, reason, warning: null }) as const;

describe('cursorTypingStateText', () => {
  it('is null while off with the shortcut held', () => {
    expect(cursorTypingStateText(status(), en)).toBeNull();
  });

  it('names the target app while armed, or "the app" when it is unknown', () => {
    expect(cursorTypingStateText(status({ state: armed('chrome.exe') }), en)).toBe(
      'Typing into Chrome',
    );
    expect(cursorTypingStateText(status({ state: armed(null) }), es)).toBe('Escribiendo en la app');
  });

  it('puts the missing microphone first while armed', () => {
    expect(
      cursorTypingStateText(status({ state: armed('chrome.exe', 'speaker-unknown') }), en),
    ).toBe("No microphone: can't tell who's speaking");
  });

  it('says why typing is paused', () => {
    expect(cursorTypingStateText(status({ state: paused('focus-changed') }), en)).toBe(
      'Paused: go back to Chrome to continue',
    );
    expect(cursorTypingStateText(status({ state: paused('focus-changed') }), es)).toBe(
      'En pausa: vuelve a Chrome para continuar',
    );
    expect(cursorTypingStateText(status({ state: paused('blocked') }), en)).toBe(
      "Can't type into apps running as administrator",
    );
    expect(cursorTypingStateText(status({ state: paused('interrupted') }), en)).toBe(
      'A line was cut off',
    );
    expect(cursorTypingStateText(status({ state: paused('own-window') }), en)).toBe(
      'Click into another app first',
    );
  });

  it('reports a shortcut another app holds before anything else', () => {
    expect(
      cursorTypingStateText(
        status({
          state: armed('chrome.exe'),
          shortcut: { status: 'unavailable', accelerator: 'CommandOrControl+Alt+Space' },
        }),
        en,
      ),
    ).toBe('Another app uses Ctrl+Alt+Space');
  });
});

describe('cursorTypingRefusalText', () => {
  it('turns each refusal into a short instruction', () => {
    expect(cursorTypingRefusalText(null, en)).toBeNull();
    expect(cursorTypingRefusalText('no-target', en)).toBe('Put your cursor in another app first');
    expect(cursorTypingRefusalText('own-window', en)).toBe('Put your cursor in another app first');
    expect(cursorTypingRefusalText('blocked', en)).toBe(
      "Can't type into apps running as administrator",
    );
    expect(cursorTypingRefusalText('inactive', es)).toBe('Primero empieza una grabación');
  });
});

describe('cursorTypingHint', () => {
  it('shows the shortcut as it is pressed', () => {
    expect(cursorTypingHint('CommandOrControl+Alt+Space', en)).toBe(
      'Ctrl+Alt+Space types at your cursor',
    );
  });
});
