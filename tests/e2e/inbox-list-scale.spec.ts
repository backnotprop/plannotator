/**
 * The Inbox list at 1,500 threads, at desktop size: only the rows on screen and a little past them are drawn. Opening a thread changes the
 * visible rows from wide to three lines. Proved against the compiled binary with one seeded store and one window shared by every test.
 *
 * The world: 1,200 threads waiting on a question above 300 unseen updates, written straight into a scratch data dir with the store (as
 * scripts/inbox-large-store.ts does), each named after the place its row is drawn in ("Row 0420: …"). 1,500 rows
 * drawn. The binary runs with every sandbox switch on and the debug log on, for the window's `pn:` timings.
 *
 * It fails when, on the 1,500 rows:
 *  - it draws more than a few screens of rows, or a scroll to a place far down does not show the rows of that place;
 *  - an element added beside the list or under it, as a thread's pane is, restyles its rows;
 *  - J and K on the list do not walk past the first screen to a row far down and back, or J and K with a thread
 *    open do not step the open thread there and back;
 *  - End does not focus the last row, or Home the first;
 *  - Shift and a click across about 600 rows does not pick exactly those threads;
 *  - opening a thread 1,000 rows down does not keep focus on its row, or going back does not hand focus back to it;
 *  - beside an open thread a row in view is still in the wide shape, or after Back one is still in the three-line one;
 *  - the row opened 1,000 rows down does not stay where it was in the list as the rows take three lines, or Back
 *    does not bring it back to that place (listWindow.tsx `settle`);
 *  - the "N new" pill does not count the new rows Show brought in above the view.
 *
 * End and J with a thread open are recorded separately. J may move focus without scrolling.
 *
 * It also records a timing baseline, never a pass or fail (CI machines differ): with the CPU slowed 4x over CDP,
 * opening a row (Enter on it, which is its click) to the thread drawn (`pn:thread-open`), Escape to the list drawn again (`pn:list-back`), the
 * longest task after each, the elements under the list's body narrow and wide, and the scroll facts above. The
 * numbers are the test's `list-scale-baseline` annotation, a JSON attachment, and a `list-scale baseline` log line.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-list-scale.spec.ts`.
 */

import { expect, test, type BrowserContext, type Locator, type Page } from './inbox-test';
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
const ROWS = WAITING + NEW;
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';
const PROJECTS = ['harbor', 'fern-api', 'quill-docs', 'ledger'];
/** The CPU slowdown for the timing baseline. */
const THROTTLE = 4;
/** How long a step under that slowdown may take: an open took about 28 to 30 s on a CI runner. */
const SLOWED_MS = 90_000;

const subjectOf = (place: number) => `Row ${String(place).padStart(4, '0')}: check the berth tables`;

/**
 * The store, written before the Inbox starts (one writer). Returns the thread ids in the order the list draws them: newest first.
 */
function seedScaleWorld(dataDir: string): string[] {
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-list-scale.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
  const projects = PROJECTS.map((name, i) => store.ensureProject({ name, root: `/src/${i}/${name}` }));
  const author = (n: string): Extract<InboxAuthor, { kind: 'agent' }> => ({ kind: 'agent', host: 'claude-code', session: `ses_scale_${n}`, name: null });
  // From the last place up, so the place a row is drawn in is its name.
  const order: string[] = new Array(ROWS);
  for (let place = ROWS - 1; place >= 0; place--) {
    const waiting = place < WAITING;
    const sent = store.sendMessage({
      project_id: projects[place % 4]!.id,
      author: author(String(place)),
      subject: subjectOf(place),
      body: waiting ? `Step ${place} is ready.\n\n${QUESTION}` : `Step ${place} finished. Nothing to answer.`,
      reply_to: null,
      // No thread name, so the row's title is the subject.
      thread: null,
    });
    order[place] = sent.message.id;
  }
  return order;
}

/**
 * Every long task, every `pn:` measure (perfMarks.ts clears its entries as it makes them; an observer hears them
 * first) and each key or pointer press, from the page's first script.
 */
