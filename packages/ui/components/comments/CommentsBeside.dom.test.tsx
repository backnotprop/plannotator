/**
 * The comments layout on a plain host: a scroll element with painted marks, the package's own card drawn through
 * `renderThread`, no panel and no data layer.
 *
 * What these catch: a card that is not level with its words or a resolved thread that gets one; a selection that
 * does not light its words; text that moves on a selection; a sheet opened or own scroll claimed before the page
 * was measured; a card laid over the text on a narrow page; a layout that flips every frame at the width where the
 * gutter's scrollbar takes the room back; a rail asked to close twice while it is closing, or a crash when the host
 * stops passing one; Escape kept by a field outside the cards, or taken from a card's field, a foreign dialog (a
 * native `<dialog>` too), an input method's composition or an element the host keeps it for; focus taken from a field; a press on the scrollbar that lets go of the card; focus
 * dropped to the page when the open thread is resolved; one thread's hover or selection drawing the other threads
 * again, or measuring the page again; a list out of the order of the words, or one that scrolls the page when the
 * words are already in view; a linked comment handed over twice, left waiting for words that are gone, or a
 * `placeAtTop` one sent to the list or not waited for when its words are painted late; the list arrangement writing padding, or not following the tight mark and the
 * `resize` that goes with it; and, for both arrangements, anything left on the host's document after unmount (also
 * by a measure that runs after it), or a last `resize` sent before the document is back.
 *
 * Time: animation frames are a queue the tests run by hand (`flush`), so "nothing happened" is asserted after the
 * queue is empty, not after a sleep. Assertions compare strings, numbers and booleans, never elements.
 * Requires DOM (DOM_TESTS=1).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { StrictMode, act, useCallback, useMemo, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../../types';
import type { BesideRail, BesideSheetSlot, BesideThread, BesideThreadSlot, CommentsArrangement } from './CommentsBeside';

const hasDom = typeof document !== 'undefined';
const layoutModule = hasDom ? await import('./CommentsBeside') : null;
const cardModule = hasDom ? await import('../AnnotationCard') : null;

const TEXT_WIDTH = 896;
const VIEW_HEIGHT = 900;
const WIDE = TEXT_WIDTH + 400;
const MIDDLE = TEXT_WIDTH + 80;
const NARROW = 600;
/** The narrowest page that holds the gutter beside this fixture's text (no side room of its own). */
const THRESHOLD = 480 + 24 + 16 + 300;
/** The gutter the layout documents. */
const GUTTER = '300px';

// A ResizeObserver the tests fire by hand; the real one never fires without layout.
const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();
class ObserverStandIn {
  readonly entry: { callback: ResizeObserverCallback; targets: Set<Element> };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    observers.add(this.entry);
  }
  observe(target: Element): void {
    this.entry.targets.add(target);
  }
  unobserve(target: Element): void {
    this.entry.targets.delete(target);
  }
  disconnect(): void {
    observers.delete(this.entry);
  }
}

// Animation frames, run by `flush`.
let frames: Array<{ id: number; callback: FrameRequestCallback }> = [];
let frameId = 0;
let framesAsked = 0;

// Counts the MutationObservers that are still watching something.
let watching = 0;
const globals = globalThis as unknown as Record<string, unknown>;
const kept: Record<string, unknown> = {};

beforeAll(() => {
  if (!hasDom) return;
  for (const name of ['ResizeObserver', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    kept[name] = globals[name];
  }
  kept.windowRaf = window.requestAnimationFrame;
  kept.windowCaf = window.cancelAnimationFrame;
  kept.scrollIntoView = Element.prototype.scrollIntoView;
  kept.innerWidth = window.innerWidth;
  globals.ResizeObserver = ObserverStandIn;
  const Real = kept.MutationObserver as typeof MutationObserver;
  globals.MutationObserver = class extends Real {
    private on = false;
    observe(target: Node, options?: MutationObserverInit): void {
      if (!this.on) watching += 1;
      this.on = true;
      super.observe(target, options);
    }
    disconnect(): void {
      if (this.on) watching -= 1;
      this.on = false;
      super.disconnect();
    }
  };
  const request = (callback: FrameRequestCallback): number => {
    framesAsked += 1;
    frameId += 1;
    frames.push({ id: frameId, callback });
    return frameId;
  };
  const cancel = (id: number): void => {
    frames = frames.filter((frame) => frame.id !== id);
  };
  globals.requestAnimationFrame = request;
  globals.cancelAnimationFrame = cancel;
  window.requestAnimationFrame = request;
  window.cancelAnimationFrame = cancel;
  Element.prototype.scrollIntoView = () => undefined;
});

afterAll(() => {
  if (!hasDom) return;
  for (const name of ['ResizeObserver', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    globals[name] = kept[name];
  }
  window.requestAnimationFrame = kept.windowRaf as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = kept.windowCaf as typeof window.cancelAnimationFrame;
  Element.prototype.scrollIntoView = kept.scrollIntoView as typeof Element.prototype.scrollIntoView;
});

/**
 * Runs everything that is due: queued tasks (observer records, React's own work) and every animation frame, again
 * and again until a whole turn asks for nothing more. After it, the layout is at rest.
 */
async function flush(): Promise<void> {
  await act(async () => {
    let quiet = 0;
    for (let turn = 0; turn < 200 && quiet < 2; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const due = frames;
      frames = [];
      for (const frame of due) frame.callback(performance.now());
      quiet = due.length === 0 ? quiet + 1 : 0;
    }
  });
}

/** Waits for a condition, flushing between tries. */
async function waitFor(assertion: () => void, tries = 100): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      assertion();
      return;
    } catch (failure: unknown) {
      if (attempt >= tries) throw failure;
      await flush();
    }
  }
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

let pageWidth = WIDE;
let scroller: HTMLDivElement | null = null;
let scrolledTo: number[] = [];
let pageMeasures = 0;
/** The width a scrollbar takes from the page while the gutter is written (0: overlay scrollbars). */
let scrollbar = 0;

/**
 * A host page: a positioned scroll element, a wrapper, the text column, and one painted mark per entry. `sideRoom`
 * is the wrapper's own padding at each side (0: the text has no side room of its own, so it is always tight).
 */
function buildPage(
  marks: ReadonlyArray<readonly [string, number]>,
  within: HTMLElement = document.body,
  sideRoom = 0,
): HTMLDivElement {
  const page = document.createElement('div');
  page.style.position = 'relative';
  Object.defineProperty(page, 'clientWidth', {
    get: () =>
      pageWidth -
      (scrollbar > 0 && (page.style.paddingRight !== '' || page.classList.contains('keeps-room')) ? scrollbar : 0),
  });
  Object.defineProperty(page, 'clientHeight', { get: () => VIEW_HEIGHT });
  page.getBoundingClientRect = () => {
    pageMeasures += 1;
    return rect(0, 0, pageWidth, VIEW_HEIGHT);
  };
  page.scrollTo = ((options: ScrollToOptions) => {
    scrolledTo.push(options.top ?? 0);
  }) as typeof page.scrollTo;
  const wrapper = document.createElement('div');
  if (sideRoom > 0) wrapper.style.padding = `0 ${sideRoom}px`;
  const content = document.createElement('div');
  content.setAttribute('data-document-read-content', '');
  content.getBoundingClientRect = () => rect(0, 40, TEXT_WIDTH, 2000);
  const surface = document.createElement('article');
  surface.setAttribute('data-doc-text-root', '');
  for (const [id, top] of marks) {
    const mark = document.createElement('mark');
    mark.className = 'annotation-highlight comment';
    mark.setAttribute('data-bind-id', id);
    mark.textContent = `words of ${id}`;
    mark.getBoundingClientRect = () => rect(20, top, 80, 20);
    surface.appendChild(mark);
  }
  content.appendChild(surface);
  wrapper.appendChild(content);
  page.appendChild(wrapper);
  within.appendChild(page);
  return page;
}

