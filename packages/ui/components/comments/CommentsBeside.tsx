import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '../../lib/utils';
import { isImeCompositionKey } from '../../utils/commentSubmitKey';
import {
  BESIDE_CARD,
  BESIDE_CARD_GAP,
  BESIDE_GUTTER,
  NO_BESIDE,
  besideGeometry,
  stackBeside,
  type BesideGeometry,
} from './besideLayout';
import { escapeAttributeValue, paintedMarksInContainer } from './paintedMarks';

/** One comment thread, as much of it as the layout needs. The host keeps the comments themselves. */
export interface BesideThread {
  /** The id the host's card carries as `data-annotation-id` and its marks are found by (`marksOf`). */
  id: string;
  /** Resolved threads get no card beside the text; in the list they sit behind the Resolved word. */
  resolved: boolean;
  /** A comment on the whole page, not on words in it. Without a painted mark it is placed at the top of the text,
   *  and a link to it is answered in the list, through `onArrivalElsewhere`. */
  anchorless?: boolean;
  /** Without a painted mark, place the thread at the top of the text as a whole-page one (for a comment on a
   *  part of the page that has no words, such as a figure). Unlike `anchorless`, a link to it is opened beside
   *  the text: the layout waits for it to be placed, selects it there and scrolls to its first mark if it has
   *  one. A thread with a painted mark is placed at the mark, whatever either flag says. */
  placeAtTop?: boolean;
  /** The accessible name of the thread's words while they are the way to open it (`sheet` mode), such as
   *  "Comment by Charlie Dunn". Default: `labels.mark`. */
  markLabel?: string;
}

/**
 * A side rail of the host's that can give way when the cards need its room.
 * Plain values and functions: the host may pass it on one render and leave it
 * out on the next. Keep `ask` the same function between renders.
 */
export interface BesideRail {
  /** The width the rail takes from the page right now (0 when closed), measured from the scroll element. */
  roomNow(viewport: HTMLElement): number;
  /** The width the page gains when the rail is closed. */
  gain(): number;
  /** Ask the rail to close (`true`) or say it is free to come back (`false`). */
  ask(wanted: boolean): void;
  /** The reader opened the rail by hand while it was asked to stay closed. When it turns true the layout calls
   *  `onGiveWay` and stops asking. Either the value from the host's last render, or a plain function (not a
   *  hook) that reads the host's state now: the layout calls it outside render, at the moment each measure
   *  decides, so a measure that runs after the host's state changed and before it renders again does not act
   *  on the old value. */
  overruled: boolean | (() => boolean);
}

function overruledNow(rail: BesideRail): boolean {
  return typeof rail.overruled === 'function' ? rail.overruled() : rail.overruled;
}

const NO_RAIL: BesideRail = {
  roomNow: () => 0,
  gain: () => 0,
  ask: () => {},
  overruled: false,
};

/** Where the layout finds the page's parts inside `scrollViewport` (CSS selectors). */
export interface BesideSelectors {
  /** The column of text. Its width (or `max-width`) is the text's width and its parent's padding the text's
   *  side room. It must sit in a wrapper of its own inside the scroll element.
   *  Default `[data-document-read-content]`, as `MarkdownContentsRail`. */
  content: string;
  /** The element the marks are painted in. Default `[data-doc-text-root]` (the package's `Viewer`). */
  surface: string;
  /** A header inside the surface that the list starts level with. Default `[data-viewer-document-header]`. */
  header?: string;
}

const DEFAULT_SELECTORS: Required<BesideSelectors> = {
  content: '[data-document-read-content]',
  surface: '[data-doc-text-root]',
  header: '[data-viewer-document-header]',
};

/** The layout's own words. Every one can be replaced through `labels`. */
export interface BesideLabels {
  /** Said in the list when a linked comment no longer exists. */
  gone: string;
  /** The word that opens the resolved threads in the list. */
  resolved: string;
  /** The list's accessible name. */
  comments: string;
  /** The accessible name of the cards beside the text. */
  beside: string;
  /** Handed to `renderSheet` as the sheet's accessible name. */
  sheet: string;
  /** The accessible name of a thread's words in `sheet` mode when the thread has no `markLabel`. */
  mark: string;
}

const DEFAULT_LABELS: BesideLabels = {
  gone: 'That comment is gone. It may have been deleted.',
  resolved: 'Resolved',
  comments: 'Comments',
  beside: 'Comments beside the text',
  sheet: 'Comment',
  mark: 'Comment',
};

export type CommentsArrangement = 'beside' | 'list';

/** What `renderThread` is given. */
export interface BesideThreadSlot {
  id: string;
  selected: boolean;
  onSelect(id: string): void;
}

/** What `renderSheet` is given. */
export interface BesideSheetSlot {
  /** A thread is selected and belongs in the sheet. */
  open: boolean;
  threadId: string | null;
  /** `labels.sheet`, for the sheet's accessible name. */
  label: string;
  /** The reader closed the sheet: deselects and returns focus to the thread's words. */
  onClose(): void;
  /** Put this on the sheet's own element (the one whose height covers the page). The layout reads its height to
   *  keep the thread's words in view above it. */
  sheetRef(element: HTMLElement | null): void;
  /** The selected thread, already drawn through `renderThread`. Null while closed. */
  children: ReactNode;
}

