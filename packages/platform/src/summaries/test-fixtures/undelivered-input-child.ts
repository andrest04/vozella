// Child process for the undelivered-input test: gives 8 MB to a program that exits without
// reading it, and prints how the runner ended. Arguments: bin directory, program, its arguments.
import { CancelSource } from '@vozella/core';
import { NodeCliProcessRunner } from '../cli-process-runner';

const [binDir = '', file = '', ...args] = process.argv.slice(2);
const runner = new NodeCliProcessRunner({ env: { PATH: binDir } });
const input = 'x'.repeat(8 * 1024 * 1024);
const outcome = await runner.run(file, args, input, 20_000, new CancelSource().signal).then(
  () => 'resolved',
  (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
);
process.stdout.write(outcome);
