import { computeBufferRms } from '../audio-capture/level-meter';
import { buildWavHeader, WAV_HEADER_BYTES } from '../audio-capture/wav-format';
import { CancelSource, type CancelSignal } from '../cancel';
import {
  extractCommittedBody,
  isTranscriptHeader,
  splitCommittedLines,
} from '../transcription/committed-line';
import type { DictationClip } from './dictation-capture';

/** A microphone dictation is one clip transcribed at stop; the others stream finished lines. */
export type DictationMode = 'clip' | 'stream';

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
  /** Ends the session; the last lines arrive through `onLiveCommitted` before it resolves. */
  stopLive(): Promise<string>;
  /** The committed text of the live session as it grows. Returns the unsubscribe. */
  onLiveCommitted(listener: (committedText: string) => void): () => void;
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
   * A streamed source: each finished line is handed to `onLine` once, as soon as the session
   * commits it. Committed text only grows, so new lines are the ones past the count handed over.
   */
  async startStream(onLine: (text: string) => void): Promise<DictationStream> {
    const { speech } = this.deps;
    let seen = 0;
    let open = true;
    const handOver = (committed: string): void => {
      if (!open) return;
      const lines = splitCommittedLines(committed);
      const fresh = lines.slice(Math.min(seen, lines.length));
      seen = Math.max(seen, lines.length);
      for (const line of fresh) {
        const text = dictatedText(line);
        if (text !== '') onLine(text);
      }
    };
    const unsubscribe = speech.onLiveCommitted(handOver);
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
          handOver(await speech.stopLive());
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
