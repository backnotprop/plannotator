/**
 * The person's bulk move (the Board's select mode, `store.moveCards`): every card moves, or none does.
 * The failures these guard: half a selection moved when one card was refused (gone, named twice, sent to
 * Cancelled without a reason), an agent using the person's bulk move, and a card already in place written
 * again (a line that would read as news).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PERSON: InboxAuthor = { kind: "person" };
const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-cards-move-"));
  roots.push(dir);
  let now = Date.parse("2026-12-09T12:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((now += 1000)) });
  const harbor = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const ledger = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const card = (projectId: string, title: string, column: "backlog" | "todo" = "backlog") => store.createCard({ project_id: projectId, by: PERSON, title, column }).card;
  return { dir, store, harbor, ledger, card };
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

/** Every card line written so far, across both projects' files. */
function cardLines(dir: string, store: InboxStore, projects: { id: string }[]): number {
  let n = 0;
  for (const project of projects) {
    const key = store.project(project.id)!.key;
    n += readFileSync(join(dir, "inbox", "projects", key, "cards.jsonl"), "utf8").split("\n").filter(Boolean).length;
  }
  return n;
}

test("every card moves to its column, across projects, each with its own move", () => {
  const { store, harbor, ledger, card } = world();
  const a = card(harbor.id, "Fix the dock schedule");
  const b = card(ledger.id, "Reconcile March", "todo");
  const c = card(harbor.id, "Tide table import", "todo");
  const moved = store.moveCards(
    [
      { id: a.id, column: "in_review" },
      { id: b.id, column: "in_review" },
      { id: c.id, column: "done" },
    ],
    PERSON,
  );
  expect(moved.map((m) => [m.id, m.column])).toEqual([
    [a.id, "in_review"],
    [b.id, "in_review"],
    [c.id, "done"],
  ]);
  expect(store.card(a.id)!.column).toBe("in_review");
  expect(store.card(b.id)!.column).toBe("in_review");
  expect(store.card(c.id)!.column).toBe("done");
  expect(store.card(a.id)!.moved_by).toEqual(PERSON);
});

test("one refused card refuses them all, with nothing written", () => {
  const { dir, store, harbor, ledger, card } = world();
  const a = card(harbor.id, "Fix the dock schedule");
  const b = card(ledger.id, "Reconcile March", "todo");
  const before = cardLines(dir, store, [harbor, ledger]);
  const cursor = store.cursor();
  // A card that is not there, at the end: the first two were checked and would have moved.
  expect(refusal(() => store.moveCards([{ id: a.id, column: "done" }, { id: b.id, column: "done" }, { id: "crd_00000000000000000000000000", column: "done" }], PERSON))).toBe("card_not_found");
  // The same card twice.
  expect(refusal(() => store.moveCards([{ id: a.id, column: "todo" }, { id: a.id, column: "done" }], PERSON))).toBe("validation_error");
  // A column the store does not know, after a good move.
  expect(refusal(() => store.moveCards([{ id: a.id, column: "todo" }, { id: b.id, column: "later" }], PERSON))).toBe("validation_error");
  // Cancelled takes a card's own reason: never in a bulk move.
  expect(refusal(() => store.moveCards([{ id: a.id, column: "todo" }, { id: b.id, column: "dropped" }], PERSON))).toBe("validation_error");
  expect(refusal(() => store.moveCards([], PERSON))).toBe("validation_error");
  expect(store.card(a.id)!.column).toBe("backlog");
  expect(store.card(b.id)!.column).toBe("todo");
  expect(cardLines(dir, store, [harbor, ledger])).toBe(before);
  expect(store.cursor()).toBe(cursor);
});

test("only the person moves cards together", () => {
  const { store, harbor, card } = world();
  const a = card(harbor.id, "Fix the dock schedule", "todo");
  expect(refusal(() => store.moveCards([{ id: a.id, column: "in_progress" }], AGENT))).toBe("card_person_only");
  expect(store.card(a.id)!.column).toBe("todo");
});

test("a card already in its column is left as it is: no line, its moved_at kept", () => {
  const { dir, store, harbor, ledger, card } = world();
  const a = card(harbor.id, "Fix the dock schedule", "todo");
  const b = card(ledger.id, "Reconcile March");
  const before = cardLines(dir, store, [harbor, ledger]);
  const moved = store.moveCards([{ id: a.id, column: "todo" }, { id: b.id, column: "todo" }], PERSON);
  expect(moved.map((m) => m.column)).toEqual(["todo", "todo"]);
  expect(store.card(a.id)!.moved_at).toBe(a.moved_at);
  expect(cardLines(dir, store, [harbor, ledger])).toBe(before + 1);
});

test("an older column id still reads, as for one card's move", () => {
  const { store, harbor, card } = world();
  const a = card(harbor.id, "Fix the dock schedule");
  expect(store.moveCards([{ id: a.id, column: "In-Progress" }], PERSON)[0]!.column).toBe("in_progress");
});
