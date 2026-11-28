/**
 * The comments layout on a plain host: a scroll element with painted marks, the package's own card drawn through
 * `renderThread`, no panel and no data layer.
 *
 * What these catch: a card that is not level with its words or a resolved thread that gets one; a selection that
 * does not light its words; text that moves on a selection; a card laid over the text on a narrow page; a rail
 * asked to close twice while it is closing; focus dropped to the page on Escape or when the open thread is
 * resolved; one thread's hover or selection drawing the other threads again; a list out of the order of the words,
 * or one that scrolls the page when the words are already in view; a linked comment handed over twice or left
 * waiting for words that are gone; the list arrangement writing padding or sending `resize`; and, for both
 * arrangements, anything left on the host's document after unmount.
 *
 * Assertions compare strings, numbers and booleans, never elements. Requires DOM (DOM_TESTS=1).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act, useCallback, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../../types';
import { BESIDE_CARD, BESIDE_GUTTER, BESIDE_TEXT_FLOOR } from './besideLayout';
import type { BesideRail, BesideSheetSlot, BesideThread, BesideThreadSlot, CommentsArrangement } from './CommentsBeside';

const hasDom = typeof document !== 'undefined';
const layoutModule = hasDom ? await import('./CommentsBeside') : null;
const cardModule = hasDom ? await import('../AnnotationCard') : null;

const TEXT_WIDTH = 896;
const VIEW_HEIGHT = 900;
const WIDE = TEXT_WIDTH + 400;
const MIDDLE = TEXT_WIDTH + 80;
const NARROW = 600;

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

// Counts the MutationObservers that are still watching something.
let watching = 0;
const globals = globalThis as unknown as Record<string, unknown>;
const kept: Record<string, unknown> = {};

beforeAll(() => {
  if (!hasDom) return;
  kept.ResizeObserver = globals.ResizeObserver;
  kept.MutationObserver = globals.MutationObserver;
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
  Element.prototype.scrollIntoView = () => undefined;
});

afterAll(() => {
  if (!hasDom) return;
  globals.ResizeObserver = kept.ResizeObserver;
  globals.MutationObserver = kept.MutationObserver;
  Element.prototype.scrollIntoView = kept.scrollIntoView as typeof Element.prototype.scrollIntoView;
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

let pageWidth = WIDE;
let scroller: HTMLDivElement | null = null;
let scrolledTo: number[] = [];

/** A host page: a positioned scroll element, a wrapper, the text column, and one painted mark per entry. */
function buildPage(marks: ReadonlyArray<readonly [string, number]>, within: HTMLElement = document.body): HTMLDivElement {
  const page = document.createElement('div');
  page.style.position = 'relative';
  Object.defineProperty(page, 'clientWidth', { get: () => pageWidth });
  Object.defineProperty(page, 'clientHeight', { get: () => VIEW_HEIGHT });
  page.getBoundingClientRect = () => rect(0, 0, pageWidth, VIEW_HEIGHT);
  page.scrollTo = ((options: ScrollToOptions) => {
    scrolledTo.push(options.top ?? 0);
  }) as typeof page.scrollTo;
  const wrapper = document.createElement('div');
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

interface Scene {
  threads: readonly BesideThread[];
  arrangement?: CommentsArrangement;
  first?: string | null;
  arrival?: string;
  loaded?: boolean;
  rail?: BesideRail;
  sheet?: boolean;
  footer?: (id: string) => ReactNode;
}

let root: Root | null = null;
let selectedNow: string | null = null;
let draws = new Map<string, number>();
let handled: string[] = [];
let elsewhere = 0;
let gaveWay = 0;
let rooms: Array<{ gutter: number; tight: boolean }> = [];
let ownScroll: boolean[] = [];
let sheetNow: { open: boolean; threadId: string | null; label: string } | null = null;
let sheetHeight = 0;
let setThreads: (next: readonly BesideThread[]) => void = () => undefined;
let arrange: (next: CommentsArrangement) => void = () => undefined;
let select: (id: string | null) => void = () => undefined;

function Harness({ scene, viewport }: { scene: Scene; viewport: HTMLElement }) {
  const { CommentsBeside } = layoutModule!;
  const { AnnotationCard } = cardModule!;
  const [threads, setList] = useState(scene.threads);
  const [selected, setSelected] = useState<string | null>(scene.first ?? null);
  const [arrangement, setArrangement] = useState<CommentsArrangement>(scene.arrangement ?? 'beside');
  const [arrival, setArrival] = useState(scene.arrival);
  selectedNow = selected;
  setThreads = setList;
  arrange = setArrangement;
  select = setSelected;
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
  const onRoom = useCallback((room: { gutter: number; tight: boolean }) => {
    rooms.push(room);
  }, []);
  const onOwn = useCallback((owns: boolean) => {
    ownScroll.push(owns);
  }, []);
  const footer = scene.footer;
  const renderThread = useCallback(
    (slot: BesideThreadSlot) => {
      draws.set(slot.id, (draws.get(slot.id) ?? 0) + 1);
      return (
        <AnnotationCard
          annotation={annotation(slot.id)}
          isSelected={slot.selected}
          onSelect={() => slot.onSelect(slot.id)}
          footer={footer?.(slot.id)}
        />
      );
    },
    [AnnotationCard, footer],
  );
  const renderSheet = useCallback((sheet: BesideSheetSlot) => {
    sheetNow = { open: sheet.open, threadId: sheet.threadId, label: sheet.label };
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
      rail={scene.rail}
      renderThread={renderThread}
      renderSheet={scene.sheet === false ? undefined : renderSheet}
      onRoomChange={onRoom}
      onOwnScrollChange={onOwn}
      notice="Sending your comment"
    />
  );
}

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function waitFor(assertion: () => void, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      assertion();
      return;
    } catch (failure: unknown) {
      if (Date.now() - start > timeoutMs) throw failure;
      await settle();
    }
  }
}

