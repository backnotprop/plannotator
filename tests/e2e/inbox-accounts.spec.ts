/**
 * Settings → Accounts in a real browser against the compiled binary, under a
 * temp PLANNOTATOR_DATA_DIR and HOME. The Inbox's whole PATH is a fake
 * `claude`'s folder (tests/helpers/fake-claude-usage.ts), which answers the
 * usage read per account, so no real Claude Code or login can be reached.
 * Main is the login plain `claude` uses; the others are folders an Add left
 * (`writeAccountFolders`).
 *
 * What only a browser can show: the usage cluster holds one column down the
 * list, long names shorten instead of pushing the bars, phone rows are tap
 * targets, and nothing scrolls sideways, at 1440, 780, a phone and 320, with
 * 12 accounts of long names.
 * The states themselves are packages/inbox/accountsSection.test.tsx.
 *
 * PNGs, light, dark and phone, land in .local/proof/inbox-accounts-step1/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_ACCOUNT_SWITCHING } from '../../packages/core/inbox-types';
import { removeFakeClaude, writeAccountFolders, writeFakeClaude, type FakeClaudeAnswer, type FakeClaudeWindow } from '../helpers/fake-claude-usage';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { clearSidebarPeek } from './sidebar-peek';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-step1');

const usageWindow = (pct: number): FakeClaudeWindow => ({ pct, resetsAt: '2099-11-05T12:00:00+00:00' });

/** One state: Main's answer, and each added account in order (numbered 2 on) with its answer. */
interface Accounts {
  main: FakeClaudeAnswer;
  added: { id: string; name: string; answer: FakeClaudeAnswer }[];
}

const NORMAL: Accounts = {
  main: { signedIn: { fiveHour: usageWindow(92), sevenDay: usageWindow(67) } },
  added: [
    { id: 'personal', name: 'personal', answer: { signedIn: { plan: 'pro', sevenDay: usageWindow(58), opus: usageWindow(33) } } },
    { id: 'build-key', name: 'build key', answer: { apiKey: true } },
    { id: 'side', name: 'side', answer: { signedIn: { fiveHour: usageWindow(8), sevenDay: usageWindow(40) } } },
  ],
};

const THREE_WINDOWS: Accounts = {
  main: { signedIn: { fiveHour: usageWindow(92), sevenDay: usageWindow(67) } },
  added: [
    { id: 'max', name: 'max', answer: { signedIn: { fiveHour: usageWindow(41), sevenDay: usageWindow(58), opus: usageWindow(33) } } },
    { id: 'hollow', name: 'hollow', answer: { signedIn: { fiveHour: usageWindow(0), sevenDay: usageWindow(30), sonnet: usageWindow(96) } } },
  ],
};

const NO_READING: Accounts = {
  main: { signedIn: { fiveHour: usageWindow(20), sevenDay: usageWindow(30) } },
  added: [
    { id: 'personal', name: 'personal', answer: { signedOut: true } },
    { id: 'quiet', name: 'quiet', answer: { stdout: '' } },
    { id: 'broken', name: 'broken', answer: { stdout: 'Traceback', exit: 1 } },
    { id: 'build-key', name: 'build key', answer: { apiKey: true } },
  ],
};

/** Two added accounts with one name: the page tells them apart by number. */
const SAME_NAME: Accounts = {
  main: { signedIn: { fiveHour: usageWindow(12), sevenDay: usageWindow(22) } },
  added: [
    { id: 'mira-a', name: 'mira', answer: { signedIn: { fiveHour: usageWindow(41), sevenDay: usageWindow(58) } } },
    { id: 'mira-b', name: 'mira', answer: { signedIn: { fiveHour: usageWindow(12), sevenDay: usageWindow(22) } } },
  ],
};

/** Names as long as an account's may be (80 characters). */
const LONG_NAME = 'the personal account I use for the long weekend research projects and the rest';
const WORST: Accounts = {
  main: { signedIn: { fiveHour: usageWindow(9), sevenDay: usageWindow(99) } },
  added: Array.from({ length: 11 }, (_, i) => ({
    id: `acct-${i}`,
    name: `${i} ${LONG_NAME}`.slice(0, 80),
    answer:
      i % 5 === 3
        ? ({ stdout: '' } as FakeClaudeAnswer)
        : { signedIn: { fiveHour: i % 4 === 2 ? null : usageWindow(i * 9), sevenDay: usageWindow(100 - i), opus: i % 2 === 0 ? usageWindow(12) : null } },
  })),
};

/** Each state: what the fake answers, then the state the section says it is in. */
const STATES: { name: string; state: string; accounts: Accounts | null }[] = [
  { name: 'normal', state: 'accounts', accounts: NORMAL },
  { name: 'three-windows', state: 'accounts', accounts: THREE_WINDOWS },
  { name: 'no-reading', state: 'accounts', accounts: NO_READING },
  { name: 'same-name', state: 'accounts', accounts: SAME_NAME },
  { name: 'not-installed', state: 'not_installed', accounts: null },
  { name: 'worst-case', state: 'accounts', accounts: WORST },
];