const thread = (id: string, over: Partial<BesideThread> = {}): BesideThread => ({ id, resolved: false, ...over });

const annotation = (id: string): Annotation => ({
  id,
  blockId: 'b1',
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  originalText: `words of ${id}`,
  text: `A comment on ${id}.`,
  createdA: Date.now() - 60_000,
  author: id === 'c-retry' ? 'Charlie Dunn' : 'Bob Tully',
});

/** What a host's rail was asked, with a width the test sets. */
interface RailNotes {
  asks: boolean[];
  width: number;
  gained: number;
  /** A host that acts on the ask. */
  onAsk?: (wanted: boolean) => void;
}
const railNotes = (): RailNotes => ({ asks: [], width: 0, gained: 0 });
const asked = (rail: RailNotes) => rail.asks[rail.asks.length - 1] ?? false;
/** How many times the ask went from "free" to "close". */
const timesAsked = (rail: RailNotes) => rail.asks.filter((ask, index) => ask && rail.asks[index - 1] !== true).length;

interface Scene {
  threads: readonly BesideThread[];
  arrangement?: CommentsArrangement;
  first?: string | null;
  arrival?: string;
  loaded?: boolean;
  rail?: RailNotes;
  sheet?: boolean;
  footer?: (id: string) => ReactNode;
  /** The host keeps the list's room with the `keeps-room` class while it is told of room. */
  keepRoom?: boolean;
  keepsEscape?: (target: Element) => boolean;
  /** The rail's `overruled` as a function that reads the host's state at the moment it is called. */
  overruledNow?: () => boolean;
}

let root: Root | null = null;
let selectedNow: string | null = null;
let draws = new Map<string, number>();
let handled: string[] = [];
let elsewhere = 0;
let gaveWay = 0;
/** What `onRoomChange` said, as `gutter:tight`. */
let rooms: string[] = [];
let ownScroll: boolean[] = [];
let sheetOpens: boolean[] = [];
let sheetThread: string | null = null;
let sheetHeight = 0;
let setThreads: (next: readonly BesideThread[]) => void = () => undefined;
let arrange: (next: CommentsArrangement) => void = () => undefined;
let select: (id: string | null) => void = () => undefined;
let overrule: () => void = () => undefined;
let passRail: (on: boolean) => void = () => undefined;
let moveTo: (viewport: HTMLElement) => void = () => undefined;

function Harness({ scene, viewport: firstViewport }: { scene: Scene; viewport: HTMLElement }) {
  const { CommentsBeside } = layoutModule!;
  const { AnnotationCard } = cardModule!;
  const [viewport, setViewport] = useState(firstViewport);
  const [threads, setList] = useState(scene.threads);
  const [selected, setSelected] = useState<string | null>(scene.first ?? null);
  const [arrangement, setArrangement] = useState<CommentsArrangement>(scene.arrangement ?? 'beside');
  const [arrival, setArrival] = useState(scene.arrival);
  const [overruled, setOverruled] = useState(false);
  const [railOn, setRailOn] = useState(true);
  selectedNow = selected;
  setThreads = setList;
  arrange = setArrangement;
  select = setSelected;
  overrule = () => setOverruled(true);
  passRail = setRailOn;
  moveTo = setViewport;
  const notes = scene.rail;
  const overruledNow = scene.overruledNow;
  const ask = useCallback(
    (wanted: boolean) => {
      notes?.asks.push(wanted);
      notes?.onAsk?.(wanted);
      if (!wanted) setOverruled(false);
    },
    [notes],
  );
  const rail = useMemo<BesideRail | undefined>(
    () =>
      notes === undefined || !railOn
        ? undefined
        : { roomNow: () => notes.width, gain: () => notes.gained, ask, overruled: overruledNow ?? overruled },
    [notes, railOn, ask, overruled, overruledNow],
  );
  const onDeselect = useCallback(() => setSelected(null), []);
  const onHandled = useCallback((id: string) => {
    handled.push(id);
    setArrival(undefined);
  }, []);
  const onElsewhere = useCallback(() => {
    elsewhere += 1;
    setArrangement('list');
  }, []);
  const onGiveWay = useCallback(() => {
    gaveWay += 1;
  }, []);
  const keepRoom = scene.keepRoom === true;
  const onRoom = useCallback(
    (room: { gutter: number; tight: boolean }) => {
      rooms.push(`${room.gutter}:${room.tight}`);
      if (keepRoom) viewport.classList.toggle('keeps-room', room.gutter > 0);
    },
    [keepRoom, viewport],
  );
  const onOwn = useCallback((owns: boolean) => {
    ownScroll.push(owns);
  }, []);
  const footer = scene.footer;
  const renderThread = useCallback(
    (slot: BesideThreadSlot) => {
      draws.set(slot.id, (draws.get(slot.id) ?? 0) + 1);
      // The 8 px around the card that the layout's widths and heights count on (README: a host wraps its card so).
      return (
        <div style={{ padding: 8 }}>
          <AnnotationCard
            annotation={annotation(slot.id)}
            isSelected={slot.selected}
            onSelect={() => slot.onSelect(slot.id)}
            footer={footer?.(slot.id)}
          />
        </div>
      );
    },
    [AnnotationCard, footer],
  );
  const renderSheet = useCallback((sheet: BesideSheetSlot) => {
    sheetOpens.push(sheet.open);
    sheetThread = sheet.threadId;
    if (!sheet.open) return null;
    return (
      <div
        data-test-sheet=""
        aria-label={sheet.label}
        ref={(element) => {
          if (element !== null) Object.defineProperty(element, 'offsetHeight', { get: () => sheetHeight, configurable: true });
          sheet.sheetRef(element);
        }}
      >
        <button type="button" data-test-sheet-close="" onClick={sheet.onClose}>
          Close
        </button>
        {sheet.children}
      </div>
    );
  }, []);
  return (
    <CommentsBeside
      threads={threads}
      loaded={scene.loaded ?? true}
      listKey="fern-api/plan.md"
      arrangement={arrangement}
      scrollViewport={viewport}
      selectedId={selected}
      onSelect={setSelected}
      onDeselect={onDeselect}
      arrivalId={arrival}
      onArrivalHandled={onHandled}
      onArrivalElsewhere={onElsewhere}
      onGiveWay={onGiveWay}
      rail={rail}
      renderThread={renderThread}
      renderSheet={scene.sheet === false ? undefined : renderSheet}
      onRoomChange={onRoom}
      onOwnScrollChange={onOwn}
      keepsEscape={scene.keepsEscape}
    />
  );
}

async function open(
  scene: Scene,
  page: { marks: ReadonlyArray<readonly [string, number]>; width: number; within?: HTMLElement; sideRoom?: number },
): Promise<void> {
  pageWidth = page.width;
  scroller = buildPage(page.marks, page.within, page.sideRoom);
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  await act(async () => {
    root = createRoot(mount);
    root.render(<Harness scene={scene} viewport={scroller!} />);
  });
  await flush();
}

async function unmount(): Promise<void> {
  const finished = root;
  root = null;
  if (finished !== null) await act(async () => finished.unmount());
}

