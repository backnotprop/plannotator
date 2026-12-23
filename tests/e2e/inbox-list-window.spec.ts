/**
 * A computer's list draws the rows on screen and a little past them (packages/inbox/listWindow/listWindow.tsx).
 * Against the compiled binary, a 1900 x 1000 window, 1,200 threads waiting on the person and 300 new ones, in Chromium
 * and WebKit (the `webkit` project of playwright.config.ts runs it too):
 *
 *  - from the first frame the list is as tall as it stays, and it never holds more than a few screens of rows;
 *  - a view thrown to the middle, or walked down, shows rows in every frame, never a blank;
 *  - a thread link to a row far down draws that row in the first frame, the open row in place;
 *  - End goes to the very last row; Select all picks every row.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type BrowserContext, type Page } from './inbox-test';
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

const WAITING = 1200;
const NEW = 300;
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';

/** The store, written before the Inbox starts: the waiting threads' ids, newest first (the list's order). */
function seedWorld(dataDir: string): string[] {
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-list-window.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
  const projects = ['harbor', 'fern-api', 'quill-docs', 'ledger'].map((name, i) => store.ensureProject({ name, root: `/src/${i}/${name}` }));
  const author = (n: string): Extract<InboxAuthor, { kind: 'agent' }> => ({ kind: 'agent', host: 'claude-code', session: `ses_fill_${n}`, name: null });
  for (let n = 0; n < NEW; n++) {
    store.sendMessage({ project_id: projects[n % 4]!.id, author: author(`n${n}`), subject: `New ${String(n).padStart(3, '0')}: tide tables settled`, body: 'Done. Nothing to answer.', reply_to: null, thread: null });
  }
  const waiting: string[] = [];
  for (let w = 0; w < WAITING; w++) {
    const sent = store.sendMessage({ project_id: projects[w % 4]!.id, author: author(`w${w}`), subject: `Waiting ${String(w).padStart(4, '0')}: pick a berth`, body: `Step ${w} is ready.\n\n${QUESTION}`, reply_to: null, thread: null });
    waiting.unshift(sent.message.id);
  }
  return waiting;
}

/** Far more than the view (22 rows) and a screen each side, far less than the list. */
const MOST_DRAWN = 120;

let world: { url: string; waiting: string[] };
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-list-window-e2e-');
  const scratch = scratchEnv(root, { home: root });
  const waiting = seedWorld(scratch.PLANNOTATOR_DATA_DIR);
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
  world = { url: started.stdout.trim().replace(/\/+$/, ''), waiting };
  context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  // Each frame from the first with rows: the rows drawn, the list's height, and whether the view shows a blank.
  await context.addInitScript(() => {
    const w = window as unknown as { __frames: unknown[] };
    w.__frames = [];
    const look = () => {
      const body = document.querySelector('.ib-listcol .ib-lbody');
      const rows = body ? body.querySelectorAll('.ib-group > [data-row]').length : 0;
      if (body && rows > 0) {
        const view = body.getBoundingClientRect();
        const link = /^#thread=(msg_[\w]+)/.exec(location.hash)?.[1];
        const blank = [...body.querySelectorAll('.ib-gap')].some((gap) => {
          const box = gap.getBoundingClientRect();
          return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) > 1;
        });
        w.__frames.push({ rows, height: body.scrollHeight, open: !!link && !!body.querySelector(`.ib-group > [data-row="${link}"]`), top: body.scrollTop, blank });
      }
      if (w.__frames.length < 900) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  page = await context.newPage();
});

test.afterAll(async () => {
  try {
    await context?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

type Frame = { rows: number; height: number; open: boolean; top: number; blank: boolean };
const frames = () => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
const body = () => page.locator('.ib-listcol .ib-lbody');
const rested = () => page.waitForTimeout(400);
/** Opens the Inbox fresh at `hash`, and waits for its first rows. */
async function open(hash = '') {
  await page.goto('about:blank');
  await page.goto(world.url + '/' + hash);
  await expect(body().locator('.ib-group > [data-row]').first()).toBeVisible({ timeout: 30_000 });
}

test('the list is as tall in its first frame as it stays, and holds a few screens of rows', async () => {
  await open();
  await rested();
  const seen = await frames();
  const end = seen[seen.length - 1]!;
  expect(end.height).toBeGreaterThan(40 * (WAITING + NEW));
  // Within half a row (25 px), out of about 66,000 px.
  for (const f of seen) expect(Math.abs(f.height - end.height)).toBeLessThanOrEqual(25);
  expect(Math.max(...seen.map((f) => f.rows))).toBeLessThan(MOST_DRAWN);
});

test('thrown to the middle, then walked down, the view shows rows in every frame', async () => {
  await open();
  const tops = await body().evaluate(async (el) => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const at: number[] = [];
    el.scrollTop = el.scrollHeight / 2;
    for (let i = 0; i < 60; i++) {
      await frame();
      at.push(el.scrollTop);
      el.scrollTop += el.clientHeight / 2;
    }
    return at;
  });
  expect(tops[tops.length - 1]! - tops[0]!).toBeGreaterThan(10_000);
  const down = (await frames()).filter((f) => f.top > 0);
  expect(down.length).toBeGreaterThan(30);
  expect(down.filter((f) => f.blank)).toEqual([]);
  expect(Math.max(...down.map((f) => f.rows))).toBeLessThan(MOST_DRAWN);
});

test('a thread link to a row far down draws that row in the first frame', async () => {
  const far = world.waiting[900]!;
  await open(`#thread=${far}`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${far}"]`)).toBeVisible({ timeout: 15_000 });
  expect((await frames())[0]!.open).toBe(true);
});

test('End goes to the very last row; Select all picks every row', async () => {
  await open();
  const firstRow = body().locator('.ib-group > [data-row] [data-thread-id]').first();
  await firstRow.focus();
  await page.keyboard.press('End');
  const lastId = await body().evaluate((el) => [...el.querySelectorAll('.ib-group > [data-row]')].pop()!.getAttribute('data-row'));
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-thread-id') ?? null), { timeout: 15_000 }).toBe(lastId);
  await expect(body().locator(`[data-row="${lastId}"]`)).toBeInViewport();
  await open();
  await firstRow.click({ modifiers: ['ControlOrMeta'] });
  await page.locator('[data-pick-bar] [aria-label="Select all"]').click();
  await expect(page.locator('[data-pick-bar] [data-pick-count]')).toHaveAttribute('data-pick-count', String(WAITING + NEW));
});
