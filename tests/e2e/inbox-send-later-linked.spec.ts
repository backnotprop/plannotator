/**
 * Send later across linked computers (docs/agent-guides/inbox-later.md, "Linked computers"), in a real browser against
 * compiled Inboxes on loopback, linked both ways through the real CLI pairing. Studio is the window's computer; Laptop
 * is the linked one, whose agents wrote the threads.
 *
 *  a. A reply scheduled in Studio's window in Laptop's thread waits on Laptop (Studio keeps nothing): its line shows in
 *     both windows; Edit, Cancel and Send now work from either; at its time Laptop sends it once, Studio's window closed.
 *  b. A New message scheduled from Studio for Laptop's agent: its row in both lists; Cancel from Laptop's window.
 *  c. Laptop on an older Inbox (PLANNOTATOR_E2E_OLD_BINARY, the v0.29.44 build): the box says "Update Laptop to send
 *     later there" before anything is scheduled, Send keeps the words, nothing is written, no console error.
 *  d. Laptop away: the box says "Laptop cannot be reached now." and nothing is scheduled anywhere (never on Studio).
 *  C. A coordinator's chat (its one-line pill): + → Send later, the time picked, the waiting line, sent once.
 *
 * Pictures, the whole window at 1900 × 1000 in the owner's look (PLANNOTATOR_SEND_LATER_SHOTS). Made-up names only.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const oldBinary = process.env.PLANNOTATOR_E2E_OLD_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLD_BINARY) : null;
const shots = resolve(process.env.PLANNOTATOR_SEND_LATER_SHOTS ?? join(repo, '.local/proof/send-later'));
const CLOSED = 'http://127.0.0.1:9';
const WIDE = { width: 1900, height: 1000 };
const WORDS = 'Merge the retry worker once the morning deploy has settled, and tell Bob Tully when the dashboards are green.';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string; bin: string; folders: Record<string, string>; fake: FakeClaude | null }

/** `agents`: a stand-in Claude Code New message can start there (tests/helpers/fake-claude). */
function machine(name: string, bin = binary, agents = false): Machine {
  const root = inboxScratch(`plannotator-send-later-linked-${name.toLowerCase()}-`);
  const binDir = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [binDir, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(binDir, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(binDir, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], favicon: 'glass', inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const folders = Object.fromEntries(['harbor', 'fern-api', 'quill-docs'].map((project) => [project, scratchProject(join(root, 'code'), project)]));
  const fake = agents ? installFakeClaude({ bin: binDir, state: join(root, 'fake-claude') }) : null;
  if (fake) {
    fake.configure({ body: 'On it: the release note goes to Bob Tully once the dashboards are green.' });
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
    writeFileSync(join(root, '.claude.json'), JSON.stringify({ projects: Object.fromEntries(Object.values(folders).map((folder) => [folder, { hasTrustDialogAccepted: true }])) }));
  }
  return {
    name, root, dataDir, id: '', url: '', bin, folders, fake,
    env: {
      PATH: `${binDir}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, // The sandbox would hide the stand-in Claude Code on Laptop (tests/agent-cli-stubs.test.ts OWN_FAKES).
      ...(fake ? {} : { PLANNOTATOR_TEST_SANDBOX: root }), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`, PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
      ...(fake ? { SHELL: fake.shell } : {}),
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(m.bin, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T = Record<string, any>>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;
async function press(m: Machine, path: string, body: Record<string, unknown>): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(m, '/api/inbox/health');
  const res = await fetch(`${base(m)}${path}`, { method: 'POST', headers: { Origin: base(m), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Record<string, any>;
}
async function say(m: Machine, project: string, session: string, args: Record<string, unknown>): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: m.folders[project], agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
}
const later = async (m: Machine) => (await read(m, '/api/inbox/later')).later as Record<string, any>[];
/** Not sent yet (the list keeps sent ones for 7 days). */
const unsent = async (m: Machine) => (await later(m)).filter((r) => r.state !== 'sent');
const mine = async (m: Machine, thread: string, words: string) => ((await read(m, `/api/inbox/threads/${thread}`)).thread.messages as { author: { kind: string }; body: string }[]).filter((x) => x.author.kind === 'person' && String(x.body).includes(words)).length;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
  await press(m, '/api/inbox/settings', { notifications: { dismissed: true } });
}

/** Two Inboxes linked both ways; Studio's machines read says Laptop is online. */
async function pair(studio: Machine, laptop: Machine): Promise<void> {
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  await expect.poll(async () => (await read<{ machines: { id: string; state: string }[] }>(studio, '/api/inbox/machines')).machines.find((x) => x.id === laptop.id)?.state, { timeout: 30_000 }).toBe('online');
}

const THREADS: [string, string, string][] = [
  ['harbor', 'Retry worker for Stripe 409s: keep the idempotency key and back off', 'The plan is ready for your read.'],
  ['harbor', 'Dead-letter queue view lists charges that still conflict after three tries', 'Done, with a test per state.'],
  ['fern-api', 'Rate limits per API key instead of per IP address for the public endpoints', 'Numbers below.'],
  ['fern-api', 'Pagination cursors that survive a reindex of the search tables', 'Two options.'],
  ['quill-docs', 'Rewrite the getting-started page for the new install command', 'Draft is up.'],
  ['quill-docs', 'Dark mode code blocks lose contrast on the changelog page', 'Fixed.'],
];
async function seed(m: Machine, tag: string): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, [project, subject, body]] of THREADS.entries()) ids.push((await say(m, project, `ses-${tag}-${index}`, { subject, body })).thread_id);
  return ids;
}

async function windowOn(browser: Browser, m: Machine): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: WIDE, colorScheme: 'dark', deviceScaleFactor: 2 });
  // WebKit knows none of these permissions.
  if (browser.browserType().name() !== 'webkit') await context.grantPermissions(['clipboard-read', 'clipboard-write', 'notifications'], { origin: new URL(m.url).origin });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => void (!error.message.includes('due to access control checks') && errors.push(error.message)));
  // WebKit reports a read cut off by the page's own navigation as an access control error: not the page's.
  page.on('console', (message) => void (message.type() === 'error' && !message.text().includes('due to access control checks') && errors.push(`console: ${message.text()}`)));
  await page.goto(m.url);
  await page.locator('[data-thread-id]').first().waitFor();
  if (await page.locator('[data-state="expanded"]:has(> [data-sidebar]), [data-state="expanded"][data-collapsible]').count()) {
    await page.locator('[data-sidebar="trigger"]:visible').first().click();
    await page.waitForTimeout(400);
  }
  return { context, page, errors };
}
async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(1250, 60);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' });
}
/** A 2x close-up of what the picture is about: the boxes of `parts`, with a margin. */
async function closeUp(page: Page, name: string, parts: string[]): Promise<void> {
  const boxes = (await Promise.all(parts.map((sel) => page.locator(sel).first().boundingBox()))).filter((b) => b !== null);
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - 16);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - 16);
  const right = Math.min(WIDE.width, Math.max(...boxes.map((b) => b.x + b.width)) + 16);
  const bottom = Math.min(WIDE.height, Math.max(...boxes.map((b) => b.y + b.height)) + 16);
  await page.screenshot({ path: join(shots, `${name}-2x.png`), scale: 'device', clip: { x, y, width: right - x, height: bottom - y } });
}
async function openReply(page: Page, thread: string): Promise<void> {
  await openRow(page, thread);
  // Reply, or Edit draft once a Cancel put words back (a draft may open the box by itself).
  await expect(async () => {
    if (!(await page.locator('.ib-rbox textarea').count())) await page.locator('.ib-pfoot [data-reply-button]').click({ timeout: 3_000 });
    await expect(page.locator('.ib-rbox textarea')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator('.ib-rbox textarea')).toBeVisible();
}
async function pickHour(page: Page, scope = '.ib-rbox'): Promise<void> {
  await page.locator(`${scope} [data-reply-plus]`).first().click();
  await page.locator('[data-reply-plus-item="later"]').click();
  await page.locator('[data-reply-plus-menu] [data-snooze-choice="hour"]').click();
}
const line = (page: Page) => page.locator('[data-later-line="waiting"]');
/**
 * Opens a thread by its address: a thread read in one window is read on both computers, so it may stand in a closed
 * section (Quiet) of the other window's list.
 */
async function openRow(page: Page, thread: string): Promise<void> {
  await page.goto(`${new URL(page.url()).origin}/#thread=${thread}`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${thread}"]`)).toBeVisible({ timeout: 40_000 });
}
async function act(page: Page, what: 'send_now' | 'edit' | 'cancel'): Promise<void> {
  await line(page).locator('.ib-later-words').hover();
  await page.locator(`[data-later-act="${what}"]`).click();
}

// One worker runs them in order; a failure starts a fresh pair for the next (beforeAll) instead of skipping the rest.
test.describe.configure({ mode: 'default' });
test.afterAll(async () => removeInboxScratch());

let studio: Machine;
let laptop: Machine;
let threads: string[] = [];

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop', binary, true);
  await pair(studio, laptop);
  await seed(studio, 'studio');
  threads = await seed(laptop, 'laptop');
  // New message may start agents on Laptop (as inbox-send-later-new.spec.ts turns it on after the start).
  const config = join(laptop.dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>), inboxLaunch: { enabled: true } }));
  await expect.poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((x) => x.id === laptop.id)?.marks?.includes('send-later') ?? false, { timeout: 30_000 }).toBe(true);
});

