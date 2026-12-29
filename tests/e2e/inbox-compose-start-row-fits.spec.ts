/**
 * New message's To line fits its dialog when a new session starts in a long-named project with Swarm on (the owner,
 * 2026-12-17: "the model picker goes outside of the window with a long repo name and swarm on"). The agent's name, Add
 * an agent, the Swarm badge, "in", the folder and the model button all stay inside the dialog, and the folder's name is
 * what is cut, with "…". On a linked computer "· Mac mini" is never cut. With OpenCode's long default model, that
 * model's name is cut too.
 *
 * The compiled Inboxes "MacBook" and "Mac mini" each run in their own scratch HOME and data dir under the test sandbox,
 * linked through the real CLI pairing over loopback, with the fake `claude` (and on MacBook the fake `opencode`) on
 * the launch PATH only. Build the binary first (see inbox.spec.ts). COMPOSE_START_ROW_SHOTS: where to write PNGs of
 * the row (none when unset).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { installFakeOpenCodeLaunch } from '../helpers/fake-opencode-launch';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.COMPOSE_START_ROW_SHOTS ? resolve(process.env.COMPOSE_START_ROW_SHOTS) : null;
const CLOSED = 'http://127.0.0.1:9';
const SEEN = { shownAt: '2026-10-01T10:00:00.000Z' };
const HERE_PROJECT = 'northwind-reconciliation-ledger-service';
const MINI_PROJECT = 'acme-settlement-reconciliation-worker';
const LONG_MODEL = 'qwen2.5-coder-32b-instruct-q8_0-long-context';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  fake: FakeClaude;
  id: string;
  url: string;
}

let macbook: Machine;
let mini: Machine;
let page: Page;

function machine(name: string): Machine {
  const root = inboxScratch(`start-row-${name.replace(/\W/g, '').toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Nothing here may reach the system's Tailscale.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const fake = installFakeClaude({ bin: join(root, 'fakes'), state: join(root, 'fake-claude') });
  // Launch and Swarm on. The Swarm tip counts as seen and never covers the row.
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { swarm: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN, swarm_tip: SEEN } }));
  markTourDecided(dataDir);
  // Plannotator's Claude Code plugin on in the sandbox's agent home: launch needs its mod.
  mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${join(root, 'fakes')}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: CLOSED,
  };
  return { name, root, dataDir, env, fake, id: '', url: '' };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${base(m)}${path}`)).json()) as Record<string, unknown>;

/** An agent writes from a git repository named `name`, which makes it one of `m`'s projects. */
async function projectOn(m: Machine, name: string): Promise<void> {
  // In the agents' home: OpenCode's default is named only for a project there.
  const folder = join(m.dataDir, 'agents-home', 'src', 'acme-financial-platform', name);
  mkdirSync(folder, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { PATH: process.env.PATH ?? '', HOME: m.root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const root = realpathSync(folder);
  const response = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'The ledger closes again.', project_path: root, agent_session: `ses-${m.name.replace(/\W/g, '')}`, agent_host: 'claude-code' } } }),
  });
  expect(response.status).toBe(200);
  await response.text();
}

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  macbook = machine('MacBook');
  mini = machine('Mac mini');
  // MacBook's OpenCode names a long default model.
  mkdirSync(join(macbook.dataDir, 'agents-home', '.config', 'opencode'), { recursive: true });
  writeFileSync(join(macbook.dataDir, 'agents-home', '.config', 'opencode', 'opencode.json'), JSON.stringify({ plugins: ['@plannotator/opencode'] }));
  const opencode = installFakeOpenCodeLaunch(join(macbook.root, 'opencode'), { models: [{ providerID: 'opencode', id: LONG_MODEL, variants: ['low', 'high'] }], defaultModel: { providerID: 'opencode', id: LONG_MODEL } });
  macbook.env.PLANNOTATOR_TEST_LAUNCH_PATH = `${join(macbook.root, 'fakes')}:${opencode.bin}:/usr/bin:/bin`;
  for (const m of [macbook, mini]) {
    const run = cli(m, '--background');
    rememberInboxOf(m.dataDir);
    expect(run.status, run.err).toBe(0);
    m.url = run.out.trim();
    m.id = String((await getJson(m, '/api/inbox/health')).inbox_id);
    await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  }
  await projectOn(macbook, HERE_PROJECT);
  await projectOn(mini, MINI_PROJECT);
  const offered = cli(mini, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(macbook, 'link', offered.out.trim(), '--address', base(mini), '--back', base(macbook));
  expect(linked.status, linked.err).toBe(0);
  await expect.poll(async () => JSON.stringify(await getJson(macbook, '/api/inbox/machines')).includes('"online"'), { timeout: 30_000 }).toBe(true);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
  page = await context.newPage();
  await page.addLocatorHandler(page.locator('[data-dialog="agent-note"]'), async (note) => {
    await note.getByRole('button', { name: 'Not now' }).click();
  });
});

