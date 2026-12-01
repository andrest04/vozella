import fs from 'node:fs';
import path from 'node:path';
import axe from 'axe-core';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  launchApp,
  openSettingsTab,
  READY_MODEL,
  restoreMain,
  type LaunchedApp,
  setMainContentSize,
} from './launch';

// Cloud transcription with the user's own API key (BYOK), in the real window on the fake native
// build: the key store is in memory, the cloud speech client and the live session hear a fixed
// script and can be made to fail, and the local engine is never on disk. No request leaves the PC
// and no account is used. The take itself is in `elevenlabs-streaming.spec.ts`.
//
// Screenshots are written only with VOZELLA_SCREENSHOTS=1, to docs/screenshots/cloud-transcription
// or to VOZELLA_SCREENSHOT_DIR.

const shots = process.env.VOZELLA_SCREENSHOTS === '1';
const outDir =
  process.env.VOZELLA_SCREENSHOT_DIR ??
  path.resolve(__dirname, '../../../docs/screenshots/cloud-transcription');

const KEY = 'xi-e2e-SECRET-0123456789';

test.describe.configure({ timeout: 150_000 });

type Settings = Record<string, unknown>;

/** The summary is ready, so the transcription engine is the only thing the Record gate can miss. */
const seed = (settings: Settings) => (root: string) => {
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app', 'settings.json'),
    JSON.stringify({
      selectedSummaryProvider: 'Local',
      selectedSummaryModelId: READY_MODEL,
      ...settings,
    }),
  );
};

async function open(
  settings: Settings = {},
  env: Record<string, string> = {},
): Promise<{ launched: LaunchedApp; page: Page }> {
  const launched = await launchApp(
    {
      VOZELLA_FAKE_MODEL_PRESENT: READY_MODEL,
      VOZELLA_FAKE_ENGINE_STEP_MS: '600',
      VOZELLA_E2E_SHOW: shots ? '1' : '0',
      ...env,
    },
    seed(settings),
  );
  const page = await launched.app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  await setMainContentSize(launched.app, 1180, 1000);
  return { launched, page };
}

async function closeApp(launched: LaunchedApp, page: Page): Promise<void> {
  await page.evaluate(() => window.vozella.invoke('recording.discard', {})).catch(() => undefined);
  await launched.close();
}

const settingsFile = (launched: LaunchedApp): Settings =>
  JSON.parse(
    fs.readFileSync(path.join(launched.dataRoot, 'app', 'settings.json'), 'utf8'),
  ) as Settings;

const go = (page: Page, name: RegExp): Promise<void> =>
  page.getByRole('navigation').getByRole('link', { name }).click();
/** Settings, on the tab that holds the Transcription section. */
const toSettings = async (page: Page): Promise<void> => {
  await go(page, /^(Settings|Configuración)$/);
  await openSettingsTab(page, 'transcription');
};
const toRecord = (page: Page): Promise<void> => go(page, /^(Record|Grabar)$/);

const section = (page: Page): Locator => page.getByTestId('transcription-section');
const choice = (page: Page): Locator =>
  section(page).getByRole('radiogroup', { name: 'Where meetings are transcribed' });
const keyField = (page: Page): Locator =>
  section(page).getByLabel('API key', { exact: true }).and(page.locator('input'));

/** Saves the ElevenLabs key the way a test that is not about the key field does: the channel. */
const saveKey = (page: Page): Promise<unknown> =>
  page.evaluate(
    (key) => window.vozella.invoke('transcription.setProviderKey', { kind: 'ElevenLabs', key }),
    KEY,
  );

/**
 * axe reads an element that is still fading in as hidden, and a hidden label fails its field. The
 * page fade and the panel fades are finite, so this waits for them (never for the recording pulse,
 * which loops) instead of sleeping.
 */
async function fadesDone(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.playState === 'running' &&
                animation.effect?.getComputedTiming().iterations !== Infinity,
            ).length,
      ),
    )
    .toBe(0);
}

