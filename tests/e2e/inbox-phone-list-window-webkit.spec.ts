/**
 * A phone's list draws the rows on screen and a little past them (packages/inbox/listWindow/listWindow.tsx), in WebKit
 * at an iPhone's size against the compiled binary, with 600 read threads under four that wait:
 *
 *  - scrolled down a screen at a time it shows rows at every step, never a blank, and ends at the very last one;
 *  - the scroll indicator dragged to the bottom in one move ends at the very last row;
 *  - a thread opened near the bottom and closed with Back leaves the list where it was, that thread's row in view;
 *  - Settings and Usage keep the list's position. Keyboard Back restores focus without jumping.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-phone-list-window-webkit.spec.ts`.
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
/** Far more than the view and a screen each side, far less than the list. */
const MOST_DRAWN = 100;
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';

/** The store, written before the Inbox starts. Returns the read threads' ids in the order the list draws them, newest first. */
function seedWorld(dataDir: string): string[] {
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-phone-list-window-webkit.spec.ts');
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
  const root = inboxScratch('plannotator-inbox-phone-list-window-e2e-');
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
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  try {
    await context?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const listRows = () => page.locator('.ib-lbody [data-section-id="list"] [data-thread-id]');
const body = () => page.locator('.ib-listcol .ib-lbody');

test('scrolled down a screen at a time, the list shows rows at every step and ends at the last one', async () => {
  const steps: { blank: boolean; rows: number }[] = [];
  for (let i = 0; i < 200; i++) {
    const step = await body().evaluate(async (el) => {
      el.scrollTop += el.clientHeight * 0.9;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const view = el.getBoundingClientRect();
      const blank = [...el.querySelectorAll('.ib-gap')].some((gap) => {
        const box = gap.getBoundingClientRect();
        return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) > 1;
      });
      return { blank, rows: el.querySelectorAll('[data-thread-id]').length, end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1 };
    });
    steps.push(step);
    if (step.end) break;
  }
  expect(steps.length).toBeGreaterThan(20);
  expect(steps.filter((s) => s.blank)).toEqual([]);
  expect(Math.max(...steps.map((s) => s.rows))).toBeLessThan(MOST_DRAWN);
  const last = listRows().last();
  await expect(last).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
  await expect(last).toContainText(`Quiet ${QUIET - 1}`);
  await expect(last).toBeInViewport();
  expect(await body().evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing scrolls sideways').toBe(0);
});

test('the scroll indicator dragged to the bottom in one move ends at the very last row', async () => {
  await page.reload();
  await expect(listRows().first()).toBeVisible();
  await body().evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(listRows().last()).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
  await expect(listRows().last()).toBeInViewport();
  await expect.poll(() => body().evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
});

test('a thread opened near the bottom, then Back: the list is where it was, its row in view', async () => {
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
  // The row can take focus (a phone's Back leaves focus where it is, App.tsx).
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
    await expect(listRows().last()).toHaveAttribute('data-thread-id', world.order[QUIET - 1]!);
    await expect(listRows().last()).toBeInViewport();
    expect(Math.abs((await body().evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
  }
});

test('keyboard Back from Settings restores the focused row without scrolling to the first one', async () => {
  const row = body().locator(`[data-thread-id="${world.order[QUIET - 3]}"]`);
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
    // Down to about the 400th row, once: each way back must leave it where it was.
    await expect(list.locator('[data-thread-id]').first()).toBeVisible();
    await list.evaluate((el) => { el.scrollTop = (el.scrollHeight * 2) / 3; });
    await desktop.waitForTimeout(300);
    const id = await list.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return document.elementFromPoint(box.left + 80, box.top + box.height / 2)!.closest('[data-row]')!.getAttribute('data-row')!;
    });
    const row = list.locator(`[data-thread-id="${id}"]`);
    await desktop.evaluate(() => document.fonts.ready);
    const painted = () => desktop.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    for (const action of ['Settings button', 'Usage sidebar', 'Settings Escape', 'Usage G I']) {
      const settings = action.startsWith('Settings');
      await row.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); });
      await painted();
      await expect(row).toBeInViewport();
      const top = await list.evaluate((el) => el.scrollTop);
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
