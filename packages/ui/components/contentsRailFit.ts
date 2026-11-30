/**
 * A host's own place for the document contents rail (MarkdownContentsRail's `fit`): a band of the scroll element's
 * right edge (left of its scrollbar) that the host keeps clear of its reading column, the way the Plannotator Inbox
 * thread keeps its right padding for its tick rail. With a `fit` the rail always sits in that band, at the edge (a
 * wide pane's text far from it included), and shows only when the column stops at least `band` px short of the
 * edge; the dock (the closed rail's hover area) is the band less `edgeInset`; closed, its ticks are short (6 px for
 * the document's top headings, a pixel less per level below), END at `tickEnd` px into the band and grow from there
 * toward the text on keyboard focus (16, 12, 9, 7 px, never past `tickMax`); open, the panel's lines start
 * `openStart` px into the dock and are scaled to end at its right edge. The Inbox passes one
 * (packages/inbox/contentsRailFit.ts; 2026-11-30, the owner's pick: "Same band as the thread rail"). Without a
 * `fit` the rail keeps the placement and the ticks it has always had (Workspaces). All lengths in px.
 *
 * Its own module (no React) so a host can build its fit, and a test can read the variables, without the rail.
 */
export interface ContentsRailFit {
  readonly band: number;
  readonly edgeInset: number;
  readonly tickEnd: number;
  readonly tickMax: number;
  readonly openStart: number;
}

/** The open panel's longest line (an H1's, contents-rail.css), which a `fit` scales to end at the dock's edge. */
const OPEN_LINE_LONGEST = 26;

/** A `fit`'s dock: its band less its inset. */
export function contentsRailFitDock(fit: ContentsRailFit): number {
  return fit.band - fit.edgeInset;
}

/** A `fit`'s CSS variables on the rail (contents-rail.css's `[data-fit]` rules read them). */
export function contentsRailFitStyle(fit: ContentsRailFit): Record<string, string> {
  const dock = contentsRailFitDock(fit);
  return {
    '--pn-contents-dock-width': `${dock}px`,
    '--pn-contents-tick-end': `${fit.tickEnd}px`,
    '--pn-contents-tick-max': `${fit.tickMax}`,
    '--pn-contents-open-start': `${fit.openStart}px`,
    '--pn-contents-open-scale': `${(dock - fit.openStart) / OPEN_LINE_LONGEST}`,
  };
}