async function open(
  scene: Scene,
  page: { marks: ReadonlyArray<readonly [string, number]>; width: number; within?: HTMLElement },
): Promise<void> {
  pageWidth = page.width;
  scroller = buildPage(page.marks, page.within);
  const mount = document.createElement('div');
  mount.setAttribute('data-test-mount', '');
  document.body.appendChild(mount);
  await act(async () => {
    root = createRoot(mount);
    root.render(<Harness scene={scene} viewport={scroller!} />);
  });
  await settle();
}

async function unmount(): Promise<void> {
  const finished = root;
  root = null;
  if (finished !== null) await act(async () => finished.unmount());
}

async function resizeTo(width: number): Promise<void> {
  pageWidth = width;
  await act(async () => {
    for (const entry of observers) {
      if (entry.targets.has(scroller!)) entry.callback([], entry as unknown as ResizeObserver);
    }
  });
  await settle(60);
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle(60);
}

async function key(target: Element, name: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
}

async function point(target: Element | null): Promise<void> {
  await act(async () => {
    if (target !== null) target.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    else layer()!.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
  });
}

const layer = () => document.querySelector<HTMLElement>('[data-comments-beside]');
const mode = () => layer()?.getAttribute('data-comments-beside') ?? null;
const card = (id: string) => layer()?.querySelector<HTMLElement>(`[data-annotation-id="${id}"]`) ?? null;
const place = (id: string) => layer()?.querySelector<HTMLElement>(`[data-beside-thread="${id}"]`) ?? null;
const cards = () =>
  [...(layer()?.querySelectorAll<HTMLElement>('[data-annotation-id]') ?? [])].map((element) =>
    element.getAttribute('data-annotation-id'),
  );
const markOf = (id: string) => document.querySelector<HTMLElement>(`mark[data-bind-id="${id}"]`)!;
const listHost = () => document.querySelector<HTMLElement>('[data-comments-list-host]');
const tightWrapper = () => scroller!.querySelector('[data-comments-tight]') !== null;

/** A rail that remembers what it was asked, with a width the test sets. */
function railStandIn(): BesideRail & { asks: boolean[]; width: number; gained: number; overrule(): void } {
  const listeners = new Set<() => void>();
  const rail = {
    asks: [] as boolean[],
    width: 0,
    gained: 0,
    insisted: false,
    roomNow: () => rail.width,
    gain: () => rail.gained,
    ask: (wanted: boolean) => {
      rail.asks.push(wanted);
      if (!wanted) rail.insisted = false;
    },
    overruled: () => rail.insisted,
    useOverruled: () => {
      const [, redraw] = useState(0);
      const listener = useCallback(() => redraw((count) => count + 1), []);
      listeners.add(listener);
      return rail.insisted;
    },
    overrule: () => {
      rail.insisted = true;
      for (const listener of listeners) listener();
    },
  };
  return rail;
}
const asked = (rail: { asks: boolean[] }) => rail.asks[rail.asks.length - 1] ?? false;

