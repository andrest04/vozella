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
// the text its fake field holds and the edits it was sent, and moves its foreground window.
// A test-mode run keeps the dictation shortcut and Esc in memory, never with Windows: the probe
// `__vozellaDictationShortcutProbe` lists what is held, presses it the way Windows would (a tap
// on the fake key hook) and plays a hold (`down`, then `up`). Toggles go through
// `dictation.toggle`, the same path as a tap.
//
// Every source is typed live: words reach the field while they are heard and are corrected in
// place. The fake speech engine commits one phrase per 3 s of audio, cycling through its script;
// with `VOZELLA_FAKE_ASR_REVISE=1` its interims revise themselves (a rough last word, then the
// corrected one; capitals and punctuation only in the final), so every scenario runs through
// corrections. The fake capture plays a tone loud enough to count as speech and keeps pace with
// the clock, so listening a little over 3 s is a little over 3 s of audio.

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.skip(packaged, NO_TEST_HOOKS);

/** The script of the fake speech engine (packages/platform/src/fakes/fake-asr-engine.ts). */
const FIRST_PHRASE = 'Buenos días a todos y gracias por venir.';

/** The default dictation shortcut (`DEFAULT_DICTATION_SHORTCUT`). */
const SHORTCUT = 'CommandOrControl+Shift+Space';

/** A little over one phrase of the fake engine. */
const ONE_PHRASE_MS = 3_600;

type FakeForeground = 'notepad' | 'none' | 'own-window' | 'blocked' | 'other-window';

interface TypingEdit {
  readonly backspaces: number;
  readonly text: string;
}

interface DictationProbe {
  typed(): string[];
  fieldText(): string;
  replacements(): TypingEdit[];
  clearTyped(): void;
  setForeground(foreground: string): void;
}

let launched: LaunchedApp;
let page: Page;

test.beforeAll(async () => {
  launched = await launchApp(
    { VOZELLA_FAKE_AUDIO_APPS: FAKE_APPS, VOZELLA_FAKE_ASR_REVISE: '1', ...readyEnv },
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
  await clearField();
  await page.evaluate(() => {
    (window as unknown as { dictationStates: string[] }).dictationStates.length = 0;
  });
});

test.afterAll(async () => {
  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {})).catch(() => undefined);
  await launched.close();
});

// ---------------------------------------------------------------- probes and IPC

type ProbeReader = 'typed' | 'fieldText' | 'replacements' | 'clearTyped';

/** Calls one method of the injector probe in the main process. */
async function onProbe<M extends ProbeReader>(method: M): Promise<ReturnType<DictationProbe[M]>> {
  return launched.app.evaluate((_electron, name) => {
    const probe = (globalThis as unknown as Record<string, unknown>).__vozellaDictationProbe as
      Record<string, () => unknown> | undefined;
    if (!probe) throw new Error('no injector probe: not a test-mode fake native build');
    const read = probe[name];
    if (!read) throw new Error(`the injector probe has no ${name}`);
    return read();
  }, method) as Promise<ReturnType<DictationProbe[M]>>;
}

/** The text the fake Notepad field holds now. */
const fieldText = (): Promise<string> => onProbe('fieldText');

/** Every edit sent to the field. */
const replacements = (): Promise<TypingEdit[]> => onProbe('replacements');

/** Strings sent with `typeText`: live dictation sends none, every key is an edit. */
const typed = (): Promise<string[]> => onProbe('typed');

const clearField = (): Promise<void> => onProbe('clearTyped');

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

/** Plays one event of the fake key hook: the shortcut going down or coming back up. */
async function hold(event: 'down' | 'up'): Promise<boolean> {
  return launched.app.evaluate((_electron, name) => {
    const probe = (globalThis as unknown as Record<string, unknown>)
      .__vozellaDictationShortcutProbe as { hold: (event: string) => boolean };
    return probe.hold(name);
  }, event);
}

const toggle = () => page.evaluate(() => window.vozella.invoke('dictation.toggle', {}));

const dictationState = async () =>
  (await page.evaluate(() => window.vozella.invoke('dictation.getStatus', {}))).state;

const history = async () =>
  (await page.evaluate(() => window.vozella.invoke('dictation.getHistory', {}))).entries;

const updateSettings = (patch: Record<string, unknown>) =>
  page.evaluate((p) => window.vozella.invoke('settings.update', { patch: p }), patch);

/**
 * The statuses of this scenario's dictation, from its first `listening`, each run of the same
 * status counted once. What came before is the previous scenario's end arriving late (its status
 * is published again when the shortcut is watched anew) and says nothing about this one.
 */
async function statusSteps(): Promise<string[]> {
  const received = await page.evaluate(
    () => (window as unknown as { dictationStates: string[] }).dictationStates,
  );
  const first = received.indexOf('listening');
  const all = first < 0 ? [] : received.slice(first);
  return all.filter((status, i) => status !== all[i - 1]);
}

async function startListening(source: 'mic' | 'app'): Promise<void> {
  await toggle();
  await expect
    .poll(async () => (await dictationState()).status, { timeout: 15_000 })
    .toBe('listening');
  expect(await dictationState()).toMatchObject({ status: 'listening', source });
}

/** The fake engine needs a little over 3 s of audio before it finishes a phrase. */
const listenForOnePhrase = () => page.waitForTimeout(ONE_PHRASE_MS);

/**
 * The field after a dictation that typed everything: exactly the final transcript (the history
 * entry) with the space after its last utterance, the first phrase once, no line breaks.
 */
