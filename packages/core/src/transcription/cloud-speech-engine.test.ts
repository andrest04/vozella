import { describe, expect, it } from 'vitest';
import { CancelSource, type CancelSignal } from '../cancel';
import { ApiProviderError, type ApiFailureKind } from '../summaries/api-failure';
import { StreamingTranscriptAccumulator } from './accumulator';
import type { AsrResult, AsrStream } from './asr-types';
import {
  CLOUD_CHUNK_MIN_MS,
  CLOUD_CHUNK_TARGET_MS,
  CLOUD_MIN_UPLOAD_MS,
  CLOUD_PROMPT_MAX_CHARS,
  CLOUD_QUIET_SEARCH_MS,
  CLOUD_RATE_LIMIT_DEFAULT_WAIT_MS,
  CLOUD_RATE_LIMIT_MAX_RETRIES,
  CLOUD_RATE_LIMIT_MAX_WAIT_MS,
  CLOUD_SILENCE_RMS,
  CLOUD_TRANSIENT_BACKOFF_MS,
  CLOUD_TRANSIENT_MAX_RETRIES,
  CloudSpeechEngine,
  isFatalSpeechFailure,
  isSilentAudio,
} from './cloud-speech-engine';
import { TranscriptionCancelledError } from './ports';
import { FakeSpeechTimer, ScriptedSpeechToTextClient } from './test-kit';

/** A low rate keeps the arrays small; the engine works in milliseconds of whatever rate it gets. */
const RATE = 1000;
const ms = (samples: number): number => (samples * 1000) / RATE;

/** `durationMs` of audio at one loudness, with silence in the given ranges. */
function audio(durationMs: number, silences: readonly (readonly [number, number])[] = []) {
  const samples = new Float32Array((durationMs * RATE) / 1000).fill(0.5);
  for (const [from, to] of silences) samples.fill(0, (from * RATE) / 1000, (to * RATE) / 1000);
  return samples;
}

const failure = (kind: ApiFailureKind, retryAfterMs: number | null = null) =>
  new ApiProviderError('ElevenLabs', kind, null, undefined, retryAfterMs);

async function open(options: { cancel?: CancelSignal; language?: string } = {}) {
  const client = new ScriptedSpeechToTextClient();
  const timer = new FakeSpeechTimer();
  const engine = new CloudSpeechEngine({ client, timer });
  const recognizer = await engine.createRecognizer({ latency: 'offline' }, options.cancel);
  const stream = await recognizer.startStream({
    language: options.language ?? 'es-US',
    interimResults: true,
    diarization: false,
  });
  return { client, timer, stream };
}

