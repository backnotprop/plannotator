/**
 * The sidebar's Accounts row and the Accounts page (#accounts) in a real browser against the compiled binary, under a
 * temp PLANNOTATOR_DATA_DIR and HOME. The Inbox's whole PATH is a fake `cswap`'s folder (tests/helpers/fake-cswap.ts).
 *
 * What only a browser shows: nothing in the sidebar's foot moving when a slow read answers, the row above Settings,
 * the amber at 90%, and the page inside a phone's window. PNGs land in .local/proof/inbox-accounts-page/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeFakeCswap, writeFakeCswap } from '../helpers/fake-cswap';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-page');

const usageWindow = (pct: number, clock = '3:40 PM') => ({ pct, resetsAt: '2099-11-05T12:00:00+00:00', countdown: '1h 02m', clock });
const list = (account: Record<string, unknown>) =>
  JSON.stringify({
    schemaVersion: 1,
    activeAccountNumber: 1,
    accounts: [
      { number: 1, alias: 'work', email: 'mira@northwind.io', organizationName: 'Northwind', isOrganization: true, active: true, usageStatus: 'ok', usage: null, ...account },
      { number: 2, alias: 'personal', email: 'mira@hollowfield.dev', active: false, usageStatus: 'ok', usage: { sevenDay: usageWindow(40) } },
    ],
  });

const NORMAL = list({ usage: { fiveHour: usageWindow(41), sevenDay: usageWindow(67, 'Nov 5 12:00'), scoped: [{ ...usageWindow(33), name: 'Fable' }] } });
const HIGH = list({ usage: { fiveHour: usageWindow(92), sevenDay: usageWindow(67, 'Nov 5 12:00'), scoped: [{ ...usageWindow(41), name: 'Fable' }] } });
const EXPIRED = list({ usageStatus: 'relogin_required' });

let bin = '';
let url = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-usage-e2e-');
  bin = writeFakeCswap(join(root, 'bin'), { stdout: NORMAL });
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const env = {
    PATH: bin,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    // Each window here reads another answer, seconds apart: the 30 s between two runs would stand in the way.
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_CSWAP_DIR: bin,
    PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const row = (page: Page) => page.locator('[data-accounts-nav]');
const figure = (page: Page) => page.locator('[data-accounts-figure]');
const overview = (page: Page) => page.locator('[data-accounts-page]');
const scheme = (page: Page, name: 'light' | 'dark') => page.emulateMedia({ colorScheme: name, reducedMotion: 'reduce' });
const color = (target: ReturnType<Page['locator']>, property: 'color' | 'fill' = 'color') => target.evaluate((el, name) => getComputedStyle(el)[name as 'color'], property);

async function shot(page: Page, name: string) {
  // Off the left edge's 20 px strip, which slides the sidebar in over the page.
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await scheme(page, colors);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

/** The next window gets `stdout`. */
async function replaceAnswer(page: Page, stdout: string | null) {
  if (stdout === null) removeFakeCswap(bin);
  else writeFakeCswap(bin, { stdout });
  const answer = await page.request.get(new URL('api/inbox/accounts', url).href);
  expect((await answer.json()).state).toBe(stdout === null ? 'not_installed' : 'accounts');
}

/** A fresh window over this answer, past its first read. */
async function open(page: Page, stdout: string | null) {
  await replaceAnswer(page, stdout);
  // By way of a blank page, so this load is the only one that can answer the wait.
  await page.goto('about:blank');
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/accounts');
  await page.goto(url);
  await read;
}

