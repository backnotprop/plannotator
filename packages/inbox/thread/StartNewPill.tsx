/**
 * A phone's reply row with "Start a new one" ticked beside the reply's recipients (PhoneReplyRecipient.tsx): their
 * marks, then the ticked row's own "+" and the new session's mark (AgentPill's `start`), never a count, so the closed
 * box says that Send starts one. No words: the phone's pill names no one (AgentPill), and the accessible name says who.
 */
import { Fragment } from 'react';
import type { RecipientRow } from '../replyRecipients';
import { HostMark, Icon } from '../icons';
import { Chevron } from '../components/AgentPill';

/** At most this many of the other recipients' marks before the new one's. */
const OTHERS = 2;

/** "Start a new one"'s row among `chosen`. */
export const startsNew = (chosen: readonly RecipientRow[]) => chosen.length > 1 && chosen.some((row) => !!row.adds && !!row.start);

export function StartNewPill({ chosen, open, onClick, ariaLabel, keepFocus, attrs }: { chosen: readonly RecipientRow[]; open: boolean; onClick: () => void; ariaLabel: string; keepFocus?: boolean; attrs?: Record<string, string | boolean | undefined> }) {
  const others = chosen.filter((row) => !(row.adds && row.start)).slice(0, OTHERS);
  const fresh = chosen.filter((row) => row.adds && row.start);
  return (
    <button type="button" className="ib-apill" data-agent-pill="" data-start-new-pill="" data-open={open ? '' : undefined} aria-haspopup="dialog" aria-expanded={open} aria-label={ariaLabel} onMouseDown={keepFocus ? (event) => event.preventDefault() : undefined} onClick={onClick} {...attrs}>
      {others.map((row) => (
        <span key={row.session} className="ib-apill-m">
          <HostMark host={row.host} agent={row.session} />
        </span>
      ))}
      {fresh.map((row) => (
        <Fragment key={row.session}>
          <span className="ib-cp-plus" aria-hidden="true">
            <Icon name="plus" size={12} />
          </span>
          <span className="ib-apill-m">
            <HostMark host={row.host} agent={null} />
          </span>
        </Fragment>
      ))}
      <Chevron />
    </button>
  );
}
