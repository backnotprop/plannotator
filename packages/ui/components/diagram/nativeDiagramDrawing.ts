import notices from '@plannotator/diagrams/notices';
import type { DiagramPart, DiagramReference, renderDiagram } from '@plannotator/diagrams';
import type { ScreenRect } from '../../utils/diagram-projection';
import type { Viewport } from './useDiagramViewport';

export type NativeDiagramDrawing = Awaited<ReturnType<typeof renderDiagram>>;
export type NativeDiagramFileReference = Extract<DiagramReference, { kind: 'file' }>;

export interface NativeDiagramAnchor {
  kind: DiagramPart['kind'];
  id: string;
  title: string;
  /** Fractions of the part's measured bounds, preserved across layout changes. */
  x: number;
  y: number;
}

export interface NativeDiagramComment {
  id: string;
  text: string;
  anchor: NativeDiagramAnchor;
  number?: number;
}

export function partKey(part: Pick<DiagramPart, 'kind' | 'id'>): string {
  return JSON.stringify([part.kind, part.id]);
}

export function screenRect(part: DiagramPart, view: Viewport): ScreenRect {
  return { left: view.x + part.x * view.scale, top: view.y + part.y * view.scale, width: part.w * view.scale, height: part.h * view.scale };
}

export function anchorOnPart(part: DiagramPart, client?: { clientX: number; clientY: number }, bounds?: DOMRect): NativeDiagramAnchor {
  const fraction = (offset: number, length: number) => length > 0 ? Math.max(0, Math.min(1, offset / length)) : 0.5;
  return {
    kind: part.kind, id: part.id, title: part.title,
    x: bounds && client ? fraction(client.clientX - bounds.left, bounds.width) : 0.5,
    y: bounds && client ? fraction(client.clientY - bounds.top, bounds.height) : 0.5,
  };
}

const SVG = 'http://www.w3.org/2000/svg';
const LAYERS = { group: 0, link: 1, panel: 2, section: 3 } as const;

/** The renderer output is an inert SVG image. Only measured hit geometry is mounted in the host DOM. */
export function reviewSvg(drawing: NativeDiagramDrawing, imageUrl: string): SVGSVGElement {
  const root = document.createElementNS(SVG, 'svg');
  root.setAttribute('viewBox', `0 0 ${drawing.width} ${drawing.height}`);
  root.setAttribute('aria-hidden', 'true');
  const metadata = document.createElementNS(SVG, 'metadata');
  metadata.textContent = notices;
  root.appendChild(metadata);
  const image = document.createElementNS(SVG, 'image');
  image.setAttribute('href', imageUrl);
  image.setAttribute('width', String(drawing.width));
  image.setAttribute('height', String(drawing.height));
  root.appendChild(image);

  const ordered = drawing.parts.map((part, index) => ({ part, index })).sort((a, b) =>
    LAYERS[a.part.kind] - LAYERS[b.part.kind] || b.part.w * b.part.h - a.part.w * a.part.h);
  for (const { part, index } of ordered) {
    const group = document.createElementNS(SVG, 'g');
    group.setAttribute('data-native-hit', String(index));
    if (part.kind === 'link' && part.points?.length) {
      const target = document.createElementNS(SVG, 'polyline');
      target.setAttribute('points', part.points.map(p => p.join(',')).join(' '));
      target.setAttribute('fill', 'none');
      target.setAttribute('stroke', 'transparent');
      target.setAttribute('stroke-width', '14');
      target.setAttribute('pointer-events', 'stroke');
      target.setAttribute('vector-effect', 'non-scaling-stroke');
      group.appendChild(target);
    }
    const box = part.kind === 'link' && part.points?.length ? part.labelBox : part;
    if (box) {
      const target = document.createElementNS(SVG, 'rect');
      for (const [name, value] of Object.entries({ x: box.x, y: box.y, width: box.w, height: box.h, rx: 4 })) {
        target.setAttribute(name, String(value));
      }
      target.setAttribute('fill', 'transparent');
      group.appendChild(target);
    }
    root.appendChild(group);
  }
  return root;
}

