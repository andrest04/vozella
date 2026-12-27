import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { launchedByStore, STARTUP_TASK_ID, storeLoginItem } from './store-login-item';

/** The startup task as Windows keeps it; `locked` is a user or policy choice an app cannot change. */
function fakeAddon(enabled: boolean, locked = false) {
  let state = enabled;
  return {
    startupTaskEnabled: vi.fn((_id: string) => Promise.resolve(state)),
    setStartupTask: vi.fn((_id: string, next: boolean) => {
      if (!locked) state = next;
      return Promise.resolve(state);
    }),
    launchedByStartupTask: vi.fn(() => true),
  };
}

describe('store login item', () => {
  it('reads and writes the startup task of the package', async () => {
    const addon = fakeAddon(false);
    const port = storeLoginItem(() => addon);
    expect(await port.isEnabled([])).toBe(false);
    await port.set(true, []);
    expect(addon.setStartupTask).toHaveBeenCalledWith(STARTUP_TASK_ID, true);
    expect(await port.isEnabled([])).toBe(true);
    await port.set(false, []);
    expect(await port.isEnabled([])).toBe(false);
  });

  it('fails when Windows keeps the task off, instead of reporting it on', async () => {
    const port = storeLoginItem(() => fakeAddon(false, true));
    await expect(port.set(true, [])).rejects.toThrow('Windows kept the startup task off');
  });

  it('names the task the package manifest declares, off until the user asks', () => {
    const manifest = readFileSync(
      path.resolve(import.meta.dirname, '../../../build/appx-extensions.xml'),
      'utf8',
    );
    expect(manifest).toContain(`TaskId="${STARTUP_TASK_ID}"`);
    expect(manifest).toContain('Enabled="false"');
  });
});

describe('launchedByStore', () => {
  it('is a start Windows made at sign in', () => {
    expect(launchedByStore(() => fakeAddon(true), ['vozella.exe'])).toBe(true);
    const byUser = { ...fakeAddon(true), launchedByStartupTask: () => false };
    expect(launchedByStore(() => byUser, ['vozella.exe'])).toBe(false);
  });

  it('is never a restart the app asked for: that one shows the window', () => {
    expect(launchedByStore(() => fakeAddon(true), ['vozella.exe', '--vozella-relaunched'])).toBe(
      false,
    );
  });

  it('shows the window when the addon cannot load', () => {
    const broken = () => {
      throw new Error('no addon');
    };
    expect(launchedByStore(broken, ['vozella.exe'])).toBe(false);
  });
});