async function serious(page: Page): Promise<{ id: string; impact: string | null }[]> {
  await fadesDone(page);
  await page.evaluate(axe.source);
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        axe: { run: () => Promise<{ violations: { id: string; impact: string | null }[] }> };
      }
    ).axe;
    const result = await api.run();
    return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  });
}

test('a cloud engine without its key: Record asks for the key and never opens the download', async () => {
  const { launched, page } = await open();
  try {
    await toSettings(page);
    await expect(choice(page).getByRole('radio', { name: /^On this PC/ })).toBeChecked();
    await choice(page)
      .getByRole('radio', { name: /^ElevenLabs/ })
      .click();
    await expect(choice(page).getByRole('radio', { name: /^ElevenLabs/ })).toBeChecked();
    await expect.poll(() => settingsFile(launched).transcriptionEngine).toBe('ElevenLabs');
    // Where the choice is made: who gets the audio, and that the key is still missing.
    await expect(
      section(page).getByText(
        'While ElevenLabs is selected, the audio of each meeting is sent to ElevenLabs to be turned into text.',
      ),
    ).toBeVisible();
    await expect(keyField(page)).toHaveAccessibleDescription(
      'No key saved yet. It is stored encrypted on this PC.',
    );

    await toRecord(page);
    const gate = page.getByTestId('setup-checklist');
    await expect(
      gate.getByText('Add your ElevenLabs API key to record. Nothing needs to be downloaded.'),
    ).toBeVisible();
    await expect(
      gate.getByText('ElevenLabs needs your API key. Add it in Settings.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set up to record' })).toHaveCount(0);
    await expect(page.getByTestId('BtnRecord')).toHaveCount(0);

    await page.getByRole('button', { name: 'Add API key' }).click();
    // One action: Settings, with the key field in view and holding the focus.
    await expect(keyField(page)).toBeFocused();
    await expect(keyField(page)).toBeInViewport();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const status = await page.evaluate(() => window.vozella.invoke('transcription.getStatus', {}));
    expect(status).toMatchObject({
      engine: 'ElevenLabs',
      ready: false,
      cloudNotReadyReason: 'key-missing',
      // Nothing was downloaded on the way.
      modelInstalled: false,
      installing: null,
    });
  } finally {
    await closeApp(launched, page);
  }
});

