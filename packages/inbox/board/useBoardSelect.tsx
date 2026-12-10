/**
 * The Board's select mode, built as the Pull requests board's (approval "inbox-pr-board-bulk", the owner's pick B: a
 * mode of its own, never always on): no box shows until **Select** (at the end of the header's row) is pressed; it
 * turns into **Done** (`BOARD_SELECT_EXIT`), which leaves the mode. In it every lane card (and every List row, and a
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
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn, type InboxCardWire } from '@plannotator/core/inbox-types';
import { InboxHeldError } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { useToastAbove } from '../toastAbove';
import { farMachine } from './farCards';
import { Icon } from '../icons';
import { StatusMark } from './StatusMark';
import type { CardPicks } from './cardPick';
import {
  MOVE_TO_COLUMNS,
  bulkAlreadyToast,
  bulkMoveFailed,
  bulkMovePartial,
  bulkMoveRefusal,
  bulkMoveSaid,
  bulkMoveToast,
  bulkMoved,
  bulkUndoPlan,
  pickCards,
  sendCardMoves,
} from './bulkMove';

/** The word on the button that leaves select mode (the owner may rename it: one place). */
export const BOARD_SELECT_EXIT = 'Done';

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
  setFailed: (line: string | null) => void;
  setSaid: (line: string) => void;
  /** The cards a move answered, all at once: the window's Board takes them in one update and reads once. */
  onChanged: (cards: readonly InboxCardWire[]) => void;
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null) => void;
}

export interface BoardSelect {
  /** Select mode is on (and offered). */
  on: boolean;
  picks: CardPicks | null;
  /** Select, or Done while the mode is on. Null where Select is not offered. */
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
  const focusSelect = () => requestAnimationFrame(() => page.current?.querySelector<HTMLElement>('[data-board-select]')?.focus());
  /** The toast says it where there is one (its live region, with Undo); the Board's own live region only otherwise. */
  const tell = (toast: Omit<InboxToastModel, 'id'>, said: string) => (input.onToast ? input.onToast(toast) : input.setSaid(said));

  const moveTo = async (column: InboxCardColumn) => {
    input.setFailed(null);
    const refused = bulkMoveRefusal(chosen, input.machineNames);
    if (refused) return input.setFailed(refused);
    const finish = () => {
      leave();
      focusSelect();
    };
    // A card already in that column is not sent (it would not move): every one already there, nothing is.
    const asked = chosen.filter((card) => card.column !== column);
    if (asked.length === 0) {
      finish();
      return tell({ icon: 'check', ...bulkAlreadyToast(chosen.length, column) }, bulkMoveSaid(0, column));
    }
    setBusy(true);
    // One computer holds them all (bulkMoveRefusal): this one, or a linked one through its forward.
    const machine = farMachine(asked[0]!);
    try {
      const { cards: after, error } = await sendCardMoves(
        asked.map((card) => ({ card: card.id, column })),
        machine,
      );
      if (after.length > 0) input.onChanged(after);
      const moved = bulkMoved(asked, after);
      const toast = { icon: 'check' as const, ...bulkMoveToast(moved.length, column), ...(moved.length > 0 ? { onUndo: () => void undo(moved, machine) } : {}) };
      if (error === null) {
        finish();
        return tell(toast, bulkMoveSaid(moved.length, column));
      }
      // Not every one went: those that did leave the picks (with the toast's Undo), the rest stay picked, one line says which.
      const went = new Set(moved.map((m) => m.was.id));
      setPicked((was) => new Set([...was].filter((id) => !went.has(id))));
      const left = asked.filter((card) => !went.has(card.id));
      input.setFailed(moved.length === 0 ? bulkMoveFailed(chosen, error) : bulkMovePartial(moved.length, left, column));
      if (moved.length > 0) input.onToast?.(toast);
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
  const undo = async (moved: ReturnType<typeof bulkMoved>, machine: string | null) => {
    const plan = bulkUndoPlan(moved, input.cardsNow());
    if ('since' in plan) return input.onToast?.({ icon: 'warn', lead: 'It has moved since', detail: `“${plan.since.title}”` });
    input.onToast?.(null);
    try {
      const { cards: back, error } = await sendCardMoves(plan.moves, machine);
      if (back.length > 0) input.onChanged(back);
      if (error === null) return input.setSaid(`Moved ${back.length === 1 ? '1 card' : `${back.length} cards`} back.`);
      const went = new Set(back.map((card) => card.id));
      const left = moved.map((m) => m.now).filter((card) => !went.has(card.id));
      input.setFailed(back.length === 0 ? bulkMoveFailed(left, error) : bulkMovePartial(back.length, left, null));
    } catch (cause) {
      // Held for an asleep linked computer, as the move itself: the clock toast, and no line (nothing failed).
      if (cause instanceof InboxHeldError) input.onToast?.(errorToast(cause, ''));
      else input.setFailed(bulkMoveFailed(moved.map((m) => m.now), cause));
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
  const menu = <MoveToMenu disabled={busy} phone={phone} onPick={(column) => void moveTo(column)} />;
  const actions =
    showing && !phone ? (
      <div className="ib-prs-acts ib-bsel-acts" data-board-actions="">
        {count}
        {menu}
      </div>
    ) : null;
  // A phone: the PR board's sheet at the bottom (its styles), Move to in its row and the count under it; Done stays in the header.
  const sheet =
    showing && phone ? (
      <div ref={toastAbove} className="ib-prs-picksheet ib-bsel-sheet" role="toolbar" aria-label="Selected cards" data-board-actions="" data-board-sheet="">
        <div className="ib-prs-pickrow">{menu}</div>
        <div className="ib-prs-pickhead">{count}</div>
      </div>
    ) : null;
  return { on, picks, button, actions, sheet };
}

/** Move to: the four lanes, a line, Done (the opened card's Move menu, without a checked column: the picks have many). A phone's is a sheet. */
function MoveToMenu({ disabled, phone, onPick }: { disabled: boolean; phone: boolean; onPick: (column: InboxCardColumn) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const item = (column: InboxCardColumn) => (
    <Menu.Item key={column} className="ib-pmi" label={INBOX_CARD_COLUMN_LABELS[column]} onClick={() => onPick(column)} data-board-move-to={column}>
      <StatusMark column={column} size={15} />
      {INBOX_CARD_COLUMN_LABELS[column]}
    </Menu.Item>
  );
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
            {MOVE_TO_COLUMNS.slice(0, -1).map(item)}
            <Menu.Separator className="ib-pm-sep" />
            {MOVE_TO_COLUMNS.slice(-1).map(item)}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
