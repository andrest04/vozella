import type { AudioRpcCall } from '@vozella/contracts';
import {
  DictationCapture,
  type ActiveAudioApp,
  type AudioSource,
  type DictationAudioPort,
} from '@vozella/core';
import type { CaptureListener } from '../workers/audio-worker-host';

/** The slice of `AudioWorkerHost` dictation uses: the single-source capture and the app list. */
export interface DictationAudioHost {
  call<T = unknown>(call: AudioRpcCall, timeoutMs?: number): Promise<T>;
  startCapture(source: AudioSource, listener: CaptureListener): Promise<void>;
  stopCapture(): Promise<unknown>;
}

/**
 * Dictation's audio over the worker's single-source `start` and `stop`. That capture is its own
 * WASAPI shared-mode stream, so it runs with no recording and beside one; the worker writes no WAV.
 */
export function createDictationAudio(host: DictationAudioHost): DictationAudioPort {
  return {
    activeApps: () => host.call<ActiveAudioApp[]>({ method: 'appsRefresh' }),
    start: (source, listener) =>
      host.startCapture(source, {
        onFrame: (frame) => {
          listener.onFrame(frame);
        },
        onError: (message) => {
          listener.onError(message);
        },
      }),
    stop: async () => {
      await host.stopCapture();
    },
  };
}

/** The dictation capture session of the app; the dictation controller decides when it runs. */
export function createDictationCapture(host: DictationAudioHost): DictationCapture {
  return new DictationCapture(createDictationAudio(host));
}
