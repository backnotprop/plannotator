/**
 * The comment card kept inside a host's column (`configurePlannotatorUI({ commentCard: { bounds } })`, given to the
 * geometry as `within`). What would regress: a card under or over words near the left of an inset column landing at
 * the window's left edge, outside the column (a host's capture: words at x 155 to 440, the card at 16 to 368); a
 * column narrower than the card squeezing or overflowing it; a column partly off screen pushing the card off screen;
 * or a host that passes nothing seeing the card move at all.
 */
import { describe, expect, test } from 'bun:test';
import { COMMENT_CARD_WIDTH, COMMENT_CARD_WITHIN_INSET, computeCommentCardGeometry } from './CommentPopover';

const VIEW = 900;
/** The window less 16 px (`useVisibleViewportBounds(16)`) for a 1440 x 900 window. */
const bounds = { top: 16, left: 16, right: 1424, bottom: 884, width: 1408, height: 868 };
const words = (left: number, right: number, top: number, bottom: number) => ({ left, right, top, bottom, width: right - left });
type Opts = Parameters<typeof computeCommentCardGeometry>[2];
const place = (anchor: ReturnType<typeof words>, over: Partial<Opts> = {}) =>
  computeCommentCardGeometry(anchor, bounds, { phone: false, expanded: false, pane: null, viewportHeight: VIEW, ...over });
const leftOf = (geo: ReturnType<typeof place>) => (geo.style as { left: number }).left;

/** The column of the host's capture: the words start at its left edge. */
const column = { left: 155, right: 900 };

describe('comment card with a column to stay inside', () => {
  test('words at the left of an inset column: the card starts inside the column, not at the window edge', () => {
    const anchor = words(155, 440, 300, 320);
    for (const aimX of [null, 180]) {
      const geo = place(anchor, { aimX, within: column });
      expect(geo.docked).toBe(false);
      expect(leftOf(geo)).toBe(155 + COMMENT_CARD_WITHIN_INSET);
      expect(leftOf(geo) + COMMENT_CARD_WIDTH).toBeLessThanOrEqual(column.right - COMMENT_CARD_WITHIN_INSET);
    }
  });

  test('words at the right of the column: the card ends inside its right edge', () => {
    const geo = place(words(800, 890, 300, 320), { within: column });
    expect(leftOf(geo) + COMMENT_CARD_WIDTH).toBe(column.right - COMMENT_CARD_WITHIN_INSET);
  });

  test('it keeps its usual side of the words: under them, else over them', () => {
    const under = place(words(155, 440, 300, 320), { within: column });
    expect(under.above).toBe(false);
    expect(under.style).toMatchObject({ top: 328, maxHeight: 556 });
    const over = place(words(155, 440, 800, 820), { within: column });
    expect(over.above).toBe(true);
    expect(over.style).toMatchObject({ bottom: 108, maxHeight: 776 });
  });

  test('a column narrower than the card: the window clamp, the card neither squeezed nor overflowing', () => {
    const geo = place(words(155, 440, 300, 320), { aimX: 180, within: { left: 155, right: 455 } });
    expect(geo.style).toMatchObject({ left: 16, width: COMMENT_CARD_WIDTH });
  });

  test('a column partly off screen: the card stays on screen', () => {
    const offLeft = place(words(0, 120, 300, 320), { within: { left: -200, right: 700 } });
    expect(leftOf(offLeft)).toBe(bounds.left);
    const offRight = place(words(1350, 1420, 300, 320), { within: { left: 1000, right: 1800 } });
    expect(leftOf(offRight) + COMMENT_CARD_WIDTH).toBe(bounds.right);
    expect(leftOf(offRight)).toBeGreaterThanOrEqual(1000 + COMMENT_CARD_WITHIN_INSET);
  });

  test('the docked card and the phone sheet ignore the column', () => {
    const anchor = words(155, 440, 300, 320);
    for (const over of [{ phone: true }, { expanded: true }]) {
      expect(place(anchor, { ...over, within: column })).toEqual(place(anchor, over));
    }
    const noRoom = words(400, 500, 20, 870);
    expect(place(noRoom, { within: column })).toEqual(place(noRoom));
  });
});

describe('comment card without a column: exactly as before', () => {
  // Outputs taken from origin/main before `within` existed (same inputs, same numbers).
  const cases: [string, ReturnType<typeof words>, Partial<Opts>, ReturnType<typeof place>][] = [
    ['the capture’s words', words(155, 440, 300, 320), {}, { docked: false, above: false, style: { left: 121.5, width: 352, top: 328, maxHeight: 556 } }],
    ['the capture’s words, pointer at 180', words(155, 440, 300, 320), { aimX: 180 }, { docked: false, above: false, style: { left: 16, width: 352, top: 328, maxHeight: 556 } }],
    ['the middle', words(600, 800, 300, 320), {}, { docked: false, above: false, style: { left: 524, width: 352, top: 328, maxHeight: 556 } }],
    ['the right edge', words(1300, 1420, 300, 320), {}, { docked: false, above: false, style: { left: 1072, width: 352, top: 328, maxHeight: 556 } }],
    ['near the foot, over the words', words(400, 500, 800, 820), {}, { docked: false, above: true, style: { left: 274, width: 352, bottom: 108, maxHeight: 776 } }],
    ['beside the words', words(400, 500, 300, 320), { placement: 'side' }, { docked: false, above: false, style: { left: 514, width: 352, top: 300, maxHeight: 584 } }],
    ['no room: docked', words(400, 500, 20, 870), {}, { docked: true, above: false, style: { left: 380, width: 680, bottom: 28, maxHeight: 434 } }],
    ['with a pane', words(155, 440, 300, 320), { pane: { left: 100, right: 700, bottom: 884, width: 600 } }, { docked: false, above: false, style: { left: 121.5, width: 352, top: 328, maxHeight: 556 } }],
  ];
  for (const [name, anchor, over, expected] of cases) {
    test(name, () => {
      expect(place(anchor, over)).toEqual(expected);
      expect(place(anchor, { ...over, within: null })).toEqual(expected);
    });
  }
});
