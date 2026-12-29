/**
 * The `[[` thread picker (issue #4102), in a real Chromium against the compiled binary, with an agent writing through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts): in an open thread's reply box, `[[` and letters open the threads
 * whose titles match, this project's first, the one being replied in left out, the list whole on screen and nothing
 * over its first row; Enter with nothing arrowed onto leaves the words alone; an arrowed row picked with Enter becomes
 * the thread mention a drag puts in, the typed `[[query` gone; an archived thread is offered after the open ones and
 * picks as a grey mention; Escape closes the list and keeps the words.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox -- inbox-thread-picker.spec.ts`.
 * PNGs, light and dark at 1440 by 900, land in .local/proof/inbox-thread-picker/ (under PLANNOTATOR_E2E_PROOF_DIR).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-thread-picker');

interface World {
  url: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  threads: { cache: string; rate: string; card: string; cookie: string; news: string };
}

let world: World;

test.describe.configure({ mode: 'serial' });

const rowButton = (page: Page, id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
const list = (page: Page) => page.locator('[data-thread-picker]');
const titles = (page: Page) => list(page).locator('[data-thread-pick-part="title"]');

async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(proofDir, name) });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-threadpicker-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const billing = scratchProject(join(root, 'src'), 'billing');
  const api = scratchProject(join(root, 'src'), 'api');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const cookie = await agent.send({ project_path: billing, subject: 'Cookie domains in staging', body: 'Staging cookies now use the shared domain.' });
  const card = await agent.send({ project_path: api, subject: 'Rate card for the API', body: 'The rate card is drafted.' });
  const rate = await agent.send({ project_path: billing, subject: 'Rate limit for the public API', body: 'The public API now allows 100 requests a minute.' });
  const news = await agent.send({ project_path: billing, subject: 'Nightly is green', body: 'The nightly build is green.' });
  const cache = await agent.send({ project_path: billing, subject: 'Cache warmup plan', body: 'The cache warms up from the nightly snapshot. Anything to add?' });
  world = {
    url,
    agent,
    context,
    page,
    errors,
    threads: { cache: cache.thread_id as string, rate: rate.thread_id as string, card: card.thread_id as string, cookie: cookie.thread_id as string, news: news.thread_id as string },
  };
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

/**
 * The cache thread open, its reply box open, the field focused. `draft`: the thread holds an earlier test's unsent
 * words, so the box opens by itself once the draft is read (the Reply button shows until then).
 */
async function openReply(page: Page, draft = false) {
  await rowButton(page, world.threads.cache).click();
  await expect(page.locator(`section.ib-pane[data-thread-id="${world.threads.cache}"]`)).toBeVisible();
  const field = page.locator('.ib-rbox textarea').first();
  if (!draft) await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(field).toBeVisible();
  await field.click();
  return field;
}

test('`[[` and letters list the matching threads, this project first; an arrowed row picked with Enter becomes the thread mention', async () => {
  const { page, threads } = world;
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(world.url);
  const field = await openReply(page);
  await page.keyboard.type('Same limit as [[rate');
  await expect(list(page)).toBeVisible();
  await expect(titles(page)).toHaveText(['Rate limit for the public API', 'Rate card for the API']);
  await expect(list(page).locator('[data-thread-pick-heading]')).toHaveText(['This project', 'Other projects']);
  // Whole on screen, and nothing over its first row.
  const box = (await list(page).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  const first = (await list(page).locator('[data-thread-pick]').first().boundingBox())!;
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-thread-pick]')?.getAttribute('data-thread-pick') ?? null, { x: first.x + first.width / 2, y: first.y + first.height / 2 });
  expect(hit).toBe(threads.rate);
  await shot(page, '01-list-light.png');
  // Nothing is active until arrowed onto (the DOM test proves Enter stays the field's then); one arrow picks the first.
  await expect(field).not.toHaveAttribute('aria-activedescendant', /./);
  await page.keyboard.press('ArrowDown');
  await expect(field).toHaveAttribute('aria-activedescendant', /-option-0$/);
  await shot(page, '02-row-active-light.png');
  await page.keyboard.press('Enter');
  await expect(list(page)).toHaveCount(0);
  await expect(page.locator(`.ib-rbox [data-skill-ref-token="ib-mention:${threads.rate}"]`)).toHaveCount(1);
  await expect(field).toHaveValue('Same limit as Rate limit for the public API ');
  await shot(page, '03-picked-light.png');
  // A pick is one edit: one undo takes it back to the typed `[[query`, and redo brings the mention back.
  const chip = page.locator(`.ib-rbox [data-skill-ref-token="ib-mention:${threads.rate}"]`);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('Same limit as [[rate');
  await expect(chip).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(field).toHaveValue('Same limit as Rate limit for the public API ');
  await expect(chip).toHaveCount(1);
});

test('an archived thread is offered after the open ones and picks as a grey mention; Escape closes the list; dark look', async () => {
  const { page, threads } = world;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(world.url);
  // Archive the cookie thread from its row menu.
  await rowButton(page, threads.cookie).click({ button: 'right' });
  await page.locator('[data-row-action="archive"]').click();
  await expect(page.locator('[data-inbox-toast]')).toContainText('Archived');
  await page.locator('.ib-listcol .ib-lhead').hover();
  await page.locator('[data-view-refresh]').click();
  await expect(rowButton(page, threads.cookie)).toHaveCount(0);
  const field = await openReply(page, true);
  await field.fill('');
  await page.keyboard.type('Unlike [[co');
  await expect(list(page)).toBeVisible();
  // The open thread of another project first, the archived one after it ("Cache warmup plan" is the thread replied in:
  // never offered).
  await expect(titles(page)).toHaveText(['Rate card for the API', 'Cookie domains in staging']);
  await expect(list(page).locator('[data-thread-pick-heading]')).toHaveText(['Other projects', 'Archived']);
  await expect(list(page).locator('[data-thread-pick-part="where"]')).toHaveText(['api', 'Archived']);
  await shot(page, '04-archived-dark.png');
  await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
  await expect(field).toHaveValue('Unlike [[co');
  // Closed for that `[[`, as the `#` list stays closed for its `#`: typing on does not bring it back.
  await page.keyboard.type('o');
  await expect(list(page)).toHaveCount(0);
  // A fresh `[[` opens it again.
  await field.fill('');
  await page.keyboard.type('Unlike [[coo');
  await expect(titles(page)).toHaveText(['Cookie domains in staging']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(page.locator(`.ib-rbox [data-skill-ref-token="ib-mention-archived:${threads.cookie}"]`)).toHaveCount(1);
  await shot(page, '05-archived-picked-dark.png');
  expect(world.errors).toEqual([]);
});
