/**
 * "Hand off" from the reply's "to" list across two linked computers (docs/agent-guides/inbox-machines.md: one experience
 * across a person's devices), in a real browser against two compiled Inboxes on loopback, linked through the real CLI
 * pairing (as inbox-tag-across-computers.spec.ts). The window is Studio's.
 *
 *  1. Studio's thread, handed with nothing typed to Laptop's agent: it settles as a hand-off, and Laptop's Inbox wakes
 *     its agent with the hand-off wake.
 *  2. Laptop's thread, opened in Studio's window, handed with nothing typed to Studio's Pi: written on Laptop as a
 *     hand-off, and Studio's Inbox wakes Pi with the hand-off wake.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_HANDOFF_NO_NOTE_INSTRUCTION, inboxWakeText, type InboxReplyCommand } from '../../packages/shared/inbox/connection';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'thread-handoff-linked');
const CLOSED = 'http://127.0.0.1:9';
/** Laptop's Claude Code session, and Studio's Pi (each live on its own computer). */
const LAPTOP_AGENT = '7d1f3c2a-4b5e-4f60-8a71-92b3c4d5e6f7';
const STUDIO_PI = '3a9e5c1b-2d4f-4a60-9b71-0c2d3e4f5a6b';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];
const pollers: Poller[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-handoff-linked-${name.toLowerCase()}-`);
  const path = join(root, 'bin');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'tmp'), { recursive: true });
  return {
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${path}:/usr/bin:/bin`,
      HOME: root,
      TMPDIR: join(root, 'tmp'),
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

const cli = (m: Machine, env: Record<string, string>, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: { ...m.env, ...env }, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;
const marksOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; marks?: string[] }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.marks ?? [];
/** One agent action from Laptop's agent's own shell: its result, or its refusal's words. */
type Wire = { id: string; body: string; author: { kind: string; session?: string }; to?: { session: string; machine?: string }; handoff?: { settled_at?: string } | null };
const messagesOn = async (m: Machine, thread: string) => (await read<{ thread: { messages: Wire[] } }>(m, `/api/inbox/threads/${thread}`)).thread.messages;
const lastPerson = async (m: Machine, thread: string) => (await messagesOn(m, thread)).filter((x) => x.author.kind === 'person').at(-1);

async function start(m: Machine): Promise<void> {
  const run = cli(m, {}, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  // A start right after a stop may find the old listener going away.
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, {}, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, {}, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

/**
 * A live agent's connection on `m`: it polls its own Inbox's bridge (held 2 s at a time) with tags on, keeps every
 * command it is handed, and says each was delivered, as the mod does once the wake is in the session.
 */
class Poller {
  readonly commands: InboxReplyCommand[] = [];
  private stopped = true;
  private loop: Promise<void> = Promise.resolve();
  constructor(
    readonly m: Machine,
    readonly session: string,
    readonly host: string,
    readonly project: string,
  ) {
    pollers.push(this);
  }
  private async bridge(path: string, body: Record<string, unknown>): Promise<Response> {
    const { port, token } = registry(this.m);
    return fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  }
  start(): void {
    this.stopped = false;
    this.loop = (async () => {
      while (!this.stopped) {
        try {
          const answer = await this.bridge('/api/inbox/bridge/poll', { session: this.session, host: this.host, waitMs: 2_000, tags: true, project_path: this.project });
          const { commands = [] } = answer.ok ? ((await answer.json()) as { commands?: InboxReplyCommand[] }) : {};
          for (const command of commands) {
            if (this.commands.some((c) => c.id === command.id)) continue;
            this.commands.push(command);
            await this.bridge('/api/inbox/bridge/event', { session: this.session, host: this.host, type: 'delivered', id: command.id });
          }
          if (!answer.ok) await new Promise((done) => setTimeout(done, 300));
        } catch {
          await new Promise((done) => setTimeout(done, 300));
        }
      }
    })();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }
  /** The command it was handed for that thread's reply (`id`), once it is. */
  async handed(id: string): Promise<InboxReplyCommand> {
    await expect.poll(() => this.commands.some((c) => c.id === id), { timeout: 60_000 }).toBe(true);
    return this.commands.find((c) => c.id === id)!;
  }
}

const settled = () => page.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));

/** Open a thread and its reply box, empty. */
async function openReply(on: Page, threadId: string) {
  await on.goto(`${studio.url}#thread=${threadId}`);
  const pane = on.locator('section.ib-pane');
  await expect(pane.locator('h2.ib-subject')).toBeVisible({ timeout: 20_000 });
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  const reply = pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  for (let attempt = 0; attempt < 10 && !(await box.isVisible()); attempt += 1) await reply.click({ timeout: 1_000 }).catch(() => {});
  await expect(box).toBeVisible();
  await box.fill('');
  return box;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
  await expect.poll(() => marksOf(studio, laptop), { timeout: 30_000 }).toContain('tag-across');
  await expect.poll(() => marksOf(laptop, studio), { timeout: 30_000 }).toContain('tag-across');
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  // WebKit reports a read cut off by a navigation (openReply's goto reloads the window) as "… due to access control checks": not an error of the page.
  page.on('pageerror', (error) => {
    if (!/due to access control checks/.test(error.message)) errors.push(error.message);
  });
});

