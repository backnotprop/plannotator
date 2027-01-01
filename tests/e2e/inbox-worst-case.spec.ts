/**
 * The Inbox with the worst realistic data (the stress test of 2026-10-12 and
 * its fix plan, PR 1): scripts/inbox-worst-case.ts fills a throwaway Inbox
 * with non-Latin project folders, two folders named "api", a 54-character
 * project name, right-to-left text, long and near-identical file names, a
 * changed file with comments, a message table and a tall screenshot, a
 * thread over four days and one from last year,
 * 46 projects and 50 live agent sessions. Every screen is loaded at the
 * widths people use (1440, 1280, 1024, an iPad upright, a phone, a phone on
 * its side, and 200% zoom as 720 by 450) and checked for shapes, not pixels:
 *
 * - the page never scrolls sideways;
 * - a primary button is inside the window;
 * - tiles in one grid keep one height, and a changed file keeps its count;
 * - the list's header stays 60 px with a long project name and folder, and
 *   the sidebar's Inbox stays 32 px with 46 projects;
 * - a shortened name has its full text as its hover text;
 * - project names are the folders' own, times say their day and year.
 *
 * Each later fix adds its own check here (a break not fixed yet is a
 * `test.fixme` with the fix plan's row). Build the binary first (see
 * inbox.spec.ts), then `bun run test:e2e:inbox`. PNGs land in
 * .local/proof/worst-case/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { openInFileViewer } from './option-viewer';
import { LiveSessions, seedWorstCase, type WorstCaseWorld } from '../../scripts/inbox-worst-case';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_ASKER_RESTART_GRACE_MS } from '../../packages/server/inbox-sessions';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'worst-case');

interface World {
  url: string;
  startedAt: number;
  seed: WorstCaseWorld;
  ids: Record<string, string>;
  live: LiveSessions;
}

let world: World;

interface Width {
  name: string;
  width: number;
  height: number;
  touch?: boolean;
}

const WIDTHS: Width[] = [
  { name: '1440', width: 1440, height: 900 },
  { name: '1280', width: 1280, height: 800 },
  { name: '1024', width: 1024, height: 768 },
  { name: 'ipad', width: 820, height: 1180, touch: true },
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'phone-side', width: 844, height: 390, touch: true },
  { name: 'zoom200', width: 720, height: 450 },
];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-worst-case-e2e-');
  const dataDir = join(root, 'data');
  const seed = await seedWorstCase({ dataDir, src: join(root, 'src') });
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim().replace(/\/+$/, '');
  const projects = (await (await fetch(`${url}/api/inbox/projects`)).json()) as { projects: { id: string; root: string }[] };
  const ids = Object.fromEntries(Object.entries(seed.projects).map(([role, path]) => [role, projects.projects.find((p) => p.root === path)?.id ?? '']));
  world = { url, startedAt: Date.now(), seed, ids, live: new LiveSessions(dataDir, seed.projects.billing, 50) };
});

test.afterAll(async () => {
  try {
    await world?.live.stop();
  } finally {
    await removeInboxScratch();
  }
});

async function open(browser: Browser, w: Width, hash = '', colorScheme: 'light' | 'dark' = 'light'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: w.width, height: w.height }, isMobile: !!w.touch, hasTouch: !!w.touch, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme });
  const page = await context.newPage();
  await page.goto(`${world.url}/${hash ? `#${hash}` : ''}`);
  await page.waitForSelector('.pn-inbox');
  await page.waitForTimeout(500);
  return { context, page };
}

/** The shapes every screen keeps: nothing scrolls the page sideways, and a visible primary button is inside the window. */
async function shapes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const W = window.innerWidth;
    const H = window.innerHeight;
    const scroller = document.scrollingElement!;
    if (scroller.scrollWidth > W + 1) out.push(`the page is ${scroller.scrollWidth}px wide in a ${W}px window`);
    for (const el of document.querySelectorAll<HTMLElement>('.pn-inbox *')) {
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.position === 'absolute') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || style.visibility === 'hidden') continue;
      if (el.closest('pre, code, table, [data-code-view], .ib-cmd, .ib-docarea, .ib-imgstage, .ib-gbody')) continue;
      // Drawn past the window, and not clipped by a box of its own (a name cut with "…" is clipped by its cell).
      let clipped = false;
      for (let up = el.parentElement; up && !up.classList.contains('ib-shell'); up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible' && up.getBoundingClientRect().right <= W + 1) {
          clipped = true;
          break;
        }
      }
      if (r.right > W + 1 && !clipped && el.closest('.ib-shell')) {
        out.push(`${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')} reaches ${Math.round(r.right)} in a ${W}px window`);
        break;
      }
    }
    for (const button of document.querySelectorAll<HTMLElement>('.ib-btn.ib-pri')) {
      const r = button.getBoundingClientRect();
      if (r.width === 0 || getComputedStyle(button).visibility === 'hidden' || button.closest('[inert], [hidden]')) continue;
      if (r.bottom > H + 1 || r.right > W + 1 || r.top < -1) out.push(`"${button.textContent?.trim()}" is outside the window (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)})`);
    }
    return out;
  });
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(proofDir, `${name}.png`) });
}

