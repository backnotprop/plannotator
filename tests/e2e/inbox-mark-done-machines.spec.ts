/**
 * Mark done across two linked Inboxes, linked both ways through the real CLI pairing, in a real browser against
 * compiled Inboxes on loopback. A mark lives on the thread's home machine (`inbox/done-marks.json`); each window
 * sends the write there and draws the row from that machine's list.
 *
 *  1. From Studio's window on Laptop's thread: Mark done, Undo, Not done, and a reply from Laptop's agent taking it
 *     out of Done. The mark is on Laptop's disk, never on Studio's.
 *  2. The same from Laptop's window on Studio's thread.
 *  3. An agent on Laptop marks its own thread done (resolve_message `done`): Studio's window shows it in Done.
 *  4. "Working" on Studio's row for an agent working on Laptop.
 *  5. Laptop away: Mark done says it waits for Laptop, the row stays out of Done, and it lands when Laptop is back.
 *  6. An older Laptop, when PLANNOTATOR_E2E_OLDER_BINARY names a release from before Mark done: Mark done says to
 *     update it and writes nothing.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLDER_BINARY) : null;
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  binary: string;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let onStudio: Page;
let onLaptop: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];
let stillOlder: Machine | null = null;
let polling = false;
let pollLoop: Promise<void> = Promise.resolve();

function machine(name: string, bin = binary): Machine {
  const root = inboxScratch(`plannotator-mark-done-machines-${name.toLowerCase()}-`);
  const path = join(root, 'bin');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  return {
    name,
    root,
    dataDir,
    binary: bin,
    id: '',
    url: '',
    env: {
      PATH: `${path}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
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
const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;
const stateOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.state;
const marksOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; marks?: string[] }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.marks ?? [];

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** The marks on `m`'s own disk that say done. */
const doneOn = (m: Machine): string[] => {
  const path = join(m.dataDir, 'inbox', 'done-marks.json');
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, 'utf8')) as { marks: { thread_id: string; done: boolean }[] }).marks.filter((x) => x.done).map((x) => x.thread_id);
};

/** A thread an agent on `m` starts, with words only (no question: nothing keeps it out of Done). */
async function agentOn(m: Machine): Promise<SimAgent> {
  const agent = await SimAgent.connect({ binary: m.binary, env: m.env, name: 'T3 Code', host: 't3-code', cwd: m.root });
  agents.push(agent);
  return agent;
}
async function threadOn(m: Machine, agent: SimAgent, subject: string): Promise<string> {
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'harbor'), subject, body: `${subject}. Nothing waits on you.` });
  return sent.thread_id as string;
}

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const row = (page: Page, id: string) => body(page).locator(`[data-thread-id="${id}"]`);
const doneBand = (page: Page) => body(page).locator('.ib-group[data-section-id="done"] > button.ib-band');
const inDone = (page: Page, id: string) => body(page).locator(`.ib-group[data-section-id="done"] [data-thread-id="${id}"]`);
const toast = (page: Page) => page.locator('[data-inbox-toast]');

async function openDone(page: Page): Promise<void> {
  await expect(doneBand(page)).toBeVisible();
  if ((await doneBand(page).getAttribute('aria-expanded')) === 'false') await doneBand(page).click();
}

/** The row on screen: a window holds arrivals behind "N new", so read the list again until it shows. */
async function onScreen(page: Page, viewer: Machine, id: string): Promise<void> {
  await expect.poll(async () => JSON.stringify(await read(viewer, '/api/inbox/threads?machines=1')).includes(id), { timeout: 20_000 }).toBe(true);
  await page.reload();
  await expect(row(page, id).first()).toBeVisible();
}

/** Unfold the group `viewer`'s list puts the row in (Quiet and the others may start folded). */
async function reveal(page: Page, viewer: Machine, id: string): Promise<void> {
  const list = await read<{ sections: { id: string; threads: { thread_id: string }[] }[] }>(viewer, '/api/inbox/threads?machines=1&archived=exclude');
  const home = list.sections.find((section) => section.threads.some((thread) => thread.thread_id === id))?.id;
  if (!home) return;
  const band = body(page).locator(`.ib-group[data-section-id="${home}"] > button.ib-band`);
  if ((await band.count()) > 0 && (await band.getAttribute('aria-expanded')) === 'false') await band.click({ timeout: 15_000 });
}

