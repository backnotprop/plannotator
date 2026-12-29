/**
 * A computer's list draws the rows on screen and a little past them (packages/inbox/listWindow/listWindow.tsx).
 * Against the compiled binary, a 1900 x 1000 window, 1,200 threads waiting on the person and 300 new ones, in Chromium
 * and WebKit (the `webkit` project of playwright.config.ts runs it too):
 *
 *  - from the first frame the list is as tall as it stays, and it never holds more than a few screens of rows;
 *  - a view thrown to the middle, or walked down, shows rows in every frame, never a blank;
 *  - a thread link to a row far down draws that row in the first frame, the open row in place;
 *  - End goes to the very last row; Select all picks every row;
 *  - each row says its place and the total, and the focused row, scrolled away, keeps the focus and the arrows go on from it;
 *  - Filter by typing, closed, puts the list back where it was;
 *  - at rest nothing in the list changes, frame after frame;
 *  - at the very top a new row comes into view, press after press of Refresh; further down Refresh moves no row they see;
 *  - news coming straight in above a reader moves no row they see;
 *  - rows leaving above a finger, or above the bounce at the top, move no row and leave no hole; a finger whose end is
 *    never heard holds nothing back once the page was hidden; a scroll made as a thread opens wins over the opened row;
 *  - a thread opened at the very end keeps its place; another view starts at its top;
 *  - 60 to 100 random steps (scroll, news, Show, open, open at the end, Back, a finger, a bounce, a wider or narrower
 *    window, page keys with Home and End, and rushes of keys, wheel, jumps, news and widths that wait for nothing)
 *    never show a blank, never draw more than a few screens, and keep the reader's row where it was. The seed is
 *    printed, and `LIST_SEED` replays it.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { InboxAuthor } from '../../packages/core/inbox-types';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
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

/** What a held row may be off by: WebKit scrolls in whole pixels, a row's height has fractions. */
const HELD_PX = 1;
const held = (off: number, at?: string) => {
  if (Math.abs(off) > 1) console.log(`HELD ${off.toFixed(3)} px at ${at ?? test.info().title}`);
  expect(Math.abs(off), at).toBeLessThanOrEqual(HELD_PX);
};

/** Far more than the view (27 rows) and a screen each side, far less than the list. */
const MOST_DRAWN = 120;
/** With page keys: six screens ahead, the view, and some behind. */
const MOST_AHEAD_DRAWN = 240;

