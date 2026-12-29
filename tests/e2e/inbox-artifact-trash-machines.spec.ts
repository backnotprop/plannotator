/**
 * Key, Archived and Trash across linked computers, in a real browser against compiled Inboxes on loopback, linked
 * through the real CLI pairing. Studio is the window's; Laptop owns the thread and its bytes. Marks live with the bytes.
 *
 *  1. Laptop's agent sets key and archive: Studio's Artifacts page shows the key files under Key artifacts and the
 *     archived one under Archived (from the page's menu), and neither among the days.
 *  2. Trashed from Studio's window: the mark is on Laptop's disk, not Studio's; restored from Laptop's own Trash.
 *  3. Trashed again from Studio; Empty trash on Laptop: Laptop's blob is gone, the message there says Removed.
 *  3b. Laptop's agent sends that path again, the same bytes then changed ones: both are live files on Studio; the old one
 *     stays removed.
 *  4. Laptop away: a trash from Studio waits, and is applied once when Laptop is back.
 *     Studio's thread then shows the trashed picture's box with no picture; Restore brings it back, nothing moves.
 *  4c. Trashed and emptied while Studio shows it open in the viewer: without a reload the viewer draws no picture and
 *     says Removed, the frame gives way to its struck line, and its bytes are refused.
 *  5. An older linked computer (PLANNOTATOR_E2E_OLDER_BINARY): its files show once, never as key, archived or in
 *     trash, offer no Move to trash, and nothing errors.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLDER_BINARY) : null;
const shots = resolve(process.env.PLANNOTATOR_ARTIFACT_TRASH_MACHINES_SHOTS ?? join(repo, '.local/proof/artifact-trash-machines'));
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
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];
let stillOlder: Machine | null = null;

function machine(name: string, bin = binary): Machine {
  const root = inboxScratch(`plannotator-artifact-trash-machines-${name.toLowerCase()}-`);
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
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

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

/** A screen drawn by the browser into a real PNG, so a tile shows a picture. */
async function picture(path: string, title: string, accent: string): Promise<void> {
  const drawer = await context.newPage();
  await drawer.setViewportSize({ width: 640, height: 420 });
  await drawer.setContent(`<!doctype html><style>body{margin:0;font:600 28px system-ui;background:${accent};color:#fff;display:grid;place-items:center;height:100vh}</style><body>${title}</body>`);
  await drawer.screenshot({ path });
  await drawer.close();
}

async function laptopThread(m: Machine): Promise<{ thread: string; byName: Record<string, string>; project: string }> {
  const project = scratchProject(join(m.root, 'code'), 'harbor');
  await picture(join(project, 'board.png'), `${m.name} · berth board`, '#1b2330');
  writeFileSync(join(project, 'plan.md'), '# Berth board\n\nLanes per berth.\n');
  writeFileSync(join(project, 'probe.log'), 'probe ok\n');
  writeFileSync(join(project, 'notes.md'), '# Notes\n\nWorking notes.\n');
  const agent = await SimAgent.connect({ binary: m.binary, env: m.env, name: 'Claude Code', host: 'claude-code', cwd: m.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: project, subject: `Berth board on ${m.name}`, body: 'Plan, board and the probe log.', attachments: ['plan.md', 'board.png', 'probe.log', 'notes.md'] });
  const thread = sent.thread_id as string;
  await agent.send({ project_path: project, reply_to: thread, body: 'Key files set; the probe log was scratch.', key: ['plan.md', 'board.png'], archive: ['probe.log'] } as Parameters<SimAgent['send']>[0]);
  const model = await read<{ thread: { messages: { attachments?: { id: string; name: string }[] }[] } }>(m, `/api/inbox/threads/${thread}`);
  const byName = Object.fromEntries(model.thread.messages.flatMap((message) => (message.attachments ?? []).map((a) => [a.name, a.id])));
  return { thread, byName, project };
}

type Mark = { key: string; trashed?: unknown; removed?: unknown; archived?: unknown; key_set?: unknown };
const marksOn = async (m: Machine): Promise<Mark[]> => (await read<{ marks: Mark[] }>(m, '/api/inbox/artifact-marks')).marks;
const markOn = async (m: Machine, key: string) => (await marksOn(m)).find((mark) => mark.key === key);
const linesFor = (m: Machine, key: string): number => {
  const dir = join(m.dataDir, 'inbox', 'projects');
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).reduce((n, p) => {
    const file = join(dir, p, 'artifact-marks.jsonl');
    return n + (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.includes(`"key":"${key}"`)).length : 0);
  }, 0);
};
const stateOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.state;
const wallTile = (on: Page, key: string) => on.locator(`[data-wall-artifact="${key}"]`);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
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

