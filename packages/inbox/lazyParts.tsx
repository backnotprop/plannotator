/**
 * The window's parts loaded on first use (#2593): the guided/code review
 * reader, the search palette, the post dialog and Settings → Reviews.
 *
 * Each is a chunk the Inbox serves (build/pack-inbox.ts). Through a bare
 * React.lazy, the first open suspends while its chunk arrives, and React holds
 * a Suspense boundary's fallback at least 300 ms before it reveals the content
 * (its fallback throttle): a guided review then took ~345 ms to draw its diff
 * where the inline bundle drew it in ~50 ms. So the parts are fetched once the
 * window is idle (WarmWindowParts, ~0.5 MB of script in all; the diagram
 * runtimes, KaTeX and the grammars stay on first use), and a part already
 * loaded renders at once, never through Suspense.
 */

import { lazy, Suspense, useEffect, useMemo, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { LazyBlockBoundary } from '@plannotator/ui/components/LazyBlockBoundary';
import { useAskAgain } from './askAgain';
import { useStuckReload } from './stuckPart';
import { KeyHold } from './keyHold';
import { isTouchPhone } from './phone';
import { diffDrawReady, diffLanguages, diffReadyNow } from './threadDrawReady';
import { loadSemDiffAdvert, semDiffAdvertNow } from './semDiffAdvert';
import { reviewAnalysisRead, reviewAnalysisReadNow } from './reviewAnalysis';
import { ReviewImagesContext } from './reviewImages';
import type { CodeFileViewProps } from '@plannotator/ui/components/CodeFilePopout';
import type SheetAttachmentViewType from './components/SheetAttachment';
import type { GuideReaderImages } from './guide/types';

type Loaded<P> = { default: ComponentType<P> };

/**
 * A lazy component that renders synchronously once its module is in, and the
 * `preload` that brings it in. A failed load reaches the caller's
 * LazyBlockBoundary and is forgotten by `preload`. React.lazy keeps its
 * rejection for good, so a host that offers the part again after a failure
 * (the next ⌘K, the next Post) calls `retry()` first: the next mount then asks
 * for the chunk again. Without it the part stays failed until Reload.
 */
export function lazyPart<P extends object>(load: () => Promise<Loaded<P>>) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<Loaded<P>> | null = null;
  let failed = false;
  const preload = (): Promise<Loaded<P>> =>
    (pending ??= load().then(
      (mod) => {
        loaded = mod.default;
        return mod;
      },
      (cause: unknown) => {
        pending = null;
        failed = true;
        throw cause;
      },
    ));
  let Lazy = lazy(preload);
  const retry = () => {
    if (!failed) return;
    failed = false;
    Lazy = lazy(preload);
  };
  function Part(props: P) {
    // One component for the life of a mount: switching from the lazy one to the loaded one would mount it again and
    // lose its state (an open menu closing by itself).
    const [Use] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Use {...props} />;
  }
  return { Part, preload, retry, isLoaded: () => loaded !== null };
}

/** Runs `run` once the failure is on screen (also Set icon…'s dialog, ProjectRow.tsx). */
export function Failed({ run }: { run: () => void }) {
  useEffect(run, [run]);
  return null;
}

/**
 * While a part's failure shows: its chunk asked for again (askAgain.ts); once it arrives, `back()`. A module WebKit keeps
 * failed once the line is back reloads the window at a quiet moment (stuckPart.ts).
 */
function Recover({ load, back }: { load: () => Promise<unknown>; back: () => void }) {
  useAskAgain('part', useStuckReload(load), back);
  return null;
}

/**
 * A part drawn in a pane (the review reader): one whose chunk cannot arrive says so in the
 * pane with ui's notice and Reload, and the window stays as it is. `loading`: what shows while it arrives.
 * `onFailed`: runs once the notice shows (the host's part `retry()`, so its next open asks again). `load`: the part's
 * own load; with it, the notice does not stay once the line is back: the part is asked for again (Recover) and drawn
 * in its place as soon as it arrives.
 */
