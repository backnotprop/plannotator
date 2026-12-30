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
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_SUBAGENT_META_KEY, INBOX_SUBAGENTS_DO_FIELD, INBOX_SUBAGENTS_SEEN_FIELD, INBOX_SUBAGENTS_WANTED_FIELD, inboxSubagentWakeText, inboxWakeReplyingLine, inboxWakeText, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { startInboxServer } from "./inbox";
import { createInboxSubagents, INBOX_SUBAGENTS_ENDED_KEPT, type InboxSubagentsOptions } from "./inbox-subagents";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

function world(more: Partial<InboxSubagentsOptions> = {}) {
  const w = { now: 1_000_000, live: true, thread: "msg_A" as string | null };
  // One open thread: each is placed there as it starts (where on several: inbox-subagent-place.test.ts).
  const subagents = createInboxSubagents({ on: () => true, threadOf: () => w.thread, open: () => (w.thread ? [w.thread] : []), turn: () => undefined, threadOfId: () => null, isLive: () => w.live, now: () => w.now, frameMs: 20, ...more });
  undo.push(() => subagents.close());
  return { w, subagents, states: (thread = "msg_A") => subagents.read(thread).subagents.map((one) => `${one.id} ${one.state}`) };
}
const agent = (id: string, state = "working", more: object = {}) => ({ id, name: `Job ${id}`, state, ...more });

