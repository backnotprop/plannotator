/**
 * The thread a page loads with is not read for opening (packages/inbox/loadLook.ts), on a linked computer's thread
 * and on this computer's own, proved against two compiled Inboxes on loopback linked through the real CLI pairing.
 * Desk shows the list; Tower owns one thread and its stand-in Codex.
 *
 *  1. A load straight into the thread, gone after 3 s, loaded again, 8 s, then another thread: the answer stays new.
 *  2. Kept on screen 15 s: read. A click in the thread: read at once. A thread opened from the list: read at once.
 *  3. Last sent and Recent activity hold the linked thread the person wrote in, at the time they wrote.
 *
 * Pictures land in PLANNOTATOR_LOAD_LOOK_SHOTS, else .local/proof/load-look. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, launchOff, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_LOAD_LOOK_SHOTS ?? join(repo, '.local/proof/load-look'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }
let desk: Machine;
let tower: Machine;
let codex: SimAgent;
let claude: SimAgent;
let edge = '';
let web = '';
const agents: SimAgent[] = [];
const contexts: BrowserContext[] = [];
const ids = { linked: '', local: '', other: '' };

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-load-look-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  launchOff(dataDir);
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, p: string): Promise<T> => (await (await fetch(`${base(m)}${p}`)).json()) as T;

async function start(m: Machine) {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
  const health = await read<{ serverSession: string }>(m, '/api/inbox/health');
  await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], notifications: { dismissed: true }, serverSession: health.serverSession }) });
}

type Row = { thread_id: string; section: string; unseen: number; unread: boolean };
async function rowOn(id: string): Promise<Row | undefined> {
  const list = await read<{ sections?: { id: string; threads?: Row[] }[] }>(desk, '/api/inbox/threads?machines=1');
  return (list.sections ?? []).flatMap((s) => s.threads ?? []).find((r) => r.thread_id === id);
}

async function page(browser: Browser, view: 'grouped' | 'list' = 'grouped'): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  await context.addInitScript((v) => {
    for (const [k, val] of [['plannotator-inbox-sidebar-open', 'false'], ['plannotator-inbox-list-view', v], ['plannotator-theme', 'dark']]) {
      document.cookie = `${k}=${val}; path=/`;
      try { localStorage.setItem(k!, val!); } catch {}
    }
  }, view);
  contexts.push(context);
  return context.newPage();
}
const pane = (p: Page) => p.locator('section.ib-pane');
const listRow = (p: Page, id: string) => p.locator(`.ib-lbody [data-thread-id="${id}"]`);
const opened = (p: Page, id: string) => expect(pane(p)).toHaveAttribute('data-thread-id', id, { timeout: 30_000 });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  desk = machine('Desk');
  tower = machine('Tower');
  await start(desk);
  await start(tower);
  const offered = cli(tower, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(desk, 'link', offered.out.trim(), '--address', base(tower), '--back', base(desk));
  expect(linked.status, linked.err).toBe(0);
  codex = await SimAgent.connect({ binary, env: tower.env, name: 'Codex', host: 'codex', cwd: tower.root });
  claude = await SimAgent.connect({ binary, env: desk.env, name: 'Claude Code', host: 'claude-code', cwd: desk.root });
  agents.push(codex, claude);
  edge = scratchProject(join(tower.root, 'code'), 'edge-sync');
  web = scratchProject(join(desk.root, 'code'), 'web-app');
  ids.linked = (await codex.send({ project_path: edge, subject: 'Warm the edge cache before the morning peak', body: 'All four steps are done.' })).thread_id as string;
  ids.local = (await claude.send({ project_path: web, subject: 'Split the invoice exporter into a worker', body: 'The worker is in.' })).thread_id as string;
  ids.other = (await claude.send({ project_path: web, subject: 'Retry webhooks with backoff', body: 'Retries are in.' })).thread_id as string;
  await expect.poll(async () => !!(await rowOn(ids.linked)), { timeout: 30_000 }).toBe(true);
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  for (const a of agents) await a.close().catch(() => {});
  await removeInboxScratch();
});

/** The person writes in the thread from a page of its own; the agent reads it; then the agent answers. */
async function writtenAndAnswered(browser: Browser, id: string, agent: SimAgent, project: string, answer: string) {
  const p = await page(browser);
  await p.goto(`${desk.url}#thread=${id}`);
  await opened(p, id);
  await pane(p).getByRole('button', { name: 'Reply', exact: true }).first().click();
  await pane(p).locator('textarea').first().fill('Please also record the cold start numbers and attach them here.');
  await pane(p).getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await rowOn(id))?.section, { timeout: 30_000 }).toBe('sent');
  await p.context().close();
  await agent.nextReply(id, 30);
  await expect.poll(async () => (await rowOn(id))?.section, { timeout: 30_000 }).toBe('quiet');
  await agent.send({ project_path: project, reply_to: id, body: answer });
  await expect.poll(async () => (await rowOn(id))?.unseen, { timeout: 30_000 }).toBeGreaterThan(0);
}

