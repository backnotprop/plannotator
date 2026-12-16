/**
 * Who is a member of the ghost thread of a thread that is no swarm, and which message carries the hint (ghost-thread.ts;
 * docs/agent-guides/inbox-swarm.md, "The ghost thread on any thread with two or more agents"). The failures these
 * guard: a launched agent's permission prompt (`perm:<session>`) or a launch note counted as a second agent, so a lone
 * agent gets the Ghost button and the hint; an agent that can't take part (a paired cloud agent, one on a linked
 * computer, an older plugin that takes no tags) counted, tagged or reported "Said to"; a hand-off's former owner kept
 * as a member; an ended session, or an asker whose reply was sent on to another session, told "Another agent works in
 * this thread too"; a session live in the project but never in the thread counted; the hint used up on a hand-off; a former swarm counting words the person already read; and every poll
 * reading the members for ghost words that do not tag it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";
import { GHOST_WORDS, ghostHintDue, ghostWire, sayInGhost, setGhostReach, threadGhostMembers } from "./ghost-thread";
import { joinSwarm, markGhostSeen, saySwarm, startSwarm } from "./swarm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Agent = Extract<InboxAuthor, { kind: "agent" }>;
const CLAUDE: Agent = { kind: "agent", host: "claude-code", session: "ses_claude", name: "Claude Code" };
const CODEX: Agent = { kind: "agent", host: "codex", session: "ses_codex", name: "Codex" };
const CLOUD: Agent = { kind: "agent", host: "chatgpt", session: "cloud.0123456789ab", name: "ChatGPT" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-ghost-members-"));
  roots.push(dir);
  let ahead = 0;
  const store = InboxStore.open(dir, { now: () => new Date(Date.now() + ahead) });
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const thread = store.sendMessage({ project_id: project.id, author: CLAUDE, body: "Rate limits: the plan.", subject: "Rate limits" }).message.id;
  const write = (author: Agent, body: string, extra: { launch_note?: true; permission?: true } = {}) => store.sendMessage({ project_id: project.id, author, body, reply_to: thread, ...extra }).message.id;
  return { store, thread, write, later: (ms: number) => void (ahead += ms) };
}

test("a launched agent's permission prompt and a launch note are not a second agent: no button, no hint, no ghost thread", () => {
  const { store, thread, write } = world();
  // As inbox-launch-permission.ts writes the card.
  write({ ...CLAUDE, session: `perm:${CLAUDE.session}` }, "Allow Bash: bun test?", { permission: true });
  write({ kind: "agent", host: "codex", session: "thr_launch_codex", name: "Codex" }, "The turn ended with an error.", { launch_note: true });
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session]);
  expect(ghostWire(store, thread)).toBeUndefined();
  expect(() => sayInGhost(store, thread, { session: CLAUDE.session }, "Anyone?")).toThrow(GHOST_WORDS.fewAgents(thread));
  const reply = store.sendReply(thread, { words: "Allowed. Go on.", idempotency_key: "r1" }).reply;
  expect(ghostHintDue(store, reply, CLAUDE.session)).toBe(false);
});

test("a cloud agent, one on a linked computer and one that takes no tags are no members; --to one says it can't be reached", () => {
  const { store, thread, write } = world();
  write(CODEX, "I read the limiter tests.");
  write(CLOUD, "From the web: the 429 spec.");
  write({ kind: "agent", host: "pi", session: "ses_old", name: "Old Pi" }, "An older plugin.");
  store.writeSwarmAdd(thread, { host: "claude-code", session: "ses_far", name: "Far Claude", machine: "mac_2", wakes: true }, "On the other Mac.", "k-far");
  setGhostReach(store, (session) => session !== "ses_old");
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session, CODEX.session]);
  expect(ghostWire(store, thread)!.members.map((m) => m.name)).toEqual(["Claude Code", "Codex"]);
  for (const name of ["ChatGPT", "Far Claude", "Old Pi"]) {
    expect(() => sayInGhost(store, thread, { session: CODEX.session }, "Check this.", name)).toThrow(GHOST_WORDS.cantReach(name));
  }
  const said = sayInGhost(store, thread, { session: CODEX.session }, "Everyone: done.");
  expect(said.message.tags!.map((t) => t.session)).toEqual([CLAUDE.session]);
  expect(store.isGhostMember(thread, CLOUD.session!)).toBe(false);
});

test("one agent that can take part beside one that can't: no Ghost button", () => {
  const { store, thread, write } = world();
  write(CLOUD, "From the web.");
  expect(ghostWire(store, thread)).toBeUndefined();
  expect(() => sayInGhost(store, thread, { session: CLAUDE.session }, "Hi.")).toThrow(GHOST_WORDS.fewAgents(thread));
});

test("a hand-off's former owner stops being a member; the hint skips the hand-off and rides the next real message", () => {
  const { store, thread, write } = world();
  const codexMessage = write(CODEX, "I take the CSV writer.");
  const handoff = store.sendReply(codexMessage, {
    words: "Pi takes the CSV writer.",
    idempotency_key: "h1",
    handoff: { to: { host: "pi", session: "ses_pi" }, from: { host: "codex", session: CODEX.session!, wakes: true } },
  }).reply;
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session, "ses_pi"]);
  expect(ghostHintDue(store, handoff, "ses_pi")).toBe(false);
  const next = store.sendReply(handoff.id, { words: "Start with the quoting.", idempotency_key: "r2" }).reply;
  expect(ghostHintDue(store, next, "ses_pi")).toBe(true);
});

test("an ended session is no member: no button, no hint, --to it can't be reached; back when it polls again", () => {
  const { store, thread, write } = world();
  write(CODEX, "I read the limiter tests.");
  // As inbox.ts wires it: a session known to have ended (`endedOf`) can't be reached.
  const ended = new Set([CODEX.session!]);
  setGhostReach(store, (session) => !ended.has(session));
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session]);
  expect(ghostWire(store, thread)).toBeUndefined();
  expect(() => sayInGhost(store, thread, { session: CLAUDE.session! }, "Check this.", "Codex")).toThrow(GHOST_WORDS.cantReach("Codex"));
  const toClaude = store.sendReply(thread, { words: "Keep going.", idempotency_key: "r1" }).reply;
  expect(ghostHintDue(store, toClaude, CLAUDE.session)).toBe(false);
  // It polls again: a member once more.
  ended.clear();
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session, CODEX.session]);
});

test("the asker whose reply the person sent on to another session is away: the new one gets no hint; it is back when it writes", () => {
  const { store, thread } = world();
  // The wake of this reply tells Codex that the session that asked has ended.
  const sentOn = store.sendReply(thread, { words: "Retry with the same key.", idempotency_key: "r1", to: { host: "codex", session: CODEX.session! } }).reply;
  expect(store.redirectedFrom(sentOn)?.session).toBe(CLAUDE.session);
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CODEX.session]);
  expect(ghostHintDue(store, sentOn, CODEX.session)).toBe(false);
  expect(ghostWire(store, thread)).toBeUndefined();
  store.sendMessage({ project_id: store.message(thread)!.project_id, author: CLAUDE, body: "Back: I resumed.", reply_to: thread });
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session, CODEX.session]);
});

test("live in the project is not in the thread: no hint until the person writes to it there, then once", () => {
  const { store, thread } = world();
  const project = store.message(thread)!.project_id;
  // Codex works in another thread of the same project.
  store.sendMessage({ project_id: project, author: CODEX, body: "The CSV export: done.", subject: "CSV" });
  expect(threadGhostMembers(store, thread).map((m) => m.session)).toEqual([CLAUDE.session]);
  const toClaude = store.sendReply(thread, { words: "Keep going.", idempotency_key: "r1" }).reply;
  expect(ghostHintDue(store, toClaude, CLAUDE.session)).toBe(false);
  // A New message to Codex in this thread makes it one of its agents: its wake carries the hint, once.
  const first = store.sendNewMessage(thread, { body: "Add a header row.", to: { host: "codex", session: CODEX.session! }, idempotency_key: "n1" }).message;
  expect(ghostHintDue(store, first, CODEX.session)).toBe(true);
  const second = store.sendNewMessage(thread, { body: "And quote the commas.", to: { host: "codex", session: CODEX.session! }, idempotency_key: "n2" }).message;
  expect(ghostHintDue(store, second, CODEX.session)).toBe(false);
});

test("a tag makes two: the owner and the tagged one each get the hint on that message, and neither on the next", () => {
  const { store, thread } = world();
  const tagged = store.sendReply(thread, { words: "Retry. @Codex add a test.", idempotency_key: "r1", tags: [{ host: "codex", session: CODEX.session!, label: "Codex", wakes: true }] }).reply;
  expect(ghostHintDue(store, tagged, CLAUDE.session)).toBe(true);
  expect(ghostHintDue(store, tagged, CODEX.session)).toBe(true);
  const next = store.sendReply(thread, { words: "Thanks. @Codex and the docs.", idempotency_key: "r2", tags: [{ host: "codex", session: CODEX.session!, label: "Codex", wakes: true }] }).reply;
  expect(ghostHintDue(store, next, CLAUDE.session)).toBe(false);
  expect(ghostHintDue(store, next, CODEX.session)).toBe(false);
});

test("a former swarm (Swarm off) counts only the agents' words since the person's last look in the swarm", () => {
  const { store, thread, write, later } = world();
  write(CODEX, "I read the limiter tests.");
  startSwarm(store, thread);
  for (const agent of [CLAUDE, CODEX]) joinSwarm(store, thread, { session: agent.session!, host: agent.host, name: agent.name });
  saySwarm(store, thread, { session: CODEX.session!, host: CODEX.host, name: null }, "One.");
  saySwarm(store, thread, { session: CODEX.session!, host: CODEX.host, name: null }, "Two.");
  markGhostSeen(store, thread);
  store.setSwarmSwitch(() => false);
  expect(ghostWire(store, thread)!.ghost_unread).toBe(0);
  later(60_000);
  sayInGhost(store, thread, { session: CODEX.session! }, "Three, after the look.");
  expect(ghostWire(store, thread)!.ghost_unread).toBe(1);
});

test("a poll reads no members for the person's ghost words that do not tag it", () => {
  const { store, thread, write } = world();
  write(CODEX, "I read the limiter tests.");
  let reads = 0;
  const own = store.threadMessageIds.bind(store);
  store.threadMessageIds = (id: string) => {
    if (id === thread) reads++;
    return own(id);
  };
  const count = () => {
    reads = 0;
    store.pendingReplies(CLAUDE.session!, { tags: true });
    return reads;
  };
  const before = count();
  for (let i = 0; i < 5; i++) sayInGhost(store, thread, null, `Codex only, ${i}.`, "Codex");
  expect(count()).toBe(before);
  store.threadMessageIds = own;
});
