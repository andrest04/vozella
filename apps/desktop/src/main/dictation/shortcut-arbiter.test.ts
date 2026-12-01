import { describe, expect, it, vi } from 'vitest';
import { excludingAccelerators, sameAccelerator } from './shortcut-arbiter';

describe('sameAccelerator', () => {
  it('matches the same combination however it is spelled', () => {
    expect(sameAccelerator('CommandOrControl+Shift+Space', 'Shift+Ctrl+space')).toBe(true);
    expect(sameAccelerator('CmdOrCtrl+Alt+K', 'Control+Option+k')).toBe(true);
  });

  it('tells different combinations apart', () => {
    expect(sameAccelerator('CommandOrControl+Shift+Space', 'CommandOrControl+Alt+Space')).toBe(
      false,
    );
    expect(sameAccelerator('Ctrl+Space', 'Ctrl+Shift+Space')).toBe(false);
  });
});

describe('excludingAccelerators', () => {
  const setup = (taken: string[]) => {
    const registry = { register: vi.fn(() => true), unregister: vi.fn() };
    return { registry, wrapped: excludingAccelerators(registry, () => taken) };
  };

  it('refuses a combination another feature holds, without asking Windows', () => {
    const { registry, wrapped } = setup(['CommandOrControl+Shift+Space']);
    expect(wrapped.register('Ctrl+Shift+Space', () => undefined)).toBe(false);
    expect(registry.register).not.toHaveBeenCalled();
  });

  it('passes any other combination and every release through', () => {
    const { registry, wrapped } = setup(['CommandOrControl+Shift+Space']);
    expect(wrapped.register('CommandOrControl+Alt+Space', () => undefined)).toBe(true);
    wrapped.unregister('CommandOrControl+Alt+Space');
    expect(registry.register).toHaveBeenCalledTimes(1);
    expect(registry.unregister).toHaveBeenCalledWith('CommandOrControl+Alt+Space');
  });
});