const RECORDER = `(() => {
  const s = (window.__scale = { long: [], marks: [], inputs: [], keys: [] });
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) s.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.name.startsWith('pn:')) s.marks.push([e.name, e.startTime, e.startTime + e.duration]); }).observe({ type: 'measure' });
  } catch {}
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, (e) => s.inputs.push([type, e.timeStamp]), true);
  // Each key once its dispatch is over: whether something used it up, and the layers on screen as it came (read
  // before any listener of the app's could close one; read by a failure message only). A layer can take an Escape.
  const layers = ['[data-sidebar-tip]', '.ib-ctip', '.ib-edge-tip', '[data-pn-tooltip]:not([data-closed])', '[role=dialog]'];
  window.addEventListener('keydown', (e) => {
    const open = layers.filter((sel) => [...document.querySelectorAll(sel)].some((el) => el.getClientRects().length > 0));
    setTimeout(() => s.keys.push([e.key, e.defaultPrevented, e.target && e.target.tagName, open]));
  }, true);
})();`;

type Recorded = { long: [number, number][]; marks: [string, number, number][]; inputs: [string, number][]; keys: [string, boolean, string | null, string[]][] };

let world: { url: string; env: Record<string, string>; root: string; order: string[] };
let context: BrowserContext;
let page: Page;
let agent: SimAgent | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-list-scale-e2e-');
  const scratch = scratchEnv(root, { home: root });
  const order = seedScaleWorld(scratch.PLANNOTATOR_DATA_DIR);
  const env: Record<string, string> = {
    ...scratch,
    PATH: process.env.PATH ?? '',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: root,
    // The window's `pn:` timings run only with the debug log on (perfMarks.ts).
    PLANNOTATOR_INBOX_DEBUG: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 120_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(scratch.PLANNOTATOR_DATA_DIR);
  const url = started.stdout.trim().replace(/\/+$/, '');
  // A scratch data dir never takes the person's Inbox port.
  expect(url).not.toContain(':59812');
  world = { url, env, root, order };

  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript({ content: RECORDER });
  page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
    await context?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const body = () => page.locator('.ib-listcol .ib-lbody');
const row = (place: number): Locator => page.locator(`.ib-lbody [data-thread-id="${world.order[place]}"]`);
const pane = () => page.locator('section.ib-pane[data-thread-id]');

/** The list's scroll and the first row whose box shows in it. */
function view(): Promise<{ scrollTop: number; first: string | null }> {
  return body().evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>('[data-thread-id]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
    return { scrollTop: el.scrollTop, first: first?.getAttribute('data-thread-id') ?? null };
  });
}

/** Where the row's box (its `.ib-rw`) is from the top of the list's scroll box, in px. */
function offsetIn(target: Locator): Promise<number> {
  return target.evaluate((el) => (el.closest('.ib-rw') ?? el).getBoundingClientRect().top - el.closest('.ib-lbody')!.getBoundingClientRect().top);
}

/** Whether some of the row's box shows in the list's scroll box. */
function inView(target: Locator): Promise<boolean> {
  return target.evaluate((el) => {
    const box = el.closest('.ib-lbody')!.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.bottom > box.top && rect.top < box.bottom;
  });
}

/** The rows whose box shows in the list, by shape: the wide row (`.ib-row`) and the three-line row (`.ib-nrow`). */
function shapesInView(): Promise<{ wide: number; narrow: number }> {
  return body().evaluate((el) => {
    const box = el.getBoundingClientRect();
    const shown = [...el.querySelectorAll<HTMLElement>('[data-thread-id]')].filter((r) => {
      const rect = r.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom;
    });
    return { wide: shown.filter((r) => r.classList.contains('ib-row')).length, narrow: shown.filter((r) => r.classList.contains('ib-nrow')).length };
  });
}

/**
 * Scroll the list so the row at `place` is in the middle of it: near its share of the list first, which draws it, then
 * by where it is, a frame apart, until it holds still.
 */
