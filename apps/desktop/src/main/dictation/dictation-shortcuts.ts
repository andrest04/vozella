import {
  dictationHistoryChanged,
  dictationStateChanged,
  type DictationStatusDto,
  type EventChannel,
  type PayloadInputOf,
} from '@vozella/contracts';
import {
  DEFAULT_DICTATION_SHORTCUT,
  resolveDictationShortcut,
  type DictationController,
  type DictationHistoryEntry,
  type DictationState,
  type Logger,
  type SettingsStore,
} from '@vozella/core';

type Broadcast = <C extends EventChannel>(channel: C, payload: PayloadInputOf<C>) => void;

/** The slice of Electron's `globalShortcut` dictation uses. */
export interface ShortcutRegistry {
  /** False when another app owns the combination; throws when the accelerator is not valid. */
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

/** The core controller as main drives it. */
export type DictationSession = Pick<
  DictationController,
  'state' | 'isActive' | 'toggle' | 'cancel' | 'dispose' | 'history' | 'onState' | 'onHistory'
>;

export interface DictationShortcutTimers {
  /** Runs `run` after `ms`; the returned function cancels it. */
  after(ms: number, run: () => void): () => void;
  nowMs(): number;
}

export interface DictationShortcutsDeps {
  readonly session: DictationSession;
  readonly settings: Pick<SettingsStore, 'load'>;
  readonly shortcuts: ShortcutRegistry;
  readonly broadcast: Broadcast;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  /** Defaults to `setTimeout` and `Date.now`. */
  readonly timers?: DictationShortcutTimers;
}

/** The listening level goes out at most this often (about twenty times a second). */
export const DICTATION_LEVEL_INTERVAL_MS = 50;

/** Esc ends a running dictation; it is held only while one runs. */
const CANCEL_ACCELERATOR = 'Escape';

const systemTimers: DictationShortcutTimers = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => {
      clearTimeout(timer);
    };
  },
  nowMs: () => Date.now(),
};

type ShortcutStatus = DictationStatusDto['shortcut']['status'];

/**
 * Dictation in the main process: the global shortcut from Settings, held whenever dictation is on
 * (with or without a recording), Esc while a dictation runs, and the state stream for the overlay.
 */
