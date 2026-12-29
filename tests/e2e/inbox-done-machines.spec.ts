/**
 * The person's Done across two linked Inboxes, linked both ways through the real CLI pairing, in a real browser against
 * compiled Inboxes on loopback. The press lives on the thread's home machine (`inbox/done-marks.json`); each window
 * sends it there and draws the row from that machine's list.
 *
 *  1, 2. From each window on the other's thread: Done sets its question aside and moves it to the Done list, Undo gives
 *     both back, Not done takes it out, its agent's plain message leaves it there and its next question brings it back.
 *  3. A question asked there that this window has not drawn: the press is refused, the row shows it, the next press works.
 *  4. Laptop away: the press is held, drawn in Done, and lands when Laptop is back.
 *  5. An agent on one computer moves the other's thread to Done: it stays, new, in both windows until it is read, also
 *     while Laptop is away and the Done waits for it.
 *  6. An older Laptop, when PLANNOTATOR_E2E_OLDER_BINARY names a release from before Done: it says to update it and
 *     writes nothing, for the person and for an agent.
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

function machine(name: string, bin = binary): Machine {
  const root = inboxScratch(`plannotator-done-machines-${name.toLowerCase()}-`);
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

const asks = (what: string) => `${what}\n\n:::question\n${what}\n\n- [ ] Yes\n- [ ] No\n:::`;
/** A thread an agent on `m` starts, with one question. */
async function agentOn(m: Machine): Promise<SimAgent> {
  const agent = await SimAgent.connect({ binary: m.binary, env: m.env, name: 'T3 Code', host: 't3-code', cwd: m.root });
  agents.push(agent);
  return agent;
}
async function threadOn(m: Machine, agent: SimAgent, subject: string): Promise<string> {
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'harbor'), subject, body: asks(`${subject}: go on?`) });
  return sent.thread_id as string;
}

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const row = (page: Page, id: string) => body(page).locator(`[data-thread-id="${id}"]`);
const view = (page: Page, name: 'done' | 'priority') => page.locator(`.ib-listcol [data-view-switch-to="${name}"]`).click();
const all = (page: Page) => page.locator('.ib-listcol [data-view-switch-new]').click();
const toast = (page: Page) => page.locator('[data-inbox-toast]');

/** The row on screen: a window holds arrivals behind "N new", so read the list again until it shows. */
async function onScreen(page: Page, viewer: Machine, id: string): Promise<void> {
  await expect.poll(async () => JSON.stringify(await read(viewer, '/api/inbox/threads?machines=1')).includes(id), { timeout: 20_000 }).toBe(true);
  await page.reload();
  await expect(row(page, id).first()).toBeVisible();
}

/** Pointed at again when the list moved the row from under the pointer. */
async function hoverAct(page: Page, id: string, action: 'done' | 'not-done'): Promise<void> {
  await expect(async () => {
    await row(page, id).first().hover();
    await page.locator(`.ib-rw[data-row="${id}"] [data-row-${action}]`).click({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}
/** In the Done list and out of All, or the other way round; back on All after. */
async function inDone(page: Page, id: string, is: boolean): Promise<void> {
  await view(page, 'done');
  await expect(row(page, id)).toHaveCount(is ? 1 : 0, { timeout: 15_000 });
  await all(page);
  await expect(row(page, id)).toHaveCount(is ? 0 : 1);
}
const openQuestions = async (m: Machine, id: string) =>
  (await read<{ sections: { threads: { thread_id: string; questions: { open: number } }[] }[] }>(m, '/api/inbox/threads')).sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)?.questions.open;

async function roundTrip(page: Page, viewer: Machine, home: Machine, agent: SimAgent, id: string): Promise<void> {
  const project_path = scratchProject(join(home.root, 'code'), 'harbor');
  await onScreen(page, viewer, id);
  await hoverAct(page, id, 'done');
  await expect(toast(page)).toContainText('Moved to Done');
  await expect(toast(page)).toContainText('1 question set aside');
  await expect.poll(() => doneOn(home).includes(id)).toBe(true);
  expect(doneOn(viewer)).not.toContain(id);
  expect(await openQuestions(home, id)).toBe(0);
  await inDone(page, id, true);

  await toast(page).locator('[data-toast-undo]').click();
  await expect.poll(() => doneOn(home).includes(id)).toBe(false);
  await expect.poll(() => openQuestions(home, id)).toBe(1);
  await inDone(page, id, false);

  await hoverAct(page, id, 'done');
  await inDone(page, id, true);
  await view(page, 'done');
  await hoverAct(page, id, 'not-done');
  await expect.poll(() => openQuestions(home, id)).toBe(1);
  await inDone(page, id, false);

  await hoverAct(page, id, 'done');
  await inDone(page, id, true);
  await agent.send({ project_path, reply_to: id, body: 'The retry budget changed.' });
  await onScreen(page, viewer, id);
  await inDone(page, id, false);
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
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
    if (stillOlder) cli(stillOlder, 'stop');
  } finally {
    await removeInboxScratch();
  }
});

test("1. From Studio on Laptop's thread", async () => {
  const agent = await agentOn(laptop);
  await roundTrip(onStudio, studio, laptop, agent, await threadOn(laptop, agent, 'Retry worker on Laptop'));
  expect(errors).toEqual([]);
});

test("2. From Laptop on Studio's thread", async () => {
  const agent = await agentOn(studio);
  await roundTrip(onLaptop, laptop, studio, agent, await threadOn(studio, agent, 'Billing export on Studio'));
  expect(errors).toEqual([]);
});

for (const [far, question] of [[false, true], [true, true], [false, false], [true, false]] as const)
  test(`3. ${question ? 'A question' : 'A plain message'} just before the press, ${far ? 'on the linked computer' : 'here'}: refused, shown, then the next press works`, async () => {
    const home = far ? laptop : studio;
    const agent = await agentOn(home);
    const project_path = scratchProject(join(home.root, 'code'), 'harbor');
    const id = (await agent.send({ project_path, subject: `Index ${question ? 'rebuild' : 'check'} ${far ? 'there' : 'here'}`, body: 'Building.' })).thread_id as string;
    await onScreen(onStudio, studio, id);
    await expect(row(onStudio, id).first()).not.toContainText('Asked:');
    // The question lands as the press leaves: the window has not drawn it.
    await onStudio.route('**/threads/*/done', async (route) => {
      await agent.send({ project_path, reply_to: id, body: question ? asks('Swap the index now?') : 'The index is rebuilt.' });
      await route.continue();
    }, { times: 1 });
    await hoverAct(onStudio, id, 'done');
    await expect(toast(onStudio)).toContainText('A message just came in, so the thread stays.');
    expect(doneOn(home)).not.toContain(id);
    expect(await openQuestions(home, id)).toBe(question ? 1 : 0);
    await expect(row(onStudio, id).first()).toContainText(question ? 'Asked: Swap the index now?' : 'The index is rebuilt.', { timeout: 5_000 });
    await onStudio.mouse.move(700, 5);
    await hoverAct(onStudio, id, 'done');
    await expect.poll(() => doneOn(home).includes(id)).toBe(true);
    await inDone(onStudio, id, true);
    expect(errors).toEqual([]);
  });

test('4. Laptop away: the press waits for it, the row is in Done here, and it lands when Laptop is back', async () => {
  const agent = await agentOn(laptop);
  const id = await threadOn(laptop, agent, 'Cache warmup on Laptop');
  await onScreen(onStudio, studio, id);
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
  await hoverAct(onStudio, id, 'done');
  await expect(toast(onStudio)).toContainText('Laptop');
  await inDone(onStudio, id, true);
  expect(doneOn(laptop)).not.toContain(id);

  await start(laptop);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 45_000 }).toBe('online');
  await expect.poll(() => doneOn(laptop).includes(id), { timeout: 45_000 }).toBe(true);
  await onStudio.reload();
  await inDone(onStudio, id, true);
  expect(errors).toEqual([]);
});