// Every width in light, and the widest and a phone in dark too.
for (const [w, scheme] of [...WIDTHS.map((w) => [w, 'light'] as const), [WIDTHS[0]!, 'dark'] as const, [WIDTHS[4]!, 'dark'] as const]) {
  test(`${w.name}${scheme === 'dark' ? ' dark' : ''}: the list, a thread with files, a message table and Settings hold their shapes`, async ({ browser }) => {
    const { context, page } = await open(browser, w, '', scheme);
    try {
      // The list, and the real project names (rows 1 to 5).
      expect(await shapes(page)).toEqual([]);
      await shot(page, `${w.name}-${scheme}-list`);
      // The thread with files: tiles keep one height and the changed file keeps its count (rows 16 to 19).
      await page.goto(`${world.url}/#thread=${world.seed.threads.files}`);
      await page.waitForSelector('section.ib-pane .ib-atts.ib-tiles');
      await page.waitForTimeout(400);
      expect(await shapes(page)).toEqual([]);
      const tiles = page.locator('section.ib-pane .ib-atts.ib-tiles').last().locator('.ib-att-t');
      const heights = new Set((await tiles.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))).filter((h) => h > 0));
      expect([...heights], 'tiles in one grid have one height').toHaveLength(1);
      await expect(page.locator(`section.ib-pane .ib-atts.ib-tiles [data-attachment-name="${world.seed.files.changed}"]`).last()).toContainText('2 annotations');
      await shot(page, `${w.name}-${scheme}-files`);
      // A message with a table and a tall screenshot (rows 8, 33).
      await page.goto(`${world.url}/#thread=${world.seed.threads.kitchen}`);
      await page.waitForSelector('section.ib-pane .ib-body table');
      await page.waitForTimeout(600);
      expect(await shapes(page)).toEqual([]);
      const cell = await page.locator('section.ib-pane .ib-body td').first().evaluate((el) => el.getBoundingClientRect().width);
      expect(cell, 'a table cell keeps a word whole').toBeGreaterThan(40);
      if (w.name === 'phone') {
        const tables = page.locator('section.ib-pane .ib-body table');
        const decision = await tables.filter({ hasText: '决定保留旧行为还是切换到新行为' })
          .getByRole('cell', { name: '决定保留旧行为还是切换到新行为' })
          .evaluate((el) => el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).fontSize));
        expect(decision, 'the decision column fits several CJK characters on each line').toBeGreaterThanOrEqual(6);

        const scrollLeft = await tables.first().evaluate((table) => {
          const scroller = table.parentElement!;
          scroller.scrollLeft = scroller.scrollWidth;
          return scroller.scrollLeft;
        });
        expect(scrollLeft, 'the wide metrics table scrolls independently of the pane').toBeGreaterThan(0);
      }
      // A full-page capture (390 by 4000) shows its top down to 70% of the window (never under 320 px); "Show all" opens it in place.
      const img = page.locator('section.ib-pane .ib-body img[data-ib-cut]');
      await expect(img).toHaveCount(1);
      const cut = (await img.boundingBox())!;
      expect(cut.height).toBeLessThanOrEqual(Math.max(320, w.height * 0.7) + 1);
      expect(cut.width).toBeLessThanOrEqual(390.5);
      const more = page.locator('section.ib-pane .ib-body').getByRole('button', { name: 'Show all of The checkout page on a phone' });
      await expect(more).toBeVisible();
      await shot(page, `${w.name}-${scheme}-kitchen`);
      if (scheme === 'light') {
        const at = page.url();
        await more.click();
        const whole = (await page.locator('section.ib-pane .ib-body img[data-ib-open]').boundingBox())!;
        expect(Math.round(whole.height / whole.width), 'the whole picture, its shape kept').toBe(Math.round(4000 / 390));
        expect(page.url(), 'Show all opens nothing else').toBe(at);
        await expect(page.locator('section.ib-pane .ib-body').getByRole('button', { name: 'Show less of The checkout page on a phone' })).toBeVisible();
      }
      // Settings: Storage keeps its sizes and Delete in view (rows 64, 65); Archived keeps Unarchive on its row (row 67).
      await page.goto(`${world.url}/#settings/storage`);
      await page.waitForSelector('[data-store-project]');
      await page.locator('[data-store-project] .ib-fold', { hasText: 'billing-svc' }).first().click();
      await page.waitForTimeout(300);
      expect(await shapes(page)).toEqual([]);
      const table = await page.locator('.ib-stbl').evaluate((el) => ({ table: el.getBoundingClientRect().right, card: (el.closest('.ib-card') ?? el.parentElement)!.getBoundingClientRect().right }));
      expect(table.table).toBeLessThanOrEqual(table.card + 1);
      await shot(page, `${w.name}-${scheme}-storage`);
      await page.goto(`${world.url}/#settings/archived`);
      await page.waitForSelector('[data-archived-thread]');
      await page.waitForTimeout(300);
      expect(await shapes(page)).toEqual([]);
      const row = await page.locator('[data-archived-thread]').first().evaluate((el) => {
        const r = el.getBoundingClientRect();
        const b = el.querySelector('[data-archived-unarchive]')!.getBoundingClientRect();
        return { rowTop: r.top, rowBottom: r.bottom, button: b.top };
      });
      expect(row.button, 'Unarchive sits beside the subject, not under it').toBeLessThan(row.rowTop + 40);
      await shot(page, `${w.name}-${scheme}-archived`);
    } finally {
      await context.close();
    }
  });
}

