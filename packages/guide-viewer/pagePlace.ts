/**
 * One writer at a time for a page's scroll position while it keeps the reader's place through a change of many boxes at
 * once (Whole file: every file box grows or shrinks in the same few frames). Left to themselves, each box's host adds its
 * own growth (GuideFileCard) and each diff view moves the page to its own line (scrollWithPage.ts), each judging from a
 * page the others have already moved; the sum lands the reader at the end of the page. While a hold is on, they stand
 * aside and the holder alone puts the page where the reader's line is.
 */
const holds = new WeakMap<Element, () => void>();

/** Takes the page's place for `end` (called when another hold or a jump asked for by name takes over). Returns a release. */
export function holdPagePlace(page: Element, end: () => void): () => void {
  holds.get(page)?.();
  holds.set(page, end);
  return () => {
    if (holds.get(page) === end) holds.delete(page);
  };
}

/** Whether some writer holds the page's place now: the others leave the page where it is. */
export function pagePlaceHeld(page: Element): boolean {
  return holds.has(page);
}

/** A move asked for by name (a line, a comment, a search match) wins over a hold. */
export function endPagePlaceHold(page: Element): void {
  holds.get(page)?.();
}
