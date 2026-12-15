/**
 * "Waiting on …" (docs/agent-guides/inbox-launch.md, "Waiting on background work"), in a real browser against two
 * compiled Inboxes on loopback, linked both ways through the real CLI pairing. On Studio a Codex thread (the fake
 * `codex app-server`) runs a command in a background terminal that outlives its turn; a coordinator on Studio adopted
 * that thread. With the turn over and the command still running, the thread's row, the coordinator's Threads panel and
 * its folded rows say what the agent waits on and for how long, on Studio and on Laptop alike; the command exits and the
 * line goes from both windows by itself. A Codex thread of Laptop's own says the same on Studio. A Claude Code thread (the fake `claude`) is a plain row of the list: its turn's
 * background work comes through the Stop hook its own settings file names, run here as Claude Code runs it.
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
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-studio-release';
const WAITING = /^Waiting on bun run test:e2e --shard 2( · \d+ min)?$/;

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let codex: FakeCodexLaunch;
let laptopCodex: FakeCodexLaunch;
let claude: FakeClaude;
let context: BrowserContext;
const errors: string[] = [];
let folder = '';
let chat = '';
let worker = '';
let plain = '';
/** Laptop's own Codex thread, seen on Studio: the other way round. */
let far = '';
let coordinator = '';

function machine(name: string): Machine & { claude: FakeClaude } {
  const root = inboxScratch(`plannotator-waiting-on-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true, fullPermissions: false } }));
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'config.toml'), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  // The Inbox reads its PATH from a login shell it starts with a minimal one: the stand-in names the fakes' folders.
  const made = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'The download page build is running in the background.' } });
  made.setLoginExports({ PATH: `${join(root, 'codex', 'bin')}:/usr/bin:/bin` });
  return {
    claude: made,
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      // Only the fakes and the system's own tools: never an agent installed on the machine running the spec.
      PATH: `${bin}:${join(root, 'codex', 'bin')}:/usr/bin:/bin`,
      HOME: root,
      SHELL: made.shell,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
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
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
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
const folded = (page: Page) => page.locator(`[data-co-inbox="${coordinator}"] [data-co-child="${worker}"]`);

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
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(laptop, '/api/inbox/machines')).machines.find((m) => m.id === studio.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(studio.root, 'src'), 'harbor');
  chat = await say(CHAT_SESSION, 'Release week', 'The e2e run for 4.2 is going; I will tell you here when it is green.');
  await expect.poll(async () => (await rowOf(chat))?.project?.id ?? null, { timeout: 15_000 }).not.toBeNull();
  const project = (await rowOf(chat))!.project.id as string;
  coordinator = (await press('/api/inbox/coordinators', { thread_id: chat, name: 'Release week' })).coordinator.id;
  // The Codex thread: its turn starts the e2e run in a background terminal and ends while the run goes on.
  worker = (await press('/api/inbox/messages', { to: { launch: { agent: 'codex', project_id: project } }, body: 'Run the e2e suite. BACKGROUND', idempotency_key: 'waiting-on-start', thread_name: 'Harbor e2e run' })).thread_id;
  writeFileSync(join(studio.root, '.claude.json'), JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } }));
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
    for (const fake of [codex, laptopCodex]) for (const s of fake?.starts() ?? []) if (fake.alive(s.pid)) process.kill(s.pid, 'SIGKILL'); // inbox-guard: own child (the fake codex)
  } finally {
    await removeInboxScratch();
  }
});

test("its turn over with the e2e run still going: the row, the coordinator's Threads panel and its folded row say what it waits on, on Studio and on the linked Laptop", async () => {
  test.setTimeout(120_000);
  // The turn ended (Codex's turn/completed) while the background command has not (no item/completed yet).
  await expect.poll(async () => codex.rpc('turn/start').length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await rowOf(worker))?.run ?? null, { timeout: 30_000 }).toBeNull();
  await expect.poll(async () => { const row = await rowOf(plain); return !!row && !row.run && claude.starts().length > 0; }, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => { const row = await rowOf(far, laptop); return !!row && !row.run && laptopCodex.rpc('turn/start').length > 0; }, { timeout: 30_000 }).toBe(true);
  // A build without the hook has none to run: its pictures are still taken, and the checks below fail.
  if ((claude.starts()[0]!.settings as { hooks?: { Stop?: unknown } }).hooks?.Stop) claudeStops([{ id: 'b1', type: 'shell', status: 'running', description: 'Build the download page', command: 'bun run build' }]);
  const studioPage = await context.newPage();
  studioPage.on('pageerror', (error) => errors.push(error.message));
  const laptopPage = await context.newPage();
  laptopPage.on('pageerror', (error) => errors.push(error.message));

  // Studio's window: the coordinator's chat with its Threads panel.
  await studioPage.goto(`${studio.url}#thread=${chat}`);
  await expect(panelRow(studioPage)).toBeVisible({ timeout: 30_000 });
  await studioPage.waitForTimeout(1500);
  await shot(studioPage, '01-studio-threads-panel');
  // Studio's list: the coordinator's entry, opened, with the thread folded under it.
  await studioPage.goto(studio.url);
  await studioPage.locator(`[data-co-inbox="${coordinator}"] .ib-co-inbox-head [aria-expanded]`).click({ timeout: 30_000 });
  await expect(folded(studioPage)).toBeVisible({ timeout: 20_000 });
  await shot(studioPage, '02-studio-list-folded');
  // Laptop's window: Studio's coordinator and its thread, as a linked machine shows them.
  await laptopPage.goto(laptop.url);
  await laptopPage.locator(`[data-co-inbox="${coordinator}"] .ib-co-inbox-head [aria-expanded]`).click({ timeout: 30_000 });
  await expect(folded(laptopPage)).toBeVisible({ timeout: 20_000 });
  await shot(laptopPage, '03-laptop-list-folded');
  // A phone: the list, the Claude Code thread a plain row in it.
  const phone = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const phonePage = await phone.newPage();
  await phonePage.goto(studio.url);
  await expect(listRow(phonePage)).toBeVisible({ timeout: 30_000 });
  await shot(phonePage, '04-phone-list');

  // The checks: Studio's read, both windows' words.
  expect((await rowOf(worker))?.waiting_on).toMatchObject({ what: 'bun run test:e2e --shard 2', more: 0 });
  await expect.poll(async () => (await rowOf(worker, laptop))?.waiting_on?.what ?? null, { timeout: 20_000 }).toBe('bun run test:e2e --shard 2');
  await studioPage.goto(`${studio.url}#thread=${chat}`);
  await expect(panelRow(studioPage).locator('[data-co-waiting]')).toHaveText(WAITING, { timeout: 20_000 });
  await studioPage.goto(studio.url);
  await studioPage.locator(`[data-co-inbox="${coordinator}"] .ib-co-inbox-head [aria-expanded]`).click();
  await expect(folded(studioPage).locator('[data-co-waiting]')).toHaveText(WAITING, { timeout: 20_000 });
  await expect(folded(laptopPage).locator('[data-co-waiting]')).toHaveText(WAITING, { timeout: 20_000 });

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
  await expect(folded(studioPage).locator('[data-co-waiting]')).toHaveCount(0, { timeout: 20_000 });
  await expect(folded(laptopPage).locator('[data-co-waiting]')).toHaveCount(0, { timeout: 20_000 });
  expect((await rowOf(worker))?.waiting_on).toBeUndefined();
  await expect.poll(async () => (await rowOf(worker, laptop))?.waiting_on ?? null, { timeout: 20_000 }).toBeNull();
  await shot(laptopPage, '05-laptop-run-done');
  await phone.close();
  expect(errors).toEqual([]);
});
