/**
 * "Waiting on …" (docs/agent-guides/inbox-launch.md, "Waiting on background work"), in a real browser against two
 * compiled Inboxes on loopback, linked both ways through the real CLI pairing. On Studio a Codex thread (the fake
 * `codex app-server`) runs a command in a background terminal that outlives its turn; a coordinator on Studio adopted
 * that thread. With "What the agent is doing" on (Settings → Rows), the turn over and the command still running, the thread's row and the coordinator's Threads panel
 * say what the agent waits on and for how long, on Studio and on Laptop alike; the command exits and the
 * line goes from both windows by itself. A Codex thread of Laptop's own says the same on Studio. A Claude Code thread (the fake `claude`) is a plain row of the list: its turn's
 * background work comes through the Stop hook its own settings file names, run here as Claude Code runs it.
 * Then the switch: a linked computer's rows follow this window's Inbox, whatever the other one's is set to, both ways,
 * and with PLANNOTATOR_E2E_OLDER_BINARY naming a release from before the switch (0.29.56) as the other computer.
 *
 * Pictures (taken before each check, so a build without the line still leaves its pictures): desktop and phone, in
 * PLANNOTATOR_WAITING_ON_SHOTS or .local/test-results/waiting-on/. Made-up projects only. Build the binary first.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { installFakeCodexLaunch, type FakeCodexLaunch } from '../helpers/fake-codex-launch';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_WAITING_ON_SHOTS ?? join(repo, '.local/test-results/waiting-on'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLDER_BINARY) : null;
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-studio-release';
const WAITING = /^Waiting on bun run test:e2e --shard 2( · \d+ min)?$/;

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  binary: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let codex: FakeCodexLaunch;
let laptopCodex: FakeCodexLaunch;
let miniCodex: FakeCodexLaunch | undefined;
let claude: FakeClaude;
let context: BrowserContext;
const errors: string[] = [];
let folder = '';
let chat = '';
let worker = '';
let plain = '';
/** Laptop's own Codex thread, seen on Studio: the other way round. */
let far = '';

