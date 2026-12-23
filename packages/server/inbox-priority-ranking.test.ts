/**
 * The Priority ranking (inbox-mcp-priority.ts, shared/inbox/priority.ts), through the agents' own tools over real
 * stores. What regresses: the order; an agent's item above, or undoing, the person's choice; an item that lingers after
 * its answer; an item for a linked computer's thread kept here, or taken there as the person's own; an older file lost;
 * a re-rank on an older computer dropping what it left out; an agent taking back another's item; a message anywhere
 * reading every ranked thread from disk again.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { InboxRankedThread } from "@plannotator/core/inbox-types";
import { mcpAnswerOfResponse } from "@plannotator/shared/inbox/connection";
import { checkPriorityItem } from "@plannotator/shared/inbox/priority";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { agentThreadsDoorAnswer } from "./inbox-far-find";
import { farSendMessage } from "./inbox-far-send";
import { createMachineAgentFind } from "./inbox-machine-agent-find";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { farAgentReply, farReplyDeps, type FarReplyDeps } from "./inbox-mcp-far-reply";
import { applyAgentPriority } from "./inbox-mcp-priority";
import type { PeerLink } from "./inbox-peer-link";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const MINI = `ibx_01JZ${"0".repeat(20)}A1`;
const question = (prompt: string, lines = "") => `:::question\n${prompt}\n${lines ? `\n${lines}\n` : ""}\n- [ ] Yes\n- [ ] No\n:::`;

function computer(on = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-priority-ranking-")));
  roots.push(root);
  let clock = Date.parse("2026-12-20T10:00:00.000Z");
  const store = InboxStore.open(root, { now: () => new Date((clock += 60_000)) });
  const project = store.ensureProject({ name: "api", root: join(root, "api") });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, rankingOn: () => on } as unknown as InboxMcpContext;
  const call = async (tool: string, input: Record<string, unknown>) => {
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const result = await tools[tool]!.handler({ agent_session: "ses_a", ...input }, {});
    expect(result.isError).toBeUndefined();
    return { text: result.content.map((c) => c.text).join("\n"), structured: result.structuredContent! };
  };
  const send = async (subject: string, priority?: unknown, body = question(`${subject}?`), extra: Record<string, unknown> = {}) =>
    (await call("send_message", { project_path: project.root, agent_host: "claude-code", agent_name: "Claude Code", subject, body, ...(priority === undefined ? {} : { priority }), ...extra })).structured.thread_id as string;
  const list = async () => (await call("read_thread", { priority_list: true })).structured.priority as (InboxRankedThread & { machine?: { id: string } })[];
  const names = async () => (await list()).map((r) => r.name);
  const answer = (thread: string) => {
    const q = store.questionsOf(thread)[0]!;
    const saved = store.savePicks(thread, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Yes"] } }]);
    store.sendReply(thread, { idempotency_key: `r-${thread}`, questions: [{ key: q.key, revision: saved[0]!.revision }] });
  };
  return { root, store, context, call, send, list, names, answer };
}

test("the person's own first, then urgency, how much it blocks, and age", async () => {
  const c = computer();
  await c.send("old high", { why: "w", urgency: "high", blocks: ["a"] });
  await c.send("new high", { why: "w", urgency: "high", blocks: ["a"] });
  await c.send("wide high", { why: "w", urgency: "high" }, question("wide?", "Holds up: b; c; B"));
  await c.send("urgent", { why: "w", urgency: "urgent" });
  const pinned = await c.send("pinned");
  c.store.setPriority(pinned, true);
  expect(await c.names()).toEqual(["pinned", "urgent", "wide high", "old high", "new high"]);
  expect((await c.list())[2]!.blocks).toEqual(["b", "c"]);
});

test("an agent that re-ranks another's item keeps the reasons it leaves out, and every agent reads them", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "Bob's agent waits for this answer", urgency: "medium", blocks: ["Codex docs"], blocked_by: ["the audit"] });
  const since = (await c.list())[0]!.since;
  c.store.rankPriority(thread, checkPriorityItem({ urgency: "urgent" }), { host: "codex", session: "ses_b", name: "Codex" });
  expect((await c.list())[0]).toMatchObject({ why: "Bob's agent waits for this answer", urgency: "urgent", blocks: ["Codex docs"], blocked_by: ["the audit"], since, by: { name: "Codex" } });
  expect((await c.call("read_thread", { priority_list: true, agent_session: "ses_c" })).text).toContain("Why: Bob's agent waits for this answer\n   Blocks: Codex docs\n   Blocked by: the audit");
  c.store.rankPriority(thread, checkPriorityItem({ blocks: [] }));
  expect((await c.list())[0]!.blocks).toEqual([]);
});

test("an agent never undoes the person's pin, nor puts back what they took out until something new waits", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "w", urgency: "low" });
  c.store.setPriority(thread, true);
  await c.call("send_message", { reply_to: thread, body: "Never mind.", priority: false });
  expect(await c.list()).toMatchObject([{ thread_id: thread, pinned: true, why: null }]);

  c.store.setPriority(thread, false);
  await c.call("send_message", { reply_to: thread, body: question("Again?"), priority: { why: "w", urgency: "high" } });
  const before = c.store.setPriority(thread, false);
  expect(await c.list()).toEqual([]);
  c.store.restorePriority(thread, before);
  expect(await c.names()).toEqual(["release"]);
  c.store.setPriority(thread, false);
  expect(() => c.store.rankPriority(thread, { urgency: "urgent" })).toThrow("took this thread out");
  await c.call("send_message", { reply_to: thread, body: question("Something new?"), priority: { why: "new", urgency: "high" } });
  expect((await c.list()).map((r) => r.why)).toEqual(["new"]);
});

test("an item leaves when answered, when the question is withdrawn, or when all it blocks is done; not when re-asked", async () => {
  const c = computer();
  const answered = await c.send("answered", { why: "w", urgency: "high" });
  const plain = await c.send("no question", { why: "w", urgency: "high" }, "Please look at the draft.");
  const reasked = await c.send("reasked", { why: "w", urgency: "high" });
  const waiting = await c.send("waiting work", undefined, "Working.");
  await c.send("unblocked", { why: "w", urgency: "high", blocks: [waiting] });
  expect(await c.names()).toHaveLength(4);

  c.answer(answered);
  expect(await c.names()).not.toContain("answered");
  c.store.sendReply(plain, { words: "Looks right.", idempotency_key: "plain" });
  expect(await c.names()).not.toContain("no question");
  c.store.resolveThread(waiting, true);
  expect(await c.names()).toEqual(["reasked"]);

  const old = c.store.questionsOf(reasked)[0]!;
  await c.call("send_message", { reply_to: reasked, body: question("Better words?"), supersedes: [`${reasked}/${old.key}`] });
  expect(await c.names()).toEqual(["reasked"]);
  const now = c.store.thread(reasked)!.messages.flatMap((m) => c.store.questionsOf(m.id)).find((q) => q.state === "open")!;
  await c.call("send_message", { reply_to: reasked, body: "Solved it myself.", supersedes: [`${now.message_id}/${now.key}`] });
  expect(await c.names()).toEqual([]);
});

test("a linked computer's thread: the item is written there, never as the person's own, and both lists show it in one order", async () => {
  const here = computer();
  const mini = computer(false);
  const thread = await mini.send("on mini");
  await here.send("here", { why: "w", urgency: "medium" });

  const marks = ["agent-search", "priority-items", "tag-across"];
  const held: Record<string, unknown>[] = [];
  const deps = {
    placeOf: async () => ({ machine: MINI, thread_id: thread }),
    nameOf: () => "Mini",
    takes: () => true,
    ranks: { on: () => true, takes: () => marks.includes("priority-items"), whole: () => true, itemOf: async () => null },
    heldWrite: () => null,
    dismissHeld: () => {},
    holdWrite: async (_machine: string, _route: string, body: Record<string, any>) => {
      held.push(body.args);
      return { state: "delivered", answer: await farSendMessage(mini.context, { machine: MINI, machine_name: "Studio", session: "ses_a", host: "claude-code", name: "Claude Code", args: body.args }) };
    },
  } as unknown as FarReplyDeps;
  const reply = (priority: unknown, key: string) => farAgentReply(deps, { body: "Still waiting on this.", reply_to: thread, agent_session: "ses_a", idempotency_key: key, priority }, async () => "", undefined);

  await reply({ why: "the release", urgency: "urgent" }, "k1");
  expect(mini.store.priorities().threads).toEqual([]);
  expect(here.store.priorityRanking().map((r) => r.name)).toEqual(["here"]);

  const peer = { id: MINI, state: "online", list: { rows: [], marks }, request: (_route: string, search: string) => agentThreadsDoorAnswer({ store: mini.store }, new URL(`http://door/agent-threads${search}`)) } as unknown as PeerLink;
  const find = createMachineAgentFind({ peers: () => [peer], nameOf: () => "Mini" });
  here.context.findOnMachines = () => find;
  expect((await here.list()).map((r) => [r.name, r.machine?.id ?? null, r.why])).toEqual([["on mini", MINI, "the release"], ["here", null, "w"]]);

  mini.store.setPriority(thread, true);
  await reply(false, "k2");
  expect(mini.store.priorities().threads.map((e) => e.thread_id)).toEqual([thread]);

  marks.splice(1, 1);
  const older = await reply({ why: "w", urgency: "high" }, "k3");
  expect(older!.text).toContain("Mini, which holds this thread, does not keep one yet.");
  expect(held.at(-1)).not.toHaveProperty("priority");
});

test("a re-rank on an older linked computer sends every field, and nothing when its item cannot be read; a current one is sent what was given", async () => {
  const here = computer();
  const mini = computer(false);
  const thread = await mini.send("release");
  const item = () => mini.store.priorityRanking()[0]!;
  const first = { why: "Codex waits for the answer", urgency: "high" as const, blocks: ["Codex docs", "the site"], blocked_by: ["the audit"] };
  mini.store.rankPriority(thread, first, { session: "ses_b", name: "Codex" });

  // 0.29.51: what a re-rank leaves out goes back to its default, and an `off` takes any agent's item.
  const now = { rank: mini.store.rankPriority.bind(mini.store), unrank: mini.store.unrankPriority.bind(mini.store) };
  const age = (older: boolean) => {
    mini.store.rankPriority = older ? (id, input, by, message) => now.rank(id, { why: "release?", urgency: "medium", blocks: [], blocked_by: [], ...input }, by, message) : now.rank;
    mini.store.unrankPriority = older ? (id) => now.unrank(id) : now.unrank;
  };
  const sent: Record<string, any>[] = [];
  let away = false;
  const link = (marks: string[]) =>
    ({ id: MINI, state: away ? "offline" : "online", list: { rows: [{ thread_id: thread }], marks }, request: (_route: string, search: string) => agentThreadsDoorAnswer({ store: mini.store }, new URL(`http://door/agent-threads${search}`)) }) as unknown as PeerLink;
  const reply = (marks: string[], priority: unknown) => {
    const machines = {
      peerLinks: () => [link(marks)],
      nameOf: () => "Mini",
      heldWrite: () => null,
      dismissHeld: () => {},
      agentFind: createMachineAgentFind({ peers: () => [link(marks)], nameOf: () => "Mini" }),
      holdWrite: async (_machine: string, _route: string, body: Record<string, any>) => {
        sent.push(body.args);
        return { state: "delivered", answer: await farSendMessage(mini.context, { machine: MINI, machine_name: "Studio", session: "ses_a", host: "claude-code", name: "Claude Code", args: body.args }) };
      },
    };
    const deps = farReplyDeps(machines as never, { placeOf: () => null }, here.store.dir, () => true);
    return farAgentReply(deps, { body: "Still waiting.", reply_to: thread, agent_session: "ses_a", idempotency_key: `k${sent.length}`, priority }, async () => "", undefined);
  };
  const older = ["priority", "priority-items", "tag-across"];
  const again = { why: "Two agents wait now", urgency: "urgent" };

  age(true);
  await reply(older, again);
  expect(item()).toMatchObject({ ...first, ...again, by: { session: "ses_a" } });
  now.rank(thread, first, { session: "ses_b", name: "Codex" });
  expect((await reply(older, false))!.text).toContain("another agent's, not yours");
  expect(item()).toMatchObject(first);
  away = true;
  const unread = await reply(older, again);
  expect(unread!.text).toContain("could not be read");
  expect(sent.at(-1)).not.toHaveProperty("priority");
  expect(item()).toMatchObject(first);

  away = false;
  age(false);
  await reply([...older, "ranking"], again);
  expect(sent.at(-1)!.priority).toEqual(again);
  expect(item()).toMatchObject({ ...first, ...again });
});

test("an agent takes back only its own item, also after another re-ranked it; the person takes out any", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "mine", urgency: "high" });
  const other = { reply_to: thread, body: "Not needed now.", agent_session: "ses_b", agent_name: "Codex" };
  const refused = await c.call("send_message", { ...other, priority: false });
  expect(refused.text).toContain("another agent's, not yours");
  expect(refused.structured.priority).toBeUndefined();
  await c.call("send_message", { ...other, priority: { urgency: "urgent" } });
  expect((await c.call("send_message", { ...other, priority: false })).text).toContain("another agent's, not yours");
  expect(await c.list()).toMatchObject([{ why: "mine", urgency: "urgent", by: { session: "ses_b" } }]);

  expect((await c.call("send_message", { reply_to: thread, body: "Done.", priority: false })).text).toContain("Your item is out of the Priority list.");
  expect(await c.list()).toEqual([]);
  await c.call("send_message", { reply_to: thread, body: question("And now?"), priority: { why: "again" } });
  c.store.setPriority(thread, false);
  expect(await c.list()).toEqual([]);
});

test("an agent whose ranking is off takes out only a plain mark: another's rank stays, its result says so, and its owner may re-rank", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "mine", urgency: "high" });
  const off = async () => {
    const answer = await farSendMessage(c.context, { machine: MINI, machine_name: "Mini", session: "ses_b", host: "codex", name: "Codex", args: { reply_to: thread, body: "Not needed now.", priority: false } });
    return JSON.stringify(answer);
  };
  const kept = await off();
  expect(kept).toContain("Still in the Priority list");
  expect(kept).not.toContain("Out of the person's Priority");
  expect(await c.list()).toMatchObject([{ why: "mine", by: { session: "ses_a" } }]);
  expect((await c.call("send_message", { reply_to: thread, body: "Two wait now.", priority: { why: "two wait", urgency: "urgent" } })).text).toContain("In the Priority list, place 1");

  await c.call("send_message", { reply_to: thread, body: "Done.", priority: false });
  expect(await off()).toContain("Out of the person's Priority");
});

test("a mark an agent made before the ranking is a pin of nobody known: taking an item back says it stays", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "mine" });
  applyAgentPriority(c.store, thread, true);
  expect((await c.call("send_message", { reply_to: thread, body: "Done.", priority: false })).text).toContain("Your item is out of the Priority list. The thread is still pinned there");
  expect((await c.list())[0]).not.toHaveProperty("by_person");
  c.store.setPriority(thread, false);
  c.store.setPriority(thread, true);
  expect((await c.list())[0]).toMatchObject({ pinned: true, by_person: true });
  expect(InboxStore.open(c.root).priorityRanking()[0]).toMatchObject({ pinned: true, by_person: true });
});

test("with every thread out of memory, an unrelated message costs no thread read; a line in a ranked or named one is seen", async () => {
  const c = computer();
  const named = await c.send("named", undefined, "Working.");
  const ranked: string[] = [];
  for (let i = 0; i < 20; i++) ranked.push(await c.send(`ranked ${i}`, { why: "w", urgency: "high", blocks: i === 0 ? [named] : [] }));
  c.store.setPriority(await c.send("pinned", undefined, "Look."), true);
  const elsewhere = await c.send("elsewhere", undefined, "Working.");
  const { cache } = c.store.kept();
  expect(c.store.priorityRanking()).toHaveLength(21);

  await c.call("send_message", { reply_to: elsewhere, body: "Still working." });
  c.store.sweepThreads({ pressure: true });
  const before = cache.stats().reads;
  expect(c.store.priorityRanking()).toHaveLength(21);
  expect(cache.stats().reads - before).toBe(0);

  c.answer(ranked[1]!);
  c.store.resolveThread(named, true);
  expect(c.store.priorityRanking().map((r) => r.thread_id)).not.toContain(ranked[0]);
  expect(c.store.priorityRanking()).toHaveLength(19);
});

test("a file from before items keeps the person's Priority, and items survive a restart", async () => {
  const c = computer();
  const pinned = await c.send("pinned");
  const ranked = await c.send("ranked");
  const file = join(c.root, "inbox", "priority.json");
  writeFileSync(file, JSON.stringify({ v: 1, threads: [{ thread_id: pinned, at: "2026-12-01T00:00:00.000Z" }], off: [] }));
  const store = InboxStore.open(c.root);
  expect(store.priorityRanking().map((r) => [r.name, r.pinned])).toEqual([["pinned", true]]);
  store.rankPriority(ranked, { why: "w", urgency: "high" });
  expect(JSON.parse(readFileSync(file, "utf8")).threads).toEqual([{ thread_id: pinned, at: "2026-12-01T00:00:00.000Z" }]);
  expect(InboxStore.open(c.root).priorityRanking().map((r) => r.name)).toEqual(["pinned", "ranked"]);
});

test("switched off, agents are offered neither the item nor the list", async () => {
  const offered = async (on: boolean) => {
    const handler = createMcpHandler(() => createInboxMcpServer(computer(on).context), { legacy: "stateless" });
    const response = await handler.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));
    return JSON.stringify(mcpAnswerOfResponse(response.status, await response.text())!.result);
  };
  for (const word of ["priority_list", "blocked_by"]) {
    expect(await offered(true)).toContain(word);
    expect(await offered(false)).not.toContain(word);
  }
});
