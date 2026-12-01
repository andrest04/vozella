import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AudioRpcCall } from '@vozella/contracts';
import {
  InMemorySettingsStore,
  type AudioSource,
  type CancelSignal,
  type DictationSpeech,
  type Logger,
} from '@vozella/core';
import { FakeHoldKey, FakeTextInjector } from '@vozella/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainLike } from '../ipc/ipc-server';
import type { CaptureListener } from '../workers/audio-worker-host';
import { changesDictation, composeDictation } from './compose-dictation';
import type { DictationAudioHost } from './dictation-audio';

/** The overlay window: only whether it is on screen. */
class FakeOverlayWindow {
  visible = false;
  disposed = false;
  show(): void {
    this.visible = true;
  }
  hide(): void {
    this.visible = false;
  }
  isVisible(): boolean {
    return this.visible;
  }
  dispose(): void {
    this.disposed = true;
    this.visible = false;
  }
}

const logger = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const SHORTCUT = 'CommandOrControl+Shift+Space';

/** The worker host's single capture, driven by the test. */
class FakeHost implements DictationAudioHost {
  readonly sources: AudioSource[] = [];
  listener: CaptureListener | null = null;
  call<T = unknown>(_call: AudioRpcCall): Promise<T> {
    return Promise.resolve([] as T);
  }
  startCapture(source: AudioSource, listener: CaptureListener): Promise<void> {
    this.sources.push(source);
    this.listener = listener;
    return Promise.resolve();
  }
  stopCapture(): Promise<unknown> {
    this.listener = null;
    return Promise.resolve();
  }
  /** One second of a loud tone, in 20 ms frames. */
  speak(): void {
    for (let i = 0; i < 50; i += 1) {
      const pcm = new Uint8Array(640);
      const view = new DataView(pcm.buffer);
      for (let s = 0; s < 320; s += 1) view.setInt16(s * 2, s % 2 === 0 ? 8000 : -8000, true);
      this.listener?.onFrame({ pcm, tsMs: i * 20, synthesized: false });
    }
  }
}

function speech(transcribed: string[]): DictationSpeech {
  return {
    isReady: () => Promise.resolve(true),
    warm: () => undefined,
    transcribeFile: (file: string, _cancel: CancelSignal) => {
      transcribed.push(file);
      return Promise.resolve('[00:00.00-00:01.00] hola desde el micrófono');
    },
    startLive: () => Promise.resolve(),
    pushLive: () => undefined,
    stopLive: () => Promise.resolve(''),
    onLiveCommitted: () => () => undefined,
  };
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'vozella-compose-dictation-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function compose(holdKey?: FakeHoldKey) {
  const handlers = new Map<string, unknown>();
  const ipc: IpcMainLike = { handle: (name, listener) => void handlers.set(name, listener) };
  const stops: (() => void)[] = [];
  const log = logger();
  const held = new Map<string, () => void>();
  const shortcuts = {
    register: vi.fn((accelerator: string, callback: () => void) => {
      held.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string) => {
      held.delete(accelerator);
    }),
  };
  const host = new FakeHost();
  const injector = new FakeTextInjector();
  const transcribed: string[] = [];
  const clipsDirectory = path.join(root, 'Dictation');
  const overlay = new FakeOverlayWindow();
  const dictation = composeDictation({
    audio: host,
    transcription: { dictationSpeech: () => speech(transcribed) },
    injector,
    settings: new InMemorySettingsStore(),
    shortcuts,
    holdKey,
    clipsDirectory,
    broadcast: vi.fn(),
    logger: log,
    server: { ipc, isTrusted: () => true, logger: log },
    stopOnExit: (stop) => stops.push(stop),
    overlay,
  });
  await vi.waitFor(() => {
    expect(holdKey ? holdKey.accelerator : held.has(SHORTCUT)).toBeTruthy();
  });
  const press = (accelerator: string): void => {
    const callback = held.get(accelerator);
    if (!callback) throw new Error(`${accelerator} is not held`);
    callback();
  };
  return {
    dictation,
    handlers,
    stops,
    held,
    press,
    host,
    injector,
    transcribed,
    clipsDirectory,
    overlay,
  };
}

describe('composeDictation', () => {
  it('holds the shortcut with no recording and registers its channels', async () => {
    const t = await compose();
    expect([...t.handlers.keys()]).toEqual([
      'dictation.getStatus',
      'dictation.getHistory',
      'dictation.toggle',
      'dictation.cancel',
    ]);
    expect(t.dictation.status().shortcut.status).toBe('registered');
  });

  it('a press, speech and a toggle type the words into the field in front', async () => {
    const t = await compose();
    t.press(SHORTCUT);
    await vi.waitFor(() => {
      expect(t.dictation.status().state.status).toBe('listening');
    });
    expect(t.host.sources).toEqual([{ kind: 'mic', deviceId: null }]);
    expect(t.held.has('Escape')).toBe(true);
    t.host.speak();
    // The `dictation.toggle` command; a second key press needs a pause (repeat filter).
    t.dictation.toggle();
    await vi.waitFor(() => {
      expect(t.dictation.status().state).toEqual({ status: 'typed', appName: 'notepad.exe' });
    });
    expect(t.injector.typed).toEqual(['hola desde el micrófono']);
    expect(t.held.has('Escape')).toBe(false);
    // The clip waited under the data root and is gone.
    expect(path.dirname(t.transcribed[0] ?? '')).toBe(t.clipsDirectory);
    expect(await readdir(t.clipsDirectory)).toEqual([]);
  });

  it('shows the overlay while a dictation runs and closes it on quit', async () => {
    const t = await compose();
    expect(t.overlay.visible).toBe(false);
    t.press(SHORTCUT);
    await vi.waitFor(() => {
      expect(t.dictation.status().state.status).toBe('listening');
    });
    expect(t.overlay.visible).toBe(true);
    t.press('Escape');
    await vi.waitFor(() => {
      expect(t.overlay.visible).toBe(false);
    });
    for (const stop of t.stops) stop();
    expect(t.overlay.disposed).toBe(true);
  });

  it('watches the shortcut on the key hook when there is one, and stops it on quit', async () => {
    const hook = new FakeHoldKey();
    const t = await compose(hook);
    expect(hook.accelerator).toBe(SHORTCUT);
    expect(t.held.has(SHORTCUT)).toBe(false);
    hook.emit('down');
    await vi.waitFor(() => {
      expect(t.dictation.status().state.status).toBe('listening');
    });
    for (const stop of t.stops) stop();
    expect(hook.accelerator).toBeNull();
  });

  it('sweeps clips an earlier run left behind', async () => {
    await mkdir(path.join(root, 'Dictation'), { recursive: true });
    await writeFile(path.join(root, 'Dictation', 'left.wav'), 'x');
    await compose();
    await vi.waitFor(async () => {
      expect(await readdir(path.join(root, 'Dictation'))).toEqual([]);
    });
  });

  it('lets go of the shortcut on quit', async () => {
    const t = await compose();
    for (const stop of t.stops) stop();
    await vi.waitFor(() => {
      expect(t.held.size).toBe(0);
    });
  });

  it('names a saved patch that touches its settings', () => {
    expect(changesDictation({ dictationShortcut: 'F9' })).toBe(true);
    expect(changesDictation({ dictationEnabled: false })).toBe(true);
    expect(changesDictation({ uiLanguage: 'en' })).toBe(false);
  });
});
