import type { DictationStatusDto } from '@vozella/contracts';
import {
  InMemorySettingsStore,
  type DictationHistoryEntry,
  type DictationState,
  type Logger,
} from '@vozella/core';
import { FakeHoldKey } from '@vozella/platform';
import { describe, expect, it, vi } from 'vitest';
import {
  DICTATION_LEVEL_INTERVAL_MS,
  DICTATION_REPEAT_GAP_MS,
  DICTATION_TAP_MS,
  DictationShortcuts,
  type DictationSession,
  type ShortcutRegistry,
} from './dictation-shortcuts';

const logger = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const DEFAULT = 'CommandOrControl+Shift+Space';

class FakeShortcuts implements ShortcutRegistry {
  readonly held = new Map<string, () => void>();
  readonly calls: string[] = [];
  refuse = new Set<string>();
  throws = false;

  register(accelerator: string, callback: () => void): boolean {
    this.calls.push(`register ${accelerator}`);
    if (this.throws) throw new Error('conversion failure');
    if (this.refuse.has(accelerator)) return false;
    this.held.set(accelerator, callback);
    return true;
  }
  unregister(accelerator: string): void {
    this.calls.push(`unregister ${accelerator}`);
    this.held.delete(accelerator);
  }
  press(accelerator: string): void {
    const callback = this.held.get(accelerator);
    if (!callback) throw new Error(`${accelerator} is not registered`);
    callback();
  }
}

/** The core controller as main sees it; the test drives its state. */
class FakeSession implements DictationSession {
  state: DictationState = { status: 'idle' };
  isActive = false;
  toggles = 0;
  cancels = 0;
  disposed = 0;
  entries: readonly DictationHistoryEntry[] = [];
  private readonly stateListeners = new Set<(state: DictationState) => void>();
  private readonly historyListeners = new Set<
    (entries: readonly DictationHistoryEntry[]) => void
  >();

