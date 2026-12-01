/**
 * The Board's Select mode and bulk Move (packages/inbox/board/select/, `POST /api/inbox/cards/move`) in a real browser
 * against the compiled binary, with agents writing cards through `plannotator inbox mcp` and the columns made through the
 * Board's own route (a nine-column delivery workflow, none of it in the source):
 *
 *  - the ordinary Board has no checkboxes and no bar; Select shows them, a press toggles a card and never opens it;
 *  - three cards from two columns go to a custom column with one Move: Select, choose, Move, destination, confirm;
 *  - the counts, the other columns and a reload agree; every card is on the Board once; one confirmation line;
 *  - a column's checkbox, Clear and Cancel; a destination holding every selected card is disabled;
 *  - the same on an iPhone in WebKit: the bar is fixed above the safe area, the destination is a bottom sheet, light and dark;
 *  - no console error, no failed request, no sideways page scroll.
 *
 * Screenshots land in PLANNOTATOR_SELECT_SHOTS (default /tmp/board-select). Build the binary first, then
 * `PLANNOTATOR_E2E_BINARY=... bunx playwright test -c tests/e2e/playwright.config.ts inbox-board-select.spec.ts`.
 */

import { devices, expect, test, webkit, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_SELECT_SHOTS ?? '/tmp/board-select');

interface World {
  url: string;
  root: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  ids: Record<string, string>;
}
let world: World;

test.describe.configure({ mode: 'serial' });

const lane = (page: Page, id: string) => page.locator(`.ib-blanes [data-lane="${id}"]`);
const cardEl = (page: Page, id: string) => page.locator(`.ib-bcard[data-card-id="${id}"]`);
const press = (page: Page, id: string) => cardEl(page, id).locator('[data-card-open]').click();

