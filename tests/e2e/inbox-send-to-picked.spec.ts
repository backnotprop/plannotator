/**
 * Send goes to the agent the person picked (the owner's report on 0.29.33), in a real browser against the compiled
 * binary. Nothing is mocked: the binary runs `plannotator inbox --background` under a temp PLANNOTATOR_DATA_DIR and HOME.
 *
 * An old thread in harbor: its main agent ("feedback", live) started it, four daily sessions wrote in it and ended, and
 * the main agent wrote last. "spaces" is a live session in harbor that never wrote there. The person opens the reply's
 * "to" list, picks spaces under "Add an agent", removes the main agent from the thread, types and presses Send once.
 * The reply goes to spaces, the list never opens again, and spaces is handed it. Before, every Send opened the list.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TagConnection } from '../helpers/inbox-tag-world';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const MAIN = 'cc-harbor-feedback-3c1d';
const SPACES = 'cc-harbor-spaces-81f4';
const DAYS = ['cc-harbor-day1-1a01', 'cc-harbor-day2-1a02', 'cc-harbor-day3-1a03', 'cc-harbor-day4-1a04'];

type Message = { id: string; body: string; author: { kind: string; session?: string }; to?: { session?: string } | null };

let world: { url: string; threadId: string; connections: TagConnection[]; context: BrowserContext; page: Page; errors: string[] };

const messages = async (): Promise<Message[]> =>
  ((await (await fetch(`${world.url}/api/inbox/threads/${world.threadId}`)).json()) as { thread: { messages: Message[] } }).thread.messages;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-send-to-picked-e2e-');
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
  const url = started.stdout.trim().replace(/\/$/, '');
  const { token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string };
  const project = join(root, 'projects', 'harbor');
  mkdirSync(project, { recursive: true });
  const now = Date.now();
  const connections = [
    new TagConnection(url, token, MAIN, 'claude-code', project, { busy: false, tags: true, sendNow: true, startedAt: now - 3 * 3600_000, label: 'feedback' }),
    new TagConnection(url, token, SPACES, 'claude-code', project, { busy: false, tags: true, sendNow: true, startedAt: now - 3600_000, label: 'spaces' }),
  ];
  let rpc = 1;
  const send = async (session: string, args: Record<string, unknown>): Promise<{ message_id: string; thread_id: string }> => {
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_name: 'Claude Code', agent_session: session, ...args }, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
    });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    const json = JSON.parse(line ? line.slice(5) : text) as { error?: unknown; result?: { isError?: boolean; structuredContent: { message_id: string; thread_id: string } } };
    if (json.error || json.result?.isError) throw new Error(text);
    return json.result!.structuredContent;
  };
  const asked = await send(MAIN, { subject: 'Feedback data', body: 'The feedback we collected this month, by kind. Ada Novak asked for the counts.' });
  for (const [i, day] of DAYS.entries()) await send(day, { reply_to: asked.message_id, body: `Day ${i + 1}: twelve more replies, most about plan reviews.` });
  await send(MAIN, { reply_to: asked.message_id, body: 'The daily notes so far: plan reviews lead, artifacts next.' });
  // Both live sessions polled once with their names, so the window lists them.
  for (let i = 0; i < 100; i++) {
    const res = (await (await fetch(`${url}/api/inbox/threads/${asked.thread_id}/taggable`)).json()) as { sessions: { session: string }[] };
    if ([MAIN, SPACES].every((s) => res.sessions.some((x) => x.session === s))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  world = { url, threadId: asked.thread_id, connections, context, page, errors };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await Promise.all(world.connections.map((c) => c.stop()));
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('an added agent picked and the main agent removed: one Send goes to the added agent', async () => {
  const { page } = world;
  await page.goto(`${world.url}#thread=${world.threadId}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.locator('h2.ib-subject')).toBeVisible();
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  for (let attempt = 0; attempt < 10 && !(await box.isVisible()); attempt += 1) {
    await pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ }).click({ timeout: 1_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
  const chip = page.locator('[data-recipient-chip]');
  const list = page.locator('[data-recipient-list]');
  await chip.click();
  await list.locator(`[data-recipient-add="${SPACES}"] .ib-rpick-name`).click();
  await expect(chip).toHaveAttribute('data-recipient-chosen', `${MAIN} ${SPACES}`);
  await chip.click();
  await list.locator(`[data-recipient-row="${MAIN}"]`).hover();
  await list.locator(`[data-recipient-remove="${MAIN}"]`).click();
  await expect(page.locator('[data-inbox-toast]')).toContainText('Removed');
  await expect(chip).toHaveAttribute('data-recipient-chosen', SPACES);
  if (await list.isVisible()) await chip.click();
  await expect(list).toHaveCount(0);
  await box.click();
  await box.pressSequentially('Look at the actual data set and count each kind.');
  const before = (await messages()).length;
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).click();
  await expect.poll(async () => (await messages()).length, { timeout: 15_000 }).toBe(before + 1);
  await expect(list).toHaveCount(0);
  const sent = (await messages()).at(-1)!;
  expect(sent.author.kind).toBe('person');
  expect(sent.body).toContain('Look at the actual data set');
  expect(sent.to?.session).toBe(SPACES);
  await expect.poll(() => world.connections[1]!.commands.some((c) => c.id === sent.id), { timeout: 15_000 }).toBe(true);
  expect(world.errors).toEqual([]);
});