/** Lets the pump take every step it can without more input. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

const drained = async (stream: AsrStream) => {
  if (!stream.drain) throw new Error('the cloud stream must drain');
  const coverage = await stream.drain();
  return { coverage, results: await stream.pullAvailable() };
};

const lengths = (client: ScriptedSpeechToTextClient): number[] =>
  client.requests.map((request) => ms(request.samples.length));

describe('cloud speech engine: the passes it serves', () => {
  it.each(['live', 'dictation'] as const)('refuses the %s profile', async (latency) => {
    const engine = new CloudSpeechEngine({
      client: new ScriptedSpeechToTextClient(),
      timer: new FakeSpeechTimer(),
    });
    await expect(engine.createRecognizer({ latency })).rejects.toThrow('recorded audio');
  });
});

describe('cloud speech engine: cutting pieces', () => {
  it('keeps the policy numbers consistent with each other', () => {
    expect(CLOUD_CHUNK_TARGET_MS).toBe(60_000);
    expect(CLOUD_CHUNK_MIN_MS).toBe(10_000);
    expect(CLOUD_CHUNK_TARGET_MS - CLOUD_QUIET_SEARCH_MS).toBeGreaterThanOrEqual(
      CLOUD_CHUNK_MIN_MS,
    );
  });

  it('cuts at the quietest point near the end of the window, so a word is not split', async () => {
    const { client, stream } = await open();
    await stream.push(audio(71_000, [[58_000, 58_200]]), RATE);
    await settle();
    const [length] = lengths(client);
    expect(length).toBeGreaterThan(58_000);
    expect(length).toBeLessThan(58_200);
  });

  it('never cuts a piece under the minimum: a pause before the search window is ignored', async () => {
    const { client, stream } = await open();
    await stream.push(audio(71_000, [[50_000, 50_500]]), RATE);
    await settle();
    const [length] = lengths(client);
    expect(length).toBeGreaterThanOrEqual(CLOUD_CHUNK_MIN_MS);
    expect(length).toBeGreaterThan(CLOUD_CHUNK_TARGET_MS - CLOUD_QUIET_SEARCH_MS);
  });

  it('pieces are about a minute long', async () => {
    const { client, stream } = await open();
    await stream.push(audio(69_000), RATE);
    // Under target + minimum nothing is cut yet: the rest could still be a tail too short to stand alone.
    expect(client.requests).toHaveLength(0);
    await stream.push(audio(2_000), RATE);
    expect(client.requests).toHaveLength(1);
    const [length] = lengths(client);
    expect(length).toBeGreaterThan(CLOUD_CHUNK_TARGET_MS - CLOUD_QUIET_SEARCH_MS);
    expect(length).toBeLessThanOrEqual(CLOUD_CHUNK_TARGET_MS);
  });

  it('the final tail is transcribed on drain, however short', async () => {
    const { client, stream } = await open();
    await stream.push(audio(3_000), RATE);
    const { coverage, results } = await drained(stream);
    expect(lengths(client)).toEqual([3_000]);
    expect(results.map((result) => result.transcript)).toEqual(['piece0']);
    expect(coverage).toEqual({ lostMs: 0 });
  });

  it('drain joins a tail under the minimum to the piece before it', async () => {
    const { client, stream } = await open();
    await stream.push(audio(59_000), RATE);
    // 59 s + 8 s is under target + minimum: one request of 67 s, not 60 s and a 7 s tail.
    await stream.push(audio(8_000), RATE);
    await settle();
    expect(client.requests).toHaveLength(0);
    await drained(stream);
    expect(lengths(client)).toEqual([67_000]);
  });

  it('drain with nothing buffered sends nothing', async () => {
    const { client, stream } = await open();
    const { coverage, results } = await drained(stream);
    expect(client.requests).toHaveLength(0);
    expect(results).toEqual([]);
    expect(coverage).toEqual({ lostMs: 0 });
  });
});

describe('cloud speech engine: results', () => {
  it('word times and audioProcessedSeconds are absolute in the stream', async () => {
    const { client, stream } = await open();
    await stream.push(audio(71_000), RATE);
    const { results } = await drained(stream);
    expect(results).toHaveLength(2);
    const firstLength = lengths(client)[0] ?? 0;
    const [first, second] = results as [AsrResult, AsrResult];
    expect(first.words).toEqual([{ startMs: 100, endMs: 200, speakerTag: 0, text: 'piece0' }]);
    expect(first.audioProcessedSeconds).toBeCloseTo(firstLength / 1000, 5);
    expect(second.words).toEqual([
      { startMs: firstLength + 100, endMs: firstLength + 200, speakerTag: 0, text: 'piece1' },
    ]);
    expect(second.audioProcessedSeconds).toBeCloseTo(71, 5);
    expect(results.every((result) => result.isFinal)).toBe(true);
  });

  it('a silent piece adds no result', async () => {
    const { client, stream } = await open();
    client.answer = (_call, request) => ({
      text: '',
      words: [],
      durationMs: ms(request.samples.length),
    });
    await stream.push(audio(4_000), RATE);
    const { results, coverage } = await drained(stream);
    expect(results).toEqual([]);
    expect(coverage).toEqual({ lostMs: 0 });
  });

  it('transcribes strictly in order with one request in flight', async () => {
    const { client, stream } = await open();
    client.hold();
    const done = stream.push(audio(200_000), RATE).then(() => drained(stream));
    await settle();
    expect(client.requests).toHaveLength(1);
    for (let i = 0; i < 8; i += 1) {
      await settle();
      client.release();
    }
    const { results } = await done;
    expect(client.requests).toHaveLength(4);
    expect(client.maxInFlight).toBe(1);
    expect(results.map((result) => result.transcript)).toEqual(
      client.requests.map((_request, call) => `piece${String(call)}`),
    );
    const ends = results.map((result) => result.audioProcessedSeconds);
    expect([...ends].sort((a, b) => a - b)).toEqual(ends);
  });

  it('passes the language and the end of the previous text as the prompt', async () => {
    const { client, stream } = await open({ language: 'es-US' });
    const long = `${'palabra '.repeat(100)}final`;
    client.answer = (call, request) => ({
      text: call === 0 ? long : 'next',
      words: [{ text: 'x', startMs: 0, endMs: 10 }],
      durationMs: ms(request.samples.length),
    });
    await stream.push(audio(71_000), RATE);
    await drained(stream);
    expect(client.requests.length).toBeGreaterThanOrEqual(2);
    expect(client.requests[0]?.language).toBe('es-US');
    expect(client.requests[0]?.prompt ?? null).toBeNull();
    const prompt = client.requests[1]?.prompt ?? '';
    expect(prompt.endsWith('final')).toBe(true);
    expect(prompt.length).toBeLessThanOrEqual(CLOUD_PROMPT_MAX_CHARS);
    // Cut at a word: never half of one.
    expect(prompt.startsWith('palabra')).toBe(true);
  });

  it('push waits for the request once a whole piece is buffered', async () => {
    const { client, stream } = await open();
    client.hold();
    let pushed = false;
    const push = stream.push(audio(71_000), RATE).then(() => {
      pushed = true;
    });
    await settle();
    expect(client.requests).toHaveLength(1);
    expect(pushed).toBe(false);
    client.release();
    await push;
    expect(pushed).toBe(true);
  });

  it('stamped lines from cloud results have the format of local results', async () => {
    const { client, stream } = await open();
    client.answer = (_call, request) => ({
      text: 'hola a todos',
      words: [
        { text: 'hola', startMs: 1_000, endMs: 1_300 },
        { text: 'a', startMs: 1_350, endMs: 1_400 },
        { text: 'todos', startMs: 1_450, endMs: 2_000 },
      ],
      durationMs: ms(request.samples.length),
    });
    await stream.push(audio(71_000), RATE);
    const { results } = await drained(stream);
    const cloud = new StreamingTranscriptAccumulator(null);
    for (const result of results) cloud.apply(result);

    const firstLength = lengths(client)[0] ?? 0;
    const local = new StreamingTranscriptAccumulator(null);
    for (const offset of [0, firstLength]) {
      local.apply({
        isFinal: true,
        transcript: 'hola a todos',
        audioProcessedSeconds: 0,
        words: [
          { startMs: offset + 1_000, endMs: offset + 1_300, speakerTag: 0, text: 'hola' },
          { startMs: offset + 1_350, endMs: offset + 1_400, speakerTag: 0, text: 'a' },
          { startMs: offset + 1_450, endMs: offset + 2_000, speakerTag: 0, text: 'todos' },
        ],
      });
    }
    expect(cloud.committedText).toBe(local.committedText);
    const lines = cloud.committedText.split('\n');
    expect(lines[0]).toBe('[00:01.00-00:02.00] hola a todos');
    for (const line of lines)
      expect(line).toMatch(/^\[\d{2,}:\d{2}\.\d{2}-\d{2,}:\d{2}\.\d{2}\] \S/);
    // No speaker labels: the endpoint returns no speakers.
    expect(cloud.committedText).not.toContain('Speaker-');
    expect(cloud.committedText).not.toContain('[ You ]');
  });
});

describe('isFatalSpeechFailure', () => {
  it.each(['KeyMissing', 'KeyInvalid', 'QuotaExceeded', 'ModelNotFound'] as const)(
    '%s ends a live pass: waiting cannot fix it',
    (kind) => {
      expect(isFatalSpeechFailure(failure(kind))).toBe(true);
    },
  );

  it.each(['RateLimited', 'Network', 'TimedOut', 'EmptyOutput', 'Unknown'] as const)(
    '%s is a gap, not the end of the pass',
    (kind) => {
      expect(isFatalSpeechFailure(failure(kind))).toBe(false);
    },
  );

  it('is false for anything that is not an API failure', () => {
    expect(isFatalSpeechFailure(new Error('boom'))).toBe(false);
    expect(isFatalSpeechFailure(null)).toBe(false);
  });
});

describe('cloud speech engine: limits and failures', () => {
  it('waits what a rate limit asks, then sends the same piece again', async () => {
    const { client, timer, stream } = await open();
    client.errors = [failure('RateLimited', 7_000)];
    await stream.push(audio(5_000), RATE);
    const { results, coverage } = await drained(stream);
    expect(timer.waits).toContain(7_000);
    expect(client.requests).toHaveLength(2);
    expect(client.requests[1]?.samples).toEqual(client.requests[0]?.samples);
    expect(results.map((result) => result.transcript)).toEqual(['piece1']);
    expect(coverage).toEqual({ lostMs: 0 });
  });

  it('a rate limit without a wait uses the default wait', async () => {
    const { client, timer, stream } = await open();
    client.errors = [failure('RateLimited')];
    await stream.push(audio(5_000), RATE);
    await drained(stream);
    expect(timer.waits).toContain(CLOUD_RATE_LIMIT_DEFAULT_WAIT_MS);
  });

  it('gives up on a rate limit after the capped number of retries', async () => {
    const { client, stream } = await open();
    client.errors = Array.from({ length: CLOUD_RATE_LIMIT_MAX_RETRIES + 1 }, () =>
      failure('RateLimited', 1_000),
    );
    await stream.push(audio(5_000), RATE);
    await expect(drained(stream)).rejects.toMatchObject({ kind: 'RateLimited' });
    expect(client.requests).toHaveLength(CLOUD_RATE_LIMIT_MAX_RETRIES + 1);
  });

  it('does not wait out a rate limit longer than the cap (the hourly audio limit)', async () => {
    const { client, timer, stream } = await open();
    client.errors = [failure('RateLimited', CLOUD_RATE_LIMIT_MAX_WAIT_MS + 1)];
    await stream.push(audio(5_000), RATE);
    await expect(drained(stream)).rejects.toMatchObject({ kind: 'RateLimited' });
    expect(client.requests).toHaveLength(1);
    expect(timer.waits).toEqual([]);
  });

  it.each(['Network', 'TimedOut'] as const)(
    'retries %s a bounded number of times with a growing wait',
    async (kind) => {
      const { client, timer, stream } = await open();
      client.errors = Array.from({ length: CLOUD_TRANSIENT_MAX_RETRIES + 1 }, () => failure(kind));
      await stream.push(audio(5_000), RATE);
      await expect(drained(stream)).rejects.toMatchObject({ kind });
      expect(client.requests).toHaveLength(CLOUD_TRANSIENT_MAX_RETRIES + 1);
      expect(timer.waits).toEqual([CLOUD_TRANSIENT_BACKOFF_MS, CLOUD_TRANSIENT_BACKOFF_MS * 2]);
    },
  );

  it('a transient failure that clears is not a failure', async () => {
    const { client, stream } = await open();
    client.errors = [failure('Network')];
    await stream.push(audio(5_000), RATE);
    const { results } = await drained(stream);
    expect(results.map((result) => result.transcript)).toEqual(['piece1']);
  });

  it.each(['QuotaExceeded', 'KeyInvalid', 'KeyMissing', 'ModelNotFound'] as const)(
    '%s is never retried and fails the pass',
    async (kind) => {
      const { client, timer, stream } = await open();
      client.errors = [failure(kind)];
      await stream.push(audio(5_000), RATE);
      await expect(drained(stream)).rejects.toMatchObject({ kind });
      expect(client.requests).toHaveLength(1);
      expect(timer.waits).toEqual([]);
      // The pass is over: more audio is refused with the same failure.
      await expect(stream.push(audio(1_000), RATE)).rejects.toMatchObject({ kind });
    },
  );

  it('a failed piece fails the push that was waiting for it', async () => {
    const { client, stream } = await open();
    client.errors = [failure('KeyInvalid')];
    await expect(stream.push(audio(71_000), RATE)).rejects.toMatchObject({ kind: 'KeyInvalid' });
  });

  it('cancel aborts the request in flight and ends the pass as cancelled', async () => {
    const cancel = new CancelSource();
    const { client, stream } = await open({ cancel });
    client.hold();
    const push = stream.push(audio(71_000), RATE);
    await settle();
    expect(client.inFlight).toBe(1);
    cancel.cancel();
    await expect(push).rejects.toBeInstanceOf(TranscriptionCancelledError);
    expect(client.cancels[0]?.cancelled).toBe(true);
    expect(client.inFlight).toBe(0);
  });

  it('dispose aborts the request in flight and sends nothing more', async () => {
    const { client, stream } = await open();
    client.hold();
    const push = stream.push(audio(71_000), RATE);
    push.catch(() => undefined);
    await settle();
    await stream.dispose();
    await expect(push).rejects.toBeInstanceOf(TranscriptionCancelledError);
    expect(client.cancels[0]?.cancelled).toBe(true);
    await expect(stream.push(audio(71_000), RATE)).rejects.toBeInstanceOf(
      TranscriptionCancelledError,
    );
    expect(client.requests).toHaveLength(1);
  });
});

/** A client that never answers and ignores the cancel: a connection that hangs for good. */
const neverAnswers = (): Promise<never> => new Promise<never>(() => undefined);

