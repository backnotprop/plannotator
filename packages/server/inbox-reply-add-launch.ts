/**
 * A reply that starts an additional session into a live thread (the reply's "to" list, "Start a new one"):
 * `POST /api/inbox/messages/:id/reply` with `add_launch: { agent, model?, effort?, primary_agent?, label? }`. Not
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
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "abandon" | "begin">;
  resolveProject: (path: string) => Promise<InboxProject>;
}) {
  return {
    /** The launch a reply adds, or null when the key was sent already (the store answers the reply it wrote). */
    async prepare(messageId: string, body: Record<string, unknown>, door: ReplyLaunchDoor | null): Promise<ReplyAddLaunch | null> {
      if (body.to !== undefined && body.to !== null && typeof body.to === "object" && "launch" in body.to) {
        throw new InboxError("validation_error", "add_launch: not with to.launch.", { field: "add_launch" });
      }
      // The reply launch's own guards, in its order, without its "the session asked still runs": this one runs beside it.
      const refused = replyLaunchRefusal({ door, switchOn: options.launch.enabled(), askerEnded: () => true });
      if (refused) throw refused;
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (key && options.store.replyByKey(messageId, key)) return null;
      const answered = options.store.message(messageId);
      if (!answered) throw new InboxError("message_not_found", `No message ${messageId}.`);
      const value = body.add_launch && typeof body.add_launch === "object" && !Array.isArray(body.add_launch) ? (body.add_launch as Record<string, unknown>) : null;
      if (!value) throw new InboxError("validation_error", "add_launch: { agent, model?, effort? }.", { field: "add_launch" });
      const label = value.label;
      if (label !== undefined && (typeof label !== "string" || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label))) {
        throw new InboxError("validation_error", "add_launch: label a short line.", { field: "add_launch" });
      }
      // Always the thread's own project: the agent, the machine's model, effort and OpenCode agent are the reply's.
      const to = {
        launch: {
          agent: value.agent,
          project_id: answered.project_id,
          ...(value.model !== undefined ? { model: value.model } : {}),
          ...(value.effort !== undefined ? { effort: value.effort } : {}),
          ...(value.primary_agent !== undefined ? { primary_agent: value.primary_agent } : {}),
        },
      };
      const target = options.launch.target(to);
      if (!target) throw replyLaunchRefusal({ door, switchOn: false, askerEnded: () => true })!;
      const prepared = await options.launch.prepare(target, { name: null, body: typeof body.words === "string" ? body.words : "", resolveProject: options.resolveProject, from: door?.from ?? null });
      return { prepared, input: { launch: prepared.launch, to: prepared.to, ...(typeof label === "string" && label.trim() ? { label: label.trim() } : {}) } };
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
