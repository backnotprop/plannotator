import { fitWidthInHost, type ContentSize, type FitWidth } from './useDiagramViewport';

/**
 * A drawing shown in a page (not opened full) sits in a frame that hugs it: the frame is as tall as the drawing
 * at the frame's width, plus a small margin above and at the sides and the band the zoom strip and Ask AI stand in.
 * A frame too short for that (its maximum) keeps the drawing at that width and the rest is a pan away.
 */
export const FRAME_FIT: FitWidth = {
  pad: 12,
  // The zoom strip and Ask AI: 40 to 46 px tall, 10 to 16 px above the frame's bottom, then 4 px of air.
  bottom: 60,
  // A drawing narrower than the frame stays at its own size (its words at the size it was drawn), centred.
  maxScale: 1,
};
/** Room for a note, a reference card and the Ask AI drawer, however flat the drawing. */
export const FRAME_MIN_HEIGHT = 192;
/** Below a page-filling frame, this much of the scroll area stays clear. */
export const FRAME_PAGE_GAP = 16;

/** The scale that fits `content` to a frame `width` wide, and the height that hugs it. */
export function frameFit(width: number, content: ContentSize, fit: FitWidth = FRAME_FIT): { scale: number; height: number } {
  // The canvas's own rule (fitWidthInHost), so the frame and the drawing in it always agree.
  const scale = fitWidthInHost({ width, height: 0 }, content, fit).scale;
  return { scale, height: Math.ceil(content.height * scale + fit.pad + fit.bottom) };
}

/** The frame's height: the hugging height inside [FRAME_MIN_HEIGHT, maxHeight]. */
export function frameHeight(width: number, content: ContentSize, maxHeight = Infinity): number {
  return Math.max(FRAME_MIN_HEIGHT, Math.min(frameFit(width, content).height, maxHeight));
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  for (let parent = element.parentElement; parent && view; parent = parent.parentElement) {
    if (parent === element.ownerDocument.body || parent === element.ownerDocument.documentElement) return null;
    if (/(auto|scroll|overlay)/.test(view.getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/**
 * How tall a frame can be and still show its bottom edge (its zoom strip and Ask AI) without scrolling, from where it
 * starts in its scroll area. A pane that sits low in a short window gets a short frame, not controls under the edge.
 */
export function pageRoom(element: HTMLElement): { room: number; watch: Element | null } {
  const view = element.ownerDocument.defaultView;
  const parent = scrollParent(element);
  const rect = element.getBoundingClientRect();
  if (!parent) return { room: (view?.innerHeight ?? 0) - (rect.top + (view?.scrollY ?? 0)) - FRAME_PAGE_GAP, watch: null };
  const box = parent.getBoundingClientRect();
  const offset = rect.top - box.top - parent.clientTop + parent.scrollTop;
  return { room: parent.clientHeight - offset - FRAME_PAGE_GAP, watch: parent };
}
