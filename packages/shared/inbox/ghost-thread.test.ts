/**
 * The ghost thread of any thread with two or more agents (ghost-thread.ts; docs/agent-guides/inbox-swarm.md, "The ghost
 * thread on any thread with two or more agents"). The failures these guard: a thread with one agent that offers a
 * ghost thread, a second agent that does not make it one, an agent of the thread that is not a member (or an outsider
 * that is), words that wake the wrong agents, the author or the person, words that change the thread's row or count as
 * unread, the Ghost button's count that never goes to zero, the hint handed more than once, and a swarm's own rules
 * (joined members only, its switch) changed by any of it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";
import { GHOST_WORDS, ghostHintDue, ghostWire, sayInGhost, threadGhostMembers } from "./ghost-thread";
import { joinSwarm, startSwarm } from "./swarm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLAUDE: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_claude", name: "Claude Code" };
const CODEX: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "ses_codex", name: "Codex" };
const PI = { host: "pi", session: "ses_pi", name: "Pi" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-ghost-any-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date() });
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const thread = store.sendMessage({ project_id: project.id, author: CLAUDE, body: "Rate limits: the plan.", subject: "Rate limits" }).message.id;
  const second = () => store.sendMessage({ project_id: project.id, author: CODEX, body: "I read the limiter tests.", reply_to: thread }).message.id;
  const pending = (session: string) => store.pendingReplies(session, { tags: true }).map((m) => m.id);
  return { dir, store, project, thread, second, pending };
}

test("one agent: no ghost thread anywhere; the second agent that writes in the thread makes every agent a member", () => {
  const { store, thread, second } = world();
  expect(ghostWire(store, thread)).toBeUndefined();
  expect(() => sayInGhost(store, thread, { session: CLAUDE.session }, "Anyone there?")).toThrow(GHOST_WORDS.fewAgents(thread));
  expect(store.isGhostMember(thread, CLAUDE.session)).toBe(false);
  second();
  expect(ghostWire(store, thread)).toEqual({ ghost_id: null, members: [{ session: CLAUDE.session, host: CLAUDE.host, name: "Claude Code" }, { session: CODEX.session, host: CODEX.host, name: "Codex" }], ghost_unread: 0 });
  expect(store.isGhostMember(thread, CLAUDE.session)).toBe(true);
  expect(store.isGhostMember(thread, CODEX.session)).toBe(true);
  expect(store.isGhostMember(thread, "ses_outsider")).toBe(false);
});

test("an agent the person tagged is a member too, before it ever writes", () => {
  const { store, thread } = world();
  store.writeSwarmAdd(thread, { ...PI, wakes: true }, "Pi, check the 429 body.", "k-tag");
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session, PI.session]);
  expect(store.isGhostMember(thread, PI.session)).toBe(true);
});

test("words to everyone wake every other agent once, never the author, the person or an outsider", () => {
  const { store, thread, second, pending } = world();
  second();
  store.writeSwarmAdd(thread, { ...PI, wakes: true }, "Pi, join in.", "k-pi");
  const said = sayInGhost(store, thread, { session: CLAUDE.session }, "Who owns the 429 copy?").message;
  expect(said.author).toEqual({ kind: "agent", host: CLAUDE.host, session: CLAUDE.session, name: "Claude Code" });
  expect(pending(CODEX.session)).toContain(said.id);
  expect(pending(PI.session)).toContain(said.id);
  expect(pending(CLAUDE.session)).not.toContain(said.id);
  expect(pending("ses_outsider")).toEqual([]);
  expect(store.ghostWaitsFor(said).sort()).toEqual([CODEX.session, PI.session].sort());
  // A connection that does not word tags is never handed it.
  expect(store.pendingReplies(CODEX.session, { tags: false }).map((m) => m.id)).not.toContain(said.id);
});

test("words to one agent wake only that one; a name that is no other agent is refused, nothing written", () => {
  const { store, thread, second, pending } = world();
  second();
  store.writeSwarmAdd(thread, { ...PI, wakes: true }, "Pi, join in.", "k-pi");
  const said = sayInGhost(store, thread, { session: CODEX.session }, "Your tests pass?", "claude code").message;
  expect(store.ghostWaitsFor(said)).toEqual([CLAUDE.session]);
  expect(pending(PI.session)).not.toContain(said.id);
  expect(() => sayInGhost(store, thread, { session: CODEX.session }, "x", "Gemini")).toThrow(GHOST_WORDS.noSuchAgent("Gemini", ["Claude Code", "Pi"]));
  expect(() => sayInGhost(store, thread, { session: CODEX.session }, "x", "Codex")).toThrow(GHOST_WORDS.notYourself);
  expect(() => sayInGhost(store, thread, { session: "ses_outsider" }, "x")).toThrow(GHOST_WORDS.notInThread(thread));
  expect(store.ghostMessages(store.ghostIdOf(thread)!)).toHaveLength(1);
});

test("the person is never told: the thread's row does not move, the ghost thread is no row, only the Ghost button counts", () => {
  const { store, thread, second } = world();
  second();
  const row = JSON.stringify(store.listRow(thread));
  sayInGhost(store, thread, { session: CODEX.session }, "Done with the limiter.");
  const ghost = store.ghostIdOf(thread)!;
  expect(store.listRow(ghost)).toBeNull();
  expect(JSON.stringify(store.listRow(thread))).toBe(row);
  expect(ghostWire(store, thread)?.ghost_unread).toBe(1);
  // The person's own words are not new to the person; looking at it clears the count.
  sayInGhost(store, thread, null, "Thanks, both.");
  expect(store.ghostUnread(ghost)).toBe(1);
  store.markGhostRootSeen(ghost);
  expect(ghostWire(store, thread)?.ghost_unread).toBe(0);
  expect(JSON.stringify(store.listRow(thread))).toBe(row);
});

test("send_message cannot reply into it: the refusal names the command that writes there", () => {
  const { store, project, thread, second } = world();
  second();
  const said = sayInGhost(store, thread, { session: CODEX.session }, "Ping.").message;
  expect(() => store.sendMessage({ project_id: project.id, author: CLAUDE, body: "Pong.", reply_to: said.id })).toThrow(GHOST_WORDS.sendRefused(thread));
});

test("the hint rides the person's first message to each agent once the thread has two, and never again", () => {
  const { store, thread, second } = world();
  const first = store.sendReply(thread, { words: "Start with the limiter.", idempotency_key: "r1" }).reply;
  // One agent when it was written: no hint.
  expect(ghostHintDue(store, first, CLAUDE.session)).toBe(false);
  const codexMessage = second();
  const toClaude = store.sendReply(thread, { words: "Keep going.", idempotency_key: "r2" }).reply;
  const toCodex = store.sendReply(codexMessage, { words: "Thanks.", idempotency_key: "r3" }).reply;
  expect(ghostHintDue(store, toClaude, CLAUDE.session)).toBe(true);
  expect(ghostHintDue(store, toCodex, CODEX.session)).toBe(true);
  const again = store.sendReply(thread, { words: "And the docs.", idempotency_key: "r4" }).reply;
  expect(ghostHintDue(store, again, CLAUDE.session)).toBe(false);
});

test("a swarm keeps its own rules while Swarm is on: only joined members, no ghost on the read; off, its agents' rules", () => {
  const { store, thread, second, pending } = world();
  second();
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: CLAUDE.session, host: CLAUDE.host, name: null });
  expect(store.ghostIsSwarm(thread)).toBe(true);
  expect(ghostWire(store, thread)).toBeUndefined();
  expect(store.isGhostMember(thread, CODEX.session)).toBe(false);
  expect(() => sayInGhost(store, thread, { session: CODEX.session }, "x")).toThrow(GHOST_WORDS.fewAgents(thread));
  store.setSwarmSwitch(() => false);
  expect(store.ghostIsSwarm(thread)).toBe(false);
  const said = sayInGhost(store, thread, { session: CODEX.session }, "Switch is off, still here.").message;
  expect(pending(CLAUDE.session)).toContain(said.id);
});
