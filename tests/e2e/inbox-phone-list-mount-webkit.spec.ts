/**
 * A phone's list grows as the person nears its end (packages/inbox/components/phoneRowMount.tsx), in WebKit at an
 * iPhone's size against the compiled binary, with 600 read threads in Quiet:
 *
 *  - unfolding Quiet draws its first rows, then more until its last drawn row is well past the view, not all 600;
 *  - scrolling down a screen at a time reaches the very last row, the right thread, and every one of the 600 is drawn
 *    by then; after each step the rows drawn reach past the view's foot (nothing but rows in view), Quiet holds rows
 *    only, and no row is ever taken away;
 *  - Quiet folded and opened again starts at its first rows; one move to the bottom of what is drawn (a drag of the
 *    scroll indicator) ends at the very last row, with nothing more from the person;
 *  - a thread opened near the bottom and closed with Back leaves the list where it was (scrollTop within 2 px), that
 *    thread's row in view and every row still drawn.
 *  - Settings and Usage keep the list position and mounted rows. Keyboard Back restores focus without jumping.
 *
 * The rules alone (first rows, each step, the open thread's row, Show's rows, Select all, a computer's list) are the
 * DOM test packages/inbox/phoneRowMount.test.tsx.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-phone-list-mount-webkit.spec.ts`.
 */

import { expect, test, devices, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { InboxAuthor } from '../../packages/core/inbox-types';
import { InboxStore } from '../../packages/shared/inbox/store';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealDataDir } from '../helpers/real-data-dir';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const { defaultBrowserType: _webkit, ...iphone } = devices['iPhone 15'];

const QUIET = 600;
const WAITING = 4;
/** packages/inbox/components/phoneRowMount.tsx `FIRST_ROWS`. */
const FIRST_ROWS = 60;
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';

/** The store, written before the Inbox starts. Returns Quiet's thread ids in the order the list draws them, newest first. */
function seedWorld(dataDir: string): string[] {
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-phone-list-mount-webkit.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
  const projects = ['harbor', 'fern-api', 'quill-docs', 'ledger'].map((name, i) => store.ensureProject({ name, root: `/src/${i}/${name}` }));
  const author = (n: string): Extract<InboxAuthor, { kind: 'agent' }> => ({ kind: 'agent', host: 'claude-code', session: `ses_mount_${n}`, name: null });
  // From the last place up, so the place a row is drawn in is its name.
  const order: string[] = new Array(QUIET);
  for (let place = QUIET - 1; place >= 0; place--) {
    const sent = store.sendMessage({ project_id: projects[place % 4]!.id, author: author(`q${place}`), subject: `Quiet ${String(place).padStart(3, '0')}: tide tables settled`, body: 'Done. Nothing to answer.', reply_to: null, thread: null });
    store.markSeen(sent.message.id);
    order[place] = sent.message.id;
  }
  for (let w = 0; w < WAITING; w++) {
    store.sendMessage({ project_id: projects[w % 4]!.id, author: author(`w${w}`), subject: `Waiting ${w}: pick a berth`, body: `Step ${w} is ready.\n\n${QUESTION}`, reply_to: null, thread: null });
  }
  return order;
}

