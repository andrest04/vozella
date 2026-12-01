/** The most audio a streamed dictation holds while its engine loads; past it the oldest goes. */
export const DICTATION_BACKLOG_MS = 30_000;

/** 16 kHz mono PCM16: 32 bytes per millisecond. */
const BYTES_PER_MS = 32;

/** What a backlog held: its audio as one piece, and how much it had to drop. */
export interface DictationBacklogTake {
  readonly pcm: Uint8Array;
  readonly droppedMs: number;
}

/**
 * The frames a streamed dictation hears before its live session is open (a local engine loading
 * its model, a cloud engine connecting). Bounded: past {@link DICTATION_BACKLOG_MS} the oldest
 * whole frames are dropped and counted.
 */
export class DictationBacklog {
  private frames: Uint8Array[] = [];
  private bytes = 0;
  private droppedBytes = 0;

  constructor(private readonly limitBytes: number = DICTATION_BACKLOG_MS * BYTES_PER_MS) {}

  add(pcm: Uint8Array): void {
    if (pcm.byteLength === 0) return;
    this.frames.push(pcm);
    this.bytes += pcm.byteLength;
    while (this.bytes > this.limitBytes) {
      const oldest = this.frames.shift();
      if (oldest === undefined) break;
      this.bytes -= oldest.byteLength;
      this.droppedBytes += oldest.byteLength;
    }
  }

  /** Everything held, oldest first, as one piece; the backlog is empty afterwards. */
  take(): DictationBacklogTake {
    const pcm = new Uint8Array(this.bytes);
    let offset = 0;
    for (const frame of this.frames) {
      pcm.set(frame, offset);
      offset += frame.byteLength;
    }
    const droppedMs = this.droppedBytes / BYTES_PER_MS;
    this.frames = [];
    this.bytes = 0;
    this.droppedBytes = 0;
    return { pcm, droppedMs };
  }
}
