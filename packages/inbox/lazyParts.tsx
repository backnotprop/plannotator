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

import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { LazyBlockBoundary } from '@plannotator/ui/components/LazyBlockBoundary';
import { diffDrawReady, diffLanguages, diffReadyNow } from './threadDrawReady';
import { loadSemDiffAdvert, semDiffAdvertNow } from './semDiffAdvert';
import { reviewAnalysisRead, reviewAnalysisReadNow } from './reviewAnalysis';
import { ReviewImagesContext } from './reviewImages';
import type { CodeFileViewProps } from '@plannotator/ui/components/CodeFilePopout';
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
    const Ready = loaded;
    const Pending = Lazy;
    return Ready ? <Ready {...props} /> : <Pending {...props} />;
  }
  return { Part, preload, retry, isLoaded: () => loaded !== null };
}

/** Runs `run` once the failure is on screen (also Set icon…'s dialog, ProjectRow.tsx). */
export function Failed({ run }: { run: () => void }) {
  useEffect(run, [run]);
  return null;
}

/**
 * A part drawn in a pane (the review reader): one whose chunk cannot arrive says so in the
 * pane with ui's notice and Reload, and the window stays as it is. `loading`: what shows while it arrives.
 * `onFailed`: runs once the notice shows (the host's part `retry()`, so its next open asks again).
 */
export function PanePart({ children, loading = null, onFailed }: { children: ReactNode; loading?: ReactNode; onFailed?: () => void }) {
  return (
    <LazyBlockBoundary
      fallback={(notice) => (
        <div className="ib-gerror">
          {notice}
          {onFailed && <Failed run={onFailed} />}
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
    <PanePart onFailed={CodeFilePart.retry}>
      <CodeFilePart.Part {...props} />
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
 * A part drawn only after a press (a window, a dialog, a page's menu), as a component: in its own chunk, warmed once
 * the list is drawn. Pressed before it is in, nothing is drawn until it is, as before any dialog opens; then it draws
 * at once. One that cannot arrive says so with ui's notice (PanePart).
 */
export function pressPart<P extends object>(load: () => Promise<Loaded<P>>) {
  const part = lazyPart(load);
  warmLater(part.preload);
  function Later(props: P) {
    const ready = usePartReady(part, true);
    return ready ? (
      <PanePart onFailed={part.retry}>
        <part.Part {...props} />
      </PanePart>
    ) : null;
  }
  return Object.assign(Later, { part });
}

/** Resolves once the list has rows on screen (or after a while without them), so warming never competes with them. */
function listDrawn(): Promise<void> {
  return new Promise((resolve) => {
    // The window's own rows (inside #root), not a page's picture of them drawn before it ran.
    const drawn = () => document.querySelector('#root [data-thread-id]') !== null;
    if (typeof document === 'undefined' || drawn()) return resolve();
    const watch = new MutationObserver(() => {
      if (!drawn()) return;
      watch.disconnect();
      clearTimeout(late);
      resolve();
    });
    const late = setTimeout(() => {
      watch.disconnect();
      resolve();
    }, 10_000);
    watch.observe(document.body, { childList: true, subtree: true });
  });
}

/** Once the list is drawn, start the other pages, then warm the heavier readers and the later parts one per idle slot. Draws nothing. */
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
    void listDrawn().then(() => {
      if (!cancelled) void preloadPages().catch(() => {}).finally(() => next(0));
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [preloadPages]);
  return null;
}