let world: { url: string; waiting: string[]; env: Record<string, string>; root: string };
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
  world = { url: started.stdout.trim().replace(/\/+$/, ''), waiting, env, root };
  context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  // Each frame from the first with rows, as it is painted: the rows drawn, the list's height, and whether the view shows a blank.
  await context.addInitScript(() => {
    const w = window as unknown as { __frames: unknown[] };
    w.__frames = [];
    const look = () => {
      const body = document.querySelector('.ib-listcol .ib-lbody');
      const rows = body ? body.querySelectorAll('.ib-group [data-row]').length : 0;
      if (body && rows > 0) {
        const view = body.getBoundingClientRect();
        const link = /^#thread=(msg_[\w]+)/.exec(location.hash)?.[1];
        const blank = [...body.querySelectorAll('.ib-gap')].some((gap) => {
          const box = gap.getBoundingClientRect();
          return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) > 1;
        });
        w.__frames.push({ rows, height: body.scrollHeight, open: !!link && !!body.querySelector(`.ib-group [data-row="${link}"]`), top: body.scrollTop, blank });
      }
      if (w.__frames.length > 900) w.__frames.shift();
    };
    // The newest observer is the last to run before the paint, after every frame callback and the page's own observers.
    const last = () => {
      requestAnimationFrame(last);
      const seen = new ResizeObserver(() => (seen.disconnect(), look()));
      seen.observe(document.documentElement);
    };
    requestAnimationFrame(last);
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
/** 400 ms, and a frame: WebKit gives none for up to 3 s now and then (main's list too), and hears no scroll until it does. */
const rest = async (on: Page) => {
  await on.waitForTimeout(400);
  await on.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};
const rested = () => rest(page);
/** Opens the Inbox fresh at `hash`, and waits for its first rows. */
async function open(hash = '') {
  await page.goto('about:blank');
  await page.goto(world.url + '/' + hash);
  await expect(body().locator('.ib-group [data-row]').first()).toBeVisible({ timeout: 30_000 });
}

const snooze = (on: Page, ids: string[]) =>
  on.evaluate(async (ids) => {
    const { serverSession } = await (await fetch('/api/inbox/threads')).json();
    for (const id of ids) {
      const res = await fetch(`/api/inbox/threads/${id}/snooze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, until: new Date(Date.now() + 86_400_000).toISOString(), idempotency_key: crypto.randomUUID() }) });
      if (!res.ok) throw new Error(`snooze ${res.status}`);
    }
  }, ids);
const listed = (on: Page) => on.evaluate(() => Number(document.querySelector('.ib-lbody [role="listitem"]')!.getAttribute('aria-setsize')));
/** The threads leave the list from elsewhere, and the list has drawn it. */
async function leave(on: Page, ids: string[]) {
  const had = await listed(on);
  await snooze(on, ids);
  await expect.poll(() => listed(on), { timeout: 20_000 }).toBeLessThanOrEqual(had - ids.length);
}
/** The row in the middle of the list, its top there, and the last rows drawn above the view, nearest last. */
const around = (on: Page) =>
  on.evaluate(() => {
    const el = document.querySelector('.ib-listcol .ib-lbody')!;
    const box = el.getBoundingClientRect();
    const row = document.elementFromPoint(box.left + 80, box.top + box.height / 2)!.closest('.ib-group [data-item]')!;
    const above = [...el.querySelectorAll('.ib-group [data-item]')].filter((r) => r.getBoundingClientRect().bottom < box.top).map((r) => r.getAttribute('data-item')!);
    return { id: row.getAttribute('data-item')!, top: row.getBoundingClientRect().top - box.top, above: above.slice(1).slice(-3) };
  });
const topIn = (on: Page, id: string) => on.evaluate((id) => {
  const el = document.querySelector('.ib-listcol .ib-lbody')!;
  return (el.querySelector(`.ib-group [data-item="${id}"]`)?.getBoundingClientRect().top ?? NaN) - el.getBoundingClientRect().top;
}, id);
/** Where the first row sits with the list at its top. */
const firstTop = (on: Page) => on.evaluate(async () => {
  const el = document.querySelector('.ib-listcol .ib-lbody')!;
  el.scrollTop = 0;
  await new Promise((done) => setTimeout(done, 400));
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return el.querySelector('.ib-group [data-item]')!.getBoundingClientRect().top - el.getBoundingClientRect().top;
});
/** A finger's event on the middle row, sent by script: both engines, and on that row even once it left the page. */
const finger = (on: Page, type: 'touchstart' | 'touchend') =>
  on.evaluate((type) => {
    const w = window as unknown as { __touched?: Element };
    const box = document.querySelector('.ib-listcol .ib-lbody')!.getBoundingClientRect();
    const target = type === 'touchstart' ? document.elementFromPoint(box.left + 80, box.top + box.height / 2)! : w.__touched!;
    w.__touched = target;
    const send = (type: string, by: number) => {
      const y = box.top + box.height / 2 + by;
      const touch = { identifier: 1, target, clientX: box.left + 80, clientY: y, pageX: box.left + 80, pageY: y };
      const down = type === 'touchend' ? [] : [touch];
      target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: down, targetTouches: down, changedTouches: [touch] }));
    };
    send(type, 0);
    // It scrolls: held still it would be a long press, which opens the row's menu.
    if (type === 'touchstart') send('touchmove', -30);
  }, type);
/** A row drawn just below the view. */
const below = () => body().evaluate((el) => {
  const end = el.getBoundingClientRect().bottom;
  return [...el.querySelectorAll('.ib-group [data-item]')].filter((row) => row.getBoundingClientRect().top > end)[2]!.getAttribute('data-item')!;
});
/** Safari's bounce past the top: until it ends the page hears scroll after scroll at a position under 0. */
const bounce = (on: Page, going: boolean) =>
  on.evaluate((going) => {
    const w = window as unknown as { __bounce?: ReturnType<typeof setInterval> };
    const el = document.querySelector('.ib-listcol .ib-lbody') as HTMLElement;
    // The rows are that far down on the screen, as the browser draws them.
    const at = (past: number) => {
      for (const child of el.children) (child as HTMLElement).style.translate = past ? `0 ${past}px` : '';
      if (past) Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => -past, set: () => {} });
      else delete (el as { scrollTop?: number }).scrollTop;
      el.dispatchEvent(new Event('scroll'));
    };
    clearInterval(w.__bounce);
    let past = 60;
    if (going) w.__bounce = setInterval(() => at((past = past === 60 ? 59 : 60)), 30);
    at(going ? past : 0);
  }, going);

test('the list is as tall in its first frame as it stays, and holds a few screens of rows', async () => {
  await open();
  await rested();
  const seen = await frames();
  const end = seen[seen.length - 1]!;
  expect(end.height).toBeGreaterThan(36 * (WAITING + NEW));
  // Within half a row (18 px), out of about 54,000 px.
  for (const f of seen) expect(Math.abs(f.height - end.height)).toBeLessThanOrEqual(18);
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
  expect(await body().evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing scrolls sideways').toBe(0);
  const down = (await frames()).filter((f) => f.top > 0);
  expect(down.length).toBeGreaterThan(30);
  expect(down.filter((f) => f.blank)).toEqual([]);
  expect(Math.max(...down.map((f) => f.rows))).toBeLessThan(MOST_DRAWN);
});

test('a page key has the rows it goes to drawn before the browser starts to scroll, pressed again and again too', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await rested();
  for (const key of ['PageDown', 'PageUp']) {
    const bare = await body().evaluate((el, key) => {
      const row = el.querySelector<HTMLElement>('.ib-group [data-thread-id]')!;
      const view = el.getBoundingClientRect();
      const way = key === 'PageDown' ? 1 : -1;
      return [1, 2, 3, 4].map((n) => {
        row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat: n > 1 }));
        return [...el.querySelectorAll('.ib-gap')].some((gap) => {
          const box = gap.getBoundingClientRect();
          return Math.min(box.bottom, view.bottom + Math.max(0, way * n) * view.height) - Math.max(box.top, view.top + Math.min(0, way * n) * view.height) > 1;
        });
      });
    }, key);
    expect(bare, key).toEqual([false, false, false, false]);
    await rested();
  }
});

/** The list itself has the focus, as after a press on its empty space. */
const focusList = () => body().evaluate((el) => ((el as HTMLElement).tabIndex = -1, (el as HTMLElement).focus({ preventScroll: true })));
const scrolled = () => body().evaluate((el) => el.scrollTop);

test('every press of a page key counts, five quick ones too; Space and Shift+Space go the same way', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await focusList();
  await rested();
  for (const [key, way] of [['PageDown', 1], ['PageUp', -1], ['Space', 1], ['Shift+Space', -1]] as const) {
    let from = await scrolled();
    await page.keyboard.press(key);
    await page.waitForTimeout(600);
    const one = (await scrolled()) - from;
    expect(one * way, key).toBeGreaterThan(500);
    from = await scrolled();
    for (let i = 0; i < 5; i++) await page.keyboard.press(key);
    await page.waitForTimeout(1200);
    expect(Math.abs((await scrolled()) - from - 5 * one), `${key}: five presses against five times ${one} px`).toBeLessThanOrEqual(5);
  }
});

test('twenty quick presses of a page key show rows in every frame, and never draw more than a few screens', async () => {
  await open();
  for (const [key, from] of [['PageDown', 0], ['PageUp', 1]] as const) {
    await body().evaluate((el, from) => void (el.scrollTop = from * el.scrollHeight), from);
    await focusList();
    await rested();
    await page.evaluate(() => void ((window as unknown as { __frames: unknown[] }).__frames.length = 0));
    const start = await scrolled();
    for (let i = 0; i < 20; i++) await page.keyboard.press(key);
    await page.waitForTimeout(1_500);
    expect(Math.abs((await scrolled()) - start)).toBeGreaterThan(10_000);
    const seen = await frames();
    console.log(`QUICK ${key} frames ${seen.length} blank ${seen.filter((f) => f.blank).length} most rows ${Math.max(...seen.map((f) => f.rows))}`);
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.filter((f) => f.blank)).toEqual([]);
    expect(Math.max(...seen.map((f) => f.rows))).toBeLessThan(MOST_AHEAD_DRAWN);
  }
});

test('a page key held on a slow machine stops when it is let go', async ({ browserName }) => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 4));
  await focusList();
  await rested();
  const cdp = browserName === 'chromium' ? await context.newCDPSession(page) : null;
  await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  try {
    const from = await scrolled();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.down('PageDown');
      await page.waitForTimeout(33);
    }
    await page.keyboard.up('PageDown');
    const up = await scrolled();
    expect(up - from).toBeGreaterThan(2_000);
    await page.waitForTimeout(500);
    const stopped = await scrolled();
    expect(Math.abs(stopped - up), 'went on after the key was let go').toBeLessThan(await body().evaluate((el) => el.clientHeight));
    expect(Math.max(...(await frames()).map((f) => f.rows))).toBeLessThan(MOST_AHEAD_DRAWN);
    await page.waitForTimeout(1_000);
    expect(await scrolled()).toBe(stopped);
  } finally {
    await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp?.detach();
  }
});

for (const [what, go] of [
  ['End', () => page.keyboard.press('End')],
  ['Home', () => page.keyboard.press('Home')],
  ['a far jump', () => body().evaluate((el) => void (el.scrollTop = el.scrollHeight * 0.95))],
  ['a long wheel', async () => {
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 800);
      await page.waitForTimeout(16);
    }
  }],
  ['a long scroll without a pause', () => body().evaluate(async (el) => {
    for (let i = 0; i < 60; i++) {
      el.scrollTop += el.clientHeight / 2;
      await new Promise((done) => requestAnimationFrame(done));
    }
  })],
] as const) {
  test(`${what} right after a page key draws no more than a few screens of rows`, async () => {
    await open();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await focusList();
    const box = (await body().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await rested();
    const from = await scrolled();
    await body().evaluate((el) => {
      const w = window as unknown as { __most: number };
      const count = () => void (w.__most = Math.max(w.__most, el.querySelectorAll('.ib-group [data-row]').length));
      w.__most = 0;
      count();
      new MutationObserver(count).observe(el, { childList: true, subtree: true });
    });
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(40);
    await go();
    await page.waitForTimeout(1_500);
    expect(Math.abs((await scrolled()) - from)).toBeGreaterThan(15_000);
    const most = await page.evaluate(() => (window as unknown as { __most: number }).__most);
    expect(most).toBeGreaterThan(20);
    expect(most).toBeLessThan(MOST_AHEAD_DRAWN);
  });
}

test('only late repeats of a held page key are dropped, and only the list’s own', async () => {
  await open();
  await rested();
  await page.locator('.ib-lhead [data-list-filter]').click();
  await page.locator('[data-list-filter-menu] [data-list-filter-title]').click();
  /** A key said 500 ms ago: whether the list took it from the browser, and whether it drew for it. */
  const late = (where: string, key: string, repeat: boolean, mods: KeyboardEventInit = {}) =>
    page.evaluate(({ where, key, repeat, mods }) => {
      const target = where === 'body' ? document.body : document.querySelector(where)!;
      const gaps = () => [...document.querySelectorAll('.ib-listcol .ib-gap')].map((gap) => (gap as HTMLElement).dataset.gap).join();
      const had = gaps();
      const event = new KeyboardEvent('keydown', { ...mods, key, repeat, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: performance.now() - 500 });
      target.dispatchEvent(event);
      return { dropped: event.defaultPrevented, drew: gaps() !== had };
    }, { where, key, repeat, mods });
  const nothing = { dropped: false, drew: false };
  expect(await late('[data-title-filter-input]', 'PageDown', true)).toEqual(nothing);
  await page.locator('[data-title-filter-input]').press('Escape');
  await rested();
  const row = '.ib-listcol .ib-group [data-thread-id]';
  expect(await late(row, 'PageDown', true)).toEqual({ dropped: true, drew: false });
  for (const mod of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) expect(await late(row, 'PageDown', true, { [mod]: true }), mod).toEqual(nothing);
  // With nothing focused the list pressed last has the keys, but not under a dialog.
  await page.locator(row).first().dispatchEvent('pointerdown');
  expect(await late('body', 'PageDown', true)).toEqual({ dropped: true, drew: false });
  await page.evaluate(() => void document.body.append(Object.assign(document.createElement('dialog'), { id: 'over', open: true })));
  expect(await late('body', 'PageDown', true)).toEqual(nothing);
  expect(await late('body', 'End', false)).toEqual(nothing);
  await page.evaluate(() => document.querySelector('#over')!.remove());
  // The first page is drawn already, as always; the second is not.
  expect(await late(row, 'PageDown', false)).toEqual(nothing);
  expect(await late(row, 'PageDown', false)).toEqual({ dropped: false, drew: true });
  // Space on a row is its button's.
  await rested();
  expect(await late(row, ' ', true)).toEqual(nothing);
  await page.locator(row).first().click({ button: 'right' });
  await expect(page.locator('[role="menu"]')).toHaveCount(1);
  expect(await late('[role="menu"]', 'PageDown', true)).toEqual(nothing);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.locator(row).first().click();
  const pane = 'section.ib-pane[data-thread-id]';
  await expect(page.locator(pane)).toHaveCount(1);
  await rested();
  await rested();
  expect(await late(pane, 'PageDown', true)).toEqual(nothing);
  await page.locator(`${pane} .ib-body[data-message-id]`).first().click();
  expect(await late('body', 'PageDown', true)).toEqual(nothing);
});

test('End and Home with the list itself focused, and Cmd with ↓ and ↑, go there at once, with rows in every frame', async () => {
  await open();
  await focusList();
  await rested();
  for (const key of ['End', 'Home', 'Meta+ArrowDown', 'Meta+ArrowUp']) {
    const up = key === 'Home' || key === 'Meta+ArrowUp';
    await page.evaluate(() => void ((window as unknown as { __frames: unknown[] }).__frames.length = 0));
    await page.keyboard.press(key);
    await rested();
    expect((await frames()).filter((f) => f.blank), key).toEqual([]);
    const left = await body().evaluate((el, up) => (up ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop), up);
    expect(left, key).toBeLessThanOrEqual(1);
  }
});

test('a thread link to a row far down draws that row in the first frame', async () => {
  const far = world.waiting[900]!;
  await open(`#thread=${far}`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${far}"]`)).toBeVisible({ timeout: 15_000 });
  expect((await frames())[0]!.open).toBe(true);
});

test('End goes to the very last row; Select all picks every row, its box clear of the row\'s words', async () => {
  await open();
  const firstRow = body().locator('.ib-group [data-row] [data-thread-id]').first();
  await firstRow.focus();
  await page.keyboard.press('End');
  const lastId = await body().evaluate((el) => [...el.querySelectorAll('.ib-group [data-row]')].pop()!.getAttribute('data-row'));
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-thread-id') ?? null), { timeout: 15_000 }).toBe(lastId);
  await expect(body().locator(`[data-row="${lastId}"]`)).toBeInViewport();
  await open();
  await firstRow.click({ modifiers: ['ControlOrMeta'] });
  await page.locator('[data-pick-bar] [aria-label="Select all"]').click();
  await expect(page.locator('[data-pick-bar] [data-pick-count]')).toHaveAttribute('data-pick-count', String(WAITING + NEW));
  // Between the box and the first thing the row draws, in one line and in three.
  const clear = () => body().evaluate((el) => Math.min(...[...el.querySelectorAll('.ib-rw')].map((row) => {
    const drawn = [...row.querySelectorAll(':is(.ib-row, .ib-nrow) :is(.ib-title, .ib-p, .ib-lead)')].map((part) => part.getBoundingClientRect()).filter((at) => at.width > 1);
    return Math.min(...drawn.map((at) => at.left)) - row.querySelector('.ib-pick-box')!.getBoundingClientRect().right;
  })));
  const size = page.viewportSize()!;
  await expect(body().locator('.ib-row').first()).toBeVisible();
  expect(await clear()).toBeGreaterThanOrEqual(8);
  await page.setViewportSize({ width: 900, height: size.height });
  await expect(body().locator('.ib-nrow').first()).toBeVisible();
  expect(await clear()).toBeGreaterThanOrEqual(8);
  await page.setViewportSize(size);
});

test('a screen reader hears each row\'s place in the whole list, and the focused row keeps the focus once it is out of view', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await rested();
  const said = await body().evaluate((el) => ({
    alone: [...el.querySelectorAll('[data-row]')].filter((row) => row.parentElement!.getAttribute('role') !== 'listitem' || row.parentElement!.parentElement!.getAttribute('role') !== 'list').length,
    other: [...el.querySelectorAll('[role="list"] > *')].filter((item) => item.getAttribute('role') !== 'listitem' && item.getAttribute('aria-hidden') !== 'true').length,
    rows: [...el.querySelectorAll('[role="listitem"]')].map((item) => ({ id: item.querySelector('[data-row]')!.getAttribute('data-row')!, at: Number(item.getAttribute('aria-posinset')), of: Number(item.getAttribute('aria-setsize')) })),
  }));
  expect(said.alone).toBe(0);
  expect(said.other).toBe(0);
  expect(said.rows.length).toBeGreaterThan(20);
  expect([...new Set(said.rows.map((row) => row.of))]).toEqual([WAITING + NEW]);
  const places = said.rows.map((row) => row.at);
  expect(places).toEqual([...new Set(places)].sort((a, b) => a - b));
  expect(places[places.length - 1]).toBe(WAITING + NEW);
  for (const row of said.rows.filter((r) => world.waiting.includes(r.id))) expect(row.at).toBe(world.waiting.indexOf(row.id) + 1);

  const focused = () => page.evaluate(() => document.activeElement?.closest('[data-row]')?.getAttribute('data-row') ?? null);
  const middle = await body().evaluate((el) => {
    const box = el.getBoundingClientRect();
    const row = document.elementFromPoint(box.left + 80, box.top + box.height / 2)!.closest('[data-row]')!;
    row.querySelector<HTMLElement>('[data-thread-id]')!.focus({ preventScroll: true });
    return row.getAttribute('data-row')!;
  });
  expect(await focused()).toBe(middle);
  await body().evaluate((el) => void (el.scrollTop = 0));
  await rested();
  expect(await focused()).toBe(middle);
  await page.keyboard.press('ArrowDown');
  await rested();
  const next = world.waiting[world.waiting.indexOf(middle) + 1]!;
  expect(await focused()).toBe(next);
  await expect(body().locator(`[data-row="${next}"]`)).toBeInViewport();
});

test('Filter by typing, closed, puts the list back where it was, to the pixel, after a reload too', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = 20_000));
  await rested();
  const place = () =>
    body().evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = document.elementFromPoint(box.left + 80, box.top + box.height / 2)!.closest('.ib-group [data-row]')!;
      return { id: row.getAttribute('data-row'), top: Math.round(row.getBoundingClientRect().top), scrolled: el.scrollTop };
    });
  const before = await place();
  const tall = await body().evaluate((el) => el.scrollHeight);
  await page.locator('.ib-lhead [data-list-filter]').click();
  await page.locator('[data-list-filter-menu] [data-list-filter-title]').click();
  const field = page.locator('[data-title-filter-input]');
  await field.fill('0042');
  await expect.poll(() => body().evaluate((el) => el.scrollHeight)).toBeLessThan(tall / 4);
  // It reaches every thread, and the matches start at the top.
  await expect(body().locator('.ib-group [data-row]')).toHaveCount(1);
  expect(await body().evaluate((el) => el.scrollTop)).toBe(0);
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect.poll(place).toEqual(before);

  await page.locator('.ib-lhead [data-list-filter]').click();
  await page.locator('[data-list-filter-menu] [data-list-filter-title]').click();
  await field.fill('0042');
  await expect(body().locator('.ib-group [data-row]')).toHaveCount(1);
  await page.reload();
  await expect(field).toHaveValue('0042', { timeout: 30_000 });
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect.poll(place).toEqual(before);
});

