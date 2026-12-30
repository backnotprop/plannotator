/**
 * The Board's select mode and bulk Move to (board/useBoardSelect.tsx; the Pull requests board's select mode, on the
 * Board) in a real Chromium against the compiled binary, agents writing cards through `plannotator inbox mcp`
 * (scripts/inbox-sim.ts):
 *
 *  - Select turns every lane card into a checkbox; three ticks across two lanes and two projects; a click picks and
 *    never opens the card;
 *  - Move to lists the five columns; In review moves all three in the store, the mode ends, focus is on Select, and
 *    the toast's Undo puts each back in its own lane, in the store too;
 *  - a refused move (the route answers card_not_found) moves nothing, says so in one line, and keeps the picks.
 *
 * The Inbox runs in a temp data dir with PLANNOTATOR_TEST_SANDBOX and PLANNOTATOR_INBOX_CONNECT=0. Build the binary
 * first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { devices, expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

interface World {
  agents: SimAgent[];
  context: BrowserContext;
  page: Page;
  errors: string[];
  ids: Record<string, string>;
  url: string;
}

let world: World;

test.describe.configure({ mode: 'serial' });

const cardEl = (page: Page, id: string) => page.locator(`.ib-bcard[data-card-id="${id}"]`);
const laneCard = (page: Page, column: string, id: string) => page.locator(`.ib-blanes [data-lane="${column}"] .ib-bcard[data-card-id="${id}"]`);
const toast = (page: Page) => page.locator('[data-inbox-toast]');

/** Each card's column as the store has it now (the window's own read). */
const columns = (page: Page, ids: string[]) =>
  page.evaluate(async (wanted) => {
    const model = (await (await fetch('/api/inbox/cards')).json()) as { cards: { id: string; column: string }[] };
    return wanted.map((id) => model.cards.find((c) => c.id === id)?.column ?? null);
  }, ids);

async function moveTo(page: Page, label: string) {
  await page.locator('[data-board-move]').click();
  const items = page.locator('[data-board-move-menu] [role="menuitem"]');
  await expect(items).toHaveText(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  await page.getByRole('menuitem', { name: label }).click();
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-board-bulk-move-e2e-');
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  // The Board on, its first-visit dialog already seen (inbox-board.spec.ts proves both).
  writeFileSync(join(data, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxBoard: true, inboxBoardIntro: { shownAt: new Date().toISOString() } }));
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: data,
    PLANNOTATOR_TEST_SANDBOX: '1',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const harbor = scratchProject(join(root, 'src'), 'harbor');
  const ledger = scratchProject(join(root, 'src'), 'ledger');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  // A card call never makes a project: a message does.
  await claude.send({ project_path: harbor, subject: 'Dock schedule', body: 'Started on the dock schedule.' });
  await claude.send({ project_path: ledger, subject: 'March close', body: 'Reconciling March.' });
  const make = async (project: string, title: string, column: string) => ((await claude.card({ op: 'create', project_path: project, title, column })).card as { id: string }).id;
  const ids: Record<string, string> = {};
  ids.dock = await make(harbor, 'Fix the dock schedule', 'backlog');
  ids.tide = await make(harbor, 'Tide table import', 'backlog');
  ids.march = await make(ledger, 'Reconcile March', 'todo');
  ids.export = await make(ledger, 'Ledger export', 'todo');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  world = { agents: [claude], context, page, errors, ids, url: started.stdout.trim() };
  await page.goto(`${started.stdout.trim()}#board`);
  await expect(cardEl(page, ids.march)).toBeVisible();
});

