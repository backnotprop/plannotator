/**
 * Antigravity's limits, OpenCode's with its budgets, and whose limits Pi's sessions use up, on the Usage page in a real browser: two compiled Inboxes linked
 * on loopback, Studio and Mini, each in a scratch HOME with a fake `agy` and `opencode2` of its own
 * (tests/helpers/fake-agy-usage.ts, fake-opencode-usage.ts) and made-up figures. The real ones never run. The accounts switch stays off, as every install starts: this read does not need it.
 *
 * What only the full stack shows: a pair of limits per model group on the right machine, the sidebar's figure, a plan with
 * no limits, and that nothing but `agy`'s version and `agy usage` was asked. PNGs land in .local/proof/inbox-plan-usage/.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agyUsage, fakeAgyCalls, writeFakeAgy } from '../helpers/fake-agy-usage';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { openCodeBudget, writeFakeOpenCode } from '../helpers/fake-opencode-usage';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-plan-usage');
const CLOSED = 'http://127.0.0.1:9';

const limit = (window: '5h' | 'weekly', used: number) => ({ name: window === '5h' ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining', window, remaining_fraction: 1 - used / 100, reset_time: '2099-11-05T12:00:00Z' });

interface Machine {
  root: string;
  dataDir: string;
  bin: string;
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

function machine(name: string, stdout: string, opencode?: Parameters<typeof writeFakeOpenCode>[1]): Machine {
  const root = inboxScratch(`plannotator-inbox-plan-usage-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'no-claude'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const bin = writeFakeAgy(join(root, 'agents-bin'), { stdout });
  if (opencode) writeFakeOpenCode(bin, opencode);
  const m: Machine = {
    root,
    dataDir,
    bin,
    url: '',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
      PLANNOTATOR_TEST_CLAUDE_DIR: join(root, 'no-claude'),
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

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio', agyUsage([
    { name: 'Gemini models', buckets: [limit('weekly', 34), limit('5h', 12)] },
    { name: 'Claude and GPT models', buckets: [limit('weekly', 93), { name: 'Five Hour Limit Remaining', window: '5h', remaining_amount: '12' }] },
  ]), { go: [8, 30, 41], budgets: [openCodeBudget(), openCodeBudget({ shared: false, coverage: 'models', vendors: ['Anthropic'], per: 'model', spent: 12.5 })] });
  mini = machine('Mini', agyUsage([{ name: 'Gemini models', buckets: [] }]), {});
  cli(studio, 'link', cli(mini, 'link', '--offer'), '--address', base(mini), '--back', base(studio));
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const group = (page: Page) => page.locator('[data-ov-tool="antigravity"]');
const row = (page: Page, key: string) => page.locator(`[data-ov-row="antigravity:${key}"]`);

async function shot(page: Page, name: string) {
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: colors, reducedMotion: 'reduce' });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

test('each group of models has its own limits, a linked machine shows its own, and the sidebar warns at 90%', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studio.url}#accounts`);
  await expect(row(page, 'self:1').locator('[aria-expanded]')).toContainText('93% used', { timeout: 20_000 });
  await row(page, 'self:1').locator('[aria-expanded]').click();
  await expect(row(page, 'self:1')).toContainText('Gemini models');
  await expect(row(page, 'self:1')).toContainText('12%');
  await expect(row(page, 'self:1')).toContainText('34%');
  await expect(row(page, 'self:1')).toContainText('Claude and GPT models');
  await expect(row(page, 'self:1')).toContainText('12 left');
  await expect(group(page).locator('[data-ov-row*=":ibx_"] .ib-u-id')).toContainText('Mini', { timeout: 20_000 });
  await expect(group(page).locator('[data-ov-row*=":ibx_"]')).toContainText('This plan doesn’t report limits.', { timeout: 20_000 });
  await expect(page.locator('[data-accounts-nav]').first()).toHaveAttribute('data-usage-pct', '93');
  await shot(page, 'desktop');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row(page, 'self:1')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'phone');
  expect(errors).toEqual([]);
  for (const m of [studio, mini]) expect([...new Set(fakeAgyCalls(m.bin))].sort()).toEqual(['--version', 'usage --json']);
});

test('OpenCode: one meter per budget under Go, in dollars; the linked machine with neither says no limit is set', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studio.url}#accounts`);
  const opencode = (key: string) => page.locator(`[data-ov-row="opencode:${key}"]`);
  const go = opencode('self:main');
  await expect(go.locator('[aria-expanded]')).toContainText('$32 of $50', { timeout: 20_000 });
  await go.locator('[aria-expanded]').click();
  const meters = go.locator('.ib-u-meter');
  await expect(meters).toHaveCount(5);
  await expect(meters.filter({ hasText: 'Month' }).first()).toContainText('41% used');
  const workspace = meters.filter({ hasText: 'Workspace budget' });
  await expect(workspace).toContainText('$32 of $50');
  await expect(workspace).toContainText('64% used');
  const model = meters.filter({ hasText: 'Your budget for Anthropic, each model' });
  await expect(model).toBeVisible();
  await expect(page.locator('[data-ov-tool="opencode"] [data-ov-row*=":ibx_"]')).toContainText('Pay as you go, no limit set.', { timeout: 20_000 });
  await expect(page.locator('[data-accounts-page]')).not.toContainText('ade-up');
  await shot(page, 'opencode');
  await page.setViewportSize({ width: 390, height: 844 });
  await model.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'opencode-phone');
});

/** A live Pi session on `m`, as Plannotator's Pi extension polls for it, until the returned call. */
function piSession(m: Machine, session: string, runs_on: { provider: string; name: string; signed_in: boolean }): () => void {
  const { port, token } = JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const started_at = Date.now();
  let going = true;
  void (async () => {
    while (going) {
      await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ host: 'pi', session, waitMs: 500, started_at, busy: false, idle_since: started_at, runs_on }) }).catch(() => null);
      await new Promise((done) => setTimeout(done, 50));
    }
  })();
  return () => {
    going = false;
  };
}

