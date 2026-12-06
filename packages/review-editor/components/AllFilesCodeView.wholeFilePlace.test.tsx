/**
 * What regresses: in a guide whose file boxes scroll with the page, turning Whole file on deep in a file sends the reader
 * thousands of pixels away (the box grows above them and the page keeps its scroll position) instead of keeping the
 * line they were reading at the top of the view.
 *
 * CodeView is a stand-in: it draws its one file's rows in a `<diffs-container>` inside the box AllFilesCodeView gives
 * it, and takes a new `expandUnchanged` in a layout effect, as Pierre's does, drawing every line instead of the hunks.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiffFile } from '../types';

const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

const ROW = 20;
const BOX_TOP = 400;
const ALL = Array.from({ length: 300 }, (_, i) => i + 1);
/** The hunks: lines 10-16 and 200-206. */
const FOLDED = [...ALL.slice(9, 16), ...ALL.slice(199, 206)];

/** The page, its scroll position, and the rows the stand-in draws now. */
const state = { scrollTop: 0, lines: FOLDED, box: null as HTMLElement | null, code: null as HTMLElement | null };
const boxHeight = () => 32 + state.lines.length * ROW;
const rect = (top: number, height: number) => ({ x: 0, y: top, left: 0, right: 800, width: 800, top, bottom: top + height, height, toJSON: () => ({}) }) as DOMRect;
/** Where a line's row is now, from the top of the view. */
const at = (line: number) => BOX_TOP - state.scrollTop + 32 + state.lines.indexOf(line) * ROW;

function draw(lines: number[]) {
  state.lines = lines;
  state.code?.replaceChildren(
    ...lines.map((n) => {
      const row = document.createElement('div');
      row.setAttribute('data-line', String(n));
      return row;
    }),
  );
}

mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

type Item = { id: string; type: 'diff'; fileDiff: unknown };
mock.module('@pierre/diffs/react', () => ({
  CodeView: React.forwardRef(function MockCodeView(
    props: { initialItems?: Item[]; className?: string; containerRef?: React.Ref<HTMLDivElement>; options?: { expandUnchanged?: boolean } },
    ref: React.ForwardedRef<unknown>,
  ) {
    const itemsRef = useRef(new Map((props.initialItems ?? []).map((item) => [item.id, item])));
    const box = useRef<HTMLDivElement | null>(null);
    useImperativeHandle(ref, () => ({
      addItems: () => {},
      getItem: (id: string) => itemsRef.current.get(id),
      updateItem: () => true,
      updateItemId: () => true,
      scrollTo: () => {},
      setSelectedLines: () => {},
      getSelectedLines: () => null,
      clearSelectedLines: () => {},
      getInstance: () => ({
        getItem: (id: string) => itemsRef.current.get(id),
        // The file's one item, its lines laid out as drawn: 20 px each under a 32 px header.
        getRenderedItems: () =>
          [...itemsRef.current.values()].slice(0, 1).map((item) => ({
            id: item.id,
            type: 'diff',
            item,
            instance: {
              getLinePosition: (line: number) => (state.lines.includes(line) ? { top: 32 + state.lines.indexOf(line) * ROW, height: ROW } : undefined),
            },
          })),
        getScrollTop: () => 0,
        getScrollHeight: () => 0,
        getScrollAnchor: () => ({ type: 'item', id: [...itemsRef.current.keys()][0], viewportOffset: 0 }),
        getHeight: () => 0,
        getTopForItem: () => 0,
        scrollTo: () => {},
        scrollToAnchor: () => {},
        render: () => {},
      }),
    }));
    const attach = useCallback(
      (el: HTMLDivElement | null) => {
        box.current = el;
        state.box = el;
        if (el && !state.code) {
          const host = document.createElement('diffs-container');
          el.appendChild(host);
          state.code = document.createElement('code');
          state.code.setAttribute('data-additions', '');
          (host.shadowRoot ?? host.attachShadow({ mode: 'open' })).appendChild(state.code);
          draw(state.lines);
        }
        const target = props.containerRef;
        if (typeof target === 'function') target(el);
        else if (target) (target as React.MutableRefObject<HTMLDivElement | null>).current = el;
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );
    const expand = props.options?.expandUnchanged === true;
    const drawn = useRef(expand);
    useLayoutEffect(() => {
      if (drawn.current === expand) return;
      drawn.current = expand;
      // Every line drawn: the box grows by thousands of pixels above the reader, and the page keeps its position.
      draw(expand ? ALL : FOLDED);
    }, [expand]);
    return <div ref={attach} className={props.className} />;
  }),
  EditProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useStableCallback: <T extends (...args: never[]) => unknown>(callback: T): T => {
    const callbackRef = useRef(callback);
    callbackRef.current = callback;
    return useCallback(((...args: Parameters<T>) => callbackRef.current(...args)) as T, []);
  },
}));

mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost(_props, ref) {
    useImperativeHandle(ref, () => ({ handleLineSelectionEnd: () => {}, openLineAnnotation: () => {}, handleTokenClick: () => {}, startEdit: () => {} }));
    return null;
  }),
}));

