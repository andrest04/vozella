/** Word timing from the engine. Times are milliseconds from the start of the audio. */
export interface AsrWord {
  readonly startMs: number;
  readonly endMs: number;
  /** 1-based speaker id when diarization ran, 0 when untagged. */
  readonly speakerTag: number;
  readonly text: string | null;
}

/** One result read from a stream and already copied out of the engine. */
export interface AsrResult {
  readonly isFinal: boolean;
  readonly transcript: string;
  readonly audioProcessedSeconds: number;
  readonly words: readonly AsrWord[];
}

/**
 * Right-context of the encoder. Live is 6 frames, a 560 ms chunk (the current 80 ms frame plus
 * 6 ahead); offline is 13 frames, a 1.12 s chunk.
 * Live moved from 3 to 6: in the second-pass spike it fixed the live word errors for about
 * 0.15-0.19 s more delay per final. Measured on Spanish TTS audio only;
 * still to be confirmed on real meeting audio.
 *
 * Dictation is 1 frame (160 ms of lookahead). Its words are typed while they are spoken and
 * corrected in place, so the time to the first word matters more there than in a meeting, and
 * it has no pass after Stop: its finals are the text it keeps. 1 is the smallest supported value
 * above none; its accuracy against 6 is unmeasured on our audio and is checked on real speech.
 */
export type AsrLatencyProfile = 'live' | 'offline' | 'dictation';

/** Frames of 80 ms. Only 0, 1, 3, 6 and 13 are values the model supports. */
export function rightContextFrames(profile: AsrLatencyProfile): number {
  switch (profile) {
    case 'live':
      return 6;
    case 'dictation':
      return 1;
    case 'offline':
      return 13;
  }
}

/**
 * True for a profile heard while the audio arrives (the meeting live pass, a dictation); false
 * for a finished file. Engines pick their streaming policy with this, not with the profile name.
 */
export function isLiveProfile(profile: AsrLatencyProfile): boolean {
  return profile !== 'offline';
}

/** Sortformer geometry in 80 ms frames. Zero means the library default; left -1 is "default". */
export interface SortformerGeometry {
  readonly chunkFrames: number;
  readonly rightContextFrames: number;
  readonly leftContextFrames: number;
  readonly fifoFrames: number;
  readonly speakerCacheFrames: number;
  readonly updatePeriodFrames: number;
}

/**
 * NVIDIA "low latency" profile (1.04 s input buffer: chunk 6 + right context 7 frames). Used by
 * the live pass. It replaced the undocumented library defaults (all zeros, about 1.6 s) so the
 * live labels come from a preset the model card publishes. Left context stays the default.
 * https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2
 */
export const STREAMING_GEOMETRY: SortformerGeometry = {
  chunkFrames: 6,
  rightContextFrames: 7,
  leftContextFrames: -1,
  fifoFrames: 188,
  speakerCacheFrames: 188,
  updatePeriodFrames: 144,
};

/** NVIDIA very-high-latency profile (30.4 s input buffer). Used by the offline pass. */
export const MEETING_GEOMETRY: SortformerGeometry = {
  chunkFrames: 340,
  rightContextFrames: 40,
  leftContextFrames: -1,
  fifoFrames: 40,
  speakerCacheFrames: 188,
  updatePeriodFrames: 300,
};

export type AsrBackend = 'cpu' | 'cuda';

/** What the factory needs from the engine to build a recognizer. */
export interface RecognizerSettings {
  readonly modelPath: string;
  /** Folder with `nemo_speech_asr_c.dll` and its siblings. */
  readonly binDirectory: string;
  /** 0 for CUDA, -1 for CPU. */
  readonly gpu: number;
  readonly diarizationModelPath: string | null;
  readonly geometry: SortformerGeometry;
  readonly latency: AsrLatencyProfile;
}

export interface StreamOptions {
  /** Engine locale (`es-US`) or `auto`. */
  readonly language: string;
  readonly interimResults: boolean;
  readonly diarization: boolean;
}

/** The engine as core sees it. The adapter lives in another process; every call can fail. */
export interface AsrEngine {
  createRecognizer(settings: RecognizerSettings): Promise<AsrRecognizer>;
}

export interface AsrRecognizer {
  startStream(options: StreamOptions): Promise<AsrStream>;
  dispose(): Promise<void>;
}

/** What a stream that can drain says about the audio it was given. */
export interface AsrStreamCoverage {
  /**
   * Audio the stream was given and could not turn into text: a piece that failed, or audio it had
   * to drop. Zero means every pushed sample was transcribed.
   */
  readonly lostMs: number;
}

/** No `finish` here on purpose. Closing a stream with finish aborts the process. */
export interface AsrStream {
  push(samples: Float32Array, sampleRate: number): Promise<void>;
  /** Drains every result available now, each already copied and released. */
  pullAvailable(): Promise<readonly AsrResult[]>;
  /**
   * Optional, and not `finish`: a stream that transcribes in pieces behind the caller (the cloud
   * engine) transcribes what is still buffered here and waits for the request in flight, so the
   * results of the last audio can be pulled. The callers use it at the end of a file and when a
   * live session stops. The local engine has none: it emits as it is fed and must never be
   * finished, so its callers behave exactly as before.
   */
  drain?(): Promise<AsrStreamCoverage>;
  dispose(): Promise<void>;
}
