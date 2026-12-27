/**
 * Live and offline accuracy of the real engine on a folder of Spanish recordings. Gated: it runs
 * only on Windows with `VOZELLA_ASR_EVAL=1`, and is skipped by the normal unit run.
 *
 *   VOZELLA_ASR_EVAL=1 pnpm --filter @vozella/desktop exec vitest run live-accuracy
 *
 * Corpus: `VOZELLA_ASR_EVAL_DIR` (default C:\Code\vozella-spikes\asr\eval). Each `name.wav`
 * (16 kHz mono PCM16) may have a `name.ref.txt` reference. Without one, the offline transcript is
 * written to `name.draft.txt` (never over an existing draft) to be corrected and renamed.
 * Reports land next to the recordings as `report-<timestamp>.json` and `.md`.
 *
 * Model files come from `VOZELLA_ASR_DL`, as in the real-engine test. Other switches:
 * - `VOZELLA_ASR_EVAL_PACE`: `fast` (default; feeds as fast as the engine takes frames, no drops)
 *   or `realtime` (one 200 ms frame every 200 ms, with the real queue drops).
 * - `VOZELLA_ASR_EVAL_LIVE_LATENCY=offline`: the live pass uses right context 13 with the live
 *   geometry, to measure that lever without changing the app.
 * - `VOZELLA_ASR_EVAL_GPU`: a GPU name to report to the engine (an NVIDIA name tries CUDA);
 *   default none, so the CPU runtime is used.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  charErrorRate,
  clippingRatio,
  punctuationRecall,
  transcriptBody,
  wordErrorRate,
  type AsrEngine,
  type AsrResult,
  type AsrStream,
  type Logger,
  type SourceLevels,
} from '@vozella/core';
import { WavFrameReader, type TranscriptionRuntime } from '@vozella/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Koffi } from '../../workers/asr/nemo-library';
import { createRealEngineKit, type RealEngineKit } from './real-engine-kit';

const enabled = process.env.VOZELLA_ASR_EVAL === '1' && process.platform === 'win32';
const corpus = process.env.VOZELLA_ASR_EVAL_DIR ?? 'C:\\Code\\vozella-spikes\\asr\\eval';
const pace = process.env.VOZELLA_ASR_EVAL_PACE === 'realtime' ? 'realtime' : 'fast';
const liveLatency = process.env.VOZELLA_ASR_EVAL_LIVE_LATENCY === 'offline' ? 'offline' : 'live';
const gpuName = process.env.VOZELLA_ASR_EVAL_GPU ?? null;

const SAMPLE_RATE = 16_000;
const FRAME_MS = 200;
/** Production levels come in 50 ms steps; four per 200 ms frame. */
const LEVEL_STEP_MS = 50;
/** In fast pacing, how many frames may wait in the live queue (capacity 8) before feeding waits. */
const FAST_BACKLOG = 2;
const MARKS = ['¿', '?', '.', ','] as const;

const say = (line: string): void => {
  process.stdout.write(`[asr-eval] ${line}\n`);
};

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (m, c) => {
    say(`warn ${m} ${JSON.stringify(c ?? {})}`);
  },
  error: (m, c) => {
    say(`error ${m} ${JSON.stringify(c ?? {})}`);
  },
};

/**
 * Decorates the engine the runtime uses. For live streams it records when each frame was captured
 * (handed to `pushFrame`) and, when a final result arrives, how long after the capture of the
 * audio holding its last word. Optionally gives the live recognizer the offline right context.
 */
class LiveTimingProbe {
  /** Capture time of each frame, keyed by the samples the live service passes on unchanged. */
  readonly capturedAt = new WeakMap<Float32Array, number>();
  finalLatenciesMs: number[] = [];
  private pushed = 0;
  private waiters: { readonly count: number; readonly resolve: () => void }[] = [];

  reset(): void {
    this.finalLatenciesMs = [];
    this.pushed = 0;
    this.waiters = [];
  }

