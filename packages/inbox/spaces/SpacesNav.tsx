/** The sidebar's Spaces row (drawn only while the switch is on): it also fetches the page's chunk once the window is idle. */
import { useEffect } from 'react';
import { Icon } from '../icons';
import { retrySpaces, warmSpaces } from './SpacesRoute';

export function SpacesNav({ on, onClick }: { on: boolean; onClick: () => void }) {
  useEffect(() => warmSpaces(), []);
  return (
    <button
      type="button"
      className={`ib-nav${on ? ' ib-on' : ''}`}
      onClick={() => {
        retrySpaces();
        onClick();
      }}
      aria-current={on ? 'page' : undefined}
      data-spaces-nav=""
    >
      <Icon name="folder" />
      Spaces
    </button>
  );
}