test('the names: real folder names, a parent folder for two "api", days and years, hover text on what is cut', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[0]!);
  try {
    const sidebar = await page.locator('.ib-side .ib-proj .ib-name').allTextContents();
    for (const name of ['請求サービス', 'خدمة-الفواتير', 'dịch-vụ-thanh-toán', 'платёжный-сервис', 'work/api', 'personal/api', 'northwind-industries-holdings-platform-billing-service']) expect(sidebar).toContain(name);
    // With 46 projects the nav items keep their 32 px (row 28).
    for (const height of await page.locator('.ib-side > .ib-nav').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) expect(height).toBe(32);
    // Last year's thread says its year (row 12).
    await page.goto(`${world.url}/#project=${world.ids.billing}`);
    await page.waitForSelector(`[data-thread-id="${world.seed.threads.lastYear}"]`);
    await expect(page.locator(`[data-thread-id="${world.seed.threads.lastYear}"] .ib-t`)).toHaveText(new RegExp(`, ${new Date().getFullYear() - 1}$`));
    // No subject is cut inside a character (row 26).
    for (const subject of await page.locator('.ib-lbody :is(.ib-title, .ib-pv)').allTextContents()) expect(subject).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    // Hovered, what the list cuts with "…" (the title, the preview, the project) shows its full text in
    // ui's tooltip, only while cut, and nothing in the list carries a native title (row 23; inbox-polish, item 3;
    // the owner's "an actual component tooltip", 2026-10-17).
    const items = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.ib-lbody .ib-title, .ib-lbody .ib-pv, .ib-lbody .ib-p')].map((el) => ({
        project: el.classList.contains('ib-p'),
        cut: el.scrollWidth > el.clientWidth + 1,
        text: el.textContent,
        title: el.getAttribute('title'),
      })),
    );
    expect(items.filter((t) => t.cut).length, 'the seed cuts something in this list').toBeGreaterThan(0);
    expect(items.filter((t) => t.title !== null)).toEqual([]);
    for (const project of [false, true]) {
      const cutIndex = items.findIndex((t) => t.project === project && t.cut);
      if (project && cutIndex < 0) continue;
      expect(cutIndex, 'a cut title, preview or label').toBeGreaterThanOrEqual(0);
      await page.locator('.ib-lbody :is(.ib-title, .ib-pv, .ib-p)').nth(cutIndex).hover();
      // ui's tooltip (portaled into the window's root, out of the row) holds the whole text.
      await expect(page.locator('[data-pn-tooltip]').getByText(items[cutIndex]!.text!, { exact: true })).toBeVisible();
      await page.mouse.move(1, 1);
    }
    // A long project name and its folder stay in the 46 px header (row 25).
    await page.goto(`${world.url}/#project=${world.ids.long}&thread=${world.seed.threads.multiDay}`);
    await page.waitForSelector('section.ib-pane');
    expect((await page.locator('.ib-lhead').boundingBox())!.height).toBe(46);
    // Yesterday's message says its day (row 10).
    await expect(page.locator('section.ib-pane :is(.ib-tm, .ib-fl-tm)').first()).toContainText(/[A-Z][a-z]{2} \d{1,2}, (?:\d{4}, )?\d{1,2}:\d{2} [AP]M/);
  } finally {
    await context.close();
  }
});

