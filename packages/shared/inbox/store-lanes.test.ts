/**
 * The Board's configurable columns in the store (packages/core/inbox-lanes.ts). The failures these guard: a card
 * lost or hidden when a column is removed, renamed, reordered or the Board reset; a column's cards that jump to another
 * column when the list is reordered; a rename that changes a column's identity; a stale edit that overwrites a newer
 * one; the configuration that does not survive a restart; an older client's `column` move that scrambles a card's
 * lane; an agent that configures the Board.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxLaneOf, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PERSON: InboxAuthor = { kind: "person" };
const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-lanes-"));
  roots.push(dir);
  let now = Date.parse("2026-11-04T12:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((now += 1000)) });
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  return { dir, store, project };
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** The Board's lanes as a client sends them back: ids kept, so a rename is a rename. */
const edit = (store: InboxStore, change: (lanes: { id?: string; name: string; color?: string | null; kind?: string }[]) => unknown[] | void) => {
  const lanes = store.board().lanes.map((l) => ({ ...l }));
  const result = change(lanes) ?? lanes;
  return result as { id?: string; name: string; color?: string | null; kind?: string }[];
};
const laneOf = (store: InboxStore, id: string) => store.cardWire(store.card(id)!).lane;

describe("board columns: the store", () => {
  test("an Inbox nobody customized has the built-in columns and writes nothing", () => {
    const { store, dir } = world();
    expect(store.board().lanes.map((l) => l.id)).toEqual(["backlog", "todo", "in_progress", "in_review", "done"]);
    expect(store.board().rev).toBe(0);
    expect(() => readFileSync(join(dir, "inbox", "lanes.jsonl"))).toThrow();
  });

  test("a legacy card with no lane reads in the first lane of its column, and a New card starts in the default lane", () => {
    const { store, project } = world();
    const made = store.createCard({ project_id: project.id, by: PERSON, title: "Idea" }).card;
    expect(made.column).toBe("backlog");
    expect(laneOf(store, made.id)).toBe("backlog");
    const todo = store.createCard({ project_id: project.id, by: AGENT, title: "Took it" }).card;
    expect(laneOf(store, todo.id)).toBe("todo");
  });

  test("a custom workflow: add, rename, recolour, reorder; ids are stable and the edit reads back after a restart", () => {
    const { store, dir, project } = world();
    const review = store.createCard({ project_id: project.id, by: PERSON, title: "Ship it", column: "in_review" }).card;
    const lanes = edit(store, (l) => [...l.slice(0, 3), { name: "QA", color: "#047df1", kind: "in_progress" }, ...l.slice(3)]);
    const saved = store.setBoardLanes({ by: PERSON, lanes, if_rev: 0 });
    const qa = saved.lanes.find((l) => l.name === "QA")!;
    expect(qa.id).toMatch(/^lan_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(saved.rev).toBe(1);
    // Rename a built-in lane: same id, same card.
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.map((x) => (x.id === "in_review" ? { ...x, name: "Staging" } : x))) });
    expect(store.board().lanes.find((l) => l.id === "in_review")!.name).toBe("Staging");
    expect(laneOf(store, review.id)).toBe("in_review");
    // Reorder: the lane the card is in does not change.
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l].reverse()) });
    expect(laneOf(store, review.id)).toBe("in_review");
    const restarted = InboxStore.open(dir);
    expect(restarted.board().lanes.map((l) => l.name)).toEqual([...store.board().lanes.map((l) => l.name)]);
    expect(restarted.board().rev).toBe(3);
    expect(restarted.cardWire(restarted.card(review.id)!).lane).toBe("in_review");
  });

  test("a card moved to a custom lane keeps the built-in column of its kind, so an older client reads it as before", () => {
    const { store, project } = world();
    const saved = store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l.slice(0, 3), { name: "QA", kind: "in_progress" }, ...l.slice(3)]) });
    const qa = saved.lanes.find((l) => l.name === "QA")!;
    const card = store.createCard({ project_id: project.id, by: PERSON, title: "Work" }).card;
    const moved = store.updateCard(card.id, { by: PERSON, lane: qa.id });
    expect(moved.column).toBe("in_progress");
    expect(laneOf(store, card.id)).toBe(qa.id);
    // An older client asking for in_progress again does not move the card out of QA.
    store.updateCard(card.id, { by: AGENT, column: "in_progress", say: "still going" });
    expect(laneOf(store, card.id)).toBe(qa.id);
    // An agent can name the column (by name, any case) and move the card exactly there.
    store.updateCard(card.id, { by: AGENT, column: "TODO" });
    expect(laneOf(store, card.id)).toBe("todo");
    store.updateCard(card.id, { by: AGENT, column: "qa" });
    expect(laneOf(store, card.id)).toBe(qa.id);
    expect(refusal(() => store.updateCard(card.id, { by: AGENT, lane: "nowhere" }))).toBe("lane_not_found");
  });

  test("removing a column with cards needs a destination, and writes nothing until it has one", () => {
    const { store, project } = world();
    const card = store.createCard({ project_id: project.id, by: AGENT, title: "In todo" }).card;
    const without = edit(store, (l) => l.filter((x) => x.id !== "todo"));
    const before = store.board().rev;
    expect(refusal(() => store.setBoardLanes({ by: PERSON, lanes: without }))).toBe("lane_not_empty");
    expect(store.board().rev).toBe(before);
    expect(laneOf(store, card.id)).toBe("todo");
    store.setBoardLanes({ by: PERSON, lanes: without, move_to: { todo: "In progress" } });
    expect(laneOf(store, card.id)).toBe("in_progress");
    expect(store.card(card.id)!.column).toBe("in_progress");
    // An empty column goes without a word.
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.filter((x) => x.id !== "in_review")) });
    expect(store.board().lanes.some((l) => l.id === "in_review")).toBe(false);
  });

  test("every card reads in exactly one lane after any edit: nothing lost, nothing duplicated", () => {
    const { store, project } = world();
    const ids = (["backlog", "todo", "in_progress", "in_review", "done"] as const).map(
      (column) => store.createCard({ project_id: project.id, by: PERSON, title: `c ${column}`, column, ...(column === "in_review" ? { you: "look" } : {}) }).card.id,
    );
    store.setBoardLanes({ by: PERSON, lanes: [{ name: "Todo" }, { name: "Working" }, { name: "Done", kind: "done" }], default_lane: "Todo", move_to: { backlog: "Todo", todo: "Todo", in_progress: "Working", in_review: "Working", done: "Done" } });
    const board = store.board();
    expect(board.lanes.map((l) => l.name)).toEqual(["Todo", "Working", "Done"]);
    for (const id of ids) {
      const wire = store.cardWire(store.card(id)!);
      expect(board.lanes.filter((l) => l.id === wire.lane)).toHaveLength(1);
    }
    expect([...store.laneCardCounts().values()].reduce((a, b) => a + b, 0)).toBe(ids.length);
    // The card that was in review lost its "You:" line when it left the review column.
    expect(store.card(ids[3]!)!.you).toBeNull();
  });

  test("reset puts every card in the built-in column of its kind and loses none", () => {
    const { store, project } = world();
    store.setBoardLanes({ by: PERSON, lanes: [{ name: "Ideas", kind: "backlog" }, { name: "Drafting", kind: "in_progress" }, { name: "Published", kind: "done" }], default_lane: "Ideas" });
    const [ideas, drafting, published] = store.board().lanes;
    const a = store.createCard({ project_id: project.id, by: PERSON, title: "a", lane: ideas!.id }).card;
    const b = store.createCard({ project_id: project.id, by: PERSON, title: "b", lane: drafting!.id }).card;
    const c = store.createCard({ project_id: project.id, by: PERSON, title: "c", lane: published!.id }).card;
    store.resetBoardLanes({ by: PERSON });
    expect(store.board().lanes.map((l) => l.id)).toEqual(["backlog", "todo", "in_progress", "in_review", "done"]);
    expect([a, b, c].map((card) => laneOf(store, card.id))).toEqual(["backlog", "in_progress", "done"]);
  });

  test("two people editing: the second edit on an old list is refused and changes nothing", () => {
    const { store } = world();
    const first = store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, name: "Next" } : x))), if_rev: 0 });
    expect(refusal(() => store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, name: "Soon" } : x))), if_rev: 0 }))).toBe("board_changed");
    expect(store.board().rev).toBe(first.rev);
    expect(store.board().lanes.find((l) => l.id === "todo")!.name).toBe("Next");
  });

  test("a bad list is refused whole: empty or duplicate names, no Done column, a bad colour, an agent", () => {
    const { store } = world();
    const code = (lanes: unknown[], extra: Record<string, unknown> = {}) => refusal(() => store.setBoardLanes({ by: PERSON, lanes, ...extra }));
    expect(code(edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, name: "  " } : x))))).toBe("validation_error");
    expect(code(edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, name: "backlog" } : x))))).toBe("validation_error");
    expect(code(edit(store, (l) => l.filter((x) => x.kind !== "done")))).toBe("validation_error");
    expect(code(edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, color: "blue" } : x))))).toBe("validation_error");
    expect(code(edit(store, (l) => l.map((x) => (x.id === "todo" ? { ...x, name: "x".repeat(41) } : x))))).toBe("validation_error");
    expect(code(edit(store, () => undefined), { default_lane: "done" })).toBe("validation_error");
    expect(refusal(() => store.setBoardLanes({ by: AGENT, lanes: edit(store, () => undefined) }))).toBe("board_person_only");
    expect(store.board().rev).toBe(0);
  });

  test("Unicode and long names are kept as written; a name that differs only in case is the same name", () => {
    const { store } = world();
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l, { name: "בדיקה ✅ 品質", kind: "in_progress" }]) });
    expect(store.board().lanes.at(-1)!.name).toBe("בדיקה ✅ 品質");
    expect(refusal(() => store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l, { name: "TODO" }]) }))).toBe("validation_error");
  });

  test("an agent cannot move a card the person parked in Backlog into another Backlog column either", () => {
    const { store, project } = world();
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [{ name: "Ideas", kind: "backlog" }, ...l]) });
    const parked = store.createCard({ project_id: project.id, by: PERSON, title: "mine" }).card;
    const ideas = store.board().lanes.find((l) => l.name === "Ideas")!;
    expect(refusal(() => store.updateCard(parked.id, { by: AGENT, lane: ideas.id }))).toBe("card_backlog_person_only");
  });

  test("the cancelled card comes back to the column it left", () => {
    const { store, project } = world();
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l, { name: "QA", kind: "in_progress" }]) });
    const qa = store.board().lanes.find((l) => l.name === "QA")!;
    const card = store.createCard({ project_id: project.id, by: PERSON, title: "x", lane: qa.id }).card;
    store.updateCard(card.id, { by: PERSON, column: "dropped" });
    expect(store.cardWire(store.card(card.id)!).lane).toBeNull();
    store.updateCard(card.id, { by: PERSON, restore: true });
    expect(laneOf(store, card.id)).toBe(qa.id);
  });

  test("a pin-only write after an edit is not news to the person", () => {
    const { store, project } = world();
    const card = store.createCard({ project_id: project.id, by: AGENT, title: "agent work", column: "todo" }).card;
    const before = store.cardWire(store.card(card.id)!).heard_seq;
    // Reorder so another lane of the same kind comes first: the card is pinned where it was.
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [{ name: "Early", kind: "todo" }, ...l]) });
    expect(laneOf(store, card.id)).toBe("todo");
    expect(store.cardWire(store.card(card.id)!).heard_seq).toBe(before);
    expect(inboxLaneOf(store.card(card.id)!, store.board()).name).toBe("Todo");
  });
});