export function PanePart({ children, loading = null, onFailed, load }: { children: ReactNode; loading?: ReactNode; onFailed?: () => void; load?: () => Promise<unknown> }) {
  const [attempt, setAttempt] = useState(0);
  const back = useMemo(() => () => setAttempt((n) => n + 1), []);
  return (
    <LazyBlockBoundary
      key={attempt}
      fallback={(notice) => (
        <div className="ib-gerror">
          {notice}
          {onFailed && <Failed run={onFailed} />}
          {load && <Recover load={load} back={back} />}
        </div>
      )}
    >
      <Suspense fallback={loading}>{children}</Suspense>
    </LazyBlockBoundary>
  );
}

/**
 * The review reader in a pane (ReviewPane, PullReview): drawn once its chunk is in and its diff's
 * grammars are attached in the diff themes (threadDrawReady.ts), so no diff line paints plain first. Both
 * already in (the usual case once the window has been idle): it draws in the same commit. `images`: where the reader
 * reads its changed images (reviewImages.ts); absent, none.
 */
export function ReaderPart({ diff, images, children }: { diff: string; images?: GuideReaderImages | undefined; children: ReactNode }) {
  const langs = useMemo(() => diffLanguages(diff), [diff]);
  const [waited, setWaited] = useState<readonly string[] | null>(null);
  const show = waited === langs || (GuideReaderPart.isLoaded() && diffReadyNow(langs) && semDiffAdvertNow() !== undefined && reviewAnalysisReadNow());
  useEffect(() => {
    if (show) return;
    let live = true;
    // A reader that cannot load still draws: its boundary then says so.
    void Promise.all([diffDrawReady(langs), GuideReaderPart.preload().catch(() => undefined), loadSemDiffAdvert(), reviewAnalysisRead()]).then(() => {
      if (live) setWaited(langs);
    });
    return () => {
      live = false;
    };
  }, [langs, show]);
  // `images`: code review's image previews for the reader inside (reviewImages.ts). Always the provider, so it never remounts.
  return (
    <ReviewImagesContext.Provider value={images}>
      <PanePart>{show ? children : null}</PanePart>
    </ReviewImagesContext.Provider>
  );
}

// The single-file viewer shares Pierre's renderer with the review reader.
const CodeFilePart = lazyPart(() => import('@plannotator/ui/components/CodeFilePopout').then(({ CodeFileView }) => ({ default: CodeFileView })));

/** Resolves once the code view can draw: a pane waits for it with the file, so it never opens blank. A script that cannot load resolves too, and the view then says so. */
export const codeFileReady = (): Promise<void> => CodeFilePart.preload().then(
  () => {},
  () => {},
);

export function CodeFileView(props: CodeFileViewProps) {
  return (
    <PanePart onFailed={CodeFilePart.retry} load={CodeFilePart.preload}>
      <CodeFilePart.Part {...props} />
    </PanePart>
  );
}

// An attached spreadsheet's sheets (components/SheetAttachment.tsx): the viewer and its grid load with the first
// spreadsheet opened; the workbook reader is a worker of its own (configureUI.ts).
type SheetAttachmentViewProps = ComponentProps<typeof SheetAttachmentViewType>;
const SheetViewPart = lazyPart<SheetAttachmentViewProps>(() => import('./components/SheetAttachment'));

/** Starts loading the sheets' chunk (the pane calls it as it fetches a spreadsheet's bytes); a failure is the view's. */
export const sheetViewReady = (): void => {
  SheetViewPart.preload().catch(() => {});
};

export function SheetAttachmentView(props: SheetAttachmentViewProps) {
  return (
    <PanePart onFailed={SheetViewPart.retry}>
      <SheetViewPart.Part {...props} />
    </PanePart>
  );
}

export const GuideReaderPart = lazyPart(() => import('#guide-reader'));
/** The PR page's rail (the review app's trees and file view), from the reader's own chunk. */
export const PullAllFilesPart = lazyPart(() => import('#guide-reader').then((mod) => ({ default: mod.PullAllFiles })));
export const PullRepoFilePart = lazyPart(() => import('#guide-reader').then((mod) => ({ default: mod.PullRepoFile })));
export const PullChangesTreePart = lazyPart(() => import('#guide-reader').then((mod) => ({ default: mod.PullChangesTree })));
/** The review app's keys on a review (guide/ReviewKeys.tsx), from the reader's own chunk; a reader without them takes none. */
export const ReviewKeysPart = lazyPart(() => import('#guide-reader').then((mod) => ({ default: mod.ReviewKeys ?? NoKeys })));
function NoKeys() {
  return null;
}
/**
 * Beside a review's reader: the review's keys win while it is on screen. Drawn once its chunk is in (the reader's, so
 * at once beside a drawn reader), never through Suspense, so it never holds the reader or its failure notice.
 */
