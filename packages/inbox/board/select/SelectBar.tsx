import { Icon } from '../../icons';

export interface SelectBarProps {
  count: number;
  phone: boolean;
  busy: boolean;
  onMove: () => void;
  onClear: () => void;
  onCancel: () => void;
}

/**
 * The contextual bar while Select is on: how many cards, Clear, Move (the primary action) and Cancel. On a computer it
 * sits under the Board's header; on a phone it is fixed to the bottom edge above the safe area, so Move is always in
 * reach however far the column was scrolled.
 */
export function SelectBar({ count, phone, busy, onMove, onClear, onCancel }: SelectBarProps) {
  return (
    <div className="ib-bselbar" role="toolbar" aria-label="Selected cards" data-select-bar="" data-phone={phone ? '' : undefined}>
      <span className="ib-bselbar-n" role="status" aria-live="polite" data-select-count="">
        {count === 0 ? 'Select cards' : `${count} selected`}
      </span>
      <span className="ib-bsp" />
      <button type="button" className="ib-btn ib-bselbar-b" onClick={onClear} disabled={count === 0 || busy} data-select-clear="">
        Clear
      </button>
      <button type="button" className="ib-btn ib-pri ib-bselbar-b" onClick={onMove} disabled={count === 0 || busy} data-select-move="">
        <Icon name="arrowRight" size={15} />
        Move
      </button>
      <button type="button" className="ib-btn ib-bselbar-b" onClick={onCancel} disabled={busy} data-select-cancel="">
        Cancel
      </button>
    </div>
  );
}
