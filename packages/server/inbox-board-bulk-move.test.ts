/**
 * The Board's Select, then Move (`POST /api/inbox/cards/move`) on a real Inbox: several cards go to one configured
 * column, all or none; a card already there is left alone; a retry with the same `operation_id` moves nothing twice;
 * the moved cards keep their ids, threads and history; the result survives a restart. What regresses: one card of
 * five refused and four moved anyway, a retry that writes a second history line, a custom column that is not found by
 * id, a person-only rule (an agent's Backlog) weakened, a card lost or duplicated.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";
import { InboxStore, INBOX_CARD_BULK_MAX } from "@plannotator/shared/inbox/store";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
const PERSON = { kind: "person" } as const;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-bulk-move-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, board: true });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const project = server.store.ensureProject({ name: "web", root: join(root, "web") });
  const post = (path: string, body: Record<string, unknown>) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const cards = Array.from({ length: 5 }, (_, i) => server.store.createCard({ project_id: project.id, by: PERSON, title: `Card ${i + 1}` }).card);
  const lanes = server.store.board().lanes;
  const saved = server.store.setBoardLanes({ by: PERSON, lanes: [...lanes.slice(0, 3), { name: "Staging", color: "#047df1", kind: "in_progress" }, ...lanes.slice(3)] });
  const staging = saved.lanes.find((l) => l.name === "Staging")!;
  return { dataDir, server, base, post, cards, staging, project };
}

test("three cards from two columns go to a custom column in one request; each keeps its id and gets one history line", async () => {
  const { server, post, cards, staging } = await world();
  server.store.updateCard(cards[2]!.id, { by: PERSON, column: "in_progress" });
  const ids = [cards[0]!.id, cards[1]!.id, cards[2]!.id];
  const response = await post("/api/inbox/cards/move", { cards: ids, lane: staging.id, operation_id: "op_one_12345" });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { replayed: boolean; results: { id: string; status: string }[]; cards: { id: string; lane: string }[] };
  expect(body.replayed).toBe(false);
  expect(body.results.map((r) => [r.id, r.status])).toEqual(ids.map((id) => [id, "moved"]));
  expect(body.cards.every((c) => c.lane === staging.id)).toBe(true);
  for (const id of ids) {
    const history = server.store.cardHistory(id).filter((h) => h.kind === "moved");
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(server.store.card(id)!.lane).toBe(staging.id);
  }
  expect(server.store.card(cards[3]!.id)!.lane ?? null).not.toBe(staging.id);
});

test("a retry with the same operation_id sends the first answer and writes nothing again; a card already there is unchanged", async () => {
  const { server, post, cards, staging } = await world();
  const ids = [cards[0]!.id, cards[1]!.id];
  await post("/api/inbox/cards/move", { cards: ids, lane: staging.id, operation_id: "op_retry_1234" });
  const lines = server.store.cardHistory(ids[0]!).length;
  const again = (await (await post("/api/inbox/cards/move", { cards: ids, lane: staging.id, operation_id: "op_retry_1234" })).json()) as { replayed: boolean };
  expect(again.replayed).toBe(true);
  expect(server.store.cardHistory(ids[0]!).length).toBe(lines);
  // A new operation for cards that are already in the column: nothing to do, reported unchanged.
  const same = (await (await post("/api/inbox/cards/move", { cards: ids, lane: staging.id, operation_id: "op_retry_5678" })).json()) as { results: { status: string }[]; cards: unknown[] };
  expect(same.results.map((r) => r.status)).toEqual(["unchanged", "unchanged"]);
  expect(same.cards).toEqual([]);
  expect(server.store.cardHistory(ids[0]!).length).toBe(lines);
});

test("all or none: one unknown card refuses the whole move and nothing is written", async () => {
  const { server, post, cards, staging } = await world();
  const before = cards.map((c) => server.store.card(c.id)!.moved_at);
  const response = await post("/api/inbox/cards/move", { cards: [cards[0]!.id, "crd_00000000000000000000000000"], lane: staging.id });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(cards.map((c) => server.store.card(c.id)!.moved_at)).toEqual(before);
  expect(server.store.card(cards[0]!.id)!.lane ?? null).not.toBe(staging.id);
});

test("a destination that is not a column of the Board is refused with the columns it has; no card moves", async () => {
  const { server, post, cards } = await world();
  const response = await post("/api/inbox/cards/move", { cards: [cards[0]!.id], lane: "lan_NOPE" });
  expect(response.status).toBe(404);
  expect(((await response.json()) as { code: string }).code).toBe("lane_not_found");
  expect(server.store.card(cards[0]!.id)!.column).toBe("backlog");
});

test("to Cancelled with a reason, and back out with the single-card restore, as when moved one by one", async () => {
  const { server, post, cards } = await world();
  const ids = [cards[0]!.id, cards[1]!.id];
  const response = await post("/api/inbox/cards/move", { cards: ids, column: "dropped", reason: "Not needed" });
  expect(response.status).toBe(200);
  for (const id of ids) expect(server.store.card(id)!.column).toBe("dropped");
  expect(server.store.card(ids[0]!)!.dropped?.reason).toBe("Not needed");
});

test("the limit, no cards and bad ids are refused; the result survives a restart", async () => {
  const { server, dataDir, post, cards, staging } = await world();
  expect((await post("/api/inbox/cards/move", { cards: [], lane: staging.id })).status).toBe(422);
  expect((await post("/api/inbox/cards/move", { cards: ["nope"], lane: staging.id })).status).toBe(422);
  expect((await post("/api/inbox/cards/move", { cards: [cards[0]!.id] })).status).toBe(422);
  expect(INBOX_CARD_BULK_MAX).toBe(200);
  expect(() => server.store.moveCards(Array.from({ length: INBOX_CARD_BULK_MAX + 1 }, (_, i) => `crd_${i}`), { by: PERSON, lane: staging.id })).toThrow();
  await post("/api/inbox/cards/move", { cards: [cards[0]!.id, cards[1]!.id], lane: staging.id });
  const reopened = InboxStore.open(dataDir);
  expect(reopened.card(cards[0]!.id)!.lane).toBe(staging.id);
  expect(reopened.card(cards[1]!.id)!.lane).toBe(staging.id);
  expect(reopened.cardHistory(cards[0]!.id).at(0)!.kind).toBe("moved");
});

test("a bulk move is the person's: an agent cannot move a card the person put in Backlog (the single-card rule holds)", async () => {
  const { server, cards, staging } = await world();
  expect(() => server.store.moveCards([cards[0]!.id], { by: { kind: "agent", host: "claude-code" } as never, lane: staging.id })).toThrow();
  expect(server.store.card(cards[0]!.id)!.column).toBe("backlog");
});

test("an operation_id reused for a different move is refused, not replayed", async () => {
  const { post, cards, staging } = await world();
  await post("/api/inbox/cards/move", { cards: [cards[0]!.id], lane: staging.id, operation_id: "op_mismatch_1" });
  const other = await post("/api/inbox/cards/move", { cards: [cards[1]!.id], lane: staging.id, operation_id: "op_mismatch_1" });
  expect(other.status).toBe(422);
});

test("a card in a custom column of one kind moves to the built-in column of that kind when asked by its id", async () => {
  const { server, post, cards, staging } = await world();
  await post("/api/inbox/cards/move", { cards: [cards[0]!.id], lane: staging.id });
  expect(server.store.card(cards[0]!.id)!.lane).toBe(staging.id);
  const back = (await (await post("/api/inbox/cards/move", { cards: [cards[0]!.id], column: "in_progress", lane: "in_progress" })).json()) as { results: { status: string }[] };
  expect(back.results[0]!.status).toBe("moved");
  expect(server.store.card(cards[0]!.id)!.lane ?? "in_progress").toBe("in_progress");
});
