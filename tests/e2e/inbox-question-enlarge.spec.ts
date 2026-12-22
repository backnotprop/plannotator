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
 * - a question replaced while enlarged leaves focus nowhere on Close; a file's question has no Enlarge, or its pick is lost;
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
const TILES3 = [':::question', 'Which empty state for fern-api?', '',
  '- [ ] A · Drawing — ![Drawing](shots/empty-a.png) a drawing and one line.', '- [ ] B · Plain — ![Plain](shots/empty-b.png) one line and the button.', '- [ ] C · Drawing, no button — ![Drawing, no button](shots/empty-a.png) the drawing alone.', '',
  'Recommended: B · Plain', ':::'].join('\n');

/** A made-up screen of the app, drawn by the browser: what an agent's before and after screenshots look like. */
const ROWS = [['Rate limits', 'fern-api', 'Bob Tully', 'In review', 62], ['Search page', 'quill-docs', 'Charlie Dunn', 'Shipped', 100], ['Billing export', 'harbor', 'Bob Tully', 'Shipped', 100], ['Webhooks retry', 'fern-api', 'Charlie Dunn', 'In review', 48], ['Dark theme', 'quill-docs', 'Bob Tully', 'Building', 35], ['Audit log', 'harbor', 'Charlie Dunn', 'Shipped', 100], ['Team invites', 'harbor', 'Bob Tully', 'In review', 80], ['SDK 3.2', 'fern-api', 'Charlie Dunn', 'Building', 22], ['Changelog feed', 'quill-docs', 'Bob Tully', 'Shipped', 100], ['Usage alerts', 'harbor', 'Charlie Dunn', 'Building', 54], ['Key rotation', 'fern-api', 'Bob Tully', 'In review', 71], ['Sidebar search', 'quill-docs', 'Charlie Dunn', 'Building', 15], ['Export to CSV', 'harbor', 'Bob Tully', 'Shipped', 100], ['Token scopes', 'fern-api', 'Charlie Dunn', 'In review', 66], ['Print styles', 'quill-docs', 'Bob Tully', 'Building', 41], ['Seat limits', 'harbor', 'Charlie Dunn', 'In review', 88], ['Retry budget', 'fern-api', 'Bob Tully', 'Shipped', 100], ['Version picker', 'quill-docs', 'Charlie Dunn', 'Building', 29]] as const;
const screen = (title: string, after: boolean, tone: string) => {
  const pill = (text: string) => `<span style="padding:7px 14px;border-radius:8px;background:#1a1e27;color:#aab1bf;white-space:nowrap">${text} ▾</span>`;
  const filters = ['Status: any', 'Owner: everyone', 'Updated: this week'].map(pill).join('');
  const colour = (state: string) => (state === 'Shipped' ? '#3fb27f' : state === 'In review' ? '#e0a23a' : '#6c8cff');
  const stat = (label: string, value: string, change: string) => `<div style="flex:1;padding:18px 20px;border-radius:12px;background:#151922"><div style="color:#8b93a3">${label}</div><div style="margin-top:6px;font-size:30px;font-weight:650;color:#eef0f4">${value}</div><div style="margin-top:4px;color:${change.startsWith('+') ? '#3fb27f' : '#e0a23a'}">${change}</div></div>`;
  const bars = [38, 52, 44, 61, 58, 73, 66, 80, 71, 92, 84, 97].map((h, n) => `<span style="flex:1;height:${h}%;border-radius:5px 5px 0 0;background:${n === 11 ? tone : '#2a3040'}"></span>`).join('');
  return `<body style="margin:0;font:15px system-ui;background:#0f1218;color:#d7dae0">
<div style="display:flex;flex-wrap:wrap;gap:12px 14px;align-items:center;padding:14px 32px;border-bottom:1px solid #222733"><span style="width:26px;height:26px;border-radius:7px;background:${tone}"></span><b style="font-size:18px;color:#eef0f4">${title}</b><span style="margin-left:18px;color:#eef0f4">Overview</span><span style="color:#8b93a3">Work</span><span style="color:#8b93a3">People</span><span style="color:#8b93a3">Reports</span><span style="flex:1"></span><span style="width:${after ? 460 : 380}px;padding:8px 14px;border-radius:8px;background:#1a1e27;color:#6f7787;box-sizing:border-box">Search work, people, projects</span><span style="width:32px;height:32px;border-radius:50%;background:#3a4256;display:grid;place-items:center;color:#eef0f4;font-size:13px">CD</span>${after ? '' : `<span style="display:flex;gap:10px;flex-basis:${title === 'Harbor' ? '100%' : 'auto'}">${filters}</span>`}</div>
<div style="padding:24px 32px"><div style="display:flex;gap:16px">${stat('Open work', '48', '+6 this week')}${stat('In review', '17', '+3 this week')}${stat('Shipped this month', '112', '+21 on last month')}${stat('Waiting on a person', '5', '2 over a day')}<div style="flex:1.4;display:flex;gap:6px;align-items:flex-end;height:118px;padding:14px 18px 0;border-radius:12px;background:#151922;box-sizing:border-box">${bars}</div></div>
<div style="display:flex;gap:10px;align-items:center;margin:26px 0 10px"><b style="font-size:17px;color:#eef0f4">Work in flight</b><span style="color:#8b93a3">18 of 48</span><span style="flex:1"></span>${after ? filters : ''}</div>
<div style="border-radius:12px;background:#151922;overflow:hidden">${ROWS.map(([name, where, who, state, done]) => `<div style="display:flex;gap:16px;align-items:center;padding:14px 20px;border-top:1px solid #1d222d"><span style="width:8px;height:8px;border-radius:50%;background:${colour(state)}"></span><span style="width:260px;color:#eef0f4">${name}</span><span style="width:160px;color:#8b93a3">${where}</span><span style="width:120px;color:${colour(state)}">${state}</span><span style="flex:1;height:6px;border-radius:3px;background:#222733"><span style="display:block;width:${done}%;height:100%;border-radius:3px;background:${colour(state)}"></span></span><span style="width:60px;text-align:right;color:#8b93a3">${done}%</span><span style="width:160px;text-align:right">${who}</span></div>`).join('')}</div></div></body>`;
};
const EMPTY = (drawing: boolean) => `<body style="margin:0;font:15px system-ui;background:#0f1218;color:#d7dae0;height:100vh;display:grid;grid-template-rows:auto 1fr"><div style="display:flex;gap:14px;align-items:center;padding:14px 32px;border-bottom:1px solid #222733"><span style="width:26px;height:26px;border-radius:7px;background:#c084fc"></span><b style="font-size:18px;color:#eef0f4">quill-docs</b><span style="margin-left:18px;color:#8b93a3">Pages</span><span style="color:#eef0f4">Search</span><span style="color:#8b93a3">Themes</span></div><div style="display:grid;place-content:center;justify-items:center;gap:16px">${drawing ? '<svg width="220" height="150" viewBox="0 0 220 150"><rect x="30" y="20" width="160" height="110" rx="12" fill="#151922" stroke="#2a3040" stroke-width="2"/><rect x="48" y="40" width="90" height="10" rx="5" fill="#2a3040"/><rect x="48" y="60" width="124" height="10" rx="5" fill="#222733"/><rect x="48" y="80" width="70" height="10" rx="5" fill="#222733"/><circle cx="160" cy="100" r="22" fill="none" stroke="#c084fc" stroke-width="5"/><path d="M176 116l20 20" stroke="#c084fc" stroke-width="6" stroke-linecap="round"/></svg>' : ''}<b style="font-size:22px;color:#eef0f4">No pages match “webhook retries”</b><span style="color:#8b93a3">Try fewer words, or search every project.</span><span style="padding:9px 18px;border-radius:9px;background:#c084fc;color:#16101f;font-weight:600">Search every project</span></div></body>`;
const MANY = [':::question', 'Which of the twelve header trials goes to fern-api?', '', 'Each trial ran for a day on quill-docs.', '',
  ...Array.from({ length: 12 }, (_, n) => `- [ ] Trial ${n + 1} — the header with ${n + 2} items in its row`), '',
  ...Array.from({ length: 12 }, (_, n) => `Shows: ![Trial ${n + 1} · ${n % 2 ? 'fern-api' : 'Harbor'}](shots/${n % 2 ? 'after-project' : 'before-dashboard'}.png) ${n === 3 ? 'the longest note of them all: the filters, the search field and the account menu all stay on one line down to a window 1,100 px wide, and wrap under the title below that' : 'what Charlie Dunn saw on day ' + (n + 1)}`), ':::'].join('\n');
