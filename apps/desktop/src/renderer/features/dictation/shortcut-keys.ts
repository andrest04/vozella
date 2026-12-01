const MODIFIER_CAPS: Readonly<Record<string, string>> = {
  commandorcontrol: 'Ctrl',
  cmdorctrl: 'Ctrl',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'AltGr',
  shift: 'Shift',
  super: 'Win',
  meta: 'Win',
  command: 'Win',
  cmd: 'Win',
};

/** The key caps of an Electron accelerator as Windows names them: `CommandOrControl` is Ctrl. */
export function acceleratorKeys(accelerator: string): string[] {
  return accelerator
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map(
      (part) => MODIFIER_CAPS[part.toLowerCase()] ?? part.charAt(0).toUpperCase() + part.slice(1),
    );
}

/**
 * True when the combination holds Ctrl and Alt: Windows reads that as AltGr on Spanish and most
 * European layouts, so the shortcut would swallow characters such as @ or €.
 */
export function usesAltGr(accelerator: string): boolean {
  const keys = acceleratorKeys(accelerator);
  return keys.includes('Ctrl') && keys.includes('Alt');
}

/** The accelerator written the way it is pressed, for sentences: "Ctrl+Alt+Space". */
export const acceleratorLabel = (accelerator: string): string =>
  acceleratorKeys(accelerator).join('+');

export interface KeyPress {
  readonly code: string;
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

export type CapturedShortcut =
  | { readonly kind: 'accelerator'; readonly value: string }
  /** Escape alone: leave the shortcut as it was. */
  | { readonly kind: 'cancel' }
  /** Only modifiers are down so far. */
  | { readonly kind: 'waiting' }
  /** No Ctrl, Alt or Win: the key would type a character in every app. */
  | { readonly kind: 'needs-modifier' }
  | { readonly kind: 'unsupported' };

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

const NAMED_CODES: Readonly<Record<string, string>> = {
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Enter: 'Enter',
};

/**
 * The accelerator key of a physical key, from `KeyboardEvent.code` so the keyboard layout does
 * not change it. Only letters, digits, function, navigation and numpad digit keys: punctuation
 * names differ between layouts and Electron, so they are refused rather than guessed.
 */
function acceleratorKeyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1] ?? null;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1] ?? null;
  const numpad = /^Numpad([0-9])$/.exec(code);
  if (numpad) return `num${numpad[1] ?? ''}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return NAMED_CODES[code] ?? null;
}

/** Reads one key press of the shortcut capture into an Electron accelerator, or why not. */
export function acceleratorFromKeys(press: KeyPress): CapturedShortcut {
  const anyModifier = press.ctrlKey || press.altKey || press.shiftKey || press.metaKey;
  if (press.code === 'Escape' && !anyModifier) return { kind: 'cancel' };
  if (MODIFIER_CODES.test(press.code)) return { kind: 'waiting' };
  if (!press.ctrlKey && !press.altKey && !press.metaKey) return { kind: 'needs-modifier' };
  const key = acceleratorKeyOf(press.code);
  if (key === null) return { kind: 'unsupported' };
  const parts = [
    press.ctrlKey ? 'CommandOrControl' : null,
    press.altKey ? 'Alt' : null,
    press.shiftKey ? 'Shift' : null,
    press.metaKey ? 'Super' : null,
    key,
  ].filter((part): part is string => part !== null);
  return { kind: 'accelerator', value: parts.join('+') };
}
