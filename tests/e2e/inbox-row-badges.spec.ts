/**
 * The list rows' marks and their hover card (approvals "inbox-row-badges",
 * card A, and "inbox-question-mark", Take 3 "Fill steps"), proved in a real
 * browser against the compiled binary. Nothing is mocked: the binary runs
 * `plannotator inbox --background` under a temp PLANNOTATOR_DATA_DIR and HOME,
 * and agents write through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 *  - One question mark, `?N`, in the row's marks: one colour when the agent is stopped, another when it holds up
 *    work, a quiet one otherwise, never a fill; its words "Stopped on you: 2 questions", "Holding up work: 1
 *    question". A row of the full-width list also says "Stopped" / "Holds up 3" in words, after its title.
 *  - The one-line row: the project's picture and name, the title, how it stands in words, the marks, the time, with
 *    aligned title starts, mark ends and times. The title uses the available width up to the first word or mark.
 *  - Card A opens on a filled mark (and a full-width row's words) after the tooltip
 *    delay, and while the row has keyboard focus; a click's focus opens nothing.
 *  - Beside an open thread: the default is two lines, the title then the project and the marks. With the
 *    preview on (saved as Settings → Rows saves it) line 1 is the agents' tiles, the project and the time;
 *    line 2 is the thread's title, never cut (it wraps); line 3 is the grey preview, then how it stands. A long project
 *    stays on one line and ends in "…", after its tiles, never dropped.
 *  - An iPhone (WebKit): the marks only, no card, three lines with the preview on. On a 320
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
import { noonZone } from './noon-zone';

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

/** The new list's own look, the same chosen by the person (their icons and names stay), and the one with the preview. */
const NAME_FIRST = ['smallNames', 'titleFirst', 'projectPicture'];
const NAME_FIRST_CHOSEN = ['smallNames', 'hidePreview', 'titleFirst'];
const WITH_PREVIEW = ['smallNames'];

