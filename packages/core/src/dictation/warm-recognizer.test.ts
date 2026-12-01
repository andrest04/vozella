import { describe, expect, it } from 'vitest';
import type { AsrRecognizer, AsrStream, StreamOptions } from '../transcription/asr-types';
import type {
  CreateRecognizerOptions,
  RecognizerSource,
  SessionRecognizer,
} from '../transcription/recognizer-factory';
import { DICTATION_KEEP_WARM_MS, WarmRecognizerPool, type WarmTimers } from './warm-recognizer';

class CountingRecognizer implements AsrRecognizer {
  disposed = 0;
  streams = 0;
  failStart: Error | null = null;

  constructor(readonly options: CreateRecognizerOptions) {}

  startStream(_options: StreamOptions): Promise<AsrStream> {
    if (this.failStart) return Promise.reject(this.failStart);
    this.streams += 1;
    return Promise.resolve({
      push: () => Promise.resolve(),
      pullAvailable: () => Promise.resolve([]),
      dispose: () => Promise.resolve(),
    });
  }

  dispose(): Promise<void> {
    this.disposed += 1;
    return Promise.resolve();
  }
}

/** Builds a recognizer per call; `gate` holds the load until the test lets it go. */
class CountingSource implements RecognizerSource {
  readonly made: CountingRecognizer[] = [];
  failure: Error | null = null;
  gate: Promise<void> | null = null;

  async create(options: CreateRecognizerOptions = {}): Promise<SessionRecognizer> {
    if (this.gate) await this.gate;
    if (this.failure) throw this.failure;
    const recognizer = new CountingRecognizer(options);
    this.made.push(recognizer);
    return { recognizer, diarization: false };
  }
}

class ManualTimers implements WarmTimers {
  readonly pending: { ms: number; run: () => void }[] = [];
  after(ms: number, run: () => void): () => void {
    const entry = { ms, run };
    this.pending.push(entry);
    return () => {
      const index = this.pending.indexOf(entry);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }
  /** Runs every pending wait, as if its time passed. */
  elapse(): void {
    for (const entry of this.pending.splice(0)) entry.run();
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function setup(keepWarmMs: () => number = () => DICTATION_KEEP_WARM_MS) {
  const source = new CountingSource();
  const timers = new ManualTimers();
  const errors: unknown[] = [];
  const pool = new WarmRecognizerPool({
    source,
    timers,
    keepWarmMs,
    onError: (error) => errors.push(error),
  });
  return { source, timers, pool, errors };
}

const offline: CreateRecognizerOptions = { latency: 'offline', enableDiarization: false };
const live: CreateRecognizerOptions = { latency: 'live', enableDiarization: false };

describe('WarmRecognizerPool', () => {
  it('keeps warm for three minutes by default', () => {
    expect(DICTATION_KEEP_WARM_MS).toBe(3 * 60_000);
  });

  it('a warm-up loads once and the pass that follows uses the same recognizer', async () => {
    const { source, pool } = setup();
    pool.warm(offline);
    const created = await pool.create(offline);
    await created.recognizer.startStream({
      language: 'es',
      interimResults: true,
      diarization: false,
    });
    expect(source.made).toHaveLength(1);
    expect(source.made[0]?.streams).toBe(1);
  });

  it('a pass that ends keeps the recognizer loaded, then disposes it after the keep-warm time', async () => {
    const { source, timers, pool } = setup();
    const created = await pool.create(offline);
    await created.recognizer.dispose();
    expect(source.made[0]?.disposed).toBe(0);
    expect(timers.pending.map((p) => p.ms)).toEqual([DICTATION_KEEP_WARM_MS]);
    timers.elapse();
    await flush();
    expect(source.made[0]?.disposed).toBe(1);
  });

  it('a pass inside the keep-warm time reuses the loaded recognizer and cancels the disposal', async () => {
    const { source, timers, pool } = setup();
    await (await pool.create(offline)).recognizer.dispose();
    const second = await pool.create(offline);
    expect(timers.pending).toHaveLength(0);
    await second.recognizer.dispose();
    expect(source.made).toHaveLength(1);
    expect(source.made[0]?.disposed).toBe(0);
  });

  it('disposing a lease twice releases it once', async () => {
    const { source, timers, pool } = setup();
    const first = await pool.create(offline);
    const second = await pool.create(offline);
    await first.recognizer.dispose();
    await first.recognizer.dispose();
    expect(timers.pending).toHaveLength(0);
    await second.recognizer.dispose();
    timers.elapse();
    await flush();
    expect(source.made[0]?.disposed).toBe(1);
  });

  it('another profile replaces an idle recognizer instead of keeping two loaded', async () => {
    const { source, pool } = setup();
    await (await pool.create(offline)).recognizer.dispose();
    await pool.create(live);
    await flush();
    expect(source.made.map((r) => r.options.latency)).toEqual(['offline', 'live']);
    expect(source.made[0]?.disposed).toBe(1);
  });

  it('a warm-up nobody uses is disposed after the keep-warm time', async () => {
    const { source, timers, pool } = setup();
    pool.warm(live);
    await flush();
    timers.elapse();
    await flush();
    expect(source.made[0]?.disposed).toBe(1);
  });

  it('a warm-up that fails is reported, and the next pass tries again', async () => {
    const { source, pool, errors } = setup();
    source.failure = new Error('model missing');
    pool.warm(offline);
    await flush();
    expect(errors).toHaveLength(1);
    await expect(pool.create(offline)).rejects.toThrow('model missing');
    source.failure = null;
    await pool.create(offline);
    expect(source.made).toHaveLength(1);
  });

  it('a recognizer whose stream cannot start (the engine restarted) is dropped and loaded again', async () => {
    const { source, pool } = setup();
    const created = await pool.create(offline);
    const first = source.made[0];
    if (!first) throw new Error('no recognizer');
    first.failStart = new Error('The speech engine restarted, so this session is over.');
    await expect(
      created.recognizer.startStream({ language: 'es', interimResults: true, diarization: false }),
    ).rejects.toThrow('restarted');
    await created.recognizer.dispose();
    await pool.create(offline);
    expect(source.made).toHaveLength(2);
    expect(first.disposed).toBe(1);
  });

  it('a keep-warm time of zero disposes as soon as the last pass ends', async () => {
    const { source, timers, pool } = setup(() => 0);
    await (await pool.create(offline)).recognizer.dispose();
    await flush();
    expect(timers.pending).toHaveLength(0);
    expect(source.made[0]?.disposed).toBe(1);
  });

  it('dispose lets go of an idle recognizer at once', async () => {
    const { source, timers, pool } = setup();
    await (await pool.create(offline)).recognizer.dispose();
    await pool.dispose();
    expect(timers.pending).toHaveLength(0);
    expect(source.made[0]?.disposed).toBe(1);
  });
});
