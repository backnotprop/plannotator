/**
 * The window strip in a browser (shell/WindowStrip.tsx, windowStrip.css), against the compiled binary:
 *
 *  - on a computer the sidebar button lives only in the strip: no page head draws its own, on any page;
 *  - the strip never moves: open, the button at 10 and Forward ending at the sidebar's right edge less 10; closed or
 *    peeking, 10, 42, 72;
 *  - every page's head leads on one edge, two values only: 26 px into the pane open, 112 closed, at five widths;
 *  - Back and Forward are the browser's own history, dimmed at its ends, and agree with the browser's back;
 *  - Tab reaches the strip first; ⌘/Ctrl+B still toggles;
 *  - a phone keeps the button in its list head and draws no strip.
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

let world: ControlsWorld;
let ctx: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  world = await seedControlsWorld(binary, 'plannotator-inbox-window-strip-');
  ctx = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  await ctx.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort());
});

test.afterAll(async () => {
  try {
    await ctx?.close();
    for (const agent of world?.agents ?? []) await agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

type Sidebar = 'expanded' | 'collapsed';
const state = (page: Page) => page.locator('.ib-sb').first().getAttribute('data-state');

async function setSidebar(page: Page, want: Sidebar): Promise<void> {
  if ((await state(page)) === want) return;
  await page.mouse.move(900, 600);
  await page.locator('[data-window-strip] .ib-sb-trigger').click();
  await expect.poll(() => state(page)).toBe(want);
  await page.waitForTimeout(350);
}

async function go(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(700);
  // A page's first-visit intro (the Board's) is a dialog over everything: put it away.
  if (await page.locator('dialog[open][aria-modal="true"]').count()) {
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open][aria-modal="true"]')).toHaveCount(0);
  }
}

/** The strip's buttons, the sidebar's width, the lead of the heads on the heads' line, and any other visible toggle. */
const corner = (page: Page) =>
  page.evaluate(() => {
    const vis = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert]') && r.right > 0 && r.left < innerWidth; };
    const x = (s: string) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().left * 10) / 10 : null; };
    const inHead = (el: Element) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 < 46 && !el.closest('.ib-drail, .ib-peek, .ib-sb'); };
    const main = document.querySelector('.ib-main')!;
    const leads = [...main.querySelectorAll('button, a, h1, h2, [role="tab"]')].filter(vis).filter(inHead).map((el) => el.getBoundingClientRect().left);
    const fwd = document.querySelector('[data-window-strip] [data-history-forward]');
    return {
      side: Math.round(document.querySelector('.ib-sb-gap')?.getBoundingClientRect().width ?? 0),
      btn: x('[data-window-strip] .ib-sb-trigger'),
      back: x('[data-window-strip] [data-history-back]'),
      fwd: x('[data-window-strip] [data-history-forward]'),
      fwdRight: fwd ? Math.round(fwd.getBoundingClientRect().right) : null,
      lead: leads.length ? Math.round(Math.min(...leads) * 10) / 10 : null,
      others: [...document.querySelectorAll('[data-sidebar="trigger"]')].filter((el) => !el.closest('[data-window-strip]')).filter(vis).length,
    };
  });

const PAGES = [
  ['Inbox list', ''],
  ['Thread', 'thread'],
  ['Artifacts', '#artifacts'],
  ['Board', '#board'],
  ['Reviews', '#reviews'],
  ['Routines', '#routines'],
  ['Drafts', '#drafts'],
  ["What's new", '#whats-new='],
] as const;

test('every page: the toggle only in the strip, the strip fixed, the heads on one edge open and closed, at five widths', async () => {
  test.setTimeout(900_000);
  const page = await ctx.newPage();
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  for (const width of [1900, 1440, 1100, 1000, 800]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, hash] of PAGES) {
      for (const want of ['expanded', 'collapsed'] as const) {
        await setSidebar(page, want);
        await go(page, hash === 'thread' ? `thread=${world.thread}` : hash);
        const at = await corner(page);
        const where = `${name} at ${width}, ${want}`;
        console.log(`${where}: lead ${at.lead} strip ${at.btn},${at.back},${at.fwd} side ${at.side}`);
        expect(at.others, where).toBe(0);
        expect(at.btn, where).toBe(10);
        if (want === 'collapsed') {
          expect([at.back, at.fwd], where).toEqual([42, 72]);
          expect(at.lead, where).toBe(112);
        } else {
          expect(at.fwdRight, where).toBe(at.side - 10);
          expect(at.lead, where).toBe(at.side + 26);
        }
      }
    }
  }
  await page.close();
});

