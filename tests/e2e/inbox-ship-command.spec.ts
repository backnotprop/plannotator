/**
 * Ship it as the reply box's `/ship` (the owner, 2026-12-16: "Ship it should just be '/ship' command and not a
 * button"; docs/agent-guides/inbox-ship.md, "Ship it on a thread"), in a real browser against two compiled Inboxes on
 * loopback (Studio and Laptop), linked through the real CLI pairing, with simulated agents in harbor.
 *
 *  1. The thread's foot has no Ship it button (02-no-button).
 *  2. "/" lists `/ship` with its line (03-slash-list); a pick puts `/ship ` in the box, and the Send ships: the agent
 *     gets the instruction, the foot reads "Shipping · Stop" (04-after-ship).
 *  3. A reply that only says "ship it" is a reply: nothing ships.
 *  4. Linked both ways: from Studio's window `/ship` with words ships Laptop's thread on Laptop (the words, then the
 *     instruction, in one reply), and from Laptop's window it ships Studio's thread on Studio.
 *  5. A phone (390) shows the state, not a button (05-phone); dark theme (06-dark).
 *  6. A file attached to a `/ship` reply reaches the agent with the words and the instruction, in one reply, and no
 *     draft is left (07-file).
 *  7. Shipping already, `/ship` alone sends nothing and stays in the box; stuck, the same Send ships it again.
 *  8. A coordinator's chat (Enter sends there): `/ship` highlights the row, Enter takes it, the next Enter sends and ships
 *     (07-list-enter). A plain thread: `/ship`, Enter, then the Send key ships it once.
 *  9. The box aimed at another agent than the one who wrote last: that agent gets it and ships it.
 * 10. The agent that asked has ended: the Send asks where it goes, and the one picked gets the instruction once.
 * 11. New message: `/ship` at the head of the words starts the new thread shipping (10-new-message).
 *
 * Each Inbox's home holds a skill of the person's own named `ship` (as a Claude Code user's may): the list shows the
 * Inbox's `/ship` and not that skill, and `/ship` ships.
 *
 * PNGs land in PLANNOTATOR_E2E_PROOF_DIR/ship-command (or .local/proof/ship-command). Build the binary first.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SHIP_IT_INSTRUCTION } from '../../packages/core/inbox-ship-words';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { INBOX_BRIDGE_POLL_PATH, parseInboxBridgeCommands, type InboxReplyCommand } from '../../packages/shared/inbox/connection';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'ship-command');
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}
type Msg = { id: string; body: string; author: { kind: string; session?: string | null }; to?: { session: string } | null; coordinator_note?: unknown; attachments?: { name: string }[]; ship_it?: { instruction_id: string; agent: { session: string | null }; stuck?: { text: string } | null } | null };

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-ship-command-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  // A skill of the person's own named ship, in this scratch home's Claude skills folder.
  mkdirSync(join(root, '.claude', 'skills', 'ship'), { recursive: true });
  writeFileSync(join(root, '.claude', 'skills', 'ship', 'SKILL.md'), '---\nname: ship\ndescription: Fake ship skill of the person\n---\nCommit, push and open a PR.\n');
  return {
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, at: string): Promise<T> => (await (await fetch(`${base(m)}${at}`)).json()) as T;
const messages = async (m: Machine, thread: string) => (await read<{ thread: { messages: Msg[] } }>(m, `/api/inbox/threads/${thread}`)).thread.messages;
const shipOf = async (m: Machine, thread: string) => (await messages(m, thread)).find((x) => x.id === thread)?.ship_it ?? null;
const harbor = (m: Machine) => scratchProject(join(m.root, 'code'), 'harbor');
const said = async (m: Machine, thread: string) => (await messages(m, thread)).filter((x) => x.author.kind === 'person' && !x.coordinator_note);
const times = (text: string, part: string) => text.split(part).length - 1;

/** A running agent's connection in harbor: it polls the bridge and keeps what it is handed. */
interface Held {
  session: string;
  commands: InboxReplyCommand[];
  stop: () => Promise<void>;
}
const held: Held[] = [];
function hold(m: Machine, session: string, host: string, label: string, startedAt = Date.now() - 20 * 60_000): Held {
  let stopped = false;
  const commands: InboxReplyCommand[] = [];
  const project = harbor(m);
  const post = (body: object) => {
    const { port, token } = JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
    return fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host, ...body }) });
  };
  const loop = (async () => {
    while (!stopped) {
      const res = await post({ waitMs: 1_000, tags: true, project_path: project, started_at: startedAt, busy: false, idle_since: startedAt, label }).catch(() => null);
      if (!res) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      for (const c of parseInboxBridgeCommands(await res.text())) if (!commands.some((k) => k.id === c.id)) commands.push(c);
    }
  })();
  const one = { session, commands, stop: async () => ((stopped = true), await loop) };
  held.push(one);
  return one;
}