const ONE = [':::question', 'Keep the long project page as it is?', '', '- [ ] Keep it', '- [ ] Shorten it', '', 'Shows: ![The whole page](shots/tall.png) quill-docs from top to bottom', ':::'].join('\n');
const MULTI = [':::question-multi', 'Which parts of the header ship this week?', '', '- [ ] The search field', '- [ ] The filters over the table', '- [ ] The account menu', '',
  'Shows: ![The header alone](shots/wide.png) Harbor, cut to its top strip', 'Shows: ![After · dashboard](shots/after-dashboard.png) the whole page', ':::'].join('\n');

let url: string;
let thread: string;
let tilesThread: string;
let tiles3Thread: string;
let closedThread: string;
let moreThread: string;
let claude: SimAgent;
let project: string;

test.describe.configure({ mode: shots ? 'default' : 'serial' });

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
  const draw = await browser.newPage({ viewport: { width: 1900, height: 1240 } });
  for (const [name, title, after, tone] of [['before-dashboard', 'Harbor', false, '#e0a23a'], ['after-dashboard', 'Harbor', true, '#e0a23a'], ['before-project', 'fern-api', false, '#6c8cff'], ['after-project', 'fern-api', true, '#6c8cff']] as const) {
    await draw.setContent(screen(title, after, tone));
    await draw.screenshot({ path: join(project, 'shots', `${name}.png`) });
  }
  for (const [name, drawing] of [['empty-a', true], ['empty-b', false]] as const) {
    await draw.setContent(EMPTY(drawing));
    await draw.screenshot({ path: join(project, 'shots', `${name}.png`) });
  }
  await draw.setContent(screen('Harbor', true, '#e0a23a'));
  await draw.screenshot({ path: join(project, 'shots', 'wide.png'), clip: { x: 0, y: 0, width: 1900, height: 240 } });
  await draw.setViewportSize({ width: 1100, height: 3300 });
  await draw.setContent(screen('quill-docs', true, '#c084fc') + screen('quill-docs', true, '#c084fc').replace('<body', '<div').replace('</body>', '</div>') + screen('quill-docs', true, '#c084fc').replace('<body', '<div').replace('</body>', '</div>'));
  await draw.screenshot({ path: join(project, 'shots', 'tall.png') });
  await draw.close();
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  // A hundred messages before the card: what the open is measured over.
  thread = (await claude.send({ project_path: project, subject: 'Harbor header: ready to look at', thread: 'enlarge', body: 'Starting on the header.' })).thread_id as string;
  for (let i = 2; i <= (shots ? 100 : 3); i++) await claude.send({ project_path: project, thread: 'enlarge', body: `Step ${i}: moved a filter, ran the dashboard tests, all passing.` });
  await claude.send({ project_path: project, thread: 'enlarge', body: `The header is built.\n\n${SHOWS}` });
  tilesThread = (await claude.send({ project_path: project, subject: 'quill-docs: the empty state', thread: 'enlarge-tiles', body: TILES })).thread_id as string;
  tiles3Thread = (await claude.send({ project_path: project, subject: 'fern-api: the empty state', thread: 'enlarge-tiles-3', body: TILES3 })).thread_id as string;
  closedThread = (await claude.send({ project_path: project, subject: 'Harbor header: one more look', thread: 'enlarge-closed', body: SHOWS })).thread_id as string;
  moreThread = (await claude.send({ project_path: project, subject: 'Header trials', thread: 'enlarge-more', body: ONE })).thread_id as string;
  await claude.send({ project_path: project, thread: 'enlarge-more', body: MULTI });
  await claude.send({ project_path: project, thread: 'enlarge-more', body: MANY });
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
    await expect(enlarge(page)).toHaveAccessibleName('Enlarge');
    await card(page).scrollIntoViewIfNeeded();
    await shot(page, 'p1-card');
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
    // One surface: no box round the card, the stage and the column as tall as the dialog, the same margin on every side.
    const laid = await box.evaluate((d) => {
      const at = (el: Element | null) => el!.getBoundingClientRect();
      const [p, stage, names, foot, x, head] = [at(d), at(d.querySelector('.ib-qx-stage')), at(d.querySelector('.ib-qx-list')), at(d.querySelector('fieldset > div.border-t')), at(d.querySelector('[data-question-enlarged-close]')), at(d.querySelector('[data-question-heading]'))];
      const style = getComputedStyle(d.querySelector('fieldset')!);
      const tag = d.querySelector('[data-question-heading] > :last-child')!.getBoundingClientRect();
      return { border: style.borderTopWidth, shadow: style.boxShadow, left: stage.left - p.left, top: stage.top - p.top, under: p.bottom - names.bottom, foot: Math.round(p.bottom - foot.bottom), xRight: p.right - x.right, xInHead: x.top >= head.top && x.bottom <= head.bottom, xOnTop: !!document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2)?.closest('[data-question-enlarged-close]'), tagClear: x.left - tag.right,
        kids: [...d.querySelector('fieldset')!.children].map((c) => `${[...c.attributes].filter((a) => a.name.startsWith('data-question')).map((a) => a.name.slice(14)).join(',') || c.className.toString().slice(0, 30)} ${Math.round(c.getBoundingClientRect().top - p.top)}-${Math.round(c.getBoundingClientRect().bottom - p.top)}`) };
    });
    console.log('MEASURE layout', JSON.stringify(laid));
    expect(laid).toMatchObject({ border: '0px', shadow: 'none', left: 24, top: 24, under: 24, foot: 0, xInHead: true, xOnTop: true });
    expect(laid.tagClear).toBeGreaterThanOrEqual(8);
    await expect(box.locator('[data-question-accept]')).toBeVisible();
    await shot(page, 'p2-dialog-open');
    // The arrow keys step the pictures, as in the picture viewer; a choice keeps them for itself.
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => stageAlt(page)).toEqual(['After · dashboard']);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => stageAlt(page)).toEqual(['Before · dashboard']);

    const caption = box.locator('[data-question-seen-pick]', { hasText: 'After · dashboard' });
    await caption.click();
    await expect.poll(() => stageAlt(page)).toEqual(['After · dashboard']);
    expect(await box.locator('.ib-qx-stage [data-question-seen-frame]').boundingBox()).toEqual(large);
    await shot(page, 'p3-dialog-stepped');

    await box.locator('label[data-question-option]', { hasText: 'Keep today' }).click();
    await box.getByRole('button', { name: 'Add note' }).click();
    await box.locator('textarea').last().fill('Bob Tully wants the filters back on quill-docs.');
    await shot(page, 'p4-dialog-picked');
    // Tab stays inside.
    for (let i = 0; i < 30; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-question-enlarged]'))).toBe(true);
    await box.locator('[data-question-enlarged-close]').click();
    await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
    await expect(enlarge(page)).toBeFocused();
    const picked = card(page).locator('label[data-question-option]', { hasText: 'Keep today' }).locator('input');
    await expect(picked).toBeChecked();
    await expect(card(page).locator('textarea').last()).toHaveValue('Bob Tully wants the filters back on quill-docs.');
    await shot(page, 'p5-back-on-card');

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
    await expect(dialog(page).locator('.ib-qx-list [data-question-seen-pick]').nth(3)).toBeVisible();
    if (shots) await page.screenshot({ path: join(shots, 'p12-window-800.png') });
  } finally {
    await page.context().close();
    await other.context().close();
  }
});

