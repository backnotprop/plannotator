/**
 * The thread says what became of a slash command the person sent, in a real browser against the compiled binary
 * under a temp PLANNOTATOR_DATA_DIR and HOME. The agents' connections are played by hand (`TagConnection`). The person's reply is a command its session started; their next one, which tags
 * another session, is a command that did not run there. The line is under the newest message, stays under it once it is
 * an earlier one, and is on the tagged agent's own line.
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

let world: { url: string; serverSession: string; asked: { message_id: string; thread_id: string }; connections: TagConnection[]; context: BrowserContext; page: Page; errors: string[] };

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-slash-line-e2e-');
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
  const { token, serverSession } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string; serverSession: string };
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
  const asked = await send(MAIN, { subject: 'Release plan', body: 'The release plan is ready. What next?' });
  for (let i = 0; i < 100; i++) {
    const res = (await (await fetch(`${url}/api/inbox/threads/${asked.thread_id}/taggable`)).json()) as { sessions: { session: string }[] };
    if ([MAIN, SPACES].every((s) => res.sessions.some((x) => x.session === s))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  world = { url, serverSession, asked, connections, context, page, errors };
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

test('the thread says a command started, and that one did not run, on the newest message, an earlier one and a tagged agent', async () => {
  const { page, url, asked, connections, errors } = world;
  const [main, spaces] = connections;
  const reply = async (key: string, words: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const sent = await fetch(`${url}/api/inbox/messages/${asked.message_id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ serverSession: world.serverSession, idempotency_key: key, words, ...extra }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
    return ((await sent.json()) as { reply: { id: string } }).reply.id;
  };

  expect((await fetch(`${url}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify({ serverSession: world.serverSession, slash_commands: { on: true } }) })).status).toBe(200);
  const first = await reply('r1', '/grill-me the release plan');
  expect(await main!.deliver(first)).toBe(200);
  await page.goto(`${url}#thread=${asked.thread_id}`);
  const pane = page.locator('section.ib-pane');
  const line = pane.locator('.ib-delivered');
  await expect(line).toHaveText(/^Delivered to .+, [^·]+$/);
  // Told a moment later, once the command starts: the open thread shows it by itself.
  expect(await main!.deliver(first, { name: 'grill-me', ran: true })).toBe(200);
  await expect(line).toHaveText(/^Delivered to .+ · Started \/grill-me$/);

  const second = await reply('r2', '/review the release plan', { tags: [{ session: SPACES, host: 'claude-code' }] });
  expect(await main!.deliver(second, { name: 'review', ran: true })).toBe(200);
  expect(await spaces!.deliver(second, { name: 'review', ran: false })).toBe(200);
  await expect(pane.locator(`[data-tag-line="${MAIN}"]`)).toHaveText(/ · Started \/review$/);
  await expect(pane.locator(`[data-tag-line="${SPACES}"]`)).toHaveText(/ · \/review did not run$/);
  await expect(line).toHaveText(/ · Started \/grill-me$/);
  expect(errors).toEqual([]);
});
