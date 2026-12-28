/**
 * The sidebar's Accounts row and the Accounts page (#accounts) in a real browser against the compiled binary, under a
 * temp PLANNOTATOR_DATA_DIR and HOME. The Inbox's whole PATH is a fake `claude`'s folder (tests/helpers/fake-claude-usage.ts):
 * Main, and one added account, `personal`.
 *
 * What only a browser shows: nothing in the sidebar's foot moving when a slow read answers, the Usage icon in the
 * Settings bar and its panel on hover or focus, the amber at 90%, and the page inside a phone's window. PNGs land in .local/proof/inbox-accounts-page/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeFakeClaude, writeAccountFolders, writeFakeClaude, type FakeClaudeAnswer } from '../helpers/fake-claude-usage';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-page');

const usageWindow = (pct: number) => ({ pct, resetsAt: '2099-11-05T12:00:00+00:00' });
/** Main's answer; the added `personal` always reads 40% of its week. */
const PERSONAL: FakeClaudeAnswer = { signedIn: { plan: 'pro', sevenDay: usageWindow(40) } };

const NORMAL: FakeClaudeAnswer = { signedIn: { fiveHour: usageWindow(41), sevenDay: usageWindow(67), opus: usageWindow(33) } };
const HIGH: FakeClaudeAnswer = { signedIn: { fiveHour: usageWindow(92), sevenDay: usageWindow(67), opus: usageWindow(41) } };
const SIGNED_OUT: FakeClaudeAnswer = { signedOut: true };

let bin = '';
let url = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-usage-e2e-');
  bin = writeFakeClaude(join(root, 'bin'), { main: NORMAL, personal: PERSONAL });
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeAccountFolders(dataDir, [{ id: 'personal', name: 'personal' }]);
  markTourDecided(dataDir);
  const env = {
    PATH: bin,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    // Each window here reads another answer, seconds apart: the 30 s between two runs would stand in the way.
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_CLAUDE_DIR: bin,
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
const panel = (page: Page) => page.locator('[data-usage-panel]');
const overview = (page: Page) => page.locator('[data-accounts-page]');
const scheme = (page: Page, name: 'light' | 'dark') => page.emulateMedia({ colorScheme: name, reducedMotion: 'reduce' });

async function shot(page: Page, name: string) {
  // Off the left edge's 20 px strip, which slides the sidebar in over the page.
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await scheme(page, colors);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

/** The next window gets Main's `answer`; null is no `claude` at all. */
async function replaceAnswer(page: Page, answer: FakeClaudeAnswer | null) {
  if (answer === null) removeFakeClaude(bin);
  else writeFakeClaude(bin, { main: answer, personal: PERSONAL });
  const read = await page.request.get(new URL('api/inbox/accounts', url).href);
  expect((await read.json()).state).toBe(answer === null ? 'not_installed' : 'accounts');
}

/** A fresh window over this answer, past its first read. */
async function open(page: Page, answer: FakeClaudeAnswer | null) {
  await replaceAnswer(page, answer);
  // By way of a blank page, so this load is the only one that can answer the wait.
  await page.goto('about:blank');
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/accounts');
  await page.goto(url);
  await read;
}

/** A fresh window whose first read stays out, as a slow Claude Code's does, until the returned call lets it answer 92%. */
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
  await expect(row(page)).not.toHaveAttribute('data-usage-pct', /.*/);
  const before = { help: await top(help), accounts: await top(row(page)), foot: await top(page.locator('.ib-side-foot')) };
  answer();
  await expect(row(page)).toHaveAttribute('data-usage-pct', '92');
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
    if (/^\/api\/inbox\/(accounts|accounts\/antigravity|accounts\/codex|opencode\/usage)$/.test(path)) usage.push(path);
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
  await expect.poll(() => [...usage].sort()).toEqual(['/api/inbox/accounts', '/api/inbox/accounts/antigravity', '/api/inbox/accounts/codex', '/api/inbox/opencode/usage']);
  await page.waitForTimeout(1000);
  expect(usage).toHaveLength(4);
  await context.close();
});

