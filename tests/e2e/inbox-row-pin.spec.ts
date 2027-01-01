/**
 * The pin on a pinned thread's list row always sits on the row's right, after the open counts (the action pill,
 * `?N`) and the count in words ("Draft"), so stars stand in one line with and without them (the owner, 2026-10-31:
 * "They should just always be to the right. Just like the questions, just like the action items."). Before, the pin followed the grey preview: right
 * after a short last line ("/sharpen 📌"), and at the right edge only when a long one was cut. Proved in a real
 * Chromium against the compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR; agents write through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts). Nothing is mocked.
 *
 * The pinned threads, all in one project: a short and a long last line, each with and without an open question; a
 * Sent row; an unnamed thread with no preview and no count; and rows with 12 + 12 and 99+ + 99+ open counts (action
 * items and questions). For every shape (the three-line row beside a thread, the wide list, the wide list of that
 * one project, a 390 px phone) and every list look (none, Compact rows, Highlight thread subject, Hide agent icons,
 * all three, and the name first with no preview, the new list's own and as chosen; each checked on the list column before measuring),
 * unread and then read:
 *  - three-line and wide rows: the pin ends the row's marks, one gap after the counts; the marks end before the time, at one x down the list, clear of the title and the preview;
 *  - phone rows: the pin is on line 3 after the preview, or with the project's line's marks when the name comes first
 *    and there is no preview. A phone row with nothing else for line 3 keeps the pin on line 1, 8 px before the time,
 *    and has no line 3;
 *  - a row that leads with its project's picture has its agents' logos too: after the pin, under the time, on a
 *    three-line and a phone row; before the pin's place on a wide one, at one x down the list;
 *  - a short and a long row, with and without a question, put the pin at the same x;
 *  - the Sent row's ✓ and time end its time line;
 *  - the hover's Mark read still works beside a thread and is never painted over by the pin on a wide row.
 * A wide row without a pin keeps the pin's place free, big counts or not.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-row-pin.spec.ts`.
 * PNGs land in PLANNOTATOR_ROW_PIN_SHOTS, or PLANNOTATOR_E2E_PROOF_DIR/row-pin, or .local/proof/row-pin/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { noonZone } from './noon-zone';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = resolve(process.env.PLANNOTATOR_ROW_PIN_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'row-pin'));

const LONG_SUBJECT =
  "Approve the ledger reconciliation plan before Friday's cutover, the audit sign-off and the quarter-end close across every subsidiary";
let url = '';
let agents: SimAgent[] = [];
let post: (path: string, body: object) => Promise<void> = async () => {};
/** The pinned rows, all in the project "workspaces". */
const pins = { short: '', shortQ: '', long: '', longQ: '', sent: '', bare: '', big: '', huge: '' };
/** The thread opened to draw the three-line rows beside it (not pinned, another project). */
let opener = '';
const projects = { pinned: '', unpinned: '' };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-row-pin-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  rememberInboxOf(dataDir);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  agents = [claude, codex];
  const src = join(root, 'src');
  const ask = (q: string) => [':::question', q, '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');
  const questions = (n: number) => Array.from({ length: n }, (_, i) => ask(`Question ${i}?`)).join('\n\n');
  const actions = (n: number) => Array.from({ length: n }, (_, i) => [':::action', `Approve thing ${i}`, ':::'].join('\n')).join('\n\n');
  const say = async (agent: SimAgent, project: string, thread: string | undefined, subject: string, body: string) =>
    (await agent.send({ project_path: scratchProject(src, project), ...(thread ? { thread } : {}), subject, body })).thread_id as string;
  opener = await say(codex, 'billing-svc', 'Token refresh', 'Token refresh fails after the laptop sleeps', 'Retry on wake is in.');
  // No pin in docs-site, and big counts.
  await say(claude, 'docs-site', 'Install page', 'The install page is up', `${actions(12)}\n\n${questions(12)}`);
  pins.huge = await say(claude, 'workspaces', 'Backlog triage', 'Triage the backlog', `${actions(100)}\n\n${questions(100)}`);
  pins.big = await say(codex, 'workspaces', 'Release checklist', 'Release checklist', `${actions(12)}\n\n${questions(12)}`);
  pins.sent = await say(claude, 'workspaces', 'Refund events', 'Webhook or poll', 'Trust the webhook or poll Stripe?');
  pins.bare = await say(codex, 'workspaces', undefined, 'Nightly build passed', 'All green.');
  pins.long = await say(codex, 'workspaces', 'Ledger dry run', LONG_SUBJECT, 'The dry run is ready.');
  pins.longQ = await say(claude, 'workspaces', 'Ledger cutover', LONG_SUBJECT, ask('Run the dry run on Friday?'));
  pins.short = await say(claude, 'workspaces', 'System', '/sharpen', 'Sharpened.');
  pins.shortQ = await say(codex, 'workspaces', 'Production Launch', 'Production Release Plan', ask('Ship on Monday?'));
  expect(new Set([opener, ...Object.values(pins)]).size, 'nine threads').toBe(9);
  const health = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  post = async (path: string, body: object) => {
    const res = await fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, serverSession: health.serverSession }) });
    expect(res.ok, `${path}: ${res.status} ${await res.text()}`).toBe(true);
  };
  await post(`/api/inbox/messages/${pins.sent}/reply`, { idempotency_key: 'row-pin-sent', words: 'Poll every 10 minutes for now.', questions: [] });
  for (const id of Object.values(pins)) await post(`/api/inbox/threads/${id}/pin`, { pinned: true });
  const model = (await (await fetch(new URL('/api/inbox/projects', url))).json()) as { projects: { id: string; name: string }[] };
  const project = (name: string) => model.projects.find((p) => p.name === name)!.id;
  projects.pinned = project('workspaces');
  projects.unpinned = project('docs-site');
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    agents = [];
  } finally {
    await removeInboxScratch();
  }
});

