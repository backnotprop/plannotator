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
      case "initiative": {
        // The card's initiative (approval "board-initiatives"): an `ini_` id, or null for none. A linked machine's
        // window names it by `name` instead: the live tag of that name here, made when none is.
        if (body.initiative === undefined && body.name !== undefined) return store.setCardInitiativeNamed(id, body.name, by);
        if (body.initiative === undefined) throw new InboxError("validation_error", "initiative: an ini_ id, or null for none.", { field: "initiative" });
        const name = otherInboxTagName(stores, store, body.initiative);
        return name === null ? store.setCardInitiative(id, body.initiative, by) : store.setCardInitiativeNamed(id, name, by);
      }
      default:
        throw new InboxError("validation_error", "op: move, icebox, drop, restore, edit, link, unlink, send or initiative.", { field: "op" });
    }
  };
  return { card: moved(), store };
}

/**
 * Multiple Inboxes: the merged Board shows one tag per name, by the first Inbox to keep it (inbox-board-stores.ts
 * `tagsByName`), so a card in another Inbox can be given that id: it means the live tag of its name in the card's Inbox
 * (made when none is, as a linked machine's `name` is). The name; null for an id the card's Inbox keeps, or one no
 * Inbox has live. One Inbox: null, unasked.
 */
function otherInboxTagName(stores: InboxRouter, store: InboxStore, initiative: unknown): string | null {
  if (typeof initiative !== "string" || store.initiative(initiative)) return null;
  const all = stores.everywhere("switcher");
  if (all.length === 1) return null;
  return all.map((one) => one.initiative(initiative)).find((tag) => tag?.deleted_at === null)?.name ?? null;
}

/**
 * The person's New card (`POST /api/inbox/cards`, moved out of inbox.ts): a title, notes and links, in Backlog (sent
 * to no agent; a window from before v2 says icebox, which folded into it); or sent to an agent: `thread_id` is the
 * thread the window just started for it with compose's Send (its body the notes), and the card lands in that thread's
 * project, sent, in Todo. Multiple Inboxes: a sent card is made in the Inbox holding its thread; a card sent to no
 * agent in the first (placement is step 5). With one Inbox both are the first store, unasked, as before.
 */
export function personNewCard(stores: InboxRouter, body: Record<string, unknown>) {
  const asked = body.column === undefined || body.column === null ? "backlog" : body.column;
  if (asked !== "backlog" && asked !== "icebox" && asked !== "todo") throw new InboxError("validation_error", "column: backlog or todo (a New card).", { field: "column" });
  const column = asked === "icebox" ? "backlog" : asked;
  let projectId: unknown = body.project;
  let store = stores.first;
  if (body.thread_id !== undefined && body.thread_id !== null) {
    if (typeof body.thread_id === "string") store = stores.forMessage(body.thread_id);
    const message = typeof body.thread_id === "string" ? store.message(body.thread_id) : null;
    if (!message) throw new InboxError("thread_not_found", `No thread ${String(body.thread_id)}.`);
    projectId = message.project_id;
  }
  if (!isInboxId("prj", projectId)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
  if (!store.project(projectId)) throw new InboxError("project_not_found", `No project ${projectId}.`);
  const refs = body.refs === undefined || body.refs === null ? [] : body.refs;
  if (!Array.isArray(refs)) throw new InboxError("validation_error", "refs: a list of issue or PR links.", { field: "refs" });
  // One store op: the send is checked before the card is written, so a refused thread leaves no card.
  const made = store.createCard({
    project_id: projectId,
    by: { kind: "person" },
    title: body.title,
    column,
    notes: body.notes,
    refs,
    idempotency_key: body.idempotency_key,
    send_thread_id: body.thread_id ?? undefined,
    // A New card on a Board filtered to an initiative starts in it (approval "board-initiatives").
    initiative: body.initiative ?? undefined,
  });
  return { card: store.cardWire(made.card), replayed: made.replayed };
}

/**
 * The person looked at Dropped (`POST /api/inbox/cards/dropped/seen`, moved out of inbox.ts): an agent's drops there
 * are seen (in `project`, or everywhere). Multiple Inboxes: the project is any Inbox's, and each Inbox marks the drops
 * it holds. With one Inbox it is the first store's own call, as before.
 */
export function personCardDropsSeen(stores: InboxRouter, body: Record<string, unknown>) {
  const every = stores.everywhere("feed");
  let projectIds: Set<string> | null = null;
  if (body.project !== undefined && body.project !== null) {
    if (!isInboxId("prj", body.project)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
    const project = body.project;
    if (!every.some((one) => one.project(project))) throw new InboxError("project_not_found", `No project ${project}.`);
    projectIds = new Set([project]);
  }
  // The drops the window showed the person: a drop that landed after the page drew is not seen.
  const ids = body.cards;
  if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => !isInboxId("crd", id))) {
    throw new InboxError("validation_error", "cards: the crd_ ids of the drops the person was shown (at most 1000).", { field: "cards" });
  }
  const shown = new Set(ids as string[]);
  return every.flatMap((one) => one.markCardDropsSeen(projectIds, shown).map((card) => one.cardWire(card)));
}
