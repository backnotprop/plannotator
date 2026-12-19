/**
 * A question card's Enlarge (packages/inbox/parts/QuestionEnlarge), proved in Chromium against the compiled binary: a
 * Claude Code agent asks through `plannotator inbox mcp` (scripts/inbox-sim.ts) a card with four `Shows:` pictures, and
 * one whose choices are pictures.
 *
 * What regresses if this fails:
 * - a pick or a note made in the dialog is not the card's (lost on Close, or after a reload);
 * - the dialog's picture is no larger than the card's, or a caption stops bringing its picture up;
 * - focus does not come back to Enlarge, or Tab leaves the dialog;
 * - an answer made in another window while the dialog is open leaves it showing an open card;
 * - on a phone the picture is not on top of the choices, or the sheet is not the whole screen.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-question-enlarge.spec.ts`.
 * QUESTION_ENLARGE_SHOTS=<dir> also saves pictures and prints the timings (docs/agent-guides/guides-and-shared-ui.md).
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.QUESTION_ENLARGE_SHOTS ?? '';

const SHOWS = [':::question', 'Ship the calmer header on the Harbor dashboard?', '',
  'Today the header carries search, three filters and the account menu in one row, and on a 13-inch screen the filters wrap under it. You asked for a header that stays on one line, so the new one keeps search and moves the filters over the table.', '',
  'Charlie Dunn and Bob Tully used it on fern-api and quill-docs for two days.', '',
  'Stakes: everyone on Harbor sees it at the next reload; one revert takes it back.',
  'Holds up: the Harbor 2.4 release on Monday.', '',
  '- [ ] Ship it — the header as After shows it', '- [ ] Keep today\'s header — I close the branch', '- [ ] Ship the header, leave the filters — they stay in the header row', '',
  'Recommended: Ship it',
  'Shows: ![Before · dashboard](shots/before-dashboard.png) today: the filters wrap under the header',
  'Shows: ![After · dashboard](shots/after-dashboard.png) one line; the filters sit over the table',
  'Shows: ![Before · project](shots/before-project.png) fern-api, the same wrap',
  'Shows: ![After · project](shots/after-project.png) fern-api with the new header', ':::'].join('\n');
const TILES = [':::question', 'Which empty state for quill-docs?', '',
  '- [ ] A · Drawing — ![Drawing](shots/empty-a.png) a drawing and one line.', '- [ ] B · Plain — ![Plain](shots/empty-b.png) one line and the button.', '',
  'Recommended: B · Plain', ':::'].join('\n');

/** A made-up screen of the app, drawn by the browser: what an agent's before and after screenshots look like. */
const screen = (title: string, after: boolean, tone: string) => `<body style="margin:0;font:14px system-ui;background:#0f1115;color:#d7dae0"><div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:${after ? 14 : 12}px 28px;border-bottom:1px solid #23262d"><b style="font-size:17px">${title}</b><span style="flex:1"></span><span style="width:${after ? 420 : 300}px;height:32px;border-radius:8px;background:#1a1d24"></span>${after ? '' : ['Status', 'Owner', 'Updated'].map((f) => `<span style="padding:6px 12px;border-radius:8px;background:#1a1d24;width:${f === 'Updated' ? 1500 : 90}px">${f}</span>`).join('')}<span style="width:32px;height:32px;border-radius:50%;background:${tone}"></span></div><div style="padding:24px 28px">${after ? '<div style="display:flex;gap:8px;margin-bottom:16px"><span style="padding:5px 12px;border-radius:999px;background:#1a1d24">Status</span><span style="padding:5px 12px;border-radius:999px;background:#1a1d24">Owner</span><span style="padding:5px 12px;border-radius:999px;background:#1a1d24">Updated</span></div>' : ''}${['fern-api · Rate limits', 'quill-docs · Search page', 'harbor · Billing export', 'fern-api · Webhooks retry', 'quill-docs · Dark theme', 'harbor · Audit log', 'harbor · Team invites', 'fern-api · SDK 3.2'].map((row, i) => `<div style="display:flex;gap:16px;align-items:center;padding:16px 0;border-bottom:1px solid #1c1f26"><span style="width:10px;height:10px;border-radius:50%;background:${i % 3 ? '#3fb27f' : tone}"></span><span style="flex:1">${row}</span><span style="color:#8a8f99">${i % 2 ? 'Charlie Dunn' : 'Bob Tully'}</span><span style="color:#8a8f99;width:120px;text-align:right">${i + 2} h ago</span></div>`).join('')}</div></body>`;

