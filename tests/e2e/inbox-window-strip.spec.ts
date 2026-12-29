/**
 * The window's bar in a browser (shell/WindowStrip.tsx, windowStrip.css), against the compiled binary:
 *
 *  - on a computer the sidebar button, Search and New thread live only in the bar: no page head draws its own, on any page;
 *  - nothing in the bar moves, whatever page is open, the sidebar open, closed or peeking; Search is right before New thread;
 *  - every page starts under the bar, its head's lead 22 px into the panel, at five widths;
 *  - Back and Forward are the browser's own history, dimmed at its ends, and agree with the browser's back;
 *  - Tab from a fresh load: Skip to the list, the bar left to right (a dimmed arrow skipped), then the page; each stop
 *    shows a focus ring; "Inbox" is the page's heading; ⌘/Ctrl+B still toggles;
 *  - a phone keeps the button in its list head and draws no strip.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type BrowserContext, type Page } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeInboxScratch } from './inbox-scratch';
import { openFullScreenFile, seedControlsWorld, type ControlsWorld } from './inbox-window-controls-world';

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

/** The bar's buttons, the panel's edge, the lead of the heads on their line, and any other visible toggle, Search or New thread. */
const corner = (page: Page) =>
  page.evaluate(() => {
    const vis = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert]') && r.right > 0 && r.left < innerWidth; };
    const x = (s: string) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().left * 10) / 10 : null; };
    const inHead = (el: Element) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 < 90 && !el.closest('.ib-drail, .ib-peek, .ib-sb, .ib-lhead-h'); };
    const main = document.querySelector('.ib-main')!;
    const leads = [...main.querySelectorAll('button, a, h1, h2, [role="tab"]')].filter(vis).filter(inHead).map((el) => el.getBoundingClientRect().left);
    const search = document.querySelector('[data-window-strip] [data-open-search]')!.getBoundingClientRect();
    const fresh = document.querySelector('[data-window-strip] [data-open-compose]')!.getBoundingClientRect();
    return {
      panel: main.getBoundingClientRect().left,
      top: Math.min(...[...main.querySelectorAll('button, a, h1, h2, input')].filter(vis).filter((el) => !el.closest('.ib-lhead-h')).map((el) => el.getBoundingClientRect().top)),
      search: [Math.round(search.width), Math.round(fresh.left - search.right)],
      freshRight: Math.round(fresh.right),
      btn: x('[data-window-strip] .ib-sb-trigger'),
      back: x('[data-window-strip] [data-history-back]'),
      fwd: x('[data-window-strip] [data-history-forward]'),
      lead: leads.length ? Math.round(Math.min(...leads) * 10) / 10 : null,
      others: [...document.querySelectorAll('[data-sidebar="trigger"], [data-open-search], [data-open-compose]')].filter((el) => !el.closest('[data-window-strip]')).filter(vis).length,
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

/** Whether a press at the centre of the strip's sidebar button reaches it. */
const toggleTakesPress = (page: Page) =>
  page.locator('[data-window-strip] .ib-sb-trigger').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });

