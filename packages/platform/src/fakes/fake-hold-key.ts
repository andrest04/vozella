import type { HoldKeyEvent, HoldKeyPort, HoldKeySession } from '@vozella/core';
import { holdableChord } from '../native/native-adapters';

interface FakeHoldSession {
  accelerator: string;
  escapeCapture: boolean;
  readonly onEvent: (event: HoldKeyEvent) => void;
}

/**
 * Fake: installs nothing. A test plays the keyboard with `emit`; like the real hook, `escape`
 * reaches only sessions with escape capture on, and accelerators are checked the same way.
 */
export class FakeHoldKey implements HoldKeyPort {
  private readonly sessions = new Set<FakeHoldSession>();

  /** Calls to `start`, failed ones included. */
  starts = 0;

  /** When set, `start` throws this message, as when the OS refuses the hook. */
  failWith: string | null = null;

  /** The accelerator of the latest active session, or null when none is active. */
  get accelerator(): string | null {
    return this.latest()?.accelerator ?? null;
  }

  /** Escape capture of the latest active session. */
  get escapeCapture(): boolean {
    return this.latest()?.escapeCapture ?? false;
  }

  start(accelerator: string, onEvent: (event: HoldKeyEvent) => void): HoldKeySession {
    this.starts += 1;
    if (this.failWith !== null) throw new Error(this.failWith);
    holdableChord(accelerator);
    const session: FakeHoldSession = { accelerator, escapeCapture: false, onEvent };
    this.sessions.add(session);
    const live = (): FakeHoldSession => {
      if (!this.sessions.has(session)) throw new Error('the keyboard hook is stopped');
      return session;
    };
    return {
      setAccelerator: (next) => {
        live();
        holdableChord(next);
        session.accelerator = next;
      },
      setEscapeCapture: (on) => {
        live().escapeCapture = on;
      },
      stop: () => {
        this.sessions.delete(session);
      },
    };
  }

  /** Reports a key event to every active session, as the hook would. */
  emit(event: HoldKeyEvent): void {
    for (const session of [...this.sessions]) {
      if (event === 'escape' && !session.escapeCapture) continue;
      session.onEvent(event);
    }
  }

  private latest(): FakeHoldSession | undefined {
    return [...this.sessions].at(-1);
  }
}
