/** Which rows of one group a frame draws: numbers in, numbers out. */
import { rowAt, type Range } from '../coordinator/VisibleRows';

/** Shares of a screen. Rows are kept this far past the view, topped up once a quarter of it is used, in the frame after the scroll; the scroll's own frame draws only when less than `LEAST` is left. */
const TOP_UP = 0.75;
/** Rows further than this from the view and its way go, or page keys would leave every row they pass drawn. */
const MOST = 3;
export const LEAST = 0.25;
/** The most rows one frame puts in beside the view: few while enough is ready, more when it is not. */
const FEW_ROWS = 0.25;
const MORE_ROWS = 0.75;

/** The rows of a view and `past` (shares of a screen) each side. */
export const span = (tops: Float64Array, from: number, to: number, past: number): Range => {
  const more = (to - from) * past;
  return to + more <= 0 || from - more >= tops[tops.length - 1]! ? { start: 0, end: 0 } : { start: rowAt(tops, from - more), end: rowAt(tops, to + more) + 1 };
};
export const covers = (had: Range, need: Range) => need.start === need.end || (had.start <= need.start && had.end >= need.end);
/** `range` and the rows of `also`, which touch it. */
export const both = (range: Range, also: Range | null): Range =>
  !also || covers(range, also) ? range : range.start === range.end ? also : { start: Math.min(range.start, also.start), end: Math.max(range.end, also.end) };
/** The rows of a view, and of the `way` a page key takes it. The same object while what is drawn is enough, and not far too much. */
export const wanted = (tops: Float64Array, from: number, to: number, had: Range, way: Range | null = null): Range => {
  const past = (by: number) => both(span(tops, from, to, by), way);
  const all = past(1);
  if (all.start === all.end) return had.start === had.end ? had : all;
  return had.end < tops.length && had.start < had.end && covers(had, past(TOP_UP)) && covers(past(MOST), had) ? had : all;
};
/** Of the rows wanted, those one frame draws: the view's first, then up to a share of a screen beside them. The rest is the next frame's. */
const share = (view: Range, had: Range, next: Range, most: number): Range => {
  if (next.start === next.end) return next;
  const joins = had.start < had.end && had.start <= view.end && had.end >= view.start;
  let start = joins ? Math.max(next.start, Math.min(had.start, view.start)) : view.start;
  let end = joins ? Math.min(next.end, Math.max(had.end, view.end)) : view.end;
  const kept = Math.max(0, Math.min(end, had.end) - Math.max(start, had.start));
  let left = Math.max(0, most - (end - start - kept));
  const down = Math.min(left, next.end - end);
  end += down;
  left -= down;
  start = Math.max(next.start, start - left);
  return start === next.start && end === next.end ? next : { start, end };
};

/** What this frame draws on the way to `next`. */
export const nextRange = (tops: Float64Array, from: number, to: number, had: Range, next: Range): Range => {
  const count = tops.length - 1;
  // A group past the view fills from the edge the view is nearer to.
  const view = from >= tops[count]! ? { start: count, end: count } : span(tops, from, to, 0);
  const screen = ((to - from) * count) / tops[count]!;
  return share(view, had, next, Math.ceil(screen * (covers(had, span(tops, from, to, 0.5)) ? FEW_ROWS : MORE_ROWS)));
};
