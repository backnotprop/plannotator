/**
 * Rename on the opened Board card (#4936), in a real Chromium against compiled Inboxes on loopback, linked
 * through the real CLI pairing: Studio is the window's, MacBook owns one card. Agents write the cards through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 *  1. Studio's own card: the pen after the title turns it into a field holding the title, all selected (a one-line
 *     title's rows below stay put); Enter saves it, and the heading, the lane card, the store and the history
 *     ("Renamed by you") take it, the pen with focus again.
 *  2. Escape cancels with nothing saved and leaves the card open; a second Escape closes the card as before.
 *  3. MacBook's card, from Studio's window: the title is saved on MacBook (its own read), never as a card of
 *     Studio's, and Studio's merged Board shows it after a reload.
 *  4. The other way: Studio's card, from MacBook's window, is saved on Studio, never as a card of MacBook's.
 *  5. An agent renames a card while the person's title field is open: Enter on the untouched field sends nothing,
 *     and the agent's title stays (the reviewer's case on #4937).
 *  6. A phone (Chromium with Pixel 7 emulation): the opened card's pen is a 44 px target, and the rename works the same.
 *
 * Pictures (1440 × 900 @2x, the phone 390 × 760 @2.6x) land in PLANNOTATOR_BOARD_CARD_RENAME_SHOTS, else
 * .local/proof/board-card-rename. Build the binary first (see inbox.spec.ts).
 */

