/**
 * The name the thread gives a message's writer: one rule for the thread's message heads and bodies
 * (components/Thread.tsx) and the questions view's heads and cards (thread/QuestionsOnly.tsx), so the same agent is
 * never named two ways.
 *
 * A named session's message keeps its agent's name and adds the session's after it, quieter (issue #2450, owner's
 * decision 2026-11-04). In a thread with two or more sessions the header's name for the session leads (`named`, when
 * it is not the agent's own). A coordinator's message is its name, never "You".
 */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { messageAuthorName } from '../scriptAuthor';
import { authorWithLabel } from '../sessionLabels';

export interface ThreadSpeaker {
  /** The agent's name (an agent's message), else null. */
  kind: string | null;
  /** The session's own name when it is not the agent's, else null. */
  named: string | null;
  /** An unnamed session's label, drawn after the name, else null. */
  label: string | null;
  /** The name: the session's, the agent's, a coordinator's, else "You". */
  name: string;
  /** The name with its label, as the head shows it on hover ("Claude Code · Fix login redirect"). */
  shown: string;
}

/** `sessionName`: what the thread calls the message's session (its header's or its list's name); `sessionLabel`: its label. */
export function threadSpeaker(message: InboxMessageWire, sessionName: string | null, sessionLabel: string | null): ThreadSpeaker {
  const agent = message.author.kind === 'agent';
  const kind = agent ? messageAuthorName(message) : null;
  const named = agent && sessionName && sessionName !== kind ? sessionName : null;
  // A label that only repeats the name (a cloud agent's session is labelled with its own name) is not drawn twice.
  // The person's assistant passing their words on (`coordinator_note.kind` `assistant`): its name, then "for you".
  const label = agent && !named && sessionLabel && sessionLabel !== kind ? sessionLabel : message.coordinator_note?.kind === 'assistant' ? 'for you' : null;
  const name = named ?? kind ?? message.coordinator_note?.name ?? 'You';
  return { kind, named, label, name, shown: label ? authorWithLabel(name, label).shown : name };
}
