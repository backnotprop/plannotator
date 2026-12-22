/**
 * The sidebar, header and coordinator notes share the same choice of face. Only the keys are in the window's main
 * bundle. A note gets the picture through the coordinator's lazy chunk.
 */
import { useMemo } from 'react';
import type { InboxAgent, InboxMessage } from '@plannotator/core/inbox-types';
import { AgentPlaceBadge, agentPlaceOf, type AgentPlace } from '../agents/placeMark';
import { FaceOfMark } from '../icons';
import { useShownAgentFace } from '../agents/projectFace';
import { inboxAgentsFlat, useInboxAgents } from '../agentsList';
import { inboxMarkHost } from '@plannotator/core/agents';
import { agentFaceChains, useAgentFace } from '../agents/agentFaces';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { AGENT_FACE_PICK, automaticTot, pickedEmoji, pickedTot, type CoordinatorEmoji } from '../../shared/inbox/coordinator-tot';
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

/** Whose icon the coordinator draws and its face picker sets (agentFaces.ts, kept on `machine`). */
export type ChatFace = Pick<InboxAgent, 'id' | 'session' | 'host'> & Partial<Pick<InboxAgent, 'continues' | 'runtime'>> & { machine?: string };

/**
 * Its agent as listed, else the session its record names (`chat_agent`): an agent the list does not carry, a linked
 * computer's not running included, keeps the same icon, kept by the id its faces already use, on the coordinator's computer.
 */
export function chatFaceOf(agent: InboxAgent | null, coordinator: InboxCoordinator | null | undefined): ChatFace | null {
  const named = coordinator?.chat_agent;
  if (agent || !named) return agent;
  const kept = agentFaceChains().get(named.session);
  return { id: kept?.id ?? named.session, session: named.session, host: named.host, ...(coordinator.machine ? { machine: coordinator.machine } : {}) };
}

/** The chat's agent's host until the agents are read: its owner's (`chat_agent`), else the launch's. */
export function chatAgentHost(coordinator: { chat_agent?: { host: string | null } }, root: { launch?: { agent?: string } | null } | undefined): string | null {
  return coordinator.chat_agent?.host ?? root?.launch?.agent ?? null;
}

/** A picked Tot wins even over a face the person gave the agent. A picked emoji (`StillFace`) does too. That face, or its agent's icon picked, takes precedence over automatic art. */
export function useCoordinatorTot(chat: string, coordinator: InboxCoordinator | null | undefined, agent: ChatFace | null, host: string | null) {
  const face = useAgentFace(agent?.id);
  const own = pickedTot(coordinator);
  if (own || face !== 'agent' || coordinator?.tot === AGENT_FACE_PICK || pickedEmoji(coordinator)) return own;
  return automaticTot(chat, inboxMarkHost(agent?.host ?? coordinator?.chat_agent?.host ?? host, agent?.runtime));
}

/** `host`: the chat's agent's host until the agents are read. `big`: a message head's size. `emoji`: the one picked for the coordinator, in place of the agent's icon. */
export function StillFace({ agent, host, big, place, emoji }: { place?: AgentPlace | null; agent: ChatFace | null; host: string | null; big?: boolean; emoji: CoordinatorEmoji | null }) {
  const face = useShownAgentFace(agent?.id ?? null);
  if (emoji)
    return (
      <span className={`ib-mk ib-co-emoji${big ? ' ib-big' : ''}`} data-co-emoji={emoji}>
        <span aria-hidden="true">{emoji}</span>
        <AgentPlaceBadge place={place} />
      </span>
    );
  return <FaceOfMark host={agent?.host ?? host} big={big} face={face} agent={agent?.id ?? null}><AgentPlaceBadge place={place} /></FaceOfMark>;
}

/** Without a record (the switch off or the coordinator ended), keep the note's stored agent mark. */
export function CoordinatorNoteMark({ note }: { note: NonNullable<InboxMessage['coordinator_note']> }) {
  // Another agent's note by command names its own session, never a coordinator's: it never takes one's face.
  const coordinators = useCoordinators();
  const coordinator = note.agent ? undefined : coordinators.byId.get(note.coordinator);
  const chat = coordinator?.thread_id ?? '';
  const listed = useChatAgent(chat);
  const place = agentPlaceOf(listed);
  const agent = chatFaceOf(listed, coordinator);
  const face = <StillFace agent={agent} host={note.host} big place={place} emoji={pickedEmoji(coordinator)} />;
  const tot = useCoordinatorTot(chat, coordinator, agent, note.host);
  if (!coordinator || !tot) return face;
  return (
    <CoordinatorBoundary retry={TotMarkPart.retry} instead={face}>
      <TotMarkPart.Part tot={tot} big place={place} />
    </CoordinatorBoundary>
  );
}