test.afterAll(async () => {
  try {
    if (!world) return;
    for (const agent of world.agents) await agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test("the List: every group's mark stands over its cards' marks, an empty group's too, and hovering moves nothing", async () => {
  const { page, ids } = world;
  await page.locator('[data-board-layout-pick="list"]').click();
  await expect(page.locator(`.ib-brow[data-card-id="${ids.march}"]`)).toBeVisible();
  const lefts = (selector: string) => page.locator(selector).evaluateAll((marks) => marks.map((mark) => Math.round(mark.getBoundingClientRect().left)));
  const cards = new Set(await lefts('.ib-brow .ib-smark'));
  const headings = await lefts('[data-list-group] .ib-blgroup-h .ib-smark');
  expect(cards.size).toBe(1);
  expect(headings.length).toBeGreaterThan(2);
  expect(await page.locator('[data-board-list-empty]').count()).toBeGreaterThan(0);
  expect(new Set(headings)).toEqual(cards);
  const fold = page.locator('[data-board-list-fold="todo"]');
  await fold.hover();
  await expect(fold.locator('.ib-fold-chev')).toBeVisible();
  expect(await lefts('[data-list-group] .ib-blgroup-h .ib-smark')).toEqual(headings);
  await page.locator('[data-board-layout-pick="board"]').click();
  await expect(laneCard(page, 'todo', ids.march)).toBeVisible();
});

test('three cards across two lanes move to In review together; the mode ends on Select; Undo puts each back', async () => {
  const { page, ids } = world;
  await expect(page.locator('[role="checkbox"]')).toHaveCount(0);
  await page.locator('[data-board-select="select"]').click();
  await expect(page.locator('.ib-bcard [role="checkbox"]')).toHaveCount(4);
  for (const id of [ids.dock, ids.tide, ids.march]) await cardEl(page, id).locator('[data-card-open]').click();
  expect(page.url()).not.toContain('card=');
  await expect(page.locator('[data-board-picked]')).toHaveText('3 selected');
  await expect(page.locator('.ib-bcard[data-picked]')).toHaveCount(3);
  await expect(page.locator('[data-board-layout-pick]')).toHaveCount(0);
  await moveTo(page, 'In review');
  await expect(laneCard(page, 'in_review', ids.march)).toBeVisible();
  expect(await columns(page, [ids.dock, ids.tide, ids.march, ids.export])).toEqual(['in_review', 'in_review', 'in_review', 'todo']);
  await expect(page.locator('[role="checkbox"]')).toHaveCount(0);
  await expect(page.locator('[data-board-select="select"]')).toBeFocused();
  await expect(toast(page)).toContainText('Moved to In review');
  await toast(page).getByRole('button', { name: /Undo/ }).click();
  await expect(laneCard(page, 'todo', ids.march)).toBeVisible();
  expect(await columns(page, [ids.dock, ids.tide, ids.march])).toEqual(['backlog', 'backlog', 'todo']);
  expect(world.errors).toEqual([]);
});

test('a refused move moves nothing, says so in one line, and keeps the picks', async () => {
  const { page, ids } = world;
  await page.route('**/api/inbox/cards/move', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: `No card ${ids.export}.`, code: 'card_not_found' }) }),
  );
  await page.locator('[data-board-select="select"]').click();
  await cardEl(page, ids.dock).locator('[data-card-open]').click();
  await cardEl(page, ids.export).locator('[data-card-open]').click();
  await moveTo(page, 'Done');
  await expect(page.getByRole('alert')).toHaveText('None of the 2 cards moved: “Ledger export” is no longer on the Board.');
  await expect(page.locator('.ib-bcard[data-picked]')).toHaveCount(2);
  expect(await columns(page, [ids.dock, ids.export])).toEqual(['backlog', 'todo']);
  await page.unroute('**/api/inbox/cards/move');
  await page.locator('[data-board-select="done"]').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test('a lane’s box picks the whole lane, reads mixed when one is unticked, and the lane moves together', async () => {
  const { page, ids } = world;
  await expect(page.locator('[data-board-lane-box]')).toHaveCount(0);
  await page.locator('[data-board-select="select"]').click();
  const backlog = page.locator('.ib-blanes [data-lane="backlog"] [data-board-lane-box] [role="checkbox"]');
  await expect(backlog).toHaveAttribute('aria-label', 'Select all in Backlog');
  await expect(backlog).not.toHaveAttribute('title', /.*/);
  await backlog.click();
  await expect(backlog).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-board-picked]')).toHaveText('2 selected');
  await cardEl(page, ids.tide).locator('[data-card-open]').click();
  await expect(backlog).toHaveAttribute('aria-checked', 'mixed');
  await backlog.click();
  await moveTo(page, 'Todo');
  await expect(laneCard(page, 'todo', ids.dock)).toBeVisible();
  expect(await columns(page, [ids.dock, ids.tide])).toEqual(['todo', 'todo']);
  await expect(toast(page)).toContainText('2 cards');
  await toast(page).getByRole('button', { name: /Undo/ }).click();
  await expect(laneCard(page, 'backlog', ids.dock)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test('a phone: Select in the header, two cards ticked, Move to in the sheet at the bottom, the menu a sheet too', async ({ browser }: { browser: Browser }) => {
  const { ids } = world;
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
  const context = await browser.newContext({ ...pixel, viewport: { width: 390, height: 760 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${world.url}#board`);
    await expect(page.locator('[data-board-view="phone"]')).toBeVisible();
    await page.locator('[data-board-select="select"]').tap();
    await cardEl(page, ids.dock).locator('[data-card-open]').tap();
    await cardEl(page, ids.march).locator('[data-card-open]').tap();
    expect(page.url()).not.toContain('card=');
    const sheet = page.locator('[data-board-sheet]');
    await expect(sheet.locator('[data-board-picked]')).toHaveText('2 selected');
    await expect(page.locator('.ib-bhead [data-board-actions]')).toHaveCount(0);
    // At the bottom of the screen, 44 px to tap.
    const box = (await sheet.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(760);
    expect((await sheet.locator('[data-board-move]').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await sheet.locator('[data-board-move]').tap();
    await expect(page.locator('.ib-pm-pos[data-phone] [data-board-move-menu]')).toBeVisible();
    await page.getByRole('menuitem', { name: 'In progress' }).tap();
    await expect(sheet).toHaveCount(0);
    expect(await columns(page, [ids.dock, ids.march])).toEqual(['in_progress', 'in_progress']);
    await expect(page.locator('[data-board-select="select"]')).toBeFocused();
    await toast(page).getByRole('button', { name: /Undo/ }).tap();
    await expect.poll(() => columns(page, [ids.dock, ids.march])).toEqual(['backlog', 'todo']);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
