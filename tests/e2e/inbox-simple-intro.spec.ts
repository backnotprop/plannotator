/**
 * Simple list's one-time dialog (components/SimpleIntro.tsx, simpleIntro.ts), in Chromium and WebKit, against a
 * compiled binary with a release version (0.30.0): the shared e2e binary is 0.0.0-dev, which never decides a one-time
 * dialog, so the spec compiles its own (as inbox-board-reveal.spec.ts does). Each case is its own Inbox in a temp data
 * dir, seeded by inbox-simple-intro-seed.ts; config.json's `inboxListStart` is the start the server stamps once.
 *
 *  - A new Inbox: Simple list, "You're on Simple list" once; Not now keeps Simple list; no second dialog that sitting,
 *    none after a reload or in a second browser of the same Inbox.
 *  - Already here: Smart groups stays; "Try Simple list?" once; Use Simple list holds after a reload; the dialog's
 *    filters carry the funnel's names and icons.
 *  - 130 threads on Smart groups: "A lot of threads?", the same choice; pointing at Not seen shows only unseen rows in
 *    Simple list's picture and turns nothing on; Use Simple list is Simple list with no filter, after a reload too.
 *  - A 390 px phone: the dialog as a sheet; a tap on a filter shows it; the main button keeps Simple list.
 *  - Two linked computers: each Inbox's own start; the linked one's threads drawn in it.
 *
 * The page's minute is on the page's own clock (Playwright's, installed before the page loads, fast-forwarded). With
 * PLANNOTATOR_SIMPLE_INTRO_SHOTS set to a folder, Chromium also takes the pictures and a recording of the deep dialog
 * there. Build the apps first (bun run --cwd apps/review build && bun run build:hook).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const VERSION = '0.30.0';
const DAY = 24 * 3600_000;
const past = '2026-10-01T10:00:00.000Z';
const SHOTS = process.env.PLANNOTATOR_SIMPLE_INTRO_SHOTS ?? '';
const FIRST = '[data-dialog="simple-intro"]';
const DEEP = '[data-dialog="deep-inbox"]';

let scratch = '';
let binary = '';
const templates: Record<string, { dir: string; ids: Record<string, string> }> = {};

function compileReleaseBinary(): string {
  const out = join(scratch, 'bin', 'plannotator');
  const built = spawnSync(
    'bun',
    ['build', 'apps/hook/server/index.ts', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--no-compile-autoload-tsconfig', '--no-compile-autoload-package-json', '--define', `__CLI_VERSION__="${VERSION}"`, '--outfile', out],
    { cwd: repo, encoding: 'utf8', timeout: 180_000 },
  );
  expect(built.status, built.stderr).toBe(0);
  return out;
}

function template(mode: 'new' | 'deep' | 'huge') {
  if (templates[mode]) return templates[mode]!;
  const dir = join(scratch, `tpl-${mode}`);
  mkdirSync(join(dir, 'data'), { recursive: true });
  const seeded = spawnSync('bun', [join(repo, 'tests/e2e/inbox-simple-intro-seed.ts'), join(dir, 'data'), join(dir, 'src'), mode], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: dir, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(dir, 'data') } });
  expect(seeded.status, seeded.stderr + seeded.stdout).toBe(0);
  templates[mode] = { dir, ids: JSON.parse(seeded.stdout.trim().split('\n').at(-1)!) };
  return templates[mode]!;
}

/** Every other one-time dialog behind the person. */
const SETTLED = ['star', 'agent_rules', 'thread_pane', 'personal_agents', 'priority', 'board', 'routines', 'bro', 'grill_me_tip'];
let worlds = 0;
function envOf(root: string, name = 'Studio') {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  for (const d of ['claude', 'codex', 'xdg-config', 'xdg-data']) mkdirSync(join(root, d), { recursive: true });
  return {
    PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_SPACES_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), NO_ANON_PING: '1',
    PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_MACHINE_NAME: name,
    CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), XDG_CONFIG_HOME: join(root, 'xdg-config'), XDG_DATA_HOME: join(root, 'xdg-data'),
  };
}
/** The owner's look (their picture rules): dark, the plannotator palette, text 14, smaller thread names, the glass icon. */
function config(reveals: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    ...E2E_LAUNCH_OFF,
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' },
    inboxTextSize: 14,
    inboxRows: ['smallNames'],
    inboxRowsRev: 1,
    inboxRowsDefaults: 2,
    favicon: 'glass',
    inboxTour: { version: 2, seen_at: past, skipped_at: past },
    inboxNotifications: { dismissed: true },
    inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
    inboxSound: { dialogShownFor: VERSION },
    inboxListIntro: { shownAt: past, version: 2 },
    inboxVoiceIntro: { shownAt: past },
    inboxTool: { openclaw: true },
    inboxSnoozeIntro: { shownAt: past },
    inboxPriorityIntro: { usedAt: past },
    inboxReveals: { ...E2E_LAUNCH_OFF.inboxReveals, simple_intro: undefined, smart_suggest: undefined, deep_inbox: undefined, ...Object.fromEntries(SETTLED.map((id) => [id, { shownAt: past }])), ...reveals },
    ...extra,
  };
}
const yesterday = () => new Date(Date.now() - DAY - 3600_000).toISOString();
/** The deep Inbox: the plain suggestion seen yesterday, so the deep one is what is left. */
const DEEP_REVEALS = () => ({ smart_suggest: { shownAt: yesterday() }, lastShownAt: yesterday(), dayShownAt: yesterday() });

