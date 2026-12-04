/**
 * The views' bar (approval "inbox-list-view-switch", 2026-12-04; listViewSwitch.ts): while Recent activity, Not seen or
 * Last sent is on, a slim line directly above the list holds the three as one-click buttons (`aria-pressed`; the one
 * on in the sidebar's current-page look), Not seen with its count, and Done at its end, which goes back to the whole
 * list (a 44 px target on a phone). Picking the one on goes back to the whole list too, and focus then goes to the
 * funnel, as Done's does. Beside a thread and on a phone the buttons take their short names (Recent, Not seen, Sent).
 * One row, never wrapping; each name keeps room for its bold, so a button turning on moves none of the others. Hidden
 * while picking rows, whose bar takes the header's place. Its words reach a screen reader through ListViewSaid.tsx.
 */
import { Icon } from '../icons';
import { formatCount } from '../format';
import { LIST_VIEWS, anyViewOn, switchListView, useNotSeenCount, useViewsOn, type ListViewKey } from '../listViewSwitch';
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
  const shown = anyViewOn(on) && !picking;
  if (!shown) return null;
  return <Bar source={source} on={on} />;
}

function Bar({ source, on }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn> }) {
  const unseen = useNotSeenCount(source);
  const current = LIST_VIEWS.find((v) => on[v.key]);
  const go = (key: ListViewKey | null, button: HTMLElement) => {
    const column = button.closest('.ib-listcol');
    if (switchListView(key, source, on) === null) column?.querySelector<HTMLElement>('[data-list-filter]')?.focus();
  };
  return (
    <div className="ib-rview ib-vsw" data-view-switch="">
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
                onClick={(event) => go(v.key, event.currentTarget)}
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
          <button
            type="button"
            className="ib-pick-btn ib-pick-end ib-rview-done"
            aria-label={`Done, leave ${current?.label ?? ''}`}
            onClick={(event) => go(null, event.currentTarget)}
            data-view-switch-done=""
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