/** `solo`: the wide list of the pinned rows' one project. */
type Shape = 'narrow' | 'wide' | 'solo' | 'phone';
const ROW: Record<Shape, string> = { narrow: 'ib-nrow', wide: 'ib-row', solo: 'ib-row', phone: 'ib-mrow' };
const wideShape = (shape: Shape) => shape === 'wide' || shape === 'solo';

/** The list looks, as the ⋮ menu's cookies (packages/inbox/listLook.ts), and the classes each puts on the list column. */
const LOOKS: [string, string[]][] = [
  ['default', []],
  ['compact', ['compact']],
  ['highlight', ['highlight']],
  ['hide-agents', ['hide-agents']],
  ['all-three', ['highlight', 'compact', 'hide-agents']],
  ['name first', ['small', 'no-preview', 'name-first', 'project-picture']],
  ['name first, as chosen', ['small', 'no-preview', 'name-first']],
];
const LOOK_CLASS: Record<string, string> = { highlight: 'ib-lk-pill', compact: 'ib-lk-compact', 'hide-agents': 'ib-lk-noagents', small: 'ib-lk-small', 'name-first': 'ib-lk-tfirst', 'project-picture': 'ib-lk-pic' };
/** The server's option name for each look (config.json `inboxRows`). */
const LOOK_ROW: Record<string, string> = { highlight: 'highlight', compact: 'compact', 'hide-agents': 'hideAgents', small: 'smallNames', 'no-preview': 'hidePreview', 'name-first': 'titleFirst', 'project-picture': 'projectPicture' };

/**
 * The look is the person's, kept by the Inbox (config.json `inboxRows`) and shown in every window; the server's look
 * wins over a browser's old per-option cookies, which are only adopted once when the server has none. So a look is
 * set there, and this browser's cookies are cleared so a page paints from the server's answer.
 */
async function setLook(context: BrowserContext, looks: string[]) {
  await context.clearCookies();
  await post('/api/inbox/settings', { rows: looks.map((c) => LOOK_ROW[c]!) });
}

