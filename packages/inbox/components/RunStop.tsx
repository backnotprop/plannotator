import { useContext, createContext, useRef, type ReactNode, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { Tip } from './Tip';

/**
 * RunLine owns the press, any error and a held write's status. A working thread puts Stop beside its progress.
 * A coordinator shares its slot with Send (false while Send or recording takes the slot). Where there is no slot
 * (an archived thread or a choice in place of the box), the button stays on the run line.
 */
const SlotElement = createContext<HTMLElement | null | false>(null);

export const RunStopPlace = SlotElement.Provider;

export function RunStopSlot({ slot }: { slot: (el: HTMLElement | null) => void }) {
  return <span className="ib-rstop" data-run-stop-slot="" ref={slot} />;
}

/** A touch browser can dispatch its compatibility click to the new button
 * under the finger. Require a press on this exact node. Keyboard, shortcuts
 * and assistive technologies activate buttons directly (detail zero). */
export function useActionPress(activate: () => void) {
  const pressed = useRef<HTMLButtonElement | null>(null);
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { pressed.current = event.currentTarget; },
    onPointerCancel: () => { pressed.current = null; },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      const same = pressed.current === event.currentTarget;
      pressed.current = null;
      if (!event.detail || same) activate();
    },
  };
}

export function RunStop({ tip, disabled, onStop }: { tip: ReactNode; disabled: boolean; onStop: () => void }) {
  const slot = useContext(SlotElement);
  const press = useActionPress(onStop);
  if (slot === false) return null;
  const button = (
    <Tip content={tip}>
      <button type="button" className={slot ? 'ib-ricon ib-rstop-b' : 'ib-run-btn'} aria-label={slot ? 'Stop' : undefined} disabled={disabled} {...(slot ? press : { onClick: onStop })} data-run-stop="">
        {slot ? <Icon name="stop" size={18} /> : 'Stop'}
      </button>
    </Tip>
  );
  return slot ? createPortal(button, slot) : button;
}
