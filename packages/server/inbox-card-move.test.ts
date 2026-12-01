/**
 * Multiple Inboxes: the person's moves on a Board card (inbox-card-move.ts) run in the Inbox holding the card, with no
 * Inbox running. What can regress: "No card" for a card in a second Inbox, or its move written in the first Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { cardStoreOf, personCardDropsSeen, personCardMove, personNewCard } from "./inbox-card-move";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a card in a second Inbox is found and moved there, nothing written in the first", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-card-move-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  const { card } = box.createCard({ project_id: project.id, by: { kind: "person" }, title: "Retry worker" });
  expect(cardStoreOf(stores, card.id)).toBe(box);
  const moved = personCardMove(stores, card.id, { op: "move", column: "in_progress" });
  expect([moved.store === box, moved.card.column]).toEqual([true, "in_progress"]);
  expect(box.card(card.id)!.column).toBe("in_progress");
  expect(stores.first.changesSince(0)).toEqual([]);
});

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-card-new-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  return { stores, box, project };
}

test("a New card sent to a second Inbox's thread is made there, in that thread's project, nothing written in the first", () => {
  const { stores, box, project } = world();
  const thread = box.startPersonThread({ project_id: project.id, body: "Retry the worker.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k1" }).message;
  const made = personNewCard(stores, { title: "Retry worker", column: "todo", thread_id: thread.id });
  expect(made.card.project_id).toBe(project.id);
  expect(box.card(made.card.id)).not.toBeNull();
  expect(stores.first.changesSince(0)).toEqual([]);
});

test("the merged Board's tag (the first Inbox's id for a name both keep) put on a second Inbox's card is that Inbox's tag of the name", () => {
  const { stores, box, project } = world();
  const shown = stores.first.createInitiative({ name: "Payments", by: { kind: "person" } });
  const own = box.createInitiative({ name: "payments", by: { kind: "person" } });
  const { card } = box.createCard({ project_id: project.id, by: { kind: "person" }, title: "Retry worker" });
  const moved = personCardMove(stores, card.id, { op: "initiative", initiative: shown.id });
  expect(moved.card.initiative).toBe(own.id);
  expect(box.initiatives().filter((tag) => tag.deleted_at === null).map((tag) => tag.id)).toEqual([own.id]);
});

test("the person's look at Dropped marks an agent's drop seen in the Inbox holding it", () => {
  const { stores, box, project } = world();
  const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };
  const { card } = box.createCard({ project_id: project.id, by: agent, title: "Old idea" });
  box.updateCard(card.id, { by: agent, column: "dropped", reason: "Not needed." });
  const seen = personCardDropsSeen(stores, { project: project.id, cards: [card.id] });
  expect(seen.map((one) => one.id)).toEqual([card.id]);
  expect(box.card(card.id)!.dropped?.seen_at).toBeTruthy();
});
