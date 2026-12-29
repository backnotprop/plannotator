/**
 * The person's Priority, proved against the compiled binary under a temp data
 * dir, with an agent writing through `plannotator inbox mcp`
 * (scripts/inbox-sim.ts):
 *
 * - desktop (Chromium, 1440 wide), light and dark: Add to Priority puts a
 *   thread in the Priority view and Remove from Priority takes it out, an
 *   agent's item too, each with its Undo; the view's button is there only
 *   while something is in it, or it is on;
 * - an iPhone 15 (WebKit), light and dark: a finger held on a row opens the
 *   sheet, which adds and removes too, on a thread that waits as well.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-priority.spec.ts`.
 * PNGs land in PLANNOTATOR_PRIORITY_SHOTS (default /tmp/priority-shots).
 */

import { devices, expect, test, webkit, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_PRIORITY_SHOTS ?? '/tmp/priority-shots');

const ASK = ['Two options, both under 50 ms.', '', ':::question', 'Which search index?', '', '- [ ] Pagefind', '- [ ] Orama', ':::'].join('\n');

type Send = (subject: string, body: string, session: string) => Promise<string>;
let world: { url: string; agent: SimAgent; ask: string; news: string[]; send: Send };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-priority-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const path = scratchProject(join(root, 'src'), 'docs-site');
  const send: Send = async (subject, body, session) =>
    String((await agent.send({ project_path: path, subject, body, agent_session: session } as Parameters<SimAgent['send']>[0])).thread_id);
  const news = [];
  for (const [i, subject] of ['Release notes draft', 'Install page links fixed', 'Changelog drafted'].entries()) news.push(await send(subject, `${subject}. Nothing to answer.`, `ses_priority_${i}`));
  const ask = await send('Which search index should the docs use?', ASK, 'ses_priority_ask');
  world = { url: started.stdout.trim().replace(/\/$/, ''), agent, ask, news, send };
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const row = (page: Page, id: string) => body(page).locator(`[data-thread-id="${id}"]`);
const place = (page: Page, id: string) => body(page).locator(`[data-priority-list] [data-thread-id="${id}"] [data-priority-place]`);
const priorityButton = (page: Page) => page.locator('[data-view-switch-to="priority"]');
async function priorityView(page: Page) {
  // Pressed again, the switch leaves the view.
  const to = priorityButton(page);
  await expect(to).toBeVisible();
  if ((await to.getAttribute('aria-pressed')) !== 'true') await to.click();
  await expect(to).toHaveAttribute('aria-pressed', 'true');
}
const menu = (page: Page) => page.locator('[data-row-menu]');
const toast = (page: Page) => page.locator('[data-inbox-toast]');

async function post(page: Page, id: string, data: object) {
  const { serverSession } = await (await page.request.get(`${world.url}/api/inbox/health`)).json();
  expect((await page.request.post(`${world.url}/api/inbox/threads/${id}/priority`, { data: { serverSession, ...data } })).status()).toBe(200);
}
/** Ranked as an agent ranks it: a thread the person took out refuses it, so each run ranks its own. */
const rank = (page: Page, id: string) => post(page, id, { item: true, priority: { why: 'Holds up the release', urgency: 'high' } });

for (const scheme of ['light', 'dark'] as const)
  test(`desktop (${scheme}): Add to Priority, Remove from Priority and their Undo`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(world.url);
    await expect(row(page, world.ask)).toBeVisible();
    await expect(priorityButton(page)).toHaveCount(0);
    await row(page, world.ask).click({ button: 'right' });
    await page.screenshot({ path: join(shots, `desktop-${scheme}-menu.png`) });
    await menu(page).getByRole('menuitem', { name: 'Add to Priority' }).click();
    await expect(toast(page)).toContainText('Added to Priority');
    await priorityView(page);
    await expect(place(page, world.ask)).toHaveText('1');
    await toast(page).locator('[data-toast-undo]').click();
    await expect(row(page, world.ask)).toHaveCount(0);
    await expect(page.locator('[data-priority-view-empty]')).toHaveText('Nothing in Priority. Add a thread from its menu.');
    await expect(priorityButton(page)).toHaveAttribute('aria-pressed', 'true');
    await page.locator('[data-view-switch-new]').click();
    await expect(priorityButton(page)).toHaveCount(0);

    const ranked = await world.send(`Release plan, ${scheme}`, 'Please look it over.', `ses_ranked_${scheme}`);
    await rank(page, ranked);
    await page.reload();
    await priorityView(page);
    await expect(place(page, ranked)).toHaveText('1');
    await expect(row(page, world.ask)).toHaveCount(0);
    await row(page, ranked).click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Remove from Priority' }).click();
    await expect(toast(page)).toContainText('Removed from Priority');
    await expect(row(page, ranked)).toHaveCount(0);
    await page.screenshot({ path: join(shots, `desktop-${scheme}-removed.png`) });
    await toast(page).locator('[data-toast-undo]').click();
    await expect(place(page, ranked)).toHaveText('1');
    await post(page, ranked, { priority: false });
    expect(errors).toEqual([]);
    await context.close();
  });

