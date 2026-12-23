/**
 * The one seam between today's way to select with a finger
 * (`useAnnotationHighlighter`) and the second way, off by default
 * (`useAnnotationHighlighterTouchOffer`, turned on per browser by the hidden
 * `?touch-select=new` switch: `utils/touchSelectionSwitch`). The Viewer calls
 * whichever this returns; the answer is decided once and kept for the page's
 * life, so the hook a Viewer calls never changes between renders. With the
 * switch off (every host by default) this is `useAnnotationHighlighter` itself.
 */
import { useAnnotationHighlighter, type UseAnnotationHighlighterOptions, type UseAnnotationHighlighterReturn } from './useAnnotationHighlighter';
import { useAnnotationHighlighterTouchOffer, type TouchSelectionOffer } from './useAnnotationHighlighterTouchOffer';
import { touchSelectionOfferOn } from '../utils/touchSelectionSwitch';

/** Either hook's return: today's has no `touchSelectionOffer`. */
export type PickedAnnotationHighlighterReturn = UseAnnotationHighlighterReturn & {
  touchSelectionOffer?: TouchSelectionOffer | null;
};

export type PickedAnnotationHighlighter = (options: UseAnnotationHighlighterOptions) => PickedAnnotationHighlighterReturn;

export function pickAnnotationHighlighter(): PickedAnnotationHighlighter {
  return touchSelectionOfferOn() ? useAnnotationHighlighterTouchOffer : useAnnotationHighlighter;
}
