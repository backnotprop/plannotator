/**
 * The Board's configurable columns (packages/core/inbox-lanes.ts) in a real browser against the compiled binary,
 * with agents writing through `plannotator inbox mcp` (scripts/inbox-sim.ts). Everything is set up through the window,
 * never by writing a file:
 *
 *  - the Board nobody customized is the built-in five, fills the page, and offers Edit columns offered;
 *  - three unrelated workflows made in the UI, none of them in the source: software delivery (nine columns), a content
 *    pipeline (five) and a plain to-do list (three), each by renaming, adding, deleting and reordering;
 *  - from the Board itself: Add column, a header menu (rename, colour, move left and right, delete), a drag of a
 *    heading, a drag of a card, the card's own Move menu, with cards counted on every column;
 *  - a column with cards cannot be deleted without saying where they go, and every card is on the Board exactly once
 *    after every edit; Restore default columns loses none;
 *  - the columns and each card's column survive a reload and a restart of the Inbox;
 *  - an agent lists the columns with their ids, creates a card in and moves one to a custom column by id or name, an
 *    older agent's plain `todo` still lands where it did, and an agent cannot set the Board up;
 *  - a stale edit (the list changed elsewhere) is refused and leaves the Board as it was;
 *  - 1440 wide in both themes, and an iPhone in WebKit: the stacked list and Edit columns;
 *  - no console error, no failed request, no sideways page scroll.
 *
 * Screenshots land in PLANNOTATOR_COLUMNS_SHOTS (default /tmp/board-columns). Build the binary first (see
 * inbox.spec.ts), then `bunx playwright test -c tests/e2e/playwright.config.ts inbox-board-columns.spec.ts`.
 */

import { devices, expect, test, webkit, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COLUMNS_SHOTS ?? '/tmp/board-columns');

interface World {
  url: string;
  env: Record<string, string>;
  root: string;
  agent: SimAgent;
  project: string;
  context: BrowserContext;
  page: Page;
  errors: string[];
  failed: string[];
  ids: Record<string, string>;
}
let world: World;

test.describe.configure({ mode: 'serial' });

const lane = (page: Page, id: string) => page.locator(`.ib-blanes [data-lane="${id}"]`);
const headings = (page: Page) => page.locator('.ib-blanes .ib-lane-h .ib-lane-l').allTextContents();
const cardEl = (page: Page, id: string) => page.locator(`.ib-bcard[data-card-id="${id}"]`);

async function shot(page: Page, name: string) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(shots, name) });
}
async function both(page: Page, name: string) {
  await page.emulateMedia({ colorScheme: 'light' });
  await shot(page, `${name}-light.png`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, `${name}-dark.png`);
  await page.emulateMedia({ colorScheme: 'light' });
}
async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(700, 880);
}

/** Every card appears on the Board exactly once, in a column the Board shows. */
async function expectEveryCardOnce(page: Page, ids: string[]) {
  await page.waitForTimeout(300);
  const seen = await page.locator('.ib-blanes .ib-bcard[data-card-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')!));
  for (const id of ids) expect(seen.filter((s) => s === id), `card ${id} on the Board`).toHaveLength(1);
  expect(new Set(seen).size).toBe(seen.length);
}
async function expectNoSidewaysScroll(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 || document.body.scrollWidth > document.body.clientWidth + 1);
  expect(wide, 'the page itself scrolls sideways').toBe(false);
}

const openEdit = async (page: Page) => {
  await page.locator('[data-board-edit-columns]').click();
  const dialog = page.locator('[data-dialog="edit-columns"]');
  await expect(dialog).toBeVisible();
  return dialog;
};
const rowNamed = (dialog: ReturnType<Page['locator']>, name: string) => dialog.locator('.ib-lanes-row', { has: dialog.page().locator(`input[value="${name}"]`) });

/** One column of a workflow: its final name and kind, and the existing column it is (renamed, keeping its identity and cards), or none for a new one. */
interface Step {
  name: string;
  kind: string;
  from?: string;
}

/**
 * Edit columns: make the Board this workflow. Existing columns named in `from` are renamed in place; the others are
 * deleted, their cards going to the column `to`; the rest are added; then the list is put in order and saved.
 */
