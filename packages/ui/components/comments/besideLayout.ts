/**
 * Where comment cards go beside the text: pure geometry, no DOM.
 *
 * `besideGeometry` decides whether a page has room for a gutter of cards at
 * its right, and `stackBeside` gives each card its top so that it sits level
 * with its words and never over another card.
 */

/** `beside`: cards in a gutter at the right of the text. `sheet`: no room, the host shows one thread at a time. */
export type BesideMode = 'beside' | 'sheet';

/** Width of the gutter kept at the right of the text. */
export const BESIDE_GUTTER = 300;
/** Width of one card inside the gutter. */
export const BESIDE_CARD = 282;
/** Space between two stacked cards. */
export const BESIDE_CARD_GAP = 8;
/** Side room left of the text when the page is tight. */
export const BESIDE_TEXT_LEFT = 24;
/** Space between the text and the gutter when the page is tight. */
export const BESIDE_TEXT_GAP = 16;
/** The narrowest the text may get beside the gutter; below it the mode is `sheet`. */
export const BESIDE_TEXT_FLOOR = 480;

export interface BesideGeometry {
  readonly mode: BesideMode;
  /** Pixels to keep free at the right of the text. 0 in `sheet`. */
  readonly gutter: number;
  /** The text gives up its own side room: `BESIDE_TEXT_LEFT` at the left, `BESIDE_TEXT_GAP` before the gutter. */
  readonly tight: boolean;
  /** Even tight, the text cannot keep its full width. A host with a side rail may close it to give room. */
  readonly crowded: boolean;
}

export const NO_BESIDE: BesideGeometry = {
  mode: 'sheet',
  gutter: 0,
  tight: false,
  crowded: false,
};

/**
 * The geometry for a page `pageWidth` wide whose text is `textWidth` at its
 * widest and normally has `textPadding` of side room (both sides together).
 */
export function besideGeometry(pageWidth: number, textWidth: number, textPadding: number): BesideGeometry {
  const room = Math.floor(pageWidth - BESIDE_GUTTER - textWidth);
  const beside = { mode: 'beside', gutter: BESIDE_GUTTER } as const;
  if (room >= textPadding && textPadding / 2 >= BESIDE_TEXT_GAP) return { ...beside, tight: false, crowded: false };
  if (room >= BESIDE_TEXT_LEFT + BESIDE_TEXT_GAP) return { ...beside, tight: true, crowded: false };
  if (room + textWidth - BESIDE_TEXT_LEFT - BESIDE_TEXT_GAP >= BESIDE_TEXT_FLOOR) {
    return { ...beside, tight: true, crowded: true };
  }
  return { ...NO_BESIDE, crowded: true };
}

export interface StackItem {
  readonly id: string;
  /** Top of the words the card is about, in the scroll area's own coordinates. */
  readonly anchorTop: number;
  readonly height: number;
}

/**
 * A top for every card. A card sits level with its words; a later one moves
 * down just enough when two would meet. The active card is always level with
 * its words: the cards above it move up, past `minTop` if they must, and the
 * ones below keep clear of it.
 *
 * Ties: cards are taken in order of `anchorTop`, and cards whose `anchorTop`
 * is exactly equal keep the order they have in `items`. Several comments on
 * one diagram part (their marks share a top) therefore stack in the order the
 * host lists them; list them by number to read 1, 2, 3 downward. When the
 * active card is one of them, the tied cards listed before it go above it and
 * the ones after it below. Tops that differ by a fraction of a pixel are not a
 * tie; round measured tops first if they should be.
 */
export function stackBeside(
  items: readonly StackItem[],
  options: { readonly gap: number; readonly activeId: string | null; readonly minTop: number },
): Map<string, number> {
  const { gap, activeId, minTop } = options;
  const ordered = items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => left.item.anchorTop - right.item.anchorTop || left.index - right.index)
    .map((entry) => entry.item);
  const tops = Array.from({ length: ordered.length }, () => 0);
  const flow = (from: number, floor: number) => {
    let next = floor;
    for (let index = from; index < ordered.length; index += 1) {
      const item = ordered[index]!;
      tops[index] = Math.max(item.anchorTop, next);
      next = tops[index]! + item.height + gap;
    }
  };
  flow(0, minTop);
  const active = activeId === null ? -1 : ordered.findIndex((item) => item.id === activeId);
  if (active >= 0) {
    const pinned = Math.max(ordered[active]!.anchorTop, minTop);
    let ceiling = pinned;
    for (let index = active - 1; index >= 0; index -= 1) {
      const item = ordered[index]!;
      tops[index] = Math.min(tops[index]!, ceiling - gap - item.height);
      ceiling = tops[index]!;
    }
    tops[active] = pinned;
    flow(active + 1, pinned + ordered[active]!.height + gap);
  }
  return new Map(ordered.map((item, index) => [item.id, tops[index]!]));
}
