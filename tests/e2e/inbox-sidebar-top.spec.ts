/**
 * The sidebar's heading row (sidebarTop.css): the mark, "Plannotator", "Inbox", then Search and New thread as icons.
 * At every sidebar width from the minimum to the maximum and at the smallest, default and largest text size, the words
 * are whole or gone (never cut, never under an icon), the mark stays, the icons keep 28 px. The icons carry the product's
 * tips; the chord still opens search; Escape gives focus back to the icon that opened it. Closed or peeking, one pair
 * shows (the list header's); a phone's sheet has none and its list header's pair works by tap. Layout, so a real
 * browser against the built binary (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_SIDEBAR_DEFAULT, inboxSidebarForStore } from '../../packages/core/inbox-sidebar';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const PAST = '2026-10-01T10:00:00.000Z';
const contexts: BrowserContext[] = [];

function inbox(textSize: number, more: Record<string, unknown> = {}): string {
  const root = inboxScratch('plannotator-inbox-sidebar-top-e2e-');
  const env = { PATH: process.env.PATH ?? '', ...scratchEnv(root), PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback' };
  const dataDir = env.PLANNOTATOR_DATA_DIR;
  const src = join(root, 'src');
  mkdirSync(src, { recursive: true });
  const seeded = spawnSync('bun', [join(repo, 'tests/e2e/inbox-board-reveal-seed.ts'), dataDir, src, '0.5'], { cwd: repo, encoding: 'utf8', env });
  expect(seeded.status, seeded.stderr).toBe(0);
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      ...E2E_LAUNCH_OFF,
      inboxTour: { version: 2, seen_at: PAST, skipped_at: PAST },
      inboxNotifications: { dismissed: true },
      inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, sidebar_tip: { shownAt: PAST }, search_tip: { shownAt: PAST } },
      inboxTextSize: textSize,
      ...more,
    }),
  );
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  return started.stdout.trim();
}

async function computer(browser: Browser, url: string, width: number, open = true): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  contexts.push(context);
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-width', value: String(width), url }, { name: 'plannotator-inbox-sidebar-open', value: String(open), url }]);
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  return page;
}

/** The row as drawn: each word shown (on the name's one line) and whole, the mark, the icons, the sidebar's inner edge. */
const row = (page: Page, scope: string) =>
  page.locator(`${scope} .ib-brand`).first().evaluate((el) => {
    const name = el.querySelector<HTMLElement>('.ib-brand-name')!.getBoundingClientRect();
    const word = (sel: string) => {
      const r = el.querySelector<HTMLElement>(`.ib-brand-name ${sel}`)!.getBoundingClientRect();
      const shown = r.width > 0 && r.top < name.bottom - 1;
      return { shown, whole: !shown || (r.left >= name.left - 0.5 && r.right <= name.right + 0.5), right: r.right };
    };
    const side = el.closest<HTMLElement>('.ib-side')!;
    const mark = el.querySelector<HTMLElement>('.ib-tater')!.getBoundingClientRect();
    return {
      plannotator: word('b'),
      inbox: word('span'),
      mark: mark.width,
      // The plus (New Inbox) shows on hover; the name's end fades under it.
      icons: [...el.querySelectorAll<HTMLElement>('.ib-head-act:not(.ib-ibx-plus)')].map((b) => b.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, width: r.width, height: r.height })),
      edge: side.getBoundingClientRect().right - parseFloat(getComputedStyle(side).borderRightWidth),
      sidebar: document.querySelector('.ib-sb-inner')?.getBoundingClientRect().width ?? 0,
    };
  });

function expectFits(got: Awaited<ReturnType<typeof row>>, where: string) {
  expect(got.mark, `${where}: the mark`).toBeGreaterThan(0);
  expect(got.icons.length, `${where}: Search and New thread`).toBe(2);
  for (const icon of got.icons) {
    expect([icon.width, icon.height], `${where}: an icon under 28 px`).toEqual([28, 28]);
    expect(icon.right, `${where}: an icon past the sidebar's edge`).toBeLessThanOrEqual(got.edge + 0.5);
  }
  const first = Math.min(...got.icons.map((i) => i.left));
  for (const [label, word] of [['Plannotator', got.plannotator], ['Inbox', got.inbox]] as const) {
    expect(word.whole, `${where}: "${label}" is cut`).toBe(true);
    if (word.shown) expect(word.right, `${where}: "${label}" runs under the icons`).toBeLessThanOrEqual(first);
  }
  if (got.inbox.shown) expect(got.plannotator.shown, `${where}: "Inbox" without "Plannotator"`).toBe(true);
}

const tooltip = (page: Page, text: string) => page.getByRole('tooltip').or(page.locator('[data-pn-tooltip]')).filter({ hasText: text }).first();
/** Shown and on screen, as the person would see it. */
const visibleCount = (page: Page, selector: string) =>
  page.evaluate((sel) => [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
    const r = el.getBoundingClientRect();
    return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.right > 0 && r.left < innerWidth;
  }).length, selector);

