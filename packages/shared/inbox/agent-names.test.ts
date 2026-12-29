/**
 * One name per agent in a thread, kept with it. The failures these guard: a name that passes to another agent (words
 * meant for one reach the other), an older thread's agent renamed when a new one starts, two agents of one name after
 * two Sends at once, and a swarm that tells an agent another name than the thread shows.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { namesOfOlder } from "./agent-names";
import { InboxStore } from "./store";
import { joinSwarm, proposeSwarm, saySwarm, startSwarm, swarmWire } from "./swarm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const claude = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: "claude-code", session, name: null });

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-names-"));
  roots.push(dir);
  const open = () => InboxStore.open(dir, { now: () => new Date() });
  const store = open();
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: claude("first"), body: "The plan.", subject: "Pricing" }).message.id;
  let n = 0;
  const from = (session: string, at = store) => at.sendMessage({ project_id: project.id, author: claude(session), body: `Note ${(n += 1)}.`, reply_to: thread });
  /** One new agent of a reply, as inbox-reply-starts.ts writes it. */
  const start = (label: string, session: string, at = store) =>
    at.sendReply(thread, { words: "Go.", questions: [], idempotency_key: `start-${session}`, to: { host: "claude-code", session: `launch:${session}` }, launch: { id: session, agent: "claude-code" } as never, started_with: { reply: thread, label } }).reply;
  return { dir, open, store, project, thread, from, start };
}
const names = (store: InboxStore, thread: string) => Object.fromEntries((store.windowThread(thread)!.messages[0]!.agent_names ?? []).map((one) => [one.session, one.name]));

/** The thread as an Inbox from before names were kept left it on disk. */
function older(dir: string) {
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl"))) {
    const path = join(dir, file);
    writeFileSync(path, readFileSync(path, "utf8").split("\n").map((line) => {
      if (!line.includes('"agent_names"')) return line;
      const { record, ...rest } = JSON.parse(line);
      delete record.agent_names;
      return JSON.stringify({ ...rest, record });
    }).join("\n"));
  }
}

test("two Sends at once that ask for one name: each agent has its own, on every read and after a restart", () => {
  const { store, thread, start, from, open } = world();
  start("New Claude Code 2", "a");
  start("New Claude Code 2", "b");
  const want = { first: "Claude Code", "launch:a": "Claude Code 2", "launch:b": "Claude Code 3" };
  expect(names(store, thread)).toEqual(want);
  from("late");
  expect(names(open(), thread)).toEqual({ ...want, late: "Claude Code 4" });
});

test("a thread with one agent keeps nothing, and its agent's name is not free", () => {
  const { store, thread, from, start } = world();
  from("first");
  expect(store.message(thread)!.agent_names).toBeUndefined();
  expect(names(store, thread)).toEqual({});
  start("New Claude Code", "a");
  expect(names(store, thread)).toEqual({ first: "Claude Code", "launch:a": "Claude Code 2" });
  // An agent's read of the thread is as it was.
  expect(store.thread(thread, true)!.messages.some((m) => "agent_names" in m)).toBe(false);
});

test("an older thread is read as it was numbered, nothing is written by reading it, and its agents keep those names when one starts", () => {
  const { dir, open, thread, from, start } = world();
  from("second");
  older(dir);
  const now = open();
  expect(now.message(thread)!.agent_names).toBeUndefined();
  expect(names(now, thread)).toEqual({ first: "Claude Code", second: "Claude Code 2" });
  expect(now.message(thread)!.agent_names).toBeUndefined();
  start("New Claude Code", "a", now);
  const want = { first: "Claude Code", second: "Claude Code 2", "launch:a": "Claude Code 3" };
  expect(names(now, thread)).toEqual(want);
  expect(names(open(), thread)).toEqual(want);
});

test("an older thread's agent that moved to another folder is named by where it wrote last, as the window numbered it", () => {
  const at = { project: "harbor", folderOf: () => undefined };
  const wrote = (session: string, from?: string) => ({ author: claude(session), ...(from ? { from_project: { name: from, root: `/work/${from}` } } : {}) }) as never;
  const read = (...messages: never[]) => namesOfOlder(messages, at).map((one) => one.name);
  expect(read(wrote("a"), wrote("b"), wrote("b", "spaces"))).toEqual(["Claude Code (harbor)", "Claude Code (spaces)"]);
  expect(read(wrote("a"), wrote("b", "spaces"), wrote("b"))).toEqual(["Claude Code", "Claude Code 2"]);
});

