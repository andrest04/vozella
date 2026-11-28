import fs from 'node:fs';
import path from 'node:path';
import axe from 'axe-core';
import { expect, test, type Page } from '@playwright/test';
import {
  evaluateMain,
  installEngine,
  launchApp,
  readyEnv,
  setMainContentSize,
  type LaunchedApp,
} from './launch';

// R11 in the real window on the fake native build: the processing bar and its Cancel, the quiet
// Cancel summary after the hand-off, the retry action and the app close dialogs. Questions during a
// take are asked from the pill (pill-panel specs) and the AI panel (live-questions), not from the
// Record page. Screenshots (VOZELLA_SCREENSHOTS=1) go to docs/screenshots/recording.

const outDir = path.resolve(__dirname, '../../../docs/screenshots/recording');
const shots = process.env.VOZELLA_SCREENSHOTS === '1';
const MODEL = 'Llama-3.2-1B-Instruct-Q4_K_M.gguf';

test.describe.configure({ mode: 'serial', timeout: 150_000 });

const seed = (root: string): void => {
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app', 'settings.json'),
    JSON.stringify({ selectedSummaryProvider: 'Local', selectedSummaryModelId: MODEL }),
  );
};

async function open(env: Record<string, string>): Promise<{ launched: LaunchedApp; page: Page }> {
  const launched = await launchApp(
    { ...readyEnv, VOZELLA_E2E_SHOW: shots ? '1' : '0', ...env },
    seed,
  );
  const page = await launched.app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  await setMainContentSize(launched.app, 1180, 900);
  await page.getByRole('link', { name: 'Record' }).click();
  await installEngine(page);
  await page.getByRole('link', { name: 'Record' }).click();
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeEnabled({
    timeout: 30_000,
  });
  return { launched, page };
}

/** Ends a take still running, so the close protection does not wait for an answer. */
async function closeApp(launched: LaunchedApp, page: Page): Promise<void> {
  await page.evaluate(() => window.vozella.invoke('recording.discard', {})).catch(() => undefined);
  await launched.close();
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((value) => {
    window.localStorage.setItem('vozella.theme', value);
  }, theme);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  fs.mkdirSync(outDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, name) });
}

async function serious(page: Page): Promise<{ id: string; impact: string | null }[]> {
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

async function startTake(page: Page, title: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Title' }).fill(title);
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 30_000 });
}

test('Cancel during transcribing stops the run and keeps the take', async () => {
  const { launched, page } = await open({ VOZELLA_FAKE_ASR_OFFLINE_PUSH_MS: '400' });
  try {
    await startTake(page, 'Cancel check');
    await page.waitForTimeout(4000);
    await page.getByRole('button', { name: 'Stop' }).click();
    const bar = page.getByTestId('processing-bar');
    await expect(bar).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('recording-status')).toContainText('Transcribing audio');
    await expect(page.getByTestId('recording-status')).toHaveAttribute('aria-live', 'polite');
    const cancel = page.getByRole('button', { name: 'Cancel transcription or summary' });
    await expect(cancel).toBeEnabled();
    expect(await serious(page)).toEqual([]);
    await shot(page, 'processing-bar-light.png');
    await setTheme(page, 'dark');
    await expect(bar).toBeVisible();
    await shot(page, 'processing-bar-dark.png');
    await cancel.click();
    await expect(bar).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeEnabled();
    await expect(page.getByTestId('status-text')).toContainText(/Cancelled/);
  } finally {
    await closeApp(launched, page);
  }
});

test('after the hand-off the summary can be cancelled from the result card', async () => {
  const { launched, page } = await open({ VOZELLA_FAKE_SUMMARY_DELAY_MS: '20000' });
  try {
    await startTake(page, 'Summary cancel');
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: 'Stop' }).click();
    const card = page.getByTestId('result-card');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('processing-bar')).toHaveCount(0);
    await expect(page.getByTestId('status-text')).toContainText('Generating summary');
    const cancel = card.getByRole('button', { name: 'Cancel summary' });
    await expect(cancel).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await shot(page, 'cancel-summary-light.png');
    await setTheme(page, 'dark');
    await expect(cancel).toBeVisible();
    await shot(page, 'cancel-summary-dark.png');
    await cancel.click();
    await expect(cancel).toHaveCount(0, { timeout: 30_000 });
    await expect(card).toContainText('Summary cancel');
    // The transcript stays: the meeting has no summary section.
    const meeting = await page.evaluate(async () => {
      const state = await window.vozella.invoke('recording.getState', {});
      const id = state.lastMeeting?.id ?? '';
      const result = await window.vozella.invoke('library.getMeeting', { id });
      return { summary: result.record?.summary ?? null, transcript: result.record?.transcript };
    });
    expect(meeting.summary).toBeNull();
    expect(meeting.transcript ?? '').not.toBe('');
  } finally {
    await closeApp(launched, page);
  }
});

test('closing the window while recording asks first, and Keep recording keeps the take', async () => {
  const { launched, page } = await open({});
  try {
    await startTake(page, 'Close check');
    // The Record page has no ask box of its own: the pill and the AI panel take the questions.
    await expect(page.getByTestId('live-canvas')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Type a question' })).toHaveCount(0);
    // The pill window exists during a take and may be listed first: close the main window.
    await evaluateMain(launched.app, (main) => {
      main.close();
    });
    const dialog = page.getByRole('dialog', { name: 'Stop recording before closing?' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole('button', { name: 'Keep recording' })).toBeFocused();
    expect(await serious(page)).toEqual([]);
    await shot(page, 'close-confirm-light.png');
    await dialog.getByRole('button', { name: 'Keep recording' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Stop' })).toBeEnabled();
    await setTheme(page, 'dark');
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  } finally {
    await page
      .evaluate(() => window.vozella.invoke('recording.discard', {}))
      .catch(() => undefined);
    await closeApp(launched, page);
  }
});

test('the saving dialog cannot be dismissed and the failure dialog defaults to Keep open', async () => {
  const { launched, page } = await open({});
  try {
    const send = (dialog: string, requestId: string) =>
      evaluateMain(
        launched.app,
        (main, payload) => {
          main.webContents.send('recording.closeRequest', payload);
        },
        { requestId, dialog },
      );
    await send('saving', 's1');
    const saving = page.getByRole('dialog', { name: 'Saving your recording' });
    await expect(saving).toBeVisible();
    await expect(saving.getByRole('button')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(saving).toBeVisible();
    await shot(page, 'close-saving-light.png');
    await send('done', 's1');
    await expect(saving).toHaveCount(0);
    await send('save-failed', 'f1');
    const failed = page.getByRole('dialog', { name: 'The recording could not be saved' });
    await expect(failed).toBeVisible();
    await expect(failed.getByRole('button', { name: 'Keep open' })).toBeFocused();
    await setTheme(page, 'dark');
    await send('save-failed', 'f2');
    await expect(failed).toBeVisible();
    await shot(page, 'close-failed-dark.png');
    await failed.getByRole('button', { name: 'Keep open' }).click();
    await expect(failed).toHaveCount(0);
  } finally {
    await closeApp(launched, page);
  }
});
