/**
 * Where an open document's contents rail sits in the Inbox (parts/FileContentsRail.tsx, used by the attachment pane
 * and the Plans page): in the thread rail's band. The owner, 2026-11-30, on the rail beside a document: "now that
 * it's shorter, it should be a little bit more to the right ... it shouldn't be so close to the content. And the
 * content can maybe just give more width", then, shown three built ways, "C · Same band as the thread rail".
 *
 * The page's right 30 px (TICK_BAND) is the rail's band, as a thread's right padding is its tick rail's: the reading
 * column stops that far short of the page's edge (inbox.css, `.ib-docscroll[data-contents-gutter]`), always at the
 * edge, full screen included. A closed tick ends 18 px into it (12 from the text, 12 from the edge) and grows toward
 * the text up to 2 px from it (16 px), as a thread's does. The dock, the closed rail's hover area, is the band's
 * first 22 px, 8 px clear of the edge (an overlay scrollbar's grab, the comments column's resize edge). Open, the
 * panel's lines start 2 px into the dock and end at its edge.
 */
import type { ContentsRailFit } from '@plannotator/ui/components/MarkdownContentsRail';
import { TICK_BAND, TICK_TEXT_GAP, tickEndIn } from './thread/tickBand';

/** How far the dock stops short of the page's edge: ui's rail's own inset. */
const EDGE_INSET = 8;

export const INBOX_CONTENTS_RAIL_FIT: ContentsRailFit = {
  band: TICK_BAND,
  edgeInset: EDGE_INSET,
  tickEnd: tickEndIn(TICK_BAND),
  tickMax: tickEndIn(TICK_BAND) - TICK_TEXT_GAP,
  openStart: TICK_TEXT_GAP,
};
