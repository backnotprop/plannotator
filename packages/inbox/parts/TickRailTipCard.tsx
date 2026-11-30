/**
 * The message rail tip's card (rules in thread/tickRailTip.ts): the Sidebar and Search tips' card
 * (`.ib-tour-coach.ib-ctip`), standing left of the rail inside its pin, level with the rail's middle, its arrow
 * pointing at the ticks. Two buttons on one line: Hide it (quiet) and Keep it. It never takes focus: a pointer press
 * keeps focus where it was. Escape closes only the tip, and only with nothing else open (then Escape is theirs).
 */
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { PAGE_OVERLAYS } from '../idleClock';
import { TICK_RAIL_TIP_WORDS } from '../thread/tickRailTip';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

/** Kept clear of the thread's top and bottom. */
const EDGE = 8;
/** How far the card's right edge reaches into the band past the text, so the arrow points at the ticks. */
const INTO_BAND = 3;

export function TickRailTipCard(props: { leaving: boolean; height: number; shift: number; onKeep: () => void; onHide: () => void }) {
  const { leaving, height, shift } = props;
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const latest = useRef(props);
  latest.current = props;

  // Level with the rail's middle (the view's), kept inside the thread's view.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const top = Math.max(EDGE, Math.min(height / 2 - card.offsetHeight / 2, height - EDGE - card.offsetHeight));
    card.style.top = `${Math.round(top)}px`;
  }, [height]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeCompositionKey(event) || document.querySelector(PAGE_OVERLAYS)) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onKeep();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const press = { onPointerDown: (event: React.PointerEvent) => event.preventDefault(), onMouseDown: (event: React.MouseEvent) => event.preventDefault() };
  return (
    <div
      ref={cardRef}
      className="ib-tour-coach ib-ctip ib-rtip"
      role="group"
      aria-labelledby={titleId}
      aria-hidden={leaving || undefined}
      data-thread-ticks-tip=""
      data-side="left"
      data-leaving={leaving ? '' : undefined}
      style={{ right: -(shift + INTO_BAND) }}
    >
      <span className="ib-ctip-arrow" data-side="right" aria-hidden="true" />
      <div className="ib-tc-eb">{TICK_RAIL_TIP_WORDS.eyebrow}</div>
      <h2 id={titleId}>{TICK_RAIL_TIP_WORDS.title}</h2>
      <p>{TICK_RAIL_TIP_WORDS.line}</p>
      <div className="ib-tc-acts">
        <span className="ib-sp" />
        <button type="button" className="ib-tc-back" data-thread-ticks-tip-hide="" tabIndex={leaving ? -1 : undefined} {...press} onClick={props.onHide}>
          {TICK_RAIL_TIP_WORDS.hide}
        </button>
        <button type="button" className="ib-tc-next" data-thread-ticks-tip-keep="" tabIndex={leaving ? -1 : undefined} {...press} onClick={props.onKeep}>
          {TICK_RAIL_TIP_WORDS.keep}
        </button>
      </div>
    </div>
  );
}
