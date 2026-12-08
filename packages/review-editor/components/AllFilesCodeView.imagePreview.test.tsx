/**
 * DOM-gated tests (DOM_TESTS=1) for image previews in the all-files view
 * (#1598). Registered in .github/workflows/test.yml's "Run UI seam-contract +
 * DOM tests" step.
 *
 * The failure under guard: Pierre's CodeView sizes each item from
 * `itemMetrics` and never measures the custom header slot, and the Before/After
 * image preview renders inside that slot. Without telling Pierre the slot's
 * real height, an image card is modeled as a bare 33px header, so it leaves the
 * virtual window after ~33px of scroll and the code files below jump into its
 * place. The fix hands the measured header height to that item's own
 * VirtualizedFileDiff (`setMetrics`) and re-lays it out (`updateItem`).
 *
 * The real virtualizer cannot run under happy-dom (no layout), so these tests
 * drive the seam: the header slot's measured height must reach the item's
 * instance, only for image-preview items and files with file comments (a
 * screenshot in one), and follow the card when it shrinks.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act, useCallback, useImperativeHandle, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeAnnotation } from '@plannotator/ui/types';
import type { DiffFile } from '../types';
import { FILE_HEADER_HEIGHT, HUNK_SEPARATOR_HEIGHT } from '../utils/diffChromeMetrics';

let lastCodeViewProps: Record<string, unknown> | null = null;
const updatedItemIds: string[] = [];
/** The item CodeView holds now, by id (what it would draw). */
const heldItems = new Map<string, { id: string; fileDiff?: { hunks: unknown[] } }>();
/** What the view asked CodeView to scroll to. */
const scrollTargets: Array<Record<string, unknown>> = [];
/** CodeView's records by id, each with the instance that lays its item out (made for every item, drawn or not). */
const viewerItems = new Map<string, { instance: { setMetrics: ReturnType<typeof mock> } }>();

const realPierreDiffs = { ...(await import('@pierre/diffs')) };
const realPierreDiffsReact = { ...(await import('@pierre/diffs/react')) };
const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

mock.module('@pierre/diffs', () => ({
  DEFAULT_CODE_VIEW_FILE_METRICS: realPierreDiffs.DEFAULT_CODE_VIEW_FILE_METRICS,
  // A Git LFS pointer change is parsed for real so its hunks exist to hide.
  getSingularPatch: (patch: string) => patch.includes('git-lfs.github.com') ? realPierreDiffs.getSingularPatch(patch) : ({
    name: /diff --git a\/(\S+)/.exec(patch)?.[1] ?? 'file.ts',
    type: 'change',
    hunks: [],
    splitLineCount: 1,
    unifiedLineCount: 1,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
  }),
  processFile: () => null,
}));

mock.module('@pierre/diffs/react', () => ({
  CodeView: React.forwardRef(function MockCodeView(
    props: { initialItems?: Array<{ id: string }>; className?: string; containerRef?: React.Ref<HTMLDivElement> },
    ref: React.ForwardedRef<unknown>,
  ) {
    const itemsRef = useRef(new Map((props.initialItems ?? []).map((item) => [item.id, item])));
    for (const [id, item] of itemsRef.current) heldItems.set(id, item);
    lastCodeViewProps = props as unknown as Record<string, unknown>;
    useImperativeHandle(ref, () => ({
      addItems: () => {},
      getItem: (id: string) => itemsRef.current.get(id),
      updateItem: (item: { id: string }) => {
        updatedItemIds.push(item.id);
        itemsRef.current.set(item.id, item);
        heldItems.set(item.id, item);
        return true;
      },
      updateItemId: () => true,
      scrollTo: (target: Record<string, unknown>) => {
        scrollTargets.push(target);
      },
      setSelectedLines: () => {},
      getSelectedLines: () => null,
      clearSelectedLines: () => {},
      getInstance: () => ({
        idToItem: viewerItems,
        getRenderedItems: () => [],
        getScrollTop: () => 0,
        getScrollHeight: () => 0,
        getHeight: () => 0,
        getTopForItem: () => 0,
        scrollTo: () => {},
        render: () => {},
      }),
    }));
    return <div ref={props.containerRef} className={props.className} />;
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
    useImperativeHandle(ref, () => ({
      handleLineSelectionEnd: () => {},
      openLineAnnotation: () => {},
      handleTokenClick: () => {},
      startEdit: () => {},
    }));
    return null;
  }),
}));