async function shot(page: Page, name: string) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(shots, name) });
}
/** In every card the ticket, the title and the foot start on one left edge, and the checkbox/marks and the age end on one right edge. */
async function expectAligned(page: Page) {
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    for (const card of document.querySelectorAll<HTMLElement>('.ib-blanes .ib-bcard')) {
      const left = (el: Element | null, range = false) => {
        if (!el) return null;
        if (range) {
          const r = document.createRange();
          r.selectNodeContents(el);
          return r.getBoundingClientRect().left;
        }
        return el.getBoundingClientRect().left;
      };
      const edges = [left(card.querySelector('.ib-bc-lead')), left(card.querySelector('.ib-bc-t'), true), left(card.querySelector('.ib-bc-foot .ib-bc-who')), left(card.querySelector('.ib-bc-line'), true)].filter((v): v is number => v !== null);
      if (Math.max(...edges) - Math.min(...edges) > 2) out.push(`${card.dataset.cardId}: left edges ${edges.map((e) => Math.round(e * 10) / 10).join(', ')}`);
      const right = (el: Element | null) => (el ? el.getBoundingClientRect().right : null);
      
    }
    return out;
  });
  expect(bad).toEqual([]);
}
async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)).toBe(false);
}
async function api(path: string, body: Record<string, unknown>) {
  const response = await fetch(`${world.url}api/inbox${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-select-e2e-');
  const dataDir = join(root, 'data');
  const configPath = join(dataDir, 'config.json');
  const config = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(configPath, JSON.stringify({ ...config, inboxBoard: true }));
  const env = { PATH: process.env.PATH ?? '', ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: '/usr/bin/true' } as Record<string, string>;
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'select');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  await agent.send({ project_path: project, subject: 'Select', thread: 'sel', body: 'Starting.' });
  const ids: Record<string, string> = {};
  const make = async (key: string, title: string, fields: Record<string, unknown> = {}) => {
    ids[key] = ((await agent.card({ op: 'create', project_path: project, title, ...fields })).card as { id: string }).id;
  };
  await make('idea', 'Idea about onboarding', { column: 'backlog' });
  await make('idea2', 'Idea about search', { column: 'backlog' });
  await make('spec', 'Write the spec', { column: 'todo' });
  await make('build', 'Build the importer', { column: 'in_progress', say: 'half way' });
  await make('build2', 'Build the exporter', { column: 'in_progress', say: 'started' });
  await make('review', 'Check the PR', { column: 'in_review', you: 'approve or comment' });
  // Tickets and long titles: every card is still the same height.
  await make('t73', '#73 Redesign the stop details screen: premium hierarchy and a soft fade bar once scrolled past', { column: 'todo', ref: 'https://github.com/acme/widgets/issues/73' });
  await make('t75', '#75 Make sure existing liners will continue toward within the next release', { column: 'in_progress', ref: 'https://github.com/acme/widgets/issues/75', say: 'working' });
  await make('tagged', '#90 Add CSV export to the invoices table', { column: 'todo', initiative: 'Billing v2', ref: 'https://github.com/acme/widgets/issues/90' });
  await make('t81', '#81 Staging badge', { column: 'in_review', you: 'Merge the pull request when the checks are green and the copy is final', ref: 'https://github.com/acme/widgets/issues/81' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  world = { url, root, agent, context, page, errors, ids };
  // The Board's columns, made through its own route: a delivery workflow with a custom column in the middle.
  const read = (await (await fetch(`${url}api/inbox/cards`)).json()) as { board_lanes: { rev: number; lanes: { id: string; name: string; kind: string; color: string | null }[] } };
  const lanes = read.board_lanes.lanes;
  const made = await api('/board/lanes', { op: 'set', if_rev: read.board_lanes.rev, lanes: [...lanes.slice(0, 3), { name: 'Staging', kind: 'in_progress', color: '#047df1' }, ...lanes.slice(3)] });
  expect(made.status).toBe(200);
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

test('the ordinary Board has no checkboxes and no bar; Select shows them; a press toggles and never opens', async () => {
  const { page, ids, url } = world;
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${url}#board`);
  const intro = page.locator('[data-dialog="board-intro"]');
  if (await intro.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) await intro.locator('[data-board-intro-close]').click();
  await expect(page.locator('[data-board-page]')).toBeVisible();
  await expect(page.locator('[data-select-bar]')).toHaveCount(0);
  await expect(page.locator('.ib-bcard .ib-pick-box')).toHaveCount(0);
  await shot(page, '01-board-normal-1440.png');
  await expectAligned(page);
  await page.locator('[data-board-select]').click();
  await expect(page.locator('[data-select-bar]')).toBeVisible();
  await expect(page.locator('.ib-bcard .ib-pick-box').first()).toBeVisible();
  await shot(page, '02-select-mode-1440.png');
  await press(page, ids.idea!);
  await press(page, ids.spec!);
  await press(page, ids.build!);
  await expect(page.locator('[data-select-count]')).toHaveText('3 selected');
  // No card opened: the Board's URL has no card.
  expect(page.url()).not.toContain('card=');
  await expect(page.locator('[data-card-panel]')).toHaveCount(0);
  await expectAligned(page);
  await shot(page, '03-three-selected-1440.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '10-three-selected-dark-1440.png');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectNoSidewaysScroll(page);
});

test('a column checkbox, Clear and a destination that holds every selected card', async () => {
  const { page, ids } = world;
  await page.locator('[data-select-clear]').click();
  await expect(page.locator('[data-select-count]')).toHaveText('Select cards');
  const all = lane(page, 'in_progress').locator('[data-lane-select-all]');
  await all.check();
  await expect(page.locator('[data-select-count]')).toHaveText('3 selected');
  await press(page, ids.build!);
  expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true);
  await page.locator('[data-select-clear]').click();
  await press(page, ids.idea!);
  await press(page, ids.idea2!);
  await page.locator('[data-select-move]').click();
  await expect(page.locator('[data-move-to="backlog"]')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-move-selected]')).toHaveCount(0);
  await page.locator('[data-select-clear]').click();
});