async function middle(place: number): Promise<void> {
  await body().evaluate(async (el, { id, share }) => {
    if (!el.querySelector(`[data-thread-id="${id}"]`)) el.scrollTop = share * el.scrollHeight - el.clientHeight / 2;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    for (let tries = 0; tries < 20; tries++) {
      const target = el.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!;
      const off = target.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 2;
      if (Math.abs(off) < 2 && tries > 0) return;
      el.scrollTop += off;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
  }, { id: world.order[place]!, share: place / ROWS });
  await expect(row(place)).toBeInViewport();
}

async function pressTimes(key: string, times: number): Promise<void> {
  for (let n = 0; n < times; n++) await page.keyboard.press(key);
}

test('the list draws a few screens of its 1,500 rows, in order, and a row 1,400 down once scrolled to', async () => {
  const drawn = await body().evaluate((el) => [...el.querySelectorAll('[data-thread-id]')].map((r) => r.getAttribute('data-thread-id')!));
  expect(drawn.length).toBeLessThan(120);
  const places = drawn.map((id) => world.order.indexOf(id));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  await expect(row(1400)).toHaveCount(0);
  await middle(1400);
  await expect(row(1400)).toContainText(subjectOf(1400));
  await body().evaluate((el) => void (el.scrollTop = 0));
  await expect(row(0)).toBeInViewport();
});

// Before any thread opens. Home and End go to the first and last row that has a box (listKeys.ts).
// End with the thread open is also recorded in the J and K test.
test('what opens beside the list or under it restyles few elements', async () => {
  // Elements, not time. A pane added beside the list restyled three for every row while Tailwind's `space-y-*` rules
  // asked each element whether it is a last child (build/inbox-page-marks.ts `askParentFirst`).
  const cdp = await context.newCDPSession(page);
  const restyled = async (host: string): Promise<number> => {
    const events: { name: string; args?: { elementCount?: number } }[] = [];
    const collect = (e: { value: unknown[] }) => events.push(...(e.value as typeof events));
    cdp.on('Tracing.dataCollected', collect);
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
    await page.evaluate(async (host) => {
      const added = document.createElement('div');
      document.querySelector(host)!.append(added);
      void document.body.offsetHeight;
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      added.remove();
      void document.body.offsetHeight;
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    }, host);
    const over = new Promise((done) => cdp.once('Tracing.tracingComplete', done));
    await cdp.send('Tracing.end');
    await over;
    cdp.off('Tracing.dataCollected', collect);
    return events.reduce((n, e) => n + (e.name === 'UpdateLayoutTree' ? (e.args?.elementCount ?? 0) : 0), 0);
  };
  const counts: Record<string, number> = {};
  for (const host of ['.ib-main', '.ib-listcol', '.pn-inbox']) counts[host] = await restyled(host);
  console.log(`beside the list, restyled: ${JSON.stringify(counts)}`);
  for (const [host, n] of Object.entries(counts)) expect(n, `elements restyled by one empty element added to ${host} and taken out`).toBeLessThan(300);
  await cdp.detach();
});

test('End focuses the last row; Home the first', async () => {
  await row(0).focus();
  await page.keyboard.press('End');
  await expect(row(ROWS - 1)).toBeFocused();
  await expect(row(ROWS - 1)).toBeInViewport();
  await expect(row(ROWS - 1)).toHaveAttribute('data-section', 'new');
  await page.keyboard.press('Home');
  await expect(row(0)).toBeFocused();
  await expect(row(0)).toBeInViewport();
});

test('J walks the list’s rows past the first screen to a row far down, and K walks back; with a thread open they step the open thread', async () => {
  await row(0).focus();
  await expect(row(0)).toBeFocused();
  // 25 wide rows (about 50 px each) reach past the first screen of an 832 px list. Each press costs about 150 ms
  // here at 1,500 rows (more on a CI runner), so the walk is kept short.
  await pressTimes('j', 25);
  await expect(row(25)).toBeFocused();
  await expect(row(25)).toBeInViewport();
  expect((await view()).scrollTop).toBeGreaterThan(0);
  await pressTimes('k', 25);
  await expect(row(0)).toBeFocused();
  await expect(row(0)).toBeInViewport();

  // A thread open: J opens the next thread in the list's order, K the one before; focus stays on the rows.
  await row(0).click();
  await expect(pane()).toHaveAttribute('data-thread-id', world.order[0]!);
  await expect(row(0)).toBeFocused();
  // Record which row End reaches before anything else reads the rows' boxes.
  await page.keyboard.press('End');
  await expect(page.locator('.ib-lbody [data-thread-id]:focus')).toHaveCount(1);
  const keys: Record<string, unknown> = { endWithThreadOpen: world.order.indexOf((await page.evaluate(() => document.activeElement?.getAttribute('data-thread-id'))) ?? ''), lastRow: ROWS - 1 };
  await row(0).focus();
  await expect(row(0)).toBeFocused();
  // 15 three-line rows reach past the first screen (each is about 84 px).
  await pressTimes('j', 15);
  await expect(pane()).toHaveAttribute('data-thread-id', world.order[15]!);
  await expect(row(15)).toBeFocused();
  await expect(row(15)).toHaveAttribute('aria-current', 'true');
  // Today the list does not scroll after it: focus moves with preventScroll (App.tsx threadStepKey), so row 15 is
  // focused below the view. Likely a bug a later change fixes: recorded, never asserted either way.
  keys.jWithThreadOpenRowInView = await inView(row(15));
  console.log(`list-scale keys ${JSON.stringify(keys)}`);
  test.info().annotations.push({ type: 'list-scale-keys', description: JSON.stringify(keys) });
  await pressTimes('k', 15);
  await expect(pane()).toHaveAttribute('data-thread-id', world.order[0]!);
  await expect(row(0)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pane()).toHaveCount(0);
  await expect(row(0)).toBeFocused();
});

test('a ⌘ or Ctrl click, then a Shift click 599 rows further, picks exactly those 600 threads', async () => {
  await row(100).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('[data-pick-count]')).toHaveAttribute('data-pick-count', '1');
  await row(699).click({ modifiers: ['Shift'] });
  await expect(page.locator('[data-pick-count]')).toHaveAttribute('data-pick-count', '600');
  await expect(page.locator('.ib-lbody [data-thread-id][aria-pressed="true"]')).toHaveCount(600);
  for (const place of [100, 400, 699]) await expect(row(place)).toHaveAttribute('aria-pressed', 'true');
  for (const place of [99, 700]) await expect(row(place)).toHaveAttribute('aria-pressed', 'false');
  await expect(pane()).toHaveCount(0);
  // Escape closes one layer at a time: a row's tooltip that opened under the pointer goes first, then the picks.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.locator('.ib-listcol[data-picking]')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.locator('.ib-lbody [data-thread-id][aria-pressed]')).toHaveCount(0);
});

