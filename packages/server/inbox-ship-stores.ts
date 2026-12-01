/**
 * What Ship (inbox-ship-*.ts) and the PR hand-offs read and write in a thread, with multiple Inboxes
 * (shared/inbox/stores.ts): the thread's messages, its PR couplings, Ship's notes to the shipping agent and the
 * person's instruction to the chosen agent, each in the Inbox holding the thread. Moved out of inbox.ts unchanged
 * otherwise. With one Inbox every call is the first store's own call, in the same order.
 */

import { INBOX_HOST_NAMES, inboxPullUrlOfKey, parseInboxThreadPullRef, type InboxProject } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import type { InboxLaunch } from "./inbox-launch";
import { lastStartedReviewAgent } from "./inbox-pull-risk-auto-start";
import type { InboxShipRoutesOptions } from "./inbox-ship-routes";

/** A thread's messages, read in the Inbox holding them (Ship's shipper, its binding and its ended-waiting read). */
export function shipThreadReads(stores: InboxRouter): Pick<InboxStore, "message" | "threadMessageIds"> {
  return {
    message: (id) => stores.forMessage(id).message(id),
    threadMessageIds: (threadId) => stores.forThread(threadId).threadMessageIds(threadId),
  };
}

/**
 * The agent of the review the person started last among `threadIds` (the PR risk auto-start's pick,
 * inbox-pull-risk-auto-start.ts), each thread's root read in the Inbox holding it.
 */
export function lastReviewAgentWhereHeld(stores: InboxRouter, threadIds: Iterable<string>): string | null {
  return lastStartedReviewAgent(shipThreadReads(stores), threadIds);
}

/**
 * A hand-off from the PR page (Hand to an agent, Launch an agent, a review started for a PR) also couples its PRs to
 * the thread it starts, added by the person (approval "inbox-pr-binding"), so that thread shows them. Never refuses
 * the hand-off: a PR past the thread's 20 is left out. Written in the Inbox holding the thread.
 */
export function couplePullsWhereHeld(stores: InboxRouter, keys: readonly string[], threadId: string): void {
  try {
    const refs = keys.flatMap((key) => {
      const url = inboxPullUrlOfKey(key);
      const ref = url ? parseInboxThreadPullRef(url) : null;
      return ref && !("error" in ref) ? [ref] : [];
    });
    if (refs.length > 0) stores.forThread(threadId).changeThreadPulls({ thread_id: threadId, add: refs, by: { kind: "person" } });
  } catch {
    // The hand-off stands without the coupling.
  }
}

/** Ship's note to the shipping session, in the Inbox holding the ship's thread. */
export function tellShipWhereHeld(stores: InboxRouter, threadId: string, input: Parameters<InboxStore["tellShip"]>[1]): void {
  stores.forThread(threadId).tellShip(threadId, input);
}

export interface InboxShipInstructionDeps {
  stores: InboxRouter;
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "abandon" | "begin">;
  replyTarget: (threadId: string, to: { host: string; session: string }) => { host: string; session: string } | null;
  resolveProject: (path: string) => Promise<InboxProject>;
  /** The thread's agent as the PR page shows it (`threadAgent`). */
  agentOf: (threadId: string) => { session: string | null; name: string | null } | null;
}

/**
 * The person's reply to the chosen agent in the thread, as the reply route sends one: a live session it names, or
 * a new session started for it (Ship is the person's own choice, so a live agent already there never refuses it).
 * Sent in the Inbox holding the thread.
 */
export function createShipInstruction(deps: InboxShipInstructionDeps): InboxShipRoutesOptions["sendInstruction"] {
  const { launch } = deps;
  return async ({ threadId, to, words, idempotencyKey }) => {
    const store = deps.stores.forThread(threadId);
    const ids = store.threadMessageIds(threadId);
    const answered = [...ids].reverse().map((id) => store.message(id)).find((m) => m?.author.kind === "agent") ?? store.message(threadId);
    if (!answered) throw new InboxError("thread_not_found", "That thread isn't in this Inbox.");
    if ("launch" in to) {
      if (!launch.enabled()) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
      const target = launch.target(to);
      if (!target) throw new InboxError("launch_off", "That agent can't be started here.");
      const prepared = await launch.prepare(target, { name: null, body: words, resolveProject: deps.resolveProject });
      // Read again after the wait: a thread the person moved meanwhile is written where it is now (one Inbox: `store`).
      const here = deps.stores.forThread(threadId);
      let result: ReturnType<typeof store.sendReply>;
      try {
        result = here.sendReply(answered.id, { words, to: prepared.to, launch: prepared.launch, took_over: true, questions: [], idempotency_key: idempotencyKey } as never);
      } catch (error) {
        launch.abandon(prepared.launch, prepared.project);
        throw error;
      }
      if (result.replayed) launch.abandon(prepared.launch, prepared.project);
      else launch.begin(result.reply);
      // The new session's placeholder: the session its launch starts is read from the reply (inbox-ship-agent.ts).
      return { agent: { host: prepared.to.host, session: prepared.to.session, name: INBOX_HOST_NAMES[to.launch.agent] ?? to.launch.agent }, message_id: result.reply.id };
    }
    const target = deps.replyTarget(threadId, to);
    if (!target) throw new InboxError("session_not_live", "That agent isn't running any more. Pick another.");
    const sent = store.sendReply(answered.id, { words, to: target, questions: [], idempotency_key: idempotencyKey } as never);
    const agent = deps.agentOf(threadId);
    return { agent: { host: target.host, session: target.session, name: agent?.session === target.session ? agent.name : (INBOX_HOST_NAMES[target.host] ?? target.host) }, message_id: sent.reply.id };
  };
}
