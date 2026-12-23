import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';

export function EndedActions({ sendElsewhere, onArchive }: { sendElsewhere: (() => void) | null; onArchive: () => void }) {
  // `data-archive-only`: when a phone's foot moves Archive to the ⋯ sheet, the pair leaves too (no empty flex item).
  return (
    <div className="ib-footended" data-foot-ended="" data-archive-only={sendElsewhere ? undefined : ''}>
      {sendElsewhere && (
        <button type="button" className="ib-btn" data-ended-send="" onClick={sendElsewhere}>
          <Icon name="forward" size={15} />
          {/* Short of room on a phone "Send to…" (thread/phoneFootFit.ts `send`): the rest stays as hidden text, so the
              name is whole; the "…" is drawn by the stylesheet in a box screen readers skip. */}
          <span className="ib-ended-to">
            Send to<span className="ib-ended-more"> another session</span>
            <span className="ib-ended-dots" aria-hidden="true" />
          </span>
        </button>
      )}
      <button type="button" className="ib-btn" data-ended-archive="" onClick={onArchive}>
        Archive
      </button>
    </div>
  );
}

export function DeliveredLine({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <div className="ib-delivered" data-delivery="delivered">
      <span className="ib-dl-main">
        <Icon name="check" size={14} />
        <span className="ib-dl-text">{text}</span>
      </span>
    </div>
  );
}

/** The message that gave a card to an agent, withdrawn while its thread holds later ones. A coordinator's `passed_on` reply names no session. */
export const startWithdrawn = (message: InboxMessageWire): boolean => !!message.passed_on && !!message.to && !message.delivery && !message.taken_back_at;

export function WithdrawnLine() {
  return (
    <div className="ib-delivered" data-delivery="withdrawn">
      <span className="ib-dl-main">
        <Icon name="xCircle" size={14} />
        <span className="ib-dl-text">Withdrawn. This agent does not get it.</span>
      </span>
    </div>
  );
}