test('a phone: a sheet over the whole screen, the picture on top of the choices', async ({ browser }) => {
  const page = await open(browser, 390, 844, thread, { hasTouch: true, isMobile: true });
  try {
    await enlarge(page).scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: join(shots, 'p8-phone-card.png') });
    await enlarge(page).tap();
    const box = dialog(page);
    await expect(box).toBeVisible();
    await page.waitForTimeout(500);
    const m = await box.evaluate((d) => ({ w: d.getBoundingClientRect().width, bottom: d.getBoundingClientRect().bottom, stage: d.querySelector('.ib-qx-stage')!.getBoundingClientRect().bottom, option: d.querySelector('[data-question-option]')!.getBoundingClientRect().top, over: document.documentElement.scrollWidth > innerWidth }));
    expect(m.w).toBe(390);
    expect(m.bottom).toBe(844);
    expect(m.option).toBeGreaterThan(m.stage);
    expect(m.over).toBe(false);
    // Close is in the sheet's head, over no part of the picture.
    expect(await box.evaluate((d) => d.querySelector('[data-question-enlarged-close]')!.getBoundingClientRect().bottom <= d.querySelector('.ib-qx-stage')!.getBoundingClientRect().top)).toBe(true);
    if (shots) await page.screenshot({ path: join(shots, 'p8-phone-sheet.png') });
    // At the end of the scroll the last choice and "Other…" are whole, over the foot; the foot is short.
    const end = async () => {
      await box.locator('.ib-qx-side').evaluate((side) => side.scrollTo(0, side.scrollHeight));
      await page.waitForTimeout(150);
      return box.evaluate((d) => {
        const foot = d.querySelector('fieldset > div.border-t')!.getBoundingClientRect();
        const rows = [...d.querySelectorAll('[data-question-option], [data-question-other-row], [role="radiogroup"] > *')].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0);
        return { clear: rows.length > 0 && rows.every((r) => r.bottom <= foot.top + 1), last: Math.round(foot.top - Math.max(...rows.map((r) => r.bottom))), foot: Math.round(foot.height), bottom: Math.round(d.getBoundingClientRect().bottom - foot.bottom) };
      });
    };
    const at390 = await end();
    console.log('MEASURE phone end 390', JSON.stringify(at390));
    expect(at390.clear).toBe(true);
    expect(at390.bottom).toBe(0);
    expect(at390.foot).toBeLessThanOrEqual(84);
    if (shots) await page.screenshot({ path: join(shots, 'p8b-phone-sheet-end.png') });
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const at320 = await end();
    console.log('MEASURE phone end 320', JSON.stringify(at320));
    expect(at320.clear).toBe(true);
    if (shots) await page.screenshot({ path: join(shots, 'x-phone-320-end.png') });
    await box.locator('.ib-qx-side').evaluate((side) => side.scrollTo(0, 0));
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
    // The tiles fill the dialog: no empty band over the foot, each picture whole in its tile.
    const fill = (from: Page) => dialog(from).evaluate((d) => {
      const foot = d.querySelector('fieldset > div.border-t')!.getBoundingClientRect();
      const tiles = [...d.querySelectorAll('[data-question-tile]')].map((el) => el.getBoundingClientRect());
      const side = d.querySelector('.ib-qx-side')!;
      return { band: Math.round(foot.top - Math.max(...tiles.map((r) => r.bottom))), rows: new Set(tiles.map((r) => Math.round(r.top))).size, scrolls: side.scrollHeight > side.clientHeight + 1, whole: [...d.querySelectorAll<HTMLImageElement>('[data-question-tile-picture] img')].every((img) => { const r = img.getBoundingClientRect(); const b = img.parentElement!.getBoundingClientRect(); return getComputedStyle(img).objectFit === 'contain' && r.width > 0 && r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; }) };
    });
    const two = await fill(page);
    console.log('MEASURE tiles 2', JSON.stringify(two));
    expect(two.band).toBeLessThan(90);
    expect(two).toMatchObject({ rows: 1, scrolls: false, whole: true });
    await shot(page, 'p9-picture-choices-dialog');
    await page.keyboard.press('Escape');
    await expect(card(page).locator('[data-question-tile]', { hasText: 'Plain' }).locator('input')).toBeChecked();
    const three = await open(browser, 1900, 1100, tiles3Thread);
    try {
      await enlarge(three).click();
      await expect(dialog(three).locator('[data-question-tile-picture] img').first()).toBeVisible();
      await three.waitForTimeout(500);
      const m = await fill(three);
      console.log('MEASURE tiles 3', JSON.stringify(m));
      expect(m.band).toBeLessThan(90);
      expect(m).toMatchObject({ rows: 1, scrolls: false, whole: true });
      await shot(three, 'p9b-three-choices');
    } finally {
      await three.context().close();
    }
  } finally {
    await page.context().close();
  }
});