const { AllFilesCodeView } = await import('./AllFilesCodeView');

const hasDom = typeof document !== 'undefined';

// --- Layout stand-ins (happy-dom has no layout) ------------------------------

/** Height the "browser" reports for a header slot that holds a preview. */
let previewHeaderHeight = 0;
const HEADER_HEIGHT = 33; // PANEL_HEADER_HEIGHT

const observers = new Set<FakeResizeObserver>();
class FakeResizeObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    observers.add(this);
  }
  observe(el: Element) {
    this.targets.add(el);
    // A real observer reports a newly observed element once, after layout:
    // after the commit that mounted it and the re-renders its layout effects asked for.
    queueMicrotask(() => {
      if (!this.targets.has(el)) return;
      this.callback([{ target: el, contentRect: el.getBoundingClientRect() }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
    });
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
  fire() {
    if (this.targets.size === 0) return;
    const entries = [...this.targets].map((target) => ({ target, contentRect: target.getBoundingClientRect() }));
    this.callback(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
  }
}
const resizeAll = () => {
  for (const observer of [...observers]) observer.fire();
};

const originalResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
const originalRect = hasDom ? HTMLElement.prototype.getBoundingClientRect : undefined;

function installLayout() {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const height = this.querySelector('[data-test-preview], .file-comment-banner') ? previewHeaderHeight : HEADER_HEIGHT;
    return { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height, width: 800, height, toJSON() {} } as DOMRect;
  };
}

// --- Fixtures ------------------------------------------------------------------

const imageFile: DiffFile = {
  path: 'public/icon.png',
  patch: 'diff --git a/public/icon.png b/public/icon.png\nindex 1111111..2222222 100644\nBinary files a/public/icon.png and b/public/icon.png differ',
  additions: 0,
  deletions: 0,
  status: 'modified',
};
const codeFile: DiffFile = {
  path: 'src/app.ts',
  patch: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new',
  additions: 1,
  deletions: 1,
  status: 'modified',
};

const lfsFile: DiffFile = {
  path: 'assets/harbor-map.png',
  patch: [
    'diff --git a/assets/harbor-map.png b/assets/harbor-map.png',
    'index 1111111..2222222 100644',
    '--- a/assets/harbor-map.png',
    '+++ b/assets/harbor-map.png',
    '@@ -1,3 +1,3 @@',
    ' version https://git-lfs.github.com/spec/v1',
    `-oid sha256:${'1'.repeat(64)}`,
    `-size 5661`,
    `+oid sha256:${'2'.repeat(64)}`,
    `+size 6038`,
    '',
  ].join('\n'),
  additions: 2,
  deletions: 2,
  status: 'modified',
};

const renderImagePreview = () => <div data-test-preview="" />;

/** The preview's report hook for the last header it was rendered into. */
let reportPreview: ((shown: boolean) => void) | undefined;
const renderReportingPreview = ({ onPreviewChange }: { onPreviewChange?: (shown: boolean) => void }) => {
  reportPreview = onPreviewChange;
  return <div data-test-preview="" />;
};
const drawnHunks = (id: string) => heldItems.get(id)?.fileDiff?.hunks.length ?? -1;

type Props = Partial<React.ComponentProps<typeof AllFilesCodeView>>;
let root: Root | null = null;
let host: HTMLElement | null = null;
let headerRoot: Root | null = null;
let headerHost: HTMLElement | null = null;

const view = (overrides: Props = {}) => (
  <AllFilesCodeView
    files={[imageFile, codeFile]}
    diffStyle="split"
    annotations={[]}
    selectedAnnotationId={null}
    scrollTargetAnnotation={null}
    pendingSelection={null}
    onLineSelection={() => {}}
    onAddAnnotationForFile={() => {}}
    onEditAnnotation={() => {}}
    onSelectAnnotation={() => {}}
    onDeleteAnnotation={() => {}}
    {...overrides}
  />
);

async function render(overrides: Props = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await rerender(overrides);
}

/** Render again into the same root (a prop change, not a new mount of the view). */
async function rerender(overrides: Props = {}) {
  await act(async () => {
    root!.render(view(overrides));
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

type SeededItem = { id: string; collapsed?: boolean };
const seededItem = (id: string) =>
  ((lastCodeViewProps?.initialItems ?? []) as SeededItem[]).find((item) => item.id === id)!;

/** Mount one item's custom header the way CodeView's header slot would. */
async function mountHeader(id: string, item: SeededItem = seededItem(id)) {
  const renderCustomHeader = lastCodeViewProps?.renderCustomHeader as (item: SeededItem) => React.ReactNode;
  if (!headerHost) {
    headerHost = document.createElement('div');
    document.body.appendChild(headerHost);
    headerRoot = createRoot(headerHost);
  }
  await act(async () => {
    headerRoot!.render(<>{renderCustomHeader(item)}</>);
  });
}

/** Fire CodeView's onPostRender for an item with a stand-in instance. */
function postRender(id: string, instance = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) }) {
  const options = lastCodeViewProps?.options as {
    onPostRender: (node: HTMLElement, instance: unknown, phase: string, context: { item: SeededItem }) => void;
  };
  act(() => {
    options.onPostRender(document.createElement('div'), instance, 'mount', { item: seededItem(id) });
  });
  return instance;
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  if (headerRoot) await act(async () => headerRoot?.unmount());
  host?.remove();
  headerHost?.remove();
  root = headerRoot = null;
  host = headerHost = null;
  lastCodeViewProps = null;
  updatedItemIds.length = 0;
  scrollTargets.length = 0;
  heldItems.clear();
  viewerItems.clear();
  observers.clear();
  previewHeaderHeight = 0;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
  if (originalRect) HTMLElement.prototype.getBoundingClientRect = originalRect;
});

afterAll(() => {
  mock.module('@pierre/diffs', () => realPierreDiffs);
  mock.module('@pierre/diffs/react', () => realPierreDiffsReact);
});

describe.if(hasDom)('all-files image previews keep their real height in the virtual list (#1598)', () => {
  test("an image card's measured header height reaches its item's metrics and re-lays it out", async () => {
    installLayout();
    previewHeaderHeight = 420;
    await render({ renderImagePreview });

    await mountHeader(imageFile.path);
    const instance = postRender(imageFile.path);
    const { setMetrics } = instance;

    expect(setMetrics).toHaveBeenCalledTimes(1);
    expect(setMetrics.mock.calls[0][0]?.diffHeaderHeight).toBe(420);
    // The rest of the item's metrics stay the shared ones.
    expect(setMetrics.mock.calls[0][0]?.hunkSeparatorHeight).toBe(HUNK_SEPARATOR_HEIGHT);
    expect(updatedItemIds).toContain(imageFile.path);

    // The re-layout renders the item again; with nothing changed that render
    // must not re-apply, or every render would trigger another one.
    updatedItemIds.length = 0;
    postRender(imageFile.path, instance);
    expect(setMetrics).toHaveBeenCalledTimes(1);
    expect(updatedItemIds).toEqual([]);
  });

  test('a card that re-mounts is never handed the passing height of its first commit (the list would jump by the difference)', async () => {
    // As ImageDiffPreview: the first render is short, and the card reserves its
    // picture's room only after its layout effect has read its width.
    function SettlingPreview() {
      const [ready, setReady] = React.useState(false);
      React.useLayoutEffect(() => setReady(true), []);
      return ready ? <div data-test-preview="" data-test-ready="" /> : <div data-test-early="" />;
    }
    installLayout();
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const height = this.querySelector('[data-test-ready]') ? 420 : this.querySelector('[data-test-early]') ? 81 : HEADER_HEIGHT;
      return { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height, width: 800, height, toJSON() {} } as DOMRect;
    };
    await render({ renderImagePreview: () => <SettlingPreview /> });
    // The item is known (it was drawn before) when its header mounts again.
    const instance = postRender(imageFile.path);
    await mountHeader(imageFile.path);

    const heights = instance.setMetrics.mock.calls.map((call) => call[0]?.diffHeaderHeight);
    expect(heights).toContain(420);
    expect(heights).not.toContain(81);
  });

  test('an image card takes its known height before it is ever drawn, laid out at the list\'s own width', async () => {
    // Scrolling up, a card first draws as it enters at the top. Modeled as a bare
    // header until then, it would grow there and drop everything below it.
    installLayout();
    const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    // The list is narrower than its pane (the minimap keeps a margin).
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1160 });
    try {
      const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
      const code = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
      viewerItems.set(imageFile.path, { instance: image });
      viewerItems.set(codeFile.path, { instance: code });
      const hint = mock((_id: string, path: string, listWidth: number) => (path === imageFile.path && listWidth > 0 ? 32 + listWidth / 4 : undefined));
      await render({ renderImagePreview, headerHeightHint: hint });
      // No header mounted, no item drawn: the height is already the card's.
      expect(image.setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(32 + 1160 / 4);
      expect(code.setMetrics).not.toHaveBeenCalled();
      expect(updatedItemIds).toContain(imageFile.path);
    } finally {
      if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDescriptor);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });

  test('the card growing after its images load, and collapsing to a bare header, both re-size the item', async () => {
    installLayout();
    previewHeaderHeight = 233; // loading placeholder
    await render({ renderImagePreview });
    await mountHeader(imageFile.path);
    const { setMetrics } = postRender(imageFile.path);
    expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(233);

    previewHeaderHeight = 391; // images decoded
    act(() => resizeAll());
    expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(391);

    // Collapsing removes the preview: the item must go back to the shared
    // header height rather than keep a 391px hole.
    await mountHeader(imageFile.path, { ...seededItem(imageFile.path), collapsed: true });
    act(() => resizeAll());
    expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(HEADER_HEIGHT);
  });

  test('a hidden panel (0px) keeps the last measured height instead of collapsing the card', async () => {
    installLayout();
    previewHeaderHeight = 400;
    await render({ renderImagePreview });
    await mountHeader(imageFile.path);
    const { setMetrics } = postRender(imageFile.path);
    expect(setMetrics).toHaveBeenCalledTimes(1);

    previewHeaderHeight = 0;
    act(() => resizeAll());
    expect(setMetrics).toHaveBeenCalledTimes(1);
  });

  /** The image card's header slot leaves the screen (CodeView unmounts it). */
  async function unmountHeader() {
    if (headerRoot) await act(async () => headerRoot?.unmount());
    headerHost?.remove();
    headerRoot = null;
    headerHost = null;
  }
  const lastHeight = (instance: { setMetrics: ReturnType<typeof mock> }) =>
    (instance.setMetrics.mock.calls.at(-1)?.[0] as { diffHeaderHeight?: number } | undefined)?.diffHeaderHeight;
  const hintOf = (height: number) => (_id: string, path: string) => (path === imageFile.path ? height : undefined);

  test('another diff (base, whitespace, PR) never inherits the last diff\'s measured height for the same path', async () => {
    // No sizes known (no hint): the measurement alone carries the card.
    installLayout();
    await render({ renderImagePreview, reviewSnapshotId: 'diff-a' });
    previewHeaderHeight = 500;
    await mountHeader(imageFile.path);
    expect(lastHeight(postRender(imageFile.path))).toBe(500);
    await unmountHeader();

    // Same path in the next diff, first drawn: nothing from diff A is applied before it measures.
    await rerender({ renderImagePreview, reviewSnapshotId: 'diff-b' });
    const second = postRender(imageFile.path);
    expect(second.setMetrics).not.toHaveBeenCalled();
  });

  test('new hints (width, picture view settings) replace an off-screen card\'s old measurement; a drawn card keeps measuring itself', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    await render({ renderImagePreview, headerHeightHint: hintOf(300) });
    previewHeaderHeight = 500;
    await mountHeader(imageFile.path);
    postRender(imageFile.path, image);
    expect(lastHeight(image)).toBe(500);

    // On screen: its own measurement stands until it re-measures.
    await rerender({ renderImagePreview, headerHeightHint: hintOf(420) });
    expect(lastHeight(image)).toBe(500);

    // Scrolled away, then the width changes again: the fresh hint applies now,
    // not the 500 measured at the old width when it is scrolled back to.
    await unmountHeader();
    await rerender({ renderImagePreview, headerHeightHint: hintOf(380) });
    expect(lastHeight(image)).toBe(380);
  });

  test('new hints that leave a card\'s own hint the same keep its measured height (comments in its header)', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    await render({ renderImagePreview, headerHeightHint: hintOf(300) });
    // Taller than its hint: its header carries comments the hint knows nothing of.
    previewHeaderHeight = 500;
    await mountHeader(imageFile.path);
    postRender(imageFile.path, image);
    expect(lastHeight(image)).toBe(500);
    await unmountHeader();

    // Another card's sizes arrive (a new hints map); this card's hint is unchanged.
    await rerender({ renderImagePreview, headerHeightHint: hintOf(300) });
    expect(lastHeight(image)).toBe(500);
  });

  test('a card never drawn whose hint goes away (its loading stand-in, when the late sizes say no side can be shown) is its bare header again', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    // Sizes still to come: laid out at the loading boxes it will draw.
    await render({ renderImagePreview, headerHeightHint: hintOf(437) });
    expect(lastHeight(image)).toBe(437);

    // The sizes answer: nothing to preview (it will draw its pointer diff), so no hint at all.
    await rerender({ renderImagePreview, headerHeightHint: () => undefined });
    expect(lastHeight(image)).toBe(FILE_HEADER_HEIGHT);
  });

  test('late sizes replacing a loading stand-in leave an off-screen card at what it measured, so nothing above the reader re-lays out', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    await render({ renderImagePreview, headerHeightHint: hintOf(437), provisionalHintPaths: new Set([imageFile.path]) });
    // Drawn, its pictures loaded: it measured its real height, then left the screen.
    previewHeaderHeight = 300;
    await mountHeader(imageFile.path);
    postRender(imageFile.path, image);
    expect(lastHeight(image)).toBe(300);
    await unmountHeader();

    // The sizes answer: a real hint replaces the stand-in; the measurement stands.
    await rerender({ renderImagePreview, headerHeightHint: hintOf(296) });
    expect(lastHeight(image)).toBe(300);
  });

  test('a card whose hint goes away after it was drawn keeps what it measured', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    await render({ renderImagePreview, headerHeightHint: hintOf(437) });
    previewHeaderHeight = 520;
    await mountHeader(imageFile.path);
    postRender(imageFile.path, image);
    expect(lastHeight(image)).toBe(520);
    await unmountHeader();

    await rerender({ renderImagePreview, headerHeightHint: () => undefined });
    expect(lastHeight(image)).toBe(520);
  });

  test('Collapse all then Expand all off screen: the card is its header while folded and its picture height once open', async () => {
    installLayout();
    const image = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    viewerItems.set(imageFile.path, { instance: image });
    let toggleAll: (() => void) | null = null;
    await render({ renderImagePreview, headerHeightHint: hintOf(300), registerCollapseAllToggle: (toggle) => { toggleAll = toggle; } });
    previewHeaderHeight = 300;
    await mountHeader(imageFile.path);
    postRender(imageFile.path, image);
    expect(lastHeight(image)).toBe(300);
    await unmountHeader();

    act(() => toggleAll!());
    expect(seededItem(imageFile.path).collapsed).toBe(true);
    expect(lastHeight(image)).toBe(FILE_HEADER_HEIGHT);

    act(() => toggleAll!());
    expect(seededItem(imageFile.path).collapsed).toBe(false);
    expect(lastHeight(image)).toBe(300);
  });

  test('code files and hosts without image previews (guide chain, guides.show) never get a per-item override', async () => {
    installLayout();
    previewHeaderHeight = 420;
    await render({ renderImagePreview });
    await mountHeader(codeFile.path);
    expect(postRender(codeFile.path).setMetrics).not.toHaveBeenCalled();

    if (root) await act(async () => root?.unmount());
    host?.remove();
    await render(); // no renderImagePreview
    await mountHeader(imageFile.path);
    expect(postRender(imageFile.path).setMetrics).not.toHaveBeenCalled();
  });

  test("a file comment's card (a screenshot in it) sizes its file's header, and deleting it gives the height back", async () => {
    installLayout();
    previewHeaderHeight = 520;
    const comment: CodeAnnotation = { id: 'shot', type: 'comment', scope: 'file', filePath: codeFile.path, lineStart: 0, lineEnd: 0, side: 'new', text: '![screenshot](/tmp/shot.png)', createdAt: 1 };
    await render({ annotations: [comment] });
    await mountHeader(codeFile.path);
    const { setMetrics } = postRender(codeFile.path);
    expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(520);

    await act(async () => root!.render(view()));
    await mountHeader(codeFile.path);
    const shared = (lastCodeViewProps?.options as { itemMetrics: { diffHeaderHeight: number } }).itemMetrics.diffHeaderHeight;
    expect(setMetrics.mock.calls.at(-1)?.[0]?.diffHeaderHeight).toBe(shared);
  });
});