interface World {
  bin: string;
  dataDir: string;
  url: string;
}

/** Put a state in place: the added accounts' list and folders, and every account's answer; null is no `claude` at all. */
function apply(accounts: Accounts | null) {
  if (!accounts) return removeFakeClaude(world.bin);
  writeAccountFolders(world.dataDir, accounts.added.map(({ id, name }) => ({ id, name })));
  writeFakeClaude(world.bin, { main: accounts.main, ...Object.fromEntries(accounts.added.map(({ id, answer }) => [id, answer])) });
}

let world: World;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-accounts-e2e-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const env = {
    PATH: bin,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    // Each state is read by Refresh, seconds apart: the 30 s between two runs would stand in the way.
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_CLAUDE_DIR: bin,
    // Claude's usage is read only with the switch on (off: inbox-accounts-off.spec.ts).
    PLANNOTATOR_EXPERIMENTAL: 'accounts',
    PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  world = { bin, dataDir, url: '' };
  apply(NORMAL);
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  world.url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const section = (page: Page) => page.locator('[data-settings-accounts]');

async function shot(page: Page, name: string) {
  // Off the left edge's 20 px strip, which slides the sidebar in over the page.
  await page.mouse.move(40, 0);
  await expect(page.locator('.ib-peek[data-visible]')).toHaveCount(0);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${scheme}.png`) });
  }
}

/** Puts the state in place and reads it with Refresh. */
async function show(page: Page, state: (typeof STATES)[number]) {
  apply(state.accounts);
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/accounts');
  await page.locator('[data-accounts-refresh]').click();
  await answered;
  await expect(page.locator('[data-accounts-refresh]')).toBeEnabled();
  await expect(section(page)).toHaveAttribute('data-settings-accounts', state.state);
  await expect(page.locator('[data-accounts-failed]')).toHaveCount(0);
}

/** Nothing in the window or a row runs past its edge. */
async function expectNoOverflow(page: Page) {
  const report = await page.evaluate(() => {
    const scroller = document.querySelector('.ib-spage') as HTMLElement;
    const card = document.querySelector('.ib-accts')?.getBoundingClientRect();
    const past: string[] = [];
    if (card) {
      for (const el of document.querySelectorAll('.ib-acct-r, .ib-acct-n, .ib-acct-use, .ib-acct-confirm, .ib-acct-fail, .ib-acct-miss')) {
        const box = el.getBoundingClientRect();
        // A row's box runs 8 px past the list on each side for its hover tint, as in the mock; its padding brings what it holds back in line.
        const inset = el.matches('.ib-acct-r') ? getComputedStyle(el) : null;
        const left = box.left + (inset ? parseFloat(inset.paddingLeft) : 0);
        const right = box.right - (inset ? parseFloat(inset.paddingRight) : 0);
        if (right > card.right + 0.5 || left < card.left - 0.5) past.push(el.className);
      }
    }
    return { sideways: scroller.scrollWidth - scroller.clientWidth, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, past };
  });
  expect(report).toEqual({ sideways: 0, doc: 0, past: [] });
}

/** The usage cluster lines up down the list: every label, bar and figure in one column, whatever the name beside it. */
async function expectColumns(page: Page) {
  const columns = await page.evaluate(() => {
    const left = (el: Element | null) => (el ? Math.round(el.getBoundingClientRect().left) : -1);
    const clusters = [...document.querySelectorAll('[data-machine-key="self"] [data-account-use="bars"]')];
    return {
      clusters: [...new Set(clusters.map(left))],
      figures: [...new Set(clusters.map((cluster) => left(cluster.querySelector('b[data-usage]'))))],
    };
  });
  expect(columns.clusters).toHaveLength(1);
  expect(columns.figures).toHaveLength(1);
}

/**
 * Presses a row, proves its confirm opens under it and fits, takes its picture, and cancels.
 * While switching is off (INBOX_ACCOUNT_SWITCHING), proves the row is plain and pressing it opens nothing.
 */
async function shotConfirm(page: Page, account: number, name: string) {
  if (!INBOX_ACCOUNT_SWITCHING) {
    const plain = page.locator(`[data-machine-key="self"] [data-account="${account}"]`);
    await expect(plain).toHaveJSProperty('tagName', 'DIV');
    await plain.click();
    await expect(page.locator('[data-accounts-confirm]')).toHaveCount(0);
    await expect(page.locator('.ib-accts button')).toHaveCount(0);
    return;
  }
  const row = page.locator(`[data-machine-key="self"] button[data-account="${account}"]`);
  await row.click();
  const confirm = page.locator('[data-accounts-confirm]');
  await expect(confirm).toBeVisible();
  expect(await row.evaluate((el) => el.nextElementSibling?.hasAttribute('data-accounts-confirm'))).toBe(true);
  await expectNoOverflow(page);
  await shot(page, name);
  await page.locator('[data-accounts-cancel]').click();
  await expect(confirm).toHaveCount(0);
}

async function walk(page: Page, prefix: string, errors: string[]) {
  for (const state of STATES) {
    await show(page, state);
    await expectNoOverflow(page);
    if (state.name === 'normal' || state.name === 'three-windows' || state.name === 'worst-case') await expectColumns(page);
    if (state.name === 'normal') {
      // Main, the account in use, comes first.
      const first = page.locator('[data-machine-key="self"] .ib-acct-r').first();
      await expect(first).toHaveAttribute('data-in-use', '');
      await expect(first.locator('.ib-acct-name')).toHaveText('Main');
      // An API key is its name alone: no bar, and "API key" only on hover.
      await expect(page.locator('[data-account="3"] [data-account-use]')).toHaveText('');
      await expect(page.locator('[data-account="3"]')).toHaveAttribute('title', /API key/);
      // The amber is the mock's: 92% in use differs from a row under 90%.
      const color = (account: number) => page.locator(`[data-account="${account}"] b[data-usage]`).evaluate((b) => getComputedStyle(b).color);
      expect(await color(1)).not.toBe(await color(2));
      await shotConfirm(page, 2, `${prefix}-confirm`);
    }
    if (state.name === 'same-name') {
      await expect(page.locator('[data-account="2"] .ib-acct-name')).toHaveText('mira #2');
      await expect(page.locator('[data-account="3"] .ib-acct-name')).toHaveText('mira #3');
    }
    if (state.name === 'no-reading') {
      // No reading: no bar, and the reason beside the name.
      await expect(page.locator('[data-account-use="none"]')).toHaveCount(3);
      await expect(page.locator('[data-account-use="none"] i')).toHaveCount(0);
      // The name and its notes stop before the usage.
      const words = (await page.locator('[data-account="2"] .ib-acct-n').boundingBox())!;
      // The empty cluster has no height, so its left edge comes from the page, not a bounding box.
      const useLeft = await page.locator('[data-account="2"] .ib-acct-use').evaluate((el) => el.getBoundingClientRect().left);
      if (prefix === 'desktop') expect(words.x + words.width).toBeLessThanOrEqual(useLeft);
    }
    if (state.name === 'not-installed') {
      await expect(page.locator('[data-accounts-missing]')).toBeVisible();
      await expect(page.locator('[data-accounts-missing]')).not.toContainText('claude-swap');
    }
    if (state.name === 'worst-case') {
      await expect(page.locator('[data-account]')).toHaveCount(12);
      // A long name shortens on one line on a desktop, instead of pushing the usage.
      if (prefix === 'desktop') {
        const name = page.locator('[data-account="3"] .ib-acct-name');
        expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      }
      await shotConfirm(page, 2, `${prefix}-worst-case-confirm`);
    }
    await shot(page, `${prefix}-${state.name}`);
  }
  expect(errors).toEqual([]);
}

test('desktop: every state, light and dark, with the columns, a confirm and the worst case', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${world.url}#settings/accounts`);
  await clearSidebarPeek(page);
  await expect(section(page)).toHaveAttribute('data-settings-accounts', 'accounts');
  await walk(page, 'desktop', errors);
  // The narrowest window that keeps the side nav: the tightest a row gets.
  await page.setViewportSize({ width: 780, height: 1040 });
  await expect(page.locator('.ib-snav')).toBeVisible();
  await expectNoOverflow(page);
  await expectColumns(page);
  await shot(page, 'narrow-worst-case');
  await context.close();
});

test('phone: through the list of sections, every state, light and dark', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000);
  apply(NORMAL);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 1120 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${world.url}#settings`);
  await page.locator('[data-settings-list] [data-settings-link="accounts"]').tap();
  await expect(section(page)).toHaveAttribute('data-settings-accounts', 'accounts');
  // A phone row is a tap target of 44 px or more, with no hover word.
  for (const box of await page.locator('[data-machine-key="self"] .ib-acct-r').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.ib-acct-sw', { hasText: 'Switch' })).toHaveCount(0);
  await walk(page, 'phone', errors);
  await context.close();
});

test('320 px: a three-limit row stays inside its window and lines up', async ({ browser }: { browser: Browser }) => {
  apply(THREE_WINDOWS);
  const context: BrowserContext = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(`${world.url}#settings/accounts`);
  await expect(section(page)).toHaveAttribute('data-settings-accounts', 'accounts');
  await expect(page.locator('[data-account]')).toHaveCount(3);
  await expectNoOverflow(page);
  await expectColumns(page);
  await shot(page, 'phone-320-three-windows');
  await context.close();
});
