/** The rows in view and their tops, from the view's top, in the list's order. */
export type RowTops = readonly { id: string; y: number }[];

const FEW = 3;

/** Reviews (pulls/HoldRowsOnBar.tsx), every row in the page: how far the rows moved, what most of them share. On a tie, or with few rows in view, the topmost one that stayed. */
export function sharedShift(before: RowTops, yOf: (id: string) => number | undefined): number {
  const votes = new Map<number, { n: number; by: number }>();
  for (const { id, y } of before) {
    const next = yOf(id);
    if (next === undefined) continue;
    const vote = votes.get(Math.round(next - y));
    if (vote) vote.n++;
    else votes.set(Math.round(next - y), { n: 1, by: next - y });
  }
  let best: { n: number; by: number } | null = null;
  for (const vote of votes.values()) if (!best || (vote.n > best.n && before.length > FEW)) best = vote;
  return best?.by ?? 0;
}

/**
 * Which rows of `before` kept their order among each other in `after`: the most that still follow one another, over the
 * whole list. A row that left, came back or jumped elsewhere is not one of them, whoever did it.
 */
export function keptOrder(before: readonly string[], after: ReadonlyMap<string, number>): (index: number) => boolean {
  const kept = new Uint8Array(before.length);
  /** The last row of the best run of each length, and the row before each. */
  const ends: number[] = [];
  const from = new Int32Array(before.length).fill(-1);
  const to = before.map((id) => after.get(id) ?? -1);
  for (let i = 0; i < to.length; i++) {
    const at = to[i]!;
    if (at < 0) continue;
    let low = 0;
    let high = ends.length;
    if (high && to[ends[high - 1]!]! < at) low = high;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (to[ends[mid]!]! < at) low = mid + 1;
      else high = mid;
    }
    if (low) from[i] = ends[low - 1]!;
    ends[low] = i;
  }
  for (let i = ends.length ? ends[ends.length - 1]! : -1; i >= 0; i = from[i]!) kept[i] = 1;
  return (index) => kept[index] === 1;
}

/**
 * The row the rows in view stay by: the topmost that kept its order. When the first in view was taken out, the nearest
 * above the view, so the next row comes up; when it only jumped up the list, the next one in view, so nothing else moves.
 * `first` and `end`: the rows in view, as places in `before`; `hung`: the row above it an earlier change left the view
 * by (-1: none), kept so what comes back comes into view. Null: none kept its order.
 */
export function rowToHold(before: readonly string[], after: ReadonlyMap<string, number>, first: number, end: number, hung = -1): { index: number; above: boolean } | null {
  const kept = keptOrder(before, after);
  if (hung >= 0 && kept(hung)) return { index: hung, above: true };
  let top = first;
  while (top < end && !kept(top)) top++;
  let above = first - 1;
  while (above >= 0 && !kept(above)) above--;
  const inView = top < end ? { index: top, above: false } : null;
  const over = above >= 0 ? { index: above, above: true } : null;
  if (!inView || !over) return inView ?? over;
  const place = after.get(before[above]!)!;
  const takenOut = before.slice(first, top).some((id) => (after.get(id) ?? Infinity) > place);
  return takenOut ? over : inView;
}

/** What a change keeps in place: an end of the list, the rows in view (`rowToHold`), or one row at its place. */
export type Hold = 'top' | 'end' | 'rows' | { id: string; y: number };
export interface HoldAsk {
  /** What the change held before another joined it: one waiting for its rows' final shape. */
  had: Hold | null;
  /** Another view, project or typed words. */
  otherView: boolean;
  /** Back from a page over the list. */
  covered: boolean;
  /** A thread was opened or closed beside the list. */
  turned: boolean;
  /** Its row, when it was in view; `stays`: still in view with the list at its top. */
  opened: { id: string; y: number; stays: boolean } | null;
  atTop: boolean;
  /** At the end, and only drawing: rows measured for the first time there would push the last one down. News keeps the rows. */
  drawsEnd: boolean;
  /** Show, news straight in, or Refresh under the mouse. */
  keepsRows: boolean;
}
/** The first that applies, chosen once for all the passes of a change. */
export function holdOf({ had, otherView, covered, turned, opened, atTop, drawsEnd, keepsRows }: HoldAsk): Hold {
  if (otherView) return 'top';
  if (had) return had;
  if (covered && !atTop) return 'rows';
  if (opened && !(atTop && opened.stays)) return { id: opened.id, y: opened.y };
  if (atTop && !keepsRows) return 'top';
  if (drawsEnd && !turned) return 'end';
  return 'rows';
}
