/**
 * The Done pile in the list (core inbox-done.ts): the band's count ("6 today · 21 this week"; Simple list's line, "12
 * this week") and how a row ended, quietly, where the row's PR mark sits ("Merged #214", "Closed #219", "3 of 3
 * steps"). A row that is not done keeps its PR mark alone, as before.
 */
import { INBOX_DONE_BAND, inboxDoneCounts, inboxRowBackFromDone, inboxRowInDone, type InboxRowDone } from '@plannotator/core/inbox-types';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { Icon } from '../icons';
import { labelOfKey } from '../threadPulls/model';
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

/** How it ended, in words: "Merged #401, #403", "Closed #219", both joined by " · "; "3 of 3 steps"; or "Marked done". */
export function doneEndWords(how: InboxRowDone['how']): string {
  if (how.kind === 'steps') return `${formatCount(how.done)} of ${formatCount(how.total)} steps`;
  if (how.kind === 'marked') return 'Marked done';
  const labels = (keys: readonly string[]) => keys.map((key) => labelOfKey(key) ?? key).join(', ');
  return [how.merged.length > 0 ? `Merged ${labels(how.merged)}` : null, how.closed.length > 0 ? `Closed ${labels(how.closed)}` : null].filter((part) => part !== null).join(' · ');
}

/**
 * The row's PR mark, and on a row drawn in Done (or one just back from it, unread) how it ended beside it. `noPulls`
 * (Rows' "Pull requests" off): no PR mark and no PR words; a checklist's end still shows.
 */
export function RowEnd({ row, noPulls }: { row: InboxListRow; noPulls: boolean }) {
  const done = row.done && (inboxRowInDone(row) || inboxRowBackFromDone(row)) ? row.done : null;
  const mark = <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />;
  if (!done || (noPulls && done.how.kind === 'pulls')) return mark;
  return (
    <span className="ib-done-end" data-done-end={done.how.kind}>
      {mark}
      {done.how.kind !== 'pulls' && <Icon name="check" size={13} />}
      {/* The PR mark already names each PR and its state to a screen reader; a checklist's words are its only ones. */}
      <span className="ib-done-w" aria-hidden={done.how.kind === 'pulls' ? true : undefined}>
        {doneEndWords(done.how)}
      </span>
    </span>
  );
}
