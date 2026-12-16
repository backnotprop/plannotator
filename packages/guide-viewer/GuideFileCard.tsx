import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FileKind } from '@plannotator/core/file-kind';
import type { DiffFile } from './types';
import { guideHunksLabel, type GuideSlicedFile } from '@plannotator/core/guide-hunks';
import { FileKindIcon } from './FileKindIcon';
import { useGuideHost, type GuideFileScrollTarget } from './host';
import { renderInlineMarkdown } from './renderInlineMarkdown';
import { useGuideFileWindow } from './GuideViewportManager';
import { pagePlaceHeld } from './pagePlace';

/** The tallest a fixed-estimate box grows (guides.show, VS Code): a longer diff scrolls inside it. */
const MAX_DIFF_HEIGHT = 620;
/** A fitted box's border and padding around the viewer's own height. */
const FIT_BOX_CHROME = 2 + 16;
export const GUIDE_FILE_HEADER_HEIGHT = 32;
export const GUIDE_HUNK_SEPARATOR_HEIGHT = 20;
const TRAILING_ROW_HEIGHT = GUIDE_HUNK_SEPARATOR_HEIGHT;
/** A folded file's box: its header alone. */
const COLLAPSED_HEIGHT = 49;

/** The element the page scrolls in. */
export function pageOf(element: HTMLElement): HTMLElement {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return parent;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export const pageTopOf = (page: HTMLElement) => (page === document.scrollingElement ? 0 : page.getBoundingClientRect().top);

function estimateDiffHeight(patch: string): number {
  const lineCount = patch.split('\n').length;
  return Math.max(150, Math.min(lineCount * 21 + 52, MAX_DIFF_HEIGHT));
}

/**
 * The box a file's diff fills when the guide fits boxes to their content (GuideView `fitFileHeights`), before the
 * renderer measures it: the rows the diff draws (its hunks' lines, not git's header lines; in Split a run of removed
 * lines and the added lines after it share rows), a separator before each hunk that does not start the file, the
 * file's header and the list's padding (AllFilesCodeView's metrics: 20 px rows, one more for a "\ No newline", a
 * 32 px header, a 20 px separator above the first hunk and between hunks, with no gaps around them (the renderer's
 * files scroll with the page and draw no spacing there, so a host whose files sit flush, `flushFiles`, counts the
 * same), 8 px above and below the list, a 1 px border). With a reader of whole files the viewer also draws an arrow
 * row after the last hunk (`trailingRow`), whose 24 px its margins leave out. A patch with no hunk (a binary file, a
 * rename) keeps the old estimate.
 */
function estimateFitDiffHeight(patch: string, diffStyle: 'split' | 'unified' = 'unified', trailingRow = false): number {
  let rows = 0;
  let hunks = 0;
  let separatorHeight = 0;
  let inHunk = false;
  // The change block being read: its removed and added lines (Split draws max of the two rows).
  let removed = 0;
  let added = 0;
  const closeBlock = () => {
    rows += diffStyle === 'split' ? Math.max(removed, added) : removed + added;
    removed = 0;
    added = 0;
  };
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      closeBlock();
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (hunks > 0) separatorHeight += GUIDE_HUNK_SEPARATOR_HEIGHT;
      else if (at && (Number(at[1]) > 1 || Number(at[2]) > 1)) separatorHeight += GUIDE_HUNK_SEPARATOR_HEIGHT;
      hunks += 1;
      inHunk = true;
    } else if (line.startsWith('diff --git')) {
      closeBlock();
      inHunk = false;
    } else if (inHunk && line[0] === '-') {
      // A removal after additions starts a new block.
      if (added > 0) closeBlock();
      removed += 1;
    } else if (inHunk && line[0] === '+') {
      added += 1;
    } else if (inHunk && line[0] === ' ') {
      closeBlock();
      rows += 1;
    } else if (inHunk && line[0] === '\\') {
      // "\ No newline at end of file": the viewer draws it as a row of the side it follows.
      if (added > 0) added += 1;
      else if (removed > 0) removed += 1;
      else rows += 1;
    }
  }
  closeBlock();
  if (hunks === 0) return estimateDiffHeight(patch);
  return FIT_BOX_CHROME + GUIDE_FILE_HEADER_HEIGHT + rows * 20 + separatorHeight + (trailingRow ? TRAILING_ROW_HEIGHT : 0);
}

