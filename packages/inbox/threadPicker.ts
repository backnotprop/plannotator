/**
 * The `[[` thread picker's rules (issue #4102): typing `[[` and a letter in the reply box opens the threads whose
 * titles match, and a pick puts in the same thread mention a drag or "Mention in reply" puts in (replyMentions.tsx).
 * `#` is the tag picker's (hashtags.ts), so threads take `[[`, the way Obsidian, Notion and Roam link a page by title.
 *
 * Pure: where a trigger stands, how a title matches a query, and which threads a query offers in which order. The
 * hook is `useThreadPicker.ts`, the list `components/ThreadPickerMenu.tsx`.
 */
import { INBOX_REPLY_MENTIONS_MAX } from '@plannotator/core/inbox-thread-mention';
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

/**
 * The trigger in a reply that already holds `standing` mentions: none once it holds INBOX_REPLY_MENTIONS_MAX (core
 * keeps no more, so a pick could not stand), and none inside a mention's label (a title can hold a `[[`; those are
 * the mention's words, never a query).
 */
export function replyThreadTrigger(text: string, caret: number, standing: readonly { at: number; label: string }[]): ThreadTrigger | null {
  const found = findThreadTrigger(text, caret);
  if (!found || standing.length >= INBOX_REPLY_MENTIONS_MAX) return null;
  const end = found.start + 2 + found.query.length;
  return standing.some((m) => found.start < m.at + m.label.length && end > m.at) ? null : found;
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * How well `title` matches `query`, or null when it does not: every letter of the query (spaces skipped, case
 * ignored) must appear in the title in order. Letters that land on a word's start or right after the last matched
 * one score more; letters scattered far apart score less, so "Release notes" beats "Fix the parser leak" for "rel".
 * The best match counts, of those that start at the query's first letter's first place or at any word start, so
 * "rel" in "Prerelease Release" scores the word "Release", not the "rel" inside "Prerelease".
 */
export function fuzzyTitleScore(title: string, query: string): number | null {
  const q = [...query.toLowerCase().replace(/\s+/g, '')];
  if (q.length === 0) return 0;
  const t = [...title.toLowerCase()];
  let best: number | null = null;
  let tried = false;
  for (let from = 0; from < t.length; from++) {
    if (t[from] !== q[0]) continue;
    if (tried && !startsWord(t, from)) continue;
    tried = true;
    const score = matchFrom(t, q, from);
    // A later start has fewer letters after it: if this one cannot hold the whole query, none can.
    if (score === null) break;
    if (best === null || score > best) best = score;
  }
  return best;
}

const startsWord = (t: readonly string[], i: number) => i === 0 || !isWordChar(t[i - 1]);

/** The query matched in the title from `from` (where its first letter is), letter by letter, scored; null if it runs out. */
function matchFrom(t: readonly string[], q: readonly string[], from: number): number | null {
  let score = 0;
  let last = -2;
  let end = from;
  for (let i = from, k = 0; k < q.length; i++) {
    if (i >= t.length) return null;
    if (t[i] !== q[k]) continue;
    score += 1 + (startsWord(t, i) ? 8 : 0) + (i === last + 1 ? 5 : 0) + (i === 0 ? 3 : 0);
    last = i;
    end = i;
    k++;
  }
  // Gaps inside the match cost a little, and so does a long title.
  return score - (end - from + 1 - q.length) * 0.5 - t.length * 0.01;
}

/** A thread the picker can offer: what a mention needs and what its row shows. */
export interface PickableThread {
  id: string;
  title: string;
  /** The project's name, for the row's words. */
  project: string | null;
  /** The project's id: what "this project" is grouped by (two projects can share a name). */
  projectId: string | null;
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

/** Its latest activity as a number, so machines that write the time differently still sort right (unreadable: oldest). */
const timeOf = (thread: PickableThread) => Date.parse(thread.at) || 0;

/** The most rows the list shows. */
export const THREAD_PICKS_MAX = 50;

/**
 * The threads a query offers, in the list's order: by group, then best match, then newest. Never the thread being
 * replied in, a thread already mentioned in this reply, or the same thread twice.
 */
export function pickableThreads(
  threads: readonly PickableThread[],
  options: { query: string; replyThread: string; replyProjectId: string | null; mentioned: ReadonlySet<string> },
): ThreadPick[] {
  const seen = new Set<string>();
  const picks: ThreadPick[] = [];
  for (const thread of threads) {
    if (thread.id === options.replyThread || options.mentioned.has(thread.id) || seen.has(thread.id)) continue;
    seen.add(thread.id);
    const score = fuzzyTitleScore(thread.title, options.query);
    if (score === null) continue;
    const group: ThreadPickGroup = thread.archived ? 'archived' : options.replyProjectId !== null && thread.projectId === options.replyProjectId ? 'here' : 'elsewhere';
    picks.push({ thread, group, score });
  }
  picks.sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || b.score - a.score || timeOf(b.thread) - timeOf(a.thread));
  return picks.slice(0, THREAD_PICKS_MAX);
}
