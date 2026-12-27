// Captures the real app (built out/, fake native adapters, throwaway data root) in Spanish, dark,
// at 3x, with every window off-screen. Run from anywhere: node capture/capture.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const here = import.meta.dirname;
const desktop = path.resolve(here, '../../apps/desktop');
const out = path.resolve(here, '../assets/screens');
const { _electron: electron } = createRequire(path.join(desktop, 'package.json'))('@playwright/test');
const MODEL = 'Llama-3.2-1B-Instruct-Q4_K_M.gguf';
const ID = '3f2b8c1e-9a47-4d0e-b1c2-5e6f7a8b9c0d';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vozella-e2e-'));
const boxes = {};

function meeting(id, title, recordedAt, endedAt, transcript, summary, actions = []) {
  const dir = path.join(root, 'meetings', 'Inbox');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${recordedAt.slice(0, 10)} ${title}.md`), [
    '---', `id: ${id}`, `title: ${title}`, `recordedAt: ${recordedAt}`, `endedAt: ${endedAt}`, 'audioFilePath: ', '---', '',
    '## Transcript', '', ...transcript, '', '## Summary', '', ...summary, '',
    ...(actions.length ? ['## Action Items', '', ...actions, ''] : []),
  ].join('\n'), 'utf8');
}
const day = '2026-12-23';
meeting(ID, 'Lanzamiento de la web', `${day}T10:00:00.0000000-05:00`, `${day}T10:32:00.0000000-05:00`, [
  '[00:00.00-00:04.10] [ Speaker-1 ] ¿Llegamos a lanzar la web este viernes?',
  '[00:04.10-00:08.60] [ Speaker-2 ] Falta probar los pagos en el celular.',
  '[00:08.60-00:12.90] [ Speaker-1 ] Entonces lanzamos el martes y no el viernes.',
  '[00:12.90-00:17.20] [ Speaker-3 ] Yo pruebo los pagos hoy en la tarde.',
  '[00:17.20-00:21.00] [ Speaker-2 ] Y yo aviso a los clientes del cambio.',
], ['### Resumen', '', 'La web se lanza el **martes**. Antes hay que probar los pagos en el celular.'], [
  '- [ ] Probar los pagos en el celular', '- [ ] Avisar a los clientes del cambio', '- [ ] Preparar el anuncio del martes',
]);
[['Revisión semanal', '2026-12-22', 45], ['Entrevista con usuarios', '2026-12-21', 30], ['Presupuesto de enero', '2026-12-18', 60], ['Diseño de la portada', '2026-12-17', 25]].forEach(([t, d, m], i) =>
  meeting(`4a2b8c1e-9a47-4d0e-b1c2-5e6f7a8b9c1${i}`, t, `${d}T09:00:00.0000000-05:00`, `${d}T${m === 60 ? '10:00' : `09:${m}`}:00.0000000-05:00`, ['[00:00.00-00:03.00] Buenos días.'], ['Acuerdos y próximos pasos.']));
fs.mkdirSync(path.join(root, 'app'), { recursive: true });
fs.writeFileSync(path.join(root, 'app', 'settings.json'), JSON.stringify({ selectedSummaryProvider: 'Local', selectedSummaryModelId: MODEL }));

const app = await electron.launch({
  executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
  args: ['--force-device-scale-factor=3', '-r', path.join(desktop, 'e2e/background-windows.cjs'), path.join(desktop, 'out/main/index.js')],
  cwd: desktop,
  env: { ...process.env, VOZELLA_E2E: '1', VOZELLA_E2E_SHOW: '1', VOZELLA_E2E_BACKGROUND: '1', VOZELLA_FAKE_NATIVE: '1', VOZELLA_DATA_ROOT: root,
    VOZELLA_FAKE_ENGINE_STEP_MS: '5', VOZELLA_FAKE_MODEL_PRESENT: MODEL, VOZELLA_FAKE_SUMMARY_DELAY_MS: '300',
VOZELLA_FAKE_CHAT_REPLY: 'Ana propuso lanzar la web el **martes**.\n\n- Falta probar los pagos en el celular\n- **Te toca a ti:** avisar a los clientes' },
});
const log = (...a) => console.log(...a);
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.getByRole('navigation').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/index.html')).setContentSize(860, 700));
  await page.evaluate(async () => {
    localStorage.setItem('vozella.theme', 'dark');
    await window.vozella.invoke('settings.setUiLanguage', { tag: 'es' });
    await window.vozella.invoke('transcription.ensureEngine', {});
  });
  await page.reload();
  await page.getByRole('navigation').waitFor();
  const shot = async (p, name) => {
    await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
    await p.screenshot({ path: path.join(out, `${name}.png`), scale: 'device', omitBackground: true, animations: 'disabled' });
    boxes[name] = await p.evaluate(() => ({ dpr: devicePixelRatio, w: innerWidth, h: innerHeight, els: [...document.querySelectorAll('[data-testid],h1,h2,h3,button,li,p')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.testid || e.tagName, (e.textContent || '').trim().slice(0, 40), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }).filter((b) => b[4] > 0 && b[5] > 0 && b[3] < innerHeight) }));
    log('shot', name);
  };
  const go = (tab) => page.evaluate(async ([id, t]) => {
    await window.vozella.invoke('workspace.dispatch', { action: { type: 'selectMeeting', id } });
    await window.vozella.invoke('workspace.dispatch', { action: { type: 'openSession', tab: t } });
  }, [ID, tab]);
  // The engine chooser (`node capture/capture.mjs wizard` captures only this one).
  await page.evaluate(() => { location.hash = '#/gallery'; });
  await page.getByTestId('gallery').waitFor();
  await page.getByRole('button', { name: 'Open the wizard' }).click();
  await page.getByTestId('BtnEngineLocal').waitFor(); await shot(page, 'engine');
  await page.keyboard.press('Escape');
  if (process.argv[2] === 'wizard') { fs.writeFileSync(path.join(here, 'boxes-engine.json'), JSON.stringify(boxes)); throw new Error('wizard only: done'); }
  await shot(page, 'record');
  await go('Transcript'); await shot(page, 'transcript');
  await go('Summary'); await page.getByTestId('TxtSummaryContent').waitFor(); await shot(page, 'summary');
  try {
    await page.getByRole('link', { name: 'Grabar' }).click();
    await page.getByTestId('BtnRecord').click();
    let pill; for (let i = 0; i < 60 && !pill; i++) { pill = app.windows().find((w) => w.url().endsWith('/pill.html')); await new Promise((r) => setTimeout(r, 200)); }
    await pill.waitForTimeout(2500); await shot(pill, 'pill');
    await pill.getByRole('button', { name: /chat|copiloto|pregunt/i }).first().click();
    await pill.getByTestId('LiveCopilotPanel').waitFor(); await pill.waitForTimeout(900); await shot(pill, 'copilot-empty');
    await pill.getByTestId('BtnLiveCopilotChipMissed').click();
    await pill.getByTestId('MdLiveCopilotAnswer').getByText('Te toca').waitFor(); await pill.waitForTimeout(600); await shot(pill, 'copilot-answer');
  } catch (e) { log('pill failed', e.message.slice(0, 600)); for (const w of app.windows()) log(w.url(), await w.locator('button').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') || x.textContent))); await shot(page, 'pill-fail'); }
  fs.writeFileSync(path.join(here, 'boxes.json'), JSON.stringify(boxes));
} finally {
  await app.close().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
}
