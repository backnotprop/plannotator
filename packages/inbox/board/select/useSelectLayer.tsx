import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { Tip } from '../../components/Tip';
import { Icon } from '../../icons';
import { boardLanes, type BoardColumns, type BoardMove } from '../model';
import { MoveSelectedSheet } from './MoveSelectedSheet';
import { SelectBar } from './SelectBar';
import { BoardSelectProvider, useBoardSelect } from './useBoardSelect';

/**
 * Everything the Board page adds for Select mode, in one place so the page itself stays small: the toolbar's Select button,
 * the bar while it is on, the destination sheet, and the provider the cards and column headings read. `drawn`: the cards the
 * lanes draw now (a filter or a move elsewhere takes a card out of the selection's count).
 */
export function useSelectLayer(options: {
  drawn: readonly InboxCardWire[];
  board: BoardColumns;
  now: number;
  phone: boolean;
  enabled: boolean;
  moveOne: (card: InboxCardWire, move: BoardMove) => Promise<InboxCardWire | 'held' | null>;
  onChanged: () => void;
  say: (line: string) => void;
}) {
  const { drawn, board, now, phone, enabled } = options;
  const state = useBoardSelect({ drawn, board, moveOne: options.moveOne, onChanged: options.onChanged, say: options.say });
  const [choosing, setChoosing] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHost(document.querySelector<HTMLElement>('.pn-inbox')), []);
  const on = enabled && state.on;
  // Escape leaves Select (a sheet or dialog open takes it first).
  const { exit } = state;
  useEffect(() => {
    if (!on) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], [data-board-move-sheet]')) return;
      exit();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [on, exit]);
  const button = enabled ? (
    <Tip content={on ? 'Cancel selecting' : 'Select cards'}>
      <button
        type="button"
        className="ib-iconbtn ib-bselect"
        aria-label={on ? 'Cancel selecting' : 'Select cards'}
        aria-pressed={on}
        onClick={() => (on ? state.exit() : state.enter())}
        data-board-select=""
      >
        <Icon name="check" size={16} />
      </button>
    </Tip>
  ) : null;
  const bar = on ? <SelectBar count={state.count} phone={phone} busy={state.busy} error={state.error} onMove={() => setChoosing(true)} onClear={state.clear} onCancel={state.exit} /> : null;
  const lanes = boardLanes(drawn, now, board);
  const sheet =
    on && choosing && state.chosen.length > 0 ? (
      <MoveSelectedSheet
        cards={state.chosen}
        lanes={lanes}
        board={board}
        phone={phone}
        host={host}
        busy={state.busy}
        onClose={() => setChoosing(false)}
        onConfirm={async (lane) => {
          const outcome = await state.moveTo(lane, state.chosen);
          if (outcome.ok) setChoosing(false);
          return outcome;
        }}
      />
    ) : null;
  const wrap = (page: ReactNode) => <BoardSelectProvider value={on ? state.select : { ...state.select, on: false }}>{page}</BoardSelectProvider>;
  return { button, bar, sheet, wrap, on };
}
