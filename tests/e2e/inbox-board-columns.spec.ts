/**
 * The Board's columns as the person names them (board/EditColumnsDialog.tsx, board/boardColumns.tsx) in a real
 * Chromium against the compiled binary, an agent writing cards through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - ⋮ → Edit columns opens the five; a rename, New column (counting as In progress) and Done save as they go, and
 *    focus goes back to the ⋮;
 *  - the Board draws the new column; a card dragged there from Todo is In progress in the store and sits in the new
 *    column; the agent's own move of it to In review and back lands it in the first In progress column;
 *  - Restore default columns puts the five back; no word an agent reads changed (the card tool still answers states).
 *
 * The Inbox runs in a temp data dir with PLANNOTATOR_TEST_SANDBOX and PLANNOTATOR_INBOX_CONNECT=0. Build the binary
 * first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

interface World {
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  harbor: string;
  ids: Record<string, string>;
}

let world: World;

test.describe.configure({ mode: 'serial' });

const laneCard = (page: Page, lane: string, id: string) => page.locator(`.ib-blanes [data-lane="${lane}"] .ib-bcard[data-card-id="${id}"]`);
const laneNames = (page: Page) => page.locator('.ib-blanes .ib-lane-l');
const dialog = (page: Page) => page.locator('dialog[data-dialog="board-columns"]');

const stateOf = (page: Page, id: string) =>
  page.evaluate(async (wanted) => {
    const model = (await (await fetch('/api/inbox/cards')).json()) as { cards: { id: string; column: string }[] };
    return model.cards.find((c) => c.id === wanted)?.column ?? null;
  }, id);

async function openEditor(page: Page) {
  await page.locator('.ib-bhead [data-tidy-menu]').click();
  await page.locator('[data-board-edit-columns]').click();
  await expect(dialog(page)).toBeVisible();
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-board-columns-e2e-');
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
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
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  await agent.send({ project_path: harbor, subject: 'Dock schedule', body: 'Started on the dock schedule.' });
  const make = async (title: string, column: string) => ((await agent.card({ op: 'create', project_path: harbor, title, column })).card as { id: string }).id;
  const ids = { dock: await make('Fix the dock schedule', 'todo'), tide: await make('Tide table import', 'in_progress') };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  world = { agent, context, page, errors, harbor, ids };
  await page.goto(`${started.stdout.trim()}#board`);
  await expect(laneCard(page, 'todo', ids.dock)).toBeVisible();
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('Edit columns: the five, a rename and a new In progress column saved as they go; Done puts focus back on the ⋮', async () => {
  const { page } = world;
  await expect(laneNames(page)).toHaveText(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  await openEditor(page);
  await expect(dialog(page).locator('[data-column-name]')).toHaveCount(5);
  const progress = dialog(page).locator('[data-column-row="in_progress"] [data-column-name]');
  await progress.fill('Specification');
  await progress.press('Enter');
  await dialog(page).locator('[data-column-new]').click();
  // A new column goes at the end. Held by its id: once it moves up, the last row is Done.
  const id = await dialog(page).locator('[data-column-row]').last().getAttribute('data-column-row');
  expect(id).toMatch(/^col_/);
  const fresh = dialog(page).locator(`[data-column-row="${id}"]`);
  await expect(fresh.locator('[data-column-name]')).toBeFocused();
  await fresh.locator('[data-column-name]').fill('Implementation');
  await fresh.locator('[data-column-name]').press('Enter');
  // Move it up to sit after Specification.
  await fresh.locator('[data-column-move="up"]').click();
  await fresh.locator('[data-column-move="up"]').click();
  // The editor's list reads as the Board will.
  const names = () => dialog(page).locator('[data-column-name]').evaluateAll((fields) => fields.map((f) => (f as HTMLInputElement).value));
  await expect.poll(names).toEqual(['Backlog', 'Todo', 'Specification', 'Implementation', 'In review', 'Done']);
  await dialog(page).locator('[data-columns-done]').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('.ib-bhead [data-tidy-menu]')).toBeFocused();
  await expect(laneNames(page)).toHaveText(['Backlog', 'Todo', 'Specification', 'Implementation', 'In review', 'Done']);
  expect(world.errors).toEqual([]);
});

test('a card dragged into Implementation is In progress in the store and sits there; an agent’s move lands it in the first', async () => {
  const { page, ids, agent, harbor } = world;
  const implementation = page.locator('.ib-blanes [data-lane^="col_"]');
  await page.locator(`.ib-bcard[data-card-id="${ids.dock}"]`).dragTo(implementation);
  await expect(implementation.locator(`.ib-bcard[data-card-id="${ids.dock}"]`)).toBeVisible();
  expect(await stateOf(page, ids.dock)).toBe('in_progress');
  // The agent's card tool still speaks the five states.
  await agent.card({ op: 'move', card_id: ids.dock, column: 'in_review', you: 'Check the times', project_path: harbor });
  await agent.card({ op: 'move', card_id: ids.dock, column: 'in_progress', project_path: harbor });
  await expect(laneCard(page, 'in_progress', ids.dock)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test('Restore default columns puts the five back, with Undo', async () => {
  const { page } = world;
  await openEditor(page);
  await dialog(page).locator('[data-columns-restore]').click();
  await expect(dialog(page).locator('[data-column-name]')).toHaveCount(5);
  await dialog(page).locator('[data-columns-done]').click();
  await expect(laneNames(page)).toHaveText(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  await page.locator('[data-inbox-toast]').getByRole('button', { name: /Undo/ }).click();
  await expect(laneNames(page)).toHaveText(['Backlog', 'Todo', 'Specification', 'Implementation', 'In review', 'Done']);
  expect(world.errors).toEqual([]);
});
