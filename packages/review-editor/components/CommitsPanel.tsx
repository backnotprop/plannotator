import React from 'react';
import type { CommitListEntry } from '@plannotator/shared/types';
import { ReviewPanelHeader, reviewPanelBodyProps, type ReviewPanelHeaderModel } from './ReviewPanelHeader';
import { Avatar } from './Avatar';
import { OverlayScrollArea, type ScrollMemory } from '@plannotator/ui/components/OverlayScrollArea';
import { formatRelativeTime } from '@plannotator/ui/utils/aiChatFormat';
import { Tooltip } from '@plannotator/ui/components/Tooltip';

/**
 * The Commits panel — a pure linear history rail (`git log --first-parent`,
 * newest first) rendered as compact overview cards. It never becomes a file
 * list: clicking a commit opens that commit's own diff (vs its first parent)
 * in the center dock as the all-files view. Shift-clicking a second commit
 * picks every commit between the two (both included) and opens them as ONE
 * diff (`commits:<oldest>..<newest>`); a plain click goes back to one commit.
 *
 * Two labeled groups replace a bare ref divider: "On this branch" (commits not
 * yet reachable from the base) and "In <base>" (shared history) — the split is
 * the same merge boundary the since-base review compares against.
 */

interface CommitsPanelProps {
  scrollMemory?: ScrollMemory;
  width?: number;
  commits: CommitListEntry[];
  /** Base ref the group boundary represents (e.g. `origin/main`). */
  base: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  /** Full sha of the commit whose diff is on screen, if any. */
  activeCommitSha: string | null;
  /** The run of commits whose combined diff is on screen, if any (both ends
   * included; `newest` is the higher row). */
  activeRange?: { oldest: string; newest: string } | null;
  onSelectCommit: (sha: string) => void;
  /** Shift-click: review every commit between the two picked rows as one diff. */
  onSelectRange?: (oldest: string, newest: string) => void;
  onShowMore: () => void;
  onRetry: () => void;
  /** The top of the panel, the same header every view draws. */
  header: ReviewPanelHeaderModel;
  /** Badge on the `isHead` row: `HEAD` for git, `@` (the working copy) for jj. */
  headLabel?: string;
}

const RANGE_HINT = 'Shift-click a second commit to review every commit between them as one diff.';

/** Where a selected row sits in the selection: one fill runs down a range, so
 * only its first row rounds its top and only its last rounds its bottom. */
type SelectedPart = 'single' | 'first' | 'middle' | 'last';

const SELECTED_SHAPE: Record<SelectedPart, string> = {
  single: 'rounded-md',
  first: 'rounded-t-md',
  middle: '',
  last: 'rounded-b-md',
};

const CommitRow: React.FC<{
  commit: CommitListEntry;
  selected: SelectedPart | null;
  headLabel: string;
  onSelect: (event: React.MouseEvent) => void;
}> = ({ commit, selected, headLabel, onSelect }) => (
  <button
    onClick={onSelect}
    aria-current={selected ? 'true' : undefined}
    // select-none: a shift-click picks a range and must not also select text.
    className={`w-full text-left px-2 py-1.5 select-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/70 ${
      selected ? `bg-[var(--sidebar-fill-strong)] ${SELECTED_SHAPE[selected]}` : 'rounded-md hover:bg-[var(--sidebar-fill)]'
    }`}
    title={`${commit.sha}\n${commit.author} <${commit.authorEmail}>\n${commit.subject}`}
  >
    {/* Subject — always one line, ellipsized. */}
    <div className="flex items-center gap-1.5 min-w-0">
      <span className="text-xs truncate flex-1">{commit.subject}</span>
      {commit.isHead && (
        <span className="text-xs leading-none px-1 py-0.5 rounded bg-primary/15 text-primary font-medium flex-shrink-0">
          {headLabel}
        </span>
      )}
      <span className="text-xs text-muted-foreground/70 tabular-nums flex-shrink-0">
        {formatRelativeTime(commit.committedAt)}
      </span>
    </div>
    {/* Meta — avatar + author (always shown) + sha. */}
    <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
      <Avatar src={commit.avatarUrl} name={commit.author} size={14} />
      <span className="text-xs text-muted-foreground truncate">{commit.author}</span>
      <span className="flex-1" />
      <span className="font-mono text-xs text-muted-foreground/70 flex-shrink-0">{commit.shortSha}</span>
    </div>
  </button>
);

/** The base boundary — commits below are already part of the base. Rendered
 * as a prominent labeled rule so the split reads at a glance. */
const BaseBoundary: React.FC<{ base: string }> = ({ base }) => (
  <div
    className="flex items-center gap-2 px-2 py-2"
    title={`Commits from here down are already part of ${base} — shared history, not branch work.`}
  >
    <span className="h-px flex-1 bg-foreground/30" />
    <span className="text-xs font-semibold text-foreground/80 truncate max-w-[160px]">
      In {base}
    </span>
    <span className="h-px flex-1 bg-foreground/30" />
  </div>
);

const GroupHeader: React.FC<{ label: string; title: string }> = ({ label, title }) => (
  <div className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground" title={title}>
    {label}
  </div>
);

