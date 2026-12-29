/**
 * The Refresh tip's card (rules in app/refreshTip.ts): the Sidebar tip's card (`.ib-tour-coach.ib-ctip.ib-st`) as one
 * row sized to its words (refreshTipCard.css): the line, its keycaps, a quiet Got it. Beside the docked sidebar, level
 * with the Inbox row and its arrow on the row's middle; else under the list's title, its arrow up at the middle of
 * "Inbox". It never takes focus and never blocks: any press closes it (as seen) without being taken from what it hit.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PAGE_OVERLAYS } from '../idleClock';
import { sidebarTipPlace } from '../sidebarTip';
import { REFRESH_TIP_TIMES, REFRESH_TIP_WORDS, refreshTipAnchor, useRefreshClosesTip, useRefreshTip, type RefreshTipInput } from '../app/refreshTip';
import { withShortcut } from '../shortcuts/hint';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import './refreshTipCard.css';

const GAP = 8;
const EDGE = 8;
/** A phone's card keeps this from the window's sides. */
const PHONE_EDGE = 12;
/** The arrow's middle keeps this from the card's ends (its 12 px corner). */
const ARROW_INSET = 16;

type Place = { side: 'right' | 'below'; top: number; left: number; arrow: number };

export function RefreshTip(props: RefreshTipInput & { onSay: (text: string) => void }) {
  const tip = useRefreshTip(props);
  if (tip.stage !== 'open') return null;
  return <RefreshTipCard sidebar={props.sidebar} phone={props.phone} gone={!props.clear || !props.inboxList} onSay={props.onSay} onLeave={tip.close} />;
}

function RefreshTipCard(props: { sidebar: boolean; phone: boolean; gone: boolean; onSay: (text: string) => void; onLeave: (seen: boolean) => void }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [leaving, setLeaving] = useState(false);
  const closedByPerson = useRef(false);
  const textId = useId();
  const latest = useRef(props);
  latest.current = props;
  const [name, setName] = useState(() => refreshTipAnchor(props.sidebar)?.name ?? 'Inbox');
  const words = (props.phone ? REFRESH_TIP_WORDS.tap : REFRESH_TIP_WORDS.click)(name);
  const [before, after] = words.split(name);
  const line = (
    <span>
      {before}
      <b>{name}</b>
      {after}
    </span>
  );

  const leave = () => {
    closedByPerson.current = true;
    setLeaving(true);
  };
  useRefreshClosesTip(!leaving, leave);
  useEffect(() => {
    if (props.gone) setLeaving(true);
  }, [props.gone]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => latest.current.onLeave(closedByPerson.current), REFRESH_TIP_TIMES.leaveMs);
    return () => clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    latest.current.onSay(words);
  }, []);

  useLayoutEffect(() => {
    const measure = () => {
      const card = cardRef.current;
      const anchor = refreshTipAnchor(latest.current.sidebar);
      if (!card || !anchor) return setLeaving(true);
      const box = anchor.el.getBoundingClientRect();
      let next: Place | null = null;
      let at = anchor;
      if (anchor.side === 'right') {
        const sidebar = anchor.el.closest('aside.ib-side')?.getBoundingClientRect();
        const beside = sidebar && sidebarTipPlace({ viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, sidebar, row: box, cardHeight: card.offsetHeight });
        if (beside) {
          const aim = box.top + box.height / 2;
          const height = card.offsetHeight;
          const top = Math.round(Math.max(EDGE, Math.min(aim - height / 2, window.innerHeight - height - EDGE)));
          next = { side: 'right', top, left: beside.left, arrow: Math.round(Math.max(ARROW_INSET, Math.min(aim - top, height - ARROW_INSET))) };
        }
      }
      if (!next) {
        const below = anchor.side === 'below' ? anchor : refreshTipAnchor(false);
        if (!below) return setLeaving(true);
        at = below;
        const title = below.el;
        const name = (title.querySelector('.ib-lhead-tt') ?? title).getBoundingClientRect();
        const width = card.offsetWidth;
        const edge = latest.current.phone ? PHONE_EDGE : EDGE;
        const left = Math.round(Math.max(edge, Math.min(name.left - 14, window.innerWidth - edge - width)));
        const aim = Math.max(ARROW_INSET, Math.min(name.left + name.width / 2 - left, width - ARROW_INSET));
        next = { side: 'below', top: Math.round(title.getBoundingClientRect().bottom + GAP), left, arrow: Math.round(aim - 5) };
      }
      setName(at.name);
      setPlace((current) => (current && current.side === next.side && current.top === next.top && current.left === next.left && current.arrow === next.arrow ? current : next));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    const aside = document.querySelector('aside.ib-side');
    if (observer && aside) observer.observe(aside);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (leaving) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeCompositionKey(event) || document.querySelector(PAGE_OVERLAYS)) return;
      event.preventDefault();
      event.stopPropagation();
      leave();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', leave, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', leave, true);
    };
  }, [leaving]);

  const card = (
    <div
      ref={cardRef}
      className="ib-tour-coach ib-ctip ib-st ib-rt"
      role="group"
      aria-labelledby={textId}
      aria-hidden={leaving || undefined}
      data-refresh-tip=""
      data-side={place?.side ?? 'below'}
      data-phone={props.phone ? '' : undefined}
      data-leaving={leaving ? '' : undefined}
      style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}
    >
      {place?.side === 'right' ? (
        <span className="ib-ctip-arrow" data-side="left" style={{ top: place.arrow - 5 }} aria-hidden="true" />
      ) : (
        <span className="ib-ctip-arrow" data-side="up" style={place ? { left: place.arrow } : undefined} aria-hidden="true" />
      )}
      <p id={textId}>{props.phone ? line : withShortcut(line, { scope: inboxAppShortcuts, action: 'refresh' })}</p>
      <button
        type="button"
        className="ib-rt-ok"
        data-refresh-tip-ok=""
        tabIndex={leaving ? -1 : undefined}
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={leave}
      >
        {REFRESH_TIP_WORDS.ok}
      </button>
    </div>
  );
  return createPortal(card, cardRef.current?.closest('.pn-inbox') ?? document.querySelector('.pn-inbox') ?? document.body);
}

export { noteRefreshByPerson, refreshTipDue } from '../app/refreshTip';
