/**
 * The sidebar's foot bar (Settings, then Usage, "?" and light/dark; settingsBar.css) at the sidebar's minimum, default
 * and maximum width, at the smallest, default and largest text size, with one, two or three icons, and in a phone's
 * sheet: the word Settings is whole (or, where even the closed-up icons leave no room, hidden with its glyph left) and
 * ends 8 px or more before the first icon, the icons stay on the row's one line, none is cut by the sidebar's edge, and
 * at the default and widest sidebar they stand where they always did. Layout, so a real browser against the built binary
 * (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_SIDEBAR_DEFAULT, inboxSidebarForStore, type InboxSidebarItem } from '../../packages/core/inbox-sidebar';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const PAST = '2026-10-01T10:00:00.000Z';
const HIDDEN: Record<number, InboxSidebarItem[]> = { 1: ['usage', 'help'], 2: ['usage'], 3: [] };
const contexts: BrowserContext[] = [];

function inbox(icons: number, textSize: number): string {
  const root = inboxScratch('plannotator-inbox-foot-fit-e2e-');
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
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, sidebar_tip: { shownAt: PAST } },
      inboxTextSize: textSize,
      inboxSidebar: inboxSidebarForStore({ ...INBOX_SIDEBAR_DEFAULT, hidden: HIDDEN[icons] }),
      inboxSidebarRev: 1,
    }),
  );
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  return started.stdout.trim();
}

/** The bar's geometry: where the word Settings visibly ends (its own box when it is cut), each icon, the sidebar's inner edge. */
async function bar(page: Page, scope: string) {
  const row = page.locator(`${scope} .ib-setrow`).first();
  await expect(row).toBeVisible();
  return row.evaluate((el) => {
    const nav = el.querySelector<HTMLElement>(':scope > .ib-nav')!;
    const word = nav.querySelector<HTMLElement>('.ib-setrow-l')!;
    const shown = word.getClientRects().length > 0;
    const side = el.closest<HTMLElement>('.ib-side')!;
    const navBox = nav.getBoundingClientRect();
    const icons = [...el.children].filter((c) => c !== nav).map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
    return {
      shown,
      whole: word.scrollWidth === word.clientWidth,
      end: (shown ? word : nav.querySelector('svg')!).getBoundingClientRect().right,
      navMid: navBox.top + navBox.height / 2,
      rowRight: el.getBoundingClientRect().right,
      edge: side.getBoundingClientRect().right - parseFloat(getComputedStyle(side).borderRightWidth),
      sidebar: document.querySelector('.ib-sb-inner')?.getBoundingClientRect().width ?? 0,
      icons: icons.map((r) => ({ left: r.left, right: r.right, width: r.width, mid: r.top + r.height / 2 })),
    };
  });
}

function expectFits(got: Awaited<ReturnType<typeof bar>>, icons: number, where: string) {
  expect(got.icons.length, where).toBe(icons);
  if (got.shown) expect(got.whole, `${where}: Settings is cut`).toBe(true);
  const first = Math.min(...got.icons.map((i) => i.left));
  expect(got.end, `${where}: Settings ends ${(first - got.end).toFixed(1)} px before the first icon`).toBeLessThanOrEqual(first - 8);
  for (const icon of got.icons) {
    expect(icon.width, `${where}: an icon's target under 28 px`).toBeGreaterThanOrEqual(28);
    expect(icon.right, `${where}: an icon past the sidebar's edge`).toBeLessThanOrEqual(got.edge + 0.5);
    expect(Math.abs(icon.mid - got.navMid), `${where}: an icon off the row's line`).toBeLessThan(2);
  }
  const lefts = got.icons.map((i) => i.left).sort((x, y) => x - y);
  if (got.icons[0].width < 32) for (let i = 1; i < lefts.length; i++) expect(lefts[i] - lefts[i - 1] - got.icons[0].width, `${where}: icons closer than 4 px`).toBeGreaterThanOrEqual(3.5);
  console.log(`[fit] ${where}: word ${got.shown ? 'whole' : 'hidden'}, gap ${(first - got.end).toFixed(1)} px, icons ${got.icons[0].width} px`);
}

/** Main's bar at the default and widest sidebar: 32 px icons 2 px apart, the last at the row's right end. */
function expectAsBefore(got: Awaited<ReturnType<typeof bar>>, where: string) {
  const icons = [...got.icons].sort((x, y) => x.left - y.left);
  icons.forEach((icon, i) => {
    expect(icon.width, where).toBe(32);
    expect(icon.right, `${where}: icon ${i} moved`).toBeCloseTo(got.rowRight - (icons.length - 1 - i) * 34, 1);
  });
  expect(got.shown, `${where}: Settings hidden`).toBe(true);
}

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