test.afterAll(async () => {
  for (const m of [macbook, mini]) m?.fake.stopAll();
  await removeInboxScratch();
});

const dialog = () => page.locator('dialog[data-compose]');

async function startTo(agent: 'claude-code' | 'opencode'): Promise<void> {
  await page.goto(macbook.url);
  await page.locator('[data-window-strip] [data-open-compose]').click();
  await dialog().locator('[data-compose-to]').click();
  await dialog().locator(`[data-compose-start="${agent}"]`).first().click();
}

/** The To row's fit, checked; `shot` names its PNG. The desktop dialog is always 680 px wide: under 720 px New message is the phone's sheet. */
async function expectFits(shot: string, cut: boolean): Promise<void> {
  const d = dialog();
  await expect(d.locator('[data-swarm-badge]')).toBeVisible();
  await d.getByRole('textbox', { name: 'Message' }).blur();
  const fit = await d.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const row = el.querySelector('.ib-cp-to')!.getBoundingClientRect();
    const model = el.querySelector('[data-compose-choice]')!.getBoundingClientRect();
    const folder = el.querySelector('[data-compose-folder]')!.getBoundingClientRect();
    const name = el.querySelector('[data-compose-folder] > bdi')!;
    return { row, boxRight: box.right, modelLeft: model.left, modelRight: model.right, folderRight: folder.right, nameCut: name.scrollWidth > name.clientWidth };
  });
  expect(fit.row.right).toBeLessThanOrEqual(fit.boxRight);
  expect(fit.modelRight).toBeLessThanOrEqual(fit.row.right);
  expect(fit.folderRight).toBeLessThanOrEqual(fit.modelLeft);
  expect(fit.nameCut).toBe(cut);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${shot}.png`), clip: { x: fit.row.left - 16, y: fit.row.top - 16, width: fit.row.width + 140, height: fit.row.height + 80 } });
  }
}

test("Claude Code in a long-named project here: the To line stays inside the dialog", async () => {
  await startTo('claude-code');
  await expect(dialog().locator('[data-compose-folder]')).toContainText(HERE_PROJECT);
  await expect(dialog().locator('[data-compose-choice]')).toHaveText('Default model');
  await expectFits('start-row', false);
});

test("Claude Code in a long-named project on a linked computer: the name is cut, \"· Mac mini\" stays whole", async () => {
  await startTo('claude-code');
  const d = dialog();
  // The menu lists Mac mini's project once MacBook has read Mac mini's projects.
  const option = page.locator(`[data-compose-folder-option][data-compose-folder-machine="${mini.id}"]`).filter({ hasText: MINI_PROJECT });
  await expect
    .poll(async () => {
      await d.locator('[data-compose-folder]').click();
      const has = await option.count();
      if (!has) await page.keyboard.press('Escape');
      return has;
    }, { timeout: 20_000 })
    .toBe(1);
  await option.click();
  const machineName = d.locator(`[data-compose-folder] [data-compose-machine="${mini.id}"]`);
  await expect(machineName).toHaveText('· Mac mini');
  expect(await machineName.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(d.locator('[data-compose-choice]')).toHaveText('Default model');
  await expectFits('start-row-linked', false);
});

test('OpenCode with a long default model: the To line stays inside the dialog', async () => {
  await startTo('opencode');
  await expect(dialog().locator('[data-compose-folder]')).toContainText(HERE_PROJECT);
  await expect(dialog().locator('[data-compose-choice]')).toHaveText(`Default (${LONG_MODEL})`, { timeout: 20_000 });
  await expectFits('start-row-long-model', true);
});