test('one picture, twelve pictures and twelve choices, a tall and a wide picture, a pick-many question, the light theme', async ({ browser }) => {
  const page = await open(browser, 1900, 1100, moreThread);
  const cards = page.locator('section.ib-pane fieldset.question-block');
  const openAt = async (n: number) => {
    await cards.nth(n).locator('[data-question-enlarge]').scrollIntoViewIfNeeded();
    await cards.nth(n).locator('[data-question-enlarge]').click();
    await expect(page.locator('[data-question-enlarged][data-shown] .ib-qx-stage img')).not.toHaveCount(0);
    await page.waitForTimeout(600);
  };
  /** The picture on the stage, whole: inside the stage, and the shape it was drawn in. */
  const whole = () => dialog(page).evaluate((d) => {
    const stage = d.querySelector('.ib-qx-stage')!.getBoundingClientRect();
    const frame = d.querySelector('.ib-qx-stage [data-question-seen-frame]')!.getBoundingClientRect();
    return { inside: frame.left >= stage.left && frame.right <= stage.right && frame.top >= stage.top && frame.bottom <= stage.bottom, fit: [...d.querySelectorAll<HTMLImageElement>('.ib-qx-stage img')].every((img) => getComputedStyle(img).objectFit === 'contain'), over: document.documentElement.scrollWidth > innerWidth };
  });
  try {
    await expect(cards).toHaveCount(3);
    // One picture, a tall one: its caption under the stage, no list.
    await openAt(0);
    expect(await whole()).toEqual({ inside: true, fit: true, over: false });
    await expect(dialog(page).locator('[data-question-seen-pick]')).toHaveCount(0);
    await expect(dialog(page).locator('.ib-qx-list')).toContainText('The whole page');
    await shot(page, 'x-one-tall');
    await page.keyboard.press('Escape');
    // Pick many, a wide picture: both picks are the card's.
    await openAt(1);
    expect(await whole()).toEqual({ inside: true, fit: true, over: false });
    await dialog(page).locator('label[data-question-option]', { hasText: 'The search field' }).click();
    await dialog(page).locator('label[data-question-option]', { hasText: 'The account menu' }).click();
    // The line over the question keeps the panel's top margin.
    expect(await dialog(page).evaluate((d) => Math.round(d.querySelector('fieldset.question-block')!.firstElementChild!.firstElementChild!.getBoundingClientRect().top - d.getBoundingClientRect().top))).toBeGreaterThanOrEqual(20);
    await shot(page, 'x-multi-wide');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
    await expect(cards.nth(1).locator('input:checked')).toHaveCount(2);
    // Twelve pictures and twelve choices: the names scroll in their row, the choices scroll in the column, the foot stays put.
    await openAt(2);
    const names = dialog(page).locator('[data-question-seen-list]');
    expect(await names.evaluate((l) => l.scrollWidth > l.clientWidth && l.getBoundingClientRect().height < 80)).toBe(true);
    // A fade only on a side with more to scroll to: none at the start's left, none at the end's right.
    const fades = () => names.evaluate((l) => [getComputedStyle(l).getPropertyValue('--qx-more-l').trim(), getComputedStyle(l).getPropertyValue('--qx-more-r').trim(), Math.round(l.querySelector('li')!.getBoundingClientRect().left - l.getBoundingClientRect().left)]);
    expect(await fades()).toEqual(['0px', '32px', 0]);
    await shot(page, 'x-twelve-start');
    for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => stageAlt(page)).toEqual(['Trial 12 · fern-api']);
    await page.waitForTimeout(400);
    expect(await names.evaluate((l) => { const last = l.querySelector('li:last-child')!.getBoundingClientRect(); const box = l.getBoundingClientRect(); return last.left >= box.left && last.right <= box.right; })).toBe(true);
    const column = () => dialog(page).evaluate((d) => {
      const side = d.querySelector('.ib-qx-side')!;
      return { scrolls: side.scrollHeight > side.clientHeight, foot: Math.round(d.getBoundingClientRect().bottom - d.querySelector('fieldset > div.border-t')!.getBoundingClientRect().bottom), head: Math.round(d.querySelector('[data-question-heading]')!.getBoundingClientRect().top - d.getBoundingClientRect().top) };
    });
    await page.setViewportSize({ width: 1900, height: 700 });
    await page.waitForTimeout(300);
    expect(await column()).toEqual({ scrolls: true, foot: 0, head: 0 });
    await dialog(page).locator('.ib-qx-side').evaluate((side) => side.scrollTo(0, side.scrollHeight));
    expect(await column()).toEqual({ scrolls: true, foot: 0, head: 0 });
    await shot(page, 'x-twelve-short-window');
    await page.setViewportSize({ width: 1900, height: 1100 });
    expect((await fades()).slice(0, 2)).toEqual(['32px', '0px']);
    await shot(page, 'x-twelve');
  } finally {
    await page.context().close();
  }
  const light = await open(browser, 1900, 1100, thread, { colorScheme: 'light' });
  try {
    // The saved theme here is dark: the light one is put on as the theme switch puts it on.
    await light.evaluate(() => document.documentElement.classList.add('light'));
    await enlarge(light).click();
    await expect(light.locator('[data-question-enlarged][data-shown] .ib-qx-stage img')).not.toHaveCount(0);
    await light.waitForTimeout(600);
    await shot(light, 'p10-light-dialog');
  } finally {
    await light.context().close();
  }
});

