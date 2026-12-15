/**
 * Ship it on a phone (the owner's pick, option A, 2026-12-13): a third button beside Reply and Looks good, the same shape.
 * Once pressed it names the state ("Shipping", "Stuck" in the warning ink) and opens a sheet with the state in full
 * and Stop shipping. A computer draws ShipItFoot at the row's right end instead.
 */
import { useRef, useState } from 'react';
import { BottomSheet } from '../components/BottomSheet';
import { Icon } from '../icons';
import { SailGlyph } from '../pulls/ShipRow';
import { SHIP_IT_REMIND, useShipIt, type ShipItThread } from './ShipItFoot';
import './shipIt.css';

/** `offer`: as ShipItFoot's (the press only while the foot is otherwise free). */
export function ShipItPill({ thread, offer = true }: { thread: ShipItThread; offer?: boolean }) {
  const { on, stuck, shipped, failed, press } = useShipIt(thread);
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  if (shipped || (!on && !offer && !failed)) return null;
  const state = stuck ? 'stuck' : on ? 'on' : 'off';
  return (
    <>
      {failed && (
        <span className="ib-shipit-failed" role="status">
          <Icon name="warn" size={14} />
          <span>{`Didn't go through: ${failed}`}</span>
        </span>
      )}
      <button
        ref={button}
        type="button"
        className="ib-btn ib-shippill"
        data-ship-it={state}
        aria-haspopup={on ? 'dialog' : undefined}
        aria-expanded={on ? open : undefined}
        onClick={() => {
          if (!on) return press(true);
          // Focus first: the sheet gives it back to this button when it closes (a tap does not focus on iOS).
          button.current?.focus({ preventScroll: true });
          setHost(button.current?.closest<HTMLElement>('.pn-inbox') ?? null);
          setOpen(true);
        }}
      >
        {stuck ? <Icon name="warn" size={16} /> : <SailGlyph size={16} />}
        {stuck ? 'Stuck' : on ? 'Shipping' : 'Ship it'}
      </button>
      <BottomSheet open={open && on} onClose={() => setOpen(false)} title={stuck ? 'Stuck' : 'Shipping'} host={host} attrs={{ 'data-ship-it-sheet': '' }}>
        <p className="ib-shippill-note">{stuck ? stuck.text : `${SHIP_IT_REMIND}.`}</p>
        <div className="ib-sheet-list ib-shippill-list">
          <button
            type="button"
            className="ib-sheet-row"
            data-ship-stop=""
            onClick={() => {
              setOpen(false);
              press(false);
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