test("one started while its session has no thread is placed nowhere, and stays there when the session writes later", () => {
  const { w, subagents, states } = world();
  w.thread = null;
  subagents.take("s1", { agents: [agent("a1")] });
  w.thread = "msg_A";
  expect(states()).toEqual([]);
  // Its own message there is sure evidence.
  subagents.wrote("s1", "msg_A", "a1");
  expect(states()).toEqual(["a1 working"]);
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

test("each end is told once with its report, again after a resume, and old news never", () => {
  const { subagents } = world();
  const ends: unknown[] = [];
  subagents.onEnd(({ address, state, report, end }) => ends.push([address, state, report, end]));
  // Already finished when first heard of (this Inbox restarted); one too quick for the list comes with its report.
  subagents.take("s1", { agents: [agent("old", "done"), agent("a1"), agent("quick", "done")], reports: [{ id: "quick", text: "Two files." }] });
  subagents.take("s1", { agents: [agent("a1")], reports: [{ id: "a1", text: "It leaks." }] });
  expect(ends).toEqual([["s1.quick", "done", "Two files.", 1]]);
  subagents.take("s1", { agents: [agent("a1", "done")] });
  subagents.take("s1", { agents: [agent("a1", "done")] });
  // Told to go on, then stopped with nothing to hand back: not the first run's report again.
  subagents.take("s1", { agents: [agent("a1")] });
  subagents.take("s1", { agents: [agent("a1", "stopped")] });
  expect(ends.slice(1)).toEqual([["s1.a1", "done", "It leaks.", 1], ["s1.a1", "stopped", null, 2]]);
  // One that waits for its own ends its turn with words; gone on and then failed, those are not its report.
  subagents.take("s1", { agents: [agent("w")] });
  subagents.take("s1", { agents: [agent("w", "waiting")], reports: [{ id: "w", text: "Waiting for two." }] });
  subagents.take("s1", { agents: [agent("w")], steps: [{ id: "w", events: [{ kind: "turn_start" }] }] });
  subagents.take("s1", { agents: [agent("w", "failed")] });
  expect(ends.at(-1)).toEqual(["s1.w", "failed", null, 1]);
});

test("cut off with their session, they are picked up once it is back, a few at a time, each by the one that waits for it", () => {
  const { w, subagents, states } = world();
  subagents.polled("s1", true);
  subagents.take("s1", { agents: [agent("a1"), agent("kid", "working", { parent: "a1" }), ...Array.from({ length: 7 }, (_, n) => agent(`b${n}`)), agent("halted", "stopped")] });
  expect(subagents.ordersFor("s1")).toEqual([]);
  w.now += 60 * 60_000;
  subagents.take("s1", { agents: [] });
  const first = subagents.ordersFor("s1");
  expect(first.map((one) => `${one.op} ${one.id}`)).toEqual(["a1", "b0", "b1", "b2", "b3"].map((id) => `resume ${id}`));
  // The one it had started itself is its own to tell; one that was stopped stays so.
  expect(first[0]!.text).toContain("(agent kid)");
  // Said again until it is seen at work; a refused one is not.
  expect(subagents.ordersFor("s1")).toEqual(first);
  subagents.take("s1", { agents: [agent("a1")], refused: [first[1]!.n] });
  expect(subagents.ordersFor("s1").map((one) => one.id)).toEqual(["b1", "b2", "b3", "b4", "b5"]);
  expect(states()).toContain("b0 paused");
});

test("nothing is picked up in a session last heard of days ago, nor by a connection that cannot", () => {
  for (const [can, away] of [[true, 3 * 24 * 60 * 60_000], [false, 1_000]] as const) {
    const { w, subagents, states } = world();
    subagents.polled("s1", can);
    subagents.take("s1", { agents: [agent("a1")] });
    w.now += away;
    subagents.take("s1", { agents: [] });
    subagents.polled("s1", true);
    expect([subagents.ordersFor("s1"), states()]).toEqual([[], ["a1 paused"]]);
  }
});

test("Stop is said to its session until it is seen stopped; one nothing runs is stopped here and not picked up", () => {
  const { w, subagents, states } = world();
  const asked: string[] = [];
  subagents.onOrders((session) => asked.push(session));
  subagents.take("s1", { agents: [agent("a1"), agent("a2")] });
  expect(subagents.stop("msg_A", "s1.a1")).toBe(false);
  subagents.polled("s1", true);
  expect(subagents.stop("msg_B", "s1.a1")).toBe(false);
  expect(subagents.stop("msg_A", "s1.a1")).toBe(true);
  expect(asked).toEqual(["s1"]);
  expect(subagents.ordersFor("s1")).toMatchObject([{ op: "stop", id: "a1" }]);
  subagents.take("s1", { agents: [agent("a1", "stopped"), agent("a2")] });
  expect(subagents.ordersFor("s1")).toEqual([]);
  w.live = false;
  expect(subagents.stop("msg_A", "s1.a2")).toBe(true);
  w.live = true;
  subagents.take("s1", { agents: [] });
  expect([subagents.ordersFor("s1"), states()]).toEqual([[], ["a1 stopped", "a2 stopped"]]);
});

test("Stop takes along all it had started itself, also one heard of after the press; told to go on, it starts its own again", () => {
  const { w, subagents, states } = world();
  subagents.polled("s1", true);
  const tree = (state: string) => [agent("a1", state), agent("kid", state, { parent: "a1" }), agent("grandkid", state, { parent: "kid" })];
  subagents.take("s1", { agents: [...tree("working"), agent("ended", "done", { parent: "a1" }), agent("other")] });
  expect(subagents.stop("msg_A", "s1.a1")).toBe(true);
  expect(subagents.ordersFor("s1").map(({ n: _n, ...one }) => one)).toEqual([{ id: "a1", op: "stop", with: 2 }, { id: "kid", op: "stop", along: true }, { id: "grandkid", op: "stop", along: true }]);
  subagents.take("s1", { agents: [...tree("stopped"), agent("late", "working", { parent: "kid" }), agent("other")] });
  expect(subagents.ordersFor("s1")).toMatchObject([{ id: "late", op: "stop", along: true }]);
  // The person tells it to go on: what it starts now is its work.
  subagents.take("s1", { agents: [agent("a1"), agent("late", "stopped", { parent: "kid" }), agent("next", "working", { parent: "a1" }), agent("other")] });
  expect(subagents.ordersFor("s1")).toEqual([]);
  // Nothing runs them: stopped here, none picked up later, and the coordinators hear each once.
  const ends: string[] = [];
  subagents.onEnd(({ address, state }) => ends.push(`${address} ${state}`));
  w.live = false;
  expect(subagents.stop("msg_A", "s1.a1")).toBe(true);
  w.live = true;
  subagents.take("s1", { agents: [agent("other")] });
  expect([subagents.ordersFor("s1"), states().filter((one) => /^(a1|next) /.test(one)).sort()]).toEqual([[], ["a1 stopped", "next stopped"]]);
  expect(ends).toEqual(["s1.a1 stopped", "s1.next stopped"]);
});

test("every one cut off gets its turn, though the Inbox or the session is started anew in between", () => {
  const file = join(mkdtempSync(join(tmpdir(), "inbox-subagents-")), "inbox", "subagents.json");
  const ids = Array.from({ length: 8 }, (_, n) => `b${n}`);
  const one = world({ file });
  one.subagents.polled("s1", true);
  one.subagents.take("s1", { agents: ids.map((id) => agent(id)) });
  one.subagents.take("s1", { agents: [] });
  expect(one.subagents.ordersFor("s1").length).toBe(5);
  one.subagents.take("s1", { agents: [agent("b0"), agent("b1")] });
  one.subagents.close();
  const { w, subagents } = world({ file });
  subagents.polled("s1", true);
  subagents.back("s1");
  const told = () => subagents.ordersFor("s1").map((order) => order.id);
  expect(told()).toEqual(["b2", "b3", "b4", "b5", "b6"]);
  // The session dies while they are told, and comes back a while later.
  w.now += 10 * 60_000;
  subagents.back("s1");
  subagents.take("s1", { agents: ["b0", "b1", "b2", "b3", "b4", "b5", "b6"].map((id) => agent(id)) });
  expect(told()).toEqual(["b7"]);
});

test("a restart of the Inbox forgets none, and one cut off by it and its session together is still picked up", () => {
  const file = join(mkdtempSync(join(tmpdir(), "inbox-subagents-")), "inbox", "subagents.json");
  const one = world({ file });
  one.subagents.take("s1", { agents: [agent("a1"), agent("a2", "done")] });
  one.subagents.close();
  const two = world({ file });
  expect(two.states()).toEqual(["a1 working", "a2 done"]);
  two.subagents.polled("s1", true);
  two.subagents.take("s1", { agents: [] });
  expect(two.subagents.ordersFor("s1")).toMatchObject([{ op: "resume", id: "a1" }]);
  two.subagents.close();
  writeFileSync(file, "{ not json");
  expect(world({ file }).states()).toEqual([]);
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
  const { w, subagents } = world({ open: (session) => [`msg_${session}`], frameMs: 200 });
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
  // Every one can be read, and Claude Code's list, which still names them all, counts none twice.
  expect(subagents.read("msg_s1", null, true).subagents.length).toBe(100);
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
  const server = await startInboxServer({ dataDir, phones: false, slashCommands: true });
  undo.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-subagents-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  undo.push(() => client.close().catch(() => {}));
  const bridge = async (path: string, body: object) =>
    (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session: "sess-1", host: "claude-code", ...body }) })).json() as Promise<Record<string, any>>;
  const poll = () => bridge(INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: folder, started_at: Date.now(), busy: true });
  const first = await poll();
  const asked = first[INBOX_SUBAGENTS_WANTED_FIELD];
  const seen = first[INBOX_SUBAGENTS_SEEN_FIELD];
  const sent = (await client.callTool({
    name: "send_message",
    arguments: { project_path: folder, body: "The lock is never released.", agent_session: "sess-1", agent_host: "claude-code" },
    _meta: { [INBOX_SUBAGENT_META_KEY]: { id: "a1", name: "Find the lock" } },
  })) as { isError?: boolean; structuredContent: Record<string, any> };
  expect(sent.isError).toBeFalsy();
  const threads = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] };
  const id = threads.sections.flatMap((section) => section.threads)[0]!.thread_id;
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "subagents", agents: [agent("a1")] });
  /** An Inbox tool called by `sess-1`, or by its subagent `who`. */
  const call = async (name: string, args: Record<string, unknown>, who?: string) => {
    const result = (await client.callTool({
      name,
      arguments: { agent_session: "sess-1", ...args, ...(name === "steps" ? { agent_host: "claude-code" } : {}), ...(name === "send_message" ? { agent_host: "claude-code", project_path: folder } : {}) },
      ...(who ? { _meta: { [INBOX_SUBAGENT_META_KEY]: { id: who, name: `Job ${who}` } } } : {}),
    })) as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return { text: result.content[0]!.text, ...result.structuredContent } as Record<string, any> & { text: string };
  };
  const get = async (path: string) => (await (await fetch(`${base}/api/inbox/threads/${id}/${path}`)).json()) as any;
  const rows = async () => ((await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] }).sections.flatMap((section) => section.threads);
  const report = (who: string, text: string) => bridge(INBOX_BRIDGE_EVENT_PATH, { type: "subagents", reports: [{ id: who, text }] });
  return { server, base, id, asked, seen, poll, call, get, rows, bridge, report };
}