describe.if(hasDom)('a Git LFS image preview hides its pointer diff in all files, as the single-file view does (#1665)', () => {
  test('the pointer hunks stay hidden while the preview shows and come back when it falls back', async () => {
    installLayout();
    reportPreview = undefined;
    await render({ files: [lfsFile, codeFile], renderImagePreview: renderReportingPreview, lfsImagePreviewAvailable: true });
    // Hidden from the first paint: the pointer text never flashes under a loading card.
    expect(drawnHunks(lfsFile.path)).toBe(0);

    await mountHeader(lfsFile.path);
    expect(reportPreview).toBeDefined();

    // Nothing in the local cache: the preview gives up and the pointer diff returns.
    await act(async () => reportPreview!(false));
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);

    // The objects arrive (a later snapshot): the images show and the pointer goes again.
    await act(async () => reportPreview!(true));
    expect(drawnHunks(lfsFile.path)).toBe(0);
  });

  test('a card known to fall back draws its pointer diff straight away when it scrolls back in, until the file set changes', async () => {
    installLayout();
    let previews = 0;
    const countingPreview = (props: { onPreviewChange?: (shown: boolean) => void }) => {
      previews += 1;
      return renderReportingPreview(props);
    };
    const files = [lfsFile, codeFile];
    await render({ files, renderImagePreview: countingPreview, lfsImagePreviewAvailable: true });
    await mountHeader(lfsFile.path);
    await act(async () => reportPreview!(false));
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);

    // Scrolled away and back: the header slot mounts again. No preview (and so
    // no loading placeholder above the hunks), and the pointer diff stays.
    if (headerRoot) await act(async () => headerRoot?.unmount());
    headerHost?.remove();
    headerRoot = null;
    headerHost = null;
    previews = 0;
    await mountHeader(lfsFile.path);
    expect(previews).toBe(0);
    expect(headerHost!.querySelector('[data-test-preview]')).toBeNull();
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);

    // A new file set (a refreshed diff) asks the preview again, pointer hidden from the start.
    await rerender({ files: [{ ...lfsFile }, codeFile], renderImagePreview: countingPreview, lfsImagePreviewAvailable: true });
    expect(drawnHunks(lfsFile.path)).toBe(0);
    await mountHeader(lfsFile.path);
    expect(previews).toBeGreaterThan(0);
    expect(headerHost!.querySelector('[data-test-preview]')).not.toBeNull();
  });

  test('a card the sizes answer knows has nothing in the local cache draws its pointer diff from the first paint, with no preview', async () => {
    installLayout();
    let previews = 0;
    const countingPreview = (props: { onPreviewChange?: (shown: boolean) => void }) => {
      previews += 1;
      return renderReportingPreview(props);
    };
    await render({ files: [lfsFile, codeFile], renderImagePreview: countingPreview, lfsImagePreviewAvailable: true, lfsFallbackPaths: new Set([lfsFile.path]) });
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);
    await mountHeader(lfsFile.path);
    expect(previews).toBe(0);
    expect(headerHost!.querySelector('[data-test-preview]')).toBeNull();
  });

  test('a card that fell back is asked again when a newer sizes answer for the same diff says it can be shown (`git lfs pull`, then the refresh)', async () => {
    installLayout();
    let previews = 0;
    const countingPreview = (props: { onPreviewChange?: (shown: boolean) => void }) => {
      previews += 1;
      return renderReportingPreview(props);
    };
    // The same file set throughout: the patch, and so the snapshot, does not change when objects arrive.
    const files = [lfsFile, codeFile];
    await render({ files, renderImagePreview: countingPreview, lfsImagePreviewAvailable: true, lfsFallbackPaths: new Set() });
    await mountHeader(lfsFile.path);
    await act(async () => reportPreview!(false));
    await rerender({ files, renderImagePreview: countingPreview, lfsImagePreviewAvailable: true, lfsFallbackPaths: new Set([lfsFile.path]) });
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);

    // The refreshed sizes can show it: the pointer hides and the preview is drawn again.
    await rerender({ files, renderImagePreview: countingPreview, lfsImagePreviewAvailable: true, lfsFallbackPaths: new Set() });
    expect(drawnHunks(lfsFile.path)).toBe(0);
    previews = 0;
    await mountHeader(lfsFile.path);
    expect(previews).toBeGreaterThan(0);
    expect(headerHost!.querySelector('[data-test-preview]')).not.toBeNull();
  });

  test('a card measured as a preview that now shows its pointer diff (its pictures over the limit or not here) is its bare header again off screen', async () => {
    installLayout();
    const card = { setMetrics: mock((_metrics?: Record<string, unknown>) => {}) };
    const lastHeight = (instance: typeof card) => (instance.setMetrics.mock.calls.at(-1)?.[0] as { diffHeaderHeight?: number } | undefined)?.diffHeaderHeight;
    viewerItems.set(lfsFile.path, { instance: card });
    const files = [lfsFile, codeFile];
    const hint = (_id: string, path: string) => (path === lfsFile.path ? 437 : undefined);
    await render({ files, renderImagePreview: renderReportingPreview, lfsImagePreviewAvailable: true, headerHeightHint: hint });
    // Drawn with its loading boxes, measured, then scrolled away.
    previewHeaderHeight = 437;
    await mountHeader(lfsFile.path);
    postRender(lfsFile.path, card);
    expect(lastHeight(card)).toBe(437);
    if (headerRoot) await act(async () => headerRoot?.unmount());
    headerHost?.remove();
    headerRoot = null;
    headerHost = null;

    // The sizes answer: no side can be shown, so no hint, and the card draws its pointer diff when it comes back.
    await rerender({ files, renderImagePreview: renderReportingPreview, lfsImagePreviewAvailable: true, headerHeightHint: () => undefined, lfsFallbackPaths: new Set([lfsFile.path]) });
    expect(lastHeight(card)).toBe(FILE_HEADER_HEIGHT);
  });

  test('a search hit in the hidden pointer lines brings the card into view, not a line that is not drawn', async () => {
    installLayout();
    const match = { id: 'm1', filePath: lfsFile.path, side: 'addition' as const, lineNumber: 2, text: 'sha256', matchStart: 0, matchEnd: 6, snippet: 'oid sha256' };
    await render({ files: [lfsFile, codeFile], renderImagePreview: renderReportingPreview, lfsImagePreviewAvailable: true, activeSearchMatch: match });
    expect(scrollTargets.some((target) => target.type === 'line')).toBe(false);
    expect(scrollTargets).toContainEqual({ type: 'item', id: lfsFile.path, align: 'start' });

    // Fallen back, the pointer lines are drawn again and the hit scrolls to its line.
    await mountHeader(lfsFile.path);
    scrollTargets.length = 0;
    await act(async () => {
      reportPreview!(false);
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(scrollTargets).toContainEqual({ type: 'line', id: lfsFile.path, lineNumber: 2, side: 'additions', align: 'center' });
  });

  test('an old server without the LFS advert keeps the pointer diff and asks the preview nothing', async () => {
    installLayout();
    reportPreview = undefined;
    await render({ files: [lfsFile, codeFile], renderImagePreview: renderReportingPreview });
    expect(drawnHunks(lfsFile.path)).toBeGreaterThan(0);
    await mountHeader(lfsFile.path);
    expect(reportPreview).toBeUndefined();
  });
});