interface GuideFileCardProps {
  /** The file, or the part of it this chapter shows (`guideHunks`, #1908). */
  file: GuideSlicedFile;
  summary?: string;
  /** The file's kind: a generated file starts folded, a test shows the flask while unmounted. */
  kind?: FileKind;
  focused: boolean;
  revealTarget: GuideFileScrollTarget | null;
  onActivate: (filePath: string) => void;
  /**
   * Size the box to the diff's content (GuideView `fitFileHeights`: the Inbox, the review app), with no limit and no scroller of its
   * own: the page scrolls. An estimate from the hunks' rows holds the space, then the height the renderer reports.
   * Off: the fixed estimate, as before.
   */
  fitContent?: boolean;
}

/**
 * One original-style Guided Review file block. The description and fixed-size
 * shell always remain in document flow; the expensive one-file CodeView only
 * exists while the shared outer viewport manager admits this file.
 */
export const GuideFileCard: React.FC<GuideFileCardProps> = ({
  file,
  summary,
  kind,
  focused,
  revealTarget,
  onActivate,
  fitContent = false,
}) => {
  const { DiffRenderer, getDiffRendererProps, renderFileActions, diffStyle, opensWholeFiles, collapseAll, flushFiles } = useGuideHost();
  // A flush host's box (host `flushFiles`) has no border or padding: it holds the renderer's height and nothing more.
  const flush = fitContent && !!flushFiles;
  const boxChrome = flush ? 0 : FIT_BOX_CHROME;
  const actions = renderFileActions?.(file) ?? null;
  const scrollPositionRef = useRef(0);
  const [collapsed, setCollapsed] = useState(collapseAll && collapseAll.token > 0 ? collapseAll.collapsed : kind === 'generated');
  // The host's Collapse all: a new token folds or opens this card too. The renderer reads `mountCollapsed` once, so it
  // mounts again (`key` below), but only when this card's state changes: a file already that way keeps its opened
  // context gaps and an open comment.
  const [collapseToken, setCollapseToken] = useState(collapseAll?.token ?? 0);
  const [mountKey, setMountKey] = useState(0);
  // The reveal a later Collapse all overrides. The renderer opens a folded file for the reveal it mounts with, so a
  // renderer mounted again (below, or back in the outer window) gets no stale reveal; a new reveal still passes.
  const [overriddenReveal, setOverriddenReveal] = useState<GuideFileScrollTarget | null>(null);
  let turnedByAll: 'fold' | 'open' | null = null;
  if (collapseAll && collapseAll.token !== collapseToken) {
    setCollapseToken(collapseAll.token);
    setOverriddenReveal(revealTarget);
    if (collapseAll.collapsed !== collapsed) {
      setCollapsed(collapseAll.collapsed);
      setMountKey((key) => key + 1);
      turnedByAll = collapseAll.collapsed ? 'fold' : 'open';
    }
  }
  const fileList = useMemo(() => [file], [file]);
  // A file whose gap was opened stays mounted: the viewer holds the opened lines, and leaving the outer window would
  // close them, shrink the box under the reader and read the file again. A mounted viewer draws only rows near the viewport.
  const [opened, setOpened] = useState(false);
  // A file split across chapters by hunk (#1908) has one box per chapter: each its own place in the window.
  const hunks = file.guideHunks ? guideHunksLabel(file.guideHunks) : null;
  const windowId = file.guideHunks ? `${file.path}#${file.guideHunks.shown.join(',')}` : file.path;
  const { mounted, register, requestMount, jumpTo } = useGuideFileWindow(windowId, focused || opened);
  const diffHeight = useMemo(
    () =>
      fitContent
        ? estimateFitDiffHeight(file.patch, diffStyle, !!opensWholeFiles && (file.status === 'modified' || file.status === 'renamed')) - (FIT_BOX_CHROME - boxChrome)
        : estimateDiffHeight(file.patch),
    [fitContent, file.patch, file.status, diffStyle, opensWholeFiles, boxChrome],
  );
  // The content's height as the renderer last reported it (plus the box's border), kept while the CodeView is
  // unmounted so the box does not jump when it leaves the outer window.
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  const measuredRef = useRef<number | null>(null);
  // Folded by Collapse all, the renderer's reports are the folded box's alone: the open height stays as it was, so that
  // Expand all gives every box that height back in the same frame, the page is laid out as before, and the reader's
  // place can be put back exactly (CollapseAllKeepsPlace).
  const foldedByAllRef = useRef(false);
  if (turnedByAll) foldedByAllRef.current = turnedByAll === 'fold';
  // Back in the outer window, the CodeView's first report is its layout before its inline comments are drawn: a
  // box that held comments would shrink for a frame and grow back. A first report that shrinks the box waits two
  // frames for the viewer to draw; a growth in that time lands at once and ends the wait, else the latest report lands.
  const settledRef = useRef(true);
  const pendingRef = useRef<number | null>(null);
  const settleFrameRef = useRef<number | null>(null);
  // Folded, what the renderer last drew under the header (a generated file's strip, a lockfile's package changes), kept
  // for the box while the CodeView is unmounted as the open height is, so the page does not shift when it leaves and
  // comes back.
  const [foldedHeight, setFoldedHeight] = useState<number | null>(null);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const applyMeasured = useCallback((height: number) => {
    measuredRef.current = height;
    setMeasuredHeight(height);
  }, []);
  const stopWaiting = useCallback(() => {
    if (settleFrameRef.current !== null) cancelAnimationFrame(settleFrameRef.current);
    settleFrameRef.current = null;
    pendingRef.current = null;
    settledRef.current = true;
  }, []);
  useEffect(() => {
    if (!mounted || !fitContent || measuredRef.current === null) return;
    settledRef.current = false;
    return stopWaiting;
  }, [mounted, fitContent, stopWaiting]);
  const onContentHeightChange = useCallback((height: number) => {
    const next = height + boxChrome;
    if (collapsedRef.current) setFoldedHeight(next);
    if (collapsedRef.current && foldedByAllRef.current) return;
    if (!settledRef.current) {
      if (measuredRef.current !== null && next < measuredRef.current) {
        pendingRef.current = next;
        if (settleFrameRef.current === null) {
          settleFrameRef.current = requestAnimationFrame(() => {
            settleFrameRef.current = requestAnimationFrame(() => {
              const pending = pendingRef.current;
              stopWaiting();
              if (pending !== null) applyMeasured(pending);
            });
          });
        }
        return;
      }
      stopWaiting();
    }
    applyMeasured(next);
  }, [applyMeasured, stopWaiting, boxChrome]);
  const target = revealTarget?.filePath === file.path ? revealTarget : null;
  const rendererTarget =
    target && !(overriddenReveal?.filePath === target.filePath && overriddenReveal.token === target.token)
      ? { filePath: target.filePath, token: target.token, ...(target.lines ? { lines: target.lines } : {}) }
      : null;
  // Folded: the header alone (a flush box has no padding around it).
  const collapsedHeight = flush ? COLLAPSED_HEIGHT - 16 : COLLAPSED_HEIGHT + (fitContent ? FIT_BOX_CHROME - 16 : 0);
  const renderedHeight = collapsed
    ? fitContent && foldedHeight !== null
      ? Math.max(collapsedHeight, foldedHeight)
      : collapsedHeight
    : fitContent && measuredHeight !== null
      ? Math.max(flush ? collapsedHeight : COLLAPSED_HEIGHT, measuredHeight)
      : diffHeight;
  // Fitting, a mounted box follows its content by itself; the last height holds it until the viewer has drawn. No
  // `overflow: hidden` there: it would make the box the sticky header's scroller. A folded box too: under its header
  // the renderer may draw why it is folded and what still reads while folded (a generated file's strip, a lockfile's
  // package changes), which a box of the header's height alone would cut off.
  const followsContent = fitContent && mounted;

  // A navigation target can live far outside the current outer window or in a
  // chapter that was just reopened. Force its CodeView first, then take the
  // lightweight shell there; the tokenized inner target completes the jump.
  useEffect(() => {
    if (!target) return;
    setCollapsed(false);
    requestMount();
    onActivate(file.path);
    // A search match in a drawn file that scrolls with the page: its renderer moves the page to the matched line, and a
    // jump to the file's top here would take the reader off it (the renderer may have moved the page already).
    if (fitContent && target.match && mounted) return;
    // Fitting, at once: a page-long ride would mount boxes on the way, and holding the reader's place stops a smooth
    // scroll. Either way the manager then holds the file at its place while the boxes above it settle.
    const raf = requestAnimationFrame(() => jumpTo(fitContent ? { instant: true } : undefined));
    return () => cancelAnimationFrame(raf);
    // Token identifies the navigation event; callback identity must not replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.token]);

  // Keyboard/sidebar focus may reach a file through a path that does not emit a
  // fresh guide reveal token. Ensure the focused shell is eligible to mount.
  useEffect(() => {
    if (focused) requestMount();
  }, [focused, requestMount]);

  // The page holds the reader's place: a box wholly above the viewport that changes height moves the page by as much.
  // Browsers do not do this for us here (and Safari never does): `.ib-gbody` opts out so that nothing corrects twice.
  // At the end of the page a box that shrinks is the exception: the browser has already brought the page up with it
  // (it cannot stay past its end), so moving it again would leave the reader that far above the end.
  const boxRef = useRef<HTMLDivElement | null>(null);
  const boxHeightRef = useRef(0);
  useEffect(() => {
    const box = boxRef.current;
    if (!fitContent || !box || typeof ResizeObserver === 'undefined') return;
    boxHeightRef.current = box.offsetHeight;
    const observer = new ResizeObserver(() => {
      const before = boxHeightRef.current;
      const height = box.offsetHeight;
      boxHeightRef.current = height;
      if (height === before) return;
      const page = pageOf(box);
      // Whole file changes every box at once and its holder alone puts the page back (pagePlace.ts).
      if (pagePlaceHeld(page)) return;
      if (box.getBoundingClientRect().top + before > pageTopOf(page)) return;
      if (height < before && page.scrollHeight - page.clientHeight - page.scrollTop < 1) return;
      page.scrollTop += height - before;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [fitContent]);
  // Collapse all and Expand all change every box in one frame, and CollapseAllKeepsPlace puts the reader back after
  // them: the observer above takes those heights as they are, or it would move the page a second time.
  useLayoutEffect(() => {
    if (fitContent && boxRef.current) boxHeightRef.current = boxRef.current.offsetHeight;
  }, [fitContent, collapseToken]);

  // Folded from its sticky header, the box is gone from under the reader: bring the file to the top of the page, not
  // whatever now sits where they were reading. Before paint, and before the box's new height reaches the observer above.
  // Not for Collapse all: every box folds then, and CollapseAllKeepsPlace keeps the place.
  const wasCollapsed = useRef(collapsed);
  const foldedToken = useRef(collapseToken);
  useLayoutEffect(() => {
    const folded = collapsed && !wasCollapsed.current && foldedToken.current === collapseToken;
    wasCollapsed.current = collapsed;
    foldedToken.current = collapseToken;
    const box = boxRef.current;
    if (!folded || !fitContent || !box) return;
    const page = pageOf(box);
    const above = pageTopOf(page) - box.getBoundingClientRect().top;
    if (above > 0) page.scrollTop -= above;
  }, [collapsed, fitContent, collapseToken]);

  return (
    <div
      ref={register}
      data-guide-file-shell={file.path}
      // Folded or not, on the box whether or not the file is drawn yet (a generated file starts folded): what the Inbox's
      // review keys read to pass over a folded file.
      data-guide-file-folded={collapsed ? 'true' : 'false'}
      className="scroll-mt-4"
      onPointerEnter={() => {
        requestMount();
        onActivate(file.path);
      }}
      onFocusCapture={() => {
        requestMount();
        onActivate(file.path);
      }}
    >
      {actions ? (
        <div className="mb-1.5 flex items-start gap-2 px-1">
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
            {hunks && <HunksTag label={hunks} />}
            {summary ? renderInlineMarkdown(summary) : null}
          </p>
          <div className="flex flex-shrink-0 items-center gap-1">{actions}</div>
        </div>
      ) : (
        (summary || hunks) && (
          <p className="mb-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
            {hunks && <HunksTag label={hunks} />}
            {summary ? renderInlineMarkdown(summary) : null}
          </p>
        )
      )}

      <div
        ref={boxRef}
        style={followsContent ? { minHeight: renderedHeight } : { height: renderedHeight }}
        className={flush ? 'flow-root overflow-clip' : `${fitContent ? 'overflow-clip py-2' : 'overflow-hidden'} rounded-lg border border-border/40 bg-background`}
        data-guide-code-view-mounted={mounted ? 'true' : 'false'}
        onClickCapture={
          fitContent && !opened
            ? (event) => {
                if (event.nativeEvent.composedPath().some((node) => node instanceof Element && (node.hasAttribute('data-expand-button') || node.hasAttribute('data-unmodified-lines')))) setOpened(true);
              }
            : undefined
        }
      >
        {mounted ? (
          <DiffRenderer
            key={mountKey}
            {...getDiffRendererProps({ file, focused })}
            files={fileList}
            fileScrollTarget={rendererTarget}
            fileOrder="list"
            mountCollapsed={collapsed}
            // The page owns the position of a box that scrolls with it.
            initialScrollPosition={fitContent ? 0 : scrollPositionRef.current}
            onScrollPositionChange={(position) => {
              scrollPositionRef.current = position;
            }}
            {...(fitContent ? { onContentHeightChange, scrollsWithPage: true } : {})}
            onFileCollapsedChange={(filePath, nextCollapsed) => {
              if (filePath === file.path) setCollapsed(nextCollapsed);
            }}
            isActive={focused}
            allowScrollChaining
          />
        ) : (
          <div className="flex h-full flex-col" aria-hidden="true">
            <div data-file-header="" className="flex h-[33px] flex-shrink-0 items-center border-b border-border/40 px-3 font-mono text-[11px] text-muted-foreground/70">
              <span className="min-w-0 truncate">{file.path}</span>
              {kind === 'test' && <FileKindIcon kind="test" className="ml-1.5 flex-shrink-0" />}
              <span className="flex-1" />
              <span className="ml-2 flex-shrink-0">
                {file.additions > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>}
                {file.deletions > 0 && <span className="ml-1 text-red-600/80 dark:text-red-400/80">-{file.deletions}</span>}
              </span>
            </div>
            {!collapsed && <div data-guide-code-placeholder="" className="min-h-0 flex-1 bg-muted/[0.06]" />}
          </div>
        )}
      </div>
    </div>
  );
};

export { estimateDiffHeight, estimateFitDiffHeight };

/** "hunks 1, 3 of 4" ahead of a file's summary: this chapter shows only part of the file (#1908). */
function HunksTag({ label }: { label: string }) {
  return (
    <span
      data-guide-file-hunks=""
      title="This chapter shows only these hunks of the file; the others are in another chapter."
      className="mr-1.5 inline-block rounded border border-border/50 bg-muted/40 px-1 py-px align-[1px] font-mono text-[10px] text-muted-foreground"
    >
      {label}
    </span>
  );
}