/** The page's size observer fires, as it does when the width changed. */
async function measureAgain(): Promise<void> {
  await act(async () => {
    for (const entry of observers) {
      if (entry.targets.has(scroller!)) entry.callback([], entry as unknown as ResizeObserver);
    }
  });
  await flush();
}

async function resizeTo(width: number): Promise<void> {
  pageWidth = width;
  await measureAgain();
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

/** Presses a key on `target`; says whether something used it (`preventDefault`). */
async function key(target: Element, name: string): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await flush();
  return event.defaultPrevented;
}

/** Presses Escape on `target` as part of an input method's composition; says whether something used it. */
async function composingEscape(target: Element, how: { isComposing?: boolean; keyCode?: number }): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  if (how.isComposing !== undefined) Object.defineProperty(event, 'isComposing', { value: how.isComposing });
  if (how.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: how.keyCode });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await flush();
  return event.defaultPrevented;
}

/** Runs the animation frames that are due now, `turns` times, without running on until the queue is empty. */
async function runFrames(turns: number): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < turns; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const due = frames;
      frames = [];
      for (const frame of due) frame.callback(performance.now());
    }
  });
}

async function press(target: Element, at: { clientX: number; clientY: number } = { clientX: 10, clientY: 10 }): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, ...at }));
  });
  await flush();
}

async function point(target: Element): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  });
  await flush();
}

/** Counts `resize` events on the window while `run` goes. */
async function resizesDuring(run: (count: () => number) => Promise<void>): Promise<void> {
  let count = 0;
  const onResize = () => {
    count += 1;
  };
  window.addEventListener('resize', onResize);
  try {
    await run(() => count);
  } finally {
    window.removeEventListener('resize', onResize);
  }
}

const layer = () => document.querySelector<HTMLElement>('[data-comments-beside]');
const mode = () => layer()?.getAttribute('data-comments-beside') ?? null;
const card = (id: string) => layer()?.querySelector<HTMLElement>(`[data-annotation-id="${id}"]`) ?? null;
const place = (id: string) => layer()?.querySelector<HTMLElement>(`[data-beside-thread="${id}"]`) ?? null;
/** How far down its card was moved, in px. */
const cardTop = (id: string) => Number(/translateY\((-?[\d.]+)px\)/.exec(place(id)!.style.transform)![1]);
const cards = () =>
  [...(layer()?.querySelectorAll<HTMLElement>('[data-annotation-id]') ?? [])].map((element) =>
    element.getAttribute('data-annotation-id'),
  );
const markOf = (id: string, within: ParentNode = document) => within.querySelector<HTMLElement>(`mark[data-bind-id="${id}"]`)!;
const listHost = () => document.querySelector<HTMLElement>('[data-comments-list-host]');
const tightWrapper = () => scroller!.querySelector('[data-comments-tight]') !== null;
const sheetCards = () =>
  [...document.querySelectorAll<HTMLElement>('[data-test-sheet] [data-annotation-id]')].map((element) =>
    element.getAttribute('data-annotation-id'),
  );

/** A text field of the host's, outside the scroll element. */
function hostField(): HTMLInputElement {
  const field = document.createElement('input');
  field.setAttribute('data-test-host-field', '');
  document.body.appendChild(field);
  return field;
}

afterEach(async () => {
  await unmount();
  if (hasDom) {
    document.body.innerHTML = '';
    Object.defineProperty(window, 'innerWidth', { value: kept.innerWidth, configurable: true });
  }
  observers.clear();
  frames = [];
  scroller = null;
  selectedNow = null;
  draws = new Map();
  handled = [];
  elsewhere = 0;
  gaveWay = 0;
  rooms = [];
  ownScroll = [];
  sheetOpens = [];
  sheetThread = null;
  sheetHeight = 0;
  scrolledTo = [];
  scrollbar = 0;
});

const three = () => [thread('c-retry'), thread('c-cache'), thread('c-done', { resolved: true })];
const marks = [
  ['c-retry', 120],
  ['c-cache', 480],
  ['c-done', 700],
] as const;

