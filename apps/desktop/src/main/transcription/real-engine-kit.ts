/**
 * Builds real transcription runtimes for the gated real-engine tests (`real-engine` and
 * `live-accuracy`): NeMo-Speech.cpp v0.3.0 through koffi, loaded in process, over private data
 * roots that link the downloaded files. Never imported by the app.
 *
 * Files come from `VOZELLA_ASR_DL` (default C:\Code\vozella-spikes\asr\dl): `models\nemotron.q8_0.gguf`,
 * `rt-cpu`, `rt-cuda`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NEMOTRON_MODEL, type AsrEngine, type Logger } from '@vozella/core';
import { TranscriptionRuntime } from '@vozella/platform';
import { loadNemoLibrary, type Koffi } from '../../workers/asr/nemo-library';
import { AsrWorkerHost } from '../workers/asr-worker-host';
import { inProcessAsrWorker } from '../workers/in-process-asr-worker';

export const REAL_ASR_DOWNLOADS = process.env.VOZELLA_ASR_DL ?? 'C:\\Code\\vozella-spikes\\asr\\dl';

export interface RealEngineKitOptions {
  /** A temp folder the kit may write into; each runtime gets its own root inside it. */
  readonly work: string;
  readonly koffi: Koffi;
  readonly logger: Logger;
  /** Downloaded model and runtimes; defaults to {@link REAL_ASR_DOWNLOADS}. */
  readonly downloads?: string;
}

export interface BuildOptions {
  /** Wraps the engine the runtime uses, to observe or adjust its calls. */
  readonly wrapEngine?: (engine: AsrEngine) => AsrEngine;
}

export interface RealEngineKit {
  /** A runtime wired like the app, over a private data root that links the downloaded files. */
  build(
    gpuName: string | null,
    options?: BuildOptions,
  ): {
    runtime: TranscriptionRuntime;
    host: AsrWorkerHost;
    models: string;
    engine: string;
  };
  /** Disposes every host and removes the links, so cleaning up never reaches the downloads. */
  dispose(): Promise<void>;
}

export function createRealEngineKit(options: RealEngineKitOptions): RealEngineKit {
  const { work, koffi, logger } = options;
  const dl = options.downloads ?? REAL_ASR_DOWNLOADS;
  let hosts: AsrWorkerHost[] = [];
  let built = 0;
  const junctions: string[] = [];

  return {
    build(gpuName, buildOptions) {
      const root = path.join(work, `root-${String(built)}`);
      built += 1;
      const models = path.join(root, 'TranscriptionModels');
      const engine = path.join(root, 'NemoSpeech');
      fs.mkdirSync(models, { recursive: true });
      fs.mkdirSync(engine, { recursive: true });
      const modelFile = path.join(models, NEMOTRON_MODEL.fileName);
      try {
        fs.linkSync(path.join(dl, 'models', 'nemotron.q8_0.gguf'), modelFile);
      } catch {
        fs.copyFileSync(path.join(dl, 'models', 'nemotron.q8_0.gguf'), modelFile);
      }
      fs.cpSync(
        path.join(dl, 'rt-cpu', 'nemo-speech-0.3.0-windows-x86_64-cpu'),
        path.join(engine, 'cpu', 'nemo-speech-0.3.0-windows-x86_64-cpu'),
        { recursive: true },
      );
      fs.symlinkSync(path.join(dl, 'rt-cuda'), path.join(engine, 'cuda'), 'junction');
      junctions.push(path.join(engine, 'cuda'));
      const host = new AsrWorkerHost({
        logger,
        spawn: () => inProcessAsrWorker((dir) => loadNemoLibrary(koffi, dir)),
        requestTimeoutMs: 300_000,
      });
      hosts.push(host);
      const runtime = new TranscriptionRuntime({
        transcriptionModelsDirectory: models,
        nemoSpeechDirectory: engine,
        engine: buildOptions?.wrapEngine ? buildOptions.wrapEngine(host) : host,
        hardware: () => Promise.resolve({ gpuName }),
        logger,
      });
      return { runtime, host, models, engine };
    },

    async dispose() {
      for (const host of hosts) await host.dispose();
      hosts = [];
      for (const junction of junctions.splice(0)) fs.rmdirSync(junction);
    },
  };
}
