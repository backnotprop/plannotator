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
  /** The thread has no words in the text (they were edited away, or it is about a figure). It is placed at the
   *  top of the text, and a link to it is answered through `onArrivalElsewhere`. */
  anchorless?: boolean;
  /** The accessible name of the thread's words while they are the way to open it (`sheet` mode), such as
   *  "Comment by Charlie Dunn". Default: `labels.mark`. */
  markLabel?: string;
}

/**
 * A side rail of the host's that can give way when the cards need its room.
 * Keep the object stable: `useOverruled` is called as a hook on every render.
 */
export interface BesideRail {
  /** The width the rail takes from the page right now (0 when closed), measured from the scroll element. */
  roomNow(viewport: HTMLElement): number;
  /** The width the page gains when the rail is closed. */
  gain(): number;
  /** Ask the rail to close (`true`) or say it is free to come back (`false`). */
  ask(wanted: boolean): void;
  /** The reader opened the rail by hand while it was asked to stay closed. */
  overruled(): boolean;
  /** `overruled` as a hook, so the layout hears of it. */
  useOverruled(): boolean;
}

const NO_RAIL: BesideRail = {
  roomNow: () => 0,
  gain: () => 0,
  ask: () => {},
  overruled: () => false,
  useOverruled: () => false,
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
  /** The linked comment cannot be shown beside its words (gone, resolved or anchorless): turn to the list. */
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
  /** The layout wants this much room (`arrangement="list"` writes none itself, see below), or gives it back. */
  onRoomChange?(room: { gutter: number; tight: boolean }): void;
  /** The layout scrolls the page to a selected thread's words itself (`true`), so the host's viewer should not
   *  also centre them; `false` when it stops, and on unmount. */
  onOwnScrollChange?(owns: boolean): void;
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
 *   on the marks of the pointed-at and the selected thread, and in `sheet`
 *   mode `tabindex`, `role="button"` and `aria-label` on the first mark.
 * - Both arrangements, listeners and observers: a `ResizeObserver` and a
 *   `MutationObserver` on the scroll element (and one on its parent),
 *   `keydown` on the scroll element and, while a thread is selected,
 *   `keydown` on the document and `pointerdown` on the scroll element.
 * - Both arrangements: `rail.ask(...)`, ended with `rail.ask(false)`.
 * - `beside` only: one element appended to the scroll element
 *   (`data-comments-beside-host`, `display: contents`) that holds the
 *   cards, `padding-right` (the gutter) inline on the scroll element, `data-comments-tight` on the content's wrapper, and a `resize`
 *   event on `window` each time either changes, so that the host's measured
 *   parts follow. In `sheet` mode with a sheet, `padding-bottom` inline on
 *   the scroll element while the sheet covers the words. The inline values
 *   that were there before are put back.
 * - `list` only: one element prepended to the scroll element
 *   (`data-comments-list-host`, `margin` or `top`) that holds the list. No
 *   padding is written and no `resize` is sent: the host keeps the room the
 *   list needs at the right of the scroll element itself, told through
 *   `onRoomChange` (the list is drawn over the scroll element's right
 *   padding, or over its right edge when it has none).
 *
 * While mounted, do not write `padding-right` or `padding-bottom` inline on
 * the scroll element.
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
  notice,
  labels,
}: CommentsBesideProps) {
  const words = useMemo(() => ({ ...DEFAULT_LABELS, ...labels }), [labels]);
  const railInsisted = rail.useOverruled();
  useEffect(() => {
    if (railInsisted) onGiveWay?.();
  }, [railInsisted, onGiveWay]);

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
  const naturalPadding = useRef<{ readonly at: string; readonly value: number } | null>(null);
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
  };
  const live = useRef(latest);
  live.current = latest;
  const contentSelector = selectors?.content ?? DEFAULT_SELECTORS.content;
  const surfaceSelector = selectors?.surface ?? DEFAULT_SELECTORS.surface;
  const headerSelector = selectors?.header ?? DEFAULT_SELECTORS.header;

  const sync = useCallback(() => {
    const current = live.current;
    const content = scrollViewport.querySelector<HTMLElement>(current.selectors.content);
    const surface = scrollViewport.querySelector<HTMLElement>(current.selectors.surface);
    if (content === null || surface === null) {
      setMeasure((previous) => (sameMeasure(previous, NO_MEASURE) ? previous : NO_MEASURE));
      return;
    }
    const view = scrollViewport.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    // The wrapper whose padding is the text's side room. Never the scroll element itself: the gutter is written there.
    const frame = content.parentElement === scrollViewport ? null : content.parentElement;
    const pageWidth = scrollViewport.clientWidth;
    const at = `${window.innerWidth}:${pageWidth}`;
    if (naturalPadding.current?.at !== at) {
      // The side room the text has when the layout asks for nothing: measured with the tight mark off.
      const tight = frame?.hasAttribute(TIGHT) === true;
      if (tight) frame?.removeAttribute(TIGHT);
      const frameStyle = frame === null ? null : getComputedStyle(frame);
      naturalPadding.current = { at, value: pixels(frameStyle?.paddingLeft) + pixels(frameStyle?.paddingRight) };
      if (tight) frame?.setAttribute(TIGHT, '');
    }
    const padding = naturalPadding.current.value;
    const widest = Number.parseFloat(getComputedStyle(content).maxWidth);
    const textWidth = Number.isFinite(widest) ? widest : contentRect.width;
    const none = current.open.length === 0 && !current.listed;
    const phone = window.innerWidth < PHONE_BELOW;
    const geometry = none || phone ? NO_BESIDE : besideGeometry(pageWidth, textWidth, padding);
    const closedWidth = pageWidth + current.rail.roomNow(scrollViewport);
    const railClosed = besideGeometry(closedWidth, textWidth, padding);
    const railOpen = besideGeometry(closedWidth - current.rail.gain(), textWidth, padding);
    const wanted =
      !none &&
      !phone &&
      railClosed.mode === 'beside' &&
      (current.list ? railOpen.mode !== 'beside' : railOpen.crowded);
    if (!wanted || !current.rail.overruled()) current.rail.ask(wanted);
    // The tight mark is the layout's own write, so it is kept off in the list arrangement.
    const tightFrame = !current.list && geometry.tight ? frame : null;
    for (const marked of scrollViewport.querySelectorAll<HTMLElement>(`[${TIGHT}]`)) {
      if (marked !== tightFrame) marked.removeAttribute(TIGHT);
    }
    if (tightFrame !== null && !tightFrame.hasAttribute(TIGHT)) tightFrame.setAttribute(TIGHT, '');
    const offset = scrollViewport.scrollTop - view.top;
    const contentTop = Math.round(contentRect.top + offset);
    const anchors = new Map<string, number>();
    for (const mark of surface.querySelectorAll<HTMLElement>(`[${LIT}]`)) mark.removeAttribute(LIT);
    const stale = new Set(surface.querySelectorAll<HTMLElement>(`[${ANCHOR}]`));
    for (const thread of current.open) {
      const marks = current.marksOf(surface, thread.id);
      const first = marks[0];
      if (first === undefined) {
        if (thread.anchorless === true) anchors.set(thread.id, contentTop);
        continue;
      }
      anchors.set(thread.id, Math.round(first.getBoundingClientRect().top + offset));
      first.setAttribute(ANCHOR, thread.id);
      stale.delete(first);
      if (geometry.mode === 'sheet') {
        first.tabIndex = 0;
        first.setAttribute('role', 'button');
        first.setAttribute('aria-label', thread.markLabel ?? current.markLabel);
      } else {
        first.tabIndex = -1;
        first.removeAttribute('role');
        first.removeAttribute('aria-label');
      }
      if (thread.id === current.activeId || thread.id === current.litId) {
        for (const mark of marks) mark.setAttribute(LIT, thread.id === current.activeId ? 'active' : 'near');
      }
    }
    for (const mark of stale) releaseAnchor(mark);
    const header =
      current.selectors.header === undefined ? null : surface.querySelector<HTMLElement>(current.selectors.header);
    const next: Measure = {
      ready: true,
      geometry,
      contentTop,
      viewHeight: scrollViewport.clientHeight,
      toolsTop: Math.round((header?.getBoundingClientRect().top ?? contentRect.top) + offset),
      padRight: current.list ? pixels(getComputedStyle(scrollViewport).paddingRight) : 0,
      anchors,
    };
    setMeasure((previous) => (sameMeasure(previous, next) ? previous : next));
  }, [scrollViewport]);

  useLayoutEffect(() => {
    sync();
  }, [sync, open, activeId, litId, list, listed, marksOf, rail, contentSelector, surfaceSelector, headerSelector]);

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

  // Unmount (or another scroll element): every mark and the tight mark are released and the rail is let go.
  useEffect(
    () => () => {
      for (const mark of scrollViewport.querySelectorAll<HTMLElement>(`[${ANCHOR}], [${LIT}]`)) releaseAnchor(mark);
      for (const marked of scrollViewport.querySelectorAll<HTMLElement>(`[${TIGHT}]`)) marked.removeAttribute(TIGHT);
      live.current.rail.ask(false);
    },
    [scrollViewport],
  );

  const { geometry, anchors, contentTop } = measure;
  const mode = geometry.mode;
  const sheet = !list && mode === 'sheet';
  const nothingListed = open.length === 0 && resolved.length === 0 && !goneArrival;
  const placement = !list || !measure.ready || nothingListed ? null : mode === 'beside' ? 'margin' : 'top';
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

  // The gutter, written only by the beside arrangement. The host's own inline value is put back.
  const applied = useRef('0:false');
  useLayoutEffect(() => {
    if (list) {
      applied.current = '0:false';
      return;
    }
    const before = scrollViewport.style.paddingRight;
    if (geometry.gutter > 0) scrollViewport.style.paddingRight = `${geometry.gutter}px`;
    const now = `${geometry.gutter}:${geometry.tight}`;
    if (applied.current !== now) {
      applied.current = now;
      window.dispatchEvent(new Event('resize'));
    }
    return () => {
      scrollViewport.style.paddingRight = before;
    };
  }, [scrollViewport, list, geometry.gutter, geometry.tight]);

  const told = useRef('0:false');
  useLayoutEffect(() => {
    const now = `${geometry.gutter}:${geometry.tight}`;
    if (told.current === now) return;
    told.current = now;
    live.current.onRoomChange?.({ gutter: geometry.gutter, tight: geometry.tight });
  }, [geometry.gutter, geometry.tight]);
  useEffect(
    () => () => {
      if (told.current === '0:false') return;
      told.current = '0:false';
      live.current.onRoomChange?.({ gutter: 0, tight: false });
    },
    [],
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
        if (!layer.contains(held) && held.closest("input, textarea, [contenteditable='true']") !== null) return;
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
      const target = event.target instanceof Element ? event.target : null;
      const layer = layerRef.current;
      // Escape inside a box of the card closes that box, and inside a dialog or menu elsewhere it is theirs.
      if (
        target !== null &&
        layer?.contains(target) === true &&
        target.closest('textarea, input, [contenteditable]') !== null
      ) {
        return;
      }
      if (
        target !== null &&
        (layer === null || !layer.contains(target)) &&
        target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null
      ) {
        return;
      }
      event.preventDefault();
      close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target === null) return;
      if (layerRef.current?.contains(target) === true) return;
      if (target.closest(MARK_SELECTOR) !== null) return;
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
  const bottom = useRef<{ readonly before: string; readonly added: number } | null>(null);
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
      bottom.current = { before: bottom.current?.before ?? scrollViewport.style.paddingBottom, added };
      scrollViewport.style.paddingBottom = `${added}px`;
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
        scrollViewport.style.paddingBottom = kept.before;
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
      scrollViewport.style.paddingBottom = bottom.current.before;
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
    list || (mode === 'sheet' && !(open.length === 0 && typeof window !== 'undefined' && window.innerWidth >= PHONE_BELOW));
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
