/**
 * Session labels beyond the To picker (issue #2450, after #2467): the name a session was given (`/rename` or the
 * transcript's title in Claude Code, Pi's and OpenCode's session names) on the `@` picker's rows, the list rows'
 * agents, Send to another session and an agent message's author. The same label the To picker shows, sent by the
 * session's connection on each poll, never stored. An unnamed session reads exactly as it did.
 *
 * It is display only and not proof of who wrote: no tool takes a label, but Claude Code's comes from the session's
 * transcript (its latest `custom-title` line), which the session's own model can append to. So the server refuses a
 * label that reads as "You", the agent's mark stays beside every name, two sessions sharing a label say their agent
 * where it matters, and nothing routes or decides on one.
 *
 * Every row and thread reads one map, the list's `session_labels` (App puts each list read here), so a rename shows
 * everywhere at once and a session that ended keeps its name while the Inbox runs. The map has no prototype and is
 * read with `Object.hasOwn`, so a session id like "constructor" finds nothing.
 *
 * One name per session, the same ladder as the sidebar's (agents/model.ts `agentOwnName`): a name the person gave
 * the agent in the Inbox (agents/agentNames.ts), else the label its poll sends, else the title its host generated
 * (sessionTitles.ts). The poll's label is kept, so Reset name shows it as it is then.
 */
import { useSyncExternalStore } from 'react';
import { labelOf, type SessionLabels } from '@plannotator/ui/components/inbox-thread/reply';
import { agentNamesNow, onAgentNames } from './agents/agentNames';
import { onSessionTitles, sessionTitlesNow } from './sessionTitles';

/** The labels' type, `labelOf` and `shortLabel` are in ui with the recipient chip (inbox-thread/reply/recipients/sessionLabel.ts). */
export type { SessionLabels } from '@plannotator/ui/components/inbox-thread/reply';
export { labelOf, shortLabel } from '@plannotator/ui/components/inbox-thread/reply';

const EMPTY: SessionLabels = Object.freeze(Object.create(null) as Record<string, string>);
/** What the list read brought. */
let polled: SessionLabels = EMPTY;
/** `polled` with the given names over it: what every reader gets. */
let current: SessionLabels = EMPTY;
const listeners = new Set<() => void>();

function merge(): void {
  const names = agentNamesNow();
  const titles = sessionTitlesNow();
  const untitled = Object.keys(titles).filter((session) => !Object.hasOwn(polled, session));
  if (names.size === 0 && untitled.length === 0) {
    current = polled;
    return;
  }
  const out = Object.assign(Object.create(null), polled) as Record<string, string>;
  for (const session of untitled) out[session] = titles[session]!;
  for (const [id, name] of names) out[id] = name;
  current = Object.freeze(out);
}

const remerge = () => {
  merge();
  for (const listener of listeners) listener();
};
onAgentNames(remerge);
onSessionTitles(remerge);

/** The labels as a list read brought them; anything that is not a short string is dropped. Unchanged: no redraw. */
export function setSessionLabels(next: unknown): void {
  const clean = Object.create(null) as Record<string, string>;
  if (next && typeof next === 'object' && !Array.isArray(next)) {
    for (const [session, label] of Object.entries(next as Record<string, unknown>)) {
      if (typeof label === 'string' && label.trim()) clean[session] = label;
    }
  }
  const keys = Object.keys(clean);
  if (keys.length === Object.keys(polled).length && keys.every((key) => labelOf(polled, key) === clean[key])) return;
  polled = keys.length === 0 ? EMPTY : Object.freeze(clean);
  merge();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => current;

/** Its label is only the title its host made up: no name it chose or was given. */
export function titledOnly(session: string): boolean {
  return Object.hasOwn(sessionTitlesNow(), session) && !Object.hasOwn(polled, session) && !agentNamesNow().has(session);
}

/** The labels now, outside React. */
export function sessionLabelsNow(): SessionLabels {
  return current;
}

/** How many draws watch the labels (a list watches once, not once per row: RowSlot.tsx, RowAgents.tsx). */
export function sessionLabelsWatchersForTests(): number {
  return listeners.size;
}

/** The labels now, redrawn when a list read or a given name changes them. */
export function useSessionLabels(): SessionLabels {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * A named session's message author in words, the agent first as the head shows it (owner's decision on #2450,
 * 2026-11-04): `shown` for the hover, "Claude Code · Fix login redirect"; `spoken` for a screen reader, which
 * may skip the "·", "Claude Code (Fix login redirect)". Both carry the whole label.
 */
export function authorWithLabel(agent: string, label: string): { shown: string; spoken: string } {
  return { shown: `${agent} · ${label}`, spoken: `${agent} (${label})` };
}