const agentDoneOn = (m: Machine): string[] => {
  const path = join(m.dataDir, 'inbox', 'agent-done.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { marks: { thread_id: string }[] }).marks.map((x) => x.thread_id) : [];
};

for (const [viewerIs, away] of [['Studio', false], ['Laptop', false], ['Studio', true]] as const)
  test(`5. An agent's Done from ${viewerIs} on the other computer's thread${away ? ', held while that one is away' : ''}: new in both windows until it is read`, async () => {
    const [viewer, home, page, homePage] = viewerIs === 'Studio' ? [studio, laptop, onStudio, onLaptop] : [laptop, studio, onLaptop, onStudio];
    const agent = await agentOn(home);
    const id = (await agent.send({ project_path: scratchProject(join(home.root, 'code'), 'harbor'), subject: `Log rotation ${viewerIs}${away ? ' away' : ''}`, body: 'The logs rotate daily now.' })).thread_id as string;
    await onScreen(page, viewer, id);
    if (away) {
      await stopScratchInbox(home.dataDir);
      await expect.poll(() => stateOf(viewer, home), { timeout: 30_000 }).toBe('offline');
    }
    const far = await agentOn(viewer);
    const answer = await far.resolve(id);
    if (away) {
      expect(answer.held).toContain('Laptop');
      await page.reload();
      await inDone(page, id, false);
      await start(home);
      await expect.poll(() => stateOf(viewer, home), { timeout: 45_000 }).toBe('online');
      await homePage.goto(home.url);
    } else expect(answer.done).toBe(true);
    await expect.poll(() => agentDoneOn(home).includes(id), { timeout: 45_000 }).toBe(true);
    await onScreen(homePage, home, id);
    for (const window of [page, homePage]) await inDone(window, id, false);

    await row(page, id).first().click();
    await expect(page.locator('.ib-thread')).toContainText('The logs rotate daily now.');
    await expect.poll(async () => JSON.stringify((await read<{ sections: { threads: { thread_id: string; unread: boolean }[] }[] }>(home, '/api/inbox/threads')).sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)?.unread)).toBe('false');
    for (const window of [page, homePage]) {
      await window.goto((window === page ? viewer : home).url);
      await window.reload();
      await inDone(window, id, true);
    }
    expect(errors).toEqual([]);
  });

test('6. An older computer: Done says to update it, and writes nothing', async () => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, a real release from before Done');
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
  await hoverAct(onStudio, id, 'done');
  await expect(toast(onStudio)).toContainText('Update Plannotator on Mini to move its threads to Done.');
  await inDone(onStudio, id, false);
  expect(doneOn(mini)).toEqual([]);
  const refused = await (await agentOn(studio)).resolve(id).then(() => 'moved', (error: Error) => error.message);
  expect(refused).toContain('Update Plannotator on Mini: agents cannot move its threads to Done yet. Nothing changed.');
  expect((await read<{ sections: { threads: { thread_id: string; resolved_at: string | null }[] }[] }>(mini, '/api/inbox/threads?archived=include')).sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)?.resolved_at).toBeNull();
  expect((await read<{ waiting: unknown[] }>(studio, '/api/inbox/outbox')).waiting).toEqual([]);
});