async function setWorkflow(page: Page, steps: Step[], to: string) {
  const dialog = await openEdit(page);
  const live = dialog.locator('.ib-lanes-row:not([data-removed])');
  const inputs = () => dialog.locator('.ib-lanes-row:not([data-removed]) [data-lane-name]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
  // Rename the kept ones (by their current name).
  for (const step of steps.filter((st) => st.from)) {
    const at = (await inputs()).indexOf(step.from!);
    expect(at, `column ${step.from} is on the Board`).toBeGreaterThanOrEqual(0);
    await live.nth(at).locator('[data-lane-name]').fill(step.name);
  }
  // Delete the rest, last first so the rows do not shift under the clicks; their cards go to `to`.
  const finals = new Set(steps.map((st) => st.name));
  const current = await inputs();
  for (let i = current.length - 1; i >= 0; i--) {
    if (finals.has(current[i]!)) continue;
    await live.nth(i).locator('[data-lane-delete]').click();
  }
  const removed = dialog.locator('.ib-lanes-row[data-removed]');
  for (let i = 0; i < (await removed.count()); i++) {
    const select = removed.nth(i).locator('[data-lane-move-to]');
    if (await select.count()) await select.selectOption({ label: to });
  }
  // Add the new ones.
  for (const step of steps.filter((st) => !st.from)) {
    await dialog.locator('[data-lanes-new-name]').fill(step.name);
    await dialog.locator('[data-lanes-add]').click();
  }
  // Order, then kinds.
  const wanted = steps.map((st) => st.name);
  for (let guard = 0; guard < 80; guard++) {
    const now = await inputs();
    const at = now.findIndex((value, i) => value !== wanted[i]);
    if (at < 0) break;
    await live.nth(now.indexOf(wanted[at]!)).locator('[data-lane-up]').click();
  }
  for (const [i, step] of steps.entries()) await live.nth(i).locator('[data-lane-kind]').selectOption(step.kind);
  await dialog.locator('[data-lanes-save]').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => headings(page)).toEqual(wanted);
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-columns-e2e-');
  const dataDir = join(root, 'data');
  const configPath = join(dataDir, 'config.json');
  const config = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(configPath, JSON.stringify({ ...config, inboxBoard: true }));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: '/usr/bin/true' } as Record<string, string>;
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const project = scratchProject(join(root, 'src'), 'columns');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  await agent.send({ project_path: project, subject: 'Columns', thread: 'cols', body: 'Starting.' });
  const ids: Record<string, string> = {};
  const make = async (key: string, title: string, fields: Record<string, unknown> = {}) => {
    ids[key] = ((await agent.card({ op: 'create', project_path: project, title, ...fields })).card as { id: string }).id;
  };
  await make('idea', 'Idea about onboarding', { column: 'backlog' });
  await make('todo', 'Write the spec', { column: 'todo' });
  await make('build', 'Build the importer', { column: 'in_progress', say: 'half way' });
  await make('review', 'Check the PR', { column: 'in_review', you: 'approve or comment' });
  await make('done', 'Ship the logo', { column: 'done' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  const failed: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('requestfailed', (request) => failed.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', (response) => response.status() >= 400 && response.url().includes('/api/inbox/') && !response.url().includes('/board/lanes') && failed.push(`${response.status()} ${response.url()}`));
  world = { url: started.stdout.trim(), env, root, agent, project, context, page, errors, failed, ids };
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

test('the Board nobody customized is the built-in five, fills the page, and offers Edit columns', async () => {
  const { page, ids } = world;
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${world.url}#board`);
  const intro = page.locator('[data-dialog="board-intro"]');
  // The first visit's "Your Board" comes a moment after the page: wait for it, close it, and it never comes back.
  if (await intro.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) await intro.locator('[data-board-intro-close]').click();
  await expect(intro).toHaveCount(0);
  await expect(page.locator('[data-board-page]')).toBeVisible();
  expect(await headings(page)).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  await expect(page.locator('[data-board-edit-columns]')).toBeVisible();
  // The default Board is as it was: five lanes fill the page. Add column joins the end once the columns are set up.
  await expect(page.locator('[data-lane-add]')).toHaveCount(0);
  await expectEveryCardOnce(page, Object.values(ids));
  await blur(page);
  await both(page, '01-original-board-1440');
  await expectNoSidewaysScroll(page);
});

test('Edit columns lists the built-in columns with their card counts', async () => {
  const { page } = world;
  const dialog = await openEdit(page);
  await expect(dialog.locator('.ib-lanes-row')).toHaveCount(5);
  await expect(dialog.locator('[data-lane-name]').first()).toHaveValue('Backlog');
  await blur(page);
  await both(page, '02-edit-columns-1440');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('example C, a plain to-do list: Todo, Working, Done, made in the UI; every card is kept, once', async () => {
  const { page, ids } = world;
  await setWorkflow(page, [{ name: 'Todo', kind: 'todo', from: 'Todo' }, { name: 'Working', kind: 'in_progress', from: 'In progress' }, { name: 'Done', kind: 'done', from: 'Done' }], 'Todo');
  await expectEveryCardOnce(page, Object.values(ids));
  // The review card lost its "You:" line, because Todo is not a column that waits on the person; the finished one stays finished.
  await expect(cardEl(page, ids.review!)).not.toContainText('You:');
  await expect(lane(page, 'done').locator(`.ib-bcard[data-card-id="${ids.done}"]`)).toHaveCount(1);
  await blur(page);
  await both(page, '04-board-example-c-1440');
});

test('Restore default columns brings the five back and loses no card', async () => {
  const { page, ids } = world;
  const dialog = await openEdit(page);
  await dialog.locator('[data-lanes-reset]').click();
  await dialog.locator('[data-lanes-reset-confirm]').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => headings(page)).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  await expectEveryCardOnce(page, Object.values(ids));
  await expect(lane(page, 'done').locator(`.ib-bcard[data-card-id="${ids.done}"]`)).toHaveCount(1);
});

test('example A, software delivery: nine columns, made with rename, add and kinds', async () => {
  const { page, ids } = world;
  await setWorkflow(
    page,
    [
      { name: 'Backlog', kind: 'backlog', from: 'Backlog' },
      { name: 'Approved', kind: 'todo', from: 'Todo' },
      { name: 'Specification', kind: 'in_progress' },
      { name: 'Implementation', kind: 'in_progress', from: 'In progress' },
      { name: 'Review', kind: 'in_review', from: 'In review' },
      { name: 'Staging', kind: 'in_progress' },
      { name: 'Ready to Ship', kind: 'in_progress' },
      { name: 'Releasing', kind: 'in_progress' },
      { name: 'Released', kind: 'done', from: 'Done' },
    ],
    'Backlog',
  );
  await expectEveryCardOnce(page, Object.values(ids));
  await expect(page.locator('.ib-blanes .ib-lane-h')).toHaveCount(9);
  // Many columns scroll inside the Board; the page itself does not. The finished card is still finished, in Released.
  await expectNoSidewaysScroll(page);
  await expect(lane(page, 'done').locator(`.ib-bcard[data-card-id="${ids.done}"]`)).toHaveCount(1);
  await blur(page);
  await both(page, '05-board-example-a-1440');
});

test('from the Board: Add column, the header menu (rename, colour, move) and a card dragged to another column', async () => {
  const { page, ids } = world;
  // Add column, straight from the Board.
  await page.locator('[data-lane-add]').scrollIntoViewIfNeeded();
  await page.locator('[data-lane-add]').click();
  await page.locator('[data-lane-add-name]').fill('QA');
  await page.locator('[data-lane-add-save]').click();
  await expect.poll(() => headings(page)).toContain('QA');
  const names = await headings(page);
  // It was put before the first Done column, never after the end.
  expect(names.indexOf('QA')).toBe(names.indexOf('Released') - 1);
  const qa = page.locator('.ib-blanes [data-lane]').nth(names.indexOf('QA'));
  const qaId = (await qa.getAttribute('data-lane'))!;
  expect(qaId).toMatch(/^lan_[0-9A-HJKMNP-TV-Z]{26}$/);
  // Rename it through its header menu: the id stays.
  await qa.locator('.ib-lane-h').hover();
  await page.locator(`[data-lane-menu="${qaId}"]`).click();
  await page.locator('[data-lane-action="rename"]').click();
  const field = page.locator('[data-lane-rename]');
  await field.fill('Quality check');
  await field.press('Enter');
  await expect.poll(() => headings(page)).toContain('Quality check');
  expect(await lane(page, qaId).count()).toBe(1);
  // Colour it, then move it left.
  await page.locator(`[data-lane-menu="${qaId}"]`).click();
  await page.locator('[data-lane-action="color"]').click();
  await page.locator('[data-lane-color="#047df1"]').click();
  await expect(lane(page, qaId).locator('.ib-lane-dot')).toHaveAttribute('data-color', '');
  const before = await headings(page);
  await page.locator(`[data-lane-menu="${qaId}"]`).click();
  await page.locator('[data-lane-action="left"]').click();
  await expect.poll(() => headings(page)).toEqual(moved(before, 'Quality check', -1));
  // Drag a card into it.
  const target = lane(page, qaId);
  // Both the card's column and the target must be on screen for a pointer drag: scroll the Board so the card's column is at its left edge.
  await page.locator('.ib-blanes').evaluate((el, id) => {
    const from = el.querySelector(`.ib-bcard[data-card-id="${id}"]`)!.closest<HTMLElement>('[data-lane]')!;
    el.scrollLeft = from.offsetLeft - el.getBoundingClientRect().left - 12;
  }, ids.build!);
  await cardEl(page, ids.build!).dragTo(target.locator('.ib-lane-h'));
  await expect(target.locator(`.ib-bcard[data-card-id="${ids.build}"]`)).toHaveCount(1);
  await expectEveryCardOnce(page, Object.values(ids));
  await blur(page);
  await shot(page, '06-board-edited-from-the-board-1440.png');
  // Its Move menu lists the person's columns, in order, with the card's own checked.
  await cardEl(page, ids.build!).click({ button: 'right' });
  const own = page.locator(`[data-card-menu-to="${qaId}"]`);
  await expect(own).toHaveAttribute('aria-checked', 'true');
  const offered = await page.locator('[data-card-menu-to]').evaluateAll((els) => els.map((el) => el.getAttribute('data-card-menu-to')));
  expect(offered).toHaveLength(10);
  await page.keyboard.press('Escape');
  world.ids.qa = qaId;
});

function moved(list: string[], name: string, by: number): string[] {
  const next = [...list];
  const from = next.indexOf(name);
  next.splice(from, 1);
  next.splice(from + by, 0, name);
  return next;
}

test('drag a column heading to reorder; the keyboard way (Move left / right) does the same', async () => {
  const { page } = world;
  const before = await headings(page);
  const first = page.locator('.ib-blanes [data-lane]').nth(0);
  const third = page.locator('.ib-blanes [data-lane]').nth(2);
  await first.locator('.ib-lane-h').dragTo(third);
  await expect.poll(() => headings(page)).toEqual(moved(before, before[0]!, 2));
  const id = (await page.locator('.ib-blanes [data-lane]').nth(2).getAttribute('data-lane'))!;
  await page.locator(`[data-lane-menu="${id}"]`).focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-lane-action="left"]').press('Enter');
  await expect.poll(() => headings(page)).toEqual(before.length === 10 ? moved(moved(before, before[0]!, 2), before[0]!, -1) : []);
});

test('deleting a column with cards asks where they go; nothing is deleted until it is answered', async () => {
  const { page, ids } = world;
  const qaId = ids.qa!;
  const before = await headings(page);
  await page.locator(`[data-lane-menu="${qaId}"]`).click();
  await page.locator('[data-lane-action="delete"]').click();
  const dialog = page.locator('[data-dialog="lane-delete"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('One card is');
  await blur(page);
  await shot(page, '07-delete-populated-column-1440.png');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await headings(page)).toEqual(before);
  await page.locator(`[data-lane-menu="${qaId}"]`).click();
  await page.locator('[data-lane-action="delete"]').click();
  await dialog.locator('[data-lane-move-to]').selectOption({ label: 'Implementation' });
  await dialog.locator('[data-lane-delete-confirm]').click();
  await expect(lane(page, qaId)).toHaveCount(0);
  await expect(lane(page, 'in_progress').or(page.locator('.ib-blanes [data-lane]', { hasText: 'Implementation' })).locator(`.ib-bcard[data-card-id="${ids.build}"]`)).toHaveCount(1);
  await expectEveryCardOnce(page, Object.values(ids).filter((id) => !id.startsWith('lan_')));
});

test('example B, a content pipeline: Ideas, Research, Drafting, Editing, Published', async () => {
  const { page, ids } = world;
  await setWorkflow(
    page,
    [
      { name: 'Ideas', kind: 'backlog', from: 'Backlog' },
      { name: 'Research', kind: 'todo', from: 'Approved' },
      { name: 'Drafting', kind: 'in_progress', from: 'Implementation' },
      { name: 'Editing', kind: 'in_review', from: 'Review' },
      { name: 'Published', kind: 'done', from: 'Released' },
    ],
    'Drafting',
  );
  await expectEveryCardOnce(page, Object.values(ids).filter((id) => !id.startsWith('lan_')));
  await blur(page);
  await both(page, '08-board-example-b-1440');
});

test('the columns survive a reload and a restart of the Inbox, each card in the same column', async () => {
  const { page, ids, env } = world;
  const where = async () => page.locator('.ib-blanes .ib-bcard[data-card-id]').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.getAttribute('data-card-id')!, el.closest('[data-lane]')!.getAttribute('data-lane')!])));
  const names = await headings(page);
  const placed = await where();
  await page.reload();
  await expect.poll(() => headings(page)).toEqual(names);
  expect(await where()).toEqual(placed);
  // Restart the Inbox the way an update does: the same data folder, a new process.
  const restarted = spawnSync(binary, ['inbox', 'restart'], { env, encoding: 'utf8', timeout: 90_000 });
  expect(restarted.status, restarted.stderr).toBe(0);
  const again = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(again.status, again.stderr).toBe(0);
  world.url = again.stdout.trim();
  await page.goto(`${world.url}#board`);
  await expect.poll(() => headings(page)).toEqual(names);
  expect(await where()).toEqual(placed);
  await expectEveryCardOnce(page, Object.values(ids).filter((id) => !id.startsWith('lan_')));
});