describe('cloud speech engine: a client that never answers', () => {
  it('a cancel ends the pass even when the client never answers', async () => {
    const cancel = new CancelSource();
    const { client, stream } = await open({ cancel });
    client.transcribe = neverAnswers;
    let outcome: unknown = 'pending';
    stream.push(audio(71_000), RATE).then(
      () => {
        outcome = 'resolved';
      },
      (error: unknown) => {
        outcome = error;
      },
    );
    await settle();
    expect(outcome).toBe('pending');
    cancel.cancel();
    await settle();
    expect(outcome).toBeInstanceOf(TranscriptionCancelledError);
  });
});

describe('cloud speech engine: word texts', () => {
  const answer = (request: { samples: Float32Array }) => ({
    // The provider's words carry no punctuation or capitals; its text does.
    text: 'Hola, a todos. Gracias por venir.',
    words: [
      { text: 'hola', startMs: 1_000, endMs: 1_300 },
      { text: 'a', startMs: 1_350, endMs: 1_400 },
      { text: 'todos', startMs: 1_450, endMs: 2_000 },
      // A pause between ideas: the accumulator splits the line here and rebuilds it from words.
      { text: 'gracias', startMs: 3_000, endMs: 3_400 },
      { text: 'por', startMs: 3_450, endMs: 3_600 },
      { text: 'venir', startMs: 3_650, endMs: 4_000 },
    ],
    durationMs: ms(request.samples.length),
  });

  it('take the punctuation and capitals of the text when both have the same count', async () => {
    const { client, stream } = await open();
    client.answer = (_call, request) => answer(request);
    await stream.push(audio(5_000), RATE);
    const { results } = await drained(stream);
    expect(results[0]?.words.map((word) => word.text)).toEqual([
      'Hola,',
      'a',
      'todos.',
      'Gracias',
      'por',
      'venir.',
    ]);
    // The provider's timings stay.
    expect(results[0]?.words.map((word) => word.startMs)).toEqual([
      1_000, 1_350, 1_450, 3_000, 3_450, 3_650,
    ]);
    const lines = new StreamingTranscriptAccumulator(null);
    for (const result of results) lines.apply(result);
    expect(lines.committedText.split('\n')).toEqual([
      '[00:01.00-00:02.00] Hola, a todos.',
      '[00:03.00-00:04.00] Gracias por venir.',
    ]);
  });

  it('stay the words of the provider when the counts differ', async () => {
    const { client, stream } = await open();
    client.answer = (_call, request) => ({
      ...answer(request),
      text: 'Hola a todos, muchas gracias por venir.',
    });
    await stream.push(audio(5_000), RATE);
    const { results } = await drained(stream);
    expect(results[0]?.transcript).toBe('Hola a todos, muchas gracias por venir.');
    expect(results[0]?.words.map((word) => word.text)).toEqual([
      'hola',
      'a',
      'todos',
      'gracias',
      'por',
      'venir',
    ]);
  });
});

