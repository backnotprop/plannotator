/**
 * The Usage icon's geometry (components/UsageRing.tsx); the limit it shows is `overviewFullest`. Drawn on
 * the 24 px grid the bar's other icons ("?", sun) use, at the same 16 px.
 */

export type UsageGlyphKind = 'ring' | 'ring-dot' | 'gauge';

/** Ring: the "?" circle's radius, so the two stand the same size. */
const R = 9;
/** Gauge: a 270° arc open at the bottom, its centre a little low so it sits on the same middle as the ring. */
const G = { cx: 12, cy: 13, r: 9 };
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
  /** A small solid shape in the middle, or a needle. */
  centre: { dot?: { cx: number; cy: number; r: number }; needle?: string } | null;
}

/** null `pct`: unknown, the track alone (drawn dashed by its caller), no fill and no centre shape that could read as a value. */
export function usageGlyph(kind: UsageGlyphKind, pct: number | null): UsageGlyphParts {
  const fill = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  if (kind === 'gauge') {
    const [nx, ny] = at(135 + 2.7 * fill, 5);
    return {
      track: `M${gx0} ${gy0}A${G.r} ${G.r} 0 1 1 ${gx1} ${gy1}`,
      fill,
      centre: pct === null ? null : { dot: { cx: G.cx, cy: G.cy, r: 1.6 }, needle: `M${G.cx} ${G.cy}L${nx} ${ny}` },
    };
  }
  // From 12 o'clock, clockwise.
  const track = `M12 ${12 - R}a${R} ${R} 0 1 1 0 ${2 * R}a${R} ${R} 0 1 1 0 ${-2 * R}`;
  return { track, fill, centre: kind === 'ring-dot' && pct !== null ? { dot: { cx: 12, cy: 12, r: 2.75 } } : null };
}