test("off: every session sends its list and the thread shows them; none is told of the Inbox, named on its message or stopped", async () => {
  const { base, id, asked, seen, call } = await inbox(false);
  expect(asked).toBeUndefined();
  expect(typeof seen).toBe("string");
  expect((await call("send_message", { body: "Next: the lock.", reply_to: id })).text).toContain(`If you start a subagent for this thread, put ${id} in its prompt.`);
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread: { messages: { author: { subagent?: unknown } }[] } };
  expect(thread.messages[0]!.author.subagent).toBeUndefined();
  const read = (await (await fetch(`${base}/api/inbox/threads/${id}/subagents`)).json()) as { subagents: { id: string }[]; placed?: boolean };
  expect([read.subagents.map((one) => one.id), read.placed]).toEqual([["a1"], true]);
  expect((await fetch(`${base}/api/inbox/threads/${id}/subagents/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "sess-1.a1" }) })).status).not.toBe(200);
});

test("on: the message says which subagent wrote it, the reply goes to its session, and no row is added for it", async () => {
  const { server, base, id, asked, poll, call } = await inbox(true);
  expect(typeof asked).toBe("string");
  // Its session is told where the thread's id goes; its subagent is not.
  expect((await call("send_message", { body: "Two subagents are on it.", reply_to: id })).text).toContain(`If you start a subagent for this thread, put ${id} in its prompt.`);
  expect((await call("send_message", { body: "Found it.", reply_to: id }, "a1")).text).not.toContain("in its prompt");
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

test("a subagent keeps its own checklist, named by no thread; its session's is untouched, and is all the thread's list shows", async () => {
  const { id, call, get, rows } = await inbox(true);
  await call("steps", { thread_id: id, steps: [{ step: "Ship the fix", status: "doing" }] });
  expect((await call("steps", { steps: [{ step: "Read the lock", status: "done" }, { step: "Release it", status: "doing" }] }, "a1")).thread_id).toBe(id);
  expect((await get("steps")).steps.map((list: any) => list.steps.map((step: any) => step.step))).toEqual([["Ship the fix"]]);
  const view = await get("subagents?open=sess-1.a1");
  expect(view.subagents[0].checklist).toMatchObject({ done: 1, total: 2, doing: "Release it" });
  expect(view.work.checklist.map((step: any) => step.step)).toEqual(["Read the lock", "Release it"]);
  // A session with no thread yet: its subagent is told to go on, not refused, and nothing is written.
  expect((await call("steps", { agent_session: "sess-none", steps: [{ step: "Read", status: "doing" }] }, "b1")).text).toContain("Go on without one");
  expect((await rows()).length).toBe(1);
  // Each reads its own as its own.
  expect((await call("read_thread", { thread_id: id }, "a1")).text).toContain("Your steps (1 of 2 done; doing: Release it");
  expect((await call("read_thread", { thread_id: id })).text).toContain("Your steps (0 of 1 done; doing: Ship the fix");
});

test("a subagent's question waits on its row until answered; its words never start a thread of their own", async () => {
  const { server, base, id, call, get, rows } = await inbox(true);
  const asked = await call("send_message", { body: ":::question\nRelease it on exit?\n\n- [ ] Yes\n- [ ] No\n:::", thread: "The lock", subject: "The lock" }, "a1");
  expect([asked.thread_id, (await rows()).length]).toEqual([id, 1]);
  expect(asked.text).toContain("goes to the agent that started you");
  expect((await get("subagents")).subagents[0].asked).toBe(asked.message_id);
  expect((await get("subagents?open=sess-1.a1")).work.sent.map((one: any) => one.open ?? 0)).toEqual([0, 1]);
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as any;
  const question = thread.messages.find((m: any) => m.id === asked.message_id).questions[0];
  const reply = await fetch(`${base}/api/inbox/messages/${asked.message_id}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ serverSession: server.serverSession, words: "", questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: ["Yes"] } }], idempotency_key: "q1" }),
  });
  expect(reply.status, await reply.clone().text()).toBeLessThan(300);
  expect((await get("subagents")).subagents[0].asked).toBeUndefined();
});