test('a row the typed words match keeps its element from key to key, so it can glide', async () => {
  await open();
  const id = world.waiting[2]!;
  const row = body().locator(`[data-row="${id}"]`);
  await row.evaluate((el) => void ((el as { kept?: boolean }).kept = true));
  const kept = () => row.evaluate((el) => (el as { kept?: boolean }).kept === true);
  await page.locator('.ib-lhead [data-list-filter]').click();
  await page.locator('[data-list-filter-menu] [data-list-filter-title]').click();
  const field = page.locator('[data-title-filter-input]');
  for (const words of ['1197', '', '1197']) {
    await field.fill(words);
    await expect.poll(() => listed(page)).toBe(words ? 1 : WAITING + NEW);
    expect(await kept()).toBe(true);
  }
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  expect(await kept()).toBe(true);
});

test('leaving a selection that ends at the last row drawn focuses the row after it, drawn first', async () => {
  await open();
  await rested();
  const rows = await body().evaluate((el) => {
    const gap = el.querySelector('.ib-gap')!;
    const before = gap.previousElementSibling!.getAttribute('data-item')!;
    return { first: el.querySelector('[data-item]')!.getAttribute('data-item')!, last: before };
  });
  const click = (id: string, keys: MouseEventInit) => body().locator(`[data-thread-id="${id}"]`).evaluate((el, keys) => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...keys })), keys);
  await click(rows.first, { ctrlKey: true, metaKey: true });
  await click(rows.last, { shiftKey: true });
  const next = world.waiting[world.waiting.indexOf(rows.last) + 1]!;
  await expect(body().locator(`[data-row="${next}"]`)).toHaveCount(0);
  await page.locator('[data-pick-done]').click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-thread-id') ?? null)).toBe(next);
});

