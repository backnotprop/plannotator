/**
 * A Codex thread a reply reaches, on two linked Inboxes (Studio and Laptop, compiled, on loopback, linked through the
 * real CLI pairing): Laptop has two Codex threads in harbor that it knew before it started, one Codex wrote in
 * yesterday and one quiet for nine days (packages/server/inbox-codex-reachable.ts).
 *
 *  1. At start, Laptop lists yesterday's thread (New message's To, the Agents section) and not the quiet one; Studio
 *     reads Laptop's list the same.
 *  2. Studio's window opens the quiet thread: its header and reply box say nothing of an ended or offline session,
 *     and Send sends: Laptop's Codex gets it once, and the thread is listed again on both.
 *  3. A reply from Studio into yesterday's thread reaches Laptop's Codex once.
 *
 * Laptop's `codex` is a fake in its scratch bin (answers `--version`, records every other call). Temp HOME and
 * PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER. Pictures (1900 wide, sidebar closed) go to
 * PLANNOTATOR_CODEX_REACH_SHOTS (default .local/proof/codex-reachable). Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_CODEX_REACH_SHOTS ?? join(repo, '.local/proof/codex-reachable'));
const DAY = 24 * 60 * 60_000;
const FRESH = '019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b';
const QUIET = '019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a6c';

interface Machine {
  name: string;
  env: Record<string, string>;
  home: string;
  bin: string;
  base: string;
  url: string;
  id: string;
}

let studio: Machine;
let laptop: Machine;
const threads = { fresh: '', quiet: '' };

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

/** Laptop's fake Codex: every call but `--version`, one line each. */
const codexCalls = (m: Machine) => (existsSync(join(m.bin, 'codex-calls.log')) ? readFileSync(join(m.bin, 'codex-calls.log'), 'utf8').split('\n').filter(Boolean) : []);
const queued = (m: Machine, session: string) => codexCalls(m).filter((line) => line.startsWith('queue ') && line.includes(`--thread=${session}`)).length;

/** Every agent session the machine's New message offers, as Studio's window reads it. */
async function toOf(page: Page, machine: Machine | null): Promise<string> {
  return page.evaluate(async (path) => JSON.stringify(await (await fetch(path)).json()), machine ? `/api/inbox/m/${machine.id}/sessions` : '/api/inbox/sessions');
}

async function start(name: string, seed?: (store: InboxStore, project: string, clock: { t: number }) => void): Promise<Machine> {
  const root = inboxScratch(`plannotator-codex-reach-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(bin, 'codex'), ['#!/bin/sh', '[ "$1" = "--version" ] && { echo "codex-cli 0.160.0"; exit 0; }', `printf '%s\\n' "$*" >> ${JSON.stringify(join(bin, 'codex-calls.log'))}`, 'exit 0', ''].join('\n'));
  chmodSync(join(bin, 'codex'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  if (seed) {
    const clock = { t: Date.now() };
    seed(InboxStore.open(join(dataDir, 'inbox'), { now: () => new Date(clock.t) }), project, clock);
  }
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const m: Machine = { name, env, home, bin, base: '', url: '', id: '' };
  m.url = cli(m, '--background');
  rememberInboxOf(dataDir);
  m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  m.id = ((await (await fetch(`${m.base}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  return m;
}

async function open(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' });
  // The sidebar closed, as the person keeps it.
  await context.addInitScript(() => {
    document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
    try {
      localStorage.setItem('plannotator-inbox-sidebar-open', 'false');
    } catch {}
  });
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await start('Studio');
  laptop = await start('Laptop', (store, root, clock) => {
    const project = store.ensureProject({ name: 'harbor', root });
    const author = (session: string) => ({ kind: 'agent' as const, host: 'codex', session, name: 'Codex' });
    clock.t = Date.now() - 9 * DAY;
    threads.quiet = store.sendMessage({ project_id: project.id, author: author(QUIET), subject: 'Berth times', body: 'Two ships can dock at once now. Keep the old berth list?', wakes: true }).message.thread_id;
    clock.t = Date.now() - DAY;
    threads.fresh = store.sendMessage({ project_id: project.id, author: author(FRESH), subject: 'Tide table', body: 'The tide table reads from the new feed. Ship it?', wakes: true }).message.thread_id;
  });
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await expect
      .poll(async () => ((await (await fetch(`${here.base}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.find((x) => x.id === there.id)?.state, { timeout: 45_000 })
      .toBe('online');
  }
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('a linked computer’s Codex threads: listed the same, a quiet one ages out but takes a reply, and a reply goes in once', async ({ browser }) => {
  const here = await open(browser, studio.url);
  const there = await open(browser, laptop.url);
  // 1. At start: yesterday's thread is listed, the quiet one is not; Studio reads Laptop's list the same.
  await expect.poll(() => toOf(there, null), { timeout: 30_000 }).toContain(FRESH);
  expect(await toOf(there, null)).not.toContain(QUIET);
  await expect.poll(() => toOf(here, laptop), { timeout: 30_000 }).toContain(FRESH);
  expect(await toOf(here, laptop)).not.toContain(QUIET);

  // 2. The quiet thread in Studio's window: nothing says ended or offline, and Send sends.
  await here.goto(`${studio.url}#thread=${threads.quiet}`);
  const pane = here.locator('section.ib-pane');
  await expect(pane).toContainText('Keep the old berth list?', { timeout: 30_000 });
  await pane.locator('[data-reply-button]').click();
  const box = pane.locator('.ib-pfoot').getByRole('textbox').first();
  await box.fill('Keep it for a week, then drop it.');
  for (const part of [pane.locator('.ib-phead'), pane.locator('.ib-pfoot')]) await expect(part).not.toContainText(/ended|offline|not connected/i);
  mkdirSync(shotsDir, { recursive: true });
  await here.waitForTimeout(500);
  await here.screenshot({ path: join(shotsDir, 'before-header.png') });
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => queued(laptop, QUIET), { timeout: 30_000 }).toBe(1);
  await expect.poll(() => toOf(there, null), { timeout: 30_000 }).toContain(QUIET);
  await expect.poll(() => toOf(here, laptop), { timeout: 30_000 }).toContain(QUIET);
  await pane.locator('[data-reply-button]').click();
  for (const part of [pane.locator('.ib-phead'), pane.locator('.ib-pfoot')]) await expect(part).not.toContainText(/ended|offline|not connected/i);
  await here.waitForTimeout(500);
  await here.screenshot({ path: join(shotsDir, 'after-header.png') });

  // 3. A reply from Studio into yesterday's thread reaches Laptop's Codex once.
  await here.goto(`${studio.url}#thread=${threads.fresh}`);
  await expect(pane).toContainText('Ship it?', { timeout: 30_000 });
  await pane.locator('[data-reply-button]').click();
  await pane.locator('.ib-pfoot').getByRole('textbox').first().fill('Ship it.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => queued(laptop, FRESH), { timeout: 30_000 }).toBe(1);
  await here.waitForTimeout(5_000);
  expect(queued(laptop, FRESH)).toBe(1);
  expect(queued(laptop, QUIET)).toBe(1);
  expect(queued(studio, FRESH) + queued(studio, QUIET)).toBe(0);
  for (const page of [here, there]) await page.context().close();
});
