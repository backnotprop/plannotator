/**
 * Banked Codex limit resets in a real browser: two compiled Inboxes linked on loopback, Studio and Mini, each with a
 * stand-in `codex` of its own (tests/helpers/fake-codex-launch.ts). No real Codex runs and no real reset exists here.
 *
 * What only the full stack shows: one press on the Usage page uses one and the bars follow, a linked machine's is used
 * there and nowhere else, and a thread whose Codex stopped on its limit goes on with one press,
 * on the thread's own machine and from the linked one. PNGs land in .local/proof/inbox-limit-resets/.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeCodexLaunch, type FakeCodexLaunch, type FakeCodexLaunchState } from '../helpers/fake-codex-launch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-limit-resets');
const CLOSED = 'http://127.0.0.1:9';
const JAN_4 = Date.parse('2099-01-04T18:00:00Z') / 1000;

const limits = (primary: number, secondary: number) => ({ limitId: 'codex', primary: { usedPercent: primary, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 62 * 60 }, secondary: { usedPercent: secondary, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 }, planType: 'plus' });
const AT_LIMIT: FakeCodexLaunchState = { turnMs: 300, failTurn: "You've hit your usage limit.", usageLimit: true, rateLimits: limits(100, 64), resets: [JAN_4 + 86_400, JAN_4] };

interface Machine {
  root: string;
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
  const root = inboxScratch(`plannotator-limit-resets-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'agents-home', '.codex'), { recursive: true });
  mkdirSync(join(root, 'no-claude'), { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true, fullPermissions: false } }));
  writeFileSync(join(dataDir, 'agents-home', '.codex', 'config.toml'), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  const codex = installFakeCodexLaunch(join(root, 'codex'), AT_LIMIT);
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
      PLANNOTATOR_TEST_CLAUDE_DIR: join(root, 'no-claude'),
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
const consumed = (m: Machine) => m.codex.rpc('account/rateLimitResetCredit/consume').length;

/** A new Codex thread on `m`, from a press in its own window. */
async function codexThread(m: Machine, project: string, body: string): Promise<string> {
  const folder = scratchProject(join(m.root, 'src'), project);
  const said = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: `ses-${project}`, subject: project, body: 'Set up.' } } }),
  });
  const text = await said.text();
  const project_id = (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { project: { id: string } } } }).result.structuredContent.project.id;
  const { serverSession } = (await (await fetch(`${base(m)}/api/inbox/health`)).json()) as { serverSession: string };
  const sent = await fetch(`${base(m)}/api/inbox/messages`, { method: 'POST', headers: { Origin: base(m), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, to: { launch: { agent: 'codex', project_id } }, body, idempotency_key: `resets-${project}`, thread_name: body.replace('.', '') }) });
  expect(sent.status, await sent.clone().text()).toBe(200);
  return ((await sent.json()) as { thread_id: string }).thread_id;
}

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