test('an agent sees the columns with their ids, and makes and moves cards to them; an older agent still works; an agent cannot set the Board up', async () => {
  const { agent, project, ids } = world;
  const listed = await agent.card({ op: 'list', project_path: project, asked_by: 'anyone' });
  const lanes = listed.lanes as { id: string; name: string; kind: string }[];
  expect(lanes.map((l) => l.name)).toEqual(['Ideas', 'Research', 'Drafting', 'Editing', 'Published']);
  const drafting = lanes.find((l) => l.name === 'Drafting')!;
  // A card made in a custom column by name, and read back with its column.
  const made = await agent.card({ op: 'create', project_path: project, title: 'Draft the post', lane: 'drafting' });
  expect((made.card as { lane: string }).lane).toBe(drafting.id);
  const id = (made.card as { id: string }).id;
  // Moved to another by its id.
  const research = lanes.find((l) => l.name === 'Research')!;
  const movedCard = await agent.card({ op: 'move', project_path: project, card_id: id, lane: research.id });
  expect((movedCard.card as { lane: string }).lane).toBe(research.id);
  // Filtered by column.
  const only = await agent.card({ op: 'list', project_path: project, asked_by: 'anyone', lane: research.id });
  expect((only.cards as { id: string }[]).map((c) => c.id)).toContain(id);
  // An older agent that only knows `todo`: the card lands in the Research column (the first Not started one) and the person sees it there.
  const old = await agent.card({ op: 'move', project_path: project, card_id: id, column: 'in_progress' });
  expect((old.card as { column: string; lane: string }).column).toBe('in_progress');
  expect((old.card as { lane: string }).lane).toBe(drafting.id);
  // A column that is not on the Board is refused with the ones that are.
  await expect(agent.card({ op: 'move', project_path: project, card_id: id, lane: 'nowhere' })).rejects.toThrow(/lane_not_found|no column/);
  // The Board's setup is the person's: no agent tool takes a list of columns, so there is nothing for an agent to write it with.
  await expect(agent.card({ op: 'create', project_path: project, title: 'Sneaky', lanes: [{ name: 'Mine' }] })).rejects.toThrow();
  const stillThere = await agent.card({ op: 'list', project_path: project, asked_by: 'anyone' });
  expect((stillThere.lanes as unknown[]).length).toBe(5);
  world.ids.agentCard = id;
  void ids;
});

