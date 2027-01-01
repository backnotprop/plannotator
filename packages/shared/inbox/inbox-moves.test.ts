/**
 * The person moves threads between Inboxes: what inbox-cases.json cannot say, since it is about this app's own records,
 * a stop halfway, and linked computers.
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
const NO_LINKS: PlacementLinks = { chatOf: () => null, heldBy: () => null, heldFar: () => [], inboxesOf: () => null, follow: () => {}, followAll: () => {}, ownerOf: () => null, combined: () => [] };

function open() {
  const w = world();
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
  const { inboxes } = store;
  const move = (ids: string[], to: InboxBoxId, id = `move-${n++}`) => ({ id, ...inboxes.move(ids.map((one) => ({ id: one, after: inboxes.places.lastMove(one) })), to, id) });
  const of = (...ids: string[]) => ids.map((id) => inboxes.inboxOf(id));
  const agents = (session: string) => inboxes.agents.of(session);
  return { dataDir, store, inboxes, project_id, thread, move, of, agents };
}

test("an agent whose record is lost keeps every Inbox its threads were in before the move", () => {
  const w = open();
  const first = w.thread("ses_a");
  w.thread("ses_a", { inbox: WORK });
  for (const name of ["agent-inboxes.json", "agent-inboxes.copy.json"]) rmSync(join(w.store.dir, name));
  const { inboxes } = InboxStore.open(w.dataDir);
  inboxes.move([{ id: first, after: null }], WORK, "move-lost");
  expect(inboxes.agents.of("ses_a")).toEqual([FIRST, WORK]);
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

test("a coordinator's new thread goes with its chat, also when the chat moves while it starts", () => {
  const w = open();
  const chat = w.thread("ses_boss", { inbox: WORK });
  w.inboxes.links = { ...NO_LINKS, chatOf: (id) => (id === "coo_1" ? chat : null) };
  const started = w.thread("ses_new", { coordinator_note: { coordinator: "coo_1", name: "Boss", host: null, kind: "start" } });
  w.move([chat], HOME);
  w.inboxes.keepWith(chat, started, WORK);
  expect(w.of(started)).toEqual([HOME]);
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
  w.inboxes.move(items, WORK, "move-x");
  expect(w.of(a, b)).toEqual([WORK, WORK]);
  w.inboxes.undoMove("move-x", "undo-6");
  expect([w.agents("ses_a"), w.agents("ses_b")]).toEqual([[FIRST], [FIRST]]);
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
    expect(inboxes.move([{ id: b, after: null }], WORK, "move-unheard")).toEqual({ moved: [], skipped: [{ id: b, why: "moved_again" }] });
    expect([inboxes.inboxOf(a), inboxes.inboxOf(b), inboxes.agents.of("ses_a"), inboxes.agents.of("ses_b")]).toEqual([FIRST, FIRST, [FIRST], [FIRST]]);
  }
  expect(w.move([a], WORK).moved).toEqual([{ id: a, from: FIRST }]);
});

test("with one Inbox nothing is kept to tell an agent", () => {
  const w = world();
  w.thread("ses_a");
  expect(existsSync(join(w.store.dir, "moved-tell.json"))).toBe(false);
});

test("a thread put back with its mark is moved, undone and told of as if it had never left; with the Inbox alone it is not", () => {
  const w = open();
  const { places } = w.inboxes;
  const [id, bare] = [w.thread("ses_a"), w.thread("ses_b")];
  const first = w.move([id, bare], HOME);
  const last = w.move([id, bare], WORK);
  const [mark, inbox] = [places.markOf(id)!, places.markOf(bare)!.inbox];
  expect(mark).toEqual({ inbox: WORK, move: last.id, from: HOME, at: expect.any(String), before: expect.any(String) });
  places.forget([id, bare]);
  expect(places.markOf(id)).toBeNull();
  places.putBack(id, mark);
  places.putBack(bare, { inbox });

  const again = InboxStore.open(w.dataDir).inboxes;
  expect(again.places.markOf(id)).toEqual(mark);
  expect([again.movedTo(id, "ses_a"), again.movedTo(bare, "ses_b")]).toEqual(["Work", null]);
  again.undoMove(last.id, "undo-last");
  expect([again.inboxOf(id), again.inboxOf(bare)]).toEqual([HOME, WORK]);
  expect(again.places.movedAt(id)).toBe(mark.before!);
  expect(first.moved).toHaveLength(2);
});

test("a thread is not put back in an Inbox no file names, and one put back in a deleted Inbox is there again once that is back", () => {
  const w = open();
  const { places } = w.inboxes;
  const id = w.thread("ses_a", { inbox: WORK });
  const mark = places.markOf(id)!;
  places.forget([id]);
  expect(() => places.putBack(id, { inbox: `box_${"0".repeat(25)}9` })).toThrow("No such Inbox.");
  places.change(WORK, { deleted: true });
  places.putBack(id, mark);
  expect([places.inboxOf(id), places.markOf(id)]).toEqual([FIRST, mark]);
  places.change(WORK, { deleted: false });
  expect(places.inboxOf(id)).toBe(WORK);
});
