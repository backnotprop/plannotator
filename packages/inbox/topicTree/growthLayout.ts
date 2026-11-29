/**
 * Deterministic organic Growth canopy geometry and collision-free tooltip
 * placement for the Inbox Topic Tree Growth view.
 *
 * Pure geometry helpers (plus a live DOM bounding-rect pass for desktop
 * hover/focus tooltip collision avoidance).
 */

import { byKey, canopyMorphology, type TopicArtifactItem, type TopicTreeModel } from './model';

export interface Point {
  x: number;
  y: number;
}

export interface QuadraticSegment {
  start: Point;
  bend: Point;
  end: Point;
}

export interface GrowthBranchSegment extends QuadraticSegment {
  id: string;
  parent: string;
  side: number;
  outward: number;
  depth: number;
  level: number;
  fraction: number | null;
  short: boolean;
  day: string;
}

export interface GrowthFruitLayout {
  item: TopicArtifactItem;
  point: Point;
  end: Point;
  depth: number;
}

export interface GrowthWash {
  index: number;
  date: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  colorVar: '--primary' | '--success' | '--warning';
}

export interface GrowthLayout {
  width: number;
  height: number;
  soil: number;
  baseWidth: number;
  trunkLength: number;
  trunkPath: string;
  rootsPath: string;
  rootPoint: Point;
  dates: readonly string[];
  washes: readonly GrowthWash[];
  branches: ReadonlyMap<string, GrowthBranchSegment>;
  fruits: readonly GrowthFruitLayout[];
  staticTipDirs: ReadonlyMap<string, TooltipDirection>;
}

export type TooltipDirection = 'above' | 'below' | 'left' | 'right' | 'above-left' | 'above-right' | 'below-left' | 'below-right';

export const GROWTH_DIMENSIONS = { width: 820, height: 660, soil: 622 } as const;

const WASH_VARS: readonly ('--primary' | '--success' | '--warning')[] = [
  '--primary',
  '--success',
  '--warning',
  '--primary',
  '--success',
  '--warning',
  '--primary',
];

export function seededUnit(text: string): number {
  let value = 13463;
  for (const char of text) value = (Math.imul(value, 37) + (char.codePointAt(0) ?? 0)) | 0;
  value ^= value >>> 13;
  value = Math.imul(value, 0x27d4eb2d);
  return ((value ^ (value >>> 15)) >>> 0) / 2 ** 32;
}

export function curveAt({ start, bend, end }: QuadraticSegment, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * bend.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * bend.y + t * t * end.y,
  };
}

export function curveAtDistance(line: QuadraticSegment, fraction: number): { point: Point; tangent: Point } {
  const points = Array.from({ length: 65 }, (_, i) => curveAt(line, i / 64));
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  }
  const total = lengths[lengths.length - 1] ?? 1;
  const goal = total * fraction;
  const found = lengths.findIndex((len) => len >= goal);
  const next = found > 0 ? found : 1;
  const denom = lengths[next]! - lengths[next - 1]! || 1;
  const amount = (goal - lengths[next - 1]!) / denom;
  const t = (next - 1 + amount) / 64;
  const dx = (1 - t) * (line.bend.x - line.start.x) + t * (line.end.x - line.bend.x);
  const dy = (1 - t) * (line.bend.y - line.start.y) + t * (line.end.y - line.bend.y);
  const length = Math.hypot(dx, dy) || 1;
  return { point: curveAt(line, t), tangent: { x: dx / length, y: dy / length } };
}

