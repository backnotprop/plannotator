/**
 * Where an open document's contents rail sits in the Inbox (parts/FileContentsRail.tsx, used by the attachment pane
 * and the Plans page): in the thread rail's band. The owner, 2026-11-30, on the rail beside a document: "now that
 * it's shorter, it should be a little bit more to the right ... it shouldn't be so close to the content. And the
 * content can maybe just give more width", then, shown three built ways, "C · Same band as the thread rail".
 *
 * The page's right 30 px (TICK_BAND) is the rail's band, as a thread's right padding is its tick rail's: side by
 * side the reading column stops that far short of the page's edge (inbox.css, `.ib-docscroll[data-contents-gutter]`)
 * and the band is at the edge. Every line, closed or open, ends 18 px into the band (12 from the text, 12 from the
 * edge) and grows from there toward the text, up to 2 px from it (16 px), as a thread's ticks do (the owner: "They
 * should be growing inward to the left"). The dock is the band's first 22 px, 8 px clear of the edge (an overlay
 * scrollbar's grab); closed, the pointer takes it from 6 px in, so a pointer resting just past a line's end does not
 * open the panel over the text.
 *
 * Full screen (INBOX_CONTENTS_RAIL_FIT_FULL) the band sits FULL_EDGE_ROOM further in from the window's edge, the
 * ticks ending 24 px from it instead of 12 (the owner, on the full-screen rail: "it's too close to the edge").
 */
import type { ContentsRailFit } from '@plannotator/ui/components/MarkdownContentsRail';
import { TICK_BAND, TICK_TEXT_GAP, tickEndIn } from './thread/tickBand';

/** How far the dock stops short of the page's edge: ui's rail's own inset. */
const EDGE_INSET = 8;
/** Where the closed rail's pointer area starts, px past the text's edge. */
const HIT_START = 6;
/** Full screen, how much further in from the window's edge the band sits. */
const FULL_EDGE_ROOM = 12;

export const INBOX_CONTENTS_RAIL_FIT: ContentsRailFit = {
  band: TICK_BAND,
  edgeInset: EDGE_INSET,
  tickEnd: tickEndIn(TICK_BAND),
  tickMax: tickEndIn(TICK_BAND) - TICK_TEXT_GAP,
  hitStart: HIT_START,
};

export const INBOX_CONTENTS_RAIL_FIT_FULL: ContentsRailFit = { ...INBOX_CONTENTS_RAIL_FIT, edgeRoom: FULL_EDGE_ROOM };