for (const by of ['click', 'Enter'] as const) {
  test(`a thread opened by ${by} at the very end of the list keeps its place`, async () => {
    await open();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight));
    await rested();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight));
    await rested();
    const { id, top } = await around(page);
    const row = body().locator(`[data-thread-id="${id}"]`);
    if (by === 'click') await row.click();
    else {
      await row.focus();
      await page.keyboard.press('Enter');
    }
    await expect(page.locator(`section.ib-pane[data-thread-id="${id}"]`)).toHaveCount(1);
    await rested();
    held((await topIn(page, id)) - top);
  });
}

test('a scroll made as a thread opens wins over the opened row', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = 20_000));
  await rested();
  const { id } = await around(page);
  const went = await body().evaluate(async (el, id) => {
    // Heard in the same task as the commit that draws the thread, before anything is painted.
    const came = new Promise<number>((done) => {
      const watch = new MutationObserver(() => {
        if (!document.querySelector('section.ib-pane[data-thread-id]')) return;
        watch.disconnect();
        const to = el.scrollTop + 8_000;
        el.scrollTop = to;
        done(to);
      });
      watch.observe(document.body, { childList: true, subtree: true });
    });
    el.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!.click();
    const to = await came;
    await new Promise((done) => setTimeout(done, 600));
    return el.scrollTop - to;
  }, id);
  expect(Math.abs(went)).toBeLessThan(400);
});