let url: string;
let thread: string;
let tilesThread: string;
let claude: SimAgent;
let project: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-question-enlarge-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, NO_ANON_PING: '1', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: '1' };
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/#.*$/, '');
  project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'shots'), { recursive: true });
  const draw = await browser.newPage({ viewport: { width: 1900, height: 1100 } });
  for (const [name, title, after, tone] of [['before-dashboard', 'Harbor', false, '#e0a23a'], ['after-dashboard', 'Harbor', true, '#e0a23a'], ['before-project', 'fern-api', false, '#6c8cff'], ['after-project', 'fern-api', true, '#6c8cff'], ['empty-a', 'quill-docs', true, '#c084fc'], ['empty-b', 'quill-docs', false, '#3fb27f']] as const) {
    await draw.setContent(screen(title, after, tone));
    await draw.screenshot({ path: join(project, 'shots', `${name}.png`) });
  }
  await draw.close();
  writeFileSync(join(project, 'shots', 'tall.png'), png(390, 1600, [217, 119, 6]));
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  // A hundred messages before the card: what the open is measured over.
  thread = (await claude.send({ project_path: project, subject: 'Harbor header: ready to look at', thread: 'enlarge', body: 'Starting on the header.' })).thread_id as string;
  for (let i = 2; i <= (shots ? 100 : 3); i++) await claude.send({ project_path: project, thread: 'enlarge', body: `Step ${i}: moved a filter, ran the dashboard tests, all passing.` });
  await claude.send({ project_path: project, thread: 'enlarge', body: `The header is built.\n\n${SHOWS}` });
  tilesThread = (await claude.send({ project_path: project, subject: 'quill-docs: the empty state', thread: 'enlarge-tiles', body: TILES })).thread_id as string;
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const card = (page: Page) => page.locator('section.ib-pane fieldset.question-block').last();
const enlarge = (page: Page) => card(page).locator('[data-question-enlarge]');
const dialog = (page: Page) => page.locator('[data-question-enlarged] [role="dialog"]');
const stageAlt = (page: Page) => dialog(page).locator('.ib-qx-stage').evaluate((s) => [...s.querySelectorAll('img')].filter((img) => (img.parentElement as HTMLElement).style.opacity === '1' && img.complete && img.naturalWidth > 0).map((img) => img.alt));
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.mouse.move(950, 6);
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

async function open(browser: Browser, width: number, height: number, id = thread, extra: object = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1, ...extra });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  const page = await context.newPage();
  await page.goto(`${url}#thread=${id}`);
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
  if (width > 720) {
    await page.locator('.ib-listcol .ib-handle-hit').first().click();
    await expect(page.locator('.pn-inbox[data-thread-full]')).toHaveCount(1);
  }
  return page;
}

