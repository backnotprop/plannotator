/**
 * The Usage icon's geometry (components/UsageRing.tsx); the limit it shows is `overviewFullest`. Drawn on the icons'
 * 24 grid as an `.ib-ic`, so its box and stroke are the "?" and sun's beside it.
 */

/** The ring's radius: the "?" icon's circle. */
const R = 9;

/** The whole ring, from 12 o'clock, clockwise. Drawn faint, and again dashed to the part used. */
export const USAGE_TRACK = `M12 ${12 - R}a${R} ${R} 0 1 1 0 ${2 * R}a${R} ${R} 0 1 1 0 ${-2 * R}`;

/** How much of the ring is filled, 0 to 100; null: unknown, the ring alone (dashed by its styles), with no dot that could read as a value. */
export const usageFill = (pct: number | null): number | null => (pct === null ? null : Math.max(0, Math.min(100, pct)));
