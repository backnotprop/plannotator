import { fitWidthInHost, type ContentSize, type FitWidth } from './useDiagramViewport';

/**
 * A drawing shown in a page (not opened full) sits in a frame that hugs it: the frame is as tall as the drawing
 * at the frame's width, plus a small margin above and at the sides and the band the zoom strip and Ask AI stand in.
 * A frame too short for that (its maximum) keeps the drawing at that width and the rest is a pan away.
 */
export const FRAME_FIT: FitWidth = {
  pad: 12,
  // The zoom strip and Ask AI: 28 px tall, 8 px above the frame's bottom, then 4 px of air.
  bottom: 40,
  // A drawing narrower than the frame stays at its own size (its words at the size it was drawn), centred.
  maxScale: 1,
};
/** The widest frame whose zoom strip is touch-sized (nativeDiagramReview.css, `@container (max-width: 640px)`). */
export const FRAME_NARROW_MAX = 640;
/** A narrow frame's band: the touch-sized strip is 46 px tall, 10 px above the frame's bottom, then 4 px of air. */
export const FRAME_FIT_NARROW: FitWidth = { ...FRAME_FIT, bottom: 60 };
/** The fit for a frame this wide: its band is as tall as its zoom strip is at that width. */
export const frameFitAt = (width: number): FitWidth => (width <= FRAME_NARROW_MAX ? FRAME_FIT_NARROW : FRAME_FIT);
/** Room for a note, a reference card and the Ask AI drawer, however flat the drawing. */
export const FRAME_MIN_HEIGHT = 192;
/** Below a page-filling frame, this much of the scroll area stays clear. */
export const FRAME_PAGE_GAP = 16;

/** The scale that fits `content` to a frame `width` wide, and the height that hugs it. */
export function frameFit(width: number, content: ContentSize, fit: FitWidth = frameFitAt(width)): { scale: number; height: number } {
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

/** The space its own boxes keep under the frame: the bottom margin, border and padding of it and of each box around it. */
function spaceBelow(element: HTMLElement, parent: HTMLElement | null): number {
  const view = element.ownerDocument.defaultView;
  if (!view) return 0;
  const px = (value: string) => parseFloat(value) || 0;
  let below = 0;
  for (let box: HTMLElement | null = element; box && box !== element.ownerDocument.body; box = box.parentElement) {
    const style = view.getComputedStyle(box);
    below += px(style.paddingBottom);
    if (box === parent) break;
    below += px(style.marginBottom) + px(style.borderBottomWidth);
  }
  return below;
}

/**
 * How tall a frame can be and still show its bottom edge (its zoom strip and Ask AI) without scrolling, from where it
 * starts in its scroll area. A pane that sits low in a short window gets a short frame, not controls under the edge.
 * The frame's own margins stay inside the room, so a full-height frame does not leave its pane scrollable, and the room
 * never reaches past the window's bottom: a scroll area that grows with what it holds cannot grow the frame with it.
 */
export function pageRoom(element: HTMLElement): { room: number; watch: Element | null } {
  const view = element.ownerDocument.defaultView;
  const parent = scrollParent(element);
  const rect = element.getBoundingClientRect();
  const gap = Math.max(FRAME_PAGE_GAP, spaceBelow(element, parent));
  // Where the frame starts on the page when nothing is scrolled, and the room from there to the window's bottom.
  const scrolled = parent?.scrollTop ?? 0;
  const windowRoom = (view?.innerHeight ?? 0) - (rect.top + scrolled + (view?.scrollY ?? 0)) - gap;
  if (!parent) return { room: windowRoom, watch: null };
  const box = parent.getBoundingClientRect();
  const offset = rect.top - box.top - parent.clientTop + scrolled;
  return { room: Math.min(parent.clientHeight - offset - gap, windowRoom), watch: parent };
}
