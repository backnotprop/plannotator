import React, { useId, useState } from 'react';
import type { GuideTimelineEntry, GuideTimelineVerdict } from '@plannotator/core/guide';
import { renderInlineMarkdown, type GuideLinkRenderer } from './renderInlineMarkdown';

/** Entries shown before "Show all": the newest, since the producer gives them newest first. */
const TIMELINE_FOLD = 8;

const VERDICT_LABEL: Record<GuideTimelineVerdict, string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  commented: 'Commented',
  dismissed: 'Dismissed',
};

const VERDICT_TONE: Record<GuideTimelineVerdict, string> = {
  approved: 'text-success',
  changes_requested: 'text-warning',
  commented: 'text-muted-foreground',
  dismissed: 'text-muted-foreground',
};

function byDay(entries: readonly GuideTimelineEntry[]): { date: Date; entries: GuideTimelineEntry[] }[] {
  const days: { date: Date; entries: GuideTimelineEntry[] }[] = [];
  for (const entry of entries) {
    const date = new Date(entry.at);
    const last = days[days.length - 1];
    if (last && last.date.toDateString() === date.toDateString()) last.entries.push(entry);
    else days.push({ date, entries: [entry] });
  }
  return days;
}

function EntryLink({ url, children }: { url: string | undefined; children: React.ReactNode }) {
  if (!url) return <>{children}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
      {children}
    </a>
  );
}

function VerdictLabel({ verdict }: { verdict: GuideTimelineVerdict | undefined }) {
  return (
    <div className={`text-[11px] font-medium ${verdict ? VERDICT_TONE[verdict] : 'text-muted-foreground'}`}>
      {verdict ? VERDICT_LABEL[verdict] : 'Review'}
    </div>
  );
}

function EntryMeta({ entry }: { entry: GuideTimelineEntry }) {
  const review = entry.kind === 'review';
  const time = new Date(entry.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const sha = entry.sha && (
    <EntryLink url={entry.url}>
      <code className="font-mono">{entry.sha.slice(0, 7)}</code>
    </EntryLink>
  );
  return (
    <div className="mt-0.5 text-[11px] text-muted-foreground">
      <time dateTime={entry.at}>{time}</time>
      {!review && entry.author && <> · {entry.author}</>}
      {sha && <> · {review ? <>at {sha}</> : sha}</>}
    </div>
  );
}

function TimelineCard({ entry, renderLink }: { entry: GuideTimelineEntry; renderLink: GuideLinkRenderer }) {
  const review = entry.kind === 'review';
  const border = review ? 'border-dashed border-border' : 'border-border/60';
  const fill = entry.highlight ? 'bg-primary/[0.06] dark:bg-primary/15' : review ? '' : 'bg-card';
  const titleUrl = entry.sha ? undefined : entry.url;
  return (
    <div
      data-guide-timeline-entry={entry.kind}
      data-highlight={entry.highlight ? '' : undefined}
      className={`gv-timeline-entry rounded-md border px-3 py-2 text-[12px] ${border} ${fill}`}
    >
      {entry.highlight && <span className="sr-only">New since your last review. </span>}
      {review && <VerdictLabel verdict={entry.verdict} />}
      <div data-guide-timeline-title className="font-medium text-foreground">
        <EntryLink url={titleUrl}>{entry.title}</EntryLink>
      </div>
      <EntryMeta entry={entry} />
      {entry.detail && <div className="mt-1 text-muted-foreground">{renderInlineMarkdown(entry.detail, { renderLink, webLinks: false })}</div>}
    </div>
  );
}

function TimelineDay({ date, entries, renderLink }: { date: Date; entries: readonly GuideTimelineEntry[]; renderLink: GuideLinkRenderer }) {
  const highlighted = entries.some((entry) => entry.highlight);
  return (
    <li data-guide-timeline-day className="gv-timeline-day grid grid-cols-[2.25rem_1.25rem_minmax(0,1fr)] gap-x-2">
      <div className="pt-1.5 text-center leading-none">
        <div className="text-[11px] font-medium text-muted-foreground">{date.toLocaleDateString(undefined, { weekday: 'short' })}</div>
        <div className="mt-0.5 text-[15px] font-semibold text-foreground">{date.getDate()}</div>
      </div>
      <div className="relative flex justify-center" aria-hidden="true">
        <span className="absolute inset-y-0 w-px bg-border" />
        <span className={`relative mt-2 h-3 w-3 rounded-full border-2 ${highlighted ? 'border-primary bg-primary' : 'border-muted-foreground/40 bg-background'}`} />
      </div>
      <ol className="space-y-2 pb-3">
        {entries.map((entry, i) => (
          <li key={i}>
            <TimelineCard entry={entry} renderLink={renderLink} />
          </li>
        ))}
      </ol>
    </li>
  );
}

/**
 * The overview's timeline (snapshot format version 6): the change's commits
 * and reviews in the order the producer gives (newest first), grouped by local
 * calendar day on a rail. Past `TIMELINE_FOLD` entries only the newest show,
 * with "Show all". `detail` takes the overview's guide links.
 */
export const GuideTimeline: React.FC<{
  entries: readonly GuideTimelineEntry[];
  renderLink: GuideLinkRenderer;
  plain?: boolean;
}> = ({ entries, renderLink, plain = false }) => {
  const [all, setAll] = useState(false);
  const listId = useId();
  const folds = entries.length > TIMELINE_FOLD;
  const shown = folds && !all ? entries.slice(0, TIMELINE_FOLD) : entries;
  return (
    <div data-guide-timeline className={plain ? 'gv-timeline mt-4' : 'mt-6 lg:mt-0'}>
      {!plain && <h2 className="text-[12px] font-medium text-muted-foreground">Timeline</h2>}
      <ol id={listId} aria-label="Commits and reviews" className="mt-2">
        {byDay(shown).map(({ date, entries: day }, d) => (
          <TimelineDay key={d} date={date} entries={day} renderLink={renderLink} />
        ))}
      </ol>
      {folds && (
        <button
          type="button"
          data-guide-timeline-more
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll(!all)}
          className="gv-timeline-more ml-[4.5rem] text-[12px] text-primary hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${entries.length}`}
        </button>
      )}
    </div>
  );
};