async function world(mode: 'new' | 'deep' | 'huge', start: 'list' | 'grouped', reveals: Record<string, unknown> = {}) {
  const tpl = template(mode);
  const root = join(scratch, `w${++worlds}`);
  cpSync(tpl.dir, root, { recursive: true });
  const env = envOf(root);
  writeFileSync(join(root, 'data', 'update-state.json'), JSON.stringify({ inboxVersion: VERSION }));
  writeFileSync(join(root, 'data', 'config.json'), JSON.stringify(config(reveals, { inboxListStart: start })));
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(join(root, 'data'));
  return { url: started.stdout.trim(), ids: tpl.ids, root };
}

type Opts = { phone?: boolean; view?: string; video?: string; realClock?: boolean };
async function open(browser: Browser, url: string, o: Opts = {}) {
  const viewport = o.phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: o.phone ? 2 : 1,
    colorScheme: 'dark',
    ...(o.phone ? { isMobile: true, hasTouch: true } : {}),
    ...(o.video ? { recordVideo: { dir: o.video, size: viewport } } : {}),
  });
  // The e2e fixture picks Smart groups for a browser with no view cookie: "none" is a browser that picked nothing.
  const cookies = [{ name: 'plannotator-inbox-sidebar-open', value: 'false' }, { name: 'plannotator-inbox-list-view', value: o.view ?? 'none' }];
  await ctx.addCookies(cookies.map((c) => ({ ...c, url: new URL(url).origin })));
  if (!o.realClock) await ctx.clock.install();
  const page = await ctx.newPage();
  await page.goto(url);
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
  if (!o.realClock) await page.clock.fastForward(5_000);
  return page;
}

/** Past the page's minute, read a thread and come back to the list: the dialog's moment. */
async function moment(page: Page, dialog: string, phone = false) {
  await page.clock.fastForward(65_000);
  await page.locator('.ib-lbody [data-thread-id]').nth(3).click();
  await expect(page.locator('section.ib-pane')).toBeVisible();
  await page.waitForTimeout(4_000);
  await page.locator(phone ? '[data-phone-back]' : 'button[aria-label="Close the thread"]').first().click();
  for (let i = 0; i < 30 && (await page.locator(dialog).count()) === 0; i++) {
    await page.waitForTimeout(500);
    await page.clock.fastForward(2_000);
  }
  await expect(page.locator(dialog)).toBeVisible({ timeout: 5_000 });
}