test("a. a reply scheduled in Studio's window for Laptop's thread waits on Laptop, shows in both windows, and goes once", async ({ browser }) => {
  test.setTimeout(300_000);
  const thread = threads[0]!;
  const s = await windowOn(browser, studio);
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill(WORDS);
  await pickHour(s.page);
  await expect(s.page.locator('[data-later-at]')).toBeVisible();
  await expect(s.page.locator('[data-later-blocked]')).toHaveCount(0);
  await s.page.locator('[data-reply-send]').click();
  await expect(line(s.page)).toContainText('Merge the retry worker');
  // Kept on Laptop, the thread's computer; Studio keeps nothing, and nothing is in the thread yet.
  await expect.poll(async () => (await later(laptop)).length).toBe(1);
  expect(await later(studio)).toEqual([]);
  expect(await mine(laptop, thread, 'Merge the retry worker')).toBe(0);
  await shot(s.page, 'L-1-studio-waiting-reply-in-laptops-thread');

  // Laptop's own window shows the same line.
  const l = await windowOn(browser, laptop);
  await openRow(l.page, thread);
  await expect(line(l.page)).toContainText('Merge the retry worker');

  // Edit from Studio: the words come back to Studio's box with the time on Send; Send keeps it on Laptop again.
  await act(s.page, 'edit');
  await expect(s.page.locator('.ib-rbox textarea')).toHaveValue(/Merge the retry worker/);
  await expect(s.page.locator('[data-later-at]')).toBeVisible();
  await expect.poll(async () => (await later(laptop)).length).toBe(0);
  await s.page.locator('[data-reply-send]').click();
  await expect(line(s.page)).toHaveCount(1);
  await expect.poll(async () => (await later(laptop)).length).toBe(1);

  // Cancel from Laptop's window: Studio's line goes too.
  await l.page.reload();
  await openRow(l.page, thread);
  await act(l.page, 'cancel');
  await expect.poll(async () => (await later(laptop)).length).toBe(0);
  await expect(line(s.page)).toHaveCount(0, { timeout: 40_000 });

  // Scheduled from Studio again; Edit from Laptop's window: the words come to Laptop's box with the time on its Send,
  // and Laptop's Send keeps it there; Studio's window shows the line again.
  await s.page.reload();
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill(`${WORDS} (edited on Laptop)`);
  await pickHour(s.page);
  await s.page.locator('[data-reply-send]').click();
  await expect.poll(async () => (await later(laptop)).length).toBe(1);
  await l.page.reload();
  await openRow(l.page, thread);
  await act(l.page, 'edit');
  await expect(l.page.locator('.ib-rbox textarea')).toHaveValue(/\(edited on Laptop\)/);
  await expect(l.page.locator('[data-later-at]')).toBeVisible();
  await expect.poll(async () => (await later(laptop)).length).toBe(0);
  await l.page.locator('[data-reply-send]').click();
  await expect(line(l.page)).toHaveCount(1);
  await expect.poll(async () => (await later(laptop)).length).toBe(1);
  await s.page.reload();
  await openRow(s.page, thread);
  await expect(line(s.page)).toContainText('(edited on Laptop)');

  // Cancel from Studio's window: Laptop's line goes too, and nothing was sent.
  await act(s.page, 'cancel');
  await expect.poll(async () => (await later(laptop)).length).toBe(0);
  await expect(line(l.page)).toHaveCount(0, { timeout: 40_000 });
  expect(await mine(laptop, thread, '(edited on Laptop)')).toBe(0);

  // Send now from Laptop's window, for one scheduled in Studio's: once, in Laptop's thread.
  await s.page.reload();
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill(`${WORDS} (now from Laptop)`);
  await pickHour(s.page);
  await s.page.locator('[data-reply-send]').click();
  await expect.poll(async () => (await later(laptop)).length).toBe(1);
  await l.page.reload();
  await openRow(l.page, thread);
  await act(l.page, 'send_now');
  await expect.poll(() => mine(laptop, thread, '(now from Laptop)'), { timeout: 30_000 }).toBe(1);

  // Send now from Studio's window: once, in Laptop's thread.
  await s.page.reload();
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill(`${WORDS} (now)`);
  await pickHour(s.page);
  await s.page.locator('[data-reply-send]').click();
  await expect(line(s.page)).toHaveCount(1);
  await act(s.page, 'send_now');
  await expect.poll(() => mine(laptop, thread, '(now)'), { timeout: 30_000 }).toBe(1);

  // At its time, with Studio's window closed: Laptop sends it once.
  await s.page.reload();
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill(`${WORDS} (at its time)`);
  await pickHour(s.page);
  await s.page.locator('[data-reply-send]').click();
  await expect(line(s.page)).toHaveCount(1);
  expect(s.errors).toEqual([]);
  await s.context.close();
  const record = (await later(laptop)).find((r) => r.state === 'waiting');
  await press(laptop, `/api/inbox/later/${record!.id}`, { op: 'edit', send_at: new Date(Date.now() + 3_000).toISOString() });
  await expect.poll(() => mine(laptop, thread, '(at its time)'), { timeout: 60_000 }).toBe(1);
  await l.page.waitForTimeout(4_000);
  expect(await mine(laptop, thread, '(at its time)')).toBe(1);
  expect(await mine(laptop, thread, '(now)')).toBe(1);
  await l.context.close();
});

