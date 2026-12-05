import type { CodeView, Hunk, LineAnchor } from '@pierre/diffs';

/**
 * Whole file (Pierre's `expandUnchanged`) changes what a file draws around the reader. In a box that scrolls with the
 * page (scrollWithPage.ts) that grows or shrinks the box under the reader by thousands of pixels in a long file, and
 * nothing else puts the reader back on their line: the page clamps at its new end, or the box's host corrects a move
 * CodeView already made. So the line at the top of the view is noted before the change and put back where it was.
 * Read from the drawn rows: CodeView's own anchor is counted from its row estimates, which drift across folded lines.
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

/** The first line drawn below the top of the view, when the view's top is inside `root` (a box that scrolls with `page`). */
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

function drawnTop(root: HTMLElement, lineNumber: number, side: Side): number | null {
  for (const row of drawnRows(root)) {
    if (Number(row.getAttribute('data-line')) !== lineNumber || sideOf(row) !== side) continue;
    const rect = realRect(row);
    if (rect.height > 0) return rect.top;
  }
  return null;
}

/** How long the boxes take to settle at their new heights (each host follows its file's height a commit later). */
const SETTLE_MS = 1_000;
const INTENT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Puts `place` back each time the file or the page changes size while the boxes settle. A ResizeObserver made now runs
 * after each frame's layout and after every observer made before it, the box hosts' included, so whatever they or the
 * browser (clamping a page that shrank) moved the page by, the line ends up where it was before the frame is painted.
 * The drawn row says how far off it is; when it is not drawn, CodeView brings its rows there first. Folding unchanged
 * lines away, a line no longer drawn gives its place to the nearest line still drawn. The reader acting anywhere in the
 * window ends it, and so does the page moving with no change of size (a scrollbar drag, a jump made from outside).
 * Returns a cancel.
 */
export function keepPlaceAfterLayout(
  view: Pick<CodeView, 'getItem' | 'scrollToAnchor' | 'render'>,
  root: HTMLElement,
  page: HTMLElement,
  place: WholeFilePlace,
  expandUnchanged: boolean,
  onJump: () => void,
  onDone: () => void,
  /** Where CodeView last moved the page to (scrollWithPage.ts): its moves, the ones asked for here included, are not the reader's. */
  codeViewMovedTo: () => number = () => Number.NaN,
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  let lineNumber: number | null = null;
  const bringTo = (line: number) => {
    onJump();
    view.scrollToAnchor({ type: 'line', id: place.id, lineNumber: line, side: place.side, viewportOffset: place.offset });
    view.render(true);
    return drawnTop(root, line, place.side);
  };
  // The reader's own line while it is drawn (a fold they opened by hand stays open); else, folding, the nearest line
  // folded unchanged lines still show.
  const find = (): number | null => {
    const own = drawnTop(root, place.lineNumber, place.side);
    if (own !== null) return own;
    if (lineNumber === null) {
      const item = view.getItem(place.id);
      lineNumber = !expandUnchanged && item?.type === 'diff' ? nearestHunkLine(item.fileDiff.hunks, place.lineNumber, place.side) : place.lineNumber;
    }
    return drawnTop(root, lineNumber, place.side) ?? bringTo(lineNumber);
  };
  // What the page looked like after the last put: a scroll that changes neither size is someone else's move.
  const size = () => `${page.scrollHeight}:${realRect(root).height}`;
  let lastScrollTop = page.scrollTop;
  let lastSize = size();
  const put = () => {
    const top = find();
    if (top !== null) {
      const off = top - (viewTopOf(page) + place.offset);
      if (Math.abs(off) >= 1) page.scrollTop += off;
    }
    lastScrollTop = page.scrollTop;
    lastSize = size();
  };
  // A scrollbar drag has no event of its own, and a jump made from outside the view may come with none here.
  const scrolled = () => {
    const now = page.scrollTop;
    if (Math.abs(now - lastScrollTop) < 1 || size() !== lastSize) return;
    // CodeView's own move, or the page clamped at its end (WebKit clamps a page that shrank at a later layout).
    const clamped = now < lastScrollTop && now >= page.scrollHeight - page.clientHeight - 1;
    if (clamped || Math.abs(now - codeViewMovedTo()) < 1) lastScrollTop = now;
    else stop();
  };
  const scrollTarget: HTMLElement | Window = page === document.scrollingElement || page === document.documentElement ? window : page;
  const observer = new ResizeObserver(put);
  observer.observe(root);
  for (const child of Array.from(page.children)) observer.observe(child);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    observer.disconnect();
    scrollTarget.removeEventListener('scroll', scrolled);
    for (const type of INTENT) window.removeEventListener(type, stop, { capture: true });
    onDone();
  };
  const timer = setTimeout(stop, SETTLE_MS);
  scrollTarget.addEventListener('scroll', scrolled, { passive: true });
  // Anywhere in the window, before anything acts on it: a file picked in a list beside the view, a key pressed with
  // focus outside it.
  for (const type of INTENT) window.addEventListener(type, stop, { capture: true, passive: true });
  return stop;
}