/** Another moment: a thread read and left, a minute on. Nothing opens. */
async function noSecond(page: Page) {
  await page.clock.fastForward(120_000);
  await page.locator('.ib-lbody [data-thread-id]').nth(2).click();
  await page.waitForTimeout(3_000);
  await page.locator('button[aria-label="Close the thread"]').first().click();
  await page.waitForTimeout(3_000);
  await expect(page.locator(`dialog[open], ${FIRST}, ${DEEP}`)).toHaveCount(0);
}

const flat = (page: Page) => page.locator('.ib-lbody [data-flat-list]');
const bands = (page: Page) => page.locator('.ib-lbody .ib-group[data-section-id]:not([data-section-id="list"]):not([data-section-id="snoozed"])');
const previewRowsOf = (page: Page, dialog: string) => page.locator(`${dialog} [data-simple-intro-view="list"] [data-thread-id]`);
/** Simple list's filter line starts under the words above it: its first icon's left edge against the line's text. */
async function filtersAligned(page: Page, dialog: string) {
  const text = await page.locator(`${dialog} [data-simple-intro-view="list"] .ib-sx-oline`).evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  const icon = (await page.locator(`${dialog} [data-simple-intro-filter] > :first-child`).first().boundingBox())!;
  expect(Math.abs(icon.x - text)).toBeLessThanOrEqual(1);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(join(repo, 'apps/hook/dist/inbox.html')), 'build the apps first (bun run --cwd apps/review build && bun run build:hook)').toBe(true);
  scratch = inboxScratch('plannotator-inbox-simple-intro-');
  binary = compileReleaseBinary();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('a new Inbox: Simple list and its dialog once; Not now keeps it; no dialog after a reload or in a second browser', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await world('new', 'list');
  const page = await open(browser, w.url);
  await expect(flat(page)).toBeVisible();
  await moment(page, FIRST);
  await expect(page.locator(`${FIRST} h2`)).toHaveText('You’re on Simple list');
  await expect(page.locator(`${FIRST} [data-simple-intro="main"]`)).toHaveText('Keep Simple list');
  await page.locator(`${FIRST} [data-simple-intro="quiet"]`).click();
  await expect(page.locator(FIRST)).toHaveCount(0);
  await expect(flat(page)).toBeVisible();
  await noSecond(page);
  await page.reload();
  await expect(flat(page)).toBeVisible({ timeout: 30_000 });
  await page.context().close();
  const other = await open(browser, w.url);
  await expect(flat(other)).toBeVisible();
  await other.clock.fastForward(65_000);
  await other.waitForTimeout(3_000);
  await expect(other.locator(`${FIRST}, ${DEEP}`)).toHaveCount(0);
  await other.context().close();
});

test('already here: Smart groups stays; "Try Simple list?" once; its filters are the funnel\'s; Use Simple list holds after a reload', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await world('new', 'grouped');
  const page = await open(browser, w.url);
  await expect(bands(page).first()).toBeVisible();
  await expect(flat(page)).toHaveCount(0);
  await moment(page, FIRST);
  await expect(page.locator(`${FIRST} h2`)).toHaveText('Try Simple list?');
  await expect(page.locator(`${FIRST} [data-simple-intro-view="list"]`)).toHaveAttribute('aria-checked', 'true');
  const dialogFilters = await page.locator(`${FIRST} [data-simple-intro-filter]`).evaluateAll((els) => els.map((el) => [el.getAttribute('data-simple-intro-filter'), el.querySelector('span')!.textContent, el.querySelector('svg')!.innerHTML]));
  await page.locator(`${FIRST} [data-simple-intro="main"]`).click();
  await expect(page.locator(FIRST)).toHaveCount(0);
  await expect(flat(page)).toBeVisible();
  // The funnel's hover list: the same names and icons, in the same order.
  await page.locator('button[aria-label="Filter"]').first().hover();
  await expect(page.locator('[data-view-peek]')).toBeVisible();
  const funnel = await page.locator('[data-view-peek] [data-view-peek-to]:not([data-view-peek-to="all"])').evaluateAll((els) => els.map((el) => [el.getAttribute('data-view-peek-to'), el.querySelector('.ib-pmi-l')!.textContent, el.querySelector('svg')!.innerHTML]));
  expect(dialogFilters).toEqual(funnel);
  await page.mouse.move(900, 600);
  await noSecond(page);
  await page.reload();
  await expect(flat(page)).toBeVisible({ timeout: 30_000 });
  await page.context().close();
});

