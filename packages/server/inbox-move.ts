/**
 * `POST /api/inbox/threads/inbox`: the person moves threads, cards and routines to another Inbox, or undoes that.
 *
 * - `{ items: [{ id, after }], inbox, move }`: `after` is the item's last move as the window saw it (its row's `moved`,
 *   null for none), `move` a new id the window makes up. The same `move` sent again answers as it did.
 * - `{ undo, move }`: the move `undo` taken back, except what was moved again since.
 *
 * Answers `{ move, moved: [{ id, from }], skipped: [{ id, why }], threads? }`: what is where it was sent, what went along
 * included (placement.ts `move`); what was left alone, `why` "moved_again" or "not_here"; the moved threads' rows, which an
 * implementation may leave out (the window reads its list). An item already in that Inbox is in neither.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { coordinatorHolding, coordinatorOfChat, isLiveCoordinator } from "@plannotator/shared/inbox/coordinator";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { commandByOf } from "./inbox-command-by";
import { rowsWithInbox } from "./inbox-several";

type PlacementLinks = NonNullable<InboxStore["inboxes"]["links"]>;

export const INBOX_MOVE_PATH = "/api/inbox/threads/inbox";
const MOVE_ID = /^[\w-]{8,100}$/;

/** What moving and placing threads needs of the coordinators, the Combines and the linked computers. */
export function placementLinks(deps: Pick<PlacementLinks, "combined" | "inboxesOf" | "follow" | "followAll"> & { store: InboxStore; coordinators: () => readonly InboxCoordinator[] }): PlacementLinks {
  return {
    chatOf: (id) => deps.coordinators().find((one) => one.id === id)?.thread_id ?? null,
    heldBy: (chat) => {
      const all = deps.coordinators();
      const coordinator = coordinatorOfChat(all, chat);
      if (!coordinator || !isLiveCoordinator(coordinator)) return null;
      return coordinator.managed.flatMap((entry) => {
        const holder = coordinatorHolding(all, entry.thread_id);
        return entry.released_at || entry.machine || (holder && holder.id !== coordinator.id) ? [] : [entry.thread_id];
      });
    },
    heldFar: (chat) => {
      const coordinator = coordinatorOfChat(deps.coordinators(), chat);
      if (!coordinator || !isLiveCoordinator(coordinator)) return [];
      return coordinator.managed.flatMap((entry) => (entry.machine && !entry.released_at ? [{ machine: entry.machine, thread: entry.thread_id }] : []));
    },
    inboxesOf: deps.inboxesOf,
    follow: deps.follow,
    followAll: deps.followAll,
    ownerOf: (thread) => deps.store.threadOwner(thread)?.session ?? null,
    combined: deps.combined,
  };
}

function itemsOf(value: unknown): { id: string; after: string | null }[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((one) => one && typeof one === "object" && typeof one.id === "string" && (one.after === null || typeof one.after === "string"))) {
    throw new InboxError("validation_error", "items: [{ id, after }], after null for one never moved.", { field: "items" });
  }
  return value;
}

export function createInboxMove(deps: {
  store: InboxStore;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** A press in this Inbox's window, on a paired phone, or in a linked computer's window through its forward. */
  fromWindow: (req: Request, body: Record<string, unknown>) => boolean;
  /** The lists are read again: windows and linked computers. */
  changed: () => void;
}) {
  const { store, json } = deps;
  return async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== INBOX_MOVE_PATH) return null;
    if (!store.inboxes.on()) return json({ error: "Not found", code: "not_found" }, 404);
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (commandByOf(body)) throw new InboxError("not_allowed", "Only the person moves threads between Inboxes, in the Inbox window.");
    if (!deps.fromWindow(req, body)) return json({ error: "Threads are moved from the Inbox window only.", code: "window_only" }, 403);
    const { move, undo } = body;
    if (typeof move !== "string" || !MOVE_ID.test(move)) throw new InboxError("validation_error", "move: a new id for this move, 8 to 100 letters, digits, - or _.", { field: "move" });
    if (undo !== undefined && (typeof undo !== "string" || undo === move)) throw new InboxError("validation_error", "undo: the id of the move to take back.", { field: "undo" });
    const inbox = undo === undefined ? store.inboxes.asked(body.inbox) : null;
    if (undo === undefined && !inbox) throw new InboxError("validation_error", "inbox: where to.", { field: "inbox" });
    const done = typeof undo === "string" ? store.inboxes.undoMove(undo, move) : store.inboxes.move(itemsOf(body.items), inbox!, move);
    if (done.moved.length > 0) deps.changed();
    const threads = rowsWithInbox(store, done.moved.map(({ id }) => store.listRow(id)).filter((row): row is InboxListRow => row !== null));
    return json({ serverSession: deps.serverSession, move, ...done, threads });
  };
}
