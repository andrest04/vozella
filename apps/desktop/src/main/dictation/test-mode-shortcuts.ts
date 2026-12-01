import type { RunMode } from '@vozella/platform';
import type { ShortcutRegistry } from './dictation-shortcuts';

/**
 * Set to `1` by a spec that wants an automated run to hold the dictation shortcut (and Esc while
 * a dictation runs) with Windows. Without it a test-mode run keeps them in memory only.
 */
export const DICTATION_SHORTCUT_OPT_IN_ENV = 'VOZELLA_E2E_DICTATION_SHORTCUT';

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
  held(): string[];
  press(accelerator: string): boolean;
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
  };
  target[DICTATION_SHORTCUT_PROBE_KEY] = probe;
  return registry;
}
