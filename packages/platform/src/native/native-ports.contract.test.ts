import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioCapturePort,
  AudioFrame,
  CaptureSession,
  HoldKeyEvent,
  HoldKeyPort,
  TextInjectorPort,
  TypingEdit,
} from '@vozella/core';
import { FakeAudioCapture } from '../fakes/fake-audio-capture';
import { FakeHoldKey } from '../fakes/fake-hold-key';
import { FakeTextInjector } from '../fakes/fake-text-injector';
import { loadNativeAddon, type NativeAddon, type NativeFrame, type NativeKeyChord } from './addon';
import { createNativePorts } from './create-native-ports';
import { NativeAudioCapture, NativeHoldKey, NativeTextInjector } from './native-adapters';

/** A stand-in addon with the same surface as the Rust one. */
function stubAddon(overrides: Partial<NativeAddon> = {}): NativeAddon {
  return {
    platformSupported: () => true,
    listMicrophones: () => [{ id: 'mic-1', name: 'Mic one' }],
    SessionMonitor: class {
      enumerate = () => [];
      readPeaks = () => [];
      dispose = () => undefined;
    },
    getProcessDetails: () => null,
    getVersionDetails: () => null,
    windowsBuild: () => 26_300,
    openAudioDecoder: () => ({ read: () => null, close: () => undefined }),
    startCapture: (_options, onFrame) => {
      const frame: NativeFrame = { pcm: new Uint8Array(640), tsMs: 0, synthesized: false };
      queueMicrotask(() => onFrame(null, frame));
      return {
        stop: () => ({
          frames: 1,
          realSamples: 320,
          synthesizedSamples: 0,
          packets: 1,
          silentFlagPackets: 0,
          discontinuities: 0,
        }),
      };
    },
    listTopLevelWindows: () => Promise.resolve([]),
    assignToKillOnCloseJob: () => undefined,
    foregroundTarget: () => ({
      windowHandle: 1001,
      focusHandle: 1002,
      processId: 4242,
      processName: 'notepad.exe',
      isOwnProcess: false,
      menuOpen: false,
      modifiersHeld: false,
      blocked: false,
    }),
    typeText: (text) => ({ sent: text.length * 2, expected: text.length * 2 }),
    replaceText: (backspaces, text) => ({
      sent: (backspaces + text.length) * 2,
      expected: (backspaces + text.length) * 2,
    }),
    startupTaskEnabled: () => Promise.resolve(false),
    setStartupTask: (_id, enabled) => Promise.resolve(enabled),
    launchedByStartupTask: () => false,
    startKeyHook: () => ({
      setChord: () => undefined,
      setEscapeCapture: () => undefined,
      stop: () => undefined,
    }),
    ...overrides,
  };
}

/**
 * A stub key hook that behaves like the Rust one at its boundary: Esc reaches JavaScript only
 * while captured, a stopped hook refuses changes, and a test plays the keyboard with `press`.
 */
function keyHookAddon() {
  const chords: NativeKeyChord[] = [];
  let deliver: ((error: Error | null, event: string) => void) | null = null;
  let escapeCapture = false;
  let stopped = false;
  const addon = stubAddon({
    startKeyHook: (chord, onEvent) => {
      chords.push(chord);
      deliver = onEvent;
      stopped = false;
      escapeCapture = false;
      return {
        setChord: (next) => {
          if (stopped) throw new Error('the keyboard hook is stopped');
          chords.push(next);
        },
        setEscapeCapture: (on) => {
          if (stopped) throw new Error('the keyboard hook is stopped');
          escapeCapture = on;
        },
        stop: () => {
          stopped = true;
        },
      };
    },
  });
  /** Like the thread-safe function: a call queued before `stop` can still arrive after it. */
  const press = (event: string) => {
    if (event === 'escape' && !escapeCapture) return;
    deliver?.(null, event);
  };
  const fail = (error: Error) => deliver?.(error, '');
  return { addon, chords, press, fail };
}