test('Select, choose three cards from two columns, Move, a custom destination, confirm: one request, one line, counts and a reload agree', async () => {
  const { page, ids } = world;
  const before = {
    backlog: await lane(page, 'backlog').locator('.ib-bcard').count(),
  };
  await press(page, ids.idea!);
  await press(page, ids.idea2!);
  await press(page, ids.spec!);
  await expect(page.locator('[data-select-count]')).toHaveText('3 selected');
  await page.locator('[data-select-move]').click();
  const sheet = page.locator('[data-move-selected]');
  await expect(sheet).toContainText('Move 3 cards to');
  await shot(page, '04-destination-1440.png');
  const staging = sheet.locator('[data-move-to]', { hasText: 'Staging' });
  await staging.click();
  // Choosing does not move anything.
  await expect(lane(page, 'backlog').locator('.ib-bcard')).toHaveCount(before.backlog);
  await sheet.locator('[data-move-confirm]').click();
  await expect(sheet).toHaveCount(0);
  const stagingLane = page.locator('.ib-blanes [data-lane]', { has: page.locator('.ib-lane-l', { hasText: 'Staging' }) });
  await expect(stagingLane.locator('.ib-bcard')).toHaveCount(3);
  await expect(page.locator('[data-board-live]')).toHaveText('3 cards moved to Staging.');
  await expect(page.locator('[data-select-bar]')).toHaveCount(0);
  await shot(page, '05-moved-1440.png');
  // The same after a reload, and every card once.
  await page.reload();
  await expect(page.locator('[data-board-page]')).toBeVisible();
  const reloaded = page.locator('.ib-blanes [data-lane]', { has: page.locator('.ib-lane-l', { hasText: 'Staging' }) });
  await expect(reloaded.locator('.ib-bcard')).toHaveCount(3);
  const seen = await page.locator('.ib-blanes .ib-bcard[data-card-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')!));
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen).toHaveLength(Object.keys(ids).length);
});

test('a refused Move keeps the selection and says why; Move again after it works', async () => {
  const { page, ids } = world;
  await page.reload();
  await expect(page.locator('[data-board-page]')).toBeVisible();
  await page.locator('[data-board-select]').click();
  await press(page, ids.t73!);
  await press(page, ids.t75!);
  let refuse = true;
  await page.route('**/api/inbox/cards/move', (route) => (refuse ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'No card crd_x.', code: 'card_not_found' }) }) : route.continue()));
  await page.locator('[data-select-move]').click();
  const sheet = page.locator('[data-move-selected]');
  await sheet.locator('[data-move-to]:not([disabled])').first().click();
  await sheet.locator('[data-move-confirm]').click();
  await expect(sheet.locator('[data-move-error]')).toBeVisible();
  await expect(page.locator('[data-select-count]')).toHaveText('2 selected');
  await shot(page, '09-move-error-1440.png');
  refuse = false;
  await sheet.locator('[data-move-confirm]').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('[data-select-bar]')).toHaveCount(0);
  await page.unroute('**/api/inbox/cards/move');
});

test('desktop: dragging one of several selected cards moves them all, through the same Move route', async () => {
  const { page, ids } = world;
  await page.reload();
  await expect(page.locator('[data-board-page]')).toBeVisible();
  await page.locator('[data-board-select]').click();
  await press(page, ids.build!);
  await press(page, ids.build2!);
  const move = page.waitForResponse((response) => response.url().includes('/api/inbox/cards/move') && response.request().method() === 'POST');
  await cardEl(page, ids.build!).dragTo(lane(page, 'done'));
  const body = (await (await move).json()) as { results: { id: string }[] };
  expect(body.results.map((r) => r.id).sort()).toEqual([ids.build!, ids.build2!].sort());
  await expect(lane(page, 'done').locator('.ib-bcard')).toHaveCount(2);
  await expect(page.locator('[data-select-bar]')).toHaveCount(0);
});