test('peeking moves nothing, and the strip stays clear of the panel\'s heading', async () => {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await setSidebar(page, 'collapsed');
  const before = await corner(page);
  await page.mouse.move(2, 500);
  await page.mouse.move(6, 500);
  await expect(page.locator('.ib-peek[data-visible]')).toHaveCount(1);
  await page.waitForTimeout(400);
  const during = await corner(page);
  expect([during.btn, during.back, during.fwd, during.lead]).toEqual([before.btn, before.back, before.fwd, before.lead]);
  const brand = await page.locator('.ib-peek .ib-brand').first().evaluate((el) => el.getBoundingClientRect().top);
  const strip = await page.locator('[data-window-strip]').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(brand).toBeGreaterThanOrEqual(strip);
  // The strip is above the panel: its toggle takes the click.
  const hit = await page.locator('[data-window-strip] .ib-sb-trigger').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  expect(hit).toBe(true);
  await page.close();
});

test('Back and Forward: the browser\'s own history, dimmed at its ends', async () => {
  const page = await ctx.newPage();
  const back = page.locator('[data-window-strip] [data-history-back]');
  const forward = page.locator('[data-window-strip] [data-history-forward]');
  // A thread's link opened cold: nothing behind it, nothing ahead.
  await page.goto(`${world.url}#thread=${world.thread}`);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await expect(back).toBeDisabled();
  await expect(forward).toBeDisabled();
  await expect(back).toHaveAttribute('aria-label', 'Back');
  await expect(forward).toHaveAttribute('aria-label', 'Forward');
  await expect(back).not.toHaveAttribute('title', /./);

  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  const list = page.url();
  await page.locator('.ib-listcol [data-thread-id]').first().click();
  await expect(page).toHaveURL(/thread=/);
  const thread = page.url();
  await expect(back).toBeEnabled();
  await expect(forward).toBeDisabled();
  await back.click();
  await expect(page).toHaveURL(list);
  await expect(forward).toBeEnabled();
  await forward.click();
  await expect(page).toHaveURL(thread);
  await expect(forward).toBeDisabled();
  // The browser's own back lands where the strip's does, and the strip follows it.
  await page.goBack();
  await expect(page).toHaveURL(list);
  await expect(forward).toBeEnabled();
  await page.goForward();
  await expect(page).toHaveURL(thread);
  await expect(forward).toBeDisabled();
  await page.close();
});

test('Tab reaches the strip first; a dimmed arrow is skipped; ⌘/Ctrl+B still toggles', async () => {
  const page = await ctx.newPage();
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await page.locator('.ib-listcol [data-thread-id]').first().click();
  await expect(page).toHaveURL(/thread=/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('body').focus();
  const names: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    names.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 20) ?? ''));
  }
  expect(names[0]).toMatch(/^Toggle Sidebar/);
  expect(names[1]).toBe('Back');
  expect(names[2]).not.toBe('Forward');
  await page.mouse.move(900, 600);
  const before = await state(page);
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => state(page)).not.toBe(before);
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => state(page)).toBe(before);
  await page.close();
});

test('a phone keeps the button in its list head and draws no strip', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  await phone.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort());
  const page = await phone.newPage();
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await expect(page.locator('[data-window-strip]')).toHaveCount(0);
  await expect(page.locator('.ib-lhead .ib-sb-trigger')).toBeVisible();
  await page.locator('.ib-lhead .ib-sb-trigger').tap();
  await expect(page.locator('.ib-sb-sheet-in .ib-side')).toBeVisible();
  await phone.close();
});
