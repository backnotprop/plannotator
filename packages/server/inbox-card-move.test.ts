/**
 * Multiple Inboxes: the person's moves on a Board card (inbox-card-move.ts) run in the Inbox holding the card, with no
 * Inbox running. What can regress: "No card" for a card in a second Inbox, or its move written in the first Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { cardStoreOf, personCardMove } from "./inbox-card-move";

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
