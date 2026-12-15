/**
 * A coordinator's still face (docs/agent-guides/inbox-coordinator.md): its chat's agent's face, kept and picked as every
 * agent's is; none picked, the agent's own mark. The sidebar entry and the header draw it (CoordinatorPresence.tsx
 * `CoordinatorFace`), and so does the head of each message a coordinator wrote into a thread (`CoordinatorNoteMark`,
 * parts/MessageHead.tsx), so its words never carry the person's reply mark. In the window's main bundle, tiny: the
 * record and the agents it reads are the window's own.
 */
import { useMemo } from 'react';
import type { InboxAgent, InboxMessage } from '@plannotator/core/inbox-types';
import { BoatBadge } from '../agents/boatMark';
import { agentCloudOf } from '../agents/model';
import { FaceOfMark } from '../icons';
import { useShownAgentFace } from '../agents/projectFace';
import { inboxAgentsFlat, useInboxAgents } from '../agentsList';
import { pickedTot } from '../../shared/inbox/coordinator-tot';
import { CoordinatorBoundary, TotMarkPart } from './coordinatorLazy';
import { useCoordinators } from './coordinatorStore';

/**
 * This chat's agent (its face is the coordinator's), once the agents are read: the session that owns the chat now
 * (`chat_agent`, the record's read), else, for a coordinator never given to another agent, the one the Inbox launched for it.
 */
export function useChatAgent(chat: string): InboxAgent | null {
  const groups = useInboxAgents(true);
  const coordinator = useCoordinators().byChat.get(chat);
  const owner = coordinator?.chat_agent?.session ?? null;
  // The chat's launches are also those of a former agent and of one still starting: never its agent by that alone.
  const launched = !coordinator?.switched && !coordinator?.switching;
  return useMemo(() => {
    const agents = inboxAgentsFlat(groups);
    return (owner && agents.find((a) => a.session === owner || a.continues?.includes(owner))) || (launched && agents.find((a) => a.launch?.thread_id === chat)) || null;
  }, [groups, chat, owner, launched]);
}

/** The chat's agent's host until the agents are read: its owner's (`chat_agent`), else the launch's. */
export function chatAgentHost(coordinator: { chat_agent?: { host: string | null } }, root: { launch?: { agent?: string } | null } | undefined): string | null {
  return coordinator.chat_agent?.host ?? root?.launch?.agent ?? null;
}

/** `host`: the chat's agent's host until the agents are read. `big`: a message head's size. */
export function StillFace({ agent, host, big, onBoat }: { onBoat?: boolean; agent: InboxAgent | null; host: string | null; big?: boolean }) {
  const face = useShownAgentFace(agent?.id ?? null);
  return <FaceOfMark host={agent?.host ?? host} big={big} face={face} agent={agent?.id ?? null}>{onBoat && <BoatBadge />}</FaceOfMark>;
}

/**
 * A coordinator's message's mark: its face, found from the record by the coordinator the message names: the Tot the
 * person picked for it, else its agent's. Its record not
 * read (the switch off, or the coordinator ended): its agent's mark from the stored host, never the person's.
 */
export function CoordinatorNoteMark({ note }: { note: NonNullable<InboxMessage['coordinator_note']> }) {
  const coordinator = useCoordinators().byId.get(note.coordinator);
  const agent = useChatAgent(coordinator?.thread_id ?? '');
  const onBoat = !!agent && agentCloudOf(agent) === 'boat';
  const face = <StillFace agent={agent} host={note.host} big onBoat={onBoat} />;
  const tot = pickedTot(coordinator);
  if (!tot) return face;
  return (
    <CoordinatorBoundary retry={TotMarkPart.retry} instead={face}>
      <TotMarkPart.Part tot={tot} big onBoat={onBoat} />
    </CoordinatorBoundary>
  );
}