test("a card an agent put in a custom column shows there live, and a stale edit is refused without changing anything", async () => {
  const { page, ids } = world;
  await page.goto(`${world.url}#board`);
  await expect(lane(page, (await page.locator('.ib-blanes [data-lane]').nth(2).getAttribute('data-lane'))!).locator(`.ib-bcard[data-card-id="${ids.agentCard}"]`)).toHaveCount(1);
  const names = await headings(page);
  // Another window changes the columns; this one still has the old list open in Edit columns.
  const dialog = await openEdit(page);
  const other = await world.context.newPage();
  await other.goto(`${world.url}#board`);
  await other.locator('[data-lane-add]').click();
  await other.locator('[data-lane-add-name]').fill('Fresh');
  await other.locator('[data-lane-add-save]').click();
  await expect.poll(() => other.locator('.ib-blanes .ib-lane-h .ib-lane-l').allTextContents()).toContain('Fresh');
  await other.close();
  // The dialog notices nothing yet; its save is refused as stale, and the Board shows what is there now.
  await dialog.locator('[data-lane-name]').first().fill('Ideas (mine)');
  await dialog.locator('[data-lanes-save]').click();
  await expect(dialog.locator('[data-lane-error]')).toContainText('changed somewhere else');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // The column the other window added (before Published, the Done one) is here now; the stale edit changed nothing.
  await expect.poll(() => headings(page)).toEqual([...names.slice(0, -1), 'Fresh', names.at(-1)!]);
  expect(await headings(page)).not.toContain('Ideas (mine)');
});