let world: { url: string; order: string[] };
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-phone-list-mount-e2e-');
  const scratch = scratchEnv(root, { home: root });
  const order = seedWorld(scratch.PLANNOTATOR_DATA_DIR);
  const env: Record<string, string> = {
    ...scratch,
    PATH: process.env.PATH ?? '',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: root,
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(scratch.PLANNOTATOR_DATA_DIR);
  const url = started.stdout.trim().replace(/\/+$/, '');
  expect(url).not.toContain(':59812');
  world = { url, order };
  context = await browser.newContext({ ...iphone, reducedMotion: 'reduce' });
  page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('.ib-lbody [data-section-id="quiet"] button.ib-band')).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  try {
    await context?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const quietRows = () => page.locator('.ib-lbody [data-section-id="quiet"] > [data-thread-id]');
const body = () => page.locator('.ib-listcol .ib-lbody');

test('unfolded Quiet draws its first rows, then every row as the list is scrolled down to the last one', async () => {
  await page.locator('.ib-lbody [data-section-id="quiet"] button.ib-band').tap();
  await expect.poll(() => quietRows().count()).toBeGreaterThanOrEqual(FIRST_ROWS);
  // It grows ahead of the view by itself, then stops well short of all 600.
  await expect.poll(() => body().evaluate((el) => {
    const rows = el.querySelectorAll('[data-section-id="quiet"] > [data-thread-id]');
    return rows[rows.length - 1]!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom > 4 * el.clientHeight;
  })).toBe(true);
  await page.waitForTimeout(1000);
  expect(await quietRows().count()).toBeLessThan(QUIET);
  // A screen at a time to the very bottom, two frames apart, as a hand scrolls.
  const steps: { short: number; others: number; rows: number }[] = [];
  for (let i = 0; i < 400; i++) {
    const step = await body().evaluate(async (el) => {
      el.scrollTop += el.clientHeight * 0.9;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const quiet = el.querySelector('[data-section-id="quiet"]')!;
      const rows = quiet.querySelectorAll(':scope > [data-thread-id]');
      // How far the view's foot is past Quiet's last drawn row (0 when the rows reach past it), and Quiet's children
      // that are neither a row nor its band (a placeholder would be one).
      const short = Math.max(0, el.getBoundingClientRect().bottom - rows[rows.length - 1]!.getBoundingClientRect().bottom);
      const others = [...quiet.children].filter((kid) => !kid.matches('[data-thread-id]') && !kid.querySelector('button.ib-band') && !kid.matches('button.ib-band')).length;
      const end = el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
      return { short, others, rows: el.querySelectorAll('[data-thread-id]').length, end };
    });
    steps.push(step);
    if (step.end && step.rows === QUIET + WAITING) break;
  }
  expect(steps[steps.length - 1]!.rows).toBe(QUIET + WAITING);
  // Before the last row, every step's view ended in rows; Quiet held rows only; the rows drawn only ever grew.
  expect(steps.slice(0, -1).filter((s) => s.rows < QUIET + WAITING).map((s) => s.short)).toEqual(steps.slice(0, -1).filter((s) => s.rows < QUIET + WAITING).map(() => 0));
  expect(Math.max(...steps.map((s) => s.others))).toBe(0);
  expect(steps.every((s, i) => i === 0 || s.rows >= steps[i - 1]!.rows)).toBe(true);
  await expect(quietRows()).toHaveCount(QUIET);
  const last = quietRows().last();
  await expect(last).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
  await expect(last).toContainText(`Quiet ${QUIET - 1}`);
  await expect(last).toBeInViewport();
});

test('the scroll indicator dragged to the bottom in one move ends at the very last row', async () => {
  const band = page.locator('.ib-lbody [data-section-id="quiet"] button.ib-band');
  await body().evaluate((el) => {
    el.scrollTop = 0;
  });
  // Folded and opened again, Quiet starts at its first rows.
  await band.tap();
  await expect(quietRows()).toHaveCount(0);
  await band.tap();
  await expect.poll(() => quietRows().count()).toBeGreaterThanOrEqual(FIRST_ROWS);
  await page.waitForTimeout(1000);
  expect(await quietRows().count()).toBeLessThan(QUIET);
  // One move to the bottom of what is drawn, where a drag of the indicator lands; nothing more from the test.
  await body().evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(quietRows()).toHaveCount(QUIET);
  await expect.poll(() => body().evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(quietRows().last()).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
  await expect(quietRows().last()).toBeInViewport();
});

test('a thread opened near the bottom, then Back: the list is where it was, its row in view, every row still drawn', async () => {
  const id = await body().evaluate((el) => {
    const view = el.getBoundingClientRect();
    const shown = [...el.querySelectorAll<HTMLElement>('[data-thread-id]')].filter((r) => {
      const b = r.getBoundingClientRect();
      return b.top >= view.top && b.bottom <= view.bottom;
    });
    return shown[shown.length - 3]!.getAttribute('data-thread-id')!;
  });
  const before = await body().evaluate((el) => el.scrollTop);
  await page.locator(`.ib-lbody [data-thread-id="${id}"]`).tap();
  await expect(page.locator('section.ib-pane .ib-pback')).toBeVisible();
  await page.locator('section.ib-pane .ib-pback').tap();
  await expect(page).not.toHaveURL(/thread=/);
  const row = page.locator(`.ib-lbody [data-thread-id="${id}"]`);
  await expect(row).toBeInViewport();
  expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
  // Every row is still drawn (none was taken away under the thread), and the row can take focus (a phone's Back
  // leaves focus where it is, App.tsx, as before).
  await expect(quietRows()).toHaveCount(QUIET);
  await row.focus();
  await expect(row).toBeFocused();
});

test('Back from Settings and Usage restores the last screen of a long list', async () => {
  const before = await body().evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  for (const [hash, selector] of [['settings', '[data-settings-list]'], ['accounts', '[data-ov-refresh]']] as const) {
    await page.evaluate((hash) => { location.hash = hash; }, hash);
    await expect(page.locator(selector)).toBeVisible();
    await expect(body()).toBeHidden();
    await page.goBack();
    await expect(body()).toBeVisible();
    await expect(quietRows().last()).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
    await expect(quietRows().last()).toBeInViewport();
    expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
  }
});

test('keyboard Back from Settings restores the focused row without scrolling to the first one', async () => {
  const row = quietRows().nth(QUIET - 3);
  await row.focus();
  await page.keyboard.press('Shift');
  const top = await body().evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.evaluate(() => { location.hash = 'settings'; });
  await page.locator('[data-settings-list] [data-settings-link]').first().focus();
  await page.goBack();
  await expect(body()).toBeVisible();
  await expect(row).toBeFocused();
  expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(2);
});

test('Back without a chosen row gives focus to a visible row at the current scroll position', async () => {
  const top = await body().evaluate((el) => {
    el.scrollTop = 1650;
    return el.scrollTop;
  });
  await page.locator('[data-list-refresh]').focus();
  await page.keyboard.press('Shift');
  await page.evaluate(() => { location.hash = 'accounts'; });
  await expect(page.locator('[data-ov-refresh]')).toBeVisible();
  // A gap or overlay at the middle of the scroller must not send focus back to the first row.
  const cover = await page.addStyleTag({ content: '.ib-lbody::after { content: ""; position: fixed; inset: 35% 0; z-index: 100; }' });
  await page.goBack();
  await expect(body().locator('[data-thread-id]:focus')).toBeInViewport();
  await cover.evaluate((style) => style.remove());
  expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(2);
});

test('the phone sidebar returns from Settings and Usage to the same rows', async () => {
  const top = await body().evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(1000);
  for (const hash of ['settings', 'accounts']) {
    await page.evaluate((hash) => { location.hash = hash; }, hash);
    await expect(body()).toBeHidden();
    await page.locator('.ib-main [data-sidebar="trigger"]:visible').tap();
    await page.locator('[data-inbox-nav]:visible').tap();
    await expect(body()).toBeVisible();
    await expect(page.locator('[data-inbox-nav]:visible')).toHaveCount(0);
    expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(2);
  }
});

test('Settings’ Inbox button, Usage’s sidebar and keyboard returns preserve a deep desktop list', async ({ browser }) => {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    await desktop.goto(world.url);
    const list = desktop.locator('#ib-list .ib-lbody');
    const quiet = list.locator('[data-section-id="quiet"]');
    await expect(quiet.locator('button.ib-band')).toBeVisible();
    if (!(await quiet.locator('[data-thread-id]').count())) await quiet.locator('button.ib-band').click();
    const row = quiet.locator(`[data-thread-id="${world.order[400]}"]`);
    await desktop.evaluate(() => document.fonts.ready);
    const painted = () => desktop.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    for (const action of ['Settings button', 'Usage sidebar', 'Settings Escape', 'Usage G I']) {
      const settings = action.startsWith('Settings');
      await row.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); });
      await painted();
      await expect(row).toBeInViewport();
      const top = await list.evaluate((el) => el.scrollTop);
      // WebKit can change the heights of skipped rows above us. Measure where the reader sees the row.
      const position = await row.evaluate((el) => el.getBoundingClientRect().top);
      expect(top).toBeGreaterThan(10000);
      await desktop.evaluate((hash) => { location.hash = hash; }, settings ? 'settings' : 'accounts');
      await expect(list).toBeHidden();
      const control = desktop.locator(settings ? '[data-settings-back]' : '[data-inbox-nav]');
      await expect(control).toBeVisible();
      if (action.endsWith('Escape')) await control.press('Escape');
      else if (action.endsWith('G I')) {
        await desktop.locator('[data-accounts-page] h1').focus();
        await desktop.keyboard.press('g');
        await desktop.keyboard.press('i');
      } else await control.click();
      await expect(list).toBeVisible();
      await painted();
      if (action.endsWith('Escape') || action.endsWith('G I')) await expect(row).toBeFocused();
      await expect(row).toBeInViewport();
      expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - position), action).toBeLessThanOrEqual(2);
    }
  } finally {
    await desktop.close();
  }
});