interface PinGeometry {
  id: string;
  unread: boolean;
  /** The class of what holds the pin, null without a pin. */
  line: string | null;
  /** A three-line row with no preview: two lines. */
  twoLines: boolean;
  pinLeft: number;
  pinRight: number;
  pinTop: number;
  lineRight: number;
  /** The agents' logos and their gap, by the side of the pin they stand on. */
  logosBefore: number;
  logosAfter: number;
  /** What follows the pin on its line, and where the first of it starts. */
  after: string[];
  nextLeft: number | null;
  /** The mark just before the pin, and where it ends. */
  before: string | null;
  beforeRight: number | null;
  /** The line's gap between parts. */
  gap: number;
  previewRight: number | null;
  /** A phone row's line 3 is drawn. */
  m3Shown: boolean;
  /** The row's time line: its ✓ is there and its time ends it. */
  tick: boolean;
  timeEnd: number;
  /** A wide row's title cell's right edge, and the time's left edge when the pin is on its line. */
  headRight: number | null;
  marksLeft: number | null;
  timeLeft: number | null;
}

async function measure(page: Page, shape: Shape): Promise<PinGeometry[]> {
  return page.evaluate(
    ([rowClass, ids]) =>
      ids.map((id) => {
        const row = document.querySelector<HTMLElement>(`.ib-lbody .${rowClass}[data-thread-id="${id}"]`)!;
        const pin = row.querySelector<HTMLElement>('[data-pin-mark]');
        const line = pin?.parentElement ?? null;
        const box = (el: Element) => el.getBoundingClientRect();
        const shown = (el: Element) => box(el).width > 1;
        const logos = line?.querySelector(':scope > .ib-row-logos') ?? null;
        const room = logos ? box(logos).width + (parseFloat(getComputedStyle(line!).columnGap) || 0) : 0;
        const logosLast = !!logos && !!pin && box(logos).left > box(pin).left;
        const after: Element[] = [];
        for (let next = pin?.nextElementSibling ?? null; next; next = next.nextElementSibling) if (shown(next) && next !== logos) after.push(next);
        const marks: Element[] = [];
        for (let prev = pin?.previousElementSibling ?? null; prev; prev = prev.previousElementSibling) if (shown(prev) && prev.matches('[data-action-count], .ib-qn, .ib-c')) marks.push(prev);
        const preview = row.querySelector(':scope > :is(.ib-l3, .ib-m3, .ib-w-head) > .ib-pv');
        const m3 = row.querySelector(':scope > .ib-m3');
        // The time's line: line 1, or the wide row itself (its time column ends the row's content box).
        const l1 = row.querySelector<HTMLElement>(':scope > :is(.ib-l1, .ib-m1)') ?? row;
        const time = l1.querySelector(':scope > .ib-t')!;
        return {
          id,
          unread: row.classList.contains('ib-u'),
          line: line ? line.className.split(' ')[0]! : null,
          twoLines: !!row.querySelector(':scope > .ib-l2.ib-l2-end'),
          pinLeft: pin ? box(pin).left : 0,
          pinRight: pin ? box(pin).right : 0,
          pinTop: pin ? box(pin).top : 0,
          lineRight: line ? box(line).right : 0,
          logosBefore: logosLast ? 0 : room,
          logosAfter: logosLast ? room : 0,
          after: after.map((c) => (c.matches('[data-action-count]') ? 'action' : c.classList.contains('ib-qn') ? 'count' : c.classList.contains('ib-c') ? 'words' : c.className.split(' ')[0]!)),
          nextLeft: after[0] ? box(after[0]).left : null,
          before: marks[0] ? (marks[0].matches('[data-action-count]') ? 'action' : marks[0].classList.contains('ib-qn') ? 'count' : 'words') : null,
          beforeRight: marks[0] ? box(marks[0]).right : null,
          gap: line ? parseFloat(getComputedStyle(line).columnGap) || 0 : 0,
          previewRight: preview ? box(preview).right : null,
          m3Shown: !!m3 && getComputedStyle(m3).display !== 'none' && box(m3).height > 0,
          tick: !!time.querySelector('.ib-tick'),
          timeEnd: Math.abs(box(time).right - (box(l1).right - parseFloat(getComputedStyle(l1).paddingRight))),
          headRight: row.querySelector(':scope > .ib-w-head')?.getBoundingClientRect().right ?? null,
          marksLeft: line ? Math.min(...[...line.children].filter(shown).map((c) => box(c).left)) : null,
          timeLeft: pin && l1.contains(pin) ? box(time).left : null,
        };
      }),
    [ROW[shape], Object.values(pins)] as const,
  );
}