test("what a subagent handed back is on it once it ended, and only for the one asked for", async () => {
  const { get, report, bridge } = await inbox(true);
  await report("a1", "Released in two places.");
  // Still at work (it ended a turn to wait): not its report yet.
  expect((await get("subagents?open=sess-1.a1")).work?.report).toBeUndefined();
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "subagents", agents: [agent("a1", "done")] });
  expect((await get("subagents?open=sess-1.a1")).work.report).toBe("Released in two places.");
  expect((await get("subagents")).work).toBeNull();
  // Another thread's reader gets none of it.
  expect((await get("subagents?open=sess-2.a1")).work).toBeNull();
});

test("an answer to a subagent's question wakes its session with who asked, even as the thread's latest message", async () => {
  const { server, base, call, poll } = await inbox(true);
  const asked = await call("send_message", { body: "Which name does the release get?" }, "a1");
  await fetch(`${base}/api/inbox/messages/${asked.message_id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, words: "Fastnet.", idempotency_key: "r3" }) });
  const [command] = (await poll()).commands as { context: { replying_to?: unknown } }[];
  expect(command!.context.replying_to).toMatchObject({ id: asked.message_id, subagent: { id: "a1", name: "Job a1" } });
  expect(inboxWakeReplyingLine(command!.context.replying_to, Date.now())).toContain('your subagent "Job a1" (agent a1)');
});

// Catches: the session running a command the person wrote to one of its subagents.
test("a slash command written to a subagent is words for it; written to the session, it is the session's to run", async () => {
  const { server, base, id, bridge } = await inbox(true);
  const poll = async () => (await bridge(INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: "/tmp", started_at: 1, busy: true, [INBOX_SUBAGENTS_DO_FIELD]: true })).commands as InboxReplyCommand[];
  await poll();
  const send = (key: string, more: object) =>
    fetch(`${base}/api/inbox/messages/${id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, words: "/grill-me now", idempotency_key: key, ...more }) });
  await send("s1", { subagent: "sess-1.a1" });
  await send("s2", {});
  expect((await poll()).map((command) => [command.subagent?.id, command.slash?.name])).toEqual([["a1", undefined], [undefined, "grill-me"]]);
});