test('the card grows into the dialog: the picture large, a pick and a note there are the card\'s, through a reload', async ({ browser }) => {
  const page = await open(browser, 1900, 1100);
  try {
    await expect(enlarge(page)).toHaveText('Enlarge');
    await card(page).scrollIntoViewIfNeeded();
    await shot(page, '02-card-with-enlarge');
    if (shots) {
      await enlarge(page).hover();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, '02-card-enlarge-hover.png') });
    }
    const small = (await card(page).locator('[data-question-seen-frame]').boundingBox())!;
    // The first open: timed from the press to the dialog drawn, with what the thread behind it did meanwhile.
    const timed = () => page.evaluate(async () => {
      const pane = document.querySelector('section.ib-pane')!;
      let changes = 0;
      const seen = new MutationObserver((list) => (changes += list.length));
      seen.observe(pane, { subtree: true, childList: true, attributes: true, characterData: true });
      const frames: number[] = [];
      let on = true;
      const tick = (t: number) => { frames.push(t); if (on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      const t0 = performance.now();
      document.querySelector<HTMLElement>('section.ib-pane [data-question-enlarge]')!.click();
      while (!document.querySelector('[data-question-enlarged][data-shown] .ib-qx-side fieldset')) await new Promise((r) => setTimeout(r, 1));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const drawn = performance.now() - t0;
      await new Promise((r) => setTimeout(r, 400));
      on = false;
      seen.disconnect();
      const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
      return { drawn: Math.round(drawn), frames: gaps.length, dropped: gaps.filter((g) => g > 25).length, longest: Math.round(Math.max(...gaps)), threadChanges: changes, messages: document.querySelectorAll('section.ib-pane [data-message-id]').length };
    });
    console.log('MEASURE first', JSON.stringify(await timed()));
    const box = dialog(page);
    await expect(box).toHaveAttribute('aria-label', 'Ship the calmer header on the Harbor dashboard?');
    await expect.poll(() => stageAlt(page)).toEqual(['Before · dashboard']);
    const large = (await box.locator('.ib-qx-stage [data-question-seen-frame]').boundingBox())!;
    expect(large.width).toBeGreaterThan(small.width * 1.8);
    expect(large.height).toBeGreaterThan(small.height * 1.8);
    expect(await box.evaluate((b) => b.contains(document.activeElement))).toBe(true);
    await shot(page, '03-dialog-first-picture');

    const caption = box.locator('[data-question-seen-pick]', { hasText: 'After · dashboard' });
    await caption.click();
    await expect.poll(() => stageAlt(page)).toEqual(['After · dashboard']);
    expect(await box.locator('.ib-qx-stage [data-question-seen-frame]').boundingBox()).toEqual(large);
    await shot(page, '04-dialog-stepped');

    await box.locator('label[data-question-option]', { hasText: 'Keep today' }).click();
    await box.getByRole('button', { name: 'Add note' }).click();
    await box.locator('textarea').last().fill('Bob Tully wants the filters back on quill-docs.');
    await shot(page, '05-dialog-picked');
    // Tab stays inside.
    for (let i = 0; i < 30; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-question-enlarged]'))).toBe(true);
    await box.locator('[data-question-enlarged-close]').click();
    await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
    await expect(enlarge(page)).toBeFocused();
    const picked = card(page).locator('label[data-question-option]', { hasText: 'Keep today' }).locator('input');
    await expect(picked).toBeChecked();
    await expect(card(page).locator('textarea').last()).toHaveValue('Bob Tully wants the filters back on quill-docs.');
    await shot(page, '06-card-with-the-pick');

    console.log('MEASURE again', JSON.stringify(await timed()));
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(picked).toBeChecked({ timeout: 30_000 });
    await expect(card(page).locator('textarea').last()).toHaveValue('Bob Tully wants the filters back on quill-docs.');
  } finally {
    await page.context().close();
  }
});

test('an answer made in another window while the dialog is open shows in it; a new message leaves it open', async ({ browser }) => {
  const page = await open(browser, 1440, 900);
  const other = await open(browser, 1440, 900);
  try {
    await enlarge(page).click();
    await expect(dialog(page)).toBeVisible();
    await card(other).locator('label[data-question-option]', { hasText: 'Ship it — the header' }).click();
    await expect(dialog(page).locator('label[data-question-option]', { hasText: 'Ship it — the header' }).locator('input')).toBeChecked({ timeout: 15_000 });
    await claude.send({ project_path: project, thread: 'enlarge', body: 'One more thing: the tests still pass.' });
    await page.waitForTimeout(1500);
    await expect(dialog(page)).toBeVisible();
    // Half out of view, pressed twice in a row: one dialog, and it closes.
    await page.keyboard.press('Escape');
    await card(page).evaluate((c) => c.scrollIntoView({ block: 'end' }));
    await page.mouse.wheel(0, -260);
    await enlarge(page).click({ force: true }).catch(() => {});
    await page.keyboard.press('Escape');
    await enlarge(page).scrollIntoViewIfNeeded();
    await enlarge(page).click();
    await expect(page.locator('[data-question-enlarged][data-shown]')).toHaveCount(1);
    await page.setViewportSize({ width: 800, height: 700 });
    await page.waitForTimeout(500);
    const m = await dialog(page).evaluate((d) => ({ stage: d.querySelector('.ib-qx-stage')!.getBoundingClientRect().bottom, side: d.querySelector('.ib-qx-side')!.getBoundingClientRect().top, over: document.documentElement.scrollWidth > innerWidth }));
    expect(m.side).toBeGreaterThanOrEqual(m.stage);
    expect(m.over).toBe(false);
    if (shots) await page.screenshot({ path: join(shots, 'x-window-800.png') });
  } finally {
    await page.context().close();
    await other.context().close();
  }
});

