/**
 * The views' bar (listViewSwitch.ts): a slim line directly above the list, always there, holds Recent activity, Not
 * seen (with its count) and Last sent as one-click buttons (`aria-pressed`; the one on in the sidebar's current-page
 * look). Picking the one on goes back to the whole list, and focus stays on it. Beside a thread and on a phone the
 * buttons take their short names (Recent, Not seen, Sent). One row, never wrapping; each name keeps room for its bold,
 * so a button turning on moves none of the others. Hidden while picking rows, whose bar takes the header's place. Its
 * words reach a screen reader through ListViewSaid.tsx. `data-view-switch` is on it only while a view is on.
 * Proposal: with `<html data-list-filters="b">` an x at its end, shown only while a view is on, goes back too.
 */
import { Icon } from '../icons';
import { formatCount } from '../format';
import { LIST_VIEWS, anyViewOn, switchListView, useNotSeenCount, useViewsOn } from '../listViewSwitch';
import { shownCount } from './RowBadge';
import type { ListFilterSource } from './ListFilter';
import { DesignedViews, designedTake } from './ViewSwitchDesigned';

/** A name that keeps its bold width (recentView.css `.ib-vsw-t`): drawn twice, the bold copy hidden and flat. */
const Name = ({ text, className }: { text: string; className: string }) => (
  <span className={`ib-vsw-t ${className}`} data-t={text} aria-hidden="true">
    {text}
  </span>
);

export function ViewSwitchBar({ source, picking, narrow = false, phone = false, head = false }: { source: ListFilterSource; picking: boolean; narrow?: boolean; phone?: boolean; head?: boolean }) {
  const take = designedTake();
  if (take) return <DesignedViews take={take} slot={head ? 'head' : 'under'} source={source} picking={picking} narrow={narrow} phone={phone} />;
  if (head) return null;
  return <Plain source={source} picking={picking} />;
}

function Plain({ source, picking }: { source: ListFilterSource; picking: boolean }) {
  const on = useViewsOn(source);
  if (picking) return null;
  return <Bar source={source} on={on} />;
}

function Bar({ source, on }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn> }) {
  const unseen = useNotSeenCount(source);
  const current = LIST_VIEWS.find((v) => on[v.key]);
  const withClear = current && typeof document !== 'undefined' && document.documentElement.dataset.listFilters === 'b';
  return (
    <div className="ib-rview ib-vsw" data-view-bar="" data-view-switch={anyViewOn(on) ? '' : undefined}>
      <div className="ib-rview-in">
        <div className="ib-rview-row">
          <div className="ib-vsw-set">
            {LIST_VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                className="ib-vsw-b"
                aria-pressed={on[v.key]}
                aria-label={v.key === 'notSeen' && unseen > 0 ? `${v.label}, ${formatCount(unseen)}` : v.label}
                onClick={() => switchListView(v.key, source, on)}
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
            ))}
          </div>
          {withClear && (
            <button
              type="button"
              className="ib-vsw-x"
              aria-label="All threads"
              onClick={(event) => {
                const back = event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-view-switch-to="${current.key}"]`);
                switchListView(null, source, on);
                back?.focus();
              }}
              data-view-switch-clear=""
            >
              <Icon name="x" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