test("b. a New message scheduled from Studio for Laptop's agent: its row in both lists, Cancel from Laptop's window, and one that starts the agent on Laptop once", async ({ browser }) => {
  test.setTimeout(240_000);
  const project = (await read(laptop, `/api/inbox/threads/${threads[0]}`)).thread.project.id as string;
  // As Studio's New message sends it (compose/composeLater.tsx): through the forward, a press in Studio's window.
  const schedule = async (key: string, body: string) =>
    (await press(studio, `/api/inbox/m/${laptop.id}/later`, { idempotency_key: key, kind: 'new', request: { to: { launch: { agent: 'claude-code', project_id: project } }, body, uploads: [] }, send_at: new Date(Date.now() + 86_400_000).toISOString() })).later as { id: string };
  const made = await schedule('new-later-1', 'Add a retry budget to the webhook worker and tell Charlie Dunn.');
  expect((await unsent(laptop)).map((r) => r.id)).toEqual([made.id]);
  expect(await later(studio)).toEqual([]);
  const s = await windowOn(browser, studio);
  const l = await windowOn(browser, laptop);
  for (const page of [s.page, l.page]) await expect(page.locator(`.ib-rw[data-row="${made.id}"]`)).toBeVisible({ timeout: 40_000 });
  await shot(s.page, 'L-4-studio-list-new-message-waiting-on-laptop');
  // Opened in Studio's window: read from Laptop.
  await s.page.locator(`.ib-rw[data-row="${made.id}"]`).click();
  await expect(s.page.locator(`[data-later-thread="${made.id}"]`)).toContainText('retry budget');
  await l.page.locator(`.ib-rw[data-row="${made.id}"]`).click();
  await l.page.locator(`[data-later-thread="${made.id}"] [data-later-line="waiting"]`).hover();
  await l.page.locator(`[data-later-thread="${made.id}"] [data-later-act="cancel"]`).click();
  await expect.poll(async () => (await unsent(laptop)).length).toBe(0);
  await expect(s.page.locator(`.ib-rw[data-row="${made.id}"]`)).toHaveCount(0, { timeout: 40_000 });

  // One that goes: at its time Laptop starts its agent once, and the row leaves both lists.
  // Asked from Laptop's window, as New message asks (inbox-send-later-new.spec.ts `startable`).
  const offered = () => l.page.evaluate(async () => ((await (await fetch('/api/inbox/sessions')).json()) as { launch?: { agents: { agent: string }[] } }).launch?.agents.some((a) => a.agent === 'claude-code') ?? false);
  try {
    await expect.poll(offered, { timeout: 60_000 }).toBe(true);
  } catch (error) {
    console.log('SESSIONS', JSON.stringify(await l.page.evaluate(async () => (await (await fetch('/api/inbox/sessions')).json()) as unknown)).slice(0, 3000));
    console.log('FAKE CALLS', JSON.stringify(laptop.fake!.calls()).slice(0, 2000));
    throw error;
  }
  const goes = await schedule('new-later-2', 'Write the release note for the retry worker and send it to Bob Tully.');
  for (const page of [s.page, l.page]) await expect(page.locator(`.ib-rw[data-row="${goes.id}"]`)).toBeVisible({ timeout: 40_000 });
  expect(laptop.fake!.starts()).toEqual([]);
  await press(laptop, `/api/inbox/later/${goes.id}`, { op: 'edit', send_at: new Date(Date.now() + 3_000).toISOString() });
  await expect.poll(async () => (await later(laptop)).find((r) => r.id === goes.id)?.state, { timeout: 60_000 }).toBe('sent');
  await expect.poll(() => laptop.fake!.starts().length, { timeout: 30_000 }).toBe(1);
  const sent = (await later(laptop)).find((r) => r.id === goes.id)!.sent as { thread_id: string };
  await expect.poll(() => mine(laptop, sent.thread_id, 'release note for the retry worker'), { timeout: 30_000 }).toBe(1);
  for (const page of [s.page, l.page]) await expect(page.locator(`.ib-rw[data-row="${goes.id}"]`)).toHaveCount(0, { timeout: 40_000 });
  await l.page.waitForTimeout(35_000);
  expect(laptop.fake!.starts().length).toBe(1);
  expect(await mine(laptop, sent.thread_id, 'release note for the retry worker')).toBe(1);
  expect(await later(studio)).toEqual([]);
  expect([...s.errors, ...l.errors]).toEqual([]);
  await s.context.close();
  await l.context.close();
});

