/** The rows in view and their tops, from the view's top, in the list's order. */
export type RowTops = readonly { id: string; y: number }[];

const FEW = 3;

/** How far the rows moved: what most of them share. On a tie, or with few rows in view, the topmost one that stayed. */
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

/** What a change keeps in place: an end of the list, the rows in view as most of them moved, one row at its place, or the rows above the person's own change. */
export type Hold = 'top' | 'end' | 'rows' | { id: string; y: number } | { above: RowTops };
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
  /** The rows above the place in view where the person's own act took a row out or put one back: the next row comes to that place. */
  above: RowTops | null;
  /** Show, news straight in, or Refresh under the mouse. */
  keepsRows: boolean;
}
/** The first that applies, chosen once for all the passes of a change. */
export function holdOf({ had, otherView, covered, turned, opened, atTop, drawsEnd, above, keepsRows }: HoldAsk): Hold {
  if (otherView) return 'top';
  if (had) return had;
  if (covered && !atTop) return 'rows';
  if (opened && !(atTop && opened.stays)) return { id: opened.id, y: opened.y };
  if (atTop && !keepsRows) return 'top';
  if (above) return { above };
  if (drawsEnd && !turned) return 'end';
  return 'rows';
}
