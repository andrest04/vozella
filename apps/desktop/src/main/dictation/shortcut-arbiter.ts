import type { ShortcutRegistry } from './dictation-shortcuts';

/** Electron's modifier spellings on Windows, reduced to one name each. */
const MODIFIERS: Readonly<Record<string, string>> = {
  commandorcontrol: 'ctrl',
  cmdorctrl: 'ctrl',
  control: 'ctrl',
  ctrl: 'ctrl',
  command: 'ctrl',
  cmd: 'ctrl',
  alt: 'alt',
  option: 'alt',
  altgr: 'altgr',
  shift: 'shift',
  super: 'super',
  meta: 'super',
};

const KEYS: Readonly<Record<string, string>> = { return: 'enter', esc: 'escape' };

function normalize(accelerator: string): string {
  const parts = accelerator
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '');
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (modifier === undefined) keys.push(KEYS[part] ?? part);
    else modifiers.add(modifier);
  }
  return [...[...modifiers].sort(), ...keys].join('+');
}

/** True when two accelerators name the same combination, however they are spelled. */
export function sameAccelerator(a: string, b: string): boolean {
  return normalize(a) === normalize(b);
}

/**
 * A registry that refuses the combinations `taken` names, as if another app owned them. Type at
 * cursor gets it, so on an equal shortcut dictation keeps it and type at cursor reports
 * `unavailable`, without either feature knowing about the other.
 */
export function excludingAccelerators(
  registry: ShortcutRegistry,
  taken: () => readonly string[],
): ShortcutRegistry {
  return {
    register: (accelerator, callback) =>
      taken().some((held) => sameAccelerator(held, accelerator))
        ? false
        : registry.register(accelerator, callback),
    unregister: (accelerator) => {
      registry.unregister(accelerator);
    },
  };
}