describe('cloud speech engine: long rate limits', () => {
  it('the longest wait is the hourly window of a provider limit', () => {
    expect(CLOUD_RATE_LIMIT_MAX_WAIT_MS).toBe(60 * 60_000);
  });

  it('waits out a retry-after of many minutes instead of failing the pass', async () => {
    const { client, timer, stream } = await open();
    client.errors = [failure('RateLimited', 20 * 60_000)];
    await stream.push(audio(5_000), RATE);
    const { results, coverage } = await drained(stream);
    expect(timer.waits).toContain(20 * 60_000);
    expect(client.requests).toHaveLength(2);
    expect(results.map((result) => result.transcript)).toEqual(['piece1']);
    expect(coverage).toEqual({ lostMs: 0 });
  });
});

describe('cloud speech engine: audio that is not worth a request', () => {
  it('a tail of exactly the minimum upload is sent', async () => {
    const { client, stream } = await open();
    await stream.push(audio(CLOUD_MIN_UPLOAD_MS), RATE);
    await drained(stream);
    expect(lengths(client)).toEqual([CLOUD_MIN_UPLOAD_MS]);
  });

  it('a recording shorter than the minimum upload ends with no text and no failure', async () => {
    const { client, stream } = await open();
    await stream.push(audio(40), RATE);
    const { coverage, results } = await drained(stream);
    expect(client.requests).toHaveLength(0);
    expect(results).toEqual([]);
    expect(coverage).toEqual({ lostMs: 0 });
  });

  it('isSilentAudio: true only when every frame is under the quiet threshold', () => {
    expect(CLOUD_SILENCE_RMS).toBe(0.001);
    const level = (value: number) => new Float32Array(2_000).fill(value);
    expect(isSilentAudio(level(0), RATE)).toBe(true);
    expect(isSilentAudio(level(CLOUD_SILENCE_RMS / 2), RATE)).toBe(true);
    expect(isSilentAudio(level(CLOUD_SILENCE_RMS * 2), RATE)).toBe(false);
    // One frame of speech in two seconds of silence is speech.
    const oneWord = level(0);
    oneWord.fill(0.2, 1_000, 1_050);
    expect(isSilentAudio(oneWord, RATE)).toBe(false);
    // A last frame shorter than the others is measured by its own length.
    const shortEnd = new Float32Array(1_010).fill(0);
    shortEnd.fill(0.2, 1_000);
    expect(isSilentAudio(shortEnd, RATE)).toBe(false);
  });

  it('a piece of silence is not uploaded: it is covered audio with no text', async () => {
    const { client, timer, stream } = await open();
    await stream.push(audio(135_000, [[60_000, 120_000]]), RATE);
    const { coverage, results } = await drained(stream);
    // Two requests, for the two pieces with sound, one right after the other.
    expect(lengths(client)).toEqual([60_000, 15_000]);
    expect(timer.waits).toEqual([]);
    expect(coverage).toEqual({ lostMs: 0 });
    expect(results.map((result) => result.transcript)).toEqual(['piece0', 'piece1']);
    // The piece after the silence keeps its real place: the silence advanced the position.
    expect(results[1]?.words[0]?.startMs).toBe(120_100);
    expect(results[1]?.audioProcessedSeconds).toBeCloseTo(135, 5);
  });

  it('a recording that is all silence sends nothing and is not a gap', async () => {
    const { client, stream } = await open();
    await stream.push(audio(150_000, [[0, 150_000]]), RATE);
    const { coverage, results } = await drained(stream);
    expect(client.requests).toHaveLength(0);
    expect(results).toEqual([]);
    expect(coverage).toEqual({ lostMs: 0 });
  });

  it('quiet speech above the threshold is still sent', async () => {
    const { client, stream } = await open();
    await stream.push(new Float32Array(3_000).fill(CLOUD_SILENCE_RMS * 3), RATE);
    await drained(stream);
    expect(client.requests).toHaveLength(1);
  });
});