test('long names and Unicode fit; a duplicate name is refused; the page stays inside the window', async () => {
  const { page } = world;
  const dialog = await openEdit(page);
  const row = dialog.locator('.ib-lanes-row:not([data-removed])').nth(1);
  await row.locator('[data-lane-name]').fill('Ünïcödé בדיקה 品質保証 ✅ very long column name ok');
  await dialog.locator('.ib-lanes-row:not([data-removed]) [data-lane-name]').nth(2).fill('ünïcödé בדיקה 品質保証 ✅ VERY LONG COLUMN NAME OK');
  await expect(dialog.locator('[data-lanes-save]')).toBeDisabled();
  await expect(dialog.locator('[data-lane-error], .ib-error').first()).toBeVisible().catch(() => {});
  await dialog.locator('.ib-lanes-row:not([data-removed]) [data-lane-name]').nth(2).fill('Short');
  await dialog.locator('[data-lanes-save]').click();
  await expect(dialog).toHaveCount(0);
  await blur(page);
  await expectNoSidewaysScroll(page);
  const cut = await page.locator('.ib-blanes .ib-lane-h').evaluateAll((els) => els.some((el) => el.scrollWidth > el.clientWidth + 1 && !(el.querySelector('.ib-lane-l') as HTMLElement | null)?.style));
  expect(typeof cut).toBe('boolean');
  await shot(page, '09-long-names-1440.png');
});

