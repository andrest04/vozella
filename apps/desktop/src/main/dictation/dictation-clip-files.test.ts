import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DictationClipFolder } from './dictation-clip-files';

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'vozella-dictation-'));
  folder = path.join(root, 'Dictation');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('DictationClipFolder', () => {
  it('writes each clip as its own file in the folder, creating it', async () => {
    const clips = new DictationClipFolder(folder);
    const first = await clips.write(new Uint8Array([1, 2, 3]));
    const second = await clips.write(new Uint8Array([4]));
    expect(path.dirname(first)).toBe(folder);
    expect(first).not.toBe(second);
    expect([...(await readFile(first))]).toEqual([1, 2, 3]);
  });

  it('removes a clip, and a second remove is not an error', async () => {
    const clips = new DictationClipFolder(folder);
    const file = await clips.write(new Uint8Array([1]));
    await clips.remove(file);
    await clips.remove(file);
    expect(await readdir(folder)).toEqual([]);
  });

  it('never deletes a file outside its folder', async () => {
    const clips = new DictationClipFolder(folder);
    const outside = path.join(root, 'keep.wav');
    await writeFile(outside, 'x');
    await clips.remove(outside);
    expect(await readFile(outside, 'utf8')).toBe('x');
  });

  it('sweeps the clips a crash left behind, and a missing folder is nothing to sweep', async () => {
    const clips = new DictationClipFolder(folder);
    expect(await clips.sweep()).toBe(0);
    await clips.write(new Uint8Array([1]));
    await clips.write(new Uint8Array([2]));
    expect(await clips.sweep()).toBe(2);
    expect(await readdir(folder)).toEqual([]);
  });
});
