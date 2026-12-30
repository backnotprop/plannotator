import { inboxAgentName, type InboxParticipant } from '@plannotator/core/inbox-types';
import { inboxSessionIsAgents } from '@plannotator/core/inbox-session-reopen';
import { labelOf, type SessionLabels } from '../sessionLabels';

/** One of a thread's agents as its Details offers it. */
export interface OpenableSession {
  session: string;
  /** What the thread calls it ("Claude Code 2"). */
  name: string;
  /** The session's own name, when it has one. */
  own: string | null;
}

/** What the thread's names answer (thread/authorNames.tsx `useThreadAuthors`). */
export interface SessionNames {
  sessionName: (session: string) => string | null;
  labels: SessionLabels;
  groupOf: (session: string) => readonly string[] | null;
}

/**
 * The thread's agents whose session a person can open, the one a reply goes to (`first`) in front. A conversation that
 * went on under a new id (`groupOf`) is there once, by its newest.
 */
export function openableSessions(participants: readonly InboxParticipant[], first: string | null, { sessionName, labels, groupOf }: SessionNames): OpenableSession[] {
  const newest = (session: string) => groupOf(session)?.at(-1) ?? session;
  const ahead = first === null ? null : newest(first);
  return participants
    .filter((p) => inboxSessionIsAgents(p.host, p.session) && newest(p.session) === p.session)
    .map((p) => ({ session: p.session, name: sessionName(p.session) ?? inboxAgentName({ kind: 'agent', host: p.host, name: p.name }), own: labelOf(labels, p.session) ?? null }))
    .sort((a, b) => Number(b.session === ahead) - Number(a.session === ahead));
}