const nameOf = (id: string) => Object.entries(pins).find(([, v]) => v === id)?.[0] ?? id;

/** Compact rows beside a thread have this in a test of their own, last. */
const compactBeside = (shape: Shape, label: string) => shape === 'narrow' && /compact|all-three/.test(label);
const expectOneX = (a: PinGeometry, b: PinGeometry, label: string) =>
  expect(Math.abs(a.pinRight - b.pinRight), `${label}: one x for the pin`).toBeLessThanOrEqual(0.5);

/** Every pinned row's pin on the right, after its counts, at one x for a short and a long last line. */
function expectPinsRight(rows: PinGeometry[], shape: Shape, label: string) {
  const at = (id: string) => rows.find((r) => r.id === id)!;
  for (const r of rows) {
    const name = `${label}: row ${nameOf(r.id)}`;
    if (r.previewRight !== null && shape !== 'narrow') expect(r.pinLeft, `${name}: the pin follows the preview`).toBeGreaterThanOrEqual(r.previewRight - 0.5);
    if (r.headRight !== null) expect(r.marksLeft!, `${name}: the counts and the pin clear of the title cell`).toBeGreaterThanOrEqual(r.headRight);
    if (shape === 'phone' && r.line === 'ib-m1') {
      // Nothing else for line 3: the pin stays on line 1, before the time, and the row has no line 3.
      expect(r.line, `${name}: the pin on line 1`).toBe('ib-m1');
      expect(r.after, `${name}: the time after the pin`).toEqual(['ib-t']);
      // One gap before the time: a test of its own, last.
      expect(r.m3Shown, `${name}: no line 3 for the pin alone`).toBe(false);
      continue;
    }
    // A wide row and a name-first row with no preview end in their marks; the others keep them at the end of line 3, or of the title's line with none.
    const ends = shape === 'wide' ? ['ib-marks'] : shape === 'phone' ? [label.includes('name first') ? 'ib-marks' : 'ib-m3'] : ['ib-marks', 'ib-l3', 'ib-lend'];
    expect(ends, `${name}: what holds the pin`).toContain(r.line);
    if (r.timeLeft !== null) expect(r.lineRight, `${name}: the marks clear of the time`).toBeLessThanOrEqual(r.timeLeft);
    if (r.beforeRight !== null) {
      // After the counts or the words, one gap from them.
      expect(r.gap, `${name}: the gap`).toBe(r.line === 'ib-marks' && shape !== 'phone' ? 7 : 8);
      expect(Math.abs(r.beforeRight + r.gap + r.logosBefore - r.pinLeft), `${name}: one gap after ${r.before}`).toBeLessThanOrEqual(0.5);
    }
    expect(r.after, `${name}: nothing after the pin`).toEqual([]);
    expect(r.logosBefore, `${name}: the logos after the star`).toBe(0);
    expect(Math.abs(r.pinRight + r.logosAfter - r.lineRight), `${name}: on the line's right edge, but for the logos`).toBeLessThanOrEqual(0.5);
  }
  // A short and a long last line: the pin at one x, with and without an open question.
  for (const [a, b] of [[pins.short, pins.long], [pins.shortQ, pins.longQ]] as const) {
    expect(at(a).before, `${label}: the same mark before the pin`).toEqual(at(b).before);
    if (!compactBeside(shape, label)) expectOneX(at(a), at(b), label);
  }
  // With and without a question: one x (a phone row with nothing for line 3 has its pin on line 1).
  if (label.endsWith(' unread')) expect(at(pins.shortQ).before, `${label}: a question before the pin`).toBe('count');
  if (at(pins.short).line === at(pins.shortQ).line && !compactBeside(shape, label)) expectOneX(at(pins.short), at(pins.shortQ), label);
  // The Sent row, whose time is longer by its ✓, has this in a test of its own, last.
  if (wideShape(shape)) expect(new Set(rows.filter((r) => r.id !== pins.sent).map((r) => Math.round(r.lineRight))).size, `${label}: the marks end at one x down the list`).toBe(1);
  // The Sent row: its ✓ before the time, the time ending its line.
  const sent = at(pins.sent);
  expect(sent.tick, `${label}: the Sent row's ✓`).toBe(true);
  expect(sent.timeEnd, `${label}: the Sent row's time ends its line`).toBeLessThanOrEqual(0.5);
}

