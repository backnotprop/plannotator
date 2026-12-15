/**
 * Mark done (the Done pile), proved against the compiled binary under a temp data dir, with an agent writing through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 * - desktop (1440 wide): a right-click's Mark done moves the row into the Done band at once, with Archive's toast;
 *   Undo puts it back; marked again, Not done in its menu brings it back; marked again, the person's reply brings it
 *   back to its place;
 * - a phone (390 wide, touch): the row's sheet offers Mark done, the row moves into Done, and the toast's Undo takes it
 *   out.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-mark-done.spec.ts --project=chromium`.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let world: { url: string; agent: SimAgent; threads: string[] };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-mark-done-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const path = scratchProject(join(root, 'src'), 'harbor');
  const threads = [];
  for (const [i, subject] of ['Tide window check for the outer wall', 'Dock lights schedule for winter'].entries()) {
    threads.push(String((await agent.send({ project_path: path, subject, body: `${subject}: in. Nothing to answer.`, agent_session: `ses_done_${i}` } as Parameters<SimAgent['send']>[0])).thread_id));
  }
  world = { url: started.stdout.trim().replace(/\/$/, ''), agent, threads };
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const inDone = (page: Page, id: string) => body(page).locator(`.ib-group[data-section-id="done"] [data-thread-id="${id}"]`);
const doneBand = (page: Page) => body(page).locator('.ib-group[data-section-id="done"] > button.ib-band');
const row = (page: Page, id: string) => body(page).locator(`[data-thread-id="${id}"]`);
const menu = (page: Page) => page.locator('[data-row-menu]');
const toast = (page: Page) => page.locator('[data-inbox-toast]');

async function openDone(page: Page) {
  await expect(doneBand(page)).toBeVisible();
  if ((await doneBand(page).getAttribute('aria-expanded')) === 'false') await doneBand(page).click();
}

async function markOnServer(page: Page, id: string) {
  const model = (await (await page.request.get(`${world.url}/api/inbox/threads?archived=exclude`)).json()) as { sections: { threads: { thread_id: string; done?: { how: { kind: string }; back?: true } }[] }[] };
  return model.sections.flatMap((s) => s.threads).find((r) => r.thread_id === id)?.done ?? null;
}

test('desktop: Mark done moves the row into Done at once; Undo, Not done and a reply bring it back', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(world.url);
  const target = world.threads[0]!;
  const markDone = async () => {
    await row(page, target).click({ button: 'right' });
    await menu(page).locator('[data-row-action="done"]').click();
    await openDone(page);
    await expect(inDone(page, target)).toBeVisible();
  };

  await row(page, target).click({ button: 'right' });
  await expect(menu(page).locator('[data-row-action]').last()).toHaveAttribute('data-row-action', 'archive');
  await expect(menu(page).locator('[data-row-action="done"]')).toHaveText('Mark done');
  await menu(page).locator('[data-row-action="done"]').click();
  await expect(toast(page)).toContainText('Marked done');
  await openDone(page);
  await expect(inDone(page, target)).toBeVisible();
  expect((await markOnServer(page, target))?.how.kind).toBe('marked');

  // Undo: back where it was, no mark.
  await toast(page).locator('[data-toast-undo]').click();
  await expect(inDone(page, target)).toHaveCount(0);
  expect(await markOnServer(page, target)).toBeNull();

  // Not done, from its menu in Done.
  await markDone();
  await inDone(page, target).click({ button: 'right' });
  await menu(page).locator('[data-row-action="not-done"]').click();
  await expect(inDone(page, target)).toHaveCount(0);
  // Back in the group it came from, which may start folded (Mark done read it, so often Quiet).
  const home = (await (await page.request.get(`${world.url}/api/inbox/threads?archived=exclude`)).json()) as { sections: { id: string; threads: { thread_id: string }[] }[] };
  const homeId = home.sections.find((section) => section.threads.some((thread) => thread.thread_id === target))?.id;
  expect(homeId && homeId !== 'done').toBeTruthy();
  const band = body(page).locator(`.ib-group[data-section-id="${homeId}"] > button.ib-band`);
  if ((await band.getAttribute('aria-expanded')) === 'false') await band.click();
  await expect(body(page).locator(`.ib-group[data-section-id="${homeId}"] [data-thread-id="${target}"]`)).toBeVisible();
  expect(await markOnServer(page, target)).toBeNull();

  // The person writing after the mark brings it back (no wrap-up window for the person's own words).
  await markDone();
  const status = await page.evaluate(
    async ({ id }) => (await fetch(`/api/inbox/messages/${id}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotency_key: 'mark-done-e2e-reply', words: 'One more thing on the outer wall.', questions: [] }) })).status,
    { id: target },
  );
  expect(status).toBe(200);
  await expect.poll(async () => (await markOnServer(page, target))?.back ?? false).toBe(true);
  await page.reload();
  await expect(body(page).locator('.ib-group[data-section-id]').first()).toBeVisible();
  await expect(inDone(page, target)).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});

test("phone: the row's sheet marks it done; the toast's Undo takes it out", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(world.url);
  const target = world.threads[1]!;
  await expect(row(page, target)).toBeVisible();
  const box = (await row(page, target).boundingBox())!;
  await row(page, target).dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.x + 60, clientY: box.y + box.height / 2 });
  await expect(page.locator('.ib-pm-pos[data-phone] [data-row-menu]')).toBeVisible();
  await menu(page).locator('[data-row-action="done"]').tap();
  await expect(toast(page)).toContainText('Marked done');
  await openDone(page);
  await expect(inDone(page, target)).toBeVisible();
  await toast(page).locator('[data-toast-undo]').tap();
  await expect(inDone(page, target)).toHaveCount(0);
  expect(await markOnServer(page, target)).toBeNull();
  expect(errors).toEqual([]);
  await context.close();
});