/** The same assertions run against the fake and the native adapter. */
function holdKeyContract(
  name: string,
  make: () => { keys: HoldKeyPort; press: (event: HoldKeyEvent) => void },
) {
  describe(`HoldKeyPort contract: ${name}`, () => {
    it('reports down and up in order', () => {
      const { keys, press } = make();
      const seen: HoldKeyEvent[] = [];
      keys.start('CommandOrControl+Shift+Space', (e) => seen.push(e));
      press('down');
      press('up');
      expect(seen).toEqual(['down', 'up']);
    });

    it('reports escape only while escape capture is on', () => {
      const { keys, press } = make();
      const seen: HoldKeyEvent[] = [];
      const session = keys.start('Ctrl+Space', (e) => seen.push(e));
      press('escape');
      session.setEscapeCapture(true);
      press('escape');
      session.setEscapeCapture(false);
      press('escape');
      expect(seen).toEqual(['escape']);
    });

    it('reports nothing after stop, and stop can be called twice', () => {
      const { keys, press } = make();
      const seen: HoldKeyEvent[] = [];
      const session = keys.start('F9', (e) => seen.push(e));
      session.stop();
      session.stop();
      press('down');
      expect(seen).toEqual([]);
    });

    it.each(['Ctrl+Shift', 'Escape', 'A', 'Ctrl+;', ''])(
      'refuses to start for %j',
      (accelerator) => {
        expect(() => make().keys.start(accelerator, () => undefined)).toThrow(/cannot be held/);
      },
    );

    it('refuses an accelerator change it cannot hold and keeps the old one', () => {
      const { keys, press } = make();
      const seen: HoldKeyEvent[] = [];
      const session = keys.start('Ctrl+Space', (e) => seen.push(e));
      expect(() => session.setAccelerator('Ctrl+Shift')).toThrow(/cannot be held/);
      press('down');
      expect(seen).toEqual(['down']);
    });

    it('refuses changes after stop', () => {
      const session = make().keys.start('Ctrl+Space', () => undefined);
      session.stop();
      expect(() => session.setAccelerator('F9')).toThrow(/stopped/);
      expect(() => session.setEscapeCapture(true)).toThrow(/stopped/);
    });
  });
}

holdKeyContract('fake', () => {
  const keys = new FakeHoldKey();
  return { keys, press: (event) => keys.emit(event) };
});
holdKeyContract('native adapter over a stub addon', () => {
  const { addon, press } = keyHookAddon();
  return { keys: new NativeHoldKey(addon), press };
});

describe('NativeHoldKey', () => {
  it('passes the accelerator to the addon as a virtual-key chord', () => {
    const { addon, chords } = keyHookAddon();
    const session = new NativeHoldKey(addon).start('CommandOrControl+Shift+Space', () => undefined);
    session.setAccelerator('F9');
    expect(chords).toEqual([
      { keyCode: 0x20, ctrl: true, alt: false, shift: true, win: false },
      { keyCode: 0x78, ctrl: false, alt: false, shift: false, win: false },
    ]);
  });

  it('reports addon errors to onError, not as events', () => {
    const { addon, fail } = keyHookAddon();
    const errors: Error[] = [];
    const seen: HoldKeyEvent[] = [];
    new NativeHoldKey(addon, (e) => errors.push(e)).start('F9', (e) => seen.push(e));
    fail(new Error('callback failed'));
    expect(errors.map((e) => e.message)).toEqual(['callback failed']);
    expect(seen).toEqual([]);
  });

  it('ignores an event name it does not know', () => {
    const { addon, press } = keyHookAddon();
    const seen: HoldKeyEvent[] = [];
    new NativeHoldKey(addon).start('F9', (e) => seen.push(e));
    press('sideways');
    expect(seen).toEqual([]);
  });

  it('propagates a hook the OS refused', () => {
    const addon = stubAddon({
      startKeyHook: () => {
        throw new Error('the keyboard hook could not be installed');
      },
    });
    expect(() => new NativeHoldKey(addon).start('F9', () => undefined)).toThrow(/installed/);
  });
});

/** A stub addon that records what it was asked to type, as the OS would receive it. */
function recordingAddon(): { addon: NativeAddon; typed: string[]; replaced: TypingEdit[] } {
  const typed: string[] = [];
  const replaced: TypingEdit[] = [];
  const addon = stubAddon({
    typeText: (text) => {
      if (text !== '') typed.push(text);
      return { sent: text.length * 2, expected: text.length * 2 };
    },
    replaceText: (backspaces, text) => {
      if (backspaces < 0 || backspaces > 1024) throw new Error('backspaces exceed the maximum');
      if (backspaces > 0 || text !== '') replaced.push({ backspaces, text });
      const expected = (backspaces + text.length) * 2;
      return { sent: expected, expected };
    },
  });
  return { addon, typed, replaced };
}