afterEach(async () => {
  await unmount();
  if (hasDom) {
    document.body.innerHTML = '';
    Object.defineProperty(window, 'innerWidth', { value: kept.innerWidth, configurable: true });
  }
  observers.clear();
  scroller = null;
  selectedNow = null;
  draws = new Map();
  handled = [];
  elsewhere = 0;
  gaveWay = 0;
  rooms = [];
  ownScroll = [];
  sheetNow = null;
  sheetHeight = 0;
  scrolledTo = [];
});

const three = () => [thread('c-retry'), thread('c-cache'), thread('c-done', { resolved: true })];
const marks = [
  ['c-retry', 120],
  ['c-cache', 480],
  ['c-done', 700],
] as const;

describe.skipIf(!hasDom)('comments beside the text', () => {
  test('one card for every open thread, each level with its own words inside the page scroll element; a resolved thread gets none, and nothing is drawn around them', async () => {
    await open({ threads: [three()[1]!, three()[0]!, three()[2]!] }, { marks, width: WIDE });
    await waitFor(() => expect(cards()).toEqual(['c-retry', 'c-cache']));
    expect(mode()).toBe('beside');
    expect(layer()!.parentElement!.parentElement === scroller).toBe(true);
    expect(place('c-retry')!.style.transform).toBe('translateY(102px)');
    expect(place('c-cache')!.style.transform).toBe('translateY(462px)');
    expect(place('c-cache')!.style.width).toBe(`${BESIDE_CARD + 16}px`);
    expect(layer()!.querySelectorAll(':scope > [role="list"] > [role="listitem"]').length).toBe(2);
    expect(layer()!.querySelector('h2, [data-annotation-panel]') === null).toBe(true);
    expect(document.querySelector('[data-comments-notice]')!.textContent).toBe('Sending your comment');
  });

  test("selecting a card lights that thread's words and no other, pointing at a card lights its words less, and the first mark is how the layout knows where a thread is", async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(cards().length).toBe(2));
    expect(markOf('c-retry').getAttribute('data-comment-anchor')).toBe('c-retry');
    expect(markOf('c-done').hasAttribute('data-comment-anchor')).toBe(false);
    await click(card('c-cache')!);
    await waitFor(() => expect(selectedNow).toBe('c-cache'));
    await waitFor(() => expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active'));
    expect(markOf('c-retry').hasAttribute('data-comment-lit')).toBe(false);
    expect(place('c-cache')!.hasAttribute('data-beside-active')).toBe(true);
    await point(card('c-retry')!);
    await waitFor(() => expect(markOf('c-retry').getAttribute('data-comment-lit')).toBe('near'));
    expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active');
  });

  test('the cards keep a 300 gutter at the right of the scroll element and say so once; selecting a card moves no text', async () => {
    let resizes = 0;
    const onResize = () => {
      resizes += 1;
    };
    window.addEventListener('resize', onResize);
    try {
      await open({ threads: three() }, { marks, width: WIDE });
      await waitFor(() => expect(mode()).toBe('beside'));
      expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
      expect(tightWrapper()).toBe(true);
      expect(rooms).toEqual([{ gutter: BESIDE_GUTTER, tight: true }]);
      expect(resizes).toBe(1);
      await click(card('c-cache')!);
      await waitFor(() => expect(selectedNow).toBe('c-cache'));
      expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
      expect(resizes).toBe(1);
      expect(scrolledTo).toEqual([]);
    } finally {
      window.removeEventListener('resize', onResize);
    }
  });

  test('a page getting narrower asks the rail to close and keeps the same gutter; below the floor nothing is beside the text, the gutter is given back, the selected thread goes to the sheet and its words become a button', async () => {
    const rail = railStandIn();
    await open({ threads: three(), first: 'c-cache', rail }, { marks, width: WIDE });
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(asked(rail)).toBe(false);
    expect(markOf('c-cache').getAttribute('role') === null).toBe(true);

    await resizeTo(MIDDLE);
    await waitFor(() => expect(asked(rail)).toBe(true));
    expect(mode()).toBe('beside');
    expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
    expect(tightWrapper()).toBe(true);
    expect(selectedNow).toBe('c-cache');

    await resizeTo(NARROW);
    await waitFor(() => expect(mode()).toBe('sheet'));
    expect(document.querySelector('[data-comments-beside="beside"]') === null).toBe(true);
    expect(scroller!.style.paddingRight).toBe('');
    expect(tightWrapper()).toBe(false);
    expect(asked(rail)).toBe(false);
    expect(selectedNow).toBe('c-cache');
    expect(sheetNow).toEqual({ open: true, threadId: 'c-cache', label: 'Comment' });
    const sheet = document.querySelector<HTMLElement>('[data-test-sheet]')!;
    expect(sheet.querySelectorAll('[data-annotation-id]').length).toBe(1);
    expect(sheet.querySelector('[data-annotation-id="c-cache"]')!.className.includes('ring-1')).toBe(true);
    expect(markOf('c-retry').getAttribute('role')).toBe('button');
    expect(markOf('c-retry').getAttribute('tabindex')).toBe('0');
    expect(markOf('c-retry').getAttribute('aria-label')).toBe('Comment');

    await key(markOf('c-retry'), 'Enter');
    await waitFor(() => expect(selectedNow).toBe('c-retry'));
    await click(document.querySelector('[data-test-sheet-close]')!);
    await waitFor(() => expect(selectedNow === null).toBe(true));
    expect(sheetNow!.open).toBe(false);
  });

  test('where cards fit only with the rail closed, the rail is asked once and the ask holds while the rail is still closing; it is not taken back on a half-closed measure', async () => {
    const rail = railStandIn();
    rail.width = 264;
    rail.gained = 264;
    const closed = BESIDE_TEXT_FLOOR + 40 + BESIDE_GUTTER + 100;
    await open({ threads: three(), rail }, { marks, width: closed - 264 });
    await waitFor(() => expect(asked(rail)).toBe(true));
    expect(mode() === 'beside').toBe(false);
    const held: boolean[] = [];
    for (const width of [200, 132, 66, 10, 0]) {
      rail.width = width;
      await resizeTo(closed - width);
      held.push(asked(rail));
    }
    expect(held).toEqual([true, true, true, true, true]);
    expect(mode()).toBe('beside');
  });

  test('when the rail is opened by hand while it had given way, the layout asks to be put away instead of squeezing the text', async () => {
    const rail = railStandIn();
    await open({ threads: three(), rail }, { marks, width: MIDDLE });
    await waitFor(() => expect(asked(rail)).toBe(true));
    expect(gaveWay).toBe(0);
    await act(async () => rail.overrule());
    await waitFor(() => expect(gaveWay).toBe(1));
  });

  test('a card is selected from the keyboard, and Escape lets go of it and leaves focus on that card instead of dropping it to the page', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    card('c-cache')!.focus();
    await key(card('c-cache')!, 'Enter');
    await waitFor(() => expect(selectedNow).toBe('c-cache'));
    await waitFor(() => expect(card('c-cache')!.contains(document.activeElement)).toBe(true));
    await key(document.activeElement ?? document.body, 'Escape');
    await waitFor(() => expect(selectedNow === null).toBe(true));
    await waitFor(() => expect(document.activeElement === card('c-cache')).toBe(true));
  });

  test("Escape inside a box the host put in the card's foot is that box's: the card stays selected", async () => {
    const footer = (id: string) => <textarea data-test-reply={id} />;
    await open({ threads: three(), first: 'c-cache', footer }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    await key(document.querySelector('[data-test-reply="c-cache"]')!, 'Escape');
    await settle(60);
    expect(selectedNow).toBe('c-cache');
  });

  test('a press on the text outside any commented words lets go of the selected card; a press on commented words does not', async () => {
    await open({ threads: three(), first: 'c-cache' }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    await act(async () => {
      markOf('c-retry').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(selectedNow).toBe('c-cache');
    await act(async () => {
      scroller!.querySelector('[data-doc-text-root]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    await waitFor(() => expect(selectedNow === null).toBe(true));
  });

  test('when the selected thread is resolved its card goes, the selection is let go and focus moves to the next card instead of resting on nothing', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(card('c-retry') !== null).toBe(true));
    card('c-retry')!.focus();
    await click(card('c-retry')!);
    await waitFor(() => expect(selectedNow).toBe('c-retry'));
    await act(async () => setThreads([thread('c-retry', { resolved: true }), three()[1]!, three()[2]!]));
    await waitFor(() => expect(selectedNow === null).toBe(true));
    await waitFor(() => expect(cards()).toEqual(['c-cache']));
    await waitFor(() => expect(document.activeElement === card('c-cache')).toBe(true));
    expect(markOf('c-retry').hasAttribute('data-comment-anchor')).toBe(false);
  });

  test('pointing at one card or selecting it does not draw the other threads again', async () => {
    await open({ threads: three() }, { marks, width: WIDE });
    await waitFor(() => expect(cards().length).toBe(2));
    await settle(80);
    const before = draws.get('c-retry');
    await point(card('c-cache')!);
    await click(card('c-cache')!);
    await waitFor(() => expect(selectedNow).toBe('c-cache'));
    await settle(80);
    expect(draws.get('c-retry')).toBe(before);
    expect((draws.get('c-cache') ?? 0) > (before ?? 0)).toBe(true);
  });

  test('with no open comment there is nothing in the margin: no gutter, no room asked for, the rail left alone; the gutter comes with the first open comment', async () => {
    const rail = railStandIn();
    await open({ threads: [thread('c-done', { resolved: true })], rail }, { marks, width: MIDDLE });
    await settle(100);
    expect(layer() === null).toBe(true);
    expect(rail.asks.includes(true)).toBe(false);
    expect(scroller!.style.paddingRight).toBe('');
    expect(tightWrapper()).toBe(false);
    expect(rooms).toEqual([]);
    expect(ownScroll).toEqual([]);
    await act(async () => setThreads([thread('c-cache'), thread('c-done', { resolved: true })]));
    await waitFor(() => expect(card('c-cache') !== null).toBe(true));
    expect(asked(rail)).toBe(true);
    expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
  });

  test('a thread with no words in the text sits at the top of the text, and one whose words are simply not painted yet waits', async () => {
    await open({ threads: [thread('c-figure', { anchorless: true }), thread('c-late'), thread('c-cache')] }, { marks, width: WIDE });
    await waitFor(() => expect(cards()).toEqual(['c-figure', 'c-cache']));
    expect(place('c-figure')!.style.transform).toBe('translateY(22px)');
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
      await settle(100);
      expect(handled).toEqual(['c-cache']);
    } finally {
      Element.prototype.scrollIntoView = () => undefined;
    }
  });

  test('a linked comment is not called gone while the threads have not been read', async () => {
    await open({ threads: [], arrival: 'c-cache', loaded: false }, { marks, width: WIDE });
    await settle(100);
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
  test('List is the same cards packed from the top of the margin in the order of their words, in one box that stays in view; it writes no padding and sends no resize, and tells the host the room it needs', async () => {
    let resizes = 0;
    const onResize = () => {
      resizes += 1;
    };
    window.addEventListener('resize', onResize);
    try {
      await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
      await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
      expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
      expect(scroller!.firstElementChild === listHost()).toBe(true);
      expect(listHost()!.className.includes('sticky')).toBe(true);
      expect(layer()!.style.width).toBe(`${BESIDE_GUTTER}px`);
      for (const row of layer()!.querySelectorAll<HTMLElement>('[data-beside-thread]')) expect(row.style.transform).toBe('');
      expect(scroller!.style.paddingRight).toBe('');
      expect(tightWrapper()).toBe(false);
      expect(resizes).toBe(0);
      expect(rooms).toEqual([{ gutter: BESIDE_GUTTER, tight: true }]);
      expect(ownScroll).toEqual([true]);
    } finally {
      window.removeEventListener('resize', onResize);
    }
  });

  test('the list is drawn over the room the host keeps: over the right padding of the scroll element when the host pads it', async () => {
    pageWidth = WIDE;
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(layer() !== null).toBe(true));
    expect(layer()!.style.right).toBe('0px');
    scroller!.style.paddingRight = '300px';
    await resizeTo(WIDE);
    await waitFor(() => expect(layer()!.style.right).toBe('-300px'));
    expect(scroller!.style.paddingRight).toBe('300px');
  });

  test('on a page too narrow for the text at full width the list keeps the rail open, where cards beside the text would ask it to close', async () => {
    const rail = railStandIn();
    await open({ threads: listThreads(), arrangement: 'list', rail }, { marks: listMarks, width: MIDDLE });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
    expect(rail.asks.includes(true)).toBe(false);
    expect(rooms).toEqual([{ gutter: BESIDE_GUTTER, tight: true }]);
  });

  test('a resolved thread is not in the list until the one word Resolved is pressed, and pressing it selects nothing', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    const word = layer()!.querySelector<HTMLButtonElement>('[data-comments-resolved-toggle]')!;
    expect(word.textContent).toBe('Resolved');
    expect(word.getAttribute('aria-expanded')).toBe('false');
    await click(word);
    expect(order()).toEqual(['c-teams', 'c-post', 'c-sync']);
    expect(word.getAttribute('aria-expanded')).toBe('true');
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

  test("on a phone the list stands first in the scroll element, above the text, with no sheet; pressing a card moves nothing, and pressing the open card's quote goes to its words", async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: 390 });
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post']));
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('top');
    expect(scroller!.firstElementChild === listHost()).toBe(true);
    expect(listHost()!.className.includes('sticky')).toBe(false);
    expect(rooms).toEqual([]);

    await click(card('c-post')!);
    expect(selectedNow).toBe('c-post');
    expect(sheetNow === null).toBe(true);
    expect(scrolledTo).toEqual([]);

    await click(card('c-post')!.querySelector('[data-annotation-quote]')!);
    expect(scrolledTo).toEqual([760 - VIEW_HEIGHT * 0.4]);
  });

  test('a page with no comment at all gets no list and nothing above the text', async () => {
    await open({ threads: [], arrangement: 'list' }, { marks: [], width: WIDE });
    await settle(120);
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
    await waitFor(() => expect(handled).toEqual(['c-lost']));
    expect(elsewhere).toBe(1);
    await waitFor(() => expect(mode()).toBe('list'));
    expect(selectedNow).toBe('c-lost');
    await waitFor(() => expect(place('c-lost')?.hasAttribute('data-beside-active')).toBe(true));
  });

  test('a comment learned to have lost its words only after the first draw is still selected and the link used up', async () => {
    await open({ threads: [...listThreads(), thread('c-lost')], arrival: 'c-lost' }, { marks: listMarks, width: WIDE });
    await settle(120);
    expect(handled).toEqual([]);
    expect(elsewhere).toBe(0);
    await act(async () => setThreads([...listThreads(), thread('c-lost', { anchorless: true })]));
    await waitFor(() => expect(handled).toEqual(['c-lost']));
    expect(elsewhere).toBe(1);
    expect(selectedNow).toBe('c-lost');
  });

  test('a resolved comment is opened behind Resolved in the list', async () => {
    await open({ threads: listThreads(), arrival: 'c-sync' }, { marks: listMarks, width: WIDE });
    await waitFor(() => expect(handled).toEqual(['c-sync']));
    await waitFor(() => expect(order()).toEqual(['c-teams', 'c-post', 'c-sync']));
    expect(selectedNow).toBe('c-sync');
  });

  test('a link to a deleted comment on a page with no comments says so in the margin, and the line goes when the list is left', async () => {
    await open({ threads: [], arrival: 'c-gone' }, { marks: [], width: WIDE });
    await waitFor(() =>
      expect(layer()?.querySelector('[data-comments-gone]')?.textContent).toBe('That comment is gone. It may have been deleted.'),
    );
    expect(handled).toEqual(['c-gone']);
    expect(selectedNow === null).toBe(true);
    expect(listHost()!.getAttribute('data-comments-list-host')).toBe('margin');
    await act(async () => arrange('beside'));
    await settle();
    await act(async () => arrange('list'));
    await settle();
    expect(document.querySelector('[data-comments-gone]') === null).toBe(true);
    expect(handled).toEqual(['c-gone']);
  });

  test('selecting a resolved thread, which has no words in the text, asks for no further frames once its card is in view', async () => {
    await open({ threads: listThreads(), arrangement: 'list' }, { marks: listMarks, width: WIDE });
    await click(document.querySelector('[data-comments-resolved-toggle]')!);
    await waitFor(() => expect(card('c-sync') !== null).toBe(true));
    const real = window.requestAnimationFrame;
    let frames = 0;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      frames += 1;
      return real.call(window, callback);
    }) as typeof window.requestAnimationFrame;
    try {
      await click(card('c-sync')!);
      await settle(200);
      const during = frames;
      await settle(300);
      expect(frames).toBe(during);
    } finally {
      window.requestAnimationFrame = real;
    }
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
  /** Builds a page with inline padding of the host's own, runs the scene, unmounts, and compares everything. */
  async function leavesNoTrace(scene: Scene, width: number, during: () => Promise<void>): Promise<void> {
    pageWidth = width;
    const rail = railStandIn();
    const page = buildPage(marks);
    page.style.paddingRight = '12px';
    page.style.paddingBottom = '7px';
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    scroller = page;
    const before = document.body.innerHTML;
    const watchingBefore = watching;
    // React's own listeners go on at createRoot, before the count starts.
    root = createRoot(mount);
    const onPage = countListeners(page);
    const onDocument = countListeners(document);
    try {
      await act(async () => {
        root!.render(<Harness scene={{ ...scene, rail }} viewport={page} />);
      });
      await settle();
      await during();
      expect(document.body.innerHTML === before).toBe(false);
      expect(watching > watchingBefore).toBe(true);
      await unmount();
      await settle(60);
      expect(document.body.innerHTML).toBe(before);
      expect(page.style.paddingRight).toBe('12px');
      expect(page.style.paddingBottom).toBe('7px');
      expect(onPage.left()).toBe(0);
      expect(onDocument.left()).toBe(0);
      expect(watching).toBe(watchingBefore);
      expect(observers.size).toBe(0);
      expect(asked(rail)).toBe(false);
      expect(rooms[rooms.length - 1] ?? { gutter: 0, tight: false }).toEqual({ gutter: 0, tight: false });
      expect(ownScroll[ownScroll.length - 1] ?? false).toBe(false);
    } finally {
      onPage.restore();
      onDocument.restore();
    }
  }

  test('beside: the gutter, the tight mark, the lit and anchored marks, the cards, observers and listeners are all gone, and the padding the host had is back', async () => {
    await leavesNoTrace({ threads: three() }, MIDDLE, async () => {
      await waitFor(() => expect(mode()).toBe('beside'));
      expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
      await click(card('c-cache')!);
      await point(card('c-retry')!);
      await waitFor(() => expect(markOf('c-retry').getAttribute('data-comment-lit')).toBe('near'));
      expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active');
      expect(tightWrapper()).toBe(true);
    });
  });

  test('beside on a page with no room: the button marks and the room made above the sheet are gone', async () => {
    sheetHeight = 400;
    await leavesNoTrace({ threads: three(), first: 'c-cache' }, NARROW, async () => {
      await waitFor(() => expect(mode()).toBe('sheet'));
      await waitFor(() => expect(scroller!.style.paddingBottom === '7px').toBe(false));
      expect(markOf('c-retry').getAttribute('role')).toBe('button');
    });
  });

  test('list: the element prepended to the scroll element and the marks are gone, and no padding was ever written', async () => {
    await leavesNoTrace({ threads: three(), arrangement: 'list' }, MIDDLE, async () => {
      await waitFor(() => expect(mode()).toBe('list'));
      expect(scroller!.firstElementChild === listHost()).toBe(true);
      expect(scroller!.style.paddingRight).toBe('12px');
      await click(card('c-cache')!);
      await waitFor(() => expect(markOf('c-cache').getAttribute('data-comment-lit')).toBe('active'));
      expect(tightWrapper()).toBe(false);
    });
  });

  test('turning from beside to list while mounted takes the gutter and the tight mark back at once', async () => {
    await open({ threads: three() }, { marks, width: MIDDLE });
    await waitFor(() => expect(mode()).toBe('beside'));
    expect(scroller!.style.paddingRight).toBe(`${BESIDE_GUTTER}px`);
    await act(async () => arrange('list'));
    await waitFor(() => expect(mode()).toBe('list'));
    expect(scroller!.style.paddingRight).toBe('');
    expect(tightWrapper()).toBe(false);
    await act(async () => select(null));
  });
});