function machine(name: string, runs = binary): Machine & { claude: FakeClaude } {
  const root = inboxScratch(`plannotator-waiting-on-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxRows: ['smallNames', 'agentDoing'], inboxLaunch: { enabled: true, fullPermissions: false } }));
  // A sandboxed Inbox finds agents only on the launch PATH named below, their home in its data folder.
  const home = join(dataDir, 'agents-home');
  for (const dir of ['.codex', '.claude']) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const made = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'The download page build is running in the background.' } });
  return {
    claude: made,
    name,
    root,
    dataDir,
    binary: runs,
    id: '',
    url: '',
    env: {
      // Only the fakes and the system's own tools: never an agent installed on the machine running the spec.
      PATH: `${bin}:${join(root, 'codex', 'bin')}:/usr/bin:/bin`,
      HOME: root,
      SHELL: made.shell,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:${join(root, 'codex', 'bin')}:/usr/bin:/bin`,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(m.binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

/** An agent writes a new thread (its `send_message`), on Studio unless said. */
async function say(session: string, subject: string, body: string, m: Machine = studio, project_path = folder): Promise<string> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path, agent_host: 'claude-code', agent_session: session, subject, body } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
}

/** A press in a machine's own window (its Origin and page session), Studio's unless said. */
async function press(path: string, body: Record<string, unknown>, m: Machine = studio): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(m, '/api/inbox/health');
  const res = await fetch(`${base(m)}${path}`, { method: 'POST', headers: { Origin: base(m), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Record<string, any>;
}

/** A machine's list row for a thread, as its window's read gives it (a linked machine's rows too). */
async function rowOf(thread: string, m: Machine = studio): Promise<Record<string, any> | null> {
  const list = await read<{ sections: { threads: Record<string, any>[] }[] }>(m, '/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1');
  for (const section of list.sections ?? []) for (const row of section.threads ?? []) if (row.thread_id === thread) return row;
  return null;
}

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
async function shot(page: Page, name: string): Promise<void> {
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await settled(page);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const listRow = (page: Page, thread = plain) => page.locator(`.ib-lbody [data-thread-id="${thread}"]`);

/** Claude Code's Stop, as it runs it: the launch's own hook command, with the settings file's env and the event on stdin. */
function claudeStops(background_tasks: object[]): void {
  const settings = claude.starts()[0]!.settings as { env: Record<string, string>; hooks: { Stop: { hooks: { command: string }[] }[] } };
  const ran = spawnSync('/bin/sh', ['-c', settings.hooks.Stop[0]!.hooks[0]!.command], { env: { ...studio.env, ...settings.env }, input: JSON.stringify({ hook_event_name: 'Stop', background_tasks }), encoding: 'utf8', timeout: 20_000 });
  expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, '', '']);
}
const panelRow = (page: Page) => page.locator(`[data-coordinator-list] [data-co-row="${worker}"]`);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  const main = machine('Studio');
  claude = main.claude;
  studio = main;
  laptop = machine('Laptop');
  codex = installFakeCodexLaunch(join(studio.root, 'codex'), { turnMs: 800 });
  laptopCodex = installFakeCodexLaunch(join(laptop.root, 'codex'), { turnMs: 800 });
  await start(studio);
  await start(laptop);
  link(studio, laptop);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(laptop, '/api/inbox/machines')).machines.find((m) => m.id === studio.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(studio.root, 'src'), 'harbor');
  chat = await say(CHAT_SESSION, 'Release week', 'The e2e run for 4.2 is going; I will tell you here when it is green.');
  await expect.poll(async () => (await rowOf(chat))?.project?.id ?? null, { timeout: 15_000 }).not.toBeNull();
  const project = (await rowOf(chat))!.project.id as string;
  await press('/api/inbox/coordinators', { thread_id: chat, name: 'Release week' });
  // The Codex thread: its turn starts the e2e run in a background terminal and ends while the run goes on.
  worker = (await press('/api/inbox/messages', { to: { launch: { agent: 'codex', project_id: project } }, body: 'Run the e2e suite. BACKGROUND', idempotency_key: 'waiting-on-start', thread_name: 'Harbor e2e run' })).thread_id;
  writeFileSync(join(studio.dataDir, 'agents-home', '.claude.json'), JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } }));
  plain = (await press('/api/inbox/messages', { to: { launch: { agent: 'claude-code', project_id: project } }, body: 'Build the download page.', idempotency_key: 'waiting-on-claude', thread_name: 'Harbor download page' })).thread_id;
  const fjord = await say('ses-laptop', 'Fjord', 'Set up.', laptop, scratchProject(join(laptop.root, 'src'), 'fjord'));
  await expect.poll(async () => (await rowOf(fjord, laptop))?.project?.id ?? null, { timeout: 15_000 }).not.toBeNull();
  far = (await press('/api/inbox/messages', { to: { launch: { agent: 'codex', project_id: (await rowOf(fjord, laptop))!.project.id } }, body: 'Run the e2e suite. BACKGROUND', idempotency_key: 'waiting-on-far', thread_name: 'Fjord e2e run' }, laptop)).thread_id;
  const adopted = await fetch(`${base(studio)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, verb: 'adopt', thread: worker }) });
  expect(adopted.status, await adopted.clone().text()).toBe(200);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
});

test.afterAll(async () => {
  try {
    await context?.close();
    claude?.stopAll();
    for (const fake of [codex, laptopCodex, miniCodex]) for (const s of fake?.starts() ?? []) if (fake.alive(s.pid)) process.kill(s.pid, 'SIGKILL'); // inbox-guard: own child (the fake codex)
  } finally {
    await removeInboxScratch();
  }
});

test("its turn over with the e2e run still going: the rows and the coordinator's Threads panel say what it waits on, on Studio and on the linked Laptop", async () => {
  test.setTimeout(120_000);
  // The turn ended (Codex's turn/completed) while the background command has not (no item/completed yet).
  await expect.poll(async () => codex.rpc('turn/start').length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await rowOf(worker))?.run ?? null, { timeout: 30_000 }).toBeNull();
  await expect.poll(async () => { const row = await rowOf(plain); return !!row && !row.run && claude.starts().length > 0; }, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => { const row = await rowOf(far, laptop); return !!row && !row.run && laptopCodex.rpc('turn/start').length > 0; }, { timeout: 30_000 }).toBe(true);
  // A build without the hook has none to run: its pictures are still taken, and the checks below fail.
  if ((claude.starts()[0]!.settings as { hooks?: { Stop?: unknown } }).hooks?.Stop) claudeStops([{ id: 'b1', type: 'shell', status: 'running', description: 'Build the download page', command: 'bun run build' }]);
  const open = async (url: string) => {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    return page;
  };
  // The coordinator's chat with its Threads panel, on its own machine and on the linked one.
  const studioPanel = await open(`${studio.url}#thread=${chat}`);
  const laptopPanel = await open(`${laptop.url}#thread=${chat}`);
  for (const [page, name] of [[studioPanel, '01-studio-threads-panel'], [laptopPanel, '02-laptop-threads-panel']] as const) {
    await expect(panelRow(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shot(page, name);
  }
  // Each machine's list: the Claude Code thread on Studio and the Codex thread on Laptop, rows in both.
  const studioPage = await open(studio.url);
  const laptopPage = await open(laptop.url);
  for (const [page, name] of [[studioPage, '03-studio-list'], [laptopPage, '04-laptop-list']] as const) {
    await expect(listRow(page)).toBeVisible({ timeout: 30_000 });
    await expect(listRow(page, far)).toBeVisible({ timeout: 30_000 });
    await shot(page, name);
  }
  // A phone: the list, the Claude Code thread a plain row in it.
  const phone = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const phonePage = await phone.newPage();
  await phonePage.goto(studio.url);
  await expect(listRow(phonePage)).toBeVisible({ timeout: 30_000 });
  await shot(phonePage, '05-phone-list');

  // The checks: Studio's read, both windows' words.
  expect((await rowOf(worker))?.waiting_on).toMatchObject({ what: 'bun run test:e2e --shard 2', more: 0 });
  await expect.poll(async () => (await rowOf(worker, laptop))?.waiting_on?.what ?? null, { timeout: 20_000 }).toBe('bun run test:e2e --shard 2');
  for (const page of [studioPanel, laptopPanel]) await expect(panelRow(page).locator('[data-co-waiting]')).toHaveText(WAITING, { timeout: 20_000 });

  // The Claude Code thread's plain row, on both machines and the phone.
  for (const page of [studioPage, laptopPage, phonePage]) await expect(listRow(page)).toContainText('Waiting', { timeout: 20_000 });
  expect((await rowOf(plain, laptop))?.waiting_on).toMatchObject({ what: 'Build the download page', more: 0 });
  // The phone's row names the job, seen and not only spoken.
  await expect(listRow(phonePage).locator('.ib-waiton')).toBeVisible();
  await expect(listRow(phonePage).locator('.ib-waiton')).toContainText('Waiting on Build the download page');
  // Laptop's own thread, the same on Studio.
  for (const [page, m] of [[laptopPage, laptop], [studioPage, studio]] as const) {
    await expect(listRow(page, far)).toContainText('Waiting on bun run test:e2e --shard 2', { timeout: 20_000 });
    expect((await rowOf(far, m))?.waiting_on).toMatchObject({ what: 'bun run test:e2e --shard 2' });
  }
  laptopCodex.set({ turnMs: 800, backgroundDone: true });
  for (const page of [laptopPage, studioPage]) await expect(listRow(page, far)).not.toContainText('Waiting on', { timeout: 20_000 });
  claudeStops([]);
  for (const page of [studioPage, laptopPage]) await expect(listRow(page)).not.toContainText('Waiting', { timeout: 20_000 });

  // The run exits: the line goes from both windows with no reload.
  codex.set({ turnMs: 800, backgroundDone: true });
  for (const page of [studioPanel, laptopPanel]) await expect(panelRow(page).locator('[data-co-waiting]')).toHaveCount(0, { timeout: 20_000 });
  expect((await rowOf(worker))?.waiting_on).toBeUndefined();
  await expect.poll(async () => (await rowOf(worker, laptop))?.waiting_on ?? null, { timeout: 20_000 }).toBeNull();
  await shot(laptopPanel, '06-laptop-run-done');
  await phone.close();
  expect(errors).toEqual([]);
});

const look = async (m: Machine, rows: string[]) => expect((await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows, notifications: { dismissed: true } }) })).ok).toBe(true);
const DOING = /Working|Waiting on/;

