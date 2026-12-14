/**
 * A person's clicks in an agent's html block reach its thread and its agent (#4904), behind the hidden experimental
 * switch `views` (off: the route is unknown, and html blocks get no guard: inbox-embeds.ts).
 *
 * `POST /api/inbox/messages/:id/action` `{ idempotency_key, v: 1, id, action, value?, label, gesture }`: the page's
 * envelope (core artifact-action.ts) for the agent message `:id` whose page the person pressed in. A person's press
 * only: a window's (its Origin and this run's serverSession), a phone's, or a linked machine's window through the
 * door (`DOOR_WRITES` holds it as an append, so a press on another machine's thread lands on the machine that owns
 * it). The same action id again answers what it wrote (`replayed`); the same id with another action is 409.
 * Answers `{ message, replayed }`: the "Sent from the page" row.
 *
 * The row is the person's, never a typed reply; a burst of actions on one message is one row, handed to the agent
 * once the burst has been quiet for PAGE_ACTIONS_QUIET_MS (the store's `settlePageActions`), so one wake per burst.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { readArtifactAction, type ArtifactAction } from "@plannotator/core/artifact-action";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxMessage } from "@plannotator/core/inbox-types";

/** How long a burst of actions on one message stays open before its agent is handed it (the owner's "one debounced wake"). */
export const PAGE_ACTIONS_QUIET_MS = 1500;

const ACTION_ROUTE = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/action$/;

/**
 * What an accepted action does in the Inbox: today its "Sent from the page" row, which wakes the agent once per burst.
 * The one place a later slice widens what a page's press may map onto; the page's envelope never changes for it.
 */
export function applyArtifactAction(store: InboxStore, messageId: string, action: ArtifactAction): { row: InboxMessage; replayed: boolean } {
  return store.recordPageAction(messageId, action);
}

export function createInboxArtifactActions(deps: {
  on: () => boolean;
  store: InboxStore;
  serverSession: string;
  json: (body: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** A person's own press: a window's, a phone's, or a linked machine's window through the door. */
  personsPress: (req: Request, body: Record<string, unknown>) => boolean;
}) {
  const { json, store } = deps;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const settle = () => {
    try {
      store.settlePageActions(PAGE_ACTIONS_QUIET_MS);
    } catch (error) {
      process.stderr.write(`Inbox: page actions were not settled: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  // Each action looks again once it could be the last of its burst; the store settles only rows quiet that long.
  const settleLater = () => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      settle();
    }, PAGE_ACTIONS_QUIET_MS + 50);
    (timer as { unref?: () => void }).unref?.();
    timers.add(timer);
  };
  // A burst a stop interrupted goes to its agent now.
  settle();

  const route = async (req: Request, path: string): Promise<Response | null> => {
    const match = ACTION_ROUTE.exec(path);
    if (!match || !deps.on()) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (!deps.personsPress(req, body)) return json({ error: "A page's action is the person's press in a window.", code: "window_only" }, 403);
    const action = readArtifactAction(body);
    if (!action) throw new InboxError("validation_error", "An action: { v: 1, id: act_<32 hex>, action, value?, label, gesture }.", { field: "action" });
    const { row, replayed } = applyArtifactAction(store, match[1]!, action);
    if (!replayed) settleLater();
    return json({ message: row, replayed });
  };

  const stop = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };

  return { route, stop };
}