/** A thread its own running session started (a session runs one coordinator's chat). */
async function sessionThread(m: Machine, session: string, subject: string, body: string, label = 'Release desk', replyTo?: string): Promise<string> {
  hold(m, session, 'claude-code', label);
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor(m), agent_host: 'claude-code', agent_session: session, body, ...(replyTo ? { reply_to: replyTo } : { subject }) } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
}

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

async function asked(m: Machine, subject: string, body: string): Promise<string> {
  const agent = await SimAgent.connect({ binary, env: m.env, name: 'Claude Code', host: 'claude-code', cwd: m.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'harbor'), subject, body });
  return sent.thread_id as string;
}

const row = (p: Page, id: string) => p.locator(`.ib-lbody [data-thread-id="${id}"]`);
const pane = (p: Page) => p.locator('section.ib-pane');
const foot = (p: Page) => pane(p).locator('.ib-pfoot');
const box = (p: Page) => pane(p).locator('.ib-rbox textarea').first();
const sendButton = (p: Page) => pane(p).locator('[data-reply-send]');

async function shot(p: Page, name: string): Promise<void> {
  await p.waitForTimeout(400);
  await p.screenshot({ path: join(proofDir, `${name}.png`) });
}

async function openThread(m: Machine, threadId: string): Promise<void> {
  await context.addCookies([{ url: m.url, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
  await page.goto(m.url);
  await row(page, threadId).click();
  await expect(foot(page)).toBeVisible();
}

async function openReply(): Promise<void> {
  await foot(page).getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(box(page)).toBeVisible();
  await box(page).click();
}

let studioThread = '';
let plainThread = '';
let laptopThread = '';
let studioFarThread = '';
let fileThread = '';
let enterThread = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
  studioThread = await asked(studio, 'Retry budget for fern-api', 'The retry budget change is ready in fern-api: two retries, then a clear error. Checks are green.');
  plainThread = await asked(studio, 'Cache warmup', 'The cache warmup runs before the first request now. Anything to add?');
  studioFarThread = await asked(studio, 'Export rate limit', 'The export endpoint is rate-limited to 10 a minute. Ready when you are.');
  fileThread = await asked(studio, 'Flaky import test', 'The import test flakes on CI about once a day. I can quarantine it or fix the timing.');
  enterThread = await asked(studio, 'Docs index', 'The docs index is rebuilt for quill-docs. Ready to land.');
  laptopThread = await asked(laptop, 'Receipt email', 'The receipt email goes out after checkout. Ready to land.');
  for (const [viewer, other] of [[studio, laptop], [laptop, studio]] as const) {
    await expect.poll(async () => (await read<{ machines: { id: string; list_cursor?: number | null }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.list_cursor ?? null, { timeout: 30_000 }).not.toBeNull();
  }
  context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', permissions: ['notifications'] });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    for (const one of held) await one.stop().catch(() => {});
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('1. the foot has no Ship it button', async () => {
  await openThread(studio, studioThread);
  await expect(foot(page).getByRole('button', { name: 'Reply', exact: true })).toBeVisible();
  await expect(foot(page).locator('.ib-shipit, .ib-shippill')).toHaveCount(0);
  await expect(foot(page).getByRole('button', { name: /ship it/i })).toHaveCount(0);
  await shot(page, '2-no-button');
});

test('2. "/" lists /ship; a pick puts it in the box; the Send ships the thread and the foot says so', async () => {
  await openReply();
  await page.keyboard.type('/');
  const shipRow = page.getByRole('option').filter({ hasText: 'Approve: the agent ships it without you' });
  await expect(shipRow).toBeVisible();
  await shot(page, '3-slash-list');
  // Every row "/" lists here, for the record: the person's `ship` skill is not among them.
  console.log(`slash list: ${(await page.getByRole('option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | ')}`);
  await page.keyboard.type('ship');
  await expect(page.getByRole('option').first()).toContainText('Approve: the agent ships it without you');
  await expect(page.getByRole('option').filter({ hasText: 'Fake ship skill of the person' })).toHaveCount(0);
  await shipRow.click();
  await expect(box(page)).toHaveValue('/ship ');
  await sendButton(page).click();
  await expect.poll(async () => (await shipOf(studio, studioThread))?.instruction_id ?? null, { timeout: 15_000 }).not.toBeNull();
  const said = (await messages(studio, studioThread)).filter((x) => x.author.kind === 'person');
  expect(said.map((x) => x.body)).toEqual([SHIP_IT_INSTRUCTION]);
  await expect(foot(page).locator('.ib-shipit[data-ship-it="on"]')).toContainText('Shipping');
  await expect(foot(page).getByRole('button', { name: 'Stop shipping' })).toBeVisible();
  await shot(page, '4-after-ship');
});

test('3. a reply that says "ship it" is a reply: nothing ships', async () => {
  await openThread(studio, plainThread);
  await openReply();
  await page.keyboard.type('ship it');
  await sendButton(page).click();
  await expect.poll(async () => (await messages(studio, plainThread)).filter((x) => x.author.kind === 'person').map((x) => x.body), { timeout: 15_000 }).toEqual(['ship it']);
  expect(await shipOf(studio, plainThread)).toBeNull();
});

test("4. linked both ways: /ship with words ships the other computer's thread there", async () => {
  await openThread(studio, laptopThread);
  await openReply();
  await page.keyboard.type('/ship Use the release branch.');
  await sendButton(page).click();
  await expect.poll(async () => (await shipOf(laptop, laptopThread))?.instruction_id ?? null, { timeout: 20_000 }).not.toBeNull();
  const onLaptop = (await messages(laptop, laptopThread)).filter((x) => x.author.kind === 'person').map((x) => x.body);
  expect(onLaptop).toEqual([`Use the release branch.\n\n${SHIP_IT_INSTRUCTION}`]);
  await expect(foot(page).locator('.ib-shipit[data-ship-it="on"]')).toBeVisible({ timeout: 15_000 });

  await openThread(laptop, studioFarThread);
  await openReply();
  await page.keyboard.type('/ship');
  await sendButton(page).click();
  await expect.poll(async () => (await shipOf(studio, studioFarThread))?.instruction_id ?? null, { timeout: 20_000 }).not.toBeNull();
  expect((await messages(studio, studioFarThread)).filter((x) => x.author.kind === 'person').map((x) => x.body)).toEqual([SHIP_IT_INSTRUCTION]);
});

test('6. a file attached to a /ship reply reaches the agent with the words and the instruction; no draft is left', async () => {
  const file = join(studio.root, 'flake.log');
  writeFileSync(file, 'import.test.ts: timed out after 5000 ms\n');
  await openThread(studio, fileThread);
  await openReply();
  await page.keyboard.type('/ship Here is the log.');
  await pane(page).locator('[data-reply-attach]').first().setInputFiles(file);
  await expect(pane(page).getByText('flake.log').first()).toBeVisible();
  await shot(page, '7-file');
  await sendButton(page).click();
  await expect.poll(async () => (await shipOf(studio, fileThread))?.instruction_id ?? null, { timeout: 15_000 }).not.toBeNull();
  const said = (await messages(studio, fileThread)).filter((x) => x.author.kind === 'person');
  expect(said.map((x) => x.body)).toEqual([`Here is the log.\n\n${SHIP_IT_INSTRUCTION}`]);
  expect(said[0]!.attachments?.map((a) => a.name)).toEqual(['flake.log']);
  expect((await shipOf(studio, fileThread))?.instruction_id).toBe(said[0]!.id);
  await expect.poll(async () => (await read<{ draft: unknown }>(studio, `/api/inbox/threads/${fileThread}/draft`)).draft, { timeout: 10_000 }).toBeNull();
});

test('7. shipping already, /ship alone sends nothing and stays in the box; stuck, the same Send ships it again', async () => {
  // A shipping thread sits in Quiet, folded: opened by its address.
  await page.goto(`${studio.url}#thread=${studioThread}`);
  await expect(foot(page)).toBeVisible();
  const before = (await messages(studio, studioThread)).filter((x) => x.author.kind === 'person').length;
  await openReply();
  await page.keyboard.type('/ship '); // the space ends the name, so the list closes
  await sendButton(page).click();
  await page.waitForTimeout(1500);
  await expect(box(page)).toHaveValue('/ship ');
  expect((await messages(studio, studioThread)).filter((x) => x.author.kind === 'person')).toHaveLength(before);
  // The agent says it is stuck (thread_pulls `ship`): the thread waits on the person.
  const agent = agents[0]! as unknown as { call: (name: string, args: Record<string, unknown>) => Promise<unknown> };
  const session = (await messages(studio, studioThread))[0]!.author.session;
  await agent.call('thread_pulls', { thread_id: studioThread, agent_session: session, ship: { kind: 'stuck', text: 'Needs the deploy key.' } });
  await expect.poll(async () => (await shipOf(studio, studioThread))?.stuck?.text ?? null, { timeout: 15_000 }).toBe('Needs the deploy key.');
  const first = (await shipOf(studio, studioThread))!.instruction_id;
  // The window has read it: the agent's stuck question shows in the thread.
  await expect(pane(page).getByText('Needs the deploy key.').first()).toBeVisible({ timeout: 15_000 });
  await expect(box(page)).toHaveValue('/ship ');
  await sendButton(page).click();
  await page.waitForTimeout(1500);
  await shot(page, '8-stuck-shipped-again');
  await expect.poll(async () => (await shipOf(studio, studioThread))?.instruction_id, { timeout: 15_000 }).not.toBe(first);
  expect((await shipOf(studio, studioThread))?.stuck ?? null).toBeNull();
  // The foot reads Shipping again, not the "Stuck: …" line.
  await expect(foot(page).locator('.ib-shipit[data-ship-it="on"]')).toContainText('Shipping', { timeout: 15_000 });
  await shot(page, '9-stuck-ship');
  // A reply to the open question also carries the line that it is still open: the instruction is in it.
  expect((await messages(studio, studioThread)).filter((x) => x.author.kind === 'person').at(-1)!.body).toContain(SHIP_IT_INSTRUCTION);
});

const SHIP_ROW = 'Approve: the agent ships it without you';

test("8. a coordinator's chat: /ship highlights the row, Enter takes it, the next Enter sends and ships; a plain thread ships on its Send key", async () => {
  const chat = await sessionThread(studio, 'ses-ship-coordinator', 'Release desk for harbor', 'harbor 0.29.3 is ready; fern-api waits on it.');
  await page.goto(`${studio.url}#thread=${chat}`);
  const chatPane = page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);
  await expect(chatPane).toBeVisible({ timeout: 30_000 });
  const made = await page.evaluate(async (thread) => {
    const { serverSession } = (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string };
    return (await fetch('/api/inbox/coordinators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: thread, serverSession }) })).status;
  }, chat);
  expect(made, "the chat is a coordinator's").toBeLessThan(300);
  await page.reload();
  await expect(chatPane.locator('[data-co-head]')).toBeVisible({ timeout: 30_000 });
  const field = chatPane.locator('.ib-rbox textarea').first();
  await field.click();
  await page.keyboard.type('/ship');
  const shipRow = page.getByRole('option').filter({ hasText: SHIP_ROW });
  await expect(shipRow).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('option').filter({ hasText: 'Fake ship skill of the person' })).toHaveCount(0);
  await shot(page, '7-list-enter');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('/ship ');
  expect(await said(studio, chat)).toHaveLength(0);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await shipOf(studio, chat))?.instruction_id ?? null, { timeout: 15_000 }).not.toBeNull();
  expect((await said(studio, chat)).map((x) => x.body)).toEqual([SHIP_IT_INSTRUCTION]);
  await expect(field).toHaveValue('');

  // A plain thread, where Enter adds a line: `/ship`, Enter, then the Send key. One reply, the instruction once.
  await openThread(studio, enterThread);
  await openReply();
  await page.keyboard.type('/ship');
  await expect(page.getByRole('option').filter({ hasText: SHIP_ROW })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await shipOf(studio, enterThread))?.instruction_id ?? null, { timeout: 15_000 }).not.toBeNull();
  expect((await said(studio, enterThread)).map((x) => x.body)).toEqual([SHIP_IT_INSTRUCTION]);
  await expect(foot(page).locator('.ib-shipit[data-ship-it="on"]')).toContainText('Shipping', { timeout: 15_000 });
  await shot(page, '8-shipping');
});

test('9. the box aimed at another agent than the one who wrote last: that agent gets it and ships it', async () => {
  // Two agents in one thread: the author asked, then a reviewer wrote last.
  const thread = await sessionThread(studio, 'ses-ship-author', 'Search ranking', 'Search ranks exact title matches first now.', 'Ranking author');
  await sessionThread(studio, 'ses-ship-reviewer', '', 'Reviewed: looks right to me.', 'Ranking reviewer', thread);
  const author = held.find((h) => h.session === 'ses-ship-author')!;
  await openThread(studio, thread);
  await expect(pane(page).getByText('Reviewed: looks right to me.')).toBeVisible({ timeout: 15_000 });
  await openReply();
  await pane(page).locator('[data-recipient]').first().click();
  const list = page.locator('[data-recipient-list]');
  await expect(list.locator(`[data-recipient-row="${author.session}"]`)).toBeVisible({ timeout: 20_000 });
  await list.locator(`[data-recipient-row="${author.session}"] .ib-rpick-name`).click();
  await expect(list).toHaveCount(0);
  await box(page).focus();
  await page.keyboard.type('/ship ');
  await sendButton(page).click();
  await expect.poll(async () => (await shipOf(studio, thread))?.agent.session ?? null, { timeout: 15_000 }).toBe(author.session);
  const sent = await said(studio, thread);
  // A reply to the author's own message: it goes to that session by its reply_to, not a `to`.
  expect(sent.map((x) => x.body)).toEqual([SHIP_IT_INSTRUCTION]);
  expect((await shipOf(studio, thread))?.instruction_id).toBe(sent[0]!.id);
  await expect.poll(() => author.commands.map((c) => c.id), { timeout: 15_000 }).toEqual([sent[0]!.id]);
  expect(held.find((h) => h.session === 'ses-ship-reviewer')!.commands).toEqual([]);
});

test('10. the agent that asked has ended: the Send asks where it goes; the one picked gets the instruction once', async () => {
  test.setTimeout(240_000);
  const pi = await SimAgent.connect({ binary, env: studio.env, name: 'Pi', host: 'pi', cwd: studio.root });
  agents.push(pi);
  const sent = await pi.send({ project_path: harbor(studio), subject: 'Export retries', body: 'The export retries twice now, then stops with a clear error. Ready to land.' }, { wakes: true });
  const thread = sent.thread_id as string;
  const asker = (await messages(studio, thread))[0]!.author.session!;
  // The asking session polls once and stops (it ended); another Pi session in harbor stays.
  const gone = hold(studio, asker, 'pi', 'Pi', Date.now() - 60 * 60_000);
  await page.waitForTimeout(1_500);
  await gone.stop();
  const taker = hold(studio, 'pi-ship-taker', 'pi', 'Pi 2');
  await openThread(studio, thread);
  await expect(pane(page).locator('[data-asker-ended="live"]')).toBeVisible({ timeout: 100_000 });
  await openReply();
  await page.keyboard.type('/ship Go ahead.');
  await sendButton(page).click();
  const list = page.locator('[data-recipient-list]');
  await expect(list).toBeVisible();
  expect(await said(studio, thread)).toHaveLength(0);
  await list.locator(`[data-recipient-row="${taker.session}"] .ib-rpick-name`).click();
  await expect(list).toHaveCount(0);
  await box(page).focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await shipOf(studio, thread))?.agent.session ?? null, { timeout: 15_000 }).toBe(taker.session);
  const replies = await said(studio, thread);
  expect(replies.map((x) => [x.body, x.to?.session ?? null])).toEqual([[`Go ahead.\n\n${SHIP_IT_INSTRUCTION}`, taker.session]]);
  await expect.poll(() => taker.commands.length, { timeout: 15_000 }).toBe(1);
  await page.waitForTimeout(2_000);
  expect(taker.commands.map((c) => c.id)).toEqual([replies[0]!.id]);
  expect(times(replies[0]!.body, SHIP_IT_INSTRUCTION)).toBe(1);
});

