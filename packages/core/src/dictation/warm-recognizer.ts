import type { AsrRecognizer, AsrStream, StreamOptions } from '../transcription/asr-types';
import type {
  CreateRecognizerOptions,
  RecognizerSource,
  SessionRecognizer,
} from '../transcription/recognizer-factory';

/**
 * How long the local engine stays loaded after the last dictation. Loading the model takes
 * seconds; a user who dictates again within a few minutes should not wait for it each time.
 */
export const DICTATION_KEEP_WARM_MS = 3 * 60_000;

/** Time is injected so the pool stays deterministic in tests. */
export interface WarmTimers {
  /** Runs `run` after `ms`; the returned function cancels it. */
  after(ms: number, run: () => void): () => void;
}

export interface WarmRecognizerPoolDeps {
  /** Where the recognizer is really built: the local engine's factory. */
  readonly source: RecognizerSource;
  readonly timers: WarmTimers;
  /**
   * How long an unused recognizer stays loaded, asked each time the last pass ends. Zero disposes
   * it at once (the app does that while a recording's live pass holds its own copy on the GPU).
   */
  readonly keepWarmMs?: () => number;
  /** A warm-up that failed; the next pass loads again and fails in its own right. */
  readonly onError?: (error: unknown) => void;
}

interface Entry {
  readonly key: string;
  readonly loading: Promise<SessionRecognizer>;
  leases: number;
  cancelIdle: (() => void) | null;
}

const keyOf = (options: CreateRecognizerOptions): string =>
  `${options.latency ?? 'live'}|${options.enableDiarization === true ? 'diar' : 'plain'}`;

/**
 * One recognizer kept loaded between dictations. A pass gets a lease on it: the lease's
 * `dispose` releases instead of unloading, and the recognizer is unloaded once no pass has used
 * it for the keep-warm time. A pass with another profile (offline clip, live stream) replaces an
 * idle recognizer, so at most one is loaded for dictation when nothing runs.
 */
export class WarmRecognizerPool implements RecognizerSource {
  private entry: Entry | null = null;

  constructor(private readonly deps: WarmRecognizerPoolDeps) {}

  /** Starts loading the recognizer for this profile, if it is not loaded yet. Never throws. */
  warm(options: CreateRecognizerOptions): void {
    const entry = this.acquire(options);
    if (entry === null) return;
    entry.loading.then(
      () => {
        if (entry.leases === 0 && entry.cancelIdle === null) this.scheduleIdle(entry);
      },
      (error: unknown) => {
        this.deps.onError?.(error);
      },
    );
  }

  async create(options: CreateRecognizerOptions = {}): Promise<SessionRecognizer> {
    const entry = this.acquire(options);
    // Another profile is in use by a running pass: this one gets its own, unpooled.
    if (entry === null) return this.deps.source.create(options);
    entry.leases += 1;
    entry.cancelIdle?.();
    entry.cancelIdle = null;
    let created: SessionRecognizer;
    try {
      created = await entry.loading;
    } catch (error) {
      entry.leases -= 1;
      throw error;
    }
    return { ...created, recognizer: this.lease(entry, created.recognizer) };
  }

  /** On quit: an idle recognizer is unloaded now; one in use is unloaded when its pass ends. */
  async dispose(): Promise<void> {
    const entry = this.entry;
    if (entry === null || entry.leases > 0) return;
    await this.unload(entry);
  }

  /** The entry for this profile, loading it when needed; null when another profile is in use. */
  private acquire(options: CreateRecognizerOptions): Entry | null {
    const key = keyOf(options);
    const current = this.entry;
    if (current !== null && current.key === key) return current;
    if (current !== null) {
      if (current.leases > 0) return null;
      void this.unload(current);
    }
    const entry: Entry = {
      key,
      loading: this.deps.source.create(options),
      leases: 0,
      cancelIdle: null,
    };
    // A failed load is forgotten, so the next pass tries again.
    entry.loading.catch(() => {
      if (this.entry === entry) this.entry = null;
    });
    this.entry = entry;
    return entry;
  }

  private lease(entry: Entry, recognizer: AsrRecognizer): AsrRecognizer {
    let released = false;
    return {
      startStream: async (options: StreamOptions): Promise<AsrStream> => {
        try {
          return await recognizer.startStream(options);
        } catch (error) {
          // A recognizer that cannot start a stream is gone (the engine process restarted).
          if (this.entry === entry) this.entry = null;
          await recognizer.dispose().catch(() => undefined);
          throw error;
        }
      },
      dispose: () => {
        if (released) return Promise.resolve();
        released = true;
        entry.leases -= 1;
        if (entry.leases > 0 || this.entry !== entry) return Promise.resolve();
        this.scheduleIdle(entry);
        return Promise.resolve();
      },
    };
  }

  private scheduleIdle(entry: Entry): void {
    const ms = this.deps.keepWarmMs?.() ?? DICTATION_KEEP_WARM_MS;
    if (ms <= 0) {
      void this.unload(entry);
      return;
    }
    entry.cancelIdle?.();
    entry.cancelIdle = this.deps.timers.after(ms, () => {
      entry.cancelIdle = null;
      if (this.entry === entry && entry.leases === 0) void this.unload(entry);
    });
  }

  private async unload(entry: Entry): Promise<void> {
    if (this.entry === entry) this.entry = null;
    entry.cancelIdle?.();
    entry.cancelIdle = null;
    try {
      const created = await entry.loading;
      await created.recognizer.dispose();
    } catch {
      // A load that failed has nothing to unload; a failed unload is the engine's to report.
    }
  }
}