for (const where of ['linked', 'local'] as const) {
  test(`1. ${where}: a load into the thread, 3 s, a reload, 8 s, another thread: the answer stays new`, async ({ browser }) => {
    const id = ids[where];
    await writtenAndAnswered(browser, id, where === 'linked' ? codex : claude, where === 'linked' ? edge : web, 'Recorded: cold start is down to 180 ms.');
    const p = await page(browser);
    await p.goto(`${desk.url}#thread=${id}`);
    await opened(p, id);
    await p.waitForTimeout(3000);
    await p.reload();
    await opened(p, id);
    await p.waitForTimeout(8000);
    // Another thread, as the person picks it in the list (a row hidden behind the open thread: by its address).
    const clicked = await listRow(p, ids.other).click({ timeout: 5000 }).then(() => true, () => false);
    if (!clicked) {
      await p.screenshot({ path: join(shots, `1-${where}-no-row.png`) });
      await p.evaluate((id) => (window.location.hash = `#thread=${id}`), ids.other);
    }
    await opened(p, ids.other);
    await p.waitForTimeout(1500);
    const row = await rowOn(id);
    expect(row?.section).toBe('new');
    expect(row?.unread).toBe(true);
    await p.goto(`${desk.url}`);
    await expect(listRow(p, id)).toBeVisible();
    await p.screenshot({ path: join(shots, `1-${where}-after-two-loads.png`) });
    await p.context().close();
  });
}

test('2. kept on screen 15 s: read; a click in it: read at once; opened from the list: read at once', async ({ browser }) => {
  const p = await page(browser);
  await p.goto(`${desk.url}#thread=${ids.linked}`);
  await opened(p, ids.linked);
  await p.waitForTimeout(12_000);
  expect((await rowOn(ids.linked))?.section).toBe('new');
  await expect.poll(async () => (await rowOn(ids.linked))?.section, { timeout: 15_000 }).toBe('quiet');
  await p.context().close();

  const q = await page(browser);
  await q.goto(`${desk.url}#thread=${ids.local}`);
  await opened(q, ids.local);
  await q.waitForTimeout(1500);
  expect((await rowOn(ids.local))?.section).toBe('new');
  await pane(q).locator('[data-message-article]').last().click();
  await expect.poll(async () => (await rowOn(ids.local))?.section, { timeout: 5000 }).toBe('quiet');

  await claude.send({ project_path: web, reply_to: ids.other, body: 'One more retry case covered.' });
  await expect.poll(async () => (await rowOn(ids.other))?.unseen, { timeout: 30_000 }).toBeGreaterThan(0);
  await q.goto(`${desk.url}`);
  await q.reload();
  await listRow(q, ids.other).click();
  await opened(q, ids.other);
  await expect.poll(async () => (await rowOn(ids.other))?.section, { timeout: 5000 }).toBe('quiet');
  await q.context().close();
});

test('3. Last sent and Recent activity hold the linked thread the person wrote in', async ({ browser }) => {
  for (const view of ['list', 'grouped'] as const) {
    for (const pick of ['sent', 'recent'] as const) {
      const p = await page(browser, view);
      await p.goto(desk.url);
      await expect(p.locator('[data-list-filter]').first()).toBeVisible({ timeout: 30_000 });
      await p.screenshot({ path: join(shots, `3-${view}-before-${pick}.png`) });
      await p.locator('[data-list-filter]').first().click();
      await p.locator(`[data-list-filter-${pick}]`).click();
      await expect(listRow(p, ids.linked)).toBeVisible();
      const order = await p.evaluate(() => [...document.querySelectorAll('.ib-lbody [data-thread-id]')].map((e) => e.getAttribute('data-thread-id')));
      // Written in last: the local thread, then the linked one.
      expect(order.indexOf(ids.local)).toBeLessThan(order.indexOf(ids.linked));
      expect(order.indexOf(ids.linked)).toBeGreaterThanOrEqual(0);
      await p.screenshot({ path: join(shots, `3-${view}-${pick}.png`) });
      await p.context().close();
    }
  }
});
