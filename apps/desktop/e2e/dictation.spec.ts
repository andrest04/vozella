import { expect, test, type Page } from '@playwright/test';
import { FAKE_APPS } from './fake-audio-apps';
import {
  installEngine,
  launchApp,
  NO_TEST_HOOKS,
  packaged,
  readyEnv,
  seedReadySettings,
  type LaunchedApp,
} from './launch';

// Dictation on the fake native build, with no recording running. The injector is the fake one
// aimed at a fake Notepad; the injector probe (`__vozellaDictationProbe`, main process) reads
// what it typed and moves its foreground window.
// A test-mode run keeps the dictation shortcut and Esc in memory, never with Windows: the probe
// `__vozellaDictationShortcutProbe` lists what is held and presses it the way Windows would.
// Presses go through `dictation.toggle`, the same path as the shortcut.
//
// The fake speech engine commits one phrase per 3 s of audio, cycling through its script, and
// the fake capture plays a tone loud enough to count as speech. The fake capture keeps pace with
// the clock (a late timer tick delivers every frame due), so listening a little over 3 s is a
// little over 3 s of audio. A microphone clip is transcribed only at the stop, so those scenarios
// listen a little over 3 s before pressing again.

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.skip(packaged, NO_TEST_HOOKS);

/** The script of the fake speech engine (packages/platform/src/fakes/fake-asr-engine.ts). */
const FIRST_PHRASE = 'Buenos días a todos y gracias por venir.';

/** The default dictation shortcut (`DEFAULT_DICTATION_SHORTCUT`). */
const SHORTCUT = 'CommandOrControl+Shift+Space';

/** A little over one phrase of the fake engine. */
const ONE_PHRASE_MS = 3_600;

type FakeForeground = 'notepad' | 'none' | 'own-window' | 'blocked' | 'other-window';

let launched: LaunchedApp;
let page: Page;

test.beforeAll(async () => {
  launched = await launchApp(
    { VOZELLA_FAKE_AUDIO_APPS: FAKE_APPS, ...readyEnv },
    seedReadySettings,
  );
  page = await launched.app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  // Dictation refuses with `engine-not-ready` until the local engine is on disk.
  await installEngine(page);
  // Every state the page receives, in arrival order (`installEngine` reloaded the page).
  await page.evaluate(() => {
    const w = window as unknown as { dictationStates: string[] };
    w.dictationStates = [];
    window.vozella.on('dictation.state', (status) => {
      w.dictationStates.push(status.state.status);
    });
  });
});

test.beforeEach(async () => {
  await setForeground('notepad');
  await clearTyped();
  await page.evaluate(() => {
    (window as unknown as { dictationStates: string[] }).dictationStates.length = 0;
  });
});

test.afterAll(async () => {
  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {})).catch(() => undefined);
  await launched.close();
});

// ---------------------------------------------------------------- probes and IPC

async function typed(): Promise<string[]> {
  return launched.app.evaluate(() => {
    const probe = (globalThis as unknown as Record<string, unknown>).__vozellaDictationProbe as
      { typed: () => string[] } | undefined;
    if (!probe) throw new Error('no injector probe: not a test-mode fake native build');
    return probe.typed();
  });
}

async function clearTyped(): Promise<void> {
  await launched.app.evaluate(() => {
    const probe = (globalThis as unknown as Record<string, unknown>).__vozellaDictationProbe as {
      clearTyped: () => void;
    };
    probe.clearTyped();
  });
}

async function setForeground(foreground: FakeForeground): Promise<void> {
  await launched.app.evaluate((_electron, name) => {
    const probe = (globalThis as unknown as Record<string, unknown>).__vozellaDictationProbe as {
      setForeground: (foreground: string) => void;
    };
    probe.setForeground(name);
  }, foreground);
}

/** The accelerators dictation holds, in memory only. */
async function heldShortcuts(): Promise<string[]> {
  return launched.app.evaluate(() => {
    const probe = (globalThis as unknown as Record<string, unknown>)
      .__vozellaDictationShortcutProbe as { held: () => string[] } | undefined;
    if (!probe) throw new Error('no dictation shortcut probe: the run holds the OS shortcut');
    return probe.held();
  });
}

/** Presses a held accelerator the way Windows would. */
async function press(accelerator: string): Promise<boolean> {
  return launched.app.evaluate((_electron, key) => {
    const probe = (globalThis as unknown as Record<string, unknown>)
      .__vozellaDictationShortcutProbe as { press: (accelerator: string) => boolean };
    return probe.press(key);
  }, accelerator);
}

const toggle = () => page.evaluate(() => window.vozella.invoke('dictation.toggle', {}));

const dictationState = async () =>
  (await page.evaluate(() => window.vozella.invoke('dictation.getStatus', {}))).state;

const history = async () =>
  (await page.evaluate(() => window.vozella.invoke('dictation.getHistory', {}))).entries;

const updateSettings = (patch: Record<string, unknown>) =>
  page.evaluate((p) => window.vozella.invoke('settings.update', { patch: p }), patch);