/** What a note about the part must leave visible: a connection's label (its line is long and thin), else the part. */
export function partFace(part: DiagramPart, view: Viewport): ScreenRect {
  return screenRect(part.kind === 'link' && part.labelBox ? { ...part, ...part.labelBox } : part, view);
}

/** A pin is drawn this many pixels wide and tall, centred on its point. */
export const PIN_SIZE = 25;

/**
 * Where a part's pin sits on screen: just outside its top-right corner, so it never covers the part's words
 * (a panel's title starts at the left, a tile's words are centred). It clears the reference badge drawn above a
 * small part's right end. A connection's pin sits right of its label, or on the middle of its line.
 */
export function pinPoint(part: DiagramPart, view: Viewport): { x: number; y: number } {
  if (part.kind === 'link') {
    if (part.labelBox) {
      const label = screenRect({ ...part, ...part.labelBox }, view);
      return { x: label.left + label.width + PIN_SIZE / 2 + 2, y: label.top + label.height / 2 };
    }
    const points = part.points ?? [];
    const middle = points[Math.floor(points.length / 2)];
    if (middle) return { x: view.x + middle[0] * view.scale, y: view.y + middle[1] * view.scale };
  }
  // At most 2 px of the pin lie over the part: its rounded corner, where nothing is written.
  const box = screenRect(part, view);
  return { x: box.left + box.width + PIN_SIZE / 2 - 2, y: box.top - PIN_SIZE / 2 + 2 };
}

/** The frame the pins are drawn in, px. */
export interface PinFrame {
  readonly width: number;
  readonly height: number;
}

/** A pin may lie this far over its part's edge: the stroke and the rounded corner, where nothing is written. */
const PIN_RIM = 3;
const PIN_STEP = PIN_SIZE + 2;

/** Where a part's words can be: a connection's label (none for an unlabelled line), else the part less its rim. */
function partWords(part: DiagramPart, view: Viewport): ScreenRect | null {
  const face = partFace(part, view);
  if (part.kind === 'link') return part.labelBox ? face : null;
  return { left: face.left + PIN_RIM, top: face.top + PIN_RIM, width: face.width - PIN_RIM * 2, height: face.height - PIN_RIM * 2 };
}

function pinCovers(x: number, y: number, box: ScreenRect | null): boolean {
  return !!box && x + PIN_SIZE / 2 > box.left && x - PIN_SIZE / 2 < box.left + box.width &&
    y + PIN_SIZE / 2 > box.top && y - PIN_SIZE / 2 < box.top + box.height;
}

type Point = { x: number; y: number };
/** One way a part's pins stack: `perLine` pins `step` apart from `origin`, then the next line `wrap` further on. */
interface PinStack { origin: Point; step: Point; wrap: Point; perLine: number }
/** Pin `i` of a stack: pin 1 at `origin`, so a new comment adds a pin at the far end and moves none of the others. */
const stackSpot = (s: PinStack, i: number): Point => {
  const line = Math.floor(i / s.perLine), k = i % s.perLine;
  return { x: s.origin.x + k * s.step.x + line * s.wrap.x, y: s.origin.y + k * s.step.y + line * s.wrap.y };
};

/**
 * The ways one part's pins can stack, preferred first. Every spot is off the part's words, and none depends on where
 * the part is on screen, so a stack moves with its part. A panel or tile: a row along its top edge leftward from the
 * top-right corner, as many as its width holds, then more rows above; else down its right side from that corner, down
 * its left side, or a row under it. A connection: a row rightward from its label (or line), else leftward from the
 * label. Pin 1 is at the stack's start, so the row above and the right side share it.
 */
