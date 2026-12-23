/** A question card's footer when it ended without a Send here: in its agent's own thread, by Mark read, or by the archive. */
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { closedByArchive } from '../fileQuestions';
import { whenTime } from '../format';

const words = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * A coordinator's question whose agent took its own back or replaced it (`stand_in.settled.state: 'replaced'`): the
 * agent's name (`closed_by`) and its few words on why (`reason`), each only when the record carries it (an older
 * Inbox writes neither). Null: it ended some other way.
 */
export function closedByAgent(q: Pick<InboxQuestion, 'stand_in'>): { by: string | null; reason: string | null } | null {
  const settled = q.stand_in?.settled;
  return settled?.state === 'replaced' ? { by: words(settled.closed_by), reason: words(settled.reason) } : null;
}

/** "Closed by Claude Code: <why>": the reason without its last full stop, and without the comma or space the server's cut left before its "…". */
export function closedByLine(by: string | null, reason: string | null | undefined): string {
  const why = words(reason)?.replace(/[\s.,;:]+(?=…$)/, '').replace(/[.\s]+$/, '');
  return `Closed by ${by ?? 'the agent'}${why ? `: ${why}` : ''}`;
}

export function endedElsewhere(q: InboxQuestion, moved: boolean): string | null {
  // A coordinator's question that stands for an agent's (`For:`).
  const settled = q.stand_in?.settled;
  if (settled && q.state === 'sent' && !q.sent_reply_id) return `${settled.by === 'coordinator' ? 'Answered by the coordinator' : 'Answered in the agent’s thread'} · ${whenTime(settled.at)}`;
  if (q.state !== 'closed') return null;
  if (q.set_aside_at) return `Closed unanswered when you marked it read · ${whenTime(q.set_aside_at)}`;
  if (settled) {
    const closer = closedByAgent(q);
    if (!closer) return `The agent no longer asks this · ${whenTime(settled.at)}`;
    return `${closedByLine(closer.by, closer.reason)} · ${whenTime(settled.at)}`;
  }
  // The archive closed it unanswered (an archived action item's own words, ActionChecklist); one sent before keeps its tag.
  return moved && closedByArchive(q) ? 'Closed when the thread was archived.' : null;
}

/**
 * Why a card that takes no answer ended without one, for the card itself (QuestionStatusLabel.ended): a pick or
 * words saved on it and never sent are named, so they are not lost silently (they stay drawn on the card).
 */
export function endedWithoutAnswer(q: InboxQuestion | undefined, moved: boolean): string | undefined {
  if (q?.state !== 'closed' || !(q.set_aside_at || ((moved || q.stand_in?.settled) && closedByArchive(q)))) return undefined;
  const why = endedElsewhere(q, moved);
  if (!why) return undefined;
  return q.answer && !q.answer.skipped ? `${why.replace(/\.$/, '')}. Your answer was not sent.` : why;
}