test('a question answered and sent from another window while the dialog is open: the dialog shows it closed, nothing to press', async ({ browser }) => {
  const page = await open(browser, 1900, 1100, closedThread);
  const other = await open(browser, 1440, 900, closedThread);
  try {
    await enlarge(page).click();
    await expect(dialog(page)).toBeVisible();
    await card(other).locator('label[data-question-option]', { hasText: 'Ship it — the header' }).click();
    const send = other.getByRole('button', { name: /^Send/ }).last();
    if (!(await send.isVisible().catch(() => false))) console.log('MEASURE closed buttons', JSON.stringify(await other.locator('section.ib-pane button').evaluateAll((all) => all.map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().slice(0, 30)).filter(Boolean).slice(-30))));
    await send.click();
    await expect.poll(() => dialog(page).locator('input[data-question-control]').evaluateAll((all) => all.length > 0 && all.every((input) => (input as HTMLInputElement).disabled)), { timeout: 20_000 }).toBe(true);
    await expect(dialog(page).locator('[data-question-accept]')).toHaveCount(0);
    expect(await dialog(page).locator('fieldset').evaluate((f) => [getComputedStyle(f).borderTopWidth, getComputedStyle(f).boxShadow])).toEqual(['0px', 'none']);
    console.log('MEASURE closed', JSON.stringify(await dialog(page).locator('.ib-qx-side').evaluate((side) => [...side.querySelectorAll('button:not(:disabled), textarea:not(:disabled), input:not(:disabled)')].map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? b.tagName).trim().slice(0, 24)))));
    await shot(page, 'p11-closed-card-dialog');
  } finally {
    await page.context().close();
    await other.context().close();
  }
});

