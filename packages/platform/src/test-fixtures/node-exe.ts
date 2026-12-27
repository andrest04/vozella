import { execFileSync } from 'node:child_process';

/**
 * The Node executable for the child processes the tests start. The tests run on Bun, so
 * `process.execPath` is Bun there, while the app starts its helpers with Electron's Node.
 */
export const NODE_EXE = findNode();

function findNode(): string {
  // `bun --bun` puts a `node` that is Bun itself on PATH.
  const probe = "process.versions.bun ? '' : process.execPath";
  const exe = execFileSync('node', ['-p', probe], { encoding: 'utf8', windowsHide: true }).trim();
  if (exe === '') throw new Error('`node` on PATH is Bun. Run the tests without `bun --bun`.');
  return exe;
}
