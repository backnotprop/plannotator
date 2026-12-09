/**
 * The wake of a session a reply tags (not the thread's owner): an Ask, a session "Add instead" added, and the session a
 * reply's "Start a new one" started (`added`, with `launched` on its first wake). And a launch's first turn, which T3
 * Code hands over itself (`startsWithTurn`): a reply's "Start a new one" (`launch.joins`) is built from the reply as
 * written, for its joined tag's session, never from the launch engine's view of it (`inboxLaunchView`, whose `to` is
 * that session and would read as the owner's wake: no added line, a false redirected line). inbox.ts runs both.
 */
import { INBOX_HOST_NAMES, type InboxMessage, type InboxTag } from "@plannotator/core/inbox-types";
import { inboxLaunchedSession } from "@plannotator/core/inbox-run-line";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxBodyForAgent } from "@plannotator/shared/inbox/uploads";
import { codexQueueMessage } from "./inbox-codex-wake";
import { joinedLaunchWake } from "./inbox-reply-add-launch";

/** An agent named from a known host only (`Claude Code`), never from a name it chose itself. */
const agentName = (host: string | null | undefined): string => (host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : "another agent");

/** The tag `session` has on `reply`, when it is not the reply's owner; null otherwise. */
export function wakeTagOf(store: Pick<InboxStore, "isOwner">, reply: InboxMessage, session: string | null): InboxTag | null {
  return session && !store.isOwner(reply, session) ? (reply.tags?.find((t) => t.session === session) ?? null) : null;
}

/** The wake of a tagged session (never a handed-away one: inbox.ts words that notice). */
export function taggedWakeOf(
  store: Pick<InboxStore, "reviewBatchOf" | "reviewAnchorAbove" | "recipientOf" | "threadOwner">,
  reply: InboxMessage,
  tag: InboxTag,
  how: { subject: string | null; url: string; sendNow: boolean },
): InboxReplyCommand {
  return {
    type: reply.to && !reply.reply_to ? "message" : "reply",
    id: reply.id,
    thread_id: reply.thread_id,
    reply_to: reply.reply_to,
    subject: how.subject,
    body: inboxBodyForAgent(reply, store.reviewBatchOf(reply), store.reviewAnchorAbove(reply)),
    url: how.url,
    // A message addressed to nobody else (Swarm's Add an agent): the thread's owner.
    tagged: { owner: agentName((store.recipientOf(reply) ?? store.threadOwner(reply.thread_id))?.host) },
    // Added to the thread ("Add instead"): it works alongside the owner. The session a reply started into it ("Start
    // a new one") is told so first, as a launch's wake tells it (`launched`).
    ...(tag.joined ? { added: true, ...joinedLaunchWake(reply, tag.session) } : {}),
    ...(tag.deliver_now_at && how.sendNow ? { now: true } : {}),
  };
}

/**
 * The first turn of a launch's session (T3 Code's `t3 thread start`): the same words its wake would send, built by
 * `commandOf` (inbox.ts's `replyCommand`). `root` is the engine's view; a joined launch's is built from the reply as
 * the store has it, for the session its tag names.
 */
export function launchFirstTurn(store: { message(id: string): InboxMessage | null | undefined }, root: InboxMessage, commandOf: (reply: InboxMessage, sendNow: boolean, session: string | null) => InboxReplyCommand): string {
  if (!root.launch?.joins) return codexQueueMessage(commandOf(root, false, root.to?.session ?? null));
  const raw = store.message(root.id) ?? root;
  return codexQueueMessage(commandOf(raw, false, inboxLaunchedSession(raw)));
}
