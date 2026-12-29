/**
 * Whose agent a thread is for its coordinator (inbox-thread-agent.ts), over a real store: the cases the two real
 * Inboxes of inbox-coordinator-tell.test.ts do not reach. What regresses: words sent to an agent the person removed, to
 * a session that ended and was replaced, to the app's own id of an agent T3 Code or Orca runs, to another agent because
 * the thread's own never named its host, or back to the coordinator under an id its conversation had before.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { joinSwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { createInboxThreadAgents, type ThreadAgentDeps } from "./inbox-thread-agent";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world(extra: Partial<ThreadAgentDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-thread-agent-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "ledger", root: dir });
  const says = (session: string, reply_to?: string, host: string | null = "codex") =>
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session, name: session }, body: `From ${session}.`, wakes: true, ...(reply_to ? { reply_to } : {}) } as never).message.id;
  const agents = createInboxThreadAgents({ store, appWriter: () => null, continues: () => [], there: () => true, selfId: () => "here", ...extra });
  return { store, project, says, agents };
}

test("the agent that took over from one that ended has the thread, whoever writes after it", () => {
  const { store, says, agents } = world();
  const thread = says("first");
  store.sendReply(thread, { words: "Go on.", questions: [], idempotency_key: "k", to: { host: "codex", session: "second" }, took_over: true } as never);
  says("reviewer", thread);
  expect([agents.now(thread)?.session, store.threadOwner(thread)?.session]).toEqual(["second", "reviewer"]);
});

test("an agent the person removed from the thread has it no more", () => {
  const { store, says, agents } = world();
  const thread = says("author");
  says("reviewer", thread);
  store.removeFromThread(thread, "author");
  expect(agents.now(thread)?.session).toBe("reviewer");
});

test("an agent T3 Code or Orca runs goes by the session it writes as", () => {
  const { store, project, says, agents } = world({ appWriter: () => ({ host: "codex", session: "writes-as" }) });
  const thread = store.startPersonThread({ project_id: project.id, body: "Fix it.", to: { host: "t3-code", session: "t3-thread" }, idempotency_key: "k" }).message.id;
  says("reviewer", thread);
  expect(agents.now(thread)).toEqual({ host: "codex", session: "writes-as" });
});

test("a tell to an agent that never named its host answers that agent's message, not the last one in the thread", () => {
  const { store, says } = world();
  const thread = says("author", undefined, null);
  says("reviewer", thread);
  const note = store.tellAsCoordinator(thread, { body: "Go on.", to: null, answers: "author", coordinator_note: { coordinator: "c", name: "Coordinator", host: null, kind: "tell" } })!;
  expect(note.reply_to).toBe(thread);
});

test("the coordinator is itself under an id its conversation had before, and a session that ended says so", () => {
  const { says, agents } = world({ continues: (session) => (session === "now" ? ["before"] : []), there: (_thread, session) => session !== "gone" });
  const thread = says("before");
  says("gone", thread);
  expect(agents.isMe("before", "now")).toBe(true);
  expect(agents.others(thread, "now").map((one) => one.name)).toEqual(["gone"]);
  expect([agents.ended(thread, "gone"), agents.ended(thread, "before")]).toEqual([true, false]);
});

test("the thread's agents go by the names it keeps: by what each had before too, and never by one another agent holds", () => {
  const { store, project, agents } = world();
  const says = (session: string, reply_to?: string) =>
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: `From ${session}.`, wakes: true, ...(reply_to ? { reply_to } : {}) } as never).message.id;
  const thread = says("first");
  store.sendReply(thread, { words: "Go.", questions: [], idempotency_key: "a", to: { host: "claude-code", session: "a" } } as never);
  says("b", thread);
  says("a", thread);
  store.removeFromThread(thread, "a");
  expect(agents.others(thread, "first")).toEqual([{ host: "claude-code", session: "b", name: "Claude Code 3" }]);
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: "b", host: "claude-code", name: null }, { as: "Reviewer" });
  expect(agents.others(thread, "first")).toEqual([{ host: "claude-code", session: "b", name: "Reviewer", also: ["Claude Code 3"] }]);
});

test("a name two sessions share is the live one's, both when both are, else the last to write's", () => {
  const { store, says, agents } = world();
  const thread = says("first");
  for (const session of ["second", "branch"]) says(session, thread);
  store.writeAgentNames(thread, [{ session: "first", name: "Claude Code" }, { session: "second", name: "Claude Code 2" }, { session: "branch", name: "Claude Code" }]);
  const meant = (live: string[], linked = false) => {
    store.setDeliveryPresence({ connection: () => null, askerLive: (session: string) => live.includes(session), standsInFor: (session: string) => (linked && session === "branch" ? ["first"] : []) } as never);
    return agents.others(thread, "second").map((one) => one.session);
  };
  expect([meant(["first"]), meant(["branch"]), meant(["first", "branch"]), meant(["first", "branch"], true), meant([])]).toEqual([["first"], ["branch"], ["first", "branch"], ["branch"], ["branch"]]);
  says("first", thread);
  expect(meant([])).toEqual(["first"]);
});