test('Pi: whose limit its live sessions use up, with no bar; a linked machine says its own', async ({ page }) => {
  const stops = [
    piSession(studio, '0199aaaa-0000-7000-8000-000000000001', { provider: 'openai-codex', name: 'ChatGPT Codex', signed_in: true }),
    piSession(studio, '0199aaaa-0000-7000-8000-000000000002', { provider: 'anthropic', name: 'Anthropic', signed_in: false }),
    piSession(mini, '0199aaaa-0000-7000-8000-000000000003', { provider: 'anthropic', name: 'Anthropic', signed_in: true }),
  ];
  try {
    await page.setViewportSize({ width: 1440, height: 1040 });
    await page.goto(`${studio.url}#accounts`);
    const pi = page.locator('[data-ov-tool="pi"]');
    await expect(pi.locator('[data-ov-row="pi:self:Codex"]')).toContainText('Codex · Account unknown', { timeout: 20_000 });
    await expect(pi.locator('[data-ov-row="pi:self:Codex"]')).toContainText('1 agent');
    await expect(pi.locator('[data-ov-row="pi:self:Anthropic API key"]')).toContainText('Billed per use.');
    await expect(pi.locator('[data-ov-row*=":ibx_"]')).toContainText('Billed as extra usage, not from your plan’s limits.', { timeout: 30_000 });
    await expect(pi.locator('.ib-u-track')).toHaveCount(0);
    await pi.first().scrollIntoViewIfNeeded();
    await shot(page, 'pi');
  } finally {
    for (const stop of stops) stop();
  }
});

test('an Antigravity too old to say asks for an update, and is asked nothing more', async ({ page }) => {
  // Its first read is the window's, so the older agy is there by then.
  const old = machine('Old', '');
  writeFakeAgy(old.bin, { version: '1.5.21' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${old.url}#accounts`);
  await expect(group(page).locator('[data-ov-row]')).toContainText('Update Antigravity to see its limits.', { timeout: 20_000 });
  await shot(page, 'old');
  expect([...new Set(fakeAgyCalls(old.bin))]).toEqual(['--version']);
});
