/**
 * Pictures only (branch look/thread-handoff, never merged): handing a thread over from the reply's "to" list, and the
 * list's ended sessions folded behind one quiet line. A scratch Inbox (the compiled binary under a temp data dir and
 * HOME), a made-up world: a daily routine's thread in harbor that a new Claude Code session takes each day.
 *
 * LOOK_MODE=today: main's list (run against main's binary). LOOK_MODE=new: the recommended way, its dark and phone
 * views, and alternative B (the row's ⋯ menu). PNGs land in LOOK_SHOTS.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const out = resolve(process.env.LOOK_SHOTS ?? join(repo, '.local/look'));
const mode = process.env.LOOK_MODE ?? 'new';
const W = { width: 1900, height: 1000 };

let url = '';
let token = '';
let threadId = '';
let stopped = false;
const loops: Promise<void>[] = [];

async function mcp(args: Record<string, unknown>): Promise<{ message_id: string; thread_id: string }> {
  const res = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: args, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const json = JSON.parse(line ? line.slice(5) : text) as { error?: unknown; result?: { isError?: boolean; structuredContent: { message_id: string; thread_id: string } } };
  if (json.error || json.result?.isError) throw new Error(text);
  return json.result!.structuredContent;
}

/** A live session: polls the bridge as the Claude Code mod does, with the tags capability. Its `stop` ends it. */
function connect(session: string, host: string, project: string, busy: boolean, label?: string) {
  const startedAt = Date.now() - 3 * 3600_000;
  let mine = false;
  loops.push(
    (async () => {
      while (!stopped && !mine) {
        const r = await fetch(`${url}${INBOX_BRIDGE_POLL_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ session, host, waitMs: 1_000, project_path: project, started_at: startedAt, busy, idle_since: startedAt + 60_000, send_now: true, tags: true, ...(label ? { label } : {}) }),
        }).catch(() => null);
        await r?.text().catch(() => '');
        await new Promise((res) => setTimeout(res, 150));
      }
    })(),
  );
  return () => {
    mine = true;
  };
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`) });
}

async function collapseSidebar(page: Page): Promise<void> {
  const docked = page.locator('.ib-sb');
  if ((await docked.count()) > 0 && (await docked.getAttribute('data-state')) !== 'collapsed') {
    await page.locator('.ib-lhead .ib-sb-trigger').click({ timeout: 10_000 });
    await page.waitForTimeout(400);
  }
  await page.mouse.move(W.width / 2, W.height / 2);
}

/**
 * The day sessions wrote through this harness's plain /mcp calls, so the Inbox lists them as MCP readers ("Not
 * woken") once gone; a real Claude Code session that ended is simply not in the taggable list. Drop them from it, as
 * it reads for the person's routine.
 */
async function endedAsReal(page: Page): Promise<void> {
  await page.route(/\/api\/inbox\/threads\/[^/]+\/taggable/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { sessions?: { session: string; kind?: string }[] };
    if (Array.isArray(body.sessions)) body.sessions = body.sessions.filter((x) => !(x.session.startsWith('cc-harbor-day-') && x.session !== 'cc-harbor-day-14' && x.kind === 'mcp'));
    await route.fulfill({ response, json: body });
  });
}

async function openThread(page: Page): Promise<void> {
  await endedAsReal(page);
  await page.goto(url);
  await page.locator('.pn-inbox .ib-main').waitFor();
  await page.waitForTimeout(600);
  await page.evaluate((to) => {
    window.location.hash = to;
  }, `#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.locator('h2.ib-subject')).toBeVisible();
  if (page.viewportSize()!.width > 900) {
    await collapseSidebar(page);
    const hide = page.getByRole('button', { name: 'Hide', exact: true }).first();
    if (await hide.isVisible().catch(() => false)) await hide.click().catch(() => {});
    await page.waitForTimeout(500);
    await page.mouse.move(W.width / 2, W.height / 2);
  }
  // The thread at its newest message.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('section.ib-pane *')) {
      if (el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight;
    }
  });
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  const reply = pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  for (let i = 0; i < 10 && !(await box.isVisible()); i += 1) await reply.click({ timeout: 1_000 }).catch(() => {});
  await expect(box).toBeVisible();
  await page.waitForTimeout(600);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(out, { recursive: true });
  const root = inboxScratch('plannotator-look-handoff-');
  const dataDir = join(root, 'data');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim().replace(/\/$/, '');
  token = (JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string }).token;

  const projects = join(root, 'projects');
  const harbor = join(projects, 'harbor');
  const fern = join(projects, 'fern-api');
  const quill = join(projects, 'quill-docs');
  for (const dir of [harbor, fern, quill]) mkdirSync(dir, { recursive: true });
  const cc = { agent_host: 'claude-code', agent_name: 'Claude Code' };

  // The live sessions first, so the thread's last writer is live when the window reads it.
  const today = 'cc-harbor-day-14';
  connect(today, 'claude-code', harbor, true);
  connect('cc-fern-a1', 'claude-code', fern, false);
  connect('pi-harbor-7', 'pi', harbor, true);
  connect('oc-quill-3', 'opencode', quill, true);

  // A daily routine: a new Claude Code session each morning takes the triage thread in harbor. Thirteen have ended:
  // each polled while it ran, then stopped.
  const days = Array.from({ length: 13 }, (_, i) => `cc-harbor-day-${String(i + 1).padStart(2, '0')}`);
  const ends = days.map((session) => connect(session, 'claude-code', harbor, false));
  // Each polls before it writes, so its messages are a woken session's (only such a session reads "ended" once gone).
  await new Promise((r) => setTimeout(r, 2500));
  const first = await mcp({ ...cc, project_path: harbor, agent_session: 'cc-harbor-day-01', subject: 'Morning triage: harbor', thread: 'Morning triage', body: 'Morning triage for harbor. 4 new issues overnight; I labelled them and left the two crash reports for you.' });
  threadId = first.thread_id;
  let last = first.message_id;
  for (let day = 2; day <= 13; day += 1) {
    const session = `cc-harbor-day-${String(day).padStart(2, '0')}`;
    const m = await mcp({ ...cc, project_path: harbor, agent_session: session, reply_to: last, body: `Triage for day ${day}: ${(day * 3) % 7 + 1} new issues, all labelled. Nothing urgent.` });
    last = m.message_id;
  }
  const fernMsg = await mcp({ ...cc, project_path: fern, agent_session: 'cc-fern-a1', reply_to: last, body: 'From fern-api: the 502s Charlie Dunn reported come from the harbor gateway timing out at 30 s. I can take the gateway side if you want.' });
  const pi = await mcp({ agent_host: 'pi', agent_name: 'Pi', project_path: harbor, agent_session: 'pi-harbor-7', reply_to: fernMsg.message_id, body: 'The gateway timeout is in deploy/gateway.yaml; raising it needs the change Bob Tully is reviewing.' });
  await mcp({
    ...cc,
    project_path: harbor,
    agent_session: today,
    reply_to: pi.message_id,
    body: 'Triage for today: 3 new issues. Two are the gateway 502s again (#412, #415): the same timeout Charlie Dunn reported. The third is a docs typo, fixed.\n\nThe gateway work needs someone for the rest of the week.',
  });
  await new Promise((r) => setTimeout(r, 1500));
  for (const end of ends) end();
  // A session reads ended 30 s after its last poll (INBOX_SESSION_LIVE_MS).
  await new Promise((r) => setTimeout(r, 34_000));
  // Every live session polled once.
  for (let i = 0; i < 100; i += 1) {
    const res = (await (await fetch(`${url}/api/inbox/threads/${threadId}/taggable`)).json()) as { sessions: { session: string }[] };
    if (['cc-harbor-day-14', 'cc-fern-a1', 'pi-harbor-7', 'oc-quill-3'].every((s) => res.sessions.some((x) => x.session === s))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.afterAll(async () => {
  stopped = true;
  await Promise.all(loops);
  await removeInboxScratch();
});

const chip = (page: Page) => page.locator('[data-recipient-chip]');
const list = (page: Page) => page.locator('[data-recipient-list]');

test('today: the "to" list as main draws it', async ({ browser }: { browser: Browser }) => {
  test.skip(mode !== 'today');
  const context = await browser.newContext({ viewport: W, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await openThread(page);
  await shot(page, '00-today-thread');
  await chip(page).click();
  await expect(list(page)).toBeVisible();
  await shot(page, '01-today-list');
  await context.close();
});

test('new: the list, the hand-off, the thread after, dark, alternative B', async ({ browser }: { browser: Browser }) => {
  test.skip(mode !== 'new');
  for (const scheme of ['dark', 'light'] as const) {
    const context = await browser.newContext({ viewport: W, colorScheme: scheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await openThread(page);
    await chip(page).click();
    await expect(list(page)).toBeVisible();
    const fern = list(page).locator('[data-recipient-row="cc-fern-a1"]');
    await fern.hover();
    await expect(page.locator('[data-recipient-hand="cc-fern-a1"]')).toBeVisible();
    await shot(page, scheme === 'light' ? '02-new-list' : '05-dark-new-list');
    if (scheme === 'dark') {
      await context.close();
      continue;
    }
    // The ended ones, opened.
    await list(page).locator('[data-recipient-fold]').click();
    await page.mouse.move(W.width / 2, 200);
    await shot(page, '02b-new-list-ended-open');
    await list(page).locator('[data-recipient-fold]').click();
    await fern.hover();
    await page.locator('[data-recipient-hand="cc-fern-a1"]').click();
    await expect(list(page)).toHaveCount(0);
    await expect(chip(page)).toHaveAttribute('data-handing', '');
    await page.mouse.move(W.width / 2, 200);
    await shot(page, '03-moment-hand-off');
    // Send with no words typed; if that sends nothing, with a few words.
    const sendButton = page.locator('section.ib-pane').getByRole('button', { name: /^Send/ }).first();
    await sendButton.click({ timeout: 3_000 }).catch(() => {});
    const move = page.locator('[data-thread-move="handoff"]');
    const empty = await move.waitFor({ timeout: 8_000 }).then(() => true, () => false);
    if (!empty) {
      console.log('LOOK: an empty Send did not hand off; sending with words');
      await page.locator('section.ib-pane').getByRole('textbox', { name: /^Reply to/ }).fill('Take the gateway work from here.');
      await sendButton.click();
    }
    await expect(move).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(500);
    await shot(page, '04-thread-after');
    await move.locator('[data-handoff-undo]').click().catch(() => {});
    await page.waitForTimeout(1500);
    await context.close();
  }
});

test('alternative B: Hand off this thread in the row\'s ⋯ menu', async ({ browser }: { browser: Browser }) => {
  test.skip(mode !== 'new');
  const context = await browser.newContext({ viewport: W, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    (globalThis as { __lookHandoff?: string }).__lookHandoff = 'menu';
  });
  const page = await context.newPage();
  await openThread(page);
  await chip(page).click();
  await expect(list(page)).toBeVisible();
  await list(page).locator('[data-recipient-row="cc-fern-a1"]').hover();
  await page.locator('[data-recipient-more="cc-fern-a1"]').click();
  await expect(page.locator('[data-recipient-action="handoff"]')).toBeVisible();
  await page.locator('[data-recipient-action="handoff"]').hover();
  await shot(page, '06-alt-b-menu');
  await context.close();
});

test('phone: the list as a sheet', async ({ browser }: { browser: Browser }) => {
  test.skip(mode !== 'new' && mode !== 'today');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await openThread(page);
  await page.locator('[data-recipient]').first().click();
  await expect(page.locator('[data-recipient-list]')).toBeVisible();
  await page.waitForTimeout(600);
  await shot(page, mode === 'today' ? '01p-today-phone-list' : '07-phone-new-list');
  await context.close();
});
