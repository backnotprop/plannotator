/**
 * Plannotator Inbox agent simulation: agents that write to the Inbox through
 * its real stdio entry, `plannotator inbox mcp`, driven by the MCP SDK's own
 * stdio client, and read the person's answers back. Each SimAgent is one
 * shim process, so one agent session (its own `ses_` id).
 *
 * Used by the window's browser proofs (tests/e2e/inbox.spec.ts, and
 * tests/e2e/inbox-guides.spec.ts for guided reviews). Also runs by
 * hand against a compiled binary and a scratch data dir:
 *
 *   bun scripts/inbox-sim.ts --binary .local/plannotator --data-dir /tmp/inbox-demo
 *
 * which writes the demo threads into two scratch git projects under the data
 * dir's parent and prints their thread ids. `project_path` is always passed
 * explicitly: a host may run the shim from a folder that is not the project.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { INBOX_WAKES_META_KEY } from '../packages/shared/inbox/connection';
import { refuseRealHome } from '../tests/helpers/inbox-process';
import { refuseRealDataDir } from '../tests/helpers/real-data-dir';

export interface SimAgentOptions {
  /** The compiled `plannotator` binary. */
  binary: string;
  /** The environment the shim runs with: PLANNOTATOR_DATA_DIR at least. */
  env: Record<string, string>;
  /** How the person sees the agent ("Claude Code"). */
  name: string;
  /** The agent host (`claude-code`, `pi`, `opencode`, `codex`). */
  host: string;
  /** The shim's working folder; never taken as the project. */
  cwd?: string;
}

type Structured = Record<string, any>;

export class SimAgent {
  private constructor(
    private readonly client: Client,
    readonly name: string,
    readonly host: string,
  ) {}

  static async connect(options: SimAgentOptions): Promise<SimAgent> {
    // The shim falls back to the default data dir without one: never let it reach the person's Inbox.
    refuseRealDataDir(options.env.PLANNOTATOR_DATA_DIR, 'SimAgent.connect');
    refuseRealHome(options.env.HOME, 'SimAgent.connect');
    const client = new Client({ name: `inbox-sim-${options.host}`, version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: options.binary,
      args: ['inbox', 'mcp'],
      cwd: options.cwd ?? options.env.PLANNOTATOR_DATA_DIR,
      env: options.env,
      stderr: 'pipe',
    });
    await client.connect(transport);
    return new SimAgent(client, options.name, options.host);
  }

  private async call(name: string, args: Record<string, unknown>, meta?: Record<string, unknown>): Promise<Structured> {
    const result = (await this.client.callTool({ name, arguments: args, ...(meta ? { _meta: meta } : {}) })) as {
      isError?: boolean;
      content?: { type: string; text?: string }[];
      structuredContent?: Structured;
    };
    if (result.isError) throw new Error(`${name}: ${result.content?.map((c) => c.text).join(' ')}`);
    return result.structuredContent ?? {};
  }

  send(input: {
    project_path: string;
    body: string;
    subject?: string;
    thread?: string;
    reply_to?: string;
    idempotency_key?: string;
    /** Files to attach: absolute, or relative to project_path. */
    attachments?: string[];
    /** One file the person approves (added to attachments when missing). */
    approval?: string;
    /** Earlier questions of the thread this message supersedes: `<message id>` or `<message id>/<key>`. */
    supersedes?: string[];
    /** Its own action items (`:::action`) of the thread it saw done: `<message id>/<key>` or `<message id>`. */
    done?: string[];
    answered_in_reply?: { question: string; reply?: string; quote?: string }[];
    /** Pull requests the thread is responsible for: `owner/repo#123`, `group/project!45` or a URL. */
    pulls?: string[];
  }, options: { wakes?: boolean } = {}): Promise<Structured> {
    // `wakes`: send as a connection whose session the person's reply wakes
    // would (the mod, Pi, OpenCode 2), so the Inbox may call it ended later.
    return this.call('send_message', { ...input, agent_name: this.name, agent_host: this.host }, options.wakes ? { [INBOX_WAKES_META_KEY]: true } : undefined);
  }

  /** send_message's answer as the agent reads it: its text, and the structured result. */
  async sendRead(input: Parameters<SimAgent['send']>[0]): Promise<{ text: string; structured: Structured }> {
    const result = (await this.client.callTool({ name: 'send_message', arguments: { ...input, agent_name: this.name, agent_host: this.host } })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: Structured };
    const text = result.content?.map((c) => c.text ?? '').join('\n') ?? '';
    if (result.isError) throw new Error(`send_message: ${text}`);
    return { text, structured: result.structuredContent ?? {} };
  }

  /** add_rule: the rule a person's reply asked for ("Don't ask again"), by that reply's id. */
  addRule(rule: string, replyTo: string): Promise<Structured> {
    return this.call('add_rule', { rule, reply_to: replyTo });
  }

  /** resolve_message: the agent archives the thread; `movedTo`, the thread its questions were asked again in. */
  resolve(messageId: string, movedTo?: string): Promise<Structured> {
    return this.call('resolve_message', { message_id: messageId, ...(movedTo ? { moved_to: movedTo } : {}) });
  }

  /** resolve_message with `done`: the agent marks the thread done (true) or not done (false), not archived. */
  markDone(messageId: string, done: boolean): Promise<Structured> {
    return this.call('resolve_message', { message_id: messageId, done });
  }

  /** The Board's `card` tool (create, move, say, link, ship, drop, list); a refusal throws with the Inbox's words. */
  card(input: { op: string; project_path?: string; [field: string]: unknown }): Promise<Structured> {
    return this.call('card', { ...input, agent_name: this.name, agent_host: this.host });
  }

