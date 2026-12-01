import type { AudioFrame, CaptureSession } from '@vozella/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAudioCapture } from './fake-audio-capture';

describe('FakeAudioCapture', () => {
  let session: CaptureSession | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    session?.stop();
    session = undefined;
    vi.useRealTimers();
  });

  async function capture(): Promise<AudioFrame[]> {
    const frames: AudioFrame[] = [];
    session = await new FakeAudioCapture().start({ kind: 'mic' }, (frame) => frames.push(frame));
    return frames;
  }

  it('delivers one 20 ms frame per tick while the timer is on time', async () => {
    const frames = await capture();
    await vi.advanceTimersByTimeAsync(100);
    expect(frames.map((f) => f.tsMs)).toEqual([0, 20, 40, 60, 80]);
    expect(session?.stop().frames).toBe(5);
  });

  it('catches up with the clock when a tick fires late', async () => {
    const frames = await capture();
    // The clock moves 980 ms without the timer firing, then one tick runs at 1000 ms.
    vi.setSystemTime(Date.now() + 980);
    await vi.advanceTimersByTimeAsync(20);
    expect(frames).toHaveLength(50);
    expect(frames.every((f, i) => f.tsMs === i * 20 && f.pcm.byteLength === 640)).toBe(true);
    expect(session?.stop()).toMatchObject({ frames: 50, realSamples: 50 * 320 });
  });

  it('delivers nothing more after stop', async () => {
    const frames = await capture();
    await vi.advanceTimersByTimeAsync(40);
    session?.stop();
    session = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(frames).toHaveLength(2);
  });
});
