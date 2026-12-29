/**
 * The list's views' words for a screen reader (listViewSwitch.ts; their bar is ViewSwitchBar.tsx): as Recent activity,
 * Not seen or Last sent turns on, a live region says the view's name (Recent activity's and Last sent's with their
 * quieter notes). Once per turn, not per redraw. Nothing is said as the list goes back to every thread.
 */
import { useEffect, useState } from 'react';
import { recentViewTurn } from '../listRecentView';
import { sentViewTurn } from '../listSentView';
import { draftsViewTurn } from '../listDraftsView';
import { useNotSeenTurn, useViewsOn } from '../listViewSwitch';
import type { ListFilterSource } from './ListFilter';

const RECENT_SAID = 'Recent activity · threads you acted in, newest first';
const SENT_SAID = 'Last sent · threads you wrote in, newest first';
const NOT_SEEN_SAID = 'Not seen';
const DRAFTS_SAID = 'Drafts · new threads and replies not sent, newest first';
/** Each view's turn already said: the list drawn anew with the view still on (a full-screen file closed) says nothing. */
let saidTurn = 0;
let saidSentTurn = 0;
let saidNotSeenTurn = 0;
let saidDraftsTurn = 0;

/**
 * A live region always on the page, filled once the view is on (one filled as it mounts may go unsaid). Drawn after
 * Filter by typing's field, so nothing comes between the header and that field.
 */
export function ListViewSaid({ source }: { source: ListFilterSource }) {
  const on = useViewsOn(source);
  const notSeenTurn = useNotSeenTurn();
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (on.sent) {
      if (sentViewTurn() === saidSentTurn) return;
      saidSentTurn = sentViewTurn();
      return setSaid(SENT_SAID);
    }
    if (on.recent) {
      if (recentViewTurn() === saidTurn) return;
      saidTurn = recentViewTurn();
      return setSaid(RECENT_SAID);
    }
    if (on.drafts) {
      if (draftsViewTurn() === saidDraftsTurn) return;
      saidDraftsTurn = draftsViewTurn();
      return setSaid(DRAFTS_SAID);
    }
    if (on.notSeen) {
      if (notSeenTurn === saidNotSeenTurn) return;
      saidNotSeenTurn = notSeenTurn;
      return setSaid(NOT_SEEN_SAID);
    }
    setSaid('');
  }, [on.recent, on.sent, on.drafts, on.notSeen, notSeenTurn]);
  return (
    <span className="ib-sr" role="status" aria-live="polite" data-recent-view-said="">
      {said}
    </span>
  );
}
