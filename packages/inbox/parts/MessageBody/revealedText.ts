/**
 * A fold in a message's body opened (a plan's key decisions, a folded step): its words are in the page again, so the
 * comments on them are drawn again. The highlights are drawn once per mount (useBodyComments); words a fold kept out of
 * the page then (a decision folded at load) would otherwise stay without their highlight.
 */
import { createContext, useContext } from 'react';

/** Draw again the message's comments whose words are in `root` and have no highlight there. */
export type RepaintRevealed = (root: HTMLElement) => void;

export const RevealedTextContext = createContext<RepaintRevealed>(() => {});

export const useRepaintRevealed = (): RepaintRevealed => useContext(RevealedTextContext);