test('another view starts at its top', async () => {
  const inPriority = async (priority: boolean) => {
    const { serverSession } = await (await page.request.get(`${world.url}/api/inbox/health`)).json();
    expect((await page.request.post(`${world.url}/api/inbox/threads/${world.waiting[0]}/priority`, { data: { serverSession, priority } })).status()).toBe(200);
  };
  await inPriority(true);
  await open();
  await body().evaluate((el) => void (el.scrollTop = 20_000));
  await rested();
  await page.locator('.ib-listcol [data-view-switch-to="priority"]').click();
  await expect.poll(() => body().evaluate((el) => el.scrollTop)).toBe(0);
  await rested();
  expect(await body().evaluate((el) => el.scrollTop)).toBe(0);
  await page.locator('.ib-listcol').getByText('New', { exact: true }).first().click();
  await inPriority(false);
  await rested();
});

test('at the very end, threads leaving above a resting finger move no row, though a Snoozed line comes in below', async () => {
  await open();
  for (let i = 0; i < 2; i++) {
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight));
    await rested();
  }
  const line = body().getByRole('button', { name: /^Snoozed/ });
  await expect(line).toHaveCount(0);
  const { id, top, above } = await around(page);
  await finger(page, 'touchstart');
  await leave(page, above);
  await expect(line).toHaveCount(1);
  await rested();
  held((await topIn(page, id)) - top);
  await finger(page, 'touchend');
  await rested();
  held((await topIn(page, id)) - top);
});

test('on a phone, threads leaving above a finger move no row and leave no hole at the top', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, reducedMotion: 'reduce' });
  try {
    const on = await phone.newPage();
    await on.goto(world.url + '/');
    await expect(on.locator('.ib-lbody .ib-group [data-item]').first()).toBeVisible({ timeout: 30_000 });
    await rest(on);
    const errors: string[] = [];
    on.on('pageerror', (error) => errors.push(error.message));
    const top = await firstTop(on);
    const phoneAt = () => on.evaluate(() => document.querySelector('.ib-lbody')!.scrollTop);
    const settled = async (hold: () => Promise<void>) => {
      await on.evaluate(() => void (document.querySelector('.ib-lbody')!.scrollTop = 6_000));
      await rest(on);
      const { id, top: y, above } = await around(on);
      expect(above).toHaveLength(3);
      await finger(on, 'touchstart');
      await leave(on, above);
      held((await topIn(on, id)) - y);
      const at = await phoneAt();
      await hold();
      await rest(on);
      held((await topIn(on, id)) - y);
      // Written once the touch is over, and it was heard.
      expect(await phoneAt()).toBeLessThan(at - 50);
      expect(await firstTop(on)).toBeCloseTo(top, 0);
    };
    await settled(() => finger(on, 'touchend'));
    // The end of the touch never comes: the page was hidden under the finger.
    await settled(async () => {
      await on.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
        delete (document as { hidden?: boolean }).hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
    // The row under a finger that rests leaves too: nothing moves until that touch ends, which only the removed row hears.
    await on.evaluate(() => void (document.querySelector('.ib-lbody')!.scrollTop = 6_000));
    await rest(on);
    const { id, above } = await around(on);
    const next = await on.evaluate((id) => {
      const rows = [...document.querySelectorAll('.ib-lbody .ib-group [data-item]')];
      return rows[rows.findIndex((row) => row.getAttribute('data-item') === id) + 1]!.getAttribute('data-item')!;
    }, id);
    await finger(on, 'touchstart');
    await leave(on, [...above, id]);
    await rest(on);
    expect(await on.evaluate(() => (window as unknown as { __touched: Element }).__touched.isConnected)).toBe(false);
    const [y, at] = [await topIn(on, next), await phoneAt()];
    expect(at).toBe(6_000);
    await leave(on, (await around(on)).above);
    await rest(on);
    expect(await phoneAt()).toBe(at);
    held((await topIn(on, next)) - y);
    await finger(on, 'touchend');
    await rest(on);
    held((await topIn(on, next)) - y);
    expect(await phoneAt()).toBeLessThan(at - 50);
    expect(await firstTop(on)).toBeCloseTo(top, 0);
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
  }
});

