import { describe, expect, it, vi } from 'vitest';
import type { ActiveAudioApp } from '../audio-capture/active-audio-apps';
import type { AudioFrame, AudioSource } from '../device/audio-capture';
import { readSettings } from '../library/settings';
import {
  DictationCapture,
  DictationCaptureError,
  resolveDictationCaptureSource,
  type DictationAudioListener,
  type DictationAudioPort,
} from './dictation-capture';

/** A frame of 320 PCM16 samples, all at `value`. */
function frame(value: number, tsMs = 0): AudioFrame {
  const pcm = new Uint8Array(640);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < 320; i += 1) view.setInt16(i * 2, value, true);
  return { pcm, tsMs, synthesized: false };
}

const app = (exePath: string, processId: number): ActiveAudioApp => ({
  processId,
  exePath,
  friendlyName: exePath,
  isBrowser: false,
  isKnownMeetingApp: false,
  peak: 0.2,
});

class FakeDictationAudio implements DictationAudioPort {
  readonly started: AudioSource[] = [];
  stops = 0;
  apps: readonly ActiveAudioApp[] = [];
  failStartWith: string | null = null;
  listener: DictationAudioListener | null = null;
  private release: (() => void) | null = null;
  holdStart = false;

  activeApps(): Promise<readonly ActiveAudioApp[]> {
    return Promise.resolve(this.apps);
  }

  start(source: AudioSource, listener: DictationAudioListener): Promise<void> {
    if (this.failStartWith !== null) return Promise.reject(new Error(this.failStartWith));
    this.started.push(source);
    this.listener = listener;
    if (!this.holdStart) return Promise.resolve();
    return new Promise((resolve) => {
      this.release = resolve;
    });
  }

  finishStart(): void {
    this.release?.();
  }

  stop(): Promise<void> {
    this.stops += 1;
    this.listener = null;
    return Promise.resolve();
  }

  emit(f: AudioFrame): void {
    this.listener?.onFrame(f);
  }
}

const setup = () => {
  const audio = new FakeDictationAudio();
  return { audio, capture: new DictationCapture(audio) };
};

describe('dictation capture source from settings', () => {
  const defaults = readSettings({});

  it('is the default microphone when nothing was chosen', () => {
    expect(resolveDictationCaptureSource(defaults)).toEqual({ kind: 'mic', deviceId: null });
  });

  it('carries the chosen microphone device', () => {
    expect(
      resolveDictationCaptureSource({ ...defaults, dictationMicrophoneDeviceId: 'mic-2' }),
    ).toEqual({ kind: 'mic', deviceId: 'mic-2' });
  });

  it('is all computer audio for the system source', () => {
    expect(resolveDictationCaptureSource({ ...defaults, dictationSource: 'system' })).toEqual({
      kind: 'system',
    });
  });

  it('is the chosen app for the app source, and null when no app was chosen', () => {
    expect(
      resolveDictationCaptureSource({
        ...defaults,
        dictationSource: 'app',
        dictationAppExePath: 'C:\\Apps\\Zoom.exe',
        dictationAppName: 'Zoom',
      }),
    ).toEqual({ kind: 'app', exePath: 'C:\\Apps\\Zoom.exe', name: 'Zoom' });
    expect(resolveDictationCaptureSource({ ...defaults, dictationSource: 'app' })).toBeNull();
  });
});