/** `viewer`'s window with a waiting and a working thread of `home`'s: off by default, on with its own switch, never by `home`'s. */
async function followsViewer(viewer: Machine, home: Machine, fake: FakeCodexLaunch, project: string, homeHasSwitch = true): Promise<void> {
  const launch = async (body: string, name: string) => (await press('/api/inbox/messages', { to: { launch: { agent: 'codex', project_id: project } }, body, idempotency_key: `follows-${name}`, thread_name: name }, home)).thread_id as string;
  await look(viewer, ['smallNames']);
  if (homeHasSwitch) await look(home, ['smallNames', 'agentDoing']);
  fake.set({ turnMs: 800, backgroundDone: false });
  const waits = await launch('Run the e2e suite. BACKGROUND', `${home.name} waits`);
  await expect.poll(async () => (await rowOf(waits, viewer))?.waiting_on?.what ?? null, { timeout: 30_000 }).toBe('bun run test:e2e --shard 2');
  fake.set({ turnMs: 600_000, backgroundDone: false });
  const works = await launch('Write the release notes.', `${home.name} works`);
  await expect.poll(async () => (await rowOf(works, viewer))?.run ?? null, { timeout: 30_000 }).toBe('working');

  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(viewer.url);
  for (const id of [waits, works]) {
    await expect(listRow(page, id)).toBeVisible({ timeout: 30_000 });
    await expect(listRow(page, id)).not.toContainText(DOING);
  }
  await page.screenshot({ path: join(shots, `07-${viewer.name}-sees-${home.name}-off.png`) });
  if (homeHasSwitch) await look(home, ['smallNames']);
  await look(viewer, ['smallNames', 'agentDoing']);
  await expect(listRow(page, waits)).toContainText('Waiting on bun run test:e2e --shard 2');
  await expect(listRow(page, works)).toContainText('Working');
  await page.screenshot({ path: join(shots, `08-${viewer.name}-sees-${home.name}-on.png`) });
  await look(viewer, ['smallNames']);
  for (const id of [waits, works]) await expect(listRow(page, id)).not.toContainText(DOING);
  await page.close();
  expect(errors).toEqual([]);
}