async function saveRows(look: string[]): Promise<void> {
  const health = (await (await fetch(new URL('/api/inbox/health', world.url))).json()) as { serverSession: string };
  const res = await fetch(new URL('/api/inbox/settings', world.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: look, serverSession: health.serverSession }) });
  expect(res.ok, `settings: ${res.status}`).toBe(true);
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
  const lone = await opencode.send({ project_path: docs, subject: 'Which store backs the page cache?', body: [':::question', 'Which store backs the page cache?', '', '- [ ] Redis', '- [ ] In memory', ':::'].join('\n') });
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
  const context = await browser.newContext({ timezoneId: noonZone(), viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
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

test('desktop: one question mark in the colour of its step, the state in words, the picture before the project, counts and times aligned', async () => {
  const { page } = world;
  await page.goto(world.url);
  // The question mark, in the row's marks: its number the open questions, its words the section's label and the count.
  // No triangle.
  const stop = page.locator(`.ib-row[data-thread-id="${world.stopped}"] .ib-marks > .ib-qn`);
  const hold = page.locator(`.ib-row[data-thread-id="${world.holding}"] .ib-marks > .ib-qn`);
  const open = page.locator(`.ib-row[data-thread-id="${world.pair}"] .ib-marks > .ib-qn`);
  await expect(stop).toHaveAttribute('data-wait-step', 'stop');
  await expect(stop).toHaveClass(/\bib-b-stop\b/);
  await expect(stop.locator('.ib-sr')).toHaveText('Stopped on you: 2 questions');
  await expect(hold).toHaveAttribute('data-wait-step', 'hold');
  await expect(hold).toHaveClass(/\bib-b-hold\b/);
  await expect(hold.locator('.ib-sr')).toHaveText('Holding up work: 1 question');
  await expect(open).toHaveAttribute('data-wait-step', 'open');
  await expect(open.locator('.ib-sr')).toHaveText('1 question');
  // Stopped, holding up work and neither are three colours, on no fill.
  const looks = await Promise.all([stop, hold, open].map((m) => m.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])));
  expect(new Set(looks.map(([color]) => color)).size).toBe(3);
  for (const [, fill] of looks) expect(fill).toBe('rgba(0, 0, 0, 0)');
  await expect(page.locator('.ib-row :is([data-row-badge], svg.ib-tri)')).toHaveCount(0);
  // The words, "Stopped" and "Holds up 3", whole, after the title.
  for (const [id, words] of [[world.stopped, 'Stopped'], [world.holding, 'Holds up 3']] as const) {
    const cell = page.locator(`.ib-row[data-thread-id="${id}"] .ib-w-head > [data-wait-words]`);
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
  await expect(page.locator(`[id="${described}"]`)).toHaveText(/^Stopped\. Questions: .+ Stopped: The retry worker cannot ship without this\. .+ Holds up: The retry worker, The admin retry view\.$/);

  // Left to right: the project's picture and name, the title, the words, the marks and the time; every title starts on
  // one left edge, the marks and the times end on theirs, and each name follows its own picture by 8 px.
  const geometry = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ib-row')].map((r) => {
      const box = (sel: string) => r.querySelector(sel)!.getBoundingClientRect();
      const marks = r.querySelector('.ib-marks')?.getBoundingClientRect();
      const words = [...r.querySelectorAll('.ib-w-head > [data-wait-words], .ib-w-head > .ib-lend > *')].map((el) => {
        const c = getComputedStyle(el);
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, own: [c.backgroundColor, c.borderTopWidth, c.boxShadow, c.paddingLeft] };
      });
      return {
        id: r.dataset.threadId,
        cells: [...r.children].map((c) => c.className.split(' ')[0]),
        from: [...r.querySelector('.ib-from')!.children].map((c) => c.className.split(' ')[0]),
        agents: r.querySelector('[data-row-agents]')?.getAttribute('aria-label') ?? '',
        cell: box('.ib-w-proj').left,
        projectEnd: box('.ib-w-proj').right,
        picture: box('.ib-rwho').toJSON() as DOMRect,
        project: box('.ib-p').left,
        head: box('.ib-w-head').toJSON() as DOMRect,
        title: box('.ib-title').toJSON() as DOMRect,
        words,
        marks: marks ? { left: marks.left, right: marks.right } : null,
        time: { left: box('.ib-t').left, right: box('.ib-t').right },
      };
    }),
  );
  expect(geometry.length).toBeGreaterThanOrEqual(4);
  expect(geometry.some((g) => g.words.length > 0), 'a row with its state in words').toBe(true);
  expect(new Set(geometry.flatMap((g) => (g.marks ? [Math.round(g.marks.right)] : []))).size, 'counts align').toBe(1);
  expect(new Set(geometry.map((g) => Math.round(g.time.right))).size, 'times align').toBe(1);
  expect(new Set(geometry.map((g) => Math.round(g.title.left))).size, 'titles align').toBe(1);
  // One agent or two, the row says who, the last to write first.
  expect(geometry.map((g) => g.agents)).toEqual(expect.arrayContaining(['Pi and Claude Code', 'OpenCode']));
  for (const g of geometry) {
    expect(g.agents, `row ${g.id}: its agents are named`).not.toBe('');
    expect(g.cells.filter((c) => c !== 'ib-sr'), `row ${g.id}`).toEqual(['ib-w-proj', 'ib-w-head', ...(g.marks ? ['ib-marks'] : []), 'ib-t']);
    expect(g.from.slice(0, 2), `row ${g.id}`).toEqual(['ib-rwho', 'ib-p']);
    expect(Math.abs(g.picture.left - g.cell), `row ${g.id}: the picture starts the project's column`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(g.project - g.picture.right - 8), `row ${g.id}: the project 8px after its picture`).toBeLessThanOrEqual(0.5);
    expect(g.projectEnd, `row ${g.id}: the project ends before the title`).toBeLessThanOrEqual(g.title.left);
    // The words follow the title and stay in its cell, drawing nothing of their own (#5570's panel once made each a card).
    let end = g.title.right;
    for (const w of g.words) {
      expect(w.left, `row ${g.id}: the words clear what is before them`).toBeGreaterThanOrEqual(end);
      expect(w.own, `row ${g.id}: the words draw nothing of their own`).toEqual(['rgba(0, 0, 0, 0)', '0px', 'none', '0px']);
      end = w.right;
    }
    expect(end, `row ${g.id}: the words stay in the title's cell`).toBeLessThanOrEqual(g.head.right + 0.5);
    if (g.marks) {
      expect(g.marks.left, `row ${g.id}`).toBeGreaterThanOrEqual(g.head.right);
      expect(g.marks.right, `row ${g.id}`).toBeLessThanOrEqual(g.time.left);
    }
    expect(g.head.right, `row ${g.id}`).toBeLessThanOrEqual(g.time.left);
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
  await expect(stop.locator('.ib-wc-sub')).toHaveText('Questions');
  await expect(stop.locator('.ib-oc-why')).toHaveText(['Stopped: The retry worker cannot ship without this', 'Holds up: The retry worker, The admin retry view']);
  await expect(stop.locator('.ib-wc-foot')).toContainText('Claude Code');
  await shot(page, 'card-stopped', () => hoverBadge(page, world.stopped));

  await hoverBadge(page, world.holding);
  const hold = card(page);
  await expect(hold.locator('.ib-wc-h')).toHaveText('Holds up 3');
  await expect(hold.locator('.ib-oc-why')).toHaveText(['Holds up: The install page, The agent table, The screenshots']);
  await expect(hold.locator('.ib-wc-foot')).toContainText('OpenCode');
  await shot(page, 'card-holds', () => hoverBadge(page, world.holding));
  await page.mouse.move(5, 5);
  await expect(card(page)).toHaveCount(0);

  // A row that blocks nothing: its mark, beside the hover actions, opens the card, which reads the second question's words
  // and keeps the size it opened with.
  let letGo = () => {};
  const held = new Promise<void>((go) => (letGo = go));
  await page.route('**/api/inbox/decisions?*', async (route) => (await held, route.continue()));
  await page.locator(`.ib-row[data-thread-id="${world.long}"] .ib-qn`).hover();
  const open = card(page);
  await expect(open.locator('.ib-oc-wait')).toHaveCount(1);
  await open.evaluate(async (e) => { await Promise.allSettled((e.closest('[data-side]') ?? e).getAnimations({ subtree: true }).map((a) => a.finished)); });
  await expect.poll(async () => Number.isInteger((await open.boundingBox())!.width)).toBe(true);
  const before = await open.boundingBox();
  letGo();
  await expect(open.locator('[data-open-line]')).toHaveText(['Run the dry run on Friday?', 'Keep the old ledger?']);
  expect(await open.boundingBox()).toEqual(before);
  await page.unroute('**/api/inbox/decisions?*');
  await page.mouse.move(5, 5);
  await expect(card(page)).toHaveCount(0);
});

