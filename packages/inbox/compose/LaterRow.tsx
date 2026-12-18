/**
 * A scheduled New message's row (Send later, docs/agent-guides/inbox-later.md): where a preview stands, the waiting
 * line's clock and when it sends, read in this reader's zone ("Sends tomorrow 8:00 AM"); couldn't start, the reason.
 */
import { inboxLaterLine } from '@plannotator/core/inbox-later';
import type { InboxListRowLater } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';

export function LaterPreview({ later }: { later: InboxListRowLater }) {
  return (
    <span className="ib-pv ib-later-pv" data-later-row={later.state}>
      <Icon name={later.state === 'failed' ? 'warn' : 'clock'} size={13} />
      <span>{inboxLaterLine(later)}</span>
    </span>
  );
}
