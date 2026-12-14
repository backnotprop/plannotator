import { createPortal } from 'react-dom';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeGuideData, GuideSection } from '@plannotator/core/guide';
import type { DiffFile } from './types';
import { countPatchHunks, sliceDiffFile } from '@plannotator/core/guide-hunks';
import { isLineRangeInPatch } from '@plannotator/core/diff-files';
import { useGuideHost, type GuideChapterRevealTarget, type GuideFileScrollTarget, type GuideRevealLines } from './host';
import { parseGuideLink } from '@plannotator/core/guide-links';
import { renderInlineMarkdown, type GuideLinkRenderer } from './renderInlineMarkdown';
import { GuideSectionCard } from './GuideSectionCard';
import { GuideOverview } from './GuideOverview';
import { GUIDE_EAGER_MOUNT_MAX_FILES, GuideViewportProvider } from './GuideViewportManager';
import { GuideGlobalCommentButton, GuideGlobalCommentList } from './GuideGlobalComments';
import { GuideHeading } from './GuideHeading';
import { CollapseAllKeepsPlace } from './CollapseAllKeepsPlace';

interface GuideViewProps {
  guide: CodeGuideData;
  reviewed: boolean[];
  onToggleReviewed: (index: number) => void;
  /** False: the chapters take no "Reviewed" tick (the Inbox's walkthrough: nothing to review). Default true. */
  showReviewed?: boolean;
  /** e.g. "Claude" / "Codex" — omitted when the generating job/engine is unknown. */
  engineLabel?: string;
  focusedFile: string | null;
  onFocusFile: (filePath: string) => void;
  /** Launch a fresh guide when a persisted guide no longer matches this branch. */
  onRegenerate?: () => void;
  /** Extra provenance line under the counts (portable exports: repo, PR link, changeset). */
  sourceLine?: React.ReactNode;
  /** Host-provided controls rendered top-right of the header (in-app: the export button). */
  headerActions?: React.ReactNode;
  /**
   * Drawn under the host's own title (the Inbox's PR review names the PR in its header): no heading block (title,
   * counts, source line) and the host's 16px page margins, so the width goes to the code.
   */
  bare?: boolean;
  /** Bare: draw the actions (Global comment, `headerActions`) in this element of the host's, not on a row of their own. */
  actionsHost?: HTMLElement | null;
  /**
   * Drawn under a host's top bar that names the review and lists its chapters (the Inbox's review): the heading reads
   * like a thread's (GuideHeading), with the review's actions on its title's line. Default off: the heading as before.
   */
  threadHeading?: boolean;
  /**
   * Each file's box as tall as its diff (an estimate from the hunks' rows, then the height the renderer reports), with
   * no scroller of its own: the page scrolls. Opt-in for a host whose renderer reports it (AllFilesCodeView: the Inbox
   * and the review app pass it). Default: on in `bare`, off otherwise (the fixed estimate, at most 620 px with a
   * scroller inside, that guides.show and VS Code use).
   */
  fitFileHeights?: boolean;
  /** Given the guide's root element, for a host's own listeners on it (the Inbox's link hover cards). */
  rootRef?: React.RefObject<HTMLDivElement | null>;
  /** Filled with "go to the next (1) / previous (-1) chapter" while drawn, for a host's keys (the review app's J / K). */
  chapterStepRef?: React.MutableRefObject<((step: 1 | -1) => void) | null>;
}

export interface ResolvedGuideSections {
  sectionFiles: DiffFile[][];
  unplacedFiles: DiffFile[];
}

/** Resolve guide refs against the current patch while preserving generated
 * order. First placement wins globally, hunk by hunk: a ref that names `hunks`
 * (#1908) shows only those of its file (a `GuideSlicedFile`), so one file can
 * sit in several chapters; "Everything else" shows the hunks no chapter named.
 * Stale refs remain in chapter chips but are omitted from CodeView items. */