let far: { thread: string; byName: Record<string, string>; project: string };

test("1. Laptop's key and archive show on Studio's Artifacts page", async () => {
  far = await laptopThread(laptop);
  const plan = far.byName['plan.md']!;
  const probe = far.byName['probe.log']!;
  await expect.poll(async () => (await markOn(laptop, plan))?.key_set !== undefined).toBe(true);
  expect(await markOn(studio, plan)).toBeUndefined();
  await page.goto(`${studio.url}#artifacts`);
  await expect(page.locator(`[data-wall-key] [data-wall-artifact="${plan}"]`)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`[data-wall-key] [data-wall-artifact="${far.byName['board.png']}"]`)).toBeVisible();
  await expect(page.locator(`.ib-wall-day:not(.ib-wall-key) [data-wall-artifact="${plan}"]`)).toHaveCount(0);
  await expect(wallTile(page, probe)).toHaveCount(0);
  await page.locator('[data-wall-filter]').click();
  await page.locator('[data-wall-open="archived"]').click();
  await expect(page.locator(`[data-artifacts-shelf="archived"] [data-wall-artifact="${probe}"]`)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: join(shots, 'studio-archived-laptop-file.png') });
  expect(errors).toEqual([]);
});

test("2. Trashed from Studio: kept on Laptop; restored from Laptop's own Trash", async () => {
  const notes = far.byName['notes.md']!;
  await page.goto(`${studio.url}#artifacts`);
  const tile = wallTile(page, notes);
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await tile.hover();
  await tile.locator('[data-artifact-trash]').click();
  await expect.poll(async () => (await markOn(laptop, notes))?.trashed !== undefined, { timeout: 15_000 }).toBe(true);
  expect(await markOn(studio, notes)).toBeUndefined();
  expect(linesFor(studio, notes)).toBe(0);
  // Studio's Trash lists it, naming Laptop.
  await page.goto(`${studio.url}#artifacts=trash`);
  await expect(page.locator(`[data-artifacts-shelf="trash"] [data-artifact-restore="${notes}"]`)).toBeAttached({ timeout: 20_000 });
  // The computer's name on its own line under size and days, never cut.
  const where = page.locator(`[data-artifacts-shelf="trash"] [data-wall-machine]`).first();
  await expect(where).toHaveText('Laptop');
  expect(await where.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Hovered, its Restore sits on the name line, clear of size, days and the computer's name.
  const farTile = page.locator(`[data-artifacts-shelf="trash"] .ib-wall-cell`).filter({ has: page.locator(`[data-artifact-restore="${notes}"]`) });
  await farTile.hover();
  const restoreBox = (await farTile.locator('[data-artifact-restore]').boundingBox())!;
  for (const words of await farTile.locator('.ib-wall-cap-sub').all()) expect((await words.boundingBox())!.y).toBeGreaterThanOrEqual(restoreBox.y + restoreBox.height - 0.5);
  await page.screenshot({ path: join(shots, 'studio-trash-laptop-file.png') });
  // Restore on Laptop's own window.
  const laptopPage = await context.newPage();
  laptopPage.on('pageerror', (error) => errors.push(error.message));
  await laptopPage.goto(`${laptop.url}#artifacts=trash`);
  const restore = laptopPage.locator(`[data-artifact-restore="${notes}"]`);
  await restore.locator('..').hover();
  await restore.click();
  await expect.poll(async () => (await markOn(laptop, notes))?.trashed, { timeout: 15_000 }).toBeUndefined();
  await laptopPage.close();
  // Studio's page hears it.
  await page.goto(`${studio.url}#artifacts`);
  await expect(wallTile(page, notes)).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('3. Trashed from Studio, emptied on Laptop: the bytes go on Laptop, the message says Removed', async () => {
  const notes = far.byName['notes.md']!;
  const tile = wallTile(page, notes);
  await tile.hover();
  await tile.locator('[data-artifact-trash]').click();
  await expect.poll(async () => (await markOn(laptop, notes))?.trashed !== undefined, { timeout: 15_000 }).toBe(true);
  const sha = (await read<{ thread: { messages: { attachments?: { id: string; sent_sha256: string }[] }[] } }>(laptop, `/api/inbox/threads/${far.thread}`)).thread.messages.flatMap((m) => m.attachments ?? []).find((a) => a.id === notes)!.sent_sha256;
  const blob = join(laptop.dataDir, 'inbox', 'blobs', sha);
  expect(existsSync(blob)).toBe(true);
  const laptopPage = await context.newPage();
  laptopPage.on('pageerror', (error) => errors.push(error.message));
  await laptopPage.goto(`${laptop.url}#artifacts=trash`);
  await laptopPage.locator('[data-trash-empty]').click();
  await expect.poll(async () => (await markOn(laptop, notes))?.removed !== undefined, { timeout: 15_000 }).toBe(true);
  expect(existsSync(blob)).toBe(false);
  expect(existsSync(join(far.project, 'notes.md'))).toBe(true);
  await laptopPage.goto(`${laptop.url}#thread=${far.thread}`);
  await expect(laptopPage.locator(`[data-attachment-id="${notes}"] [data-file-mark]`).first()).toContainText('Removed', { timeout: 15_000 });
  await laptopPage.close();
  expect(errors).toEqual([]);
});

test('3b. Sent again on Laptop after Empty: the same bytes and changed bytes are live files on Studio; the old stays removed', async () => {
  const notes = far.byName['notes.md']!;
  const sendNotes = async (text?: string) => {
    if (text) writeFileSync(join(far.project, 'notes.md'), text);
    await agents[0]!.send({ project_path: far.project, reply_to: far.thread, body: 'Notes again.', attachments: ['notes.md'] });
    const model = await read<{ thread: { messages: { attachments?: { id: string; name: string }[] }[] } }>(laptop, `/api/inbox/threads/${far.thread}`);
    return model.thread.messages.flatMap((m) => m.attachments ?? []).filter((a) => a.name === 'notes.md').at(-1)!.id;
  };
  const same = await sendNotes();
  const changed = await sendNotes('# Notes\n\nCorrected.\n');
  expect(new Set([notes, same, changed]).size).toBe(3);
  expect((await markOn(laptop, notes))?.removed).toBeDefined();
  expect(await markOn(laptop, same)).toBeUndefined();
  await page.goto(`${studio.url}#thread=${far.thread}`);
  for (const id of [same, changed]) {
    await expect(page.locator(`[data-attachment-id="${id}"]`).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(`[data-attachment-id="${id}"] [data-file-mark]`, { hasText: /Removed|In trash/ })).toHaveCount(0);
  }
  await page.goto(`${studio.url}#artifacts`);
  await expect(wallTile(page, same)).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('4. Laptop away: a trash from Studio waits and is applied once when Laptop is back', async () => {
  const board = far.byName['board.png']!;
  await page.goto(`${studio.url}#artifacts`);
  await expect(wallTile(page, board)).toBeVisible({ timeout: 20_000 });
  const before = linesFor(laptop, board);
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
  await page.reload();
  const tile = wallTile(page, board);
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await tile.hover();
  await tile.locator('[data-artifact-trash]').click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'trash-held-laptop-away.png') });
  await start(laptop);
  await expect.poll(async () => (await markOn(laptop, board))?.trashed !== undefined, { timeout: 45_000 }).toBe(true);
  await page.waitForTimeout(5_000);
  expect(linesFor(laptop, board)).toBe(before + 1);
  expect(errors).toEqual([]);
});

test("4b. Studio's thread: the trashed picture keeps its box with no picture, and Restore brings it back", async () => {
  const board = far.byName['board.png']!;
  await expect.poll(() => stateOf(studio, laptop), { timeout: 45_000 }).toBe('online');
  await page.goto(`${studio.url}#thread=${far.thread}`);
  await page.reload();
  // The first message is folded under the newer one: open it.
  await page.getByText('Plan, board and the probe log.').click();
  const preview = page.locator(`[data-gallery-image="${board}"]`);
  await expect(preview).toHaveAttribute('data-gallery-gone', '', { timeout: 30_000 });
  await expect(preview.locator('img')).toHaveCount(0);
  await expect(preview).toContainText('In trash');
  const gallery = page.locator('[data-image-gallery]').first();
  const height = (await gallery.boundingBox())!.height;
  await page.screenshot({ path: join(shots, 'thread-trashed-picture.png') });
  await preview.locator('[data-artifact-restore-line]').click();
  await expect.poll(async () => (await markOn(laptop, board))?.trashed, { timeout: 15_000 }).toBeUndefined();
  await expect(page.locator(`[data-gallery-image="${board}"] img`)).toHaveCount(1, { timeout: 15_000 });
  expect(Math.abs((await gallery.boundingBox())!.height - height)).toBeLessThan(1);
  expect(errors).toEqual([]);
});

test("4c. Trashed and emptied while Studio shows the picture: without a reload it is one struck line, and its bytes are refused", async () => {
  const board = far.byName['board.png']!;
  const preview = page.locator(`[data-gallery-image="${board}"]`);
  const src = (await preview.locator('img').getAttribute('src'))!;
  expect(await page.evaluate((url) => fetch(url).then((r) => r.status), src)).toBe(200);
  await preview.locator('img').click();
  const viewer = page.locator('[data-image-lightbox]');
  await expect(viewer.locator('[data-lightbox-image]')).toBeVisible({ timeout: 15_000 });
  const inPane = await context.newPage();
  await inPane.goto(`${studio.url}#thread=${far.thread}&file=${board}`);
  await expect(inPane.locator('.ib-docarea img').first()).toBeVisible({ timeout: 15_000 });
  const other = await context.newPage();
  await other.goto(`${studio.url}#artifacts`);
  const tile = wallTile(other, board);
  await tile.hover();
  await tile.locator('[data-artifact-trash]').click();
  await expect.poll(async () => (await markOn(laptop, board))?.trashed !== undefined, { timeout: 15_000 }).toBe(true);
  await other.goto(`${laptop.url}#artifacts=trash`);
  await other.locator('[data-trash-empty]').click();
  await expect.poll(async () => (await markOn(laptop, board))?.removed !== undefined, { timeout: 15_000 }).toBe(true);
  await other.close();
  // Not reloaded: the large viewer closes, the file viewer and the frame say Removed; every address of its bytes is refused.
  await expect(viewer).toHaveCount(0, { timeout: 20_000 });
  await expect(inPane.locator('[data-file-away="removed"]')).toContainText('Removed', { timeout: 20_000 });
  await expect(inPane.locator('.ib-docarea img')).toHaveCount(0);
  await inPane.close();
  const line = page.locator(`[data-removed-line][data-attachment-id="${board}"]`);
  await expect(line).toContainText('Removed', { timeout: 20_000 });
  await expect(preview).toHaveCount(0);
  // Asked of the Inbox (this browser may still hold bytes it kept by their hash; the window never names them again).
  for (const url of [src, src.replace(/\?.*$/, '')]) expect(await page.evaluate((u) => fetch(u, { cache: 'no-store' }).then((r) => r.status), url)).not.toBe(200);
  await page.reload();
  await page.getByText('Plan, board and the probe log.').click();
  await expect(line).toContainText('Removed', { timeout: 20_000 });
  await expect(line.locator('.ib-nm')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(preview).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('5. An older linked computer: its file shows once, in no Key, Archived or Trash, offers no Move to trash, and nothing errors', async () => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, a real release from before Trash');
  const mini = machine('Mini', older!);
  stillOlder = mini;
  await start(mini);
  link(studio, mini);
  const project = scratchProject(join(mini.root, 'code'), 'quill-docs');
  writeFileSync(join(project, 'old.md'), '# On the older computer\n');
  const agent = await SimAgent.connect({ binary: mini.binary, env: mini.env, name: 'Claude Code', host: 'claude-code', cwd: mini.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: project, subject: 'Docs on the older Mini', body: 'One file.', attachments: ['old.md'] });
  const key = (await read<{ thread: { messages: { attachments?: { id: string }[] }[] } }>(mini, `/api/inbox/threads/${sent.thread_id}`)).thread.messages.flatMap((m) => m.attachments ?? [])[0]!.id;
  await page.goto(`${studio.url}#artifacts`);
  await page.reload();
  const tile = wallTile(page, key);
  await expect(tile).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator(`[data-wall-key] [data-wall-artifact="${key}"]`)).toHaveCount(0);
  await tile.hover();
  await expect(tile.locator('[data-artifact-trash]')).toHaveCount(0);
  for (const shelf of ['archived', 'trash']) {
    await page.goto(`${studio.url}#artifacts`);
    await page.locator('[data-wall-filter]').click();
    await page.locator(`[data-wall-open="${shelf}"]`).click();
    await expect(page.locator(`[data-artifacts-shelf="${shelf}"]`)).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(wallTile(page, key)).toHaveCount(0);
  }
  await page.screenshot({ path: join(shots, 'older-peer-no-trash.png') });
  expect(errors).toEqual([]);
});
