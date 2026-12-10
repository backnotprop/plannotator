/**
 * The Board's select mode, built as the Pull requests board's (approval "inbox-pr-board-bulk", the owner's pick B: a
 * mode of its own, never always on): no box shows until **Select** (at the end of the header's row) is pressed; it
 * turns into **Done**, which leaves the mode. In it every lane card (and every List row) is a checkbox (cardPick.tsx):
 * a click picks it, across lanes, and a shift-click picks the range on screen. While something is picked the header's
 * row keeps its filter, and "N selected" · **Move to** take the place of List | Board, the "?", the links and New card.
 * Move to lists the five columns; a pick moves every picked card together, or none (`POST /api/inbox/cards/move`):
 * a refusal is one line above the lanes and the picks stay. After a move the mode ends, focus goes to Select, and the
 * window's toast offers Undo, as a card menu's move does. Desktop only for now: a phone's Board has no Select.
 */
import { Menu } from '@base-ui/react/menu';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn, type InboxCardWire } from '@plannotator/core/inbox-types';
import { InboxHeldError } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { farMachine } from './farCards';
import { Icon } from '../icons';
import { StatusMark } from './StatusMark';
import type { CardPicks } from './cardPick';
import { MOVE_TO_COLUMNS, bulkMoveFailed, bulkMoveRefusal, bulkMoveSaid, bulkMoveToast, bulkMoved, bulkUndoPlan, pickCards, postCardMoves } from './bulkMove';

export interface BoardSelectInput {
  /** Select is offered: the lanes (or List) on a desktop, read. */
  offered: boolean;
  /** The cards on the lanes now (a pick that leaves them drops out). */
  cards: readonly InboxCardWire[];
  /** The cards as the window has them when Undo runs. */
  cardsNow: () => readonly InboxCardWire[];
  page: RefObject<HTMLElement | null>;
  machineNames: ReadonlyMap<string, string>;
  setFailed: (line: string | null) => void;
  setSaid: (line: string) => void;
  /** A card a move answered: the window's Board takes it. */
  onChanged: (card: InboxCardWire) => void;
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null) => void;
}

export interface BoardSelect {
  /** Select mode is on (and offered). */
  on: boolean;
  picks: CardPicks | null;
  /** Select, or Done while the mode is on. Null where Select is not offered. */
  button: ReactNode;
  /** "N selected" · Move to, while something is picked; null otherwise (the header's own controls show). */
  actions: ReactNode;
}

export function useBoardSelect(input: BoardSelectInput): BoardSelect {
  const { offered, cards, page } = input;
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const anchor = useRef<string | null>(null);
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
      }
    : null;
  const chosen = cards.filter((card) => picked.has(card.id));
  const focusSelect = () => requestAnimationFrame(() => page.current?.querySelector<HTMLElement>('[data-board-select]')?.focus());

  const moveTo = async (column: InboxCardColumn) => {
    input.setFailed(null);
    const refused = bulkMoveRefusal(chosen, input.machineNames);
    if (refused) return input.setFailed(refused);
    setBusy(true);
    // One computer holds them all (bulkMoveRefusal): this one, or a linked one through its forward.
    const machine = chosen[0] ? farMachine(chosen[0]) : null;
    try {
      const after = await postCardMoves(
        chosen.map((card) => ({ card: card.id, column })),
        machine,
      );
      for (const card of after) input.onChanged(card);
      const moved = bulkMoved(chosen, after);
      leave();
      focusSelect();
      input.setSaid(bulkMoveSaid(chosen.length, column));
      if (moved.length > 0) input.onToast?.({ icon: 'check', ...bulkMoveToast(chosen.length, column), onUndo: () => void undo(moved, machine) });
    } catch (cause) {
      // Held for an asleep linked computer: not a failure; the window's clock toast says it waits, as for one card.
      if (cause instanceof InboxHeldError) {
        leave();
        focusSelect();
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
      for (const card of await postCardMoves(plan.moves, machine)) input.onChanged(card);
      input.setSaid(`Moved ${moved.length === 1 ? '1 card' : `${moved.length} cards`} back.`);
    } catch (cause) {
      input.setFailed(bulkMoveFailed(moved.map((m) => m.now), cause));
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
        {selecting ? 'Done' : 'Select'}
      </button>
    ) : null;
  const actions =
    on && chosen.length > 0 ? (
      <div className="ib-prs-acts ib-bsel-acts" data-board-actions="">
        <span className="ib-prs-picked" data-board-picked="">
          {chosen.length} selected
        </span>
        <MoveToMenu disabled={busy} onPick={(column) => void moveTo(column)} />
      </div>
    ) : null;
  return { on, picks, button, actions };
}

/** Move to: the four lanes, a line, Done (the opened card's Move menu, without a checked column: the picks have many). */
function MoveToMenu({ disabled, onPick }: { disabled: boolean; onPick: (column: InboxCardColumn) => void }) {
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
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4}>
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