test('desktop: the icon sits in the Settings bar with Claude Code or without, opens its panel on hover or focus, opens the page on click, and goes when Usage is hidden', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await open(page, NORMAL);
  // The fullest limit, under 90%: drawn, not in the warning colour. No Usage row: the icon is in the Settings bar.
  await expect(row(page)).toHaveAttribute('data-usage-pct', '67');
  await expect(row(page)).not.toHaveAttribute('data-high', /.*/);
  await expect(page.locator('[data-sidebar-item="settings"] .ib-setrow [data-accounts-nav]')).toHaveCount(1);
  await expect(page.locator('[data-sidebar-item="usage"]')).toHaveCount(0);
  await expect(row(page)).toHaveAccessibleName('Usage, Claude Code, 67 percent used');
  await row(page).hover();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator('[data-usage-account]')).toHaveCount(2);
  await expect(panel(page)).toContainText('67%');
  await page.mouse.move(900, 500);
  await expect(panel(page)).toHaveCount(0);
  await page.locator('[data-sidebar-item="settings"] .ib-nav').focus();
  await page.keyboard.press('Tab');
  await expect(row(page)).toBeFocused();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await row(page).click();
  await expect(page).toHaveURL(/#accounts$/);
  await expect(overview(page).locator('[data-ov-tool="claude-code"] [data-ov-row]')).toHaveCount(2);
  await expect(overview(page)).not.toContainText('@');
  // The page fills the panel, 8 px in from the window's edge, as Artifacts does: no grey band on the right.
  const pane = await overview(page).boundingBox();
  expect(Math.round(pane!.x + pane!.width)).toBe(1432);
  await shot(page, 'desktop-page');

  await open(page, HIGH);
  await expect(row(page)).toHaveAttribute('data-usage-pct', '92');
  await expect(row(page)).toHaveAttribute('data-high', '');
  await scheme(page, 'dark');
  // Only the filled part takes the warning colour, and in the panel only the limit at 92%.
  const amber = await row(page).locator('.ib-ug-fill').evaluate((el) => getComputedStyle(el).stroke);
  expect(amber).not.toBe(await row(page).locator('.ib-ug-track').evaluate((el) => getComputedStyle(el).stroke));
  await row(page).hover();
  await expect(panel(page).locator('[data-hot]')).toHaveCount(1);
  await page.mouse.move(900, 500);
  await row(page).click();
  await expect(overview(page).locator('[data-ov-row] [data-high]')).toHaveCount(1);
  await shot(page, 'desktop-page-90');

  // Main signed out: no reading of its own, so the icon shows the other account's 40%. Main is a set-up step with its
  // command; the other account stays a row.
  await open(page, SIGNED_OUT);
  await expect(row(page)).toHaveAttribute('data-usage-pct', '40');
  await row(page).click();
  await expect(overview(page).locator('[data-ov-tool="claude-code"] [data-ov-row]')).toHaveCount(1);
  await expect(overview(page).locator('[data-usage-step^="claude-code:"] code')).toHaveText('claude auth login');

  await open(page, null);
  await expect(row(page)).toHaveAccessibleName('Usage');
  await expect(row(page)).not.toHaveAttribute('data-usage-pct', /.*/);
  await row(page).click();
  await expect(overview(page)).not.toContainText('install');
  await shot(page, 'desktop-page-no-claude');

  // Hidden in Customize sidebar: the icon is gone, and nothing else in the bar moves.
  const settingsTop = await top(page.locator('[data-sidebar-item="settings"] .ib-nav'));
  await page.locator('[data-sidebar-item="settings"]').click({ button: 'right' });
  await page.locator('[data-sidebar-toggle="usage"]').click();
  await page.keyboard.press('Escape');
  await expect(row(page)).toHaveCount(0);
  expect(await top(page.locator('[data-sidebar-item="settings"] .ib-nav'))).toBe(settingsTop);
  await page.locator('[data-sidebar-item="settings"]').click({ button: 'right' });
  await page.locator('[data-sidebar-toggle="usage"]').click();
  await page.keyboard.press('Escape');
  await expect(row(page)).toHaveCount(1);

  expect(errors).toEqual([]);
  await context.close();
});

test('phone 390: a tap on the icon in the sidebar sheet opens the page, inside the window, with no sideways scroll', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page, HIGH);
  await page.locator('.ib-lhead .ib-sb-trigger').click();
  await expect(row(page)).toHaveAttribute('data-usage-pct', '92');
  expect((await row(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await row(page).tap();
  await expect(panel(page)).toHaveCount(0);
  await expect(overview(page).locator('[data-ov-row]')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = (await overview(page).locator('[data-ov-row]').first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await expect(overview(page).locator('.ib-ov-pct').first()).toHaveText('92% used');
  await shot(page, 'phone-page');
  expect(errors).toEqual([]);
  await context.close();
});
