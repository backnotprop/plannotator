/**
 * A sitting that holds exactly one decision sends its answer by itself (the person, 2026-12-16: "if it's just one
 * question I'm answering in decision mode, it should automatically send"). DecisionMode.tsx does the sending; here is
 * what counts as one, and when a pick waits.
 */
import type { QueueState } from './model';

/** How long the end screen says Sent before the dialog closes: the check has drawn and the words are read. */
export const SENT_SHOWN_MS = 1600;

/** The sitting's one decision, sent or not; null with more of them, or in the Inbox queue (there Send answers each card). */
export function singleOf(queue: QueueState): string | null {
  if (queue.globalQueue) return null;
  const ids = queue.order.filter((id) => {
    const reason = queue.gone.get(id);
    return reason !== 'replaced' && reason !== 'closed';
  });
  return ids.length === 1 ? ids[0]! : null;
}

/** Whether the card's note is open: the person may still be writing, so their pick waits for Send. */
export const noteOpenOn = (dialog: HTMLElement | null): boolean => !!dialog?.querySelector('[data-question-note-label]');