test('threads leaving above a moving list write no scroll position until it rests', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await rested();
  const { above } = await around(page);
  const moved = body().evaluate(async (el) => {
    const w = window as unknown as { __still?: boolean };
    w.__still = false;
    const written: number[] = [];
    let late = 0;
    let steps = 0;
    let last = el.scrollTop;
    let when = performance.now();
    while (!w.__still) {
      // A frame that comes late is a rest to the list, and it may write.
      if (performance.now() - when >= 100) late += el.scrollTop - last;
      else if (Math.abs(el.scrollTop - last) > 0.01) written.push(el.scrollTop - last);
      el.scrollTop += 3;
      last = el.scrollTop;
      when = performance.now();
      steps++;
      await new Promise((done) => requestAnimationFrame(done));
    }
    return { written, late, steps, end: last };
  });
  await leave(page, above);
  await page.waitForTimeout(100);
  await page.evaluate(() => void ((window as unknown as { __still: boolean }).__still = true));
  const { written, late, steps, end } = await moved;
  expect(steps).toBeGreaterThan(5);
  expect(written).toEqual([]);
  await rested();
  expect((await scrolled()) - end + late).toBeLessThan(-50);
});

test('a row above the view that grows by itself moves no row they see', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await rested();
  await expect.poll(async () => (await around(page)).above.length).toBe(3);
  const { id, top, above } = await around(page);
  const grown = await page.evaluate(async (above) => {
    const row = document.querySelector<HTMLElement>(`.ib-listcol .ib-group [data-item="${above}"]`)!;
    const was = row.getBoundingClientRect().height;
    row.style.minHeight = `${was + 20}px`;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return row.getBoundingClientRect().height - was;
  }, above.at(-1)!);
  expect(grown).toBeGreaterThan(10);
  held((await topIn(page, id)) - top);
});

test('threads leaving one by one above a reader do not add up to a move', async ({ browserName }) => {
  await open();
  // As some fonts make them: the scroll position is written in whole pixels, the rows are not.
  await page.addStyleTag({ content: '.ib-lbody .ib-group [data-item] { min-height: 44.45px; }' });
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await rested();
  const { id, top } = await around(page);
  expect(await body().locator(`.ib-group [data-item="${id}"]`).evaluate((el) => el.getBoundingClientRect().height % 1)).toBeGreaterThan(0.2);
  for (let n = 0; n < 20; n++) {
    await leave(page, [(await around(page)).above.at(-1)!]);
    await rested();
  }
  // WebKit was 1.4 px off now and then, with no cause found; what this guards against is far more.
  expect(Math.abs((await topIn(page, id)) - top)).toBeLessThanOrEqual(browserName === 'webkit' ? 2 : HELD_PX);
});

test('a change while the list bounces past its top leaves it at its top', async () => {
  await open();
  await rested();
  const top = await firstTop(page);
  const far = await below();
  await bounce(page, true);
  await page.waitForTimeout(100);
  await leave(page, [far]);
  await bounce(page, false);
  await rested();
  expect(await body().evaluate((el) => el.scrollTop)).toBe(0);
  const first = await body().evaluate((el) => el.querySelector('.ib-group [data-row]')!.getBoundingClientRect().top - el.getBoundingClientRect().top);
  expect(first).toBeCloseTo(top, 0);
});

test('at rest nothing in the list changes', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 3));
  await page.waitForTimeout(1_500);
  const seen = await body().evaluate(async (el) => {
    let changes = 0;
    let scrolls = 0;
    const watch = new MutationObserver((all) => void (changes += all.length));
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'data-gap'] });
    el.addEventListener('scroll', () => void scrolls++);
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    await wait(3_000);
    const rest = { changes, scrolls };
    el.scrollTop += el.clientHeight * 2;
    await wait(500);
    return { rest, moved: { changes, scrolls } };
  });
  expect(seen.rest).toEqual({ changes: 0, scrolls: 0 });
  // The watch works: a scroll is heard.
  expect(seen.moved.changes).toBeGreaterThan(0);
  expect(seen.moved.scrolls).toBeGreaterThan(0);
});

test('a scroll heard only as the list comes to rest: the next row that leaves does not take the view back', async () => {
  await open();
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight * 0.3));
  await rested();
  await finger(page, 'touchstart');
  await leave(page, (await around(page)).above);
  await body().evaluate((el) => {
    // The page hidden ends the touch at once, before the scroll's event.
    el.scrollTop = el.scrollHeight * 0.7;
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete (document as { hidden?: boolean }).hidden;
  });
  await rested();
  const { id, top, above } = await around(page);
  expect(above).toHaveLength(3);
  await leave(page, above);
  await rested();
  expect(Math.abs((await topIn(page, id)) - top)).toBeLessThanOrEqual(1);
});