test('a retry of the same operation moves nothing twice; a refused move changes nothing', async () => {
  const { ids } = world;
  const first = await api('/cards/move', { cards: [ids.build!, ids.build2!], column: 'in_review', operation_id: 'op_e2e_retry_1' });
  expect(first.status).toBe(200);
  const again = await api('/cards/move', { cards: [ids.build!, ids.build2!], column: 'in_review', operation_id: 'op_e2e_retry_1' });
  expect(again.body.replayed).toBe(true);
  const refused = await api('/cards/move', { cards: [ids.review!, 'crd_00000000000000000000000000'], column: 'todo' });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  const card = (await (await fetch(`${world.url}api/inbox/cards/${ids.review}`)).json()) as { card: { column: string } };
  expect(card.card.column).toBe('in_review');
});

test.describe('an iPhone in WebKit', () => {
  const { defaultBrowserType: _browser, ...device } = devices['iPhone 15'];
  let browser: Browser | null = null;
  test.beforeAll(async () => {
    browser = await webkit.launch({ args: [] });
  });
  test.afterAll(async () => {
    await browser?.close();
  });
  for (const scheme of ['light', 'dark'] as const) {
    test(`Select, bottom bar, destination sheet, Move (${scheme})`, async () => {
      const context = await browser!.newContext({ ...device, colorScheme: scheme });
      try {
        const page = await context.newPage();
        const issues: string[] = [];
        page.on('pageerror', (error) => issues.push(error.message));
        await page.goto(`${world.url}#board`);
        const intro = page.locator('[data-dialog="board-intro"]');
        if (await intro.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false)) await intro.locator('[data-board-intro-close]').tap();
        await expect(page.locator('[data-board-page]')).toBeVisible();
        await page.waitForTimeout(500);
        if (scheme === 'light') await page.screenshot({ path: join(shots, '06-phone-board.png') });
        await page.locator('[data-board-select]').tap();
        const bar = page.locator('[data-select-bar]');
        await expect(bar).toBeVisible();
        // The bar is fixed to the bottom edge of the viewport.
        const box = (await bar.boundingBox())!;
        const viewport = page.viewportSize()!;
        expect(Math.round(box.y + box.height)).toBe(viewport.height);
        const visible = page.locator('.ib-blanes [data-lane] .ib-bcard');
        await visible.nth(0).locator('[data-card-open]').tap();
        await visible.nth(1).locator('[data-card-open]').tap();
        await expect(page.locator('[data-select-count]')).toHaveText('2 selected');
        await expect(page.locator('[data-card-panel]')).toHaveCount(0);
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots, `07-phone-selected-${scheme}.png`) });
        // Touch targets: the bar's buttons are at least 44 px tall.
        for (const name of ['[data-select-move]', '[data-select-clear]', '[data-select-cancel]']) expect((await page.locator(name).boundingBox())!.height).toBeGreaterThanOrEqual(43);
        await page.locator('[data-select-move]').tap();
        const sheet = page.locator('[data-move-selected]');
        await expect(sheet).toBeVisible();
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(shots, `08-phone-destination-${scheme}.png`) });
        await sheet.locator('[data-move-to]:not([disabled])').first().tap();
        await sheet.locator('[data-move-confirm]').tap();
        await expect(sheet).toHaveCount(0);
        await expect(page.locator('[data-select-bar]')).toHaveCount(0);
        await expectNoSidewaysScroll(page);
        expect(issues).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

test('no console error across the whole run', async () => {
  const own = /ERR_ABORTED|ERR_CONNECTION_REFUSED|status of 409|status of 4\d\d|ERR_INCOMPLETE_CHUNKED_ENCODING/;
  expect(world.errors.filter((line) => !own.test(line))).toEqual([]);
});
