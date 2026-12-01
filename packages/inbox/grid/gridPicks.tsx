/**
 * Picking Grid's lines (the owner's ask, 2026-12-01: "a multi-select thing ... make one of the actions nudge"), the
 * Inbox list's picks (rowPicks.ts) on Grid: ⌘ or Ctrl and a click picks a line, Shift and a click the lines between it
 * and the last one pressed, as drawn; a line's box (at its left, shown while it is pointed at or holds focus, and on
 * every line while picking) picks it too; on a touch screen a finger held on a line starts picking with it. While
 * picking, a click or tap on a line picks it or lets it go, and the page's header is the picks' bar: the box that
 * picks every drawn line ("Select all"), "N selected", Nudge, Hide and Done; a phone's bar is the box, the count and
 * Done, with Nudge and Hide in a sheet at the bottom edge (the list's). Escape (the list's own `inbox-list-pick`
 * scope, no new key) or Done ends it.
 *
 * Only drawn lines are picked: a line behind "N more", in a closed Earlier, filtered out or hidden leaves the picks
 * (and comes back unpicked). Hidden lines (the Hidden fold) have no box. Nudge takes the picked lines that offer their
 * own Nudge (a stale line whose agent is live, not nudged in this stretch: grid.ts `staleOf`), one per thread, through
 * bulkWrites.ts (six at a time, one toast, one Undo); Hide takes every picked line and ends picking.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { plural, formatCount } from '@plannotator/core/inbox-format';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { boxState, useRowPicks, type PickPress } from '../rowPicks';
import { PickBox } from '../components/PickBar';
import { Icon } from '../icons';
import { useToastAbove } from '../toastAbove';
import { inboxListPickShortcuts } from '../shortcuts/listPick.shortcuts';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';

/** How long a finger rests on a line before it starts picking (the list's long press, useContextMenuTrigger.ts). */
export const GRID_PICK_HOLD_MS = 450;
/** A finger that moves this far is a scroll, not a hold. */
const HOLD_SLOP = 10;

export interface GridPicks {
  on: boolean;
  picked: ReadonlySet<string>;
  /** A press on a line: a box, a click while picking, or ⌘ / Ctrl / Shift and a click. */
  press: (id: string, how: PickPress) => void;
  /** A finger held on a line: picking starts with it. */
  start: (id: string) => void;
  leave: () => void;
  all: () => void;
}

/** Grid's picks over the drawn lines (`drawn`, in the order drawn). */
export function useGridPicks(drawn: readonly string[]): GridPicks {
  const listed = useMemo(() => new Set(drawn), [drawn]);
  const picks = useRowPicks(useCallback((id: string) => listed.has(id), [listed]));
  const order = useRef(drawn);
  // A line no longer drawn is let go for good, so it comes back unpicked (an action never takes what was out of sight).
  const { drop } = picks;
  useEffect(() => {
    const gone = order.current.filter((id) => !listed.has(id));
    if (gone.length > 0) drop(gone);
    order.current = drawn;
  }, [drawn, listed, drop]);
  useShortcutScope({
    scope: inboxListPickShortcuts,
    target: 'document',
    handlers: {
      leavePicks: {
        when: (event) => {
          if (!picks.on || event.defaultPrevented || isComposingKey(event) || modalOpen()) return false;
          const from = keyTarget(event);
          return !(from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"]')));
        },
        handle: () => picks.leave(),
      },
    },
  });
  const { on, picked, press: pressPick, start, leave, all: pickAll } = picks;
  const press = useCallback((id: string, how: PickPress) => pressPick(id, how, order.current), [pressPick]);
  const all = useCallback(() => pickAll(order.current), [pickAll]);
  return useMemo(() => ({ on, picked, press, start, leave, all }), [on, picked, press, start, leave, all]);
}

/**
 * A finger held on a line (pointer events, touch only): `onHold` after GRID_PICK_HOLD_MS unless it moved or lifted.
 * `swallow()` says whether the click that ends a hold should be ignored (it would open the line otherwise).
 */
export function useGridHold(onHold: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const from = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    from.current = null;
  };
  return {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      stop();
      held.current = false;
      from.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => {
        timer.current = null;
        held.current = true;
        onHold();
      }, GRID_PICK_HOLD_MS);
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (from.current && Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > HOLD_SLOP) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    // The platform's own long-press menu (copy, share) does not open over a hold, as on the list's rows.
    onContextMenu: (event: React.MouseEvent) => {
      if (from.current || held.current) event.preventDefault();
    },
    swallow: () => {
      const was = held.current;
      held.current = false;
      return was;
    },
  };
}

export interface GridPickBarProps {
  picks: GridPicks;
  /** Every drawn line, for the Select all box. */
  drawn: readonly string[];
  /** The picked lines Nudge takes (one per thread); none: no Nudge. */
  nudges: number;
  onNudge: () => void;
  onHide: () => void;
  phone: boolean;
}

/** The header's place while picking: the box over every drawn line, the count, Nudge, Hide and Done. */
export function GridPickBar({ picks, drawn, nudges, onNudge, onHide, phone }: GridPickBarProps) {
  const n = picks.picked.size;
  return (
    <div className="ib-dh ib-grid-h ib-pickbar" role="toolbar" aria-label="Selected threads" data-pick-bar="" data-grid-pick-bar="">
      <PickBox state={boxState(drawn, picks.picked)} label="Select all" onPick={picks.all} />
      <span className="ib-pick-n" role="status" data-pick-count={n}>
        {n > 0 ? `${formatCount(n)} selected` : <span className="ib-pick-hint">{phone ? 'Tap threads to select them' : 'Click threads to select them'}</span>}
      </span>
      {n > 0 && !phone && (
        <>
          {nudges > 0 && (
            <button type="button" className="ib-pick-btn" data-bulk-action="nudge" onClick={onNudge}>
              <Icon name="bell" size={15} className="ib-pick-i" />
              <span className="ib-pick-l">{`Nudge ${plural(nudges, 'thread')}`}</span>
            </button>
          )}
          <button type="button" className="ib-pick-btn" data-bulk-action="hide" onClick={onHide}>
            <Icon name="eyeOff" size={15} className="ib-pick-i" />
            <span className="ib-pick-l">Hide</span>
          </button>
        </>
      )}
      <button type="button" className="ib-pick-btn ib-pick-end" onClick={picks.leave} data-pick-done="">
        Done
      </button>
    </div>
  );
}

/** A phone's actions, in the list's sheet at the bottom edge while something is picked. */
export function GridPickSheet({ picks, nudges, onNudge, onHide }: Omit<GridPickBarProps, 'drawn' | 'phone'>) {
  const sheet = useToastAbove();
  if (picks.picked.size === 0) return null;
  return (
    <div ref={sheet} className="ib-picksheet" role="toolbar" aria-label="Selected threads" data-pick-sheet="">
      <button type="button" className="ib-pick-tool" disabled={nudges === 0} aria-label={nudges > 0 ? `Nudge ${plural(nudges, 'thread')}` : 'Nudge'} onClick={onNudge} data-bulk-action="nudge">
        <Icon name="bell" size={20} />
        {nudges > 0 ? `Nudge ${formatCount(nudges)}` : 'Nudge'}
      </button>
      <button type="button" className="ib-pick-tool" onClick={onHide} data-bulk-action="hide">
        <Icon name="eyeOff" size={20} />
        Hide
      </button>
    </div>
  );
}
