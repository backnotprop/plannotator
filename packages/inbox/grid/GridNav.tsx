/** The sidebar's Grid row (drawn only while its switch is on): it also fetches the page's chunk once the window is idle. */
import { useEffect } from 'react';
import { Icon } from '../icons';
import { warmGrid } from './gridPart';

export function GridNav({ on, onClick }: { on: boolean; onClick: () => void }) {
  useEffect(() => warmGrid(), []);
  return (
    <button type="button" className={`ib-nav${on ? ' ib-on' : ''}`} onClick={onClick} aria-current={on ? 'page' : undefined} data-grid-nav="">
      <Icon name="grid" />
      Grid
    </button>
  );
}
