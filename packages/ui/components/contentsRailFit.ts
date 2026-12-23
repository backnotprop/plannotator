/**
 * A host's own place for the document contents rail (MarkdownContentsRail's `fit`): a band of the scroll element's
 * right edge (left of its scrollbar) that the host keeps clear of its reading column, the way the Plannotator Inbox
 * thread keeps its right padding for its tick rail. With a `fit` the rail sits in that band at the edge, or
 * `edgeRoom` px further in where the column leaves the room (a wide pane's text far from the edge), and shows only
 * when the column stops at least `band` px short of the edge. The dock (the closed rail's hover area) is the band
 * less `edgeInset`; closed, the pointer takes it from `hitStart` px in, so a pointer resting just past a line's end
 * opens nothing. Every line, closed or open, ENDS at `tickEnd` px into the band and grows from there toward the text,
 * never past `tickMax` px long: closed, short ticks (6 px for the document's top headings, a pixel less per level
 * below) that keyboard focus and the pointer grow (16, 12, 9, 7 px); open, the panel's lines, scaled so the longest
 * is `tickMax`. The Inbox passes one (packages/inbox/contentsRailFit.ts; 2026-11-30, the owner's pick: "Same band as
 * the thread rail", then "They should be growing inward to the left"). Without a `fit` the rail keeps the placement
 * and the ticks it has always had (Workspaces). All lengths in px.
 *
 * Its own module (no React) so a host can build its fit, and a test can read the variables, without the rail.
 */
export interface ContentsRailFit {
  readonly band: number;
  readonly edgeInset: number;
  readonly tickEnd: number;
  readonly tickMax: number;
  readonly hitStart: number;
  /** How much further from the edge the band sits where the column leaves the room. Default 0. */
  readonly edgeRoom?: number;
}

/** The open panel's longest line (an H1's, contents-rail.css), which a `fit` scales to `tickMax`. */
const OPEN_LINE_LONGEST = 26;

/** A `fit`'s dock: its band less its inset. */
export function contentsRailFitDock(fit: ContentsRailFit): number {
  return fit.band - fit.edgeInset;
}

/** A `fit`'s CSS variables on the rail (contents-rail.css's `[data-fit]` rules read them). */
export function contentsRailFitStyle(fit: ContentsRailFit): Record<string, string> {
  return {
    '--pn-contents-dock-width': `${contentsRailFitDock(fit)}px`,
    '--pn-contents-tick-end': `${fit.tickEnd}px`,
    '--pn-contents-tick-max': `${fit.tickMax}`,
    '--pn-contents-hit-start': `${fit.hitStart}px`,
    '--pn-contents-open-scale': `${fit.tickMax / OPEN_LINE_LONGEST}`,
  };
}
