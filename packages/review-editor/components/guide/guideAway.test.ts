/**
 * The guide left for a file outside the review (Go to Definition) comes back where it was. Regression guarded: a
 * search hit chosen in the file shown while the guide was away being revealed in the guide on Back, which moves the
 * guide away from the place it was left; and, once back, the next hit no longer being revealed in the guide.
 */
import { describe, expect, test } from 'bun:test';
import { holdGuideSearch, type GuideSearchHold } from './guideAway';

describe('holdGuideSearch', () => {
  test('a hit chosen while away is not shown on return; the next hit after it is', () => {
    let hold: GuideSearchHold<string | null> = { shown: 'hit-1', held: null };
    // On screen: every hit is the guide's.
    hold = holdGuideSearch(hold, 'hit-2', false);
    expect(hold.shown).toBe('hit-2');
    // Away: a hit chosen in the file shown.
    hold = holdGuideSearch(hold, 'hit-3', true);
    expect(hold.shown).toBe('hit-2');
    // Back: still the place it was left.
    hold = holdGuideSearch(hold, 'hit-3', false);
    hold = holdGuideSearch(hold, 'hit-3', false);
    expect(hold.shown).toBe('hit-2');
    // The next hit, chosen with the guide on screen, is shown.
    hold = holdGuideSearch(hold, 'hit-4', false);
    expect(hold.shown).toBe('hit-4');
    expect(hold.held).toBeNull();
  });

  test('away with no new hit: nothing is held', () => {
    const hold = holdGuideSearch(holdGuideSearch({ shown: 'hit-1', held: null }, 'hit-1', true), 'hit-1', false);
    expect(hold).toEqual({ shown: 'hit-1', held: null });
  });
});
