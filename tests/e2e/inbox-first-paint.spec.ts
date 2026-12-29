/**
 * The empty Inbox page, before its script has run, already has the person's own background, and it never changes
 * while the window loads (on a slow connection that is ten seconds of the wrong colour). The entry script is held, so
 * what is read is what the head alone did; then it runs, and ThemeProvider must agree. Chromium and WebKit.
 * Build the binary first (see inbox.spec.ts).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
type Theme = { mode?: string; light?: string; dark?: string };

let url = '';
let config = '';

test.describe.configure({ timeout: 60_000 });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-first-paint-e2e-');
  const data = join(root, 'data');
  markTourDecided(data);
  config = join(data, 'config.json');
  mkdirSync(join(data, 'themes'), { recursive: true });
  writeFileSync(join(data, 'themes', 'harbor.json'), JSON.stringify({ plannotatorTheme: 1, id: 'harbor', name: 'Harbor', dark: { background: '#0f3419', foreground: '#d8dee6' } }));
  const env = { PATH: '/usr/bin:/bin', HOME: root, PLANNOTATOR_TEST_SANDBOX: '1', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: data, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

function choose(theme: Theme | null): void {
  const { theme: _, ...rest } = JSON.parse(readFileSync(config, 'utf8')) as { theme?: Theme };
  writeFileSync(config, JSON.stringify(theme ? { ...rest, theme } : rest));
}

const look = (page: Page) =>
  page.evaluate(() => ({
    classes: [...document.documentElement.classList].filter((c) => c === 'light' || c.startsWith('theme-')).sort().join(' '),
    ground: getComputedStyle(document.body).backgroundColor,
  }));

/** Every background the page has had, frame by frame, from its first with a body. */
async function watch(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as { __grounds?: string[] }).__grounds = seen;
    const frame = () => {
      const ground = document.body && getComputedStyle(document.body).backgroundColor;
      if (ground && seen.at(-1) !== ground) seen.push(ground);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

/** Load with the entry script held, read the empty page, let it run, and check that nothing changed. */
async function loads(page: Page, go: () => Promise<unknown>, classes: string): Promise<void> {
  let arrive = () => {};
  const arrived = new Promise<void>((done) => { arrive = done; });
  const entry = /\/assets\/index-[^/]*\.js$/;
  await page.route(entry, async (route) => {
    await arrived;
    await route.continue();
  });
  await go();
  await page.locator('#root').waitFor({ state: 'attached' });
  const empty = await look(page);
  expect(await page.locator('#root > *').count()).toBe(0);
  expect(empty.classes).toBe(classes);
  expect(empty.ground).not.toBe('rgba(0, 0, 0, 0)');
  arrive();
  await page.locator('.ib-listcol').waitFor();
  // The settings read has been adopted by then too (App.tsx adoptSavedTheme).
  await page.waitForTimeout(1500);
  expect(await look(page)).toEqual(empty);
  expect(await page.evaluate(() => (window as { __grounds?: string[] }).__grounds)).toEqual([empty.ground]);
  await page.unroute(entry);
}

async function open(browser: Browser, system: 'light' | 'dark', cookies: Record<string, string> = {}): Promise<Page> {
  const context = await browser.newContext({ colorScheme: system, viewport: { width: 1440, height: 900 } });
  await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url })));
  const page = await context.newPage();
  await watch(page);
  return page;
}

const CASES: { name: string; saved: Theme | null; system: 'light' | 'dark'; cookies?: Record<string, string>; classes: string }[] = [
  { name: 'a browser new to this address, dark chosen', saved: { mode: 'dark', light: 'adwaita', dark: 'tokyo-night' }, system: 'light', classes: 'theme-tokyo-night' },
  { name: 'a browser new to this address, light chosen', saved: { mode: 'light', light: 'adwaita', dark: 'tokyo-night' }, system: 'dark', classes: 'light theme-adwaita' },
  { name: 'following a dark system', saved: { mode: 'system', light: 'adwaita', dark: 'tokyo-night' }, system: 'dark', classes: 'theme-tokyo-night' },
  { name: 'following a light system', saved: { mode: 'system', light: 'adwaita', dark: 'tokyo-night' }, system: 'light', classes: 'light theme-adwaita' },
  { name: "the person's own theme", saved: { mode: 'dark', dark: 'harbor' }, system: 'light', classes: 'theme-harbor' },
  { name: 'the saved choice over an older cookie', saved: { mode: 'light' }, system: 'dark', cookies: { 'plannotator-theme': 'dark', 'plannotator-light-theme': 'nord' }, classes: 'light theme-plannotator' },
  { name: 'cookies only', saved: null, system: 'light', cookies: { 'plannotator-theme': 'dark', 'plannotator-dark-theme': 'dracula' }, classes: 'theme-dracula' },
  { name: 'a removed theme in the cookie', saved: null, system: 'light', cookies: { 'plannotator-theme': 'dark', 'plannotator-dark-theme': 'gone' }, classes: 'theme-plannotator' },
  { name: 'nothing chosen, a dark system', saved: null, system: 'dark', classes: 'theme-plannotator' },
  { name: 'nothing chosen, a light system', saved: null, system: 'light', classes: 'light theme-plannotator' },
];

for (const { name, saved, system, cookies, classes } of CASES) {
  test(`${name}: the first paint has the background, and it stays`, async ({ browser }) => {
    choose(saved);
    const page = await open(browser, system, cookies);
    await loads(page, () => page.goto(url, { waitUntil: 'commit' }), classes);
    await page.context().close();
  });
}

test('switched and reloaded at once: the new background from the first paint', async ({ browser }) => {
  choose({ mode: 'dark' });
  const page = await open(browser, 'dark');
  await page.goto(url);
  await page.locator('[data-theme-toggle="dark"]').click();
  await expect(page.locator('html')).toHaveClass(/\blight\b/);
  await loads(page, () => page.reload({ waitUntil: 'commit' }), 'light theme-plannotator');
  await page.context().close();
});
