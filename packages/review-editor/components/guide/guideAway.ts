import { createContext } from 'react';

/**
 * True while the guide is kept, hidden, with a file outside the review shown (Go to Definition): what the guide
 * floats over the page (a comment box) is not drawn then, and its diffs take no keys. Provided by ReviewGuideHost.
 */
export const GuideAwayContext = createContext(false);

/** The search hit the guide shows, and a hit chosen while it was away that it does not show (`held`). */
export interface GuideSearchHold<T> {
  shown: T;
  held: { match: T } | null;
}

/**
 * Back returns to the guide where it was left: a search hit chosen while away (in the file shown) is not revealed in
 * the guide on return. The guide keeps the hit it had until the next hit is chosen, which it shows as always.
 */
export function holdGuideSearch<T>(previous: GuideSearchHold<T>, live: T, away: boolean): GuideSearchHold<T> {
  let held = previous.held;
  if (away) {
    if (live !== previous.shown) held = { match: live };
  } else if (held && live !== held.match) {
    held = null;
  }
  return { shown: away || held ? previous.shown : live, held };
}
