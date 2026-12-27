/**
 * Claude Code's "You should know" notes in the open thread (issue #6574; core inbox-side-notes.ts): which are new, where
 * each is drawn, and what is said when one comes. The line itself: parts/SideNoteLine.tsx.
 */
import { useCallback, useMemo, type RefObject } from 'react';
import { inboxSideNotesOf, type InboxSideNote } from '@plannotator/core/inbox-folding';
import { isInboxId, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { NO_IDS } from './helpers';

/** The thread's notes, and those new since the look (`boundary`); none are while a reply is on its way, which is a look. */
export function useSideNotes(messages: readonly InboxMessageWire[], boundary: number | null, sending: boolean): { sideNotes: readonly InboxSideNote[]; newNotes: ReadonlySet<string> } {
  const sideNotes = inboxSideNotesOf(messages);
  const newNotes = useMemo<ReadonlySet<string>>(() => (boundary === null || sending ? NO_IDS : new Set(sideNotes.filter((note) => note.seq > boundary).map((note) => note.id))), [sideNotes, boundary, sending]);
  return { sideNotes, newNotes };
}

/** What a new thing is drawn as (a message's article, else a note's line), and everything new at the open. */
export function useDrawnNews(bodyRef: RefObject<HTMLElement | null>, article: (id: string) => HTMLElement | null, fresh: ReadonlySet<string>, newNotes: ReadonlySet<string>) {
  // A message not drawn is looked up nowhere: a scroll asks this of every new one.
  const drawnNew = useCallback((id: string) => article(id) ?? (isInboxId('msg', id) ? null : (bodyRef.current?.querySelector<HTMLElement>(`[data-side-note="${CSS.escape(id)}"]`) ?? null)), [bodyRef, article]);
  const newAtOpen = useMemo(() => (newNotes.size > 0 ? new Set([...fresh, ...newNotes]) : fresh), [fresh, newNotes]);
  return { drawnNew, newAtOpen };
}

/** What just came: the id of the first of the agents' messages and notes, and the words the live region says. Null: nothing. */
export function newsOf(messages: readonly InboxMessageWire[], notes: readonly InboxSideNote[], nameOf: (message: InboxMessageWire) => string): { first: string; words: string } | null {
  const [first] = [...messages, ...notes].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (!first) return null;
  // Its questions come in records of their own, which can be drawn after it: its text says at once that it asks.
  const asks = messages.some((m) => (m.questions ? m.questions.some((q) => q.state === 'open') : parseInboxQuestionBlocks(m.body).length > 0)) ? ', with a question' : '';
  const said = messages.length === 1 ? [`New message from ${nameOf(messages[0]!)}${asks}`] : messages.length > 1 ? [`${messages.length} new messages${asks}`] : [];
  return { first: first.id, words: [...said, ...notes.map((note) => `New note. ${note.label}: ${note.line}`)].join('. ') };
}
