/**
 * The value buttons a ticked "Start a new one" row carries (thread/replyStartNew.ts): New message's own, for the new
 * session it starts. The agent (only where more than one can start there: a press shows the agents again, New
 * message's "Start new" rows), "Starts in" (compose/useStartsIn.tsx: where that agent can start more than one way)
 * and model · effort (compose/useLaunchChoice.tsx), each defaulting as New message does (that computer's setting, its
 * last pick). What they hold rides the Send's `add_launch` in New message's `to.launch` field names.
 */
import type { ReactNode } from 'react';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { useLaunchChoice } from '../compose/useLaunchChoice';
import { useStartsIn } from '../compose/useStartsIn';

type Agent = InboxComposeLaunch['agents'][number];

export function useStartNewValues(input: {
  /** The agent picked, or null (nothing picked: no buttons, nothing sent). */
  agent: Agent | null;
  /** How many agents can start there: the agent button shows with more than one. */
  agents: number;
  block: InboxComposeLaunch | undefined;
  project: { id: string; name: string; root: string } | null;
  home: string | null;
  machine: { id: string; name: string } | null;
  phone: boolean;
  /** The agent button's press: show the agents again. */
  onAgents: () => void;
}) {
  const { agent, project, machine, phone } = input;
  const key = agent ? `${machine?.id ?? ''}:${agent.agent}` : null;
  const choice = useLaunchChoice(key, agent?.choices, phone, { defaultFor: project?.id ?? null });
  const startsIn = useStartsIn(
    agent && project ? { agent: agent.agent, block: input.block?.start_in, machineName: machine?.name ?? null, project, home: input.home, machine: machine?.id ?? null, listable: true } : null,
    null,
    phone,
  );
  const close = () => {
    choice.close();
    startsIn.close();
  };
  return {
    /** New message's `to.launch` fields for the picks: model, effort, OpenCode agent, `start_in` and its place. */
    send: { ...choice.send, ...startsIn.send },
    open: choice.open || startsIn.open,
    buttons: (className: string): ReactNode =>
      agent ? (
        <>
          {input.agents > 1 && (
            <button type="button" className={`${className} ib-cp-lchbtn`} data-start-new-agent={agent.agent} onClick={input.onAgents}>
              <span>{agent.name}</span>
              <Icon name="chevD" size={13} />
            </button>
          )}
          {/* One open at a time: opening one closes the other. */}
          <span className="ib-rpick-val" onClickCapture={() => choice.open && choice.close()}>
            {startsIn.button(className)}
          </span>
          <span className="ib-rpick-val" onClickCapture={() => startsIn.open && startsIn.close()}>
            {choice.button(className)}
          </span>
        </>
      ) : null,
    menu: (): ReactNode => (
      <>
        {choice.menu()}
        {startsIn.menu()}
      </>
    ),
    close,
    /** A refused Send: a place that runtime no longer has goes back to its default (New message's rule). */
    refused: startsIn.refused,
  };
}
