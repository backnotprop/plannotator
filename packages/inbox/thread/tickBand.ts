/**
 * The tick band's numbers, shared by the thread's tick rail (parts/ThreadTickRail.tsx) and an open document's
 * contents rail (contentsRailFit.ts), so the two rails are one object (the owner, 2026-11-30, choosing "Same band
 * as the thread rail" for the document's rail). Kept in their own file so the document's rail does not load the
 * thread's entry logic.
 */

/** The band's width: the thread's right padding, the strip its ticks are centred in (never more). */
export const TICK_BAND = 30;
/** A tick at rest, px. */
export const TICK_REST = 6;
/** Kept clear between a grown tick and the text. */
export const TICK_TEXT_GAP = 2;

/** Where a tick ends, px from the left of a `strip` px wide band: a resting tick centred in it, so 18 in the 30 px band. */
export function tickEndIn(strip: number): number {
  return strip / 2 + TICK_REST / 2;
}
