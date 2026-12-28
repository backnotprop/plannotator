/**
 * Another view of the list refreshes it (app/useRefreshInbox.ts `useViewSwitchRefresh`), on this computer's threads
 * and a linked one's; and New message's Thread row is one field, like an email's subject line. 1900 x 1000, light, the
 * sidebar closed, in Chromium and WebKit. Pictures in .local/proof/view-switch. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, press, stopComputers, type Computer } from './linked-computers';

const shots = resolve(__dirname, '../../.local/proof/view-switch');
let studio: Computer;
let macbook: Computer;
let here: SimAgent;
let there: SimAgent;
let sent = 0;

const news = async (subject: string, from = here) => {
  const root = from === here ? studio.root : macbook.root;
  const made = await from.send({ project_path: scratchProject(join(root, 'code'), 'harbor'), body: 'Finished. Nothing to answer.', subject: `${subject} ${++sent}`, agent_session: `ses_view_${sent}` } as Parameters<SimAgent['send']>[0]);
  return String(made.thread_id);
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Studio is ready', body: 'Ready.' });
  macbook = await computer('MacBook', { project: 'harbor', subject: 'MacBook is ready', body: 'Ready.' });
  await link(studio, macbook);
  await press(studio, '/api/inbox/settings', { theme: { mode: 'light' } });
  here = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
  there = await SimAgent.connect({ binary, env: macbook.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await here?.close().catch(() => {});
  await there?.close().catch(() => {});
  await stopComputers();
});

const row = (page: Page, id: string) => page.locator(`.ib-listcol .ib-lbody [data-thread-id="${id}"]`);
const bar = (page: Page) => page.locator('[data-inbox-notice]');
const view = (page: Page, name: string) => page.locator(`[data-view-switch-to="${name}"]`).click();
const plain = (page: Page) => page.locator('[data-view-switch-new]').click();

async function open(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' });
  await context.addInitScript(() => {
    for (const k of ['plannotator-inbox-sidebar-open=false', 'plannotator-theme=light']) document.cookie = `${k}; path=/`;
  });
  const page = await context.newPage();
  await page.goto(`${base(studio)}/`);
  await expect(page.locator('.ib-listcol .ib-lbody [data-thread-id]').first()).toBeVisible();
  return page;
}
async function look(page: Page, id: string) {
  await row(page, id).click();
  await expect(page.locator('section.ib-pane')).toBeVisible();
  await expect(row(page, id)).not.toHaveClass(/ib-u\b/);
}

test('threads read in New are gone from Not seen, the open one too; one opened in Not seen stays until the next switch', async ({ browser }) => {
  const read = await news('Read here');
  const far = await news('Read on the linked computer', there);
  const unread = await news('Not read yet');
  const later = await news('Read in Not seen');
  const page = await open(browser);
  await expect(row(page, far)).toBeVisible({ timeout: 20_000 });
  for (const id of [read, far]) await look(page, id);
  await view(page, 'notSeen');
  await expect(row(page, unread)).toBeVisible();
  await expect(row(page, far), 'the open thread').toHaveCount(0);
  await expect(row(page, read), 'the one read before it').toHaveCount(0);
  await expect(page.locator('section.ib-pane'), 'the thread stays open').toBeVisible();

  await look(page, later);
  await page.waitForTimeout(1_000);
  await expect(row(page, later), 'never taken away while reading').toBeVisible();
  await view(page, 'notSeen');
  await expect(row(page, later), 'its name pressed again refreshes').toHaveCount(0);
  await expect(page.locator('[data-view-switch-to="notSeen"]')).toHaveAttribute('aria-pressed', 'true');
  await plain(page);
  await expect(row(page, later)).toBeVisible();
  await view(page, 'notSeen');
  await expect(row(page, unread)).toBeVisible();
  await expect(row(page, later)).toHaveCount(0);
  await page.context().close();
});

test('what waits behind the bar comes in with any view', async ({ browser }) => {
  const page = await open(browser);
  // The page takes the list in whole once, as it first learns which computers are linked.
  await page.waitForTimeout(2_000);
  const turns: [string, () => Promise<void>][] = [
    ['Not seen', () => view(page, 'notSeen')],
    ['Not seen again', () => view(page, 'notSeen')],
    ['New', () => plain(page)],
    ['New again', () => plain(page)],
  ];
  for (const [name, turn] of turns) {
    const come = await news(`Before ${name}`);
    const far = await news(`Far, before ${name}`, there);
    await expect(bar(page)).toHaveCount(1, { timeout: 20_000 });
    await expect(row(page, come)).toHaveCount(0);
    await turn();
    await expect(row(page, come), name).toBeVisible();
    await expect(row(page, far), name).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
  }
  await page.context().close();
});

test("New message: a press anywhere on the Thread row types the name, with no box round it", async ({ browser }, info) => {
  const page = await open(browser);
  await page.getByRole('button', { name: 'New message' }).first().click();
  const dialog = page.locator('dialog[data-compose]');
  const line = dialog.locator('[data-compose-thread-row]');
  const field = dialog.locator('.ib-cp-tname-in');
  await expect(line).toBeVisible();
  const box = (await line.boundingBox())!;
  const presses: [string, number, number][] = [
    ['the far right', box.x + box.width - 6, box.y + box.height / 2],
    ['the word Thread', box.x + 24, box.y + box.height / 2],
    ['the bottom edge', box.x + box.width / 2, box.y + box.height - 3],
  ];
  for (const [i, [where, x, y]] of presses.entries()) {
    await dialog.locator('[data-compose-text]').click();
    await page.mouse.click(x, y);
    await expect(field, where).toBeFocused();
    await page.keyboard.type(String(i));
  }
  await expect(field).toHaveValue('012');
  await field.fill('Berth plan for the north quay');
  const seen = await field.evaluate((el) => ({ shadow: [el, el.parentElement!].map((one) => getComputedStyle(one).boxShadow), outline: getComputedStyle(el).outlineStyle, ground: getComputedStyle(el.parentElement!).backgroundColor, room: el.getBoundingClientRect().width / el.closest('.ib-cp-thread')!.getBoundingClientRect().width }));
  expect(seen).toMatchObject({ shadow: ['none', 'none'], outline: 'none', ground: 'rgba(0, 0, 0, 0)' });
  expect(seen.room).toBeGreaterThan(0.75);
  if (info.project.name === 'chromium') {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, 'thread-name-light-1900.png') });
    await dialog.screenshot({ path: join(shots, 'thread-name-light.png') });
  }
  await page.context().close();
});
