/**
 * "Delivered, but it hasn't answered" (docs/agent-guides/inbox-notifications-and-agents.md, "Delivered, but not
 * answering"), proved in a real browser with two compiled Inboxes on loopback, linked through the real CLI pairing.
 * The owner's report (2026-12-11): a reply read "Delivered to Claude Code" while the session, on the other computer,
 * sat idle after a safety classifier stopped its turn, and never answered.
 *
 * The session and its thread live on MacBook; the person works in Studio's window. The session's connection is the
 * bridge's real doors driven as the mod drives them: polls saying idle or busy, `delivered` once the reply is in, and
 * `turn_end` after the classifier's stop. MacBook decides it; Studio's list row and the thread show it, and an agent's
 * read_thread from Studio carries it.
 *
 * PNGs (light and dark) land in .local/proof/session-stuck/, or in PLANNOTATOR_SESSION_STUCK_SHOTS.
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_TURN_END_FIELD, parseInboxBridgeCommands, type InboxReplyCommand } from '../../packages/shared/inbox/connection';
import { INBOX_STUCK_TURN_END_MS } from '../../packages/core/inbox-session-stuck';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_SESSION_STUCK_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'session-stuck'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let macbook: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];
const connections: Connection[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-session-stuck-${name.toLowerCase()}-`);
  const path = join(root, 'bin');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  return {
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${path}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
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
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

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

/** One Claude Code session's connection on `m`, as the mod runs it: every poll says what `say()` returns now. */
class Connection {
  readonly commands: InboxReplyCommand[] = [];
  private stopped = false;
  private readonly loop: Promise<void>;
  constructor(
    private readonly m: Machine,
    readonly session: string,
    readonly project: string,
    public say: () => Record<string, unknown>,
  ) {
    this.loop = this.run();
  }

  bridge(path: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${base(this.m)}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${registry(this.m).token}` },
      body: JSON.stringify({ session: this.session, host: 'claude-code', ...body }),
    });
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const response = await this.bridge(INBOX_BRIDGE_POLL_PATH, { waitMs: 1_000, project_path: this.project, started_at: Date.now() - 30 * 60_000, ...this.say() }).catch(() => null);
      if (response) {
        for (const command of parseInboxBridgeCommands(await response.text())) if (!this.commands.some((c) => c.id === command.id)) this.commands.push(command);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /** A turn starts or ends: said at once with a `state` event, as the mod's tick does. */
  async state(body: Record<string, unknown>): Promise<void> {
    this.say = () => body;
    expect((await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'state', ...body })).status).toBe(200);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }
}

async function shot(name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  macbook = machine('MacBook');
  await start(studio);
  await start(macbook);
  link(studio, macbook);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    await Promise.all(connections.map((c) => c.stop()));
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("a safety check stops the turn that took the reply, on the other computer: the list and the thread say so, and read_thread carries it", async () => {
  test.setTimeout(180_000);
  // MacBook's session asks; its connection polls there, idle.
  const agent = await SimAgent.connect({ binary, env: macbook.env, name: 'Claude Code', host: 'claude-code', cwd: macbook.root });
  agents.push(agent);
  const project = scratchProject(join(macbook.root, 'code'), 'ultracache');
  const sent = await agent.send({ project_path: project, subject: 'Ultracache owner', body: 'The island config reads are batched now. Should I also cache the misses, or keep them uncached for now?' }, { wakes: true });
  const threadId = sent.thread_id as string;
  const thread = await read<{ thread: { messages: { author: { session: string } }[] } }>(macbook, `/api/inbox/threads/${threadId}`);
  const session = thread.thread.messages[0]!.author.session;
  const idleFrom = Date.now() - 60_000;
  const connection = new Connection(macbook, session, project, () => ({ busy: false, idle_since: idleFrom }));
  connections.push(connection);

  // The person replies in Studio's window, to the thread on MacBook.
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(threadId), { timeout: 15_000 }).toBe(true);
  await page.goto(`${studio.url}#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.getByRole('heading', { name: 'Ultracache owner' })).toBeVisible();
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await pane.getByRole('textbox', { name: /^Reply to / }).fill('Cache the misses too, with a short TTL. Then tell me how it looks.');
  await page.keyboard.press('ControlOrMeta+Enter');

  // MacBook's connection takes it as a turn; the turn starts, and a safety classifier stops it.
  await expect.poll(() => connection.commands.length, { timeout: 30_000 }).toBe(1);
  expect((await connection.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'delivered', id: connection.commands[0]!.id })).status).toBe(200);
  await connection.state({ busy: true, idle_since: idleFrom });
  await page.waitForTimeout(3_000);
  const stoppedAt = Date.now();
  await connection.state({ busy: false, idle_since: stoppedAt, [INBOX_TURN_END_FIELD]: { reason: 'refusal', at: stoppedAt } });
  const line = pane.locator('[data-delivery="delivered"]');
  await expect(line).toContainText(/^Delivered to Claude Code/);

  // After the turn-end wait, Studio's row and thread say why, with no reload.
  await page.waitForTimeout(INBOX_STUCK_TURN_END_MS);
  const row = page.locator(`.ib-lbody [data-thread-id="${threadId}"]`).first();
  const stuck = pane.locator('.ib-stuck');
  // The picture first, so the same run against an older build shows what that build drew.
  await expect.poll(async () => (await stuck.count()) > 0, { timeout: 30_000 }).toBe(true).catch(() => {});
  await shot('thread-stuck');
  await expect(stuck).toHaveAttribute('data-stuck', 'refused');
  await expect(stuck).toContainText("Delivered, but Claude Code hasn't answered: a safety check stopped its last turn.");
  await expect(stuck).toContainText('Open its terminal and tell it to go on');
  await expect(row.locator('[data-row-stuck="refused"]')).toHaveText('Not answering');

  // An agent on Studio (a coordinator's script) reads it from the thread's computer.
  const call = spawnSync(binary, ['inbox', 'call', 'read_thread', JSON.stringify({ thread_id: threadId })], { env: studio.env, cwd: studio.root, encoding: 'utf8', timeout: 60_000 });
  expect(call.status, call.stderr).toBe(0);
  expect((JSON.parse(call.stdout) as { stuck?: { kind: string; text: string } }).stuck).toMatchObject({ kind: 'refused', text: expect.stringContaining('a safety check stopped its last turn') });

  // The person types in its terminal; the session goes on: the line and the mark go.
  await connection.state({ busy: true, idle_since: stoppedAt });
  await expect(stuck).toHaveCount(0, { timeout: 20_000 });
  await expect(row.locator('[data-row-stuck]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
