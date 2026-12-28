/**
 * The Board's select mode, built as the Pull requests board's (approval "inbox-pr-board-bulk", the owner's pick B: a
 * mode of its own, never always on): no box shows until **Select** (at the end of the header's row) is pressed; it
 * turns into **Cancel** (`BOARD_SELECT_EXIT`), which leaves the mode. In it every lane card (and every List row, and a
 * phone's cards) is a checkbox (cardPick.tsx): a click picks it, across lanes, a shift-click picks the range on screen,
 * and each lane's (or List group's) heading has a box that picks the whole lane. While something is picked the
 * header's row keeps its filter, and "N selected" · **Move to** take the place of List | Board, the "?", the links and
 * New card; on a phone they are a sheet at the bottom, as the Pull requests board's. Move to lists the five columns; a
 * pick moves every picked card together (`POST /api/inbox/cards/move`, every one or none; an older linked computer
 * gets each card's own move): a refusal is one line above the lanes and the picks stay. After a move the mode ends,
 * focus goes to Select, and the window's toast offers Undo, as a card menu's move does. Leaving the lanes (All done,
 * Cancelled, a phone's width) ends the mode, so no pick waits unseen.
 */
import { Menu } from '@base-ui/react/menu';
import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { InboxBoardColumn, InboxCardWire } from '@plannotator/core/inbox-types';
import { columnChoiceGroups } from './model';
import { isFirstOfState, type BoardColumnsLayout } from './boardColumnsModel';
import { InboxHeldError } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { useToastAbove } from '../toastAbove';
import { farMachine } from './farCards';
import { Icon } from '../icons';
import { StatusMark } from './StatusMark';
import type { CardPicks } from './cardPick';
import {
  bulkAlreadyToast,
  bulkCardsWord,
  bulkMoveFailed,
  bulkMovePartial,
  bulkMoveRefusal,
  bulkMoveSaid,
  bulkMoveToast,
  bulkMoved,
  bulkMovedNow,
  bulkUndoPlan,
  cardsStayed,
  pickCards,
  sendCardMoves,
  takesCardMoves,
} from './bulkMove';
import type { MachinesModel } from '../machines';

/**
 * The word on the button that leaves select mode (the owner's pick, 2026-12-10: "Cancel" on the Board, desktop and
 * phone; the Pull requests board keeps "Done"). One place.
 */
export const BOARD_SELECT_EXIT = 'Cancel';

export interface BoardSelectInput {
  /** Select is offered: the lanes (or List, or a phone's Board), read. */
  offered: boolean;
  /** Where the picks are (the page and the width): when it changes the mode ends, and its picks with it. */
  scene: string;
  phone: boolean;
  /** The cards on the lanes now (a pick that leaves them drops out). */
  cards: readonly InboxCardWire[];
  /** The cards as the window has them when Undo runs. */
  cardsNow: () => readonly InboxCardWire[];
  page: RefObject<HTMLElement | null>;
  machineNames: ReadonlyMap<string, string>;
  /** The linked machines: only one whose list carries `cards-move` is sent the bulk route (takesCardMoves). */
  machines?: MachinesModel;
  /** The Board's failure line: on a phone it shows in the sheet, above Move to, where the person is looking. */
  failed: string | null;
  setFailed: (line: string | null) => void;
  setSaid: (line: string) => void;
  /** The cards a move answered, all at once: the window's Board takes them in one update and reads once. */
  onChanged: (cards: readonly InboxCardWire[]) => void;
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null) => void;
  /** The person's columns: Move to lists them, in their order. */
  layout: BoardColumnsLayout;
  /** Put this Inbox's cards (in the state the column counts as) in one of the person's columns: the column they are in now, null when that failed. */
  onPlace: (ids: readonly string[], lane: string) => Promise<InboxBoardColumn | null>;
  /** A card given and not picked up is taken back before it leaves In progress; why, when its agent keeps it. */
  takeBackFirst: (card: InboxCardWire) => Promise<string | null>;
}

export interface BoardSelect {
  /** Select mode is on (and offered). */
  on: boolean;
  picks: CardPicks | null;
  /** Select, or Cancel while the mode is on. Null where Select is not offered. */
  button: ReactNode;
  /** "N selected" · Move to, while something is picked on a desktop; null otherwise (the header's own controls show). */
  actions: ReactNode;
  /** A phone's sheet at the bottom with the same, while something is picked; null otherwise. */
  sheet: ReactNode;
}