export interface CommentsBesideProps {
  /** Every thread of the page, resolved ones included, in the host's order. Keep the array's identity between
   *  changes (`useMemo`): a new array measures the page again. */
  threads: readonly BesideThread[];
  /** The threads have been read. Until then a linked comment waits instead of being called gone. */
  loaded: boolean;
  /** Identifies the list (the document). What the reader opened in it (Resolved, the gone line) is per key. */
  listKey: string;
  /** `beside`: each card level with its words. `list`: the same cards packed in one box. Default `beside`. */
  arrangement?: CommentsArrangement;
  /** The page's own scroll element. The layout draws inside it. */
  scrollViewport: HTMLElement;
  selectors?: Partial<BesideSelectors>;
  /** Finds the painted marks of one thread, in document order. Default: `paintedMarksInContainer`. */
  marksOf?: (container: HTMLElement, id: string) => HTMLElement[];
  selectedId: string | null;
  onSelect(id: string): void;
  onDeselect(): void;
  /** A linked comment to open once it can be. */
  arrivalId?: string;
  /** The linked comment was opened (or found gone): do not hand it over again. */
  onArrivalHandled?(id: string): void;
  /** The linked comment cannot be shown beside the text (gone, resolved or `anchorless`): turn to the list. */
  onArrivalElsewhere?(): void;
  /** The reader opened the rail by hand while it had given way: put the comments away. */
  onGiveWay?(): void;
  rail?: BesideRail;
  /** Draws one thread. It renders the package's card (`AnnotationCard`), whose `data-annotation-id` must be the
   *  thread's id: the layout finds, focuses and lights cards by that attribute and by nothing else. Keep the
   *  function stable (`useCallback`): a thread is drawn again only when its slot or this function changes. */
  renderThread(slot: BesideThreadSlot): ReactNode;
  /** Draws the bottom sheet that holds the selected thread when there is no room beside the text. The sheet is
   *  the host's own; without this nothing is drawn in `sheet` mode and the host shows the selection its own way. */
  renderSheet?(sheet: BesideSheetSlot): ReactNode;
  /** `arrangement="list"` only. The list in the margin needs `gutter` px kept free at the right of the scroll
   *  element, which the layout does not write itself: the host keeps it with a class, a custom property its own
   *  CSS turns into padding, or a wrapper of its own, never with inline `padding-right` on the scroll element.
   *  `tight` says the text gives up its side room (the layout puts the tight mark on the content's frame itself,
   *  when there is one). Called before the `resize` that goes with each change, so a host that writes the room
   *  into the document here is measured with it; with `{ gutter: 0, tight: false }` when the list needs no room
   *  (above the text on a phone, no threads), on leaving the list and on unmount. Never called in `beside`, and
   *  not again only because `scrollViewport` changed. */
  onRoomChange?(room: { gutter: number; tight: boolean }): void;
  /** The layout scrolls the page to a selected thread's words itself (`true`), so the host's viewer should not
   *  also centre them; `false` when it stops, and on unmount. */
  onOwnScrollChange?(owns: boolean): void;
  /** Escape on this element is the host's (a search box of its own, say): when it returns true for the key's
   *  target, the layout leaves the key alone and the selection stays. */
  keepsEscape?: (target: Element) => boolean;
  /** A line for screen readers (a polite status), such as "Sending your comment". */
  notice?: string;
  labels?: Partial<BesideLabels>;
}

const TIGHT = 'data-comments-tight';
const ANCHOR = 'data-comment-anchor';
const LIT = 'data-comment-lit';
const MARK_SELECTOR = `[${ANCHOR}], [data-bind-id], [data-highlight-id], [data-highlight-id-extra]`;
const QUOTE_SELECTOR = '[data-annotation-quote]';
const MUTATION_SYNC_MS = 150;
/** No gutter and no tight mark: what the host had before the layout came. */
const AT_REST = '0:false';
/** How much narrower than the width that gave the cards room the page may get before they leave it. */
export const BESIDE_HOLD = 24;
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const PHONE_BELOW = 768;
const SHEET_TEXT_SHARE = 0.4;
const CARD_LIFT = 10;
const CARD_PAD = 8;
const LIST_FOOT = 8;
const LIST_DROP = 6;
const WORDS_CLEAR_ABOVE = 150;
const WORDS_CLEAR_BELOW = 220;
const PRESS_WINDOW_MS = 1000;
const LIST_WORDS = 'mx-5 my-2 text-xs text-muted-foreground';

interface Measure {
  readonly ready: boolean;
  readonly geometry: BesideGeometry;
  readonly contentTop: number;
  readonly viewHeight: number;
  readonly toolsTop: number;
  readonly padRight: number;
  readonly anchors: ReadonlyMap<string, number>;
}

const NO_MEASURE: Measure = {
  ready: false,
  geometry: NO_BESIDE,
  contentTop: 0,
  viewHeight: 0,
  toolsTop: 0,
  padRight: 0,
  anchors: new Map(),
};

function sameMeasure(left: Measure, right: Measure): boolean {
  if (
    left.ready !== right.ready ||
    left.viewHeight !== right.viewHeight ||
    left.toolsTop !== right.toolsTop ||
    left.padRight !== right.padRight ||
    left.geometry.mode !== right.geometry.mode ||
    left.contentTop !== right.contentTop ||
    left.geometry.tight !== right.geometry.tight ||
    left.anchors.size !== right.anchors.size
  ) {
    return false;
  }
  for (const [id, top] of left.anchors) if (right.anchors.get(id) !== top) return false;
  return true;
}

function releaseAnchor(mark: HTMLElement): void {
  mark.removeAttribute(ANCHOR);
  mark.removeAttribute(LIT);
  mark.removeAttribute('tabindex');
  mark.removeAttribute('role');
  mark.removeAttribute('aria-label');
}

function pixels(value: string | undefined): number {
  return Number.parseFloat(value ?? '') || 0;
}

