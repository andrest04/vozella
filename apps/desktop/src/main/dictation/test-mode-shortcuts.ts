import type { HoldKeyEvent, HoldKeyPort, Logger } from '@vozella/core';
import { FakeHoldKey, type RunMode } from '@vozella/platform';
import type { ShortcutRegistry } from './dictation-shortcuts';

/**
 * Set to `1` by a spec that wants an automated run to hold the dictation shortcut (and Esc while
 * a dictation runs) with Windows. Without it a test-mode run keeps them in memory only.
 */
export const DICTATION_SHORTCUT_OPT_IN_ENV = 'VOZELLA_E2E_DICTATION_SHORTCUT';

/** The accelerator the e2e presses for Esc, as `DictationShortcuts` registers it. */
const CANCEL = 'Escape';

/**
 * True when dictation registers its shortcuts with the OS. An automated run (`test` mode) does
 * not unless a spec opts in: a global shortcut is system-wide, so a test run would take the
 * combination (and Esc) from whatever the person at the desk is doing.
 */
export function dictationHoldsOsShortcuts(
  mode: RunMode,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return mode !== 'test' || env[DICTATION_SHORTCUT_OPT_IN_ENV] === '1';
}

/**
 * A registry that holds accelerators in this process only and never asks Windows. A test fires
 * one with `press`, the way Windows would call the registered callback.
 */
export class InMemoryShortcutRegistry implements ShortcutRegistry {
  private readonly callbacks = new Map<string, () => void>();

  register(accelerator: string, callback: () => void): boolean {
    if (this.callbacks.has(accelerator)) return false;
    this.callbacks.set(accelerator, callback);
    return true;
  }

  unregister(accelerator: string): void {
    this.callbacks.delete(accelerator);
  }

  /** The accelerators held now, in the order they were registered. */
  held(): string[] {
    return [...this.callbacks.keys()];
  }

  /** Runs the callback of a held accelerator. False when it is not held. */
  press(accelerator: string): boolean {
    const callback = this.callbacks.get(accelerator);
    if (callback === undefined) return false;
    callback();
    return true;
  }
}

/** What the dictation e2e reads and drives through `app.evaluate`. */
export interface DictationShortcutProbe {
  /** The accelerators watched now, the key hook's included, and Esc while it is captured. */
  held(): string[];
  /** Presses a watched accelerator; on the key hook that is a tap (down, then up). */
  press(accelerator: string): boolean;
  /** Plays one key hook event, for a hold; false while the hook watches nothing. */
  hold(event: HoldKeyEvent): boolean;
}

export const DICTATION_SHORTCUT_PROBE_KEY = '__vozellaDictationShortcutProbe';

/**
 * The registry dictation gets: Electron's `globalShortcut`, or in a test-mode run that did not
 * opt in an in-memory one, exposed to the e2e as a probe on `target`.
 */
export function dictationShortcutRegistry(
  mode: RunMode,
  env: Readonly<Record<string, string | undefined>>,
  os: ShortcutRegistry,
  target: Record<string, unknown> = globalThis,
): ShortcutRegistry {
  if (dictationHoldsOsShortcuts(mode, env)) return os;
  const registry = new InMemoryShortcutRegistry();
  const probe: DictationShortcutProbe = {
    held: () => registry.held(),
    press: (accelerator) => registry.press(accelerator),
    hold: () => false,
  };
  target[DICTATION_SHORTCUT_PROBE_KEY] = probe;
  return registry;
}

/** The global shortcut registry and the key hook dictation uses. */
export interface DictationKeys {
  readonly shortcuts: ShortcutRegistry;
  /** Null when there is none: dictation then toggles on the global shortcut. */
  readonly holdKey: HoldKeyPort | null;
}

export interface DictationKeysDeps {
  readonly mode: RunMode;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Electron's `globalShortcut`. */
  readonly os: ShortcutRegistry;
  /** The fake native build never loads the addon, so it has no real hook. */
  readonly fakeNative: boolean;
  /** The native key hook; throws when the addon cannot be loaded. */
  readonly loadHoldKey: () => HoldKeyPort;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly target?: Record<string, unknown>;
}

/**
 * The keys dictation watches. The app and development use the native key hook (hold to talk) and
 * Electron's `globalShortcut` as its stand-in. A test-mode run that did not opt in installs no
 * hook and asks Windows for nothing: a fake hook and an in-memory registry, both driven by the e2e
 * through the probe on `target`.
 */
export function dictationKeys(deps: DictationKeysDeps): DictationKeys {
  const target: Record<string, unknown> = deps.target ?? globalThis;
  if (!dictationHoldsOsShortcuts(deps.mode, deps.env)) {
    const registry = new InMemoryShortcutRegistry();
    const hook = new FakeHoldKey();
    const probe: DictationShortcutProbe = {
      held: () => {
        const watched = hook.accelerator;
        return [
          ...registry.held(),
          ...(watched === null ? [] : [watched]),
          ...(hook.escapeCapture ? [CANCEL] : []),
        ];
      },
      press: (accelerator) => {
        if (registry.press(accelerator)) return true;
        if (accelerator === CANCEL && hook.escapeCapture) {
          hook.emit('escape');
          return true;
        }
        if (hook.accelerator === null || accelerator !== hook.accelerator) return false;
        hook.emit('down');
        hook.emit('up');
        return true;
      },
      hold: (event) => {
        if (hook.accelerator === null) return false;
        hook.emit(event);
        return true;
      },
    };
    target[DICTATION_SHORTCUT_PROBE_KEY] = probe;
    return { shortcuts: registry, holdKey: hook };
  }
  if (deps.fakeNative) {
    deps.logger.info('fake native build: the dictation shortcut toggles, with no key hook');
    return { shortcuts: deps.os, holdKey: null };
  }
  try {
    return { shortcuts: deps.os, holdKey: deps.loadHoldKey() };
  } catch (error) {
    deps.logger.warn('dictation key hook unavailable; the shortcut toggles', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { shortcuts: deps.os, holdKey: null };
  }
}