export function useBoardSelect(input: BoardSelectInput): BoardSelect {
  const { offered, cards, page, phone } = input;
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const anchor = useRef<string | null>(null);
  const toastAbove = useToastAbove();
  const on = selecting && offered;
  // A pick no longer on the lanes (an agent moved it to Cancelled, a filter hides it) drops out.
  const drawn = cards.map((card) => card.id).join('\n');
  useEffect(() => {
    const ids = new Set(drawn.split('\n'));
    setPicked((was) => ([...was].every((id) => ids.has(id)) ? was : new Set([...was].filter((id) => ids.has(id)))));
  }, [drawn]);
  const leave = () => {
    setSelecting(false);
    setPicked(new Set());
    anchor.current = null;
  };
  // Leaving the lanes (All done, Cancelled, a phone's width and back) ends the mode: no pick survives unseen.
  const scene = `${offered}|${input.scene}`;
  const lastScene = useRef(scene);
  useEffect(() => {
    if (lastScene.current === scene) return;
    lastScene.current = scene;
    leave();
  }, [scene]);
  // The cards in the order on screen (lanes left to right, top to bottom; the List's open groups), for a range.
  const order = () =>
    [...(page.current?.querySelectorAll<HTMLElement>('.ib-bcard[data-card-id]') ?? [])].filter((el) => el.getClientRects().length > 0).map((el) => el.dataset.cardId!);
  const picks: CardPicks | null = on
    ? {
        has: (id) => picked.has(id),
        pick: (id, range) => {
          if (busy) return;
          const from = anchor.current;
          anchor.current = id;
          setPicked((was) => pickCards(was, order(), from, id, range));
        },
        all: (ids) => {
          if (busy) return;
          setPicked((was) => {
            const every = ids.every((id) => was.has(id));
            const next = new Set(was);
            for (const id of ids) {
              if (every) next.delete(id);
              else next.add(id);
            }
            return next;
          });
        },
        drop: (ids) => setPicked((was) => (ids.some((id) => was.has(id)) ? new Set([...was].filter((id) => !ids.includes(id))) : was)),
      }
    : null;
  const chosen = cards.filter((card) => picked.has(card.id));
  // A frame requested from the network callback can beat the commit and try
  // to focus the disabled Done button. Wait until Select is back in the header.
  const returnToSelect = useRef(false);
  useEffect(() => {
    if (selecting || !returnToSelect.current) return;
    returnToSelect.current = false;
    const frame = requestAnimationFrame(() => page.current?.querySelector<HTMLElement>('[data-board-select="select"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [selecting, page]);
  /** The toast says it where there is one (its live region, with Undo); the Board's own live region only otherwise. */
  const tell = (toast: Omit<InboxToastModel, 'id'>, said: string) => (input.onToast ? input.onToast(toast) : input.setSaid(said));

  const moveTo = async (lane: InboxBoardColumn) => {
    const column = lane.counts_as;
    const name = lane.name;
    input.setFailed(null);
    const refused = bulkMoveRefusal(chosen, input.machineNames);
    if (refused) return input.setFailed(refused);
    const finish = () => {
      returnToSelect.current = true;
      leave();
    };
    // One computer holds them all (bulkMoveRefusal): this one, or a linked one through its forward.
    const machine = chosen.length > 0 ? farMachine(chosen[0]!) : null;
    // This Inbox's cards also take the column: those already in its state but shown in another column move there.
    const shifted = machine === null ? chosen.filter((card) => card.column === column && input.layout.laneOf(card)?.id !== lane.id) : [];
    // A card already in that state is not sent (it would not move): every one already there, nothing is.
    let asked = chosen.filter((card) => card.column !== column);
    // The column deleted in another window: the cards went to the first of its state, and the Board's line says so (as
    // one card's), the toast naming that column.
    const placedSaid = (placed: InboxBoardColumn, count: number) => {
      if (placed.id === lane.id) return bulkMoveSaid(count, column, placed.name);
      const line = `${name} is gone, so ${bulkCardsWord(count)} moved to ${placed.name}.`;
      input.setSaid(line);
      return line;
    };
    // Where each card shows now: Undo puts it back in that column, not only in its state.
    const from = new Map(chosen.map((card) => [card.id, input.layout.laneOf(card)?.id ?? null]));
    if (asked.length === 0) {
      const placed = shifted.length > 0 ? await input.onPlace(shifted.map((card) => card.id), lane.id) : null;
      finish();
      if (placed) return tell({ icon: 'check', ...bulkMoveToast(shifted.length, column, placed.name) }, placedSaid(placed, shifted.length));
      if (shifted.length > 0) return input.setFailed(`${bulkCardsWord(shifted.length)} did not move to ${name}. Try again.`);
      return tell({ icon: 'check', ...bulkAlreadyToast(chosen.length, column, name) }, bulkMoveSaid(0, column, name));
    }
    setBusy(true);
    try {
      // Each card on its own: one its agent keeps stays with it, the others go.
      const kept = column === 'in_progress' ? [] : await Promise.all(asked.map(input.takeBackFirst));
      const stayed = asked.flatMap((card, i) => (kept[i] ? [{ card, why: kept[i]! }] : []));
      asked = asked.filter((_, i) => !kept[i]);
      if (asked.length === 0) return input.setFailed(cardsStayed(stayed));
      const { cards: after, error, held } = await sendCardMoves(
        asked.map((card) => ({ card: card.id, column })),
        machine,
        takesCardMoves(machine, input.machines),
      );
      if (after.length > 0) input.onChanged(after);
      const moved = bulkMoved(asked, after);
      // Into the column picked (the first of its state needs nothing: every move lands there). Placed elsewhere (the
      // column went in another window) or not at all, the toast names where the moved cards are: the first column of
      // the state; those that only changed column stayed, and the Board's line says so.
      const first = input.layout.columns.find((c) => c.counts_as === column);
      const placing = machine === null && (shifted.length > 0 || (moved.length > 0 && first?.id !== lane.id));
      // A linked computer's cards take the state only: they show in its first column.
      const placed = placing ? await input.onPlace([...moved.map((m) => m.now.id), ...shifted.map((card) => card.id)], lane.id) : machine === null ? lane : (first ?? lane);
      const landed = placed ?? first ?? lane;
      const count = placed ? moved.length + shifted.length : moved.length;
      const toast = { icon: 'check' as const, ...bulkMoveToast(count, column, landed.name), ...(moved.length > 0 ? { about: `cards ${moved.map((m) => m.now.id).sort().join(' ')}`, onUndo: () => undo(moved, machine, from) } : {}) };
      if (!placed) input.setFailed(`${bulkCardsWord(moved.length + shifted.length)} did not go to ${name}${moved.length > 0 ? `: ${bulkCardsWord(moved.length)} moved to ${landed.name}` : ''}.`);
      // Moves held for an asleep computer land when it is back: neither moved nor failed, the clock toast says they wait.
      const waits = held ? { ...errorToast(held.cause, ''), ...(moved.length > 0 ? { detail: bulkMovedNow(moved.length, column) } : {}) } : null;
      if (error === null && stayed.length === 0) {
        finish();
        if (waits) return tell(waits, waits.lead);
        return count > 0 ? tell(toast, placing && placed ? placedSaid(placed, count) : bulkMoveSaid(count, column, landed.name)) : undefined;
      }
      // Not every one went: those that did (or wait) leave the picks (with the toast's Undo), the rest stay picked, one line says which.
      const went = new Set([...moved.map((m) => m.was.id), ...(held?.cards ?? [])]);
      setPicked((was) => new Set([...was].filter((id) => !went.has(id))));
      const left = asked.filter((card) => !went.has(card.id));
      const failed = error === null ? '' : moved.length === 0 ? bulkMoveFailed(held ? left : asked, error) : bulkMovePartial(moved.length, left, column, error, name);
      input.setFailed([failed, stayed.length > 0 ? cardsStayed(stayed) : ''].filter(Boolean).join(' '));
      if (waits) input.onToast?.(waits);
      else if (moved.length > 0) input.onToast?.(toast);
    } catch (cause) {
      // Held for an asleep linked computer: not a failure; the window's clock toast says it waits, as for one card.
      if (cause instanceof InboxHeldError) {
        finish();
        input.onToast?.(errorToast(cause, ''));
      } else input.setFailed(bulkMoveFailed(chosen, cause));
    } finally {
      setBusy(false);
    }
  };
  /** The toast's Undo (or `Z`): each card back to its own column, together, unless one moved on since. */
  const undo = async (moved: ReturnType<typeof bulkMoved>, machine: string | null, from: ReadonlyMap<string, string | null>) => {
    const plan = bulkUndoPlan(moved, input.cardsNow());
    if ('since' in plan) return input.onToast?.({ icon: 'warn', lead: 'It has moved since', name: plan.since.title });
    try {
      const { cards: back, error, held } = await sendCardMoves(plan.moves, machine, takesCardMoves(machine, input.machines));
      if (back.length > 0) input.onChanged(back);
      // Each card back in its own column: those that were in a second column of their state, one write per column.
      if (machine === null) {
        const lanes = new Map<string, string[]>();
        for (const card of back) {
          const lane = from.get(card.id);
          if (lane && !isFirstOfState(input.layout.columns, lane)) lanes.set(lane, [...(lanes.get(lane) ?? []), card.id]);
        }
        for (const [lane, ids] of lanes) await input.onPlace(ids, lane);
      }
      if (held) input.onToast?.(errorToast(held.cause, ''));
      if (error === null) return held ? undefined : input.setSaid(`Moved ${back.length === 1 ? '1 card' : `${back.length} cards`} back.`);
      // The toast's Undo was spent and nothing is picked: the line says what is true, with nothing to try again.
      const went = new Set([...back.map((card) => card.id), ...(held?.cards ?? [])]);
      const left = moved.map((m) => m.now).filter((card) => !went.has(card.id));
      input.setFailed(back.length === 0 ? bulkMoveFailed(left, error, true) : bulkMovePartial(back.length, left, null, error));
    } catch (cause) {
      // Held for an asleep linked computer, as the move itself: the clock toast, and no line (nothing failed).
      if (cause instanceof InboxHeldError) input.onToast?.(errorToast(cause, ''));
      else input.setFailed(bulkMoveFailed(moved.map((m) => m.now), cause, true));
    }
  };

  const button =
    offered && (selecting || cards.length > 0) ? (
      <button
        type="button"
        className="ib-prs-btn ib-bselect"
        onClick={() => {
          if (!selecting) return setSelecting(true);
          leave();
          input.setFailed(null);
        }}
        disabled={selecting && busy}
        data-board-select={selecting ? 'done' : 'select'}
      >
        {selecting ? BOARD_SELECT_EXIT : 'Select'}
      </button>
    ) : null;
  const showing = on && chosen.length > 0;
  const count = (
    <span className="ib-prs-picked" data-board-picked="">
      {chosen.length} selected
    </span>
  );
  const menu = <MoveToMenu columns={input.layout.columns} disabled={busy} phone={phone} onPick={(lane) => void moveTo(lane)} />;
  const actions =
    showing && !phone ? (
      <div className="ib-prs-acts ib-bsel-acts" data-board-actions="">
        {count}
        {menu}
      </div>
    ) : null;
  // A phone: the PR board's sheet at the bottom (its styles), Move to in its row and the count under it; Cancel stays in the header.
  const sheet =
    showing && phone ? (
      <div ref={toastAbove} className="ib-prs-picksheet ib-bsel-sheet" role="group" aria-label="Selected cards" data-board-actions="" data-board-sheet="">
        {input.failed && (
          <div className="ib-error ib-bfail" role="alert">
            {input.failed}
          </div>
        )}
        <div className="ib-prs-pickrow">{menu}</div>
        <div className="ib-prs-pickhead">{count}</div>
      </div>
    ) : null;
  return { on, picks, button, actions, sheet };
}

/**
 * Move to: the person's columns in their order, a line where Done's start (the opened card's Move menu, without a
 * checked column: the picks have many). A phone's is a sheet.
 */
function MoveToMenu({ columns, disabled, phone, onPick }: { columns: readonly InboxBoardColumn[]; disabled: boolean; phone: boolean; onPick: (lane: InboxBoardColumn) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const item = (lane: InboxBoardColumn) => (
    <Menu.Item key={lane.id} className="ib-pmi" label={lane.name} onClick={() => onPick(lane)} data-board-move-to={lane.id}>
      <StatusMark column={lane.counts_as} tone={lane.color} size={15} />
      {lane.name}
    </Menu.Item>
  );
  const groups = columnChoiceGroups(columns.map((lane) => ({ column: lane.counts_as, lane })));
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger ref={trigger} className="ib-prs-btn" disabled={disabled} data-board-move="">
        Move to
        <Icon name="chevD" size={14} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side={phone ? 'top' : 'bottom'} align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label="Move the selected cards" data-board-move-menu="">
            {groups.map((group, at) => (
              <Fragment key={at}>
                {at > 0 && <Menu.Separator className="ib-pm-sep" />}
                {group.map((choice) => item(choice.lane))}
              </Fragment>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
