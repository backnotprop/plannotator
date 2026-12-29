/** The Priority ranking without the marks people and agents once put on threads: a mark counts for nothing. */
import { INBOX_PRIORITY_URGENCIES, type InboxListRow, type InboxRankedThread } from "./inbox-types";

/**
 * The ranking's order: urgency, then how much it blocks, then the longest waiting. A thread only the person added has no
 * urgency and sorts as medium, as an agent's `priority: true` does: under what is known to press, over what is known not to.
 */
export function compareRanked(a: InboxRankedThread, b: InboxRankedThread): number {
  const urgency = (r: InboxRankedThread) => (r.urgency ?? r.added ? INBOX_PRIORITY_URGENCIES.indexOf(r.urgency ?? "medium") : INBOX_PRIORITY_URGENCIES.length);
  return urgency(a) - urgency(b) || b.blocks.length - a.blocks.length || a.since.localeCompare(b.since) || a.thread_id.localeCompare(b.thread_id);
}

const isItem = (r: InboxRankedThread): boolean => r.urgency !== null || r.why !== null || r.by !== undefined || r.added !== undefined;

/** A ranking as another computer sent it: one before 0.29.54 lists marked threads too, sorted to the top. */
export function inboxRankingWithoutMarks(ranking: readonly InboxRankedThread[]): InboxRankedThread[] {
  return ranking
    .filter(isItem)
    .sort(compareRanked);
}

/** A row without its mark. `ranked`: the threads the ranking holds, since an older computer says it of a marked thread too; null where none was sent. */
export function inboxRowWithoutMark<R extends InboxListRow>(row: R, ranked: ReadonlySet<string> | null): R {
  const place = ranked ? ranked.has(row.thread_id) : row.ranked === true;
  if (row.priority == null && (row.ranked === true) === place) return row;
  const { ranked: _ranked, ...rest } = row;
  return { ...rest, ...(row.priority === undefined ? {} : { priority: null }), ...(place ? { ranked: true } : {}) } as R;
}
