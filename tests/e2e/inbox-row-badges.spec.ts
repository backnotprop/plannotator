/**
 * The list rows' marks and their hover card (approvals "inbox-row-badges",
 * card A, and "inbox-question-mark", Take 3 "Fill steps"), proved in a real
 * browser against the compiled binary. Nothing is mocked: the binary runs
 * `plannotator inbox --background` under a temp PLANNOTATOR_DATA_DIR and HOME,
 * and agents write through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 *  - One question mark, `?N`: the red tint pill when the agent is stopped, the
 *    amber tint pill when it holds up work, unfilled otherwise; its words
 *    "Stopped on you: 2 questions", "Holding up work: 1 question". A wide row
 *    in full-width mode also draws "Stopped" / "Holds up 3" in words
 *    (`WIDE_ROW_WAIT_WORDS`, on).
 *  - The one-line row (approvals "inbox-row-byline" and "list-rows-mail-icons"):
 *    the agents' marks, then the project hugging them 6px later (the owner,
 *    2026-10-31: no width reserved, so each row's project starts after its
 *    own marks), the title cell, then the words, the marks and the time,
 *    with aligned title starts, count ends and times. The title uses the
 *    available width up to the first mark or time.
 *  - Card A opens on a filled mark (and a wide row's words) after the tooltip
 *    delay, and while the row has keyboard focus; a click's focus opens nothing.
 *  - Beside an open thread the three-line rows keep the card (approval
 *    "inbox-list-row-v2", 2026-10-30). Line 1 is the agents' tiles, the
 *    project and the time; line 2 is the thread's title, never cut (it wraps);
 *    line 3 is the grey preview, then at its right end the open counts, `?N`
 *    last. The preview is cut first: the marks are never cut and end on the
 *    line's edge. A long project stays on one line
 *    and ends in "…", after its tiles, never dropped.
 *  - An iPhone (WebKit): the marks only, no card, the same three lines. On a 320
 *    or 360 px phone the preview gives way first, the title stays on one line and a
 *    long project is cut on its one line, after its tiles.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs (desktop light and dark, beside a thread, both cards open, keyboard,
 * an iPhone) land in PLANNOTATOR_ROW_BADGES_SHOTS, or .local/proof/row-badges/.
 */

import { devices, expect, test, webkit, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FIXTURE_V1_LOCAL } from '../../packages/core/guide-format-fixtures';
import { DEMO_MESSAGES, SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = resolve(process.env.PLANNOTATOR_ROW_BADGES_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'row-badges'));

interface World {
  url: string;
  /** Where the scratch projects live. */
  src: string;
  agents: SimAgent[];
  context: BrowserContext;
  page: Page;
  errors: string[];
  stopped: string;
  holding: string;
  /** A long project name, a long thread name, a long subject and two questions. */
  long: string;
  /** No badge, no thread name, no count: no line 3. */
  news: string;
  /** No thread name, one message with a question: no preview, so a phone row's count sits beside the title. */
  lone: string;
  /** Two agents in one thread. */
  pair: string;
  /** Holds up 3, a thread name, 2 questions and a guided review: a full phone line 3. */
  guided: string;
}

let world: World;

const card = (page: Page) => page.locator('[data-pn-tooltip]:not([data-closed]) [data-wait-card]');