export function ReviewKeysHere(props: { diff: string; viewed: boolean; onOpenChapter?: (index: number) => void }) {
  const [ready, setReady] = useState(ReviewKeysPart.isLoaded);
  useEffect(() => {
    if (ready) return;
    let live = true;
    // A chunk that cannot arrive: no keys, and the reader's own boundary says so.
    ReviewKeysPart.preload().then(() => live && setReady(true), () => {});
    return () => {
      live = false;
    };
  }, [ready]);
  return ready ? <ReviewKeysPart.Part {...props} /> : null;
}
/**
 * A thread's canvas (Excalidraw, packages/inbox/canvas): several MB, so never warmed with PARTS; it arrives when a
 * person opens a canvas, or when the Inbox asks this window to draw one for an agent (`canvasWork`).
 */
export const canvasWork = () => {
  // Excalidraw fetches its drawing fonts from here: the Inbox's own pack (build/excalidraw-local.ts), never a CDN.
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/assets/excalidraw/';
  return import('#canvas-board');
};
export const CanvasBoardPart = lazyPart(canvasWork);
/** The thread header's canvas button and the canvas's layer (canvas/CanvasParts.tsx): a page loads them only while its Inbox has the canvas. */
const canvasParts = () => import('./canvas/CanvasParts');
export const SketchButtonPart = lazyPart(() => canvasParts().then((mod) => ({ default: mod.SketchButton })));
export const CanvasLayerPart = lazyPart(() => canvasParts().then((mod) => ({ default: mod.CanvasLayer })));
export const SearchPalettePart = lazyPart(() => import('#search-palette'));
export const PlatformPostPart = lazyPart(() => import('#platform-post'));
/** Settings → Reviews (reviewSettings/ReviewsSettings.tsx): asked for when Settings opens, so it is in by the time the section is. */
export const ReviewsSettingsPart = lazyPart(() => import('#reviews-settings'));

const PARTS: { preload: () => Promise<unknown> }[] = [GuideReaderPart, SearchPalettePart, PlatformPostPart];

/**
 * A part the window draws only after a press (a pane, a dialog, a page): warmed after the readers, one per idle slot,
 * so it is in before the person reaches for it. Called where the part is declared.
 */
export function warmLater(preload: () => Promise<unknown>): void {
  PARTS.push({ preload });
}

/**
 * True once `part` is in. While `wanted` (it was pressed), it is asked for at once, ahead of the parts still warming.
 * One that cannot arrive turns true too: its Part then throws and the caller's boundary says so.
 */
export function usePartReady(part: { isLoaded: () => boolean; preload: () => Promise<unknown> }, wanted: boolean): boolean {
  const [ready, setReady] = useState(part.isLoaded);
  useEffect(() => {
    if (ready || !wanted) return;
    let live = true;
    const done = () => live && setReady(true);
    part.preload().then(done, done);
    return () => {
      live = false;
    };
  }, [part, ready, wanted]);
  return ready || part.isLoaded();
}

/**
 * `children` once `part` is in; until then nothing, or with `hold` the person's keys (KeyHold), which the part takes
 * with `takeHeldKeys`. A word still being composed is finished first: its field going away would cut it. A part that
 * cannot arrive throws here, for the caller's boundary.
 */
export function PartWhenIn({ part, hold, children }: { part: { isLoaded: () => boolean; preload: () => Promise<unknown> }; hold?: { label: string; onEscape: () => void } | null | undefined; children: ReactNode }) {
  const [came, setCame] = useState<{ failed?: unknown } | null>(() => (part.isLoaded() ? {} : null));
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (came) return;
    let live = true;
    part.preload().then(
      () => live && setCame({}),
      (failed: unknown) => live && setCame({ failed }),
    );
    return () => {
      live = false;
    };
  }, [part, came]);
  if (came && 'failed' in came) throw came.failed;
  if (came && !composing) return children;
  return hold && !isTouchPhone() ? <KeyHold {...hold} onComposing={setComposing} /> : null;
}