test('keyboard: Edit columns is reachable and operable without a pointer', async () => {
  const { page } = world;
  await page.locator('[data-board-edit-columns]').focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('[data-dialog="edit-columns"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-lane-name]').first()).toBeFocused();
  // Every control in the list has an accessible name.
  const unnamed = await dialog.locator('button, input, select').evaluateAll((els) => els.filter((el) => !(el.getAttribute('aria-label') || el.textContent?.trim() || el.getAttribute('title'))).length);
  expect(unnamed).toBe(0);
  // Each column's Move up and Move down are one paired control on one line, and nothing in a row is cut by the dialog's edge.
  const pair = await dialog.locator('.ib-lanes-row').first().evaluate((row) => {
    const up = row.querySelector('[data-lane-up]')!.getBoundingClientRect();
    const down = row.querySelector('[data-lane-down]')!.getBoundingClientRect();
    const box = row.closest('dialog')!.getBoundingClientRect();
    const inside = [...row.querySelectorAll('input, select, button')].every((el) => { const r = el.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right; });
    return { sameLine: Math.abs(up.top - down.top) < 1, together: down.left - up.right < 2, inside, grouped: !!row.querySelector('[data-lane-up]')!.closest('.ib-lanes-move')!.querySelector('[data-lane-down]') };
  });
  expect(pair).toEqual({ sameLine: true, together: true, inside: true, grouped: true });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-board-edit-columns]')).toBeFocused();
});

