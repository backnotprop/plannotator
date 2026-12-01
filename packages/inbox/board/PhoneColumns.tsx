import { useEffect, useRef, useState, type RefObject } from 'react';
import type { InboxCardColumn, InboxCardWire } from '@plannotator/core/inbox-types';
import { BottomSheet } from '../components/BottomSheet';
import { Icon } from '../icons';
import { LaneDot } from './LaneDot';
import type { BoardLane } from './model';

/** One tab of the phone Board's strip: a column, or the fold of Cancelled cards after the last one. */
export interface PhoneTab {
  id: string;
  label: string;
  count: number;
  column: InboxCardColumn;
  color: string | null;
}

/**
 * The phone Board's strip: one chip per column (its dot, name and count) over the swipeable columns. It follows the
 * column on screen, and a tap goes to its column. The chip of the column on screen is `aria-current`.
 */
export function PhoneTabs({ tabs, active, onGo, onList }: { tabs: readonly PhoneTab[]; active: string | null; onGo: (id: string) => void; onList: () => void }) {
  const strip = useRef<HTMLElement>(null);
  // The strip keeps the current chip in view (its own scroll, never the page's).
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>('[aria-current="true"]');
    const box = strip.current;
    if (!el || !box) return;
    const left = el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
    box.scrollTo({ left, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [active]);
  return (
    <div className="ib-btabbar">
      <nav ref={strip} className="ib-btabs" aria-label="Columns" data-board-tabs="">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" className="ib-btab" aria-current={active === tab.id ? 'true' : undefined} onClick={() => onGo(tab.id)} data-board-tab={tab.id}>
            <LaneDot column={tab.column} color={tab.color} />
            <span className="ib-btab-l" dir="auto">
              {tab.label}
            </span>
            <span className="ib-btab-n">{tab.count}</span>
          </button>
        ))}
      </nav>
      <button type="button" className="ib-btab ib-btab-list" onClick={onList} data-board-as-list="">
        List
      </button>
    </div>
  );
}

/** The list's one line back to the columns. */
export function PhoneAsBoard({ onBoard }: { onBoard: () => void }) {
  return (
    <div className="ib-bviewbar">
      <button type="button" className="ib-lnk" onClick={onBoard} data-board-as-board="">
        Show as columns
      </button>
    </div>
  );
}

/** The phone's choice between the swipeable columns and the stacked list, kept on this device. Columns unless chosen otherwise. */
const PHONE_VIEW_KEY = 'plannotator-inbox:board-phone-view';
export function readPhoneView(): 'columns' | 'list' {
  try {
    return localStorage.getItem(PHONE_VIEW_KEY) === 'list' ? 'list' : 'columns';
  } catch {
    return 'columns';
  }
}
export function writePhoneView(view: 'columns' | 'list') {
  try {
    localStorage.setItem(PHONE_VIEW_KEY, view);
  } catch {
    /* A browser that keeps nothing keeps the choice for this visit only. */
  }
}

/**
 * Which column the swipe has brought on screen. Columns snap one at a time, so the one whose left edge is nearest the
 * scroller's centre line is the one in front; read on scroll (one frame at a time).
 */
export function useActiveColumn(scroller: RefObject<HTMLElement | null>, ids: readonly string[], on: boolean): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  useEffect(() => {
    const el = scroller.current;
    if (!on || !el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const middle = el.scrollLeft + el.clientWidth / 2;
      let best: string | null = null;
      let distance = Infinity;
      for (const lane of el.querySelectorAll<HTMLElement>('[data-lane]')) {
        const d = Math.abs(lane.offsetLeft + lane.offsetWidth / 2 - middle);
        if (d < distance) {
          distance = d;
          best = lane.getAttribute('data-lane');
        }
      }
      if (best) setActive(best);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scroller, on, ids.join('|')]);
  const go = (id: string) => {
    const el = scroller.current;
    const lane = el?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(id)}"]`);
    if (!el || !lane) return;
    const left = lane.offsetLeft + lane.offsetWidth / 2 - el.clientWidth / 2;
    el.scrollTo({ left, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setActive(id);
  };
  return [active, go];
}

/** How long a finger holds a card before its Move sheet opens, and how far it may wander (a scroll is not a hold). */
const HOLD_MS = 450;
const HOLD_SLOP = 8;

/**
 * A touch held on a card (not a scroll, not a tap): hands the card's id to `onHold`, once, and swallows the tap that
 * follows so the card does not also open. The phone's way to move a card, as there is no drag (and no right-click menu).
 */
export function useCardHold(root: RefObject<HTMLElement | null>, on: boolean, onHold: (cardId: string) => void) {
  const hold = useRef(onHold);
  hold.current = onHold;
  useEffect(() => {
    const el = root.current;
    if (!on || !el) return;
    let timer = 0;
    let start: { x: number; y: number } | null = null;
    let fired = false;
    const cancel = () => {
      clearTimeout(timer);
      start = null;
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || !(event.target instanceof Element)) return;
      const card = event.target.closest<HTMLElement>('.ib-bcard[data-card-id]');
      if (!card) return;
      fired = false;
      start = { x: event.clientX, y: event.clientY };
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        fired = true;
        start = null;
        navigator.vibrate?.(8);
        hold.current(card.getAttribute('data-card-id')!);
      }, HOLD_MS);
    };
    const move = (event: PointerEvent) => {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_SLOP) cancel();
    };
    const click = (event: MouseEvent) => {
      if (!fired) return;
      fired = false;
      event.preventDefault();
      event.stopPropagation();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('scroll', cancel, { capture: true, passive: true });
    el.addEventListener('click', click, true);
    return () => {
      cancel();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', cancel);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('scroll', cancel, { capture: true });
      el.removeEventListener('click', click, true);
    };
  }, [root, on]);
}

/**
 * "Move to": the columns as one list in a bottom sheet (the card's own column checked), what a held card opens. It does
 * what the lanes' drag does, through the same move.
 */
export function MoveCardSheet({ card, lanes, current, host, onPick, onClose }: { card: InboxCardWire | null; lanes: readonly BoardLane[]; current: string | null; host: HTMLElement | null; onPick: (lane: BoardLane) => void; onClose: () => void }) {
  // The sheet plays its way out after `card` goes: it keeps the last card's title for that.
  const last = useRef<InboxCardWire | null>(null);
  if (card) last.current = card;
  const shown = card ?? last.current;
  return (
    <BottomSheet open={card !== null} onClose={onClose} title="Move to" host={host} attrs={{ 'data-board-move-sheet': '' }}>
      <div className="ib-sheet-list">
        {shown && (
          <p className="ib-bmove-card" dir="auto">
            {shown.title}
          </p>
        )}
        {lanes.map((lane) => (
          <button key={lane.id} type="button" className="ib-sheet-row" onClick={() => onPick(lane)} data-board-move-to={lane.id} aria-pressed={current === lane.id}>
            <span className="ib-sheet-lead">
              <LaneDot column={lane.column} color={lane.color} />
            </span>
            <span className="ib-sheet-words">
              <span className="ib-sheet-t" dir="auto">
                {lane.label}
              </span>
            </span>
            {current === lane.id && <Icon name="check" size={18} />}
          </button>
        ))}
      </div>
    </BottomSheet>
  );
}
