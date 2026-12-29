/**
 * The Priority ranking (inbox-mcp-priority.ts, shared/inbox/priority.ts), through the agents' own tools over real
 * stores. What regresses: the order; an agent's item above, or undoing, the person's choice; an item that lingers after
 * its answer; an item for a linked computer's thread kept here, or taken there as the person's own; an older file lost;
 * a re-rank on an older computer dropping what it left out; an agent taking back another's item; a message anywhere
 * reading every ranked thread from disk again; work held up that no agent is told it may rank, or a send nagged about it
 * when nothing is held up, it is ranked, or it was told before.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxRankedThread } from "@plannotator/core/inbox-types";
import { checkPriorityItem, inboxNotRankedText } from "@plannotator/shared/inbox/priority";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { agentThreadsDoorAnswer } from "./inbox-far-find";
import { farSendMessage } from "./inbox-far-send";
import { createMachineAgentFind } from "./inbox-machine-agent-find";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { farAgentReply, farReplyDeps, type FarReplyDeps } from "./inbox-mcp-far-reply";
import type { PeerLink } from "./inbox-peer-link";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const MINI = `ibx_01JZ${"0".repeat(20)}A1`;
const question = (prompt: string, lines = "") => `:::question\n${prompt}\n${lines ? `\n${lines}\n` : ""}\n- [ ] Yes\n- [ ] No\n:::`;

function computer() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-priority-ranking-")));
  roots.push(root);
  let clock = Date.parse("2026-12-20T10:00:00.000Z");
  const store = InboxStore.open(root, { now: () => new Date((clock += 60_000)) });
  const project = store.ensureProject({ name: "api", root: join(root, "api") });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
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

test("urgency, how much it blocks, and age", async () => {
  const c = computer();
  await c.send("old high", { why: "w", urgency: "high", blocks: ["a"] });
  await c.send("new high", { why: "w", urgency: "high", blocks: ["a"] });
  await c.send("wide high", { why: "w", urgency: "high" }, question("wide?", "Holds up: b; c; B"));
  await c.send("urgent", { why: "w", urgency: "urgent" });
  expect(await c.names()).toEqual(["urgent", "wide high", "old high", "new high"]);
  expect((await c.list())[1]!.blocks).toEqual(["b", "c"]);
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

test("an agent never puts back what they took out until something new waits", async () => {
  const c = computer();
  const thread = await c.send("release", { why: "w", urgency: "low" });
  expect(await c.list()).toMatchObject([{ thread_id: thread, urgency: "low" }]);
  await c.call("send_message", { reply_to: thread, body: "Never mind.", priority: false });
  expect(await c.list()).toEqual([]);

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
  const mini = computer();
  const thread = await mini.send("on mini");
  await here.send("here", { why: "w", urgency: "medium" });

  const marks = ["agent-search", "priority-items", "tag-across"];
  const held: Record<string, unknown>[] = [];
  const deps = {
    placeOf: async () => ({ machine: MINI, thread_id: thread }),
    nameOf: () => "Mini",
    takes: () => true,
    ranks: { takes: () => marks.includes("priority-items"), whole: () => true, itemOf: async () => null },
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

  await reply(false, "k2");
  expect(mini.store.priorityRanking()).toEqual([]);

  marks.splice(1, 1);
  const older = await reply({ why: "w", urgency: "high" }, "k3");
  expect(older!.text).toContain("Mini, which holds this thread, does not keep one yet.");
  expect(held.at(-1)).not.toHaveProperty("priority");
});

test("a re-rank on an older linked computer sends every field, and nothing when its item cannot be read; a current one is sent what was given", async () => {
  const here = computer();
  const mini = computer();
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
    const deps = farReplyDeps(machines as never, { placeOf: () => null }, here.store.dir);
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

test("marks of every kind rank nothing; a marked thread an agent ranked sits by its reasons, and Remove with its Undo works on it", async () => {
  const c = computer();
  const ids = await Promise.all(["person", "command", "unknown"].map((name) => c.send(name)));
  const both = await c.send("both", { why: "w", urgency: "low" });
  await c.send("urgent", { why: "w", urgency: "urgent" });
  const at = "2026-12-01T00:00:00.000Z";
  const file = join(c.root, "inbox", "priority.json");
  const threads = [{ thread_id: ids[0], at, by_person: true }, { thread_id: ids[1], at, by: { host: "codex", session: "ses_b" } }, { thread_id: ids[2], at }, { thread_id: both, at }];
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), threads }));
  const store = InboxStore.open(c.root);
  const names = () => store.priorityRanking().map((r) => r.name);
  expect(names()).toEqual(["urgent", "both"]);
  expect(JSON.parse(readFileSync(file, "utf8")).threads).toEqual(threads);
  const before = store.setPriority(both, false);
  expect(names()).toEqual(["urgent"]);
  store.restorePriority(both, before);
  expect(names()).toEqual(["urgent", "both"]);
  expect(JSON.parse(readFileSync(file, "utf8")).threads).toEqual(threads);
});

test("a thread the person added: the list says so, an agent ranks it with a reason, and its off leaves it in, on a linked computer's thread too", async () => {
  const c = computer();
  const thread = await c.send("notes", undefined, "Working.");
  c.store.setPriority(thread, true);
  const list = async () => (await c.call("read_thread", { priority_list: true })).text;
  expect(await list()).toContain("added by the person");
  expect((await c.call("send_message", { reply_to: thread, body: "Still working.", priority: { why: "the release waits on it", urgency: "high" } })).text).toContain("In the Priority list, place 1");
  expect(await list()).toContain("Why: the release waits on it");
  const off = "The person added this thread, so it stays in.";
  expect((await c.call("send_message", { reply_to: thread, body: "Done.", priority: false })).text).toContain(off);
  expect(await c.list()).toMatchObject([{ thread_id: thread, why: null, added_by_person: expect.any(String) }]);
  const far = await farSendMessage(c.context, { machine: MINI, machine_name: "Mini", session: "ses_b", host: "codex", name: "Codex", args: { reply_to: thread, body: "Done here too.", priority: false } });
  expect(JSON.stringify(far)).toContain(off);
  expect(await c.names()).toEqual(["notes"]);
});

test("`priority: true` ranks the thread with no details, from an agent here and from a linked computer that sends only that", async () => {
  const c = computer();
  const thread = await c.send("release", true);
  expect(await c.list()).toMatchObject([{ thread_id: thread, urgency: "medium", why: "release?" }]);
  const other = await c.send("docs");
  await farSendMessage(c.context, { machine: MINI, machine_name: "Mini", session: "ses_b", host: "codex", name: "Codex", args: { reply_to: other, body: question("Ship the docs?"), priority: true } });
  expect((await c.names()).sort()).toEqual(["docs", "release"]);
  expect(c.store.priorities().threads).toEqual([]);
});

test("with every thread out of memory, an unrelated message costs no thread read; a line in a ranked or named one is seen", async () => {
  const c = computer();
  const named = await c.send("named", undefined, "Working.");
  const ranked: string[] = [];
  for (let i = 0; i < 20; i++) ranked.push(await c.send(`ranked ${i}`, { why: "w", urgency: "high", blocks: i === 0 ? [named] : [] }));
  const elsewhere = await c.send("elsewhere", undefined, "Working.");
  const added: string[] = [];
  for (let i = 0; i < 20; i++) added.push(await c.send(`added ${i}`, undefined, "Working."));
  for (const id of added) c.store.setPriority(id, true);
  for (const id of added.slice(10)) c.store.resolveThread(id, true);
  const { cache } = c.store.kept();
  expect(c.store.priorityRanking()).toHaveLength(30);

  await c.call("send_message", { reply_to: elsewhere, body: "Still working." });
  c.store.sweepThreads({ pressure: true });
  const before = cache.stats().reads;
  expect(c.store.priorityRanking()).toHaveLength(30);
  expect(cache.stats().reads - before).toBe(0);

  c.answer(ranked[1]!);
  c.store.resolveThread(named, true);
  expect(c.store.priorityRanking().map((r) => r.thread_id)).not.toContain(ranked[0]);
  expect(c.store.priorityRanking()).toHaveLength(28);
});

test("a file from before items: its marks stay in it and rank nothing, and items survive a restart", async () => {
  const c = computer();
  const pinned = await c.send("pinned");
  const ranked = await c.send("ranked");
  const file = join(c.root, "inbox", "priority.json");
  writeFileSync(file, JSON.stringify({ v: 1, threads: [{ thread_id: pinned, at: "2026-12-01T00:00:00.000Z" }], off: [] }));
  const store = InboxStore.open(c.root);
  expect(store.priorityRanking()).toEqual([]);
  store.rankPriority(ranked, { why: "w", urgency: "high" });
  expect(JSON.parse(readFileSync(file, "utf8")).threads).toEqual([{ thread_id: pinned, at: "2026-12-01T00:00:00.000Z" }]);
  expect(InboxStore.open(c.root).priorityRanking().map((r) => r.name)).toEqual(["ranked"]);
});

test("a send that holds up work in a thread nobody ranked says how to rank it, once; no other send does", async () => {
  const c = computer();
  const send = async (body: string, extra: Record<string, unknown> = {}) => {
    const { text, structured } = await c.call("send_message", { project_path: join(c.root, "api"), agent_host: "claude-code", body, ...extra });
    const said = text.includes("isn't ranked in Priority");
    expect(structured.not_ranked).toBe(said ? inboxNotRankedText(structured.thread_id) : undefined);
    if (said) expect(text).toContain(structured.not_ranked);
    return said;
  };
  const holds = question("Which cache?", "Holds up: the docs agent");
  expect(await send(holds, { subject: "one", idempotency_key: "k" })).toBe(true);
  expect(await send(holds, { subject: "one", idempotency_key: "k" })).toBe(false);
  expect(await send(question("Ship?", "Stopped: the release cannot go out"), { subject: "two" })).toBe(true);
  expect(await send(":::action\nApprove the deploy\n\nHolds up: release 2.4\n:::", { subject: "three" })).toBe(true);

  expect(await send(question("Which colour?"), { subject: "four" })).toBe(false);
  expect(await send(question("Which font?", "Holds up: none"), { subject: "five" })).toBe(false);
  expect(await send(holds, { subject: "six", priority: false })).toBe(false);
  const ranked = await c.send("seven", { why: "w", urgency: "high" }, holds);
  expect(await send(question("And this?", "Holds up: the site"), { reply_to: ranked })).toBe(false);

  const thread = await c.send("linked");
  const far = await farSendMessage(c.context, { machine: MINI, machine_name: "Mini", session: "ses_b", host: "codex", name: "Codex", args: { reply_to: thread, body: holds } });
  expect(far.text).toContain(inboxNotRankedText(thread));
});