test('C. a coordinator chat: + → Send later in its pill, the time picked, the waiting line, sent once', async ({ browser }) => {
  test.setTimeout(180_000);
  const chat = (await say(studio, 'harbor', 'ses-release-chat', { subject: 'Release week', body: 'Two threads are moving: the changelog and the signing fix. Bob Tully reviews the changelog.' })).thread_id;
  await press(studio, '/api/inbox/coordinators', { thread_id: chat, name: 'Release week' });
  const s = await windowOn(browser, studio);
  await s.page.goto(`${studio.url}#thread=${chat}`);
  const bar = s.page.locator('.ib-chatbar').first();
  await expect(bar).toBeVisible();
  await bar.locator('textarea').fill('After the signing fix lands, start the changelog and ask Charlie Dunn to read it.');
  await bar.locator('[data-reply-plus]').click();
  await expect(s.page.locator('[data-reply-plus-item="later"]')).toBeVisible();
  await shot(s.page, 'C-1-coordinator-plus-menu-send-later');
  await closeUp(s.page, 'C-1-coordinator-plus-menu-send-later', ['.ib-chatbar', '[data-reply-plus-menu]']);
  await s.page.locator('[data-reply-plus-item="later"]').click();
  await s.page.locator('[data-reply-plus-menu] [data-snooze-choice="hour"]').click();
  await expect(bar.locator('[data-later-at]')).toBeVisible();
  // The round Send keeps its place and size; the time stands before it (option A, as built).
  await expect(bar.locator('.ib-chat-main')).toHaveCSS('border-radius', '50%');
  await shot(s.page, 'C-2a-time-picked-chip-before-send');
  await closeUp(s.page, 'C-2a-time-picked-chip-before-send', ['.ib-chatbar']);
  // Option B, the built CSS behind SendLater.tsx's CHAT_TIME_JOINED (off): the same switch, flipped on this page only.
  await s.page.locator('.ib-chatbar .ib-later-send').evaluate((el) => el.setAttribute('data-later-joined', 'true'));
  await expect(bar.locator('.ib-chat-main')).toHaveCSS('border-top-right-radius', '0px');
  await shot(s.page, 'C-2b-time-picked-joined-pill');
  await closeUp(s.page, 'C-2b-time-picked-joined-pill', ['.ib-chatbar']);
  await s.page.locator('.ib-chatbar .ib-later-send').evaluate((el) => el.removeAttribute('data-later-joined'));
  await bar.locator('[data-reply-send]').click();
  await expect(line(s.page)).toContainText('After the signing fix lands');
  expect(await mine(studio, chat, 'After the signing fix lands')).toBe(0);
  await shot(s.page, 'C-3-coordinator-waiting-line');
  await closeUp(s.page, 'C-3-coordinator-waiting-line', ['[data-later-line="waiting"]', '.ib-chatbar']);
  const [record] = (await later(studio)).filter((r) => r.thread_id === chat);
  await press(studio, `/api/inbox/later/${record!.id}`, { op: 'edit', send_at: new Date(Date.now() + 3_000).toISOString() });
  await expect.poll(() => mine(studio, chat, 'After the signing fix lands'), { timeout: 60_000 }).toBe(1);
  await s.page.waitForTimeout(4_000);
  expect(await mine(studio, chat, 'After the signing fix lands')).toBe(1);
  await expect(line(s.page)).toHaveCount(0, { timeout: 30_000 });
  expect(s.errors).toEqual([]);
  await s.context.close();
});

