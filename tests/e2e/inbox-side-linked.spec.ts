/**
 * Side chat on a thread that lives on another of the person's linked computers (mark `side-chat`; "Side chat on a
 * linked computer's thread" in docs/agent-guides/inbox-machines.md), proved in a real browser against two compiled
 * Inboxes on loopback, linked both ways through the real CLI pairing. Studio is the window's computer; Laptop holds a
 * harbor thread whose Claude Code session is a scripted Ask agent on Laptop (tests/helpers/inbox-ask-agent.ts: a real
 * connection and the real pull client, never a real agent CLI).
 *
 *  1. In Studio's window, `/side <words>` in Laptop's thread opens the side chat with the words, the answer streams in,
 *     nothing goes to the thread, and the question reached Laptop's session once and is kept on Laptop.
 *  2. Laptop's own window shows the same chat on that thread.
 *  3. Laptop asleep: `/side` in Studio's window says Laptop cannot be reached, and keeps the words.
 *
 * Whole-window shots at 1440×900 in PLANNOTATOR_SIDE_LINKED_SHOTS or <PLANNOTATOR_E2E_PROOF_DIR or .local/proof>/side-linked/.
 * Made-up projects and people only. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { scratchProject } from '../../scripts/inbox-sim';
import { startScriptedAskAgent, type ScriptedAskAgent } from '../helpers/inbox-ask-agent';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_SIDE_LINKED_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'side-linked'));
const CLOSED = 'http://127.0.0.1:9';
const QUESTION = 'Why build the harbor index on Laptop and not in CI?';
const ANSWER = 'The index needs the 40 GB harbor snapshot, which only Laptop keeps. CI would download it on every run.';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
let agent: ScriptedAskAgent | null = null;
let client: Client | null = null;
let thread = '';
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-side-linked-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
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
      NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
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
const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;
const stateOf = async (m: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(m, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.state;
/** Laptop's chat of the thread, as Laptop's own Inbox keeps it (never the page). */
const keptOnLaptop = async () => (await read<{ conversation: { turns: { question: string; answer?: string }[] } | null }>(laptop, `/api/inbox/threads/${thread}/ask`)).conversation?.turns ?? [];

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
async function shot(name: string, on: Page = page): Promise<void> {
  await on.mouse.move(1, 1);
  await on.emulateMedia({ reducedMotion: 'reduce' });
  await on.waitForTimeout(300);
  await settled(on);
  await on.screenshot({ path: join(shots, `${name}.png`) });
  await on.emulateMedia({ reducedMotion: 'no-preference' });
}

/** Open the thread in `on`'s window (null: the one already open there) and send `words` from its reply box. */
async function sendReply(on: Page, url: string | null, words: string): Promise<void> {
  if (url) await on.goto(`${url}#thread=${thread}`);
  const reply = on.locator('section.ib-pane [data-reply-button]');
  const box = on.locator('section.ib-pane textarea.ib-rtext');
  await expect(reply.or(box).first()).toBeVisible({ timeout: 20_000 });
  if (await reply.isVisible()) await reply.click();
  await box.fill(words);
  await on.locator('section.ib-pane [data-reply-send]').click();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  const project = scratchProject(join(laptop.root, 'src'), 'harbor');
  client = new Client({ name: 'inbox-side-linked', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base(laptop)}/mcp`)));
  const sent = await client.callTool({ name: 'send_message', arguments: { project_path: project, agent_session: 'ses-harbor', agent_host: 'claude-code', agent_name: 'Claude Code', subject: 'Harbor search index', body: 'The harbor search index now builds on Laptop each night. Charlie Dunn checked the ranking.' } });
  thread = (sent.structuredContent as { thread_id: string }).thread_id;
  agent = startScriptedAskAgent({ port: registry(laptop).port, token: registry(laptop).token, session: 'ses-harbor', project, reply: () => ANSWER });
  await expect.poll(async () => (await read<{ can_ask?: boolean }>(laptop, `/api/inbox/threads/${thread}/ask`)).can_ask, { timeout: 20_000 }).toBe(true);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    agent?.stop();
    await client?.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("1. /side in Laptop's thread, from Studio's window: the side chat answers, kept on Laptop, nothing in the thread", async () => {
  await sendReply(page, studio.url, `/side ${QUESTION}`);
  const chat = page.locator('[data-chat-window]');
  await expect(chat).toContainText(QUESTION, { timeout: 20_000 });
  await expect(chat).toContainText('only Laptop keeps', { timeout: 20_000 });
  await expect.poll(async () => (await keptOnLaptop()).map((t) => [t.question, t.answer ?? null]), { timeout: 15_000 }).toEqual([[QUESTION, ANSWER]]);
  expect(agent!.asked.filter((text) => text.includes(QUESTION))).toHaveLength(1);
  // Nothing went to the thread on Laptop.
  expect((await read<{ thread: { messages: unknown[] } }>(laptop, `/api/inbox/threads/${thread}`)).thread.messages).toHaveLength(1);
  await shot('01-side-on-laptops-thread');
  expect(errors).toEqual([]);
});

test("1b. Side in the selection bar of Laptop's thread, from Studio's window, asks Laptop's agent", async () => {
  const again = await context.newPage();
  again.on('pageerror', (error) => errors.push(error.message));
  await again.goto(`${studio.url}#thread=${thread}`);
  const words = again.locator('section.ib-pane .ib-body p').first();
  const side = again.locator('.annotation-toolbar [data-annotation-side]');
  await expect(async () => {
    await words.click({ clickCount: 3 });
    await expect(side).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await side.click();
  await expect(again.locator('[data-chat-window] textarea')).toBeVisible({ timeout: 10_000 });
  await again.close();
  expect(errors).toEqual([]);
});

test("2. Laptop's own window shows the same chat", async () => {
  const there = await context.newPage();
  there.on('pageerror', (error) => errors.push(error.message));
  await there.goto(`${laptop.url}#thread=${thread}`);
  await expect(there.locator('section.ib-pane')).toBeVisible({ timeout: 20_000 });
  // The minimized chat's circle on the thread with a chat; it opens on the same question and answer.
  await there.locator('[data-side-corner] button').first().click();
  await expect(there.locator('[data-chat-window]')).toContainText('only Laptop keeps', { timeout: 20_000 });
  await shot('02-same-chat-on-laptop', there);
  await there.close();
});

test('3. Laptop asleep: /side says it cannot be reached and keeps the words', async () => {
  agent?.stop();
  agent = null;
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
  // The thread stays open in Studio's window from step 1, as it would on the person's screen when Laptop sleeps.
  await sendReply(page, null, '/side Is the snapshot still on Laptop?');
  await expect(page.locator('section.ib-pane .ib-error[role="alert"]')).toContainText('cannot be reached now', { timeout: 20_000 });
  await expect(page.locator('section.ib-pane textarea.ib-rtext')).toHaveValue('/side Is the snapshot still on Laptop?');
  await shot('03-laptop-asleep');
});