describe.skipIf(!hasDom)('comments beside the text', () => {
  test('one card for every open thread, in the order of the words and as far apart as the words are, inside the page scroll element; a resolved thread gets none', async () => {
    await open({ threads: [three()[1]!, three()[0]!, three()[2]!] }, { marks, width: WIDE });
    await waitFor(() => expect(cards()).toEqual(['c-retry', 'c-cache']));
    expect(mode()).toBe('beside');
    expect(scroller!.contains(layer())).toBe(true);
    expect(cardTop('c-cache') - cardTop('c-retry')).toBe(480 - 120);
    expect(layer()!.querySelectorAll('[role="list"] > [role="listitem"]').length).toBe(2);
    expect(layer()!.querySelector('[data-annotation-panel]') === null).toBe(true);
  });

  test("selecting a card lights that thread's words and no other, pointing at a card lights its words less, and the first mark is how the layout knows where a thread is", async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(cards().length).toBe(2));
    expect(markOf('c-retry').getAttribute('data-comment-anchor')).toBe('c-retry');
    expect(markOf('c-done').hasAttribute('data-comment-anchor')).toBe(false);
    await click(card('c-cache')!);
    await waitFor(() => expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active'));
    expect(selectedNow).toBe('c-cache');
    expect(markOf('c-retry').hasAttribute('data-comment-lit')).toBe(false);
    expect(place('c-cache')!.hasAttribute('data-beside-active')).toBe(true);
    await point(card('c-retry')!);
    expect(markOf('c-retry').getAttribute('data-comment-lit')).toBe('near');
    expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active');
  });

  test('pointing from card to card lights the words without measuring the page again', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(cards().length).toBe(2));
    const before = pageMeasures;
    await point(card('c-cache')!);
    await point(card('c-retry')!);
    await point(card('c-cache')!);
    expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('near');
    expect(markOf('c-retry').hasAttribute('data-comment-lit')).toBe(false);
    expect(pageMeasures).toBe(before);
  });

  test('the cards keep a gutter at the right of the scroll element and say so with one resize; selecting a card moves no text and sends none; the beside arrangement never asks the host for room', async () => {
    await resizesDuring(async (resizes) => {
      await open({ threads: three() }, { marks, width: WIDE });
      await waitFor(() => expect(mode()).toBe('beside'));
      expect(scroller!.style.paddingRight).toBe(GUTTER);
      expect(resizes()).toBe(1);
      await click(card('c-cache')!);
      expect(selectedNow).toBe('c-cache');
      expect(scroller!.style.paddingRight).toBe(GUTTER);
      expect(resizes()).toBe(1);
      expect(scrolledTo).toEqual([]);
      expect(rooms).toEqual([]);
    });
  });

  test('a desktop page opened with a thread already selected never opens the sheet and never claims the scroll, not even before its first measure', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(sheetOpens.includes(true)).toBe(false);
    expect(ownScroll).toEqual([]);
    expect(document.querySelector('[data-test-sheet]') === null).toBe(true);
  });

  test('a page getting narrower asks the rail to close and keeps the gutter; below the floor nothing is beside the text, the gutter is given back with a resize, the selected thread goes to the sheet and its words become a button', async () => {
    const rail = railNotes();
    await resizesDuring(async (resizes) => {
      await open({ threads: three(), first: 'c-cache', rail }, { marks, width: WIDE });
      await waitFor(() => expect(mode()).toBe('beside'));
      expect(asked(rail)).toBe(false);
      expect(markOf('c-cache').hasAttribute('role')).toBe(false);

      await resizeTo(MIDDLE);
      expect(asked(rail)).toBe(true);
      expect(mode()).toBe('beside');
      expect(scroller!.style.paddingRight).toBe(GUTTER);
      expect(tightWrapper()).toBe(true);
      expect(selectedNow).toBe('c-cache');

      const before = resizes();
      await resizeTo(NARROW);
      await waitFor(() => expect(mode()).toBe('sheet'));
      expect(document.querySelector('[data-comments-beside="beside"]') === null).toBe(true);
      expect(scroller!.style.paddingRight).toBe('');
      expect(tightWrapper()).toBe(false);
      expect(resizes()).toBe(before + 1);
      expect(asked(rail)).toBe(false);
      expect(selectedNow).toBe('c-cache');
      expect(sheetThread).toBe('c-cache');
      expect(sheetCards()).toEqual(['c-cache']);
      expect(ownScroll).toEqual([true]);
      expect(markOf('c-retry').getAttribute('role')).toBe('button');
      expect(markOf('c-retry').getAttribute('tabindex')).toBe('0');
      expect((markOf('c-retry').getAttribute('aria-label') ?? '') !== '').toBe(true);
    });

    await key(markOf('c-retry'), 'Enter');
    expect(selectedNow).toBe('c-retry');
    expect(sheetCards()).toEqual(['c-retry']);
    await click(document.querySelector('[data-test-sheet-close]')!);
    expect(selectedNow === null).toBe(true);
    expect(document.querySelector('[data-test-sheet]') === null).toBe(true);
  });

  test('at the width where the gutter brings a scrollbar that takes the room back, the layout settles beside the text instead of flipping on every measure', async () => {
    scrollbar = 15;
    await resizesDuring(async (resizes) => {
      await open({ threads: three() }, { marks, width: THRESHOLD });
      for (let turn = 0; turn < 10; turn += 1) await measureAgain();
      expect(mode()).toBe('beside');
      expect(scroller!.style.paddingRight).toBe(GUTTER);
      expect(resizes()).toBe(1);
    });
  });

  test('where cards fit only with the rail closed, the rail is asked once and never told it is free while it is still closing', async () => {
    const rail = railNotes();
    rail.width = 264;
    rail.gained = 264;
    const closed = THRESHOLD + 100;
    await open({ threads: three(), rail }, { marks, width: closed - 264 });
    expect(asked(rail)).toBe(true);
    expect(mode() === 'beside').toBe(false);
    for (const width of [200, 132, 66, 10, 0]) {
      rail.width = width;
      await resizeTo(closed - width);
    }
    expect(mode()).toBe('beside');
    expect(timesAsked(rail)).toBe(1);
    expect(rail.asks.slice(rail.asks.indexOf(true)).includes(false)).toBe(false);
  });

  test('a host that reopens its rail as soon as it is told it is free is not sent round in a loop when the gutter brings a scrollbar at the width where cards just fit', async () => {
    scrollbar = 15;
    const rail = railNotes();
    rail.width = 264;
    rail.gained = 264;
    rail.onAsk = (wanted) => {
      rail.width = wanted ? 0 : 264;
      pageWidth = THRESHOLD - rail.width;
    };
    await open({ threads: three(), rail }, { marks, width: THRESHOLD - 264 });
    for (let turn = 0; turn < 10; turn += 1) await measureAgain();
    expect(mode()).toBe('beside');
    expect(timesAsked(rail)).toBe(1);
    expect(rail.asks.slice(rail.asks.indexOf(true)).includes(false)).toBe(false);
  });

  test('when the rail is opened by hand while it had given way, the layout asks to be put away instead of squeezing the text, and stops asking the rail to close', async () => {
    const rail = railNotes();
    await open({ threads: three(), rail }, { marks, width: MIDDLE });
    expect(asked(rail)).toBe(true);
    expect(gaveWay).toBe(0);
    const before = rail.asks.length;
    await act(async () => overrule());
    await flush();
    expect(gaveWay).toBe(1);
    await measureAgain();
    expect(rail.asks.slice(before).includes(true)).toBe(false);
  });

  test('a rail opened by hand that the host reports through a function is not asked to close again by measures that run before the host draws again', async () => {
    const rail = railNotes();
    let openedByHand = false;
    const threads = three();
    await open({ threads, rail, overruledNow: () => openedByHand }, { marks, width: MIDDLE });
    expect(asked(rail)).toBe(true);
    const before = rail.asks.length;
    // Flipped after the last render: only a measure that calls the function now can know it.
    openedByHand = true;
    await measureAgain();
    expect(rail.asks.slice(before).includes(true)).toBe(false);
    expect(gaveWay).toBe(1);
    // Two measures in one frame: one from the new threads array, one from the page's size observer.
    await act(async () => {
      setThreads([...threads]);
      for (const entry of observers) {
        if (entry.targets.has(scroller!)) entry.callback([], entry as unknown as ResizeObserver);
      }
    });
    await flush();
    await measureAgain();
    expect(rail.asks.slice(before).includes(true)).toBe(false);
    expect(gaveWay).toBe(1);
  });

  test('a host that passes a rail on one render and none on the next does not break the layout, and the rail it took away is told it is free', async () => {
    const rail = railNotes();
    await open({ threads: three(), rail }, { marks, width: MIDDLE });
    expect(asked(rail)).toBe(true);
    await act(async () => passRail(false));
    await flush();
    expect(asked(rail)).toBe(false);
    expect(cards()).toEqual(['c-retry', 'c-cache']);
    await act(async () => passRail(true));
    await flush();
    expect(asked(rail)).toBe(true);
    expect(cards()).toEqual(['c-retry', 'c-cache']);
  });

  test('a card is selected from the keyboard, and Escape lets go of it and leaves focus on that card instead of dropping it to the page', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    card('c-cache')!.focus();
    await key(card('c-cache')!, 'Enter');
    expect(selectedNow).toBe('c-cache');
    expect(card('c-cache')!.contains(document.activeElement)).toBe(true);
    await key(document.activeElement ?? document.body, 'Escape');
    expect(selectedNow === null).toBe(true);
    expect(document.activeElement === card('c-cache')).toBe(true);
  });

  test("Escape inside a box the host put in the card's foot is that box's: the card stays selected", async () => {
    const footer = (id: string) => <textarea data-test-reply={id} />;
    await open({ threads: three(), first: 'c-cache', footer }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    await key(document.querySelector('[data-test-reply="c-cache"]')!, 'Escape');
    expect(selectedNow).toBe('c-cache');
  });

  test('Escape in a text field outside the cards lets go of the selected thread and leaves focus in the field: in a field of the host and in the page text being written', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    const field = hostField();
    field.focus();
    expect(await key(field, 'Escape')).toBe(true);
    expect(selectedNow === null).toBe(true);
    expect(document.activeElement === field).toBe(true);

    const text = scroller!.querySelector<HTMLElement>('[data-doc-text-root]')!;
    text.setAttribute('contenteditable', 'true');
    await act(async () => select('c-retry'));
    await flush();
    text.focus();
    expect(await key(text, 'Escape')).toBe(true);
    expect(selectedNow === null).toBe(true);
    expect(document.activeElement === text).toBe(true);
  });

  test('Escape inside a dialog or menu that is not the layout is theirs, even with the dialog drawn in the page', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    for (const role of ['dialog', 'alertdialog', 'menu', 'listbox']) {
      for (const within of [document.body, scroller!]) {
        const box = document.createElement('div');
        box.setAttribute('role', role);
        const inside = document.createElement('button');
        box.appendChild(inside);
        within.appendChild(box);
        inside.focus();
        expect(await key(inside, 'Escape')).toBe(false);
        expect(selectedNow).toBe('c-cache');
        box.remove();
      }
    }
    // A native `<dialog>` has the role without the attribute.
    for (const within of [document.body, scroller!]) {
      const box = document.createElement('dialog');
      box.setAttribute('open', '');
      const inside = document.createElement('button');
      box.appendChild(inside);
      within.appendChild(box);
      inside.focus();
      expect(await key(inside, 'Escape')).toBe(false);
      expect(selectedNow).toBe('c-cache');
      box.remove();
    }
  });

  test('an Escape that only ends an input method composition in the page text being written keeps the thread selected', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    const text = scroller!.querySelector<HTMLElement>('[data-doc-text-root]')!;
    text.setAttribute('contenteditable', 'true');
    text.focus();
    expect(await composingEscape(text, { isComposing: true })).toBe(false);
    expect(selectedNow).toBe('c-cache');
    // Safari's legacy sign of a composition key.
    expect(await composingEscape(text, { keyCode: 229 })).toBe(false);
    expect(selectedNow).toBe('c-cache');
    // The same field, with the composition over: the key lets go of the thread.
    expect(await key(text, 'Escape')).toBe(true);
    expect(selectedNow === null).toBe(true);
  });

  test('a host that keeps Escape for its own element (`keepsEscape`) gets it untouched; any other Escape on the page still lets go of the thread', async () => {
    const keepsEscape = (target: Element) => target.closest('[data-test-search]') !== null;
    await open({ threads: three(), first: 'c-cache', keepsEscape }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    const search = document.createElement('div');
    search.setAttribute('data-test-search', '');
    const clear = document.createElement('button');
    search.appendChild(clear);
    scroller!.querySelector('[data-doc-text-root]')!.appendChild(search);
    const field = hostField();
    field.setAttribute('data-test-search', '');
    for (const target of [clear, field]) {
      target.focus();
      expect(await key(target, 'Escape')).toBe(false);
      expect(selectedNow).toBe('c-cache');
      expect(document.activeElement === target).toBe(true);
    }
    expect(await key(markOf('c-retry'), 'Escape')).toBe(true);
    expect(selectedNow === null).toBe(true);
  });

  test('a thread selected while the reader is in a text field of the host does not take focus from the field, and neither does letting go of it', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    const field = hostField();
    field.focus();
    await act(async () => select('c-cache'));
    await flush();
    expect(place('c-cache')!.hasAttribute('data-beside-active')).toBe(true);
    expect(document.activeElement === field).toBe(true);
    await key(scroller!, 'Escape');
    expect(selectedNow === null).toBe(true);
    expect(document.activeElement === field).toBe(true);
  });

  test('a press on the text outside any commented words lets go of the selected card; a press on commented words or on the scrollbar does not', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    await press(markOf('c-retry'));
    expect(selectedNow).toBe('c-cache');
    await press(scroller!, { clientX: WIDE + 6, clientY: 200 });
    expect(selectedNow).toBe('c-cache');
    await press(scroller!, { clientX: 200, clientY: VIEW_HEIGHT + 6 });
    expect(selectedNow).toBe('c-cache');
    await press(scroller!.querySelector('[data-doc-text-root]')!);
    expect(selectedNow === null).toBe(true);
  });

  test('when the selected thread is resolved its card goes, the selection is let go and focus moves to the next card instead of resting on nothing', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-retry') !== null).toBe(true));
    card('c-retry')!.focus();
    await click(card('c-retry')!);
    expect(selectedNow).toBe('c-retry');
    await act(async () => setThreads([thread('c-retry', { resolved: true }), three()[1]!, three()[2]!]));
    await flush();
    expect(selectedNow === null).toBe(true);
    expect(cards()).toEqual(['c-cache']);
    expect(document.activeElement === card('c-cache')).toBe(true);
    expect(markOf('c-retry').hasAttribute('data-comment-anchor')).toBe(false);
  });

  test('pointing at one card or selecting it does not draw the other threads again', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(cards().length).toBe(2));
    const before = draws.get('c-retry');
    const own = draws.get('c-cache') ?? 0;
    await point(card('c-cache')!);
    await click(card('c-cache')!);
    expect(selectedNow).toBe('c-cache');
    expect(draws.get('c-retry')).toBe(before);
    expect((draws.get('c-cache') ?? 0) > own).toBe(true);
  });

  test('with no open comment there is nothing in the margin: no gutter, no resize, no scroll claimed, the rail left alone; the gutter comes with the first open comment', async () => {
    const rail = railNotes();
    await resizesDuring(async (resizes) => {
      await open({ threads: [thread('c-done', { resolved: true })], rail }, { marks, width: MIDDLE });
      expect(layer() === null).toBe(true);
      expect(rail.asks.includes(true)).toBe(false);
      expect(scroller!.style.paddingRight).toBe('');
      expect(tightWrapper()).toBe(false);
      expect(resizes()).toBe(0);
      expect(ownScroll).toEqual([]);
      await act(async () => setThreads([thread('c-cache'), thread('c-done', { resolved: true })]));
      await waitFor(() => expect(card('c-cache') !== null).toBe(true));
      expect(asked(rail)).toBe(true);
      expect(scroller!.style.paddingRight).toBe(GUTTER);
    });
  });

  test('a thread with no words in the text sits at the top of the text, above the cards that have words, and one whose words are simply not painted yet waits', async () => {
    await open({ threads: [thread('c-figure', { anchorless: true }), thread('c-late'), thread('c-cache')] }, { marks, width: WIDE });
    await waitFor(() => expect(cards()).toEqual(['c-figure', 'c-cache']));
    expect(cardTop('c-cache') - cardTop('c-figure')).toBe(480 - 40);
  });

  test('a linked comment is selected once its words are painted, its words are brought to the middle, and the link is handed back as used exactly once', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this.getAttribute('data-bind-id') ?? this.tagName);
    };
    try {
      await open({ threads: three(), arrival: 'c-cache' }, { marks, width: WIDE });
      await waitFor(() => expect(handled).toEqual(['c-cache']));
      expect(selectedNow).toBe('c-cache');
      expect(scrolled).toEqual(['c-cache']);
      expect(elsewhere).toBe(0);
      await measureAgain();
      expect(handled).toEqual(['c-cache']);
    } finally {
      Element.prototype.scrollIntoView = () => undefined;
    }
  });

  test('a thread the host places at the top (`placeAtTop`) and that has no painted words sits at the top of the text, and a link to it is opened beside the text, not sent to the list', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this.getAttribute('data-bind-id') ?? this.tagName);
    };
    try {
      await open(
        { threads: [thread('c-chart', { placeAtTop: true }), ...three()], arrival: 'c-chart' },
        { marks, width: WIDE },
      );
      await waitFor(() => expect(handled).toEqual(['c-chart']));
      expect(cards()).toEqual(['c-chart', 'c-retry', 'c-cache']);
      expect(cardTop('c-cache') - cardTop('c-chart')).toBe(480 - 40);
      expect(selectedNow).toBe('c-chart');
      expect(place('c-chart')!.hasAttribute('data-beside-active')).toBe(true);
      expect(elsewhere).toBe(0);
      expect(mode()).toBe('beside');
      expect(scrolled).toEqual([]);
    } finally {
      Element.prototype.scrollIntoView = () => undefined;
    }
  });

  test('a `placeAtTop` thread whose words are painted sits level with them, and a link to it scrolls to them', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this.getAttribute('data-bind-id') ?? this.tagName);
    };
    try {
      await open(
        { threads: [thread('c-retry'), thread('c-cache', { placeAtTop: true })], arrival: 'c-cache' },
        { marks, width: WIDE },
      );
      await waitFor(() => expect(handled).toEqual(['c-cache']));
      expect(cardTop('c-cache') - cardTop('c-retry')).toBe(480 - 120);
      expect(selectedNow).toBe('c-cache');
      expect(scrolled).toEqual(['c-cache']);
      expect(elsewhere).toBe(0);
    } finally {
      Element.prototype.scrollIntoView = () => undefined;
    }
  });

  test('a linked comment is not called gone while the threads have not been read', async () => {
    await open({ threads: [], arrival: 'c-cache', loaded: false }, { marks, width: WIDE });
    await measureAgain();
    expect(handled).toEqual([]);
    expect(elsewhere).toBe(0);
  });
});

