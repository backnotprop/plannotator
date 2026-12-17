/**
 * Send later (docs/agent-guides/inbox-later.md) in a real browser against a compiled Inbox: the reply box's +
 * menu and a hold on Send pick a time, Send keeps the message until then, the thread ends with its one line, and
 * Cancel gives the words and files back. A short time is set through the API after the browser scheduled it.
 *
 * Pictures, the whole window at 1900 × 1000 (PLANNOTATOR_SEND_LATER_SHOTS): .local/proof/send-later.
 * Made-up projects and people only. Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_SEND_LATER_SHOTS ?? join(__dirname, '../../.local/proof/send-later'));
const CLOSED = 'http://127.0.0.1:9';
const WORDS = 'Ship the retry worker once the morning deploy has settled, and tell Bob Tully when the dashboards are green.';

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
  const root = realpathSync(inboxScratch('plannotator-send-later-'));
  const [bin, dataDir] = [join(root, 'bin'), join(root, 'data')];
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const folders = Object.fromEntries(['harbor', 'fern-api', 'quill-docs'].map((name) => [name, scratchProject(join(root, 'code'), name)]));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, CLAUDE_CONFIG_DIR: join(root, 'claude'),
    PLANNOTATOR_MACHINE_NAME: 'Studio', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
    PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
  };
  const run = spawnSync(binary, ['inbox', '--background'], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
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
  const say = async (project: string, session: string, args: Record<string, unknown>) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folders[project], agent_host: 'claude-code', agent_session: session, ...args } } }),
    });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  };
  const later = async () => (await read('/api/inbox/later')).later as Record<string, any>[];
  const messages = async (thread: string) => (await read(`/api/inbox/threads/${thread}`)).thread.messages as Record<string, any>[];
  return { url, base, read, press, say, later, messages };
}

type Inbox = ReturnType<typeof inbox>;

async function seed(on: Inbox) {
  await on.press('/api/inbox/settings', { notifications: { dismissed: true } });
  const ids: string[] = [];
  for (const [index, [project, subject, body]] of THREADS.entries()) ids.push((await on.say(project, `ses-${index}`, { subject, body })).thread_id);
  return ids;
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function closeSidebar(page: Page) {
  if (!(await page.locator('[data-state="expanded"]:has(> [data-sidebar]), [data-state="expanded"][data-collapsible]').count())) return;
  await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.waitForTimeout(400);
}

async function openReply(page: Page, threadId: string) {
  await page.locator(`[data-thread-id="${threadId}"]`).first().click();
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await expect(page.locator('.ib-rbox textarea')).toBeVisible();
}

/** The box, as a picture, against the same box with Send later's wrappers lifted out (main's markup). */
async function boxSameAsMain(page: Page) {
  const box = page.locator('.ib-rbox').first();
  await page.mouse.move(1250, 60);
  const ours = await box.screenshot({ animations: 'disabled' });
  await page.evaluate(() => {
    for (const wrap of [...document.querySelectorAll('.ib-later-send')]) {
      const send = wrap.querySelector('.ib-later-hold > *');
      if (send) wrap.replaceWith(send);
    }
  });
  const main = await box.screenshot({ animations: 'disabled' });
  expect(Buffer.compare(ours, main)).toBe(0);
}

/** The picked time made a few seconds from now (the person's window could only pick an hour). */
async function dueSoon(on: Inbox, id: string) {
  await on.press(`/api/inbox/later/${id}`, { op: 'edit', send_at: new Date(Date.now() + 3_000).toISOString() });
}

test.afterAll(async () => removeInboxScratch());