/** The same assertions run against the fake and the native adapter. */
function textInjectorContract(
  name: string,
  make: () => {
    injector: TextInjectorPort;
    typed: () => readonly string[];
    replaced: () => readonly TypingEdit[];
  },
) {
  describe(`TextInjectorPort contract: ${name}`, () => {
    it('erases then types in one call and reports every event sent', () => {
      const { injector, replaced } = make();
      const result = injector.replaceText(2, 'é');
      expect(replaced()).toEqual([{ backspaces: 2, text: 'é' }]);
      expect(result).toEqual({ sent: 6, expected: 6 });
    });

    it('replaces nothing for no backspaces and no text', () => {
      const { injector, replaced } = make();
      expect(injector.replaceText(0, '')).toEqual({ sent: 0, expected: 0 });
      expect(replaced()).toEqual([]);
    });

    it('refuses a bad backspace count before sending anything', () => {
      const { injector, replaced } = make();
      for (const n of [-1, 2.5, Number.NaN, 1025]) {
        expect(() => injector.replaceText(n, 'x')).toThrow(RangeError);
      }
      expect(replaced()).toEqual([]);
    });

    it('types the text and reports every event sent', () => {
      const { injector, typed } = make();
      const result = injector.typeText('qué tal');
      expect(typed()).toEqual(['qué tal']);
      expect(result.expected).toBeGreaterThan(0);
      expect(result.sent).toBe(result.expected);
    });

    it('sends nothing for an empty string', () => {
      const { injector, typed } = make();
      expect(injector.typeText('')).toEqual({ sent: 0, expected: 0 });
      expect(typed()).toEqual([]);
    });

    it('describes the foreground target', () => {
      const target = make().injector.foregroundTarget();
      expect(target).toEqual({
        windowHandle: expect.any(Number) as number,
        focusHandle: expect.any(Number) as number,
        processId: expect.any(Number) as number,
        processName: expect.any(String) as string,
        isOwnProcess: false,
        menuOpen: false,
        modifiersHeld: false,
        blocked: false,
      });
    });
  });
}

textInjectorContract('fake', () => {
  const injector = new FakeTextInjector();
  return { injector, typed: () => injector.typed, replaced: () => injector.replacements };
});
textInjectorContract('native adapter over a stub addon', () => {
  const { addon, typed, replaced } = recordingAddon();
  return { injector: new NativeTextInjector(addon), typed: () => typed, replaced: () => replaced };
});

describe('NativeTextInjector', () => {
  it('maps fields napi leaves out to null', () => {
    const addon = stubAddon({
      foregroundTarget: () => ({
        windowHandle: 7,
        processId: 9,
        isOwnProcess: true,
        menuOpen: true,
        modifiersHeld: true,
        blocked: true,
      }),
    });
    expect(new NativeTextInjector(addon).foregroundTarget()).toEqual({
      windowHandle: 7,
      focusHandle: null,
      processId: 9,
      processName: null,
      isOwnProcess: true,
      menuOpen: true,
      modifiersHeld: true,
      blocked: true,
    });
  });

  it('answers null when there is no foreground window', () => {
    const addon = stubAddon({ foregroundTarget: () => null });
    expect(new NativeTextInjector(addon).foregroundTarget()).toBeNull();
  });

  it('reports a short count from the addon unchanged', () => {
    const addon = stubAddon({ typeText: () => ({ sent: 0, expected: 4 }) });
    expect(new NativeTextInjector(addon).typeText('hi')).toEqual({ sent: 0, expected: 4 });
  });

  it('passes the replacement to the addon and reports its short count unchanged', () => {
    const replaceText = vi.fn<NativeAddon['replaceText']>(() => ({ sent: 2, expected: 8 }));
    const injector = new NativeTextInjector(stubAddon({ replaceText }));
    expect(injector.replaceText(3, 'a')).toEqual({ sent: 2, expected: 8 });
    expect(replaceText).toHaveBeenCalledWith(3, 'a');
  });
});

