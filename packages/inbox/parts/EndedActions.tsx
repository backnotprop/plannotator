import { DONE_ITEMS, type DoneAction } from '../doneMenu';
import { Icon } from '../icons';

export function EndedActions({ sendElsewhere, done, onDone }: { sendElsewhere: (() => void) | null; done: DoneAction; onDone: () => void }) {
  // `data-done-only`: when a phone's foot moves Done to the ⋯ sheet, the pair leaves too (no empty flex item).
  return (
    <div className="ib-footended" data-foot-ended="" data-done-only={sendElsewhere ? undefined : ''}>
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
      <button type="button" className="ib-btn" data-ended-done={done} onClick={onDone}>
        {DONE_ITEMS[done].label}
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

export function WithdrawnLine({ name }: { name: string }) {
  return (
    <div className="ib-delivered" data-delivery="withdrawn">
      <span className="ib-dl-main">
        <Icon name="xCircle" size={14} />
        <span className="ib-dl-text">Taken back. {name} never got it.</span>
      </span>
    </div>
  );
}
