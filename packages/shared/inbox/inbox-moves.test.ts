/**
 * The person moves threads between Inboxes, and undoes it. What can regress: a card, routine or worker thread left
 * behind or taken from another Inbox, an agent that silently leaves the Inbox its thread was in, an Undo that takes back
 * a later move, and a stop halfway that leaves a move half made.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "./inbox-set";
import type { InboxFollow, PlacementLinks } from "./placement";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const WORK: InboxBoxId = `box_${"0".repeat(25)}1`;
const HOME: InboxBoxId = `box_${"0".repeat(25)}2`;
const PERSON = { kind: "person" as const };
const NO_LINKS: PlacementLinks = { chatOf: () => null, heldBy: () => null, heldFar: () => [], inboxesOf: () => null, follow: () => {}, followAll: () => {}, ownerOf: () => null, combined: () => [] };
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });

/** Threads made while there was one Inbox, so no agent has an entry of its own yet. */
function open(before: (w: ReturnType<typeof world>) => void = () => {}) {
  const w = world();
  before(w);
  for (const [id, name] of [[WORK, "Work"], [HOME, "Home"]] as const) w.store.inboxes.places.create({ id, name, colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => w.store.threadIds("all"));
  return w;
}
function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-moves-"));
  roots.push(dataDir);
  const store = InboxStore.open(dataDir);
  const project_id = store.ensureProject({ name: "repo", root: "/work/repo" }).id;
  let n = 0;
  const thread = (session: string, more: object = {}) => store.startPersonThread({ project_id, body: "Go.", to: { host: "claude-code", session }, idempotency_key: `t${n++}`, ...more }).message.id;
  const card = (threads: string[]) => store.createCard({ project_id, by: PERSON, title: `Card ${n++}`, threads }).card.id;
  const { inboxes } = store;
  const move = (ids: string[], to: InboxBoxId, id = `move-${n++}`) => ({ id, ...inboxes.move(ids.map((one) => ({ id: one, after: inboxes.places.lastMove(one) })), to, id) });
  const of = (...ids: string[]) => ids.map((id) => inboxes.inboxOf(id));
  const agents = (session: string) => inboxes.agents.of(session);
  return { dataDir, store, inboxes, project_id, thread, card, move, of, agents };
}

test("an agent never placed keeps its old Inbox when its only thread moves, and Undo takes it out of the new one", () => {
  let only = "";
  const w = open((before) => void (only = before.thread("ses_a")));
  expect(w.agents("ses_a")).toEqual([FIRST]);
  const { id } = w.move([only], WORK);
  expect([w.of(only), w.agents("ses_a")]).toEqual([[WORK], [FIRST, WORK]]);
  expect(InboxStore.open(w.dataDir).inboxes.agents.of("ses_a")).toEqual([FIRST, WORK]);
  expect(w.inboxes.undoMove(id, "undo-1").moved).toEqual([{ id: only, from: WORK }]);
  expect([w.of(only), w.agents("ses_a")]).toEqual([[FIRST], [FIRST]]);
});

test("Undo leaves an agent where it joined on its own since, and what was moved again", () => {
  const w = open();
  const [a, b] = [w.thread("ses_a"), w.thread("ses_b")];
  const { id } = w.move([a, b], WORK);
  w.thread("ses_a", { inbox: WORK });
  w.move([b], HOME);
  expect(w.inboxes.undoMove(id, "undo-2").moved.map((one) => one.id)).toEqual([a]);
  expect(w.of(a, b)).toEqual([FIRST, HOME]);
  expect(w.agents("ses_a")).toEqual([FIRST, WORK]);
  expect(w.agents("ses_b")).toEqual([FIRST, WORK, HOME]);
});

test("an agent whose record is lost keeps every Inbox its threads were in before the move", () => {
  const w = open();
  const first = w.thread("ses_a");
  w.thread("ses_a", { inbox: WORK });
  for (const name of ["agent-inboxes.json", "agent-inboxes.copy.json"]) rmSync(join(w.store.dir, name));
  const { inboxes } = InboxStore.open(w.dataDir);
  inboxes.move([{ id: first, after: null }], WORK, "move-lost");
  expect(inboxes.agents.of("ses_a")).toEqual([FIRST, WORK]);
});