async function expectFieldIsTheTranscript(): Promise<void> {
  const [entry] = await history();
  expect(entry?.outcome).toBe('typed');
  const field = await fieldText();
  expect(field).toBe(`${entry?.text ?? ''} `);
  expect(field.startsWith(FIRST_PHRASE)).toBe(true);
  expect(field.split(FIRST_PHRASE)).toHaveLength(2);
  expect(field).not.toMatch(/[\r\n]/);
  expect(await typed()).toEqual([]);
}

// ---------------------------------------------------------------- scenarios

test('the shortcut is held in memory only, and Esc only while a dictation runs', async () => {
  expect(
    (await page.evaluate(() => window.vozella.invoke('dictation.getStatus', {}))).shortcut,
  ).toEqual({ status: 'registered', accelerator: SHORTCUT });
  expect(await heldShortcuts()).toEqual([SHORTCUT]);

  // A tap of the held shortcut starts a dictation the way the key press would.
  expect(await press(SHORTCUT)).toBe(true);
  await expect.poll(async () => (await dictationState()).status).toBe('listening');
  await expect.poll(heldShortcuts).toContain('Escape');

  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {}));
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  await expect.poll(heldShortcuts).toEqual([SHORTCUT]);
  // Cancelled well before a phrase ends: at most its first rough words reached the field.
  expect(await fieldText()).not.toContain(FIRST_PHRASE);
});

test('microphone: the words are typed while listening, and the stop leaves the final transcript', async () => {
  await startListening('mic');
  // Live: the first phrase is in the field before the stop.
  await expect.poll(fieldText, { timeout: 15_000 }).toContain(`${FIRST_PHRASE} `);
  expect((await dictationState()).status).toBe('listening');
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  expect(await dictationState()).toEqual({ status: 'typed', appName: 'notepad.exe' });
  expect(await statusSteps()).toEqual(['listening', 'transcribing', 'typed']);
  expect((await history())[0]).toMatchObject({ appName: 'notepad.exe', outcome: 'typed' });
  await expectFieldIsTheTranscript();
});

test('a word the engine revises is corrected in place, with Backspaces inside the dictation', async () => {
  await startListening('mic');
  // `buenos dia` becomes `buenos días a`: an edit that erases before it types.
  await expect
    .poll(async () => (await replacements()).some((edit) => edit.backspaces > 0), {
      timeout: 15_000,
    })
    .toBe(true);
  await expect.poll(fieldText, { timeout: 15_000 }).toContain(`${FIRST_PHRASE} `);
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  await expectFieldIsTheTranscript();
});

test('hold to talk: holding the shortcut listens, letting go stops and settles the text', async () => {
  expect(await hold('down')).toBe(true);
  await expect.poll(async () => (await dictationState()).status).toBe('listening');
  await expect.poll(fieldText, { timeout: 15_000 }).toContain(`${FIRST_PHRASE} `);
  expect(await hold('up')).toBe(true);

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  expect(await statusSteps()).toEqual(['listening', 'transcribing', 'typed']);
  await expectFieldIsTheTranscript();
  await expect.poll(heldShortcuts).toEqual([SHORTCUT]);
});

test('Esc while listening stops at once and leaves what was already typed', async () => {
  await startListening('mic');
  await listenForOnePhrase();
  const before = (await history()).length;

  expect(await press('Escape')).toBe(true);
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  const left = await fieldText();
  expect(left.startsWith(FIRST_PHRASE)).toBe(true);
  // Longer than one phrase: the closed session edits nothing more.
  await page.waitForTimeout(ONE_PHRASE_MS);
  expect(await fieldText()).toBe(left);
  expect(await statusSteps()).toEqual(['listening', 'idle']);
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
  expect(await fieldText()).toBe('');
});

test('Vozella in front at the stop keeps the whole text in the history', async () => {
  await startListening('mic');
  await expect.poll(fieldText, { timeout: 15_000 }).toContain(`${FIRST_PHRASE} `);
  await setForeground('own-window');
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('error');
  expect(await dictationState()).toEqual({
    status: 'error',
    reason: 'own-window',
    appName: 'notepad.exe',
  });
  const [kept] = await history();
  expect(kept).toMatchObject({ appName: 'notepad.exe', outcome: 'own-window' });
  expect(kept?.text.startsWith(FIRST_PHRASE)).toBe(true);
  // What went in before Vozella came in front stays; nothing was typed into Vozella.
  expect((await fieldText()).startsWith(FIRST_PHRASE)).toBe(true);
});

test('one app: each finished line is typed with a space while listening', async () => {
  await updateSettings({
    dictationSource: 'app',
    dictationAppExePath: 'C:\\Fake\\Zoom.exe',
    dictationAppName: 'Zoom Workplace',
  });
  await startListening('app');

  await expect.poll(fieldText, { timeout: 30_000 }).toContain(`${FIRST_PHRASE} `);
  // Still listening: the line went in before the stop.
  expect((await dictationState()).status).toBe('listening');
  await toggle();

  await expect.poll(async () => (await dictationState()).status, { timeout: 30_000 }).toBe('typed');
  expect(await dictationState()).toEqual({ status: 'typed', appName: 'notepad.exe' });
  expect(await statusSteps()).toEqual(['listening', 'transcribing', 'typed']);
  await expectFieldIsTheTranscript();
});

test('one app: cancel ends the session and types nothing more', async () => {
  await startListening('app');
  await page.evaluate(() => window.vozella.invoke('dictation.cancel', {}));
  await expect.poll(async () => (await dictationState()).status).toBe('idle');
  const left = await fieldText();
  // Longer than one phrase: a line the closed session would have committed is not typed.
  await page.waitForTimeout(ONE_PHRASE_MS);
  expect(await fieldText()).toBe(left);
  await updateSettings({
    dictationSource: null,
    dictationAppExePath: null,
    dictationAppName: null,
  });
});