test('a question replaced while it is enlarged: Close puts focus on the new card; withdrawn, on the old one', async ({ browser }) => {
  const ask = (prompt: string) => [':::question', prompt, '', '- [ ] Monday', '- [ ] Friday', ':::'].join('\n');
  const sent = await claude.send({ project_path: project, subject: 'Harbor 2.4: the day', thread: 'enlarge-replaced', body: ask('Which day does Harbor 2.4 go out?') });
  const page = await open(browser, 1900, 1100, sent.thread_id as string);
  try {
    await enlarge(page).click();
    await expect(dialog(page)).toBeVisible();
    const next = await claude.send({ project_path: project, thread: 'enlarge-replaced', body: ask('Which day does Harbor 2.4 go out, now the crane is booked?'), supersedes: [sent.message_id as string] });
    await expect(dialog(page)).toContainText('Replaced', { timeout: 20_000 });
    await expect(card(page)).toContainText('now the crane is booked');
    await dialog(page).locator('[data-question-enlarged-close]').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(enlarge(page)).toBeFocused();
    await enlarge(page).click();
    await expect(dialog(page)).toBeVisible();
    await claude.send({ project_path: project, thread: 'enlarge-replaced', body: 'The crane firm picked the day.', supersedes: [next.message_id as string] });
    await expect(dialog(page)).toContainText('No longer applies', { timeout: 20_000 });
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('section.ib-pane fieldset[data-question-state="superseded"]').last()).toBeFocused();
  } finally {
    await page.context().close();
  }
});

