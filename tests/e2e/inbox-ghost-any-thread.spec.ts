/**
 * The ghost thread on any thread with two or more agents (docs/agent-guides/inbox-swarm.md, "The ghost thread on any
 * thread with two or more agents"), in a real browser against the compiled binary, with Swarm off (its default): it is
 * behind no switch. Nothing is mocked: `plannotator inbox --background` under a temp data dir and a scratch HOME, and
 * two agents over the real MCP shim (`SimAgent`).
 *
 *  1. Claude Code starts a thread: one agent, no Ghost button, and the agents' route refuses (`no_ghost_thread`).
 *  2. Codex writes in it: the Ghost button is first in the bar after the title.
 *  3. The agents talk through `POST /api/inbox/ghost` (what `plannotator inbox ghost` sends): the button counts their
 *     words, the thread's list row does not move (no unread, no new latest words), and the pane opens beside the
 *     thread with each message "X to Y"; opening it clears the count.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

interface World {
  url: string;
  project: string;
  claude: SimAgent;
  codex: SimAgent;
}
let world: World;

const read = async <T,>(path: string): Promise<T> => (await (await fetch(new URL(path, world.url))).json()) as T;

/** What `plannotator inbox ghost` sends, as that session. */
async function ghostSay(session: string, thread: string, text: string, to?: string): Promise<{ status: number; json: { text?: string; code?: string } }> {
  const response = await fetch(new URL('/api/inbox/ghost', world.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ thread, text, ...(to ? { to } : {}), by: { session } }) });
  return { status: response.status, json: (await response.json()) as { text?: string; code?: string } };
}

interface ThreadRead {
  thread: { messages: { author: { kind: string; session?: string } }[]; ghost?: { ghost_unread: number; members: { name: string }[] } };
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-ghost-any-e2e-');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, '.claude'),
    CODEX_HOME: join(root, '.codex'),
    XDG_CONFIG_HOME: join(root, '.config'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_PHONES: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  world = { url: started.stdout.trim(), project: scratchProject(join(root, 'code'), 'harbor'), claude, codex };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.codex.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

async function openThread(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(`${world.url}#thread=${id}`);
  await expect(page.locator('.ib-phead h2')).toBeVisible({ timeout: 20_000 });
}

test('one agent: no ghost thread; the second agent brings the Ghost button; their words count there and never in the list', async ({ page }) => {
  const first = (await world.claude.send({ project_path: world.project, subject: 'Berth pricing', body: 'Per-berth pricing is in. Codex, can you check the 429 body?' })) as { message_id?: string; thread_id?: string };
  const threadId = String(first.thread_id ?? first.message_id);
  const one = await read<ThreadRead>(`/api/inbox/threads/${threadId}`);
  const claudeSession = one.thread.messages[0]!.author.session!;
  expect(one.thread.ghost).toBeUndefined();
  expect((await ghostSay(claudeSession, threadId, 'Anyone?')).json.code).toBe('no_ghost_thread');
  await openThread(page, threadId);
  await expect(page.locator('[data-ghost-button]')).toHaveCount(0);

  await world.codex.send({ project_path: world.project, reply_to: threadId, body: 'Checking the 429 body now.' });
  const two = await read<ThreadRead>(`/api/inbox/threads/${threadId}`);
  const codexSession = two.thread.messages.find((m) => m.author.kind === 'agent' && m.author.session !== claudeSession)!.author.session!;
  expect(two.thread.ghost?.members.map((m) => m.name)).toEqual(['Claude Code', 'Codex']);
  // The open thread is read again by the stream: the button comes without a reload.
  const ghost = page.locator('[data-ghost-button]');
  await expect(ghost).toBeVisible({ timeout: 20_000 });
  const firstAfterTitle = await page.evaluate(() => {
    const title = document.querySelector('.ib-phead h2')!;
    const after = [...document.querySelectorAll('.ib-phead .ib-iconbtn')].filter((b) => title.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return after[0]?.hasAttribute('data-ghost-button') ?? false;
  });
  expect(firstAfterTitle).toBe(true);

  const rowBefore = await read<{ sections: { threads: { thread_id: string }[] }[] }>('/api/inbox/threads');
  const before = JSON.stringify(rowBefore.sections.flatMap((s) => s.threads).find((t) => t.thread_id === threadId));
  expect((await ghostSay(claudeSession, threadId, 'Does the 429 body carry Retry-After?', 'Codex')).status).toBe(200);
  expect((await ghostSay(codexSession, threadId, 'It does now: 30 seconds, from the limiter.')).status).toBe(200);
  await expect(ghost).toHaveAttribute('aria-label', 'Ghost thread · 2 new', { timeout: 20_000 });
  const rowAfter = await read<{ sections: { threads: { thread_id: string }[] }[] }>('/api/inbox/threads');
  expect(JSON.stringify(rowAfter.sections.flatMap((s) => s.threads).find((t) => t.thread_id === threadId))).toBe(before);

  await ghost.click();
  const pane = page.locator('[data-ghost-pane]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-ghost-message] .ib-ghost-from')).toHaveText(['Claude Code', 'Codex']);
  await expect(pane.locator('[data-ghost-message] .ib-ghost-msgto')).toHaveText(['to Codex', 'to Claude Code']);
  await expect(ghost).toHaveAttribute('aria-pressed', 'true');
  // Beside the thread, the thread still in view.
  await expect(page.locator('.ib-phead h2')).toBeVisible();
  await expect.poll(async () => (await read<ThreadRead>(`/api/inbox/threads/${threadId}`)).thread.ghost?.ghost_unread).toBe(0);
});
