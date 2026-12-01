import { computeBufferRms } from '../audio-capture/level-meter';
import { buildWavHeader, WAV_HEADER_BYTES } from '../audio-capture/wav-format';
import { CancelSource, type CancelSignal } from '../cancel';
import {
  extractCommittedBody,
  isTranscriptHeader,
  splitCommittedLines,
} from '../transcription/committed-line';
import type { DictationClip } from './dictation-capture';

/** A clip is transcribed whole at the stop; a stream is heard live, word by word. */
export type DictationMode = 'clip' | 'stream';

/** One update of the dictation live session, as the live pass writes it. */
export interface DictationLiveUpdate {
  /** Finals only: stamped lines that never change once written. */
  readonly committedText: string;
  /** The words after the committed lines, rewritten as the engine hears more; '' when none. */
  readonly interimText: string;
}

/**
 * Port: the speech engine selected in Settings, through dictation's own sessions. They never
 * report to the meeting windows and never touch a recording's live pass.
 */
export interface DictationSpeech {
  /** True when the selected engine can run now (installed, or its key stored). */
  isReady(): Promise<boolean>;
  /** Starts loading the local engine for this mode; a cloud engine has nothing to load. */
  warm(mode: DictationMode): void;
  /** The committed transcript of a WAV, stamped lines as the offline pass writes them. */
  transcribeFile(path: string, cancel: CancelSignal): Promise<string>;
  /** Opens the dictation live session. */
  startLive(): Promise<void>;
  /** One capture frame, PCM16 16 kHz mono. */
  pushLive(pcm: Uint8Array): void;
  /** Ends the session and returns its committed text, the last interim committed with it. */
  stopLive(): Promise<string>;
  /** Every change of the live session: committed lines and interim. Returns the unsubscribe. */
  onLiveUpdate(listener: (update: DictationLiveUpdate) => void): () => void;
}

/** What a stream hands over while it is heard. */
export interface DictationStreamListener {
  /**
   * A finished utterance, once, as soon as the session commits it. It ends the utterance: the
   * interim words it was heard as are replaced by it, not withdrawn on their own.
   */
  onLine(text: string): void;
  /**
   * The utterance still being heard, as it is now: plain words that the engine may still revise.
   * Handed over when it changes; '' when the engine took the words back.
   */
  onInterim(text: string): void;
}

/** Port: where a clip waits for the engine. The adapter keeps it under the app data root. */
export interface DictationClipFiles {
  /** Writes a whole WAV and returns its path. */
  write(wav: Uint8Array): Promise<string>;
  remove(path: string): Promise<void>;
}

export type DictationClipResult =
  | { readonly kind: 'text'; readonly text: string }
  /** Too short, no speech, or no words heard. Not an error. */
  | { readonly kind: 'empty' };

export interface DictationStream {
  push(pcm: Uint8Array): void;
  /** Ends the session after handing over its last lines. */
  finish(): Promise<void>;
  /** Ends the session and hands over nothing more. */
  cancel(): Promise<void>;
}

/** A tap of the shortcut, or a cough: shorter clips are not sent to the engine. */
export const DICTATION_MIN_CLIP_MS = 300;

/**
 * The loudest 20 ms of a clip must reach -45 dBFS to count as speech. A quiet room on a typical
 * microphone sits around -60 to -50; speech peaks well above -35.
 */
export const DICTATION_SPEECH_RMS = 10 ** (-45 / 20);

/** 20 ms of PCM16 at 16 kHz mono. */
const WINDOW_BYTES = 640;

/**
 * The spoken words of a committed transcript: no header, stamps or speaker labels, one line of
 * text. Whitespace and control characters collapse to one space, so typing it never presses
 * Enter or Tab.
 */
