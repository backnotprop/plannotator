/**
 * DESIGN VARIANT b/c (listViewSwitch.ts): Recent activity's slim bar, carrying all three views. While any of Recent
 * activity, Not seen or Last sent is on, the bar above the list holds them as one-click buttons (the on one in the
 * sidebar's "you are here" look), Done at its end, which goes back to the whole list. Same place, height and insets
 * as Recent activity's bar (recentView.css). Beside a thread and on a phone the buttons take their short names.
 */
import { Icon } from '../icons';
import { rowNotSeen } from '../listFilter';
import { LIST_VIEWS, switchListView, useViewsOn } from '../listViewSwitch';
import type { ListFilterSource } from './ListFilter';

export function ViewSwitchBar({ source, picking }: { source: ListFilterSource; picking: boolean }) {
  const on = useViewsOn(source);
  if (picking || !(on.recent || on.notSeen || on.sent)) return null;
  const unseen = source.rows.filter(rowNotSeen).length;
  return (
    <div className="ib-rview ib-vsw" data-view-switch="">
      <div className="ib-rview-in">
        <div className="ib-rview-row">
          <div className="ib-vsw-set" role="group" aria-label="View">
            {LIST_VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                className="ib-vsw-b"
                aria-pressed={on[v.key]}
                aria-label={v.label}
                onClick={() => switchListView(v.key, source, on)}
                data-view-switch-to={v.key}
              >
                <Icon name={v.icon} />
                <span className="ib-vsw-l">{v.label}</span>
                <span className="ib-vsw-s" aria-hidden="true">
                  {v.short}
                </span>
                {v.key === 'notSeen' && unseen > 0 && <span className="ib-vsw-n">{unseen}</span>}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ib-pick-btn ib-pick-end ib-rview-done"
            aria-label="Done, show the whole list"
            onClick={(event) => {
              const column = event.currentTarget.closest('.ib-listcol');
              switchListView(null, source, on);
              column?.querySelector<HTMLElement>('[data-list-filter]')?.focus();
            }}
            data-view-switch-done=""
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
