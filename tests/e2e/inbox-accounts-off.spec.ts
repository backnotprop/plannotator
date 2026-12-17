/**
 * Claude's usage with `experimental.accounts` off, as every install starts: nothing runs Claude Code, and the sidebar
 * row, the Usage page and Settings → Accounts say nothing of it, while Codex's usage shows. Two compiled Inboxes in
 * scratch homes, each with a fake `claude` that would log a run (tests/helpers/fake-claude-usage.ts): Desk, left at
 * its defaults, and Mini, with the switch on, whose accounts still show on Desk once linked.
 * PNGs land in .local/proof/inbox-accounts-off/.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fakeClaudeCalls, writeFakeClaude } from '../helpers/fake-claude-usage';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-off');
const CLOSED = 'http://127.0.0.1:9';
const usageWindow = (pct: number) => ({ pct, resetsAt: '2099-11-05T12:00:00+00:00' });

interface Machine {
  root: string;
  dataDir: string;
  bin: string;
  env: Record<string, string>;
  url: string;
}
let desk: Machine;
let mini: Machine;

function cli(m: Machine, ...args: string[]) {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function machine(name: string, pct: number, env: Record<string, string> = {}): Machine {
  const root = inboxScratch(`plannotator-inbox-accounts-off-${name.toLowerCase()}-`);
  const bin = writeFakeClaude(join(root, 'bin'), { main: { signedIn: { fiveHour: usageWindow(pct), sevenDay: usageWindow(20) } } });
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const m: Machine = {
    root,
    dataDir,
    bin,
    url: '',
    env: {
      PATH: bin,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_TEST_CLAUDE_DIR: bin,
      PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS: '0',
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
      ...env,
    },
  };
  rememberInboxOf(dataDir);
  m.url = cli(m, '--background');
  return m;
}

const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  desk = machine('Desk', 95);
  mini = machine('Mini', 37, { PLANNOTATOR_EXPERIMENTAL: 'accounts' });
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const claudeGroup = (page: Page) => page.locator('[data-ov-tool="claude-code"]');
const figure = (page: Page) => page.locator('[data-accounts-figure]');

/** A Codex signed in to ChatGPT, as the Inbox answers for one. */
const withCodex = (page: Page) =>
  page.route('**/api/inbox/accounts/codex', (route) =>
    route.fulfill({ json: { state: 'accounts', accounts: [{ number: 1, name: 'Main', account: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Pro', limits: [{ used_percent: 21, window_mins: 300, resets_at: '2099-11-05T12:00:00Z' }, { used_percent: 40, window_mins: 10080, resets_at: '2099-11-05T12:00:00Z' }] } }] } }),
  );

async function go(page: Page, hash: string) {
  // By way of a blank page, so it is a fresh window.
  await page.goto('about:blank');
  await page.goto(`${desk.url}${hash}`);
}

async function shot(page: Page, name: string) {
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: colors, reducedMotion: 'reduce' });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

test('at its defaults nothing runs Claude Code, and no screen says a word of it; Codex shows', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await withCodex(page);
  await go(page, '#accounts');
  await expect(page.locator('[data-ov-tool="codex"] [data-ov-row]')).toHaveCount(1);
  await page.locator('[data-ov-refresh]').click();
  await expect(page.locator('[data-ov-refresh]')).toBeEnabled();
  await expect(claudeGroup(page)).toHaveCount(0);
  await expect(page.locator('[data-accounts-page]')).not.toContainText('Claude');
  await expect(figure(page)).toHaveCount(0);
  await shot(page, 'usage-page');

  await go(page, '#settings/accounts');
  await expect(page.locator('[data-settings-accounts="off"]')).toHaveCount(1);
  // Nothing is listed, so nothing points to its usage either.
  await expect(page.locator('[data-accounts-machine], [data-accounts-refresh], [data-settings-usage-link], [role="alert"]')).toHaveCount(0);
  await shot(page, 'settings-accounts');

  await page.setViewportSize({ width: 390, height: 844 });
  await go(page, '#accounts');
  await expect(page.locator('[data-ov-tool="codex"] [data-ov-row]')).toHaveCount(1);
  await expect(claudeGroup(page)).toHaveCount(0);
  await shot(page, 'phone-usage-page');

  await page.unroute('**/api/inbox/accounts/codex');
  await page.setViewportSize({ width: 1440, height: 900 });
  await go(page, '#accounts');
  await expect(page.locator('.ib-ov-empty')).toHaveText('No Codex, Antigravity or OpenCode account found on this computer.');
  await shot(page, 'usage-page-nothing');
  expect(errors).toEqual([]);
  expect(fakeClaudeCalls(desk.bin)).toEqual([]);
});

test('a linked machine with the switch on shows its own accounts here, and this one still runs nothing', async ({ page }) => {
  test.setTimeout(60_000);
  cli(desk, 'link', cli(mini, 'link', '--offer'), '--address', base(mini), '--back', base(desk));
  await page.setViewportSize({ width: 1440, height: 900 });
  await withCodex(page);
  await go(page, '#accounts');
  await expect(claudeGroup(page).locator('[data-ov-row]')).toHaveCount(1, { timeout: 20_000 });
  await expect(claudeGroup(page).locator('.ib-u-id')).toContainText('Mini');
  await shot(page, 'usage-page-linked');
  await go(page, '#settings/accounts');
  await expect(page.locator('[data-accounts-machine]')).toHaveCount(1);
  await expect(page.locator('[data-accounts-machine="Mini"] [data-in-use]')).toHaveCount(1);
  await expect(page.locator('[data-settings-usage-link]')).toHaveText('Each account’s usage is on the Usage page.');
  await shot(page, 'settings-accounts-linked');
  // Mini asks Desk too: Desk's switch is the one that counts.
  await page.goto('about:blank');
  await page.goto(`${mini.url}#accounts`);
  await expect(claudeGroup(page).locator('[data-ov-row]')).toHaveCount(1);
  expect(fakeClaudeCalls(mini.bin).length).toBeGreaterThan(0);
  expect(fakeClaudeCalls(desk.bin)).toEqual([]);
});

test('turned on in Settings, the figure comes at once; turned off, it goes at once and nothing more runs', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await go(page, '#settings/capabilities');
  const several = page.locator('[data-settings-accounts-switch]').getByRole('switch', { name: 'Several accounts' });
  await several.click();
  // Settings keeps the sidebar, and its copy that slides in, out of sight but there.
  await expect(figure(page).first()).toHaveText('95% used');
  await page.locator('[data-settings-accounts-switch]').scrollIntoViewIfNeeded();
  await shot(page, 'switch-on');
  await several.click();
  await expect(several).toHaveAttribute('aria-checked', 'false');
  await expect(figure(page)).toHaveCount(0);
  const runs = fakeClaudeCalls(desk.bin).length;
  await page.evaluate(() => (location.hash = '#accounts'));
  await expect(page.locator('[data-accounts-page]')).toBeVisible();
  await expect(claudeGroup(page).locator('[data-ov-row]')).toHaveCount(1);
  await page.locator('[data-ov-refresh]').click();
  await expect(page.locator('[data-ov-refresh]')).toBeEnabled();
  expect(fakeClaudeCalls(desk.bin)).toHaveLength(runs);
});