test("a linked computer's rows follow this window's switch, whatever the other's is, both ways", async () => {
  test.setTimeout(180_000);
  await followsViewer(studio, laptop, laptopCodex, (await rowOf(far, laptop))!.project.id);
  await followsViewer(laptop, studio, codex, (await rowOf(chat))!.project.id);
});

test('an older Inbox on the other computer: its rows follow this window too, and its own window still draws both computers', async () => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, a release from before the switch (v0.29.56)');
  test.setTimeout(180_000);
  const mini = machine('Mini', older!);
  writeFileSync(join(mini.dataDir, 'config.json'), JSON.stringify({ inboxRows: ['smallNames'], inboxLaunch: { enabled: true, fullPermissions: false } }));
  miniCodex = installFakeCodexLaunch(join(mini.root, 'codex'), { turnMs: 800 });
  await start(mini);
  link(studio, mini);
  const own = await say('ses-mini', 'Tern', 'Set up.', mini, scratchProject(join(mini.root, 'src'), 'tern'));
  await expect.poll(async () => (await rowOf(own, mini))?.project?.id ?? null, { timeout: 15_000 }).not.toBeNull();
  await followsViewer(studio, mini, miniCodex, (await rowOf(own, mini))!.project.id, false);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(mini.url);
  for (const id of [own, plain]) await expect(listRow(page, id)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: join(shots, '09-older-Mini-own-window.png') });
  expect(errors).toEqual([]);
});