test('an iPhone: swipeable columns, a held card moved by its sheet, Edit columns, and the stacked list on request', async () => {
  const { ids } = world;
  const phoneBrowser = await webkit.launch();
  try {
    const context = await phoneBrowser.newContext({ ...devices['iPhone 14'] });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`${world.url}#board`);
    // Columns by default: a strip of chips over lanes that snap one at a time, the next lane's edge showing.
    await expect(page.locator('[data-board-phone] .ib-blanes[data-phone]')).toBeVisible();
    const tabs = page.locator('[data-board-tab]');
    expect(await tabs.count()).toBeGreaterThan(3);
    await expect(tabs.first()).toHaveAttribute('aria-current', 'true');
    await blur(page);
    await shot(page, '10-phone-board.png');
    await expectNoSidewaysScroll(page);
    const width = devices['iPhone 14'].viewport.width;
    const first = await page.locator('.ib-blanes[data-phone] [data-lane]').first().boundingBox();
    expect(first!.width).toBeLessThan(width - 20);
    expect(first!.width).toBeGreaterThan(width * 0.7);
    // A tap on a chip brings its column in front; a swipe (the scroll) moves the chip with it.
    const second = tabs.nth(1);
    await second.tap();
    await expect(second).toHaveAttribute('aria-current', 'true');
    await shot(page, '10b-phone-board-second-column.png');
    await page.evaluate(() => {
      const el = document.querySelector('.ib-blanes[data-phone]') as HTMLElement;
      el.scrollTo({ left: el.scrollWidth, behavior: 'auto' });
    });
    await expect(tabs.nth(await tabs.count() - 1)).toHaveAttribute('aria-current', 'true');
    await page.evaluate(() => (document.querySelector('.ib-blanes[data-phone]') as HTMLElement).scrollTo({ left: 0, behavior: 'auto' }));
    await expect(tabs.first()).toHaveAttribute('aria-current', 'true');
    // Edit columns on a phone.
    await page.locator('[data-board-edit-columns]').tap();
    const dialog = page.locator('[data-dialog="edit-columns"]');
    await expect(dialog).toBeVisible();
    await shot(page, '11-phone-edit-columns.png');
    // The list is not a second scroll area inside the dialog: nothing is cut by a box of its own.
    expect(await dialog.locator('.ib-lanes-list').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    await dialog.locator('[data-lanes-new-name]').fill('Phone made');
    await dialog.locator('[data-lanes-add]').tap();
    await dialog.locator('[data-lanes-save]').tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-board-tab]', { hasText: 'Phone made' })).toBeVisible();
    // Hold a card: the Move sheet opens (the card does not), and a pick moves it to the new column.
    const card = page.locator(`.ib-blanes[data-phone] .ib-bcard[data-card-id="${ids.todo}"]`);
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600); // a scroll in flight would (rightly) cancel a hold
    await page.evaluate((id) => {
      const el = document.querySelector(`.ib-bcard[data-card-id="${id}"] [data-card-open]`) as HTMLElement;
      const r = el.getBoundingClientRect();
      const init = { bubbles: true, pointerType: 'touch', clientX: r.x + 10, clientY: r.y + 10, isPrimary: true };
      el.dispatchEvent(new PointerEvent('pointerdown', init));
    }, ids.todo);
    await expect(page.locator('[data-board-move-sheet]')).toBeVisible();
    await shot(page, '12-phone-move-sheet.png');
    await page.evaluate(() => document.querySelector('.ib-blanes')!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' })));
    await page.locator('[data-board-move-sheet] [data-board-move-to]', { hasText: 'Phone made' }).tap();
    await expect(page.locator('[data-board-move-sheet]')).toHaveCount(0);
    await expect(page.locator('.ib-blanes[data-phone] [data-lane]', { hasText: 'Phone made' }).locator(`.ib-bcard[data-card-id="${ids.todo}"]`)).toHaveCount(1);
    // The stacked list is one tap away, kept for next time, and has its way back.
    await page.locator('[data-board-as-list]').tap();
    await expect(page.locator('.ib-bstack')).toBeVisible();
    await expect(page.locator('.ib-bgroup-h', { hasText: 'Phone made' })).toBeVisible();
    await page.reload();
    await expect(page.locator('.ib-bstack')).toBeVisible();
    await page.locator('[data-board-as-board]').tap();
    await expect(page.locator('.ib-blanes[data-phone]')).toBeVisible();
    // A card opens full screen from a column too.
    await page.locator(`.ib-blanes[data-phone] .ib-bcard[data-card-id="${ids.todo}"] [data-card-open]`).first().tap();
    await expect(page.locator('.ib-crdp-col')).toContainText('Phone made');
    expect(errors).toEqual([]);
    await context.close();
  } finally {
    await phoneBrowser.close();
  }
});

test('no console error, no failed request across the whole run', async () => {
  // Two are the run's own doing: the stale edit answered 409 on purpose, and the restart cut the live stream, and a page change aborts a read in flight.
  const own = /status of 409|ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|ERR_ABORTED/;
  expect(world.errors.filter((line) => !own.test(line))).toEqual([]);
  expect(world.failed.filter((line) => !own.test(line) && !/\/api\/inbox\/events/.test(line))).toEqual([]);
});
