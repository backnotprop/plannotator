/**
 * Codex accounts on the Usage page in a real browser: two compiled Inboxes linked on
 * loopback, Studio and Mini, each in a scratch HOME with a fake `codex` of its own (tests/helpers/fake-codex-accounts.ts).
 * No real Codex runs and nobody signs in: the test approves each sign-in, as the person would in a browser.
 *
 * What only the full stack shows: this computer's link with nothing to type, a linked machine's page with the code to
 * type, each account's row and figures arriving by themselves, and Remove signing out only that folder.
 * PNGs land in .local/proof/inbox-accounts-codex/.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFakeClaude } from '../helpers/fake-claude-usage';
import { installFakeCodexAccounts, type FakeCodexAccounts } from '../helpers/fake-codex-accounts';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-codex');
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  root: string;
  dataDir: string;
  codex: FakeCodexAccounts;
  env: Record<string, string>;
  url: string;
}
let studio: Machine;
let mini: Machine;

function cli(m: Machine, ...args: string[]) {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-inbox-accounts-codex-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  // Claude Code is here too, so Add account asks which agent.
  const claude = writeFakeClaude(join(root, 'claude'), { main: { signedIn: {} } });
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const codex = installFakeCodexAccounts(join(root, 'fake-codex'));
  codex.signIn(join(dataDir, 'agents-home', '.codex'), { email: `${name}@fake.test`, userId: `user-${name}`, plan: 'pro', used: [30, 60] });
  // Codex as New message finds it, with the Inbox's MCP entry: else its Main reads as unknown.
  writeFileSync(join(dataDir, 'agents-home', '.codex', 'config.toml'), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  const m: Machine = {
    root,
    dataDir,
    codex,
    url: '',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_TEST_LAUNCH_PATH: `${codex.bin}:/usr/bin:/bin`,
      PLANNOTATOR_TEST_CLAUDE_DIR: claude,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
  rememberInboxOf(dataDir);
  m.url = cli(m, '--background');
  return m;
}

const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const folders = (m: Machine) => (existsSync(join(m.dataDir, 'accounts', 'codex')) ? readdirSync(join(m.dataDir, 'accounts', 'codex')) : []);

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio');
  mini = machine('Mini');
  cli(studio, 'link', cli(mini, 'link', '--offer'), '--address', base(mini), '--back', base(studio));
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const group = (page: Page) => page.locator('[data-ov-tool="codex"]');

async function open(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${studio.url}#accounts`);
  await expect(group(page).locator('[data-ov-row="codex:self:main"]')).toBeVisible({ timeout: 20_000 });
}

async function shot(page: Page, name: string) {
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: colors, reducedMotion: 'reduce' });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

/** Opens Add account for Codex and names it; the focus stays on the agent. */
async function startCodex(page: Page, name: string) {
  await page.locator('[data-ov-add-open]').click();
  await page.getByLabel('Account name').fill(name);
  await page.getByLabel('Agent', { exact: true }).selectOption('codex');
  await expect(page.locator('[data-ov-add="name"]')).toBeVisible();
  await expect(page.getByLabel('Agent', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Account name')).toHaveValue(name);
}

test('on this computer: a link with nothing to type, then the account with its own figures, and Remove signs out only it', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  await startCodex(page, 'side project');
  await shot(page, '1-name');
  await page.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
  const signing = page.locator('[data-ov-add="signing"]');
  await expect(signing.locator('[data-ov-copy-link]')).toBeVisible({ timeout: 15_000 });
  await expect(signing.locator('[data-ov-user-code], input')).toHaveCount(0);
  await shot(page, '2-link');
  studio.codex.approve({ email: 'side@fake.test', userId: 'user-side', plan: 'plus', used: [7, 18] });
  const added = group(page).locator('[data-ov-row]', { hasText: 'side project' });
  await expect(added).toContainText('7%', { timeout: 20_000 });
  await expect(page.locator('[data-ov-add]')).toHaveCount(0);
  await expect(page.locator('[data-accounts-page]')).not.toContainText('@');
  await expect(page.locator('[data-ov-row="codex:self:main"] .ib-ov-rm')).toHaveCount(0);
  await shot(page, '3-added');

  const [folder] = folders(studio);
  await added.locator('[aria-expanded="false"]').click();
  await added.getByRole('button', { name: 'Remove side project' }).click();
  await expect(added).toHaveCount(0, { timeout: 20_000 });
  expect(folders(studio)).toEqual([]);
  expect(studio.codex.calls('account/logout').map((call) => call.home)).toEqual([join(studio.dataDir, 'accounts', 'codex', folder!)]);
});

test('on a linked machine: the page asks for a code, which shows here, and the account lands there', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  await expect(group(page).locator('[data-ov-row^="codex:ibx_"]')).toBeVisible({ timeout: 20_000 });
  await startCodex(page, 'mini work');
  await page.getByLabel('Computer', { exact: true }).selectOption({ label: 'Mini' });
  await page.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
  await expect(page.locator('[data-ov-user-code] code')).toHaveText('ABCD-12345', { timeout: 15_000 });
  await shot(page, '4-code');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-ov-user-code] code')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, '5-code-phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  mini.codex.approve({ email: 'mini-work@fake.test', userId: 'user-mini-work', used: [3, 4] });
  const added = group(page).locator('[data-ov-row]', { hasText: 'mini work' });
  await expect(added).toContainText('Mini', { timeout: 20_000 });
  await expect(added).toHaveAttribute('data-ov-row', /^codex:ibx_\w+:2$/);
  await shot(page, '6-linked');
  expect(folders(mini)).toHaveLength(1);
  expect(folders(studio)).toEqual([]);
});
