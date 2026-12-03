/**
 * Show last sent's bar (listSentView.ts), Recent activity's bar (RecentViewBar.tsx) in its form: a slim line directly
 * above the list while the view is on. The send mark, "Last sent", then quieter "· threads you wrote in, newest first"
 * (left out where the list is narrow, as Recent activity's note is: beside a thread, a phone), and Done at its end,
 * which leaves the view. Hidden while picking rows. Drawn by RecentViewBar, which says its words to a screen reader.
 */
import { Icon } from '../icons';
import { leaveSentView } from '../listSentView';

export const SENT_VIEW_TITLE = 'Last sent';
export const SENT_VIEW_NOTE = '· threads you wrote in, newest first';

export function SentViewBar() {
  return (
    <div className="ib-rview" data-sent-view="">
      <div className="ib-rview-in">
        <div className="ib-rview-row">
          <Icon name="send" />
          <span className="ib-rview-t">{SENT_VIEW_TITLE}</span>
          <span className="ib-rview-note">{SENT_VIEW_NOTE}</span>
          <button
            type="button"
            className="ib-pick-btn ib-pick-end ib-rview-done"
            aria-label={`Done, leave ${SENT_VIEW_TITLE}`}
            onClick={(event) => {
              const column = event.currentTarget.closest('.ib-listcol');
              leaveSentView();
              column?.querySelector<HTMLElement>('[data-list-filter]')?.focus();
            }}
            data-sent-view-done=""
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
