/**
 * The Usage icon's geometry (components/UsageRing.tsx); the limit it shows is `overviewFullest`. Drawn on its own
 * 20 px grid and shown at 20 px (settingsBar.css), a size up from the bar's "?" and sun so how full it is reads at a glance.
 */

/** The ring's radius: its outer edge 1 px inside the box with the 1.5 px stroke. */
const R = 8.25;

/** The whole ring, from 12 o'clock, clockwise. Drawn faint, and again dashed to the part used. */
export const USAGE_TRACK = `M10 ${10 - R}a${R} ${R} 0 1 1 0 ${2 * R}a${R} ${R} 0 1 1 0 ${-2 * R}`;

/** How much of the ring is filled, 0 to 100; null: unknown, the ring alone (dashed by its styles), with no dot that could read as a value. */
export const usageFill = (pct: number | null): number | null => (pct === null ? null : Math.max(0, Math.min(100, pct)));