describe('DictationCapture', () => {
  it('captures the microphone with its device id and returns the audio at stop', async () => {
    const { audio, capture } = setup();
    await capture.start({ kind: 'mic', deviceId: 'mic-2' });
    expect(capture.state).toBe('capturing');
    expect(audio.started).toEqual([{ kind: 'mic', deviceId: 'mic-2' }]);
    audio.emit(frame(1000, 0));
    audio.emit(frame(2000, 20));
    const clip = await capture.stop();
    expect(capture.state).toBe('idle');
    expect(audio.stops).toBe(1);
    expect(clip?.pcm.byteLength).toBe(1280);
    expect(clip?.durationMs).toBe(40);
    expect(clip?.lost).toBeNull();
  });

  it('captures all computer audio through the system loopback', async () => {
    const { audio, capture } = setup();
    await capture.start({ kind: 'system' });
    expect(audio.started).toEqual([{ kind: 'system' }]);
    await capture.cancel();
  });

  it('resolves the chosen app to its live process, whatever the path case', async () => {
    const { audio, capture } = setup();
    audio.apps = [app('C:\\Other\\a.exe', 7), app('C:\\Apps\\Zoom.exe', 42)];
    await capture.start({ kind: 'app', exePath: 'c:\\apps\\zoom.EXE', name: 'Zoom' });
    expect(audio.started).toEqual([{ kind: 'process', pid: 42, includeTree: true }]);
    await capture.cancel();
  });

  it('refuses an app with no live audio session, without falling back', async () => {
    const { audio, capture } = setup();
    audio.apps = [app('C:\\Other\\a.exe', 7)];
    const error = await capture
      .start({ kind: 'app', exePath: 'C:\\Apps\\Zoom.exe', name: 'Zoom' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DictationCaptureError);
    expect(error).toMatchObject({ code: 'app-not-playing', appName: 'Zoom' });
    expect(audio.started).toEqual([]);
    expect(capture.state).toBe('idle');
  });

  it('reports a device that cannot be opened as a typed error and stays idle', async () => {
    const { audio, capture } = setup();
    audio.failStartWith = 'no device';
    const error = await capture.start({ kind: 'system' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'start-failed', message: 'no device' });
    expect(capture.state).toBe('idle');
    await capture.start({ kind: 'system' }).catch(() => undefined);
  });

  it('refuses a second start while one runs', async () => {
    const { capture } = setup();
    await capture.start({ kind: 'system' });
    await expect(capture.start({ kind: 'mic', deviceId: null })).rejects.toMatchObject({
      code: 'busy',
    });
    await capture.cancel();
  });

  it('cancel discards the audio and frees the capture', async () => {
    const { audio, capture } = setup();
    await capture.start({ kind: 'mic', deviceId: null });
    audio.emit(frame(1000));
    await capture.cancel();
    expect(capture.state).toBe('idle');
    expect(audio.stops).toBe(1);
    expect(await capture.stop()).toBeNull();
  });

  it('streams frames and levels to subscribers until they leave', async () => {
    const { audio, capture } = setup();
    const frames: AudioFrame[] = [];
    const levels: number[] = [];
    const off = capture.subscribe({
      onFrame: (f) => frames.push(f),
      onLevel: (l) => levels.push(l),
    });
    await capture.start({ kind: 'system' });
    audio.emit(frame(0));
    audio.emit(frame(16384));
    expect(frames).toHaveLength(2);
    expect(levels[0]).toBe(0);
    expect(levels[1]).toBeGreaterThan(0.8);
    expect(capture.level).toBe(levels[1]);
    off();
    audio.emit(frame(16384));
    expect(frames).toHaveLength(2);
    await capture.cancel();
    expect(capture.level).toBe(0);
  });

  it('keeps no audio when asked not to, for long streamed sessions', async () => {
    const { audio, capture } = setup();
    await capture.start({ kind: 'system' }, { retainAudio: false });
    audio.emit(frame(1000));
    const clip = await capture.stop();
    expect(clip?.pcm.byteLength).toBe(0);
    expect(clip?.durationMs).toBe(20);
  });

  it('a lost source ends the session, keeps what was heard and tells subscribers', async () => {
    const { audio, capture } = setup();
    const ended: DictationCaptureError[] = [];
    capture.subscribe({ onEnded: (e) => ended.push(e) });
    await capture.start({ kind: 'mic', deviceId: null });
    audio.emit(frame(1000));
    audio.listener?.onError('The audio device was lost.');
    expect(capture.state).toBe('ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ code: 'source-lost', message: 'The audio device was lost.' });
    expect(audio.stops).toBe(1);
    const clip = await capture.stop();
    expect(clip).toMatchObject({ durationMs: 20, lost: 'The audio device was lost.' });
    expect(audio.stops).toBe(1);
    expect(capture.state).toBe('idle');
  });

  it('a stop pressed while the device opens waits for it, then stops', async () => {
    const { audio, capture } = setup();
    audio.holdStart = true;
    const starting = capture.start({ kind: 'system' });
    expect(capture.state).toBe('starting');
    const stopping = capture.stop();
    await vi.waitFor(() => {
      expect(audio.started).toHaveLength(1);
    });
    audio.finishStart();
    await starting;
    const clip = await stopping;
    expect(clip?.durationMs).toBe(0);
    expect(audio.stops).toBe(1);
    expect(capture.state).toBe('idle');
  });

  it('ignores frames that arrive after the session ended', async () => {
    const { audio, capture } = setup();
    await capture.start({ kind: 'system' });
    const listener = audio.listener;
    await capture.cancel();
    await capture.start({ kind: 'system' });
    listener?.onFrame(frame(1000));
    listener?.onError('late');
    expect(capture.state).toBe('capturing');
    expect((await capture.stop())?.durationMs).toBe(0);
  });
});
