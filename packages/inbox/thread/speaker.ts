/**
 * The name the thread gives a message's writer: one rule for the thread's message heads and bodies
 * (components/Thread.tsx) and the questions view's heads and cards (thread/QuestionsOnly.tsx), so the same agent is
 * never named two ways.
 *
 * A named session's own name leads and the tool it runs in comes after it, quieter ("plannotator-ops · Claude Code";
 * the owner, 2026-12-28), in a thread of one agent and of several alike; a session with no name is its tool, numbered
 * in a thread with two of it (`counted`, "Claude Code 2"). In a thread with several, the model it runs on follows where
 * the Inbox knows it (`model`). A name is not said twice: one that reads as its tool, or, in a thread of one agent, as
 * the thread's title or its project (`said`), is left out. A coordinator's message is its name, never "You".
 */
import { inboxAuthorShownName, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { messageAuthorName } from '../scriptAuthor';
import { authorWithLabel } from '../sessionLabels';

export interface ThreadSpeaker {
  /** The agent's name (an agent's message), else null. */
  kind: string | null;
  /** The session's own name when it is not the agent's, else null. */
  named: string | null;
  /** What stands after the name: a named session's tool, whose worker a subagent is, "for you" for the assistant; else null. */
  label: string | null;
  /** The name: the session's, the agent's (numbered in a thread with two of it), a coordinator's, else "You". */
  name: string;
  /** The name with what the head draws after it, but the model ("Fix login redirect · Claude Code"). */
  shown: string;
  /** The model the message's session ran on, drawn quietly after the name on its head ("Opus 5"), else null. */
  model: string | null;
}

/** Two names read the same: case and spacing aside, or `name` is the start of a title, cut with "…" (inbox-sessions.ts). */
export function reads(name: string, as: string | null | undefined): boolean {
  const flat = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  const [a, b] = [flat(name), flat(as ?? '')];
  return a === b || (a.length > 1 && a.endsWith('…') && b.startsWith(a.slice(0, -1)));
}

/**
 * `sessionName`: what the thread calls the message's session (its own name); `sessionLabel`: its label. `counted`:
 * its agent's name as the "to" list numbers it, used when the session has no name of its own; `model`: authorModel.ts;
 * `said`: what the screen says already (the thread's title, its project); `alone`: no tool after `sessionName`.
 */
export function threadSpeaker(message: InboxMessageWire, sessionName: string | null, sessionLabel: string | null, more: { counted?: string | null; model?: string | null; said?: readonly string[]; alone?: boolean } = {}): ThreadSpeaker {
  const agent = message.author.kind === 'agent';
  const kind = agent ? messageAuthorName(message) : null;
  // The session's own name: the thread's word for it, else its label unless that is on the screen already.
  const own = !agent ? null : sessionName && !reads(sessionName, kind) ? sessionName : sessionLabel && ![kind, ...(more.said ?? [])].some((as) => reads(sessionLabel, as)) ? sessionLabel : null;
  // A subagent's message leads with its own name, then the session it works for (inbox-subagents.md).
  const worker = message.author.kind === 'agent' ? (message.author.subagent?.name ?? null) : null;
  const named = worker ?? own;
  // The person's assistant passing their words on (`coordinator_note.kind` `assistant`): its name, then "for you".
  const label = worker ? (own ?? more.counted ?? kind) : message.coordinator_note?.kind === 'assistant' ? 'for you' : null;
  const name = named ?? (agent ? more.counted : null) ?? kind ?? message.coordinator_note?.name ?? inboxAuthorShownName(message.author);
  const after = label ?? (named && !(more.alone && named === sessionName) ? kind : null);
  return { kind, named, label: after, name, shown: after ? authorWithLabel(name, after).shown : name, model: agent ? (more.model ?? null) : null };
}

/**
 * How a head draws the speaker: the quiet part after the name (its tool, then its model), its hover, and what a
 * screen reader hears ("Claude Code 2 (Sonnet 5)"; a named session: "Billing refactor, Claude Code").
 */
export function speakerWords(s: ThreadSpeaker): { quiet: string | null; tip: string; said: string } {
  const quiet = [s.label, s.model].filter(Boolean).join(' · ') || null;
  if (s.named) {
    const all = [...new Set([s.named, s.label, s.kind, s.model])].filter(Boolean);
    return { quiet, tip: all.join(' · '), said: all.join(', ') };
  }
  const words = quiet ? authorWithLabel(s.name, quiet) : null;
  return { quiet, tip: words?.shown ?? s.name, said: words?.spoken ?? s.name };
}
