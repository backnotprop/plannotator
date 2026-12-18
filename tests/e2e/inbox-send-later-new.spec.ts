/**
 * Send later's main case, New message (docs/agent-guides/inbox-later.md), in a real browser against a compiled Inbox
 * with a stand-in Claude Code (tests/helpers/fake-claude): the person writes a task, picks the agent and project,
 * + → Send later → Tomorrow morning, Send. The scheduled message is a row of the list at once ("Sends tomorrow 8:00
 * AM" where a preview stands), no agent starts and no thread exists; opened, it is the waiting line (Send now, Edit,
 * Cancel). At its time the row becomes the thread in place and the agent starts once. A short time is set through the
 * API after the browser scheduled it.
 *
 * Pictures and a film, 1900 × 1000 (PLANNOTATOR_SEND_LATER_SHOTS): .local/proof/send-later. Made-up names only.
 */
import { devices, expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_SEND_LATER_SHOTS ?? join(__dirname, '../../.local/proof/send-later'));
const CLOSED = 'http://127.0.0.1:9';
const WIDE = { width: 1900, height: 1000 };
const TASK = 'Add a retry budget to the webhook worker: at most five tries per event, then park it in the dead-letter queue and tell Bob Tully.';

const THREADS: [string, string, string][] = [
  ['harbor', 'Retry worker for Stripe 409s: keep the idempotency key and back off', 'The plan is ready for your read.'],
  ['harbor', 'Dead-letter queue view lists charges that still conflict after three tries', 'Done, with a test per state.'],
  ['harbor', 'Admin retry view: one-by-one retries with the Stripe request id beside each', 'Can I drop the bulk action?'],
  ['harbor', 'Rollout behind retry_409 for the test account first', 'Flag is in.'],
  ['fern-api', 'Rate limits per API key instead of per IP address for the public endpoints', 'Numbers below.'],
  ['fern-api', 'Pagination cursors that survive a reindex of the search tables', 'Two options.'],
  ['fern-api', 'OpenAPI document generated from the route table on every build', 'It builds.'],
  ['quill-docs', 'Rewrite the getting-started page for the new install command', 'Draft is up.'],
  ['quill-docs', 'Search index misses headings inside tabs on the reference pages', 'Found the cause.'],
  ['quill-docs', 'Dark mode code blocks lose contrast on the changelog page', 'Fixed.'],
];

