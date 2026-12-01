import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), screen: {} }));

import {
  DictationOverlayWindow,
  dictationOverlayWindowOptions,
  type DictationOverlayWindowOptions,
  type OverlayWindowLike,
} from './dictation-overlay-window';

function fakeWindow(id: number) {
  let closed: (() => void) | undefined;
  let destroyed = false;
  let visible = false;
  const win = {
    loadURL: vi.fn(),
    setBounds: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    close: vi.fn(() => {
      destroyed = true;
      closed?.();
    }),
    once: (_event: 'closed', listener: () => void) => {
      closed = listener;
    },
    webContents: { id },
  } satisfies OverlayWindowLike;
  const fireClosed = (): void => {
    destroyed = true;
    closed?.();
  };
  return { win, fireClosed };
}

function setup() {
  const created: ReturnType<typeof fakeWindow>[] = [];
  const options: DictationOverlayWindowOptions[] = [];
  const trusted: number[] = [];
  let area = { x: 0, y: 0, width: 1920, height: 1040 };
  const overlay = new DictationOverlayWindow({
    createWindow: (seen) => {
      options.push(seen);
      const fake = fakeWindow(40 + created.length);
      created.push(fake);
      return fake.win;
    },
    getCursorDisplay: () => ({ workArea: area }),
    trustSender: (id) => trusted.push(id),
    entryUrl: 'vozella://app/dictation-overlay.html',
    preloadPath: 'preload.js',
  });
  return {
    overlay,
    created,
    options,
    trusted,
    moveCursorTo: (next: typeof area) => {
      area = next;
    },
  };
}

describe('dictationOverlayWindowOptions', () => {
  it('never takes focus, floats on top, stays out of the taskbar and keeps the security rules', () => {
    expect(dictationOverlayWindowOptions('p.js')).toMatchObject({
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      webPreferences: {
        preload: 'p.js',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        // The start and stop sounds play without a click in this window.
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
  });
});

describe('DictationOverlayWindow', () => {
  it('creates nothing until the first show', () => {
    const { created } = setup();
    expect(created).toHaveLength(0);
  });

  it('loads the overlay page once, trusts its sender and lets clicks pass through', () => {
    const { overlay, created, trusted } = setup();
    overlay.show();
    overlay.hide();
    overlay.show();
    expect(created).toHaveLength(1);
    const win = created[0]?.win;
    expect(win?.loadURL).toHaveBeenCalledWith('vozella://app/dictation-overlay.html');
    expect(win?.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(trusted).toEqual([40]);
  });

  it('shows without activating, at the bottom center of the display under the cursor', () => {
    const { overlay, created, moveCursorTo } = setup();
    moveCursorTo({ x: 1920, y: 0, width: 1920, height: 1040 });
    overlay.show();
    const win = created[0]?.win;
    expect(win?.showInactive).toHaveBeenCalledTimes(1);
    expect(win?.setBounds).toHaveBeenCalledWith({ x: 2600, y: 928, width: 560, height: 88 });
  });

  it('stays where it is while visible, and moves to the cursor display on the next show', () => {
    const { overlay, created, moveCursorTo } = setup();
    overlay.show();
    moveCursorTo({ x: 1920, y: 0, width: 1920, height: 1040 });
    overlay.show();
    const win = created[0]?.win;
    expect(win?.setBounds).toHaveBeenCalledTimes(1);
    expect(win?.showInactive).toHaveBeenCalledTimes(1);
    overlay.hide();
    overlay.show();
    expect(win?.setBounds).toHaveBeenLastCalledWith({ x: 2600, y: 928, width: 560, height: 88 });
  });

  it('makes a new window when the last one was closed', () => {
    const { overlay, created, trusted } = setup();
    overlay.show();
    created[0]?.fireClosed();
    expect(overlay.isVisible()).toBe(false);
    overlay.show();
    expect(created).toHaveLength(2);
    expect(trusted).toEqual([40, 41]);
  });

  it('closes the window on dispose', () => {
    const { overlay, created } = setup();
    overlay.show();
    overlay.dispose();
    expect(created[0]?.win.close).toHaveBeenCalled();
    expect(overlay.isVisible()).toBe(false);
  });
});
