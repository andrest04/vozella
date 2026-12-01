import {
  dictationHistoryChanged,
  dictationStateChanged,
  type DictationHoldDto,
  type DictationStatusDto,
  type EventChannel,
  type PayloadInputOf,
} from '@vozella/contracts';
import {
  DEFAULT_DICTATION_SHORTCUT,
  resolveDictationActivation,
  resolveDictationShortcut,
  type DictationActivation,
  type DictationController,
  type DictationHistoryEntry,
  type DictationState,
  type HoldKeyEvent,
  type HoldKeyPort,
  type HoldKeySession,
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
  /**
   * The key hook that reports press and release (hold to talk). Without one, or when it cannot
   * hold the accelerator, the global shortcut stands in and works as a toggle.
   */
  readonly holdKey?: HoldKeyPort | null;
  readonly broadcast: Broadcast;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  /** Defaults to `setTimeout` and `Date.now`. */
  readonly timers?: DictationShortcutTimers;
}

/** The listening level goes out at most this often (about twenty times a second). */
export const DICTATION_LEVEL_INTERVAL_MS = 50;

/**
 * Hold or tap: a release this long after the press stops the dictation; a shorter one was a tap,
 * and the dictation keeps listening until the next press.
 */
export const DICTATION_TAP_MS = 300;

/**
 * The global shortcut repeats while its keys are held: once after the keyboard delay (250 ms to
 * 1 s in Windows' settings), then every ~30 ms. A press counts only after this much quiet since
 * the one before, counted or not, so a held key starts or stops a dictation once.
 */
export const DICTATION_REPEAT_GAP_MS = 1_100;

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

/** The accelerator watched now, and whether the key hook or a global shortcut watches it. */
type Watched =
  | { readonly via: 'hook'; readonly accelerator: string; readonly session: HoldKeySession }
  | { readonly via: 'global'; readonly accelerator: string };

/**
 * Where a hold-or-tap press stands. `held`: down since `downAt`, its release decides. `latched`:
 * a tap, listening until the next press. `none`: no press of ours is running a dictation.
 */
type Press =
  | { readonly kind: 'none' }
  | { readonly kind: 'held'; readonly downAt: number }
  | { readonly kind: 'latched' };

const NO_PRESS: Press = { kind: 'none' };

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Dictation in the main process: the shortcut from Settings, watched whenever dictation is on
 * (with or without a recording), Esc while a dictation runs, and the state stream for the overlay.
 * The key hook reports press and release, so the shortcut can be held to talk; a global shortcut
 * stands in when there is no hook, as a toggle that ignores the repeats of a held key.
 */
