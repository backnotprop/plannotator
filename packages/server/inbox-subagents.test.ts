/**
 * A Claude Code session's subagents in the Inbox (docs/agent-guides/inbox-subagents.md): the store alone (which thread
 * they belong to, paused against done, the load of a few hundred), then a running Inbox over a temp data dir: nothing
 * while the switch is off, and with it on, a subagent's message carries its name while the reply still goes to its session.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_SUBAGENT_META_KEY, INBOX_SUBAGENTS_WANTED_FIELD } from "@plannotator/shared/inbox/connection";
import { startInboxServer } from "./inbox";
import { createInboxSubagents, INBOX_SUBAGENTS_ENDED_KEPT, type InboxSubagentsOptions } from "./inbox-subagents";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

function world(more: Partial<InboxSubagentsOptions> = {}) {
  const w = { now: 1_000_000, live: true, thread: "msg_A" as string | null };
  const subagents = createInboxSubagents({ on: () => true, threadOf: () => w.thread, isLive: () => w.live, now: () => w.now, frameMs: 20, ...more });
  undo.push(() => subagents.close());
  return { w, subagents, states: (thread = "msg_A") => subagents.read(thread).subagents.map((one) => `${one.id} ${one.state}`) };
}
const agent = (id: string, state = "working", more: object = {}) => ({ id, name: `Job ${id}`, state, ...more });

test("they stay with the thread their session wrote in when they were first heard of", () => {
  const { w, subagents, states } = world();
  w.thread = null;
  subagents.take("s1", { agents: [agent("a1")] });
  expect(states()).toEqual([]);
  w.thread = "msg_A";
  expect(states()).toEqual(["a1 working"]);
  w.thread = "msg_B";
  subagents.take("s1", { agents: [agent("a1"), agent("a2")] });
  expect([states("msg_A"), states("msg_B")]).toEqual([["a1 working"], ["a2 working"]]);
});

test("unfinished ones are paused while their session is away, and when it comes back without them; never done by guess", () => {
  const { w, subagents, states } = world();
  subagents.take("s1", { agents: [agent("a1"), agent("a2"), agent("a3", "done")] });
  w.live = false;
  expect(states()).toEqual(["a1 paused", "a2 paused", "a3 done"]);
  w.live = true;
  // a2's turn was heard to end; a1's was not.
  subagents.take("s1", { steps: [{ id: "a2", events: [{ kind: "turn_start" }, { kind: "turn_end" }] }] });
  subagents.take("s1", { agents: [] });
  expect(states().sort()).toEqual(["a1 paused", "a2 done", "a3 done"]);
  // Told to go on after the restart: the same one works again.
  subagents.take("s1", { agents: [agent("a1")] });
  expect(states()[0]).toBe("a1 working");
});

test("one cut off while it waited for its own subagent is paused, though its turn had ended to wait", () => {
  const { subagents, states } = world();
  // As a real session told it (2.1.347): the parent's turn ends when it starts to wait, then the session is killed.
  subagents.take("s1", { agents: [agent("a1"), agent("a2", "working", { parent: "a1" })] });
  subagents.take("s1", { agents: [agent("a1", "waiting"), agent("a2", "working", { parent: "a1" })], steps: [{ id: "a1", events: [{ kind: "turn_start" }, { kind: "turn_end" }] }] });
  subagents.take("s1", { agents: [] });
  expect(states()).toEqual(["a1 paused", "a2 paused"]);
  // The list is told again, still without them.
  subagents.take("s1", { agents: [] });
  expect(states()).toEqual(["a1 paused", "a2 paused"]);
});

test("steps show from the middle of a turn, for the one asked for; a late word after its end opens nothing", () => {
  const { subagents } = world();
  subagents.take("s1", { agents: [agent("a1"), agent("a2")], steps: [{ id: "a1", events: [{ kind: "tool", id: "t1", name: "Read", input: { file_path: "/w/sync.ts" } }] }] });
  const read = subagents.read("msg_A", "s1.a1");
  expect([read.subagents[0]!.doing?.label, read.open?.launch_id, read.open?.steps.length]).toEqual(["Read sync.ts", "s1.a1", 1]);
  expect(subagents.read("msg_A").open).toBeNull();
  subagents.take("s1", { agents: [agent("a1", "done"), agent("a2")] });
  subagents.take("s1", { steps: [{ id: "a1", events: [{ kind: "words", as: "writing", text: "late" }] }] });
  expect(subagents.read("msg_A", "s1.a1").open!.ended_at).toBeDefined();
});

test("three hundred over three sessions: one signal a thread per frame, and only the newest finished are kept", async () => {
  const told: string[] = [];
  const { w, subagents } = world({ threadOf: (session) => `msg_${session}`, frameMs: 200 });
  subagents.subscribe((thread) => told.push(thread));
  const sessions = ["s1", "s2", "s3"];
  const many = (state: string) => Array.from({ length: 100 }, (_, n) => agent(`a${n}`, state));
  const started = performance.now();
  for (let second = 0; second < 60; second += 1) {
    for (const session of sessions) {
      subagents.take(session, {
        ...(second === 0 ? { agents: many("working") } : {}),
        steps: many("working").map(({ id }) => ({ id, events: [{ kind: "tool", id: `t${second}`, name: "Bash", input: { command: "bun test" } }, { kind: "tool_end", id: `t${second}` }] })),
      });
    }
  }
  // A minute of three hundred at work, in well under a second of the Inbox's time.
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(told).toEqual(["msg_s1", "msg_s2", "msg_s3"]);
  w.now += 1_000;
  for (const session of sessions) subagents.take(session, { agents: many("done") });
  const finished = () => [subagents.read("msg_s1").subagents.length, subagents.read("msg_s1").more_finished];
  expect(finished()).toEqual([INBOX_SUBAGENTS_ENDED_KEPT, 100 - INBOX_SUBAGENTS_ENDED_KEPT]);
  // Claude Code's list still names them all: none is counted twice.
  subagents.take("s1", { agents: many("done") });
  expect(finished()).toEqual([INBOX_SUBAGENTS_ENDED_KEPT, 100 - INBOX_SUBAGENTS_ENDED_KEPT]);
});

async function inbox(on: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-subagents-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, folder]) mkdirSync(dir, { recursive: true });
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  undo.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ experimental: { subagents: on } }));
  const server = await startInboxServer({ dataDir, phones: false });
  undo.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-subagents-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  undo.push(() => client.close().catch(() => {}));
  const bridge = async (path: string, body: object) =>
    (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session: "sess-1", host: "claude-code", ...body }) })).json() as Promise<Record<string, any>>;
  const poll = () => bridge(INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: folder, started_at: Date.now(), busy: true });
  const asked = (await poll())[INBOX_SUBAGENTS_WANTED_FIELD];
  const sent = (await client.callTool({
    name: "send_message",
    arguments: { project_path: folder, body: "The lock is never released.", agent_session: "sess-1", agent_host: "claude-code" },
    _meta: { [INBOX_SUBAGENT_META_KEY]: { id: "a1", name: "Find the lock" } },
  })) as { isError?: boolean; structuredContent: Record<string, any> };
  expect(sent.isError).toBeFalsy();
  const threads = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] };
  const id = threads.sections.flatMap((section) => section.threads)[0]!.thread_id;
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "subagents", agents: [agent("a1")] });
  return { server, base, id, asked, poll };
}

test("off: no session is asked, no name is kept, and the route is unknown", async () => {
  const { base, id, asked } = await inbox(false);
  expect(asked).toBeUndefined();
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread: { messages: { author: { subagent?: unknown } }[] } };
  expect(thread.messages[0]!.author.subagent).toBeUndefined();
  expect((await fetch(`${base}/api/inbox/threads/${id}/subagents`)).status).toBe(404);
});

test("on: the message says which subagent wrote it, the reply goes to its session, and no row is added for it", async () => {
  const { server, base, id, asked, poll } = await inbox(true);
  expect(typeof asked).toBe("string");
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread: { messages: { id: string; author: Record<string, unknown> }[] } };
  expect(thread.messages[0]!.author).toMatchObject({ session: "sess-1", subagent: { id: "a1", name: "Find the lock" } });
  expect(((await (await fetch(`${base}/api/inbox/threads/${id}/subagents`)).json()) as any).subagents).toMatchObject([{ key: "sess-1.a1", name: "Job a1", state: "working" }]);
  expect((await fetch(`${base}/api/inbox/threads/${id}/subagents`, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
  const reply = await fetch(`${base}/api/inbox/messages/${thread.messages[0]!.id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, words: "Release it.", idempotency_key: "r1" }) });
  expect(reply.status).toBeLessThan(300);
  expect(((await poll()).commands as { body: string }[]).map((command) => command.body)).toEqual(["Release it."]);
  const rows = ((await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: unknown[] }[] }).sections.flatMap((section) => section.threads);
  expect(rows.length).toBe(1);
});