export function resolveGuideSectionFiles(guide: CodeGuideData, files: DiffFile[]): ResolvedGuideSections {
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  // Per path: "all", or the hunk numbers chapters have shown so far.
  const shown = new Map<string, 'all' | Set<number>>();
  const take = (path: string, hunks: readonly number[] | undefined): DiffFile | null => {
    const file = filesByPath.get(path);
    const before = shown.get(path);
    if (!file || before === 'all') return null;
    const total = countPatchHunks(file.patch);
    const wanted = hunks && hunks.length > 0 ? hunks.filter((n) => n >= 1 && n <= total) : Array.from({ length: total }, (_, i) => i + 1);
    const fresh = wanted.filter((n) => !before?.has(n));
    if (before === undefined && (total === 0 || fresh.length === total)) {
      shown.set(path, 'all');
      return file;
    }
    if (fresh.length === 0) return null;
    const next = new Set(before);
    for (const n of fresh) next.add(n);
    shown.set(path, next.size >= total ? 'all' : next);
    return sliceDiffFile(file, fresh);
  };
  const sectionFiles = guide.sections.map((section) => {
    const resolved: DiffFile[] = [];
    // One card per file in a chapter: two refs to the same file show their hunks together.
    const byPath = new Map<string, number[] | undefined>();
    for (const ref of section.diffs) {
      if (!byPath.has(ref.file)) byPath.set(ref.file, ref.hunks?.length ? [...ref.hunks] : undefined);
      else {
        const prev = byPath.get(ref.file);
        byPath.set(ref.file, prev && ref.hunks?.length ? [...prev, ...ref.hunks] : undefined);
      }
    }
    for (const [path, hunks] of byPath) {
      const file = take(path, hunks);
      if (file) resolved.push(file);
    }
    return resolved;
  });

  const unplacedFiles: DiffFile[] = [];
  for (const filePath of guide.unplacedFiles ?? []) {
    const file = take(filePath, undefined);
    if (file) unplacedFiles.push(file);
  }

  return { sectionFiles, unplacedFiles };
}

/**
 * Which card a reveal of `path` opens (#1908): with a file split across
 * chapters, the one whose hunks hold the lines asked for, else the chapter the
 * jump named (`preferred`), else the first that shows the file. Indexes count
 * "Everything else" as the one after the last chapter; -1 when none shows it.
 */
export function guideRevealOwner(
  resolved: ResolvedGuideSections,
  path: string,
  lines?: GuideRevealLines,
  preferred?: number,
): number {
  const cards = [...resolved.sectionFiles, resolved.unplacedFiles];
  const holders: number[] = [];
  cards.forEach((files, index) => {
    if (files.some((file) => file.path === path)) holders.push(index);
  });
  if (holders.length <= 1) return holders[0] ?? -1;
  if (lines) {
    const holding = holders.find((index) => {
      const file = cards[index]!.find((f) => f.path === path)!;
      return isLineRangeInPatch(file.patch, lines.start, lines.start, 'new') || isLineRangeInPatch(file.patch, lines.start, lines.start, 'old');
    });
    if (holding !== undefined) return holding;
  }
  if (preferred !== undefined && holders.includes(preferred)) return preferred;
  return holders[0]!;
}

/**
 * Generated guide with the original vertical chapter/file-card layout. Every
 * lightweight file shell stays in document flow while GuideViewportProvider
 * bounds the mounted one-file Pierre CodeViews across all chapters.
 */
