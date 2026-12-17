/**
 * A computer's list draws the rows on screen first (packages/inbox/components/phoneRowMount.tsx, `on` false): each
 * group its first rows, then the rest in the next tasks, each group's rest held by one block as tall as its rows until
 * they come. Against the compiled binary, a 1900 x 1000 window, 1,200 threads waiting on the person and 300 new ones,
 * in Chromium and WebKit (the `webkit` project of playwright.config.ts runs it too), in Smart groups and Simple list:
 *
 *  - from the first frame with rows the list is as tall as it ends (the scroll indicator as long), and its last row,
 *    far down, is there a moment later, with no block left;
 *  - a view scrolled to the middle at once, and New's heading far down brought into view at once, stay where they
 *    are while the rows above them come in (Chromium's scroll anchoring, the driver's hold in WebKit);
 *  - a thread link to a row far down draws that row in the first frame, the open row in place;
 *  - End at once goes to the very last row; Select all at once picks every row.
 *
 * The rules alone are the DOM test packages/inbox/phoneRowMount.test.tsx. Build the binary first (see inbox.spec.ts).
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
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-computer-list-fill.spec.ts');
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

let world: { url: string; waiting: string[] };
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-computer-list-fill-e2e-');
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
  // Each frame from the first with rows: the rows drawn, the blocks, the list's height, and (once set by a test) the
  // top of the element it watches. The watch starts before the page's own scripts.
  await context.addInitScript(() => {
    const w = window as unknown as { __fill: { rows: number; rests: number; height: number; watched: number | null; open: boolean; top: number; blank: boolean }[]; __watch: Element | null };
    w.__fill = [];
    w.__watch = null;
    const look = () => {
      const body = document.querySelector('.ib-listcol .ib-lbody');
      const rows = body ? body.querySelectorAll('.ib-group > [data-row]').length : 0;
      if (body && rows > 0) {
        const watched = w.__watch && w.__watch.isConnected ? w.__watch.getBoundingClientRect().top : null;
        const link = /^#thread=(msg_[\w]+)/.exec(location.hash)?.[1];
        const open = !!link && !!body.querySelector(`.ib-group > [data-row="${link}"]`);
        // The view's middle shows no row, band or heading (a block, or nothing).
        const box = body.getBoundingClientRect();
        const blank = !document.elementFromPoint(box.left + 40, box.top + box.height / 2)?.closest('[data-row], .ib-band, [data-section-id] > :not([data-rows-rest])');
        w.__fill.push({ rows, rests: body.querySelectorAll('[data-rows-rest]').length, height: body.scrollHeight, watched, open, top: body.scrollTop, blank });
      }
      if (w.__fill.length < 600) requestAnimationFrame(look);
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

type Frame = { rows: number; rests: number; height: number; watched: number | null; open: boolean; top: number; blank: boolean };
const frames = () => page.evaluate(() => (window as unknown as { __fill: Frame[] }).__fill);
const body = () => page.locator('.ib-listcol .ib-lbody');
const filled = () => expect.poll(() => body().evaluate((el) => el.querySelectorAll('[data-rows-rest]').length), { timeout: 15_000 }).toBe(0);
/** Both list views draw rows the same way (packages/inbox/components/phoneRowMount.tsx): Smart groups, then Simple list. */
let view: 'grouped' | 'list' = 'grouped';
for (const each of ['grouped', 'list'] as const) {
  test.describe(each === 'list' ? 'Simple list' : 'Smart groups', () => {
    test.beforeAll(() => {
      view = each;
    });
    /** Opens the Inbox fresh at `hash` in the view under test, and waits for its first rows. */
    async function open(hash = '') {
      await context.addCookies([{ name: 'plannotator-inbox-list-view', value: view, url: world.url }]);
      await page.goto('about:blank');
      await page.goto(world.url + '/' + hash);
      await expect(body().locator('.ib-group > [data-row]').first()).toBeVisible({ timeout: 30_000 });
    }

    test('the first frame with rows is as tall as the list ends, and every row comes a moment later', async () => {
      await open();
      await filled();
      const seen = await frames();
      // Drawn in part at first (with a block for the rest), then whole.
      expect(seen[0]!.rows).toBeLessThan(WAITING + NEW);
      expect(seen[0]!.rests).toBeGreaterThan(0);
      const end = seen[seen.length - 1]!;
      expect(end.rows).toBe(WAITING + NEW);
      // The indicator: every frame's list height within half a row (25 px) of the end's, out of about 75,000 px.
      for (const f of seen) expect(Math.abs(f.height - end.height)).toBeLessThanOrEqual(25);
      await expect(body().locator(`[data-row="${world.waiting[WAITING - 1]}"]`)).toHaveCount(1);
    });

    test('a view scrolled to the middle at once shows rows in its first frame there, and they stay where they are while the rest come in', async () => {
      await open();
      // At once, while the rows are coming: half way down. The scroll draws the rows it reaches before its frame paints.
      const rests = await body().evaluate((el) => {
        el.scrollTop = el.scrollHeight / 2;
        return el.querySelectorAll('[data-rows-rest]').length;
      });
      expect(rests).toBeGreaterThan(0);
      // The row then in the view's middle is watched.
      const row = await body().evaluate(async (el) => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const box = el.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + 40, box.top + box.height / 2)?.closest('.ib-group > [data-row]') ?? null;
        (window as unknown as { __watch: Element | null }).__watch = at;
        return at ? { id: at.getAttribute('data-row'), top: at.getBoundingClientRect().top } : null;
      });
      expect(row).not.toBeNull();
      await filled();
      const seen = await frames();
      // Every frame painted with the view down there showed a row in its middle, never a block.
      const down = seen.filter((f) => f.top > 0);
      expect(down.length).toBeGreaterThan(0);
      expect(down.filter((f) => f.blank)).toEqual([]);
      // The row watched never moved, frame by frame, while the rest came in (on a fast machine, in a frame or two).
      const tops = [row!.top, ...seen.map((f) => f.watched).filter((t): t is number => t !== null)];
      expect(tops.length).toBeGreaterThan(1);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    });

    test("New's heading far down, brought into view at once, stays where it is while the rows above it come in", async () => {
      // Simple list has no heading inside the list (its Snoozed and Done bands fold, at its end).
      test.skip(view === 'list', 'Smart groups only');
      await open();
      const band = page.locator('.ib-lbody [data-section-id="new"] button.ib-band');
      const at = await band.evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        (window as unknown as { __watch: Element | null }).__watch = el;
        return { top: el.getBoundingClientRect().top, rests: document.querySelectorAll('.ib-lbody [data-rows-rest]').length };
      });
      // While the waiting rows above it were still coming.
      expect(at.rests).toBeGreaterThan(0);
      await filled();
      const seen = await frames();
      expect(seen.filter((f) => f.top > 0 && f.blank)).toEqual([]);
      const tops = seen.map((f) => f.watched).filter((t): t is number => t !== null);
      expect(tops.length).toBeGreaterThan(0);
      expect(Math.max(...tops, at.top) - Math.min(...tops, at.top)).toBeLessThanOrEqual(1);
    });

    test('a thread link to a row far down draws that row in the first frame', async () => {
      const far = world.waiting[900]!;
      await open(`#thread=${far}`);
      await expect(page.locator(`section.ib-pane[data-thread-id="${far}"]`)).toBeVisible({ timeout: 15_000 });
      await filled();
      const seen = await frames();
      expect(seen[0]!.rows).toBeLessThan(WAITING + NEW);
      expect(seen[0]!.open).toBe(true);
    });

    test('End at once goes to the very last row; Select all at once picks every row', async () => {
      await open();
      const firstRow = body().locator('.ib-group > [data-row] [data-thread-id]').first();
      await firstRow.focus();
      await page.keyboard.press('End');
      await filled();
      const lastId = await body().evaluate((el) => [...el.querySelectorAll('.ib-group > [data-row]')].pop()!.getAttribute('data-row'));
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-thread-id') ?? null), { timeout: 15_000 }).toBe(lastId);
      await open();
      await firstRow.click({ modifiers: ['ControlOrMeta'] });
      await page.locator('[data-pick-bar] [aria-label="Select all"]').click();
      await expect(page.locator('[data-pick-bar] [data-pick-count]')).toHaveAttribute('data-pick-count', String(WAITING + NEW));
    });
  });
}
