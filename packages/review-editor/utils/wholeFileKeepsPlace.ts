import type { CodeView, Hunk, LineAnchor } from '@pierre/diffs';
import { holdPagePlace } from '@plannotator/guide-viewer/pagePlace';

/**
 * Whole file (Pierre's `expandUnchanged`) changes what every file draws, so in boxes that scroll with the page
 * (scrollWithPage.ts) every box grows or shrinks by thousands of pixels in the same few frames. Each box's host adds its
 * own growth and each diff view moves the page to its own line, each judging from a page the others have already moved,
 * and the reader lands at the end of the page. So the line at the top of the view is noted before the change, the
 * others stand aside (pagePlace.ts), and this alone puts that line back where it was until every box has its new height.
 */

type Side = NonNullable<LineAnchor['side']>;

/** A line at the top of the view: its file (CodeView item), number, side, and how far below the view's top it is. */
export interface WholeFilePlace {
  id: string;
  lineNumber: number;
  side: Side;
  offset: number;
}

const realRect = (element: Element) => Element.prototype.getBoundingClientRect.call(element);
const viewTopOf = (page: HTMLElement) => (page === document.scrollingElement || page === document.documentElement ? 0 : realRect(page).top);

function sideOf(row: Element): Side {
  if (row.closest('code')?.hasAttribute('data-deletions')) return 'deletions';
  if (row.closest('code')?.hasAttribute('data-additions')) return 'additions';
  return row.getAttribute('data-line-type') === 'change-deletion' ? 'deletions' : 'additions';
}

function drawnRows(root: HTMLElement): HTMLElement[] {
  const rows: HTMLElement[] = [];
  for (const host of Array.from(root.querySelectorAll('diffs-container'))) {
    if (host.shadowRoot) rows.push(...Array.from(host.shadowRoot.querySelectorAll<HTMLElement>('[data-line]')));
  }
  return rows;
}

/** Where the rows start under the file's header when it is stuck at the top of the view. */
function rowsTop(root: HTMLElement, viewTop: number): number {
  let top = viewTop;
  for (const host of Array.from(root.querySelectorAll('diffs-container'))) {
    const header = host.shadowRoot?.querySelector('[data-diffs-header]');
    const rect = header && realRect(header);
    if (rect && rect.height > 0 && rect.top <= viewTop + 1 && rect.bottom > viewTop) top = Math.max(top, rect.bottom);
  }
  return top;
}

/**
 * The first line drawn below the top of the view, when the view's top is inside `root` (a box that scrolls with `page`).
 * Read from the drawn rows while nothing is changing: then they are where CodeView's layout says.
 */
export function lineAtTop(root: HTMLElement, page: HTMLElement, id: string): WholeFilePlace | null {
  const viewTop = viewTopOf(page);
  const box = realRect(root);
  if (!(box.top < viewTop && box.bottom > viewTop)) return null;
  const limit = rowsTop(root, viewTop);
  let best: { row: HTMLElement; top: number; side: Side } | null = null;
  for (const row of drawnRows(root)) {
    const rect = realRect(row);
    if (rect.height === 0 || rect.top < limit - 0.5) continue;
    const side = sideOf(row);
    if (!best || rect.top < best.top - 0.5 || (Math.abs(rect.top - best.top) <= 0.5 && side === 'additions' && best.side === 'deletions')) best = { row, top: rect.top, side };
  }
  const lineNumber = best ? Number(best.row.getAttribute('data-line')) : NaN;
  return best && Number.isFinite(lineNumber) ? { id, lineNumber, side: best.side, offset: best.top - viewTop } : null;
}

/**
 * The line folded unchanged lines still show nearest to `line` on `side`: the line itself inside a hunk, else the
 * closer edge of the hunk before or after it.
 */
export function nearestHunkLine(hunks: readonly Hunk[], line: number, side: Side): number {
  let best = line;
  let distance = Infinity;
  for (const hunk of hunks) {
    const start = side === 'deletions' ? hunk.deletionStart : hunk.additionStart;
    const count = side === 'deletions' ? hunk.deletionCount : hunk.additionCount;
    if (count <= 0) continue;
    const end = start + count - 1;
    if (line >= start && line <= end) return line;
    const edge = line < start ? start : end;
    if (Math.abs(edge - line) < distance) {
      distance = Math.abs(edge - line);
      best = edge;
    }
  }
  return best;
}

/**
 * Frames with no box changing size before the boxes count as settled at their new heights: the files take the change
 * one after another and each box's host follows its file a commit later, a frame or two apart.
 */
const SETTLED_FRAMES = 6;
/** A ceiling only: boxes that never stop changing size (nothing here does) do not hold the page for ever. */
const MOST_FRAMES = 120;
const INTENT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export type KeptView = Pick<CodeView, 'getRenderedItems' | 'getTopForItem' | 'render'>;

