import { useState } from 'react';
import type { InboxLane } from '@plannotator/core/inbox-types';
import { Modal } from '../components/Updates';
import { Icon } from '../icons';

/**
 * Deleting a column that holds cards: the person says where they go. Nothing is chosen for them (a card is never moved
 * somewhere unseen), and nothing is deleted until they press Delete. Reset to the built-in columns asks nothing: every
 * card goes to the built-in column of its kind (`ResetColumnsDialog` says so first).
 */
export function MoveCardsDialog({
  lane,
  cards,
  others,
  busy,
  error,
  onDelete,
  onClose,
}: {
  lane: InboxLane;
  cards: number;
  others: readonly InboxLane[];
  busy: boolean;
  error: string | null;
  onDelete: (to: string) => void;
  onClose: () => void;
}) {
  // The first column of the same kind is the usual answer, but the person still presses Delete.
  const suggested = others.find((l) => l.kind === lane.kind) ?? others[0];
  const [to, setTo] = useState(suggested?.id ?? '');
  return (
    <Modal label={`Delete ${lane.name}`} testId="lane-delete" onClose={onClose} initialFocus="select" className="ib-inid">
      <div className="ib-dlg-in">
        <div className="ib-dlg-head">
          <h2>Delete “{lane.name}”?</h2>
          <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <p className="ib-lane-dlgp">
          {cards === 1 ? 'One card is' : `${cards} cards are`} in this column. Move {cards === 1 ? 'it' : 'them'} to:
        </p>
        <select className="ib-lane-select" aria-label="Move the cards to" value={to} onChange={(event) => setTo(event.target.value)} data-lane-move-to="">
          {others.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        {error && (
          <p className="ib-error ib-inid-err" role="alert" data-lane-error="">
            {error}
          </p>
        )}
        <div className="ib-acts-row">
          <button type="button" className="ib-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="ib-btn ib-pri" disabled={busy || !to} onClick={() => onDelete(to)} data-lane-delete-confirm="">
            Delete column
          </button>
        </div>
      </div>
    </Modal>
  );
}
