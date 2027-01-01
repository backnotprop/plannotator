/**
 * A line of news (ConnectLine, "Added the Inbox note to …") never comes in above rows already on screen
 * (packages/inbox/listLinePlace.ts), in Chromium and WebKit, 1900 and 390 wide. The window learns the news about 2.5 s
 * after its rows: a press aimed just before that opened the row above the one meant. It waits for the list's next draw,
 * a thread over the list or a hidden tab, and is told as said only once it is on screen. Build the binary first.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const root = inboxScratch('plannotator-inbox-line-place-e2e-');
const env = {
  PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_TEST_SANDBOX: '1', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
  PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
};
const ids: string[] = [];
let agent: SimAgent;
let url = '';

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(env.PLANNOTATOR_DATA_DIR, { recursive: true });
  writeFileSync(join(env.PLANNOTATOR_DATA_DIR, 'config.json'), JSON.stringify(E2E_LAUNCH_OFF));
  const project = scratchProject(join(root, 'src'), 'web-app');
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  for (const n of [1, 2, 3, 4, 5, 6]) ids.push((await agent.send({ project_path: project, subject: `Thread ${n}`, thread: `t${n}`, body: 'Done.' })).thread_id as string);
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

const line = (page: Page) => page.locator('[data-connect-line]');
const row = (page: Page, id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
const topOf = async (page: Page, id: string) => (await row(page, id).boundingBox())!.y;

/** The news is due and waiting: the window has read the agents twice, and its rows are where they were. */
async function openWithNews(page: Page, target: string) {
  const seen = { reads: 0, said: 0 };
  await page.route('**/api/inbox/agents', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), notes_auto: seen.said ? [] : [{ agent: 'claude-code', path: '~/.claude/rules/plannotator-inbox.md' }] } });
    seen.reads++;
  });
  await page.route('**/api/inbox/agents/seen', async (route) => {
    seen.said++;
    await route.fulfill({ response: await page.request.get(new URL('/api/inbox/agents', url).href) });
  });
  await page.goto(url);
  await expect(row(page, target)).toBeVisible();
  const top = await topOf(page, target);
  await expect.poll(() => seen.reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(500);
  expect([await topOf(page, target), await line(page).count(), seen.said]).toEqual([top, 0, 0]);
  return seen;
}

test('a hidden tab gets the waiting line before it is shown again: coming back moves nothing', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const target = ids[2]!;
  const seen = await openWithNews(page, target);
  // A hidden tab gets no frames, so the line and the rows' new places must be there in the same task that hides it.
  const hidden = await page.evaluate(async (id) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    let frames = 0;
    requestAnimationFrame(() => frames++);
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    return { frames, line: document.querySelector('[data-connect-line]') !== null, top: document.querySelector(`.ib-lbody [data-thread-id="${id}"]`)!.getBoundingClientRect().y };
  }, target);
  expect(hidden).toMatchObject({ frames: 0, line: true });
  expect(seen.said).toBe(0);
  const tops = await page.evaluate(async (id) => {
    delete (document as { hidden?: boolean }).hidden;
    delete (document as { visibilityState?: string }).visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    const tops = new Set<number>();
    for (let i = 0; i < 40; i++) {
      tops.add(document.querySelector(`.ib-lbody [data-thread-id="${id}"]`)!.getBoundingClientRect().y);
      await new Promise(requestAnimationFrame);
    }
    return [...tops];
  }, target);
  expect(tops).toEqual([hidden.top]);
  await expect.poll(() => seen.said).toBe(1);
  await page.unrouteAll({ behavior: 'wait' });
  await context.close();
});

for (const phone of [false, true]) {
  test(`news learned after the rows moves none of them, ${phone ? 'phone' : 'computer'}`, async ({ browser, browserName }) => {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 }, hasTouch: phone, isMobile: phone && browserName === 'chromium', colorScheme: 'dark' });
    const page = await context.newPage();
    const target = ids[2]!;
    const seen = await openWithNews(page, target);
    await row(page, target)[phone ? 'tap' : 'click']();
    await expect(page.locator(`section.ib-pane[data-thread-id="${target}"]`)).toBeVisible();
    if (phone) {
      // Behind the thread nobody sees it: there, and not said.
      await expect(line(page)).toHaveCount(1);
      expect(seen.said).toBe(0);
      await page.goBack();
    } else {
      await page.goBack();
      await expect(page.locator('section.ib-pane')).toHaveCount(0);
      await expect(line(page)).toHaveCount(0);
      await page.evaluate(() => void (location.hash = '#settings'));
      await expect(row(page, target)).toBeHidden();
      await page.goBack();
    }
    await expect(line(page)).toBeVisible();
    await expect(line(page)).toContainText("Added the Inbox note to Claude Code's instructions");
    await expect.poll(() => seen.said).toBe(1);
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  });
}
