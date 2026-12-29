/**
 * Plannotator Desktop's top strip and heading (shell/WindowStrip.tsx, shell/windowStrip.css), in a real browser
 * against the compiled binary, with Desktop's user agent and a Mac's platform:
 *
 *  - the toggle, Back and Forward sit beside the traffic lights' 84 px in the bar across the window's top, Search and
 *    New thread at its right; the headers' own toggles are gone, and the page starts under the bar;
 *  - the heading reads "Plannotator Desktop" on one line, at the sidebar's narrowest too;
 *  - Back and Forward walk the page's history;
 *  - a narrow list column (the sidebar closed, a thread beside it, a 900 px window) keeps ⋯ inside its header;
 *  - without Desktop's user agent the browser draws its own strip (inbox-window-strip.spec.ts), no heading.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type BrowserContext, type Page } from './inbox-test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeInboxScratch } from './inbox-scratch';
import { seedControlsWorld, type ControlsWorld } from './inbox-window-controls-world';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 PlannotatorDesktop/0.1.0';

let world: ControlsWorld;
let desktop: BrowserContext;
let browserCtx: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  world = await seedControlsWorld(binary, 'plannotator-inbox-desktop-strip-');
  const offline = async (c: BrowserContext) => {
    await c.grantPermissions(['notifications'], { origin: new URL(world.url).origin });
    await c.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort());
    return c;
  };
  desktop = await offline(await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: DESKTOP_UA, colorScheme: 'light', reducedMotion: 'reduce' }));
  await desktop.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  browserCtx = await offline(await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', reducedMotion: 'reduce' }));
});

test.afterAll(async () => {
  try {
    await desktop?.close();
    await browserCtx?.close();
    for (const agent of world?.agents ?? []) await agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

async function open(page: Page, sidebar: 'expanded' | 'collapsed', width = 232): Promise<void> {
  await page.goto('about:blank');
  await page.context().addCookies([{ name: 'plannotator-inbox-sidebar-width', value: String(width), url: world.url }]);
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await page.waitForTimeout(400);
  if ((await page.locator('.ib-sb').getAttribute('data-state')) !== sidebar) {
    await page.locator('.ib-drail .ib-sb-trigger').click();
    await page.waitForTimeout(500);
  }
}

const rect = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);

/** The element a click at the middle of `selector` lands on is inside it: nothing covers it. */
const reachable = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  });

test('the strip holds the toggle, Back and Forward beside the lights, and the headers lose their toggles', async () => {
  const page = await desktop.newPage();
  await open(page, 'expanded');
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-desktop'))).toBe('mac');
  const strip = await rect(page, '.ib-drail');
  const toggle = await rect(page, '.ib-drail .ib-sb-trigger');
  expect(toggle.left).toBeGreaterThanOrEqual(84);
  expect(Math.abs(toggle.top + toggle.height / 2 - 22)).toBeLessThanOrEqual(1);
  expect([strip.left, strip.top, strip.width, strip.height]).toEqual([0, 0, 1280, 44]);
  const compose = await rect(page, '.ib-drail [data-open-compose]');
  expect(compose.right).toBe(1272);
  expect(compose.left - (await rect(page, '.ib-drail [data-open-search]')).right).toBe(10);
  for (const button of ['.ib-drail .ib-sb-trigger', '.ib-drail [aria-label="Back"]', '.ib-drail [aria-label="Forward"]', '.ib-drail [data-open-search]', '.ib-drail [data-open-compose]']) expect(await reachable(page, button)).toBe(true);
  expect(await page.locator('.ib-sb-trigger:not(.ib-drail *)').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent !== null).length)).toBe(0);

  await page.locator('.ib-drail .ib-sb-trigger').click();
  await page.waitForTimeout(500);
  expect(await page.locator('.ib-sb').getAttribute('data-state')).toBe('collapsed');
  expect((await rect(page, '.ib-drail .ib-sb-trigger')).left).toBe(toggle.left);
  expect((await rect(page, '.ib-listcol .ib-lhead')).top).toBe(44);
  await page.close();
});

test('the heading reads "Plannotator Desktop" on one line, down to the narrowest sidebar', async () => {
  const page = await desktop.newPage();
  for (const width of [232, 200]) {
    await open(page, 'expanded', width);
    const head = page.locator('.ib-brand .ib-brand-desk');
    await expect(head).toHaveText('Plannotator Desktop');
    const fits = await head.evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight || '20')) }));
    expect(fits.cut, `cut at ${width}`).toBe(false);
    expect(fits.lines, `lines at ${width}`).toBeLessThanOrEqual(1);
  }
  await page.close();
});

test('Back and Forward walk the page history', async () => {
  const page = await desktop.newPage();
  await open(page, 'expanded');
  const back = page.locator('.ib-drail [aria-label="Back"]');
  const forward = page.locator('.ib-drail [aria-label="Forward"]');
  await page.evaluate((id) => (window.location.hash = `thread=${id}`), world.thread);
  await expect(back).toBeEnabled();
  await back.click();
  await expect(page).not.toHaveURL(new RegExp(world.thread));
  await expect(forward).toBeEnabled();
  await forward.click();
  await expect(page).toHaveURL(new RegExp(world.thread));
  await page.close();
});

test('a narrow window: the list header keeps ⋯, and the bar\'s Search and New thread stay whole', async () => {
  const page = await desktop.newPage();
  await page.setViewportSize({ width: 900, height: 800 });
  await open(page, 'collapsed', 200);
  await page.evaluate((id) => (window.location.hash = `thread=${id}`), world.thread);
  await page.waitForTimeout(600);
  const head = await rect(page, '.ib-listcol .ib-lhead');
  const more = await rect(page, '.ib-listcol .ib-lhead [data-tidy-menu]');
  expect(more.right).toBeLessThanOrEqual(head.right + 0.5);
  await expect(page.locator('.ib-listcol .ib-lhead :is([data-open-search], [data-open-compose])')).toHaveCount(0);
  for (const button of ['[data-open-search]', '[data-open-compose]']) {
    const box = await page.locator(`.ib-drail ${button}`).evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth, right: el.getBoundingClientRect().right }));
    expect(box.cut, button).toBe(false);
    expect(box.right, button).toBeLessThanOrEqual(900);
  }
  await page.locator('.ib-drail [data-open-search]').click();
  await expect(page.locator('dialog[data-search-palette]')).toBeVisible();
  await page.close();
});

test('a browser draws its own strip, without the heading or the window\'s room', async () => {
  const page = await browserCtx.newPage();
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-desktop'))).toBe(false);
  await expect(page.locator('[data-desktop-rail]')).toHaveCount(0);
  await expect(page.locator('[data-window-strip] .ib-sb-trigger')).toBeVisible();
  await expect(page.locator('.ib-brand')).toHaveText('PlannotatorInbox');
  await expect(page.locator('.ib-lhead .ib-sb-trigger')).toHaveCount(0);
  await page.close();
});