export function dictatedText(committed: string): string {
  return (
    splitCommittedLines(committed)
      .filter((line) => line.trim() !== '' && !isTranscriptHeader(line))
      .map((line) => extractCommittedBody(line))
      .join(' ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
      .trim()
  );
}

/**
 * The interim part of a live text: what follows the committed lines. The live pass shows the
 * committed lines first, then the interim on the next line.
 */
export function uncommittedText(displayText: string, committedText: string): string {
  if (committedText === '') return displayText;
  if (!displayText.startsWith(committedText)) return '';
  return displayText.slice(committedText.length).replace(/^(?:\r\n|\n|\r)+/, '');
}

function hasSpeech(pcm: Uint8Array): boolean {
  for (let offset = 0; offset < pcm.byteLength; offset += WINDOW_BYTES) {
    const window = pcm.subarray(offset, Math.min(pcm.byteLength, offset + WINDOW_BYTES));
    if (computeBufferRms(window, 'int16') >= DICTATION_SPEECH_RMS) return true;
  }
  return false;
}

function toWav(pcm: Uint8Array): Uint8Array {
  const wav = new Uint8Array(WAV_HEADER_BYTES + pcm.byteLength);
  wav.set(buildWavHeader(pcm.byteLength));
  wav.set(pcm, WAV_HEADER_BYTES);
  return wav;
}

export interface DictationTranscriberDeps {
  readonly speech: DictationSpeech;
  readonly files: DictationClipFiles;
}

/** Turns dictation audio into text with the engine selected in Settings. */
export class DictationTranscriber {
  constructor(private readonly deps: DictationTranscriberDeps) {}

  isReady(): Promise<boolean> {
    return this.deps.speech.isReady();
  }

  warm(mode: DictationMode): void {
    this.deps.speech.warm(mode);
  }

  /** A microphone clip: written to a temporary WAV, transcribed, and the WAV deleted. */
  async transcribeClip(
    clip: DictationClip,
    cancel: CancelSignal = new CancelSource().signal,
  ): Promise<DictationClipResult> {
    if (clip.durationMs < DICTATION_MIN_CLIP_MS || !hasSpeech(clip.pcm)) return { kind: 'empty' };
    const path = await this.deps.files.write(toWav(clip.pcm));
    let committed: string;
    try {
      committed = await this.deps.speech.transcribeFile(path, cancel);
    } catch (error) {
      if (cancel.cancelled) return { kind: 'empty' };
      throw error;
    } finally {
      await this.deps.files.remove(path).catch(() => undefined);
    }
    if (cancel.cancelled) return { kind: 'empty' };
    const text = dictatedText(committed);
    return text === '' ? { kind: 'empty' } : { kind: 'text', text };
  }

  /**
   * A live dictation. Committed text only grows, so the lines past the count handed over are a
   * finished utterance: handed to `onLine` once, the lines of one update as one utterance. The
   * interim after them is the utterance being heard, handed to `onInterim` as plain words each
   * time it changes. A commit comes before the interim of the same update, which belongs to the
   * next utterance.
   */
  async startStream(listener: DictationStreamListener): Promise<DictationStream> {
    const { speech } = this.deps;
    let seen = 0;
    let open = true;
    let interim = '';
    const handOver = (update: DictationLiveUpdate): void => {
      if (!open) return;
      const lines = splitCommittedLines(update.committedText);
      const fresh = lines.slice(Math.min(seen, lines.length));
      seen = Math.max(seen, lines.length);
      const line = dictatedText(fresh.join('\n'));
      if (line !== '') {
        // The words heard so far became this line: the next interim starts a new utterance.
        interim = '';
        listener.onLine(line);
      }
      const next = dictatedText(update.interimText);
      if (next !== interim) {
        interim = next;
        listener.onInterim(next);
      }
    };
    const unsubscribe = speech.onLiveUpdate(handOver);
    try {
      await speech.startLive();
    } catch (error) {
      unsubscribe();
      throw error;
    }
    let ended: Promise<void> | null = null;
    const end = (keep: boolean): Promise<void> => {
      ended ??= (async () => {
        if (!keep) open = false;
        try {
          // The stop commits what was still an interim and returns it without an update.
          handOver({ committedText: await speech.stopLive(), interimText: '' });
        } finally {
          open = false;
          unsubscribe();
        }
      })();
      return ended;
    };
    let pushing = true;
    return {
      push: (pcm) => {
        if (pushing) speech.pushLive(pcm);
      },
      finish: () => {
        pushing = false;
        return end(true);
      },
      cancel: () => {
        pushing = false;
        return end(false);
      },
    };
  }
}