export function quadraticPathData({ start, bend, end }: QuadraticSegment): string {
  return `M${start.x.toFixed(2)} ${start.y.toFixed(2)} Q${bend.x.toFixed(2)} ${bend.y.toFixed(2)} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function buildGrowthLayout(model: TopicTreeModel): GrowthLayout {
  const { width, height, soil } = GROWTH_DIMENSIONS;
  const center = width / 2;
  const dates = Array.from(
    new Set(
      model.messageOrder
        .map((id) => model.messages.get(id)?.at?.slice(0, 10) ?? '')
        .filter(Boolean),
    ),
  ).sort();
  if (dates.length === 0) dates.push('1970-01-01');

  const trunkLength = Math.min(562, 315 + dates.length * 33);
  const baseWidth = 9 + Math.min(dates.length, 8) * 2.45;
  const sway = (seededUnit(`${model.seed}:trunk`) - 0.5) * 17;
  const spine = (t: number): Point => ({
    x: center + Math.sin(t * 5.5 + 0.3) * (8 + 16 * t) + sway * t,
    y: soil - t * trunkLength,
  });

  const rootPoint = spine(0);
  const budSpots: Point[] = [rootPoint];
  const timeOf = (id: string) => model.messages.get(id)?.at ?? '';
  const sorted = (ids: readonly string[]) => [...ids].sort((a, b) => byKey(timeOf(a), timeOf(b)) || byKey(a, b));
  const clamp = (x: number, y: number): Point => ({
    x: Math.min(width - 47, Math.max(47, x)),
    y: Math.max(59, Math.min(height - 44, y)),
  });

  const findTip = (x: number, y: number, staysOnSide: (p: Point) => boolean = () => true, minDist = 50): Point => {
    const options: readonly [number, number][] = [
      [0, 0],
      [41, -21],
      [-41, -21],
      [41, 24],
      [-41, 24],
      [0, 48],
      [55, 39],
      [-55, 39],
      [62, -12],
      [-62, -12],
      [26, 64],
      [-26, 64],
      [78, 18],
      [-78, 18],
      [0, -48],
      [68, 54],
      [-68, 54],
    ];
    const choices = options.map(([dx, dy]) => clamp(x + dx, y + dy)).filter(staysOnSide);
    return choices.find((point) => budSpots.every((other) => Math.hypot(point.x - other.x, point.y - other.y) >= minDist)) ?? choices[0] ?? clamp(x, y);
  };

  const branches = new Map<string, GrowthBranchSegment>();
  const visited = new Set<string>([model.topicId]);

  const visit = (id: string, parent: string, side: number, rootIndex: number, depth: number) => {
    if (visited.has(id)) return;
    visited.add(id);
    const key = `${model.seed}:${id}`;
    const day = timeOf(id).slice(0, 10) || dates[0]!;
    const level = Math.max(0, dates.indexOf(day));
    const ascending = level / Math.max(1, dates.length - 1);
    const position = 0.18 + ascending * 0.62;
    const parentCurve = branches.get(parent);
    const fraction = parentCurve ? 0.7 + 0.1 * seededUnit(`${key}:join`) : null;
    const join = parentCurve && fraction !== null ? curveAtDistance(parentCurve, fraction) : null;
    const start = join ? join.point : spine(position);
    const mark = canopyMorphology(model.growthMarks.get(id) ?? 'plain');
    const short = mark === 'pruned';
    const spread = parentCurve ? (short ? 53 : 82) + seededUnit(`${key}:out`) * 24 : 158 + 30 * seededUnit(`${key}:spread`);
    const rise = parentCurve ? (short ? 16 : 53) + seededUnit(`${key}:rise`) * 28 : 34 + ascending * 76 + rootIndex * 3;

    let end: Point;
    let bend: Point;
    if (join) {
      const { tangent } = join;
      const normal = { x: -tangent.y * side, y: tangent.x * side };
      const onSide = (point: Point) => (point.x - start.x) * normal.x + (point.y - start.y) * normal.y > 2;
      end = findTip(start.x + tangent.x * spread * 0.72 + normal.x * rise * 0.82, start.y + tangent.y * spread * 0.72 + normal.y * rise * 0.82, onSide);
      bend = {
        x: start.x + tangent.x * spread * 0.38 + normal.x * rise * 0.35,
        y: start.y + tangent.y * spread * 0.38 + normal.y * rise * 0.35,
      };
    } else {
      end = findTip(start.x + side * spread, start.y - rise);
      bend = {
        x: start.x + (end.x - start.x) * 0.58,
        y: start.y + (end.y - start.y) * 0.11,
      };
    }

    const outward = Math.sign(end.x - start.x) || parentCurve?.outward || side;
    const segment: GrowthBranchSegment = { id, parent, side, outward, depth, level, fraction, start, bend, end, short, day };
    branches.set(id, segment);
    budSpots.push(end);

    const firstSide = -outward;
    sorted(model.childrenByParent.get(id) ?? []).forEach((child, index) => {
      visit(child, id, index % 2 === 0 ? firstSide : -firstSide, rootIndex, depth + 1);
    });
  };

  sorted(model.childrenByParent.get(model.topicId) ?? []).forEach((id, index) => {
    visit(id, model.topicId, index % 2 === 0 ? -1 : 1, index, 1);
  });

  const perSource = new Map<string, TopicArtifactItem[]>();
  for (const item of model.artifacts) {
    const list = perSource.get(item.sourceId) ?? [];
    list.push(item);
    perSource.set(item.sourceId, list);
  }

  const fruits: GrowthFruitLayout[] = model.artifacts.map((item) => {
    const branch = branches.get(item.sourceId);
    const siblings = perSource.get(item.sourceId) ?? [item];
    const siblingIdx = siblings.indexOf(item);
    const frac = siblings.length > 1 ? 0.42 + (0.36 * siblingIdx) / (siblings.length - 1) : 0.62;
    const point = branch ? curveAt(branch, frac) : spine(0.2);
    const horiz = (branch?.outward || 1) * (siblings.length > 1 ? (siblingIdx % 2 === 0 ? 22 : -18) : 21);
    const end = findTip(point.x + horiz, point.y + 52, () => true, 48);
    budSpots.push(end);
    return { item, point, end, depth: branch?.depth ?? 1 };
  });

  const left: string[] = [];
  const right: string[] = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const p = spine(t);
    const w = (baseWidth / 2) * (1 - t) ** 1.35 + 0.55;
    left.push(`${(p.x - w).toFixed(2)} ${p.y.toFixed(2)}`);
    right.push(`${(p.x + w).toFixed(2)} ${p.y.toFixed(2)}`);
  }
  const trunkPath = `M${left.join(' L')} L${right.reverse().join(' L')}Z`;
  const rootsPath = `M${rootPoint.x} ${soil - 7} q-12 10 -37 14 M${rootPoint.x} ${soil - 6} q18 12 41 12`;

  const washes: GrowthWash[] = dates.map((date, index) => {
    const at = spine(0.18 + (0.62 * index) / Math.max(1, dates.length - 1));
    return {
      index,
      date,
      cx: at.x + (index % 2 === 0 ? -58 : 69),
      cy: at.y - 27,
      rx: 94 + seededUnit(`${model.seed}${date}`) * 82,
      ry: 71,
      colorVar: WASH_VARS[index % WASH_VARS.length]!,
    };
  });

  // Precompute static collision-minimizing tooltip directions in scene coordinates.
  const allPoints: { key: string; point: Point }[] = [
    { key: `msg:${model.topicId}`, point: rootPoint },
    ...[...branches.values()].map((b) => ({ key: `msg:${b.id}`, point: b.end })),
    ...fruits.map((f) => ({ key: `fruit:${f.item.key}`, point: f.end })),
  ];
  const staticTipDirs = computeStaticTooltipDirs(allPoints, width, height);

  return {
    width,
    height,
    soil,
    baseWidth,
    trunkLength,
    trunkPath,
    rootsPath,
    rootPoint,
    dates,
    washes,
    branches,
    fruits,
    staticTipDirs,
  };
}

function computeStaticTooltipDirs(items: readonly { key: string; point: Point }[], width: number, height: number): Map<string, TooltipDirection> {
  const rNode = 26;
  const gap = 10;
  const tipW = 248;
  const tipH = 78;
  const candidates: readonly [TooltipDirection, (x: number, y: number) => [number, number, number, number]][] = [
    ['below', (x, y) => [x - tipW / 2, y + rNode + gap, tipW, tipH]],
    ['above', (x, y) => [x - tipW / 2, y - rNode - gap - tipH, tipW, tipH]],
    ['left', (x, y) => [x - rNode - gap - tipW, y - tipH / 2, tipW, tipH]],
    ['right', (x, y) => [x + rNode + gap, y - tipH / 2, tipW, tipH]],
    ['above-left', (x, y) => [x - rNode - 6 - tipW, y - rNode - 6 - tipH, tipW, tipH]],
    ['above-right', (x, y) => [x + rNode + 6, y - rNode - 6 - tipH, tipW, tipH]],
    ['below-left', (x, y) => [x - rNode - 6 - tipW, y + rNode + 6, tipW, tipH]],
    ['below-right', (x, y) => [x + rNode + 6, y + rNode + 6, tipW, tipH]],
  ];

  const out = new Map<string, TooltipDirection>();
  for (const current of items) {
    const { x, y } = current.point;
    let bestDir: TooltipDirection = 'above';
    let bestScore = Infinity;
    for (let idx = 0; idx < candidates.length; idx++) {
      const [dir, rectOf] = candidates[idx]!;
      const [rx, ry, rw, rh] = rectOf(x, y);
      const outBounds = rx < 6 || rx + rw > width - 6 || ry < 6 || ry + rh > height - 6;
      let centerHits = 0;
      let nearHits = 0;
      for (const other of items) {
        if (other === current) continue;
        const ox = other.point.x;
        const oy = other.point.y;
        if (ox >= rx - 14 && ox <= rx + rw + 14 && oy >= ry - 14 && oy <= ry + rh + 14) centerHits += 1;
        else if (ox >= rx - 30 && ox <= rx + rw + 30 && oy >= ry - 30 && oy <= ry + rh + 30) nearHits += 1;
      }
      const score = (outBounds ? 1000 : 0) + centerHits * 100 + nearHits * 10 + idx;
      if (score < bestScore) {
        bestScore = score;
        bestDir = dir;
      }
    }
    out.set(current.key, bestDir);
  }
  return out;
}

/** Dynamically position a Growth canopy tooltip against live bounding rects to avoid any node overlap or viewport clipping. */
export function positionCanopyTooltip(item: HTMLElement, scene: HTMLElement, stickyTop = 0): void {
  const ink = scene.querySelector<SVGSVGElement>('.ib-tt-growth-ink');
  if (ink && getComputedStyle(ink).display === 'none') return;
  const tip = item.querySelector<HTMLElement>(':scope > .ib-tt-canopy-tooltip');
  if (!tip) return;
  const prevDisplay = tip.style.display;
  if (getComputedStyle(tip).display === 'none') tip.style.display = 'block';
  const itemRect = item.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  if (prevDisplay === '') tip.style.removeProperty('display');
  else tip.style.display = prevDisplay;

  const w = itemRect.width;
  const h = itemRect.height;
  const tw = tipRect.width;
  const th = tipRect.height;
  if (!w || !tw) return;

  const sceneRect = scene.getBoundingClientRect();
  const trigger = item.querySelector('.ib-tt-canopy-fruit, .ib-tt-growth-node, .ib-tt-pruned-summary');
  const others = [...scene.querySelectorAll('.ib-tt-canopy-fruit, .ib-tt-growth-node, .ib-tt-pruned-summary')]
    .filter((el) => el !== trigger)
    .map((el) => {
      const r = el.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2] as const;
    });

  const candidates: [TooltipDirection, number, number, number][] = [];
  for (const gap of [6, 12]) {
    for (let dx = Math.round(-tw + 14); dx <= Math.round(w - 14); dx += 14) {
      candidates.push(['above', dx, -th - gap, Math.abs(dx - (w - tw) / 2) + (gap - 6) * 6]);
      candidates.push(['below', dx, h + gap, Math.abs(dx - (w - tw) / 2) + (gap - 6) * 6]);
    }
    for (let dy = Math.round(-th + 12); dy <= Math.round(h - 12); dy += 12) {
      candidates.push(['left', -tw - gap, dy, Math.abs(dy - (h - th) / 2) + (gap - 6) * 6 + 4]);
      candidates.push(['right', w + gap, dy, Math.abs(dy - (h - th) / 2) + (gap - 6) * 6 + 4]);
    }
    candidates.push(['above-left', -tw - 4, -th - 4, 40 + (gap - 6) * 6]);
    candidates.push(['above-right', w + 4, -th - 4, 40 + (gap - 6) * 6]);
    candidates.push(['below-left', -tw - 4, h + 4, 40 + (gap - 6) * 6]);
    candidates.push(['below-right', w + 4, h + 4, 40 + (gap - 6) * 6]);
  }

  let best: [TooltipDirection, number, number] | null = null;
  let bestScore = Infinity;
  for (const [dir, dx, dy, pref] of candidates) {
    const rx = itemRect.left + dx;
    const ry = itemRect.top + dy;
    const outView = rx < 8 || rx + tw > window.innerWidth - 8 || ry < stickyTop + 8 || ry + th > window.innerHeight - 8;
    const outScene = rx < sceneRect.left + 2 || rx + tw > sceneRect.right - 2 || ry < sceneRect.top + 2 || ry + th > sceneRect.bottom - 2;
    let centerHits = 0;
    let nearHits = 0;
    for (const [ox, oy] of others) {
      if (ox >= rx - 2 && ox <= rx + tw + 2 && oy >= ry - 2 && oy <= ry + th + 2) centerHits += 1;
      else if (ox >= rx - 16 && ox <= rx + tw + 16 && oy >= ry - 16 && oy <= ry + th + 16) nearHits += 1;
    }
    const score = (outView ? 20000 : 0) + centerHits * 4000 + (outScene ? 600 : 0) + nearHits * 120 + pref;
    if (score < bestScore) {
      bestScore = score;
      best = [dir, dx, dy];
    }
  }

  if (best) {
    const [dir, dx, dy] = best;
    item.dataset.tip = dir;
    item.dataset.tipPlaced = '';
    item.style.setProperty('--tip-x', `${Math.round(dx)}px`);
    item.style.setProperty('--tip-y', `${Math.round(dy)}px`);
  }
}