export class DictationShortcuts {
  private enabled = false;
  private accelerator = DEFAULT_DICTATION_SHORTCUT;
  private activation: DictationActivation = 'hold-or-tap';
  private watched: Watched | null = null;
  /** A change of accelerator that arrived during a dictation, taken once it ends. */
  private deferred = false;
  private press: Press = NO_PRESS;
  /** The release of a press that already stopped (or was ignored) decides nothing. */
  private ignoreNextUp = false;
  private lastGlobalPressAt = Number.NEGATIVE_INFINITY;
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
        if (!deps.session.isActive) this.onEnded();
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
    this.activation = resolveDictationActivation(settings);
    if (!this.enabled && this.deps.session.isActive) await this.deps.session.cancel();
    this.syncShortcut();
    this.syncEscape();
    this.publish();
  }

  status(): DictationStatusDto {
    const status: DictationStatusDto = {
      state: this.deps.session.state,
      shortcut: { status: this.shortcutStatus, accelerator: this.accelerator },
    };
    const hold = this.hold();
    return hold === null ? status : { ...status, hold };
  }

  /** The last dictations, newest first. */
  history(): { entries: DictationHistoryEntry[] } {
    return { entries: [...this.deps.session.history()] };
  }

  /** The `dictation.toggle` command, and the global shortcut. Does not wait for the dictation. */
  toggle(): void {
    if (this.disposed) return;
    // A toggle during a hold ends it: the release that follows decides nothing.
    if (this.press.kind === 'held') this.ignoreNextUp = true;
    this.press = NO_PRESS;
    this.run();
    this.publish();
  }

  /** Esc, and the `dictation.cancel` command. */
  async cancel(): Promise<void> {
    await this.deps.session.cancel();
    this.syncEscape();
  }

  /** On quit: the hook stops, the combinations go back to the OS and a running dictation ends. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFlush?.();
    this.cancelFlush = null;
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.unwatch();
    this.releaseEscape();
    await this.deps.session.dispose();
  }

  /** How the running dictation stops, or null while none runs. */
  private hold(): DictationHoldDto | null {
    if (!this.deps.session.isActive) return null;
    return this.press.kind === 'held' ? 'held' : 'latched';
  }

  /** Starts, or stops while listening, through the controller. Does not wait for it. */
  private run(): void {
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

  /** A press or a release of the shortcut, or Esc, reported by the key hook. */
  private onHoldEvent(event: HoldKeyEvent): void {
    if (this.disposed) return;
    if (event === 'escape') {
      void this.cancel();
      return;
    }
    if (this.activation === 'toggle') {
      if (event === 'down') this.run();
      return;
    }
    if (event === 'down') this.onDown();
    else this.onUp();
  }

  private onDown(): void {
    if (!this.deps.session.isActive) {
      // Set before the start: a dictation refused at once ends the hold through its state.
      this.press = { kind: 'held', downAt: this.timers.nowMs() };
      this.ignoreNextUp = false;
      this.run();
      this.publish();
      return;
    }
    // A running dictation: this press stops it, unless it is already transcribing, and its
    // release decides nothing.
    this.ignoreNextUp = true;
    this.press = NO_PRESS;
    if (this.deps.session.state.status !== 'transcribing') this.run();
    this.publish();
  }

  private onUp(): void {
    if (this.ignoreNextUp) {
      this.ignoreNextUp = false;
      return;
    }
    if (this.press.kind !== 'held') return;
    if (this.timers.nowMs() - this.press.downAt >= DICTATION_TAP_MS) {
      this.press = NO_PRESS;
      this.run();
    } else {
      this.press = { kind: 'latched' };
    }
    this.publish();
  }

  /** A press of the global shortcut: a toggle, once per held key. */
  private onGlobalPress(): void {
    const now = this.timers.nowMs();
    const quiet = now - this.lastGlobalPressAt;
    this.lastGlobalPressAt = now;
    if (quiet > DICTATION_REPEAT_GAP_MS) this.toggle();
  }

  /** The dictation ended: no press runs it any more, and a waiting shortcut change applies. */
  private onEnded(): void {
    this.press = NO_PRESS;
    if (!this.deferred) return;
    this.deferred = false;
    this.syncShortcut();
  }

  /**
   * Watches the wanted accelerator: on the key hook when it can hold it, otherwise as a global
   * shortcut. A change during a dictation waits for it to end, since moving the hook to another
   * chord drops a hold without its release.
   */
  private syncShortcut(): void {
    const wanted = this.enabled && !this.disposed ? this.accelerator : null;
    if (wanted === null) {
      this.deferred = false;
      this.unwatch();
      this.shortcutStatus = 'inactive';
      return;
    }
    if (this.watched?.accelerator === wanted) return;
    if (this.watched !== null && this.deps.session.isActive) {
      this.deferred = true;
      return;
    }
    if (this.watchWithHook(wanted)) {
      this.shortcutStatus = 'registered';
      return;
    }
    this.unwatch();
    if (this.register(wanted, () => this.onGlobalPress())) {
      this.watched = { via: 'global', accelerator: wanted };
      this.shortcutStatus = 'registered';
      return;
    }
    this.shortcutStatus = 'unavailable';
    this.deps.logger.warn('dictation shortcut could not be registered', { accelerator: wanted });
  }

  /** True when the key hook watches `accelerator` now. A refusal is logged, never thrown. */
  private watchWithHook(accelerator: string): boolean {
    const hook = this.deps.holdKey;
    if (!hook) return false;
    const current = this.watched;
    try {
      if (current?.via === 'hook') {
        current.session.setAccelerator(accelerator);
        this.watched = { ...current, accelerator };
        return true;
      }
      const session = hook.start(accelerator, (event) => {
        this.onHoldEvent(event);
      });
      this.unwatch();
      this.watched = { via: 'hook', accelerator, session };
      return true;
    } catch (error) {
      this.deps.logger.warn('dictation shortcut falls back to a global shortcut', {
        accelerator,
        error: messageOf(error),
      });
      return false;
    }
  }

  private unwatch(): void {
    const watched = this.watched;
    if (watched === null) return;
    this.watched = null;
    if (watched.via === 'global') {
      this.unregister(watched.accelerator);
      return;
    }
    try {
      watched.session.stop();
    } catch (error) {
      this.deps.logger.warn('dictation key hook could not be stopped', {
        error: messageOf(error),
      });
    }
    // Its Esc capture ended with it.
    this.escapeWanted = false;
  }

  private syncEscape(): void {
    const wanted = this.deps.session.isActive && !this.disposed;
    // Asked once per dictation: a refused Esc is not asked for again on every level.
    if (wanted === this.escapeWanted) return;
    this.escapeWanted = wanted;
    const watched = this.watched;
    if (watched?.via === 'hook') {
      // The hook takes Esc itself while a dictation runs; it never reaches the app in front.
      try {
        watched.session.setEscapeCapture(wanted);
      } catch (error) {
        this.deps.logger.warn('dictation could not capture Esc', { error: messageOf(error) });
      }
      return;
    }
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
        error: messageOf(error),
      });
      return false;
    }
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
        error: messageOf(error),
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
