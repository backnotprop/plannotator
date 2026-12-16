/** Usage onboarding, from both sides of a real link. Only fake providers are on the test PATH.
 * Agent messages land through MCP. No sign-in is run, including by a setup button. */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeCodexLaunch, type FakeCodexLaunch } from '../helpers/fake-codex-launch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

import { fakeClaudeCalls, writeFakeClaude } from '../helpers/fake-claude-usage';
import { agyUsage, fakeAgyCalls, AGY_SIGNED_OUT, writeFakeAgy } from '../helpers/fake-agy-usage';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { openCodeBudget, writeFakeOpenCode } from '../helpers/fake-opencode-usage';
const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-usage-setup');
const CLOSED = 'http://127.0.0.1:9';
const after = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const limits = (primary: number, secondary: number) => ({
  limitId: 'codex',
  primary: { usedPercent: primary, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 62 * 60 },
  secondary: { usedPercent: secondary, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 },
  planType: 'plus',
});
interface Machine {
  root: string;
  bin: string;
  dataDir: string;
  env: Record<string, string>;
  url: string;
  codex: FakeCodexLaunch;
}
let studio: Machine;
let mini: Machine;

function cli(m: Machine, ...args: string[]) {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-first-usage-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'agents-home', '.codex'), { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true, fullPermissions: false } }));
  writeFileSync(join(dataDir, 'agents-home', '.codex', 'config.toml'), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');

  const codex = installFakeCodexLaunch(join(root, 'codex'), { login: 'none' });
  const here = name === 'Studio';
  const bin = writeFakeClaude(join(root, 'bin'), {
    main: {
      signedIn: {
        plan: here ? 'max' : 'pro',
        fiveHour: { pct: here ? 69 : 40, resetsAt: after(117) },
        sevenDay: { pct: here ? 67 : 23, resetsAt: after(3762) },
      },
    },
  });
  if (here) writeFakeOpenCode(bin, { signedOut: true });
  else writeFakeAgy(bin, { stdout: AGY_SIGNED_OUT });
  const m: Machine = {
    root,
    bin,
    dataDir,
    codex,
    url: '',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_TEST_LAUNCH_PATH: here ? bin : `${codex.bin}:${bin}:/usr/bin:/bin`,
      PLANNOTATOR_TEST_CLAUDE_DIR: bin,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
  rememberInboxOf(dataDir);
  m.url = cli(m, '--background');
  return m;
}

const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
async function shot(page: Page, name: string) {
  await page.mouse.move(1, 1);
  for (const colors of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: colors, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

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
  studio?.codex.endAll();
  mini?.codex.endAll();
  await removeInboxScratch();
});

/** A live Pi session on `m`, as Plannotator's Pi extension polls for it, until the returned call. */
function piSession(m: Machine, session: string, runs_on: { provider: string; name: string; signed_in: boolean }): () => void {
  const { port, token } = JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const started_at = Date.now();
  let going = true;
  void (async () => {
    while (going) {
      await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'pi', session, waitMs: 500, started_at, busy: false, idle_since: started_at, runs_on }),
      }).catch(() => null);
      await new Promise((done) => setTimeout(done, 50));
    }
  })();
  return () => {
    going = false;
  };
}

async function write(m: Machine, host: string, project: string) {
  const folder = scratchProject(join(m.root, 'src'), project);
  const response = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'send_message',
        arguments: {
          project_path: folder,
          agent_host: host,
          agent_session: 'ses-' + host,
          subject: project,
          body: 'Ready for review.',
        },
      },
    }),
  });
  expect(await response.text()).toContain('msg_');
}

async function open(page: Page, m: Machine) {
  await page.goto('about:blank');
  await page.goto(m.url + '#accounts');
  await page.locator('[data-accounts-page]').waitFor();
  await expect(page.locator('[data-ov-refresh]')).toBeEnabled({ timeout: 20000 });
}

async function pictures(page: Page, scene: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.locator('[data-accounts-page]').evaluate((el) => (el.scrollTop = 0));
    await shot(page, scene + '-' + width);
    expect
      .soft(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            Array.from(document.querySelectorAll('[data-usage-step]')).every((el) => el.scrollWidth <= el.clientWidth),
        ),
      )
      .toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
}