/** A fresh window whose first read stays out, as a slow `cswap`'s does, until the returned call lets it answer 92%. */
async function openWithReadHeld(page: Page) {
  await replaceAnswer(page, HIGH);
  await page.goto('about:blank');
  let letGo = () => {};
  const held = new Promise<void>((go) => {
    letGo = go;
  });
  await page.route('**/api/inbox/accounts', async (route) => {
    await held;
    await route.continue();
  });
  await page.addInitScript(() => {
    const shifts: string[] = [];
    (window as unknown as { footShifts: string[] }).footShifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { sources: { node?: Element | null }[] }[]) {
        for (const source of entry.sources) if (source.node?.closest?.('.ib-side-foot')) shifts.push(source.node.className);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(url);
  return letGo;
}

const top =async (target: ReturnType<Page['locator']>) => (await target.boundingBox())!.y;

test('the foot does not move when a slow read answers: the row is there first, and the figure lands inside it', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const answer = await openWithReadHeld(page);
  // The "?" (Help) on the Settings row, below the Accounts row.
  const help = page.locator('[data-help-button]');
  await expect(row(page)).toBeVisible();
  await expect(figure(page)).toHaveCount(0);
  const before = { help: await top(help), accounts: await top(row(page)), foot: await top(page.locator('.ib-side-foot')) };
  answer();
  await expect(figure(page)).toHaveText('92%');
  expect({ help: await top(help), accounts: await top(row(page)), foot: await top(page.locator('.ib-side-foot')) }).toEqual(before);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { footShifts: string[] }).footShifts)).toEqual([]);
  await context.close();
});

test('nothing is read before the window has drawn its first list: then each usage read comes once', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  await replaceAnswer(page, NORMAL);
  await page.goto('about:blank');
  const usage: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/inbox\/(accounts|codex\/account|opencode\/usage)$/.test(path)) usage.push(path);
  });
  let letList = () => {};
  const held = new Promise<void>((go) => {
    letList = go;
  });
  await page.route((url) => url.pathname === '/api/inbox/threads', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(url);
  await expect(row(page)).toBeVisible();
  await page.waitForTimeout(1500);
  expect(usage).toEqual([]);
  letList();
  await expect.poll(() => [...usage].sort()).toEqual(['/api/inbox/accounts', '/api/inbox/codex/account', '/api/inbox/opencode/usage']);
  await page.waitForTimeout(1000);
  expect(usage).toHaveLength(3);
  await context.close();
});

test('desktop: the row sits above Settings with claude-swap or without, plain until 90%, and opens the Accounts page', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await open(page, NORMAL);
  await expect(row(page)).toHaveText('Accounts');
  await expect(figure(page)).toHaveCount(0);
  // Each item sits in its sidebar-layout slot (`.ib-side-item`, approval "inbox-sidebar-customize").
  const labels = await page.locator('.ib-side-foot > button, .ib-side-foot > .ib-side-item > button, .ib-side-foot > .ib-side-item > .ib-setrow > button.ib-nav').allTextContents();
  expect(labels.slice(-2)).toEqual(['Accounts', 'Settings']);
  await row(page).click();
  await expect(page).toHaveURL(/#accounts$/);
  await expect(overview(page).locator('[data-ov-tool="claude-code"] [data-ov-row]')).toHaveCount(2);
  await expect(overview(page)).not.toContainText('@');
  // The page fills its pane to the window's edge, as Artifacts does: no grey band on the right.
  const pane = await overview(page).boundingBox();
  expect(Math.round(pane!.x + pane!.width)).toBe(1440);
  await shot(page, 'desktop-page');

  await open(page, HIGH);
  await expect(figure(page)).toHaveText('92%');
  await scheme(page, 'dark');
  // The logo and the figure take the same amber, and it is not the row's own color.
  const amber = await color(figure(page));
  expect(await color(figure(page).locator('path'), 'fill')).toBe(amber);
  expect(amber).not.toBe(await color(row(page)));
  await row(page).click();
  await expect(overview(page).locator('[data-ov-row] [data-high]')).toHaveCount(1);
  await shot(page, 'desktop-page-90');

  await open(page, EXPIRED);
  await expect(figure(page)).toHaveCount(0);
  await row(page).click();
  await expect(overview(page).locator('[data-ov-problem]')).toContainText('claude /login');

  await open(page, null);
  await expect(row(page)).toHaveText('Accounts');
  await row(page).click();
  await expect(overview(page)).not.toContainText('install');
  await shot(page, 'desktop-page-no-cswap');

  expect(errors).toEqual([]);
  await context.close();
});

test('phone 390: the row in the sidebar sheet opens the page, inside the window, with no sideways scroll', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page, HIGH);
  await page.locator('.ib-lhead .ib-sb-trigger').click();
  await expect(figure(page)).toHaveText('92%');
  await row(page).click();
  await expect(overview(page).locator('[data-ov-row]')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = (await overview(page).locator('[data-ov-row]').first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await shot(page, 'phone-page');
  expect(errors).toEqual([]);
  await context.close();
});
