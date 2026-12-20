/**
 * The boat bar, in the real window (the owner, 2026-12-15): "It should be like a normal thread for everybody. No weird
 * delta differences, except it should show up with the little boat icon. Otherwise, it's like I'm working on the same
 * machine."
 *
 * One Inbox from source (inbox-boat-parity-inbox.ts) with two projects of the same name: a Codex agent started in one
 * runs here, one started in the other runs its process on the fake boat (tests/helpers/fake-boat.ts). Both are the fake
 * `codex` (one install, one state), so each step reaches both. The two are taken through the same day, and after each
 * step every region of the window that shows them is read for each, whole: its rendered text and its accessibility
 * tree (roles, names, states: what a screen reader is told), with ids, times and the two folders' names evened out.
 * Any difference but the boat icon fails a soft check, and leaves a picture pair and the two texts in
 * test-results/boat-parity/ (`differences.json` lists them all). Regions: the list row, the thread, the sidebar's agent
 * entry, the coordinator's Threads panel, search, the phone layout, and a linked computer's window; then Tab through
 * each thread, and ten of each kind mixed in the list.
 *
 * `ALLOWED` lists what may differ beside the icon, and why; `NOT_EXERCISED` what no fake can make.
 */

import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const out = resolve(process.env.PLANNOTATOR_BOAT_PARITY_OUT ?? join(repo, 'test-results/boat-parity'));
const CLOSED = 'http://127.0.0.1:9';
const cliEntry = join(repo, 'apps/hook/server/index.ts');

/**
 * What an agent here offers and one on boat can't: no terminal on this computer reaches its session. As with a thread
 * on a phone or of another linked machine, the item is not there. And a coordinator's row says in words where an agent
 * runs ("in the background"), which the icon says for one on boat.
 */
const ALLOWED = /Open in Terminal|Copy attach command/;

const QUESTION = ['Which colour for the header?', '', '![The header now](screen.png)', '', ':::question', 'Which colour?', '', '- [ ] Red', '- [ ] Blue', ':::'].join('\n');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const NOT_EXERCISED = [
  "the question and its picture come through send_message on this computer for both: the way in from a boat machine is inbox-launch-start-boat.test.ts's",
  "a file it made: the fake codex makes none; its work coming back is inbox-launch-start-boat.test.ts's",
  'Claude Code on boat: inbox-launch-claude-boat.test.ts holds its conversation against the one here, not in the window',
];

interface Inbox {
  root: string;
  url: string;
  dataDir: string;
  here: string;
  there: string;
  folders: { here: string; there: string };
  proc: ChildProcessWithoutNullStreams;
  lines: Interface;
  session: string;
}

let studio: Inbox;
let laptop: Inbox;
let desktop: BrowserContext;
let phone: BrowserContext;
let far: BrowserContext;
const errors: string[] = [];
interface Difference {
  step: string;
  region: string;
  here: string;
  boat: string;
  pictures: string[];
}
const differences: Difference[] = [];
let earlier: Difference[] = [];
const keepDifferences = () => writeFileSync(join(out, 'differences.json'), JSON.stringify([...earlier, ...differences], null, 2));

// ---------------------------------------------------------------- the Inboxes

