import { describe, expect, it } from 'vitest';
import { CancelSource, type CancelSignal } from '../cancel';
import { WAV_HEADER_BYTES } from '../audio-capture/wav-format';
import type { DictationClip } from './dictation-capture';
import {
  DICTATION_MIN_CLIP_MS,
  DictationTranscriber,
  dictatedText,
  uncommittedText,
  type DictationClipFiles,
  type DictationLiveUpdate,
  type DictationMode,
  type DictationSpeech,
  type DictationStreamListener,
} from './dictation-transcriber';

/** 16 kHz mono PCM16 of `ms` milliseconds at a constant amplitude (0 is silence). */
function pcm(ms: number, amplitude: number): Uint8Array {
  const samples = (ms * 16_000) / 1000;
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin(i / 8) * amplitude * 32767);
    view.setInt16(i * 2, value, true);
  }
  return bytes;
}

const clip = (ms: number, amplitude: number): DictationClip => ({
  pcm: pcm(ms, amplitude),
  durationMs: ms,
  lost: null,
});

class FakeFiles implements DictationClipFiles {
  readonly written = new Map<string, Uint8Array>();
  readonly removed: string[] = [];
  private next = 1;

  write(wav: Uint8Array): Promise<string> {
    const path = `D:/data/Dictation/clip-${String(this.next++)}.wav`;
    this.written.set(path, wav);
    return Promise.resolve(path);
  }

  remove(path: string): Promise<void> {
    this.removed.push(path);
    return Promise.resolve();
  }
}

class FakeSpeech implements DictationSpeech {
  ready = true;
  readonly warmed: DictationMode[] = [];
  transcript: string | Error = '[00:00.00-00:01.00] hola';
  readonly transcribed: string[] = [];
  readonly pushed: Uint8Array[] = [];
  liveStarted = 0;
  liveStopped = 0;
  liveStartError: Error | null = null;
  finalCommitted = '';
  seenCancel: CancelSignal | null = null;
  private readonly listeners = new Set<(update: DictationLiveUpdate) => void>();