test("a started agent's name goes with it to its session, and to the one in its place when its conversation is lost", () => {
  const { store, thread, start } = world();
  const message = start("New Claude Code 2", "a");
  store.settleLaunch(message.id, { to: { host: "claude-code", session: "ses_a" }, session_ref: "ref" } as never);
  expect(names(store, thread)).toEqual({ first: "Claude Code", ses_a: "Claude Code 2" });
  store.settleLaunch(message.id, { to: { host: "claude-code", session: "ses_b" }, session_ref: "ref", lost: true } as never);
  expect(names(store, thread)).toEqual({ first: "Claude Code", ses_a: "Claude Code 2", ses_b: "Claude Code 2" });
});

test("a swarm tells each agent the name the thread shows, whoever joins first; a name it had still reaches it, and no other can take it", () => {
  const { store, thread, start, from } = world();
  start("New Claude Code 2", "a");
  start("New Claude Code 3", "b");
  startSwarm(store, thread);
  const join = (session: string, as?: string) => joinSwarm(store, thread, { session, host: "claude-code", name: null }, { as }).member.name;
  expect([join("launch:b"), join("first"), join("launch:a")]).toEqual(["Claude Code 3", "Claude Code", "Claude Code 2"]);
  expect(join("launch:a", "Reviewer")).toBe("Reviewer");
  expect(names(store, thread)).toEqual({ first: "Claude Code", "launch:a": "Reviewer", "launch:b": "Claude Code 3" });
  const me = { session: "first", host: "claude-code", name: null };
  expect(saySwarm(store, thread, me, "Stop.", "Claude Code 2").message.tags!.map((tag) => tag.session)).toEqual(["launch:a"]);
  expect(() => join("launch:b", "Claude Code 2")).toThrow();
  // From a linked computer: named here, and told that name.
  expect(joinSwarm(store, thread, { session: "far", host: "claude-code", name: null, machine: "ibx_01KAZ0000000000000000000PI", machine_name: "Mac mini" }).member.name).toBe("Claude Code 4");
  from("late");
  expect(names(store, thread).late).toBe("Claude Code 5");
  // One line for it in the plan, under whichever of its names.
  proposeSwarm(store, thread, me, "- Claude Code 2: the page");
  expect(proposeSwarm(store, thread, me, "- Reviewer: the page and its test").plan.parts).toHaveLength(1);
  expect(swarmWire(store, thread, () => null)!.members.find((m) => m.session === "launch:a")).toMatchObject({ name: "Reviewer", was: ["Claude Code 2"] });
});

test("an older swarm's members keep the names they were told; another agent that had one takes a free one", () => {
  const { dir, open, store, thread, from } = world();
  from("second");
  startSwarm(store, thread);
  // An older Inbox numbered by who joined first.
  const swarm = store.swarmOf(thread)!;
  const member = (session: string, name: string) => ({ session, host: "claude-code", name, joined_at: "2026-12-01T10:00:00.000Z", doing: null });
  store.writeSwarm({ ...swarm, members: [member("second", "Claude Code"), member("third", "Claude Code 2")] });
  older(dir);
  const now = open();
  expect(names(now, thread)).toEqual({ second: "Claude Code", third: "Claude Code 2", first: "Claude Code 3" });
  expect(joinSwarm(now, thread, { session: "first", host: "claude-code", name: null }).member.name).toBe("Claude Code 3");
});

test("agents an older Inbox let in while names were kept are named oldest first, and those names stay", () => {
  const { store, open, thread, from, start } = world();
  start("New Claude Code 2", "a");
  const kept = store.message(thread)!.agent_names;
  for (const session of ["x", "y"]) from(session);
  // The older Inbox wrote both with no name.
  store.writeAgentNames(thread, kept!);
  const want = { first: "Claude Code", "launch:a": "Claude Code 2", x: "Claude Code 3", y: "Claude Code 4" };
  const now = open();
  expect(names(now, thread)).toEqual(want);
  from("late", now);
  expect(names(now, thread)).toEqual({ ...want, late: "Claude Code 5" });
  expect(names(open(), thread)).toEqual({ ...want, late: "Claude Code 5" });
});