test('things that grow: the reply chooser with 50 sessions, the compose To picker, a long draft', async ({ browser }) => {
  // The session that asked counts as live for a while after the Inbox starts.
  await new Promise((r) => setTimeout(r, Math.max(0, world.startedAt + INBOX_ASKER_RESTART_GRACE_MS + 10_000 - Date.now())));
  for (const [w, thread] of [
    [WIDTHS[2]!, world.seed.threads.ended],
    [WIDTHS[6]!, world.seed.threads.ended2],
  ] as const) {
    const { context, page } = await open(browser, w, `thread=${thread}`);
    try {
      await page.waitForSelector('section.ib-pane');
      await page.locator('.ib-pfoot .ib-btn', { hasText: 'Reply' }).first().click();
      await page.locator('.ib-rtext').fill('Wait for Monday.');
      await page.locator('.ib-pfoot .ib-btn.ib-pri', { hasText: 'Send' }).click();
      // The recipient pill's list takes the old chooser's place (approval "inbox-reply-recipient"). At 1024 it is the
      // pill's own list; the 720 px window is a phone's layout, where it is the bottom sheet (approval
      // "inbox-phone-composer-picker"), a dialog whose rows scroll in the listbox inside it.
      await page.waitForSelector('[data-recipient-list]');
      await page.waitForTimeout(300);
      if (w.width < 768) await expect(page.locator('[data-recipient-list]')).toHaveAttribute('role', 'dialog');
      // The list starts inside the window and scrolls; Send stays in the window (row 6).
      const list = (await page.locator('[data-recipient-list]').boundingBox())!;
      expect(list.y).toBeGreaterThanOrEqual(0);
      expect(list.y + list.height, 'the list ends inside the window').toBeLessThanOrEqual(w.height);
      expect(await page.locator('[data-recipient-list]').evaluate((el) => [el, ...el.querySelectorAll('[role="listbox"]')].some((box) => box.scrollHeight > box.clientHeight))).toBe(true);
      const send = (await page.locator('.ib-pfoot .ib-btn.ib-pri', { hasText: 'Send' }).boundingBox())!;
      expect(send.y + send.height).toBeLessThanOrEqual(w.height);
      expect(await shapes(page)).toEqual([]);
      await shot(page, `chooser-${w.name}`);
    } finally {
      await context.close();
    }
  }
  // Compose's To picker over the 50 live sessions (row 35, once New message's list; the in-thread
  // button is off since approval "inbox-acknowledge"): the list starts inside the window and scrolls.
  const { context, page } = await open(browser, WIDTHS[2]!, `thread=${world.seed.threads.kitchen}`);
  try {
    await page.locator('.ib-side [data-open-compose]').click();
    const dialog = page.locator('dialog[data-compose]');
    const to = dialog.locator('.ib-cp-tobtn');
    await expect(to).not.toHaveAttribute('data-loading', '', { timeout: 20_000 });
    await to.click();
    const picker = dialog.locator('[data-compose-picker]');
    await expect(picker).toBeVisible();
    await expect.poll(() => dialog.locator('[role="listbox"] [role="option"]').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(50);
    const box = (await picker.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(WIDTHS[2]!.height);
    expect(await shapes(page)).toEqual([]);
    await shot(page, 'compose-to-picker-1024');
  } finally {
    await context.close();
  }
});

test('a long file name never widens the window: stepping to it, the header (rows 49, 74)', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[0]!, `thread=${world.seed.threads.files}`);
  try {
    await page.locator(`section.ib-pane .ib-atts.ib-tiles [data-attachment-name="${world.seed.files.arabic}"]`).first().click();
    await page.waitForSelector('section.ib-view', { timeout: 20_000 });
    await page.getByRole('button', { name: /Global comment/ }).first().click();
    // The comment popover is portalled out of the pane.
    const box = page.getByPlaceholder(/comment/i).last();
    await box.waitFor({ timeout: 10_000 });
    await box.fill('Not saved yet.');
    // A comment being written never stops a step: Next goes to the long name on that press (the words wait for this file).
    await page.locator('[data-step-next]').click();
    await expect(page.locator('section.ib-view .ib-fname', { hasText: world.seed.files.long }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-step-guard]')).toHaveCount(0);
    expect(await shapes(page)).toEqual([]);
    await shot(page, 'long-name-step-1440');
  } finally {
    await context.close();
  }
});

test('message HTML keeps its own alignment; an Arabic paragraph reads right to left and an English one left to right (row 14)', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[0]!, `thread=${world.seed.threads.centered}`);
  try {
    await page.waitForSelector('section.ib-pane .ib-body p');
    /** Where a paragraph's text sits in its box: the gap left and right of the text's own extent. */
    const placement = (match: string) =>
      page.locator('section.ib-pane .ib-body p', { hasText: match }).first().evaluate((p) => {
        const range = document.createRange();
        range.selectNodeContents(p);
        const text = range.getBoundingClientRect();
        const box = p.getBoundingClientRect();
        const style = getComputedStyle(p);
        return { left: text.left - box.left - parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight) - text.right, align: style.textAlign };
      });
    // `<p align="center">` and a `<p>` inside `<div align="center">`: centred, as the message's HTML says.
    for (const match of ['Centered by its own attribute.', 'Centered by its parent.']) {
      const at = await placement(match);
      expect(at.align, match).toMatch(/center/);
      expect(Math.abs(at.left - at.right), match).toBeLessThan(4);
      expect(at.left, match).toBeGreaterThan(100);
    }
    await shot(page, 'centered-1440');
    await page.goto(`${world.url}/#thread=${world.seed.threads.arabic}`);
    await page.waitForSelector('section.ib-pane .ib-body p');
    await page.waitForTimeout(300);
    const arabic = await placement('تمت مراجعة');
    expect(arabic.right, 'the Arabic paragraph starts at the right').toBeLessThan(2);
    expect(arabic.left).toBeGreaterThan(20);
    const english = await placement('The duplicates are in');
    expect(english.left, 'the English paragraph starts at the left').toBeLessThan(2);
    expect(english.right).toBeGreaterThan(20);
  } finally {
    await context.close();
  }
});