import { devices, expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_BOARD_CARD_RENAME_SHOTS ?? join(repo, '.local/proof/board-card-rename'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let macbook: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];
const ids: Record<string, string> = {};
/** Studio's Codex and its project: an agent renaming a card while the person's title field is open. */
let studioCodex: SimAgent;
let studioProject = '';

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-board-card-rename-${name.toLowerCase()}-`);
  const path = join(root, 'bin');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  // The Board on, its first-visit dialog already seen (inbox-board.spec.ts proves both).
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxBoard: true, inboxBoardIntro: { shownAt: new Date().toISOString() } }));
  return {
    name,
    root,
    dataDir,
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
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;
/** A card's title as its own machine's store has it now (its own cards only: no merged read). */
const titleOn = async (m: Machine, id: string) => (await read<{ cards: { id: string; title: string }[] }>(m, '/api/inbox/cards')).cards.find((card) => card.id === id)?.title ?? null;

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

async function agentOn(m: Machine, name: string, host: string): Promise<SimAgent> {
  const agent = await SimAgent.connect({ binary, env: m.env, name, host, cwd: m.root });
  agents.push(agent);
  return agent;
}

const cardEl = (p: Page, id: string) => p.locator(`.ib-bcard[data-card-id="${id}"]`);
const panel = (p: Page) => p.locator('[data-card-panel]');
const pen = (p: Page) => panel(p).locator('[data-card-rename]');
const field = (p: Page) => panel(p).locator('.ib-crdp-h[data-renaming] input[data-project-name-field]');
const heading = (p: Page) => panel(p).locator('.ib-crdp-h');
const history = (p: Page) => panel(p).locator('.ib-crdp-hist');

async function open(p: Page, id: string): Promise<void> {
  await cardEl(p, id).locator('[data-card-open]').click();
  await expect(panel(p)).toHaveAttribute('data-card-panel', id);
  await expect(history(p)).toBeVisible();
}

async function shot(p: Page, name: string): Promise<void> {
  // Entrances (the panel, a tooltip) have played.
  await p.waitForTimeout(450);
  await p.screenshot({ path: join(shots, name) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  macbook = machine('MacBook');
  await start(studio);
  await start(macbook);
  link(studio, macbook);

  // Studio's Board: a few cards in their lanes, the one renamed first linking a thread.
  const project = scratchProject(join(studio.root, 'src'), 'plannotator');
  studioProject = project;
  const claude = await agentOn(studio, 'Claude Code', 'claude-code');
  const codex = await agentOn(studio, 'Codex', 'codex');
  studioCodex = codex;
  const qr = await claude.send({ project_path: project, subject: 'Phone pairing: QR screens', thread: 'qr', body: 'The QR screens are drawn; screenshots next.' });
  await codex.send({ project_path: project, subject: 'Export a guided review', body: 'Export is wired.' });
  const make = async (agent: SimAgent, title: string, fields: Record<string, unknown> = {}) =>
    ((await agent.card({ op: 'create', project_path: project, title, ...fields })).card as { id: string }).id;
  ids.dark = await make(codex, 'Dark mode for guides');
  ids.menu = await make(claude, 'Board card menu', { column: 'todo' });
  ids.qr = await make(claude, 'Phone pairing QR', { column: 'in_progress', thread_id: qr.thread_id, say: 'QR screens drawn; screenshots next.' });
  ids.export = await make(codex, 'Export a guided review', { column: 'in_progress' });
  ids.vite = await make(codex, 'vite 8 for the review app', { column: 'in_review', you: 'Merge #2412' });

  // MacBook's card: a message there makes its project.
  const far = await agentOn(macbook, 'Claude Code', 'claude-code');
  const farProject = scratchProject(join(macbook.root, 'code'), 'billing-svc');
  await far.send({ project_path: farProject, subject: 'Billing export', body: 'Columns drafted.' });
  ids.far = ((await far.card({ op: 'create', project_path: farProject, title: 'Billing CSV', column: 'in_progress' })).card as { id: string }).id;

  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${studio.url}#board`);
  await expect(cardEl(page, ids.qr)).toBeVisible();
  // MacBook's card is on Studio's merged Board.
  await expect(cardEl(page, ids.far)).toBeVisible({ timeout: 20_000 });
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("1. Studio's card: the pen turns the title into a field; Enter saves it in the panel, the lane, the store and the history", async () => {
  await open(page, ids.qr);
  await expect(heading(page)).toHaveText('Phone pairing QR');
  await expect(pen(page)).toHaveAttribute('aria-label', 'Rename the card');
  await pen(page).hover();
  await expect(page.locator('[data-pn-tooltip]')).toHaveText('Rename');
  await shot(page, '01-opened-card-pen.png');
  const whoTop = async () => (await panel(page).locator('.ib-crdp-who').boundingBox())!.y;
  const before = await whoTop();
  await pen(page).click();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('Phone pairing QR');
  await expect(field(page)).toHaveAttribute('aria-label', 'Card title');
  // A one-line title in the title's own place: nothing below it moves.
  expect(Math.abs((await whoTop()) - before)).toBeLessThanOrEqual(1);
  // All of it selected: typing replaces it.
  await page.keyboard.type('Phone pairing: QR screens and copy');
  await expect(field(page)).toHaveValue('Phone pairing: QR screens and copy');
  await shot(page, '02-renaming.png');
  await page.keyboard.press('Enter');
  await expect(field(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText('Phone pairing: QR screens and copy');
  await expect(pen(page)).toBeFocused();
  await expect(cardEl(page, ids.qr).locator('[data-card-open]')).toContainText('Phone pairing: QR screens and copy');
  await expect.poll(() => titleOn(studio, ids.qr)).toBe('Phone pairing: QR screens and copy');
  await expect(history(page)).toContainText('Renamed by you');
  await expect(history(page)).toContainText('Phone pairing: QR screens and copy');
  await page.mouse.move(5, 5);
  await shot(page, '03-renamed.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '03-renamed-dark.png');
  await page.emulateMedia({ colorScheme: 'light' });
});

test('2. Escape cancels with nothing saved and leaves the card open; a second Escape closes it as before', async () => {
  await pen(page).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('Not this title');
  await page.keyboard.press('Escape');
  await expect(field(page)).toHaveCount(0);
  await expect(panel(page)).toHaveAttribute('data-card-panel', ids.qr);
  await expect(heading(page)).toHaveText('Phone pairing: QR screens and copy');
  await expect(pen(page)).toBeFocused();
  expect(await titleOn(studio, ids.qr)).toBe('Phone pairing: QR screens and copy');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
});

test("3. MacBook's card from Studio's window: saved on MacBook, never as Studio's, and the merged Board shows it", async () => {
  await open(page, ids.far);
  await expect(heading(page)).toHaveText('Billing CSV');
  await pen(page).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('Billing export: CSV columns');
  await page.keyboard.press('Enter');
  await expect(field(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText('Billing export: CSV columns');
  await expect.poll(() => titleOn(macbook, ids.far)).toBe('Billing export: CSV columns');
  expect(await titleOn(studio, ids.far)).toBeNull();
  // Its history is MacBook's, read through the link.
  await expect(history(page)).toContainText('Renamed by you');
  await page.reload();
  await expect(cardEl(page, ids.far).locator('[data-card-open]')).toContainText('Billing export: CSV columns', { timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("4. The other way: Studio's card from MacBook's window is saved on Studio, never as MacBook's", async ({ browser }: { browser: Browser }) => {
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  try {
    const far = await other.newPage();
    const farErrors: string[] = [];
    far.on('pageerror', (error) => farErrors.push(error.message));
    await far.goto(`${macbook.url}#board`);
    // Studio's card is on MacBook's merged Board.
    await expect(cardEl(far, ids.dark)).toBeVisible({ timeout: 20_000 });
    await open(far, ids.dark);
    await expect(heading(far)).toHaveText('Dark mode for guides');
    await pen(far).click();
    await expect(field(far)).toBeFocused();
    await far.keyboard.type('Dark mode for guided reviews');
    await far.keyboard.press('Enter');
    await expect(field(far)).toHaveCount(0);
    await expect(heading(far)).toHaveText('Dark mode for guided reviews');
    await expect.poll(() => titleOn(studio, ids.dark)).toBe('Dark mode for guided reviews');
    expect(await titleOn(macbook, ids.dark)).toBeNull();
    await expect(history(far)).toContainText('Renamed by you');
    expect(farErrors).toEqual([]);
  } finally {
    await other.close();
  }
});

test("5. An agent renames the card while its title field is open: Enter on the untouched field keeps the agent's title", async () => {
  await open(page, ids.export);
  await expect(heading(page)).toHaveText('Export a guided review');
  await pen(page).click();
  await expect(field(page)).toBeFocused();
  await studioCodex.card({ op: 'say', project_path: studioProject, card_id: ids.export, title: 'Export a guided review as HTML' });
  // The lane takes the agent's title; the field keeps what the person sees.
  await expect(cardEl(page, ids.export).locator('[data-card-open]')).toContainText('Export a guided review as HTML');
  await expect(field(page)).toHaveValue('Export a guided review');
  await page.keyboard.press('Enter');
  await expect(field(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText('Export a guided review as HTML');
  expect(await titleOn(studio, ids.export)).toBe('Export a guided review as HTML');
  await expect(history(page)).not.toContainText('Renamed by you');
});

test('6. A phone: the pen is a 44 px target and the rename works the same', async ({ browser }: { browser: Browser }) => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
  const phone = await browser.newContext({ ...pixel, viewport: { width: 390, height: 760 }, colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const small = await phone.newPage();
    const phoneErrors: string[] = [];
    small.on('pageerror', (error) => phoneErrors.push(error.message));
    await small.goto(`${studio.url}#board&card=${ids.menu}`);
    await expect(panel(small)).toHaveAttribute('data-card-panel', ids.menu);
    await expect(heading(small)).toHaveText('Board card menu');
    const box = await pen(small).boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await pen(small).tap();
    await expect(field(small)).toBeFocused();
    await small.keyboard.type('Board card menu: rename');
    await shot(small, '04-phone-renaming.png');
    await small.keyboard.press('Enter');
    await expect(field(small)).toHaveCount(0);
    await expect(heading(small)).toHaveText('Board card menu: rename');
    await expect.poll(() => titleOn(studio, ids.menu)).toBe('Board card menu: rename');
    await shot(small, '05-phone-renamed.png');
    expect(phoneErrors).toEqual([]);
  } finally {
    await phone.close();
  }
});