describe("board columns: a built-in id is just an id", () => {
  test("the In review column can be renamed and made an In progress column; its cards follow, and an old agent's `in_review` lands in the first In review column left", () => {
    const { store, project } = world();
    const card = store.createCard({ project_id: project.id, by: PERSON, title: "Check", column: "in_review" }).card;
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.map((x) => (x.id === "in_review" ? { ...x, name: "Implementation", kind: "in_progress" } : x))) });
    expect(store.card(card.id)!.column).toBe("in_progress");
    expect(laneOf(store, card.id)).toBe("in_review");
    expect(store.cardWire(store.card(card.id)!).lane).toBe("in_review");
    // No lane of the kind In review is left: such a move reads in the default column, so the card is never hidden.
    const moved = store.updateCard(card.id, { by: PERSON, column: "in_review" });
    expect(store.board().lanes.some((l) => l.id === store.cardWire(moved).lane)).toBe(true);
  });
});

describe("board columns: an orchestrator keeps its own state apart from the lane", () => {
  test("a card in a lane with another column given keeps that column, survives a reorder, and keeps its You line", () => {
    const { store, project } = world();
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => l.map((x) => (x.id === "in_progress" ? { ...x, name: "Staging" } : x))) });
    const card = store.createCard({ project_id: project.id, by: AGENT, title: "Release", lane: "Staging", column: "in_review", you: "Verify it" }).card;
    expect(card.column).toBe("in_review");
    expect(laneOf(store, card.id)).toBe("in_progress");
    store.setBoardLanes({ by: PERSON, lanes: edit(store, (l) => [...l].reverse()) });
    const kept = store.card(card.id)!;
    expect(kept.column).toBe("in_review");
    expect(kept.you).toBe("Verify it");
    expect(laneOf(store, card.id)).toBe("in_progress");
  });
});

describe("board columns: finished work stays apart", () => {
  test("a Done column takes only done cards, and a done card goes only to a Done column", () => {
    const { store, project } = world();
    const card = store.createCard({ project_id: project.id, by: AGENT, title: "x" }).card;
    expect(refusal(() => store.updateCard(card.id, { by: AGENT, column: "done", lane: "todo" }))).toBe("validation_error");
    expect(refusal(() => store.updateCard(card.id, { by: AGENT, column: "todo", lane: "done" }))).toBe("validation_error");
    store.updateCard(card.id, { by: AGENT, column: "done", lane: "done" });
    expect(store.card(card.id)!.column).toBe("done");
  });
});