async function shot(page: Page, name: string, before?: () => Promise<void>): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    if (before) await before();
    await page.screenshot({ path: join(proofDir, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

/** A row's filled mark: its question mark or action box when it stops or holds up work. */
const filled = (page: Page, threadId: string, shape = '') => page.locator(`${shape}[data-thread-id="${threadId}"] [data-wait-step]:not([data-wait-step="open"])`).first();

/**
 * Rest the pointer on what opens a row's card, and wait for it. A wide row's hover action covers its open counts, so
 * there the words (full-width mode) are what the pointer reaches; beside a thread, the filled mark.
 */
async function hoverBadge(page: Page, threadId: string): Promise<void> {
  await page.mouse.move(5, 5);
  await expect(card(page)).toHaveCount(0);
  const words = page.locator(`[data-thread-id="${threadId}"] [data-wait-words]`);
  // A line above the list (the notification line waits for the agents' read) can land after the rows draw and push
  // them down, out from under a pointer already resting there. And the words come a moment after the rows (they wait
  // for the list's width: `FULL_WORDS_MIN_LIST_WIDTH`), so a row read just after a load has only its marks, which the
  // hover action covers once the row is hovered. Only in those two cases is the row hovered again, on the words where
  // they came: a target that stayed under the pointer must open the card.
  for (let attempt = 1; ; attempt++) {
    const onWords = (await words.count()) > 0;
    const target = onWords ? words : filled(page, threadId);
    await target.hover();
    const rested = await target.boundingBox();
    if (await card(page).waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) return;
    const now = await target.boundingBox();
    const stayed = rested !== null && now !== null && Math.abs(rested.x - now.x) < 1 && Math.abs(rested.y - now.y) < 1;
    const wordsCame = !onWords && (await words.count()) > 0;
    if ((stayed && !wordsCame) || attempt === 3) break;
    await page.mouse.move(5, 5);
  }
  await expect(card(page)).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-row-badges-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const billing = scratchProject(join(root, 'src'), 'billing-svc');
  const docs = scratchProject(join(root, 'src'), 'docs-site');
  const relay = scratchProject(join(root, 'src'), 'relay-worker');
  const northwind = scratchProject(join(root, 'src'), 'northwind-industries-reconciliation-platform');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const opencode = await SimAgent.connect({ binary, env, name: 'OpenCode', host: 'opencode' });
  const pi = await SimAgent.connect({ binary, env, name: 'Pi', host: 'pi' });
  const holding = await opencode.send({ project_path: docs, body: DEMO_MESSAGES.holding, thread: 'install-page' });
  const fcm = await pi.send({ project_path: relay, subject: 'FCM token migration', body: DEMO_MESSAGES.news });
  // Its own thread (pi's next relay message replies in the one above): no badge, no thread name, no question.
  const news = await opencode.send({ project_path: relay, subject: 'Release notes are up', body: DEMO_MESSAGES.news });
  // Its own thread too, unnamed, its one message a question: the row's title is that message, so it has no preview.
  const lone = await opencode.send({ project_path: docs, subject: 'Pick the cache store', body: [':::question', 'Which store backs the page cache?', '', '- [ ] Redis', '- [ ] In memory', ':::'].join('\n') });
  const long = await opencode.send({
    project_path: northwind,
    subject: "Approve the ledger reconciliation plan before Friday's cutover and the audit",
    thread: 'ledger-migration-dry-run-before-the-q3-close-and-audit',
    body: ['Two calls.', '', ':::question', 'Run the dry run on Friday?', '', '- [ ] Yes', '- [ ] No', ':::', '', ':::question', 'Keep the old ledger?', '', '- [ ] Yes', '- [ ] No', ':::'].join('\n'),
  });
  // A second agent on the long project's thread: two marks to wrap after the long name. Its words are the row's grey
  // line (the latest unread message: approval "inbox-row-latest-preview"), long enough to be cut on every width here.
  await pi.send({ project_path: northwind, reply_to: long.message_id ?? long.thread_id, body: "Pi here: the dry run needs the audit sign-off first, and Friday's cutover waits on the ledger reconciliation plan." });
  const named = await claude.send({ project_path: billing, body: DEMO_MESSAGES.named, thread: 'refund-webhooks' });
  // A second agent in that thread: its row shows the pair of marks.
  await pi.send({ project_path: billing, reply_to: named.message_id ?? named.thread_id, body: 'Pi here: the webhook is signed, so trusting it is safe.' });
  await pi.send({
    project_path: relay,
    reply_to: fcm.message_id,
    subject: 'Push payload over 4 KB',
    body: [':::question', 'Drop the question context from the push, or send ids only?', 'Stopped: the relay cannot deliver without this.', '', '- [ ] Drop the context', '- [ ] Ids only', ':::'].join('\n'),
  });
  const stopped = await claude.send({ project_path: billing, body: DEMO_MESSAGES.stopped, thread: 'retry-worker' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  const guided = await codex.submitGuide({ project_path: billing, snapshot: FIXTURE_V1_LOCAL, thread: 'ledger-migration', subject: 'Approve the ledger plan', body: 'A guided review of the ledger change.' });
  await codex.send({
    project_path: billing,
    thread: 'ledger-migration',
    body: ['Two calls.', '', ':::question', 'Run the dry run on Friday?', 'Holds up: the dry run; the audit; the close.', '', '- [ ] Yes', '- [ ] No', ':::', '', ':::question', 'Keep the old ledger?', '', '- [ ] Yes', '- [ ] No', ':::'].join('\n'),
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  world = { url, src: join(root, 'src'), agents: [claude, opencode, pi, codex], context, page, errors, stopped: stopped.thread_id as string, holding: holding.thread_id as string, long: long.thread_id as string, news: news.thread_id as string, lone: lone.thread_id as string, pair: named.thread_id as string, guided: guided.thread_id as string };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    for (const agent of world.agents) await agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('desktop: one question mark in its fill step, the words in full-width mode, the marks before the project, counts and times aligned', async () => {
  const { page } = world;
  await page.goto(world.url);
  // The question mark, in the open counts' column: the red tint pill (stopped), the amber tint pill (holds up work),
  // unfilled otherwise; its number the open questions, its words the section's label and the count. No triangle.
  const stop = page.locator(`.ib-row[data-thread-id="${world.stopped}"] .ib-cq > .ib-qn`);
  const hold = page.locator(`.ib-row[data-thread-id="${world.holding}"] .ib-cq > .ib-qn`);
  const open = page.locator(`.ib-row[data-thread-id="${world.pair}"] .ib-cq > .ib-qn`);
  await expect(stop).toHaveAttribute('data-wait-step', 'stop');
  await expect(stop).toHaveClass(/\bib-b-stop\b/);
  await expect(stop.locator('.ib-sr')).toHaveText('Stopped on you: 2 questions');
  await expect(hold).toHaveAttribute('data-wait-step', 'hold');
  await expect(hold).toHaveClass(/\bib-b-hold\b/);
  await expect(hold.locator('.ib-sr')).toHaveText('Holding up work: 1 question');
  await expect(open).toHaveAttribute('data-wait-step', 'open');
  await expect(open.locator('.ib-sr')).toHaveText('1 question');
  // The fill is today's badge tint: a background on the filled marks, none on the open one.
  const fills = await Promise.all([stop, hold, open].map((m) => m.evaluate((el) => getComputedStyle(el).backgroundColor)));
  expect(fills[0]).not.toBe('rgba(0, 0, 0, 0)');
  expect(fills[1]).not.toBe('rgba(0, 0, 0, 0)');
  expect(fills[2]).toBe('rgba(0, 0, 0, 0)');
  await expect(page.locator('.ib-row :is([data-row-badge], svg.ib-tri)')).toHaveCount(0);
  // Full width (the owner, 2026-10-29; `WIDE_ROW_WAIT_WORDS`): the words, "Stopped" and "Holds up 3", whole, inside
  // the 110 px badge column.
  for (const [id, words] of [[world.stopped, 'Stopped'], [world.holding, 'Holds up 3']] as const) {
    const cell = page.locator(`.ib-row[data-thread-id="${id}"] .ib-bcol > [data-wait-words]`);
    await expect(cell).toHaveText(words);
    await expect(cell).toBeVisible();
    const fit = await cell.evaluate((b) => ({ width: b.getBoundingClientRect().width, whole: b.scrollWidth <= b.clientWidth + 0.5 }));
    expect(fit.whole, words).toBe(true);
    expect(fit.width, words).toBeLessThanOrEqual(110);
  }
  // One accessible name per row, its words short; the card's words as its description.
  const row = page.locator(`.ib-row[data-thread-id="${world.stopped}"]`);
  // The row's description: the card's words, then the drag help every wide and three-line row has (listDrops.tsx).
  const [described, help] = (await row.getAttribute('aria-describedby'))?.split(' ') ?? [];
  expect(described).toBeTruthy();
  expect(help).toBe('ib-thread-drag-help');
  await expect(page.locator(`[id="${described}"]`)).toHaveText(/^Stopped: The retry worker cannot ship without this\. Also holds up: The retry worker; The admin retry view\.$/);

  // Left to right: the agents' marks and the project, the title cell, then the words, the badge, the count and the
  // time, visible counts and times on their own right edges (approval "list-rows-mail-icons", the wide row); every title
  // cell starts on one left edge; the marks start the project's column and the project hugs them, 6px after its own
  // row's marks, whether the row draws one mark or two (the owner, 2026-10-31: no width reserved for the marks).
  const geometry = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ib-row')].map((r) => {
      const box = (sel: string) => r.querySelector(sel)!.getBoundingClientRect();
      const badge = r.querySelector('.ib-bcol > [data-wait-words]');
      return {
        id: r.dataset.threadId,
        cells: [...r.children].map((c) => c.className.split(' ')[0]),
        from: [...r.querySelector('.ib-from')!.children].map((c) => c.className.split(' ')[0]),
        rights: ['.ib-cw', '.ib-bcol', '.ib-cq', '.ib-t'].map((sel) => Math.round(box(sel).right)),
        hasCounts: !!r.querySelector('.ib-cq > *'),
        lefts: ['.ib-cw', '.ib-bcol', '.ib-cq', '.ib-t'].map((sel) => box(sel).left),
        cell: box('.ib-from').left,
        project: box('.ib-p').left,
        markCount: r.querySelectorAll('.ib-ags .ib-atile').length,
        marks: box('.ib-ags').toJSON() as DOMRect,
        subjRight: box('.ib-subj').right,
        subj: box('.ib-subj').left,
        // The words end on their column's right edge.
        badgeEnd: badge ? Math.abs(badge.getBoundingClientRect().right - box('.ib-bcol').right) : 0,
        inSubject: r.querySelector('.ib-subj :is(.ib-mk, .ib-ags, [data-wait-words], [data-wait-step])') !== null,
        // The words column draws nothing of its own: another surface's class (a panel named ib-cw, #5570) once gave it a card.
        frame: ((c) => [c.backgroundColor, c.borderTopWidth, c.borderRadius, c.boxShadow, c.paddingLeft])(getComputedStyle(r.querySelector('.ib-cw')!)),
      };
    }),
  );
  expect(geometry.length).toBeGreaterThanOrEqual(4);
  expect(new Set(geometry.filter((g) => g.hasCounts).map((g) => g.rights[2])).size, 'counts align').toBe(1);
  expect(new Set(geometry.map((g) => g.rights[3])).size, 'times align').toBe(1);
  expect(new Set(geometry.map((g) => Math.round(g.subj))).size).toBe(1);
  // The list mixes one- and two-mark rows.
  expect(new Set(geometry.map((g) => g.markCount))).toEqual(new Set([1, 2]));
  for (const g of geometry) {
    // Icon, small gap, project: the three-line row's 6px, on every row, however many marks it draws.
    expect(Math.abs(g.project - g.marks.right - 6), `row ${g.id}: the project 6px after its own marks`).toBeLessThanOrEqual(0.5);
    expect(g.cells.slice(-6), `row ${g.id}`).toEqual(['ib-from', 'ib-subj', 'ib-cw', 'ib-bcol', 'ib-cq', 'ib-t']);
    // The project first in the DOM (a screen reader reads where, then who); drawn after the marks.
    expect(g.from, `row ${g.id}`).toEqual(['ib-p', 'ib-ags']);
    expect(Math.abs(g.marks.left - g.cell), `row ${g.id}: the marks start the project's column`).toBeLessThanOrEqual(0.5);
    expect(g.marks.right, `row ${g.id}: the marks end before the project`).toBeLessThan(g.project);
    expect(g.marks.right, `row ${g.id}: the marks stay in the project's column`).toBeLessThanOrEqual(g.subj);
    expect(g.inSubject).toBe(false);
    expect(g.frame, `row ${g.id}: the words column has no fill, edge, corner or shadow`).toEqual(['rgba(0, 0, 0, 0)', '0px', '0px', 'none', '0px']);
    expect(g.lefts[0]).toBeGreaterThanOrEqual(g.subjRight - 0.5);
    for (let i = 1; i < 4; i++) expect(g.lefts[i]).toBeGreaterThanOrEqual(g.rights[i - 1]! - 0.5);
    expect(g.badgeEnd).toBeLessThanOrEqual(0.5);
  }
  await shot(page, 'desktop');
  expect(world.errors).toEqual([]);
});

test('card A on hover: Stopped, then Holds up', async () => {
  const { page } = world;
  await page.goto(world.url);
  await hoverBadge(page, world.stopped);
  const stop = card(page);
  // The header's glyph is the question mark's bubble now, no triangle.
  await expect(stop.locator('.ib-wc-tri')).toHaveAttribute('data-wait-card-glyph', 'question');
  await expect(stop.locator('svg.ib-tri')).toHaveCount(0);
  await expect(stop.locator('.ib-wc-h')).toHaveText('Stopped');
  await expect(stop.locator('.ib-wc-chip')).toHaveText('retry-worker');
  await expect(stop.locator('.ib-wc-row')).toHaveText(['Q1The retry worker cannot ship without this', 'Q2The retry worker', 'Q2The admin retry view']);
  await expect(stop.locator('.ib-wc-sub')).toHaveText('Also holds up 2');
  await expect(stop.locator('.ib-wc-foot')).toContainText('Claude Code');
  await shot(page, 'card-stopped', () => hoverBadge(page, world.stopped));

  await hoverBadge(page, world.holding);
  const hold = card(page);
  await expect(hold.locator('.ib-wc-h')).toHaveText('Holds up 3');
  await expect(hold.locator('.ib-wc-row')).toHaveText(['The install page', 'The agent table', 'The screenshots']);
  await expect(hold.locator('.ib-wc-q')).toHaveCount(0);
  await expect(hold.locator('.ib-wc-foot')).toContainText('OpenCode');
  await shot(page, 'card-holds', () => hoverBadge(page, world.holding));
  await page.mouse.move(5, 5);
  await expect(card(page)).toHaveCount(0);
});

test("keyboard focus on the row opens the card; a click's focus does not", async () => {
  const { page } = world;
  await page.goto(world.url);
  await page.mouse.move(5, 5);
  const row = page.locator(`.ib-row[data-thread-id="${world.holding}"]`);
  // A key first, so the focus that follows is a keyboard focus (`:focus-visible`).
  await page.keyboard.press('Shift');
  await row.focus();
  expect(await row.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('.ib-wc-h')).toHaveText('Holds up 3');
  await shot(page, 'keyboard', async () => {
    await page.keyboard.press('Shift');
    await row.focus();
    await expect(card(page)).toBeVisible();
  });
  // Tab on: the card goes with the focus.
  await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(card(page)).toHaveCount(0);

  // A click on the row's project label: it focuses the row (and opens the thread), with no card.
  await page.locator(`.ib-row[data-thread-id="${world.stopped}"] .ib-p`).click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await expect(card(page)).toHaveCount(0);
});

/** A row's line 3, read in the page: what is on it in order, and where its parts sit. */
function lineThree(line: Element) {
  const kids = [...line.children];
  const named = (c: Element) =>
    c.classList.contains('ib-qn') ? 'count' : c.matches('[data-action-count]') ? 'action' : c.classList.contains('ib-c') ? 'words' : c.classList.contains('ib-pv') ? 'preview' : c.matches('[data-guide-mark]') ? 'guide' : c.matches('[data-pin-mark]') ? 'pin' : c.className.split(' ')[0]!;
  const box = (c: Element | null | undefined) => (c ? c.getBoundingClientRect() : null);
  const lr = line.getBoundingClientRect();
  const preview = line.querySelector<HTMLElement>(':scope > .ib-pv');
  // What sits before the question mark: the action box (the slot the badge had).
  const badge = line.querySelector(':scope > [data-action-count]');
  const count = line.querySelector(':scope > :is(.ib-qn, .ib-c)');
  // Each right-hand part shows whole: nothing in it is cut, and it sits inside the line.
  const whole = [badge, count].filter((c): c is Element => c !== null).every((c) => {
    const r = c.getBoundingClientRect();
    return c.scrollWidth <= c.clientWidth + 0.5 && r.left >= lr.left - 0.5 && r.right <= lr.right + 0.5;
  });
  return {
    order: kids.map(named),
    shown: getComputedStyle(line).display !== 'none' && lr.height > 0,
    lineRight: lr.right,
    lineLeft: lr.left,
    lastRight: kids.length ? kids[kids.length - 1]!.getBoundingClientRect().right : null,
    previewLeft: preview ? preview.getBoundingClientRect().left : null,
    previewCut: preview ? preview.scrollWidth > preview.clientWidth + 0.5 : null,
    preview: box(preview)?.toJSON() as DOMRect | undefined,
    badge: box(badge)?.toJSON() as DOMRect | undefined,
    count: box(count)?.toJSON() as DOMRect | undefined,
    whole,
  };
}

/** Line 3's order and geometry, the same on a three-line row and a phone row (approval "list-rows-mail-icons"). */
function expectLineThree(l: ReturnType<typeof lineThree>, id: string) {
  // Nothing to show: no line at all, never an empty strip.
  if (l.order.length === 0) {
    expect(l.shown, `row ${id}: an empty line 3 is drawn`).toBe(false);
    return;
  }
  expect(l.shown, `row ${id}`).toBe(true);
  // The preview, when there is one, starts the line; then the book, the pin; the action box before the count, last.
  const parts = l.order.filter((p) => p !== 'preview');
  if (l.order.includes('preview')) {
    expect(l.order[0], `row ${id}`).toBe('preview');
    expect(Math.abs(l.previewLeft! - l.lineLeft), `row ${id}`).toBeLessThanOrEqual(0.5);
  }
  const rank = { guide: 0, pin: 1, badge: 2, words: 3, action: 3, count: 4 } as Record<string, number>;
  for (const p of parts) expect(rank[p], `row ${id}: ${l.order}`).toBeDefined();
  expect(parts.map((p) => rank[p]), `row ${id}: ${l.order}`).toEqual([...parts.map((p) => rank[p]!)].sort((a, b) => a - b));
  // Left to right on screen in that order, and the last ends the line.
  if (l.badge && l.preview) expect(l.badge.left, `row ${id}`).toBeGreaterThanOrEqual(l.preview.right - 0.5);
  if (l.count && l.badge) expect(l.count.left, `row ${id}`).toBeGreaterThanOrEqual(l.badge.right - 0.5);
  if (parts.length) expect(Math.abs(l.lastRight! - l.lineRight), `row ${id}`).toBeLessThanOrEqual(0.5);
  expect(l.whole, `row ${id}: a mark is cut`).toBe(true);
}

/** Lines 1 and 2 of a three-line or phone row, read in the page: the agents' tiles, the project, the time and the title. */
function topLines(row: Element) {
  const line = (row.querySelector(':scope > .ib-l1') ?? row.querySelector(':scope > .ib-m1'))!;
  const project = line.querySelector<HTMLElement>('.ib-p');
  const marks = line.querySelector<HTMLElement>('.ib-atiles')!;
  const time = line.querySelector<HTMLElement>('.ib-t')!;
  const title = (row.querySelector<HTMLElement>('.ib-l2 > .ib-title') ?? row.querySelector<HTMLElement>(':scope > .ib-m2'))!;
  const rr = row.getBoundingClientRect();
  const p = project?.getBoundingClientRect();
  const m = marks.getBoundingClientRect();
  const t = title.getBoundingClientRect();
  return {
    line1: [...line.children].map((c) => c.className.split(' ')[0]),
    from: [...line.querySelector(':scope > .ib-from')!.children].map((c) => c.className.split(' ')[0]),
    projectLines: project && p ? Math.round(p.height / parseFloat(getComputedStyle(project).lineHeight)) : 0,
    projectCut: project ? project.scrollWidth > project.clientWidth + 0.5 : false,
    // The tiles come right before the project, on its line.
    marksBefore: !p || (m.right <= p.left + 0.5 && Math.abs((m.top + m.bottom) / 2 - (p.top + p.bottom) / 2) <= 2),
    marksDrawn: marks.querySelectorAll(':scope > .ib-atile:not(.ib-atmore)').length,
    marksName: marks.getAttribute('aria-label'),
    marksInside: m.width > 0 && m.left >= rr.left - 0.5 && m.right <= rr.right + 0.5,
    timeWhole: time.scrollWidth <= time.clientWidth + 0.5,
    timeEnd: Math.abs(line.getBoundingClientRect().right - time.getBoundingClientRect().right),
    title: title.textContent,
    titleCut: title.scrollWidth > title.clientWidth + 0.5,
    titleOverflow: getComputedStyle(title).textOverflow,
    titleInside: t.right <= rr.right + 0.5,
    titleLines: Math.round(t.height / parseFloat(getComputedStyle(title).lineHeight)),
  };
}

test('beside an open thread: the agents\' tiles, the project and the time on line 1; the title on line 2, never cut; the preview and ?N on line 3; the card on keyboard focus', async () => {
  const { page } = world;
  await page.goto(`${world.url}#thread=${world.stopped}`);
  const narrow = page.locator(`.ib-nrow[data-thread-id="${world.holding}"]`);
  await expect(narrow).toBeVisible();
  // Line 1: the agents' tiles and the project, the time; no mark.
  expect(await narrow.locator('.ib-l1 > *').evaluateAll((els) => els.map((e) => e.className.split(' ')[0]))).toEqual(['ib-from', 'ib-t']);
  await expect(narrow.locator('.ib-l1 :is(.ib-c, .ib-badge, [data-wait-step])')).toHaveCount(0);
  // The hover's Mark read sits on line 1 and stops above line 2, and the row keeps its height.
  const before = await narrow.evaluate((r) => r.getBoundingClientRect().height);
  await narrow.locator('.ib-l1 .ib-p').hover();
  await expect(page.locator(`.ib-rw[data-row="${world.holding}"] [data-row-mark-read]`)).toBeVisible();
  const clearance = await page.evaluate((id) => {
    const rw = document.querySelector(`.ib-rw[data-row="${id}"]`)!;
    return rw.querySelector('.ib-l2')!.getBoundingClientRect().top - rw.querySelector('[data-row-mark-read]')!.getBoundingClientRect().bottom;
  }, world.holding);
  expect(clearance).toBeGreaterThanOrEqual(0);
  expect(await narrow.evaluate((r) => r.getBoundingClientRect().height)).toBe(before);
  await page.mouse.move(5, 5);
  const rows = await page.evaluate(`[...document.querySelectorAll('.ib-nrow')].map((r) => ({ id: r.dataset.threadId, top: (${topLines.toString()})(r), l3: (${lineThree.toString()})(r.querySelector(':scope > .ib-l3') ?? r.querySelector(':scope > .ib-l2 > .ib-lend')) }))`) as { id: string; top: ReturnType<typeof topLines>; l3: ReturnType<typeof lineThree> }[];
  expect(rows.length).toBeGreaterThanOrEqual(5);
  for (const r of rows) {
    expectLineThree(r.l3, r.id);
    expect(r.top.line1, `row ${r.id}`).toEqual(['ib-from', 'ib-t']);
    expect(r.top.from, `row ${r.id}`).toEqual(['ib-p', 'ib-atiles']);
    expect(r.top.marksBefore, `row ${r.id}: the tiles come before the project`).toBe(true);
    expect(r.top.projectLines, `row ${r.id}: the project wrapped`).toBe(1);
    expect(r.top.marksInside, `row ${r.id}: the marks leave the row`).toBe(true);
    expect(r.top.timeWhole && r.top.timeEnd <= 0.5, `row ${r.id}: the time ends line 1 whole`).toBe(true);
    expect(r.top.titleCut, `row ${r.id}: the title is cut`).toBe(false);
    expect(r.top.titleInside, `row ${r.id}: the title leaves the row`).toBe(true);
  }
  // The preview, then ?N, filled, at the far right.
  expect(rows.find((r) => r.id === world.stopped)!.l3.order).toEqual(['preview', 'count']);
  await expect(page.locator(`.ib-nrow[data-thread-id="${world.stopped}"] .ib-l3 > .ib-qn`)).toHaveAttribute('data-wait-step', 'stop');
  // The card opens on the filled mark, which the hover action (on line 1) never covers.
  await hoverBadge(page, world.holding);
  await page.mouse.move(5, 5);
  // No name, nothing to count: the subject is the title, and there is no line 3.
  expect(rows.find((r) => r.id === world.news)!.l3.order).toEqual([]);
  // No name and no preview, one question: two lines, ?1 at the end of the title's line (no line 3).
  expect(rows.find((r) => r.id === world.lone)!.l3.order).toEqual(['count']);
  // Two agents: two 20 px tiles before the project, the second over the first by 5 px, one name for both.
  const pair = await page.locator(`.ib-nrow[data-thread-id="${world.pair}"] .ib-l1 .ib-atiles > .ib-atile`).evaluateAll((marks) => marks.map((m) => m.getBoundingClientRect().toJSON() as DOMRect));
  expect(pair.length).toBe(2);
  for (const m of pair) expect(Math.round(m.width)).toBe(20);
  expect(Math.round(pair[0]!.right - pair[1]!.left)).toBe(5);
  // No cut (the owner, 2026-10-31), and each logo whole: at its right edge, where the next tile reaches, it is on top.
  const logos = await page.locator(`.ib-nrow[data-thread-id="${world.pair}"] .ib-l1 .ib-atiles > .ib-atile`).evaluateAll((tiles) =>
    tiles.map((t) => {
      const logo = t.querySelector('.ib-mk')!.getBoundingClientRect();
      return { cut: getComputedStyle(t).maskImage !== 'none', whole: document.elementFromPoint(logo.right - 0.5, (logo.top + logo.bottom) / 2)?.closest('.ib-atile') === t };
    }),
  );
  expect(logos).toEqual([{ cut: false, whole: true }, { cut: false, whole: true }]);
  await expect(page.locator(`.ib-nrow[data-thread-id="${world.pair}"] .ib-atiles`)).toHaveAttribute('aria-label', 'Claude Code and Pi');
  // The long row at the column's narrowest (380 px): the long project stays on one line after both tiles (cut with
  // "…" when it must); the long name wraps on line 2, whole; the preview is cut first on line 3, and ?2 is whole.
  const long = rows.find((r) => r.id === world.long)!;
  expect(long.top.projectLines).toBe(1);
  expect(long.top.marksDrawn).toBe(2);
  expect(long.top.marksName).toBe('OpenCode and Pi');
  expect(long.top.title).toBe('ledger-migration-dry-run-before-the-q3-close-and-audit');
  expect(long.top.titleLines).toBeGreaterThan(1);
  expect(long.l3.previewCut).toBe(true);
  // On hover the action covers line 1's right end; the row keeps its height, and line 2 starts below the action.
  const longRow = page.locator(`.ib-nrow[data-thread-id="${world.long}"]`);
  const longHeight = await longRow.evaluate((r) => r.getBoundingClientRect().height);
  await longRow.locator('.ib-l2').hover();
  await expect(page.locator(`.ib-rw[data-row="${world.long}"] .ib-ract`)).toBeVisible();
  const cover = await page.locator(`.ib-rw[data-row="${world.long}"]`).evaluate((rw) => ({
    height: rw.querySelector('.ib-nrow')!.getBoundingClientRect().height,
    clearance: rw.querySelector('.ib-l2')!.getBoundingClientRect().top - rw.querySelector('.ib-ract')!.getBoundingClientRect().bottom,
  }));
  expect(cover.height).toBe(longHeight);
  expect(cover.clearance).toBeGreaterThanOrEqual(0);
  await page.mouse.move(5, 5);
  await shot(page, 'beside-thread');
  await page.keyboard.press('Shift');
  await narrow.focus();
  await expect(card(page)).toBeVisible();
  await shot(page, 'beside-thread-card', async () => {
    await page.keyboard.press('Shift');
    await narrow.focus();
    await expect(card(page)).toBeVisible();
  });
  // Escape closes the card, keeps focus on the row and leaves the thread open; the next Escape closes the thread.
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await expect(narrow).toBeFocused();
  await page.waitForTimeout(300);
  expect(page.url()).toContain(`#thread=${world.stopped}`);
  await expect(page.locator('section.ib-pane')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(new RegExp(`thread=${world.stopped}`));
});

// The owner, 2026-12-05: a row showing just its title "needs to fit on two lines", never a third line for its counts,
// and the list not "weird and staggered". Its off-screen estimate is its height, so scrolling never jumps.
test('beside an open thread with Grey line "None": every row two lines and one height, the marks at the end of the title\'s line, the estimate its height', async () => {
  const { page } = world;
  const health = (await (await fetch(new URL('/api/inbox/health', world.url))).json()) as { serverSession: string };
  const rows = async (look: string[]) => {
    const res = await fetch(new URL('/api/inbox/settings', world.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: look, serverSession: health.serverSession }) });
    expect(res.ok, `settings: ${res.status}`).toBe(true);
  };
  try {
    await rows(['smallNames', 'hidePreview']);
    await page.goto('about:blank');
    await page.goto(`${world.url}#thread=${world.stopped}`);
    await expect.poll(() => page.evaluate(`document.querySelectorAll('.ib-lbody .ib-nrow').length > 4 && document.querySelectorAll('.ib-lbody .ib-nrow .ib-pv').length === 0`)).toBe(true);
    // The rows skip paint until laid out (content-visibility): give the browser a frame or two.
    await page.waitForTimeout(600);
    const drawn = (await page.evaluate(`[...document.querySelectorAll('.ib-lbody .ib-rw:has(> .ib-nrow)')].filter((rw) => rw.getBoundingClientRect().height > 0).map((rw) => {
      const r = rw.querySelector(':scope > .ib-nrow');
      const title = r.querySelector(':scope > .ib-l2 > .ib-title');
      const count = r.querySelector('.ib-qn');
      const box = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
      return { id: r.dataset.threadId, height: rw.getBoundingClientRect().height, estimate: parseFloat(getComputedStyle(rw).containIntrinsicHeight.replace('auto', '')), line3: !!r.querySelector(':scope > .ib-l3'), title: box(title), titleLines: title ? Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)) : 0, count: box(count), countLine: count ? count.closest('.ib-lend, .ib-l1, .ib-l2, .ib-l3')?.className.split(' ')[0] : null };
    })`)) as { id: string; height: number; estimate: number; line3: boolean; title: DOMRect | null; titleLines: number; count: DOMRect | null; countLine: string | null }[];
    expect(drawn.length).toBeGreaterThanOrEqual(5);
    expect(new Set(drawn.map((r) => Math.round(r.height * 10) / 10)).size, `one height: ${JSON.stringify(drawn.map((r) => [r.id, r.height]))}`).toBe(1);
    for (const r of drawn) {
      expect(r.line3, `row ${r.id}: a line 3`).toBe(false);
      expect(r.titleLines, `row ${r.id}: the title on one line`).toBe(1);
      expect(Math.abs(r.estimate - r.height), `row ${r.id}: the estimate ${r.estimate} for a ${r.height} px row`).toBeLessThanOrEqual(1);
      if (!r.count) continue;
      // ?N ends the title's line: right of the title, level with it.
      expect(r.countLine, `row ${r.id}`).toBe('ib-lend');
      expect(r.count.left, `row ${r.id}: the count right of the title`).toBeGreaterThanOrEqual(r.title!.right - 0.5);
      const mid = (r.count.top + r.count.bottom) / 2;
      expect(mid >= r.title!.top - 2 && mid <= r.title!.bottom + 2, `row ${r.id}: the count on the title's line`).toBe(true);
    }
    expect(drawn.some((r) => r.count), 'a row with a count').toBe(true);
  } finally {
    await rows(['smallNames']);
  }
});

test('an iPhone (WebKit): the marks only, no card; three lines, the agents\' tiles and the project, the title, then the preview and ?N', async () => {
  let own: Browser | null = null;
  try {
    own = await webkit.launch({ args: [] });
    for (const scheme of ['light', 'dark'] as const) {
      const context = await own.newContext({ ...devices['iPhone 15'], colorScheme: scheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(world.url);
      const row = page.locator(`.ib-mrow[data-thread-id="${world.holding}"]`);
      await expect(row.locator('.ib-qn[data-wait-step="hold"] .ib-sr')).toHaveText('Holding up work: 1 question');
      // The rows skip paint until laid out (content-visibility): give WebKit a frame or two.
      await page.waitForTimeout(600);
      const rows = await page.evaluate(`[...document.querySelectorAll('.ib-mrow')].map((r) => ({ id: r.getAttribute('data-thread-id'), lines: [...r.children].filter((c) => !c.classList.contains('ib-sr')).map((c) => c.className), top: (${topLines.toString()})(r), l3: (${lineThree.toString()})(r.querySelector(':scope > .ib-m3')) }))`) as { id: string; lines: string[]; top: ReturnType<typeof topLines>; l3: ReturnType<typeof lineThree> }[];
      expect(rows.length).toBeGreaterThanOrEqual(5);
      for (const r of rows) {
        expect(r.lines, `row ${r.id}`).toEqual(['ib-m1', 'ib-m2', 'ib-m3']);
        expect(r.top.line1, `row ${r.id}`).toEqual(['ib-from', 'ib-t']);
        expect(r.top.from, `row ${r.id}`).toEqual(['ib-p', 'ib-atiles']);
        expect(r.top.marksBefore && r.top.marksInside, `row ${r.id}: the tiles come before the project, inside the row`).toBe(true);
        expect(r.top.projectLines, `row ${r.id}: the project wrapped`).toBe(1);
        expect(r.top.titleInside, `row ${r.id}: the title stays inside the row`).toBe(true);
        expect(r.top.titleLines, `row ${r.id}: one title line`).toBe(1);
        if (r.top.titleCut) expect(r.top.titleOverflow).toBe('ellipsis');
        expectLineThree(r.l3, r.id);
      }
      // A row with no preview: its count at the right end of the title's line, level with it, never alone on a line
      // of its own under the title.
      const lone = (await page.evaluate(`(() => {
        const r = document.querySelector('.ib-mrow[data-thread-id="${world.lone}"]');
        const box = (el) => el.getBoundingClientRect().toJSON();
        return { title: box(r.querySelector(':scope > .ib-m2')), count: box(r.querySelector(':scope > .ib-m3 > .ib-qn')), preview: !!r.querySelector('.ib-pv') };
      })()`)) as { title: DOMRect; count: DOMRect; preview: boolean };
      expect(lone.preview, 'the lone row has no preview').toBe(false);
      expect(lone.count.left, 'the count beside the title').toBeGreaterThanOrEqual(lone.title.right - 0.5);
      const mid = (lone.count.top + lone.count.bottom) / 2;
      expect(mid >= lone.title.top && mid <= lone.title.bottom, `the count on the title's line: ${JSON.stringify(lone)}`).toBe(true);
      // The long row: its preview is cut, the count is whole; its project is cut on one line, after both tiles.
      const long = rows.find((r) => r.id === world.long)!;
      expect(long.l3.previewCut).toBe(true);
      expect(long.top.projectCut).toBe(true);
      expect(long.top.marksDrawn).toBe(2);
      await row.locator('.ib-qn').tap();
      await page.waitForTimeout(400);
      await expect(card(page)).toHaveCount(0);
      await page.goto(world.url);
      await expect(page.locator(`.ib-mrow[data-thread-id="${world.stopped}"] .ib-qn`)).toHaveAttribute('data-wait-step', 'stop');
      await expect(page.locator(`.ib-mrow[data-thread-id="${world.stopped}"]`)).toBeVisible();
      // The rows skip paint until laid out (content-visibility): give WebKit a frame or two.
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(proofDir, `iphone-${scheme}.png`) });
      await context.close();
    }
  } finally {
    await own?.close();
  }
});

test('an iPhone in other row looks: a row with no preview keeps its marks beside the line above it; time under the preview keeps them on their own lines', async () => {
  const health = (await (await fetch(new URL('/api/inbox/health', world.url))).json()) as { serverSession: string };
  const rows = async (look: string[]) => {
    const res = await fetch(new URL('/api/inbox/settings', world.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: look, serverSession: health.serverSession }) });
    expect(res.ok, `settings: ${res.status}`).toBe(true);
  };
  /** A phone row: what its marks sit beside (the agents and project line, the letter mark wrapper, or the title), its count and book and their lines, and whether it is the two-column row. */
  const measure = (id: string) => `(() => {
    const r = document.querySelector('.ib-mrow[data-thread-id="${id}"]');
    if (!r) return null;
    const box = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
    const beside = r.querySelector(':scope > .ib-m1-lead') ?? r.querySelector(':scope > .ib-lm-tt') ?? r.querySelector(':scope > .ib-m2');
    const count = r.querySelector('.ib-qn');
    const book = r.querySelector('[data-guide-mark]');
    return { grid: getComputedStyle(r).display === 'grid', beside: box(beside), count: box(count), countLine: count ? count.parentElement.className.split(' ')[0] : null, book: box(book), bookLine: book ? book.parentElement.className.split(' ')[0] : null, preview: !!r.querySelector('.ib-pv') };
  })()`;
  type Row = { grid: boolean; beside: DOMRect; count: DOMRect; countLine: string; book: DOMRect | null; bookLine: string | null; preview: boolean };
  const pv = `document.querySelectorAll('.ib-mrow .ib-pv').length`;
  const lk = (c: string) => `!!document.querySelector('.ib-listcol.${c}')`;
  const own = await webkit.launch({ args: [] });
  try {
    const context = await own.newContext({ ...devices['iPhone 15'], colorScheme: 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    /**
     * Show a look and wait until the list draws it: the look is read after the page loads (a page first paints the one
     * it had), so `ready` is something only this look draws, never a fixed wait.
     */
    const show = async (options: string[], ready: string) => {
      await rows(options);
      await page.goto('about:blank');
      await page.goto(world.url);
      await expect.poll(() => page.evaluate(ready), { message: `the look ${options}` }).toBe(true);
    };
    const LOOKS: [string, string[], string, string[]][] = [
      // [the look, its options, what only it draws, the rows with no preview in it]
      ['Thread name first', ['smallNames', 'titleFirst'], `${lk('ib-lk-tfirst')} && !${lk('ib-lk-tbelow')} && ${pv} > 0`, [world.lone]],
      ['Grey line under the name: None', ['smallNames', 'hidePreview'], `${lk('ib-lk-small')} && !!document.querySelector('.ib-mrow') && !${lk('ib-lk-tfirst')} && !${lk('ib-lk-tbelow')} && ${pv} === 0 && !document.querySelector('.ib-lm-tt')`, [world.lone, world.holding, world.guided]],
      ['Letter marks, Inline', ['smallNames', 'marksThreads', 'markInline'], `!${lk('ib-lk-tfirst')} && ${pv} > 0 && !!document.querySelector('.ib-mrow .ib-lm-tt')`, [world.lone]],
    ];
    for (const [look, options, ready, ids] of LOOKS) {
      await show(options, ready);
      for (const id of ids) {
        const name = `${look}: row ${id}`;
        await expect.poll(async () => ((await page.evaluate(measure(id))) as Row | null)?.grid, { message: `${name}: the marks beside the line above` }).toBe(true);
        const r = (await page.evaluate(measure(id))) as Row;
        expect(r.preview, `${name}: no preview`).toBe(false);
        expect(r.count.left, `${name}: the count right of that line`).toBeGreaterThanOrEqual(r.beside.right - 0.5);
        const mid = (r.count.top + r.count.bottom) / 2;
        expect(mid >= r.beside.top && mid <= r.beside.bottom, `${name}: the count on that line: ${JSON.stringify(r)}`).toBe(true);
        if (r.book) expect(r.bookLine, `${name}: the book with the count`).toBe(r.countLine);
      }
    }
    // Time under the preview: the row's end is on the time's own line, so nothing moves up. With Grey line None too, a
    // guided review's book has its line 3 to itself: it stays there, never alone beside the title above its count.
    await show(['smallNames', 'timeBelow', 'hidePreview'], `${lk('ib-lk-tbelow')} && ${pv} === 0`);
    const guided = (await page.evaluate(measure(world.guided))) as Row;
    expect(guided.grid, `time under the preview: the guided row keeps its lines: ${JSON.stringify(guided)}`).toBe(false);
    expect(guided.bookLine, 'time under the preview: the book on its line 3').toBe('ib-m3');
    expect(guided.countLine, "time under the preview: the count on the time's line").toBe('ib-m4');
    expect(guided.book!.top, 'time under the preview: the book above the time line').toBeLessThan(guided.count.top);
    await show(['smallNames', 'timeBelow'], `${lk('ib-lk-tbelow')} && ${pv} > 0`);
    const lone = (await page.evaluate(measure(world.lone))) as Row;
    expect(lone.grid, 'time under the preview: the lone row keeps its lines').toBe(false);
    expect(lone.countLine, "time under the preview: the lone row's count on the time's line").toBe('ib-m4');
  } finally {
    await rows(['smallNames']);
    await own.close();
  }
});

test('a small phone (320, 360): the preview gives way first; ?N stays whole; the title uses one line; a long project is cut on one line after its tiles, never dropped', async () => {
  const own = await webkit.launch({ args: [] });
  try {
    for (const width of [320, 360]) {
      const context = await own.newContext({ ...devices['iPhone 15'], viewport: { width, height: 1600 }, colorScheme: 'light', reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(world.url);
      const row = page.locator(`.ib-mrow[data-thread-id="${world.guided}"]`);
      await row.scrollIntoViewIfNeeded();
      await expect(row.locator('.ib-m3 > [data-guide-mark]')).toBeVisible();
      await expect(row.locator('.ib-qn')).toHaveAttribute('data-wait-step', 'hold');
      // The rows skip paint until laid out (content-visibility): give WebKit a frame or two.
      await page.waitForTimeout(600);
      const l3 = (await page.evaluate(`(${lineThree.toString()})(document.querySelector('.ib-mrow[data-thread-id="${world.guided}"] .ib-m3'))`)) as ReturnType<typeof lineThree>;
      expectLineThree(l3, `${world.guided} at ${width}`);
      // The preview is what gives way; it keeps a readable width, never a sliver.
      expect(l3.preview!.width, `at ${width}`).toBeGreaterThanOrEqual(40);
      // The long project (44 characters, no space) stays on one line inside the row, cut with "…", after both
      // tiles. The long name ends with an ellipsis on line 2.
      const longRow = page.locator(`.ib-mrow[data-thread-id="${world.long}"]`);
      await longRow.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const top = (await page.evaluate(`(${topLines.toString()})(document.querySelector('.ib-mrow[data-thread-id="${world.long}"]'))`)) as ReturnType<typeof topLines>;
      expect(top.projectCut, `at ${width}`).toBe(true);
      expect(top.projectLines, `at ${width}`).toBe(1);
      expect(top.marksDrawn, `at ${width}`).toBe(2);
      expect(top.marksBefore && top.marksInside, `at ${width}: the tiles come before the project, inside the row`).toBe(true);
      expect(top.timeWhole && top.timeEnd <= 0.5, `at ${width}: the time ends line 1 whole`).toBe(true);
      expect(top.titleCut, `at ${width}`).toBe(true);
      expect(top.titleOverflow).toBe('ellipsis');
      await expect(longRow).toHaveAccessibleName(/ledger-migration-dry-run-before-the-q3-close-and-audit/);
      expect(top.titleInside, `at ${width}`).toBe(true);
      expect(top.titleLines, `at ${width}`).toBe(1);
      expect(await longRow.evaluate((r) => r.scrollWidth <= r.clientWidth + 0.5), `at ${width}: the row spills`).toBe(true);
      await page.screenshot({ path: join(proofDir, `phone-${width}.png`) });
      await context.close();
    }
  } finally {
    await own.close();
  }
});

// Last, so its threads change no test above.
test('desktop, rows whose count has words (a draft, Undelivered) or open action items (the box pill): the full words, aligned counts and extra subject room without words; beside a thread the short forms and the pill', async () => {
  const { page } = world;
  const deploy = scratchProject(world.src, 'deploy-app');
  const claude = world.agents[0]!;
  const action = [':::action', 'Approve the production deploy on Vercel', 'The build passed every check.', '', 'Stopped: the release cannot go out until it is approved', ':::'].join('\n');
  // Use the same long subject with and without a badge, and a long named thread with a preview.
  const subject = 'Prepare the preview channel for the production deploy before the release freeze and notify the support team';
  const plain = await claude.send({ project_path: deploy, subject, body: 'The release build passed.' });
  const blocked = await claude.send({ project_path: deploy, subject, body: action });
  const longName = 'Review the international storefront checkout experience with the release team before enabling the payment migration';
  const preview = await claude.send({ project_path: deploy, thread: longName, subject: 'Payment migration', body: 'The rollout checklist is ready.' });
  const one = await claude.send({ project_path: deploy, subject: 'Approve the deploy', thread: 'prod-deploy', body: action });
  const both = await claude.send({ project_path: deploy, subject: 'Deploy and a name', thread: 'release-name', body: [action, '', ':::question', 'Call it 4.2 or 5.0?', '', '- [ ] 4.2', '- [ ] 5.0', ':::'].join('\n') });
  // A draft and replies waiting on a busy agent (14 minutes, and 1,500: stuck overnight, review D1), put on rows the
  // server sent: each needs a live session or the window's own reply box to arise for real
  // (tests/e2e/inbox-undelivered.spec.ts, inbox-replaced.spec.ts).
  const waitFor = (min: number) => ({ kind: 'reply', state: 'queued', reason: 'working', send_now: false, message_id: 'msg_waiting', at: null, host: 'claude-code', name: 'Claude Code', waiting_since: new Date(Date.now() - min * 60_000).toISOString(), steerable: false, auto_send_at: null });
  await page.route('**/api/inbox/threads?archived=exclude*', async (route) => {
    // Asked without `since`, the whole list: an answer of changed rows has no sections to put these on.
    const response = await route.fetch({ url: route.request().url().replace(/&since=[^&]*/, '') });
    const model = (await response.json()) as { sections: { threads: Record<string, unknown>[] }[] };
    for (const row of model.sections.flatMap((s) => s.threads)) {
      if (row.thread_id === world.news) row.unsent = { reply_at: new Date().toISOString(), picks: 2, comments: 3 };
      if (row.thread_id === world.pair) row.delivery = waitFor(14);
      if (row.thread_id === world.long) row.delivery = waitFor(1500);
    }
    await route.fulfill({ response, json: model });
  });
  // The full words in a row's name (a draft's "·" is not read: "Draft Your reply, …").
  const named = (full: RegExp) => new RegExp(full.source.slice(1, -1).replace(' · ', ' (?:· )?'));
  // Open action items are no words (approval "inbox-row-action-icon", 2026-10-29): the box pill, beside `?N`, in the
  // open counts' column before the time. [row, its pill's number, its `?N` (0: none), the row's name]
  const counted: [string, number, number, RegExp][] = [
    // Their action item says `Stopped:`: the box is the red tint pill and says so (approval "inbox-question-mark").
    [one.thread_id as string, 1, 0, /Stopped on you: 1 action item/],
    [both.thread_id as string, 1, 1, /Stopped on you: 1 action item 1 question/],
  ];
  // [row, the two-line row's short form, the wide row's full words, what a waiting row says aloud instead of them]
  const expected: [string, RegExp, RegExp, RegExp?][] = [
    [world.news, /^Draft$/, /^Draft · Your reply, 2 picks, 3 comments$/],
    [world.pair, /^Undelivered 1[45]m$/, /^Undelivered 1[45] min$/, /^Waiting 1[45] minutes$/],
    [world.long, /^Undelivered 1d$/, /^Undelivered 1 day$/, /^Waiting 1 day$/],
  ];
  try {
    // A list of 1150 px or more (1440, a 1192 px list; the owner, 2026-10-29): the full words and a blocked row's
    // words (`WIDE_ROW_WAIT_WORDS`), drawn and read as they are. A wide list under that (1000 and 900 px) keeps
    // option A: the short forms in up to 124 px, the marks alone, the full words in the row's name.
    // Below 900 px of list space the title has its own line. A clipped name still has a tooltip.
    await page.setViewportSize({ width: 1135, height: 900 });
    await page.goto(world.url);
    const narrow = page.locator(`.ib-nrow[data-thread-id="${preview.thread_id}"]`);
    await expect(narrow.locator('.ib-pv')).toBeVisible();
    const name = narrow.locator('.ib-title');
    await expect(name).toHaveText(longName);
    expect(await name.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeCloseTo(1, 1);
    await page.setViewportSize({ width: 1024, height: 900 });
    await name.hover();
    await expect(page.locator('[data-pn-tooltip]:not([data-closed])').filter({ hasText: longName }).first()).toBeVisible();
    await page.mouse.move(5, 5);
    // Titles use all the space up to the first mark. Counts and time still end on common edges.
    for (const viewport of [1440, 1386, 1385, 1248, 1148, 1136]) {
      const full = viewport >= 1386;
      await page.setViewportSize({ width: viewport, height: 900 });
      await page.goto(world.url);
      for (const [id, short, words, spoken] of expected) {
        const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
        const drawn = row.locator('.ib-cw > .ib-c > .ib-cs');
        await expect(drawn).toHaveText(full ? words : short);
        await expect(drawn).toBeVisible();
        if (spoken) await expect(row.locator('.ib-cw .ib-sr')).toHaveText(spoken);
        else if (full) await expect(row.locator('.ib-cw > .ib-c > [aria-hidden="true"], .ib-cw .ib-sr')).toHaveCount(0);
        if (!full) expect(await row.locator('.ib-cw > .ib-c').evaluate((c) => c.getBoundingClientRect().width)).toBeLessThanOrEqual(124.5);
        await expect(row).toHaveAccessibleName(named(spoken ?? words));
      }
      for (const [id, actions, questions, name] of counted) {
        const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
        await expect(row.locator('.ib-cw')).toHaveText('');
        await expect(row.locator('.ib-cq > [data-action-count]')).toHaveAttribute('data-action-count', String(actions));
        await expect(row.locator('.ib-cq > [data-action-count]')).toHaveAttribute('data-wait-step', 'stop');
        await expect(row.locator('.ib-cq > .ib-qn')).toHaveCount(questions);
        await expect(row).toHaveAccessibleName(name);
      }
      for (const message of [plain, blocked, preview]) {
        const row = page.locator(`.ib-row[data-thread-id="${message.thread_id}"]`);
        await expect(row.locator('.ib-title')).toBeVisible();
        await expect(row.locator('[data-action-count]')).toHaveCount(message === blocked ? 1 : 0);
        const fit = await row.evaluate((el) => {
          const title = el.querySelector('.ib-title')!;
          const box = title.getBoundingClientRect();
          // Measure to the actual first mark, not its (possibly empty) grid track.
          const marks = [...el.querySelectorAll('.ib-cw > *, .ib-bcol > *, .ib-cq > *, .ib-t')]
            .map((part) => part.getBoundingClientRect()).filter((r) => r.width > 1);
          return {
            gap: Math.min(...marks.map((r) => r.left)) - box.right,
            lines: box.height / parseFloat(getComputedStyle(title).lineHeight),
            clipped: title.scrollWidth > title.clientWidth,
            overflow: getComputedStyle(title).textOverflow,
          };
        });
        expect(fit.lines).toBeCloseTo(1, 1);
        if (viewport <= 1248) expect(fit.clipped).toBe(true);
        expect(fit.overflow).toBe('ellipsis');
        if (fit.clipped) expect(fit.gap, `space before the first mark at ${viewport}`).toBeCloseTo(10, 0);
      }
      if (full) await expect(page.locator('.ib-row .ib-bwords').first()).toBeVisible();
      else await expect(page.locator('.ib-row .ib-bwords')).toHaveCount(0);
      const layout = await page.evaluate(() => ({
        list: document.querySelector('.ib-lbody')!.clientWidth,
        rows: [...document.querySelectorAll<HTMLElement>('.ib-row')].map((r) => {
          const box = (sel: string) => r.querySelector(sel)!.getBoundingClientRect();
          const pill = r.querySelector('.ib-cw [data-undelivered]')?.getBoundingClientRect();
          return {
            id: r.dataset.threadId,
            countsRight: r.querySelector('.ib-cq > *') ? Math.round(box('.ib-cq').right) : null,
            timeRight: Math.round(box('.ib-t').right),
            subj: Math.round(box('.ib-subj').left),
            subjWidth: box('.ib-subj').width,
            gap: box('.ib-cw').left - box('.ib-subj').right,
            others: Math.max(...['.ib-from', '.ib-cw', '.ib-bcol', '.ib-cq', '.ib-t'].map((sel) => box(sel).width)),
            // The Undelivered pill itself, not just its slot (review D1): inside its column, clear of the badge column.
            pill: pill ? pill.left >= box('.ib-cw').left - 0.5 && pill.right <= box('.ib-cw').right + 0.5 && pill.right <= box('.ib-bcol').left : null,
          };
        }),
      }));
      const where = `at ${viewport}px (a ${layout.list} px list)`;
      expect(layout.list, where).toBeGreaterThanOrEqual(full ? 1150 : 900);
      if (!full) expect(layout.list, where).toBeLessThan(1150);
      expect(layout.rows.length).toBeGreaterThanOrEqual(9);
      expect(new Set(layout.rows.map((g) => g.timeRight)).size, where).toBe(1);
      expect(new Set(layout.rows.map((g) => g.countsRight).filter((right) => right !== null)).size, where).toBe(1);
      expect(new Set(layout.rows.map((g) => g.subj)).size).toBe(1);
      for (const g of layout.rows) {
        expect(g.gap, `the subject clears the words ${where}`).toBeCloseTo(10, 0);
        expect(g.subjWidth, `the subject is the widest column ${where}`).toBeGreaterThan(g.others);
        if (g.pill !== null) expect(g.pill, `${g.id}: the pill stays in its column ${where}`).toBe(true);
      }
    }
    // Hover: the action covers the time and the marks; the project with its agents' marks and the words stay.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(world.url);
    const bare = page.locator(`.ib-row[data-thread-id="${plain.thread_id}"]`);
    await bare.locator('.ib-title').hover();
    const controls = page.locator(`.ib-rw[data-row="${plain.thread_id}"] .ib-racts`);
    await expect(controls).toBeVisible();
    expect(await bare.locator('.ib-title').evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(await controls.evaluate((el) => el.getBoundingClientRect().left));
    const stopped = page.locator(`.ib-row[data-thread-id="${world.stopped}"]`);
    await stopped.locator('.ib-subj').hover();
    await expect(page.locator(`.ib-rw[data-row="${world.stopped}"] .ib-ract`)).toBeVisible();
    const shown = await stopped.evaluate((r) => Object.fromEntries(['.ib-ags', '.ib-bcol', '.ib-cq', '.ib-t'].map((sel) => [sel, getComputedStyle(r.querySelector(sel)!).visibility])));
    expect(shown).toEqual({ '.ib-ags': 'visible', '.ib-bcol': 'visible', '.ib-cq': 'hidden', '.ib-t': 'hidden' });
    await page.mouse.move(5, 5);
    await shot(page, 'desktop-words');

    // One project's list under 900 px keeps the wide row, with the short forms in their 124 px column, so the
    // subject keeps its room (tests/e2e/inbox-guides.spec.ts measures it with a long thread name).
    const projects = (await (await page.request.get(`${world.url}api/inbox/projects`)).json()).projects as { id: string; name: string }[];
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.goto(`${world.url}#project=${projects.find((p) => p.name === 'deploy-app')!.id}`);
    await expect.poll(() => page.locator('.ib-lbody').evaluate((el) => el.clientWidth)).toBeLessThan(900);
    for (const [id, actions] of counted) {
      const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
      await expect(row.locator('.ib-cq > [data-action-count]')).toHaveAttribute('data-action-count', String(actions));
      await expect(row.locator('.ib-cfull, .ib-bwords')).toHaveCount(0);
      expect(await row.locator('.ib-cw').evaluate((c) => c.getBoundingClientRect().width)).toBeLessThanOrEqual(124.5);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Beside a thread (the 380 px list): the short form (approval "inbox-row-byline", option A) ends line 3 in at
    // most 124 px, the Undelivered pill whole inside it, and the preview keeps its room (the full "Draft · Your
    // reply, 2 picks, 3 comments" would leave it a sliver).
    await page.goto(`${world.url}#thread=${world.stopped}`);
    await expect(page.locator(`.ib-nrow[data-thread-id="${world.news}"] [data-draft-label]`)).toHaveText('Draft');
    // The open counts end line 3: the action pill, then `?N` when a question waits too, never cut.
    for (const [id, actions, questions, name] of counted) {
      const row = page.locator(`.ib-nrow[data-thread-id="${id}"]`);
      await expect(row).toHaveAccessibleName(name);
      const tail = await row.locator('.ib-l3').evaluate((l) => {
        const kids = [...l.children];
        const pill = l.querySelector<HTMLElement>(':scope > [data-action-count]')!;
        const lr = l.getBoundingClientRect();
        return {
          order: kids.slice(kids.indexOf(pill)).map((c) => (c === pill ? `action ${pill.dataset.actionCount}` : c.classList.contains('ib-qn') ? `?${(c as HTMLElement).dataset.openCount}` : c.className)),
          inside: kids.every((c) => c.getBoundingClientRect().right <= lr.right + 0.5),
        };
      });
      expect(tail.order, id).toEqual(questions ? [`action ${actions}`, `?${questions}`] : [`action ${actions}`]);
      expect(tail.inside, id).toBe(true);
    }
    for (const [id, short, full, spoken] of expected) {
      await expect(page.locator(`.ib-nrow[data-thread-id="${id}"]`)).toHaveAccessibleName(named(spoken ?? full));
      // A row with no preview (news) has no line 3: its words end the title's line.
      const line = await page.locator(`.ib-nrow[data-thread-id="${id}"] :is(.ib-l3, .ib-l2 > .ib-lend)`).evaluate((l) => {
        const words = l.querySelector(':scope > .ib-c')!;
        // The preview: a named thread's subject (an unnamed one's subject is its title, on line 2, whole).
        const subject = l.querySelector<HTMLElement>(':scope > .ib-pv');
        const pill = words.querySelector<HTMLElement>('[data-undelivered]');
        const text = pill?.querySelector<HTMLElement>('.ib-bwt');
        const lr = l.getBoundingClientRect();
        return {
          short: words.querySelector('.ib-cs')!.textContent,
          last: l.lastElementChild === words,
          wordsWidth: words.getBoundingClientRect().width,
          pill: pill ? { width: pill.getBoundingClientRect().width, inside: pill.getBoundingClientRect().right <= lr.right + 0.5, whole: text!.scrollWidth <= text!.clientWidth + 0.5 } : null,
          subject: subject ? subject.getBoundingClientRect().width : 0,
          whole: subject ? subject.scrollWidth <= subject.clientWidth + 0.5 : true,
          line: lr.width,
        };
      });
      expect(line.short, id).toMatch(short);
      expect(line.last, id).toBe(true);
      expect(line.wordsWidth, id).toBeLessThanOrEqual(124.5);
      if (line.pill) {
        expect(line.pill.width, `${id}: the pill fits the slot`).toBeLessThanOrEqual(124.5);
        expect(line.pill.inside, `${id}: the pill ends inside line 3`).toBe(true);
        expect(line.pill.whole, `${id}: the pill's words are whole`).toBe(true);
      }
      // Whole, or cut no shorter than 120 px.
      if (!line.whole) expect(line.subject, `${id}: the preview keeps its room in a ${line.line} px line`).toBeGreaterThanOrEqual(120);
    }
  } finally {
    await page.unroute('**/api/inbox/threads?archived=exclude*');
  }
  expect(world.errors).toEqual([]);
});