test('a file name cut in two copies whole, and reads whole to a screen reader (row 16)', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[2]!, `thread=${world.seed.threads.files}`);
  try {
    const name = world.seed.files.b;
    const tile = page.locator(`section.ib-pane .ib-atts.ib-tiles [data-attachment-name="${name}"]`).first();
    await expect(tile).toBeVisible();
    const copied = await tile.locator('.ib-fname').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return { selected: selection.toString(), copied: data.getData('text/plain') };
    });
    expect(copied.selected, 'the two parts are apart in the selection').toContain('\n');
    expect(copied.copied).toBe(name);
    expect(await tile.locator('.ib-fname').textContent()).toBe(name);
  } finally {
    await context.close();
  }
});

/** Open a thread's file named `name` by its link (a PDF's tile downloads; the pane still shows it when stepped to or linked). */
async function openFile(page: Page, thread: string, name: string): Promise<void> {
  const model = (await (await fetch(`${world.url}/api/inbox/threads/${thread}/attachments`)).json()) as { attachments: { id: string; name: string }[] };
  const id = model.attachments.find((a) => a.name === name)?.id;
  expect(id, `${name} is attached in ${thread}`).toBeTruthy();
  await page.goto(`${world.url}/#thread=${thread}&file=${id}`);
  await page.waitForSelector(`section.ib-view[data-attachment-pane="${id}"]`, { timeout: 20_000 });
  await page.waitForTimeout(500);
}