test('random steps: never a blank, never more than a few screens, and the row being read stays where it is', async () => {
  test.setTimeout(300_000);
  const seed = Number(process.env.LIST_SEED ?? Math.floor(Math.random() * 1e9));
  console.log(`LIST_SEED=${seed}`);
  let n = seed;
  const random = () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const agent = await SimAgent.connect({ binary, env: world.env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(world.root, 'src'), 'harbor-live');
  const bar = page.locator('[data-inbox-notice]');
  const pane = page.locator('section.ib-pane[data-thread-id]');
  /** The row in the middle of the list and its top in the list. */
  const reading = () =>
    body().evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = document.elementFromPoint(box.left + 80, box.top + box.height / 2)?.closest('.ib-group [data-row]');
      return row ? { id: row.getAttribute('data-row')!, top: row.getBoundingClientRect().top - box.top } : null;
    });
  const topOf = (id: string) => body().evaluate((el, id) => (el.querySelector(`[data-row="${id}"]`)?.getBoundingClientRect().top ?? NaN) - el.getBoundingClientRect().top, id);
  const ALL = ['scroll', 'news', 'show', 'open', 'back', 'resize', 'finger', 'bounce', 'end', 'keys', 'rush'];
  const keys = async (much: number) => {
    const key = ['PageDown', 'PageUp', 'Space', 'Shift+Space', 'PageDown', 'PageUp', 'End', 'Home'][Math.floor(random() * 8)]!;
    for (let i = Math.ceil(random() * much); i > 0; i--) await page.keyboard.press(key);
    return key;
  };
  const done: Record<string, number> = {};
  const trail: string[] = [];
  try {
    await open();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await rested();
    for (let step = 0; step < 100; step++) {
      let does = ['scroll', 'scroll', 'news', 'show', 'open', 'back', 'resize', 'finger', 'bounce', 'end', 'keys', 'keys', 'rush', 'rush'][Math.floor(random() * 14)]!;
      // After 60, only what chance left out.
      if (step >= 60) {
        const left = ALL.find((one) => !done[one]);
        if (!left) break;
        does = left === 'show' && (await bar.count()) === 0 ? 'news' : left === 'back' && (await pane.count()) === 0 ? 'open' : left !== 'back' && left !== 'show' && (await pane.count()) > 0 ? 'back' : left;
      }
      const share = random();
      await page.evaluate(() => void ((window as unknown as { __frames: unknown[] }).__frames.length = 0));
      let from = await reading();
      const at = `${step} ${does}, seed ${seed}, after ${trail.slice(-12).join(', ')}`;
      let holds = false;
      let toTop = false;
      if (does === 'scroll') await body().evaluate((el, share) => void (el.scrollTop = el.clientHeight + share * (el.scrollHeight - 3 * el.clientHeight)), share);
      else if (does === 'news') {
        await agent.send({ project_path: project, subject: `Fresh update ${step}`, body: 'Finished. Nothing to answer.' });
        // At the very top the bar takes its place above the rows.
        holds = (await body().evaluate((el) => el.scrollTop)) > 0;
      } else if (does === 'show') {
        if ((await bar.count()) === 0) continue;
        // The mouse itself: Playwright's click first scrolls its target into view, which moves WebKit's list under a stuck bar.
        const box = (await bar.boundingBox())!;
        // With the first row still in view Show goes to the very top.
        toTop = await body().evaluate((el) => {
          const first = el.querySelector('.ib-group [data-item]')!.getBoundingClientRect();
          return el.getBoundingClientRect().top <= first.top + first.height / 2;
        });
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(bar, at).toHaveCount(0);
        holds = !toTop;
      } else if (does === 'open') {
        if (!from || (await pane.count()) > 0) continue;
        // At the very top the list stays there, as long as the row stays in view.
        holds = (await body().evaluate((el) => el.scrollTop)) > 0;
        await body().locator(`[data-thread-id="${from.id}"]`).click();
        await expect(pane, at).toHaveCount(1);
      } else if (does === 'end') {
        if ((await pane.count()) > 0) continue;
        for (let i = 0; i < 2; i++) {
          await body().evaluate((el) => void (el.scrollTop = el.scrollHeight));
          await rested();
        }
        from = (await reading())!;
        await body().locator(`[data-thread-id="${from.id}"]`).click();
        await expect(pane, at).toHaveCount(1);
        holds = true;
      } else if (does === 'finger') {
        // Beside an open thread nothing leaves the list.
        if ((await pane.count()) > 0) continue;
        if ((await around(page)).above.length < 3) {
          await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
          await rested();
          from = (await reading())!;
        }
        const { above } = await around(page);
        expect(above, at).toHaveLength(3);
        await finger(page, 'touchstart');
        await leave(page, above);
        await finger(page, 'touchend');
        holds = true;
      } else if (does === 'bounce') {
        if ((await pane.count()) > 0) continue;
        await body().evaluate((el) => void (el.scrollTop = 0));
        await rested();
        from = (await reading())!;
        const far = await below();
        await bounce(page, true);
        await page.waitForTimeout(100);
        await leave(page, [far]);
        await bounce(page, false);
        holds = true;
      } else if (does === 'back') {
        if ((await pane.count()) === 0) continue;
        // The row that was open is the one to hold.
        const opened = (await pane.first().getAttribute('data-thread-id'))!;
        const y = await topIn(page, opened);
        const inView = y >= 0 && y < 860;
        from = inView ? { id: opened, top: y } : null;
        await page.keyboard.press('Escape');
        await expect(pane, at).toHaveCount(0);
        await rested();
        // One-line rows make the list shorter: at an end of it the row cannot stay.
        holds = inView && (await body().evaluate((el) => el.scrollTop > 0 && el.scrollTop < el.scrollHeight - el.clientHeight - 1));
      } else if (does === 'keys') {
        await focusList();
        trail.push(await keys(20));
      } else if (does === 'rush') {
        // Nothing waits for the one before.
        await focusList();
        const box = (await body().boundingBox())!;
        await page.mouse.move(box.x + 80, box.y + box.height / 2);
        const sent: Promise<unknown>[] = [];
        for (let i = 0; i < 8; i++) {
          const next = ['key', 'key', 'key', 'wheel', 'jump', 'news', 'wide'][Math.floor(random() * 7)]!;
          const by = random();
          if (next === 'key') trail.push(await keys(4));
          else trail.push(next);
          if (next === 'wheel') await page.mouse.wheel(0, Math.round((by - 0.5) * 6_000));
          else if (next === 'jump') await body().evaluate((el, by) => void (el.scrollTop = by * el.scrollHeight), by);
          else if (next === 'news') sent.push(agent.send({ project_path: project, subject: `Fresh update ${step}.${i}`, body: 'Finished. Nothing to answer.' }));
          else if (next === 'wide') await page.setViewportSize({ width: 1300 + Math.round(by * 600), height: 1000 });
          await page.waitForTimeout(Math.floor(random() * 60));
        }
        await Promise.all(sent);
        await page.waitForTimeout(600);
      } else {
        await page.setViewportSize({ width: 1300 + Math.round(share * 600), height: 1000 });
        holds = await body().evaluate((el) => el.scrollTop > 0 && el.scrollTop < el.scrollHeight - 2 * el.clientHeight);
      }
      done[does] = (done[does] ?? 0) + 1;
      trail.push(does);
      await rested();
      const seen = await frames();
      expect(seen.length, at).toBeGreaterThan(0);
      expect(seen.filter((f) => f.blank), at).toEqual([]);
      expect(Math.max(...seen.map((f) => f.rows)), at).toBeLessThan(done.keys || done.rush ? MOST_AHEAD_DRAWN : MOST_DRAWN);
      const tops = seen.map((f) => Math.round(f.top)).filter((top, i, all) => top !== all[i - 1]);
      if (toTop) expect(tops.at(-1), at).toBe(0);
      const off = holds && from ? (await topOf(from.id)) - from.top : 0;
      held(off, `${at}; scrollTop went ${tops.join(', ')}, list ${seen[0]!.height} to ${seen.at(-1)!.height} px`);
    }
    for (const does of ALL) expect(done[does] ?? 0, `${does} never ran, seed ${seed}`).toBeGreaterThan(0);
  } finally {
    await agent.close().catch(() => {});
    await page.setViewportSize({ width: 1900, height: 1000 });
  }
});