  isReady(): Promise<boolean> {
    return Promise.resolve(this.ready);
  }
  warm(mode: DictationMode): void {
    this.warmed.push(mode);
  }
  transcribeFile(path: string, cancel: CancelSignal): Promise<string> {
    this.transcribed.push(path);
    this.seenCancel = cancel;
    return this.transcript instanceof Error
      ? Promise.reject(this.transcript)
      : Promise.resolve(this.transcript);
  }
  startLive(): Promise<void> {
    this.liveStarted += 1;
    return this.liveStartError ? Promise.reject(this.liveStartError) : Promise.resolve();
  }
  pushLive(frame: Uint8Array): void {
    this.pushed.push(frame);
  }
  /** The local live pass commits the last interim at stop and only returns it. */
  stopEmits = true;
  stopLive(): Promise<string> {
    this.liveStopped += 1;
    if (this.stopEmits) this.commit(this.finalCommitted);
    return Promise.resolve(this.finalCommitted);
  }
  onLiveUpdate(listener: (update: DictationLiveUpdate) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** An update of the session: its committed lines and the interim after them. */
  update(committedText: string, interimText = ''): void {
    for (const listener of [...this.listeners]) listener({ committedText, interimText });
  }
  commit(committed: string): void {
    this.update(committed);
  }
}

/** What a stream hands over, in order: `line:` for a finished utterance, `interim:` otherwise. */
function recorder() {
  const heard: string[] = [];
  const lines: string[] = [];
  const listener: DictationStreamListener = {
    onLine: (text) => {
      heard.push(`line:${text}`);
      lines.push(text);
    },
    onInterim: (text) => heard.push(`interim:${text}`),
  };
  return { heard, lines, listener };
}

function setup() {
  const speech = new FakeSpeech();
  const files = new FakeFiles();
  const transcriber = new DictationTranscriber({ speech, files });
  return { speech, files, transcriber };
}

describe('dictatedText', () => {
  it('keeps the spoken words: no header, stamps or line breaks', () => {
    const text = [
      'Recorded 2026-11-30 10:00',
      '[00:00.00-00:01.20] hola,',
      '',
      '[00:01.20-00:02.80]   qué   tal',
    ].join('\n');
    expect(dictatedText(text)).toBe('hola, qué tal');
  });

  it('turns tabs and control characters into spaces, so nothing presses Enter or Tab', () => {
    expect(dictatedText('[00:00.00-00:01.00] uno\tdos\u0007tres')).toBe('uno dos tres');
  });

  it('is empty for a transcript with no words', () => {
    expect(dictatedText('Recorded 2026-11-30 10:00\n')).toBe('');
  });
});

describe('DictationTranscriber: a clip (microphone)', () => {
  it('writes the clip as a WAV under the dictation folder, transcribes it and deletes it', async () => {
    const { speech, files, transcriber } = setup();
    speech.transcript = 'Recorded 2026-11-30 10:00\n[00:00.00-00:01.00] hola mundo';
    const result = await transcriber.transcribeClip(clip(1000, 0.3));
    expect(result).toEqual({ kind: 'text', text: 'hola mundo' });
    const [path, wav] = [...files.written][0] ?? [];
    expect(speech.transcribed).toEqual([path]);
    expect(files.removed).toEqual([path]);
    expect(String.fromCharCode(...(wav?.slice(0, 4) ?? []))).toBe('RIFF');
    expect(wav?.byteLength).toBe(WAV_HEADER_BYTES + 1000 * 32);
  });

  it('a clip shorter than the minimum is empty and is never written', async () => {
    const { files, transcriber } = setup();
    const result = await transcriber.transcribeClip(clip(DICTATION_MIN_CLIP_MS - 20, 0.3));
    expect(result).toEqual({ kind: 'empty' });
    expect(files.written.size).toBe(0);
  });

  it('a clip with no speech (silence or a quiet noise floor) is empty and is never written', async () => {
    const { files, transcriber } = setup();
    expect(await transcriber.transcribeClip(clip(2000, 0))).toEqual({ kind: 'empty' });
    expect(await transcriber.transcribeClip(clip(2000, 0.001))).toEqual({ kind: 'empty' });
    expect(files.written.size).toBe(0);
  });

  it('a clip the engine hears no words in is empty, not an error', async () => {
    const { speech, files, transcriber } = setup();
    speech.transcript = '';
    expect(await transcriber.transcribeClip(clip(1000, 0.3))).toEqual({ kind: 'empty' });
    expect(files.removed).toHaveLength(1);
  });

  it('deletes the WAV when the transcription fails, and the failure reaches the caller', async () => {
    const { speech, files, transcriber } = setup();
    speech.transcript = new Error('engine down');
    await expect(transcriber.transcribeClip(clip(1000, 0.3))).rejects.toThrow('engine down');
    expect(files.removed).toHaveLength(1);
  });

  it('passes the cancel to the engine; a cancelled run gives nothing back and deletes the WAV', async () => {
    const { speech, files, transcriber } = setup();
    const cancel = new CancelSource();
    const running = transcriber.transcribeClip(clip(1000, 0.3), cancel.signal);
    cancel.cancel();
    expect(await running).toEqual({ kind: 'empty' });
    expect(speech.seenCancel).toBe(cancel.signal);
    expect(files.removed).toHaveLength(1);
  });

  it('warms the engine for the mode of the session', () => {
    const { speech, transcriber } = setup();
    transcriber.warm('clip');
    transcriber.warm('stream');
    expect(speech.warmed).toEqual(['clip', 'stream']);
  });
});

describe('uncommittedText', () => {
  it('is the part of the live text after the committed lines', () => {
    expect(uncommittedText('[00:00.00-00:01.00] uno\ndos tr', '[00:00.00-00:01.00] uno')).toBe(
      'dos tr',
    );
    expect(uncommittedText('hola', '')).toBe('hola');
    expect(uncommittedText('[00:00.00-00:01.00] uno', '[00:00.00-00:01.00] uno')).toBe('');
  });
});

describe('DictationTranscriber: a stream', () => {
  it('hands each finished utterance over once, without stamps', async () => {
    const { speech, transcriber } = setup();
    const { lines, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.commit('[00:00.00-00:01.00] uno');
    speech.commit('[00:00.00-00:01.00] uno');
    speech.commit('[00:00.00-00:01.00] uno\n[00:01.00-00:02.00] dos');
    expect(lines).toEqual(['uno', 'dos']);
    await stream.finish();
  });

  it('lines committed together are one utterance', async () => {
    const { speech, transcriber } = setup();
    const { lines, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.commit('[00:00.00-00:01.00] uno\n[00:01.00-00:02.00] dos');
    expect(lines).toEqual(['uno dos']);
    await stream.finish();
  });

  it('hands over the words of the utterance being heard as plain text, once per change', async () => {
    const { speech, transcriber } = setup();
    const { heard, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.update('', 'buenos');
    speech.update('', '[00:00.00-00:00.80] [ Speaker-1 ] buenos días');
    speech.update('', '[00:00.00-00:00.80] [ Speaker-1 ] buenos días');
    expect(heard).toEqual(['interim:buenos', 'interim:buenos días']);
    await stream.finish();
  });

  it('a commit ends the utterance: its line comes first, then the words of the next one', async () => {
    const { speech, transcriber } = setup();
    const { heard, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.update('', 'buenos días a');
    speech.update('[00:00.00-00:01.00] Buenos días a todos.', 'hoy');
    speech.update('[00:00.00-00:01.00] Buenos días a todos.', 'hoy revisamos');
    expect(heard).toEqual([
      'interim:buenos días a',
      'line:Buenos días a todos.',
      'interim:hoy',
      'interim:hoy revisamos',
    ]);
    await stream.finish();
  });

  it('an utterance withdrawn by the engine hands over an empty interim', async () => {
    const { speech, transcriber } = setup();
    const { heard, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.update('', 'eh');
    speech.update('', '');
    expect(heard).toEqual(['interim:eh', 'interim:']);
    await stream.finish();
  });

  it('feeds the frames to the dictation session', async () => {
    const { speech, transcriber } = setup();
    const stream = await transcriber.startStream(recorder().listener);
    const frame = pcm(20, 0.3);
    stream.push(frame);
    expect(speech.pushed).toEqual([frame]);
    await stream.finish();
  });

  it('finish hands over the lines the stop committed, then nothing more', async () => {
    const { speech, transcriber } = setup();
    const { lines, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.commit('[00:00.00-00:01.00] uno');
    speech.finalCommitted = '[00:00.00-00:01.00] uno\n[00:01.00-00:02.00] dos';
    await stream.finish();
    speech.commit('[00:00.00-00:01.00] uno\n[00:01.00-00:02.00] dos\n[00:02.00-00:03.00] tres');
    stream.push(pcm(20, 0.3));
    expect(lines).toEqual(['uno', 'dos']);
    expect(speech.pushed).toHaveLength(0);
    expect(speech.liveStopped).toBe(1);
  });

  it('hands over the line the stop committed from the last interim, which comes with no update', async () => {
    const { speech, transcriber } = setup();
    speech.stopEmits = false;
    const { heard, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.update('[00:00.00-00:01.00] uno', 'dos');
    speech.finalCommitted = '[00:00.00-00:01.00] uno\n[00:01.00-00:01.80] dos';
    await stream.finish();
    expect(heard).toEqual(['line:uno', 'interim:dos', 'line:dos']);
  });

  it('cancel stops the session and hands over nothing it committed', async () => {
    const { speech, transcriber } = setup();
    const { heard, listener } = recorder();
    const stream = await transcriber.startStream(listener);
    speech.finalCommitted = '[00:00.00-00:01.00] uno';
    await stream.cancel();
    expect(heard).toEqual([]);
    expect(speech.liveStopped).toBe(1);
  });

  it('a session that cannot start fails the start', async () => {
    const { speech, transcriber } = setup();
    speech.liveStartError = new Error('key refused');
    await expect(transcriber.startStream(recorder().listener)).rejects.toThrow('key refused');
  });
});
