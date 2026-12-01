import fs from 'node:fs';
import axe from 'axe-core';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, openSettingsTab, readSettings, type LaunchedApp } from './launch';

// The Settings page in the real window, on the fake native build and a throwaway data root.
// Nothing here talks to a real CLI or the network.

let launched: LaunchedApp;
let page: Page;

/** The saved settings; `{}` until the first change is saved (see readSettings). */
const settingsFile = (): Record<string, unknown> => readSettings(launched.dataRoot);

async function choose(select: string | RegExp, option: string | RegExp): Promise<void> {
  await page.getByRole('combobox', { name: select }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  // The closing list stays in the page until its exit animation ends; the next choice must not
  // see it, or an option name such as English matches in two lists.
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  launched = await launchApp();
  page = await launched.app.firstWindow();
  await expect(page.getByRole('navigation')).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  // The page opens on Recording. The tests share one window, which keeps the tab it was left on,
  // so each test that needs another tab opens it.
  await openSettingsTab(page, 'summary');
  await expect(page.getByRole('heading', { level: 2, name: 'Summary provider' })).toBeVisible();
});

test.afterAll(async () => {
  await launched.close();
});

test('opening the page writes nothing and shows the saved choices', async () => {
  await expect(
    page.getByRole('button', { name: 'Local (on this device)' }),
  ).toHaveAccessibleDescription(/In use/);
  await openSettingsTab(page, 'transcription');
  await expect(page.getByRole('combobox', { name: 'Transcription language' })).toContainText(
    'Spanish',
  );
  // Moving between tabs writes nothing either.
  await openSettingsTab(page, 'general');
  await openSettingsTab(page, 'recording');
  expect(fs.existsSync(path.join(launched.dataRoot, 'app', 'settings.json'))).toBe(false);
  await openSettingsTab(page, 'summary');
});