async function menuAction(page: Page, id: string, action: 'done' | 'not-done', inBand = false): Promise<void> {
  if (!inBand) await reveal(page, page === onStudio ? studio : laptop, id);
  await (inBand ? inDone(page, id) : row(page, id).first()).click({ button: 'right', timeout: 15_000 });
  const menu = page.locator(`[data-row-menu="${id}"]`);
  await expect(menu.locator(`[data-row-action="${action}"]`)).toBeVisible();
  await menu.locator(`[data-row-action="${action}"]`).click({ timeout: 15_000 });
}

/** Mark done, Undo, Not done and the home agent's reply, from `page` (on `viewer`) on a thread whose home is `home`. */
async function roundTrip(page: Page, viewer: Machine, home: Machine, agent: SimAgent, id: string): Promise<void> {
  await onScreen(page, viewer, id);
  await menuAction(page, id, 'done');
  await expect(toast(page)).toContainText('Marked done');
  await openDone(page);
  await expect(inDone(page, id)).toBeVisible();
  expect(doneOn(home)).toContain(id);
  expect(doneOn(viewer)).not.toContain(id);

  // Undo: out of Done, and the mark gone on its home machine.
  await toast(page).locator('[data-toast-undo]').click();
  await expect(inDone(page, id)).toHaveCount(0);
  await expect.poll(() => doneOn(home).includes(id)).toBe(false);

  // Not done, from its menu in Done.
  await menuAction(page, id, 'done');
  await openDone(page);
  await expect(inDone(page, id)).toBeVisible();
  await menuAction(page, id, 'not-done', true);
  await expect(inDone(page, id)).toHaveCount(0);
  await expect.poll(() => doneOn(home).includes(id)).toBe(false);

  // Marked again, then the home machine's agent writes: the row leaves Done on this window.
  await menuAction(page, id, 'done');
  await openDone(page);
  await expect(inDone(page, id)).toBeVisible();
  await agent.send({ project_path: scratchProject(join(home.root, 'code'), 'harbor'), reply_to: id, body: 'One more thing: the retry budget changed.' });
  await expect.poll(async () => {
    await page.reload();
    await expect(body(page).locator('.ib-group[data-section-id]').first()).toBeVisible();
    return inDone(page, id).count();
  }, { timeout: 30_000, intervals: [2_000] }).toBe(0);
  await reveal(page, viewer, id);
  await expect(row(page, id).first()).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  expect(linked.out).toContain('both ways');
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect.poll(async () => (await marksOf(studio, laptop)).includes('done-marks'), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await marksOf(laptop, studio)).includes('done-marks'), { timeout: 30_000 }).toBe(true);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  onStudio = await context.newPage();
  onLaptop = await context.newPage();
  for (const page of [onStudio, onLaptop]) page.on('pageerror', (error) => errors.push(error.message));
  await onStudio.goto(studio.url);
  await onLaptop.goto(laptop.url);
});

test.afterAll(async () => {
  try {
    polling = false;
    await pollLoop;
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
    if (stillOlder) cli(stillOlder, 'stop');
  } finally {
    await removeInboxScratch();
  }
});

test("1. From Studio on Laptop's thread: Mark done, Undo, Not done, and Laptop's agent writing takes it out of Done", async () => {
  const agent = await agentOn(laptop);
  const id = await threadOn(laptop, agent, 'Retry worker on Laptop');
  await roundTrip(onStudio, studio, laptop, agent, id);
  expect(errors).toEqual([]);
});

test("2. From Laptop on Studio's thread: the same", async () => {
  const agent = await agentOn(studio);
  const id = await threadOn(studio, agent, 'Billing export on Studio');
  await roundTrip(onLaptop, laptop, studio, agent, id);
  expect(errors).toEqual([]);
});

