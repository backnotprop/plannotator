import { useEffect, useRef } from 'react';
import { useBoardSelection } from './useBoardSelect';

/**
 * A column's "select all" while Select is on: the cards the column draws now (never ones a filter hides or a Done column
 * leaves out). Unselected, partly selected (the indeterminate mark) or all selected.
 */
export function LaneSelectAll({ label, ids }: { label: string; ids: readonly string[] }) {
  const select = useBoardSelection();
  const box = useRef<HTMLInputElement>(null);
  const state = select?.on ? select.columnState(ids) : 'none';
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === 'some';
  }, [state]);
  if (!select?.on || ids.length === 0) return null;
  return (
    <input
      ref={box}
      type="checkbox"
      className="ib-lane-all"
      checked={state === 'all'}
      aria-label={`Select all ${ids.length} ${ids.length === 1 ? 'card' : 'cards'} in ${label}`}
      title={`Select the ${ids.length} ${ids.length === 1 ? 'card' : 'cards'} shown in ${label}`}
      onChange={() => select.toggleColumn(ids)}
      onClick={(event) => event.stopPropagation()}
      data-lane-select-all=""
    />
  );
}