test('the experimental switch stays in Settings and readings replace setup on both computers', async ({ page }) => {
  test.setTimeout(210_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/accounts')) writes.push(r.url());
  });
  await write(studio, 'claude-code', 'Atlas');
  await write(studio, 'opencode', 'Workbench');
  await write(mini, 'codex', 'Reader');
  const step = (tool: string) => page.locator(`[data-usage-step^="${tool}:"]`);
  const row = (tool: string) => page.locator(`[data-ov-row^="${tool}:"]`);
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, studio);
  await expect(step('codex')).toContainText('Mini', { timeout: 20000 });
  await expect(step('opencode').locator('code')).toHaveText('/connect');
  await expect(step('claude-code')).toHaveCount(0);
  await expect(page.locator('[data-accounts-nav]').first()).toContainText('Set up');
  await pictures(page, 'first');
  await page.locator('.ib-uo-later').click();
  await page.reload();
  await expect(page.locator('.ib-uo-reopen')).toBeVisible();
  await expect(page.locator('[data-accounts-nav]').first()).not.toContainText('Set up');
  await pictures(page, 'later');
  await page.locator('.ib-uo-reopen').click();
  await expect(step('codex').locator('code')).toHaveText('codex login');
  await open(page, mini);
  await expect(step('opencode')).toContainText('Studio', { timeout: 20000 });
  await expect(step('claude-code')).toHaveCount(0);
  await expect(step('codex')).not.toContainText('Mini');
  await shot(page, 'reverse');
  expect(fakeClaudeCalls(studio.bin)).toEqual([]);
  expect(fakeClaudeCalls(mini.bin)).toEqual([]);

  // Only the person's press from the other end of the link enables the existing shared setting.
  await page.evaluate(() => { location.hash = '#settings/capabilities'; });
  const several = page.locator('[data-settings-accounts-switch]').getByRole('switch');
  await expect(several).toHaveAttribute('aria-checked', 'false');
  await several.click();
  await expect(several).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => { location.hash = '#accounts'; });
  await expect(page.locator('[data-ov-row="claude-code:self:1"]')).toContainText('40% used', { timeout: 20000 });
  await write(mini, 'antigravity', 'Notes');
  writeFakeAgy(mini.bin, { version: '1.5.21' });
  mini.codex.set({ rateLimits: limits(12, 28) });
  const stop = piSession(mini, '0199aaaa-0000-7000-8000-000000000001', { provider: 'openai-codex', name: 'ChatGPT Codex', signed_in: true });
  try {
    // Readers keep an answer for 30 seconds, even a signed-out one. Poll the page via its Refresh.
    const refreshUntil = async (ready: () => Promise<boolean>) => {
      await expect
        .poll(
          async () => {
            if (await ready()) return true;
            await page.locator('[data-ov-refresh]').click();
            await expect(page.locator('[data-ov-refresh]')).toBeEnabled();
            return ready();
          },
          { timeout: 60000, intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
    };
    await open(page, studio);
    await refreshUntil(
      async () =>
        (await row('claude-code').count()) === 2 &&
        (
          await step('antigravity')
            .innerText({ timeout: 1000 })
            .catch(() => '')
        ).includes('agy update') &&
        (await row('codex').allTextContents()).join('').includes('28% used'),
    );
    await expect(row('pi')).toContainText('Mini');
    await expect(step('codex')).toHaveCount(0);
    await expect(step('antigravity')).toContainText('Mini');
    await expect(row('antigravity')).toHaveCount(0);
    await pictures(page, 'partial');
    writeFakeOpenCode(studio.bin, { go: [8, 30, 41], budgets: [openCodeBudget({ resetsAt: Date.now() + 86400000 })] });
    writeFakeAgy(mini.bin, { stdout: agyUsage([{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.95, reset_time: after(61) }] }]) });
    await refreshUntil(async () => (await row('opencode').count()) === 1 && (await row('antigravity').count()) === 1 && (await page.locator('[data-usage-step]').count()) === 0);
    await expect(page.locator('[data-usage-step], .ib-uo-reopen')).toHaveCount(0);
    await pictures(page, 'done');
    await open(page, mini);
    await expect(row('opencode')).toContainText('Studio', { timeout: 20000 });
    await expect(row('claude-code')).toHaveCount(2);
    await expect(page.locator('[data-usage-step]')).toHaveCount(0);
    expect(fakeAgyCalls(mini.bin).every((call) => call === '--version' || call === 'usage --json')).toBe(true);
    expect(mini.codex.calls().filter((c) => c.event === 'cli' && c.argv[0] === 'login' && c.argv[1] !== 'status')).toEqual([]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    stop();
  }
});