test("3. An agent on Laptop marks its own thread done: Studio's window shows it in Done", async () => {
  const agent = await agentOn(laptop);
  const id = await threadOn(laptop, agent, 'Docs build on Laptop');
  await onScreen(onStudio, studio, id);
  // Read first, as the person would: unread news keeps a row out of Done.
  await row(onStudio, id).first().click({ timeout: 15_000 });
  await onStudio.locator('section.ib-pane').getByRole('button', { name: 'Close the thread' }).click();
  await agent.markDone(id, true);
  expect(doneOn(laptop)).toContain(id);
  await expect.poll(async () => {
    await onStudio.reload();
    await expect(body(onStudio).locator('.ib-group[data-section-id]').first()).toBeVisible();
    if ((await doneBand(onStudio).count()) === 0) return 0;
    await openDone(onStudio);
    return inDone(onStudio, id).count();
  }, { timeout: 30_000, intervals: [2_000] }).toBe(1);
  expect(errors).toEqual([]);
});

test('4. "Working" shows on Studio for an agent working on Laptop', async () => {
  const agent = await agentOn(laptop);
  const id = await threadOn(laptop, agent, 'Index rebuild on Laptop');
  const thread = await read<{ thread: { messages: { author: { kind: string; host?: string; session?: string } }[] } }>(laptop, `/api/inbox/threads/${id}`);
  const author = thread.thread.messages[0]!.author;
  expect(author.session).toBeTruthy();
  // The agent's connection on Laptop says it is busy, as the mod's poll does.
  const { port, token } = registry(laptop);
  const project = scratchProject(join(laptop.root, 'code'), 'harbor');
  const since = Date.now();
  polling = true;
  pollLoop = (async () => {
    while (polling) {
      await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ host: author.host, session: author.session, waitMs: 2_000, project_path: project, started_at: since, busy: true, idle_since: null }) }).catch(() => null);
      await new Promise((done) => setTimeout(done, 300));
    }
  })();
  await onScreen(onStudio, studio, id);
  await expect.poll(async () => row(onStudio, id).first().locator('[data-count-words="Working"]').count(), { timeout: 30_000, intervals: [1_000] }).toBe(1);
  polling = false;
  await pollLoop;
  expect(errors).toEqual([]);
});

test('5. Laptop away: Mark done says it waits for Laptop, stays out of Done, and lands when Laptop is back', async () => {
  const agent = await agentOn(laptop);
  const id = await threadOn(laptop, agent, 'Cache warmup on Laptop');
  await onScreen(onStudio, studio, id);
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
  await menuAction(onStudio, id, 'done');
  await expect(toast(onStudio)).toContainText('Waiting for Laptop: this applies when Laptop is back.');
  await expect(inDone(onStudio, id)).toHaveCount(0);
  await expect(row(onStudio, id).first()).toBeVisible();

  await start(laptop);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 45_000 }).toBe('online');
  await expect.poll(() => doneOn(laptop).includes(id), { timeout: 45_000 }).toBe(true);
  await expect.poll(async () => {
    await onStudio.reload();
    await expect(body(onStudio).locator('.ib-group[data-section-id]').first()).toBeVisible();
    if ((await doneBand(onStudio).count()) === 0) return 0;
    await openDone(onStudio);
    return inDone(onStudio, id).count();
  }, { timeout: 30_000, intervals: [2_000] }).toBe(1);
  expect(errors).toEqual([]);
});

test('6. An older Laptop: Mark done says to update it, and writes nothing', async () => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, a real release from before Mark done');
  const mini = machine('Mini', older!);
  stillOlder = mini;
  await start(mini);
  const offered = cli(mini, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  expect(cli(studio, 'link', offered.out.trim(), '--address', base(mini), '--back', base(studio)).status).toBe(0);
  const agent = await SimAgent.connect({ binary: mini.binary, env: mini.env, name: 'T3 Code', host: 't3-code', cwd: mini.root });
  agents.push(agent);
  const id = await threadOn(mini, agent, 'A thread on the older Mini');
  await onScreen(onStudio, studio, id);
  await menuAction(onStudio, id, 'done');
  await expect(toast(onStudio)).toContainText('Update Plannotator on Mini to mark its threads done. Nothing changed.');
  await expect(inDone(onStudio, id)).toHaveCount(0);
  expect(doneOn(mini)).toEqual([]);
  expect((await read<{ waiting: unknown[] }>(studio, '/api/inbox/outbox')).waiting).toEqual([]);
});
