/** An archived thread's foot: what became of it, and Unarchive. */
import { shipItOn } from '@plannotator/core/inbox-ship-it';
import type { InboxMovedTo, InboxShipIt } from '@plannotator/core/inbox-types';
import type { ReactNode } from 'react';

/**
 * `end`: what sits at the foot's right end (Ship it's mark, thread/ShipItFoot.tsx). Still shipping, the thread stays its
 * agent's: its next message lands here (store `archivedShipping`), so the foot says no more than Archived.
 */
export function ArchivedFoot({ movedTo, shipIt, asker, onUnarchive, end }: { movedTo: InboxMovedTo | null | undefined; shipIt?: InboxShipIt | null; asker: string; onUnarchive: () => void; end?: ReactNode }) {
  return (
    <div className="ib-acts" data-foot-archived="">
      {/* An agent moved this thread's questions to another thread and archived it (resolve_message's moved_to). */}
      {movedTo ? (
        <span className="ib-st" data-moved-to={movedTo.thread_id}>
          Archived. Its questions moved to{' '}
          {/* Its name now while it is open (served `open`), else the subject it had when they moved, unlinked. */}
          {movedTo.open ? (
            <a className="ib-lnk" href={`#thread=${encodeURIComponent(movedTo.thread_id)}`}>
              {movedTo.name || movedTo.subject || 'another thread'}
            </a>
          ) : (
            movedTo.subject || 'another thread'
          )}
          .
        </span>
      ) : shipItOn(shipIt) ? (
        <span className="ib-st">Archived.</span>
      ) : (
        <span className="ib-st">Archived. The next message from {asker} starts a new thread.</span>
      )}
      <button type="button" className="ib-btn" onClick={onUnarchive}>
        Unarchive
      </button>
      {end}
    </div>
  );
}