test('A: the + menu and a hold on Send schedule a reply; it sends once at its time; Cancel gives the words and file back', async ({ browser }) => {
  test.setTimeout(180_000);
  const on = inbox();
  const ids = await seed(on);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(on.url);
  await page.locator('[data-thread-id]').first().waitFor();
  await closeSidebar(page);
  const thread = ids[0]!;
  await openReply(page, thread);
  await page.mouse.move(1250, 60);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, 'A-1-box-at-rest.png'), scale: 'css' });
  await boxSameAsMain(page);
  await page.reload();
  await closeSidebar(page);
  await openReply(page, thread);

  // + → Send later → the times; Pick a time… is snooze's picker.
  await page.locator('.ib-rbox textarea').fill(WORDS);
  await page.locator('[data-reply-attach]').setInputFiles({ name: 'retry-plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Retry\n') });
  await expect(page.locator('.ib-rbox [data-reply-files]')).toContainText('retry-plan.md');
  await page.locator('[data-reply-plus]').click();
  await page.locator('[data-reply-plus-item="later"]').click();
  await expect(page.locator('[data-reply-plus-menu] [data-snooze-choice]').first()).toContainText('In 1 hour');
  await page.screenshot({ path: join(shots, 'A-2-menu-times.png'), scale: 'css' });
  await page.locator('[data-reply-plus-menu] [data-snooze-pick-time]').click();
  await expect(page.locator('[data-reply-plus-menu] [data-snooze-picker]')).toBeVisible();
  await expect(page.locator('[data-snooze-go]')).toHaveText('Send then');
  await page.screenshot({ path: join(shots, 'A-3-picker.png'), scale: 'css' });
  await page.locator('[data-reply-plus-menu] [data-snooze-back]').click();
  await page.locator('[data-reply-plus-menu] [data-snooze-choice="hour"]').click();
  await expect(page.locator('[data-later-at]')).toBeVisible();
  await page.mouse.move(1250, 60);
  await page.screenshot({ path: join(shots, 'A-4-time-picked.png'), scale: 'css' });
  await page.locator('.ib-rbox').first().screenshot({ path: join(shots, 'A-4-time-picked-2x.png'), scale: 'device' });
  // One press on the time takes it back; pick it again.
  await page.locator('[data-later-at]').click();
  await expect(page.locator('[data-later-at]')).toHaveCount(0);
  await page.locator('[data-reply-plus]').click();
  await page.locator('[data-reply-plus-item="later"]').click();
  await page.locator('[data-reply-plus-menu] [data-snooze-choice="hour"]').click();
  const before = (await on.messages(thread)).length;
  await page.locator('[data-reply-send]').click();
  await expect(page.locator('[data-later-line="waiting"]')).toHaveCount(1);
  await expect(page.locator('[data-later-line="waiting"]')).toContainText('Ship the retry worker');
  await expect(page.locator('[data-later-at]')).toHaveCount(0);
  expect((await on.messages(thread)).length).toBe(before);
  await page.mouse.move(1250, 60);
  await page.screenshot({ path: join(shots, 'A-5-waiting-line.png'), scale: 'css' });
  await page.locator('[data-later-line="waiting"] .ib-later-words').hover();
  await expect(page.locator('[data-later-act="send_now"]')).toBeVisible();
  await page.screenshot({ path: join(shots, 'A-6-waiting-line-pointed.png'), scale: 'css' });

  // Cancel: the words and the file are back in the box, and nothing waits.
  await page.locator('[data-later-act="cancel"]').click();
  await expect(page.locator('[data-later-line]')).toHaveCount(0);
  expect(await on.later()).toHaveLength(0);
  const draft = (await on.read(`/api/inbox/threads/${thread}/draft`)).draft as { body: string; files?: { upload_id: string }[] };
  expect(draft.body).toContain('Ship the retry worker');
  expect(draft.files?.length).toBe(1);
  await page.reload();
  await page.locator(`[data-thread-id="${thread}"]`).first().click();
  await expect(page.locator('.ib-rbox textarea')).toHaveValue(/Ship the retry worker/, { timeout: 15_000 });
  await expect(page.locator('.ib-rbox [data-reply-files]')).toContainText('retry-plan.md');

  // A hold on Send opens the same times: it neither sends nor selects the word.
  const send = page.locator('[data-reply-send]');
  const at = (await send.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  await expect(page.locator('[data-later-menu]')).toBeVisible();
  expect(await page.evaluate(() => String(getSelection() ?? ''))).toBe('');
  expect((await on.messages(thread)).length).toBe(before);
  await page.screenshot({ path: join(shots, 'A-7-hold-times.png'), scale: 'css' });
  await page.locator('[data-later-menu] [data-snooze-choice="hour"]').click();
  await page.locator('[data-reply-send]').click();
  await expect(page.locator('[data-later-line="waiting"]')).toHaveCount(1);
  const [row] = await on.later();
  await dueSoon(on, row.id);
  await expect.poll(async () => (await on.messages(thread)).filter((m) => m.author.kind === 'person' && String(m.body).includes('Ship the retry worker')).length, { timeout: 60_000 }).toBe(1);
  await expect(page.locator('[data-later-line]')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(3_000);
  expect((await on.messages(thread)).filter((m) => m.author.kind === 'person' && String(m.body).includes('Ship the retry worker')).length).toBe(1);

  // Right-click on Send opens the times too.
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click().catch(() => {});
  await page.locator('[data-reply-send]').click({ button: 'right' });
  await expect(page.locator('[data-later-menu]')).toBeVisible();
  await page.keyboard.press('Escape');

  // An agent's command: held for the person's OK. Late and couldn't be sent, drawn from rows the server keeps.
  const other = ids[1]!;
  const msg = (await on.messages(other)).at(-1)!;
  const res = await fetch(`${on.base}/api/inbox/later`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'reply', message_id: msg.id, request: { words: 'Keep the bulk action, Charlie Dunn asked for it.', questions: [] }, send_at: new Date(Date.now() + 86_400_000).toISOString() }) });
  expect(res.status).toBe(200);
  await page.locator(`[data-thread-id="${other}"]`).first().click();
  await expect(page.locator('[data-later-ok]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-later-act="ok"]')).toBeVisible();
  await page.mouse.move(1250, 60);
  await page.screenshot({ path: join(shots, 'A-8-agent-needs-ok.png'), scale: 'css' });
  const real = await on.later();
  // Late and couldn't be sent, drawn from rows shaped as the server keeps them (no service worker, so the route is heard).
  const plain = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', serviceWorkers: 'block' });
  const late = await plain.newPage();
  await late.route(/\/api\/inbox\/later(\?|$)/, async (route) => {
    const now = Date.now();
    const base = real[0]!;
    await route.fulfill({ json: { later: [
      { ...base, id: 'ltr_late', needs_ok: undefined, by: { kind: 'person' }, words: 'Merge the rate limit change after the load test.', state: 'sent', send_at: new Date(now - 3_600_000).toISOString(), sent: { message_id: msg.id, thread_id: other, at: new Date(now - 60_000).toISOString(), late: true } },
      { ...base, id: 'ltr_failed', needs_ok: undefined, by: { kind: 'person' }, words: 'Start the reindex on the staging tables.', state: 'failed', send_at: new Date(now - 600_000).toISOString(), failed: { reason: 'The thread was archived.', code: 'thread_archived', at: new Date(now - 600_000).toISOString() } },
    ] } });
  });
  await late.goto(on.url);
  await late.locator(`[data-thread-id="${other}"]`).first().click();
  await expect(late.locator('[data-later-line="failed"]')).toBeVisible({ timeout: 30_000 });
  await expect(late.locator('[data-later-line="sent"]')).toContainText('Sent late, your Mac was asleep');
  await late.mouse.move(1250, 60);
  await late.screenshot({ path: join(shots, 'A-9-late-and-failed.png') });
  await plain.close();
  expect(errors).toEqual([]);
  await context.close();
});

