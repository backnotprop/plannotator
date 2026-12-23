/**
 * The message rail pointer's card (rules in thread/tickRailTip.ts): the Sidebar and Search tips' card
 * (`.ib-tour-coach.ib-ctip`), fixed under the thread's ⋯ button, its arrow pointing up at it, kept inside the window.
 * One button, Got it. It never blocks: no scrim, and a click or tap anywhere (the ⋯ button too, which then opens its
 * menu as usual) closes it without being taken from what it hit. Escape closes it while nothing else is open. It never
 * takes focus: a pointer press keeps focus where it was (the reply box keeps it); a keyboard user who tabbed into it
 * is put back where they came from, else on the ⋯ button.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { PAGE_OVERLAYS } from '../idleClock';
import { TICK_RAIL_TIP_WORDS } from '../thread/tickRailTip';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

/** Between the button and the card, and kept clear of the window's edges. */
const GAP = 8;
const EDGE = 8;

export function TickRailTipCard(props: { leaving: boolean; bodyRef: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const { leaving, bodyRef } = props;
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [place, setPlace] = useState<{ top: number; left: number; arrow: number } | null>(null);
  /** Where focus was before a keyboard user tabbed into the card (it never takes focus itself). */
  const from = useRef<HTMLElement | null>(null);
  const more = () => bodyRef.current?.closest('.ib-pane')?.querySelector<HTMLElement>('[data-thread-more]') ?? null;
  const close = () => {
    const had = !!cardRef.current?.contains(document.activeElement);
    const back = from.current?.isConnected ? from.current : more();
    props.onClose();
    if (had) back?.focus({ preventScroll: true });
  };
  const latest = useRef(close);
  latest.current = close;

  // Under the ⋯ button, its right end near the button's (inside the window); again when the window or pane changes.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const pane = bodyRef.current?.closest('.ib-pane');
    if (!card) return;
    const measure = () => {
      const button = more()?.getBoundingClientRect();
      if (!button) return setPlace(null);
      const width = card.offsetWidth;
      const left = Math.max(EDGE, Math.min(button.right + GAP - width, window.innerWidth - EDGE - width));
      setPlace({ top: Math.round(button.bottom + GAP), left: Math.round(left), arrow: Math.round(button.left + button.width / 2 - left - 5) });
    };
    measure();
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (pane) resized?.observe(pane);
    window.addEventListener('resize', measure);
    return () => {
      resized?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [bodyRef]);

  useEffect(() => {
    if (leaving) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeCompositionKey(event) || document.querySelector(PAGE_OVERLAYS)) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    // Anywhere, and never taken from what it hit (Got it's own press only keeps focus where it is).
    const onPress = () => latest.current();
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPress, true);
    };
  }, [leaving]);

  const card = (
    <div
      ref={cardRef}
      className="ib-tour-coach ib-ctip ib-rtip"
      role="group"
      aria-labelledby={titleId}
      aria-hidden={leaving || undefined}
      data-thread-ticks-tip=""
      data-side="below"
      data-leaving={leaving ? '' : undefined}
      style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}
      onFocus={(event) => {
        const prev = event.relatedTarget;
        if (prev instanceof HTMLElement && !cardRef.current?.contains(prev)) from.current = prev;
      }}
    >
      <span className="ib-ctip-arrow" data-side="up" style={place ? { left: place.arrow } : undefined} aria-hidden="true" />
      <h2 id={titleId}>{TICK_RAIL_TIP_WORDS.title}</h2>
      <p>{TICK_RAIL_TIP_WORDS.line}</p>
      <div className="ib-tc-acts">
        <span className="ib-sp" />
        <button
          type="button"
          className="ib-tc-next"
          data-thread-ticks-tip-ok=""
          tabIndex={leaving ? -1 : undefined}
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={close}
        >
          {TICK_RAIL_TIP_WORDS.ok}
        </button>
      </div>
    </div>
  );
  // Inside the window's root (its theme and type), above the thread's bar.
  return createPortal(card, bodyRef.current?.closest('.pn-inbox') ?? document.body);
}