/**
 * Where the list was, around an open and a Back, by place: the list's scrollTop, the first row in view, whether the
 * opened row is in view and where it is in the list's box. Recorded with the baseline; the row's place is asserted.
 */
const scrollFacts: Record<string, { scrollTop: number; firstPlace: number; openedInView: boolean; offset: number }> = {};

test('opening a thread 1,000 rows down draws the rows in view in the three-line shape with focus on its row; Back gives focus back to its row and the wide rows', async () => {
  const fact = async (name: string) => {
    const now = await view();
    const offset = Math.round(await offsetIn(row(1000)));
    scrollFacts[name] = { scrollTop: Math.round(now.scrollTop), firstPlace: world.order.indexOf(now.first ?? ''), openedInView: await inView(row(1000)), offset };
    return offset;
  };
  await middle(1000);
  const before = await fact('before');
  expect(await shapesInView()).toMatchObject({ narrow: 0 });

  await row(1000).click();
  await expect(pane()).toHaveAttribute('data-thread-id', world.order[1000]!);
  await expect(row(1000)).toBeFocused();
  await expect.poll(shapesInView).toMatchObject({ wide: 0 });
  expect((await shapesInView()).narrow).toBeGreaterThan(0);
  // The rows above take three lines under a kept scrollTop; the opened row stays where it was (it used to slide
  // about 400 rows away, out of view).
  await expect(row(1000)).toBeInViewport();
  expect(Math.abs((await fact('opened')) - before), JSON.stringify(scrollFacts)).toBeLessThanOrEqual(8);

  await page.keyboard.press('Escape');
  await expect(pane()).toHaveCount(0);
  await expect(row(1000)).toBeFocused();
  await expect.poll(shapesInView).toMatchObject({ narrow: 0 });
  expect((await shapesInView()).wide).toBeGreaterThan(0);
  // Back brings the row back to the same place (it used to land about 580 px short, the row below the view).
  await expect(row(1000)).toBeInViewport();
  expect(Math.abs((await fact('back')) - before), JSON.stringify(scrollFacts)).toBeLessThanOrEqual(8);
  console.log(`list-scale scroll ${JSON.stringify(scrollFacts)}`);
  test.info().annotations.push({ type: 'list-scale-scroll', description: JSON.stringify(scrollFacts) });
});

