/**
 * Ship it's state on a phone (the owner's pick, option A, 2026-12-13): beside Reply and Looks good, the same shape,
 * while the thread ships (`/ship` starts it). It names the state ("Shipping", "Stuck" in the warning ink) and opens a
 * sheet with the state in full and Stop shipping. A computer draws ShipItFoot at the row's right end instead.
 */
import { useRef, useState } from 'react';
import { BottomSheet } from '../components/BottomSheet';
import { Icon } from '../icons';
import { SailGlyph } from '../pulls/ShipRow';
import { SHIP_IT_REMIND, useShipIt, type ShipItThread } from './ShipItFoot';
import './shipIt.css';

export function ShipItPill({ thread }: { thread: ShipItThread }) {
  const { on, stuck, shipped, failed, stop } = useShipIt(thread);
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const failure = failed && (
    <span className="ib-shipit-failed" role="status">
      <Icon name="warn" size={14} />
      <span>{`Didn't go through: ${failed}`}</span>
    </span>
  );
  if (shipped || !on) return failure || null;
  return (
    <>
      {failure}
      <button
        ref={button}
        type="button"
        className="ib-btn ib-shippill"
        data-ship-it={stuck ? 'stuck' : 'on'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          // Focus first: the sheet gives it back to this button when it closes (a tap does not focus on iOS).
          button.current?.focus({ preventScroll: true });
          setHost(button.current?.closest<HTMLElement>('.pn-inbox') ?? null);
          setOpen(true);
        }}
      >
        {stuck ? <Icon name="warn" size={16} /> : <SailGlyph size={16} />}
        {stuck ? 'Stuck' : 'Shipping'}
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title={stuck ? 'Stuck' : 'Shipping'} host={host} attrs={{ 'data-ship-it-sheet': '' }}>
        <p className="ib-shippill-note">{stuck ? stuck.text : `${SHIP_IT_REMIND}.`}</p>
        <div className="ib-sheet-list ib-shippill-list">
          <button
            type="button"
            className="ib-sheet-row"
            data-ship-stop=""
            onClick={() => {
              setOpen(false);
              stop();
            }}
          >
            <span className="ib-sheet-lead">
              <Icon name="xCircle" size={20} />
            </span>
            <span className="ib-sheet-words">
              <span className="ib-sheet-t">Stop shipping</span>
            </span>
          </button>
        </div>
      </BottomSheet>
    </>
  );
}
