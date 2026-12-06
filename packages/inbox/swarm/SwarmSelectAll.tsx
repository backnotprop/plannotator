/**
 * "Select all" at the top of a swarm thread's reply list (swarmReplyPicks.ts): a computer's row in the list over the
 * words (ui's recipients/ReplyRecipient.tsx, as its `many.head`), a phone's row in the sheet (PhoneReplyRecipient.tsx). Drawn as the rows under
 * it are, with the same circle at its end, checked while every agent it ticks is ticked. A checkbox to a screen reader on a computer; on a phone an option of the sheet's list.
 */
import { Icon } from '../icons';
import { SheetRow } from '../components/SheetRow';
import type { SwarmReplyPicks } from './swarmReplyPicks';

const WORDS = 'Select all';

export function SwarmSelectAll({ many, phone }: { many: SwarmReplyPicks; phone: boolean }) {
  if (many.all === null) return null;
  const on = many.all;
  if (phone) {
    return (
      <SheetRow
        // An empty lead the marks' width: the words line up with the names under them, with no tile drawn.
        lead={null}
        title={WORDS}
        selected={on}
        attrs={{ 'data-recipient-all': '' }}
        onClick={many.onAll}
        end={
          <span role="checkbox" aria-checked={on} aria-hidden="true" className="ib-sheet-tick">
            <Icon name="check" size={13} />
          </span>
        }
      />
    );
  }
  return (
    <div className="ib-rpick-row" data-recipient-all="" data-on={on ? '' : undefined}>
      <button type="button" role="checkbox" aria-checked={on} className="ib-rpick-name" onClick={many.onAll}>
        <span className="ib-rpick-l">{WORDS}</span>
      </button>
      <button type="button" role="checkbox" aria-checked={on} aria-hidden="true" tabIndex={-1} className="ib-rpick-tick" onClick={many.onAll}>
        <span>
          <Icon name="check" size={12} />
        </span>
      </button>
    </div>
  );
}
