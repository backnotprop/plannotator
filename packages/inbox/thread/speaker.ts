/**
 * The name the thread gives a message's writer: one rule for the thread's message heads and bodies
 * (components/Thread.tsx) and the questions view's heads and cards (thread/QuestionsOnly.tsx), so the same agent is
 * never named two ways.
 *
 * A named session's message keeps its agent's name and adds the session's after it, quieter (issue #2450, owner's
 * decision 2026-11-04). In a thread with two or more sessions each is named as the reply's "to" list names it
 * (thread/authorNames.tsx): its own name leads (`named`, when it is not the agent's own), else its agent's numbered
 * name (`counted`, "Claude Code 2"), with the model it runs on after it where the Inbox knows it (`model`). A
 * coordinator's message is its name, never "You".
 */
import { inboxAuthorShownName, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { messageAuthorName } from '../scriptAuthor';
import { authorWithLabel } from '../sessionLabels';

export interface ThreadSpeaker {
  /** The agent's name (an agent's message), else null. */
  kind: string | null;
  /** The session's own name when it is not the agent's, else null. */
  named: string | null;
  /** An unnamed session's label, drawn after the name, else null. */
  label: string | null;
  /** The name: the session's, the agent's (numbered in a thread with two of it), a coordinator's, else "You". */
  name: string;
  /** The name with its label, as the head shows it on hover ("Claude Code · Fix login redirect"). */
  shown: string;
  /** The model the message's session ran on, drawn quietly after the name on its head ("Opus 5"), else null. */
  model: string | null;
}

/**
 * `sessionName`: what the thread calls the message's session (its own name); `sessionLabel`: its label. `counted`:
 * its agent's name as the "to" list numbers it, used when the session has no name of its own; `model`: authorModel.ts.
 */
export function threadSpeaker(message: InboxMessageWire, sessionName: string | null, sessionLabel: string | null, more: { counted?: string | null; model?: string | null } = {}): ThreadSpeaker {
  const agent = message.author.kind === 'agent';
  const kind = agent ? messageAuthorName(message) : null;
  const named = agent && sessionName && sessionName !== kind ? sessionName : null;
  // A label that only repeats the name (a cloud agent's session is labelled with its own name) is not drawn twice.
  // The person's assistant passing their words on (`coordinator_note.kind` `assistant`): its name, then "for you".
  // A subagent's message: its own name after its session's, always (inbox-subagents.md).
  const label = message.author.kind === 'agent' && message.author.subagent ? message.author.subagent.name : agent && !named && sessionLabel && sessionLabel !== kind ? sessionLabel : message.coordinator_note?.kind === 'assistant' ? 'for you' : null;
  const name = named ?? (agent ? more.counted : null) ?? kind ?? message.coordinator_note?.name ?? inboxAuthorShownName(message.author);
  return { kind, named, label, name, shown: label ? authorWithLabel(name, label).shown : name, model: agent ? (more.model ?? null) : null };
}

/**
 * How a head draws the speaker: the quiet part after the name (its label, else its model), its hover, and what a
 * screen reader hears ("Claude Code 2 (Sonnet 5)"; a named session: "Billing refactor, Claude Code").
 */
export function speakerWords(s: ThreadSpeaker): { quiet: string | null; tip: string; said: string } {
  const quiet = s.label ?? s.model;
  if (s.named) return { quiet, tip: [s.named, s.kind, s.label, s.model].filter(Boolean).join(' · '), said: [s.named, s.kind, s.label, s.model].filter(Boolean).join(', ') };
  const words = quiet ? authorWithLabel(s.name, quiet) : null;
  return { quiet, tip: words?.shown ?? s.name, said: words?.spoken ?? s.name };
}