test("a routine moves with its thread, and a super thread takes its threads that are beside it", () => {
  const w = open();
  const at = "2026-01-01T00:00:00.000Z";
  const make = (id: string, more: object) =>
    w.store.putScheduledThread({ id: `sch_${"0".repeat(25)}${id}`, name: "Nightly", enabled: true, approved_at: at, prompt: "Check.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id: w.project_id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at, ...more } as never, FIRST).id;
  const thread = w.thread("ses_a");
  const routine = make("1", { thread_id: thread });
  w.move([thread], WORK);
  expect(w.inboxes.places.lastMove(routine)).toBe(w.inboxes.places.lastMove(thread));
  w.move([routine], HOME);
  expect(w.of(thread)).toEqual([HOME]);

  const watcher = make("2", { triggers: [{ kind: "github" }] });
  const event = (key: string) => w.store.writeSuperLine({ project_id: w.project_id, thread_id: null, name: "Watch", subject: key, body: key, key, super_event: { super_id: watcher, source: "github", key, count: 1 } as never }).message.id;
  const [one, two] = [event("a"), event("b")];
  w.move([two], HOME);
  w.move([watcher], WORK);
  expect(w.of(watcher, one, two, event("c"))).toEqual([WORK, WORK, HOME, WORK]);
});

test("a thread takes the card that is only its own, and Undo brings them back", () => {
  const w = open();
  const [a, b] = [w.thread("ses_a"), w.thread("ses_b")];
  const [own, shared] = [w.card([a]), w.card([a, b])];
  const { id, moved } = w.move([a], WORK);
  expect(moved.map((one) => one.id).sort()).toEqual([a, own].sort());
  expect(w.of(a, own, shared, b)).toEqual([WORK, WORK, FIRST, FIRST]);
  w.inboxes.undoMove(id, "undo-3");
  expect(w.of(a, own, shared, b)).toEqual([FIRST, FIRST, FIRST, FIRST]);
});

test("a swarm's agents join its thread's Inbox, when they are added and when it moves", () => {
  const w = open();
  const root = w.thread("ses_a", { inbox: WORK });
  const at = "2026-01-02T00:00:00.000Z";
  const member = (session: string, more: object = {}) => ({ session, host: "codex", name: session, joined_at: at, ...more });
  w.store.writeSwarm({ id: root, thread_id: root, project_id: w.project_id, on: true, ghost_id: null, members: [member("ses_m~2"), member("ses_far", { machine: "ibx_far" })], started_at: at, updated_at: at } as never);
  const ghost = w.store.ghostThreadFor(root).id;
  expect([w.agents("ses_m"), w.agents("ses_far")]).toEqual([[WORK], []]);
  w.move([ghost], HOME);
  expect(w.of(root, ghost)).toEqual([HOME, HOME]);
  expect(w.agents("ses_m")).toEqual([WORK, HOME]);
});

test("a coordinator takes the threads it runs that are beside it, and its agent leaves the Inbox it took all of its own out of", () => {
  const w = open();
  const [chat, worker, apart, other] = [w.thread("ses_boss"), w.thread("ses_w1"), w.thread("ses_w2"), w.thread("ses_boss")];
  w.move([apart], HOME);
  const card = w.card([worker]);
  w.inboxes.agents.join("ses_boss", HOME);
  w.inboxes.links = { ...NO_LINKS, chatOf: () => chat, heldBy: (id) => (id === chat ? [worker, apart] : null), ownerOf: () => "ses_boss", combined: () => [] };
  const first = w.move([chat], WORK);
  expect(w.of(chat, worker, card, apart)).toEqual([WORK, WORK, WORK, HOME]);
  expect(w.agents("ses_boss")).toEqual([FIRST, HOME, WORK]);
  w.inboxes.undoMove(first.id, "undo-4");
  w.inboxes.agents.join("ses_boss", HOME);
  w.store.deleteThread(other);
  const again = w.move([chat], WORK);
  expect(w.agents("ses_boss")).toEqual([HOME, WORK]);
  expect(w.agents("ses_w1")).toEqual([FIRST, WORK]);
  w.inboxes.undoMove(again.id, "undo-5");
  expect([w.of(chat, worker), w.agents("ses_boss")]).toEqual([[FIRST, FIRST], [FIRST, HOME]]);
});

test("a coordinator's new thread is with its chat, also when the chat moves while it starts; a Combine's is with its threads", () => {
  const w = open();
  const chat = w.thread("ses_boss", { inbox: WORK });
  const [a, b] = [w.thread("ses_a", { inbox: HOME }), w.thread("ses_a", { inbox: HOME })];
  w.inboxes.links = { ...NO_LINKS, chatOf: (id) => (id === "coo_1" ? chat : null), heldBy: () => null, ownerOf: () => null, combined: (key) => (key === "cmb_1" ? [a, b] : key === "cmb_2" ? [a, started] : []) };
  const started = w.thread("ses_new", { coordinator_note: { coordinator: "coo_1", name: "Boss", host: null, kind: "start" } });
  expect(w.of(started)).toEqual([WORK]);
  w.move([chat], HOME);
  w.inboxes.keepWith(chat, started, WORK);
  expect(w.of(started)).toEqual([HOME]);
  const combine = (key: string) => w.store.sendMessage({ project_id: w.project_id, author: agent("ses_c"), body: "All of it.", idempotency_key: key }).message.id;
  w.inboxes.agents.join("ses_c", FIRST);
  expect(w.of(combine("cmb_1"))).toEqual([HOME]);
  w.move([started], WORK);
  w.inboxes.agents.join("ses_d", FIRST);
  expect(w.of(w.store.sendMessage({ project_id: w.project_id, author: agent("ses_d"), body: "Both.", idempotency_key: "cmb_2" }).message.id)).toEqual([FIRST]);
});

test("a stop between the agents and the threads leaves the threads, and the same move sent again finishes it", () => {
  const w = open();
  const [a, b] = [w.thread("ses_a"), w.thread("ses_b")];
  const items = [a, b].map((id) => ({ id, after: null }));
  const stop = spyOn(w.inboxes.places, "move").mockImplementation(() => {
    throw new Error("stopped");
  });
  expect(() => w.inboxes.move(items, WORK, "move-x")).toThrow("stopped");
  stop.mockRestore();
  expect(w.of(a, b)).toEqual([FIRST, FIRST]);
  const done = w.inboxes.move(items, WORK, "move-x");
  expect(w.inboxes.move(items, WORK, "move-x")).toEqual(done);
  expect(w.of(a, b)).toEqual([WORK, WORK]);
  w.inboxes.undoMove("move-x", "undo-6");
  expect([w.agents("ses_a"), w.agents("ses_b")]).toEqual([[FIRST], [FIRST]]);
  expect(w.inboxes.move(items, WORK, "move-x").skipped).toEqual([a, b]);
  expect(w.of(a, b)).toEqual([FIRST, FIRST]);
});

test("a thread moved again since, one deleted and one already there are left alone, and what goes with them too", () => {
  const w = open();
  const [a, gone, there] = [w.thread("ses_a"), w.thread("ses_a"), w.thread("ses_a", { inbox: WORK })];
  const card = w.card([a]);
  w.move([a], HOME);
  w.store.deleteThread(gone);
  expect(w.inboxes.move([{ id: a, after: null }, { id: gone, after: null }, { id: there, after: null }], WORK, "move-y")).toEqual({ moved: [], skipped: [a, gone] });
  expect(w.of(a, card, there)).toEqual([HOME, HOME, WORK]);
});

test("a coordinator moved while a linked computer is away: its threads there and their agents follow when told, only from where they were beside it, and Undo takes them back", () => {
  const [here, there] = [open(), open()];
  const chat = here.thread("ses_boss");
  const [beside, apart, own] = [there.thread("ses_w1"), there.thread("ses_w2"), there.thread("ses_w3")];
  there.move([apart], HOME);
  const said: InboxFollow[] = [];
  here.inboxes.links = {
    ...NO_LINKS,
    heldBy: (id) => (id === chat ? [] : null),
    heldFar: (id) => (id === chat ? [beside, apart].map((thread) => ({ machine: "ibx_there", thread })) : []),
    ownerOf: () => "ses_boss",
    follow: (_machine, _key, ask) => void said.push(ask),
    followAll: (_key, ask) => void said.push(ask),
  };
  const { id } = here.move([chat], WORK);
  here.inboxes.keepWith(chat, own, FIRST, "ibx_there");
  for (const ask of said.splice(0)) there.inboxes.followed(ask);
  expect(there.of(beside, own, apart)).toEqual([WORK, WORK, HOME]);
  expect(there.agents("ses_w1")).toEqual([FIRST, WORK]);
  here.inboxes.undoMove(id, "undo-far");
  for (const ask of said.splice(0)) there.inboxes.followed(ask);
  expect(there.of(beside, own, apart)).toEqual([FIRST, FIRST, HOME]);
  expect(there.agents("ses_w1")).toEqual([FIRST]);
});

test("a move taken back is never made again: told late or twice by a linked computer, or first heard of by its Undo", () => {
  const w = open();
  const [a, b] = [w.thread("ses_a"), w.thread("ses_b")];
  const told = (id: string, thread: string, session: string): InboxFollow => ({ move: id, inbox: WORK, from: FIRST, along: [thread], joins: { [session]: [WORK] } });
  w.inboxes.followed(told("move-late", a, "ses_a"));
  expect(w.of(a)).toEqual([WORK]);
  w.inboxes.undoMove("move-late", "undo-late");
  w.inboxes.undoMove("move-unheard", "undo-unheard");
  for (const { inboxes } of [w, { inboxes: InboxStore.open(w.dataDir).inboxes }]) {
    inboxes.followed(told("move-late", a, "ses_a"));
    inboxes.followed(told("move-unheard", b, "ses_b"));
    expect(inboxes.move([{ id: b, after: null }], WORK, "move-unheard")).toEqual({ moved: [], skipped: [b] });
    expect([inboxes.inboxOf(a), inboxes.inboxOf(b), inboxes.agents.of("ses_a"), inboxes.agents.of("ses_b")]).toEqual([FIRST, FIRST, [FIRST], [FIRST]]);
  }
  expect(w.move([a], WORK).moved).toEqual([{ id: a, from: FIRST }]);
});

test("an agent is told of the last move once; with one Inbox nothing is kept", () => {
  const w = open();
  const id = w.thread("ses_a");
  w.move([id], WORK);
  w.move([id], HOME);
  expect([w.inboxes.movedTo(id, "ses_b"), w.inboxes.movedTo(id, "ses_a"), w.inboxes.movedTo(id, "ses_a")]).toEqual([null, "Home", null]);
  const { id: taken } = w.move([id], WORK);
  w.inboxes.undoMove(taken, "undo-told");
  expect(w.inboxes.movedTo(id, "ses_a")).toBeNull();
  const one = world();
  one.thread("ses_a");
  expect(existsSync(join(one.store.dir, "moved-tell.json"))).toBe(false);
});