test("keyboard focus on the row opens the card; a click's focus does not", async () => {
  const { page } = world;
  await page.goto(world.url);
  await page.mouse.move(5, 5);
  const row = page.locator(`.ib-row[data-thread-id="${world.holding}"]`);
  // A key that moves focus first: the focus that follows is the person's own.
  await page.keyboard.press('Tab');
  await row.focus();
  expect(await row.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('.ib-wc-h')).toHaveText('Holds up 3');
  await shot(page, 'keyboard', async () => {
    await page.keyboard.press('Tab');
    await row.focus();
    await expect(card(page)).toBeVisible();
  });
  // Tab on: the card goes with the focus.
  await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(card(page)).toHaveCount(0);

  // Focus that comes back by itself, as the row's menu closes, opens none; the next step of the keyboard does.
  for (const id of [world.holding, world.long]) {
    const of = page.locator(`.ib-row[data-thread-id="${id}"]`);
    await of.locator('.ib-title').click({ button: 'right' });
    await expect(page.locator(`[data-row-menu="${id}"]`)).toBeVisible();
    await page.mouse.move(5, 5);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-row-menu]')).toHaveCount(0);
    await expect(of).toBeFocused();
    expect(await of.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
    await page.waitForTimeout(500);
    await expect(card(page)).toHaveCount(0);
    const first = await page.locator('.ib-row').first().getAttribute('data-thread-id') === id;
    await page.keyboard.press(first ? 'ArrowDown' : 'ArrowUp');
    await page.keyboard.press(first ? 'ArrowUp' : 'ArrowDown');
    await expect(of).toBeFocused();
    await expect(card(page)).toBeVisible();
  }
  await page.locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // A click on the row's project label: it focuses the row (and opens the thread), with no card.
  await page.locator(`.ib-row[data-thread-id="${world.stopped}"] .ib-p`).click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await expect(card(page)).toHaveCount(0);
});

