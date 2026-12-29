/**
 * A window left open across an Inbox restart keeps writing without a reload
 * (packages/inbox/sessionAdopt.ts), proved in headless Chromium against the
 * compiled binary, with an agent writing through `plannotator inbox mcp`
 * (scripts/inbox-sim.ts).
 *
 * Before: the restarted Inbox refused every write of the page that lived
 * through it (409 `session_mismatch`). New messages kept arriving, so the
 * page looked whole, while the look, the draft and the reply were refused
 * until a reload.
 *
 * - The same Inbox restarts (`plannotator inbox restart`, same data folder,
 *   same release): the open thread's look is recorded again, the agent's next
 *   message shows, a draft saves and a reply is sent, with no reload and
 *   nothing said about it.
 * - A reply, a Re-ask of picked threads or a message to the Inbox assistant sent before the page has taken the
 *   restarted Inbox is refused, then goes by itself, once.
 * - The Inbox that comes back runs on a copy of the data folder (what a
 *   restore from a backup, or another Inbox taking the port, looks like): the
 *   page writes nothing into it. With nothing unsaved it reloads onto the copy
 *   by itself (sessionAdopt.ts `storeReplaced`), and only that new page writes
 *   there. With words the copy never had, it stays, its reply is refused with
 *   today's words and the words stay in the box.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-writes-after-restart.spec.ts`.
 */

import { expect, test, type Page, type Request } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const REFUSED = /This Inbox page is out of date/;

interface World {
  inbox: string;
  env: Record<string, string>;
  dataDir: string;
  agent: SimAgent;
  path: string;
}
let world: World;
let sent = 0;

async function agentStarts(subject: string): Promise<string> {
  sent += 1;
  const reply = await world.agent.send({ project_path: world.path, subject, body: `${subject}. Nothing to answer yet.`, agent_session: `ses_restart_${sent}` } as Parameters<SimAgent['send']>[0]);
  return String(reply.thread_id);
}

