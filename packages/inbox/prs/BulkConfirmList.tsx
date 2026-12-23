/**
 * What a bulk Merge or Approve's confirm lists (the board's, approval "inbox-pr-board-bulk", and Reviews' picks', which
 * share it): each PR that goes, its number and title after a check, then each that stays, in its line's words.
 */
import { inboxPullLabel, type InboxPull } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';

export function BulkConfirmList({ go, stay }: { go: readonly InboxPull[]; stay: readonly { key: string; line: string }[] }) {
  return (
    <ul className="ib-prs-mlist" data-pr-merge-list="">
      {go.map((pull) => (
        <li key={pull.key} data-pr-merge-row="merge">
          <Icon name="check" size={13} />
          <span className="ib-prs-mn">{inboxPullLabel(pull)}</span>
          <span className="ib-prs-mt" dir="auto">
            {pull.title}
          </span>
        </li>
      ))}
      {stay.map(({ key, line }) => (
        <li key={key} data-pr-merge-row="skip">
          <span className="ib-prs-mskip">{line}</span>
        </li>
      ))}
    </ul>
  );
}
