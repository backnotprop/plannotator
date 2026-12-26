/**
 * WebKit draws nothing while the entry script downloads, so a first visit there starts it after the first frame
 * (build/webkit-late-entry.ts). It must start whatever happens to the frames, and a repeat visit, a hidden page, the
 * Inbox's own computer and Chromium load as the page is written. Build the binary first (see inbox.spec.ts).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const ENTRY = /\/assets\/index-[^/]*\.js$/;
const AWAY = 'https://inbox.test/';
let url = '';

test.describe.configure({ timeout: 60_000 });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-late-entry-e2e-');
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  markTourDecided(data);
  const env = { PATH: '/usr/bin:/bin', HOME: root, PLANNOTATOR_TEST_SANDBOX: '1', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: data, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

/** The Inbox at an address that is not this computer's. */
async function away(page: Page): Promise<void> {
  await page.route(`${AWAY}**`, async (route) => {
    const asked = new URL(route.request().url());
    const { host: _, origin: __, ...headers } = route.request().headers();
    try {
      await route.fulfill({ response: await route.fetch({ url: new URL(asked.pathname + asked.search, url).href, headers }) });
    } catch {
      // The page has gone, or it is the event stream, which never ends.
    }
  });
}

/** Whether the entry script was asked for only once the page was parsed, and how many of its tags ran. */
async function entry(page: Page): Promise<{ late: boolean; tags: number }> {
  await page.locator('.ib-listcol').waitFor();
  return page.evaluate(() => {
    const asked = performance.getEntriesByType('resource').filter((e) => /\/assets\/index-[^/]*\.js$/.test(e.name));
    const parsed = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).domContentLoadedEventStart;
    return { late: asked[0]!.startTime >= parsed, tags: document.querySelectorAll('script[type="module"][src^="/assets/index-"]').length };
  });
}

test('a first visit starts the entry script after the page is drawn in WebKit alone; a repeat visit as written', async ({ page, browserName }) => {
  await away(page);
  await page.goto(AWAY);
  expect(await entry(page)).toEqual({ late: browserName === 'webkit', tags: 1 });
  await page.reload();
  expect(await entry(page)).toEqual({ late: false, tags: 1 });
});

test("on the Inbox's own computer the page loads as written", async ({ page }) => {
  await page.goto(url);
  expect(await entry(page)).toEqual({ late: false, tags: 1 });
});

test('no frame ever comes: the script starts all the same', async ({ page }) => {
  await away(page);
  await page.addInitScript(() => {
    const real = window.requestAnimationFrame;
    window.requestAnimationFrame = (run) => (document.querySelector('#root > *') ? real.call(window, run) : 0);
  });
  await page.goto(AWAY);
  expect((await entry(page)).tags).toBe(1);
});

test('a page opened hidden does not wait for a frame', async ({ page }) => {
  await away(page);
  await page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }));
  await page.goto(AWAY);
  expect(await entry(page)).toEqual({ late: false, tags: 1 });
});

test('an entry script the Inbox no longer has reloads the page once', async ({ page }) => {
  await away(page);
  let refused = 0;
  await page.route(ENTRY, (route) => (refused < 2 ? (refused++, route.fulfill({ status: 404, body: '' })) : route.fallback()));
  await page.goto(AWAY, { waitUntil: 'commit' });
  expect((await entry(page)).tags).toBe(1);
  // The tag's own request and the check that follows it, then the reloaded page's.
  expect(refused).toBe(2);
});