function wordsIntoView(view: HTMLElement, mark: HTMLElement, always: boolean): void {
  const frame = view.getBoundingClientRect();
  const words = mark.getBoundingClientRect();
  if (!always && words.top > frame.top + WORDS_CLEAR_ABOVE && words.bottom < frame.bottom - WORDS_CLEAR_BELOW) return;
  const top = view.scrollTop + words.top - frame.top - frame.height * SHEET_TEXT_SHARE;
  if (typeof view.scrollTo !== 'function') {
    view.scrollTop = top;
    return;
  }
  view.scrollTo({
    top,
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
}

function cardIntoList(box: HTMLElement, card: HTMLElement): void {
  const frame = box.getBoundingClientRect();
  const at = card.getBoundingClientRect();
  if (at.top < frame.top) box.scrollTop += at.top - frame.top;
  else if (at.bottom > frame.bottom) box.scrollTop += Math.min(at.top - frame.top, at.bottom - frame.bottom);
}

/** One thread, drawn again only when its own slot or the host's `renderThread` changes. */
const ThreadSlot = memo(function ThreadSlot({
  id,
  selected,
  onSelect,
  render,
}: BesideThreadSlot & { render: (slot: BesideThreadSlot) => ReactNode }) {
  return <>{render({ id, selected, onSelect })}</>;
});

/**
 * Comment cards beside the text they are about, in the page's own scroll
 * area. The host owns the comments and draws each card (`renderThread`,
 * which renders the package's `AnnotationCard`); this component only lays
 * them out. It never mounts `AnnotationPanel`.
 *
 * `arrangement="beside"`: a card is `BESIDE_CARD` wide in a `BESIDE_GUTTER`
 * gutter at the right, level with its words (`stackBeside`); the selected
 * card is brought level with its words and only cards move. When the page
 * cannot hold the text and the gutter (`besideGeometry`) the mode is
 * `sheet`: nothing is drawn beside the text, a thread's words become a
 * button that selects it, and the selected thread goes to the host's sheet
 * (`renderSheet`). `arrangement="list"`: the same cards packed from the top
 * of the margin in the order of their words, in one box that stays in view
 * and scrolls on its own; on a narrow page the list stands above the text.
 * Resolved threads sit behind one word.
 *
 * The scroll element must be positioned (`position: relative` or the like):
 * the cards are placed against it. Styles: import
 * `@plannotator/ui/comments.css`. The classes are Tailwind utilities, so the
 * host's `@source` must reach this folder.
 *
 * SIDE EFFECTS on the host's document. The layout writes outside its own
 * elements, and takes every write back when it unmounts (and when
 * `scrollViewport` changes), so the document is left as it was found:
 *
 * - Both arrangements, on the painted marks: `data-comment-anchor` on the
 *   first mark of each open thread, `data-comment-lit` (`near` or `active`)
 *   on the marks of the pointed-at and the selected thread, and `tabindex`
 *   on the first mark (`-1`; in `sheet` mode `0`, with `role="button"` and
 *   `aria-label`).
 * - Both arrangements, listeners and observers: a `ResizeObserver` and a
 *   `MutationObserver` on the scroll element (and one on its parent),
 *   `keydown` on the scroll element and, while a thread is selected,
 *   `keydown` on the document and `pointerdown` on the scroll element.
 * - Both arrangements: `rail.ask(...)`, ended with `rail.ask(false)`.
 * - Both arrangements: `data-comments-tight` on the content's frame (the
 *   parent of the `selectors.content` element; none when that parent is the
 *   scroll element) while the text gives up its side room, taking off only
 *   a mark it put on, and a `resize` event on `window` each
 *   time the gutter or the tight mark is put on, changed or taken off (also
 *   when the arrangement turns and on unmount, after the layout's writes are
 *   taken back), so that the host's measured parts follow. Never on a
 *   measure that changed neither.
 * - `beside` only: one element appended to the scroll element
 *   (`data-comments-beside-host`, `display: contents`) that holds the
 *   cards, and `padding-right` (the gutter) inline on the scroll element.
 *   In `sheet` mode with a sheet, `padding-bottom` inline on the scroll
 *   element while the sheet covers the words. An inline value that was
 *   there before is put back; one the host wrote in the meantime is left
 *   alone. No other inline style is touched.
 * - `list` only: one element prepended to the scroll element
 *   (`data-comments-list-host`, `margin` or `top`) that holds the list. No
 *   padding is written. The host keeps the room the list needs at the right
 *   of the scroll element, told through `onRoomChange`: a class, a custom
 *   property its own CSS reads, or a wrapper of its own, not inline
 *   padding. The list is drawn over the scroll element's right padding, or
 *   over its right edge when it has none.
 *
 * Until the page has been measured once nothing is drawn, the sheet stays
 * closed and no own scroll is reported. Once cards are beside the text they
 * stay there until the page is `BESIDE_HOLD` px narrower than the width that
 * brought them, so a scrollbar that comes and goes with the gutter does not
 * flip the layout.
 *
 * Escape, while a thread is selected beside the text or in the list, lets
 * go of it, except in a text field inside the cards (the field keeps it),
 * inside a dialog, menu or list of choices that is not the layout's, on an
 * element `keepsEscape` claims, or when something already used the key.
 * Escape in a field outside the cards (the page's own text being written,
 * say) lets go of the thread and leaves focus in the field.
 *
 * One layout per scroll element: two instances on the same element write
 * over each other's marks and padding, and that is not supported.
 */
export const CommentsBeside = memo(function CommentsBeside({
  threads,
  loaded,
  listKey,
  arrangement = 'beside',
  scrollViewport,
  selectors,
  marksOf = paintedMarksInContainer,
  selectedId,
  onSelect,
  onDeselect,
  arrivalId,
  onArrivalHandled,
  onArrivalElsewhere,
  onGiveWay,
  rail = NO_RAIL,
  renderThread,
  renderSheet,
  onRoomChange,
  onOwnScrollChange,
  keepsEscape,
  notice,
  labels,
}: CommentsBesideProps) {
  const words = useMemo(() => ({ ...DEFAULT_LABELS, ...labels }), [labels]);

  const open = useMemo(() => threads.filter((thread) => !thread.resolved), [threads]);
  const resolved = useMemo(() => threads.filter((thread) => thread.resolved), [threads]);
  const list = arrangement === 'list';
  const [resolvedFor, setResolvedFor] = useState<string | null>(null);
  const [goneFor, setGoneFor] = useState<string | null>(null);
  const resolvedShown = resolvedFor === listKey;
  const goneArrival = goneFor === listKey;
  const rows = useMemo(
    () => (list && resolvedShown ? [...open, ...resolved] : open),
    [list, resolvedShown, open, resolved],
  );
  const listed = list && (resolved.length > 0 || goneArrival);
  const wasList = useRef(list);
  useEffect(() => {
    if (wasList.current && !list) setGoneFor(null);
    wasList.current = list;
  }, [list]);
  const activeId = selectedId !== null && rows.some((thread) => thread.id === selectedId) ? selectedId : null;
  const [litId, setLitId] = useState<string | null>(null);

  const layerRef = useRef<HTMLDivElement | null>(null);
  const naturalPadding = useRef<{ readonly at: string; readonly frame: HTMLElement | null; readonly value: number } | null>(null);
  const held = useRef<{ readonly element: HTMLElement; readonly beside: boolean } | null>(null);
  const railHeld = useRef<{ readonly element: HTMLElement; readonly wanted: boolean } | null>(null);
  /** The element the layout put the tight mark on (the content's frame), if it did. */
  const tightOn = useRef<HTMLElement | null>(null);
  const painted = useRef<ReadonlyMap<string, readonly HTMLElement[]>>(new Map());
  const litNow = useRef<ReadonlyMap<HTMLElement, string>>(new Map());
  const [measure, setMeasure] = useState<Measure>(NO_MEASURE);
  const latest = {
    open,
    activeId,
    litId,
    list,
    listed,
    rail,
    marksOf,
    selectors: { ...DEFAULT_SELECTORS, ...selectors },
    markLabel: words.mark,
    onRoomChange,
    onOwnScrollChange,
    keepsEscape,
    onGiveWay,
  };
  const live = useRef(latest);
  live.current = latest;

  // `onGiveWay` once each time `rail.overruled` turns true, whether a render or a measure sees it first.
  const insisted = useRef(false);
  const noteOverruled = useCallback((now: boolean) => {
    const before = insisted.current;
    insisted.current = now;
    if (now && !before) live.current.onGiveWay?.();
  }, []);
  useEffect(() => {
    noteOverruled(overruledNow(rail));
  });
  const contentSelector = selectors?.content ?? DEFAULT_SELECTORS.content;
  const surfaceSelector = selectors?.surface ?? DEFAULT_SELECTORS.surface;
  const headerSelector = selectors?.header ?? DEFAULT_SELECTORS.header;

  // Lights the marks of the pointed-at and the selected thread, from the marks the last measure found. Writes
  // only: pointing from card to card measures nothing.
  const relight = useCallback(() => {
    const current = live.current;
    const want = new Map<HTMLElement, string>();
    if (current.litId !== null) for (const mark of painted.current.get(current.litId) ?? []) want.set(mark, 'near');
    if (current.activeId !== null) {
      for (const mark of painted.current.get(current.activeId) ?? []) want.set(mark, 'active');
    }
    for (const mark of litNow.current.keys()) if (!want.has(mark)) mark.removeAttribute(LIT);
    for (const [mark, strength] of want) if (litNow.current.get(mark) !== strength) mark.setAttribute(LIT, strength);
    litNow.current = want;
  }, []);

  // The scroll element the layout holds now: a measure still queued for one it let go of (unmount, or another
  // element) writes nothing, since nothing would take its writes back.
  const holding = useRef<HTMLElement | null>(null);
  const sync = useCallback(() => {
    if (holding.current !== scrollViewport) return;
    const current = live.current;
    const content = scrollViewport.querySelector<HTMLElement>(current.selectors.content);
    const surface = scrollViewport.querySelector<HTMLElement>(current.selectors.surface);
    if (content === null || surface === null) {
      setMeasure((previous) => (sameMeasure(previous, NO_MEASURE) ? previous : NO_MEASURE));
      return;
    }
    // The wrapper whose padding is the text's side room. Never the scroll element itself: the gutter is written there.
    const frame = content.parentElement === scrollViewport ? null : content.parentElement;
    const pageWidth = scrollViewport.clientWidth;
    const at = `${window.innerWidth}:${pageWidth}`;
    const known = naturalPadding.current;
    if (known === null || known.at !== at || known.frame !== frame) {
      // The side room the text has when the layout asks for nothing: measured with the tight mark off. The one
      // place a write comes before a read, and only when the page's width changed.
      const tight = frame?.hasAttribute(TIGHT) === true;
      if (tight) frame?.removeAttribute(TIGHT);
      const frameStyle = frame === null ? null : getComputedStyle(frame);
      naturalPadding.current = { at, frame, value: pixels(frameStyle?.paddingLeft) + pixels(frameStyle?.paddingRight) };
      if (tight) frame?.setAttribute(TIGHT, '');
    }
    const padding = naturalPadding.current!.value;

    // Every read, before any write.
    const view = scrollViewport.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const widest = Number.parseFloat(getComputedStyle(content).maxWidth);
    const offset = scrollViewport.scrollTop - view.top;
    const found = current.open.map((thread) => {
      const marks = current.marksOf(surface, thread.id);
      const first = marks[0];
      return { thread, marks, top: first === undefined ? null : Math.round(first.getBoundingClientRect().top + offset) };
    });
    const header =
      current.selectors.header === undefined ? null : surface.querySelector<HTMLElement>(current.selectors.header);
    const toolsTop = Math.round((header?.getBoundingClientRect().top ?? contentRect.top) + offset);
    const viewHeight = scrollViewport.clientHeight;
    const padRight = current.list ? pixels(getComputedStyle(scrollViewport).paddingRight) : 0;
    const railRoom = current.rail.roomNow(scrollViewport);
    const railGain = current.rail.gain();
    const stale = new Set(surface.querySelectorAll<HTMLElement>(`[${ANCHOR}]`));
    const tightHeld = frame?.hasAttribute(TIGHT) === true;

    const textWidth = Number.isFinite(widest) ? widest : contentRect.width;
    const none = current.open.length === 0 && !current.listed;
    const phone = window.innerWidth < PHONE_BELOW;
    let geometry = none || phone ? NO_BESIDE : besideGeometry(pageWidth, textWidth, padding);
    if (!none && !phone && geometry.mode === 'sheet' && held.current?.element === scrollViewport && held.current.beside) {
      // The gutter can bring a scrollbar that takes the very width that made room for it. Having had room, the
      // cards keep it until the page is clearly narrower.
      const wider = besideGeometry(pageWidth + BESIDE_HOLD, textWidth, padding);
      if (wider.mode === 'beside') geometry = wider;
    }
    held.current = { element: scrollViewport, beside: geometry.mode === 'beside' };
    const closedWidth = pageWidth + railRoom;
    let railClosed = besideGeometry(closedWidth, textWidth, padding);
    if (railClosed.mode === 'sheet' && railHeld.current?.element === scrollViewport && railHeld.current.wanted) {
      // The same hold for the rail: a rail asked to close is not told it is free because the gutter's scrollbar
      // took a few px, or a host that reopens it on that would close and open it in a loop.
      railClosed = besideGeometry(closedWidth + BESIDE_HOLD, textWidth, padding);
    }
    const railOpen = besideGeometry(closedWidth - railGain, textWidth, padding);
    const wanted =
      !none &&
      !phone &&
      railClosed.mode === 'beside' &&
      (current.list ? railOpen.mode !== 'beside' : railOpen.crowded);
    railHeld.current = { element: scrollViewport, wanted };
    const contentTop = Math.round(contentRect.top + offset);
    // Read now, not from the last render: the host's state may have changed since.
    const overruled = overruledNow(current.rail);

    // Every write.
    noteOverruled(overruled);
    if (!wanted || !overruled) current.rail.ask(wanted);
    // The tight mark, in both arrangements: only ever the layout's own, on the content's wrapper.
    // Only a mark the layout put on is ever taken off: one the host put on is the host's.
    const tightFrame = geometry.tight ? frame : null;
    const tightMine = tightOn.current;
    if (tightMine !== null && tightMine !== tightFrame) {
      tightMine.removeAttribute(TIGHT);
      tightOn.current = null;
    }
    if (tightFrame !== null && !tightHeld) {
      tightFrame.setAttribute(TIGHT, '');
      tightOn.current = tightFrame;
    }
    const anchors = new Map<string, number>();
    const marksById = new Map<string, readonly HTMLElement[]>();
    for (const { thread, marks, top } of found) {
      const first = marks[0];
      if (first === undefined || top === null) {
        if (thread.anchorless === true || thread.placeAtTop === true) anchors.set(thread.id, contentTop);
        continue;
      }
      anchors.set(thread.id, top);
      marksById.set(thread.id, marks);
      stale.delete(first);
      if (first.getAttribute(ANCHOR) !== thread.id) first.setAttribute(ANCHOR, thread.id);
      if (geometry.mode === 'sheet') {
        const label = thread.markLabel ?? current.markLabel;
        if (first.getAttribute('tabindex') !== '0') first.setAttribute('tabindex', '0');
        if (first.getAttribute('role') !== 'button') first.setAttribute('role', 'button');
        if (first.getAttribute('aria-label') !== label) first.setAttribute('aria-label', label);
      } else {
        if (first.getAttribute('tabindex') !== '-1') first.setAttribute('tabindex', '-1');
        first.removeAttribute('role');
        first.removeAttribute('aria-label');
      }
    }
    for (const mark of stale) releaseAnchor(mark);
    painted.current = marksById;
    relight();
    const next: Measure = { ready: true, geometry, contentTop, viewHeight, toolsTop, padRight, anchors };
    setMeasure((previous) => (sameMeasure(previous, next) ? previous : next));
  }, [scrollViewport, relight, noteOverruled]);

  // A rail that is taken away, or replaced, is let go before the next one is asked.
  const askRail = rail.ask;
  useLayoutEffect(() => () => askRail(false), [askRail, scrollViewport]);

  // Declared before the first measure below, which it lets through.
  useLayoutEffect(() => {
    holding.current = scrollViewport;
    return () => {
      holding.current = null;
    };
  }, [scrollViewport]);

  useLayoutEffect(() => {
    sync();
  }, [sync, open, list, listed, marksOf, rail, contentSelector, surfaceSelector, headerSelector]);

  useLayoutEffect(() => {
    relight();
  }, [relight, activeId, litId]);

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(scrollViewport);
    const content = scrollViewport.querySelector(contentSelector);
    if (content !== null) resize?.observe(content);
    let last = 0;
    let trailing = 0;
    const paced = () => {
      const wait = MUTATION_SYNC_MS - (performance.now() - last);
      if (wait <= 0) {
        last = performance.now();
        schedule();
        return;
      }
      if (trailing !== 0) return;
      trailing = window.setTimeout(() => {
        trailing = 0;
        last = performance.now();
        schedule();
      }, wait);
    };
    // The layout's own drawing is inside the scroll element: only what changes outside its layer is measured again.
    const mutation = new MutationObserver((records) => {
      const layer = layerRef.current;
      if (records.some((record) => layer === null || !(record.target instanceof Node && layer.contains(record.target)))) {
        paced();
      }
    });
    mutation.observe(scrollViewport, { childList: true, subtree: true });
    const around = new MutationObserver(paced);
    if (scrollViewport.parentElement !== null) around.observe(scrollViewport.parentElement, { childList: true });
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      if (trailing !== 0) window.clearTimeout(trailing);
      resize?.disconnect();
      mutation.disconnect();
      around.disconnect();
    };
  }, [scrollViewport, sync, contentSelector]);

  // Unmount (or another scroll element): every mark and the tight mark are released. A layout cleanup declared
  // before the last `resize` below, so a host that measures on it finds the document as it was; and before the
  // next element's first measure, so the marks found there are not forgotten.
  useLayoutEffect(
    () => () => {
      for (const mark of scrollViewport.querySelectorAll<HTMLElement>(`[${ANCHOR}], [${LIT}]`)) releaseAnchor(mark);
      tightOn.current?.removeAttribute(TIGHT);
      tightOn.current = null;
      painted.current = new Map();
      litNow.current = new Map();
    },
    [scrollViewport],
  );

  const { geometry, anchors, contentTop } = measure;
  const mode = geometry.mode;
  // Before the first measure the page's width is not known: neither the sheet nor own scroll may be assumed.
  const ready = measure.ready;
  const sheet = !list && ready && mode === 'sheet';
  const nothingListed = open.length === 0 && resolved.length === 0 && !goneArrival;
  const placement = !list || !ready || nothingListed ? null : mode === 'beside' ? 'margin' : 'top';
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (placement === null) return;
    const made = document.createElement('div');
    made.setAttribute('data-comments-list-host', placement);
    made.className = placement === 'margin' ? 'sticky top-0 z-10 h-0' : '-mb-3';
    scrollViewport.prepend(made);
    setHost(made);
    return () => {
      made.remove();
      setHost(null);
    };
  }, [scrollViewport, placement]);

  // The gutter, written only by the beside arrangement. The host's own inline value is put back, unless the host
  // wrote another one in the meantime: then the host's stays.
  const gutter = list ? 0 : geometry.gutter;
  useLayoutEffect(() => {
    if (gutter === 0) return;
    const before = scrollViewport.style.paddingRight;
    const wrote = `${gutter}px`;
    scrollViewport.style.paddingRight = wrote;
    return () => {
      if (scrollViewport.style.paddingRight === wrote) scrollViewport.style.paddingRight = before;
    };
  }, [scrollViewport, gutter]);

  // The room the list needs, for the host to keep: the list arrangement writes none. Told before the `resize`
  // below, so a host that keeps it at once is measured with it.
  const listGutter = placement === 'margin' ? geometry.gutter : 0;
  const listTight = placement === 'margin' && geometry.tight;
  const room = `${listGutter}:${listTight}`;
  const told = useRef(AT_REST);
  useLayoutEffect(() => {
    if (told.current === room) return;
    told.current = room;
    live.current.onRoomChange?.({ gutter: listGutter, tight: listTight });
  }, [room, listGutter, listTight]);
  useLayoutEffect(
    () => () => {
      if (told.current === AT_REST) return;
      told.current = AT_REST;
      live.current.onRoomChange?.({ gutter: 0, tight: false });
    },
    [],
  );

  // The host's measured parts follow the gutter and the tight mark, in both arrangements: one `resize` when
  // either is put on, changed or taken off, or when the room passes between the layout's padding and the host's,
  // and the last one when the layout leaves (after the marks, the padding and the room above are back).
  const shape =
    geometry.gutter === 0 && !geometry.tight ? AT_REST : `${list ? 'list' : 'beside'}:${geometry.gutter}:${geometry.tight}`;
  const shaped = useRef(AT_REST);
  useLayoutEffect(() => {
    if (shaped.current === shape) return;
    shaped.current = shape;
    window.dispatchEvent(new Event('resize'));
  }, [shape, scrollViewport]);
  useLayoutEffect(
    () => () => {
      if (shaped.current === AT_REST) return;
      shaped.current = AT_REST;
      window.dispatchEvent(new Event('resize'));
    },
    [scrollViewport],
  );

  const placed = useMemo(
    () =>
      open
        .filter((thread) => anchors.has(thread.id))
        .map((thread, index) => ({ thread, index }))
        .sort(
          (left, right) =>
            (anchors.get(left.thread.id) ?? 0) - (anchors.get(right.thread.id) ?? 0) || left.index - right.index,
        )
        .map((entry) => entry.thread),
    [open, anchors],
  );

  const arrived = useRef<string | null>(null);
  useEffect(() => {
    if (arrivalId === undefined || arrived.current === arrivalId) return;
    if (!loaded) return;
    const thread = threads.find((entry) => entry.id === arrivalId);
    // Gone, resolved or a whole-page comment: the list. Any other (`placeAtTop` too) waits to be placed and is
    // opened where it is.
    if (thread === undefined || thread.resolved || thread.anchorless === true) {
      arrived.current = arrivalId;
      onArrivalHandled?.(arrivalId);
      if (thread === undefined) setGoneFor(listKey);
      else {
        if (thread.resolved) setResolvedFor(listKey);
        onSelect(arrivalId);
      }
      if (!list) onArrivalElsewhere?.();
      return;
    }
    if (!anchors.has(arrivalId)) return;
    arrived.current = arrivalId;
    onArrivalHandled?.(arrivalId);
    onSelect(arrivalId);
    if (!list && geometry.mode !== 'sheet') {
      live.current.marksOf(scrollViewport, arrivalId)[0]?.scrollIntoView?.({ block: 'center' });
    }
  }, [
    arrivalId,
    loaded,
    threads,
    anchors,
    onSelect,
    onArrivalHandled,
    onArrivalElsewhere,
    scrollViewport,
    geometry.mode,
    list,
    listKey,
  ]);

  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const cardObserver = useRef<ResizeObserver | null>(null);
  const cardNodes = useRef(new Map<string, HTMLElement>());
  const noteHeight = useCallback((id: string, height: number) => {
    setHeights((previous) => {
      if (previous.get(id) === height) return previous;
      return new Map(previous).set(id, height);
    });
  }, []);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const id = node.getAttribute('data-beside-thread');
        if (id !== null) noteHeight(id, Math.round(node.offsetHeight));
      }
    });
    cardObserver.current = observer;
    for (const node of cardNodes.current.values()) observer.observe(node);
    return () => {
      observer.disconnect();
      cardObserver.current = null;
    };
  }, [noteHeight]);
  const cardRefs = useRef(new Map<string, (node: HTMLElement | null) => void>());
  useEffect(() => {
    const known = new Set(open.map((thread) => thread.id));
    for (const id of cardRefs.current.keys()) if (!known.has(id)) cardRefs.current.delete(id);
    setHeights((previous) => {
      if ([...previous.keys()].every((id) => known.has(id))) return previous;
      return new Map([...previous].filter(([id]) => known.has(id)));
    });
  }, [open]);
  const cardRef = useCallback(
    (id: string) => {
      const kept = cardRefs.current.get(id);
      if (kept !== undefined) return kept;
      const made = (node: HTMLElement | null) => {
        const known = cardNodes.current.get(id);
        if (known !== undefined && known !== node) {
          cardObserver.current?.unobserve(known);
          cardNodes.current.delete(id);
        }
        if (node === null || known === node) return;
        cardNodes.current.set(id, node);
        cardObserver.current?.observe(node);
        noteHeight(id, Math.round(node.offsetHeight));
      };
      cardRefs.current.set(id, made);
      return made;
    },
    [noteHeight],
  );

  const beside = !list && mode === 'beside';
  // The cards are drawn in an element of the layout's own, not in the scroll element directly: React keeps its
  // event listeners on whatever element a portal is given, and they must go when the layout does.
  const [besideHost, setBesideHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!beside) return;
    const made = document.createElement('div');
    made.setAttribute('data-comments-beside-host', '');
    made.style.display = 'contents';
    scrollViewport.append(made);
    setBesideHost(made);
    return () => {
      made.remove();
      setBesideHost(null);
    };
  }, [scrollViewport, beside]);
  const measured = !beside || placed.every((thread) => heights.has(thread.id));
  const tops = useMemo(
    () =>
      stackBeside(
        placed.map((thread) => ({
          id: thread.id,
          anchorTop: (anchors.get(thread.id) ?? contentTop) - CARD_LIFT,
          height: Math.max(0, (heights.get(thread.id) ?? 0) - 2 * CARD_PAD),
        })),
        { gap: BESIDE_CARD_GAP, activeId, minTop: Math.max(0, contentTop - CARD_LIFT) },
      ),
    [placed, anchors, heights, activeId, contentTop],
  );
  // Cards take their first places without moving there; only later changes are animated.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!measured || !beside) {
      setSettled(false);
      return;
    }
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [measured, beside]);

  const lastActive = useRef<string | null>(null);
  const focusBack = useCallback(
    (id: string | null) => {
      if (id === null) return;
      requestAnimationFrame(() => {
        // Focus is never taken from a field the reader is in.
        const field = document.activeElement?.closest(EDITABLE) ?? null;
        if (field !== null && layerRef.current?.contains(field) !== true) return;
        const target =
          layerRef.current?.querySelector<HTMLElement>(`[data-annotation-id="${escapeAttributeValue(id)}"]`) ??
          live.current.marksOf(scrollViewport, id)[0];
        target?.focus({ preventScroll: true });
      });
    },
    [scrollViewport],
  );
  const close = useCallback(() => {
    const id = live.current.activeId;
    onDeselect();
    focusBack(id);
  }, [onDeselect, focusBack]);

  // The selected thread went away (deleted or resolved): let go of it and move focus to a neighbour.
  const lastOrder = useRef<readonly string[]>([]);
  useEffect(() => {
    if (activeId !== null) {
      lastActive.current = activeId;
      lastOrder.current = open.map((thread) => thread.id);
      return;
    }
    const previous = lastActive.current;
    if (previous === null || selectedId !== previous) return;
    lastActive.current = null;
    if (!loaded) return;
    const still = threads.find((thread) => thread.id === previous);
    if (still !== undefined && !still.resolved) return;
    onDeselect();
    const held = document.activeElement;
    if (held !== null && held !== document.body && layerRef.current?.contains(held) !== true) return;
    const order = lastOrder.current;
    const at = order.indexOf(previous);
    const left = new Set(open.map((thread) => thread.id));
    const next =
      order.slice(at + 1).find((id) => left.has(id)) ??
      [...order.slice(0, Math.max(at, 0))].reverse().find((id) => left.has(id)) ??
      null;
    focusBack(next);
  }, [activeId, selectedId, loaded, threads, onDeselect, open, focusBack]);

  // Selecting a thread moves focus to its card, unless the reader is typing somewhere else.
  useEffect(() => {
    if (activeId === null || sheet) return;
    const frame = requestAnimationFrame(() => {
      const layer = layerRef.current;
      if (layer === null) return;
      const target = layer.querySelector<HTMLElement>(`[data-annotation-id="${escapeAttributeValue(activeId)}"]`);
      const held = document.activeElement;
      if (held instanceof HTMLElement) {
        if (target?.contains(held) === true) return;
        if (!layer.contains(held) && held.closest(EDITABLE) !== null) return;
      }
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, sheet]);

  // In the list, a selected card is brought into the list's view and its words into the page's.
  const pressedAt = useRef(0);
  useEffect(() => {
    if (activeId === null || placement === null) return;
    const fromList = performance.now() - pressedAt.current < PRESS_WINDOW_MS;
    const thread = live.current.open.find((entry) => entry.id === activeId);
    const wordless = thread === undefined || thread.anchorless === true;
    // A `placeAtTop` thread is waited on like any other: its words may be painted a frame or two late.
    let tries = 0;
    let frame = 0;
    const settle = () => {
      const box = layerRef.current;
      const card =
        box?.querySelector<HTMLElement>(`[data-beside-thread="${escapeAttributeValue(activeId)}"]`) ?? null;
      if (placement === 'top') {
        if (!fromList) card?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      if (box !== null && card !== null) cardIntoList(box, card);
      if (wordless) return;
      const mark = live.current.marksOf(scrollViewport, activeId)[0];
      if (mark !== undefined) {
        wordsIntoView(scrollViewport, mark, false);
        return;
      }
      tries += 1;
      if (tries < 30) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [activeId, placement, scrollViewport]);

  useEffect(() => {
    if (activeId === null || sheet) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // An Escape that ends an input method's composition belongs to the field it was typed in.
      if (isImeCompositionKey(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target !== null) {
        // The host's own element keeps the key.
        if (live.current.keepsEscape?.(target) === true) return;
        const inLayer = layerRef.current?.contains(target) === true;
        // A field in a card keeps it (its box closes). A field outside the cards does not: the page's own text
        // may be one, and Escape there lets go of the thread (focus stays in the field, see `focusBack`).
        if (inLayer && target.closest(EDITABLE) !== null) return;
        // Inside a dialog or menu that is not the layout's it is theirs (a native `<dialog>` has the role without
        // the attribute).
        if (
          !inLayer &&
          target.closest('dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null
        ) {
          return;
        }
      }
      event.preventDefault();
      close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target === null) return;
      if (layerRef.current?.contains(target) === true) return;
      if (target.closest(MARK_SELECTOR) !== null) return;
      if (target === scrollViewport) {
        // A press on the scroll element's own scrollbar is not a press on the page.
        const box = scrollViewport.getBoundingClientRect();
        const left = box.left + scrollViewport.clientLeft;
        const top = box.top + scrollViewport.clientTop;
        if (
          event.clientX < left ||
          event.clientX >= left + scrollViewport.clientWidth ||
          event.clientY < top ||
          event.clientY >= top + scrollViewport.clientHeight
        ) {
          return;
        }
      }
      onDeselect();
    };
    document.addEventListener('keydown', onKey);
    scrollViewport.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      scrollViewport.removeEventListener('pointerdown', onPointer);
    };
  }, [activeId, sheet, close, onDeselect, scrollViewport]);

  // In sheet mode a thread's words are a button: Enter or Space selects the thread.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target instanceof Element ? event.target : null;
      const id = target?.getAttribute(ANCHOR) ?? null;
      if (id === null || target?.getAttribute('role') !== 'button') return;
      event.preventDefault();
      onSelect(id);
    };
    scrollViewport.addEventListener('keydown', onKey);
    return () => scrollViewport.removeEventListener('keydown', onKey);
  }, [scrollViewport, onSelect]);

  // While the host's sheet covers the foot of the page, the page gets that much room at its end so the words of
  // the open thread can sit above the sheet. The room goes once the page is scrolled back out of it.
  const sheetElement = useRef<HTMLElement | null>(null);
  const sheetRef = useCallback((element: HTMLElement | null) => {
    sheetElement.current = element;
  }, []);
  const bottom = useRef<{ readonly before: string; readonly wrote: string; readonly added: number } | null>(null);
  const sheetRoom = useRef<(() => void) | null>(null);
  const hasSheet = renderSheet !== undefined;
  useEffect(() => {
    if (activeId === null || !sheet || !hasSheet) return;
    sheetRoom.current?.();
    let frame = 0;
    let tries = 0;
    const place = () => {
      const drawn = sheetElement.current;
      const mark = live.current.marksOf(scrollViewport, activeId)[0];
      if (mark === undefined || drawn === null || drawn.offsetHeight === 0) {
        tries += 1;
        if (tries < 30) frame = requestAnimationFrame(place);
        else mark?.scrollIntoView?.({ block: 'center' });
        return;
      }
      const view = scrollViewport.getBoundingClientRect();
      const sheetTop = window.innerHeight - drawn.offsetHeight;
      const room = Math.max(0, Math.min(view.bottom, sheetTop) - view.top);
      const added = Math.max(0, view.bottom - sheetTop);
      const wrote = `${added}px`;
      bottom.current = { before: bottom.current?.before ?? scrollViewport.style.paddingBottom, wrote, added };
      scrollViewport.style.paddingBottom = wrote;
      const wanted = view.top + room * SHEET_TEXT_SHARE;
      scrollViewport.scrollTop += mark.getBoundingClientRect().top - wanted;
    };
    frame = requestAnimationFrame(place);
    return () => {
      cancelAnimationFrame(frame);
      const kept = bottom.current;
      if (kept === null) return;
      const release = () => {
        const rest = scrollViewport.scrollHeight - kept.added - scrollViewport.clientHeight;
        if (scrollViewport.scrollTop > rest + 1) return;
        if (scrollViewport.style.paddingBottom === kept.wrote) scrollViewport.style.paddingBottom = kept.before;
        bottom.current = null;
        scrollViewport.removeEventListener('scroll', release);
        sheetRoom.current = null;
      };
      sheetRoom.current = () => {
        scrollViewport.removeEventListener('scroll', release);
        sheetRoom.current = null;
      };
      scrollViewport.addEventListener('scroll', release, { passive: true });
      release();
    };
  }, [activeId, sheet, hasSheet, scrollViewport]);
  useEffect(
    () => () => {
      sheetRoom.current?.();
      if (bottom.current === null) return;
      if (scrollViewport.style.paddingBottom === bottom.current.wrote) {
        scrollViewport.style.paddingBottom = bottom.current.before;
      }
      bottom.current = null;
    },
    [scrollViewport],
  );

  // The list fades at an edge that has more cards beyond it (comments.css reads the attribute).
  const more = placement === 'margin' && host !== null;
  useLayoutEffect(() => {
    const box = layerRef.current;
    if (!more || box === null) return;
    const mark = () => {
      const above = box.scrollTop > 1;
      const below = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
      const next = above && below ? 'both' : above ? 'above' : below ? 'below' : null;
      if (next === null) box.removeAttribute('data-comments-more');
      else if (box.getAttribute('data-comments-more') !== next) box.setAttribute('data-comments-more', next);
    };
    mark();
    box.addEventListener('scroll', mark, { passive: true });
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(mark);
    watch?.observe(box);
    for (const child of box.children) watch?.observe(child);
    return () => {
      box.removeEventListener('scroll', mark);
      watch?.disconnect();
    };
  }, [more, rows.length, goneArrival, measure.viewHeight]);

  // The layout brings a selected thread's words into view itself in the list, and above the sheet in sheet mode.
  const ownsScroll =
    ready &&
    (list || (mode === 'sheet' && !(open.length === 0 && typeof window !== 'undefined' && window.innerWidth >= PHONE_BELOW)));
  useLayoutEffect(() => {
    if (!ownsScroll) return;
    live.current.onOwnScrollChange?.(true);
    return () => live.current.onOwnScrollChange?.(false);
  }, [ownsScroll]);

  const activeThread = activeId === null ? undefined : open.find((thread) => thread.id === activeId);

  const status = (
    <p role="status" aria-live="polite" className="sr-only" data-comments-notice="">
      {notice}
    </p>
  );

  if (!ready) return status;

  if (sheet) {
    return (
      <>
        {renderSheet?.({
          open: activeThread !== undefined,
          threadId: activeThread?.id ?? null,
          label: words.sheet,
          onClose: close,
          sheetRef,
          children:
            activeThread === undefined ? null : (
              <div data-comments-beside="sheet" data-beside-thread={activeThread.id} data-beside-active="">
                <ThreadSlot id={activeThread.id} selected onSelect={onSelect} render={renderThread} />
              </div>
            ),
        })}
        {status}
      </>
    );
  }

  const light = (target: EventTarget | null) => {
    const id =
      target instanceof Element
        ? (target.closest('[data-annotation-id]')?.getAttribute('data-annotation-id') ?? null)
        : null;
    setLitId((previous) => (previous === id ? previous : id));
  };

  if (list) {
    const ordered = open
      .map((thread, index) => ({ thread, index }))
      .sort(
        (left, right) =>
          (anchors.get(left.thread.id) ?? Number.POSITIVE_INFINITY) -
            (anchors.get(right.thread.id) ?? Number.POSITIVE_INFINITY) || left.index - right.index,
      )
      .map((entry) => entry.thread);
    const margin = placement === 'margin';
    const top = Math.max(0, measure.toolsTop + LIST_DROP - CARD_PAD);
    const row = (thread: BesideThread, index: number) => (
      <div
        key={thread.id}
        role="listitem"
        data-beside-thread={thread.id}
        data-beside-active={thread.id === activeId ? '' : undefined}
        style={{ marginTop: index === 0 ? 0 : BESIDE_CARD_GAP - 2 * CARD_PAD }}
      >
        <ThreadSlot id={thread.id} selected={thread.id === activeId} onSelect={onSelect} render={renderThread} />
      </div>
    );
    // A press on the open card's quote goes to its words, wherever they are.
    const toWords = (target: EventTarget | null) => {
      const quote = target instanceof Element ? target.closest(QUOTE_SELECTOR) : null;
      const id = quote?.closest('[data-annotation-id]')?.getAttribute('data-annotation-id') ?? null;
      if (id === null || id !== live.current.activeId) return;
      const mark = live.current.marksOf(scrollViewport, id)[0];
      if (mark !== undefined) wordsIntoView(scrollViewport, mark, true);
    };
    const column = (
      <div
        ref={layerRef}
        data-comments-beside="list"
        role="complementary"
        aria-label={words.comments}
        onPointerOver={(event) => light(event.target)}
        onPointerLeave={() => light(null)}
        onPointerDownCapture={() => {
          pressedAt.current = performance.now();
        }}
        onKeyDownCapture={() => {
          pressedAt.current = performance.now();
        }}
        onClick={(event) => toWords(event.target)}
        className={cn(
          margin &&
            'absolute overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        )}
        style={
          margin
            ? {
                top,
                right: -measure.padRight,
                width: BESIDE_GUTTER,
                maxHeight: Math.max(0, measure.viewHeight - top - LIST_FOOT),
                paddingInline: (BESIDE_GUTTER - BESIDE_CARD) / 2 - CARD_PAD,
              }
            : undefined
        }
      >
        {goneArrival ? (
          <p role="status" data-comments-gone="" className={LIST_WORDS}>
            {words.gone}
          </p>
        ) : null}
        <div role="list">{ordered.map(row)}</div>
        {resolved.length > 0 ? (
          <button
            type="button"
            data-comments-resolved-toggle=""
            aria-expanded={resolvedShown}
            onClick={(event) => {
              event.stopPropagation();
              setResolvedFor((shown) => (shown === listKey ? null : listKey));
            }}
            className={cn(
              LIST_WORDS,
              'block rounded-sm text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
            )}
          >
            {words.resolved}
          </button>
        ) : null}
        {resolvedShown && resolved.length > 0 ? (
          <div role="list" aria-label={words.resolved}>
            {resolved.map(row)}
          </div>
        ) : null}
      </div>
    );
    return (
      <>
        {host === null ? null : createPortal(column, host)}
        {status}
      </>
    );
  }

  const layer = (
    <div
      ref={layerRef}
      data-comments-beside="beside"
      role="complementary"
      aria-label={words.beside}
      onPointerOver={(event) => light(event.target)}
      onPointerLeave={() => light(null)}
      className="pointer-events-none absolute top-0 right-0 h-0"
      style={{ width: BESIDE_GUTTER }}
    >
      <div role="list">
        {placed.map((thread) => (
          <div
            key={thread.id}
            ref={cardRef(thread.id)}
            role="listitem"
            data-beside-thread={thread.id}
            data-beside-active={thread.id === activeId ? '' : undefined}
            data-beside-settled={settled ? '' : undefined}
            className={cn('pointer-events-auto absolute top-0', !measured && 'opacity-0')}
            style={{
              left: (BESIDE_GUTTER - BESIDE_CARD) / 2 - CARD_PAD,
              width: BESIDE_CARD + 2 * CARD_PAD,
              transform: `translateY(${(tops.get(thread.id) ?? 0) - CARD_PAD}px)`,
            }}
          >
            <ThreadSlot id={thread.id} selected={thread.id === activeId} onSelect={onSelect} render={renderThread} />
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <>
      {besideHost === null ? null : createPortal(layer, besideHost)}
      {status}
    </>
  );
});