/** A run of a row's marks (its line 3, or the marks before its time), read in the page: what is on it in order, and where its parts sit. */
function lineThree(line: Element) {
  const kids = [...line.children];
  const named = (c: Element) =>
    c.classList.contains('ib-qn') ? 'count' : c.matches('[data-action-count]') ? 'action' : c.classList.contains('ib-c') ? 'words' : c.classList.contains('ib-pv') ? 'preview' : c.matches('[data-guide-mark]') ? 'guide' : c.matches('[data-pin-mark]') ? 'pin' : c.matches('[data-wait-words]') ? 'waits' : c.className.split(' ')[0]!;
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

/** The run's order and geometry, the same on a three-line row and a phone row (approval "list-rows-mail-icons"). */
function expectLineThree(l: ReturnType<typeof lineThree>, id: string) {
  // Nothing to show: no line at all, never an empty strip.
  if (l.order.length === 0) {
    expect(l.shown, `row ${id}: an empty line is drawn`).toBe(false);
    return;
  }
  expect(l.shown, `row ${id}`).toBe(true);
  // The preview, when there is one, starts the line; then the book, the pin; the action box before the count, last.
  const parts = l.order.filter((p) => p !== 'preview');
  if (l.order.includes('preview')) {
    expect(l.order[0], `row ${id}`).toBe('preview');
    expect(Math.abs(l.previewLeft! - l.lineLeft), `row ${id}`).toBeLessThanOrEqual(0.5);
  }
  const rank = { guide: 0, pin: 1, waits: 2, words: 3, action: 3, count: 4 } as Record<string, number>;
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

test('beside an open thread with the preview on: the agents\' tiles, the project and the time on line 1; the title on line 2, never cut; the preview and ?N on line 3; the card on keyboard focus', async () => {
  const { page } = world;
  await saveRows(WITH_PREVIEW);
  await page.goto('about:blank');
  await page.goto(`${world.url}#thread=${world.stopped}`);
  const narrow = page.locator(`.ib-nrow[data-thread-id="${world.holding}"]`);
  await expect(narrow).toBeVisible();
  await expect(narrow.locator('.ib-pv')).toBeVisible();
  // Line 1: the agents' tiles and the project, the time; no mark.
  expect(await narrow.locator('.ib-l1 > *').evaluateAll((els) => els.map((e) => e.className.split(' ')[0]))).toEqual(['ib-from', 'ib-t']);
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
  // The preview, then ?N, at the far right.
  expect(rows.find((r) => r.id === world.stopped)!.l3.order).toEqual(['preview', 'count']);
  await expect(page.locator(`.ib-nrow[data-thread-id="${world.stopped}"] .ib-l3 > .ib-qn`)).toHaveAttribute('data-wait-step', 'stop');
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
  // "…" when it must); the long name wraps on line 2, whole; the preview is cut on line 3, and ?2 is whole.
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
  await page.keyboard.press('Tab');
  await narrow.focus();
  await expect(card(page)).toBeVisible();
  await shot(page, 'beside-thread-card', async () => {
    await page.keyboard.press('Tab');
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
// and the list not "weird and staggered".
test('beside an open thread with no preview: every row two lines, the marks at the right end of line 2, whichever comes first', async () => {
  const { page } = world;
  try {
    for (const look of [['smallNames', 'hidePreview'], NAME_FIRST_CHOSEN]) {
      await saveRows(look);
      await page.goto('about:blank');
      await page.goto(`${world.url}#thread=${world.stopped}`);
      await expect.poll(() => page.evaluate(`document.querySelectorAll('.ib-lbody .ib-nrow').length > 4 && document.querySelectorAll('.ib-lbody .ib-nrow .ib-pv').length === 0`)).toBe(true);
      // Give the browser a frame or two.
      await page.waitForTimeout(600);
      const drawn = (await page.evaluate(`[...document.querySelectorAll('.ib-lbody .ib-rw:has(> .ib-nrow)')].filter((rw) => rw.getBoundingClientRect().height > 0).map((rw) => {
        const r = rw.querySelector(':scope > .ib-nrow');
        const title = r.querySelector('.ib-title');
        const count = r.querySelector('.ib-qn');
        const box = (el) => (el ? el.getBoundingClientRect().toJSON() : null);
        return { id: r.dataset.threadId, height: rw.getBoundingClientRect().height, line3: !!r.querySelector(':scope > .ib-l3'), title: box(title), titleLines: title ? Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)) : 0, from: box(r.querySelector('.ib-l2-lead > .ib-from') ?? title), count: box(count), marks: count ? box(count.closest('.ib-marks, .ib-lend')) : null, line: count ? box(count.closest('.ib-l1, .ib-l2')) : null, };
      })`)) as { id: string; height: number; line3: boolean; title: DOMRect | null; titleLines: number; from: DOMRect; count: DOMRect | null; marks: DOMRect | null; line: DOMRect | null }[];
      expect(drawn.length).toBeGreaterThanOrEqual(5);
      for (const r of drawn) {
        expect(r.line3, `row ${r.id}: a line 3`).toBe(false);
        expect(r.titleLines, `row ${r.id}: the title on one line`).toBe(1);
        if (!r.count) continue;
        // ?N at the right end of line 2: right of the title or the project, level with it.
        expect(r.count.left, `row ${r.id}: the count right of the words`).toBeGreaterThanOrEqual(r.from.right - 0.5);
        const mid = (r.count.top + r.count.bottom) / 2;
        expect(mid >= r.from.top - 2 && mid <= r.from.bottom + 2, `row ${r.id}: the count on their line`).toBe(true);
        expect(Math.abs(r.count.right - r.marks!.right), `row ${r.id}: the count ends the marks`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(r.marks!.right - r.line!.right), `row ${r.id}: the marks end the line`).toBeLessThanOrEqual(0.5);
      }
      expect(drawn.some((r) => r.count), 'a row with a count').toBe(true);
    }
  } finally {
    await saveRows(WITH_PREVIEW);
  }
});

test('an iPhone (WebKit) with the preview on: the marks only, no card; three lines, the agents\' tiles and the project, the title, then the preview and ?N', async () => {
  let own: Browser | null = null;
  try {
    own = await webkit.launch({ args: [] });
    for (const scheme of ['light', 'dark'] as const) {
      const context = await own.newContext({ ...devices['iPhone 15'], colorScheme: scheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(world.url);
      const row = page.locator(`.ib-mrow[data-thread-id="${world.holding}"]`);
      await expect(row.locator('.ib-qn[data-wait-step="hold"] .ib-sr')).toHaveText('Holding up work: 1 question');
    // Give the browser a frame or two.
      await page.waitForTimeout(600);
      const rows = await page.evaluate(`[...document.querySelectorAll('.ib-mrow')].map((r) => ({ id: r.getAttribute('data-thread-id'), blocked: !!r.querySelector('[data-wait-step]:not([data-wait-step="open"])'), lines: [...r.children].filter((c) => !c.classList.contains('ib-sr')).map((c) => c.className), top: (${topLines.toString()})(r), l3: (${lineThree.toString()})(r.querySelector(':scope > .ib-m3')) }))`) as { id: string; blocked: boolean; lines: string[]; top: ReturnType<typeof topLines>; l3: ReturnType<typeof lineThree> }[];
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
    // Give the browser a frame or two.
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(proofDir, `iphone-${scheme}.png`) });
      await context.close();
    }
  } finally {
    await own?.close();
  }
});

test('an iPhone in other row looks: a row with no preview keeps its marks beside the line above it; time under the preview keeps them on their own lines', async () => {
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
      await saveRows(options);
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
    await saveRows(WITH_PREVIEW);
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
    // Give the browser a frame or two.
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
test('desktop, rows whose count has words (a draft, Undelivered) or open action items: the short forms, the full words said, aligned counts and extra subject room without words; the same beside a thread', async () => {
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
      if (row.thread_id === world.pair) row.delivery = waitFor(15);
      if (row.thread_id === world.long) row.delivery = waitFor(1500);
    }
    await route.fulfill({ response, json: model });
  });
  // The full words in a row's name (a draft's "·" is not read: "Draft Your reply, …").
  const named = (full: RegExp) => new RegExp(full.source.slice(1, -1).replace(' · ', ' (?:· )?'));
  // Open action items are no words (approval "inbox-row-action-icon", 2026-10-29): a box beside `?N`, in the
  // row's marks before the time. [row, its pill's number, its `?N` (0: none), the row's name]
  const counted: [string, number, number, RegExp][] = [
    // Their action item says `Stopped:`: the box says so (approval "inbox-question-mark").
    [one.thread_id as string, 1, 0, /Stopped on you: 1 action item/],
    [both.thread_id as string, 1, 1, /Stopped on you: 1 action item 1 question/],
  ];
  // [row, the short form it draws, the full words it says, what a waiting row says aloud instead of them]
  const expected: [string, RegExp, RegExp, RegExp?][] = [
    [world.news, /^Draft$/, /^Draft · Your reply, 2 picks, 3 comments$/],
    [world.pair, /^Undelivered 1[45]m$/, /^Undelivered 1[45] min$/, /^Waiting 1[45] minutes$/],
    [world.long, /^Undelivered 1d$/, /^Undelivered 1 day$/, /^Waiting 1 day$/],
  ];
  try {
    // Every width under 1150 px draws the short forms in up to 124 px, the full words in the row's name.
    // Below 900 px of list space the title has its own line. A clipped name still has a tooltip.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('about:blank');
    await page.goto(world.url);
    await expect(page.locator(`.ib-row[data-thread-id="${preview.thread_id}"]`)).toBeVisible();
    const besideList = 1440 - (await page.locator('.ib-lbody').evaluate((el) => el.clientWidth));
    const windowFor = (list: number) => list + besideList;
    await page.setViewportSize({ width: windowFor(899), height: 900 });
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
    // Titles use all the space up to the first word or mark. Counts and time still end on common edges.
    await saveRows(NAME_FIRST);
    await page.goto('about:blank');
    for (const list of [1192, 1150, 1008, 912, 901]) {
      await page.setViewportSize({ width: windowFor(list), height: 900 });
      await page.goto(world.url);
      const where = `in a ${list} px list`;
      // A list that shares its panel gives a pixel to the line beside it.
      await expect.poll(() => page.locator('.ib-lbody').evaluate((el) => el.clientWidth), where).toBeGreaterThanOrEqual(list - 1);
      for (const [id, short, words, spoken] of expected) {
        const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
        const state = row.locator('.ib-w-head > .ib-lend > .ib-c');
        const drawn = state.locator('> .ib-cs');
        // From 1150 px a draft says what it holds.
        const whole = id === world.news && list >= 1150;
        await expect(drawn).toHaveText(whole ? words : short);
        await expect(drawn).toBeVisible();
        await expect(state.locator('.ib-sr')).toHaveText(spoken ?? words);
        expect(await state.evaluate((c) => c.getBoundingClientRect().width)).toBeLessThanOrEqual(whole ? 280.5 : 124.5);
        expect(await drawn.locator('> *').first().evaluate((el) => el.scrollWidth - el.clientWidth), `${words} whole ${where}`).toBeLessThanOrEqual(0);
        await expect(row).toHaveAccessibleName(named(spoken ?? words));
      }
      for (const [id, actions, questions, name] of counted) {
        const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
        // The words from 1150 px; narrower, the mark alone.
        await expect(row.locator('[data-wait-words]')).toHaveText(list >= 1150 ? ['Stopped'] : []);
        await expect(row.locator('.ib-marks > [data-action-count]')).toHaveAttribute('data-action-count', String(actions));
        await expect(row.locator('.ib-marks > [data-action-count]')).toHaveAttribute('data-wait-step', 'stop');
        await expect(row.locator('.ib-marks > .ib-qn')).toHaveCount(questions);
        await expect(row).toHaveAccessibleName(name);
      }
      for (const message of [plain, blocked, preview]) {
        const row = page.locator(`.ib-row[data-thread-id="${message.thread_id}"]`);
        await expect(row.locator('.ib-title')).toBeVisible();
        await expect(row.locator('[data-action-count]')).toHaveCount(message === blocked ? 1 : 0);
        const fit = await row.evaluate((el) => {
          const title = el.querySelector('.ib-title')!;
          const box = title.getBoundingClientRect();
          const words = el.querySelector('.ib-lend > *, .ib-w-head > [data-wait-words]')?.getBoundingClientRect();
          const next = [...el.querySelectorAll('.ib-lend > *, .ib-w-head > [data-wait-words], .ib-marks, .ib-t')].map((part) => part.getBoundingClientRect()).filter((r) => r.width > 1);
          return {
            gap: Math.min(...next.map((r) => r.left)) - box.right,
            // One gap before the marks; with none, their empty column's second gap too.
            room: (words ? (el.querySelector('.ib-w-head > [data-wait-words]') ? 14 : 8) : el.querySelector('.ib-marks') ? 18 : 36) + (!words && el.querySelector('.ib-w-pv') ? 8 : 0),
            lines: box.height / parseFloat(getComputedStyle(title).lineHeight),
            clipped: title.scrollWidth > title.clientWidth,
            overflow: getComputedStyle(title).textOverflow,
          };
        });
        expect(fit.lines).toBeCloseTo(1, 1);
        if (list <= 1008) expect(fit.clipped, where).toBe(true);
        expect(fit.overflow).toBe('ellipsis');
        if (fit.clipped) expect(fit.gap, `space before the first word or mark ${where}`).toBeCloseTo(fit.room, 0);
      }
      const layout = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.ib-row')].map((r) => {
          const box = (sel: string) => r.querySelector(sel)!.getBoundingClientRect();
          const width = (sel: string) => r.querySelector(sel)?.getBoundingClientRect().width ?? 0;
          const words = r.querySelector('.ib-lend > *')?.getBoundingClientRect();
          const pill = r.querySelector('.ib-lend [data-undelivered]')?.getBoundingClientRect();
          return {
            id: r.dataset.threadId,
            countsRight: r.querySelector('.ib-marks') ? Math.round(box('.ib-marks').right) : null,
            timeRight: Math.round(box('.ib-t').right),
            title: Math.round(box('.ib-title').left),
            headWidth: box('.ib-w-head').width,
            gap: words ? words.left - box('.ib-title').right : null,
            others: Math.max(...['.ib-w-proj', '.ib-marks', '.ib-t'].map(width)),
            // The Undelivered words themselves (review D1): inside the title's cell, clear of the marks.
            pill: pill ? pill.left >= box('.ib-title').right && pill.right <= box('.ib-w-head').right + 0.5 : null,
          };
        }),
      );
      expect(layout.length).toBeGreaterThanOrEqual(9);
      expect(new Set(layout.map((g) => g.timeRight)).size, where).toBe(1);
      expect(new Set(layout.map((g) => g.countsRight).filter((right) => right !== null)).size, where).toBe(1);
      expect(new Set(layout.map((g) => g.title)).size, where).toBe(1);
      for (const g of layout) {
        if (g.gap !== null) expect(g.gap, `the title clears the words ${where}`).toBeCloseTo(8, 0);
        expect(g.headWidth, `the title's cell is the widest ${where}`).toBeGreaterThan(g.others);
        if (g.pill !== null) expect(g.pill, `${g.id}: the words stay in the title's cell ${where}`).toBe(true);
      }
    }
    // Hover: the action covers the time alone; the project, the words and the marks stay.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(world.url);
    const bare = page.locator(`.ib-row[data-thread-id="${plain.thread_id}"]`);
    await bare.locator('.ib-title').hover();
    const controls = page.locator(`.ib-rw[data-row="${plain.thread_id}"] .ib-racts`);
    await expect(controls).toBeVisible();
    expect(await bare.locator('.ib-title').evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(await controls.evaluate((el) => el.getBoundingClientRect().left));
    const stopped = page.locator(`.ib-row[data-thread-id="${world.stopped}"]`);
    await stopped.locator('.ib-title').hover();
    await expect(page.locator(`.ib-rw[data-row="${world.stopped}"] .ib-ract`)).toBeVisible();
    const shown = await stopped.evaluate((r) => Object.fromEntries(['.ib-p', '[data-wait-words]', '.ib-marks', '.ib-t'].map((sel) => [sel, getComputedStyle(r.querySelector(sel)!).visibility])));
    expect(shown).toEqual({ '.ib-p': 'visible', '[data-wait-words]': 'visible', '.ib-marks': 'visible', '.ib-t': 'hidden' });
    await page.mouse.move(5, 5);
    await shot(page, 'desktop-words');

    // One project's list under 900 px keeps the wide row, with the short forms, so the
    // subject keeps its room (tests/e2e/inbox-guides.spec.ts measures it with a long thread name).
    const projects = (await (await page.request.get(`${world.url}api/inbox/projects`)).json()).projects as { id: string; name: string }[];
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.goto(`${world.url}#project=${projects.find((p) => p.name === 'deploy-app')!.id}`);
    await expect.poll(() => page.locator('.ib-lbody').evaluate((el) => el.clientWidth)).toBeLessThan(900);
    for (const [id, actions] of counted) {
      const row = page.locator(`.ib-row[data-thread-id="${id}"]`);
      await expect(row.locator('.ib-marks > [data-action-count]')).toHaveAttribute('data-action-count', String(actions));
      await expect(row.locator('[data-wait-words]')).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Beside a thread (the 380 px list), either order of the lines: the short form (approval "inbox-row-byline", option A)
    // in at most 124 px, whole on its line, and the project keeps its room (the full "Draft · Your reply, 2 picks,
    // 3 comments" would leave it a sliver).
    for (const look of [WITH_PREVIEW, NAME_FIRST]) {
      await saveRows(look);
      await page.goto('about:blank');
      await page.goto(`${world.url}#thread=${world.stopped}`);
      await expect(page.locator(`.ib-nrow[data-thread-id="${world.news}"] [data-draft-label]`)).toHaveText('Draft');
      await expect(page.locator(`.ib-nrow[data-thread-id="${preview.thread_id}"] .ib-pv`)).toHaveCount(1);
      // The open counts end the marks: the action box, then `?N` when a question waits too, never cut.
      for (const [id, actions, questions, name] of counted) {
        // The name first, an action item and a question: a test of its own, last.
        if (look === NAME_FIRST && questions) continue;
        const row = page.locator(`.ib-nrow[data-thread-id="${id}"]`);
        await expect(row).toHaveAccessibleName(name);
        const tail = await row.locator(look === WITH_PREVIEW ? '.ib-l3' : '.ib-marks').evaluate((l) => {
          const kids = [...l.children];
          const pill = l.querySelector<HTMLElement>(':scope > [data-action-count]')!;
          const lr = l.parentElement!.getBoundingClientRect();
          return {
            order: kids.slice(kids.indexOf(pill)).filter((c) => !c.matches('.ib-row-logos')).map((c) => (c === pill ? `action ${pill.dataset.actionCount}` : c.classList.contains('ib-qn') ? `?${(c as HTMLElement).dataset.openCount}` : c.className)),
            inside: kids.every((c) => c.getBoundingClientRect().right <= lr.right + 0.5),
          };
        });
        expect(tail.order, id).toEqual(questions ? [`action ${actions}`, `?${questions}`] : [`action ${actions}`]);
        expect(tail.inside, id).toBe(true);
      }
      if (look === WITH_PREVIEW) {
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
        continue;
      }
      for (const [id, short, full, spoken] of expected) {
        const row = page.locator(`.ib-nrow[data-thread-id="${id}"]`);
        await expect(row).toHaveAccessibleName(named(spoken ?? full));
        const line = await row.locator(':is(.ib-lend, .ib-marks) > .ib-c:not(.ib-qn)').evaluate((words) => {
          const l = words.closest('.ib-l1, .ib-l2')!;
          const pill = words.querySelector<HTMLElement>('[data-undelivered]');
          const text = pill?.querySelector<HTMLElement>('.ib-bwt');
          const lr = l.getBoundingClientRect();
          const w = words.getBoundingClientRect();
          const from = l.querySelector('.ib-from')!.getBoundingClientRect();
          const name = l.querySelector('.ib-from .ib-p')!;
          return {
            projectWhole: name.scrollWidth <= name.clientWidth + 0.5,
            short: words.querySelector('.ib-cs')!.textContent,
            after: from.right <= w.left + 0.5,
            wordsWidth: w.width,
            inside: w.right <= lr.right + 0.5,
            whole: pill ? text!.scrollWidth <= text!.clientWidth + 0.5 : true,
            project: from.width,
            line: lr.width,
          };
        });
        expect(line.short, id).toMatch(short);
        expect(line.after, `${id}: the words after the project`).toBe(true);
        expect(line.wordsWidth, id).toBeLessThanOrEqual(124.5);
        expect(line.inside, `${id}: the words end inside the line`).toBe(true);
        expect(line.whole, `${id}: the words are whole`).toBe(true);
        if (!line.projectWhole) expect(line.project, `${id}: the project keeps its room in a ${line.line} px line`).toBeGreaterThanOrEqual(100);
      }
    }
  } finally {
    await page.unroute('**/api/inbox/threads?archived=exclude*');
  }
  expect(world.errors).toEqual([]);
});

for (const [name, look] of [['with the preview on', WITH_PREVIEW], ['the name first', NAME_FIRST]] as const) test(`beside an open thread, ${name}: the coloured mark with its number, no words, and the card that opens under the pointer`, async () => {
  const { page } = world;
  await saveRows([...look]);
  await page.goto('about:blank');
  await page.goto(`${world.url}#thread=${world.stopped}`);
  await expect(page.locator(`.ib-nrow[data-thread-id="${world.holding}"] .ib-pv`)).toHaveCount(1);
  for (const [id, step, n] of [[world.stopped, 'stop', '2'], [world.holding, 'hold', '1']] as const) {
    const row = page.locator(`.ib-nrow[data-thread-id="${id}"]`);
    await expect(row.locator('.ib-qn')).toHaveAttribute('data-wait-step', step);
    await expect(row.locator('.ib-qn')).toHaveAttribute('data-open-count', n);
    await expect(row.locator('.ib-qn')).toBeVisible();
    await expect(row.locator('[data-wait-words]')).toHaveCount(0);
  }
  await hoverBadge(page, world.holding);
  await expect(card(page).locator('.ib-wc-h')).toHaveText('Holds up 3');
});

test('a small phone (320, 360), the name first: two lines, ?N whole and no words, the project cut on its line', async () => {
  await saveRows([...NAME_FIRST, 'hidePreview']);
  const own = await webkit.launch({ args: [] });
  try {
    for (const width of [320, 360]) {
      const context = await own.newContext({ ...devices['iPhone 15'], viewport: { width, height: 1600 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(world.url);
      for (const id of [world.stopped, world.guided, world.long]) {
        const row = page.locator(`.ib-mrow[data-thread-id="${id}"]`);
        await expect(row.locator('.ib-m1-lead .ib-qn')).toBeVisible();
        await expect(row.locator('[data-wait-words]')).toHaveCount(0);
        await expect(row.locator('.ib-pv')).toHaveCount(0);
        const drawn = await row.evaluate((r) => {
          const edge = r.getBoundingClientRect().right - parseFloat(getComputedStyle(r).paddingRight);
          const from = r.querySelector('.ib-m1-lead > .ib-from')!.getBoundingClientRect();
          const parts = [...r.querySelectorAll<HTMLElement>('[data-wait-words], .ib-qn, [data-guide-mark]')].map((el) => ({ el, box: el.getBoundingClientRect() }));
          const title = r.querySelector('.ib-m2')!;
          return {
            project: r.querySelector('.ib-from .ib-p')!.getBoundingClientRect().width,
            outside: parts.filter(({ box }) => box.left < from.right - 0.5 || box.right > edge + 0.5).map(({ el }) => el.className),
            cut: parts.filter(({ el }) => el.scrollWidth > el.clientWidth + 0.5).map(({ el }) => el.className),
            titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
          };
        });
        expect(drawn.project, `${id} at ${width}: the project`).toBeGreaterThanOrEqual(50);
        expect(drawn.outside, `${id} at ${width}: outside the line, or over the project`).toEqual([]);
        expect(drawn.cut, `${id} at ${width}: cut`).toEqual([]);
        expect(drawn.titleLines, `${id} at ${width}: one title line`).toBe(1);
      }
      await context.close();
    }
  } finally {
    await saveRows(WITH_PREVIEW);
    await own.close();
  }
});

for (const [first, look] of [['project', ['smallNames', 'hidePreview']], ['name', [...NAME_FIRST, 'hidePreview']], ['name, as chosen,', NAME_FIRST_CHOSEN]] as const) {
  test(`beside an open thread with no preview, the ${first} first: every row is one height`, async () => {
    const { page } = world;
    await saveRows([...look]);
    await page.goto('about:blank');
    await page.goto(`${world.url}#thread=${world.stopped}`);
    for (const id of [world.news, world.lone, world.holding]) await expect(page.locator(`.ib-nrow[data-thread-id="${id}"]`)).toBeVisible();
    await page.waitForTimeout(600);
    const heights = await page.locator('.ib-lbody .ib-nrow').evaluateAll((rows) => rows.map((r) => `${Math.round(r.getBoundingClientRect().height * 10) / 10}`));
    expect(new Set(heights).size, `one height: ${heights.join(', ')}`).toBe(1);
  });
}

test('beside an open thread, the name first: a row an action item stops still shows and says its open question', async () => {
  const { page } = world;
  await saveRows(NAME_FIRST);
  const body = [':::action', 'Approve the store listing', 'It is ready.', '', 'Stopped: the release cannot go out until it is approved', ':::', '', ':::question', 'Call it 4.2 or 5.0?', '', '- [ ] 4.2', '- [ ] 5.0', ':::'].join('\n');
  const both = await world.agents[0]!.send({ project_path: scratchProject(world.src, 'listing-app'), subject: 'Listing and a name', thread: 'listing', body });
  await page.goto('about:blank');
  await page.goto(`${world.url}#thread=${world.stopped}`);
  const row = page.locator(`.ib-nrow[data-thread-id="${both.thread_id}"]`);
  await expect(row.locator('[data-action-count]')).toBeVisible();
  await expect(row.locator('.ib-qn')).toBeVisible();
  await expect(row).toHaveAccessibleName(/1 action item 1 question/);
});

test("a saved look, wide: the agents' tiles start the row, one or two, and the project hugs them", async () => {
  const { page } = world;
  await saveRows(WITH_PREVIEW);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('about:blank');
  await page.goto(world.url);
  await expect(page.locator(`.ib-row[data-thread-id="${world.pair}"]`)).toBeVisible();
  await expect(page.locator(`.ib-row[data-thread-id="${world.pair}"] .ib-atile`)).toHaveCount(2);
  const rows = await page.locator('.ib-lbody .ib-row').evaluateAll((all) =>
    all.map((r) => {
      const box = (sel: string) => r.querySelector(sel)?.getBoundingClientRect() ?? null;
      const project = r.querySelector('.ib-p')!;
      const agents = r.querySelector('[data-row-agents]')!;
      return { id: (r as HTMLElement).dataset.threadId, count: r.querySelectorAll('.ib-atile').length, cell: box('.ib-from')!.left, tiles: box('.ib-atiles')?.toJSON() as DOMRect | undefined, project: project.getBoundingClientRect().left, title: box('.ib-title')!.left, projectSaidFirst: !!(project.compareDocumentPosition(agents) & Node.DOCUMENT_POSITION_FOLLOWING), picture: !!r.querySelector('.ib-rwho') };
    }),
  );
  expect(new Set(rows.map((r) => r.count))).toEqual(new Set([1, 2]));
  for (const r of rows) {
    expect(Math.abs(r.tiles!.left - r.cell), `row ${r.id}: the tiles start the project's column`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(r.project - r.tiles!.right - 6), `row ${r.id}: the project 6px after its own tiles`).toBeLessThanOrEqual(0.5);
    expect(r.title, `row ${r.id}: the title after the project`).toBeGreaterThan(r.project);
    expect([r.projectSaidFirst, r.picture], `row ${r.id}: said project first, no project picture`).toEqual([true, false]);
  }
});