function pinStacks(part: DiagramPart, view: Viewport): PinStack[] {
  const corner = pinPoint(part, view);
  const face = partFace(part, view);
  if (part.kind === 'link') {
    const before = part.labelBox ? { x: face.left - PIN_SIZE / 2 - 2, y: corner.y } : corner;
    return [
      { origin: corner, step: { x: PIN_STEP, y: 0 }, wrap: { x: 0, y: PIN_STEP }, perLine: 3 },
      { origin: before, step: { x: -PIN_STEP, y: 0 }, wrap: { x: 0, y: PIN_STEP }, perLine: 3 },
    ];
  }
  // As many as the part's width (or height) holds, and at least two.
  const across = Math.max(2, Math.ceil((face.width + PIN_SIZE / 2) / PIN_STEP));
  const down = Math.max(2, Math.ceil((face.height + PIN_SIZE / 2) / PIN_STEP));
  const beside = PIN_SIZE / 2 - 2;
  return [
    { origin: corner, step: { x: -PIN_STEP, y: 0 }, wrap: { x: 0, y: -PIN_STEP }, perLine: across },
    { origin: corner, step: { x: 0, y: PIN_STEP }, wrap: { x: PIN_STEP, y: 0 }, perLine: down },
    { origin: { x: face.left - beside, y: corner.y }, step: { x: 0, y: PIN_STEP }, wrap: { x: -PIN_STEP, y: 0 }, perLine: down },
    { origin: { x: corner.x, y: face.top + face.height + beside }, step: { x: -PIN_STEP, y: 0 }, wrap: { x: 0, y: PIN_STEP }, perLine: across },
  ];
}

const within = (a: DiagramPart, b: DiagramPart) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
function overlapArea(a: ScreenRect, b: ScreenRect): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}
/**
 * A group's title band: from its top down to its highest member, less the rim. Its words are its title; the rest of
 * a group is its members, so only the band counts.
 */
function groupTitleBand(group: DiagramPart, parts: ReadonlyMap<string, DiagramPart>, view: Viewport): ScreenRect | null {
  let top = Infinity;
  for (const p of parts.values()) if (p !== group && p.kind !== 'link' && within(p, group)) top = Math.min(top, p.y);
  if (!Number.isFinite(top) || top <= group.y) return null;
  const band = screenRect({ ...group, h: top - group.y }, view);
  return { left: band.left + PIN_RIM, top: band.top + PIN_RIM, width: band.width - PIN_RIM * 2, height: Math.max(0, band.height - PIN_RIM * 2) };
}

/**
 * The words of the parts a pin of `part` could be mistaken for: not a part inside it or around it, and of a group
 * only its title band (the band of a group around `part` counts too: a pin there reads as the group's).
 */
export function othersWords(part: DiagramPart, parts: ReadonlyMap<string, DiagramPart>, view: Viewport): ScreenRect[] {
  const out: ScreenRect[] = [];
  for (const other of parts.values()) {
    if (other === part) continue;
    if (other.kind === 'group') {
      const band = groupTitleBand(other, parts, view);
      if (band) out.push(band);
      continue;
    }
    if (other.kind !== 'link' && part.kind !== 'link' && (within(other, part) || within(part, other))) continue;
    const words = partWords(other, view);
    if (words) out.push(words);
  }
  return out;
}

/** How far to move a run of centres from `min` to `max` so that it lies within [lo, hi]; the low end wins if it cannot. */
function shiftInto(min: number, max: number, lo: number, hi: number): number {
  let shift = 0;
  if (max > hi) shift = hi - max;
  if (min + shift < lo) shift = lo - min;
  return shift;
}

/**
 * One pin per comment. A part's pins stack together (`pinStacks`) in the order of their numbers, pin 1 at the stack's
 * start. Which stack a part uses is judged where the stacks stand beside their parts, so it follows the drawing and
 * the zoom, never the pan: of the stacks that stay off the part's words and apart from earlier parts' pins, the one
 * over the fewest of the other parts' words (`othersWords`), then the preferred one. With none, each pin takes the
 * nearest free spot of any stack. Then, in a frame of a known size, the stack of a part that shows in it slides as one
 * just far enough to lie inside. So while the drawing pans, a pin moves with its part or stands at the frame's edge,
 * never more than the pan step. The cost: two parts whose stacks the same edge holds can have their pins meet there.
 */
