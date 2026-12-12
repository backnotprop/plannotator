/**
 * `POST /api/inbox/cards/move` (the Board's select mode): the person moves several cards at once, every one or none.
 * The failures these guard: a body the route should refuse reaching the store, half a selection moved when one card
 * was refused, and the route answering as a card id (`/cards/:id`) instead of the bulk move.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-cards-move-")));
  roots.push(root);
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false, board: true });
  servers.push(server);
  const harbor = server.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const ledger = server.store.ensureProject({ name: "ledger", root: join(root, "ledger") });
  const card = (projectId: string, title: string) => server.store.createCard({ project_id: projectId, by: { kind: "person" }, title, column: "todo" }).card;
  const post = (body: unknown, method = "POST") =>
    fetch(`http://127.0.0.1:${server.port}/api/inbox/cards/move`, { method, headers: { "Content-Type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  return { server, harbor, ledger, card, post };
}

test("every card named moves, across projects; the answer is each card as it is now", async () => {
  const { server, harbor, ledger, card, post } = await world();
  const a = card(harbor.id, "Fix the dock schedule");
  const b = card(ledger.id, "Reconcile March");
  const answer = await post({ moves: [{ card: a.id, column: "in_review" }, { card: b.id, column: "in_review" }] });
  expect(answer.status).toBe(200);
  const { cards } = (await answer.json()) as { cards: { id: string; column: string }[] };
  expect(cards.map((c) => [c.id, c.column])).toEqual([
    [a.id, "in_review"],
    [b.id, "in_review"],
  ]);
  expect(server.store.card(a.id)!.column).toBe("in_review");
  expect(server.store.card(b.id)!.column).toBe("in_review");
});

test("one card refused: none moves, and the refusal names it", async () => {
  const { server, harbor, card, post } = await world();
  const a = card(harbor.id, "Fix the dock schedule");
  const missing = "crd_00000000000000000000000000";
  const answer = await post({ moves: [{ card: a.id, column: "done" }, { card: missing, column: "done" }] });
  expect(answer.status).toBe(404);
  expect(JSON.stringify(await answer.json())).toContain(missing);
  expect(server.store.card(a.id)!.column).toBe("todo");
  // Cancelled is never a bulk move: it takes a card's own reason.
  expect((await post({ moves: [{ card: a.id, column: "dropped" }] })).status).toBe(422);
  expect(server.store.card(a.id)!.column).toBe("todo");
});

test("the body is checked before the store: moves is 1 to 1000 of { card: crd_, column }", async () => {
  const { server, harbor, card, post } = await world();
  const a = card(harbor.id, "Fix the dock schedule");
  for (const body of [{}, { moves: [] }, { moves: "all" }, { moves: [null] }, { moves: [{ card: "thr_1", column: "done" }] }, { moves: [{ column: "done" }] }]) {
    expect((await post(body)).status).toBe(422);
  }
  const many = Array.from({ length: 1001 }, () => ({ card: a.id, column: "done" }));
  expect((await post({ moves: many })).status).toBe(422);
  expect((await post({ moves: [{ card: a.id, column: "later" }] })).status).toBe(422);
  expect((await post(null, "GET")).status).toBe(405);
  expect(server.store.card(a.id)!.column).toBe("todo");
});