const start = (args: string[]) => {
  const run = spawnSync(binary, args, { env: world.env, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  rememberInboxOf(world.dataDir);
  return run.stdout.trim().replace(/\/$/, '');
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-writes-after-restart-e2e-');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  world = { inbox: '', env, dataDir: env.PLANNOTATOR_DATA_DIR, agent: null as unknown as SimAgent, path: '' };
  world.inbox = start(['inbox', '--background']);
  world.agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world.path = scratchProject(join(root, 'src'), 'billing-svc');
  for (const subject of ['Retry budget for the webhook worker', 'Ledger export columns']) await agentStarts(subject);
});

test.afterAll(async () => {
  try {
    await world?.agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const pane = (page: Page) => page.locator('section.ib-pane');
const posted = (page: Page, end: RegExp, status: number) =>
  page.waitForResponse((res) => res.request().method() === 'POST' && end.test(new URL(res.url()).pathname) && res.status() === status, { timeout: 30_000 });

async function openThread(page: Page, threadId: string, subject: string): Promise<void> {
  await page.goto(`${world.inbox}/#thread=${threadId}`);
  await expect(pane(page).locator('h2.ib-subject')).toContainText(subject);
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible();
  // The page's first look and its stream are settled before anything restarts.
  await page.waitForTimeout(1_500);
}

async function reply(page: Page, words: string): Promise<void> {
  await page.locator('[data-reply-button]').click();
  await page.keyboard.type(words);
  await page.locator('[data-reply-send]').last().click();
}

test('the same Inbox restarts under an open page: the look, a draft and a reply go through with no reload', async ({ page }) => {
  test.setTimeout(120_000);
  const threadId = await agentStarts('Rollout plan for the retry budget');
  await openThread(page, threadId, 'Rollout plan for the retry budget');
  let loads = 0;
  page.on('load', () => (loads += 1));

  // The look the restarted Inbox takes from this page, once the page has read everything again.
  const look = posted(page, /\/seen$/, 200);
  expect(start(['inbox', 'restart'])).toBe(world.inbox);
  await look;

  // Reads were never the problem: the agent's next message shows.
  const body = `Canary at 5% is green (${Date.now()}).`;
  await world.agent.send({ project_path: world.path, reply_to: threadId, body } as Parameters<SimAgent['send']>[0]);
  await expect(pane(page).getByText(body)).toBeVisible({ timeout: 15_000 });

  // The writes: the draft saves as it is typed, and the reply is sent.
  const draft = posted(page, /\/draft$/, 200);
  const send = posted(page, /\/reply$/, 200);
  const words = `Go to 25% (${Date.now()}).`;
  await reply(page, words);
  await draft;
  await send;
  await expect(pane(page).locator('[data-message-id]').getByText(words)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(REFUSED)).toHaveCount(0);
  expect(loads).toBe(0);
});

/** Restarts the Inbox and holds the page's own catch-up: until the answer is called, the page's writes carry the old run's session. */
async function restartHeld(page: Page): Promise<() => void> {
  let letGo = () => {};
  const gate = new Promise<void>((resolve) => (letGo = resolve));
  const isRead = (req: Request) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/inbox/drafts';
  await page.route('**/api/inbox/drafts', async (route) => {
    if (isRead(route.request())) await gate;
    await route.continue();
  });
  const catchingUp = page.waitForRequest(isRead, { timeout: 30_000 });
  expect(start(['inbox', 'restart'])).toBe(world.inbox);
  await catchingUp;
  return letGo;
}

test('a reply sent while the page still reads the restarted Inbox goes by itself, once, also with Send pressed again meanwhile', async ({ page }) => {
  test.setTimeout(120_000);
  const threadId = await agentStarts('Retry window for the rollout');
  await openThread(page, threadId, 'Retry window for the rollout');
  const words = `Keep it at 25% (${Date.now()}).`;
  await page.locator('[data-reply-button]').click();
  await page.keyboard.type(words);
  await posted(page, /\/draft$/, 200);

  const letGo = await restartHeld(page);

  const refused = posted(page, /\/reply$/, 409);
  const send = posted(page, /\/reply$/, 200);
  await page.locator('[data-reply-send]').last().click();
  await refused;
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('[data-reply-send]').last().click({ force: true, timeout: 1_000 }).catch(() => {});
  letGo();
  await send;
  await expect(pane(page).locator('[data-message-id]').getByText(words)).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByText(REFUSED)).toHaveCount(0);
  await page.waitForTimeout(1_500);
  const stored = (await (await page.request.get(`${world.inbox}/api/inbox/threads/${threadId}`)).json()) as { thread: { messages: { body: string }[] } };
  expect(stored.thread.messages.filter((message) => message.body.includes(words))).toHaveLength(1);
});

test('Re-ask on a picked thread while the page still reads the restarted Inbox goes by itself, once', async ({ page }) => {
  test.setTimeout(120_000);
  const asked = await world.agent.send({
    project_path: world.path,
    subject: 'Which region first?',
    body: [':::question', 'Which region first?', '', '- [ ] Frankfurt', '- [ ] Virginia', '', 'Recommended: Frankfurt', ':::'].join('\n'),
    agent_session: 'ses_restart_reask',
  } as Parameters<SimAgent['send']>[0]);
  const threadId = String(asked.thread_id);
  await page.goto(world.inbox);
  await page.locator(`.ib-lbody [data-thread-id="${threadId}"]`).first().click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('[data-pick-bar] [data-pick-count="1"]')).toBeVisible();
  await page.waitForTimeout(1_500);

  const letGo = await restartHeld(page);
  const refused = posted(page, /\/reask$/, 409);
  const send = posted(page, /\/reask$/, 200);
  await page.locator('[data-pick-bar] [data-pick-menu="more"]').click();
  await page.locator('[data-pick-popup] [data-bulk-action="reask"]').click();
  await refused;
  letGo();
  await send;
  await page.waitForTimeout(1_500);
  const stored = (await (await page.request.get(`${world.inbox}/api/inbox/threads/${threadId}`)).json()) as { thread: { messages: { author: { kind: string } }[] } };
  expect(stored.thread.messages.filter((message) => message.author.kind === 'person')).toHaveLength(1);
});

test('a New message to the Inbox assistant while the page still reads the restarted Inbox goes by itself, once', async ({ page }) => {
  test.setTimeout(120_000);
  const config = join(world.dataDir, 'config.json');
  const was = existsSync(config) ? readFileSync(config, 'utf8') : '{}';
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(was) as Record<string, unknown>), experimental: { assistant: true } }));
  // An agent that cannot start: the message then waits in a thread of its own, and no real agent runs.
  writeFileSync(join(world.dataDir, 'inbox', 'assistant.json'), JSON.stringify({ agent: 'no-such-agent' }));
  try {
    // A live session, so New message has a To to choose.
    const { port, token } = JSON.parse(readFileSync(join(world.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
    await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ session: 'ses_restart_live', host: 'claude-code', waitMs: 100, project_path: world.path, started_at: Date.now() - 60_000, busy: false, idle_since: Date.now() - 60_000 }),
    });
    await page.goto(world.inbox);
    await page.locator('[data-window-strip] [data-open-compose]').first().click();
    const dialog = page.locator('dialog[data-compose]');
    await dialog.locator('button[data-compose-to]').click();
    await page.locator('[data-compose-assistant]').click();
    await expect(dialog.locator('[data-compose-to-assistant]')).toBeVisible();
    const words = `Who owns the ledger export? (${Date.now()})`;
    const draft = posted(page, /\/drafts(\/|$)/, 200);
    await dialog.locator('textarea').first().fill(words);
    await draft;
    await page.waitForTimeout(1_500);

    const letGo = await restartHeld(page);
    const refused = posted(page, /\/assistant\/send$/, 409);
    const send = posted(page, /\/assistant\/send$/, 200);
    await dialog.locator('[data-compose-send]').click();
    await refused;
    letGo();
    await send;
    await expect(dialog).toBeHidden();
    const holding = async () => {
      const list = (await (await page.request.get(`${world.inbox}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] };
      return new Set(list.sections.flatMap((section) => section.threads).filter((row) => JSON.stringify(row).includes(words)).map((row) => row.thread_id)).size;
    };
    await expect.poll(holding, { timeout: 30_000 }).toBe(1);
    await page.waitForTimeout(1_500);
    expect(await holding()).toBe(1);
  } finally {
    writeFileSync(config, was);
  }
});

/** Start the stopped Inbox on a copy of its data folder: the same files in another folder at the same path, what a restore from a backup leaves. */
function startOnACopy(): void {
  const folder = join(world.dataDir, 'inbox');
  cpSync(folder, `${folder}.copy`, { recursive: true });
  rmSync(folder, { recursive: true, force: true });
  renameSync(`${folder}.copy`, folder);
  expect(start(['inbox', '--background'])).toBe(world.inbox);
}

/** What a window says about itself as its stream reconnects, kept in the Inbox's memory only (inbox-windows.ts, inbox-machine-run-steps.ts): no record. */
const PRESENCE = new Set(['/api/inbox/window', '/api/inbox/machines/steps-watch']);

/** Every write this page made that an Inbox took, until it navigates (a reload's new page is another page). */
function writesTaken(page: Page): { list: string[]; reloaded: Promise<boolean> } {
  const list: string[] = [];
  const sent = new Set<Request>();
  let gone = false;
  page.on('request', (req) => {
    if (!gone && req.method() !== 'GET' && !PRESENCE.has(new URL(req.url()).pathname)) sent.add(req);
  });
  page.on('response', (res) => {
    if (sent.has(res.request()) && res.ok()) list.push(`${res.request().method()} ${new URL(res.url()).pathname} ${res.status()}`);
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) gone = true;
  });
  const reloaded = new Promise<boolean>((resolve) => {
    page.once('load', () => resolve(true));
    setTimeout(() => resolve(false), 30_000);
  });
  return { list, reloaded };
}

test('the Inbox that comes back runs on a copy of the data folder: the page writes nothing into it and reloads onto it', async ({ page }) => {
  test.setTimeout(120_000);
  const threadId = await agentStarts('Pager rota for the rollout');
  await openThread(page, threadId, 'Pager rota for the rollout');
  const writes = writesTaken(page);

  await stopScratchInbox(world.dataDir);
  startOnACopy();

  expect(await writes.reloaded, 'the page reloads onto the copy by itself').toBe(true);
  expect(writes.list, 'what the old page wrote into the copy').toEqual([]);
  await expect(pane(page).locator('h2.ib-subject')).toContainText('Pager rota for the rollout');
  // The page now read the copy, as one opened on it would: its reply goes there.
  const send = posted(page, /\/reply$/, 200);
  const words = `Hold the rollout (${Date.now()}).`;
  await reply(page, words);
  await send;
  await expect(pane(page).locator('[data-message-id]').getByText(words)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(REFUSED)).toHaveCount(0);
});

test('the Inbox that comes back runs on a copy of the data folder, with words typed while it was away: the page stays, its reply is refused, as before, and the words stay', async ({ page }) => {
  test.setTimeout(120_000);
  const threadId = await agentStarts('Freeze window for the rollout');
  await openThread(page, threadId, 'Freeze window for the rollout');
  const writes = writesTaken(page);

  await stopScratchInbox(world.dataDir);
  const words = `Hold the rollout (${Date.now()}).`;
  await page.locator('[data-reply-button]').click();
  await page.keyboard.type(words);
  startOnACopy();

  // The page hears the new run (its stream is back) and is not taken for one of its pages.
  const refused = posted(page, /\/reply$/, 409);
  await page.waitForTimeout(5_000);
  await page.locator('[data-reply-send]').last().click();
  await refused;
  await expect(page.getByText(REFUSED).first()).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate((w) => [...document.querySelectorAll('textarea')].some((box) => box.value.includes(w)), words), 'the words are still in the reply box').toBe(true);
  expect(writes.list, 'what the old page wrote into the copy').toEqual([]);
});