export function placeCommentPins(comments: readonly NativeDiagramComment[], parts: ReadonlyMap<string, DiagramPart>, view: Viewport, frame?: PinFrame) {
  type Pin = { comment: NativeDiagramComment; index: number; part: DiagramPart; x: number; y: number };
  const placed: Pin[] = [];
  // Where earlier parts' pins stand beside their parts: a stack is chosen against these, so panning cannot change it.
  const natural: Point[] = [];
  const clear = (s: Point) => natural.every(q => boxApart(s, q));
  const boxApart = (a: Point, b: Point) => Math.abs(a.x - b.x) >= PIN_SIZE + 1 || Math.abs(a.y - b.y) >= PIN_SIZE + 1;
  const groups = new Map<string, { part: DiagramPart; members: { comment: NativeDiagramComment; index: number }[] }>();
  comments.forEach((comment, index) => {
    const key = partKey(comment.anchor);
    const part = parts.get(key);
    if (!part) return;
    const group = groups.get(key) ?? { part, members: [] };
    group.members.push({ comment, index });
    groups.set(key, group);
  });
  // Half a pin, and 2 px more so its shadow is not cut at the frame's edge.
  const half = PIN_SIZE / 2 + 2;
  const numberOf = (m: { comment: NativeDiagramComment; index: number }) => m.comment.number ?? m.index + 1;
  for (const { part, members } of groups.values()) {
    members.sort((a, b) => numberOf(a) - numberOf(b));
    const face = partFace(part, view);
    const shows = !!frame && frame.width > 0 && frame.height > 0 && face.left < frame.width && face.left + face.width > 0 &&
      face.top < frame.height && face.top + face.height > 0;
    const words = partWords(part, view);
    const good = (s: Point, mine: readonly Point[]) => clear(s) && mine.every(o => boxApart(s, o)) && !pinCovers(s.x, s.y, words);
    // A stack over fewer of the other parts' words goes first, so a pin is not read as a neighbour's.
    const others = othersWords(part, parts, view);
    const box = (s: Point): ScreenRect => ({ left: s.x - PIN_SIZE / 2, top: s.y - PIN_SIZE / 2, width: PIN_SIZE, height: PIN_SIZE });
    const covered = (run: Point[]) => Math.round(run.reduce((sum, s) => sum + others.reduce((area, w) => area + overlapArea(box(s), w), 0), 0));
    const ranked = pinStacks(part, view).map((stack, order) => ({ stack, order, run: members.map((_, i) => stackSpot(stack, i)) }))
      .map(r => ({ ...r, cost: covered(r.run) })).sort((a, b) => a.cost - b.cost || a.order - b.order);
    let spots = ranked.find(r => r.run.every((s, i) => good(s, r.run.slice(0, i))))?.run;
    if (!spots) {
      // A crowded spot: pin by pin, the nearest spot of any stack that is free (or only apart from the others).
      const candidates: Point[] = [];
      for (let i = 0; i < members.length + 8; i++) for (const r of ranked) candidates.push(stackSpot(r.stack, i));
      const mine: Point[] = [];
      for (let m = 0; m < members.length; m++) {
        let spot = candidates.find(s => good(s, mine)) ?? candidates.find(s => clear(s) && mine.every(o => boxApart(s, o)));
        // Every spot taken: step along the row until it is free (this always ends).
        for (let k = 1; !spot; k++) {
          const s = { x: candidates[0].x + Math.ceil(k / 2) * PIN_STEP * (k % 2 ? 1 : -1), y: candidates[0].y };
          if (clear(s) && mine.every(o => boxApart(s, o))) spot = s;
        }
        mine.push(spot);
      }
      spots = mine;
    }
    natural.push(...spots);
    let run = spots;
    if (shows) {
      const fw = frame!.width, fh = frame!.height;
      const xs = run.map(s => s.x), ys = run.map(s => s.y);
      const dx = shiftInto(Math.min(...xs), Math.max(...xs), half, fw - half);
      const dy = shiftInto(Math.min(...ys), Math.max(...ys), half, fh - half);
      // The stack slides as one; a stack too big for the frame then has each pin held inside it.
      run = run.map(s => ({ x: Math.min(Math.max(s.x + dx, half), Math.max(half, fw - half)), y: Math.min(Math.max(s.y + dy, half), Math.max(half, fh - half)) }));
    }
    run.forEach((s, i) => placed.push({ ...members[i], part, ...s }));
  }
  return placed.sort((a, b) => a.index - b.index);
}