test.beforeAll(() => {
  expect(existsSync(builtBinary), `build the binary first: ${builtBinary}`).toBe(true);
});

test.afterAll(async () => {
  try {
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

for (const textSize of [12, 14, 15]) {
  test(`text size ${textSize}: the heading row fits at every sidebar width, and on a phone`, async ({ browser }: { browser: Browser }) => {
    const url = inbox(textSize);
    for (const width of [200, 232, 520]) {
      const page = await computer(browser, url, width);
      const got = await row(page, '.ib-sb-inner');
      expect(Math.round(got.sidebar)).toBe(width);
      expectFits(got, `text ${textSize}, sidebar ${width} px (loaded)`);
      if (width >= 232) expect(got.plannotator.shown, `text ${textSize}, sidebar ${width}: "Plannotator"`).toBe(true);
      if (width === 520) expect(got.inbox.shown, `text ${textSize}: "Inbox" at the widest`).toBe(true);
      await page.context().close();
    }
    const page = await computer(browser, url, 232);
    let inboxFrom = 0;
    let plannotatorFrom = 0;
    const edge = (await page.locator('.ib-edge[aria-label="Sidebar width"] .ib-handle-hit').boundingBox())!;
    const from = { x: edge.x + edge.width / 2, y: 500 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let width = 200; width <= 520; width++) {
      await page.mouse.move(from.x + width - 232, from.y);
      await page.waitForFunction((w) => Math.round(document.querySelector('.ib-sb-inner')!.getBoundingClientRect().width) === w, width);
      const got = await row(page, '.ib-sb-inner');
      expect(Math.round(got.sidebar)).toBe(width);
      expectFits(got, `text ${textSize}, sidebar ${width} px`);
      if (got.plannotator.shown && !plannotatorFrom) plannotatorFrom = width;
      if (!got.plannotator.shown) expect(plannotatorFrom, `text ${textSize}: "Plannotator" gone again at ${width}`).toBe(0);
      if (got.inbox.shown && !inboxFrom) inboxFrom = width;
      if (!got.inbox.shown) expect(inboxFrom, `text ${textSize}: "Inbox" gone again at ${width}`).toBe(0);
    }
    await page.mouse.up();
    console.log(`[top] text ${textSize}: "Plannotator" from ${plannotatorFrom} px, "Inbox" from ${inboxFrom} px`);
    await page.context().close();
    for (const width of [320, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
      contexts.push(context);
      const phone = await context.newPage();
      await phone.goto(url);
      await phone.locator('[data-sidebar="trigger"]').first().tap();
      const sheet = phone.locator('.ib-sb-sheet');
      const brand = sheet.locator('.ib-sheet-head .ib-brand');
      await expect(brand).toBeVisible();
      const fit = await brand.evaluate((el) => {
        const name = el.querySelector<HTMLElement>('.ib-brand-name')!.getBoundingClientRect();
        const b = el.querySelector<HTMLElement>('.ib-brand-name b')!.getBoundingClientRect();
        const close = el.parentElement!.querySelector<HTMLElement>('.ib-sheet-close')!.getBoundingClientRect();
        return { whole: b.top < name.bottom - 1 && b.right <= name.right + 0.5, clear: el.getBoundingClientRect().right <= close.left + 0.5, mark: el.querySelector('.ib-tater')!.getBoundingClientRect().width };
      });
      expect(fit, `text ${textSize}, phone ${width}`).toEqual({ whole: true, clear: true, mark: expect.any(Number) });
      expect(fit.mark, `text ${textSize}, phone ${width}: the mark`).toBeGreaterThan(0);
      // Approval "inbox-phone-sidebar-sheet": the sheet holds neither; the list header's are the way in.
      await expect(sheet.locator('[data-open-search], [data-open-compose]')).toHaveCount(0);
      await sheet.locator('[data-sheet-close]').tap();
      await expect(sheet).toHaveCount(0);
      await phone.locator('.ib-lhead [data-open-search]').tap();
      await expect(phone.locator('dialog[data-search-palette]')).toBeVisible();
      await phone.locator('dialog[data-search-palette] [data-search-cancel]').tap();
      await expect(phone.locator('dialog[data-search-palette]')).toBeHidden();
      await phone.locator('.ib-lhead [data-open-compose]').tap();
      await expect(phone.locator('dialog[data-compose]')).toBeVisible();
      await context.close();
    }
  });
}

test('the icons: tips, names, the chord, focus back after Escape, New thread', async ({ browser }: { browser: Browser }) => {
  const url = inbox(14);
  const page = await computer(browser, url, 231);
  const search = page.locator('.ib-sb-inner .ib-brand [data-open-search]');
  const compose = page.locator('.ib-sb-inner .ib-brand [data-open-compose]');
  await expect(search).toHaveAccessibleName('Search');
  await expect(compose).toHaveAccessibleName('New thread');
  await expect(search).not.toHaveAttribute('title', /./);
  await expect(compose).not.toHaveAttribute('title', /./);
  await search.hover();
  await expect(tooltip(page, 'Search')).toBeVisible();
  await expect(tooltip(page, 'Search').locator('[data-shortcut-hint="inbox-search.openSearch"]')).toHaveText(/^(⌘|Ctrl)K$/);
  await page.mouse.move(950, 500);
  await compose.hover();
  await expect(tooltip(page, 'New thread')).toBeVisible();
  await page.mouse.move(950, 500);
  const palette = page.locator('dialog[data-search-palette]');
  for (const how of ['click', 'Enter'] as const) {
    if (how === 'click') await search.click();
    else {
      await search.focus();
      await page.keyboard.press('Enter');
    }
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(search, `focus back on the icon after a ${how}`).toBeFocused();
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await compose.click();
  await expect(page.locator('dialog[data-compose]')).toBeVisible();
});

test('closed and peeking: one Search and one New thread, the list header\'s', async ({ browser }: { browser: Browser }) => {
  const url = inbox(14);
  const page = await computer(browser, url, 231, false);
  await expect(page.locator('.ib-lhead [data-open-search][data-sidebar-closed]')).toBeVisible();
  expect(await visibleCount(page, '[data-open-search]')).toBe(1);
  expect(await visibleCount(page, '[data-open-compose]')).toBe(1);
  await page.mouse.move(5, 300);
  await page.locator('[data-sidebar-peek][data-visible]').waitFor();
  await page.waitForTimeout(400);
  await expect(page.locator('[data-sidebar-peek] .ib-brand-name b')).toBeVisible();
  expect(await visibleCount(page, '[data-open-search]')).toBe(1);
  expect(await visibleCount(page, '[data-open-compose]')).toBe(1);
  await page.locator('.ib-lhead [data-open-search]').click();
  await expect(page.locator('dialog[data-search-palette]')).toBeVisible();
});

test('the heading hidden in Customize: Search and New thread are the same icons on the strip\'s row, before Back; no boxed row', async ({ browser }: { browser: Browser }) => {
  const url = inbox(14, { inboxSidebar: inboxSidebarForStore({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['logo'] }) });
  const page = await computer(browser, url, 200);
  await expect(page.locator('.ib-side .ib-brand')).toHaveCount(0);
  await expect(page.locator('.ib-side :is(.ib-sp-entryrow, .ib-compose-btn, [data-open-search], [data-open-compose])')).toHaveCount(0);
  const acts = page.locator('[data-window-strip] .ib-drail-acts .ib-head-act');
  await expect(acts).toHaveCount(2);
  expect(await visibleCount(page, '[data-open-search]')).toBe(1);
  expect(await visibleCount(page, '[data-open-compose]')).toBe(1);
  const boxes = await page.evaluate(() => {
    const r = (sel: string) => document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
    return { search: r('[data-window-strip] [data-open-search]'), compose: r('[data-window-strip] [data-open-compose]'), back: r('[data-window-strip] [data-history-back]'), forward: r('[data-window-strip] [data-history-forward]'), side: r('.ib-sb-inner') };
  });
  for (const icon of [boxes.search, boxes.compose]) expect([icon.width, icon.height]).toEqual([28, 28]);
  expect(boxes.compose.right).toBeLessThanOrEqual(boxes.back.left);
  expect(boxes.forward.right).toBeLessThanOrEqual(boxes.side.right + 0.5);
  await page.locator('[data-window-strip] [data-open-search]').click();
  await expect(page.locator('dialog[data-search-palette]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-window-strip] [data-open-search]')).toBeFocused();
  await page.locator('[data-window-strip] [data-open-compose]').click();
  await expect(page.locator('dialog[data-compose]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[data-compose]')).toHaveCount(0);
  // Closed: the list header's pair, the strip's goes.
  await page.locator('[data-window-strip] .ib-sb-trigger').click();
  await expect(page.locator('[data-window-strip] .ib-head-act')).toHaveCount(0);
  await expect(page.locator('.ib-lhead [data-open-search][data-sidebar-closed]')).toBeVisible();
  expect(await visibleCount(page, '[data-open-compose]')).toBe(1);
});

test('hiding the logo keeps New Inbox and the switcher available', async ({ browser }) => {
  const url = inbox(14, { inboxMultipleInboxes: true, inboxSidebar: inboxSidebarForStore({ ...INBOX_SIDEBAR_DEFAULT, hidden: ['logo'] }) });
  const page = await computer(browser, url, 200);
  const side = page.getByRole('complementary', { name: 'Inbox navigation' });
  const name = page.getByLabel('New Inbox name');
  await side.getByRole('button', { name: 'New Inbox' }).click();
  await expect(name).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(name).toHaveCount(0);
  await side.locator('[data-help-button]').click();
  await page.locator('[data-help-item="new-inbox"]').click();
  await expect(name).toBeVisible();
  await name.fill('Garden');
  await name.press('Enter');
  const picker = side.getByRole('button', { name: /switch Inbox/ });
  await expect(picker).toContainText('Garden');
  await picker.click();
  await page.locator('[data-ibx-card] [data-ibx]').first().click();
  await expect(picker).not.toContainText('Garden');
  await expect(side.locator('.ib-tater')).toHaveCount(0);
});