// The room of a 440 px thread, a 480 px file and the panel's 8 px margins: one pixel less, and the file covers the thread.
test('935: a file covers its thread, never squeezed beside it', async ({ browser }) => {
  const { context, page } = await open(browser, { name: '935', width: 935, height: 800 });
  try {
    await openFile(page, world.seed.threads.kinds, world.seed.kinds.yaml);
    await page.waitForSelector('section.ib-view [data-code-view]');
    expect((await page.locator('section.ib-view').boundingBox())!.width).toBeGreaterThanOrEqual(900);
  } finally {
    await context.close();
  }
});

for (const width of [936, 1024, 1180, 1280]) {
  test(`${width}: a file beside the thread keeps a readable column; comments overlay the file only below 780 px of pane width (rows 45 to 47, 50)`, async ({ browser }) => {
    const { context, page } = await open(browser, { name: String(width), width, height: 800 });
    try {
      // A YAML file (drawn as code, row 44) beside the thread.
      await openFile(page, world.seed.threads.kinds, world.seed.kinds.yaml);
      await page.waitForSelector('section.ib-view [data-code-view]');
      expect(await shapes(page)).toEqual([]);
      const view = page.locator('section.ib-view');
      const folded = width < 1280;
      await expect(view).toHaveClass(folded ? /\bib-fold\b/ : /^(?!.*\bib-fold\b)/);
      const pane = (await view.boundingBox())!;
      const doc = (await view.locator('.ib-docarea').boundingBox())!;
      if (folded) {
        // The file takes the whole pane; the panel opens over it from the header's button, and closes.
        expect(doc.width).toBeGreaterThan(pane.width - 4);
        await expect(view.locator('.ib-apanel')).toBeHidden();
        const button = view.locator('[data-annotations-sheet]');
        await expect(button).toHaveAttribute('aria-label', /^Comments, \d+$/);
        await button.click();
        await expect(view.locator('.ib-apanel')).toBeVisible();
        await expect(view.locator('.ib-apanel')).toHaveAttribute('id', (await button.getAttribute('aria-controls'))!);
        expect((await view.locator('.ib-apanel').boundingBox())!.width).toBeLessThanOrEqual(301);
        await shot(page, `fold-${width}-sheet`);
        // Its close, and Escape from inside it, close it and give focus back to the button.
        await view.getByRole('button', { name: 'Close the comments' }).click();
        await expect(view.locator('.ib-apanel')).toBeHidden();
        await expect(button).toBeFocused();
        await button.click();
        await view.getByRole('button', { name: 'Close the comments' }).focus();
        await page.keyboard.press('Escape');
        await expect(view.locator('.ib-apanel')).toBeHidden();
        await expect(button).toBeFocused();
        // The file stays open: Escape went to the sheet only.
        await expect(view).toBeVisible();
      } else {
        await expect(view.locator('.ib-apanel')).toBeHidden();
        await view.locator('[data-annotations-sheet]').click();
        await expect(view.locator('.ib-apanel')).toBeVisible();
        expect((await view.locator('.ib-docarea').boundingBox())!.width).toBeCloseTo(pane.width - 300, 0);
        await view.locator('[data-annotations-sheet]').click();
      }
      expect(doc.width, 'the file keeps a readable column').toBeGreaterThanOrEqual(480);
      await shot(page, `fold-${width}-yaml`);

      // A markdown file: the viewer's Global comment never sits on the toolstrip (row 46).
      await openFile(page, world.seed.threads.files, world.seed.files.changed);
      await page.waitForSelector('section.ib-view .ib-toolstrip');
      const strip = (await page.locator('section.ib-view .ib-toolstrip').boundingBox())!;
      const actions = (await page.locator('section.ib-view [data-sticky-actions]').first().boundingBox())!;
      const overlaps = strip.x < actions.x + actions.width && actions.x < strip.x + strip.width && strip.y < actions.y + actions.height && actions.y < strip.y + strip.height;
      expect(overlaps, 'Global comment clears the toolstrip').toBe(false);

      // A PDF: no panel beside it, and the card's words keep a readable width (row 47).
      await openFile(page, world.seed.threads.kinds, world.seed.kinds.pdf);
      await page.waitForSelector('section.ib-view [data-download-card]');
      await expect(page.locator('section.ib-view .ib-apanel')).toBeHidden();
      expect((await page.locator('section.ib-view [data-download-card] .ib-att-text').boundingBox())!.width).toBeGreaterThan(200);
      await shot(page, `fold-${width}-pdf`);

      // Full screen: the PDF fills the window under its toolbar, which stays whole inside it (row 50); a file
      // that takes no comments has no count in it.
      await page.locator('section.ib-view').getByRole('button', { name: 'Full screen' }).click();
      await page.waitForTimeout(300);
      expect(await shapes(page)).toEqual([]);
      await expect(page.locator('section.ib-view [data-full-view-comments]')).toHaveCount(0);
      const toolbar = (await page.locator('section.ib-view [data-full-view-bar]').boundingBox())!;
      expect(toolbar.x).toBeGreaterThanOrEqual(0);
      expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(width + 1);
      await shot(page, `fold-${width}-full`);
    } finally {
      await context.close();
    }
  });
}