test('130 threads on Smart groups: "A lot of threads?", the same choice; Not seen shown in the picture only; Use Simple list holds', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await world('deep', 'grouped', DEEP_REVEALS());
  const page = await open(browser, w.url);
  await moment(page, DEEP);
  await expect(page.locator(`${DEEP} h2`)).toHaveText('A lot of threads?');
  await expect(page.locator(`${DEEP} [data-simple-intro-view]`)).toHaveCount(2);
  await filtersAligned(page, DEEP);
  const notSeen = page.locator(`${DEEP} [data-simple-intro-filter="notSeen"]`);
  const unseen = Number(await notSeen.locator('.ib-sx-n').textContent());
  expect(unseen).toBeGreaterThan(0);
  expect(unseen).toBeLessThan(130);
  await notSeen.hover();
  await expect(page.locator(`${DEEP} [data-preview="notSeen"]`)).toBeVisible();
  await expect(previewRowsOf(page, DEEP).first()).toBeVisible();
  expect(await previewRowsOf(page, DEEP).count()).toBeLessThanOrEqual(Math.min(unseen, 12));
  // Pointing away: the whole list again, and the tour at rest does not take it back.
  await page.mouse.move(900, 40);
  await expect(page.locator(`${DEEP} [data-preview="all"]`)).toBeVisible();
  await page.waitForTimeout(2_500);
  await expect(page.locator(`${DEEP} [data-preview="all"]`)).toBeVisible();
  await page.locator(`${DEEP} [data-simple-intro="main"]`).click();
  await expect(page.locator(DEEP)).toHaveCount(0);
  await expect(flat(page)).toBeVisible();
  // Simple list alone: no filter turned on, every open thread there.
  await expect(page.locator('[data-view-switch]')).toHaveCount(0);
  await expect.poll(() => page.locator('.ib-lbody [data-flat-list] [data-thread-id]').count()).toBeGreaterThan(unseen);
  await page.reload();
  await expect(flat(page)).toBeVisible({ timeout: 30_000 });
  await page.context().close();
});

test('a phone: the dialog as a sheet; a tap on a filter shows it; Keep Simple list keeps it', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await world('new', 'list');
  const page = await open(browser, w.url, { phone: true });
  await moment(page, FIRST, true);
  const box = (await page.locator(FIRST).boundingBox())!;
  expect(box.width).toBeGreaterThan(360);
  await filtersAligned(page, FIRST);
  await page.locator(`${FIRST} [data-simple-intro-filter="notSeen"]`).tap();
  await expect(page.locator(`${FIRST} [data-preview="notSeen"]`)).toBeVisible();
  await page.locator(`${FIRST} [data-simple-intro="main"]`).tap();
  await expect(page.locator(FIRST)).toHaveCount(0);
  await expect(flat(page)).toBeVisible();
  await page.context().close();
});