test('a thread whose Codex stopped on its limit: one press uses a reset and sends the message again; when the reset fails nothing is sent and the line says why', async ({ page }) => {
  test.setTimeout(120_000);
  const thread = await codexThread(studio, 'harbor', 'Finish the download page.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${mini.url}#thread=${thread}`);
  const run = page.locator('[data-run="waiting_limit"]');
  await expect(run.locator('[data-limit-resets]')).toHaveText('Uses 1 of 2 resets · First reset expires Jan 4', { timeout: 40_000 });
  await expect(run.locator('[data-limit-reset-use]')).toHaveText('Reset and go on with 1 agent');
  await expect(run.locator('[data-run-retry]')).toBeVisible();
  await shot(page, 'thread');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(run.locator('[data-limit-reset-use]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'thread-phone');
  await page.setViewportSize({ width: 1440, height: 900 });

  // Codex refuses it: none used, nothing sent.
  const sent = () => studio.codex.rpc('turn/start').length;
  const before = sent();
  studio.codex.set({ ...AT_LIMIT, consume: 'nothingToReset' });
  await run.locator('[data-limit-reset-use]').click();
  await expect(run.locator('[data-limit-reset-said]')).toHaveText('There’s nothing to reset now, so none was used.', { timeout: 20_000 });
  await expect(run.locator('[data-limit-reset-use]')).toBeEnabled();
  expect(sent()).toBe(before);
  await shot(page, 'thread-not-used');

  // Slow enough to see both buttons off while it runs.
  studio.codex.set({ ...AT_LIMIT, failTurn: null, turnMs: 4_000, consumeMs: 1_500 });
  await run.locator('[data-limit-reset-use]').dblclick();
  await expect(run.locator('[data-limit-reset-use]')).toHaveText('Resetting…');
  await expect(run.locator('[data-limit-reset-use]')).toBeDisabled();
  await expect(run).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(sent, { timeout: 10_000 }).toBe(before + 1);
  expect(studio.codex.turnTexts().at(-1)).toContain('Finish the download page.');
  // One refused, one used: the double press asked once.
  expect([consumed(studio), consumed(mini)]).toEqual([2, 0]);
  // The line itself may be hidden: the thread's foot says that it works.
  await expect(page.locator('[data-run="working"]')).toBeAttached();
  await shot(page, 'thread-going-on');
  await expect(page.locator('[data-run]')).toHaveCount(0, { timeout: 20_000 });
  expect(sent()).toBe(before + 1);
});

test("the Usage page: each computer's own resets; a press on the linked one's uses one there, and its bars follow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studio.url}#accounts`);
  const own = page.locator('[data-ov-row="codex:self:main"]');
  const far = page.locator('[data-ov-tool="codex"] [data-ov-row]', { hasText: 'Mini' });
  // Just reset: nothing to win back, so no button to waste the other one.
  await expect(own.locator('[data-limit-resets]')).toContainText('1 reset · Use by Jan 5 · Available at 10% used', { timeout: 20_000 });
  await expect(own.locator('[data-limit-reset-use]')).toHaveCount(0);
  await expect(far.locator('[data-limit-reset-use]')).toHaveText('Reset now, 1 of 2', { timeout: 30_000 });
  await expect(far).toContainText('100% used');
  await shot(page, 'usage');
  await page.setViewportSize({ width: 390, height: 844 });
  await far.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'usage-phone');
  await page.setViewportSize({ width: 1440, height: 900 });

  await far.locator('[data-limit-reset-use]').click();
  await expect(far.locator('[data-limit-reset-said]')).toHaveText('Reset used. 1 left.', { timeout: 30_000 });
  await expect(far).not.toContainText('100% used');
  expect([consumed(studio), consumed(mini)]).toEqual([2, 1]);
  await shot(page, 'usage-used');
});

test("a linked computer's stopped thread offers that computer's resets, from this one", async ({ page }) => {
  test.setTimeout(120_000);
  rmSync(join(mini.codex.bin, 'used.json'), { force: true });
  const thread = await codexThread(mini, 'fjord', 'Write the release notes.');
  await codexThread(mini, 'cliff', 'Check the changelog.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${studio.url}#thread=${thread}`);
  const run = page.locator('[data-run="waiting_limit"]');
  // Mini's Inbox keeps an answer for 30 s, so the read after the failure may still be the one before it.
  await expect(run).toBeVisible({ timeout: 40_000 });
  await expect(async () => {
    await page.reload();
    await expect(run.locator('[data-limit-reset-use]')).toHaveText('Reset and go on with 2 agents', { timeout: 15_000 });
  }).toPass({ timeout: 70_000 });
  await shot(page, 'linked-two-wait');
  // Mini's one minute ago: its Inbox holds a second reset back for 30 s, which has passed by now.
  const before = mini.codex.rpc('turn/start').length;
  mini.codex.set({ ...AT_LIMIT, failTurn: null });
  await run.locator('[data-limit-reset-use]').click();
  await expect(run).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => mini.codex.rpc('turn/start').length, { timeout: 20_000 }).toBe(before + 2);
  const resumed = mini.codex.turnTexts().slice(-2);
  for (const words of ['Write the release notes.', 'Check the changelog.']) expect(resumed.filter(text => text.includes(words))).toHaveLength(1);
  await expect(page.locator('[data-inbox-toast]').filter({ hasText: /Codex has room again.*2 agents went on/ })).toBeVisible({ timeout: 18_000 });
  await shot(page, 'linked-two-resumed');
  expect([consumed(studio), consumed(mini)]).toEqual([2, 2]);
});
