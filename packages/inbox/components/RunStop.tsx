import { useContext, createContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { Tip } from './Tip';

/**
 * Stop on a run line (RunLine.tsx, OwnRunLine.tsx): a text button on the line. In a coordinator's chat it has one place
 * instead, the right end of the reply box (`RunStopSlot`): a square, closed box or open, on a computer and a phone. The
 * slot keeps its room while nothing runs, so nothing moves when Stop comes or goes. The line keeps the press, its error
 * and a held write's status. With no slot drawn (the archived foot, a choice in the box's place) it is on the line.
 */
const SlotElement = createContext<HTMLElement | null>(null);

export const RunStopPlace = SlotElement.Provider;

export function RunStopSlot({ slot }: { slot: (el: HTMLElement | null) => void }) {
  return <span className="ib-rstop" data-run-stop-slot="" ref={slot} />;
}

export function RunStop({ tip, disabled, onStop }: { tip: ReactNode; disabled: boolean; onStop: () => void }) {
  const slot = useContext(SlotElement);
  const button = (
    <Tip content={tip}>
      <button type="button" className={slot ? 'ib-ricon ib-rstop-b' : 'ib-run-btn'} aria-label={slot ? 'Stop' : undefined} disabled={disabled} onClick={onStop} data-run-stop="">
        {slot ? <Icon name="stop" size={18} /> : 'Stop'}
      </button>
    </Tip>
  );
  return slot ? createPortal(button, slot) : button;
}