test('a guided review at 1024 and 900 keeps its diffs readable, with its comments a button away (row 48)', async ({ browser }) => {
  // The full-window review (every guide opens it): its comments fold into the header's button below 1,500 px.
  for (const width of [900, 1024, 1440, 1600]) {
    // The guide rides the thread's first message, whose id is the thread's.
    const { context, page } = await open(browser, { name: String(width), width, height: 800 }, `thread=${world.seed.threads.guide}&guide=${world.seed.threads.guide}`);
    try {
      await expect(page.locator('section.ib-viewer .ib-gbody')).toContainText('Guard the refresh entry point', { timeout: 20_000 });
      await page.waitForTimeout(500);
      const viewer = page.locator('section.ib-viewer');
      if (width < 1500) {
        await expect(viewer).toHaveClass(/\bib-fold\b/);
        expect((await viewer.locator('.ib-gbody').boundingBox())!.width).toBeGreaterThan(width - 40);
        const button = viewer.locator('[data-guide-comments-sheet]');
        await button.click();
        await expect(viewer.locator('.ib-gpanel')).toBeVisible();
        await expect(viewer.locator('.ib-gpanel')).toHaveAttribute('id', (await button.getAttribute('aria-controls'))!);
        await shot(page, `guide-${width}-sheet`);
        await viewer.getByRole('button', { name: 'Close the comments' }).click();
        await expect(viewer.locator('.ib-gpanel')).toBeHidden();
        await expect(button).toBeFocused();
        // Escape closes the sheet first; the guide stays open.
        await button.click();
        await viewer.getByRole('button', { name: 'Close the comments' }).focus();
        await page.keyboard.press('Escape');
        await expect(viewer.locator('.ib-gpanel')).toBeHidden();
        await expect(button).toBeFocused();
        await expect(viewer).toBeVisible();
      } else {
        // Wide: the panel docks beside the diff, and the same Comments button opens and closes it. It starts open only
        // when the review already has comments; closed, nothing of it shows and the diff takes the width.
        await expect(viewer).not.toHaveClass(/\bib-fold\b/);
        const button = viewer.locator('[data-guide-comments-sheet]');
        const panel = viewer.locator('.ib-gpanel');
        const count = Number(await panel.getAttribute('data-guide-comments'));
        await expect(button).toHaveAttribute('aria-expanded', count > 0 ? 'true' : 'false');
        if (count === 0) {
          await expect(panel).toBeHidden();
          expect((await viewer.locator('.ib-gbody').boundingBox())!.width).toBeGreaterThan(width - 40);
          await button.click();
        }
        await expect(panel).toBeVisible();
        await shot(page, `guide-${width}-docked`);
        await viewer.getByRole('button', { name: 'Close the comments' }).click();
        await expect(panel).toBeHidden();
        await expect(button).toBeFocused();
        await expect(button).toHaveAttribute('aria-expanded', 'false');
      }
      await shot(page, `guide-${width}`);
    } finally {
      await context.close();
    }
  }
});

