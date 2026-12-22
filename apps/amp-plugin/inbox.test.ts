/**
 * The Amp plugin's Inbox link (AmpInbox in plannotator.ts) against a fake Amp plugin host: first against a scripted
 * connection, then against the real `plannotator inbox connection` and a sandboxed Inbox. Real Amp never runs here.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PluginAPI } from "@ampcode/plugin";
import type { InboxThread } from "../../packages/core/inbox-types";
import { startInboxServer, type InboxServer } from "../../packages/server/inbox";
import { runInboxConnectionCommand } from "../hook/server/inbox-connection-command";
import { AmpInbox, INBOX_THREADS_KEPT, spawnInboxConnection, type InboxLinkProcess } from "./plannotator";
import { removeStubbedHtml, stubHookDistHtml } from "../../tests/helpers/hook-dist-stub";

const saved = { data: process.env.PLANNOTATOR_DATA_DIR, tool: process.env.PLANNOTATOR_INBOX_TOOL };
const roots: string[] = [];
const servers: InboxServer[] = [];
const inboxes: AmpInbox[] = [];

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-amp-inbox-")));
  roots.push(root);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  delete process.env.PLANNOTATOR_INBOX_TOOL;
});

afterEach(async () => {
  for (const inbox of inboxes.splice(0)) inbox.dispose();
  for (const server of servers.splice(0)) server.stop();
  await Bun.sleep(50);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (saved.data === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = saved.data;
  if (saved.tool === undefined) delete process.env.PLANNOTATOR_INBOX_TOOL;
  else process.env.PLANNOTATOR_INBOX_TOOL = saved.tool;
});

/** Lines one way, as a pipe carries them. */
class Lines {
  private readonly queue: string[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(line: string): void {
    for (const part of line.split("\n").filter(Boolean)) this.queue.push(part);
    this.wake?.();
  }
  close(): void {
    this.closed = true;
    this.wake?.();
  }
  async *read(): AsyncIterable<string> {
    while (true) {
      if (this.queue.length > 0) {
        yield this.queue.shift()!;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((done) => (this.wake = done));
      this.wake = null;
    }
  }
}

type Tool = { name: string; execute: (input: Record<string, unknown>, ctx: { thread?: { id: string } }) => Promise<unknown> };

/** A fake Amp plugin host: what the plugin's Inbox link calls, and what the test does as Amp and its threads. */
function fakeAmp(options: { refuse?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const tools: Tool[] = [];
  const appended: { thread: string; text: string }[] = [];
  const amp = {
    logger: { log: () => undefined },
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, handler);
      return { unsubscribe: () => handlers.delete(name) };
    },
    registerTool: (tool: Tool) => {
      tools.push(tool);
      return { unsubscribe: () => void tools.splice(tools.indexOf(tool), 1) };
    },
    threads: {
      get: (id: string) => ({
        id,
        appendUserMessage: async (message: { content: string }) => {
          if (options.refuse) throw new Error("thread not found");
          appended.push({ thread: id, text: message.content });
        },
      }),
    },
  };
  return {
    amp: amp as unknown as PluginAPI,
    tools,
    appended,
    start: (thread: string, cwd?: string) => handlers.get("agent.start")!({ thread: { id: thread }, message: "go", id: "m1" }, { system: { workspaceRoot: cwd ? `file://${cwd}` : null } }),
    end: (thread: string, status: "done" | "error" | "cancelled", answer = "") =>
      handlers.get("agent.end")!({ thread: { id: thread }, message: "go", id: "m1", status, messages: answer ? [{ role: "user", id: "u", content: [{ type: "text", text: "go" }] }, { role: "assistant", id: "a", content: [{ type: "text", text: answer }] }] : [] }, {}),
    call: (thread: string | undefined, input: Record<string, unknown>) => tools[0]!.execute(input, thread ? { thread: { id: thread } } : {}),
  };
}

/** A scripted connection process: the test reads what the plugin sent and answers as `plannotator inbox connection`. */
function scripted() {
  const links: { sent: Record<string, unknown>[]; out: Lines; closed: boolean; end: (code: number) => void }[] = [];
  const open = async (): Promise<InboxLinkProcess> => {
    const out = new Lines();
    let end: (code: number) => void = () => undefined;
    const exited = new Promise<number | null>((done) => (end = done));
    const link = { sent: [] as Record<string, unknown>[], out, closed: false, end: (code: number) => {
      out.close();
      end(code);
    } };
    links.push(link);
    return {
      write: (line) => {
        if (link.closed) return false;
        for (const part of line.split("\n").filter(Boolean)) link.sent.push(JSON.parse(part));
        return true;
      },
      lines: out.read(),
      close: () => {
        link.closed = true;
        link.end(0);
      },
      exited,
    };
  };
  const emit = (event: Record<string, unknown>, at = links.length - 1) => links[at]!.out.push(JSON.stringify(event));
  const ready = (on = true) => emit({ type: "ready", tool: { name: "plannotator_inbox", description: "The Inbox.", parameters: { type: "object" } }, on });
  return { links, open, emit, ready };
}

/** A folder in this test's scratch root (a thread's workspace must exist to count). */
function folder(name: string): string {
  const dir = join(roots[roots.length - 1]!, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function until(check: () => boolean, ms = 8_000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

function run(host: ReturnType<typeof fakeAmp>, open: () => Promise<InboxLinkProcess | null>, retryMs = 50): AmpInbox {
  const inbox = new AmpInbox(host.amp, { open, retryMs, cwd: () => "/work/ledger" });
  inboxes.push(inbox);
  inbox.start();
  return inbox;
}

test("each thread signs its own tool calls, and a reply goes into the thread it names alone, once", async () => {
  const host = fakeAmp();
  const conn = scripted();
  run(host, conn.open);
  await until(() => conn.links.length === 1);
  conn.ready();
  await until(() => host.tools.length === 1);
  expect(host.tools[0]!.name).toBe("plannotator_inbox");

  const [dirA, dirB] = [folder("a"), folder("b")];
  host.start("T-a", dirA);
  host.start("T-b", dirB);
  const answered = host.call("T-b", { action: "send_message", body: "Ship it?" });
  await until(() => conn.links[0]!.sent.some((m) => m.type === "call"));
  const call = conn.links[0]!.sent.find((m) => m.type === "call")!;
  expect(call).toMatchObject({ session: "T-b", cwd: dirB, wakes: true, input: { action: "send_message", body: "Ship it?" } });
  conn.emit({ type: "result", id: call.id, text: "sent", is_error: false });
  expect(await answered).toBe("sent");
  expect(conn.links[0]!.sent.filter((m) => m.type === "open").map((m) => m.session)).toEqual(["T-a", "T-b", "T-b"]);

  host.end("T-b", "done", "Asked.");
  const sent = conn.links[0]!.sent;
  expect(sent.slice(-2)).toEqual([{ type: "words", session: "T-b", text: "Asked." }, { type: "state", session: "T-b", busy: false }]);
  conn.emit({ type: "deliver", session: "T-b", id: "r1", text: "Plannotator Inbox: yes" });
  conn.emit({ type: "deliver", session: "T-b", id: "r1", text: "Plannotator Inbox: yes" });
  await until(() => sent.filter((m) => m.type === "delivered").length === 2);
  expect(host.appended).toEqual([{ thread: "T-b", text: "Plannotator Inbox: yes" }]);
});

test("a reply is never put into a thread this Amp did not see, and a thread Amp refuses is answered failed, not delivered", async () => {
  const host = fakeAmp({ refuse: true });
  const conn = scripted();
  run(host, conn.open);
  await until(() => conn.links.length === 1);
  conn.ready();
  await until(() => host.tools.length === 1);
  conn.emit({ type: "deliver", session: "T-elsewhere", id: "r1", text: "x" });
  host.start("T-a");
  host.end("T-a", "cancelled", "half");
  conn.emit({ type: "deliver", session: "T-a", id: "r2", text: "y" });
  const sent = conn.links[0]!.sent;
  await until(() => sent.filter((m) => m.type === "failed").length === 2);
  expect(sent.filter((m) => m.type === "failed").map((m) => [m.session, m.id])).toEqual([["T-elsewhere", "r1"], ["T-a", "r2"]]);
  expect(sent.some((m) => m.type === "delivered" || m.type === "words")).toBe(false);
  expect(host.appended).toEqual([]);
});

test("the switch: off takes the tool away and opens nothing; on brings it back and opens the threads already seen", async () => {
  const host = fakeAmp();
  const conn = scripted();
  run(host, conn.open);
  await until(() => conn.links.length === 1);
  conn.ready(false);
  await Bun.sleep(50);
  expect(host.tools).toEqual([]);
  const dir = folder("a");
  host.start("T-a", dir);
  expect(conn.links[0]!.sent).toEqual([]);
  conn.emit({ type: "switch", on: true });
  await until(() => host.tools.length === 1);
  // T-a is mid-turn: opened as busy, so a waiting reply is not put into the running turn.
  expect(conn.links[0]!.sent).toEqual([{ type: "open", session: "T-a", cwd: dir }, { type: "state", session: "T-a", busy: true }]);
  conn.emit({ type: "switch", on: false });
  await until(() => host.tools.length === 0);
});

test("the connection ending: a waiting call fails, it starts again, and the threads seen are opened again; a CLI too old for it is not retried", async () => {
  const host = fakeAmp();
  const conn = scripted();
  run(host, conn.open);
  await until(() => conn.links.length === 1);
  conn.ready();
  await until(() => host.tools.length === 1);
  const dir = folder("a");
  host.start("T-a", dir);
  const answered = host.call("T-a", { action: "read_thread" });
  await until(() => conn.links[0]!.sent.some((m) => m.type === "call"));
  conn.links[0]!.end(1);
  await expect(answered).rejects.toThrow("not running");
  await until(() => conn.links.length === 2);
  conn.ready();
  await until(() => conn.links[1]!.sent.length > 1);
  expect(conn.links[1]!.sent).toEqual([{ type: "open", session: "T-a", cwd: dir }, { type: "state", session: "T-a", busy: true }]);
  host.end("T-a", "cancelled");
  expect(conn.links[1]!.sent.at(-1)).toEqual({ type: "state", session: "T-a", busy: false });

  const old = fakeAmp();
  const refused = scripted();
  run(old, refused.open);
  await until(() => refused.links.length === 1);
  refused.links[0]!.end(2);
  await Bun.sleep(300);
  expect(refused.links.length).toBe(1);
});

test("only the most recent threads are kept to open again; the oldest is closed", async () => {
  const host = fakeAmp();
  const conn = scripted();
  run(host, conn.open);
  await until(() => conn.links.length === 1);
  conn.ready();
  await until(() => host.tools.length === 1);
  for (let i = 0; i <= INBOX_THREADS_KEPT; i++) host.start(`T-${i}`);
  expect(conn.links[0]!.sent.filter((m) => m.type === "close")).toEqual([{ type: "close", session: "T-0" }]);
});

// Against the real connection and a sandboxed Inbox.

function realConnection(dataDir: string) {
  const started: Promise<number>[] = [];
  const open = async (): Promise<InboxLinkProcess> => {
    const toConnection = new Lines();
    const toPlugin = new Lines();
    const done = runInboxConnectionCommand(["--host", "amp"], { dataDir, env: { PLANNOTATOR_INBOX_TOOL: "1", PLANNOTATOR_TEST_INBOX_ON: "1" }, lines: toConnection.read(), write: (line) => toPlugin.push(line), tickMs: 40 });
    started.push(done);
    return {
      write: (line) => {
        toConnection.push(line);
        return true;
      },
      lines: toPlugin.read(),
      close: () => toConnection.close(),
      exited: done.finally(() => toPlugin.close()),
    };
  };
  return { open, started };
}

async function inbox(dataDir: string): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  return server;
}

async function thread(server: InboxServer, id: string): Promise<InboxThread> {
  return ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${id}`)).json()) as { thread: InboxThread }).thread;
}

async function reply(server: InboxServer, messageId: string, words: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k-${words}`, words }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { reply: { id: string } }).reply.id;
}

async function send(host: ReturnType<typeof fakeAmp>, threadId: string, body: string): Promise<{ messageId: string; threadId: string }> {
  const text = String(await host.call(threadId, { action: "send_message", body }));
  return { messageId: /"message_id":"([^"]+)"/.exec(text)![1]!, threadId: /"thread_id":"([^"]+)"/.exec(text)![1]! };
}

test("end to end: two Amp threads, replies while a turn runs, an Inbox restart and a plugin reload; each reply goes into its own thread once", async () => {
  const dataDir = process.env.PLANNOTATOR_DATA_DIR!;
  const project = join(roots[roots.length - 1]!, "ledger");
  mkdirSync(project, { recursive: true });
  let server = await inbox(dataDir);
  const conn = realConnection(dataDir);
  const host = fakeAmp();
  const first = run(host, conn.open);
  await until(() => host.tools.length === 1);

  host.start("T-a", project);
  host.start("T-b", project);
  const a = await send(host, "T-a", "Draft A is ready. Ship it?");
  const b = await send(host, "T-b", "Draft B is ready. Ship it?");
  expect((await thread(server, a.threadId)).messages[0]!.author).toMatchObject({ kind: "agent", host: "amp", session: "T-a", name: "Amp" });

  // Both turns still run: nothing goes in.
  const replyA = await reply(server, a.messageId, "Ship A.");
  await Bun.sleep(500);
  expect(host.appended).toEqual([]);

  // The Inbox restarts while the connection waits on it; T-a's turn ends after.
  server.stop();
  servers.splice(servers.indexOf(server), 1);
  server = await inbox(dataDir);
  host.end("T-a", "done", "Waiting on the person.");
  await until(() => host.appended.length === 1, 15_000);
  expect(host.appended[0]!.thread).toBe("T-a");
  expect(host.appended[0]!.text).toStartWith("Plannotator Inbox: ");
  expect(host.appended[0]!.text).toContain("Ship A.");
  for (let waited = 0; waited < 8_000 && !(await thread(server, a.threadId)).messages.find((m) => m.id === replyA)?.delivery; waited += 50) await Bun.sleep(50);
  expect((await thread(server, a.threadId)).messages.find((m) => m.id === replyA)?.delivery).toMatchObject({ host: "amp", session: "T-a" });

  // A reply to T-b while its turn runs, then Amp reloads its plugins before the turn ends.
  await reply(server, b.messageId, "Ship B.");
  await Bun.sleep(300);
  first.dispose();
  inboxes.splice(inboxes.indexOf(first), 1);
  await Promise.all(conn.started);
  const reloaded = fakeAmp();
  reloaded.appended.push(...host.appended);
  run(reloaded, conn.open);
  await until(() => reloaded.tools.length === 1);
  // The reloaded plugin learns of T-a and T-b from their next turns.
  reloaded.start("T-a", project);
  reloaded.end("T-a", "cancelled");
  reloaded.start("T-b", project);
  reloaded.end("T-b", "cancelled");
  await until(() => reloaded.appended.length === 2, 15_000);
  expect(reloaded.appended[1]!.thread).toBe("T-b");
  expect(reloaded.appended[1]!.text).toContain("Ship B.");
  await Bun.sleep(1_000);
  expect(reloaded.appended.map((one) => one.thread)).toEqual(["T-a", "T-b"]);
}, 60_000);

test.skipIf(process.platform === "win32")("the plugin's own spawn runs `plannotator inbox connection --host amp` and reads its ready line", async () => {
  const dataDir = process.env.PLANNOTATOR_DATA_DIR!;
  await inbox(dataDir);
  const cli = resolve(import.meta.dir, "../hook/server/index.ts");
  const stubs = stubHookDistHtml();
  const savedEnv = { tool: process.env.PLANNOTATOR_INBOX_TOOL, on: process.env.PLANNOTATOR_TEST_INBOX_ON };
  process.env.PLANNOTATOR_INBOX_TOOL = "1";
  process.env.PLANNOTATOR_TEST_INBOX_ON = "1";
  try {
    const link = (await spawnInboxConnection([process.execPath, "run", cli]))!;
    let first = "";
    for await (const line of link.lines) {
      first = line;
      break;
    }
    expect(JSON.parse(first)).toMatchObject({ type: "ready", on: true, tool: { name: "plannotator_inbox" } });
    link.close();
    expect(await link.exited).toBe(0);
  } finally {
    removeStubbedHtml(stubs);
    if (savedEnv.on === undefined) delete process.env.PLANNOTATOR_TEST_INBOX_ON;
    else process.env.PLANNOTATOR_TEST_INBOX_ON = savedEnv.on;
  }
}, 30_000);
