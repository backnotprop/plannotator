/**
 * A coordinator's still face (docs/agent-guides/inbox-coordinator.md): its chat's agent's face, kept and picked as every
 * agent's is; none picked, the agent's own mark. The sidebar entry and the header draw it (CoordinatorPresence.tsx
 * `CoordinatorFace`), and so does the head of each message a coordinator wrote into a thread (`CoordinatorNoteMark`,
 * parts/MessageHead.tsx), so its words never carry the person's reply mark. In the window's main bundle, tiny: the
 * record and the agents it reads are the window's own.
 */
import { useMemo } from 'react';
import type { InboxAgent, InboxMessage } from '@plannotator/core/inbox-types';
import { FaceOfMark } from '../icons';
import { useShownAgentFace } from '../agents/projectFace';
import { inboxAgentsFlat, useInboxAgents } from '../agentsList';
import { useCoordinators } from './coordinatorStore';

/**
 * This chat's agent (its face is the coordinator's), once the agents are read: the one the Inbox launched for it, else
 * the session that owns the chat now (`chat_agent`, the record's read: a session already running, an agent's own thread).
 */
export function useChatAgent(chat: string): InboxAgent | null {
  const groups = useInboxAgents();
  const owner = useCoordinators().live.find((c) => c.thread_id === chat)?.chat_agent?.session ?? null;
  return useMemo(() => {
    const agents = inboxAgentsFlat(groups);
    return agents.find((a) => a.launch?.thread_id === chat) ?? (owner ? (agents.find((a) => a.session === owner || a.continues?.includes(owner)) ?? null) : null);
  }, [groups, chat, owner]);
}

/** The chat's agent's host until the agents are read: the launch's, else its owner's (`chat_agent`). */
export function chatAgentHost(coordinator: { chat_agent?: { host: string | null } }, root: { launch?: { agent?: string } | null } | undefined): string | null {
  return root?.launch?.agent ?? coordinator.chat_agent?.host ?? null;
}

/** `host`: the chat's agent's host until the agents are read. `big`: a message head's size. */
export function StillFace({ agent, host, big }: { agent: InboxAgent | null; host: string | null; big?: boolean }) {
  const face = useShownAgentFace(agent?.id ?? null);
  return <FaceOfMark host={agent?.host ?? host} big={big} face={face} agent={agent?.id ?? null} />;
}

/**
 * A coordinator's message's mark: its face, found from the record by the coordinator the message names. Its record not
 * read (the switch off, or the coordinator ended): its agent's mark from the stored host, never the person's.
 */
export function CoordinatorNoteMark({ note }: { note: NonNullable<InboxMessage['coordinator_note']> }) {
  const chat = useCoordinators().live.find((c) => c.id === note.coordinator)?.thread_id ?? '';
  return <StillFace agent={useChatAgent(chat)} host={note.host} big />;
}