test('a phone: a sheet over the whole screen, the picture on top of the choices', async ({ browser }) => {
  const page = await open(browser, 390, 844, thread, { hasTouch: true, isMobile: true });
  try {
    await enlarge(page).scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: join(shots, '08-phone-card.png') });
    await enlarge(page).tap();
    const box = dialog(page);
    await expect(box).toBeVisible();
    await page.waitForTimeout(500);
    const m = await box.evaluate((d) => ({ w: d.getBoundingClientRect().width, bottom: d.getBoundingClientRect().bottom, stage: d.querySelector('.ib-qx-stage')!.getBoundingClientRect().bottom, option: d.querySelector('[data-question-option]')!.getBoundingClientRect().top, over: document.documentElement.scrollWidth > innerWidth }));
    expect(m.w).toBe(390);
    expect(m.bottom).toBe(844);
    expect(m.option).toBeGreaterThan(m.stage);
    expect(m.over).toBe(false);
    if (shots) await page.screenshot({ path: join(shots, '08-phone-sheet.png') });
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    if (shots) await page.screenshot({ path: join(shots, 'x-phone-320.png') });
  } finally {
    await page.context().close();
  }
});

test('a card whose choices are pictures enlarges too: the pictures larger, a pick there the card\'s', async ({ browser }) => {
  const page = await open(browser, 1900, 1100, tilesThread);
  try {
    const small = (await card(page).locator('[data-question-tile-picture] img').first().boundingBox())!;
    await shot(page, '09-picture-choices-card');
    await enlarge(page).click();
    const tile = dialog(page).locator('[data-question-tile-picture] img').first();
    await expect(tile).toBeVisible();
    await page.waitForTimeout(500);
    expect((await tile.boundingBox())!.width).toBeGreaterThan(small.width * 1.2);
    await dialog(page).locator('[data-question-tile]', { hasText: 'Plain' }).locator('input').check();
    await shot(page, '09-picture-choices-enlarged');
    await page.keyboard.press('Escape');
    await expect(card(page).locator('[data-question-tile]', { hasText: 'Plain' }).locator('input')).toBeChecked();
  } finally {
    await page.context().close();
  }
});

test('pictures of the way in, and a recording', async ({ browser }) => {
  test.skip(!shots, 'only when saving pictures');
  const page = await open(browser, 1900, 1100, thread, { recordVideo: { dir: join(shots, 'video'), size: { width: 1900, height: 1100 } } });
  await card(page).scrollIntoViewIfNeeded();
  await shot(page, '01-card-today-layout');
  for (const pct of [0, 33, 66, 100]) {
    await page.evaluate(async (at) => {
      document.querySelector<HTMLElement>('section.ib-pane [data-question-enlarge]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (const motion of document.querySelector('[data-question-enlarged]')!.getAnimations({ subtree: true })) {
        motion.pause();
        motion.currentTime = (at / 100) * 260;
      }
    }, pct);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, `motion-${String(pct).padStart(3, '0')}.png`) });
    await page.evaluate(() => { for (const motion of document.querySelector('[data-question-enlarged]')!.getAnimations({ subtree: true })) motion.finish(); });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
  }
  // The recording: open, step, pick, close, at the speed it runs.
  await page.mouse.move(600, 500);
  await enlarge(page).click();
  await page.waitForTimeout(1200);
  await dialog(page).locator('[data-question-seen-pick]').nth(1).click();
  await page.waitForTimeout(900);
  await dialog(page).locator('label[data-question-option]').first().click();
  await page.waitForTimeout(900);
  await dialog(page).locator('[data-question-enlarged-close]').click();
  await page.waitForTimeout(1200);
  await page.context().close();
  const sheet = await browser.newPage({ viewport: { width: 1920, height: 1130 } });
  const { readFileSync } = await import('node:fs');
  const data = (pct: number) => `data:image/png;base64,${readFileSync(join(shots, `motion-${String(pct).padStart(3, '0')}.png`)).toString('base64')}`;
  await sheet.setContent(`<body style="margin:0;background:#0b0c0f;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:10px;font:13px system-ui;color:#9aa0aa">${[0, 33, 66, 100].map((p) => `<div><div style="padding:0 0 6px 2px">${p} %</div><img src="${data(p)}" style="width:100%;display:block"></div>`).join('')}</body>`);
  await sheet.waitForTimeout(500);
  await sheet.screenshot({ path: join(shots, '07-motion-contact-sheet.png') });
  await sheet.close();
});
