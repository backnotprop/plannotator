import { useMemo, useState } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { BottomSheet } from '../../components/BottomSheet';
import { Modal } from '../../components/Updates';
import { Icon } from '../../icons';
import { LaneDot } from '../LaneDot';
import { laneOfCard, type BoardColumns, type BoardLane } from '../model';
import { destinations } from './selection';
import type { MoveOutcome } from './useBoardSelect';

export interface MoveSelectedSheetProps {
  cards: readonly InboxCardWire[];
  lanes: readonly BoardLane[];
  board: BoardColumns;
  phone: boolean;
  host: HTMLElement | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (lane: BoardLane) => Promise<MoveOutcome>;
}

/** Past this many columns the list gets a search field. */
const SEARCH_FROM = 8;

/** The Board's own columns as destinations: pick one (nothing moves yet), then press Move. A phone gets a bottom sheet. */
export function MoveSelectedSheet({ cards, lanes, board, phone, host, busy, onClose, onConfirm }: MoveSelectedSheetProps) {
  const [to, setTo] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const options = useMemo(() => destinations(lanes, cards, (card) => laneOfCard(card, board).id), [lanes, cards, board]);
  const shown = query.trim() ? options.filter((o) => o.lane.label.toLowerCase().includes(query.trim().toLowerCase())) : options;
  const chosen = options.find((o) => o.lane.id === to) ?? null;
  const noun = cards.length === 1 ? 'card' : 'cards';
  const confirm = async () => {
    if (!chosen || chosen.disabled) return;
    const outcome = await onConfirm(chosen.lane);
    if (!outcome.ok) setError(outcome.error);
  };
  const body = (
    <div className={`ib-bmovesel${phone ? ' ib-bmovesel-wrap' : ''}`} data-move-selected="">
      <p className="ib-bmovesel-h">
        Move {cards.length} {noun} to:
      </p>
      {lanes.length >= SEARCH_FROM && (
        <input type="search" className="ib-inid-in ib-bmovesel-q" placeholder="Find a column" aria-label="Find a column" value={query} onChange={(event) => setQuery(event.target.value)} data-move-search="" />
      )}
      <div className="ib-bmovesel-list" role="radiogroup" aria-label="Destination column">
        {shown.map(({ lane, moving, already, disabled }) => (
          <button
            key={lane.id}
            type="button"
            role="radio"
            aria-checked={to === lane.id}
            disabled={disabled}
            className="ib-bmovesel-row"
            data-move-to={lane.id}
            onClick={() => {
              setTo(lane.id);
              setError(null);
            }}
          >
            <LaneDot column={lane.column} color={lane.color} />
            <span className="ib-bmovesel-t" dir="auto">
              {lane.label}
            </span>
            <span className="ib-bmovesel-s">
              {disabled ? `Already ${cards.length === 1 ? 'here' : 'all here'}` : already > 0 ? `${moving} would move, ${already} already here` : ''}
            </span>
            {to === lane.id && <Icon name="check" size={16} />}
          </button>
        ))}
        {shown.length === 0 && <p className="ib-lane-empty">No column of that name.</p>}
      </div>
      {error && (
        <p className="ib-error ib-inid-err" role="alert" data-move-error="">
          {error}
        </p>
      )}
      <div className="ib-acts-row">
        <button type="button" className="ib-btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="ib-btn ib-pri" disabled={busy || !chosen || chosen.disabled} onClick={() => void confirm()} data-move-confirm="">
          {busy ? 'Moving…' : chosen ? `Move ${chosen.moving} ${chosen.moving === 1 ? 'card' : 'cards'}` : 'Move'}
        </button>
      </div>
    </div>
  );
  if (phone) {
    return (
      <BottomSheet open onClose={onClose} title="Move to" host={host} attrs={{ 'data-board-move-sheet': '', 'data-move-selected-sheet': '' }}>
        {body}
      </BottomSheet>
    );
  }
  return (
    <Modal label={`Move ${cards.length} ${noun}`} testId="move-selected" onClose={onClose} initialFocus="[role=radio]:not([disabled])" className="ib-inid">
      <div className="ib-dlg-in">
        <div className="ib-dlg-head">
          <h2>Move {cards.length} {noun}</h2>
          <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        {body}
      </div>
    </Modal>
  );
}