const listThreads = () => [thread('c-post'), thread('c-teams'), thread('c-sync', { resolved: true })];
const listMarks = [
  ['c-teams', 300],
  ['c-post', 760],
] as const;
const order = () => cards();

describe.skipIf(!hasDom)('the comments list in the margin', () => {
  test('List is the same cards packed in the order of their words in an element of its own at the head of the scroll element; it writes no padding, puts the tight mark on as the cards beside the text do, tells the host once the room to keep and sends one resize', async () => {
    await resizesDuring(async (resizes) => {
      await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
      await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
      expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
      expect(scroller!.firstElementChild === listHost()).toBe(true);
      for (const row of layer()!.querySelectorAll<HTMLElement>('[data-beside-thread]')) expect(row.style.transform).toBe('');
      expect(scroller!.style.paddingRight).toBe('');
      expect(tightWrapper()).toBe(true);
      expect(resizes()).toBe(1);
      expect(rooms).toEqual(['300:true']);
      expect(ownScroll).toEqual([true]);
    });
  });

  test('the list puts on and takes off the tight mark as the width changes, tells the host each change, and sends one resize for each change and none when nothing changed', async () => {
    const tightLeft = WIDE - 40;
    await resizesDuring(async (resizes) => {
      await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE, sideRoom: 40 });
      await waitFor(() => expect(mode()).toBe('list'));
      expect(tightWrapper()).toBe(false);
      expect(rooms).toEqual(['300:false']);
      expect(resizes()).toBe(1);
      for (let turn = 0; turn < 3; turn += 1) await measureAgain();
      expect(resizes()).toBe(1);

      await resizeTo(tightLeft);
      expect(tightWrapper()).toBe(true);
      expect(rooms).toEqual(['300:false', '300:true']);
      expect(resizes()).toBe(2);
      await measureAgain();
      expect(resizes()).toBe(2);

      await resizeTo(NARROW);
      expect(listHost()!.getAttribute('data-comments-list-host')).toBe('top');
      expect(tightWrapper()).toBe(false);
      expect(rooms).toEqual(['300:false', '300:true', '0:false']);
      expect(resizes()).toBe(3);

      await resizeTo(tightLeft);
      expect(tightWrapper()).toBe(true);
      expect(resizes()).toBe(4);
      await unmount();
      expect(tightWrapper()).toBe(false);
      expect(rooms[rooms.length - 1]).toBe('0:false');
      expect(resizes()).toBe(5);
      expect(scroller!.style.paddingRight).toBe('');
    });
  });

  test('at the width where the room the host keeps brings a scrollbar, the list settles instead of flipping on every measure', async () => {
    scrollbar = 15;
    await resizesDuring(async (resizes) => {
      await open({ threads: listThreads(), arrangement: 'list', keepRoom: true }, { marks: listMarks, width: THRESHOLD });
      for (let turn = 0; turn < 10; turn += 1) await measureAgain();
      expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
      expect(scroller!.classList.contains('keeps-room')).toBe(true);
      expect(rooms).toEqual(['300:true']);
      expect(resizes()).toBe(1);
    });
  });

  test('the list sits over the room the host keeps with a class of its own, and the layout still writes no padding', async () => {
    const sheet = document.createElement('style');
    sheet.textContent = '.keeps-room { padding-right: 300px; }';
    document.head.appendChild(sheet);
    try {
      await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
      await waitFor(() => expect(layer() !== null).toBe(true));
      const without = layer()!.style.right;
      scroller!.classList.add('keeps-room');
      await measureAgain();
      expect(Number.parseFloat(without) - Number.parseFloat(layer()!.style.right)).toBe(300);
      expect(scroller!.style.paddingRight).toBe('');
    } finally {
      sheet.remove();
    }
  });

  test('leaving the list for the cards beside the text gives the room back to the host', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(mode()).toBe('list'));
    await act(async () => arrange('beside'));
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(rooms).toEqual(['300:true', '0:false']);
    expect(listHost() === null).toBe(true);
  });

  test('on a page too narrow for the text at full width the list keeps the rail open, where cards beside the text would ask it to close', async () => {
    const rail = railNotes();
    await open({ threads: listThreads(), arrangement: 'list', rail }, { marks: listMarks, width: MIDDLE });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
    expect(rail.asks.includes(true)).toBe(false);
    expect(rooms).toEqual(['300:true']);
  });

  test('a resolved thread is not in the list until the toggle for resolved threads is pressed, and pressing it selects nothing', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    const toggle = layer()!.querySelector<HTMLButtonElement>('[data-comments-resolved-toggle]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await click(toggle);
    expect(order()).toEqual(['c-teams', 'c-post', 'c-sync']);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(selectedNow === null).toBe(true);
  });

  test('pressing a card whose words are already in the middle of the window moves nothing; pressing one whose words are outside it scrolls the text so the words sit 40 % down', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(card('c-teams') !== null).toBe(true));
    await click(card('c-teams')!);
    expect(selectedNow).toBe('c-teams');
    expect(scrolledTo).toEqual([]);
    await click(card('c-post')!);
    expect(selectedNow).toBe('c-post');
    expect(scrolledTo).toEqual([760 - VIEW_HEIGHT * 0.4]);
  });

  test("on a phone the list stands first in the scroll element, above the text, asks for no room and opens no sheet; pressing a card moves nothing, and pressing the open card's quote goes to its words", async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: 390 });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('top');
    expect(scroller!.firstElementChild === listHost()).toBe(true);
    expect(rooms).toEqual([]);

    await click(card('c-post')!);
    expect(selectedNow).toBe('c-post');
    expect(sheetOpens.includes(true)).toBe(false);
    expect(scrolledTo).toEqual([]);

    await click(card('c-post')!.querySelector('[data-annotation-quote]')!);
    expect(scrolledTo).toEqual([760 - VIEW_HEIGHT * 0.4]);
  });

  test('a selected `placeAtTop` thread whose words are painted a few frames late is still waited for, and the text is scrolled to them', async () => {
    await open({ threads: [thread('c-chart', { placeAtTop: true }), ...listThreads()], arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(order()).toEqual(['c-chart', 'c-teams', 'c-post']));
    await act(async () => select('c-chart'));
    await runFrames(2);
    expect(scrolledTo).toEqual([]);
    // The highlighter paints its words before the third frame.
    const mark = document.createElement('mark');
    mark.setAttribute('data-bind-id', 'c-chart');
    mark.textContent = 'words of c-chart';
    mark.getBoundingClientRect = () => rect(20, 760, 80, 20);
    scroller!.querySelector('[data-doc-text-root]')!.appendChild(mark);
    await flush();
    expect(selectedNow).toBe('c-chart');
    expect(scrolledTo).toEqual([760 - VIEW_HEIGHT * 0.4]);
  });

  test('a selected `placeAtTop` thread whose words never come stays at the top, the wait ends with no frame left asked for, and a later selection still scrolls to its words', async () => {
    await open({ threads: [thread('c-chart', { placeAtTop: true }), ...listThreads()], arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(order()).toEqual(['c-chart', 'c-teams', 'c-post']));
    await act(async () => select('c-chart'));
    await flush();
    expect(selectedNow).toBe('c-chart');
    expect(order()[0]).toBe('c-chart');
    expect(scrolledTo).toEqual([]);
    const after = framesAsked;
    await flush();
    expect(framesAsked).toBe(after);
    expect(frames.length).toBe(0);
    await act(async () => select('c-post'));
    await flush();
    expect(scrolledTo).toEqual([760 - VIEW_HEIGHT * 0.4]);
  });

  test('a page with no comment at all gets no list, nothing above the text and no room asked for', async () => {
    await open({ threads: [], arrangement: 'list' }, { marks: [], width: WIDE });
    await measureAgain();
    expect(listHost() === null).toBe(true);
    expect(scroller!.children.length).toBe(1);
    expect(rooms).toEqual([]);
  });
});

