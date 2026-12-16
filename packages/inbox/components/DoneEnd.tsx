/**
 * The Done pile in the list (core inbox-done.ts): the band's count ("6 today · 21 this week"; Simple list's line, "12
 * this week") and, where the row's PR mark sits, a finished checklist's end ("3 of 3 steps"). Pull requests are the
 * icon alone on every row, done or not: never their numbers or "Merged" in words (the owner, 2026-12-16).
 */
import { INBOX_DONE_BAND, inboxDoneCounts, inboxRowBackFromDone, inboxRowInDone } from '@plannotator/core/inbox-types';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { Icon } from '../icons';
import { RowPullsMark } from '../threadPulls/ThreadPulls';
import { liveCount } from './rowParts';

/** The Done band's count: today and this week (Simple list's line: this week only); with neither, how many it holds. */
export function doneBandWords(rows: readonly Pick<InboxListRow, 'done'>[], flat: boolean, now: Date = new Date()): string {
  const { today, week } = inboxDoneCounts(rows, now);
  const parts = [!flat && today > 0 ? `${formatCount(today)} today` : null, week > 0 ? `${formatCount(week)} this week` : null].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(' · ') : formatCount(rows.length);
}

/** A band's count: the Done band's words, every other band's live rows. `flat`: Simple list's line. */
export function BandCount({ section, flat }: { section: InboxListSection; flat: boolean }) {
  return <>{section.id === INBOX_DONE_BAND.id ? doneBandWords(section.threads, flat) : formatCount(liveCount(section.threads))}</>;
}

/**
 * The row's PR mark, and on a row drawn in Done (or one just back from it, unread) its finished checklist's count beside
 * it. `noPulls` (Rows' "Pull requests" off): no PR mark; a checklist's end still shows.
 */
export function RowEnd({ row, noPulls }: { row: InboxListRow; noPulls: boolean }) {
  const how = row.done && (inboxRowInDone(row) || inboxRowBackFromDone(row)) ? row.done.how : null;
  const mark = <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />;
  if (how?.kind !== 'steps') return mark;
  return (
    <span className="ib-done-end" data-done-end="steps">
      {mark}
      <Icon name="check" size={13} />
      <span className="ib-done-w">{`${formatCount(how.done)} of ${formatCount(how.total)} steps`}</span>
    </span>
  );
}