  /**
   * Resolves once the engine has taken `count` live frames, or after `deadlineMs` so a stalled
   * engine cannot hang the run (the frames then pile up and drop, which the report shows).
   */
  waitForPushed(count: number, deadlineMs = 60_000): Promise<void> {
    if (this.pushed >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, deadlineMs);
      this.waiters.push({
        count,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  readonly wrap = (engine: AsrEngine): AsrEngine => ({
    createRecognizer: async (settings) => {
      const live = settings.latency === 'live';
      const recognizer = await engine.createRecognizer(
        live && liveLatency === 'offline' ? { ...settings, latency: 'offline' } : settings,
      );
      if (!live) return recognizer;
      return {
        startStream: async (options) => this.observe(await recognizer.startStream(options)),
        dispose: () => recognizer.dispose(),
      };
    },
  });

  private observe(stream: AsrStream): AsrStream {
    const pushes: { readonly audioEndMs: number; readonly capturedAtMs: number }[] = [];
    let audioMs = 0;
    const observed: AsrStream = {
      push: async (samples, sampleRate) => {
        audioMs += (samples.length / sampleRate) * 1000;
        pushes.push({
          audioEndMs: audioMs,
          capturedAtMs: this.capturedAt.get(samples) ?? performance.now(),
        });
        try {
          await stream.push(samples, sampleRate);
        } finally {
          this.pushed += 1;
          this.notify();
        }
      },
      pullAvailable: async () => {
        const results = await stream.pullAvailable();
        const now = performance.now();
        for (const result of results) {
          if (!result.isFinal || result.transcript.trim() === '') continue;
          const lastMs = lastWordEndMs(result);
          const holder = pushes.find((p) => p.audioEndMs >= lastMs) ?? pushes.at(-1);
          if (holder) this.finalLatenciesMs.push(now - holder.capturedAtMs);
        }
        return results;
      },
      dispose: () => stream.dispose(),
    };
    const drain = stream.drain?.bind(stream);
    return drain ? { ...observed, drain } : observed;
  }

  private notify(): void {
    const ready = this.waiters.filter((w) => this.pushed >= w.count);
    this.waiters = this.waiters.filter((w) => this.pushed < w.count);
    for (const waiter of ready) waiter.resolve();
  }
}

/** The end of the last word, or the audio the engine had processed when it has no word times. */
function lastWordEndMs(result: AsrResult): number {
  const ends = result.words.map((w) => w.endMs);
  return ends.length > 0 ? Math.max(...ends) : result.audioProcessedSeconds * 1000;
}

/** Nearest-rank percentile; null without values. */
function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? null;
}

/** The frame as the mixer reports it: one RMS per 50 ms, all of it on the microphone side. */
function levelsOf(frame: Float32Array): SourceLevels[] {
  const step = (SAMPLE_RATE * LEVEL_STEP_MS) / 1000;
  const levels: SourceLevels[] = [];
  for (let start = 0; start < frame.length; start += step) {
    const piece = frame.subarray(start, start + step);
    let sum = 0;
    for (const s of piece) sum += s * s;
    levels.push({ microphone: Math.sqrt(sum / piece.length), output: 0 });
  }
  return levels;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Accuracy {
  readonly werRaw: number;
  readonly werLoose: number;
  readonly cerRaw: number;
  readonly cerLoose: number;
  readonly punctuation: Record<string, number | null>;
}

function accuracyOf(reference: string | null, hypothesis: string): Accuracy | null {
  if (reference === null) return null;
  return {
    werRaw: wordErrorRate(reference, hypothesis, 'raw'),
    werLoose: wordErrorRate(reference, hypothesis, 'loose'),
    cerRaw: charErrorRate(reference, hypothesis, 'raw'),
    cerLoose: charErrorRate(reference, hypothesis, 'loose'),
    punctuation: punctuationRecall(reference, hypothesis, MARKS),
  };
}

interface PathResult {
  readonly text: string;
  readonly elapsedMs: number;
  readonly backend: string | null;
  readonly fallbackReason: string | null;
  readonly accuracy: Accuracy | null;
}

interface LiveResult extends PathResult {
  readonly droppedMs: number | null;
  readonly totalMs: number | null;
  readonly finals: number;
  readonly finalLatencyP50Ms: number | null;
  readonly finalLatencyP95Ms: number | null;
}

interface FileResult {
  readonly file: string;
  readonly audioSeconds: number;
  readonly clippingRatio: number;
  /** `reference`, or why there are no metrics. */
  readonly note: string;
  readonly live: LiveResult;
  readonly offline: PathResult;
}

/** Feeds the WAV through the live service in 200 ms frames, as the recording pump does. */
async function runLive(
  runtime: TranscriptionRuntime,
  probe: LiveTimingProbe,
  wav: string,
): Promise<{ committed: string; elapsedMs: number; clipping: number; audioSeconds: number }> {
  probe.reset();
  const source = new WavFrameReader().open(wav);
  if (source.sampleRate !== SAMPLE_RATE) {
    source.close();
    throw new Error(`${wav}: ${String(source.sampleRate)} Hz; the corpus must be 16 kHz mono`);
  }
  const started = performance.now();
  await runtime.live.start({ language: 'es', recordedAtMs: null, speakerDiarization: false });
  const buffer = new Float32Array((SAMPLE_RATE * FRAME_MS) / 1000);
  let samples = 0;
  let clipped = 0;
  let frames = 0;
  try {
    for (;;) {
      const n = source.read(buffer);
      if (n === 0) break;
      const frame = buffer.slice(0, n);
      samples += n;
      clipped += clippingRatio(frame) * n;
      probe.capturedAt.set(frame, performance.now());
      runtime.live.pushFrame(frame, SAMPLE_RATE, levelsOf(frame));
      frames += 1;
      if (pace === 'realtime') await sleep(FRAME_MS);
      else await probe.waitForPushed(frames - FAST_BACKLOG);
    }
  } finally {
    source.close();
  }
  const committed = await runtime.live.stop();
  return {
    committed,
    elapsedMs: performance.now() - started,
    clipping: samples === 0 ? 0 : clipped / samples,
    audioSeconds: samples / SAMPLE_RATE,
  };
}

const readText = (file: string): string => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');

const pct = (value: number | null | undefined): string =>
  value === null || value === undefined ? '-' : `${(value * 100).toFixed(1)}%`;
const ms = (value: number | null): string => (value === null ? '-' : value.toFixed(0));

function markdownReport(results: readonly FileResult[], stamp: string): string {
  const lines = [
    `# Live accuracy eval ${stamp}`,
    '',
    `Pace: ${pace}. Live right context: ${liveLatency === 'offline' ? '13 (forced)' : 'live profile'}. GPU name: ${gpuName ?? 'none'}.`,
    'Punctuation is count-based recall, not positional. Latency is from frame capture to final.',
    '',
    '| File | Path | WER raw | WER loose | CER raw | CER loose | ¿ | ? | . | , | Dropped | Final p50/p95 ms | Clip | Backend | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of results) {
    for (const [name, p] of [
      ['live', r.live],
      ['offline', r.offline],
    ] as const) {
      const a = p.accuracy;
      const live = name === 'live' ? r.live : null;
      const dropped =
        live?.droppedMs !== null && live?.droppedMs !== undefined && live.totalMs
          ? `${ms(live.droppedMs)}/${ms(live.totalMs)} ms`
          : '-';
      const latency = live ? `${ms(live.finalLatencyP50Ms)}/${ms(live.finalLatencyP95Ms)}` : '-';
      const backend = `${p.backend ?? '?'}${p.fallbackReason ? ` (fallback: ${p.fallbackReason})` : ''}`;
      lines.push(
        `| ${r.file} | ${name} | ${pct(a?.werRaw)} | ${pct(a?.werLoose)} | ${pct(a?.cerRaw)} | ${pct(a?.cerLoose)} | ${MARKS.map((m) => pct(a?.punctuation[m])).join(' | ')} | ${dropped} | ${latency} | ${pct(r.clippingRatio)} | ${backend} | ${r.note} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

describe.skipIf(!enabled)('live accuracy eval (real engine, gated)', () => {
  let work = '';
  let kit: RealEngineKit | null = null;
  const previousDataRoot = process.env.VOZELLA_DATA_ROOT;

  beforeAll(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'vozella-asr-eval-'));
    // The runtime reads no data root, but no run may ever fall back to the real folders.
    process.env.VOZELLA_DATA_ROOT = path.join(work, 'data');
    const koffi = createRequire(import.meta.url)('koffi') as Koffi;
    kit = createRealEngineKit({ work, koffi, logger });
  });

  afterAll(async () => {
    await kit?.dispose();
    kit = null;
    if (previousDataRoot === undefined) delete process.env.VOZELLA_DATA_ROOT;
    else process.env.VOZELLA_DATA_ROOT = previousDataRoot;
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The loaded DLLs stay locked until this process ends; the OS temp folder is cleaned later.
    }
  });

  it(
    'transcribes every corpus WAV live and offline and writes the report',
    async () => {
      if (!fs.existsSync(corpus)) throw new Error(`corpus folder not found: ${corpus}`);
      const wavs = fs
        .readdirSync(corpus)
        .filter((f) => f.toLowerCase().endsWith('.wav'))
        .sort();
      expect(wavs.length, `no .wav files in ${corpus}`).toBeGreaterThan(0);

      const probe = new LiveTimingProbe();
      if (!kit) throw new Error('kit not built');
      const { runtime } = kit.build(gpuName, { wrapEngine: probe.wrap });
      const results: FileResult[] = [];

      for (const file of wavs) {
        const wav = path.join(corpus, file);
        const base = file.slice(0, -'.wav'.length);
        const refFile = path.join(corpus, `${base}.ref.txt`);
        const reference = fs.existsSync(refFile) ? transcriptBody(readText(refFile)) : null;
        say(`${file}: live (${pace})`);

        const live = await runLive(runtime, probe, wav);
        const liveUsage = runtime.status.current;
        const drops = runtime.status.lastLiveDrops;
        const liveText = transcriptBody(live.committed);

        say(`${file}: offline`);
        const offlineStarted = performance.now();
        const offlineCommitted = await runtime.offline.transcribe({
          audioPath: wav,
          language: 'es',
          recordedAtMs: null,
          speakerDiarization: false,
        });
        const offlineElapsedMs = performance.now() - offlineStarted;
        const offlineUsage = runtime.status.current;
        const offlineText = transcriptBody(offlineCommitted);

        let note = 'reference';
        if (reference === null) {
          const draft = path.join(corpus, `${base}.draft.txt`);
          if (fs.existsSync(draft)) {
            note = `no ${base}.ref.txt; ${base}.draft.txt kept, metrics skipped`;
          } else {
            fs.writeFileSync(draft, `${offlineText}\n`, 'utf8');
            note = `no ${base}.ref.txt; wrote ${base}.draft.txt, metrics skipped`;
          }
        }

        results.push({
          file,
          audioSeconds: live.audioSeconds,
          clippingRatio: live.clipping,
          note,
          live: {
            text: liveText,
            elapsedMs: live.elapsedMs,
            backend: liveUsage?.backend ?? null,
            fallbackReason: liveUsage?.fallbackReason ?? null,
            accuracy: accuracyOf(reference, liveText),
            droppedMs: drops?.droppedMs ?? null,
            totalMs: drops?.totalMs ?? null,
            finals: probe.finalLatenciesMs.length,
            finalLatencyP50Ms: percentile(probe.finalLatenciesMs, 0.5),
            finalLatencyP95Ms: percentile(probe.finalLatenciesMs, 0.95),
          },
          offline: {
            text: offlineText,
            elapsedMs: offlineElapsedMs,
            backend: offlineUsage?.backend ?? null,
            fallbackReason: offlineUsage?.fallbackReason ?? null,
            accuracy: accuracyOf(reference, offlineText),
          },
        });
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const json = path.join(corpus, `report-${stamp}.json`);
      const markdown = markdownReport(results, stamp);
      fs.writeFileSync(
        json,
        `${JSON.stringify({ stamp, pace, liveLatency, gpuName, results }, null, 2)}\n`,
        'utf8',
      );
      fs.writeFileSync(path.join(corpus, `report-${stamp}.md`), markdown, 'utf8');
      say(`report: ${json}`);
      process.stdout.write(`\n${markdown}\n`);
      expect(results).toHaveLength(wavs.length);
    },
    6 * 60 * 60_000,
  );
});