export class DictationShortcuts {
  private enabled = false;
  private accelerator = DEFAULT_DICTATION_SHORTCUT;
  /** The accelerator registered with the OS right now, if any. */
  private held: string | null = null;
  private escapeHeld = false;
  private escapeWanted = false;
  private shortcutStatus: ShortcutStatus = 'inactive';
  private published: string | null = null;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private lastSent: DictationState | null = null;
  private cancelFlush: (() => void) | null = null;
  private disposed = false;
  private readonly timers: DictationShortcutTimers;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly deps: DictationShortcutsDeps) {
    this.timers = deps.timers ?? systemTimers;
    this.offs.push(
      deps.session.onState((state) => {
        this.syncEscape();
        this.onState(state);
      }),
      deps.session.onHistory((entries) => {
        if (!this.disposed) deps.broadcast(dictationHistoryChanged, { entries: [...entries] });
      }),
    );
  }

  /** Reads the settings again: at startup and after a save. Off ends a running dictation. */
  async refreshSettings(): Promise<void> {
    const settings = await this.deps.settings.load();
    if (this.disposed) return;
    this.enabled = settings.dictationEnabled;
    this.accelerator = resolveDictationShortcut(settings);
    if (!this.enabled && this.deps.session.isActive) await this.deps.session.cancel();
    this.syncShortcut();
    this.syncEscape();
    this.publish();
  }

  status(): DictationStatusDto {
    return {
      state: this.deps.session.state,
      shortcut: { status: this.shortcutStatus, accelerator: this.accelerator },
    };
  }

  /** The last dictations, newest first. */
  history(): { entries: DictationHistoryEntry[] } {
    return { entries: [...this.deps.session.history()] };
  }

  /** The accelerators held now, so another feature does not take the same one. */
  heldAccelerators(): readonly string[] {
    return this.held === null ? [] : [this.held];
  }

  /** The shortcut, and the `dictation.toggle` command. Does not wait for the dictation. */
  toggle(): void {
    if (this.disposed) return;
    const running = this.deps.session.toggle();
    // The first press makes the session active at once: Esc is held from now on.
    this.syncEscape();
    running
      .catch((error: unknown) => {
        this.deps.logger.warn('dictation failed', { error: String(error) });
      })
      .finally(() => {
        this.syncEscape();
      });
  }

  /** Esc, and the `dictation.cancel` command. */
  async cancel(): Promise<void> {
    await this.deps.session.cancel();
    this.syncEscape();
  }

  /** On quit: the combinations go back to the OS and a running dictation ends. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFlush?.();
    this.cancelFlush = null;
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.release();
    this.releaseEscape();
    await this.deps.session.dispose();
  }

  private syncShortcut(): void {
    const wanted = this.enabled && !this.disposed ? this.accelerator : null;
    if (wanted !== null && wanted === this.held) return;
    this.release();
    if (wanted === null) {
      this.shortcutStatus = 'inactive';
      return;
    }
    if (this.register(wanted, () => this.toggle())) {
      this.held = wanted;
      this.shortcutStatus = 'registered';
      return;
    }
    this.shortcutStatus = 'unavailable';
    this.deps.logger.warn('dictation shortcut could not be registered', { accelerator: wanted });
  }

  private syncEscape(): void {
    const wanted = this.deps.session.isActive && !this.disposed;
    // Asked once per dictation: a refused Esc is not asked for again on every level.
    if (wanted === this.escapeWanted) return;
    this.escapeWanted = wanted;
    if (!wanted) {
      this.releaseEscape();
      return;
    }
    this.escapeHeld = this.register(CANCEL_ACCELERATOR, () => {
      void this.cancel();
    });
    if (!this.escapeHeld) {
      this.deps.logger.warn('dictation could not hold Esc', { accelerator: CANCEL_ACCELERATOR });
    }
  }

  /** False when Windows refused the combination or it is not valid. */
  private register(accelerator: string, callback: () => void): boolean {
    try {
      return this.deps.shortcuts.register(accelerator, callback);
    } catch (error) {
      this.deps.logger.warn('dictation shortcut is not valid', {
        accelerator,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private release(): void {
    if (this.held === null) return;
    const accelerator = this.held;
    this.held = null;
    this.unregister(accelerator);
  }

  private releaseEscape(): void {
    if (!this.escapeHeld) return;
    this.escapeHeld = false;
    this.unregister(CANCEL_ACCELERATOR);
  }

  private unregister(accelerator: string): void {
    try {
      this.deps.shortcuts.unregister(accelerator);
    } catch (error) {
      this.deps.logger.warn('dictation shortcut could not be released', {
        accelerator,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A level that follows a level within the interval waits; anything else goes out at once. */
  private onState(state: DictationState): void {
    const last = this.lastSent;
    const levelOnly =
      state.status === 'listening' && last?.status === 'listening' && last.source === state.source;
    const since = this.timers.nowMs() - this.lastSentAt;
    if (levelOnly && since < DICTATION_LEVEL_INTERVAL_MS) {
      this.cancelFlush ??= this.timers.after(DICTATION_LEVEL_INTERVAL_MS - since, () => {
        this.cancelFlush = null;
        this.publish();
      });
      return;
    }
    this.cancelFlush?.();
    this.cancelFlush = null;
    this.publish();
  }

  /** Broadcasts the status when it differs from the last one sent. */
  private publish(): void {
    if (this.disposed) return;
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.published) return;
    this.published = key;
    this.lastSent = status.state;
    this.lastSentAt = this.timers.nowMs();
    this.deps.broadcast(dictationStateChanged, status);
  }
}