function inbox() {
  const root = realpathSync(inboxScratch('plannotator-send-later-new-'));
  const [home, bin, dataDir] = [join(root, 'home'), join(root, 'bin'), join(root, 'data')];
  for (const dir of [home, bin, dataDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const fake: FakeClaude = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  fake.configure({ body: 'On it. The worker keeps a per-event try count; the fifth failure parks the event and I will ping Bob Tully with the queue link.' });
  markTourDecided(dataDir);
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], favicon: 'glass', inboxLaunch: { enabled: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }),
  );
  const folders = Object.fromEntries(['harbor', 'fern-api', 'quill-docs'].map((name) => [name, scratchProject(join(home, 'code'), name)]));
  // Claude Code trusts the three projects, as on the person's own computer (Send, not Trust and start).
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: Object.fromEntries(Object.values(folders).map((folder) => [folder, { hasTrustDialogAccepted: true }])) }));
  // The environment inbox-launch-claude.spec.ts starts its Inbox with (launch off at start, turned on after).
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: CLOSED,
  };
  const run = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  const url = run.stdout.trim();
  rememberInboxOf(dataDir);
  const base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const read = async (path: string) => (await (await fetch(`${base}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as Record<string, any>;
  const press = async (path: string, body: Record<string, unknown>) => {
    const { serverSession } = await read('/api/inbox/health');
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as Record<string, any>;
  };
  const mcp = async (args: Record<string, unknown>) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: 'claude-code', ...args } } }),
    });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  };
  const list = async () => (await read('/api/inbox/threads')) as { sections: { threads: Record<string, any>[] }[]; projects: { id: string; name: string }[] };
  const rows = async () => (await list()).sections.flatMap((section) => section.threads);
  const later = async () => (await read('/api/inbox/later')).later as Record<string, any>[];
  const launchOn = () => {
    const file = join(dataDir, 'config.json');
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), inboxLaunch: { enabled: true } }));
  };
  return { url, base, read, press, mcp, rows, list, later, fake, folders, launchOn };
}

type Inbox = ReturnType<typeof inbox>;

async function seed(on: Inbox) {
  await fetch(`${on.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  for (const [index, [project, subject, body]] of THREADS.entries()) await on.mcp({ project_path: on.folders[project], agent_session: `ses-${index}`, subject, body });
  // As inbox-launch-claude.spec.ts: launch is turned on after the start; the window reloads and asks from the page.
  on.launchOn();
}

/** The stand-in Claude Code offered by New message, asked from the page (as inbox-launch-claude.spec.ts does); its facts printed when not. */
async function startable(page: Page, on: Inbox, logs: string[]) {
  const ask = () => page.evaluate(async () => (await (await fetch('/api/inbox/sessions')).json()) as { launch?: { agents: { agent: string }[] } });
  try {
    await expect.poll(async () => (await ask()).launch?.agents.some((a) => a.agent === 'claude-code') ?? false, { timeout: 30_000 }).toBe(true);
  } catch (error) {
    const answer = await ask().catch((e) => String(e));
    console.log('SESSIONS ANSWER', JSON.stringify(answer).slice(0, 4000));
    console.log('FAKE CALLS', JSON.stringify(on.fake.calls()).slice(0, 3000));
    console.log('PAGE CONSOLE', logs.join('\n').slice(0, 3000));
    throw error;
  }
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' });
}

async function closeSidebar(page: Page) {
  if (!(await page.locator('[data-state="expanded"]:has(> [data-sidebar]), [data-state="expanded"][data-collapsible]').count())) return;
  await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.waitForTimeout(400);
}

const dialog = (page: Page) => page.locator('dialog[data-compose]');
const laterRow = (page: Page) => page.locator('.ib-rw[data-row^="ltr_"]');

/** New message: the task, Claude Code in harbor, + → Send later → Tomorrow morning, Send. `pace`: the film's calm steps. */
async function scheduleFromCompose(page: Page, on: Inbox, pace = 0, pictures = false) {
  const harbor = (await on.list()).projects.find((p) => p.name === 'harbor')!;
  const calm = () => (pace ? page.waitForTimeout(pace) : Promise.resolve());
  // The list's own New message (the closed sidebar's button can still be sliding out).
  await page.locator('main').getByRole('button', { name: 'New message', exact: true }).first().click();
  await expect(dialog(page)).toBeVisible();
  await calm();
  await dialog(page).locator('[data-compose-to]').click();
  await dialog(page).locator('[data-compose-start="claude-code"]').first().click();
  await calm();
  await dialog(page).locator('[data-compose-folder]').click();
  await dialog(page).locator(`[data-compose-folder-option="${harbor.id}"]`).click();
  await calm();
  if (pace) await dialog(page).getByRole('textbox', { name: 'Message' }).pressSequentially(TASK, { delay: 12 });
  else await dialog(page).getByRole('textbox', { name: 'Message' }).fill(TASK);
  await calm();
  const foot = dialog(page).locator('.ib-cp-foot');
  if (pictures) {
    // At rest: the + where the paperclip was, nothing else changed; and its bottom row close up.
    await page.mouse.move(950, 40);
    await shot(page, 'N-1b-new-message-at-rest');
    await foot.screenshot({ path: join(shots, 'N-1b-bottom-row-2x.png'), scale: 'device' });
  }
  await dialog(page).locator('[data-reply-plus]').click();
  await expect(page.locator('[data-reply-plus-item="later"]')).toBeVisible();
  /** The window's bottom row at 2x, with the menu open above it. */
  const closeUp = async (name: string) => {
    const box = (await foot.boundingBox())!;
    const menu = (await page.locator('[data-reply-plus-menu]').count()) ? await page.locator('[data-reply-plus-menu]').boundingBox() : null;
    const top = Math.min(box.y, menu?.y ?? box.y) - 8;
    await page.screenshot({ path: join(shots, `${name}-bottom-row-2x.png`), scale: 'device', clip: { x: box.x - 8, y: top, width: box.width + 16, height: box.y + box.height + 8 - top } });
  };
  if (pictures) {
    await shot(page, 'N-1-new-message-plus-menu');
    await closeUp('N-1');
  }
  await calm();
  await page.locator('[data-reply-plus-item="later"]').click();
  await expect(page.locator('[data-reply-plus-menu] [data-snooze-choice="tomorrow"]')).toBeVisible();
  if (pictures) {
    await shot(page, 'N-2-times');
    await closeUp('N-2');
  }
  await calm();
  await page.locator('[data-reply-plus-menu] [data-snooze-choice="tomorrow"]').click();
  await expect(dialog(page).locator('[data-later-at]')).toBeVisible();
  if (pictures) {
    await page.mouse.move(950, 40);
    await shot(page, 'N-3-time-on-send');
    await closeUp('N-3');
  }
  await calm();
  await dialog(page).locator('[data-compose-send]').click();
  await expect(dialog(page)).toHaveCount(0);
}

/** The picked time made a few seconds from now (the window could only pick tomorrow). */
async function dueSoon(on: Inbox, id: string, ms = 3_000) {
  await on.press(`/api/inbox/later/${id}`, { op: 'edit', send_at: new Date(Date.now() + ms).toISOString() });
}

async function window(browser: Browser, on: Inbox, video?: string) {
  const context = await browser.newContext({ viewport: WIDE, colorScheme: 'dark', ...(video ? { recordVideo: { dir: video, size: WIDE } } : { deviceScaleFactor: 2 }) });
  // No "Chrome blocks notifications" card: the permission is granted before the page loads.
  await context.grantPermissions(['clipboard-read', 'clipboard-write', 'notifications'], { origin: new URL(on.url).origin });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  const logs: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => logs.push(`${message.type()}: ${message.text()}`));
  await page.goto(on.url);
  await page.reload();
  await page.locator('[data-thread-id]').first().waitFor();
  await startable(page, on, logs);
  await closeSidebar(page);
  await page.mouse.move(1250, 990);
  return { context, page, errors };
}

test.afterAll(async () => removeInboxScratch());

test('New message: scheduled, it is a row at once with no agent and no thread; opened, the waiting line; at its time the row becomes the thread and the agent starts once', async ({ browser }) => {
  test.setTimeout(300_000);
  const on = inbox();
  await seed(on);
  const { page, errors } = await window(browser, on);
  const threadsBefore = (await on.rows()).length;

  await scheduleFromCompose(page, on, 0, true);
  const [record] = await on.later();
  expect(record).toMatchObject({ kind: 'new', state: 'waiting' });

  // The list the window reads has it (the server's half), then the window draws it.
  expect((await on.rows()).filter((row) => row.thread_id === record.id).map((row) => row.later?.state)).toEqual(['waiting']);
  // The row, in harbor, with Claude Code's mark and the task's first words; its line where a preview stands.
  await expect(laterRow(page)).toHaveCount(1);
  // Titled as New message named it ("Retry budget"), else by its first words.
  await expect(laterRow(page)).toContainText('Retry budget');
  await expect(laterRow(page).locator('[data-later-row="waiting"]')).toContainText(/^Sends tomorrow 8:00\sAM$/);
  // Not sent yet: under New, where a thread's Draft stands, never under "Sent".
  await expect(laterRow(page).locator('[data-thread-id]').first()).toHaveAttribute('data-section', 'new');
  await page.mouse.move(1250, 990);
  await shot(page, 'N-4-v2-list-waiting-row');
  // No thread's menu on it (it is no thread yet): its page has Send now, Edit, Cancel.
  await laterRow(page).locator('[data-thread-id]').first().click({ button: 'right' });
  await expect(page.locator('[data-row-menu]')).toHaveCount(0);
  // Nothing started, nothing written: the list has one row more and no thread holds the words.
  expect(on.fake.starts()).toEqual([]);
  const rows = await on.rows();
  expect(rows.length).toBe(threadsBefore + 1);
  expect(rows.filter((row) => !String(row.thread_id).startsWith('ltr_')).some((row) => String(row.latest_preview ?? '').includes('retry budget'))).toBe(false);

  // Opened: what will go out, as the person's message in a thread (all of it, To), the waiting line, no reply box.
  await laterRow(page).locator('[data-thread-id]').first().click();
  const pageOf = page.locator(`[data-later-thread="${record.id}"]`);
  await expect(pageOf.locator('[data-later-message]')).toContainText(TASK);
  await expect(pageOf.locator('[data-later-message] .ib-fl-in')).toContainText('harbor');
  await expect(pageOf.locator('[data-later-to]')).toContainText('to Claude Code');
  await expect(pageOf.locator('[data-later-line="waiting"]')).toContainText(/Sends tomorrow 8:00\sAM/);
  await expect(page.locator('.ib-rbox, .ib-pfoot')).toHaveCount(0);
  await page.mouse.move(1250, 990);
  await shot(page, 'N-5-v2-opened');
  await pageOf.locator('[data-later-line="waiting"]').hover();
  await expect(pageOf.locator('[data-later-act="send_now"]')).toBeVisible();
  await shot(page, 'N-5b-v2-pointed');

  // At its time: the page becomes the thread it started, the agent starts once.
  await page.mouse.move(1250, 990);
  await dueSoon(on, record.id);
  await expect.poll(async () => (await on.later()).find((r) => r.id === record.id)?.state, { timeout: 60_000 }).toBe('sent');
  const sent = (await on.later()).find((r) => r.id === record.id)!.sent as { thread_id: string; message_id: string };
  await expect(page.locator(`section.ib-pane[data-thread-id="${sent.thread_id}"]`)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => on.fake.starts().length, { timeout: 30_000 }).toBe(1);
  // Its first answer is the stand-in Claude Code's own turn (its words set at the start).
  await expect(page.locator(`section.ib-pane[data-thread-id="${sent.thread_id}"]`)).toContainText('per-event try count', { timeout: 30_000 });
  // The thread it became is a row of the list while it is open (the person's own act, never behind "N new").
  await expect(page.locator(`.ib-rw[data-row="${sent.thread_id}"]`)).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(1_500);
  await shot(page, 'N-6-v2-sent-agent-answered');
  await expect(laterRow(page)).toHaveCount(0);
  // Once: one person message, one start, after the next checks too.
  await page.waitForTimeout(35_000);
  expect(on.fake.starts().length).toBe(1);
  const thread = (await on.read(`/api/inbox/threads/${sent.thread_id}`)).thread as { messages: { author: { kind: string } }[] };
  expect(thread.messages.filter((m) => m.author.kind === 'person').length).toBe(1);

  // Edit: New message again with its words; the row goes. Cancel: its words back as New message's draft; the row goes.
  const harbor = (await on.list()).projects.find((p) => p.name === 'harbor')!;
  const schedule = async (body: string) =>
    (await on.press('/api/inbox/later', { kind: 'new', request: { to: { launch: { agent: 'claude-code', project_id: harbor.id } }, body, uploads: [] }, send_at: new Date(Date.now() + 86_400_000).toISOString() })).later as { id: string };
  const edited = await schedule('Rename the retry_409 flag to webhook_retry_budget everywhere.');
  await expect(laterRow(page)).toHaveCount(1);
  await laterRow(page).locator('[data-thread-id]').first().click();
  await page.locator(`[data-later-thread="${edited.id}"] [data-later-line="waiting"]`).hover();
  await page.locator(`[data-later-thread="${edited.id}"] [data-later-act="edit"]`).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('textbox', { name: 'Message' })).toHaveValue(/webhook_retry_budget/);
  await expect(dialog(page).locator('[data-later-at]')).toBeVisible();
  await expect(laterRow(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  const cancelled = await schedule('Drop the old bulk retry endpoint once the admin view ships.');
  await expect(laterRow(page)).toHaveCount(1);
  await laterRow(page).locator('[data-thread-id]').first().click();
  await page.locator(`[data-later-thread="${cancelled.id}"] [data-later-line="waiting"]`).hover();
  await page.locator(`[data-later-thread="${cancelled.id}"] [data-later-act="cancel"]`).click();
  await expect(laterRow(page)).toHaveCount(0);
  await expect(page.locator('[data-later-thread]')).toHaveCount(0);
  const drafts = (await on.read('/api/inbox/drafts')).drafts as { body: string }[];
  expect(drafts.some((d) => d.body.includes('bulk retry endpoint'))).toBe(true);
  expect(on.fake.starts().length).toBe(1);
  expect(errors).toEqual([]);
});

test("couldn't start: the row and its page say why, with Try again; the phone shows the same row and page", async ({ browser }) => {
  test.setTimeout(180_000);
  const on = inbox();
  await seed(on);
  const { page, context } = await window(browser, on);
  const { later } = await on.press('/api/inbox/later', {
    kind: 'new',
    request: { to: { launch: { agent: 'claude-code', folder: join(on.folders.harbor, '..', 'harbor-old') } }, body: 'Move the retry worker into its own package and keep the old import path working.', uploads: [] },
    send_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  await dueSoon(on, later.id, 1_500);
  await expect.poll(async () => (await on.later()).find((r) => r.id === later.id)?.state, { timeout: 60_000 }).toBe('failed');
  expect((await on.rows()).filter((row) => row.thread_id === later.id).map((row) => row.later?.state)).toEqual(['failed']);
  await expect(laterRow(page).locator('[data-later-row="failed"]')).toContainText("Couldn't be sent.");
  await laterRow(page).locator('[data-thread-id]').first().click();
  await expect(page.locator(`[data-later-thread="${later.id}"] [data-later-act="retry"]`)).toBeVisible();
  await page.mouse.move(1250, 990);
  await shot(page, 'N-7-could-not-start');
  expect(on.fake.starts()).toEqual([]);
  await context.close();

  // The phone: a waiting one's row in the list, and its page.
  const waiting = (await on.press('/api/inbox/later', { kind: 'new', request: { to: { launch: { agent: 'claude-code', project_id: (await on.list()).projects.find((p) => p.name === 'harbor')!.id } }, body: TASK, uploads: [] }, send_at: new Date(Date.now() + 86_400_000).toISOString() })).later as { id: string };
  const phone = await browser.newContext({ ...devices['iPhone 13'], colorScheme: 'dark' });
  const p = await phone.newPage();
  await p.goto(on.url);
  // The phone's rows are its own markup: found by the thread id they open.
  await expect(p.locator(`[data-thread-id="${waiting.id}"]`).first()).toBeVisible();
  await p.waitForTimeout(400);
  mkdirSync(shots, { recursive: true });
  await p.screenshot({ path: join(shots, 'N-phone-1-list.png') });
  await p.locator(`[data-thread-id="${waiting.id}"]`).first().click();
  await expect(p.locator(`[data-later-thread="${waiting.id}"] [data-later-line="waiting"]`)).toBeVisible();
  await p.waitForTimeout(400);
  await p.screenshot({ path: join(shots, 'N-phone-2-opened.png') });
  await phone.close();
});

test('film: write a task, schedule it, the row, open it; then it sends and the agent answers', async ({ browser }) => {
  test.setTimeout(240_000);
  const on = inbox();
  await seed(on);
  const video = join(shots, 'film-raw');
  const { page, context } = await window(browser, on, video);
  const frame = async (n: number) => page.screenshot({ path: join(shots, `N-film-frame-${n}.png`), scale: 'css' });
  await page.waitForTimeout(900);
  await scheduleFromCompose(page, on, 700);
  await page.waitForTimeout(900);
  await expect(laterRow(page)).toHaveCount(1);
  await frame(1);
  await page.waitForTimeout(900);
  await laterRow(page).locator('[data-thread-id]').first().click();
  await page.waitForTimeout(1_200);
  await frame(2);
  const [record] = await on.later();
  await dueSoon(on, record.id, 2_500);
  await expect.poll(async () => (await on.later()).find((r) => r.id === record.id)?.state, { timeout: 60_000 }).toBe('sent');
  const sent = (await on.later()).find((r) => r.id === record.id)!.sent as { thread_id: string; message_id: string };
  await expect(page.locator(`section.ib-pane[data-thread-id="${sent.thread_id}"]`)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_200);
  await frame(3);
  await expect.poll(() => on.fake.agents().length, { timeout: 30_000 }).toBeGreaterThan(0);
  // Its first answer is the stand-in Claude Code's own turn (its words set at the start).
  await expect(page.locator(`section.ib-pane[data-thread-id="${sent.thread_id}"]`)).toContainText('per-event try count', { timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await frame(4);
  await page.waitForTimeout(1_500);
  await frame(5);
  const path = await page.video()!.path();
  await context.close();
  renameSync(path, join(shots, 'N-film.webm'));
});
