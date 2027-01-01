/**
 * The Board columns routes (inbox-board-columns.ts) over a real store, without a running Inbox: POST only, the page's
 * session checked, a bad list refused before anything is written, a placement only for a card in the state its column
 * counts as, and the answer the window reads (`board_columns`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultInboxBoardColumns, type InboxAuthor } from "@plannotator/core/inbox-types";
import { createInboxBoardColumns, INBOX_BOARD_COLUMNS_FILE } from "@plannotator/shared/inbox/board-columns";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxBoardColumnsRoute } from "./inbox-board-columns";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PERSON: InboxAuthor = { kind: "person" };
const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-board-columns-route-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const told = { windows: 0 };
  const route = createInboxBoardColumnsRoute({
    columns: () => createInboxBoardColumns(store),
    serverSession: "page-1",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChanged: () => void told.windows++,
  });
  /** The route's answer, a refusal as the handler's catch would send it (its code). */
  const call = async (path: string, body: unknown, method = "POST"): Promise<{ status: number; body: any }> => {
    const req = new Request(`http://127.0.0.1${path}`, { method, ...(method === "POST" ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    try {
      const res = await route(req, new URL(req.url));
      if (!res) return { status: 0, body: null };
      return { status: res.status, body: await res.json() };
    } catch (error) {
      if (error instanceof InboxError) return { status: 422, body: { code: error.code } };
      throw error;
    }
  };
  return { store, project, call, dir: store.dir, told };
}

const SEVEN = [
  { id: "backlog", name: "Backlog", color: "grey", counts_as: "backlog" },
  { id: "todo", name: "Approved", color: "blue", counts_as: "todo" },
  { id: "col_spec", name: "Specification", color: "blue", counts_as: "in_progress" },
  { id: "col_impl", name: "Implementation", color: "amber", counts_as: "in_progress" },
  { id: "in_review", name: "Review", color: "amber", counts_as: "in_review" },
  { id: "col_stage", name: "Staging", color: "green", counts_as: "in_review" },
  { id: "done", name: "Done", color: "green", counts_as: "done" },
];

describe("Board columns: the routes", () => {
  test("only its own paths, POST only, the page's session checked", async () => {
    const { call, dir } = world();
    expect((await call("/api/inbox/board/intro", {})).status).toBe(0);
    expect((await call("/api/inbox/board/columns", null, "GET")).status).toBe(405);
    expect((await call("/api/inbox/board/columns", { serverSession: "page-0", columns: SEVEN })).status).toBe(409);
    expect(existsSync(join(dir, INBOX_BOARD_COLUMNS_FILE))).toBe(false);
  });

  test("a list that leaves a state with no column, or a bad name or colour, is refused and nothing is written", async () => {
    const { call, dir } = world();
    for (const columns of [undefined, [], SEVEN.filter((c) => c.counts_as !== "done"), SEVEN.map((c) => ({ ...c, color: "purple" })), SEVEN.map((c) => ({ ...c, name: "" }))]) {
      expect(await call("/api/inbox/board/columns", { serverSession: "page-1", columns })).toEqual({ status: 422, body: { code: "validation_error" } });
    }
    expect(existsSync(join(dir, INBOX_BOARD_COLUMNS_FILE))).toBe(false);
  });

  test("a saved list answers board_columns; place takes a card in its column's state and refuses one that is not", async () => {
    const { call, store, project } = world();
    const saved = await call("/api/inbox/board/columns", { serverSession: "page-1", columns: SEVEN });
    expect(saved.status).toBe(200);
    expect(saved.body.board_columns.rev).toBe(1);
    expect(saved.body.board_columns.columns.map((c: { name: string }) => c.name)).toEqual(SEVEN.map((c) => c.name));
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Retry webhooks" });
    expect((await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_impl" })).body).toEqual({ code: "validation_error" });
    store.updateCard(card.id, { by: PERSON, column: "in_progress" });
    const placed = await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_impl" });
    expect(placed.body.board_columns.placed[card.id]).toEqual({ lane: "col_impl", at: store.card(card.id)!.moved_at });
    expect((await call("/api/inbox/board/columns/place", { cards: ["not-a-card"], lane: "col_impl" })).body).toEqual({ code: "validation_error" });
    // Restore default columns: the five, no placement.
    const restored = await call("/api/inbox/board/columns", { columns: defaultInboxBoardColumns(), placed: {} });
    expect(restored.body.board_columns).toEqual({ rev: 3, columns: defaultInboxBoardColumns(), placed: {} });
  });

  test("an editor’s change made before another window’s is not written: the columns now come back, `stale`; a placement since does not count", async () => {
    const { call, store, project } = world();
    const first = (await call("/api/inbox/board/columns", { columns: SEVEN, rev: 0 })).body.board_columns;
    // A card placed in another window: the columns did not change, so an editor that saw rev 1 still saves.
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Retry webhooks", column: "in_progress" });
    await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_impl" });
    const renamed = SEVEN.map((c) => (c.id === "col_impl" ? { ...c, name: "Build" } : c));
    const second = await call("/api/inbox/board/columns", { columns: renamed, rev: first.rev });
    expect([second.body.stale, second.body.board_columns.rev]).toEqual([undefined, 3]);
    // Another editor, still at rev 1, deletes Staging: refused, nothing written, the columns now in the answer.
    const stale = await call("/api/inbox/board/columns", { columns: SEVEN.filter((c) => c.id !== "col_stage"), rev: first.rev });
    expect(stale.status).toBe(200);
    expect(stale.body.stale).toBe(true);
    expect(stale.body.board_columns.rev).toBe(3);
    expect(stale.body.board_columns.columns.map((c: { name: string }) => c.name)).toContain("Build");
    expect(stale.body.board_columns.columns.map((c: { id: string }) => c.id)).toContain("col_stage");
  });

  test("a place in a column deleted since places nothing and answers the columns now, `gone`", async () => {
    const { call, store, project } = world();
    await call("/api/inbox/board/columns", { columns: SEVEN });
    await call("/api/inbox/board/columns", { columns: SEVEN.filter((c) => c.id !== "col_stage") });
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Export", column: "in_review", you: "Read the diff" });
    const gone = await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_stage" });
    expect([gone.status, gone.body.gone, gone.body.board_columns.rev, gone.body.board_columns.placed]).toEqual([200, true, 2, {}]);
  });

  test("other windows hear a columns change or a placement, and nothing when nothing was written", async () => {
    const { call, store, project, told } = world();
    await call("/api/inbox/board/columns", { columns: SEVEN, rev: 0 });
    expect(told.windows).toBe(1);
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Export", column: "in_review", you: "Read the diff" });
    await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_stage" });
    expect(told.windows).toBe(2);
    // Stale, gone, refused or another page's session: nothing written, nobody told.
    await call("/api/inbox/board/columns", { columns: SEVEN.slice(1), rev: 0 });
    await call("/api/inbox/board/columns", { columns: [] });
    await call("/api/inbox/board/columns", { serverSession: "page-0", columns: SEVEN });
    await call("/api/inbox/board/columns/place", { cards: [card.id], lane: "col_gone" });
    expect(told.windows).toBe(2);
  });
});