/**
 * A part drawn only after a press (a window, a dialog, a page's menu), as a component: in its own chunk, warmed once
 * the window has settled. Pressed before it is in, nothing is drawn until it is, as before any dialog opens; then it draws
 * at once. One that cannot arrive says so with ui's notice (PanePart). `hold`: a part that opens on a field.
 */
export function pressPart<P extends object>(load: () => Promise<Loaded<P>>, hold?: { label: string; onEscape: (props: P) => void }) {
  const part = lazyPart(load);
  warmLater(part.preload);
  function Later(props: P) {
    return (
      <PanePart onFailed={part.retry} load={part.preload}>
        <PartWhenIn part={part} hold={hold && { label: hold.label, onEscape: () => hold.onEscape(props) }}>
          <part.Part {...props} />
        </PartWhenIn>
      </PanePart>
    );
  }
  return Object.assign(Later, { part });
}

const QUIET_MS = 500;
const SETTLE_LIMIT_MS = 10_000;

/** The window's own list rows are drawn (inside #root), not a page's picture of them drawn before it ran. */
const listOnScreen = () => document.querySelector('#root [data-thread-id]') !== null;

/** A thread opened by the address is drawn: its first message is on screen. */
const openThreadOnScreen = () => !/[#&]thread=/.test(location.hash) || document.querySelector('#root [data-message-id]') !== null;

/** Resolves once nothing has finished loading for QUIET_MS, so warming starts on a quiet line. */
function lineQuiet(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof PerformanceObserver === 'undefined') return resolve();
    let timer = setTimeout(done, QUIET_MS);
    const watch = new PerformanceObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(done, QUIET_MS);
    });
    function done() {
      watch.disconnect();
      resolve();
    }
    try {
      watch.observe({ type: 'resource' });
    } catch {
      done();
    }
  });
}

let settled: Promise<void> | null = null;

export function resetWindowSettledForTests(): void {
  settled = null;
}

/**
 * Resolves once the window has drawn what the person came for (the list, and the thread the address opens) and the
 * line has gone quiet, or after a while without that. Warming waits for it, so it never competes with the first
 * screen on a slow line; a press loads its part at once regardless.
 */
export function windowSettled(): Promise<void> {
  settled ??= new Promise<void>((resolve) => {
    if (typeof document === 'undefined') return resolve();
    const drawn = () => listOnScreen() && openThreadOnScreen();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      watch.disconnect();
      clearTimeout(late);
      void lineQuiet().then(resolve);
    };
    const watch = new MutationObserver(() => {
      if (drawn()) finish();
    });
    const late = setTimeout(finish, SETTLE_LIMIT_MS);
    if (drawn()) return finish();
    watch.observe(document.body, { childList: true, subtree: true });
  });
  return settled;
}

/** Once the window has settled, start the other pages, then warm the heavier readers and the later parts one per idle slot. Draws nothing. */
export function WarmWindowParts({ preloadPages }: { preloadPages: () => Promise<unknown> }) {
  useEffect(() => {
    let cancelled = false;
    let cancel = () => {};
    const next = (i: number) => {
      if (cancelled || i >= PARTS.length) return;
      const run = () => {
        // Fetch both entry points in the same idle slot so the first code
        // attachment can render synchronously, including on a linked machine.
        if (PARTS[i] === GuideReaderPart) void CodeFilePart.preload().catch(() => {});
        // A part that cannot load now is tried again when it is opened.
        void PARTS[i]!.preload().catch(() => {}).finally(() => next(i + 1));
      };
      if (typeof requestIdleCallback === 'function') {
        const id = requestIdleCallback(run, { timeout: 3000 });
        cancel = () => cancelIdleCallback(id);
      } else {
        const id = setTimeout(run, 1000);
        cancel = () => clearTimeout(id);
      }
    };
    void windowSettled().then(() => {
      if (!cancelled) void preloadPages().catch(() => {}).finally(() => next(0));
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [preloadPages]);
  return null;
}