test("a conversation that goes on under a new session id is one agent: its name goes on with it, a rename is both ids', and it stays once the link is gone", () => {
  const { store, open, thread, from, start } = world();
  from("second");
  const came = (at: InboxStore) => at.setDeliveryPresence({ connection: () => null, askerLive: () => true, standsInFor: (session: string) => (session === "resumed" ? ["first"] : []) } as never);
  came(store);
  from("resumed");
  const want = { first: "Claude Code", second: "Claude Code 2", resumed: "Claude Code" };
  expect(names(store, thread)).toEqual(want);
  const later = open();
  expect(names(later, thread)).toEqual(want);
  start("New Claude Code 3", "a", later);
  expect(names(later, thread)["launch:a"]).toBe("Claude Code 3");
  startSwarm(later, thread);
  expect(joinSwarm(later, thread, { session: "resumed", host: "claude-code", name: null }, { as: "Reviewer" }).member.name).toBe("Reviewer");
  expect(names(later, thread)).toMatchObject({ first: "Reviewer", resumed: "Reviewer", second: "Claude Code 2" });
});

test("an older thread's third agent keeps its number whoever is live: a continued session comes, goes, and the thread is written to", () => {
  for (const saved of [true, false]) {
    const { dir, open, store, thread, from } = world();
    from("resumed");
    from("other");
    if (saved) older(dir);
    const kept = store.message(thread)!.agent_names!.filter((one) => one.session === "first");
    const now = open();
    if (!saved) now.writeAgentNames(thread, kept);
    let linked = false;
    now.setDeliveryPresence({ connection: () => null, askerLive: () => false, rootOf: (session: string) => (linked && session === "resumed" ? "/work/spaces" : null), standsInFor: (session: string) => (linked && session === "resumed" ? ["first"] : []) } as never);
    const read = () => names(now, thread);
    expect(read()).toEqual({ first: "Claude Code", resumed: "Claude Code 2", other: "Claude Code 3" });
    linked = true;
    expect(read()).toEqual({ first: "Claude Code", resumed: "Claude Code", other: "Claude Code 3" });
    from("late", now);
    linked = false;
    // The number the continued one holds is nobody else's.
    expect(read()).toEqual({ first: "Claude Code", resumed: "Claude Code", other: "Claude Code 3", late: "Claude Code 4" });
  }
});

test("a swarm's words for a name two sessions share go to the live one, and to nobody when both are", () => {
  const { store, thread, from } = world();
  from("second");
  let live = ["branch"];
  store.setDeliveryPresence({ connection: () => null, askerLive: (session: string) => live.includes(session), standsInFor: (session: string) => (session === "branch" && !live.includes("first") ? ["first"] : []) } as never);
  from("branch");
  startSwarm(store, thread);
  for (const session of ["first", "second", "branch"]) joinSwarm(store, thread, { session, host: "claude-code", name: null });
  const say = (to: string) => saySwarm(store, thread, { session: "second", host: "claude-code", name: null }, "Stop.", to).message.tags!.map((tag) => tag.session);
  expect(say("Claude Code")).toEqual(["branch"]);
  live = ["first"];
  expect(say("Claude Code")).toEqual(["first"]);
  live = ["first", "branch"];
  expect(() => say("Claude Code")).toThrow(/first, branch/);
  expect(say("branch")).toEqual(["branch"]);
});

test("a thread's only agent resumed under a new id is still its only agent", () => {
  const { store, open, thread, from } = world();
  store.setDeliveryPresence({ connection: () => null, askerLive: () => true, standsInFor: (session: string) => (session === "resumed" ? ["first"] : []) } as never);
  from("resumed");
  const later = open();
  from("other", later);
  expect(names(later, thread)).toEqual({ first: "Claude Code", resumed: "Claude Code", other: "Claude Code 2" });
});