test('11. New message: /ship at the head of the words starts the new thread shipping', async () => {
  const to = hold(studio, 'ses-ship-new', 'claude-code', 'Docs writer');
  await page.goto(studio.url);
  await page.locator('[data-open-compose]:visible').first().click();
  const dialog = page.locator('dialog[data-compose]');
  const toButton = dialog.locator('.ib-cp-tobtn');
  await expect(toButton).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await toButton.click();
  await dialog.locator(`[data-compose-session="${to.session}"]`).click();
  await expect(toButton).toHaveAttribute('data-compose-to', to.session);
  await dialog.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('/ship');
  await expect(page.getByRole('option').filter({ hasText: SHIP_ROW })).toBeVisible();
  await expect(page.getByRole('option').filter({ hasText: 'Fake ship skill of the person' })).toHaveCount(0);
  await page.keyboard.type(' Land the quill-docs index.');
  await shot(page, '10-new-message');
  await dialog.locator('[data-compose-send]').click();
  await expect.poll(() => to.commands.length, { timeout: 20_000 }).toBe(1);
  const thread = to.commands[0]!.thread_id;
  await expect.poll(async () => (await shipOf(studio, thread))?.instruction_id ?? null, { timeout: 15_000 }).toBe(thread);
  expect((await messages(studio, thread))[0]!.body).toBe(`Land the quill-docs index.\n\n${SHIP_IT_INSTRUCTION}`);
});

