/**
 * The "to" list's ended sessions fold behind one quiet line ("12 ended", its arrow at the right end), so a thread a
 * daily routine wakes in a new session each day lists who is working, not thirty "ended" rows. Nothing is lost: the
 * line opens them in place. An ended row that is chosen stays out of the fold (the chip names it). One rule for a
 * computer's list and a phone's sheet.
 */
import type { RecipientRow } from '../types';

export interface EndedFold {
  /** The rows to draw, the folded ones left out while closed. */
  rows: RecipientRow[];
  /** How many rows the line holds. */
  count: number;
  /** The row the line is drawn before (its index in `rows`), or `rows.length` for the end. */
  at: number;
}

/** Fold when more than this many rows would say "ended": one or two read fine as rows. */
const FOLD_FROM = 3;

export function endedFold(rows: readonly RecipientRow[], chosen: readonly string[], open: boolean): EndedFold {
  const folded = (row: RecipientRow) => row.state === 'ended' && !row.adds && !row.start && !chosen.includes(row.session);
  const count = rows.filter(folded).length;
  if (count < FOLD_FROM) return { rows: [...rows], count: 0, at: -1 };
  const first = rows.findIndex(folded);
  const shown = open ? [...rows] : rows.filter((row) => !folded(row));
  // The line stands where the first ended row stood (every row before it is drawn either way); open, the rows follow it.
  return { rows: shown, count, at: first };
}