test('the download dialog of the local engine offers the cloud, and lands on the choice', async () => {
  const { launched, page } = await open();
  try {
    await toRecord(page);
    await page.getByRole('button', { name: 'Set up to record' }).click();
    await page
      .getByRole('dialog', { name: 'Set up recording' })
      .getByRole('button', { name: 'Set up', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Download transcription engine' });
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await expect(
      dialog.getByText(
        'No room for the download, or a slow computer? You can transcribe in the cloud with your own API key instead.',
      ),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Use the cloud instead' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(choice(page)).toBeInViewport();
    // Nothing is chosen for the user: this PC is still selected, and it holds the focus.
    const local = choice(page).getByRole('radio', { name: /^On this PC/ });
    await expect(local).toBeChecked();
    await expect(local).toBeFocused();
    expect(settingsFile(launched)).not.toHaveProperty('transcriptionEngine');
    await expect
      .poll(async () => {
        const status = await page.evaluate(() =>
          window.vozella.invoke('transcription.getStatus', {}),
        );
        return [status.engine, status.modelInstalled, status.installing];
      })
      .toEqual(['Local', false, null]);
  } finally {
    await closeApp(launched, page);
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`the engine choice has no serious violations in ${theme}, and works from the keyboard`, async () => {
    const { launched, page } = await open({ transcriptionEngine: 'ElevenLabs' });
    try {
      await page.evaluate((value) => {
        window.localStorage.setItem('vozella.theme', value);
      }, theme);
      await page.reload();
      await expect(page.getByRole('navigation')).toBeVisible();
      await toSettings(page);
      const elevenLabs = choice(page).getByRole('radio', { name: /^ElevenLabs/ });
      const local = choice(page).getByRole('radio', { name: /^On this PC/ });
      await expect(elevenLabs).toBeChecked();
      await section(page).scrollIntoViewIfNeeded();
      expect(await serious(page)).toEqual([]);

      // Arrows move the selection inside the group, and each move is saved. ElevenLabs is the
      // last choice, so the next one wraps round to this PC.
      await elevenLabs.focus();
      await page.keyboard.press('ArrowDown');
      await expect(local).toBeChecked();
      await expect(local).toBeFocused();
      await expect.poll(() => settingsFile(launched).transcriptionEngine ?? null).toBeNull();
      await expect(section(page).getByTestId('cloud-engine-setup')).toHaveCount(0);
      await page.keyboard.press('ArrowUp');
      await expect(elevenLabs).toBeChecked();
      await expect.poll(() => settingsFile(launched).transcriptionEngine).toBe('ElevenLabs');
      await expect(section(page).getByTestId('cloud-engine-setup')).toBeVisible();
      expect(await serious(page)).toEqual([]);
    } finally {
      await closeApp(launched, page);
    }
  });
}

test.describe('screenshots', () => {
  test.skip(!shots, 'set VOZELLA_SCREENSHOTS=1 to capture');

  async function shot(page: Page, name: string, target?: Locator): Promise<void> {
    fs.mkdirSync(outDir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await (target ?? page.locator('body')).scrollIntoViewIfNeeded();
    // Fonts and the fade of a panel that just opened; nothing is asserted after this wait.
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, name) });
  }

  for (const [locale, tag] of [
    ['en', 'en-US'],
    ['es', 'es'],
  ] as const) {
    test(`the Transcription section and the Record gate (${locale})`, async () => {
      const { launched, page } = await open({ uiLanguage: tag });
      try {
        await toSettings(page);
        await expect(section(page).getByRole('radiogroup')).toBeVisible();
        await shot(page, `section-local-${locale}.png`, section(page));

        await section(page)
          .getByRole('radio', { name: /^ElevenLabs/ })
          .click();
        await expect(section(page).getByTestId('cloud-engine-setup')).toBeVisible();
        await shot(page, `section-cloud-key-missing-${locale}.png`, section(page));

        await toRecord(page);
        await expect(page.getByTestId('BtnAddApiKey')).toBeVisible();
        await shot(page, `record-gate-cloud-${locale}.png`);

        await toSettings(page);
        await saveKey(page);
        await page.reload();
        await expect(page.getByRole('navigation')).toBeVisible();
        await toSettings(page);
        await expect(section(page).getByTestId('cloud-engine-setup')).toBeVisible();
        await shot(page, `section-cloud-key-set-${locale}.png`, section(page));
      } finally {
        await closeApp(launched, page);
      }
    });
  }

  test('the cloud way out in the download dialog, and the live notice', async () => {
    const first = await open();
    try {
      await toRecord(first.page);
      await first.page.getByRole('button', { name: 'Set up to record' }).click();
      await first.page
        .getByRole('dialog', { name: 'Set up recording' })
        .getByRole('button', { name: 'Set up', exact: true })
        .click();
      await expect(first.page.getByRole('button', { name: 'Use the cloud instead' })).toBeVisible();
      await shot(first.page, 'engine-dialog-cloud-alternative-en.png');
    } finally {
      await closeApp(first.launched, first.page);
    }

    const second = await open(
      { transcriptionEngine: 'ElevenLabs' },
      { VOZELLA_FAKE_STREAM_FAIL: 'QuotaExceeded' },
    );
    try {
      await saveKey(second.page);
      await toRecord(second.page);
      await second.page.getByTestId('BtnRecord').click();
      await expect(second.page.getByTestId('live-notice')).toBeVisible({ timeout: 60_000 });
      await restoreMain(second.launched.app);
      await shot(second.page, 'live-notice-en.png');
    } finally {
      await closeApp(second.launched, second.page);
    }
  });
});
