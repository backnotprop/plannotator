/**
 * Plannotator Inbox: threads pinned to the window's sidebar (approval
 * "inbox-pinned-threads", .product/approved/inbox-pinned-threads/). The
 * window's routes (same origin for every POST, as every window write; the
 * page's `serverSession`; the owner over the tailnet like every window route):
 *
 *   POST /api/inbox/threads/:id/pin   `{ pinned: boolean }`: pin (at the bottom) or unpin; `{ pins }`
 *   POST /api/inbox/pins              `{ order: [thread ids] }`: Move up and Move down; `{ pins }`
 *   POST /api/inbox/pins              `{ restore: { thread_id, index, pinned_at } }`: Unpin's Undo; `{ pins }`
 *
 * No limit on pins, and an archived thread stays pinned (the owner's
 * decisions). An order only permutes the threads pinned now: the pinned ones
 * it names come first, in that order, every other pin keeps its place after
 * them, and a named thread that is not pinned (another tab unpinned it) is
 * skipped, so a stale window never drops another tab's pin nor brings back
 * one it unpinned. Only a restore pins again: exactly one thread, at its old
 * index (clamped), with its original `pinned_at`. The list model carries `pins` (rows, in pin
 * order, every pinned thread whatever the project filter or `archived`), and
 * a change tells every window (`event: pins` on the window's stream, as
 * `event: drafts` does). Pins live in `inbox/pins.json`, outside the event
 * log (shared/inbox/pins.ts): agents, the MCP, search and the phone's event
 * stream never see them. The phone's door forwards `GET threads`, so a phone
 * reads `pins` with the list, and carries both writes (`POST threads/:id/pin`
 * and `POST pins`, each under an `idempotency_key`: inbox-devices.ts, contract
 * 7.65, approval "inbox-starred-pills"), which tell the windows as a window's
 * own write does. A star lives on the thread's own machine (approval
 * "inbox-linked-marks"): a linked machine's window sends both writes here
 * through its forward (`set` in inbox-outbox.ts), and reads the stars back
 * from this Inbox's list.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxPin } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { oneInbox, type InboxRouter } from "@plannotator/shared/inbox/stores";
import { pinChanged, pinRestored, pinsInOrder, pinsOrdered } from "./inbox-pins-stores";

export const INBOX_PIN_PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/pin$/;
export const INBOX_PINS_PATH = "/api/inbox/pins";

export function createInboxPins(options: {
  store: InboxStore;
  /**
   * Every Inbox (multiple Inboxes): a thread is pinned in the Inbox holding it (each keeps its own pins.json), an
   * order is put to each, and the answer is every Inbox's pins, the first's first. Absent: `store` alone.
   */
  stores?: InboxRouter;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { serverSession, json } = options;
  const stores = options.stores ?? oneInbox(options.store);
  const wire = (pins: readonly InboxPin[]) => pins.map((pin) => ({ thread_id: pin.thread_id, pinned_at: pin.pinned_at }));
  /** One store's answer as it is; with several, every store's pins in the order the list shows (inbox-pins-stores.ts). */
  const everyPin = (answer: readonly InboxPin[]): readonly InboxPin[] => {
    const every = stores.everywhere("feed");
    return every.length === 1 ? answer : pinsInOrder(stores);
  };
  const threadIdOf = (value: unknown): string | null => (value && typeof value === "object" && typeof (value as { thread_id?: unknown }).thread_id === "string" ? (value as { thread_id: string }).thread_id : null);

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    const match = INBOX_PIN_PATH.exec(url.pathname);
    if (!match && url.pathname !== INBOX_PINS_PATH) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (match) {
      if (typeof body.pinned !== "boolean") throw new InboxError("validation_error", "pinned: a boolean.", { field: "pinned" });
      const answer = stores.forThread(match[1]!).setPinned(match[1]!, body.pinned);
      pinChanged(stores, match[1]!);
      return json({ pins: wire(everyPin(answer)) });
    }
    const hasOrder = body.order !== undefined;
    const hasRestore = body.restore !== undefined;
    if (hasOrder === hasRestore) throw new InboxError("validation_error", "Send one of order or restore.", { field: hasOrder ? "restore" : "order" });
    if (hasRestore) {
      const threadId = threadIdOf(body.restore);
      const answer = (threadId ? stores.forThread(threadId) : stores.first).restorePin(body.restore);
      // Checked by the restore above: a thread id and a whole index.
      if (threadId) pinRestored(stores, threadId, (body.restore as { index: number }).index);
      return json({ pins: wire(everyPin(answer)) });
    }
    // Each Inbox orders its own pins by the names it holds (a name it does not pin is skipped there), and the order across
    // them is kept (inbox-pins-stores.ts).
    const [first, ...more] = stores.everywhere("feed");
    const answer = first!.orderPins(body.order);
    for (const other of more) other.orderPins(body.order);
    // Checked by `orderPins` above: distinct thread ids.
    pinsOrdered(stores, body.order as string[]);
    return json({ pins: wire(everyPin(answer)) });
  };

  return { route };
}
