/**
 * Two computers' Inboxes for the browser tests: compiled Inboxes on loopback, linked both ways through the real CLI
 * pairing, each with live sessions and a stand-in Claude Code that can be started.
 */
import { expect } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

export const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));

export interface Computer { name: string; root: string; dataDir: string; env: Record<string, string>; url: string; id: string; fake: FakeClaude }
export interface Session { session: string; host: string; project: string; label: string }

const running: { stop: () => Promise<void> }[] = [];
/** A live session on `computer`: the bridge's own long-poll, until `stop` or `stopComputers`. `deliver`: it takes that message; `got`: every message offered to it. */
export function poll(computer: Computer, one: Session, minutes: number): { stop: () => Promise<void>; deliver: (id: string) => Promise<number>; now: { busy: boolean }; got: Map<string, string> } {
  let stopped = false;
  const now = { busy: false };
  const got = new Map<string, string>();
  const startedAt = Date.now() - minutes * 60_000;
  const projectPath = scratchProject(join(computer.root, 'code'), one.project);
  const loop = (async () => {
    while (!stopped) {
      const { port, token } = JSON.parse(readFileSync(join(computer.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
      const response = await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ session: one.session, host: one.host, waitMs: 1_000, [INBOX_TAGS_POLL_FIELD]: true, project_path: projectPath, label: one.label, started_at: startedAt, ...now, ...(now.busy ? {} : { idle_since: startedAt }) }),
      }).catch(() => null);
      const answer = (await response?.json().catch(() => null)) as { commands?: { id: string; body?: string }[] } | null;
      for (const command of answer?.commands ?? []) got.set(command.id, command.body ?? '');
      if (!response) await new Promise((done) => setTimeout(done, 200));
    }
  })();
  const stop = () => ((stopped = true), loop);
  running.push({ stop });
  const deliver = async (id: string) => {
    const { port, token } = JSON.parse(readFileSync(join(computer.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
    const body = JSON.stringify({ session: one.session, host: one.host, type: 'delivered', id });
    return (await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_EVENT_PATH}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body })).status;
  };
  return { stop, deliver, now, got };
}

export const base = (c: Computer) => new URL(c.url).origin;
export const read = async <T = Record<string, any>>(c: Computer, path: string): Promise<T> => (await (await fetch(`${base(c)}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;
export async function press(c: Computer, path: string, body: Record<string, unknown>): Promise<void> {
  const { serverSession } = await read<{ serverSession: string }>(c, '/api/inbox/health');
  const res = await fetch(`${base(c)}${path}`, { method: 'POST', headers: { Origin: base(c), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.text()).toBe(200);
}
export const cli = (c: Computer, ...args: string[]): string => {
  const run = spawnSync(binary, ['inbox', ...args], { env: c.env, cwd: c.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

export async function computer(name: string, seed: { project: string; subject: string; body: string }, before?: (c: { root: string; dataDir: string }) => void): Promise<Computer> {
  const root = inboxScratch(`plannotator-to-linked-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>), theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' } }));
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  const c: Computer = {
    name, root, dataDir, url: '', id: '', fake,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`, SHELL: fake.shell, HOME: root, PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_MACHINE_NAME: name,
      CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex'), XDG_CONFIG_HOME: join(root, '.config'),
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
    },
  };
  before?.(c);
  c.url = cli(c, '--background');
  rememberInboxOf(dataDir);
  c.id = (await read<{ inbox_id: string }>(c, '/api/inbox/health')).inbox_id;
  await press(c, '/api/inbox/settings', { notifications: { dismissed: true } });
  const agent = await SimAgent.connect({ binary, env: c.env, name: 'Claude Code', host: 'claude-code' });
  await agent.send({ project_path: scratchProject(join(root, 'code'), seed.project), subject: seed.subject, body: seed.body });
  await agent.close();
  return c;
}

export const starting = (c: Computer, enabled: boolean) => press(c, '/api/inbox/launch/settings', { enabled });
/** `to`, as `from`'s Inbox reads it now. */
export const stateOf = async (from: Computer, to: Computer): Promise<string | undefined> =>
  (await read<{ machines: { id: string; state: string }[] }>(from, '/api/inbox/machines')).machines.find((m) => m.id === to.id)?.state;

export async function link(a: Computer, b: Computer): Promise<void> {
  cli(a, 'link', cli(b, 'link', '--offer'), '--address', base(b), '--back', base(a));
  for (const [from, to] of [[a, b], [b, a]] as const) await expect.poll(() => stateOf(from, to), { timeout: 30_000 }).toBe('online');
}

export async function stopComputers(): Promise<void> {
  await Promise.all(running.splice(0).map((one) => one.stop()));
  await removeInboxScratch();
}
