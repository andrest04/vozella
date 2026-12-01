import type { ActiveAudioApp } from '../audio-capture/active-audio-apps';
import { computeBufferRms, toMeterValue } from '../audio-capture/level-meter';
import type { AudioFrame, AudioSource } from '../device/audio-capture';
import {
  resolveDictationAppTarget,
  resolveDictationMicrophoneDeviceId,
  resolveDictationSource,
  type AppSettings,
} from '../library/settings';

/** What one dictation listens to. */
export type DictationCaptureSource =
  /** A null device is the system default input. */
  | { readonly kind: 'mic'; readonly deviceId: string | null }
  /** All computer audio: the default render endpoint's loopback. */
  | { readonly kind: 'system' }
  /** One app's audio (process loopback), named by its executable so it survives a restart. */
  | { readonly kind: 'app'; readonly exePath: string; readonly name: string };

/**
 * The source the settings choose. Null when the `app` source is chosen but no app is, which the
 * caller shows as a reason instead of capturing something else.
 */
export function resolveDictationCaptureSource(
  settings: Pick<
    AppSettings,
    'dictationSource' | 'dictationMicrophoneDeviceId' | 'dictationAppExePath' | 'dictationAppName'
  >,
): DictationCaptureSource | null {
  switch (resolveDictationSource(settings)) {
    case 'mic':
      return { kind: 'mic', deviceId: resolveDictationMicrophoneDeviceId(settings) };
    case 'system':
      return { kind: 'system' };
    case 'app': {
      const target = resolveDictationAppTarget(settings);
      return target === null ? null : { kind: 'app', ...target };
    }
  }
}

export type DictationCaptureErrorCode =
  /** A dictation is already capturing. */
  | 'busy'
  /** The chosen app has no live audio session; nothing else is captured in its place. */
  | 'app-not-playing'
  /** The device or the audio process refused to start. */
  | 'start-failed'
  /** The source went away while capturing (unplugged device, closed app, worker failure). */
  | 'source-lost';

export class DictationCaptureError extends Error {
  constructor(
    readonly code: DictationCaptureErrorCode,
    message: string,
    /** The chosen app, for `app-not-playing`. */
    readonly appName: string | null = null,
  ) {
    super(message);
    this.name = 'DictationCaptureError';
  }
}

export interface DictationAudioListener {
  onFrame(frame: AudioFrame): void;
  /** The running capture failed by itself. */
  onError(message: string): void;
}

/**
 * Port: one single-source capture next to (never instead of) a recording, as 16 kHz mono PCM16
 * frames in memory. Adapter: the audio worker's `start` and `stop` commands.
 */
export interface DictationAudioPort {
  /** The apps that have a live audio session right now, with their current root pid. */
  activeApps(): Promise<readonly ActiveAudioApp[]>;
  /** Resolves once the device is open; rejects when it cannot be. */
  start(source: AudioSource, listener: DictationAudioListener): Promise<void>;
  stop(): Promise<void>;
}

export interface DictationClip {
  /** PCM16 little-endian, 16 kHz mono. Empty when the session kept no audio. */
  readonly pcm: Uint8Array;
  /** The length of the heard audio, kept or not. */
  readonly durationMs: number;
  /** Why the source ended by itself before the stop, or null. */
  readonly lost: string | null;
}

export interface DictationCaptureEvents {
  onFrame?(frame: AudioFrame): void;
  /** 0..1 on the meter's dB scale, one per 20 ms frame. */
  onLevel?(level: number): void;
  onEnded?(error: DictationCaptureError): void;
}

export interface DictationStartOptions {
  /**
   * Keep the frames for the clip returned by `stop`. Default true. A streamed session (all
   * computer audio, an app) can turn it off so a long session does not grow without bound.
   */
  readonly retainAudio?: boolean;
}

export type DictationCaptureState = 'idle' | 'starting' | 'capturing' | 'ended';

/** 16 kHz mono PCM16: 32 bytes per millisecond. */
const BYTES_PER_MS = 32;

interface Session {
  readonly retain: boolean;
  readonly chunks: Uint8Array[];
  bytes: number;
  lost: string | null;
}

/**
 * One dictation's audio, from start to stop or cancel. Pure state machine over the port: it works
 * with no recording running and beside one, because the port opens its own stream.
 */
export class DictationCapture {
  private current: DictationCaptureState = 'idle';
  private session: Session | null = null;
  private starting: Promise<void> | null = null;
  private currentLevel = 0;
  private readonly subscribers = new Set<DictationCaptureEvents>();