export const GuideView: React.FC<GuideViewProps> = ({
  guide,
  reviewed,
  onToggleReviewed,
  showReviewed = true,
  engineLabel,
  focusedFile,
  onFocusFile,
  onRegenerate,
  sourceLine,
  headerActions,
  actionsHost,
  bare = false,
  threadHeading = false,
  fitFileHeights,
  rootRef,
  chapterStepRef,
}) => {
  const fit = fitFileHeights ?? bare;
  const host = useGuideHost();
  const overviewFigure = host.renderOverviewFigure?.() ?? null;
  const headActions = threadHeading ? (host.renderHeadActions?.() ?? null) : null;
  const addGlobalComment = host.globalComments?.onAdd;
  const resolved = useMemo(() => resolveGuideSectionFiles(guide, host.files), [guide, host.files]);
  // Only the guide's own files register shells; in-app the review may hold many more.
  const guideFileCount = resolved.sectionFiles.reduce((n, files) => n + files.length, 0) + resolved.unplacedFiles.length;
  const hasUnplaced = (guide.unplacedFiles?.length ?? 0) > 0;
  // The header counts sections, so the cards do too: "Everything else" is unnumbered.
  const cardTotal = guide.sections.length;
  const reviewedCount = reviewed.filter(Boolean).length;
  const effectiveFocusedFile = focusedFile
    ?? resolved.sectionFiles.find((files) => files.length > 0)?.[0]?.path
    ?? resolved.unplacedFiles[0]?.path
    ?? null;

  const localRevealTokenRef = useRef(0);
  const [localRevealTarget, setLocalRevealTarget] = useState<GuideFileScrollTarget | null>(null);
  const externalRevealTarget: GuideFileScrollTarget | null = host.revealFile
    ? { filePath: host.revealFile.path, token: host.revealFile.token, ...(host.revealFile.lines ? { lines: host.revealFile.lines } : {}) }
    : null;
  const shownRevealTarget = externalRevealTarget ?? localRevealTarget;
  // A search match's reveal (below) is marked `match` when it comes back, so that a file whose renderer is drawn
  // already leaves the reader's place to that renderer's jump to the matched line (GuideFileCard).
  const shownRevealKey = shownRevealTarget ? `${shownRevealTarget.token}:${shownRevealTarget.filePath}` : null;
  const shownRevealKeyRef = useRef(shownRevealKey);
  shownRevealKeyRef.current = shownRevealKey;
  const searchRevealRef = useRef<{ path: string; after: string | null } | null>(null);
  const matchRevealKeyRef = useRef<string | null>(null);
  const searchReveal = searchRevealRef.current;
  if (searchReveal && shownRevealKey !== searchReveal.after) {
    searchRevealRef.current = null;
    matchRevealKeyRef.current = shownRevealTarget?.filePath === searchReveal.path ? shownRevealKey : null;
  }
  const revealTarget =
    shownRevealTarget && shownRevealKey === matchRevealKeyRef.current ? { ...shownRevealTarget, match: true } : shownRevealTarget;
  // The one card a reveal opens: a file split across chapters by hunk (#1908) is shown by several.
  const preferredRevealRef = useRef<{ path: string; index: number } | null>(null);
  const preferredReveal = preferredRevealRef.current;
  const revealOwner = revealTarget
    ? guideRevealOwner(
        resolved,
        revealTarget.filePath,
        revealTarget.lines,
        preferredReveal?.path === revealTarget.filePath ? preferredReveal.index : undefined,
      )
    : -1;
  const revealFor = (index: number) => (revealOwner === -1 || revealOwner === index ? revealTarget : null);

  useEffect(() => {
    if (!revealTarget) return;
    onFocusFile(revealTarget.filePath);
    // Token identifies a navigation event; callback identity must not replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTarget?.filePath, revealTarget?.token]);

  const handleRequestReveal = useCallback(
    (filePath: string, lines?: GuideRevealLines) => {
      onFocusFile(filePath);
      if (host.onRevealFile) {
        host.onRevealFile(filePath, lines);
      } else {
        localRevealTokenRef.current += 1;
        setLocalRevealTarget({ filePath, token: localRevealTokenRef.current, ...(lines ? { lines } : {}) });
      }
    },
    [onFocusFile, host.onRevealFile],
  );

  // A chip of a chapter reveals its file in that chapter, also when the file is split across chapters (#1908).
  const revealFromCard = useCallback(
    (index: number, filePath: string, lines?: GuideRevealLines) => {
      preferredRevealRef.current = { path: filePath, index };
      handleRequestReveal(filePath, lines);
    },
    [handleRequestReveal],
  );

  // Search results are global to the review, but an offscreen guide file has no
  // CodeView to receive the active match. Route each match change through the
  // same reveal channel as outline/sidebar jumps so its chapter opens, its shell
  // mounts, and the target viewer becomes active before line navigation runs.
  const activeSearchMatch = host.activeSearchMatch;
  useEffect(() => {
    if (!activeSearchMatch) return;
    searchRevealRef.current = { path: activeSearchMatch.filePath, after: shownRevealKeyRef.current };
    handleRequestReveal(activeSearchMatch.filePath);
  }, [activeSearchMatch?.id, activeSearchMatch?.filePath, handleRequestReveal]);

  // Guide links (overview and chapter prose): `chapter:N` jumps to that
  // chapter; `code:path` jumps to that file's diff when the guide shows it.
  // Everything else (symbols, files outside the guide) stays plain text: the
  // chain has no language server and no file to open outside the change.
  const guideFilePaths = useMemo(
    () => new Set([...resolved.sectionFiles.flat(), ...resolved.unplacedFiles].map((file) => file.path)),
    [resolved],
  );
  const viewRef = useRef<HTMLDivElement>(null);
  // Every jump to a chapter (a `chapter:` link, a step, the host's chapters menu) unfolds it, files or none; a
  // chapter folded by hand or by its Reviewed tick stays folded until the reader jumps to it.
  const chapterJumpTokenRef = useRef(0);
  const [chapterJump, setChapterJump] = useState<GuideChapterRevealTarget | null>(null);
  const openChapter = useCallback((index: number) => {
    chapterJumpTokenRef.current += 1;
    setChapterJump({ index, token: chapterJumpTokenRef.current });
  }, []);
  useEffect(() => {
    if (host.revealChapter) openChapter(host.revealChapter.index);
    // Token identifies the jump; a re-render must not replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host.revealChapter?.token]);
  const jumpToChapter = useCallback(
    (index: number) => {
      openChapter(index);
      const first = (index < guide.sections.length ? resolved.sectionFiles[index] : resolved.unplacedFiles)?.[0];
      if (first) {
        // A file split across chapters (#1908) is revealed in this chapter, not the first that shows it.
        preferredRevealRef.current = { path: first.path, index };
        handleRequestReveal(first.path);
        return;
      }
      viewRef.current?.querySelector(`[data-guide-section="${index}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    [openChapter, guide.sections.length, resolved, handleRequestReveal],
  );
  const renderLink = useCallback<GuideLinkRenderer>(
    (href, label, key) => {
      const parsed = parseGuideLink(href);
      if (!parsed?.ok) return host.renderLink?.(href, label, key) ?? null;
      const link = parsed.link;
      let onClick: (() => void) | null = null;
      if (link.kind === 'chapter' && link.chapter <= guide.sections.length) onClick = () => jumpToChapter(link.chapter - 1);
      if (link.kind === 'code' && guideFilePaths.has(link.path)) {
        const lines = link.startLine === undefined ? undefined : { start: link.startLine, end: link.endLine ?? link.startLine };
        onClick = () => handleRequestReveal(link.path, lines);
      }
      if (!onClick) return host.renderLink?.(href, label, key) ?? null;
      return (
        <button
          key={key}
          type="button"
          onClick={onClick}
          data-guide-link={href}
          title={link.kind === 'chapter' ? `Go to chapter ${link.chapter}` : `Go to ${link.kind === 'code' ? link.path : ''}`}
          className="text-primary underline-offset-2 hover:underline"
        >
          {label}
        </button>
      );
    },
    [guide.sections.length, guideFilePaths, jumpToChapter, handleRequestReveal, host.renderLink],
  );

  const unplacedSection = useMemo<GuideSection | null>(
    () =>
      hasUnplaced
        ? {
            title: 'Everything else',
            overview: "Changed files the guide didn't place into a section — shown so nothing is silently left out.",
            diffs: (guide.unplacedFiles ?? []).map((file) => ({ file })),
          }
        : null,
    [guide.unplacedFiles, hasUnplaced],
  );

  // A step starts from the chapter last stepped to while the focused file is still the one that step left, else from
  // the focused file's chapter (the reader clicked or jumped since). "Everything else" is the last stop; the first and
  // last chapters are the ends, never wrapping.
  const chapterCount = guide.sections.length + (unplacedSection ? 1 : 0);
  const lastStepRef = useRef<{ index: number; file: string | null } | null>(null);
  const stepChapter = useCallback(
    (step: 1 | -1) => {
      if (chapterCount === 0) return;
      const cards = [...resolved.sectionFiles, resolved.unplacedFiles];
      const last = lastStepRef.current;
      const focusedIndex = effectiveFocusedFile === null
        ? -1
        : cards.findIndex((files) => files.some((file) => file.path === effectiveFocusedFile));
      const current = last && last.file === effectiveFocusedFile ? last.index : focusedIndex;
      const next = Math.min(Math.max(current + step, 0), chapterCount - 1);
      const first = (next < guide.sections.length ? resolved.sectionFiles[next] : resolved.unplacedFiles)?.[0];
      lastStepRef.current = { index: next, file: first?.path ?? effectiveFocusedFile };
      jumpToChapter(next);
    },
    [chapterCount, effectiveFocusedFile, resolved, guide.sections.length, jumpToChapter],
  );
  useEffect(() => {
    if (!chapterStepRef) return;
    chapterStepRef.current = stepChapter;
    return () => {
      chapterStepRef.current = null;
    };
  }, [chapterStepRef, stepChapter]);

  // The thread's heading holds the actions itself, on its title's line.
  const actions = !threadHeading && (headerActions || addGlobalComment) ? (
    <>
      {addGlobalComment && <GuideGlobalCommentButton onAdd={addGlobalComment} />}
      {headerActions}
    </>
  ) : null;
  // The first card drawn: the first section, or "Everything else" when the guide has none.
  const firstCardIndex = guide.sections.length > 0 ? 0 : unplacedSection ? guide.sections.length : -1;
  const firstCardTab = bare && firstCardIndex >= 0 ? host.renderSectionTab?.(firstCardIndex, { folded: false, diffs: 1, title: '' }) : null;
  const actionsOnTab = !!actions && !actionsHost && firstCardTab !== null && firstCardTab !== undefined && firstCardTab !== false;

  return (
    <GuideViewportProvider className={threadHeading ? 'gv-guide' : bare ? 'w-full px-4 pt-3.5 pb-6' : 'w-full px-3 py-5 sm:px-6 sm:py-6 lg:px-10 lg:py-8'} eager={guideFileCount <= GUIDE_EAGER_MOUNT_MAX_FILES} rootRef={rootRef}>
      {/* Header actions sit in a row above the title on narrow screens and float beside it from md up (desktop unchanged). */}
      {/* The host's global comments add their button to the same row, ahead of the host's own controls. Bare (no title
          to float beside), the row stays above the content at every width. */}
      {/* Bare, with a tab on the first card (the Inbox's Split | Unified), the actions sit on the tab's row instead. */}
      {actions && !actionsOnTab && actionsHost && createPortal(actions, actionsHost)}
      {actions && !actionsOnTab && !actionsHost && (
        <div className={bare ? 'mb-3 flex items-center justify-end gap-2' : 'mb-3 flex items-center justify-end gap-2 md:float-right md:mb-0 md:ml-6'}>
          {actions}
        </div>
      )}
      {threadHeading && (
        <GuideHeading
          title={guide.intent}
          facts={[
            ...(engineLabel ? `Written by ${engineLabel}`.split(' · ') : []),
            ...(guide.moved ? ['Generated on a different version of this branch'] : []),
            ...(typeof sourceLine === 'string' ? sourceLine.split(' · ').filter(Boolean) : sourceLine ? [sourceLine] : []),
          ]}
          actions={
            (headActions || headerActions || addGlobalComment) && (
              <>
                {headActions}
                {headerActions}
                {addGlobalComment && <GuideGlobalCommentButton onAdd={addGlobalComment} />}
              </>
            )
          }
        />
      )}
      {!bare && !threadHeading && <div className="max-w-[72ch]">
        <h1 className="text-[22px] font-semibold tracking-tight text-foreground [text-wrap:balance]">{guide.title}</h1>
        {guide.intent && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{renderInlineMarkdown(guide.intent)}</p>
        )}
        <p className="mt-2 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground/60">
          <span>
            {guide.sections.length} section{guide.sections.length !== 1 ? 's' : ''}
            {showReviewed && reviewedCount > 0 && ` · ${reviewedCount}/${guide.sections.length} reviewed`}
            {engineLabel && ` · generated by ${engineLabel}`}
          </span>
          {guide.saved && (
            <span
              className="rounded border border-border/50 bg-muted/40 px-1.5 py-px text-[10px] text-muted-foreground"
              title="This guide is persisted and will be available the next time this review opens"
            >
              Saved
            </span>
          )}
        </p>
        {sourceLine && (
          <p className="mt-1.5 font-mono text-[11px] text-muted-foreground/60">{sourceLine}</p>
        )}
        {guide.moved && (
          <p className="mt-1.5 font-mono text-[11px] text-muted-foreground/50">
            Generated on a different version of this branch
            {onRegenerate && (
              <>
                {' · '}
                <button
                  type="button"
                  onClick={onRegenerate}
                  className="underline-offset-2 hover:text-foreground hover:underline"
                >
                  Regenerate
                </button>
              </>
            )}
          </p>
        )}
      </div>}

      {host.globalComments && <GuideGlobalCommentList globalComments={host.globalComments} />}

      {guide.overview && <GuideOverview overview={guide.overview} renderLink={renderLink} plain={threadHeading} />}
      {!guide.overview?.diagram && overviewFigure}

      <div ref={viewRef} className={threadHeading ? 'gv-chapters' : bare ? 'space-y-4' : 'mt-6 space-y-4'}>
        {guide.sections.map((section, index) => (
          <GuideSectionCard
            key={`${section.title}:${index}`}
            section={section}
            files={resolved.sectionFiles[index] ?? []}
            index={index}
            total={cardTotal}
            reviewed={!!reviewed[index]}
            showReviewed={showReviewed}
            onToggleReviewed={() => onToggleReviewed(index)}
            focusedFile={effectiveFocusedFile}
            revealTarget={revealFor(index)}
            chapterJump={chapterJump}
            onActivate={onFocusFile}
            onRequestReveal={(path: string) => revealFromCard(index, path)}
            renderLink={renderLink}
            fitFileHeights={fit}
            {...(actionsOnTab && index === 0 ? { tabLead: actions } : {})}
          />
        ))}

        {unplacedSection && (
          <GuideSectionCard
            section={unplacedSection}
            files={resolved.unplacedFiles}
            index={guide.sections.length}
            total={cardTotal}
            showReviewed={false}
            numbered={false}
            focusedFile={effectiveFocusedFile}
            revealTarget={revealFor(guide.sections.length)}
            chapterJump={chapterJump}
            onActivate={onFocusFile}
            onRequestReveal={(path: string) => revealFromCard(guide.sections.length, path)}
            fitFileHeights={fit}
            {...(actionsOnTab && firstCardIndex === guide.sections.length ? { tabLead: actions } : {})}
          />
        )}
      </div>
      {/* After the chapters: it puts the place back once every file box below has taken its new height. */}
      <CollapseAllKeepsPlace collapseAll={fit ? host.collapseAll : undefined} rootRef={viewRef} />
    </GuideViewportProvider>
  );
};