describe.skipIf(!hasDom)('a link to one comment', () => {
  test('a comment whose words are gone from the text is selected in the list and the link is used up, instead of waiting for words that never come', async () => {
    await open(
      { threads: [...listThreads(), thread('c-lost', { anchorless: true })], arrival: 'c-lost' },
      { marks: listMarks, width: WIDE },
    );
    await waitFor(() => expect(mode()).toBe('list'));
    expect(handled).toEqual(['c-lost']);
    expect(elsewhere).toBe(1);
    expect(selectedNow).toBe('c-lost');
    await waitFor(() => expect(place('c-lost')?.hasAttribute('data-beside-active')).toBe(true));
  });

  test('a comment learned to have lost its words only after the first draw is still selected and the link used up', async () => {
    await open({ threads: [...listThreads(), thread('c-lost')], arrival: 'c-lost' }, { marks: listMarks, width: WIDE });
    await measureAgain();
    expect(handled).toEqual([]);
    expect(elsewhere).toBe(0);
    await act(async () => setThreads([...listThreads(), thread('c-lost', { anchorless: true })]));
    await waitFor(() => expect(handled).toEqual(['c-lost']));
    expect(elsewhere).toBe(1);
    expect(selectedNow).toBe('c-lost');
  });

  test('a resolved comment is opened among the resolved threads in the list', async () => {
    await open({ threads: listThreads(), arrival: 'c-sync' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post', 'c-sync']));
    expect(handled).toEqual(['c-sync']);
    expect(selectedNow).toBe('c-sync');
  });

  test('a link to a deleted comment on a page with no comments says so in the margin, and the line goes when the list is left', async () => {
    await open({ threads: [], arrival: 'c-gone' }, { marks: [], width: WIDE });
    await waitFor(() => expect(layer()?.querySelector('[data-comments-gone]') != null).toBe(true));
    expect(handled).toEqual(['c-gone']);
    expect(selectedNow === null).toBe(true);
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
    await act(async () => arrange('beside'));
    await flush();
    await act(async () => arrange('list'));
    await flush();
    expect(document.querySelector('[data-comments-gone]') === null).toBe(true);
    expect(handled).toEqual(['c-gone']);
  });

  test('selecting a resolved thread, which has no words in the text, asks for no further frames once its card is in view', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await click(document.querySelector('[data-comments-resolved-toggle]')!);
    await waitFor(() => expect(card('c-sync') !== null).toBe(true));
    await click(card('c-sync')!);
    expect(selectedNow).toBe('c-sync');
    const after = framesAsked;
    await flush();
    expect(framesAsked).toBe(after);
    expect(frames.length).toBe(0);
  });
});

/** Counts add and remove calls on one event target, so that a listener left behind shows as a difference. */
function countListeners(target: EventTarget): { left(): number; restore(): void } {
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  let count = 0;
  target.addEventListener = function counted(this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
    count += 1;
    return add.apply(this, args);
  };
  target.removeEventListener = function counted(this: EventTarget, ...args: Parameters<EventTarget['removeEventListener']>) {
    count -= 1;
    return remove.apply(this, args);
  };
  return {
    left: () => count,
    restore: () => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    },
  };
}

