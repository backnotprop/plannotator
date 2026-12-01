/**
 * The person's moves on a card (`POST /api/inbox/cards/:id`, moved out of inbox.ts). Multiple Inboxes: a card is
 * moved in the Inbox holding it (`cardStoreOf`); with one Inbox that is the first store, unasked, as before.
 */
import { isInboxId } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { storeHolding } from "./inbox-event-payload";

/** The store holding card `id`; the first when none does (its 404 is the first store's, as before). */
export function cardStoreOf(stores: InboxRouter, id: string): InboxStore {
  return storeHolding(stores, (one) => one.card(id));
}

/**
 * `op` move (`column`, any; a move to dropped may carry `reason`), icebox (a window from before v2: Backlog, where
 * the Icebox folded in), drop (`reason` optional), restore (back to the column the card left for Dropped), edit,
 * link, unlink, send, initiative. Answers the card as moved and the store it is in.
 */
export function personCardMove(stores: InboxRouter, id: string, body: Record<string, unknown>) {
  if (!isInboxId("crd", id)) throw new InboxError("validation_error", "A card id (crd_).", { field: "card" });
  const store = cardStoreOf(stores, id);
  const by = { kind: "person" } as const;
  const reason = body.reason === undefined || body.reason === null || body.reason === "" ? undefined : body.reason;
  const moved = () => {
    switch (body.op) {
      case "move":
        if (body.column === undefined) throw new InboxError("validation_error", "column: where the card goes.", { field: "column" });
        return store.updateCard(id, { by, column: body.column, reason: body.column === "dropped" ? reason : undefined });
      case "icebox":
        return store.updateCard(id, { by, column: "backlog" });
      case "drop":
        return store.updateCard(id, { by, column: "dropped", reason });
      case "restore":
        return store.updateCard(id, { by, restore: true });
      case "edit":
        // The opened card: the title and the notes (either; notes "" or null clears them).
        return store.updateCard(id, { by, title: body.title === undefined ? undefined : body.title, notes: body.notes === undefined ? undefined : body.notes ?? "" });
      case "link":
        // A thread or a reference (issue, PR) the person links from the opened card.
        return store.updateCard(id, { by, threads: body.thread_id ? [body.thread_id] : [], refs: body.ref ? [body.ref] : [] });
      case "unlink":
        // A link (issue, PR, web link) the person removes from the opened card, by its `url`.
        return store.unlinkCardRef(id, body.url);
      case "send":
        // Sent to an agent: `thread_id` is the thread the window just started for it (compose's Send).
        return store.sendCard(id, { thread_id: body.thread_id });
      case "initiative":
        // The card's initiative (approval "board-initiatives"): an `ini_` id, or null for none. A linked machine's
        // window names it by `name` instead: the live tag of that name here, made when none is.
        if (body.initiative === undefined && body.name !== undefined) return store.setCardInitiativeNamed(id, body.name, by);
        if (body.initiative === undefined) throw new InboxError("validation_error", "initiative: an ini_ id, or null for none.", { field: "initiative" });
        return store.setCardInitiative(id, body.initiative, by);
      default:
        throw new InboxError("validation_error", "op: move, icebox, drop, restore, edit, link, unlink, send or initiative.", { field: "op" });
    }
  };
  return { card: moved(), store };
}
