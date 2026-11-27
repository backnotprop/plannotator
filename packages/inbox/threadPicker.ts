/**
 * The `[[` thread picker's rules (issue #4102): typing `[[` and a letter in the reply box opens the threads whose
 * titles match, and a pick puts in the same thread mention a drag or "Mention in reply" puts in (replyMentions.tsx).
 * `#` is the tag picker's (hashtags.ts), so threads take `[[`, the way Obsidian, Notion and Roam link a page by title.
 *
 * Pure: where a trigger stands, how a title matches a query, and which threads a query offers in which order. The
 * hook and the list are in `useThreadPicker.tsx`.
 */
import { inboxHashtagMayFollow } from '@plannotator/core/inbox-types';

export interface ThreadTrigger {
  /** Index of the first `[` of the `[[`. */
  start: number;
  /** What was typed after `[[`, up to the caret (spaces kept). */
  query: string;
}

/** The longest query the list stays open for: a title is capped at 120, and a query past that is prose. */
export const THREAD_QUERY_MAX = 80;

/**
 * The `[[query` the caret is at the end of, or null. The `[[` starts a word (the text's start, whitespace, or the
 * opening punctuation a `#` tag may follow, so "(see [[Ship" opens it and "a[[b" does not), the query starts with a
 * letter in any script (so `[[1` and `[[ ` stay text), and it never crosses a line end or a `]`.
 */
export function findThreadTrigger(text: string, caret: number): ThreadTrigger | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('[[');
  if (open < 0) return null;
  const query = before.slice(open + 2);
  if (query.length === 0 || query.length > THREAD_QUERY_MAX) return null;
  if (!/^\p{L}/u.test(query) || /[\n\]]/.test(query) || query.includes('[')) return null;
  const prior = open > 0 ? before[open - 1]! : '';
  // A run of three brackets is not a trigger: its first `[` is where the run starts.
  if (prior === '[' || !inboxHashtagMayFollow(prior)) return null;
  return { start: open, query };
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * How well `title` matches `query`, or null when it does not: every letter of the query (spaces skipped, case
 * ignored) must appear in the title in order. Letters that land on a word's start or right after the last matched
 * one score more; letters scattered far apart score less, so "Release notes" beats "Fix the parser leak" for "rel".
 */
export function fuzzyTitleScore(title: string, query: string): number | null {
  const q = [...query.toLowerCase().replace(/\s+/g, '')];
  if (q.length === 0) return 0;
  const t = [...title.toLowerCase()];
  // The rightmost end of a match, found forwards, then walked back to the latest start: the tightest window ending there.
  let qi = 0;
  let end = -1;
  for (let i = 0; i < t.length && qi < q.length; i++) if (t[i] === q[qi]) (qi++, (end = i));
  if (qi < q.length) return null;
  let start = end;
  for (let i = end, k = q.length - 1; i >= 0 && k >= 0; i--) if (t[i] === q[k]) (k--, (start = i));
  let score = 0;
  let last = -2;
  for (let i = start, k = 0; i <= end && k < q.length; i++) {
    if (t[i] !== q[k]) continue;
    const wordStart = i === 0 || !isWordChar(t[i - 1]);
    score += 1 + (wordStart ? 8 : 0) + (i === last + 1 ? 5 : 0) + (i === 0 ? 3 : 0);
    last = i;
    k++;
  }
  // Gaps inside the window cost a little, and so does a long title.
  return score - (end - start + 1 - q.length) * 0.5 - t.length * 0.01;
}

/** A thread the picker can offer: what a mention needs and what its row shows. */
export interface PickableThread {
  id: string;
  title: string;
  project: string | null;
  /** The linked machine whose Inbox holds it; absent for this machine's own. */
  machine?: string;
  archived: boolean;
  /** ISO time of its latest activity. */
  at: string;
}

/** The list's groups, in their order: this project's open threads, other open threads, archived threads. */
export type ThreadPickGroup = 'here' | 'elsewhere' | 'archived';
const GROUP_ORDER: Record<ThreadPickGroup, number> = { here: 0, elsewhere: 1, archived: 2 };

export interface ThreadPick {
  thread: PickableThread;
  group: ThreadPickGroup;
  score: number;
}

/** The most rows the list shows. */
export const THREAD_PICKS_MAX = 50;

/**
 * The threads a query offers, in the list's order: by group, then best match, then newest. Never the thread being
 * replied in, a thread already mentioned in this reply, or the same thread twice.
 */
export function pickableThreads(
  threads: readonly PickableThread[],
  options: { query: string; replyThread: string; replyProject: string | null; mentioned: ReadonlySet<string> },
): ThreadPick[] {
  const seen = new Set<string>();
  const picks: ThreadPick[] = [];
  for (const thread of threads) {
    if (thread.id === options.replyThread || options.mentioned.has(thread.id) || seen.has(thread.id)) continue;
    seen.add(thread.id);
    const score = fuzzyTitleScore(thread.title, options.query);
    if (score === null) continue;
    const group: ThreadPickGroup = thread.archived ? 'archived' : options.replyProject !== null && thread.project === options.replyProject ? 'here' : 'elsewhere';
    picks.push({ thread, group, score });
  }
  picks.sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || b.score - a.score || b.thread.at.localeCompare(a.thread.at));
  return picks.slice(0, THREAD_PICKS_MAX);
}