describe.skipIf(!hasDom)('unmounting leaves the host document as it was found', () => {
  /**
   * Builds two pages with inline padding of the host's own (the layout starts on the first), runs the scene,
   * unmounts, and compares the whole document, the listeners, the observers and what the host was last told.
   */
  async function leavesNoTrace(
    scene: Scene,
    width: number,
    during: (other: HTMLDivElement) => Promise<void>,
    options: { strict?: boolean; afterUnmount?: () => Promise<void> } = {},
  ): Promise<void> {
    pageWidth = width;
    const rail = railNotes();
    const page = buildPage(marks);
    const other = buildPage(marks);
    for (const each of [page, other]) {
      each.style.paddingRight = '12px';
      each.style.paddingBottom = '7px';
    }
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    scroller = page;
    const before = document.body.innerHTML;
    const watchingBefore = watching;
    // A part of the host's that measures the page on every `resize`: what it saw each time.
    const seen: string[] = [];
    const room = () =>
      `${page.style.paddingRight} ${other.style.paddingRight} tight:${document.querySelectorAll('[data-comments-tight]').length}`;
    const found = room();
    const measurer = () => {
      seen.push(room());
    };
    window.addEventListener('resize', measurer);
    // React's own listeners go on at createRoot, before the count starts.
    root = createRoot(mount);
    const onPage = countListeners(page);
    const onOther = countListeners(other);
    const onDocument = countListeners(document);
    const onWindow = countListeners(window);
    try {
      const tree = <Harness scene={{ ...scene, rail }} viewport={page} />;
      await act(async () => {
        root!.render(options.strict === true ? <StrictMode>{tree}</StrictMode> : tree);
      });
      await flush();
      await during(other);
      expect(document.body.innerHTML === before).toBe(false);
      expect(watching > watchingBefore).toBe(true);
      const heard = seen.length;
      await unmount();
      await options.afterUnmount?.();
      await flush();
      expect(document.body.innerHTML).toBe(before);
      // A host that heard of the gutter or the tight mark hears of their going once more, and then measures the
      // document as it was found: the layout's writes are taken back before that last event.
      if (heard > 0) {
        expect(seen.length).toBe(heard + 1);
        expect(seen[seen.length - 1]).toBe(found);
      } else {
        expect(seen.length).toBe(0);
      }
      expect(onWindow.left()).toBe(0);
      for (const each of [page, other]) {
        expect(each.style.paddingRight).toBe('12px');
        expect(each.style.paddingBottom).toBe('7px');
      }
      expect(onPage.left()).toBe(0);
      expect(onOther.left()).toBe(0);
      expect(onDocument.left()).toBe(0);
      expect(watching).toBe(watchingBefore);
      expect(observers.size).toBe(0);
      expect(frames.length).toBe(0);
      expect(asked(rail)).toBe(false);
      expect(rooms[rooms.length - 1] ?? '0:false').toBe('0:false');
      expect(ownScroll[ownScroll.length - 1] ?? false).toBe(false);
    } finally {
      onPage.restore();
      onOther.restore();
      onDocument.restore();
      onWindow.restore();
      window.removeEventListener('resize', measurer);
    }
  }

  const lightsAndTightens = async () => {
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(scroller!.style.paddingRight).toBe(GUTTER);
    await click(card('c-cache')!);
    await point(card('c-retry')!);
    expect(markOf('c-retry', scroller!).getAttribute('data-comment-lit')).toBe('near');
    expect(markOf('c-cache', scroller!).getAttribute('data-comment-lit')).toBe('active');
    expect(tightWrapper()).toBe(true);
  };

  test('beside: the gutter, the tight mark, the lit and anchored marks, the cards, observers and listeners are all gone, the padding the host had is back, and the host hears one last resize', async () => {
    await resizesDuring(async (resizes) => {
      let mounted = 0;
      await leavesNoTrace({ threads: three() }, MIDDLE, async () => {
        await lightsAndTightens();
        mounted = resizes();
      });
      expect(resizes()).toBe(mounted + 1);
    });
  });

  test('beside under a double mount (React StrictMode): the same, with nothing written twice or left from the first mount', async () => {
    await leavesNoTrace({ threads: three() }, MIDDLE, lightsAndTightens, { strict: true });
  });

  test('a measure that was already due when the layout unmounted, and runs after it, writes nothing back', async () => {
    // A frame the browser runs before React's passive clean-up (an unmount in a transition): kept here by hand,
    // since the clean-up takes it off the queue.
    let due: Array<{ id: number; callback: FrameRequestCallback }> = [];
    await leavesNoTrace(
      { threads: three() },
      MIDDLE,
      async () => {
        await lightsAndTightens();
        const queued = frames.length;
        for (const entry of observers) {
          if (entry.targets.has(scroller!)) entry.callback([], entry as unknown as ResizeObserver);
        }
        due = frames.slice(queued);
        expect(due.length).toBe(1);
      },
      {
        afterUnmount: async () => {
          await act(async () => {
            for (const frame of due) frame.callback(performance.now());
          });
        },
      },
    );
  });

  test('beside on a page with no room: the button marks and the room made above the sheet are gone', async () => {
    sheetHeight = 400;
    await leavesNoTrace({ threads: three(), first: 'c-cache' }, NARROW, async () => {
      await waitFor(() => expect(scroller!.style.paddingBottom === '7px').toBe(false));
      expect(mode()).toBe('sheet');
      expect(markOf('c-retry', scroller!).getAttribute('role')).toBe('button');
    });
  });

  test('list: the element prepended to the scroll element, the tight mark and the marks are gone, no padding was ever written, and the host hears one last resize', async () => {
    await leavesNoTrace({ threads: three(), arrangement: 'list' }, MIDDLE, async () => {
      await waitFor(() => expect(mode()).toBe('list'));
      expect(scroller!.firstElementChild === listHost()).toBe(true);
      expect(scroller!.style.paddingRight).toBe('12px');
      await click(card('c-cache')!);
      expect(markOf('c-cache', scroller!).getAttribute('data-comment-lit')).toBe('active');
      expect(tightWrapper()).toBe(true);
    });
  });

  test('list under a double mount (React StrictMode): the same', async () => {
    await leavesNoTrace(
      { threads: three(), arrangement: 'list' },
      MIDDLE,
      async () => {
        await waitFor(() => expect(mode()).toBe('list'));
        expect(tightWrapper()).toBe(true);
        expect(rooms[rooms.length - 1]).toBe('300:true');
      },
      { strict: true },
    );
  });

  test('beside, then list: the gutter goes at the turn with a resize, the tight mark stays for the list, and nothing of either arrangement is left', async () => {
    await resizesDuring(async (resizes) => {
      await leavesNoTrace({ threads: three() }, MIDDLE, async () => {
        await lightsAndTightens();
        const before = resizes();
        await act(async () => arrange('list'));
        await waitFor(() => expect(mode()).toBe('list'));
        expect(scroller!.style.paddingRight).toBe('12px');
        expect(tightWrapper()).toBe(true);
        expect(rooms).toEqual(['300:true']);
        expect(resizes()).toBe(before + 1);
      });
    });
  });

  test('list, then beside: the list and the room it asked for go at the turn, with a resize, and nothing of either arrangement is left', async () => {
    await resizesDuring(async (resizes) => {
      await leavesNoTrace({ threads: three(), arrangement: 'list' }, MIDDLE, async () => {
        await waitFor(() => expect(mode()).toBe('list'));
        const before = resizes();
        await act(async () => arrange('beside'));
        await lightsAndTightens();
        expect(listHost() === null).toBe(true);
        expect(rooms).toEqual(['300:true', '0:false']);
        expect(resizes()).toBe(before + 1);
      });
    });
  });

  test("a custom property, other inline styles and a tight mark of the host's own on the scroll element survive every turn between the arrangements and the unmount", async () => {
    await open({ threads: three(), arrangement: 'list' }, { marks, width: MIDDLE });
    await waitFor(() => expect(mode()).toBe('list'));
    scroller!.style.setProperty('--harbor-list-room', '314px');
    scroller!.style.scrollPaddingTop = '12px';
    const banner = document.createElement('div');
    banner.setAttribute('data-comments-tight', 'harbor');
    scroller!.appendChild(banner);
    const kept = () =>
      `${scroller!.style.getPropertyValue('--harbor-list-room')} ${scroller!.style.scrollPaddingTop} ${banner.getAttribute('data-comments-tight')}`;
    await measureAgain();
    expect(kept()).toBe('314px 12px harbor');
    await act(async () => arrange('beside'));
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(kept()).toBe('314px 12px harbor');
    expect(scroller!.style.paddingRight).toBe(GUTTER);
    await act(async () => arrange('list'));
    await waitFor(() => expect(mode()).toBe('list'));
    expect(kept()).toBe('314px 12px harbor');
    await act(async () => arrange('beside'));
    await waitFor(() => expect(mode()).toBe('beside'));
    await unmount();
    expect(kept()).toBe('314px 12px harbor');
    expect(scroller!.style.paddingRight).toBe('');
    expect(scroller!.querySelectorAll('[data-comments-tight]').length).toBe(1);
  });

  test('a changed scroll element: the first is left as it was found at the change, the second when the layout unmounts', async () => {
    await leavesNoTrace({ threads: three() }, MIDDLE, async (other) => {
      await lightsAndTightens();
      const first = scroller!;
      scroller = other;
      await act(async () => moveTo(other));
      await waitFor(() => expect(other.style.paddingRight).toBe(GUTTER));
      expect(first.style.paddingRight).toBe('12px');
      expect(first.querySelector('[data-comment-anchor], [data-comment-lit], [data-comments-tight], [data-comments-beside]') === null).toBe(true);
      expect(markOf('c-cache', other).getAttribute('data-comment-lit')).toBe('active');
      expect(tightWrapper()).toBe(true);
    });
  });

  test('padding the host writes on the scroll element while the cards are beside the text is not wiped when they leave', async () => {
    await open({ threads: three() }, { marks, width: MIDDLE });
    await waitFor(() => expect(mode()).toBe('beside'));
    scroller!.style.paddingRight = '40px';
    await act(async () => arrange('list'));
    await waitFor(() => expect(mode()).toBe('list'));
    expect(scroller!.style.paddingRight).toBe('40px');
    await unmount();
    expect(scroller!.style.paddingRight).toBe('40px');
  });
});
