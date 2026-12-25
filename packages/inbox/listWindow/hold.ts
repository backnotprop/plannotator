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

/** The row that is held, and the row whose old place it takes: its own, or the first one's that was taken out. */
export interface Held {
  index: number;
  place: number;
  /** It is the row right above the view: what comes back between the two comes into view. */
  above: boolean;
}

/**
 * The row the rows in view stay by: the topmost that kept its order, at its place. Rows before it that only jumped up the
 * list change nothing. Were some taken out, the next row comes to the first one's place: by the row right above the view
 * when that one stayed, never by one further up, or whatever else left in between would pull unseen rows past the view.
 * The first in view cut by the view's top (`cut`) and gone with the one under it: that one's place, or the next row would
 * come up cut too, unseen.
 * `first` and `end`: the rows in view, as places in `before`; `hung`: the row right above it an earlier change left the
 * view by (-1: none). Null: no row kept its order.
 */
export function rowToHold(before: readonly string[], after: ReadonlyMap<string, number>, first: number, end: number, { cut = false, hung = -1 } = {}): Held | null {
  const kept = keptOrder(before, after);
  const at = (index: number, place = index, above = false): Held => ({ index, place, above });
  if (hung >= 0 && kept(hung)) return at(hung, hung, true);
  let next = first;
  while (next < before.length && !kept(next)) next++;
  if (next === first) return at(first);
  const place = next < end ? after.get(before[next]!)! : -1;
  const out: number[] = [];
  for (let i = first; i < Math.min(next, end); i++) if ((after.get(before[i]!) ?? Infinity) > place) out.push(i);
  if (!out.length) return at(next);
  const under = cut && out[0] === first ? out[1] : undefined;
  if (under !== undefined && next < before.length) return at(next, under);
  if (first > 0 && kept(first - 1)) return at(first - 1, first - 1, true);
  if (next < before.length) return at(next, out[0]);
  let last = first - 1;
  while (last >= 0 && !kept(last)) last--;
  return last < 0 ? null : at(last);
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
