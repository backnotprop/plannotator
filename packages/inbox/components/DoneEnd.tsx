/** The Done pile's count in the list (core inbox-done.ts): "6 today · 21 this week"; Simple list's line, "12 this week". */
import { INBOX_DONE_BAND, inboxDoneCounts } from '@plannotator/core/inbox-types';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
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
