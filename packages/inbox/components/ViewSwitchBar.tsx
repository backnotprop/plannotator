/**
 * The views' row (listViewSwitch.ts; approval "inbox-list-filters-always", 2026-12-18): quiet chips directly above the
 * list. New (the plain list, lit while no view is on), a hairline, then Recent, Not seen and Needs you with their
 * counts, and Last sent at the end only while it is on (picked from the funnel's menu). The one on has a soft ground and
 * full ink; pressing it again, or New, gives back the plain list. Each view has a one-line tooltip (Tip) saying what it
 * keeps. Names keep room for their bold and counts for two digits, so nothing moves on a pick. Hidden by the menu's
 * "Filter row" and while picking rows. `data-view-switch` is on it only while a view is on.
 */
import { Tip } from './Tip';
import { formatCount } from '../format';
import { RECENT_ACTIVITY_HOURS } from '../listFilterRecent';
import { LIST_VIEWS, NEEDS_YOU_LABEL, anyViewOn, switchListView, useViewChipsShown, useViewCounts, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { shownCount } from './RowBadge';
import type { ListFilterSource } from './ListFilter';

/** A name that keeps its bold width (recentView.css `.ib-vsw-t`): drawn twice, the bold copy hidden and flat. */
const Name = ({ text }: { text: string }) => (
  <span className="ib-vsw-t" data-t={text} aria-hidden="true">
    {text}
  </span>
);

const NEW_LABEL = 'New';
const TIPS: Record<ListViewKey, string> = {
  recent: `Threads you opened or acted in, last ${RECENT_ACTIVITY_HOURS} hours`,
  notSeen: 'Threads with news you haven’t opened',
  needsYou: 'Threads waiting on you',
  sent: 'Threads you sent in, by your last message',
};

export function ViewSwitchBar({ source, picking }: { source: ListFilterSource; picking: boolean }) {
  const on = useViewsOn(source);
  const shown = useViewChipsShown();
  if (picking || !shown) return null;
  return <Bar source={source} on={on} />;
}

function Bar({ source, on }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn> }) {
  const counts = useViewCounts(source);
  const views: { key: ListViewKey; label: string; count: number | null }[] = [
    { key: 'recent', label: LIST_VIEWS[0]!.short, count: null },
    { key: 'notSeen', label: LIST_VIEWS[1]!.short, count: counts.notSeen },
    { key: 'needsYou', label: NEEDS_YOU_LABEL, count: counts.needsYou },
    ...(on.sent ? [{ key: 'sent' as const, label: LIST_VIEWS[2]!.label, count: null }] : []),
  ];
  const plain = !anyViewOn(on);
  const pick = (key: ListViewKey | null, from: HTMLElement) => {
    const set = from.closest('.ib-vsw-set');
    const next = switchListView(key, source, on);
    if (next === null && key === 'sent') set?.querySelector<HTMLElement>('[data-view-switch-new]')?.focus();
  };
  return (
    <div className="ib-rview ib-vsw" data-view-bar="" data-view-switch={plain ? undefined : ''}>
      <div className="ib-vsw-set" onClickCapture={(event) => event.currentTarget.toggleAttribute('data-keys', event.detail === 0)}>
        <span className="ib-vsw-i" data-on={plain ? '' : undefined}>
          <button type="button" className="ib-vsw-b" aria-pressed={plain} onClick={(event) => !plain && pick(null, event.currentTarget)} data-view-switch-new="">
            <Name text={NEW_LABEL} />
          </button>
        </span>
        <span className="ib-vsw-div" aria-hidden="true" />
        {views.map((v) => (
          <span key={v.key} className="ib-vsw-i" data-on={on[v.key] ? '' : undefined}>
            <Tip content={TIPS[v.key]}>
              <button
                type="button"
                className="ib-vsw-b"
                aria-pressed={on[v.key]}
                aria-label={v.count ? `${v.label}, ${formatCount(v.count)}` : v.label}
                onClick={(event) => pick(v.key, event.currentTarget)}
                data-view-switch-to={v.key}
              >
                <Name text={v.label} />
                {v.count ? (
                  <span className="ib-vsw-n" aria-hidden="true">
                    {shownCount(v.count)}
                  </span>
                ) : null}
              </button>
            </Tip>
          </span>
        ))}
      </div>
    </div>
  );
}