for (const icons of [1, 2, 3]) {
  for (const textSize of [12, 14, 15]) {
    test(`Settings and ${icons} icon(s) at text size ${textSize}: a clear gap at every sidebar width and on a phone`, async ({ browser }: { browser: Browser }) => {
      const url = inbox(icons, textSize);
      for (const width of [200, 210, 232, 520]) {
        const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
        contexts.push(context);
        await context.addCookies([{ name: 'plannotator-inbox-sidebar-width', value: String(width), url }, { name: 'plannotator-inbox-sidebar-open', value: 'true', url }]);
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator('.ib-side-foot:not([data-held]) .ib-setrow')).toBeVisible();
        const got = await bar(page, '.ib-sb-inner');
        expect(Math.round(got.sidebar)).toBe(width);
        expectFits(got, icons, `text ${textSize}, ${icons} icon(s), sidebar ${width} px`);
        if (width >= 232) expectAsBefore(got, `sidebar ${width} px`);
        await context.close();
      }
      for (const width of [320, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
        contexts.push(context);
        const page = await context.newPage();
        await page.goto(url);
        await page.locator('[data-sidebar="trigger"]').first().tap();
        await expect(page.locator('.ib-sb-sheet-in .ib-setrow')).toBeVisible();
        expectFits(await bar(page, '.ib-sb-sheet-in'), icons, `text ${textSize}, ${icons} icon(s), phone ${width} px`);
        await context.close();
      }
    });
  }
}

/** The Connect agent pill: its words, each mark wholly inside the pill or wholly below it (wrapped off), every box from the pill's left. */
async function connectPill(page: Page) {
  const el = page.locator('.ib-sb-inner .ib-side-foot .ib-cpill');
  await expect(el).toBeVisible();
  return el.evaluate((b) => {
    const box = b.getBoundingClientRect();
    const inner = { left: box.left + 1, right: box.right - 1, top: box.top + 1, bottom: box.bottom - 1 };
    const label = b.querySelector<HTMLElement>('.ib-cpill-l')!;
    const l = label.getBoundingClientRect();
    const marks = [...b.querySelectorAll('.ib-cpill-ag')].map((m) => m.getBoundingClientRect());
    const inside = (r: DOMRect) => r.left >= inner.left - 0.5 && r.right <= inner.right + 0.5 && r.top >= inner.top - 0.5 && r.bottom <= inner.bottom + 0.5;
    const outside = (r: DOMRect) => r.top >= inner.bottom || r.bottom <= inner.top || r.left >= inner.right || r.right <= inner.left;
    const shown = marks.filter(inside);
    return {
      whole: label.scrollWidth === label.clientWidth,
      label: { x: l.left - box.left, w: l.width, right: l.right, inner: inner.right },
      pill: { x: box.left, w: box.width, h: box.height, foot: b.closest('.ib-side-foot')!.getBoundingClientRect().left },
      cut: marks.filter((r) => !inside(r) && !outside(r)).length,
      shown: shown.map((r) => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, right: r.right })),
    };
  });
}

for (const textSize of [12, 14, 15]) {
  test(`Connect agent at text size ${textSize}: the words whole at every sidebar width, the marks never overlap and the last ones drop, as before from 232 px`, async ({ browser }: { browser: Browser }) => {
    const url = inbox(3, textSize);
    for (const width of [200, 205, 210, 220, 232, 520]) {
      const where = `text ${textSize}, sidebar ${width} px`;
      const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
      contexts.push(context);
      await context.addCookies([{ name: 'plannotator-inbox-sidebar-width', value: String(width), url }, { name: 'plannotator-inbox-sidebar-open', value: 'true', url }]);
      const page = await context.newPage();
      await page.goto(url);
      await expect(page.locator('.ib-side-foot:not([data-held]) .ib-cpill')).toBeVisible();
      const got = await connectPill(page);
      expect(got.whole, `${where}: Connect agent is cut`).toBe(true);
      expect(got.label.right, `${where}: Connect agent past the pill's edge`).toBeLessThanOrEqual(got.label.inner + 0.5);
      expect(got.cut, `${where}: a mark cut by the pill`).toBe(0);
      expect(got.shown.length, `${where}: marks shown`).toBeGreaterThanOrEqual(2);
      const gaps = got.shown.slice(1).map((m, i) => m.x - (got.shown[i].x + got.shown[i].w));
      for (const gap of gaps) expect(gap, `${where}: marks closer than main's 3 px (or over each other)`).toBeGreaterThanOrEqual(2.99);
      expect(Math.max(...gaps) - Math.min(...gaps), `${where}: marks unevenly spaced`).toBeLessThan(0.1);
      expect(got.label.x - got.shown[got.shown.length - 1].x - 16, `${where}: the marks into the words`).toBeGreaterThanOrEqual(8.5);
      console.log(`[pill] ${where}: ${got.shown.length} marks, gap ${gaps[0].toFixed(2)} px, words ${(got.label.x - got.shown[got.shown.length - 1].x - 16).toFixed(1)} px after, pill ${got.pill.w.toFixed(1)} px`);
      if (width >= 232) {
        // Main's pill: at the foot's left, 34 px tall, the four 16 px marks 19 px apart from 11 px, the words 9 px after them and 13 px from the end.
        expect(got.pill.x).toBe(got.pill.foot);
        expect(got.pill.h).toBe(34);
        expect(got.shown.map((m) => [m.x, m.w])).toEqual([0, 1, 2, 3].map((i) => [11 + 19 * i, 16]));
        expect(new Set(got.shown.map((m) => m.y)).size).toBe(1);
        expect(got.label.x).toBe(93);
        expect(got.pill.w).toBeCloseTo(93 + got.label.w + 13, 1);
      }
      await context.close();
    }
  });
}