test("linked computers: each Inbox's own start; the linked one's threads drawn in it", async ({ browser }) => {
  test.setTimeout(300_000);
  // Studio: in use (seeded threads, stamped by the server itself). MacBook: a fresh install, linked to Studio.
  const tpl = template('new');
  const studioRoot = join(scratch, 'studio');
  cpSync(tpl.dir, studioRoot, { recursive: true });
  const studio = envOf(studioRoot, 'Studio');
  writeFileSync(join(studioRoot, 'data', 'config.json'), JSON.stringify(config({ simple_intro: { shownAt: past }, smart_suggest: { shownAt: past }, deep_inbox: { shownAt: past } })));
  const macRoot = join(scratch, 'macbook');
  mkdirSync(join(macRoot, 'data'), { recursive: true });
  const mac = envOf(macRoot, 'MacBook');
  const cli = (env: Record<string, string>, ...args: string[]) => spawnSync(binary, ['inbox', ...args], { env, encoding: 'utf8', timeout: 60_000 });
  const s = cli(studio, '--background');
  rememberInboxOf(join(studioRoot, 'data'));
  const m = cli(mac, '--background');
  rememberInboxOf(join(macRoot, 'data'));
  expect(s.status, s.stderr).toBe(0);
  expect(m.status, m.stderr).toBe(0);
  const base = (root: string) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(root, 'data', 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const offered = cli(studio, 'link', '--offer');
  expect(offered.status, offered.stderr).toBe(0);
  const linked = cli(mac, 'link', offered.stdout.trim(), '--address', base(studioRoot), '--back', base(macRoot));
  expect(linked.status, linked.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(studioRoot, 'data', 'config.json'), 'utf8')).inboxListStart).toBe('grouped');
  expect(JSON.parse(readFileSync(join(macRoot, 'data', 'config.json'), 'utf8')).inboxListStart).toBe('list');
  const studioPage = await open(browser, s.stdout.trim());
  await expect(bands(studioPage).first()).toBeVisible();
  await studioPage.context().close();
  const macPage = await open(browser, m.stdout.trim());
  await expect(flat(macPage)).toBeVisible();
  await expect(macPage.locator('.ib-lbody [data-thread-id]').first()).toBeVisible();
  await macPage.context().close();
});

/** A picture for the owner: the pointer out of the way, the dev build's "Inbox updated" line hidden (not this feature). */
async function shot(page: Page, name: string, settle = 2_500) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-stale-page]')) el.style.display = 'none';
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(settle);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test('pictures and the film (PLANNOTATOR_SIMPLE_INTRO_SHOTS)', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium' || !SHOTS, 'pictures only on request, in Chromium');
  test.setTimeout(900_000);
  mkdirSync(SHOTS, { recursive: true });
  // The tour at rest takes about 8 s; the pictures at rest come after it.
  const REST = 9_000;
  for (const phone of [false, true]) {
    const tag = phone ? '-phone' : '';
    let page = await open(browser, (await world('new', 'list')).url, { phone });
    await moment(page, FIRST, phone);
    await page.mouse.move(1300, 40);
    await shot(page, `60-first${tag}`, REST);
    await page.context().close();
    page = await open(browser, (await world('new', 'grouped')).url, { phone });
    await moment(page, FIRST, phone);
    await page.mouse.move(1300, 40);
    await shot(page, `61-smart-groups${tag}`, REST);
    await page.context().close();
    page = await open(browser, (await world('deep', 'grouped', DEEP_REVEALS())).url, { phone });
    await moment(page, DEEP, phone);
    await page.mouse.move(1300, 40);
    await shot(page, `62-deep${tag}`, REST);
    if (!phone) {
      await page.locator(`${DEEP} [data-simple-intro-filter="notSeen"]`).hover();
      await shot(page, '63-deep-not-seen', 1_200);
      await page.mouse.move(1300, 40);
      await page.locator(`${DEEP} [data-simple-intro="main"]`).click();
      await expect(flat(page)).toBeVisible();
      await page.mouse.move(1300, 40);
      await shot(page, '64-after-use-simple-list');
    }
    await page.context().close();
  }
  // The film: the deep dialog at rest (its tour once), the pointer on the three filters, the main button pressed.
  const videoDir = join(SHOTS, 'film');
  const page = await open(browser, (await world('deep', 'grouped', DEEP_REVEALS())).url, { video: videoDir });
  const started = Date.now();
  await moment(page, DEEP);
  const shownAt = (Date.now() - started) / 1000;
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-stale-page]')) el.style.display = 'none';
  });
  await page.mouse.move(1300, 40);
  await page.waitForTimeout(8_200);
  for (const key of ['recent', 'notSeen', 'sent']) {
    const box = (await page.locator(`${DEEP} [data-simple-intro-filter="${key}"]`).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await page.waitForTimeout(1_100);
  }
  const main = (await page.locator(`${DEEP} [data-simple-intro="main"]`).boundingBox())!;
  await page.mouse.move(main.x + main.width / 2, main.y + main.height / 2, { steps: 14 });
  await page.waitForTimeout(400);
  await page.mouse.down();
  await page.mouse.up();
  await expect(flat(page)).toBeVisible();
  await page.waitForTimeout(1_800);
  const video = page.video()!;
  await page.context().close();
  writeFileSync(join(SHOTS, 'film.json'), JSON.stringify({ file: await video.path(), dialogAt: shownAt }));
});

