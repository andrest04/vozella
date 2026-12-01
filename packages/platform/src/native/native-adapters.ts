import type {
  AudioCapturePort,
  AudioFileDecoder,
  AudioFrame,
  AudioSessionSnapshot,
  AudioSessionSource,
  AudioSource,
  CaptureSession,
  CaptureStopped,
  FileVersionInfo,
  HoldKeyEvent,
  HoldKeyPort,
  HoldKeySession,
  MicrophoneDevice,
  MicrophoneDeviceSource,
  OsBuildProbe,
  ForegroundTarget,
  ProcessDetails,
  ProcessInfoProvider,
  TextInjectorPort,
  TypeTextResult,
} from '@vozella/core';
import { isBackspaceCount } from '@vozella/core';
import type { ProcessJobPort } from '../llama/process-guard';
import type { NativeAddon, NativeKeyChord, NativeSessionMonitor } from './addon';
import { parseKeyChord } from './key-chord';
import type { TopLevelWindowInfo, WindowLister } from './window-scanner';

/** Adapter: audio capture through the Rust addon. */
export class NativeAudioCapture implements AudioCapturePort {
  constructor(
    private readonly addon: NativeAddon,
    private readonly onError: (error: Error) => void = () => undefined,
  ) {}

  start(
    source: AudioSource,
    onFrame: (frame: AudioFrame) => void,
    onStopped?: CaptureStopped,
  ): Promise<CaptureSession> {
    try {
      let stoppedReported = false;
      const handle = this.addon.startCapture(
        source.kind === 'process'
          ? { kind: 'process', pid: source.pid, includeTree: source.includeTree }
          : source.kind === 'mic'
            ? // napi reads a missing field as None but rejects null, so the id is left out.
              source.deviceId
              ? { kind: 'mic', deviceId: source.deviceId }
              : { kind: 'mic' }
            : { kind: source.kind },
        (error, frame) => {
          if (error) {
            this.onError(error);
            return;
          }
          onFrame({ pcm: frame.pcm, tsMs: frame.tsMs, synthesized: frame.synthesized });
        },
        (error, info) => {
          if (error) {
            this.onError(error);
            return;
          }
          // the stop is reported once per capture, whatever the addon does.
          if (stoppedReported) return;
          stoppedReported = true;
          const reason = info.error;
          onStopped?.(reason ? new Error(reason) : null);
        },
      );
      return Promise.resolve({ stop: () => handle.stop() });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

/** Adapter: top-level window listing through the Rust addon (runs off the JS loop). */
export class NativeWindowLister implements WindowLister {
  constructor(private readonly addon: NativeAddon) {}

  listWindows(): Promise<readonly TopLevelWindowInfo[]> {
    return this.addon.listTopLevelWindows();
  }
}

/** Adapter: kill-on-close Job Object through the Rust addon. */
export class NativeProcessJob implements ProcessJobPort {
  constructor(private readonly addon: NativeAddon) {}

  assign(pid: number): void {
    this.addon.assignToKillOnCloseJob(pid);
  }
}

/** Adapter: the active capture endpoints through the Rust addon. */
export class NativeMicrophoneDevices implements MicrophoneDeviceSource {
  constructor(private readonly addon: NativeAddon) {}

  list(): MicrophoneDevice[] {
    return this.addon.listMicrophones().map((d) => ({ id: d.id, name: d.name }));
  }
}

/** Adapter: render sessions and their peaks through the Rust addon. */
export class NativeAudioSessionSource implements AudioSessionSource {
  private monitor: NativeSessionMonitor | undefined;

  constructor(private readonly addon: NativeAddon) {}

  enumerate(): readonly AudioSessionSnapshot[] {
    try {
      this.monitor ??= new this.addon.SessionMonitor();
      return this.monitor.enumerate();
    } catch {
      return [];
    }
  }

  readPeaks(): ReadonlyMap<number, number> {
    const peaks = new Map<number, number>();
    try {
      for (const s of this.monitor?.readPeaks() ?? []) {
        peaks.set(s.processId, Math.max(peaks.get(s.processId) ?? 0, s.peak));
      }
    } catch {
      // Meters are best effort.
    }
    return peaks;
  }

  dispose(): void {
    this.monitor?.dispose();
    this.monitor = undefined;
  }
}

/** Adapter: process and file-version queries through the Rust addon. */
export class NativeProcessInfo implements ProcessInfoProvider {
  constructor(private readonly addon: NativeAddon) {}

  getProcess(processId: number): ProcessDetails | null {
    const p = this.addon.getProcessDetails(processId);
    if (!p) return null;
    return {
      processId: p.processId,
      parentProcessId: p.parentProcessId,
      exePath: p.exePath ?? null,
      processName: p.processName,
      startTimeUtcMs: p.startTimeUtcMs ?? null,
    };
  }

  getVersionInfo(exePath: string): FileVersionInfo | null {
    try {
      const v = this.addon.getVersionDetails(exePath);
      if (!v) return null;
      return { fileDescription: v.fileDescription ?? null, productName: v.productName ?? null };
    } catch {
      return null;
    }
  }
}

/** Adapter: the Windows build number. */
export class NativeOsBuild implements OsBuildProbe {
  constructor(private readonly addon: NativeAddon) {}

  windowsBuild(): number {
    return this.addon.windowsBuild();
  }
}

/** Adapter: typing into the focused field of another app through the Rust addon. */
export class NativeTextInjector implements TextInjectorPort {
  constructor(private readonly addon: NativeAddon) {}

  foregroundTarget(): ForegroundTarget | null {
    const t = this.addon.foregroundTarget();
    if (!t) return null;
    return {
      windowHandle: t.windowHandle,
      focusHandle: t.focusHandle ?? null,
      processId: t.processId,
      processName: t.processName ?? null,
      isOwnProcess: t.isOwnProcess,
      menuOpen: t.menuOpen,
      modifiersHeld: t.modifiersHeld,
      blocked: t.blocked,
    };
  }

  typeText(text: string): TypeTextResult {
    const r = this.addon.typeText(text);
    return { sent: r.sent, expected: r.expected };
  }

  replaceText(backspaces: number, text: string): TypeTextResult {
    // napi would wrap a negative count and truncate a fraction; refuse both before the addon.
    if (!isBackspaceCount(backspaces)) {
      throw new RangeError(`cannot press ${String(backspaces)} backspaces`);
    }
    const r = this.addon.replaceText(backspaces, text);
    return { sent: r.sent, expected: r.expected };
  }
}

/** The chord of an accelerator, or an error saying it cannot be held. */
export function holdableChord(accelerator: string): NativeKeyChord {
  const chord = parseKeyChord(accelerator);
  if (!chord) throw new Error(`the shortcut "${accelerator}" cannot be held`);
  return chord;
}

const HOLD_KEY_EVENTS: ReadonlySet<string> = new Set<HoldKeyEvent>(['down', 'up', 'escape']);

const isHoldKeyEvent = (event: string): event is HoldKeyEvent => HOLD_KEY_EVENTS.has(event);

/** Adapter: hold-to-talk through the Rust addon's low-level keyboard hook. */
export class NativeHoldKey implements HoldKeyPort {
  constructor(
    private readonly addon: NativeAddon,
    private readonly onError: (error: Error) => void = () => undefined,
  ) {}

  start(accelerator: string, onEvent: (event: HoldKeyEvent) => void): HoldKeySession {
    let stopped = false;
    const handle = this.addon.startKeyHook(holdableChord(accelerator), (error, event) => {
      // An event queued by the hook thread can arrive after stop; it is dropped.
      if (stopped) return;
      if (error) {
        this.onError(error);
        return;
      }
      if (isHoldKeyEvent(event)) onEvent(event);
    });
    return {
      setAccelerator: (next) => handle.setChord(holdableChord(next)),
      setEscapeCapture: (on) => handle.setEscapeCapture(on),
      stop: () => {
        if (stopped) return;
        stopped = true;
        handle.stop();
      },
    };
  }
}

/** Opens audio files through Media Foundation: 16 kHz mono PCM16 out, any channel count in. */
export function openNativeDecoder(addon: NativeAddon, path: string): AudioFileDecoder {
  const decoder = addon.openAudioDecoder(path);
  return { read: () => decoder.read(), close: () => decoder.close() };
}
