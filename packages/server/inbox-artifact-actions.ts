/**
 * A person's clicks in an agent's html block reach its thread and its agent (#4904), behind the hidden experimental
 * switch `views` (off: the route is unknown, and html blocks get no guard: inbox-embeds.ts).
 *
 * `POST /api/inbox/messages/:id/action` `{ idempotency_key, v: 1, id, action, value?, label, gesture, block? }`: the
 * page's envelope (core artifact-action.ts) for the agent message `:id` whose page the person pressed in, and the
 * window's `block` (which html block of the message, from 1; stored, not in the agent's words). A person's press
 * only: a window's (its Origin and this run's serverSession), a phone's, or a linked machine's window through the
 * door (`DOOR_WRITES` holds it as an append, so a press on another machine's thread lands on the machine that owns
 * it). The same action id again answers what it wrote (`replayed`); the same id with another action is 409.
 * Answers `{ message, replayed }`: the "Sent from the page" row.
 *
 * The row is the person's, never a typed reply; a burst of actions on one message is one row, handed to the agent
 * once the burst has been quiet for PAGE_ACTIONS_QUIET_MS (the store's `settlePageActions`), so one wake per burst.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { readArtifactAction, type ArtifactAction, type ArtifactAnswered } from "@plannotator/core/artifact-action";
import { answerForPress } from "./inbox-artifact-answers";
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
export function applyArtifactAction(store: InboxStore, messageId: string, action: ArtifactAction, block?: number, sentFrom?: unknown): { row: InboxMessage; replayed: boolean } {
  // A press that answers (or whose control changed under it, which then answers nothing and says why) is a row of its
  // own, never folded into a burst; a retry replays its first stamp.
  const answering = !!action.answers || !!action.unanswered;
  const recorded = store.recordPageAction(messageId, action, block, { alone: answering });
  if (!answering) return recorded;
  // A retry replays the first stamp; one whose row has none (the Inbox stopped before writing it) answers now, once:
  // the answer's `page-<id>` key keeps it to one.
  if (recorded.replayed && recorded.row.page_actions?.actions.find((a) => a.id === action.id)?.answered) return recorded;
  let answered: ArtifactAnswered;
  try {
    answered = answerForPress(store, store.message(messageId)!, action, recorded.row.id, sentFrom);
  } catch (error) {
    process.stderr.write(`Inbox: a page's answer was not written: ${error instanceof Error ? error.message : String(error)}\n`);
    answered = { missed: "not_allowed" };
  }
  return { row: store.stampPageAction(recorded.row.id, action.id, answered), replayed: recorded.replayed };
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
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  // One timer, set for when the next open burst is quiet; each settle sets it again while a burst stays open
  // (as hand-offs do), so a burst a restart interrupted still reaches its agent.
  const settleLater = () => {
    if (stopped) return;
    const due = store.pageActionsDueIn(PAGE_ACTIONS_QUIET_MS);
    if (timer) clearTimeout(timer);
    timer = null;
    if (due === null) return;
    timer = setTimeout(settle, due + 50);
    (timer as { unref?: () => void }).unref?.();
  };
  function settle() {
    timer = null;
    try {
      store.settlePageActions(PAGE_ACTIONS_QUIET_MS);
    } catch (error) {
      process.stderr.write(`Inbox: page actions were not settled: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    settleLater();
  }
  // A burst a stop interrupted goes to its agent once quiet.
  settle();

  /** `sentFrom`: where the person pressed, for the answer a press writes (as their card's Send records it). */
  const route = async (req: Request, path: string, sentFrom?: (body: Record<string, unknown>) => unknown): Promise<Response | null> => {
    const match = ACTION_ROUTE.exec(path);
    if (!match || !deps.on()) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (!deps.personsPress(req, body)) return json({ error: "A page's action is the person's press in a window.", code: "window_only" }, 403);
    const action = readArtifactAction(body);
    if (!action) throw new InboxError("validation_error", "An action: { v: 1, id: act_<32 hex>, action, value?, label, gesture, answers?, unanswered? }.", { field: "action" });
    // The html block of the message pressed in (the window knows it; the page does not say): kept with the action.
    const block = typeof body.block === "number" && Number.isInteger(body.block) && body.block > 0 ? body.block : undefined;
    const { row, replayed } = applyArtifactAction(store, match[1]!, action, block, action.answers ? sentFrom?.(body) : undefined);
    if (!replayed) settleLater();
    return json({ message: row, replayed });
  };

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  };

  return { route, stop };
}
