import path from 'node:path';
import {
  DICTATION_OVERLAY_HEIGHT_DIP,
  DICTATION_OVERLAY_WIDTH_DIP,
  dictationOverlayBounds,
  type Rect,
} from '@vozella/core';
import { BrowserWindow, screen } from 'electron';
import { APP_ORIGIN } from '../security/trusted-origin';

/** Renderer entry of the dictation overlay. */
export const DICTATION_OVERLAY_ENTRY_URL = `${APP_ORIGIN}/dictation-overlay.html`;

/** The slice of a BrowserWindow the overlay needs. Tests use a fake. */
export interface OverlayWindowLike {
  loadURL(url: string): Promise<void> | void;
  setBounds(bounds: Rect): void;
  setIgnoreMouseEvents(ignore: boolean): void;
  showInactive(): void;
  hide(): void;
  isDestroyed(): boolean;
  isVisible(): boolean;
  close(): void;
  once(event: 'closed', listener: () => void): void;
  readonly webContents: { readonly id: number };
}

export interface DictationOverlayWindowOptions {
  readonly width: number;
  readonly height: number;
  readonly show: false;
  readonly frame: false;
  readonly transparent: true;
  readonly resizable: false;
  readonly maximizable: false;
  readonly minimizable: false;
  readonly fullscreenable: false;
  readonly skipTaskbar: true;
  readonly focusable: false;
  readonly alwaysOnTop: true;
  readonly hasShadow: false;
  readonly backgroundColor: string;
  readonly webPreferences: Readonly<Record<string, unknown>>;
}

export interface DictationOverlayWindowDeps {
  readonly createWindow: (options: DictationOverlayWindowOptions) => OverlayWindowLike;
  /** The display under the mouse pointer: where the user is looking when they press the shortcut. */
  readonly getCursorDisplay: () => { readonly workArea: Rect };
  /** Lets the IPC guard accept requests from the overlay page. */
  readonly trustSender: (webContentsId: number) => void;
  readonly entryUrl: string;
  readonly preloadPath: string;
}

/**
 * The window never takes focus: `focusable: false` keeps Windows from activating it, and it is
 * only ever shown with `showInactive`, so the field the text goes to keeps the keyboard. It has no
 * controls, and mouse input passes through it to the app underneath.
 */
export function dictationOverlayWindowOptions(preloadPath: string): DictationOverlayWindowOptions {
  return {
    width: DICTATION_OVERLAY_WIDTH_DIP,
    height: DICTATION_OVERLAY_HEIGHT_DIP,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    // Same rules as the main window. harden.ts applies to every web contents globally.
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      // The page can never receive a click, so its start and stop sounds need this.
      autoplayPolicy: 'no-user-gesture-required',
    },
  };
}

/** The overlay window: made on first use, then hidden and shown again, never focused. */
export class DictationOverlayWindow {
  private window: OverlayWindowLike | null = null;

  constructor(private readonly deps: DictationOverlayWindowDeps) {}

  /** Shows it without focus. A hidden overlay is placed on the display under the cursor first. */
  show(): void {
    const win = this.ensure();
    if (win.isVisible()) return;
    win.setBounds(dictationOverlayBounds(this.deps.getCursorDisplay().workArea));
    win.showInactive();
  }

  hide(): void {
    this.current()?.hide();
  }

  isVisible(): boolean {
    return this.current()?.isVisible() ?? false;
  }

  dispose(): void {
    const win = this.current();
    this.window = null;
    win?.close();
  }

  private current(): OverlayWindowLike | null {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  private ensure(): OverlayWindowLike {
    const existing = this.current();
    if (existing) return existing;
    const win = this.deps.createWindow(dictationOverlayWindowOptions(this.deps.preloadPath));
    win.once('closed', () => {
      if (this.window === win) this.window = null;
    });
    win.setIgnoreMouseEvents(true);
    this.deps.trustSender(win.webContents.id);
    void win.loadURL(this.deps.entryUrl);
    this.window = win;
    return win;
  }
}

/** Production wiring against Electron. */
export function createDictationOverlayWindow(
  trustSender: (webContentsId: number) => void,
  entryUrl: string = DICTATION_OVERLAY_ENTRY_URL,
): DictationOverlayWindow {
  return new DictationOverlayWindow({
    createWindow: (options) => new BrowserWindow({ ...options }),
    getCursorDisplay: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
    trustSender,
    entryUrl,
    preloadPath: path.join(__dirname, '../preload/index.js'),
  });
}
