/**
 * A thread on a linked computer that is slow to answer, proved against two compiled Inboxes on loopback linked
 * through the real CLI pairing. Tower owns the thread; Desk is the window and dials Tower through a proxy here that
 * can hold Tower's thread reads while everything else (health, events, lists) passes, so Desk still counts Tower online.
 *
 * What regresses if this fails: a slow linked computer shows the failure and Try again while it is still answering
 * (the window's read times out at 8 s and is retried quietly), the thread does not draw once its read answers, or a
 * computer that is gone stops showing its away line. Desktop and phone.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as forward, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, launchOff, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';
const WORD = 'lantern-seven';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }
let desk: Machine;
let tower: Machine;
let claude: SimAgent;
let proxy: Server;
let thread = '';
let gate: { held: boolean; reads: number; open: () => void; wait: Promise<void> };
const hold = () => {
  let open = () => {};
  const wait = new Promise<void>((done) => (open = done));
  gate = { held: true, reads: 0, open, wait };
};
const release = () => {
  gate.held = false;
  gate.open();
};

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-slow-read-${name.toLowerCase()}-`);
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
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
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
  m.url = run.out.trim().replace(/#.*$/, '');
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** Tower's door as Desk dials it: every request passes, except its thread's reads while the gate holds them. */
async function towerProxy(target: string): Promise<string> {
  const to = new URL(target);
  proxy = createServer(async (req, res) => {
    if (gate.held && thread && new URL(req.url ?? '/', 'http://x').pathname.endsWith(`/threads/${thread}`)) {
      gate.reads += 1;
      await gate.wait;
    }
    const out = forward({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    out.on('error', () => res.destroy());
    res.on('close', () => out.destroy());
    if (req.method === 'GET' || req.method === 'HEAD') out.end();
    else req.pipe(out);
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  gate = { held: false, reads: 0, open: () => {}, wait: Promise.resolve() };
  desk = machine('Desk');
  tower = machine('Tower');
  await start(desk);
  await start(tower);
  const through = await towerProxy(base(tower));
  const offered = cli(tower, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  // Not spawnSync: the proxy runs in this process, so the link's dial through it needs the event loop free.
  const linked = await new Promise<{ status: number; err: string }>((done) =>
    execFile(binary, ['inbox', 'link', offered.out.trim(), '--address', through, '--back', base(desk)], { env: desk.env, cwd: desk.root, encoding: 'utf8', timeout: 60_000 },
      (error, _out, err) => done({ status: error ? (typeof error.code === 'number' ? error.code : -1) : 0, err })));
  expect(linked.status, linked.err).toBe(0);
  const project = scratchProject(join(tower.root, 'code'), 'harbor');
  claude = await SimAgent.connect({ binary, env: tower.env, name: 'Claude Code', host: 'claude-code', cwd: tower.root });
  thread = (await claude.send({ project_path: project, subject: 'Ledger export', body: `The export is ready.\n\nOnly the thread says ${WORD}.` })).thread_id as string;
  await expect.poll(async () => {
    const list = await read<{ sections?: { threads?: { thread_id: string }[] }[] }>(desk, '/api/inbox/threads?machines=1');
    return (list.sections ?? []).some((s) => (s.threads ?? []).some((t) => t.thread_id === thread));
  }, { timeout: 30_000 }).toBe(true);
});

test.afterAll(async () => {
  gate?.open();
  await claude?.close().catch(() => {});
  await new Promise<void>((done) => (proxy ? proxy.close(() => done()) : done()));
  await removeInboxScratch();
});

const VIEWS = [{ label: 'desktop', width: 1900, height: 1000 }, { label: 'phone', width: 390, height: 844 }] as const;
const pages: Page[] = [];
const pane = (page: Page) => page.locator('section.ib-pane');
const tryAgain = (page: Page) => page.getByRole('button', { name: 'Try again' });

for (const view of VIEWS) {
  test(`${view.label}: Tower slow but online, a quiet wait past the 8 s read limit, no failure, then the thread once Tower answers`, async ({ browser }: { browser: Browser }) => {
    const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, colorScheme: 'dark' });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: desk.url }]);
    const page = await context.newPage();
    pages.push(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    hold();
    try {
      await page.goto(`${desk.url}#thread=${thread}`);
      // A desktop's thread place says it is opening; a phone keeps the list until there is a thread to show.
      if (view.label === 'desktop') await expect(page.getByText('Opening the thread…')).toBeVisible({ timeout: 5_000 });
      await expect.poll(() => gate.reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
      expect(await tryAgain(page).count()).toBe(0);
      expect(await page.getByText(/cannot be reached now|opens when it is back/).count()).toBe(0);
      expect(await pane(page).getByText(WORD).count()).toBe(0);
      if (view.label === 'desktop') await expect(page.getByText('Opening the thread…')).toBeVisible();
      release();
      await expect(pane(page).getByText(WORD)).toBeVisible({ timeout: 20_000 });
      expect(await tryAgain(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  });
}

test('Tower gone: both windows show its away line in the thread place', async () => {
  await stopScratchInbox(tower.dataDir);
  await expect.poll(async () => (await read<{ machines?: { id: string; state: string }[] }>(desk, '/api/inbox/machines')).machines?.find((m) => m.id === tower.id)?.state, { timeout: 30_000 }).not.toBe('online');
  for (const page of pages) {
    await page.goto(`${desk.url}#thread=${thread}`);
    await page.reload();
    await expect(page.getByText(/Tower.*(cannot be reached now|opens when it is back)/).first()).toBeVisible({ timeout: 30_000 });
    expect(await pane(page).getByText(WORD).count()).toBe(0);
  }
});
