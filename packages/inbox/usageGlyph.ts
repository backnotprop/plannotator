/**
 * The Usage icon's geometry (components/UsageRing.tsx); the limit it shows is `overviewFullest`. Drawn on its own
 * 20 px grid and shown at 20 px (settingsBar.css), a size up from the bar's "?" and sun so how full it is reads at a glance.
 */

export type UsageGlyphKind = 'ring' | 'ring-dot' | 'gauge';

/** Ring: outer edge 1 px inside the box with the 1.5 px stroke. */
const R = 8.25;
/** Gauge: a 270° arc open at the bottom, its centre a little low so it sits on the same middle as the ring. */
const G = { cx: 10, cy: 11, r: 8.25 };
const at = (deg: number, r: number) => {
  const rad = (deg * Math.PI) / 180;
  return [+(G.cx + r * Math.cos(rad)).toFixed(3), +(G.cy + r * Math.sin(rad)).toFixed(3)] as const;
};
const [gx0, gy0] = at(135, G.r);
const [gx1, gy1] = at(45, G.r);

export interface UsageGlyphParts {
  /** The whole track, drawn faint; a closed ring or the gauge's arc. pathLength 100. */
  track: string;
  /** The filled part: the same path, dashed to `pct` of its length (0: none). */
  fill: number;
  /** A small solid shape in the middle. */
  centre: { dot: { cx: number; cy: number; r: number } } | null;
}

/** null `pct`: unknown, the track alone (drawn dashed by its caller), no fill and no centre shape that could read as a value. */
export function usageGlyph(kind: UsageGlyphKind, pct: number | null): UsageGlyphParts {
  const fill = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  // The gauge's arc alone speaks: a needle is a hair at this size.
  if (kind === 'gauge') return { track: `M${gx0} ${gy0}A${G.r} ${G.r} 0 1 1 ${gx1} ${gy1}`, fill, centre: null };
  // From 12 o'clock, clockwise.
  const track = `M10 ${10 - R}a${R} ${R} 0 1 1 0 ${2 * R}a${R} ${R} 0 1 1 0 ${-2 * R}`;
  return { track, fill, centre: kind === 'ring-dot' && pct !== null ? { dot: { cx: 10, cy: 10, r: 2.75 } } : null };
}