/** The statuses the page received, each run of the same status counted once. */
async function statusSteps(): Promise<string[]> {
  const all = await page.evaluate(
    () => (window as unknown as { dictationStates: string[] }).dictationStates,
  );
  return all.filter((status, i) => status !== all[i - 1]);
}

async function startListening(source: 'mic' | 'app'): Promise<void> {
  await toggle();
  await expect
    .poll(async () => (await dictationState()).status, { timeout: 15_000 })
    .toBe('listening');
  expect(await dictationState()).toMatchObject({ status: 'listening', source });
}

/** The fake microphone needs a little over 3 s of audio before the engine hears a phrase. */
const listenForOnePhrase = () => page.waitForTimeout(ONE_PHRASE_MS);

// ---------------------------------------------------------------- scenarios

test('the shortcut is held in memory only, and Esc only while a dictation runs', async () => {
  expect(
    (await page.evaluate(() => window.vozella.invoke('dictation.getStatus', {}))).shortcut,
  ).toEqual({ status: 'registered', accelerator: SHORTCUT });
  expect(await heldShortcuts()).toEqual([SHORTCUT]);

  // The held shortcut starts a dictation the way the key press would.
  expect(await press(SHORTCUT)).toBe(true);
  await expect.poll(async () => (await dictationState()).status).toBe('listening');
  await expect.poll(heldShortcuts).toContain('Escape');

  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {}));
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  await expect.poll(heldShortcuts).toEqual([SHORTCUT]);
  expect(await typed()).toEqual([]);
});

test('microphone: listening, transcribing, then the clip is typed once into Notepad', async () => {
  await startListening('mic');
  await listenForOnePhrase();
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  expect(await dictationState()).toEqual({ status: 'typed', appName: 'notepad.exe' });
  const text = await typed();
  expect(text).toHaveLength(1);
  expect(text[0]).toMatch(new RegExp(`^${escapeRegExp(FIRST_PHRASE)}`));
  expect(text[0]).not.toMatch(/[\r\n]/);
  expect(await statusSteps()).toEqual(['listening', 'transcribing', 'typed']);
  expect((await history())[0]).toMatchObject({
    text: text[0],
    appName: 'notepad.exe',
    outcome: 'typed',
  });
});

test('Esc while listening ends the dictation and types nothing', async () => {
  await startListening('mic');
  await listenForOnePhrase();
  const before = (await history()).length;

  expect(await press('Escape')).toBe(true);
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  expect(await statusSteps()).toEqual(['listening', 'idle']);
  expect(await typed()).toEqual([]);
  expect(await history()).toHaveLength(before);
  await expect.poll(heldShortcuts).toEqual([SHORTCUT]);
});

test('Vozella in front at the first press refuses, and opens nothing', async () => {
  await setForeground('own-window');
  await toggle();
  await expect.poll(async () => (await dictationState()).status).toBe('error');
  expect(await dictationState()).toEqual({
    status: 'error',
    reason: 'own-window',
    appName: 'Vozella.exe',
  });
  expect(await heldShortcuts()).toEqual([SHORTCUT]);
  expect(await typed()).toEqual([]);
});

test('Vozella in front at the stop keeps the text in the history instead of typing it', async () => {
  await startListening('mic');
  await listenForOnePhrase();
  await setForeground('own-window');
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('error');
  expect(await dictationState()).toEqual({
    status: 'error',
    reason: 'own-window',
    appName: 'notepad.exe',
  });
  expect(await typed()).toEqual([]);
  const [kept] = await history();
  expect(kept).toMatchObject({ appName: 'notepad.exe', outcome: 'own-window' });
  expect(kept?.text).toMatch(new RegExp(`^${escapeRegExp(FIRST_PHRASE)}`));
});

test('one app: each finished line is typed with a space while listening', async () => {
  await updateSettings({
    dictationSource: 'app',
    dictationAppExePath: 'C:\\Fake\\Zoom.exe',
    dictationAppName: 'Zoom Workplace',
  });
  await startListening('app');

  await expect.poll(typed, { timeout: 30_000 }).toContain(`${FIRST_PHRASE} `);
  // Still listening: the line went in before the stop.
  expect((await dictationState()).status).toBe('listening');
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  expect(await dictationState()).toEqual({ status: 'typed', appName: 'notepad.exe' });
  const text = await typed();
  expect(text[0]).toBe(`${FIRST_PHRASE} `);
  expect(text.join('')).not.toMatch(/[\r\n]/);
  expect(await statusSteps()).toEqual(['listening', 'transcribing', 'typed']);
  expect((await history())[0]).toMatchObject({ appName: 'notepad.exe', outcome: 'typed' });
});

test('one app: cancel ends the session and types nothing more', async () => {
  await startListening('app');
  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {}));
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  // Longer than one phrase: a line the closed session would have committed is not typed.
  await page.waitForTimeout(ONE_PHRASE_MS);
  expect(await typed()).toEqual([]);
  await updateSettings({
    dictationSource: null,
    dictationAppExePath: null,
    dictationAppName: null,
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
