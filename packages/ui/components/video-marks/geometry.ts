import { INBOX_VIDEO_MARK_MAX_NUMBERS, type InboxVideoMark } from '@plannotator/core/inbox-types';

/** A place on a frame, as fractions of its width and height. */
export type Point = readonly [number, number];

const MAX_POINTS = INBOX_VIDEO_MARK_MAX_NUMBERS / 2;

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1e4) / 1e4;

/** Ramer–Douglas–Peucker, in pixels. */
function reduce(points: readonly Point[], epsilon: number): Point[] {
  const first = points[0];
  const last = points.at(-1);
  if (points.length < 3 || first === undefined || last === undefined) return [...points];
  const [ax, ay] = first;
  const [bx, by] = last;
  const length = Math.hypot(bx - ax, by - ay);
  let far = 0;
  let at = 0;
  points.slice(1, -1).forEach(([px, py], i) => {
    const d = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / length;
    if (d > far) {
      far = d;
      at = i + 1;
    }
  });
  if (far <= epsilon) return [first, last];
  return [...reduce(points.slice(0, at + 1), epsilon).slice(0, -1), ...reduce(points.slice(at), epsilon)];
}

function simplify(points: readonly Point[]): Point[] {
  let epsilon = 1;
  let kept = reduce(points, epsilon);
  while (kept.length > MAX_POINTS) {
    epsilon *= 2;
    kept = reduce(points, epsilon);
  }
  return kept;
}

/** An SVG path (or canvas walk) through x, y pairs. */
export function pathOf(points: readonly number[]): string {
  let d = '';
  for (let i = 0; i + 1 < points.length; i += 2) d += `${i === 0 ? 'M' : 'L'}${points[i]} ${points[i + 1]}`;
  return d;
}

/** Where a mark's bubble sits: a pin's point, or a line's top-right-most point. */
export function bubbleAt(mark: InboxVideoMark): { x: number; y: number } {
  if (mark.shape === 'pin') return { x: mark.x, y: mark.y };
  let best = { x: 0, y: 1 };
  for (let i = 0; i + 1 < mark.points.length; i += 2) {
    const x = mark.points[i] ?? 0;
    const y = mark.points[i + 1] ?? 1;
    if (x - y > best.x - best.y) best = { x, y };
  }
  return best;
}

/** The mark a gesture left: a pin at `from`, or the line through `points`, simplified at the size it was drawn. */
export function markOf(from: Point, points: readonly Point[] | undefined, size: { width: number; height: number }): InboxVideoMark {
  const pin: InboxVideoMark = { shape: 'pin', x: round(from[0]), y: round(from[1]) };
  if (points === undefined) return pin;
  const kept = simplify(points.map(([x, y]) => [x * size.width, y * size.height] as const)).flatMap(([x, y]) => [round(x / size.width), round(y / size.height)]);
  return kept.length >= 4 ? { shape: 'path', points: kept } : pin;
}

/** The outline of the area between two corners, closed: a line every reader of a mark already draws. */
export function areaOf(from: Point, to: Point): number[] {
  const [left, right] = [Math.min(from[0], to[0]), Math.max(from[0], to[0])].map(round) as [number, number];
  const [top, bottom] = [Math.min(from[1], to[1]), Math.max(from[1], to[1])].map(round) as [number, number];
  return [left, top, right, top, right, bottom, left, bottom, left, top];
}