async function startInbox(name?: string): Promise<Inbox> {
  const root = inboxScratch(`plannotator-boat-parity-${name?.toLowerCase() ?? 'studio'}-`);
  const env = {
    PATH: process.env.PATH ?? '',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    HOME: join(root, 'home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_MACHINE_NAME: name ?? 'Studio',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1',
    PLANNOTATOR_RELAY_URL: CLOSED,
    PLANNOTATOR_ACCOUNT_URL: CLOSED,
    PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
  };
  mkdirSync(env.HOME, { recursive: true });
  const proc = spawn('bun', [join(repo, 'tests/e2e/inbox-boat-parity-inbox.ts'), root, ...(name ? [name] : [])], { cwd: repo, env });
  let stderr = '';
  proc.stderr.on('data', (chunk) => (stderr += String(chunk)));
  const lines = createInterface({ input: proc.stdout });
  const first = await new Promise<string>((done, fail) => {
    lines.once('line', done);
    proc.once('exit', () => fail(new Error(`inbox-boat-parity-inbox.ts exited: ${stderr}`)));
  });
  const seed = JSON.parse(first) as Omit<Inbox, 'root' | 'proc' | 'lines' | 'session'>;
  rememberInboxOf(seed.dataDir);
  const health = (await (await fetch(`${seed.url}api/inbox/health`)).json()) as { serverSession: string };
  return { ...seed, url: seed.url.replace(/\/$/, ''), root, proc, lines, session: health.serverSession };
}

/** One command to the Inbox's process, and its one-line answer. */
async function tell<T = Record<string, unknown>>(m: Inbox, command: Record<string, unknown>): Promise<T> {
  const answer = new Promise<string>((done) => m.lines.once('line', done));
  m.proc.stdin.write(`${JSON.stringify(command)}\n`);
  return JSON.parse(await answer) as T;
}

const cli = (m: Inbox, ...args: string[]) => {
  const run = spawnSync('bun', [cliEntry, 'inbox', ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: join(m.root, 'home'), TMPDIR: process.env.TMPDIR ?? '/tmp', PLANNOTATOR_DATA_DIR: m.dataDir, PLANNOTATOR_TEST_SANDBOX: m.root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1' },
    cwd: m.root,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};

const read = async <T,>(m: Inbox, path: string): Promise<T> => (await (await fetch(`${m.url}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;

/** A press in the Inbox's own window: its Origin and page session. */
async function press(m: Inbox, path: string, body: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const res = await fetch(`${m.url}${path}`, { method: 'POST', headers: { Origin: m.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: m.session, ...body }) });
  const text = await res.text();
  expect(res.status, `${path}: ${text}`).toBe(200);
  return JSON.parse(text) as Record<string, any>;
}

/** The list's row for a thread, as the window reads it. */
async function rowOf(thread: string, m: Inbox = studio): Promise<Record<string, any> | null> {
  const list = await read<{ sections: { threads: Record<string, any>[] }[] }>(m, '/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1');
  for (const section of list.sections ?? []) for (const row of section.threads ?? []) if (row.thread_id === thread) return row;
  return null;
}

// ---------------------------------------------------------------- the two agents

interface Agent {
  side: 'here' | 'boat';
  thread: string;
  launch: string;
  session: string;
  folder: string;
  /** Its own window: its thread open, desktop and phone, and on the linked computer. */
  pane: Page;
  phone: Page;
  far: Page;
}
let A: Agent;
let B: Agent;
let list: Page;
let laptopList: Page;
let replies = 0;

async function startAgent(project: string, body: string, name: string, key: string): Promise<{ thread: string; launch: string; session: string; folder: string }> {
  const sent = await press(studio, '/api/inbox/messages', { to: { launch: { agent: 'codex', project_id: project, ...(project === studio.there ? { start_in: 'boat' } : {}) } }, body, idempotency_key: key, thread_name: name });
  return { thread: sent.thread_id as string, launch: sent.message.launch.id as string, session: sent.message.to.session as string, folder: sent.message.launch.folder as string };
}

/**
 * The agent's own `send_message` (its Inbox tools), as the launch's Codex session. Codex's own requestUserInput is
 * not shown in the Inbox (here or on boat: "Codex asked something the Inbox can't show yet"), so a question with
 * choices comes this way, as it does from a real Codex. On boat the call would come over boat-tools' way in; here it
 * is made on this computer for both, so what is compared is the window, not that way in.
 */
async function agentSays(agent: Agent, args: Record<string, unknown>): Promise<Record<string, any>> {
  const res = await fetch(`${studio.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: agent.folder, agent_host: 'codex', agent_session: agent.session, reply_to: agent.thread, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent?: Record<string, any>; isError?: boolean; content?: { text: string }[] } };
  expect(json.result.isError ?? false, JSON.stringify(json.result.content)).toBe(false);
  return json.result.structuredContent ?? {};
}

/** The agent's own session, known once it started. */
const sessionOf = async (thread: string) => (await read<{ thread: { messages: { to?: { session: string } }[] } }>(studio, `/api/inbox/threads/${thread}`)).thread.messages[0]!.to!.session;

async function reply(agent: Agent, words: string): Promise<void> {
  await press(studio, `/api/inbox/messages/${agent.thread}/reply`, { idempotency_key: `reply-${++replies}`, words });
}

/** Both agents reach a state (read as the window reads them). */
/** The thread's run line (`run`: its state, null at rest), as the thread's read gives it. */
const runOf = async (thread: string) => (await read<{ run: Record<string, any> | null }>(studio, `/api/inbox/threads/${thread}`)).run;

/** Both agents reach a state (read as the window reads them: the list row and the thread's run line). */
async function both(what: string, check: (row: Record<string, any> | null, agent: Agent, run: Record<string, any> | null) => boolean | Promise<boolean>, timeout = 30_000): Promise<void> {
  for (const agent of [A, B]) {
    await expect.poll(async () => check(await rowOf(agent.thread), agent, await runOf(agent.thread)), { timeout, message: `${agent.side}: ${what}` }).toBe(true);
  }
}

const turnsWith = async (text: string) => ((await tell<{ turns: string[] }>(studio, { turns: true })).turns ?? []).filter((t) => t.includes(text)).length;

// ---------------------------------------------------------------- reading a region

/** Ids, times and the two folders evened out: what is left must read the same. */
function plain(text: string, m: Inbox = studio): string {
  let s = text;
  for (const folder of [m.folders.here, m.folders.there, studio.folders.here, studio.folders.there]) s = s.split(folder).join('FOLDER');
  return s
    .replace(/side-[lr](-[a-z0-9]{2,6})?\b/g, 'side-X')
    .replace(/\b(msg|lch|prj|ini|att|crd|ses)_[A-Za-z0-9]+/g, '$1_ID')
    .replace(/\bbx_[A-Za-z0-9]+/g, 'MACHINE')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, 'UUID')
    .replace(/https?:\/\/(127\.0\.0\.1|localhost):\d+/g, 'ORIGIN')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/g, 'TIME')
    // The two may have a minute's change between them.
    .replace(/\bTIME to TIME\b/g, 'TIME')
    .replace(/\b(just now|now)\b/gi, 'AGO')
    .replace(/\b\d+\s?(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\b( ago)?/g, 'AGO')
    .replace(/[ \t]+\n/g, '\n');
}

/** The one difference allowed: the boat icon. Its accessible name says boat; it has no text of its own. */
const withoutIcon = (aria: string) =>
  aria
    .split('\n')
    .filter((line) => !/- img "On boat"/.test(line))
    .join('\n')
    // A button that holds the icon says its name too.
    .replace(/"On boat /g, '"')
    .replace(/,? On boat/g, '')
    .replace(/^(\s*- )'(button "[^"]*")':?$/gm, '$1$2')
    .replace(/:$/gm, '')
    // With the icon gone its button's words are its name again.
    .replace(/^(\s*- button "([^"]*)")\n\s+- text: \2$/gm, '$1');

const withoutAllowed = (read: string) => read.replace(/ in the background/g, '').split('\n').filter((line) => !ALLOWED.test(line)).join('\n');

interface Read {
  text: string;
  aria: string;
}

async function readRegion(region: Locator, m: Inbox = studio): Promise<Read> {
  if ((await region.count()) === 0) return { text: '(absent)', aria: '(absent)' };
  const one = region.first();
  const [text, aria] = await Promise.all([one.innerText({ timeout: 2_000 }).catch(() => '(absent)'), one.ariaSnapshot({ timeout: 2_000 }).catch(() => '(absent)')]);
  return { text: withoutAllowed(plain(text, m)), aria: withoutAllowed(withoutIcon(plain(aria, m))) };
}

/** A region's picture (the whole page when the region is not there), never waiting long. */
async function picture(loc: Locator, file: string): Promise<boolean> {
  try {
    await loc.page().bringToFront();
    if ((await loc.count()) > 0) {
      await loc.first().scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
      await loc.first().screenshot({ path: file, timeout: 5_000, animations: 'disabled' });
    } else await loc.page().screenshot({ path: file, timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
let shotNo = 0;

/**
 * The same region for both agents, read until it settles the same (8 s). A difference left after that is soft-failed,
 * with both pictures and both texts kept.
 */
async function same(step: string, regionName: string, here: () => Locator, boat: () => Locator, m: Inbox = studio, shown = true, even: (aria: string) => string = (x) => x): Promise<void> {
  // A region missing on both sides would read the same: it must be there for the agent here.
  if (shown) {
    let visible = false;
    for (const end = Date.now() + 15_000; !visible && Date.now() < end; ) {
      await unfoldQuiet(here().page());
      visible = await here().first().waitFor({ state: 'visible', timeout: 1_000 }).then(() => true, () => false);
    }
    if (!visible) await here().page().screenshot({ path: join(out, `missing-${slug(step)}-${slug(regionName)}.png`) }).catch(() => {});
    expect.soft(visible, `${step} · ${regionName}: shown for the agent here (missing-${slug(step)}-${slug(regionName)}.png)`).toBe(true);
  }
  let a: Read = { text: '', aria: '' };
  let b: Read = { text: '', aria: '' };
  const end = Date.now() + 8_000;
  do {
    // A row that moved while its list was open waits behind Show, or folds into Quiet: shown as a person would.
    if (Date.now() > end - 7_000) for (const page of new Set([here().page(), boat().page()])) await unfoldQuiet(page);
    [a, b] = await Promise.all([readRegion(here(), m), readRegion(boat(), m)]);
    [a.aria, b.aria] = [even(a.aria), even(b.aria)];
    if (a.text === b.text && a.aria === b.aria) return;
    await new Promise((r) => setTimeout(r, 250));
  } while (Date.now() < end);
  const name = `${String(++shotNo).padStart(2, '0')}-${slug(step)}-${slug(regionName)}`;
  const pictures: string[] = [];
  for (const [side, loc] of [['here', here()], ['boat', boat()]] as const) {
    if (await picture(loc, join(out, `${name}-${side}.png`))) pictures.push(`boat-parity/${name}-${side}.png`);
  }
  const diff = { step, region: regionName, here: `${a.text}\n---\n${a.aria}`, boat: `${b.text}\n---\n${b.aria}`, pictures };
  differences.push(diff);
  keepDifferences();
  expect.soft(`${b.text}\n---\n${b.aria}`, `${step} · ${regionName}: the agent on boat reads differently (${pictures.join(', ')})`).toBe(`${a.text}\n---\n${a.aria}`);
}

const listRow = (page: Page, thread: string) => page.locator(`#ib-list [data-row="${thread}"]`);
const sideEntry = (page: Page, launch: string) => page.locator(`[data-agent-state]:has([data-agent-more="${launch}"])`);
const pane = (page: Page) => page.locator('section.ib-pane');
const coRow = (page: Page, thread: string) => page.locator(`[data-coordinator-list] [data-co-row="${thread}"]`);
let coordinator: Page;

/** Quiet starts folded (a read thread with nothing waiting sits there): open it, as a person would, so its rows are drawn. */
async function unfoldQuiet(page: Page): Promise<void> {
  // A list open while threads move holds what came in behind its "N … Show" line: shown as a person would.
  const held = page.locator('#ib-list').getByRole('button', { name: / Show$/ });
  if ((await held.count()) > 0) await held.first().click().catch(() => {});
  const quiet = page.locator('[data-section-id="quiet"] button.ib-band:not([aria-expanded="true"])');
  if ((await quiet.count()) > 0) await quiet.first().click().catch(() => {});
}

/** Every region that shows the two, on this computer's window, the phone and the linked computer's. */
async function compare(step: string, opts: { phone?: boolean; far?: boolean; gone?: boolean; listGone?: boolean } = {}): Promise<void> {
  const shown = !opts.gone;
  const rowShown = shown && !opts.listGone;
  // A list open while threads move holds what came in behind its "N replies from … Show" line: shown as a person would.
  for (const page of [list, laptopList]) {
    const held = page.locator('#ib-list').getByRole('button', { name: / Show$/ });
    if ((await held.count()) > 0) await held.first().click().catch(() => {});
    await unfoldQuiet(page);
  }
  console.log(`[boat-parity] ${new Date().toISOString().slice(11, 19)} ${step}`);
  await same(step, 'list row', () => listRow(list, A.thread), () => listRow(list, B.thread), studio, rowShown);
  await same(step, 'sidebar agent', () => sideEntry(list, A.launch), () => sideEntry(list, B.launch), studio, rowShown);
  await same(step, 'thread', () => pane(A.pane), () => pane(B.pane), studio, shown);
  if (coordinator) await same(step, "coordinator's Threads panel row", () => coRow(coordinator, A.thread), () => coRow(coordinator, B.thread), studio, shown);
  if (opts.phone !== false) await same(step, 'phone thread', () => pane(A.phone), () => pane(B.phone), studio, shown);
  if (opts.far !== false) {
    await same(step, 'linked computer: list row', () => listRow(laptopList, A.thread), () => listRow(laptopList, B.thread), laptop, rowShown);
    await same(step, 'linked computer: thread', () => pane(A.far), () => pane(B.far), laptop, shown);
  }
}

/**
 * The one difference there must be: the boat icon on the agent on boat, in the row, the sidebar and the thread, and on
 * no agent here. Read by its accessible name (`withoutIcon` takes it out of the comparison).
 */
async function iconCheck(step: string): Promise<void> {
  const boatIcon = (loc: Locator) => loc.getByRole('img', { name: /\bboat\b/i });
  for (const [region, here, boat] of [
    ['list row', listRow(list, A.thread), listRow(list, B.thread)],
    ['sidebar agent', sideEntry(list, A.launch), sideEntry(list, B.launch)],
    ['thread', pane(A.pane), pane(B.pane)],
  ] as const) {
    await expect.poll(() => boatIcon(boat).count(), { timeout: 15_000 }).toBeGreaterThan(0).catch(() => {});
    const [onHere, onBoat] = [await boatIcon(here).count(), await boatIcon(boat).count()];
    if (onBoat === 0 || onHere > 0) {
      const name = `${String(++shotNo).padStart(2, '0')}-${slug(step)}-boat-icon-${slug(region)}`;
      await picture(here, join(out, `${name}-here.png`));
      await picture(boat, join(out, `${name}-boat.png`));
      differences.push({ step, region: `${region}: the boat icon`, here: `boat icons: ${onHere}`, boat: `boat icons: ${onBoat}`, pictures: [`boat-parity/${name}-here.png`, `boat-parity/${name}-boat.png`] });
    }
    expect.soft(onBoat, `${step} · ${region}: the agent on boat shows the boat icon`).toBeGreaterThan(0);
    expect.soft(onHere, `${step} · ${region}: the agent here shows no boat icon`).toBe(0);
  }
}

async function openPage(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${url}: ${error.message}`));
  await page.goto(url);
  return page;
}

// ---------------------------------------------------------------- the day

test.describe.configure({ mode: 'default' });
test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(join(repo, 'apps/hook/dist/inbox.html')), 'build the apps first (bun run --cwd apps/review build && bun run build:hook)').toBe(true);
  // A failed test restarts the worker (and this): only the first one clears the folder; the others add to its list.
  if (test.info().workerIndex === 0) rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  earlier = existsSync(join(out, 'differences.json')) ? (JSON.parse(readFileSync(join(out, 'differences.json'), 'utf8')) as Difference[]) : [];
  studio = await startInbox();
  laptop = await startInbox('Laptop');
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', laptop.url, '--back', studio.url);
  expect(linked.status, linked.err).toBe(0);
  await openContexts(browser);
});

async function openContexts(browser: Browser): Promise<void> {
  desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
  phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  far = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
}

test.afterAll(async () => {
  try {
    keepDifferences();
    writeFileSync(join(out, 'not-exercised.json'), JSON.stringify({ NOT_EXERCISED, errors }, null, 2));
    for (const c of [desktop, phone, far]) await c?.close().catch(() => {});
    for (const m of [studio, laptop]) {
      if (m?.proc.exitCode === null) {
        const exited = new Promise((done) => m.proc.once('exit', done));
        m.proc.stdin.write('{"stop":true}\n');
        await exited;
      }
    }
  } finally {
    await removeInboxScratch();
  }
});

test('an agent on boat reads as one here, step by step, in every region of the window', async () => {
  test.setTimeout(1_200_000);
  // A start: one here, one on boat, same words, same name.
  // The fake's cue is not in the title: each later item names that, and it would ask again.
  const words = 'Tidy the notes.\n\nPlease APPROVE this.';
  const a = await startAgent(studio.here, words, 'Tidy', 'start-here');
  const b = await startAgent(studio.there, words, 'Tidy', 'start-boat');
  for (const { thread } of [a, b]) await expect.poll(async () => (await rowOf(thread))?.questions?.open, { timeout: 60_000, message: 'its permission card' }).toBe(1);
  for (const one of [a, b]) one.session = await sessionOf(one.thread);
  list = await openPage(desktop, studio.url);
  const [paneA, paneB] = [await openPage(desktop, `${studio.url}/#thread=${a.thread}`), await openPage(desktop, `${studio.url}/#thread=${b.thread}`)];
  const [phoneA, phoneB] = [await openPage(phone, `${studio.url}/#thread=${a.thread}`), await openPage(phone, `${studio.url}/#thread=${b.thread}`)];
  laptopList = await openPage(far, laptop.url);
  const [farA, farB] = [await openPage(far, `${laptop.url}/#thread=${a.thread}`), await openPage(far, `${laptop.url}/#thread=${b.thread}`)];
  A = { side: 'here', ...a, pane: paneA, phone: phoneA, far: farA };
  B = { side: 'boat', ...b, pane: paneB, phone: phoneB, far: farB };

  // The permission card.
  await both('the permission card', (row) => row?.questions?.open === 1);
  await compare('01 start, permission card');
  await iconCheck('01 start');
  const machines = (await tell<{ machines: { id: string; state: string }[] }>(studio, { machines: true })).machines;
  expect(machines, 'the agent on boat runs on a machine of its own, and the one here on none').toHaveLength(1);

  // Allow once, pressed in each thread's window.
  for (const agent of [A, B]) await pane(agent.pane).getByRole('button', { name: 'Approve', exact: true }).click();
  await both('its turn over', (row) => !!row && !row.run && row.questions?.open === 0);
  await compare('02 allowed, turn over');

  // A question with choices and a picture (the agent's own send_message), then the answer pressed in the window.
  for (const agent of [A, B]) {
    writeFileSync(join(agent.folder, 'screen.png'), Buffer.from(PNG, 'base64'));
    await agentSays(agent, { body: QUESTION, attachments: ['screen.png'] });
  }
  await both('the question', (row) => row?.questions?.open === 1);
  await compare('03 question with choices and a picture');
  for (const agent of [A, B]) {
    const p = pane(agent.pane);
    await p.getByRole('radio', { name: /^Blue/ }).or(p.getByRole('button', { name: /^Blue/ })).first().click();
    await p.getByRole('button', { name: /^Send/ }).first().click();
  }
  await both('answered', (row) => !!row && row.questions?.open === 0);
  await expect.poll(() => turnsWith('Which colour?'), { timeout: 45_000, message: 'both got the answer as a turn' }).toBe(2);
  await both('its turn on the answer over', (row) => !!row && !row.run, 45_000);
  await compare('04 the answer');

  // Live steps while it works, and a reply while it works.
  for (const agent of [A, B]) await reply(agent, 'SLOW BACKGROUND run the suite');
  await both('working', (row) => row?.run === 'working');
  await compare('05 working, live steps');
  for (const agent of [A, B]) await reply(agent, 'Also check the docs.');
  await both('the reply is in the thread', async (_row, agent) => (await pane(agent.pane).innerText()).includes('Also check the docs.'));
  await compare('06 a reply while it works');

  // Stop, pressed in each thread's window, then a reply after Stop.
  for (const agent of [A, B]) await press(studio, `/api/inbox/launch/${agent.launch}/stop`);
  await both('stopped', (_row, _agent, run) => run?.state === 'stopped');
  await compare('07 stopped');
  for (const agent of [A, B]) await reply(agent, 'Go on.');
  await both('going again, then idle', (row) => !!row && !row.run, 45_000);
  await tell(studio, { codex: { turnMs: 400, backgroundDone: true } });
  await compare('08 a reply after Stop');

  // A failed turn, and Try again.
  await tell(studio, { codex: { turnMs: 400, failTurn: 'The model is overloaded.', backgroundDone: true } });
  for (const agent of [A, B]) await reply(agent, 'Try the migration.');
  await both('the failure', async (_row, agent) => (await pane(agent.pane).innerText()).includes('overloaded'));
  await compare('09 a failed turn');
  await tell(studio, { codex: { turnMs: 400, failTurn: null, backgroundDone: true } });
  for (const agent of [A, B]) {
    const again = pane(agent.pane).getByRole('button', { name: /^Try again/ });
    if ((await again.count()) > 0) await again.first().click();
  }
  await both('idle after Try again', (row) => !!row && !row.run, 45_000);
  await compare('10 Try again');

  // Its machine falls asleep while it is idle; the one here just sits there. Then a reply.
  const slept = await tell<{ slept: number }>(studio, { sleep: true });
  expect(slept.slept, 'the boat machine was up, and fell asleep').toBe(1);
  await new Promise((r) => setTimeout(r, 1_000));
  await compare('11 idle, its machine asleep');
  for (const agent of [A, B]) await reply(agent, 'Are you there?');
  await expect.poll(() => turnsWith('Are you there?'), { timeout: 45_000, message: 'both took the reply' }).toBe(2);
  await both('idle again', (row) => !!row && !row.run, 45_000);
  await compare('12 a reply after its machine slept');

  // The thread's More menu, opened in each thread's window: every item it offers (what the regions above never show).
  const threadMenu = (page: Page) => page.locator('[data-thread-menu]');
  // Read is what the window in front makes it, and only one of the two can be: both are, before their menus say so.
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/read`);
  await both('read', (row) => row?.unread !== true);
  for (const agent of [A, B]) {
    await agent.pane.bringToFront();
    await pane(agent.pane).locator('[data-thread-more]').first().click();
    await expect(threadMenu(agent.pane)).toBeVisible();
  }
  await same('12 at rest', "thread's More menu", () => threadMenu(A.pane), () => threadMenu(B.pane));
  for (const agent of [A, B]) await agent.pane.keyboard.press('Escape');
  // The sidebar agent's options menu, one at a time in the list's window.
  const agentMenus: Read[] = [];
  for (const agent of [A, B]) {
    await list.bringToFront();
    await list.locator(`[data-agent-more="${agent.launch}"]`).click();
    const menu = list.locator(`[data-agent-menu="${agent.launch}"]`);
    await expect(menu).toBeVisible();
    agentMenus.push(await readRegion(menu));
    await menu.screenshot({ path: join(out, `agent-menu-${agent.side}.png`) }).catch(() => {});
    await list.keyboard.press('Escape');
  }
  const [menuA, menuB] = [agentMenus[0]!, agentMenus[1]!];
  // The agent's own name is the same; its menu's label is its name.
  if (menuA.text !== menuB.text || menuA.aria !== menuB.aria) {
    differences.push({ step: '12 at rest', region: "sidebar agent's options menu", here: `${menuA.text}\n---\n${menuA.aria}`, boat: `${menuB.text}\n---\n${menuB.aria}`, pictures: ['boat-parity/agent-menu-here.png', 'boat-parity/agent-menu-boat.png'] });
    keepDifferences();
  }
  expect.soft(`${menuB.text}\n---\n${menuB.aria}`, "12 at rest · sidebar agent's options menu: the agent on boat's reads as the one here").toBe(`${menuA.text}\n---\n${menuA.aria}`);

  // Rename, pin, tag, Mark read and unread.
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/name`, { name: 'Tidy up' });
  await compare('13 renamed', { phone: false });
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/pin`, { pinned: true });
  await compare('14 pinned', { phone: false });
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/tags`, { name: 'Work', on: true });
  await compare('15 tagged', { phone: false });
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/read`);
  await compare('16 marked read', { phone: false });
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/unread`);
  await compare('17 marked unread', { phone: false });

  // Archive and its undo.
  for (const agent of [A, B]) await press(studio, `/api/inbox/messages/${agent.thread}/resolve`, { resolved: true });
  await compare('18 archived', { phone: false, gone: true });
  for (const agent of [A, B]) await press(studio, `/api/inbox/messages/${agent.thread}/resolve`, { resolved: false });
  await compare('19 archive undone', { phone: false });

  // A coordinator (an agent's chat made one) adopts both: its Threads panel lists them.
  const chat = (await agentSays(A, { reply_to: undefined, agent_host: 'claude-code', agent_session: 'ses-coordinator', subject: 'Release week', body: 'I look after the release.' })).thread_id as string;
  await press(studio, '/api/inbox/coordinators', { thread_id: chat, name: 'Release week' });
  for (const agent of [A, B]) {
    const res = await fetch(`${studio.url}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: 'ses-coordinator' }, verb: 'adopt', thread: agent.thread }) });
    expect(res.status, await res.text()).toBe(200);
  }
  coordinator = await openPage(desktop, `${studio.url}/#thread=${chat}`);
  // A coordinator's workers leave the Inbox list (inbox-coordinator.md): the list rows must be gone for both alike.
  await compare('20 adopted by a coordinator', { listGone: true });

  // Search: the thread's name, both results (which of two equal matches is selected first is the list's order, not the thread's).
  await list.bringToFront();
  await list.getByRole('button', { name: 'Search' }).click();
  await list.keyboard.type('Tidy');
  const result = (thread: string) => list.locator(`[role="dialog"] [data-result-id="${thread}"]`);
  await same('20 search', 'search result', () => result(A.thread), () => result(B.thread), studio, true, (aria) => aria.replace(/ \[selected\]/g, ''));
  await list.keyboard.press('Escape');

  // The coordinator's Threads panel: a coordinator adopted both.
  // With a keyboard alone: Tab through each thread from its heading, what each stop is called.
  const tabs = async (page: Page) => {
    await page.bringToFront();
    await pane(page).locator('h2').first().click();
    const said: string[] = [];
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      said.push(await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el ? `${el.getAttribute('role') ?? el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.innerText ?? '').trim().slice(0, 80)}"` : 'none'; }));
    }
    return withoutAllowed(plain(said.join('\n')));
  };
  const [tabA, tabB] = [await tabs(A.pane), await tabs(B.pane)];
  if (tabA !== tabB) {
    differences.push({ step: '21 keyboard', region: 'Tab order in the thread', here: tabA, boat: tabB, pictures: [] });
    expect.soft(tabB, 'keyboard: the Tab order through the thread on boat').toBe(tabA);
  }

  // Delete the thread (its menu's Delete), then what is left of each agent.
  for (const agent of [A, B]) await press(studio, `/api/inbox/threads/${agent.thread}/delete`);
  await compare('22 thread deleted', { phone: false, gone: true });
  // No window shows either agent any more; the machine, which costs the person money, goes with its thread.
  await expect.poll(async () => (await tell<{ machines: unknown[] }>(studio, { machines: true })).machines.length, { message: "deleting a boat agent's thread deletes its machine", timeout: 25_000 }).toBe(0);

  // Delete the agent (the sidebar's agent menu: launch/:id/delete): its machine goes with it.
  const answers: string[] = [];
  for (const agent of [A, B]) {
    const res = await fetch(`${studio.url}/api/inbox/launch/${agent.launch}/delete`, { method: 'POST', headers: { Origin: studio.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: studio.session, server_session: studio.session }) });
    answers.push(`${agent.side}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  writeFileSync(join(out, 'after-agent-delete.json'), JSON.stringify({ answers, sidebarHere: await sideEntry(list, A.launch).count(), sidebarBoat: await sideEntry(list, B.launch).count() }, null, 2));
  await compare('23 agent deleted', { phone: false, far: false, gone: true });
  await expect.poll(async () => (await tell<{ machines: unknown[] }>(studio, { machines: true })).machines.length, { message: 'deleting a boat agent deletes its machine', timeout: 20_000 }).toBe(0);
});

test('ten of each, mixed: the list reads in the same order and with the same unread state', async () => {
  test.setTimeout(300_000);
  await tell(studio, { codex: { turnMs: 300 } });
  const pairs: { here: string; boat: string }[] = [];
  for (let i = 1; i <= 10; i++) {
    const here = await startAgent(studio.here, `Job ${i}: say hello.`, `Job ${i}`, `job-here-${i}`);
    const boat = await startAgent(studio.there, `Job ${i}: say hello.`, `Job ${i}`, `job-boat-${i}`);
    pairs.push({ here: here.thread, boat: boat.thread });
  }
  for (const { here, boat } of pairs) for (const thread of [here, boat]) await expect.poll(async () => { const row = await rowOf(thread); return !!row && !row.run && (await turnsWith(`Job`)) >= 20; }, { timeout: 60_000 }).toBe(true);
  // A few read, the same on each side.
  for (const i of [1, 4, 7]) for (const thread of [pairs[i]!.here, pairs[i]!.boat]) await press(studio, `/api/inbox/threads/${thread}/read`);
  const page = await openPage(desktop, studio.url);
  await expect(page.locator('#ib-list [data-row]').or(page.locator('[data-section-id="quiet"] button.ib-band')).first()).toBeVisible({ timeout: 30_000 });
  await unfoldQuiet(page);
  await expect(listRow(page, pairs[9]!.boat)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_000);
  const rows = await page.locator("#ib-list [data-row]").evaluateAll((els) => els.map((el) => ({ id: el.getAttribute('data-row')!, unread: !!el.querySelector('.ib-u'), text: (el as HTMLElement).innerText })));
  const kind = new Map(pairs.flatMap(({ here, boat }) => [[here, 'here'], [boat, 'boat']] as const));
  // Unread as the window has it: the list's own row (`unread`, what draws the row bold) and the bold mark in the DOM.
  const unreadOf = new Map<string, boolean>();
  for (const r of rows) if (kind.has(r.id)) unreadOf.set(r.id, (await rowOf(r.id))?.unread === true);
  const shown = rows.filter((r) => kind.has(r.id)).map((r) => ({ side: kind.get(r.id)!, name: /Job \d+/.exec(r.text)?.[0] ?? '?', unread: r.unread || unreadOf.get(r.id)!, text: plain(r.text) }));
  await page.screenshot({ path: join(out, 'ten-of-each-list.png'), fullPage: true });
  writeFileSync(join(out, 'ten-of-each.json'), JSON.stringify(shown, null, 2));
  expect(shown).toHaveLength(20);
  // Pair by name: the two of a job read alike, unread state and words.
  for (let i = 1; i <= 10; i++) {
    const [h, b] = [shown.find((r) => r.side === 'here' && r.name === `Job ${i}`), shown.find((r) => r.side === 'boat' && r.name === `Job ${i}`)];
    if (h?.text !== b?.text || h?.unread !== b?.unread) differences.push({ step: '24 ten of each', region: `Job ${i} row`, here: JSON.stringify(h), boat: JSON.stringify(b), pictures: ['boat-parity/ten-of-each-list.png'] });
    expect.soft(b, `Job ${i}: the boat row reads as the one here`).toEqual(h ? { ...h, side: 'boat' } : h);
  }
  // Order: by when each last moved, whichever side; the names alone must go 10, 10, 9, 9 … (each job's two together).
  const names = shown.map((r) => r.name);
  const expected = Array.from({ length: 10 }, (_, k) => `Job ${10 - k}`).flatMap((n) => [n, n]);
  if (JSON.stringify(names) !== JSON.stringify(expected)) differences.push({ step: '24 ten of each', region: 'list order', here: expected.join(', '), boat: names.join(', ') + ' — sides: ' + shown.map((r) => r.side[0]).join(''), pictures: ['boat-parity/ten-of-each-list.png'] });
  expect.soft(names, 'the list orders the twenty by when they moved, the boat ones among the others').toEqual(expected);
  keepDifferences();
});

test("deleting the agent (the sidebar's Delete) ends it alike, and its boat machine goes", async () => {
  test.setTimeout(180_000);
  await tell(studio, { codex: { turnMs: 300 } });
  const here = await startAgent(studio.here, 'Say hello.', 'Short', 'short-here');
  const boat = await startAgent(studio.there, 'Say hello.', 'Short', 'short-boat');
  for (const thread of [here.thread, boat.thread]) await expect.poll(async () => { const row = await rowOf(thread); return !!row && !row.run; }, { timeout: 60_000 }).toBe(true);
  const before = (await tell<{ machines: { id: string }[] }>(studio, { machines: true })).machines.length;
  const answers: string[] = [];
  for (const launch of [here.launch, boat.launch]) {
    const res = await fetch(`${studio.url}/api/inbox/launch/${launch}/delete`, { method: 'POST', headers: { Origin: studio.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: studio.session }) });
    answers.push(`${res.status} ${(await res.text()).replace(/lch_[A-Za-z0-9]+/g, 'lch_ID').slice(0, 200)}`);
  }
  expect.soft(answers[1], 'the agent on boat is deleted as the one here is').toBe(answers[0]);
  const page = await openPage(desktop, `${studio.url}/#thread=${boat.thread}`);
  const pageHere = await openPage(desktop, `${studio.url}/#thread=${here.thread}`);
  await same('25 agent deleted', 'thread', () => pane(pageHere), () => pane(page));
  await expect.poll(async () => (await tell<{ machines: unknown[] }>(studio, { machines: true })).machines.length, { message: 'deleting a boat agent deletes its machine', timeout: 20_000 }).toBe(before - 1);
  keepDifferences();
});
