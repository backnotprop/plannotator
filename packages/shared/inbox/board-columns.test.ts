/**
 * The Board's columns as the person names them (board-columns.ts, core/inbox-board-columns.ts): what a Board that
 * never changed them shows, where a card lands after the person's and an agent's moves, a delete and its Undo, the
 * last column of a state, Restore default columns, and a file that does not read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultInboxBoardColumns, inboxBoardLaneOf, type InboxAuthor, type InboxBoardColumn, type InboxBoardColumnsWire, type InboxCard } from "@plannotator/core/inbox-types";
import { createInboxBoardColumns, INBOX_BOARD_COLUMNS_FILE } from "./board-columns";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const PERSON: InboxAuthor = { kind: "person" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-board-columns-"));
  roots.push(dir);
  let now = Date.parse("2026-12-09T12:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const columns = createInboxBoardColumns(store);
  const card = (title: string, column: InboxCard["column"] = "todo") =>
    store.createCard({ project_id: project.id, by: AGENT, title, column, ...(column === "in_review" ? { you: "Read the diff" } : {}) }).card;
  const laneOf = (id: string, wire: InboxBoardColumnsWire = columns.read()) => inboxBoardLaneOf(store.card(id)!, wire.columns, wire.placed)?.id ?? null;
  return { dir: store.dir, store, columns, card, laneOf, advance: (ms: number) => (now += ms) };
}

/** The software-delivery set: two columns count as In progress. */
const DELIVERY: InboxBoardColumn[] = [
  { id: "backlog", name: "Backlog", color: "grey", counts_as: "backlog" },
  { id: "todo", name: "Approved", color: "blue", counts_as: "todo" },
  { id: "col_spec", name: "Specification", color: "blue", counts_as: "in_progress" },
  { id: "col_impl", name: "Implementation", color: "amber", counts_as: "in_progress" },
  { id: "in_review", name: "Review", color: "amber", counts_as: "in_review" },
  { id: "col_stage", name: "Staging", color: "green", counts_as: "in_review" },
  { id: "done", name: "Done", color: "green", counts_as: "done" },
];

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("Board columns: the store", () => {
  test("a Board that never changed them reads the five defaults, today's lanes, and writes no file", () => {
    const { dir, columns, card, laneOf } = world();
    const read = columns.read();
    expect(read.rev).toBe(0);
    expect(read.columns.map((c) => [c.id, c.name, c.counts_as])).toEqual([
      ["backlog", "Backlog", "backlog"],
      ["todo", "Todo", "todo"],
      ["in_progress", "In progress", "in_progress"],
      ["in_review", "In review", "in_review"],
      ["done", "Done", "done"],
    ]);
    const made = card("Ship the docs", "in_review");
    expect(laneOf(made.id)).toBe("in_review");
    expect(existsSync(join(dir, INBOX_BOARD_COLUMNS_FILE))).toBe(false);
  });

  test("the person's move sets the state through their own move and the column by place; an agent's move clears the column", () => {
    const { dir, store, columns, card, laneOf, advance } = world();
    columns.set(DELIVERY);
    const made = card("Rate limits");
    expect(laneOf(made.id)).toBe("todo");
    // The window's move to Implementation: the state first (the person's move), then the column.
    advance(1000);
    store.updateCard(made.id, { by: PERSON, column: "in_progress" });
    columns.place([made.id], "col_impl");
    expect(laneOf(made.id)).toBe("col_impl");
    expect(statSync(join(dir, INBOX_BOARD_COLUMNS_FILE)).mode & 0o777).toBe(0o600);
    // Between two columns of one state: no state change, only the column.
    columns.place([made.id], "col_spec");
    expect(store.card(made.id)!.column).toBe("in_progress");
    expect(laneOf(made.id)).toBe("col_spec");
    // Not in the state the column counts as: refused, nothing changed.
    expect(code(() => columns.place([made.id], "col_stage"))).toBe("validation_error");
    expect(code(() => columns.place([made.id], "col_gone"))).toBe("validation_error");
    expect(code(() => columns.place(["crd_01JZZZZZZZZZZZZZZZZZZZZZZZ"], "col_spec"))).toBe("card_not_found");
    // An agent moves it on and back: it lands in the first column of its state, not where the person had put it.
    advance(1000);
    store.updateCard(made.id, { by: AGENT, column: "in_review", you: "Look at the diff" });
    expect(laneOf(made.id)).toBe("in_review");
    advance(1000);
    store.updateCard(made.id, { by: AGENT, column: "in_progress" });
    expect(laneOf(made.id)).toBe("col_spec");
    columns.place([made.id], "col_impl");
    advance(1000);
    store.updateCard(made.id, { by: AGENT, column: "in_review", you: "Again" });
    store.updateCard(made.id, { by: AGENT, column: "in_progress" });
    expect(laneOf(made.id)).toBe("col_spec");
  });

  test("deleting a column sends its cards to the first other column of the state, and its Undo brings them back", () => {
    const { store, columns, card, laneOf } = world();
    columns.set(DELIVERY);
    const a = card("Spec the API");
    const b = card("Wire the API");
    store.moveCards([{ id: a.id, column: "in_progress" }, { id: b.id, column: "in_progress" }], PERSON);
    columns.place([a.id, b.id], "col_impl");
    const before = columns.read();
    const deleted = columns.set(DELIVERY.filter((c) => c.id !== "col_impl"));
    expect([laneOf(a.id, deleted), laneOf(b.id, deleted)]).toEqual(["col_spec", "col_spec"]);
    // The window's Undo: the columns as they were (the placements were kept).
    const undone = columns.set(before.columns);
    expect([laneOf(a.id, undone), laneOf(b.id, undone)]).toEqual(["col_impl", "col_impl"]);
    expect(undone.rev).toBeGreaterThan(deleted.rev);
  });

  test("re-pointing a column falls its cards back; the last column of a state can neither go nor count as another", () => {
    const { store, columns, card, laneOf } = world();
    columns.set(DELIVERY);
    const a = card("Stage it");
    store.updateCard(a.id, { by: PERSON, column: "in_review" });
    columns.place([a.id], "col_stage");
    const repointed = columns.set(DELIVERY.map((c) => (c.id === "col_stage" ? { ...c, counts_as: "done" as const } : c)));
    expect(laneOf(a.id, repointed)).toBe("in_review");
    expect(store.card(a.id)!.column).toBe("in_review");
    // Approved is the only Todo column.
    expect(code(() => columns.set(DELIVERY.filter((c) => c.id !== "todo")))).toBe("validation_error");
    expect(code(() => columns.set(DELIVERY.map((c) => (c.id === "todo" ? { ...c, counts_as: "backlog" } : c))))).toBe("validation_error");
    // Bad shapes: no column, a name too long or blank, a colour off the palette, the same id twice.
    for (const bad of [[], DELIVERY.map((c, i) => (i === 0 ? { ...c, name: "  " } : c)), DELIVERY.map((c, i) => (i === 0 ? { ...c, name: "x".repeat(41) } : c)), DELIVERY.map((c, i) => (i === 0 ? { ...c, color: "#ff00ff" } : c)), [...DELIVERY, DELIVERY[2]]]) {
      expect(code(() => columns.set(bad))).toBe("validation_error");
    }
    expect(columns.read().columns.map((c) => c.id)).toEqual(DELIVERY.map((c) => c.id).map((id) => id));
  });

  test("Restore default columns puts the five back and clears every placement; its Undo brings both back", () => {
    const { store, columns, card, laneOf } = world();
    columns.set(DELIVERY);
    const a = card("Implement");
    store.updateCard(a.id, { by: PERSON, column: "in_progress" });
    columns.place([a.id], "col_impl");
    const before = columns.read();
    const restored = columns.set(defaultInboxBoardColumns(), {});
    expect(restored.columns).toEqual(defaultInboxBoardColumns());
    expect(restored.placed).toEqual({});
    expect(laneOf(a.id, restored)).toBe("in_progress");
    expect(store.card(a.id)!.column).toBe("in_progress");
    const undone = columns.set(before.columns, before.placed);
    expect(laneOf(a.id, undone)).toBe("col_impl");
    expect(code(() => columns.set(DELIVERY, []))).toBe("validation_error");
  });

  test("a file that does not read shows the defaults and moves aside on the next write; a newer one is never written over", () => {
    const { dir, columns } = world();
    const file = join(dir, INBOX_BOARD_COLUMNS_FILE);
    writeFileSync(file, "{ not json");
    expect(columns.read().columns).toEqual(defaultInboxBoardColumns());
    columns.set(DELIVERY);
    expect(readdirSync(dir).some((name) => name.startsWith(`${INBOX_BOARD_COLUMNS_FILE}.unreadable-`))).toBe(true);
    expect(columns.read().columns.length).toBe(7);
    // Only a file this version cannot write says so (the editor then shows the defaults read-only).
    expect(columns.read().newer).toBeUndefined();
    writeFileSync(file, JSON.stringify({ v: 2, columns: [] }));
    expect(columns.read().columns).toEqual(defaultInboxBoardColumns());
    expect(columns.read().newer).toBe(true);
    expect(code(() => columns.set(DELIVERY))).toBe("board_columns_newer");
    expect(JSON.parse(readFileSync(file, "utf8")).v).toBe(2);
  });
});
