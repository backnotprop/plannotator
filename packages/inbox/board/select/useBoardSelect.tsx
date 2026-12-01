import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { moveCards } from './moveCardsApi';
import { farMachine } from '../farCards';
import { laneOfCard, type BoardColumns, type BoardLane, type BoardMove } from '../model';
import { columnState, movedLine, rangeIds, toggleId, toggleMany, visibleSelection, type SelectionState } from './selection';

/** What a card and a column heading read to draw Select mode (the page provides it; outside a Board there is none). */
export interface BoardSelect {
  on: boolean;
  /** The selected cards that are drawn now. */
  count: number;
  isSelected: (id: string) => boolean;
  /** A click on a card in Select mode: toggles it; with Shift, the range from the last one in its column. */
  press: (card: InboxCardWire, shift: boolean, columnIds: readonly string[]) => void;
  columnState: (ids: readonly string[]) => SelectionState;
  toggleColumn: (ids: readonly string[]) => void;
  /** A drop of the dragged card on a column: moves the whole selection when the card is part of it. True when it took the drop. */
  dropGroup: (card: InboxCardWire, lane: BoardLane) => boolean;
  /** A dragged card is one of several selected: a column it is not in is still a place to drop. */
  groupNeeds: (card: InboxCardWire, laneId: string) => boolean;
}

const Context = createContext<BoardSelect | null>(null);
export const BoardSelectProvider = ({ value, children }: { value: BoardSelect; children: ReactNode }) => <Context.Provider value={value}>{children}</Context.Provider>;
export const useBoardSelection = (): BoardSelect | null => useContext(Context);

/** The server's limit for one Move (`INBOX_CARD_BULK_MAX`). */
const BULK_MAX = 200;

/** A new operation id for each Move the person confirms: a retry of that Move sends the same one. */
const newOperation = (): string => `op_${crypto.randomUUID().replace(/-/g, '')}`;

export interface MoveOutcome {
  ok: boolean;
  /** Said to the person when it did not work: the cards stay selected. */
  error: string | null;
}

/**
 * The Board's Select mode (approval-free, generic): the selected ids, the Move to one configured column through the one
 * route (`POST /cards/move`: all or none on this Inbox; a linked machine's cards go one by one through their own Inbox,
 * as a single move does), and what the page says after it. The drag of a selected card runs the same `moveTo`.
 */
export function useBoardSelect(options: {
  drawn: readonly InboxCardWire[];
  board: BoardColumns;
  /** The move of one card, as the Board does it: a linked machine's card, held for an asleep machine, and its own rules. */
  moveOne: (card: InboxCardWire, move: BoardMove) => Promise<InboxCardWire | 'held' | null>;
  onChanged: () => void;
  say: (line: string) => void;
}) {
  const { drawn, board, moveOne, onChanged, say } = options;
  const [on, setOn] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  /** What a drop of the group could not do (the sheet shows its own): shown in the bar until the next try. */
  const [error, setError] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const operation = useRef<{ key: string; id: string } | null>(null);
  const drawnIds = useMemo(() => drawn.map((card) => card.id), [drawn]);
  const ids = useMemo(() => visibleSelection(selected, drawnIds), [selected, drawnIds]);
  const chosen = useMemo(() => drawn.filter((card) => selected.has(card.id)), [drawn, selected]);

  const clear = useCallback(() => {
    setSelected(new Set());
    anchor.current = null;
  }, []);
  const exit = useCallback(() => {
    setOn(false);
    clear();
  }, [clear]);

  const moveTo = useCallback(
    async (lane: BoardLane, cards: readonly InboxCardWire[]): Promise<MoveOutcome> => {
      if (busy) return { ok: false, error: null };
      const todo = cards.filter((card) => laneOfCard(card, board).id !== lane.id);
      // All there already (an earlier Move whose answer was lost): nothing to do, and nothing wrong.
      if (todo.length === 0) {
        clear();
        setOn(false);
        return { ok: true, error: null };
      }
      if (todo.filter((card) => farMachine(card) === null).length > BULK_MAX) return { ok: false, error: `Move at most ${BULK_MAX} cards at once. Clear some and move the rest next.` };
      setBusy(true);
      // The column by its id, built-in ones too: a card in a custom column of the same kind still moves to the built-in one.
      const to = { column: lane.column, lane: lane.id };
      const own = todo.filter((card) => farMachine(card) === null);
      const far = todo.filter((card) => farMachine(card) !== null);
      // The same cards and column are the same operation: a retry after a lost answer is replayed, not done twice.
      const key = `${lane.id}|${[...todo.map((c) => c.id)].sort().join(',')}`;
      if (operation.current?.key !== key) operation.current = { key, id: newOperation() };
      const failed: string[] = [];
      try {
        if (own.length > 0) await moveCards(own.map((c) => c.id), to, operation.current.id);
      } catch (cause) {
        setBusy(false);
        return { ok: false, error: cause instanceof Error && cause.message ? cause.message : 'The cards did not move. Nothing was changed; try again.' };
      }
      for (const card of far) {
        const result = await moveOne(card, { op: 'move', column: lane.column });
        // A linked machine's columns are its own: a card that did not change column there is not counted as moved.
        if (!result || result === 'held' || (result.column === card.column && (result.lane ?? null) === (card.lane ?? null))) failed.push(card.id);
      }
      setBusy(false);
      operation.current = null;
      onChanged();
      if (failed.length > 0) {
        // The cards that did move leave the selection; the ones that did not stay selected to try again.
        setSelected((current) => new Set([...current].filter((id) => failed.includes(id))));
        return { ok: false, error: `${failed.length === 1 ? 'One card' : `${failed.length} cards`} on a linked machine did not move. ${todo.length - failed.length} moved.` };
      }
      clear();
      setOn(false);
      say(movedLine(todo.length, lane.label));
      return { ok: true, error: null };
    },
    [busy, board, moveOne, onChanged, clear, say],
  );

  const select: BoardSelect = useMemo(
    () => ({
      on,
      count: ids.length,
      isSelected: (id) => selected.has(id),
      press: (card, shift, columnIds) => {
        if (shift) setSelected((current) => toggleMany(current, rangeIds(columnIds, anchor.current, card.id), true));
        else setSelected((current) => toggleId(current, card.id));
        anchor.current = card.id;
      },
      columnState: (columnIds) => columnState(selected, columnIds),
      toggleColumn: (columnIds) => setSelected((current) => toggleMany(current, columnIds, columnState(current, columnIds) !== 'all')),
      dropGroup: (card, lane) => {
        if (!on || !selected.has(card.id) || ids.length < 2) return false;
        setError(null);
        void moveTo(lane, chosen).then((outcome) => {
          if (!outcome.ok && outcome.error) setError(outcome.error);
        });
        return true;
      },
      groupNeeds: (card, laneId) => on && selected.has(card.id) && ids.length > 1 && chosen.some((c) => laneOfCard(c, board).id !== laneId),
    }),
    [on, selected, ids, chosen, board, moveTo],
  );

  return { on, enter: () => setOn(true), exit, clear, count: ids.length, chosen, busy, error, select, moveTo };
}
