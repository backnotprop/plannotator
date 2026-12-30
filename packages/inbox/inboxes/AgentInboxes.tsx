/** An agent's ⋯: the Inboxes it is in, ticked as Add tag's list is. */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Menu } from '@base-ui/react/menu';
import { focusAfterSwap } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { hasMachineMark } from '../inboxUrl';
import { openAgentHomes, tickAgentHome, useAgentHomes } from './agentHomes';
import { keepFocus } from './focus';
import { InboxMark } from './InboxCard';
import { failedInbox, useInboxes } from './useInboxes';

/** Not while it is still starting: it has no session of its own yet. */
export function AgentInboxesItem({ agent, machine, onOpen }: { agent: InboxAgent; machine: string | null; onOpen: () => void }) {
  const inboxes = useInboxes();
  if ((inboxes?.list.length ?? 0) < 2 || !hasMachineMark(machine, 'inboxes') || agent.session.startsWith('launch:')) return null;
  return (
    <Menu.Item className="ib-pmi" label="Inboxes" closeOnClick={false} onClick={onOpen} data-agent-inboxes="">
      <Icon name="inbox" size={15} />
      Inboxes
      <span className="ib-zsub">
        <Icon name="chevR" size={13} />
      </span>
    </Menu.Item>
  );
}

export function AgentInboxesList({ agent, machine, onBack }: { agent: InboxAgent; machine: string | null; onBack: () => void }) {
  const inboxes = useInboxes();
  const homes = useAgentHomes(agent);
  const back = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => focusAfterSwap(() => back.current), []);
  useEffect(() => {
    openAgentHomes(agent.session);
    return () => openAgentHomes(null);
  }, [agent.session]);
  // Unticked from the Inbox shown, its row is gone and the menu has nothing to give focus back to.
  useEffect(() => () => keepFocus(), []);
  return (
    <>
      <Menu.Item ref={back} className="ib-pmi ib-zb" label="Inboxes" closeOnClick={false} onClick={onBack} data-agent-inboxes-back="">
        <Icon name="chevL" size={14} />
        Inboxes
      </Menu.Item>
      <Menu.Separator className="ib-pm-sep" />
      {inboxes?.list.map((inbox) => {
        const on = homes.includes(inbox.id);
        return (
          <Menu.CheckboxItem key={inbox.id} className="ib-pmi ib-ibx-move" label={inbox.name} checked={on} onCheckedChange={(next: boolean) => void tickAgentHome(agent, machine, inbox.id, next).catch(failedInbox)} closeOnClick={false} data-agent-inbox={inbox.id}>
            <InboxMark name={inbox.name} colour={inbox.colour} size={16} />
            <span dir="auto">{inbox.name}</span>
            {on && <Icon name="check" size={15} className="ib-pmi-check" />}
          </Menu.CheckboxItem>
        );
      })}
    </>
  );
}