/** The same assertions run against the fake and the native adapter. */
function audioContract(name: string, make: () => AudioCapturePort) {
  describe(`AudioCapturePort contract: ${name}`, () => {
    let session: CaptureSession | undefined;

    afterEach(() => {
      session?.stop();
      vi.useRealTimers();
    });

    it('delivers 20 ms PCM16 frames and stats on stop', async () => {
      const frames: AudioFrame[] = [];
      session = await make().start({ kind: 'mic' }, (f) => frames.push(f));
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0), { timeout: 1000 });
      expect(frames[0]?.pcm.byteLength).toBe(640);
      const stats = session.stop();
      expect(stats.frames).toBeGreaterThan(0);
      session = undefined;
    });
  });
}

audioContract('fake', () => new FakeAudioCapture());
audioContract('native adapter over a stub addon', () => new NativeAudioCapture(stubAddon()));

describe('NativeAudioCapture', () => {
  it('rejects when the device cannot be opened', async () => {
    const addon = stubAddon({
      startCapture: () => {
        throw new Error('no device');
      },
    });
    await expect(
      new NativeAudioCapture(addon).start({ kind: 'system' }, () => undefined),
    ).rejects.toThrow('no device');
  });

  it('passes the process source options through', async () => {
    const startCapture = vi.fn<NativeAddon['startCapture']>(() => ({
      stop: () => ({
        frames: 0,
        realSamples: 0,
        synthesizedSamples: 0,
        packets: 0,
        silentFlagPackets: 0,
        discontinuities: 0,
      }),
    }));
    await new NativeAudioCapture(stubAddon({ startCapture })).start(
      { kind: 'process', pid: 42, includeTree: false },
      () => undefined,
    );
    expect(startCapture.mock.calls[0]?.[0]).toEqual({
      kind: 'process',
      pid: 42,
      includeTree: false,
    });
  });
});

describe('FakeAudioCapture', () => {
  it('can be told to fail', async () => {
    await expect(
      new FakeAudioCapture({ failWith: 'denied' }).start({ kind: 'mic' }, () => undefined),
    ).rejects.toThrow('denied');
  });
});

describe('createNativePorts', () => {
  it('builds fakes without touching the filesystem', () => {
    const ports = createNativePorts({ fake: true });
    expect(ports.backend).toBe('fake');
    expect(ports.textInjector).toBeInstanceOf(FakeTextInjector);
    expect(ports.holdKey).toBeInstanceOf(FakeHoldKey);
  });

  it('wires the text injector and the hold key to the addon', () => {
    const ports = createNativePorts({ fake: false, addonPath: 'x.node', load: () => stubAddon() });
    expect(ports.textInjector).toBeInstanceOf(NativeTextInjector);
    expect(ports.holdKey).toBeInstanceOf(NativeHoldKey);
  });

  it('installs no key hook until one is started', () => {
    const startKeyHook = vi.fn<NativeAddon['startKeyHook']>();
    createNativePorts({
      fake: false,
      addonPath: 'x.node',
      load: () => stubAddon({ startKeyHook }),
    });
    expect(startKeyHook).not.toHaveBeenCalled();
  });

  it('rejects an addon without the key hook export', () => {
    const older: Partial<NativeAddon> = { ...stubAddon() };
    delete older.startKeyHook;
    expect(() => loadNativeAddon('x.node', () => older)).toThrow(/expected API/);
  });

  it('rejects an addon without the text input exports', () => {
    const older: Partial<NativeAddon> = { ...stubAddon() };
    delete older.foregroundTarget;
    delete older.typeText;
    expect(() => loadNativeAddon('x.node', () => older)).toThrow(/expected API/);
  });

  it('rejects an addon without the replace text export', () => {
    const older: Partial<NativeAddon> = { ...stubAddon() };
    delete older.replaceText;
    expect(() => loadNativeAddon('x.node', () => older)).toThrow(/expected API/);
  });

  it('builds native adapters from an addon loaded by path', async () => {
    const load = vi.fn(() => stubAddon());
    const ports = createNativePorts({ fake: false, addonPath: 'x.node', load });
    expect(load).toHaveBeenCalledWith('x.node');
    expect(ports.backend).toBe('native');
  });

  it('rejects an addon with the wrong shape', () => {
    expect(() => loadNativeAddon('x.node', () => ({}))).toThrow(/expected API/);
  });
});
