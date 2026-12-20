import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { CountWords } from './components/rowParts';
import { useRelativeClock } from './relativeTime';

/** The window's shared clock as the row reads it: set when the module loads, so behind Date.now() late in a long run. */
function sharedClock(): number {
  let now = 0;
  const Probe = () => {
    now = useRelativeClock(true);
    return null;
  };
  renderToStaticMarkup(<Probe />);
  return now;
}

test('a background job without pending delivery shows elapsed minutes in the actual list cell', () => {
  const row = {
    section: 'sent',
    resolved_at: null,
    delivery: null,
    waiting_on: { what: 'Compile assets', since: new Date(sharedClock() - 8.5 * 60_000).toISOString(), more: 0 },
  } as InboxListRow;
  const cell = renderToStaticMarkup(<CountWords row={row} />);
  expect(cell).toContain('Compile assets');
  expect(cell).toContain('8 min');
});