const { AllFilesCodeView } = await import('./AllFilesCodeView');

const hasDom = typeof document !== 'undefined';

const file: DiffFile = {
  path: 'a.ts',
  patch: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -10,7 +10,7 @@\n l10\n l11\n l12\n-l13\n+L13\n l14\n l15\n l16\n',
  additions: 1,
  deletions: 1,
  status: 'modified',
};

let reactRoot: Root | null = null;
let page: HTMLElement | null = null;
const restores: Array<() => void> = [];
/** Each ResizeObserver's callback and what it watches; the test delivers a frame's layout to those watching the box. */
let observed: Array<{ cb: ResizeObserverCallback; targets: Set<Element>; live: boolean }> = [];

function setUp() {
  const realRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === page) return rect(0, 900);
    if (this === state.box) return rect(BOX_TOP - state.scrollTop, boxHeight());
    const line = this.getAttribute?.('data-line');
    if (line !== null && line !== undefined) return rect(at(Number(line)), ROW);
    return realRect.call(this);
  };
  const realObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    private entry: { cb: ResizeObserverCallback; targets: Set<Element>; live: boolean };
    constructor(cb: ResizeObserverCallback) {
      this.entry = { cb, targets: new Set(), live: true };
      observed.push(this.entry);
    }
    observe(target: Element) {
      this.entry.targets.add(target);
    }
    unobserve(target: Element) {
      this.entry.targets.delete(target);
    }
    disconnect() {
      this.entry.live = false;
    }
  } as unknown as typeof ResizeObserver;
  restores.push(() => {
    Element.prototype.getBoundingClientRect = realRect;
    globalThis.ResizeObserver = realObserver;
  });
  page = document.createElement('div');
  page.style.overflowY = 'auto';
  Object.defineProperty(page, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => void (state.scrollTop = Math.max(0, Math.min(v, BOX_TOP + boxHeight() + 1000 - 900))),
  });
  document.body.appendChild(page);
}

/** A frame's layout: every live observer watching the file's box hears of it. */
const deliver = () => {
  for (const entry of observed) if (entry.live && state.box && entry.targets.has(state.box)) entry.cb([], {} as ResizeObserver);
};

async function render(expandUnchanged: boolean) {
  if (!reactRoot) reactRoot = createRoot(page!);
  await act(async () => {
    reactRoot!.render(
      <AllFilesCodeView
        files={[file]}
        diffStyle="unified"
        annotations={[]}
        selectedAnnotationId={null}
        scrollTargetAnnotation={null}
        pendingSelection={null}
        onLineSelection={() => {}}
        onAddAnnotationForFile={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        onDeleteAnnotation={() => {}}
        scrollsWithPage
        expandUnchanged={expandUnchanged}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

afterEach(async () => {
  if (reactRoot) await act(async () => reactRoot?.unmount());
  reactRoot = null;
  page?.remove();
  page = null;
  while (restores.length) restores.pop()!();
  observed = [];
  state.scrollTop = 0;
  state.lines = FOLDED;
  state.box = null;
  state.code = null;
});

afterAll(() => {
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

describe.if(hasDom)('Whole file in a box that scrolls with the page', () => {
  test('turning it on deep in a file keeps the line the reader was on at the top of the view', async () => {
    setUp();
    await render(false);
    // Reading line 202, the first row under the top of the view.
    state.scrollTop = BOX_TOP + 32 + FOLDED.indexOf(202) * ROW;
    expect(at(202)).toBe(0);
    await render(true);
    // Every line above 202 is drawn now: 186 more rows above the reader.
    deliver();
    expect(at(202)).toBe(0);
  });

  test('turning it on when the file is not under the top of the view leaves the page where it is', async () => {
    setUp();
    await render(false);
    await render(true);
    deliver();
    expect(state.scrollTop).toBe(0);
  });
});
