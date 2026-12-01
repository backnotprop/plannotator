/**
 * The wake command for one stored item (a person's reply, a message, a Tidy note): what a connection, a wake or a
 * Codex queue hands the session it waits for (packages/server/inbox.ts's bridge poll, the wakes, the Codex first
 * turn). Moved out of inbox.ts unchanged, so that with multiple Inboxes (shared/inbox/stores.ts) every lookup it makes
 * (the message it answers, its owner, its title, its steps, its details line, its PRs) is made in the Inbox holding
 * the item. With one Inbox that is the first store, asked exactly as before.
 */

import { inboxLaunchedWakeOf } from "@plannotator/core/inbox-run-line";
import { inboxNoticeOf } from "@plannotator/core/inbox-pull-handoff";
import { INBOX_HOST_NAMES, inboxStepsProgress, isInboxCombineRun, type InboxMessage } from "@plannotator/core/inbox-types";
import { inboxHandedAwayLine, inboxReaskItemsOf, inboxStopNoticeId, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { inboxTidyBodyStepsOff } from "@plannotator/shared/inbox/tidy";
import { inboxBodyForAgent } from "@plannotator/shared/inbox/uploads";
import { threadPullsChangedForWake } from "./inbox-thread-pulls";

export const inboxThreadPageUrl = (base: string, threadId: string) => `${base}#thread=${threadId}`;

/**
 * An agent named from a known host only (`Claude Code`), never from a name
 * or a host string it chose itself: these go into another session's
 * prompt. Anything else is "another agent" (`fallback`).
 */
export const inboxHostAgentName = (host: string | null | undefined, fallback = "another agent"): string =>
  host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : fallback;

export interface InboxReplyCommandDeps {
  stores: InboxRouter;
  /** The Inbox's page address (set once the port is known). */
  baseUrl: () => string;
  /** Thread steps on (config.json `inboxSteps`), read on every call. */
  stepsOn: () => boolean;
}

export function createInboxReplyCommand(deps: InboxReplyCommandDeps) {
  const { stores } = deps;
  const threadPageUrl = inboxThreadPageUrl;
  const hostAgentName = inboxHostAgentName;
  /** The session a person's message without `to` goes to: the author of the message it answers. */
  const recipientOf = (reply: InboxMessage): string | null => {
    const parent = reply.reply_to ? stores.forMessage(reply.reply_to).message(reply.reply_to) : null;
    return parent?.author.kind === "agent" ? parent.author.session : null;
  };
  /**
   * `sendNow`: the polling connection said it can deliver into a running turn;
   * only then does a Send now reply carry `now`. `session`: the polling
   * session, when the reply may tag it (approval "inbox-tag-agents"): a
   * session the reply tags gets the tagged wake, and the owner of a reply
   * that tags others is told who else it went to.
   */
  const replyCommand = (reply: InboxMessage, sendNow = false, session: string | null = null): InboxReplyCommand => {
    // The Inbox holding the item: every read below is about it, its thread and the message it answers.
    const store = stores.forMessage(reply.id);
    const command = replyCommandOf(store, reply, sendNow, session);
    // A Tidy body is written when the run starts: with steps turned off since, it goes without its steps lines.
    if (command.tidy && !deps.stepsOn()) return { ...command, body: inboxTidyBodyStepsOff(command.body) };
    // Never on a Tidy, a 👍, a hand-off notice or the note that questions moved: those are not about the thread's work.
    if (command.tidy || command.ack_of || command.handed_away || command.moved) return command;
    const receiver = session ?? store.recipientOf(reply)?.session ?? null;
    // The details line (approval "inbox-wake-context"). A brand new thread has nothing to say yet: its only message is this one.
    const context = command.new_thread ? {} : wakeContextOf(store, reply, receiver);
    // Thread steps (approval "inbox-thread-steps"): the session's own list in this thread, one wake line, only while
    // the person has steps on.
    // A thread's PRs (approval "inbox-pr-binding"): what the person changed since the thread's owner last saw it, one line.
    const pulls = receiver ? pullsChangedFor(store, reply.thread_id, receiver) : null;
    const withPulls = pulls ? { pulls_changed: pulls } : {};
    // No list of the session's there yet: a reply that answers its questions carries the line that says when to start
    // one (`steps_start`), never a plain reply or a 👍, and never once the session has kept a list there.
    if (!deps.stepsOn() || !receiver) return { ...command, ...context, ...withPulls };
    const list = store.stepsOf(reply.thread_id, receiver);
    if (!list) return { ...command, ...context, ...withPulls, ...(store.answersQuestionsOf(reply, receiver) ? { steps_start: true as const } : {}) };
    const { done, total, doing } = inboxStepsProgress(list.steps);
    return { ...command, ...context, ...withPulls, ...(total > 0 ? { steps: { done, total, doing } } : {}) };
  };
  /**
   * What the person changed in a thread's PRs since `session` last saw the thread (a read, a delivery to it, its own
   * message, its own PR change), for a wake to the thread's owner only; null when nothing, or another session. An edit
   * alone never wakes anyone: it rides the next wake, and once that is delivered it is seen.
   */
  const pullsChangedFor = (store: InboxStore, threadId: string, session: string) => threadPullsChangedForWake(store, threadId, session);
  /** Words for the wake, never a condition of it: with no context, the reply goes as it would from an older Inbox. */
  const wakeContextOf = (store: InboxStore, reply: InboxMessage, receiver: string | null): Pick<InboxReplyCommand, "context"> => {
    try {
      return { context: store.wakeContext(reply, receiver) };
    } catch {
      return {};
    }
  };
  const replyCommandOf = (store: InboxStore, reply: InboxMessage, sendNow: boolean, session: string | null): InboxReplyCommand => {
    const baseUrl = deps.baseUrl();
    const tag = session && !store.isOwner(reply, session) ? (reply.tags?.find((t) => t.session === session) ?? null) : null;
    // Every wake's title, decided once: null on a plain reply in a thread with no name (an older connection says `a reply` too).
    const subject = store.agentTitle(reply, session);
    // The former owner of a handed-off thread: the notice alone (its body, so an older connection still says it).
    if (tag?.handed_away) {
      const to = hostAgentName(reply.to?.host);
      return {
        type: "reply",
        id: inboxStopNoticeId(reply.id),
        thread_id: reply.thread_id,
        reply_to: reply.reply_to,
        subject,
        body: inboxHandedAwayLine(to),
        url: threadPageUrl(baseUrl, reply.thread_id),
        handed_away: { to },
      };
    }
    if (tag) {
      return {
        type: reply.to && !reply.reply_to ? "message" : "reply",
        id: reply.id,
        thread_id: reply.thread_id,
        reply_to: reply.reply_to,
        subject,
        body: inboxBodyForAgent(reply, store.reviewBatchOf(reply), store.reviewAnchorAbove(reply)),
        url: threadPageUrl(baseUrl, reply.thread_id),
        tagged: { owner: hostAgentName(store.recipientOf(reply)?.host) },
        // Added to the thread ("Add instead"): it works alongside the owner.
        ...(tag.joined ? { added: true } : {}),
        ...(tag.deliver_now_at && sendNow ? { now: true } : {}),
      };
    }
    const alsoTagged = (reply.tags ?? []).filter((t) => !t.handed_away).map((t) => hostAgentName(t.host));
    // Handed this thread ("Hand off instead"): the wake says it is this session's now.
    const handedFrom = reply.handoff && !reply.handoff.undone_at && reply.to ? { handoff: { from: hostAgentName(reply.handoff.from?.host) } } : {};
    return { ...ownerCommand(store, baseUrl, reply, sendNow, subject), ...handedFrom, ...(alsoTagged.length > 0 ? { also_tagged: alsoTagged } : {}) };
  };
  const ownerCommand = (store: InboxStore, baseUrl: string, reply: InboxMessage, sendNow: boolean, subject: string | null): InboxReplyCommand => {
    // Tidy: the note's body is the whole wake (inboxWakeText words it); never a reply to anything.
    if (reply.tidy) {
      return { type: "message", id: reply.id, thread_id: reply.thread_id, reply_to: null, subject: isInboxCombineRun(reply.tidy.id) ? "Combine" : "Tidy", body: reply.body, url: threadPageUrl(baseUrl, reply.thread_id), tidy: true };
    }
    // A reply the person sent to another session because the one that asked
    // had ended: the wake says so, naming the agent that asked.
    const asked = store.redirectedFrom(reply);
    // Named from the host (`Claude Code`), never from the name the agent gave
    // itself: this line goes into another session's prompt.
    const redirected = asked ? hostAgentName(asked.host, "agent") : null;
    // More words in a thread the person started, handed to a session that has
    // seen nothing of it (the person moved them there): read the thread first.
    const continues = store.continuesThread(reply);
    const launchedWake = inboxLaunchedWakeOf(reply);
    return {
      type: reply.to && !reply.reply_to ? "message" : "reply",
      id: reply.id,
      thread_id: reply.thread_id,
      reply_to: reply.reply_to,
      subject,
      body: inboxBodyForAgent(reply, store.reviewBatchOf(reply), store.reviewAnchorAbove(reply)),
      url: threadPageUrl(baseUrl, reply.thread_id),
      ...(redirected ? { redirected_from: redirected } : {}),
      // A thread the person started: the wake says so (INBOX_NEW_THREAD_INSTRUCTION).
      ...(reply.started_by_person && reply.thread_id === reply.id ? { new_thread: true } : {}),
      ...(continues && !redirected ? { continues_thread: true } : {}),
      // Send now: the connection delivers it at once, into the running turn when one runs.
      ...(reply.deliver_now_at && sendNow ? { now: true } : {}),
      // A launched thread's root, to the session its launch started: the wake says the person reads the Inbox
      // (approval "inbox-launched-agent-note"). Only the root, so only that session's first wake.
      ...(launchedWake ? { launched: launchedWake } : {}),
      // A thread the person started with no name yet, handed to a session that may name it: the wake asks it to.
      ...(!reply.ack_of && !reply.moved_note && !reply.ship_note && store.canNameThread(reply.thread_id, reply.to?.session ?? recipientOf(reply)) ? { name_thread: true } : {}),
      // The person's 👍 Looks good (amended 2026-10-16): the wake is the one ack line,
      // with the tray reaction the ack had when its window closed (approval "inbox-reaction-tray").
      ...(reply.ack_of ? { ack_of: reply.ack_of, ...(reply.ack_reaction ? { ack_reaction: reply.ack_reaction } : {}) } : {}),
      // The Inbox's note that this session's questions moved to another thread: the wake is a notice with no reply
      // instruction (INBOX_MOVED_WAKE_INSTRUCTION). An older connection words it as a reply. Ship's note to the shipping
      // agent is the same kind of notice with its own first line (`notice`, SHIP_NOTE_WAKE_INSTRUCTION): it is about the
      // PR the agent ships, to act on, and asks for no answer (core `inboxNoticeOf`).
      ...inboxNoticeOf(reply),
      // The person's Re-ask (approval "inbox-reask"): the wake takes INBOX_REASK_INSTRUCTION.
      ...((reply.reask?.length ?? 0) > 0 ? { reask: true } : {}),
      // What the note lists (#2059): the wake names action items only when it lists some.
      ...(inboxReaskItemsOf(reply.reask) ? { reask_items: inboxReaskItemsOf(reply.reask) } : {}),
      // A note that lists one question or action item: the wake says it in the singular.
      ...(reply.reask?.length === 1 ? { reask_one: true } : {}),
    };
  };
  return { replyCommand };
}
