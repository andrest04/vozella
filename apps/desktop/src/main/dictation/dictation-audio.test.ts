import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AudioWorkerEvent } from '@vozella/contracts';
import type { AudioFrame, Logger } from '@vozella/core';
import {
  createNativePorts,
  FakeAudioCapture,
  seedFakeAudioApps,
  type NativePorts,
} from '@vozella/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAudioWorker } from '../../workers/audio/audio-worker-core';
import { AudioWorkerHost, type AudioPushEvent } from '../workers/audio-worker-host';
import type { WorkerProcess } from '../workers/managed-worker';
import { createDictationCapture } from './dictation-audio';

const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** The real worker core on fake native ports, in process, behind the real host. */
class InProcessWorker implements WorkerProcess {
  private message: (m: unknown) => void = () => undefined;
  private exitFn: (code: number) => void = () => undefined;
  private readonly handle: (raw: unknown) => Promise<void>;

  constructor(ports: NativePorts) {
    this.handle = createAudioWorker({
      createPorts: () => ports,
      post: (event: AudioWorkerEvent) => {
        queueMicrotask(() => {
          this.message(event);
        });
      },
      mainProcessId: 1,
    });
  }

  postMessage(raw: unknown): void {
    void this.handle(raw).then(() => {
      if ((raw as { type?: string }).type === 'shutdown') this.exitFn(0);
    });
  }
  onMessage(listener: (m: unknown) => void): void {
    this.message = listener;
  }
  onExit(listener: (code: number) => void): void {
    this.exitFn = listener;
  }
  kill(): void {
    this.exitFn(1);
  }
}

function setup() {
  const audio = new FakeAudioCapture();
  const ports: NativePorts = { ...createNativePorts({ fake: true }), audio };
  seedFakeAudioApps(ports, [
    { processId: 4242, exePath: 'C:\\Apps\\Zoom.exe', name: 'Zoom', peak: 0.3 },
  ]);
  const host = new AudioWorkerHost({ logger, spawn: () => new InProcessWorker(ports) });
  return { audio, host, capture: createDictationCapture(host) };
}

let tempDir: string | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  if (tempDir !== null) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

describe('dictation audio over the audio worker', () => {
  it('captures the chosen microphone in memory and writes no file', async () => {
    const { audio, host, capture } = setup();
    const frames: AudioFrame[] = [];
    capture.subscribe({ onFrame: (f) => frames.push(f) });
    await capture.start({ kind: 'mic', deviceId: 'fake-mic-2' });
    await vi.advanceTimersByTimeAsync(100);
    const clip = await capture.stop();
    expect(audio.started).toEqual([{ kind: 'mic', deviceId: 'fake-mic-2' }]);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    expect(clip?.pcm.byteLength).toBe(frames.length * 640);
    expect(clip?.durationMs).toBe(frames.length * 20);
    await host.dispose();
  });

  it('captures all computer audio through the system loopback', async () => {
    const { audio, host, capture } = setup();
    await capture.start({ kind: 'system' });
    await capture.cancel();
    expect(audio.started).toEqual([{ kind: 'system' }]);
    await host.dispose();
  });

  it('resolves the chosen app to its live process tree', async () => {
    const { audio, host, capture } = setup();
    await capture.start({ kind: 'app', exePath: 'C:\\Apps\\Zoom.exe', name: 'Zoom' });
    await capture.cancel();
    expect(audio.started).toEqual([{ kind: 'process', pid: 4242, includeTree: true }]);
    await host.dispose();
  });

  it('refuses an app that is not playing, and captures nothing else', async () => {
    const { audio, host, capture } = setup();
    await expect(
      capture.start({ kind: 'app', exePath: 'C:\\Apps\\Teams.exe', name: 'Teams' }),
    ).rejects.toMatchObject({ code: 'app-not-playing', appName: 'Teams' });
    expect(audio.started).toEqual([]);
    await host.dispose();
  });

  it('runs beside a recording without touching it', async () => {
    const { audio, host, capture } = setup();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vozella-dictation-'));
    const recordingFrames: AudioPushEvent[] = [];
    host.onPush((event) => {
      if (event.type === 'recording-frame') recordingFrames.push(event);
    });
    await host.call({
      method: 'recordStart',
      path: path.join(tempDir, 'take.wav'),
      sources: {
        captureMicrophone: true,
        microphoneDeviceId: null,
        output: 'SystemLoopback',
        processId: 0,
      },
    });
    await capture.start({ kind: 'mic', deviceId: null });
    await vi.advanceTimersByTimeAsync(600);
    const clip = await capture.stop();
    expect(clip?.durationMs).toBeGreaterThan(0);
    const heardDuringDictation = recordingFrames.length;
    expect(heardDuringDictation).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(recordingFrames.length).toBeGreaterThan(heardDuringDictation);
    // The recording's own streams plus dictation's one.
    expect(audio.started.filter((s) => s.kind === 'mic')).toHaveLength(2);
    await host.call({ method: 'recordStop' });
    await host.dispose();
  });
});