test('a jump far down the list beside a thread gets the new layout and keeps keyboard focus', async () => {
  await middle(1);
  await row(1).click();
  await expect(pane()).toHaveAttribute('data-thread-id', world.order[1]!);
  const far = row(1400);
  await expect(far).toContainText(subjectOf(1400));
  await expect(body().locator('[data-thread-id]')).toHaveCount(ROWS);
  // Chromium exposes Find as window.find. Keep the selected text through
  // layout, even if the search and the scroll happen in the same frame.
  const found = row(490);
  expect(await found.evaluate((el, words) => {
    getSelection()?.removeAllRanges();
    const hit = (window as Window & { find(query: string): boolean }).find(words);
    el.scrollIntoView({ block: 'center' });
    return hit;
  }, subjectOf(490))).toBe(true);
  await expect(found).toHaveClass(/ib-nrow/);
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(subjectOf(490));
  await page.evaluate(() => getSelection()?.removeAllRanges());
  // Jump using the original button. Replacing it during the layout change would lose focus.
  await far.evaluate((el) => {
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'center' });
  });
  await expect(far).toBeInViewport();
  await expect(far).toHaveClass(/ib-nrow/);
  await expect(far).toBeFocused();
  await expect.poll(shapesInView).toMatchObject({ wide: 0 });
  await page.keyboard.press('Escape');
  await expect(pane()).toHaveCount(0);
  await middle(1400);
  await expect(far).toHaveClass(/ib-row/);
  await expect.poll(shapesInView).toMatchObject({ narrow: 0 });
});

test('Back after a direct link and a jump far down, with a visibility check that calls every row visible: the rows in view change, and a row far down when reached, and it opens', async () => {
  // A fresh tab starts with every row narrow. The skip events stand in for the check, as in an engine whose check
  // reports every row visible while it skips their layout.
  const tab = await context.newPage();
  try {
    await tab.addInitScript(() => {
      const check = Element.prototype.checkVisibility;
      Element.prototype.checkVisibility = function (options) {
        if (options?.contentVisibilityAuto && this.matches('.ib-lbody button[data-thread-id]')) return true;
        return check.call(this, options);
      };
    });
    await tab.goto(world.url + '#thread=' + world.order[1]);
    await expect(tab.locator('section.ib-pane[data-thread-id]')).toHaveAttribute('data-thread-id', world.order[1]!);
    const buttons = tab.locator('.ib-lbody button[data-thread-id]');
    await expect(tab.locator('.ib-lbody .ib-nrow')).toHaveCount(ROWS);
    const far = buttons.nth(1400);
    await far.evaluate((button) => button.scrollIntoView({ block: 'center' }));
    await expect(far).toBeInViewport();
    await tab.keyboard.press('Escape');
    await expect(tab.locator('section.ib-pane[data-thread-id]')).toHaveCount(0);
    await expect(buttons).toHaveCount(ROWS);
    const narrowInView = () => tab.evaluate(() => [...document.querySelectorAll('.ib-lbody button.ib-nrow[data-thread-id]')].filter((button) => {
      const box = button.closest('.ib-rw')!.getBoundingClientRect();
      return box.height > 0 && box.bottom > 0 && box.top < innerHeight;
    }).length);
    await expect.poll(narrowInView).toBe(0);
    await far.evaluate((button) => button.scrollIntoView({ block: 'center' }));
    await expect(far).toHaveClass(/ib-row/);
    await expect.poll(narrowInView).toBe(0);
    await far.click();
    await expect(tab.locator('section.ib-pane[data-thread-id]')).toHaveAttribute('data-thread-id', world.order[1400]!);
  } finally {
    await tab.close();
  }
});

