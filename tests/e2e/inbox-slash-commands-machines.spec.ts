/**
 * "Run /commands from the Inbox" (Settings → Capabilities) across two linked Inboxes, against the compiled binary: the
 * switch flipped on one computer holds on both, and a `/name` runs in a session on the other computer whether the
 * thread lives there or here. The agents' connections are played by hand (`TagConnection`).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TagConnection } from '../helpers/inbox-tag-world';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
  session: string;
  serverSession: string;
  agent: TagConnection;
  asked: { message_id: string; thread_id: string };
}

let laptop: Machine;
let studio: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const both = () => [[laptop, studio], [studio, laptop]] as const;

const cli = (m: Pick<Machine, 'env' | 'root'>, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${m.url}${path}`)).json()) as T;

async function machine(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-slash-machines-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  const bin = join(root, 'bin');
  const project = join(root, 'projects', 'harbor');
  for (const dir of [dataDir, bin, project, join(root, 'home')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: E2E_GROUP_TIP_SEEN }));
  markTourDecided(dataDir);
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(root, 'home'),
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
  };
  const url = cli({ env, root }, '--background').replace(/\/$/, '');
  rememberInboxOf(dataDir);
  const { token, serverSession } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string; serverSession: string };
  const session = `cc-${name.toLowerCase()}-3c1d`;
  const agent = new TagConnection(url, token, session, 'claude-code', project, { busy: false, tags: true, sendNow: true, startedAt: Date.now() - 3_600_000, label: `${name} agent` });
  const sent = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'claude-code', agent_name: 'Claude Code', agent_session: session, subject: `Release plan on ${name}`, body: 'The release plan is ready. What next?' }, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
  });
  const text = await sent.text();
  const asked = (JSON.parse(text.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? text) as { result: { structuredContent: Machine['asked'] } }).result.structuredContent;
  const id = (await (await fetch(`${url}/api/inbox/health`)).json() as { inbox_id: string }).inbox_id;
  return { name, root, dataDir, env, id, url, session, serverSession, agent, asked };
}

/** The person's reply from `here`'s window, to a thread on `owner`. */
const reply = async (here: Machine, owner: Machine, words: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const route = owner === here ? '/api/inbox' : `/api/inbox/m/${owner.id}`;
  const sent = await fetch(`${here.url}${route}/messages/${owner.asked.message_id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: here.url },
    body: JSON.stringify({ serverSession: here.serverSession, seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: `${here.name}-${words}`, words, questions: [], ...extra }),
  });
  expect(sent.status, await sent.clone().text()).toBe(200);
  return ((await sent.json()) as { reply: { id: string } }).reply.id;
};
const handed = async (m: Machine, id: string) => {
  await expect.poll(() => m.agent.commands.some((c) => c.id === id), { timeout: 20_000 }).toBe(true);
  return m.agent.commands.find((c) => c.id === id)!;
};
const open = async (here: Machine, owner: Machine) => {
  await page.goto('about:blank');
  await page.goto(`${here.url}#thread=${owner.asked.thread_id}`);
};
const switchOn = async (m: Machine) => (await read<{ slash_commands: { on: boolean } }>(m, '/api/inbox/settings')).slash_commands.on;
const flip = async (m: Machine) => {
  await page.goto(`${m.url}#settings/capabilities`);
  await page.getByRole('switch', { name: 'Run /commands from the Inbox' }).click();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  laptop = await machine('Laptop');
  studio = await machine('Studio');
  cli(laptop, 'link', cli(studio, 'link', '--offer'), '--address', studio.url, '--back', laptop.url);
  for (const [here, there] of both()) {
    await expect
      .poll(async () => (await read<{ machines: { id: string; state: string; marks?: string[] }[] }>(here, '/api/inbox/machines')).machines.some((m) => m.id === there.id && m.state === 'online' && m.marks?.includes('slash-commands')), { timeout: 30_000 })
      .toBe(true);
    await expect
      .poll(async () => (await read<{ sessions: { session: string }[] }>(here, `/api/inbox/threads/${here.asked.thread_id}/taggable`)).sessions.some((s) => s.session === there.session), { timeout: 30_000 })
      .toBe(true);
  }
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    await Promise.all([laptop, studio].map((m) => m?.agent.stop()));
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('off on both: a command is words on the other computer too', async () => {
  for (const [here, there] of both()) {
    expect(await switchOn(here)).toBe(false);
    const words = `/greet off ${here.name}`;
    const command = await handed(there, await reply(here, there, words));
    expect(command.slash).toBeUndefined();
    expect(command.body).toContain(words);
    await there.agent.deliver(command.id);
  }
});

test('turned on on one computer, it is on on both, and a command runs in a thread that lives on the other', async () => {
  await flip(laptop);
  for (const m of [laptop, studio]) await expect.poll(() => switchOn(m), { timeout: 20_000 }).toBe(true);
  for (const [here, there] of both()) {
    const id = await reply(here, there, '/greet one two');
    expect((await handed(there, id)).slash).toMatchObject({ name: 'greet', args: 'one two' });
    await there.agent.deliver(id);
    await there.agent.deliver(id, { name: 'greet', ran: true });
    await open(here, there);
    await expect(page.locator('section.ib-pane .ib-delivered')).toHaveText(/ · Started \/greet$/, { timeout: 20_000 });
  }
});

test('a thread here that tags an agent there: it runs there, and one on an older Plannotator is said not to have run', async () => {
  for (const [here, there] of both()) {
    const tags = { tags: [{ session: there.session, host: 'claude-code', machine: there.id }] };
    const line = page.locator(`section.ib-pane [data-tag-line="${there.session}"]`);
    const ran = await reply(here, here, '/greet tagged', tags);
    expect((await handed(there, ran)).slash).toMatchObject({ name: 'greet', args: 'tagged' });
    await there.agent.deliver(ran);
    await there.agent.deliver(ran, { name: 'greet', ran: true });
    await open(here, here);
    await expect(line).toHaveText(/ · Started \/greet$/, { timeout: 20_000 });
    const old = await reply(here, here, '/greet old', tags);
    await handed(there, old);
    await there.agent.deliver(old, undefined, true);
    await expect(line).toHaveText(/ · \/greet did not run$/, { timeout: 20_000 });
  }
});

test('turned off on the other computer, it is off on both at once', async () => {
  await flip(studio);
  for (const m of [laptop, studio]) await expect.poll(() => switchOn(m), { timeout: 20_000 }).toBe(false);
  for (const [here, there] of both()) expect((await handed(there, await reply(here, there, '/greet again'))).slash).toBeUndefined();
  expect(errors).toEqual([]);
});