test("the person writes to one subagent, answers its question, or stops it: each goes to that one, and an unknown one is refused", async () => {
  const { server, base, id, call, bridge, get } = await inbox(true);
  const press = async (path: string, body: object) => {
    const answer = await fetch(`${base}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    return { status: answer.status, ...((await answer.json()) as Record<string, any>) };
  };
  const poll = (waitMs = 0) => bridge(INBOX_BRIDGE_POLL_PATH, { waitMs, project_path: "/tmp", started_at: 1, busy: true, [INBOX_SUBAGENTS_DO_FIELD]: true });
  await poll();
  expect((await get("subagents")).subagents[0].can).toEqual(["tell", "stop"]);
  const asked = await call("send_message", { body: ":::question\nWhich name does the release get?\n\n- [ ] Fastnet\n- [ ] Dover\n:::" }, "a2");
  await call("send_message", { body: "Both are at work.", reply_to: id });

  // Written to one: kept in the thread with whom it is for, and handed over with that name, not as the session's own.
  expect((await press(`messages/${id}/reply`, { words: "Use the short list.", subagent: "sess-1.a1", idempotency_key: "t1" })).status).toBe(200);
  expect((await press(`messages/${id}/reply`, { words: "Anyone?", subagent: "sess-1.zz", idempotency_key: "t2" })).code).toBe("subagent_gone");
  const [told] = (await poll()).commands as InboxReplyCommand[];
  expect(told!.subagent).toEqual({ id: "a1", name: "Job a1" });
  expect(inboxSubagentWakeText(told!)).toContain("\n\nUse the short list.\n\n");
  expect(inboxWakeText(told!)).toContain('[This is for your subagent "Job a1" (agent a1): pass it on');
  expect(inboxSubagentWakeText(told!)).not.toContain("subagent");
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "delivered", id: told!.id });

  // Its question answered: for it, with nothing said about it.
  const question = ((await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as any).thread.messages.find((one: any) => one.id === asked.message_id).questions[0];
  await press(`messages/${asked.message_id}/reply`, { questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: ["Dover"] } }], idempotency_key: "t3" });
  const [answer] = (await poll()).commands as InboxReplyCommand[];
  expect(answer!.subagent).toEqual({ id: "a2", name: "Job a2" });
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "delivered", id: answer!.id });
  // Words in the thread to nobody in particular: the session's.
  await press(`messages/${id}/reply`, { words: "How is it going?", idempotency_key: "t4" });
  const [plain] = (await poll()).commands as InboxReplyCommand[];
  expect([plain!.body.split("\n")[0], plain!.subagent]).toEqual(["How is it going?", undefined]);
  await bridge(INBOX_BRIDGE_EVENT_PATH, { type: "delivered", id: plain!.id });

  // Stop reaches a poll that is held.
  const held = poll(5_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect((await press(`threads/${id}/subagents/stop`, { key: "sess-1.a1" })).status).toBe(200);
  expect((await held)[INBOX_SUBAGENTS_DO_FIELD]).toMatchObject([{ op: "stop", id: "a1" }]);
  expect((await press(`threads/${id}/subagents/stop`, { key: "sess-1.zz" })).status).toBe(409);
});

test("a session's first poll is answered at once, so the subagents it starts right away are seen; the next one waits", async () => {
  const { bridge } = await inbox(true);
  const first = async (started_at: number) => {
    const answered = bridge(INBOX_BRIDGE_POLL_PATH, { waitMs: 400, project_path: "/tmp", started_at, session: "sess-new" }).then(() => "answered");
    return Promise.race([answered, new Promise((resolve) => setTimeout(() => resolve("waits"), 200))]);
  };
  expect([await first(5), await first(5), await first(6)]).toEqual(["answered", "waits", "answered"]);
});

test("a subagent reading the thread takes nothing from its session: the person's reply still reaches it", async () => {
  const { server, base, id, call, poll } = await inbox(true);
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as any;
  await fetch(`${base}/api/inbox/messages/${thread.messages[0].id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, words: "Release it.", idempotency_key: "r2" }) });
  expect((await call("read_thread", { thread_id: id }, "a1")).text).toContain("Release it.");
  expect(((await poll()).commands as { body: string }[]).map((command) => command.body)).toEqual(["Release it."]);
});
