/**
 * The views' bar (listViewSwitch.ts; approval "inbox-list-filters-always", 2026-12-18): a slim row of quiet chips
 * directly above the list: Recent activity and Not seen (its count), and Last sent at the end only while it is on
 * (picked from the funnel's menu). The one on has a soft ground and an x at its right end; the x, or the chip pressed
 * again, gives back the whole list, focus staying on the chip (on Not seen when Last sent's leaves). Every chip keeps
 * its width on and off (recentView.css), so nothing to its right moves. Hidden by the menu's "Filter row" and while
 * picking rows. Its words reach a screen reader through ListViewSaid.tsx. `data-view-switch` is on it only while a
 * view is on.
 */
import { Icon } from '../icons';
import { formatCount } from '../format';
import { LIST_VIEWS, anyViewOn, switchListView, useNotSeenCount, useViewChipsShown, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { shownCount } from './RowBadge';
import type { ListFilterSource } from './ListFilter';

/** A name that keeps its bold width (recentView.css `.ib-vsw-t`): drawn twice, the bold copy hidden and flat. */
const Name = ({ text, className }: { text: string; className: string }) => (
  <span className={`ib-vsw-t ${className}`} data-t={text} aria-hidden="true">
    {text}
  </span>
);

export function ViewSwitchBar({ source, picking }: { source: ListFilterSource; picking: boolean }) {
  const on = useViewsOn(source);
  const shown = useViewChipsShown();
  if (picking || !shown) return null;
  return <Bar source={source} on={on} />;
}

function Bar({ source, on }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn> }) {
  const unseen = useNotSeenCount(source);
  const off = (key: ListViewKey, from: HTMLElement) => {
    const set = from.closest('.ib-vsw-set');
    switchListView(null, source, on);
    set?.querySelector<HTMLElement>(`[data-view-switch-to="${key === 'sent' ? 'notSeen' : key}"]`)?.focus();
  };
  return (
    <div className="ib-rview ib-vsw" data-view-bar="" data-view-switch={anyViewOn(on) ? '' : undefined}>
      <div className="ib-vsw-set" onClickCapture={(event) => event.currentTarget.toggleAttribute('data-keys', event.detail === 0)}>
        {LIST_VIEWS.filter((v) => v.key !== 'sent' || on.sent).map((v) => (
          <span key={v.key} className="ib-vsw-i" data-on={on[v.key] ? '' : undefined}>
            <button
              type="button"
              className="ib-vsw-b"
              aria-pressed={on[v.key]}
              aria-label={v.key === 'notSeen' && unseen > 0 ? `${v.label}, ${formatCount(unseen)}` : v.label}
              onClick={(event) => (on[v.key] ? off(v.key, event.currentTarget) : switchListView(v.key, source, on))}
              data-view-switch-to={v.key}
            >
              <Icon name={v.icon} />
              <Name text={v.label} className="ib-vsw-l" />
              <Name text={v.short} className="ib-vsw-s" />
              {v.key === 'notSeen' && unseen > 0 && (
                <span className="ib-vsw-n" aria-hidden="true">
                  {shownCount(unseen)}
                </span>
              )}
            </button>
            {on[v.key] && (
              <button
                type="button"
                className="ib-vsw-x"
                aria-label="All threads"
                onClick={(event) => off(v.key, event.currentTarget)}
                data-view-switch-clear=""
              >
                <Icon name="x" />
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