test('a question inside an attached file enlarges: a pick there is the file card\'s, and focus comes back', async ({ browser }) => {
  writeFileSync(join(project, 'rollout.md'), ['---', 'questions: ask', '---', '# Rollout', '', 'Harbor goes first, then fern-api.', '', ':::question', 'Who watches the first hour?', '', '- [ ] Bob Tully', '- [ ] Charlie Dunn', '', 'Recommended: Bob Tully', ':::', '', ':::question', 'Keep the old header for a week?', '', '- [ ] Keep it', '- [ ] Drop it', ':::', ''].join('\n'));
  const sent = await claude.send({ project_path: project, subject: 'The rollout plan', thread: 'enlarge-file', body: 'The plan is in [rollout.md](rollout.md).', attachments: ['rollout.md'] });
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark', deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${sent.thread_id}`);
    await page.locator('section.ib-pane').getByText('rollout.md').first().click();
    const inFile = page.locator('.ib-docscroll fieldset.question-block', { hasText: 'Who watches the first hour?' });
    await expect(inFile).toBeVisible({ timeout: 30_000 });
    await shot(page, 'p13-file-card');
    await inFile.locator('[data-question-enlarge]').click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator('fieldset')).toHaveCount(1);
    await expect(dialog(page).locator('[data-question-enlarge]')).toHaveCount(0);
    await expect(dialog(page)).not.toContainText('Harbor goes first');
    await dialog(page).locator('label[data-question-option]', { hasText: 'Charlie Dunn' }).click();
    await expect(dialog(page).locator('[data-question-mark="picked"]')).toHaveCount(1);
    await shot(page, 'p14-file-dialog');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(inFile.locator('[data-question-control]').nth(1)).toBeChecked();
    await expect(inFile.locator('[data-question-enlarge]')).toBeFocused();
  } finally {
    await context.close();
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
  await sheet.screenshot({ path: join(shots, 'p6-motion-sheet.png') });
  await sheet.close();
});