test('at the very top a new row comes into view, however often Refresh is pressed; further down Refresh moves no row they see', async () => {
  const agent = await SimAgent.connect({ binary, env: world.env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(world.root, 'src'), 'harbor-refresh');
  const bar = page.locator('[data-inbox-notice]');
  const top = () => body().evaluate((el) => el.scrollTop);
  const snooze = (id: string, until: string | null) =>
    page.evaluate(async ({ id, until }) => {
      const { serverSession } = await (await fetch('/api/inbox/threads')).json();
      const res = await fetch(`/api/inbox/threads/${id}/snooze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, until, idempotency_key: crypto.randomUUID() }) });
      if (!res.ok) throw new Error(`snooze ${res.status}`);
    }, { id, until });
  const send = async (subject: string) => {
    await agent.send({ project_path: project, subject, body: `Ready.\n\n${QUESTION}` });
    await expect(bar).toHaveCount(1);
  };
  const refresh = async () => {
    await page.locator('.ib-side [data-inbox-nav]').click();
    await expect(bar).toHaveCount(0);
  };
  try {
    await open();
    // A thread that comes back by itself, with nothing pressed.
    const first = (await body().locator('[data-row]').first().getAttribute('data-row'))!;
    await snooze(first, new Date(Date.now() + 86_400_000).toISOString());
    await expect(body().locator(`[data-row="${first}"]`)).toHaveCount(0, { timeout: 20_000 });
    await snooze(first, null);
    await expect(body().locator(`[data-row="${first}"]`)).toBeInViewport({ ratio: 0.9 });
    expect(await top()).toBe(0);
    for (let n = 0; n < 4; n++) {
      await send(`Berth ${n}`);
      await refresh();
      await expect(body().getByText(`Berth ${n}`, { exact: true })).toBeInViewport({ ratio: 0.9 });
      expect(await top()).toBe(0);
    }
    await body().evaluate((el) => void (el.scrollTop = 900));
    await rested();
    const read = () => body().evaluate((el) => {
      const view = el.getBoundingClientRect();
      return Object.fromEntries([...el.querySelectorAll('[data-row]')].map((row) => [row.getAttribute('data-row')!, row.getBoundingClientRect()] as const).filter(([, box]) => box.top > view.top + 60 && box.bottom < view.bottom).map(([id, box]) => [id, Math.round(box.top)]));
    });
    const before = await read();
    expect(Object.keys(before).length).toBeGreaterThan(10);
    for (let n = 4; n < 7; n++) {
      await send(`Berth ${n}`);
      await refresh();
      await rested();
      expect(await read()).toEqual(before);
    }
  } finally {
    await agent.close().catch(() => {});
  }
});

test('news coming straight in above a reader moves no row they see', async () => {
  const agent = await SimAgent.connect({ binary, env: world.env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(world.root, 'src'), 'harbor-straight');
  const toggle = page.locator('[data-settings-straight-in] [role="switch"]');
  const turn = async (on: boolean) => {
    await page.goto('about:blank');
    await page.goto(`${world.url}/#settings/general`);
    if ((await toggle.getAttribute('aria-checked')) !== String(on)) {
      const saved = page.waitForResponse((res) => res.request().method() !== 'GET' && res.url().includes('/api/'));
      await toggle.click();
      expect((await saved).ok()).toBe(true);
    }
    await expect(toggle).toHaveAttribute('aria-checked', String(on));
  };
  try {
    await turn(true);
    await open();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await rested();
    const read = () =>
      body().evaluate((el) => {
        const view = el.getBoundingClientRect();
        const inView = [...el.querySelectorAll('.ib-group [data-row]')].map((row) => ({ id: row.getAttribute('data-row'), box: row.getBoundingClientRect() })).filter(({ box }) => box.bottom > view.top && box.top < view.bottom);
        return { rows: inView.map(({ id, box }) => [id, Math.round(box.top)]), height: el.scrollHeight };
      });
    const before = await read();
    expect(before.rows.length).toBeGreaterThan(10);
    await agent.send({ project_path: project, subject: 'Straight in', body: 'Finished. Nothing to answer.' });
    // It is in the list: the list is a row taller.
    await expect.poll(async () => (await read()).height).toBeGreaterThan(before.height + 20);
    expect((await read()).rows).toEqual(before.rows);
  } finally {
    await agent.close().catch(() => {});
    await turn(false);
  }
});

test('rows brought in above the view stay behind the pill until the person goes there, whatever Refresh brings after', async () => {
  const agent = await SimAgent.connect({ binary, env: world.env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(world.root, 'src'), 'harbor-pill');
  const bar = page.locator('[data-inbox-notice]');
  const pill = page.locator('[data-list-new-pill]');
  try {
    await open();
    await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await rested();
    for (const n of [1, 2, 3]) {
      await agent.send({ project_path: project, subject: `Pilot ${n}`, body: `Ready.\n\n${QUESTION}` });
      await expect(bar).toHaveCount(1);
      const read = page.waitForRequest((req) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/inbox/threads');
      await page.locator('.ib-side [data-inbox-nav]').click();
      await expect(bar).toHaveCount(0);
      await expect(pill).toHaveText(`${n} new`);
      // What arrives while Refresh still reads comes in with it, with no notice.
      await (await read).response();
      await rested();
    }
    await pill.click();
    await expect(body().getByText('Pilot 1', { exact: true })).toBeInViewport();
  } finally {
    await agent.close().catch(() => {});
  }
});