/**
 * Holds `page` at `place` through a Whole file change. After each layout in which the file or any box on the page changed
 * size (a ResizeObserver made now runs after layout and after the boxes' own observers, before paint), the line's top
 * is read from CodeView's layout, not from the drawn rows (those are drawn for where CodeView last thought the page
 * was), and the page is moved by exactly what puts it at `place.offset` under the view's top. The move is computed
 * from where everything is now, so it does not matter what moved the page before it (the browser clamping a page that
 * got shorter included). Folding unchanged lines away, a line no longer drawn gives its place to the nearest line still
 * drawn. Ends when no box has changed size for a few frames, when the reader presses, touches, wheels or types anywhere, when a
 * move asked for by name takes over (scrollWithPage.ts, a guide's file jump, Collapse all), or when anything else moves the page: while the hold is on nothing else should.
 * Returns a cancel.
 */
export function keepPlace(view: KeptView, root: HTMLElement, page: HTMLElement, place: WholeFilePlace, expandUnchanged: boolean, onDone: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const item = () => view.getRenderedItems().find((rendered) => rendered.id === place.id);
  // Where CodeView's layout has a line (a folded line: where its fold is).
  const laidOut = (line: number): number | null => {
    const it = item();
    const itemTop = view.getTopForItem(place.id);
    if (!it || itemTop === undefined) return null;
    const at = it.type === 'diff' ? it.instance.getLinePosition(line, place.side) : it.instance.getLinePosition(line);
    return at ? realRect(root).top + itemTop + at.top : null;
  };
  let wrote = page.scrollTop;
  const moveBy = (off: number) => {
    if (Math.abs(off) >= 0.5) page.scrollTop += off;
    wrote = page.scrollTop;
    // CodeView draws its rows for where the page is now, before this frame is painted. Twice: after a long move its first
    // pass draws rows without measuring them and leaves the second, which would otherwise come a frame late, to settle them.
    root.dispatchEvent(new Event('scroll'));
    view.render(true);
    view.render(true);
  };
  let quiet = 0;
  let frames = 0;
  // The reader's own line while it is shown, else, folded away, the nearest line folding shows. Outside the hunks a line
  // is shown only where a fold was opened by hand (that stays open); a folded line sits where its fold does, as does the
  // line beside it.
  const lineToKeep = (): number => {
    const it = item();
    const line = place.lineNumber;
    if (expandUnchanged || it?.type !== 'diff') return line;
    const near = nearestHunkLine(it.item.fileDiff.hunks, line, place.side);
    if (near === line) return line;
    const top = laidOut(line);
    const beside = laidOut(line + 1) ?? laidOut(line - 1);
    return top !== null && beside !== null && Math.abs(top - beside) < 0.5 ? near : line;
  };
  // From CodeView's layout, not the drawn rows: those are drawn for where CodeView last thought the page was, and in
  // WebKit a row's box read here can be a few pixels from where it is painted.
  // Inside the ResizeObserver callback, unlike scrollWithPage.ts, which defers to the next frame: a move a frame later
  // paints every resize's frame with the reader thousands of pixels off their line (the very jump this is here to stop).
  // What CodeView's render changes in size here and the browser cannot deliver in this pass comes to put() next frame,
  // with at worst the browser's "ResizeObserver loop" notice; put() reads everything afresh, so that frame lands right.
  const put = () => {
    quiet = 0;
    const top = laidOut(lineToKeep());
    if (top !== null) moveBy(top - (viewTopOf(page) + place.offset));
  };
  // While the hold is on nothing else moves the page, so a move that is not this one and not the browser clamping a page
  // that got shorter is the reader's (a scrollbar drag) or a jump made from outside.
  const scrolled = () => {
    const now = page.scrollTop;
    if (Math.abs(now - wrote) < 1) return;
    if (now < wrote && now >= page.scrollHeight - page.clientHeight - 1) return;
    stop();
  };
  // The reader acting anywhere (a wheel, a touch, a press, a key), as a jump's landing does (GuideViewportManager): a
  // file picked in a side rail or J/K with focus outside the page moves the page in a frame callback, before that
  // frame's scroll event, and put() would take the reader back. The press or key that turned Whole file on came before
  // these listeners were added, so it does not end the hold it started.
  const acted = () => stop();
  const scrollTarget: HTMLElement | Window = page === document.scrollingElement || page === document.documentElement ? window : page;
  const observer = new ResizeObserver(put);
  let frame = 0;
  const tick = () => {
    quiet += 1;
    frames += 1;
    if (quiet > SETTLED_FRAMES || frames > MOST_FRAMES) stop();
    else frame = requestAnimationFrame(tick);
  };
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    release();
    cancelAnimationFrame(frame);
    observer.disconnect();
    scrollTarget.removeEventListener('scroll', scrolled);
    for (const type of INTENT) window.removeEventListener(type, acted, { capture: true });
    onDone();
  };
  const release = holdPagePlace(page, stop);
  observer.observe(root);
  for (const child of Array.from(page.children)) observer.observe(child);
  frame = requestAnimationFrame(tick);
  scrollTarget.addEventListener('scroll', scrolled, { passive: true });
  for (const type of INTENT) window.addEventListener(type, acted, { capture: true, passive: true });
  return stop;
}
