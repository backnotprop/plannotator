import { OPEN_NEWEST_MAX, lastNonNote, lookBoundary, newSinceLook, planFolds } from "@plannotator/core/inbox-folding";
import { inboxWordsMessage, type InboxThread } from "@plannotator/core/inbox-types";
import type { ThreadModel } from "@plannotator/core/inbox-wire-models";

/**
 * Only omit a prefix of the first hidden run after the root. A full read is
 * always safe, including when something arrived after the list was drawn.
 * The pane opts in only for a plain coordinator open without a landing target.
 */
export function firstThreadWindow(read: ThreadModel, previousGap: string | null = null, cardAt: string | null = null): InboxThread | null {
  const { thread, row } = read;
  const { messages } = thread;
  const total = messages.length;
  const start = total - 24;
  const root = messages[0];
  if (!root || root.id !== thread.thread_id || start <= 1 || !row || row.unread || row.unsent || row.answered_not_sent || thread.resolved_at) return null;
  // A coordinator's first card follows the last message older than it (CoordinatorScreen.tsx). Never omit that message.
  if (cardAt !== null) {
    const anchor = messages.findLastIndex((m) => m.created_at <= cardAt);
    if (anchor >= 1 && anchor < start) return null;
  }
  const boundary = lookBoundary(thread);
  if (boundary === null) return null;
  const fresh = newSinceLook(messages, boundary);
  if (fresh.size) return null;

  // A routine can redraw the fold around its dividers. An old pick, open
  // question or handoff can still change Send, even outside the visible list.
  if (messages.some((m) => m.scheduled_run || m.handoff || m.took_over || m.removed?.length)) return null;
  const hidden = planFolds(messages, fresh, boundary).hidden[0];
  if (!hidden || hidden.length < start - 1 || hidden[0] !== messages[1]!.id) return null;

  const kept = [root, ...messages.slice(start)];
  // The first Show 20 earlier must be available without a second request.
  const first = planFolds(kept, fresh, boundary).hidden[0];
  if (!first || first[0] !== kept[1]!.id || first.length < OPEN_NEWEST_MAX) return null;
  const ids = new Set(kept.map((m) => m.id));
  if (kept.some((m) => (m.reply_to && !ids.has(m.reply_to)) || (m.quote && !ids.has(m.quote.of)))) return null;
  for (let i = 1; i < start; i++) {
    const m = messages[i]!;
    // A reply can start or switch the session. Its launch record drives
    // the run controls and the pane's refreshes even while folded away.
    if (m.launch || m.coordinator_note?.kind === "switch") return null;
    if (m.questions?.some((q) => q.state === "open" || q.state === "picked" || (q.sent_reply_id && ids.has(q.sent_reply_id)))) return null;
  }
  // No state to evict. A refresh may leave out the exact same IDs in the
  // same order, under the same root and up to the same first kept message.
  const gap = Bun.SHA256.hash(JSON.stringify([read.serverSession, messages.slice(0, start + 1).map((m) => m.id)]), "hex");
  if (previousGap !== null && previousGap !== gap) return null;
  const slice = { ...thread, messages: kept, message_window: { start, total, gap } };
  if (lookBoundary(slice) !== boundary || lastNonNote(kept) !== lastNonNote(messages)) return null;
  if (inboxWordsMessage(messages, () => false) !== inboxWordsMessage(kept, () => false)) return null;
  return slice;
}