test('5. a phone shows the state, not a button; dark theme', async ({ browser }: { browser: Browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'light', permissions: ['notifications'] });
  const p = await phone.newPage();
  await p.goto(`${studio.url}#thread=${studioThread}`);
  await expect(foot(p).locator('.ib-shippill[data-ship-it="on"]')).toContainText('Shipping', { timeout: 15_000 });
  await p.goto(`${studio.url}#thread=${plainThread}`);
  await expect(foot(p).getByRole('button', { name: 'Reply', exact: true })).toBeVisible();
  await expect(foot(p).locator('.ib-shippill')).toHaveCount(0);
  await p.goto(`${studio.url}#thread=${studioThread}`);
  await expect(foot(p).locator('.ib-shippill')).toBeVisible();
  await shot(p, '5-phone');
  await phone.close();

  const dark = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', permissions: ['notifications'] });
  await dark.addCookies([{ url: studio.url, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
  const d = await dark.newPage();
  await d.emulateMedia({ colorScheme: 'dark' });
  await d.goto(`${studio.url}#thread=${plainThread}`);
  await foot(d).getByRole('button', { name: 'Reply', exact: true }).click();
  await box(d).click();
  await d.keyboard.type('/');
  await expect(d.getByRole('option').filter({ hasText: 'Approve: the agent ships it without you' })).toBeVisible();
  await shot(d, '6-dark');
  await dark.close();
  // A fetch a navigation cut off: Chromium's and WebKit's words for it.
  expect(errors.filter((e) => !/net::ERR_|Failed to fetch|due to access control checks|Load failed/.test(e))).toEqual([]);
});