test('timing baseline at 4x CPU slowdown: opening a row to the thread drawn, Escape to the list drawn (recorded, never judged)', async () => {
  const cdp = await context.newCDPSession(page);
  const recorded = () => page.evaluate(() => (window as unknown as { __scale: Recorded }).__scale);
  const nodes = () => body().evaluate((el) => el.querySelectorAll('*').length);
  /** The longest task that started from `from` to `to`, in ms. */
  const longest = (rec: Recorded, from: number, to: number) => Math.round(rec.long.filter(([start]) => start >= from && start <= to).reduce((m, [, d]) => Math.max(m, d), 0));
  const markAfter = async (name: string, after: number) => {
    await expect.poll(async () => (await recorded()).marks.some(([n, start]) => n === name && start >= after), { timeout: SLOWED_MS }).toBe(true);
    return (await recorded()).marks.find(([n, start]) => n === name && start >= after)!;
  };
  const lastInput = async (type: string) => (await recorded()).inputs.filter(([t]) => t === type).pop()![1];
  const wideNodes = await nodes();
  await middle(900);
  await row(900).focus();
  await expect(row(900)).toBeFocused();
  await page.waitForTimeout(500);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  try {
    // Open: a row not opened before, so its read is a real one. Enter on the focused row is the row's click. A
    // slowed CI runner takes far longer than a computer, so the waits here are long (SLOWED_MS).
    await page.keyboard.press('Enter');
    // The marks first: a failed `expect` on the page reads its whole accessibility tree, which on this list takes
    // longer than the open and was counted in it.
    const openAt = await lastInput('keydown');
    const [, openStart, openEnd] = await markAfter('pn:thread-open', openAt - 1);
    await expect(pane()).toHaveAttribute('data-thread-id', world.order[900]!, { timeout: SLOWED_MS });
    await page.waitForTimeout(2_000);
    const narrowNodes = await nodes();
    const afterOpen = await recorded();

    // Back: Escape, the list drawn again beside no thread.
    await page.keyboard.press('Escape');
    // Once on CI the thread stayed open the whole 90 s after this Escape, with its row focused and no dialog shown
    // (job 145593586981): the one-time Sidebar tip took it (inbox-scratch.ts now marks the tip seen). If it happens
    // again, say what held the key: the last keys carry the layers on screen as each came.
    await expect(pane()).toHaveCount(0, { timeout: SLOWED_MS }).catch(async (error: Error) => {
      const held = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return {
          hash: location.hash,
          focus: active ? `${active.tagName.toLowerCase()}${active.className ? `.${String(active.className).split(' ').join('.')}` : ''} ${active.getAttribute('aria-label') ?? ''}`.trim() : null,
          tooltips: [...document.querySelectorAll<HTMLElement>('[data-sidebar-tip], .ib-ctip, [data-pn-tooltip]:not([data-closed]), .ib-edge-tip, [role="tooltip"]')].filter((el) => el.getClientRects().length > 0).map((el) => el.textContent?.slice(0, 80)),
          selection: String(getSelection() ?? '').slice(0, 80),
          keys: (window as unknown as { __scale: Recorded }).__scale.keys.slice(-3),
        };
      });
      throw new Error(`${error.message}\nafter Escape: ${JSON.stringify(held)}`);
    });
    const escapeAt = await lastInput('keydown');
    const [, backStart, backEnd] = await markAfter('pn:list-back', escapeAt - 1);
    await page.waitForTimeout(2_000);
    const afterBack = await recorded();

    const baseline = {
      rows: ROWS,
      cpuThrottle: THROTTLE,
      open: {
        enterToThreadDrawnMs: Math.round(openEnd - openAt),
        threadOpenMarkMs: Math.round(openEnd - openStart),
        longestTaskMs: longest(afterOpen, openAt, openEnd + 1_000),
      },
      back: {
        escapeToListDrawnMs: Math.round(backEnd - escapeAt),
        listBackMarkMs: Math.round(backEnd - backStart),
        longestTaskMs: longest(afterBack, escapeAt, backEnd + 1_000),
      },
      listBodyNodes: { wide: wideNodes, narrow: narrowNodes },
      scrollAroundOpen: scrollFacts,
    };
    console.log(`list-scale baseline ${JSON.stringify(baseline)}`);
    test.info().annotations.push({ type: 'list-scale-baseline', description: JSON.stringify(baseline) });
    await test.info().attach('list-scale-baseline.json', { body: `${JSON.stringify(baseline, null, 2)}\n`, contentType: 'application/json' });
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
});

test('Show brings in new threads above the view, and the "N new" pill counts them', async () => {
  await middle(900);
  const project = scratchProject(join(world.root, 'src'), 'harbor-live');
  agent = await SimAgent.connect({ binary, env: world.env, name: 'Claude Code', host: 'claude-code' });
  const fresh: string[] = [];
  for (let n = 0; n < 3; n++) {
    const sent = (await agent.send({ project_path: project, subject: `Fresh update ${n}`, body: 'Finished. Nothing to answer.' })) as { thread_id: string };
    fresh.push(sent.thread_id);
  }
  // Held behind the bar while the reader is here: nothing comes in until Show.
  const bar = page.locator('[data-inbox-notice]');
  await expect(bar).toContainText(/^3 new threads/);
  await expect(page.locator('[data-list-new-pill]')).toHaveAttribute('data-off', '');
  const from = await offsetIn(row(900));
  await bar.click();
  await expect(bar).toHaveCount(0);
  // They land first, 900 rows up: above the view, so the pill counts all three.
  for (const id of fresh) await expect(page.locator(`.ib-lbody [data-thread-id="${id}"]`)).not.toBeInViewport();
  const pill = page.locator('[data-list-new-pill]');
  await expect(pill).not.toHaveAttribute('data-off', '');
  await expect(pill).toHaveText('3 new');
  await expect(pill.locator('..')).toHaveAttribute('data-edge', 'top');
  expect(Math.abs((await offsetIn(row(900))) - from)).toBeLessThanOrEqual(8);
});