  toggle(): Promise<void> {
    this.toggles += 1;
    if (!this.isActive) this.isActive = true;
    return Promise.resolve();
  }
  cancel(): Promise<void> {
    this.cancels += 1;
    this.set({ status: 'idle' }, false);
    return Promise.resolve();
  }
  dispose(): Promise<void> {
    this.disposed += 1;
    return Promise.resolve();
  }
  history(): readonly DictationHistoryEntry[] {
    return this.entries;
  }
  onState(listener: (state: DictationState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }
  onHistory(listener: (entries: readonly DictationHistoryEntry[]) => void): () => void {
    this.historyListeners.add(listener);
    return () => this.historyListeners.delete(listener);
  }
  set(state: DictationState, active: boolean): void {
    this.state = state;
    this.isActive = active;
    for (const listener of [...this.stateListeners]) listener(state);
  }
  remember(entries: readonly DictationHistoryEntry[]): void {
    this.entries = entries;
    for (const listener of [...this.historyListeners]) listener(entries);
  }
}

class ManualClock {
  now = 0;
  readonly pending: { at: number; run: () => void }[] = [];
  readonly timers = {
    after: (ms: number, run: () => void): (() => void) => {
      const entry = { at: this.now + ms, run };
      this.pending.push(entry);
      return () => {
        const index = this.pending.indexOf(entry);
        if (index >= 0) this.pending.splice(index, 1);
      };
    },
    nowMs: (): number => this.now,
  };
  advance(ms: number): void {
    this.now += ms;
    for (const entry of [...this.pending]) {
      if (entry.at <= this.now) {
        this.pending.splice(this.pending.indexOf(entry), 1);
        entry.run();
      }
    }
  }
}

async function setup(settings: Record<string, unknown> = {}, holdKey?: FakeHoldKey) {
  const store = new InMemorySettingsStore();
  await store.update(settings);
  const shortcuts = new FakeShortcuts();
  const session = new FakeSession();
  const clock = new ManualClock();
  const statuses: DictationStatusDto[] = [];
  const histories: unknown[] = [];
  const log = logger();
  const controller = new DictationShortcuts({
    session,
    settings: store,
    shortcuts,
    broadcast: (channel, payload) => {
      if (channel.name === 'dictation.state') statuses.push(payload as DictationStatusDto);
      else histories.push(payload);
    },
    logger: log,
    timers: clock.timers,
    holdKey,
  });
  await controller.refreshSettings();
  return { controller, store, shortcuts, session, clock, statuses, histories, log };
}

describe('DictationShortcuts: the shortcut', () => {
  it('holds the default shortcut while dictation is on, with no recording involved', async () => {
    const { controller, shortcuts } = await setup();
    expect([...shortcuts.held.keys()]).toEqual([DEFAULT]);
    expect(controller.status().shortcut).toEqual({ status: 'registered', accelerator: DEFAULT });
  });

  it('holds nothing while dictation is off, and takes it when turned on', async () => {
    const { controller, shortcuts, store } = await setup({ dictationEnabled: false });
    expect(shortcuts.held.size).toBe(0);
    expect(controller.status().shortcut.status).toBe('inactive');
    await store.update({ dictationEnabled: true });
    await controller.refreshSettings();
    expect([...shortcuts.held.keys()]).toEqual([DEFAULT]);
  });

  it('a changed shortcut lets the old one go before taking the new one', async () => {
    const { controller, shortcuts, store } = await setup();
    await store.update({ dictationShortcut: 'F9' });
    await controller.refreshSettings();
    expect(shortcuts.calls).toEqual([
      `register ${DEFAULT}`,
      `unregister ${DEFAULT}`,
      'register F9',
    ]);
    expect([...shortcuts.held.keys()]).toEqual(['F9']);
  });

  it('a refused or invalid shortcut is reported as unavailable', async () => {
    const refused = await setup();
    refused.shortcuts.refuse.add('F9');
    await refused.store.update({ dictationShortcut: 'F9' });
    await refused.controller.refreshSettings();
    expect(refused.controller.status().shortcut).toEqual({
      status: 'unavailable',
      accelerator: 'F9',
    });
    expect(refused.shortcuts.held.size).toBe(0);
    const invalid = await setup();
    invalid.shortcuts.throws = true;
    await invalid.store.update({ dictationShortcut: 'Nope+' });
    await invalid.controller.refreshSettings();
    expect(invalid.controller.status().shortcut.status).toBe('unavailable');
  });

  it('a press toggles the dictation', async () => {
    const { shortcuts, session } = await setup();
    shortcuts.press(DEFAULT);
    expect(session.toggles).toBe(1);
  });

  it('turning dictation off ends a running one', async () => {
    const { controller, session, store, shortcuts } = await setup();
    shortcuts.press(DEFAULT);
    await store.update({ dictationEnabled: false });
    await controller.refreshSettings();
    expect(session.cancels).toBe(1);
    expect(shortcuts.held.size).toBe(0);
  });
});

describe('DictationShortcuts: Esc', () => {
  it('holds Esc from the press that starts a dictation until it ends, and Esc cancels', async () => {
    const { shortcuts, session } = await setup();
    shortcuts.press(DEFAULT);
    expect(shortcuts.held.has('Escape')).toBe(true);
    shortcuts.press('Escape');
    expect(session.cancels).toBe(1);
    expect(shortcuts.held.has('Escape')).toBe(false);
    expect(shortcuts.held.has(DEFAULT)).toBe(true);
  });

  it('lets Esc go when the dictation ends by itself', async () => {
    const { shortcuts, session } = await setup();
    shortcuts.press(DEFAULT);
    session.set({ status: 'typed', appName: 'notepad.exe' }, false);
    expect(shortcuts.held.has('Escape')).toBe(false);
  });

  it('asks for Esc once per dictation when another app holds it, not on every level', async () => {
    const { shortcuts, session } = await setup();
    shortcuts.refuse.add('Escape');
    shortcuts.press(DEFAULT);
    session.set({ status: 'listening', source: 'mic', level: 0.1 }, true);
    session.set({ status: 'listening', source: 'mic', level: 0.2 }, true);
    expect(shortcuts.calls.filter((c) => c === 'register Escape')).toHaveLength(1);
  });

  it('is never held while nothing runs', async () => {
    const { shortcuts } = await setup();
    expect(shortcuts.held.has('Escape')).toBe(false);
  });
});

describe('DictationShortcuts: the state stream', () => {
  it('broadcasts each state change with the shortcut status', async () => {
    const { session, statuses } = await setup();
    statuses.length = 0;
    session.set({ status: 'transcribing' }, true);
    expect(statuses).toEqual([
      {
        state: { status: 'transcribing' },
        shortcut: { status: 'registered', accelerator: DEFAULT },
        hold: 'latched',
      },
    ]);
  });

  it('a dictation started by a press keeps listening until the next press; idle has no hold', async () => {
    const { controller, shortcuts, session } = await setup();
    expect(controller.status().hold).toBeUndefined();
    shortcuts.press(DEFAULT);
    session.set({ status: 'listening', source: 'mic', level: 0 }, true);
    expect(controller.status().hold).toBe('latched');
    session.set({ status: 'typed', appName: null }, false);
    expect(controller.status().hold).toBeUndefined();
  });

  it(`sends levels at most once per ${String(DICTATION_LEVEL_INTERVAL_MS)} ms, the latest one last`, async () => {
    const { session, statuses, clock } = await setup();
    statuses.length = 0;
    session.set({ status: 'listening', source: 'mic', level: 0 }, true);
    session.set({ status: 'listening', source: 'mic', level: 0.2 }, true);
    session.set({ status: 'listening', source: 'mic', level: 0.3 }, true);
    expect(statuses.map((s) => s.state)).toEqual([
      { status: 'listening', source: 'mic', level: 0 },
    ]);
    clock.advance(DICTATION_LEVEL_INTERVAL_MS);
    expect(statuses.map((s) => s.state)).toEqual([
      { status: 'listening', source: 'mic', level: 0 },
      { status: 'listening', source: 'mic', level: 0.3 },
    ]);
  });

  it('a change that is not a level goes out at once and drops a waiting level', async () => {
    const { session, statuses, clock } = await setup();
    session.set({ status: 'listening', source: 'mic', level: 0 }, true);
    session.set({ status: 'listening', source: 'mic', level: 0.5 }, true);
    statuses.length = 0;
    session.set({ status: 'transcribing' }, true);
    clock.advance(DICTATION_LEVEL_INTERVAL_MS);
    expect(statuses.map((s) => s.state)).toEqual([{ status: 'transcribing' }]);
  });

  it('broadcasts the history when it changes', async () => {
    const { session, histories } = await setup();
    const entry: DictationHistoryEntry = {
      id: 1,
      text: 'hola',
      atMs: 5,
      appName: 'notepad.exe',
      outcome: 'focus-changed',
    };
    session.remember([entry]);
    expect(histories).toEqual([{ entries: [entry] }]);
  });
});

describe('DictationShortcuts: dispose', () => {
  it('gives the shortcut and Esc back and ends the dictation', async () => {
    const { controller, shortcuts, session } = await setup();
    shortcuts.press(DEFAULT);
    await controller.dispose();
    expect(shortcuts.held.size).toBe(0);
    expect(session.disposed).toBe(1);
  });
});

describe('DictationShortcuts: the global shortcut when there is no key hook', () => {
  it('counts a held key once: its auto-repeat presses never toggle again', async () => {
    const { shortcuts, session, clock } = await setup();
    shortcuts.press(DEFAULT);
    // Windows repeats after its keyboard delay (up to about 1 s), then every ~30 ms.
    clock.advance(1_000);
    for (let i = 0; i < 20; i += 1) {
      shortcuts.press(DEFAULT);
      clock.advance(30);
    }
    expect(session.toggles).toBe(1);
  });

  it('a new press after a pause toggles again', async () => {
    const { shortcuts, session, clock } = await setup();
    shortcuts.press(DEFAULT);
    clock.advance(DICTATION_REPEAT_GAP_MS + 1);
    shortcuts.press(DEFAULT);
    expect(session.toggles).toBe(2);
  });
});

describe('DictationShortcuts: hold to talk on the key hook', () => {
  it('watches the shortcut with the hook and takes no global shortcut', async () => {
    const hook = new FakeHoldKey();
    const { controller, shortcuts } = await setup({}, hook);
    expect(hook.accelerator).toBe(DEFAULT);
    expect(shortcuts.held.size).toBe(0);
    expect(controller.status().shortcut).toEqual({ status: 'registered', accelerator: DEFAULT });
  });

  it('holding starts, and letting go after the tap threshold stops', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, clock, statuses } = await setup({}, hook);
    hook.emit('down');
    expect(session.toggles).toBe(1);
    expect(controller.status().hold).toBe('held');
    expect(statuses.at(-1)?.hold).toBe('held');
    clock.advance(DICTATION_TAP_MS);
    hook.emit('up');
    expect(session.toggles).toBe(2);
  });