  /** The tools this session was listed at its start (`tools/list`). */
  async listTools(): Promise<{ name: string }[]> {
    return (await this.client.listTools()).tools;
  }

  /** get_guide_brief: the method, the guide's shape, the diff steps, the rules and a worked example call. */
  guideBrief(): Promise<Structured> {
    return this.call('get_guide_brief', {});
  }

  /** submit_guide: a guide plus its patch, or a snapshot; a refusal throws with the Inbox's words. */
  submitGuide(input: { project_path?: string; guide?: unknown; patch?: string; snapshot?: unknown; body?: string; subject?: string; thread?: string; reply_to?: string; idempotency_key?: string }): Promise<Structured> {
    return this.call('submit_guide', { ...input, agent_name: this.name, agent_host: this.host });
  }

  /** The thread as the agent reads it (this also tells the Inbox the agent has read the person's reply). */
  async readThread(threadId: string): Promise<Structured> {
    return (await this.call('read_thread', { thread_id: threadId })).thread as Structured;
  }

  /**
   * The person's reply as the full record read_thread gives: the newest of their
   * messages after `after` (a message id), or after this thread's last agent
   * message. Reads again until one lands, as an agent that is not woken reads later.
   */
  async nextReply(threadId: string, timeoutSeconds = 50, after?: string): Promise<Structured> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    for (;;) {
      const { thread } = await this.call('read_thread', { thread_id: threadId, format: 'full' });
      const messages = (thread as { messages: (Structured & { id: string; author: { kind: string } })[] }).messages;
      const from = after ? messages.findIndex((m) => m.id === after) : messages.findLastIndex((m) => m.author.kind === 'agent');
      const reply = messages.slice(from + 1).findLast((m) => m.author.kind === 'person');
      if (reply) return reply;
      if (Date.now() >= deadline) throw new Error(`No reply in ${threadId} after ${timeoutSeconds} seconds`);
      await new Promise((done) => setTimeout(done, 200));
    }
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

/** The demo messages: one per section the record draws first. */
export const DEMO_MESSAGES = {
  /** Stopped on you: two questions, one stops the agent, one holds up two pieces of work. */
  stopped: [
    'I checked the 409 row against the Stripe docs. Two things before I go on.',
    '',
    ':::question',
    'Which way should the worker go on a Stripe 409?',
    'Stopped: the retry worker cannot ship without this.',
    '',
    '- [ ] Retry with the same idempotency key',
    '- [ ] Fail the job and send it to the dead-letter queue',
    'Recommended: Retry with the same idempotency key',
    ':::',
    '',
    ':::question',
    'Ship the retry worker behind a flag?',
    'Holds up: the retry worker; the admin retry view.',
    '',
    '- [ ] Yes',
    '- [ ] No',
    'Recommended: Yes',
    ':::',
  ].join('\n'),
  /** Holding up work: three pieces of work wait on one answer. */
  holding: [
    'The install page can detect what is on the machine. One call before I build it.',
    '',
    ':::question',
    'Detect the installed agents, or ask the reader to pick?',
    'Holds up: the install page; the agent table; the screenshots.',
    '',
    '- [ ] Detect, and ask only when two are installed',
    '- [ ] Always ask',
    'Recommended: Detect, and ask only when two are installed',
    ':::',
  ].join('\n'),
  /** Waiting on you, in a thread the agent named. */
  named: [
    'Refunds can come from the webhook or from polling Stripe.',
    '',
    ':::question',
    'Refund events: trust the webhook or poll Stripe?',
    '',
    '- [ ] Trust the webhook',
    '- [ ] Poll Stripe every minute',
    ':::',
  ].join('\n'),
  /** News with no question: New since you looked. */
  news: 'Run finished. The install page builds and its links check out.',
};

/** A scratch git repository named `name` under `parent`, as an agent's project. */
export function scratchProject(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  return realpathSync(dir);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const binary = resolve(flag('--binary') ?? '.local/plannotator');
  const dataDir = resolve(flag('--data-dir') ?? '');
  if (!flag('--data-dir')) {
    process.stderr.write('Usage: bun scripts/inbox-sim.ts --binary <plannotator> --data-dir <scratch data dir>\n');
    process.exit(2);
  }
  // A scratch folder only (inside the OS temp dir or /tmp): the simulated agents
  // write threads into this Inbox and start it, and a data dir anywhere else may be a real Inbox.
  try {
    refuseRealDataDir(flag('--data-dir')!, 'inbox-sim');
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(2);
  }
  mkdirSync(dataDir, { recursive: true });
  const src = join(dirname(dataDir), 'src');
  const billing = scratchProject(src, 'billing-svc');
  const docs = scratchProject(src, 'docs-site');
  // The sandbox gives the Inbox these agents start an empty agent PATH: a window opened on it must not run the person's real `claude` for its Accounts read.
  const home = join(dataDir, 'home');
  mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: dataDir };
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const opencode = await SimAgent.connect({ binary, env, name: 'OpenCode', host: 'opencode' });
  const claude2 = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  try {
    const a = await claude.send({ project_path: billing, body: DEMO_MESSAGES.stopped });
    const b = await opencode.send({ project_path: docs, body: DEMO_MESSAGES.holding });
    const c = await claude2.send({ project_path: billing, body: DEMO_MESSAGES.named, thread: 'refund-webhooks' });
    process.stdout.write(`${JSON.stringify({ stopped: a.thread_id, holding: b.thread_id, named: c.thread_id, url: a.url }, null, 2)}\n`);
  } finally {
    await Promise.all([claude.close(), opencode.close(), claude2.close()]);
  }
}

// A run by hand under Bun; imported (the browser proof), it does nothing.
if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' && process.argv[1] && /inbox-sim\.ts$/.test(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  });
}
