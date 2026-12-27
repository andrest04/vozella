import type { NativeAddon } from '@vozella/platform';
import { RELAUNCH_ARG } from '../bootstrap/single-instance';
import type { LoginItemPort } from './open-at-login';

/** The startup task the package manifest declares (build/appx-extensions.xml). */
export const STARTUP_TASK_ID = 'VozellaStartup';

type StartupTaskAddon = Pick<
  NativeAddon,
  'startupTaskEnabled' | 'setStartupTask' | 'launchedByStartupTask'
>;

/**
 * Start at sign in for the Microsoft Store package. Windows keeps a private registry for it, so
 * the Run key Electron writes has no effect there; the package's startup task does the same job.
 * It takes no arguments: `launchedByStore` recognises that start.
 */
export function storeLoginItem(loadAddon: () => StartupTaskAddon): LoginItemPort {
  return {
    isEnabled: async () => loadAddon().startupTaskEnabled(STARTUP_TASK_ID),
    set: async (enabled) => {
      const now = await loadAddon().setStartupTask(STARTUP_TASK_ID, enabled);
      // Turned off in Windows Settings or Task Manager, or set by policy: only the user can undo it.
      if (now !== enabled) throw new Error(`Windows kept the startup task ${now ? 'on' : 'off'}`);
    },
  };
}

/** Whether Windows started this Store install at sign in. A restart by the app is not one. */
export function launchedByStore(
  loadAddon: () => StartupTaskAddon,
  argv: readonly string[],
): boolean {
  if (argv.includes(RELAUNCH_ARG)) return false;
  try {
    return loadAddon().launchedByStartupTask();
  } catch {
    return false;
  }
}