test("d. Laptop away: the box says it cannot be reached, keeps the words, and nothing is scheduled anywhere", async ({ browser }) => {
  test.setTimeout(180_000);
  const thread = threads[1]!;
  const s = await windowOn(browser, studio);
  await openReply(s.page, thread);
  await s.page.locator('.ib-rbox textarea').fill('Hold the rollout until the dashboards are green.');
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(async () => (await read<{ machines: { id: string; state: string }[] }>(studio, '/api/inbox/machines')).machines.find((x) => x.id === laptop.id)?.state, { timeout: 60_000 }).not.toBe('online');
  // The window hears Laptop went away on its machines stream: until then a time picked is taken back and picked again.
  await expect(async () => {
    if (await s.page.locator('[data-later-at]').count()) await s.page.locator('[data-later-at]').click();
    await pickHour(s.page);
    await expect(s.page.locator('[data-later-blocked]')).toHaveText('Laptop cannot be reached now.', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await s.page.locator('[data-reply-send]').click();
  await expect(s.page.locator('.ib-rbox textarea')).toHaveValue('Hold the rollout until the dashboards are green.');
  await expect(s.page.getByText('Laptop cannot be reached now.').first()).toBeVisible();
  await shot(s.page, 'L-3-laptop-away');
  expect((await later(studio)).filter((r) => String(r.words).includes('Hold the rollout'))).toEqual([]);
  expect(((await read(studio, '/api/inbox/outbox')).waiting as { route: string }[]).filter((w) => w.route.startsWith('later'))).toEqual([]);
  const kept = join(laptop.dataDir, 'inbox', 'later.jsonl');
  expect(existsSync(kept) ? readFileSync(kept, 'utf8') : '').not.toContain('Hold the rollout');
  await s.context.close();
});

test('c. Laptop on an older Inbox: "Update Laptop to send later there" before anything is scheduled, the words kept, no console error', async ({ browser }) => {
  test.skip(!oldBinary || !existsSync(oldBinary), 'PLANNOTATOR_E2E_OLD_BINARY: the v0.29.44 build');
  test.setTimeout(240_000);
  const studio2 = machine('Studio');
  const old = machine('Laptop', oldBinary!);
  await pair(studio2, old);
  const ids = await seed(old, 'old');
  await seed(studio2, 'studio2');
  const s = await windowOn(browser, studio2);
  await expect(s.page.locator(`[data-thread-id="${ids[0]}"]`).first()).toBeVisible({ timeout: 40_000 });
  await openReply(s.page, ids[0]!);
  await s.page.locator('.ib-rbox textarea').fill('Tag the release after Bob Tully signs off.');
  await pickHour(s.page);
  await expect(s.page.locator('[data-later-blocked]')).toHaveText('Update Laptop to send later there');
  await shot(s.page, 'L-2-update-laptop-to-send-later-there');
  await closeUp(s.page, 'L-2-update-laptop-to-send-later-there', ['.ib-pfoot']);
  const before = await mine(old, ids[0]!, 'Tag the release');
  await s.page.locator('[data-reply-send]').click();
  await expect(s.page.getByText('Update Laptop to send later there').first()).toBeVisible();
  await expect(s.page.locator('.ib-rbox textarea')).toHaveValue('Tag the release after Bob Tully signs off.');
  await s.page.waitForTimeout(3_000);
  expect(await mine(old, ids[0]!, 'Tag the release')).toBe(before);
  expect(await later(studio2)).toEqual([]);
  expect(s.errors).toEqual([]);
  await s.context.close();
});
