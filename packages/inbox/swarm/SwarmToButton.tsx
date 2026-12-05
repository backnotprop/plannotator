import type { Ref } from 'react';
import { HostMark } from '../icons';
import { Chevron } from '../components/AgentPill';

/** At most this many marks; the count says the rest. */
export const SWARM_TO_MARKS = 3;

/**
 * New message on a phone, to several agents (layout B, the owner's pick 2026-11-28): the one button in the foot's row
 * that says who gets the words: their marks, stacked as a list row's are, and "N agents". It opens To's list, where
 * agents are added and taken out and Swarm is turned on (useSwarmPicks.tsx). With Swarm on it wears the badge's on
 * look (swarmBadge.css). A narrow row keeps the marks and the number; the word gives way (swarm.css).
 * One agent is To's own pill (AgentPill), naming it. A swarm thread's reply to several agents on a phone shows the same
 * button in the reply box's row (components/PhoneReplyRecipient.tsx), so the two read alike.
 */
export function SwarmToButton({
  marks,
  on,
  open,
  onClick,
  ariaLabel,
  buttonRef,
  attrs,
  keepFocus,
}: {
  /** Every agent the words go to, To's first. */
  marks: readonly { host: string; agent: string | null; key: string }[];
  /** Swarm is on (the words carry `/swarm`). */
  on: boolean;
  open: boolean;
  onClick: () => void;
  ariaLabel: string;
  buttonRef?: Ref<HTMLButtonElement>;
  attrs?: Record<string, string | boolean | undefined>;
  /** A press leaves focus where it is, as AgentPill's `keepFocus` (a swarm thread's reply row: the words keep it). */
  keepFocus?: boolean;
}) {
  const shown = marks.slice(0, SWARM_TO_MARKS);
  return (
    <button
      type="button"
      ref={buttonRef}
      className="ib-apill ib-swto"
      {...attrs}
      data-swarm-to={marks.length}
      data-marks={shown.length}
      data-swarm={on ? 'on' : 'off'}
      data-open={open ? '' : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={ariaLabel}
      onMouseDown={keepFocus ? (event) => event.preventDefault() : undefined}
      onClick={onClick}
    >
      <span className="ib-atiles" aria-hidden="true">
        {shown.map((m) => (
          <span className="ib-atile" key={m.key} data-agent-host={m.host}>
            <HostMark host={m.host} agent={m.agent} />
          </span>
        ))}
      </span>
      <span className="ib-swto-n" data-swarm-to-count="" aria-hidden="true">
        {marks.length}
        <span className="ib-swto-w"> agents</span>
      </span>
      <Chevron />
    </button>
  );
}