  constructor(private readonly audio: DictationAudioPort) {}

  get state(): DictationCaptureState {
    return this.current;
  }

  /** The level of the last frame, 0 when idle. */
  get level(): number {
    return this.currentLevel;
  }

  subscribe(events: DictationCaptureEvents): () => void {
    this.subscribers.add(events);
    return () => {
      this.subscribers.delete(events);
    };
  }

  /** Opens the source. Throws `DictationCaptureError`; a failed start leaves the capture idle. */
  start(source: DictationCaptureSource, options: DictationStartOptions = {}): Promise<void> {
    if (this.current !== 'idle') {
      return Promise.reject(new DictationCaptureError('busy', 'a dictation is already running'));
    }
    const session: Session = {
      retain: options.retainAudio ?? true,
      chunks: [],
      bytes: 0,
      lost: null,
    };
    this.session = session;
    this.current = 'starting';
    const starting = this.open(session, source);
    this.starting = starting;
    return starting.finally(() => {
      if (this.starting === starting) this.starting = null;
    });
  }

  /** Ends the session and returns what was heard; null when nothing was running. */
  async stop(): Promise<DictationClip | null> {
    const session = await this.end();
    if (session === null) return null;
    return {
      pcm: concat(session.chunks, session.retain ? session.bytes : 0),
      durationMs: session.bytes / BYTES_PER_MS,
      lost: session.lost,
    };
  }

  /** Ends the session and drops its audio. */
  async cancel(): Promise<void> {
    await this.end();
  }

  private async open(session: Session, source: DictationCaptureSource): Promise<void> {
    try {
      const audioSource = await this.toAudioSource(source);
      await this.audio.start(audioSource, {
        onFrame: (frame) => {
          this.onFrame(session, frame);
        },
        onError: (message) => {
          this.onLost(session, message);
        },
      });
    } catch (error) {
      if (this.session === session) this.reset();
      if (error instanceof DictationCaptureError) throw error;
      throw new DictationCaptureError(
        'start-failed',
        error instanceof Error ? error.message : String(error),
      );
    }
    if (this.session === session && this.current === 'starting') this.current = 'capturing';
  }

  private async toAudioSource(source: DictationCaptureSource): Promise<AudioSource> {
    switch (source.kind) {
      case 'mic':
        return { kind: 'mic', deviceId: source.deviceId };
      case 'system':
        return { kind: 'system' };
      case 'app': {
        const wanted = source.exePath.toLowerCase();
        const live = (await this.audio.activeApps()).find(
          (a) => a.exePath !== null && a.exePath.toLowerCase() === wanted,
        );
        if (live === undefined) {
          throw new DictationCaptureError(
            'app-not-playing',
            `${source.name} is not playing audio`,
            source.name,
          );
        }
        return { kind: 'process', pid: live.processId, includeTree: true };
      }
    }
  }

  private onFrame(session: Session, frame: AudioFrame): void {
    if (this.session !== session || this.current === 'ended') return;
    session.bytes += frame.pcm.byteLength;
    if (session.retain) session.chunks.push(frame.pcm);
    this.currentLevel = toMeterValue(computeBufferRms(frame.pcm, 'int16'));
    for (const events of [...this.subscribers]) {
      events.onFrame?.(frame);
      events.onLevel?.(this.currentLevel);
    }
  }

  private onLost(session: Session, message: string): void {
    if (this.session !== session || this.current !== 'capturing') return;
    session.lost = message;
    this.current = 'ended';
    this.currentLevel = 0;
    // Frees the worker's capture slot; the session stays until stop or cancel collects it.
    void this.audio.stop().catch(() => undefined);
    const error = new DictationCaptureError('source-lost', message);
    for (const events of [...this.subscribers]) events.onEnded?.(error);
  }

  /** Waits for a start in progress, closes the source when it is still open, and goes idle. */
  private async end(): Promise<Session | null> {
    if (this.starting !== null) await this.starting.catch(() => undefined);
    const session = this.session;
    if (session === null) return null;
    const wasCapturing = this.current === 'capturing';
    this.reset();
    // A failed stop still hands back what was heard.
    if (wasCapturing) await this.audio.stop().catch(() => undefined);
    return session;
  }

  private reset(): void {
    this.session = null;
    this.current = 'idle';
    this.currentLevel = 0;
  }
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset + chunk.byteLength > total) break;
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