/**
 * The deep dialog's cost with a big list (PLANNOTATOR_SIMPLE_INTRO_PERF, Chromium): on the page's real clock, the long
 * task that mounts the dialog and the frames dropped while it opens and tours its filters, for 130 and 3,000 threads.
 * The long task holds the whole open (the previews included), so it bounds what the previews add. Printed as JSON.
 */
test('the deep dialog with 3,000 threads: time to open, dropped frames (PLANNOTATOR_SIMPLE_INTRO_PERF)', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium' || !process.env.PLANNOTATOR_SIMPLE_INTRO_PERF, 'measured only on request, in Chromium');
  test.setTimeout(1_800_000);
  for (const mode of ['deep', 'huge'] as const) {
    const w = await world(mode, 'grouped', DEEP_REVEALS());
    const page = await open(browser, w.url, { realClock: true });
    await page.evaluate(() => {
      const g = window as unknown as { __sx: { long: number[][]; frames: number[][]; openedAt: number } };
      g.__sx = { long: [], frames: [], openedAt: 0 };
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) g.__sx.long.push([e.startTime, e.duration]);
      }).observe({ type: 'longtask', buffered: true });
      let last = performance.now();
      const tick = (t: number) => {
        g.__sx.frames.push([last, t - last]);
        last = t;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      new MutationObserver(() => {
        if (!g.__sx.openedAt && document.querySelector('[data-dialog="deep-inbox"]')) g.__sx.openedAt = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
    });
    // Its moment: the page idle past its minute, or back on the list from a thread.
    await page.waitForTimeout(62_000);
    if ((await page.locator(DEEP).count()) === 0) {
      await page.locator('.ib-lbody [data-thread-id]').nth(3).click({ timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(3_000);
      await page.locator('button[aria-label="Close the thread"]').first().click({ timeout: 10_000 }).catch(() => {});
    }
    await expect(page.locator(DEEP)).toBeVisible({ timeout: 90_000 });
    // The tour at rest (about 8 s), then still.
    await page.waitForTimeout(10_000);
    const m = await page.evaluate(() => {
      const g = (window as unknown as { __sx: { long: number[][]; frames: number[][]; openedAt: number } }).__sx;
      const at = g.openedAt;
      const open = g.long.filter(([s, d]) => s <= at + 1 && s + d >= at - 1).map(([, d]) => Math.round(d));
      const after = g.frames.filter(([s]) => s >= at - 50 && s <= at + 10_000);
      return { rows: document.querySelectorAll('.ib-lbody [data-thread-id]').length, openLongTaskMs: open, longTasksAfterOpen: g.long.filter(([s]) => s >= at - 50 && s <= at + 10_000).map(([, d]) => Math.round(d)), frames: after.length, droppedOver33ms: after.filter(([, d]) => d > 33.4).length, worstFrameMs: Math.round(Math.max(0, ...after.map(([, d]) => d))) };
    });
    console.log(`SIMPLE_INTRO_PERF ${mode} ${JSON.stringify(m)}`);
    await page.context().close();
  }
});