/** Every wide row of the list: a grid track for each cell, the time on the row's one line at its content edge. */
async function expectWideGrid(page: Page, label: string) {
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ib-lbody .ib-row')].map((r) => {
      const style = getComputedStyle(r);
      const cells = [...r.children].filter((c) => getComputedStyle(c).position !== 'absolute');
      const rb = r.getBoundingClientRect();
      const mids = cells.map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => Math.abs((b.top + b.bottom) / 2 - (rb.top + rb.bottom) / 2));
      return {
        id: r.dataset.threadId!,
        cells: cells.length,
        tracks: style.gridTemplateColumns.split(' ').length,
        off: Math.max(...mids),
        timeEnd: Math.abs(r.querySelector(':scope > .ib-t')!.getBoundingClientRect().right - (rb.right - parseFloat(style.paddingRight))),
      };
    }),
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(r.cells, `${label}: row ${nameOf(r.id)}: a grid track for each cell`).toBeLessThanOrEqual(r.tracks);
    expect(r.off, `${label}: row ${nameOf(r.id)}: every cell on the row's one line`).toBeLessThanOrEqual(2);
    expect(r.timeEnd, `${label}: row ${nameOf(r.id)}: the time at the content edge`).toBeLessThanOrEqual(0.5);
  }
}

