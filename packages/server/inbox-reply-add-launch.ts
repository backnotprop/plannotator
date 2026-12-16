/**
 * A reply that starts an additional session into a live thread (the reply's "to" list, "Start a new one"):
 * `POST /api/inbox/messages/:id/reply` with `add_launch: { agent, model?, effort?, primary_agent?, start_in?, place?,
 * trust?, label? }`: New message's own `to.launch` fields, checked by the same code (`target`, `prepare`: "Starts in"
 * and its place, Trust and start, window and owner only, as New message's). Not
 * `to.launch`, which replaces a session that ended and is still refused while that session runs
 * (inbox-reply-launch.ts, `session_still_live`): here the reply keeps its own recipient and the new session joins the
 * thread beside it, as "Add instead" adds one. It starts in the thread's own project. It is checked and prepared before
 * anything is written, as New message's launch is, with the reply launch's own guards (`window_only`, `launch_off`);
 * the reply then carries the launch (`launch.joins`) and the new session as a joined tag on its placeholder, and the
 * agent starts only once the reply is written (`settle`). A replayed key answers the reply it wrote and starts nothing.
 */

import type { InboxMessage, InboxProject } from "@plannotator/core/inbox-types";
import { inboxLaunchedSession, inboxLaunchedWakeOf, inboxLaunchView } from "@plannotator/core/inbox-run-line";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import type { InboxLaunch } from "./inbox-launch";
import { replyLaunchRefusal, type ReplyLaunchDoor } from "./inbox-reply-launch";

/** Whether a reply asks to start an additional session into its thread. */
export function replyAddsSession(body: Record<string, unknown>): boolean {
  return body.add_launch !== undefined && body.add_launch !== null;
}

type Prepared = Awaited<ReturnType<InboxLaunch["prepare"]>>;

/** What the store writes for it (`InboxReplyInput.add_launch`). */
export interface ReplyAddLaunch {
  prepared: Prepared;
  input: { launch: Prepared["launch"]; to: Prepared["to"]; label?: string };
}

/**
 * The added session's wake facts on the reply that started it: `launched` (the launched lines, before the added ones),
 * only for that session's own tag. Nothing for any other tag or reply, so every other wake stays as it was.
 */
export function joinedLaunchWake(reply: InboxMessage, session: string): { launched?: NonNullable<ReturnType<typeof inboxLaunchedWakeOf>> } {
  if (!reply.launch?.joins || inboxLaunchedSession(reply) !== session) return {};
  const launched = inboxLaunchedWakeOf(inboxLaunchView(reply));
  return launched ? { launched } : {};
}

export function createInboxReplyAddLaunch(options: {
  store: { replyByKey(messageId: string, key: string): InboxMessage | null; message(id: string): InboxMessage | null | undefined };
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "acceptTrust" | "abandon" | "begin">;
  resolveProject: (path: string) => Promise<InboxProject>;
}) {
  return {
    /** The launch a reply adds, or null when the key was sent already (the store answers the reply it wrote). */
    /**
     * `presses`: whether a window made this call and whether its person is this computer's owner; Trust and start
     * (`trust`) needs both, as New message's does (`window_only`, `owner_only`), and is refused before anything else.
     */
    async prepare(messageId: string, body: Record<string, unknown>, door: ReplyLaunchDoor | null, presses: { window: boolean; owner: boolean; device?: boolean } = { window: false, owner: false }): Promise<ReplyAddLaunch | null> {
      if (body.to !== undefined && body.to !== null && typeof body.to === "object" && "launch" in body.to) {
        throw new InboxError("validation_error", "add_launch: not with to.launch.", { field: "add_launch" });
      }
      // The reply launch's own guards, in its order, without its "the session asked still runs": this one runs beside it.
      const refused = replyLaunchRefusal({ door, switchOn: options.launch.enabled(), askerEnded: () => true });
      if (refused) throw refused;
      // Only a person's press starts it: a window here or on a linked computer, or a paired device. Never a bare call.
      if (!door?.window && !presses.window && !presses.device) throw new InboxError("window_only", INBOX_WINDOW_ONLY_BODY.error);
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (key && options.store.replyByKey(messageId, key)) return null;
      const answered = options.store.message(messageId);
      if (!answered) throw new InboxError("message_not_found", `No message ${messageId}.`);
      const value = body.add_launch && typeof body.add_launch === "object" && !Array.isArray(body.add_launch) ? (body.add_launch as Record<string, unknown>) : null;
      if (!value) throw new InboxError("validation_error", "add_launch: { agent, model?, effort? }.", { field: "add_launch" });
      if (value.trust !== undefined) {
        if (!presses.window) throw new InboxError("window_only", INBOX_WINDOW_ONLY_BODY.error);
        if (!presses.owner) throw new InboxError("owner_only", "Only this computer's owner can trust a folder.");
      }
      const label = value.label;
      if (label !== undefined && (typeof label !== "string" || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label))) {
        throw new InboxError("validation_error", "add_launch: label a short line.", { field: "add_launch" });
      }
      // Always the thread's own project: the agent, its model, effort and OpenCode agent, where it starts ("Starts in"
      // and the place in it) and Trust and start's reading are the reply's, each New message's own field.
      const pass = (name: "model" | "effort" | "primary_agent" | "start_in" | "place" | "trust") => (value[name] !== undefined ? { [name]: value[name] } : {});
      const to = { launch: { agent: value.agent, project_id: answered.project_id, ...pass("model"), ...pass("effort"), ...pass("primary_agent"), ...pass("start_in"), ...pass("place"), ...pass("trust") } };
      const target = options.launch.target(to);
      if (!target) throw replyLaunchRefusal({ door, switchOn: false, askerEnded: () => true })!;
      const prepared = await options.launch.prepare(target, { name: null, body: typeof body.words === "string" ? body.words : "", resolveProject: options.resolveProject, from: door?.from ?? null });
      return { prepared, input: { launch: prepared.launch, to: prepared.to, ...(typeof label === "string" && label.trim() ? { label: label.trim() } : {}) } };
    },

    /** Trust and start: the folder trusted from the reading the press was made on, just before the reply is written (New message's order). */
    async trust(added: ReplyAddLaunch | null): Promise<void> {
      if (added?.prepared.trust) await options.launch.acceptTrust(added.prepared.trust);
    },

    /** After the reply's write: start the agent for a reply just written; a replay, or a write that failed (`reply` null), starts nothing. */
    settle(added: ReplyAddLaunch | null, reply: { message: InboxMessage; replayed: boolean } | null): void {
      if (!added) return;
      if (!reply || reply.replayed) options.launch.abandon(added.prepared.launch, added.prepared.project);
      // The engine reads the reply as the added session's launch (its joined tag), never as its own recipient's.
      else options.launch.begin(inboxLaunchView(reply.message));
    },
  };
}