  it('a quick tap keeps listening until the next press, whose release is ignored', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, clock, statuses } = await setup({}, hook);
    hook.emit('down');
    clock.advance(DICTATION_TAP_MS - 1);
    hook.emit('up');
    expect(session.toggles).toBe(1);
    expect(controller.status().hold).toBe('latched');
    expect(statuses.at(-1)?.hold).toBe('latched');
    clock.advance(5_000);
    hook.emit('down');
    expect(session.toggles).toBe(2);
    clock.advance(DICTATION_TAP_MS * 3);
    hook.emit('up');
    expect(session.toggles).toBe(2);
  });

  it('a press while it transcribes is ignored, and so is its release', async () => {
    const hook = new FakeHoldKey();
    const { session, clock } = await setup({}, hook);
    hook.emit('down');
    clock.advance(DICTATION_TAP_MS);
    hook.emit('up');
    session.set({ status: 'transcribing' }, true);
    hook.emit('down');
    clock.advance(DICTATION_TAP_MS);
    hook.emit('up');
    expect(session.toggles).toBe(2);
  });

  it('forgets the hold when the dictation ends by itself', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, clock } = await setup({}, hook);
    hook.emit('down');
    session.set({ status: 'error', reason: 'no-target', appName: null }, false);
    expect(controller.status().hold).toBeUndefined();
    clock.advance(DICTATION_TAP_MS);
    hook.emit('up');
    expect(session.toggles).toBe(1);
  });

  it('the toggle command while held stops, and the release that follows is ignored', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, clock } = await setup({}, hook);
    hook.emit('down');
    controller.toggle();
    expect(session.toggles).toBe(2);
    clock.advance(DICTATION_TAP_MS);
    hook.emit('up');
    expect(session.toggles).toBe(2);
  });

  it('with the toggle setting each press toggles and releases do nothing', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, clock } = await setup({ dictationActivation: 'toggle' }, hook);
    hook.emit('down');
    clock.advance(DICTATION_TAP_MS * 4);
    hook.emit('up');
    expect(session.toggles).toBe(1);
    expect(controller.status().hold).toBe('latched');
    hook.emit('down');
    hook.emit('up');
    expect(session.toggles).toBe(2);
  });

  it('captures Esc on the hook only while a dictation runs, and Esc cancels', async () => {
    const hook = new FakeHoldKey();
    const { shortcuts, session } = await setup({}, hook);
    expect(hook.escapeCapture).toBe(false);
    hook.emit('down');
    expect(hook.escapeCapture).toBe(true);
    expect(shortcuts.held.has('Escape')).toBe(false);
    hook.emit('escape');
    expect(session.cancels).toBe(1);
    expect(hook.escapeCapture).toBe(false);
  });

  it('a changed shortcut waits for the running dictation to end', async () => {
    const hook = new FakeHoldKey();
    const { controller, session, store } = await setup({}, hook);
    hook.emit('down');
    await store.update({ dictationShortcut: 'F9' });
    await controller.refreshSettings();
    expect(hook.accelerator).toBe(DEFAULT);
    session.set({ status: 'typed', appName: null }, false);
    expect(hook.accelerator).toBe('F9');
    expect(hook.starts).toBe(1);
  });

  it('a changed shortcut applies at once while nothing runs', async () => {
    const hook = new FakeHoldKey();
    const { controller, store } = await setup({}, hook);
    await store.update({ dictationShortcut: 'Alt+F9' });
    await controller.refreshSettings();
    expect(hook.accelerator).toBe('Alt+F9');
    expect(controller.status().shortcut.accelerator).toBe('Alt+F9');
  });

  it('turning dictation off stops the hook, and on starts it again', async () => {
    const hook = new FakeHoldKey();
    const { controller, store } = await setup({}, hook);
    await store.update({ dictationEnabled: false });
    await controller.refreshSettings();
    expect(hook.accelerator).toBeNull();
    expect(controller.status().shortcut.status).toBe('inactive');
    await store.update({ dictationEnabled: true });
    await controller.refreshSettings();
    expect(hook.accelerator).toBe(DEFAULT);
  });

  it('dispose stops the hook', async () => {
    const hook = new FakeHoldKey();
    const { controller } = await setup({}, hook);
    hook.emit('down');
    await controller.dispose();
    expect(hook.accelerator).toBeNull();
  });

  it('falls back to the global shortcut, as a toggle, when the hook is refused, and says why', async () => {
    const hook = new FakeHoldKey();
    hook.failWith = 'hook refused';
    const { controller, shortcuts, session, log } = await setup({}, hook);
    expect([...shortcuts.held.keys()]).toEqual([DEFAULT]);
    expect(controller.status().shortcut.status).toBe('registered');
    expect(log.warn).toHaveBeenCalledWith(
      'dictation shortcut falls back to a global shortcut',
      expect.objectContaining({ accelerator: DEFAULT, error: 'hook refused' }),
    );
    shortcuts.press(DEFAULT);
    expect(session.toggles).toBe(1);
    expect(shortcuts.held.has('Escape')).toBe(true);
  });

  it('a shortcut the hook cannot hold uses the global one, and a holdable one goes back to the hook', async () => {
    const hook = new FakeHoldKey();
    const { controller, shortcuts, store } = await setup({}, hook);
    await store.update({ dictationShortcut: 'CommandOrControl+Shift+/' });
    await controller.refreshSettings();
    expect(hook.accelerator).toBeNull();
    expect([...shortcuts.held.keys()]).toEqual(['CommandOrControl+Shift+/']);
    await store.update({ dictationShortcut: 'F9' });
    await controller.refreshSettings();
    expect(hook.accelerator).toBe('F9');
    expect(shortcuts.held.size).toBe(0);
  });
});