test('B: the arrow joined to Send opens the times', async ({ browser }) => {
  test.setTimeout(120_000);
  const on = inbox();
  const ids = await seed(on);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('ib-later-style', 'B'));
  const page = await context.newPage();
  await page.goto(on.url);
  await page.locator('[data-thread-id]').first().waitFor();
  await closeSidebar(page);
  const thread = ids[4]!;
  await openReply(page, thread);
  await page.mouse.move(1250, 60);
  await page.screenshot({ path: join(shots, 'B-1-box-at-rest.png'), scale: 'css' });
  await page.locator('.ib-rbox textarea').fill('Use per-key limits for the public endpoints and keep per-IP for sign-in.');
  await page.locator('[data-later-arrow]').click();
  await expect(page.locator('[data-later-menu] [data-snooze-choice]').first()).toBeVisible();
  await page.screenshot({ path: join(shots, 'B-2-menu-times.png'), scale: 'css' });
  await page.locator('[data-later-menu] [data-snooze-choice="hour"]').click();
  await page.mouse.move(1250, 60);
  await page.screenshot({ path: join(shots, 'B-4-time-picked.png'), scale: 'css' });
  await page.locator('.ib-rbox').first().screenshot({ path: join(shots, 'B-4-time-picked-2x.png'), scale: 'device' });
  await page.locator('[data-reply-send]').click();
  await expect(page.locator('[data-later-line="waiting"]')).toHaveCount(1);
  const [row] = await on.later();
  await dueSoon(on, row.id);
  await expect.poll(async () => (await on.messages(thread)).filter((m) => m.author.kind === 'person' && String(m.body).includes('per-key limits')).length, { timeout: 60_000 }).toBe(1);
  await context.close();
});

test('phone: + → Send later opens the times as a sheet', async ({ browser }) => {
  test.setTimeout(120_000);
  const on = inbox();
  const ids = await seed(on);
  const context = await browser.newContext({ ...devices['iPhone 15'], colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(on.url);
  await page.locator(`[data-thread-id="${ids[0]}"]`).first().click();
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await page.locator('.ib-rbox textarea').fill('Ship it after the deploy.');
  await page.locator('[data-reply-plus]').click();
  await page.locator('[data-reply-plus-item="later"]').click();
  await expect(page.locator('[data-reply-plus-menu] [data-snooze-choice]').first()).toBeVisible();
  await shot(page, 'phone-1-times');
  await page.locator('[data-reply-plus-menu] [data-snooze-choice="hour"]').click();
  await expect(page.locator('[data-later-at]')).toBeVisible();
  await shot(page, 'phone-2-time-picked');
  await context.close();
});
