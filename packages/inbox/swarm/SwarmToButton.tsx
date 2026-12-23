import type { ReactNode, Ref } from 'react';
import { HostMark } from '../icons';
import { Chevron } from '../components/AgentPill';
import { Tip } from '../components/Tip';

/** At most this many marks on a phone; the count says the rest. */
export const SWARM_TO_MARKS = 3;
/** At most this many marks in a computer's To row, which has the room. */
export const SWARM_TO_MARKS_DESK = 5;

/**
 * New message to several agents: the one button that says who gets the words: their marks, stacked as a list row's
 * are (each a little over the one before), and "N agents". It opens To's list, where agents are added and taken out
 * (useSwarmPicks.tsx). On a phone (layout B, the owner's pick 2026-11-28) it is in the foot's row, Swarm is turned on
 * in that list and with Swarm on it wears the badge's on look (swarmBadge.css); a narrow row keeps the marks and the
 * number, the word gives way (swarm.css). On a computer (the owner, 2026-12-07: "just stack the icons staggered like on
 * top of each other slightly") it is To's button in the To row, one line however many agents, up to five marks, its
 * Tip naming every agent.
 * One agent is To's own pill (AgentPill) or button, naming it. A swarm thread's reply to several agents on a phone
 * shows the same button in the reply box's row (components/PhoneReplyRecipient.tsx), so the two read alike.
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
  cap = SWARM_TO_MARKS,
  tip,
  popup = 'dialog',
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
  /** At most this many marks. */
  cap?: number;
  /** A Tip on hover (a computer's To: every agent's name). */
  tip?: ReactNode;
  /** What it opens: a phone's sheet (a dialog), or a computer's To list (a listbox, as To's own button says). */
  popup?: 'dialog' | 'listbox';
}) {
  const shown = marks.slice(0, cap);
  const button = (
    <button
      type="button"
      ref={buttonRef}
      className="ib-apill ib-swto"
      {...attrs}
      data-swarm-to={marks.length}
      data-marks={shown.length}
      data-swarm={on ? 'on' : 'off'}
      data-open={open ? '' : undefined}
      aria-haspopup={popup}
      aria-expanded={open}
      aria-label={ariaLabel}
      onMouseDown={keepFocus ? (event) => event.preventDefault() : undefined}
      onClick={onClick}
    >
      <span className="ib-atiles" aria-hidden="true">
        {shown.map((m) => (
          <span className="ib-atile" key={m.key} data-agent-host={m.host}>
            <HostMark host={m.host} agent={m.agent} tip={false} />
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
  return tip ? <Tip content={tip}>{button}</Tip> : button;
}
