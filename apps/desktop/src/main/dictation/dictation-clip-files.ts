import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DictationClipFiles } from '@vozella/core';

/**
 * Dictation clips wait for the engine as WAV files in one folder under the app data root (which
 * the data-root guard chose, so a dev or test run writes under `VOZELLA_DATA_ROOT`). Each is
 * deleted once transcribed; `sweep` removes any a crash left behind.
 */
export class DictationClipFolder implements DictationClipFiles {
  constructor(private readonly directory: string) {}

  async write(wav: Uint8Array): Promise<string> {
    await mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, `${randomUUID()}.wav`);
    await writeFile(file, wav);
    return file;
  }

  async remove(file: string): Promise<void> {
    // Only files of this folder: a path from elsewhere is never deleted.
    if (path.dirname(path.resolve(file)) !== path.resolve(this.directory)) return;
    await rm(file, { force: true });
  }

  /** Deletes clips an earlier run never got to delete. A missing folder is nothing to sweep. */
  async sweep(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch {
      return 0;
    }
    const clips = names.filter((name) => name.toLowerCase().endsWith('.wav'));
    await Promise.all(
      clips.map((name) =>
        rm(path.join(this.directory, name), { force: true }).catch(() => undefined),
      ),
    );
    return clips.length;
  }
}
