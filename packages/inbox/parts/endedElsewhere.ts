/** A question card's footer when it ended without a Send here: in its agent's own thread, by Mark read, or by the archive. */
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { closedByArchive } from '../fileQuestions';
import { whenTime } from '../format';

export function endedElsewhere(q: InboxQuestion, moved: boolean): string | null {
  // A coordinator's question that stands for an agent's (`For:`).
  const settled = q.stand_in?.settled;
  if (settled && q.state === 'sent' && !q.sent_reply_id) return `${settled.by === 'coordinator' ? 'Answered by the coordinator' : 'Answered in the agent’s thread'} · ${whenTime(settled.at)}`;
  if (q.state !== 'closed') return null;
  if (q.set_aside_at) return `Closed unanswered when you marked it read · ${whenTime(q.set_aside_at)}`;
  if (settled) return `The agent no longer asks this · ${whenTime(settled.at)}`;
  // The archive closed it unanswered (an archived action item's own words, ActionChecklist); one sent before keeps its tag.
  return moved && closedByArchive(q) ? 'Closed when the thread was archived.' : null;
}