test('a local model downloads, becomes active and is removed', async () => {
  // The model list lives in a dialog opened from the Local row.
  await page.getByRole('button', { name: 'Change model' }).click();
  const dialog = page.getByRole('dialog', { name: 'Summary models' });
  const group = dialog.getByRole('radiogroup', { name: 'Summary models' });
  const granite = group.getByRole('radio', { name: /Granite 4\.0 Micro/ });
  await expect(granite).toBeDisabled();
  await expect(granite).toHaveAccessibleName(/IBM/);
  await expect(group.getByText('Runs well on this PC').first()).toBeVisible();
  await expect(group.getByText('Download to use').first()).toBeVisible();
  await expect(group.getByText('Fast · Quality Good · 2.1 GB download')).toBeVisible();
  // 16 GB RAM and an 8 GB GPU: one pick, the best model that runs well.
  await expect(group.getByText('Recommended for your PC')).toHaveCount(1);
  await expect(group.getByRole('radio', { name: /Gemma 4 12B Instruct/ })).toHaveAccessibleName(
    /Recommended for your PC/,
  );
  // The legacy Gemma 4 E2B is not offered to someone who never downloaded it.
  await expect(group.getByRole('radio', { name: /Gemma 4 E2B/ })).toHaveCount(0);

  const row = group
    .locator(':scope > div')
    .filter({ has: page.getByRole('radio', { name: /Granite 4\.0 Micro/ }) });
  await row.getByRole('button', { name: 'Download' }).click();
  await expect(granite).toBeEnabled();
  await granite.click();
  await expect(granite).toBeChecked();
  await expect
    .poll(() => settingsFile().selectedSummaryModelId)
    .toBe('granite-4.0-micro-Q4_K_M.gguf');
  await expect(row.getByText('Active', { exact: true })).toBeVisible();

  await row.getByRole('button', { name: 'Delete' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete Granite 4.0 Micro?' });
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Granite 4.0 Micro deleted.')).toBeAttached();
  await expect(granite).toBeDisabled();
  await expect(granite).not.toBeChecked();
  await expect.poll(() => settingsFile().selectedSummaryModelId).toBeNull();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('Claude Code shows the PATH check and saves model and effort one field at a time', async () => {
  await page.getByRole('button', { name: 'Claude Code CLI' }).click();
  await expect(page.getByText('Detected on PATH.')).toBeVisible();
  await page.getByRole('button', { name: 'Use this engine' }).click();
  await expect(page.getByRole('button', { name: 'Claude Code CLI' })).toHaveAccessibleDescription(
    /In use/,
  );
  await expect(page.getByRole('combobox', { name: 'Model' })).toContainText('sonnet');

  await choose('Model', 'opus');
  await expect(page.getByText('Saved. Using opus · low.')).toBeVisible();
  await choose('Effort', 'high');
  await expect(page.getByText('Saved. Using opus · high.')).toBeVisible();
  await expect
    .poll(() => settingsFile())
    .toMatchObject({
      selectedSummaryProvider: 'ClaudeCode',
      selectedClaudeModelId: 'opus',
      selectedClaudeEffort: 'high',
    });
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText('Detected on PATH.')).toBeVisible();

  await page.getByRole('button', { name: 'Codex CLI' }).click();
  await expect(page.getByText('Not found on PATH', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Codex CLI' })).toHaveAccessibleDescription(
    'Not found',
  );
  await expect(page.getByRole('combobox', { name: 'Model' })).toContainText('gpt-5.6');
});

test('Grok is not offered as a provider', async () => {
  await expect(page.getByRole('button', { name: 'Local (on this device)' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Grok/ })).toHaveCount(0);
  // Only the row disclosures: an open row's pickers are buttons with aria-expanded too. Local, the
  // two CLIs and the five API engines; a provider that only transcribes (ElevenLabs) is not one.
  const rows = page
    .getByRole('group', { name: 'Choose where summaries are generated' })
    .locator('li > button[aria-expanded]');
  await expect(rows).toHaveCount(8);
  await expect(rows.filter({ hasText: /ElevenLabs/ })).toHaveCount(0);
});

test('meeting language and summary language are saved on their own', async () => {
  await openSettingsTab(page, 'transcription');
  await choose('Transcription language', 'Portuguese');
  await choose('Summary language', 'English');
  await expect
    .poll(() => settingsFile())
    .toMatchObject({ transcriptionLanguage: 'pt', summaryLanguage: 'en' });
  expect(await page.evaluate(() => window.vozella.invoke('settings.getPage', {}))).toMatchObject({
    transcriptionLanguage: 'pt',
    summaryLanguage: 'en',
  });
});

test('the app language switches at once, saves, and offers a restart that Later declines', async () => {
  await openSettingsTab(page, 'general');
  await choose('App language', 'Español');
  // The screens switch before the prompt opens, so the prompt is already in the new language.
  const dialog = page.getByRole('dialog', { name: 'Reinicio necesario' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reiniciar ahora' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Más tarde' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByRole('heading', { level: 2, name: 'Apariencia' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Secciones de configuración' })).toBeVisible();
  await expect(page.getByTestId('SettingsTab-summary')).toHaveText('Resumen e IA');
  await expect(page.getByRole('combobox', { name: 'Idioma de la aplicación' })).toContainText(
    'Español',
  );
  await expect.poll(() => settingsFile().uiLanguage).toBe('es');

  // Back to English so the later tests read the same words.
  await choose('Idioma de la aplicación', 'English');
  await page.getByRole('button', { name: 'Later' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

for (const theme of ['light', 'dark'] as const) {
  test(`the settings page has no serious accessibility violations in ${theme}`, async () => {
    await page.evaluate((value) => {
      window.localStorage.setItem('vozella.theme', value);
    }, theme);
    await page.reload();
    // The reload opens the page on its first tab again. The two tabs with the most on them are
    // checked here, with an engine row open; settings-tabs.spec.ts runs axe over all four.
    const seriousViolations = async (): Promise<unknown[]> => {
      // Axe reads computed colors, so it must see the settled page. A button that turns enabled
      // when the transcription status arrives fades from the disabled 50% opacity, and in this
      // hidden test window that fade can sit at its first frame for seconds; finish every finite
      // transition first.
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
        }
      });
      await page.evaluate(axe.source);
      return page.evaluate(async () => {
        const axe = (
          window as unknown as {
            axe: { run: () => Promise<{ violations: { id: string; impact: string | null }[] }> };
          }
        ).axe;
        const result = await axe.run();
        return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      });
    };

    await openSettingsTab(page, 'summary');
    await expect(page.getByRole('heading', { level: 2, name: 'Summary provider' })).toBeVisible();
    await page.getByRole('button', { name: 'Local (on this device)' }).click();
    await expect(page.getByRole('button', { name: 'Change model' })).toBeVisible();
    expect(await seriousViolations(), 'Summaries & AI').toEqual([]);

    await openSettingsTab(page, 'transcription');
    await expect(page.getByRole('heading', { level: 2, name: 'Transcription' })).toBeVisible();
    await expect(page.getByRole('radio', { checked: true }).first()).toBeVisible();
    expect(await seriousViolations(), 'Transcription').toEqual([]);
  });
}