test.afterAll(async () => {
  try {
    for (const poller of pollers) await poller.stop().catch(() => {});
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});


const chip = () => page.locator('[data-recipient-chip]');
const list = () => page.locator('[data-recipient-list]');

/** The "to" list open until it offers Hand off on `session` (the far computer's agents arrive with its answer); pressed. */
async function handOffTo(session: string): Promise<void> {
  await expect(async () => {
    if ((await list().count()) === 0) await chip().click();
    await expect(page.locator(`[data-recipient-hand="${session}"]`)).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await list().locator(`[data-recipient-row="${session}"]`).hover();
  await page.locator(`[data-recipient-hand="${session}"]`).click();
  await expect(chip()).toHaveAttribute('data-handing', '');
}

test('1. Studio’s thread, nothing typed, handed to Laptop’s agent: a hand-off, and Laptop wakes it with the hand-off wake', async () => {
  test.setTimeout(240_000);
  const owner = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code', cwd: studio.root });
  agents.push(owner);
  const harbor = scratchProject(join(studio.root, 'code'), 'harbor');
  const first = await owner.send({ project_path: harbor, subject: 'Gateway 502s', body: 'The gateway times out at 30 s. Someone should take this for the week.' });
  const thread = first.thread_id as string;
  // A second agent writes, so the thread has a "to" list (a thread with one agent has none).
  const codex = await SimAgent.connect({ binary, env: studio.env, name: 'Codex', host: 'codex', cwd: studio.root });
  agents.push(codex);
  await codex.send({ project_path: harbor, reply_to: first.message_id as string, body: 'The timeout is in deploy/gateway.yaml.' });
  new Poller(studio, STUDIO_PI, 'pi', harbor).start();
  const far = new Poller(laptop, LAPTOP_AGENT, 'claude-code', scratchProject(join(laptop.root, 'code'), 'fern-api'));
  far.start();
  await openReply(page, thread);
  await handOffTo(LAPTOP_AGENT);
  await settled();
  await page.screenshot({ path: join(shots, '01-studio-thread-hand-off.png') });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await lastPerson(studio, thread))?.to?.session, { timeout: 20_000 }).toBe(LAPTOP_AGENT);
  const sent = (await lastPerson(studio, thread))!;
  await expect.poll(async () => !!(await lastPerson(studio, thread))?.handoff?.settled_at, { timeout: 30_000 }).toBe(true);
  const wake = await far.handed(sent.id);
  expect(inboxWakeText(wake).split('\n')[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
  expect(errors).toEqual([]);
});

test('2. Laptop’s thread in Studio’s window, nothing typed, handed to Studio’s Pi: a hand-off on Laptop, and Studio wakes Pi', async () => {
  test.setTimeout(240_000);
  const owner = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code', cwd: laptop.root });
  agents.push(owner);
  const web = scratchProject(join(laptop.root, 'code'), 'quill-docs');
  const first = await owner.send({ project_path: web, subject: 'Docs build', body: 'The docs build fails on the new gateway page. Who takes it?' });
  const thread = first.thread_id as string;
  const codex = await SimAgent.connect({ binary, env: laptop.env, name: 'Codex', host: 'codex', cwd: laptop.root });
  agents.push(codex);
  await codex.send({ project_path: web, reply_to: first.message_id as string, body: 'It is the new admonition syntax.' });
  const pi = pollers.find((p) => p.session === STUDIO_PI)!;
  await expect(async () => {
    await page.goto(`${studio.url}#thread=${thread}`);
    await expect(page.locator('section.ib-pane h2.ib-subject')).toContainText('Docs build', { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  const pane = page.locator('section.ib-pane');
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  for (let attempt = 0; attempt < 10 && !(await box.isVisible()); attempt += 1) await pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ }).click({ timeout: 1_000 }).catch(() => {});
  await expect(box).toBeVisible();
  await handOffTo(STUDIO_PI);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await lastPerson(laptop, thread))?.to?.session, { timeout: 30_000 }).toBe(STUDIO_PI);
  const sent = (await lastPerson(laptop, thread))!;
  await expect.poll(async () => !!(await lastPerson(laptop, thread))?.handoff?.settled_at, { timeout: 30_000 }).toBe(true);
  const wake = await pi.handed(sent.id);
  expect(inboxWakeText(wake).split('\n')[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
  await settled();
  await page.screenshot({ path: join(shots, '02-laptop-thread-handed.png') });
  expect(errors).toEqual([]);
});

/**
 * A hand-off with words, then Undo: the reply goes as an Ask with the agent it was handed to tagged. Across computers
 * that tag lost its computer, so the thread's computer never sent its wake and the person's words were lost.
 * Both ways: a Laptop thread handed to Studio's Pi, and a Studio thread handed to Laptop's Claude Code.
 */
async function undoWithWords(home: Machine, subject: string, to: Poller): Promise<void> {
  const owner = await SimAgent.connect({ binary, env: home.env, name: 'Claude Code', host: 'claude-code', cwd: home.root });
  agents.push(owner);
  const project = scratchProject(join(home.root, 'code'), `undo-${home.name.toLowerCase()}`);
  const first = await owner.send({ project_path: project, subject, body: 'The nightly export is late again. Who looks at it?' });
  const thread = first.thread_id as string;
  const codex = await SimAgent.connect({ binary, env: home.env, name: 'Codex', host: 'codex', cwd: home.root });
  agents.push(codex);
  await codex.send({ project_path: project, reply_to: first.message_id as string, body: 'It waits on the warehouse lock.' });
  await expect(async () => {
    await page.goto(`${studio.url}#thread=${thread}`);
    await expect(page.locator('section.ib-pane h2.ib-subject')).toContainText(subject, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  const box = await openReply(page, thread);
  await handOffTo(to.session);
  await box.pressSequentially('Check the lock timeout first.');
  await page.keyboard.press('ControlOrMeta+Enter');
  const undo = page.locator('[data-thread-move="handoff"] [data-handoff-undo]');
  await expect(undo).toBeVisible({ timeout: 10_000 });
  await undo.click();
  await expect.poll(async () => !!(await lastPerson(home, thread))?.handoff, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => !!((await lastPerson(home, thread)) as { handoff?: { undone_at?: string } }).handoff?.undone_at, { timeout: 15_000 }).toBe(true);
  const sent = (await lastPerson(home, thread))!;
  const wake = await to.handed(sent.id);
  expect(inboxWakeText(wake)).toContain('Check the lock timeout first.');
  expect(errors).toEqual([]);
}

test('3. Undo of a hand-off with words, both ways: the Ask reaches the agent on the other computer', async () => {
  test.setTimeout(300_000);
  const pi = pollers.find((p) => p.session === STUDIO_PI)!;
  const far = pollers.find((p) => p.session === LAPTOP_AGENT)!;
  await undoWithWords(laptop, 'Nightly export', pi);
  await undoWithWords(studio, 'Warehouse lock', far);
});
