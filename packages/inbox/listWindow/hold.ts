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
  /** What a row that comes back is known by. */
  hangs: Hangs | null;
  /** The topmost row that came back there: wherever the held row leaves it, never above the view. */
  shows?: string;
}
/** The nearest row above the view that stayed (null: none did), and the rows in view taken out under it since: one that comes back there shows. */
export interface Hangs {
  id: string | null;
  out: readonly string[];
}

/**
 * The row the rows in view stay by: the topmost that kept its order, at its place. Rows before it that only jumped up the
 * list change nothing. Were some taken out, the next row comes to the first one's place: by the row right above the view
 * when that one stayed, never by one further up, or whatever else left in between would pull unseen rows past the view.
 * The first in view cut by the view's top (`cut`) and gone with the one under it: that one's place, or the next row would
 * come up cut too, unseen.
 * `fits`: that the row at an index would still show at the cut one's place; one that would not stays where it is.
 * `first` and `end`: the rows in view, as places in `before`; `hangs`: what an earlier change left the view by, held only
 * when a row taken out under it comes back. Null: no row kept its order.
 */
export function rowToHold(before: readonly string[], after: ReadonlyMap<string, number>, first: number, end: number, { cut = false, fits = (_index: number): boolean => true, hangs = null as Hangs | null } = {}): Held | null {
  const kept = keptOrder(before, after);
  const at = (index: number, place = index, by: Hangs | null = null): Held => ({ index, place, hangs: by });
  let next = first;
  while (next < before.length && !kept(next)) next++;
  const hung = hangs?.id ? before.indexOf(hangs.id) : -1;
  if (hangs && (hangs.id === null ? next < before.length : hung >= 0 && kept(hung))) {
    const stay = hangs.id === null ? next : hung;
    const [from, to] = [hangs.id === null ? -1 : after.get(hangs.id)!, next < before.length ? after.get(before[next]!)! : Infinity];
    const back = hangs.out.filter((id) => after.get(id)! > from && after.get(id)! < to);
    if (back.length) {
      const shows = back.reduce((top, id) => (after.get(id)! < after.get(top)! ? id : top));
      return { ...at(stay, stay, { id: hangs.id, out: hangs.out.filter((id) => !back.includes(id)) }), shows };
    }
  }
  if (next === first) return at(first, first, hangs);
  const place = next < end ? after.get(before[next]!)! : -1;
  const out: number[] = [];
  for (let i = first; i < Math.min(next, end); i++) if ((after.get(before[i]!) ?? Infinity) > place) out.push(i);
  if (!out.length) return at(next);
  let last = first - 1;
  while (last >= 0 && !kept(last)) last--;
  const id = last < 0 ? null : before[last]!;
  const by: Hangs = { id, out: [...(hangs?.id === id ? hangs.out : []), ...out.map((i) => before[i]!)] };
  const under = cut && out[0] === first ? out[1] : undefined;
  if (under !== undefined && next < before.length) return at(next, under, by);
  if (cut && out[0] === first && next < end && !fits(next)) return at(next, next, by);
  if (first > 0 && last === first - 1) return at(last, last, by);
  if (next < before.length) return at(next, out[0], by);
  return last < 0 ? null : at(last, last, by);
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