export const CommitsPanel: React.FC<CommitsPanelProps> = ({
  scrollMemory,
  width,
  commits,
  base,
  hasMore,
  isLoading,
  isLoadingMore,
  error,
  activeCommitSha,
  activeRange = null,
  onSelectCommit,
  onSelectRange,
  onShowMore,
  onRetry,
  header,
  headLabel = 'HEAD',
}) => {
  // isPastBase is a suffix of the linear walk (reachability from the base is
  // monotone along first parents), so one boundary is exhaustive.
  const boundaryIndex = commits.findIndex((c) => c.isPastBase);
  const showGroups = boundaryIndex !== -1 && !!base;

  // The selected rows, as list indexes (inclusive). A range whose oldest end
  // is not loaded yet (deeper than "Show more") runs to the end of the list.
  const selection = React.useMemo((): { top: number; bottom: number } | null => {
    if (activeRange) {
      const top = commits.findIndex((c) => c.sha === activeRange.newest);
      if (top === -1) return null;
      const bottom = commits.findIndex((c) => c.sha === activeRange.oldest);
      return { top, bottom: bottom === -1 ? commits.length - 1 : bottom };
    }
    const index = commits.findIndex((c) => c.sha === activeCommitSha);
    return index === -1 ? null : { top: index, bottom: index };
  }, [commits, activeRange, activeCommitSha]);
  const selectedPart = (index: number): SelectedPart | null => {
    if (!selection || index < selection.top || index > selection.bottom) return null;
    if (selection.top === selection.bottom) return 'single';
    return index === selection.top ? 'first' : index === selection.bottom ? 'last' : 'middle';
  };

  // The first commit picked: a shift-click extends the range from here. Kept
  // only while it is still an end of what is on screen, so a selection made
  // elsewhere (the HEAD auto-select on entering the view) anchors instead.
  const anchorRef = React.useRef<string | null>(null);
  const handleRowClick = (sha: string, event: React.MouseEvent) => {
    const ends = activeRange ? [activeRange.newest, activeRange.oldest] : activeCommitSha ? [activeCommitSha] : [];
    const anchor = anchorRef.current && ends.includes(anchorRef.current) ? anchorRef.current : ends[0];
    const from = event.shiftKey && onSelectRange && anchor ? commits.findIndex((c) => c.sha === anchor) : -1;
    const to = commits.findIndex((c) => c.sha === sha);
    if (from === -1 || to === -1 || from === to) {
      anchorRef.current = sha;
      onSelectCommit(sha);
      return;
    }
    anchorRef.current = anchor;
    onSelectRange!(commits[Math.max(from, to)].sha, commits[Math.min(from, to)].sha);
  };
  const rangeCount = activeRange && selection && commits[selection.bottom]?.sha === activeRange.oldest
    ? selection.bottom - selection.top + 1
    : null;
  const countLabel = (
    <span className="text-xs text-muted-foreground tabular-nums" data-commit-count="">
      {rangeCount ? `${rangeCount} of ` : ''}{commits.length} {commits.length === 1 ? 'commit' : 'commits'}
    </span>
  );

  return (
    <aside
      data-review-sidebar=""
      className="review-sidebar border-r flex flex-col flex-shrink-0 overflow-hidden"
      style={{ width: width ?? 256 }}
    >
      <ReviewPanelHeader model={header} width={width ?? 256} />
      {/* The tabs' track is the panel's one line: no second line here. */}
      {commits.length > 0 && (
        <div className="px-4 py-1 flex items-center justify-end flex-shrink-0">
          {onSelectRange ? <Tooltip content={RANGE_HINT}>{countLabel}</Tooltip> : countLabel}
        </div>
      )}

      <OverlayScrollArea scrollMemory={scrollMemory} className="flex-1 min-h-0">
        {/* Containers on the panel's 8 px edge, text on its 16 px edge. */}
        <div className="px-2 py-1" {...reviewPanelBodyProps(header)}>
          {error && commits.length === 0 ? (
            // Full-panel error only when there's nothing to show — an error
            // with a populated list renders inline below it instead, so a
            // failed page/refresh never wipes the rail the user is reading.
            <div className="px-2 py-4 text-center space-y-2">
              <div className="text-xs text-destructive break-words">{error}</div>
              <button
                onClick={onRetry}
                className="text-xs text-primary/80 underline underline-offset-2 decoration-primary/40 hover:text-primary transition-colors"
              >
                Retry
              </button>
            </div>
          ) : isLoading && commits.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground/50">Loading commits…</div>
          ) : commits.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground/50">No commits</div>
          ) : (
            <>
              {commits.map((commit, index) => (
                <React.Fragment key={commit.sha}>
                  {showGroups && index === 0 && boundaryIndex > 0 && (
                    <GroupHeader
                      label="On this branch"
                      title={`Commits that exist only on this branch — not yet part of ${base}.`}
                    />
                  )}
                  {showGroups && index === boundaryIndex && <BaseBoundary base={base!} />}
                  <CommitRow
                    commit={commit}
                    selected={selectedPart(index)}
                    headLabel={headLabel}
                    onSelect={(event) => handleRowClick(commit.sha, event)}
                  />
                </React.Fragment>
              ))}
              {hasMore && (
                <button
                  onClick={onShowMore}
                  disabled={isLoadingMore}
                  className="w-full text-left px-2 py-1 text-xs text-primary/80 underline underline-offset-2 decoration-primary/40 hover:text-primary hover:decoration-primary transition-colors disabled:opacity-50"
                >
                  {isLoadingMore ? 'Loading…' : 'Show more'}
                </button>
              )}
              {error && (
                <div className="px-2 py-1.5 flex items-center gap-2 text-xs text-destructive">
                  <span className="truncate flex-1" title={error}>{error}</span>
                  <button
                    onClick={onRetry}
                    className="flex-shrink-0 text-primary/80 underline underline-offset-2 decoration-primary/40 hover:text-primary transition-colors"
                  >
                    Retry
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </OverlayScrollArea>
    </aside>
  );
};
