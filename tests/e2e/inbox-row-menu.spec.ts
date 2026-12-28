/**
 * The thread row's right-click menu, in a real Chromium against the compiled
 * binary, with an agent writing through `plannotator inbox mcp`
 * (scripts/inbox-sim.ts):
 *
 *  - a right-click on a row opens the menu without opening the thread; Copy
 *    link puts the thread's address on the clipboard (read back here), Copy
 *    thread ID its id, each with a toast;
 *  - the keyboard: Shift+F10 on a focused row opens it, Escape and Tab put
 *    focus back on the row;
 *  - Mark read and Archive from the menu, with the row's own toasts;
 *  - Mention in reply only while a reply holds words not sent yet (the owner,
 *    2026-11-22): none with no thread open or with the open thread's box
 *    empty, there once words are typed, and it puts the row in that reply;
 *  - Rename thread… on a thread that is not open: the thread opens with its
 *    name as a field that keeps focus, and Enter saves the new name to the bar
 *    and the row.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * Screenshots at 1440, light and dark, land in /tmp/row-menu-shots/ (or
 * PLANNOTATOR_ROW_MENU_SHOTS); Mention in reply's three states in
 * .local/proof/inbox-mention-menu/ (under PLANNOTATOR_E2E_PROOF_DIR).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_ROW_MENU_SHOTS ?? '/tmp/row-menu-shots');
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-mention-menu');

const ASK = ['One call for the docs.', '', ':::question', 'Which search index?', '', '- [ ] Pagefind', '- [ ] Orama', ':::'].join('\n');

interface World {
  url: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  threads: { search: string; news: string; release: string; cache: string };
}

let world: World;

test.describe.configure({ mode: 'serial' });

const rowButton = (page: Page, id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
const menu = (page: Page) => page.locator('[data-row-menu]');
/** A screenshot once the menu's and the toast's entrances have played. */
async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, name) });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-rowmenu-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const billing = scratchProject(join(root, 'src'), 'billing');
  const docs = scratchProject(join(root, 'src'), 'docs');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const search = await agent.send({ project_path: docs, subject: 'Docs search', thread: 'search', body: ASK });
  const news = await agent.send({ project_path: billing, subject: 'Nightly is green', thread: 'news', body: 'The nightly build is green.' });
  const release = await agent.send({ project_path: billing, subject: 'Release notes drafted', thread: 'release', body: 'The 0.29 notes are drafted.' });
  const cache = await agent.send({ project_path: billing, subject: 'Cache warmup plan', thread: 'cache', body: 'The cache warms up from the nightly snapshot. Anything to add?' });
  world = {
    url,
    agent,
    context,
    page,
    errors,
    threads: { search: search.thread_id as string, news: news.thread_id as string, release: release.thread_id as string, cache: cache.thread_id as string },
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

test('a right-click opens the menu without opening the thread; Copy link copies the thread address', async () => {
  const { page, threads } = world;
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(world.url);
  const row = rowButton(page, threads.search);
  await expect(row).toBeVisible();
  await row.click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  // No tag used yet in this Inbox: Add tag waits in the thread's ⋯ (inbox-thread-tags.spec.ts).
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Open in its own tab', 'Select', 'Star thread', 'Add to Priority', 'Rename thread…', 'Copy thread', 'Copy link', 'Copy thread ID', 'Mention in new thread', 'Snooze', 'Mark read', 'Archive']);
  await expect(page.locator(`[data-row="${threads.search}"]`)).toHaveAttribute('data-menu', '');
  expect(page.url()).not.toContain('thread=');
  await shot(page, '01-menu-light.png');
  await page.locator('[data-row-action="copy-link"]').click();
  await expect(page.locator('[data-inbox-toast]')).toContainText('Link copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(`${new URL(world.url).origin}/#thread=${threads.search}`);
  expect(copied).toMatch(/^http:\/\/localhost:\d+\/#thread=msg_/);
  expect(page.url()).not.toContain('thread=');
  await shot(page, '02-link-copied-light.png');
  await expect(page.locator(`[data-row="${threads.search}"]`)).not.toHaveAttribute('data-menu', '');
});

test('Mention in new thread opens New message with the thread mentioned, and the mention outlives its draft being deleted and taken back', async () => {
  const { page, threads } = world;
  const mention = page.locator(`dialog[data-compose] [data-skill-ref-token="ib-mention:${threads.search}"]`);
  await rowButton(page, threads.search).click({ button: 'right' });
  await menu(page).getByRole('menuitem', { name: 'Mention in new thread' }).click();
  await expect(mention).toBeAttached();
  await expect(page.locator('dialog[data-compose] textarea')).toBeFocused();
  await page.keyboard.type('has what billing needs too');
  await page.keyboard.press('Escape');
  await page.goto(`${new URL(world.url).origin}/#drafts`);
  await page.locator('[data-draft-delete]').click();
  await expect(page.locator('[data-draft-delete]')).toHaveCount(0);
  await page.locator('[data-toast-undo]').click();
  await page.locator('.ib-draft-open').click();
  await expect(mention).toBeAttached();
  await page.keyboard.press('Escape');
  await page.locator('[data-draft-delete]').click();
  await expect(page.locator('[data-draft-delete]')).toHaveCount(0);
  await page.goto(world.url);
});

test('Copy thread ID copies the id', async () => {
  const { page, threads } = world;
  await rowButton(page, threads.news).click({ button: 'right' });
  await page.locator('[data-row-action="copy-id"]').click();
  await expect(page.locator('[data-inbox-toast]')).toContainText('Thread ID copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(threads.news);
});

test('the keyboard: Shift+F10 on a focused row opens the menu, Escape and Tab give focus back to the row', async () => {
  const { page, threads } = world;
  const row = rowButton(page, threads.news);
  await row.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAttribute('data-row-menu', threads.news);
  // Focus moves into the menu; the arrows walk its items.
  await expect(menu(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  // The first item first: Open in its own tab (Open to the side is offered only with a thread open), then Select
  // (approval "inbox-multi-select"), Star thread, Add to Priority, Copy thread and Copy link (no Add tag until the
  // person uses tags).
  await expect(menu(page).getByRole('menuitem').first()).toBeFocused();
  await expect(menu(page).getByRole('menuitem', { name: 'Open in its own tab' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).getByRole('menuitem', { name: 'Select' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).getByRole('menuitem', { name: 'Star thread' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-row-action="priority-add"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  // "Rename thread…" leads the copies.
  await expect(page.locator('[data-row-action="rename"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-row-action="copy-thread"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-row-action="copy-link"]')).toBeFocused();
  await shot(page, '03-menu-keyboard-light.png');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(row).toBeFocused();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(menu(page)).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(page.url()).not.toContain('thread=');
});

test('focus held elsewhere (Search): Escape and Copy put it on the row, not back on Search', async () => {
  const { page, threads } = world;
  const search = page.locator('[data-open-search]').first();
  await search.focus();
  await rowButton(page, threads.search).click({ button: 'right' });
  await expect(menu(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(rowButton(page, threads.search)).toBeFocused();
  await search.focus();
  await rowButton(page, threads.search).click({ button: 'right' });
  await page.locator('[data-row-action="copy-id"]').click();
  await expect(rowButton(page, threads.search)).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(threads.search);
  await expect(rowButton(page, threads.search)).toHaveAttribute('aria-keyshortcuts', 'Shift+F10');
});

test('Mark read from the menu reads the row in place with its toast', async () => {
  const { page, threads } = world;
  await rowButton(page, threads.news).click({ button: 'right' });
  await page.locator('[data-row-action="read"]').click();
  const toast = page.locator('[data-inbox-toast]');
  await expect(toast).toContainText('Marked read');
  await expect(toast).toContainText('Nightly is green');
  // The list holds still (approval "inbox-list-view", R7): the row stays where it was, not bold.
  await expect(rowButton(page, threads.news)).not.toHaveClass(/\bib-u\b/);
});

test('Archive from the menu takes the row out of the list at once with the Archived toast, and Undo puts it back in its slot; dark look', async () => {
  const { page, threads } = world;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  const row = rowButton(page, threads.release);
  await expect(row).toBeVisible();
  const listed = () => page.locator('.ib-lbody [data-thread-id]').evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getAttribute('data-thread-id')));
  const before = await listed();
  await row.click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await shot(page, '04-menu-dark.png');
  await page.locator('[data-row-action="archive"]').click();
  const toast = page.locator('[data-inbox-toast]');
  await expect(toast).toContainText('Archived');
  await expect(toast).toContainText('Release notes drafted');
  // The row leaves at once (the owner, 2026-11-29): no faded row, no tidy needed; the others keep their order.
  await expect(rowButton(page, threads.release)).toHaveCount(0);
  await expect(page.locator('.ib-lbody [data-row][data-archived]')).toHaveCount(0);
  expect(await listed()).toEqual(before.filter((id) => id !== threads.release));
  await shot(page, '05-archived-dark.png');
  // Undo: back between the same neighbours, nothing opened.
  await toast.locator('[data-toast-undo]').click();
  await expect(rowButton(page, threads.release)).toBeVisible();
  await expect.poll(listed).toEqual(before);
  expect(page.url()).not.toContain('thread=');
  // The search row's menu in dark, opened on the row at its right edge.
  await rowButton(page, threads.search).click({ button: 'right', position: { x: 1000, y: 10 } });
  await expect(menu(page)).toBeVisible();
  await page.locator('[data-row-action="copy-link"]').hover();
  await shot(page, '06-menu-hover-dark.png');
  await page.keyboard.press('Escape');
  expect(world.errors).toEqual([]);
});

test('Mention in reply shows only while a reply holds words not sent yet, and puts the row in that reply', async () => {
  const { page, threads } = world;
  mkdirSync(proofDir, { recursive: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(world.url);
  const mention = page.locator('[data-row-action="mention"]');
  // No thread open: no item.
  await rowButton(page, threads.search).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  await expect(mention).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(proofDir, '01-no-thread-open.png') });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  // A thread open with its reply box open and empty: no item.
  await rowButton(page, threads.cache).click();
  await expect(page.locator(`section.ib-pane[data-thread-id="${threads.cache}"]`)).toBeVisible();
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  const field = page.locator('.ib-rbox textarea').first();
  await expect(field).toBeVisible();
  await rowButton(page, threads.search).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  await expect(mention).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(proofDir, '02-thread-open-empty-box.png') });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  // Words typed and not sent: the item is there (the reply is the one on screen, so no name under it).
  await field.click();
  await page.keyboard.type('Compare with ');
  await rowButton(page, threads.search).click({ button: 'right' });
  await expect(mention).toBeVisible();
  await expect(mention).toHaveText('Mention in reply');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(proofDir, '03-thread-open-unsent-words.png') });
  await mention.click();
  await expect(page.locator(`.ib-rbox [data-skill-ref-token="ib-mention:${threads.search}"]`)).toHaveCount(1);
  await expect(field).toHaveValue(/^Compare with \S/);
  // On the open thread's own row there is nothing to mention.
  await rowButton(page, threads.cache).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  await expect(mention).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(world.errors).toEqual([]);
});

test('Rename thread… on the row of a thread that is not open opens it with its name as a field that keeps focus; Enter saves', async () => {
  const { threads } = world;
  // A page of its own: the last test left words unsent in a reply, which would hold a reload with its question.
  const page = await world.context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(world.url);
  const pane = page.locator(`section.ib-pane[data-thread-id="${threads.search}"]`);
  await expect(rowButton(page, threads.search)).toBeVisible();
  await expect(pane).toHaveCount(0);
  await rowButton(page, threads.search).click({ button: 'right' });
  await page.locator('[data-row-action="rename"]').click();
  await expect(pane).toBeVisible();
  const field = pane.getByRole('textbox', { name: 'Thread name' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('search');
  // The thread opening after the field drew must not take its focus (leaving the field cancels it).
  await page.waitForTimeout(400);
  await expect(field).toBeFocused();
  await page.keyboard.type('Search index pick');
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(pane.locator('[data-header-subject]')).toContainText('Search index pick');
  await expect(rowButton(page, threads.search)).toContainText('Search index pick');
  expect(errors).toEqual([]);
  await page.close();
});