test('a panorama shows whole, a 1×1 image stays one pixel, a minified file wraps (rows 51, 52, 59)', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[0]!, `thread=${world.seed.threads.kinds}`);
  try {
    await page.waitForSelector('section.ib-pane [data-image-gallery]');
    await page.waitForTimeout(800);
    const frame = page.locator(`section.ib-pane [data-gallery-image] .ib-gal-frame.ib-wide`).first();
    // Whole, across the message: no crop, no fade, its own proportions (or the least a press needs).
    const pano = await frame.evaluate((el) => {
      const img = el.querySelector('img')!;
      const box = el.getBoundingClientRect();
      return { fit: getComputedStyle(img).objectFit, fade: getComputedStyle(el, '::after').content, width: box.width, height: box.height, ratio: img.naturalWidth / img.naturalHeight, room: el.closest('[data-image-gallery]')!.clientWidth };
    });
    expect(pano.fit).toBe('scale-down');
    expect(pano.fade).toBe('none');
    expect(pano.width).toBeGreaterThan(pano.room - 2);
    expect(Math.abs(pano.height - Math.max(32, pano.width / pano.ratio))).toBeLessThan(2);
    const dot = await page.locator(`section.ib-pane [data-gallery-image][data-attachment-name="${world.seed.kinds.dot}"] img`).first().evaluate((img: HTMLImageElement) => {
      const r = img.getBoundingClientRect();
      // object-fit: scale-down draws the image at its own size inside the box.
      return { fit: getComputedStyle(img).objectFit, natural: img.naturalWidth, box: r.width };
    });
    expect(dot.fit).toBe('scale-down');
    expect(dot.natural).toBe(1);
    await shot(page, 'images-1440');
    // The panorama in the viewer: its own height, scrolling sideways.
    await page.locator(`section.ib-pane [data-gallery-image][data-attachment-name="${world.seed.kinds.pano}"]`).first().click();
    const large = page.locator('[data-image-lightbox] [data-lightbox-image]').first();
    await expect.poll(async () => { const r = await large.boundingBox(); return !!r && r.width > 1440 && r.height >= 120; }).toBe(true);
    await openInFileViewer(page);
    await page.waitForSelector('section.ib-view .ib-imgstage[data-wide="true"] img');
    await page.waitForTimeout(500);
    // The image is moved with a transform (ui's ImageZoomStage): wider than the stage means there is more to pan to.
    const stage = await page.locator('section.ib-view .ib-imgstage').evaluate((el) => {
      const r = el.querySelector('img')!.getBoundingClientRect();
      return { scrolls: r.width > el.clientWidth, height: r.height };
    });
    expect(stage.scrolls).toBe(true);
    expect(stage.height).toBeGreaterThanOrEqual(120);
    await shot(page, 'pano-viewer-1440');
    // The minified bundle: its one line wraps instead of running sideways.
    await openFile(page, world.seed.threads.kinds, world.seed.kinds.minified);
    await page.waitForSelector('section.ib-view [data-code-view] diffs-container');
    await page.waitForTimeout(1000);
    const wraps = await page.locator('section.ib-view [data-code-view] diffs-container').evaluate((host) => {
      const root = (host as HTMLElement).shadowRoot ?? host;
      return root.querySelector('[data-overflow]')?.getAttribute('data-overflow') ?? 'none';
    });
    expect(wraps).toBe('wrap');
    await shot(page, 'minified-1440');
  } finally {
    await context.close();
  }
});

test('a phone opens a PDF with no Comments button (row 61)', async ({ browser }) => {
  const { context, page } = await open(browser, WIDTHS[4]!, `thread=${world.seed.threads.kinds}`);
  try {
    await openFile(page, world.seed.threads.kinds, world.seed.kinds.pdf);
    await page.waitForSelector('section.ib-view [data-download-card]');
    // A phone's file is full screen: its toolbar has no comment count for a PDF.
    await expect(page.locator('section.ib-view [data-full-view-bar]')).toBeVisible();
    await expect(page.locator('section.ib-view [data-full-view-comments]')).toHaveCount(0);
    await shot(page, 'phone-pdf');
  } finally {
    await context.close();
  }
});