/** A finger held on a row until its sheet is up: as iOS sends its touch events to the page (WebKit has no touch channel to drive). */
async function hold(page: Page, id: string) {
  const box = (await row(page, id).boundingBox())!;
  await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y)!;
      const point = { identifier: 1, clientX: x, clientY: y, pageX: x, pageY: y, target: el };
      const start = new Event('touchstart', { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(start, 'touches', { value: [point] });
      Object.defineProperty(start, 'changedTouches', { value: [point] });
      el.dispatchEvent(start);
      (window as unknown as { __held: Element }).__held = el;
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  await page.waitForTimeout(700);
  await expect(page.locator('.ib-pm-pos[data-phone] [data-row-menu]')).toBeVisible();
  await page.evaluate(() => {
    const el = (window as unknown as { __held: Element }).__held;
    const end = new Event('touchend', { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(end, 'touches', { value: [] });
    Object.defineProperty(end, 'changedTouches', { value: [{ identifier: 1, target: el }] });
    el.dispatchEvent(end);
  });
  await page.waitForTimeout(500);
}

for (const scheme of ['light', 'dark'] as const)
  test(`iPhone 15 (WebKit, ${scheme}): a held row's sheet adds to Priority, and removes there, one that waits too`, async () => {
    const { defaultBrowserType: _ignored, ...device } = devices['iPhone 15'];
    // (WebKit launches without the config's Chromium flags, which Linux WebKit exits on.)
    const browser = await webkit.launch({ args: [] });
    try {
      const context = await browser.newContext({ ...device, colorScheme: scheme });
      const page = await context.newPage();
      const errors: string[] = [];
      // WebKit reports a read cut off by page.reload() as "… due to access control checks": only then is it not an error of the page.
      let reloading = false;
      page.on('pageerror', (e) => {
        if (!(reloading && /due to access control checks/.test(e.message))) errors.push(String(e));
      });
      // Before the page opens: news for an open list waits behind "N new".
      const target = await world.send(`Phone plan, ${scheme}`, 'Please look it over.', `ses_phone_${scheme}`);
      const asked = await world.send(`Phone question, ${scheme}`, ASK, `ses_phone_ask_${scheme}`);
      await page.goto(world.url);
      await expect(row(page, target)).toBeVisible();
      await expect(priorityButton(page)).toHaveCount(0);
      await hold(page, target);
      await page.screenshot({ path: join(shots, `iphone-${scheme}-sheet.png`) });
      await menu(page).locator('[data-row-action="priority-add"]').tap();
      await expect(toast(page)).toContainText('Added to Priority');
      await expect(priorityButton(page)).toBeVisible();
      await post(page, target, { priority: false });
      await expect(priorityButton(page)).toHaveCount(0);

      const remove = async (id: string, put: Promise<unknown>) => {
        await put;
        reloading = true;
        await page.reload();
        reloading = false;
        await priorityView(page);
        await expect(place(page, id)).toHaveText('1');
        await hold(page, id);
        await menu(page).locator('[data-row-action="priority-remove"]').tap();
      };
      await remove(target, post(page, target, { priority: true }));
      await expect(toast(page)).toContainText('Removed from Priority');
      await expect(row(page, target)).toHaveCount(0);
      await remove(asked, rank(page, asked));
      await expect(toast(page)).toContainText('Removed from Priority');
      await expect(row(page, asked)).toHaveCount(0);
      await page.screenshot({ path: join(shots, `iphone-${scheme}-removed.png`) });
      await page.locator('[data-view-switch-new]').tap();
      await expect(row(page, asked)).toBeVisible();
      await expect(priorityButton(page)).toHaveCount(0);
      expect(errors).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
    }
  });
