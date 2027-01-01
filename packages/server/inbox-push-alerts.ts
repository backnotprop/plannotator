/**
 * The agents' messages that may notify, as they come: a phone's push (inbox-relay.ts), and the summary a linked
 * computer that asks gets on its stream (`push=1`), for the phones paired with it (docs/agent-guides/inbox-machines.md).
 */
import { inboxRowArchived, inboxRowWaitsOnPerson, isAgentAuthor, type InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxPushPlaintext } from "@plannotator/core/inbox-push";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxPushSummary } from "./inbox-relay-push";

/** A timer never waits longer than this: a clock moved or a machine asleep is caught at the next look. */
const SNOOZE_LOOK_MAX_MS = 60 * 60 * 1000;

/**
 * Calls `alert` with each message that may notify: an agent's message at its first line (a held alert, do-it.ts, at the
 * line that lets it go), and, as the window notifies for it (notify.ts `returnedItems`), the last one with a question
 * open of a snoozed thread that came back, once per return. A return while this Inbox was not running says nothing.
 */
export function watchInboxAlerts(store: InboxStore, now: () => number, alert: (messageId: string) => void): () => void {
  /** Returns already handled, `<thread>:<until>`. */
  const returned = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const back = (threadId: string) => {
    const messages = store.thread(threadId)?.messages ?? [];
    const asks = messages.findLast((message) => isAgentAuthor(message.author) && store.questionsOf(message.id).some((q) => q.state === "open"));
    if (asks) alert(asks.id);
  };
  const lookAtSnoozes = (tell: boolean) => {
    if (timer) clearTimeout(timer);
    timer = null;
    const at = now();
    let next = Number.POSITIVE_INFINITY;
    for (const snooze of store.snoozes()) {
      const until = Date.parse(snooze.until);
      const key = `${snooze.thread_id}:${snooze.until}`;
      if (until > at) next = Math.min(next, until);
      else if (!returned.has(key)) {
        returned.add(key);
        if (tell) back(snooze.thread_id);
      }
    }
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => lookAtSnoozes(true), Math.min(next - at, SNOOZE_LOOK_MAX_MS));
    (timer as { unref?: () => void }).unref?.();
  };

  const stopLines = store.subscribe((line) => {
    if (line.kind !== "message" || !isAgentAuthor(line.record.author) || !store.alertsOn(line)) return;
    const id = line.record.id;
    // Its questions are written in the same turn, so they are read after it (as is a permission prompt's end of a snooze).
    queueMicrotask(() => alert(id));
  });
  lookAtSnoozes(false);
  const stopSnoozes = store.onSnoozesChange(() => lookAtSnoozes(true));
  return () => {
    stopLines();
    stopSnoozes();
    if (timer) clearTimeout(timer);
  };
}

/** What a linked computer's stream hands on: each alert's summary, worked out only while one asks. */
export function createInboxAlertFeed(context: { store: InboxStore; now: () => number; rows: () => readonly InboxListRow[]; inDone: (threadId: string) => boolean }) {
  const listeners = new Set<(summary: InboxPushPlaintext) => void>();
  let stop: (() => void) | null = null;
  return {
    listen(listener: (summary: InboxPushPlaintext) => void): () => void {
      listeners.add(listener);
      stop ??= watchInboxAlerts(context.store, context.now, (messageId) => {
        const summary = inboxPushSummary(context.store, messageId, context.rows, () => true, context.inDone);
        if (summary) for (const one of listeners) one(summary);
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
  };
}

/** The rows that wait on the person, as the badge counts them. */
export function inboxWaitingRows(rows: readonly InboxListRow[], snoozed: { has: (threadId: string) => boolean }): number {
  return rows.filter((row) => !row.snoozed && !snoozed.has(row.thread_id) && !inboxRowArchived(row) && inboxRowWaitsOnPerson(row)).length;
}
