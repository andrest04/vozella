import { execFileSync } from 'node:child_process';

/**
 * The Node executable for the child processes the tests start. The tests run on Bun, so
 * `process.execPath` is Bun there, while the app starts its helpers with Electron's Node.
 */
export const NODE_EXE = execFileSync('node', ['-p', 'process.execPath'], {
  encoding: 'utf8',
  windowsHide: true,
}).trim();
