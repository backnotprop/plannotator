/**
 * Cards, routines, super threads and Boards are each in one Inbox. What can regress: a card or routine that shows on
 * another Inbox's page, one that leaves its thread or its tag behind, and a run that opens its thread elsewhere.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxBoardColumns } from "./board-columns";
import { readInboxBoardSeen, writeInboxBoardSeen } from "./board-seen";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "./inbox-set";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const WORK: InboxBoxId = `box_${"0".repeat(25)}1`;
const PERSON = { kind: "person" as const };
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });

function open() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-cards-"));
  roots.push(dataDir);
  const store = InboxStore.open(dataDir);
  const project_id = store.ensureProject({ name: "repo", root: "/work/repo" }).id;
  store.inboxes.places.create({ id: WORK, name: "Work", colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => store.threadIds("all"));
  let n = 0;
  const thread = (inbox?: InboxBoxId, session = "ses_a") => store.startPersonThread({ project_id, body: "Go.", to: { host: "claude-code", session }, idempotency_key: `t${n++}`, inbox }).message.id;
  const card = (more: object = {}, by: Parameters<InboxStore["createCard"]>[0]["by"] = PERSON) => store.createCard({ project_id, by, title: `Card ${n++}`, ...more }).card;
  const move = (id: string, to: InboxBoxId) => store.inboxes.places.move([{ id, inbox: to, after: store.inboxes.places.lastMove(id) }], `m${n++}`);
  const of = (id: string) => store.inboxes.inboxOf(id);
  const ids = (cards: readonly { id: string }[]) => cards.map((one) => one.id).sort();
  return { store, project_id, thread, card, move, of, ids };
}

test("a Send that names its Inbox starts there, and one that names a wrong one writes nothing", () => {
  const w = open();
  const id = w.thread(WORK);
  expect([w.of(id), w.store.inboxes.agents.of("ses_a")]).toEqual([WORK, [WORK]]);
  expect(() => w.thread("box_nope" as InboxBoxId)).toThrow("No such Inbox");
  expect(w.store.threadIds("all")).toEqual([id]);
  w.store.inboxes.places.change(WORK, { deleted: true });
  const late = w.thread(WORK);
  expect(w.of(late)).toBe(FIRST);
  w.store.inboxes.places.change(WORK, { deleted: false });
  expect(w.of(late)).toBe(WORK);
});

test("a card is on one Board: the one it was made on, its thread's, its tag's or its agent's", () => {
  const w = open();
  const there = w.thread(WORK, "ses_w");
  const tag = w.store.createInitiative({ name: "Bug", by: PERSON, inbox: WORK }).id;
  const work = [w.card({ inbox: WORK }), w.card({ threads: [there] }), w.card({ initiative: tag }), w.card({}, agent("ses_w"))];
  const first = [w.card(), w.card({}, agent("ses_new"))];
  expect(w.ids(w.store.listCards({ inbox: WORK }))).toEqual(w.ids(work));
  expect(w.ids(w.store.listCards({ inbox: FIRST }))).toEqual(w.ids(first));
  expect(() => w.card({ initiative: tag, inbox: FIRST })).toThrow("No initiative");
  expect(() => w.store.setCardInitiative(first[0]!.id, tag, PERSON)).toThrow("No initiative");
  w.store.updateCard(first[0]!.id, { by: PERSON, initiative_name: "bug" });
  w.store.setCardInitiativeNamed(work[0]!.id, "bug", PERSON);
  expect(w.store.cardWire(w.store.card(work[0]!.id)!).initiative).toBe(tag);
  expect(w.store.initiatives(FIRST).map((one) => one.name)).toEqual(["bug"]);
});

test("a card and a routine an agent makes while its Inbox is deleted go back there with it", () => {
  const w = open();
  const there = w.thread(WORK, "ses_w");
  w.store.inboxes.places.change(WORK, { deleted: true });
  const at = "2026-01-01T00:00:00.000Z";
  const routine = w.store.putScheduledThread({ id: `sch_${"0".repeat(25)}9`, name: "Nightly", enabled: true, approved_at: at, prompt: "Check.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id: w.project_id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at, made_by: { host: "claude-code", session: "ses_w", thread_id: "" } } as never, null);
  const made = [w.card({}, agent("ses_w")).id, w.card({ threads: [there] }).id, routine.id];
  expect([made.map(w.of), w.store.inboxes.lookIn("ses_w")]).toEqual([[FIRST, FIRST, FIRST], [FIRST]]);
  w.store.inboxes.places.change(WORK, { deleted: false });
  expect(made.map(w.of)).toEqual([WORK, WORK, WORK]);
});

test("a card shows only its own Inbox's links, and has them again when they are together", () => {
  const w = open();
  const [here, there] = [w.thread(FIRST), w.thread(WORK)];
  const card = w.card({ threads: [here, there] });
  const links = () => w.store.cardWire(w.store.card(card.id)!).threads;
  expect(links()).toEqual([here]);
  w.move(there, FIRST);
  expect(links()).toEqual([here, there]);
});

test("a moved card keeps its tag by name, and its Undo gives it the old one with nothing left behind", () => {
  const w = open();
  const tag = w.store.createInitiative({ name: "Bug", by: PERSON }).id;
  const card = w.card({ initiative: tag });
  const now = () => w.store.cardWire(w.store.card(card.id)!).initiative ?? null;
  w.move(card.id, WORK);
  expect(w.store.initiative(now()!)).toMatchObject({ name: "Bug", inbox: WORK });
  expect(w.store.card(card.id)!.heard_at).toBe(card.heard_at);
  w.move(card.id, FIRST);
  expect([now(), w.store.shownTags().map((one) => one.id)]).toEqual([tag, [tag]]);
});

test("a card whose Inbox is not known for now shows no tag of it on the first one's Board", () => {
  const w = open();
  const card = w.card({ inbox: WORK, initiative: w.store.createInitiative({ name: "Bug", by: PERSON, inbox: WORK }).id });
  for (const name of ["inboxes.json", "inboxes.copy.json"]) rmSync(join(w.store.dir, name));
  const again = InboxStore.open(join(w.store.dir, ".."));
  expect(again.listCards({ inbox: FIRST }).map((one) => again.cardWire(one).initiative)).toEqual([null]);
  expect(again.card(card.id)!.initiative).toBe(card.initiative);
});

test("the person's #tag in a thread puts its cards of the same Inbox in the tag", () => {
  const w = open();
  const id = w.thread(WORK);
  const [near, far] = [w.card({ threads: [id] }), w.card({ inbox: FIRST, threads: [id] })];
  w.store.createInitiative({ name: "Bug", by: PERSON });
  const tag = w.store.createInitiative({ name: "Bug", by: PERSON, inbox: WORK }).id;
  w.store.sendReply(id, { words: "#Bug", questions: [], idempotency_key: "r" });
  expect([near, far].map((card) => w.store.cardWire(w.store.card(card.id)!).initiative ?? null)).toEqual([tag, null]);
  expect(Object.keys(w.store.initiativeThreads({ inbox: "all" }))).toEqual([tag]);
  expect(w.store.initiativeThreads({ inbox: FIRST })).toEqual({});
});

test("a routine and a super thread are in one Inbox, and what they open starts there", () => {
  const w = open();
  const at = "2026-01-01T00:00:00.000Z";
  const make = (id: string, inbox: InboxBoxId | null, more: object = {}) =>
    w.store.putScheduledThread({ id: `sch_${"0".repeat(25)}${id}`, name: "Nightly", enabled: true, approved_at: at, prompt: "Check.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id: w.project_id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at, ...more } as never, inbox);
  const routine = make("1", WORK);
  w.thread(WORK, "ses_w");
  for (let i = 0; i < 3; i++) w.thread(FIRST);
  const byAgent = make("2", null, { made_by: { host: "claude-code", session: "ses_w", thread_id: "" } });
  const plain = make("3", null);
  const listed = (inbox: InboxBoxId) => w.ids(w.store.scheduledThreads(inbox));
  expect([listed(WORK), listed(FIRST)]).toEqual([[routine.id, byAgent.id], [plain.id]]);
  const run = w.store.writeScheduledLine({ project_id: w.project_id, thread_id: null, name: "Nightly", body: "Check.", key: "k", scheduled_run: { scheduled_id: routine.id, name: "Nightly", run: 1, due_at: at, by: "schedule" } }).message;
  expect(w.of(run.thread_id)).toBe(WORK);
  w.store.putScheduledThread({ ...routine, thread_id: run.thread_id });
  w.move(run.thread_id, FIRST);
  expect([listed(WORK), listed(FIRST)]).toEqual([[byAgent.id], [routine.id, plain.id]]);
});

test("each Board has its own columns and last look; the first Inbox's keep their files", () => {
  const w = open();
  const dir = w.store.dir;
  const [first, work] = [createInboxBoardColumns(w.store), createInboxBoardColumns(w.store, WORK)];
  const columns = work.read().columns.map((column, i) => (i === 0 ? { ...column, name: "Ideas" } : column));
  work.set(columns);
  expect([first.read().columns[0]!.name === "Ideas", work.read().columns[0]!.name, existsSync(join(dir, "board-columns.json"))]).toEqual([false, "Ideas", false]);
  writeInboxBoardSeen(dir, 3, 9, WORK);
  expect([readInboxBoardSeen(dir), readInboxBoardSeen(dir, WORK)]).toEqual([null, 3]);
  writeInboxBoardSeen(dir, 5, 9);
  first.set(columns);
  expect(["board.json", "board-columns.json"].map((name) => existsSync(join(dir, name)))).toEqual([true, true]);
});