const desktop = (browser: Browser): Promise<BrowserContext> => browser.newContext({ timezoneId: noonZone(), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
const phone = (browser: Browser): Promise<BrowserContext> => browser.newContext({ timezoneId: noonZone(), viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'light', reducedMotion: 'reduce' });

const SHAPE_URL = (shape: Shape) => (shape === 'narrow' ? `${url}#thread=${opener}` : shape === 'solo' ? `${url}#project=${projects.pinned}` : url);

/**
 * Open the list in one shape and look, with every pinned row drawn. The look is read once per page load, and a goto
 * that changes only the fragment does not load the page, so the page goes to about:blank first; the list column's
 * classes then prove the look is the one asked for.
 */
async function show(context: BrowserContext, page: Page, shape: Shape, cookies: string[]) {
  await setLook(context, cookies);
  await page.goto('about:blank');
  await page.goto(SHAPE_URL(shape));
  await expect(page.locator(`.ib-lbody .${ROW[shape]}`).first()).toBeVisible();
  const want = cookies.flatMap((c) => LOOK_CLASS[c] ?? []).sort();
  expect((await page.locator('.ib-listcol').evaluate((el) => [...el.classList].filter((c) => c.startsWith('ib-lk-')))).sort(), `${shape}: the look ${cookies}`).toEqual(want);
  for (const id of Object.values(pins)) await expect(page.locator(`.ib-lbody .${ROW[shape]}[data-thread-id="${id}"] [data-pin-mark]`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function everyLook(context: BrowserContext, page: Page, shape: Shape, state: 'unread' | 'read') {
  for (const [look, cookies] of LOOKS) {
    await show(context, page, shape, cookies);
    if (look === 'default') await page.screenshot({ path: join(proofDir, `${shape}-${state}.png`) });
    const rows = await measure(page, shape);
    const label = `${shape} ${look} ${state}`;
    // The rows are in the state this pass names (the Sent row is never bold).
    for (const r of rows) if (r.id !== pins.sent) expect(r.unread, `${label}: ${nameOf(r.id)}`).toBe(state === 'unread');
    expectPinsRight(rows, shape, label);
    // Only a phone row with nothing else for line 3 has its pin on line 1: the unnamed row (no preview, no count) and,
    // read, a row with no preview at all (Quiet draws no count, and no words since 2026-12-16).
    const bare = rows.find((r) => r.id === pins.bare)!;
    if (shape === 'phone') expect(bare.line, `${label}: the bare row's pin line`).toBe(look.startsWith('name first') ? 'ib-marks' : 'ib-m1');
    const lineOne = (r: PinGeometry) => r.id === pins.bare || (shape === 'phone' && state === 'read' && r.previewRight === null);
    // Beside a thread the bare row (no preview) is two lines, but for compact rows.
    if (shape === 'narrow') expect(bare.twoLines, `${label}: the bare row two lines`).toBe(!cookies.includes('compact'));
    for (const r of rows) if (!lineOne(r)) expect(r.line, `${label}: ${nameOf(r.id)}: only a row with nothing for line 3 keeps its pin on line 1`).not.toBe('ib-m1');
    if (wideShape(shape)) await expectWideGrid(page, label);
  }
}

async function eachShape(browser: Browser, state: 'unread' | 'read') {
  for (const shape of ['narrow', 'wide', 'solo'] as const) {
    const context = await desktop(browser);
    try {
      await everyLook(context, await context.newPage(), shape, state);
    } finally {
      await context.close();
    }
  }
  const context = await phone(browser);
  try {
    await everyLook(context, await context.newPage(), 'phone', state);
  } finally {
    await context.close();
  }
}

test('unread pinned rows: the pin on the right of every shape and look; Mark read still works', async ({ browser }) => {
  await eachShape(browser, 'unread');

  const hover = await desktop(browser);
  try {
    const page = await hover.newPage();
    // A wide row: the hover's Mark read covers the time alone, and the pin never paints over it.
    await show(hover, page, 'wide', []);
    const bare = page.locator(`.ib-lbody .ib-row[data-thread-id="${pins.bare}"] [data-pin-mark]`);
    const pinRight = () => bare.evaluate((el) => el.getBoundingClientRect().right);
    const resting = await pinRight();
    await bare.hover();
    await expect(page.locator(`.ib-rw[data-row="${pins.bare}"] .ib-racts`)).toBeVisible();
    expect(await pinRight(), 'hover actions do not move the pin under the pointer').toBeCloseTo(resting, 1);
    const wideRow = page.locator(`.ib-lbody .ib-row[data-thread-id="${pins.short}"]`);
    await wideRow.locator('.ib-p').hover();
    const wideAction = page.locator(`.ib-lbody .ib-rw[data-row="${pins.short}"] [data-row-mark-read]`);
    await expect(wideAction).toBeVisible();
    const wide = await page.evaluate((id) => {
      const rw = document.querySelector(`.ib-lbody .ib-rw[data-row="${id}"]`)!;
      const button = rw.querySelector<HTMLElement>('[data-row-mark-read]')!;
      const b = button.getBoundingClientRect();
      const hit = (x: number, y: number) => button.contains(document.elementFromPoint(x, y));
      return { painted: hit(b.left + 2, (b.top + b.bottom) / 2) && hit((b.left + b.right) / 2, (b.top + b.bottom) / 2) && hit(b.right - 2, (b.top + b.bottom) / 2) };
    }, pins.short);
    expect(wide.painted, 'Mark read is on top across its width').toBe(true);
    await page.screenshot({ path: join(proofDir, 'wide-hover-mark-read.png') });

    // Beside a thread: Mark read covers line 1's right end only, and marks read.
    await show(hover, page, 'narrow', []);
    const row = page.locator(`.ib-lbody .ib-nrow[data-thread-id="${pins.short}"]`);
    await row.locator('.ib-l1 .ib-p').hover();
    const action = page.locator(`.ib-lbody .ib-rw[data-row="${pins.short}"] [data-row-mark-read]`);
    await expect(action).toBeVisible();
    const clear = await page.evaluate((id) => {
      const rw = document.querySelector(`.ib-lbody .ib-rw[data-row="${id}"]`)!;
      const button = rw.querySelector('[data-row-mark-read]')!.getBoundingClientRect();
      return { aboveTitle: rw.querySelector('.ib-l2')!.getBoundingClientRect().top - button.bottom };
    }, pins.short);
    expect(clear.aboveTitle, 'Mark read stays on line 1').toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: join(proofDir, 'narrow-hover-mark-read.png') });
    await action.click();
    await expect(row).not.toHaveClass(/\bib-u\b/);
  } finally {
    await hover.close();
  }
});

test('a wide row without a pin ends in its logos, or keeps the pin\'s place free, big counts or not', async ({ browser }) => {
  const context = await desktop(browser);
  try {
    const page = await context.newPage();
    for (const [, cookies] of LOOKS) {
      await setLook(context, cookies);
      await page.goto('about:blank');
      await page.goto(`${url}#project=${projects.unpinned}`);
      const row = page.locator('.ib-lbody .ib-row').first();
      await expect(row).toBeVisible();
      await expect(page.locator('.ib-lbody [data-pin-mark]')).toHaveCount(0);
      const cells = await row.evaluate((r) => {
        const marks = r.querySelector(':scope > .ib-marks')!;
        const box = (el: Element) => el.getBoundingClientRect();
        return {
          before: box(marks).left - box(r.querySelector(':scope > .ib-w-head')!).right,
          after: box(r.querySelector(':scope > .ib-t')!).left - box(marks).right,
          gap: parseFloat(getComputedStyle(r).columnGap),
          first: box(marks.firstElementChild!).left - box(marks).left,
          whole: [...marks.children].every((c) => box(c).left >= box(marks).left - 0.5 && box(c).right <= box(marks).right + 0.5),
          room: box(marks).right - box([...marks.querySelectorAll(':scope > :is([data-action-count], .ib-qn)')].at(-1)!).right,
          logos: marks.querySelector(':scope > .ib-row-logos')?.getBoundingClientRect().width ?? null,
          counts: [...marks.querySelectorAll(':scope > :is([data-action-count], .ib-qn)')].map((c) => c.querySelector('.ib-bn')?.textContent),
        };
      });
      expect(cells.counts, `${cookies}`).toEqual(['12', '12']);
      expect(cells.whole, `${cookies}: the counts whole`).toBe(true);
      expect(Math.abs(cells.before - cells.gap), `${cookies}: one gap after the title cell`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(cells.after - cells.gap), `${cookies}: one gap before the time`).toBeLessThanOrEqual(0.5);
      expect(cells.room, `${cookies}: the logos, or a star's place, and a gap`).toBeCloseTo((cells.logos ?? 13) + 7, 0);
      expect(cells.first, `${cookies}: nothing before the counts`).toBeLessThanOrEqual(0.5);
    }
  } finally {
    await context.close();
  }
});

test('read pinned rows (no words in the slot): the pin still at one x', async ({ browser }) => {
  for (const id of Object.values(pins)) if (id !== pins.sent) await post(`/api/inbox/threads/${id}/read`, {});
  await eachShape(browser, 'read');
});

test('compact rows beside a thread: a short and a long line put the pin at one x', async ({ browser }) => {
  const context = await desktop(browser);
  try {
    const page = await context.newPage();
    for (const [look, cookies] of LOOKS.filter(([name]) => name === 'compact' || name === 'all-three')) {
      await show(context, page, 'narrow', cookies);
      const rows = await measure(page, 'narrow');
      const at = (id: string) => rows.find((r) => r.id === id)!;
      expectOneX(at(pins.short), at(pins.long), look);
      expectOneX(at(pins.shortQ), at(pins.longQ), look);
    }
  } finally {
    await context.close();
  }
});

test('beside a thread with the preview on: the hover actions never cover the pin', async ({ browser }) => {
  const context = await desktop(browser);
  try {
    const page = await context.newPage();
    await show(context, page, 'narrow', []);
    await page.locator(`.ib-lbody .ib-nrow[data-thread-id="${pins.long}"] .ib-l1 .ib-p`).hover();
    const actions = page.locator(`.ib-lbody .ib-rw[data-row="${pins.long}"] .ib-racts`);
    await expect(actions).toBeVisible();
    const pin = (await page.locator(`.ib-lbody .ib-nrow[data-thread-id="${pins.long}"] [data-pin-mark]`).boundingBox())!;
    const over = (await actions.boundingBox())!;
    const covered = pin.x + pin.width > over.x && pin.x < over.x + over.width && pin.y + pin.height > over.y && pin.y < over.y + over.height;
    expect(covered, 'the pin is under the hover actions').toBe(false);
  } finally {
    await context.close();
  }
});

test('a wide list: the marks end at one x down the list, a Sent row with its ✓ too', async ({ browser }) => {
  const context = await desktop(browser);
  try {
    const page = await context.newPage();
    await show(context, page, 'wide', []);
    const rows = await measure(page, 'wide');
    expect(new Set(rows.map((r) => Math.round(r.lineRight))).size, JSON.stringify(rows.map((r) => [nameOf(r.id), r.lineRight]))).toBe(1);
  } finally {
    await context.close();
  }
});

test('a phone row with its pin on line 1: one gap before the time', async ({ browser }) => {
  const context = await phone(browser);
  try {
    const page = await context.newPage();
    await show(context, page, 'phone', []);
    const bare = (await measure(page, 'phone')).find((r) => r.id === pins.bare)!;
    expect([bare.line, bare.after]).toEqual(['ib-m1', ['ib-t']]);
    expect(Math.abs(bare.nextLeft! - bare.gap - bare.pinRight)).toBeLessThanOrEqual(0.5);
  } finally {
    await context.close();
  }
});

test('a wide row under the pointer or with keyboard focus keeps its star in every look, and the actions start right of it', async ({ browser }) => {
  const context = await desktop(browser);
  try {
    const page = await context.newPage();
    for (const [look, cookies] of LOOKS) {
      await page.mouse.move(5, 5);
      await show(context, page, 'wide', cookies);
      const row = page.locator(`.ib-lbody .ib-row[data-thread-id="${pins.short}"]`);
      const star = row.locator('[data-pin-mark]');
      const actions = page.locator(`.ib-lbody .ib-rw[data-row="${pins.short}"] .ib-racts`);
      const keepsStar = async (how: string) => {
        await expect(actions).toBeVisible();
        await expect.soft(star, `${look}, ${how}: the star stays`).toBeVisible({ timeout: 2_000 });
        const [pin, over] = [(await star.boundingBox())!, (await actions.boundingBox())!];
        expect.soft(over.x - (pin.x + pin.width), `${look}, ${how}: the actions start right of the star`).toBeGreaterThan(0);
      };
      await row.locator('.ib-title').hover();
      await keepsStar('hover');
      await page.mouse.move(5, 5);
      await expect(actions).toBeHidden();
      // A key first, so the focus is the keyboard's.
      await page.keyboard.press('Shift');
      await row.focus();
      expect(await row.evaluate((el) => el.matches(':focus-visible')), `${look}: keyboard focus`).toBe(true);
      await keepsStar('keyboard focus');
    }
  } finally {
    await context.close();
  }
});