test('stacking (windowStrip.css): a dialog, a menu and a full-screen file cover the strip; the strip covers no list head control', async () => {
  const page = await ctx.newPage();
  // First, in this context: the Board's first-visit intro is a modal dialog.
  await page.goto(`${world.url}#board`);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await expect(page.locator('dialog[open][aria-modal="true"]')).toHaveCount(1);
  expect(await toggleTakesPress(page)).toBe(false);
  await page.keyboard.press('Escape');
  await page.goto(world.url);
  await page.locator('.ib-listcol [data-thread-id]').first().waitFor();
  for (const sidebar of ['expanded', 'collapsed'] as const) {
    await setSidebar(page, sidebar);
    const covered = await page.locator('.ib-lhead').evaluate((head) =>
      [...head.querySelectorAll<HTMLElement>('button, a[href], [role="button"], [role="tab"]')].filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        return !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }).map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim()));
    expect(covered, sidebar).toEqual([]);
  }
  // A row's menu opened at the window's corner draws over the strip.
  await page.locator('.ib-listcol [data-thread-id]').first().dispatchEvent('contextmenu', { button: 2, clientX: 20, clientY: 20 });
  await expect(page.locator('[role="menu"]').first()).toBeVisible();
  expect(await toggleTakesPress(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  expect(await toggleTakesPress(page)).toBe(true);
  // A full-screen file covers the window: the strip goes with it, and comes back when the file closes.
  await openFullScreenFile(page, world, world.picture);
  await expect(page.locator('[data-window-strip]')).toHaveCSS('visibility', 'hidden');
  expect(await toggleTakesPress(page)).toBe(false);
  await page.goto(world.url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await expect(page.locator('[data-window-strip]')).toHaveCSS('visibility', 'visible');
  await page.close();
});

test('every page: the bar\'s buttons only in the bar, the bar fixed, the page under it, the heads on one edge, at five widths', async () => {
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
        console.log(`${where}: lead ${at.lead} panel ${at.panel} top ${at.top} bar ${at.btn},${at.back},${at.fwd},${at.search},${at.freshRight}`);
        expect(at.others, where).toBe(0);
        expect([at.btn, at.back, at.fwd, ...at.search, at.freshRight], where).toEqual([8, 38, 68, 224, 10, width - 8]);
        expect(at.top, where).toBeGreaterThanOrEqual(44);
        expect(at.lead! - at.panel, where).toBe(22);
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
  // The strip is above the panel: its toggle takes the press. The pointer on the strip keeps the panel out, and a real
  // press there opens the sidebar.
  expect(await toggleTakesPress(page)).toBe(true);
  const box = (await page.locator('[data-window-strip] .ib-sb-trigger').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await page.waitForTimeout(400);
  await expect(page.locator('.ib-peek[data-visible]')).toHaveCount(1);
  expect(await toggleTakesPress(page)).toBe(true);
  // Past the three buttons but over the panel, it stays; on the rest of the bar it goes, and Search takes the press.
  await page.mouse.move(180, box.y + box.height / 2, { steps: 4 });
  await page.waitForTimeout(400);
  await expect(page.locator('.ib-peek[data-visible]')).toHaveCount(1);
  await page.mouse.move(900, box.y + box.height / 2, { steps: 4 });
  await expect(page.locator('.ib-peek[data-visible]')).toHaveCount(0);
  await page.locator('[data-window-strip] .ib-sb-trigger').click();
  await expect.poll(() => state(page)).toBe('expanded');
  // The sidebar's edge starts under the bar, so a press on the bar never lands on it.
  expect(await page.locator('.ib-edge-pos').evaluate((el) => el.getBoundingClientRect().top)).toBe(strip);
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

test('Tab, from a fresh load: Skip to the list, then the strip, a dimmed arrow skipped, then the page; ⌘/Ctrl+B still toggles', async () => {
  const stops = async (on: Page, count: number) => {
    const out: { label: string; inStrip: boolean; ring: boolean }[] = [];
    for (let i = 0; i < count; i++) {
      await on.keyboard.press('Tab');
      out.push(await on.evaluate(() => {
        const el = document.activeElement;
        return { label: el?.getAttribute('aria-label') ?? el?.textContent?.trim().slice(0, 30) ?? '', inStrip: !!el?.closest('[data-window-strip]'), ring: !!el && getComputedStyle(el).outlineStyle === 'solid' && parseFloat(getComputedStyle(el).outlineWidth) >= 2 };
      }));
    }
    return out;
  };
  // Cold: nothing behind or ahead, so both arrows are dimmed and Tab passes them.
  const cold = await ctx.newPage();
  await cold.goto(world.url);
  await cold.locator('.pn-inbox .ib-main').waitFor();
  const first = await stops(cold, 5);
  expect(first[0]!.label).toBe('Skip to the list');
  expect(first[1]!.label).toMatch(/^Toggle Sidebar/);
  expect(first.slice(2, 4).map(({ label }) => label)).toEqual(['Search', 'New thread']);
  expect(first[4]!.inStrip).toBe(false);
  await expect(cold.getByRole('heading', { level: 1 })).toHaveText('Inbox');
  await cold.close();
  // Reloaded with a page behind it: Back takes its stop, Forward (dimmed) does not.
  const page = await ctx.newPage();
  await page.goto(`${world.url}#settings`);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await page.evaluate(() => { location.hash = ''; });
  await page.reload();
  await page.locator('.pn-inbox .ib-main').waitFor();
  await expect(page.locator('[data-window-strip] [data-history-back]')).toBeEnabled();
  await expect(page.locator('[data-window-strip] [data-history-forward]')).toBeDisabled();
  const names = await stops(page, 6);
  expect(names.map(({ label }) => label).slice(0, 5)).toEqual(['Skip to the list', expect.stringMatching(/^Toggle Sidebar/), 'Back', 'Search', 'New thread']);
  expect(names.slice(1, 5).every(({ ring }) => ring)).toBe(true);
  expect(names[5]!.inStrip).toBe(false);
  await page.mouse.move(900, 600);
  const before = await state(page);
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => state(page)).not.toBe(before);
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => state(page)).toBe(before);
  await page.close();
});

/** Nothing of the page is drawn in the bar's row, the bar's buttons are apart and whole, and nothing runs past the window. */
const barIsClear = (page: Page) =>
  page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>('[data-window-strip]')!;
    const row = strip.getBoundingClientRect();
    const buttons = [...strip.querySelectorAll('button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
    const under = [...document.querySelectorAll<HTMLElement>('.ib-main :is(button, a[href], input, h1, h2)')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && r.right > 0 && el.checkVisibility({ visibilityProperty: true }) && r.top < row.bottom - 0.5 && r.bottom > row.top + 0.5;
    });
    return {
      under: under.map((el) => el.getAttribute('aria-label') ?? el.textContent!.trim().slice(0, 40)),
      apart: buttons.every((r, i) => r.right <= innerWidth && (i === 0 || r.left >= buttons[i - 1]!.right)),
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });

test('a project\'s list, a thread with the list hidden, a pull request\'s page and the tour, light and dark, at 1900, 1024 and 390, and Desktop at 600: the page is under the bar', async ({ browser }) => {
  test.setTimeout(300_000);
  const shots = join(repo, '.local/proof/window-bar');
  mkdirSync(shots, { recursive: true });
  const { projects } = (await (await fetch(`${new URL(world.url).origin}/api/inbox/projects`)).json()) as { projects: { id: string }[] };
  const screens = [
    ['project', `#project=${projects[0]!.id}`, '.ib-lhead'],
    ['thread', `#thread=${world.thread}`, '.ib-phead'],
    ['pull-request', '#reviews&stack=none&layer=none', '.ib-prreview .ib-vhead'],
    ['tour', '#tour=2', '[data-tour-bar]'],
  ] as const;
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [1900, 1024, 390]) {
      const small = width === 390;
      const context = await browser.newContext({ viewport: { width, height: small ? 844 : 1000 }, colorScheme: scheme, reducedMotion: 'reduce', isMobile: small, hasTouch: small });
      await context.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => route.abort());
      for (const [name, hash, head] of screens) {
        const page = await context.newPage();
        await page.goto(`${world.url}${hash}`);
        await page.locator(head).first().waitFor();
        await page.waitForTimeout(700);
        const where = `${name}-${scheme}-${width}`;
        if (name === 'thread' && width === 1900) {
          await page.locator('.ib-listcol [role="separator"][aria-label="List width"]').focus();
          await page.keyboard.press('Enter');
          await expect(page.locator('.ib-listcol .ib-lhead')).toBeHidden();
          await page.waitForTimeout(400);
        }
        if (name === 'thread') await expect(page.locator('.ib-listcol .ib-lhead'), where).toBeHidden();
        await page.screenshot({ path: join(shots, `${where}.png`) });
        if (small) await expect(page.locator('[data-window-strip]'), where).toHaveCount(0);
        else expect(await barIsClear(page), where).toEqual({ under: [], apart: true, sideways: false });
        await page.close();
      }
      await context.close();
    }
  }
  const desktop = await browser.newContext({ viewport: { width: 600, height: 800 }, colorScheme: 'light', reducedMotion: 'reduce', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 PlannotatorDesktop/0.1.0' });
  await desktop.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  const page = await desktop.newPage();
  await page.goto(world.url);
  await page.locator('.ib-listcol [data-thread-id]').first().waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'desktop-light-600.png') });
  expect(await page.locator('[data-window-strip] button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual([expect.stringMatching(/^Toggle Sidebar/), 'Back', 'Forward']);
  await desktop.close();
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
