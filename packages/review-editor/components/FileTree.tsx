import React, { useEffect, useCallback, useState, useMemo, useRef } from 'react';
import { focusFileHeaderWhenLost } from '../utils/focusFileHeader';
import { useCompactTouchLayout } from '@plannotator/ui/hooks/useIsMobile';
import { CodeAnnotation } from '@plannotator/ui/types';
import type {
  JjEvoLogEntry,
  SinceBaseSections,
  WorktreeInfo,
} from '@plannotator/shared/types';
import { buildFileTree, getAllFolderPaths, getVisualFileOrder, type FileTreeNode } from '../utils/buildFileTree';
import { buildFileKindBlocks, type FileKindBlock } from '../utils/fileKindTree';
import { buildFileStatusBlocks, FILE_STATUS_COVERS, FILE_STATUS_LABELS } from '../utils/fileStatusTree';
import { FileKindIcon, FILE_KIND_LABELS } from '@plannotator/guide-viewer/FileKindIcon';
import { ChangesTreeView, type ChangesTreeHandle } from './ChangesTreeView';
import { useAfterFirstCode } from '../utils/firstCodePaint';
import { EvoLogPicker } from './EvoLogPicker';
import { WorktreePicker } from './WorktreePicker';
import { type ReviewSearchFileGroup, type ReviewSearchMatch } from '../utils/reviewSearch';
import type { DiffFile } from '../types';
import { OverlayScrollArea } from '@plannotator/ui/components/OverlayScrollArea';
import { PRPlatformIcon } from '@plannotator/ui/components/PRPlatformIcon';
import { Paperclip } from 'lucide-react';
import { RepoTreeView, type RepoTreeHandle } from './RepoTreeView';
import type { TreeMemory } from './treeMemory';
import { NoMatchingReviewFiles, ReviewFileFilterControls, ReviewTreeSearchAccessory } from './ReviewFileFilter';
import { ReviewPanelHeader, ScopeSwitch, reviewPanelBodyProps, type ReviewPanelHeaderModel } from './ReviewPanelHeader';

import type { TreeScope } from '../hooks/useTreeScope';
import type { RepoFiles } from '../hooks/useRepoFiles';
import type { OverlayScrollAreaHandle } from '@plannotator/ui/components/OverlayScrollArea';

import { SidebarActionRow, SemanticDiffRow, CallFlowRow, AllChangesRow } from './PanelNavRows';
import { PanelControlsRow, PanelSearchField } from './PanelChrome';
import { countColumnVars, compactRowsProps } from './FileRowBits';
import { useHiddenViewedFiles } from '../hooks/useHiddenViewedFiles';
import { useReviewStateOptional } from '../dock/ReviewStateContext';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

interface FileTreeProps {
  controlsNotice?: React.ReactNode;
  changesMemory?: TreeMemory;
  repoMemory?: TreeMemory;
  /** The top of the panel (views, the comparison sentence, Changes | All
   *  files, Go to File), shared with the other views. Absent: no header. */
  header?: ReviewPanelHeaderModel;
  /** Changes | All files (approved design record "review-explorer"): which
   *  list the tree draws. All files needs `repoFiles`. */
  treeScope?: TreeScope;
  /** The repository listing behind All files (`useRepoFiles`). */
  repoFiles?: RepoFiles;
  /** Opens a file of the listing that is not in the review (single click: preview; double: pin). */
  onOpenRepoFile?: (path: string, options: { pin: boolean }) => void;
  /** A file of the listing open outside the diff, highlighted in All files. */
  activeRepoPath?: string | null;
  /** Split the tree into Code / Tests / Generated blocks when the change holds
   *  two or more kinds ("Group by kind" in the list options menu). */
  groupByKind?: boolean;
  onToggleGroupByKind?: () => void;
  groupBy?: FileGroupBy;
  onSelectGroupBy?: (groupBy: FileGroupBy) => void;
  statusGroupingAvailable?: boolean;
  /** The server's generated set: which files form the Generated block. */
  generatedFiles?: ReadonlySet<string>;
  /** Markdown files shown rendered, Changes or Read (an eye after the name). */
  markdownPreviewedPaths?: ReadonlySet<string>;
  files: DiffFile[];
  visiblePaths?: ReadonlySet<string>;
  activeFileIndex: number;
  onSelectFile: (index: number) => void;
  onDoubleClickFile?: (index: number) => void;
  annotations: CodeAnnotation[];
  viewedFiles: Set<string>;
  /** Marks many files viewed or not viewed at once (a folder's right-click menu in the Changes tree). */
  onSetFilesViewed?: (paths: string[], viewed: boolean) => void;
  hideViewedFiles?: boolean;
  onToggleHideViewed?: () => void;
  showViewedControls?: boolean;
  onToggleShowViewedControls?: () => void;
  enableKeyboardNav?: boolean;
  /** The active diff type: the jj evolution picker shows under the header for `jj-evolog`. */
  activeDiffType?: string;
  isLoadingDiff?: boolean;
  width?: number;
  worktrees?: WorktreeInfo[];
  activeWorktreePath?: string | null;
  onSelectWorktree?: (path: string | null) => void;
  currentBranch?: string;
  /** The evolution entry compared against (jj-evolog), and its picker. */
  selectedBase?: string;
  onSelectBase?: (branch: string) => void;
  /** Evolution log entries for the current jj change (jj-evolog mode only). */
  jjEvologs?: JjEvoLogEntry[];
  /** Default evolog commit ID to compare against (second evolog entry). */
  detectedEvoBase?: string;
  /** EFFECTIVE staged set from useGitAdd (sidecar + session overrides).
   *  REQUIRED and the ONLY staging source surfaces may render from — the
   *  sidecar's own `staged` flag is a snapshot and must never be ORed in. */
  stagedFiles: Set<string>;
  showStageControls?: boolean;
  onToggleShowStageControls?: () => void;
  autoViewed?: boolean;
  onToggleAutoViewed?: () => void;
  onCopyRawDiff?: () => void;
  canCopyRawDiff?: boolean;
  copyRawDiffStatus?: 'idle' | 'success' | 'error';
  searchQuery?: string;
  isSearchOpen?: boolean;
  isSearchPending?: boolean;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onOpenSearch?: () => void;
  onSearchChange?: (value: string) => void;
  onSearchClear?: () => void;
  onSearchClose?: () => void;
  searchGroups?: ReviewSearchFileGroup[];
  searchMatches?: ReviewSearchMatch[];
  activeSearchMatchId?: string | null;
  onSelectSearchMatch?: (matchId: string) => void;
  onStepSearchMatch?: (direction: 1 | -1) => void;
  onSelectPROverview?: () => void;
  isPROverviewActive?: boolean;
  /** PR number label (e.g. "#123") for the PR overview row; omit in non-PR reviews. */
  prOverviewNumber?: string;
  /** Platform of the PR, for the overview row's icon ("github" when omitted). */
  prOverviewPlatform?: string;
  /** PR title for the PR overview row. */
  prOverviewTitle?: string;
  /** Opens the hosted PR/MR attachment gallery; omitted for local reviews. */
  onSelectPRArtifacts?: () => void;
  isPRArtifactsActive?: boolean;
  prArtifactCount?: number;
  onSelectSemanticDiff?: () => void;
  isSemanticDiffActive?: boolean;
  semanticDiffAvailable?: boolean;
  semanticDiffCount?: number;
  onSelectCallFlow?: () => void;
  isCallFlowActive?: boolean;
  callFlowEnabled?: boolean;
  callFlowCount?: number;
  callFlowLoading?: boolean;
  callFlowError?: boolean;
  onSelectAllFiles?: () => void;
  isAllFilesActive?: boolean;
  scrollHighlightIndex?: number;
  /** Absolute repo root for the "Copy full path" context menu item. Null/undefined hides the option (e.g. PR review mode). */
  repoRoot?: string | null;
  /** Sections sidecar while the since-base diff is displayed as a tree:
   * untracked letters and the git status groups. */
  sinceBaseSections?: SinceBaseSections | null;
  snapshotId?: string;
}

export const FileTree: React.FC<FileTreeProps> = ({
  header,
  treeScope = 'changes',
  repoFiles,
  onOpenRepoFile,
  activeRepoPath,
  groupByKind = false,
  onToggleGroupByKind,
  groupBy,
  onSelectGroupBy,
  statusGroupingAvailable = false,
  generatedFiles,
  markdownPreviewedPaths,
  files,
  visiblePaths,
  activeFileIndex,
  onSelectFile,
  onDoubleClickFile,
  annotations,
  viewedFiles,
  onSetFilesViewed,
  hideViewedFiles = false,
  onToggleHideViewed,
  showViewedControls = true,
  onToggleShowViewedControls,
  enableKeyboardNav = true,
  activeDiffType,
  isLoadingDiff,
  width,
  worktrees,
  activeWorktreePath,
  onSelectWorktree,
  currentBranch,
  selectedBase,
  onSelectBase,
  jjEvologs,
  detectedEvoBase,
  stagedFiles,
  showStageControls = true,
  onToggleShowStageControls,
  autoViewed,
  onToggleAutoViewed,
  controlsNotice,
  changesMemory,
  repoMemory,
  onCopyRawDiff,
  canCopyRawDiff = false,
  copyRawDiffStatus = 'idle',
  searchQuery = '',
  isSearchOpen = false,
  isSearchPending,
  searchInputRef,
  onOpenSearch,
  onSearchChange,
  onSearchClear,
  onSearchClose,
  searchGroups = [],
  searchMatches = [],
  activeSearchMatchId,
  onSelectSearchMatch,
  onStepSearchMatch,
  onSelectPROverview,
  isPROverviewActive = false,
  prOverviewNumber,
  prOverviewPlatform,
  prOverviewTitle,
  onSelectPRArtifacts,
  isPRArtifactsActive = false,
  prArtifactCount,
  onSelectSemanticDiff,
  isSemanticDiffActive = false,
  semanticDiffAvailable = false,
  semanticDiffCount,
  onSelectCallFlow,
  isCallFlowActive = false,
  callFlowEnabled = false,
  callFlowCount,
  callFlowLoading,
  callFlowError,
  onSelectAllFiles,
  isAllFilesActive = false,
  scrollHighlightIndex,
  repoRoot,
  sinceBaseSections,
  snapshotId,
}) => {
  const hasSearchQuery = searchQuery.trim().length > 0;
  const isSearchVisible = !!onSearchChange && (isSearchOpen || hasSearchQuery);

  const effectiveGroupBy: FileGroupBy = groupBy ?? (groupByKind ? 'kind' : 'none');
  const statusBlocks = useMemo(
    () => (effectiveGroupBy === 'status' && sinceBaseSections ? buildFileStatusBlocks(files, sinceBaseSections, stagedFiles, visiblePaths) : null),
    [effectiveGroupBy, files, sinceBaseSections, stagedFiles, visiblePaths],
  );
  // A staged file's row carries a Staged mark (#3683), as a viewed one is
  // dimmed: off with the header's Git add button. The Changes tree leaves it
  // out while grouped by git status, where the Staged group already says so;
  // All files is a plain folder tree with no Staged group, so it keeps it.
  const repoStagedFiles = showStageControls ? stagedFiles : undefined;
  const rowStagedFiles = statusBlocks ? undefined : repoStagedFiles;
  const kindBlocks = useMemo(
    () => (effectiveGroupBy === 'kind' ? buildFileKindBlocks(files, generatedFiles, visiblePaths) : null),
    [files, effectiveGroupBy, generatedFiles, visiblePaths],
  );
  const blocks = useMemo<FileGroupBlock[] | null>(() => {
    if (statusBlocks) {
      return statusBlocks.map((block) => ({
        key: block.status,
        group: 'status',
        label: FILE_STATUS_LABELS[block.status],
        tooltip: FILE_STATUS_COVERS[block.status],
        tree: block.tree,
        paths: block.paths,
        additions: block.additions,
        deletions: block.deletions,
      }));
    }
    if (kindBlocks) {
      return kindBlocks.map((block) => ({
        key: block.kind,
        group: 'kind',
        label: FILE_KIND_LABELS[block.kind],
        icon: <FileKindIcon kind={block.kind} />,
        tooltip: KIND_COVERS[block.kind],
        tree: block.tree,
        paths: block.paths,
        additions: block.additions,
        deletions: block.deletions,
      }));
    }
    return null;
  }, [statusBlocks, kindBlocks]);
  const tree = useMemo(() => (blocks ? blocks.flatMap((block) => block.tree) : buildFileTree(files, visiblePaths)), [files, blocks, visiblePaths]);
  const plainTree = useMemo(() => (blocks ? [] : tree), [blocks, tree]);
  // A path that is both a file and a folder in the change (pkg/config deleted,
  // pkg/config/schema.ts added) gets the folder row, so the tree has no row for
  // the same-path file. The PR page draws it after the tree (PullChangesTree):
  // do the same here, so the local review keeps the file and j/k reaches it.
  const extraFiles = useMemo(() => {
    const placed = new Set(getVisualFileOrder(tree));
    return files.flatMap((file, index) =>
      placed.has(index) || (visiblePaths && !visiblePaths.has(file.path)) ? [] : [{ file, index }],
    );
  }, [files, tree, visiblePaths]);

  const getSectionEntry = useMemo(() => {
    if (!sinceBaseSections) return undefined;
    return (filePath: string) => sinceBaseSections.files[filePath];
  }, [sinceBaseSections]);
  // The tree's order, then the same-path files it had no row for: j/k and
  // Home/End match the rows the panel draws.
  const visualOrder = useMemo(() => {
    const order = getVisualFileOrder(tree);
    if (extraFiles.length === 0) return order;
    return [...order, ...extraFiles.map(({ index }) => index)];
  }, [tree, extraFiles]);

  // Keyboard navigation: j/k or arrow keys
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!enableKeyboardNav || e.defaultPrevented) return;

      // Don't interfere with input fields. composedPath()[0] pierces shadow DOM
      // (same guard as AllFilesCodeView): window-level e.target retargets to the
      // shadow HOST, so keystrokes in the Pierre editor's contenteditable (edit
      // sessions) would otherwise read as non-editable and Home/End/arrows would
      // switch files mid-edit.
      const origin = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
      if (origin && (origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA' || origin.isContentEditable)) {
        return;
      }

      // Yield keyboard nav when a floating overlay owns the focus — Base UI
      // Menu / Popover / Dialog handle arrow keys themselves, and the old
      // native <select> used to absorb these natively. Base UI popups carry
      // ARIA roles directly (Menu.Popup role="menu", Popover.Popup
      // role="dialog"), so the role selectors catch the base picker and
      // worktree picker as well as dialogs/menus.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('[role="menu"], [role="dialog"], [role="listbox"]')) {
        return;
      }

      if (e.composedPath?.().some((node) => node instanceof HTMLElement && (node.hasAttribute('data-changes-tree') || node.hasAttribute('data-repo-file-tree')))) return;

      const visualPos = visualOrder.indexOf(activeFileIndex);

      const select = (index: number) => {
        onSelectFile(index);
        focusFileHeaderWhenLost(files[index]?.path);
      };
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (visualPos < visualOrder.length - 1) {
          select(visualOrder[visualPos + 1]);
        }
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (visualPos > 0) {
          select(visualOrder[visualPos - 1]);
        }
      } else if (e.key === 'Home') {
        e.preventDefault();
        select(visualOrder[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        select(visualOrder[visualOrder.length - 1]);
      }
    },
    [enableKeyboardNav, activeFileIndex, visualOrder, onSelectFile, files],
  );

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const annotationCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of annotations) {
      map.set(a.filePath, (map.get(a.filePath) ?? 0) + 1);
    }
    return map;
  }, [annotations]);

  const changesTreeRef = useRef<ChangesTreeHandle>(null);
  const touchRows = useCompactTouchLayout();
  const treeMounts = useAfterFirstCode();
  const [foldersExpanded, setFoldersExpanded] = useState(true);
  const allFolderPaths = useMemo(() => getAllFolderPaths(tree), [tree]);
  const handleToggleAllFolders = useCallback(() => {
    const next = !foldersExpanded;
    setFoldersExpanded(next);
    changesTreeRef.current?.setAllFoldersExpanded(next);
  }, [foldersExpanded]);

  // --- All files -----------------------------------------------------------
  const showAllFiles = treeScope === 'all' && !!repoFiles;
  const repoState = repoFiles?.state;
  const repoReady = repoState?.status === 'ready' ? repoState : null;
  const repoTreeRef = useRef<RepoTreeHandle>(null);
  const [repoFoldersOpen, setRepoFoldersOpen] = useState(true);
  const toggleAllRepoFolders = useCallback(() => {
    const next = !repoFoldersOpen;
    setRepoFoldersOpen(next);
    repoTreeRef.current?.setAllFoldersExpanded(next);
  }, [repoFoldersOpen]);
  const scrollAreaRef = useRef<OverlayScrollAreaHandle>(null);

  const reviewState = useReviewStateOptional();
  const phoneFolds = !!reviewState?.isCompactTouchLayout && !!isAllFilesActive;
  const panelWidth = width ?? 256;
  const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
  const totalDeletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const { hiddenFiles, panelPointerProps } = useHiddenViewedFiles(viewedFiles, hideViewedFiles);

  const panelControls = (
    <PanelControlsRow
      scope={header ? <ScopeSwitch model={header} width={panelWidth} progress={{ viewed: viewedFiles.size, total: files.length, staged: stagedFiles.size, showViewed: showViewedControls !== false }} /> : undefined}
      stagedCount={stagedFiles.size}
      isSearchVisible={isSearchVisible}
      onOpenSearch={onOpenSearch}
      onCloseSearch={hasSearchQuery ? onSearchClear : onSearchClose}
      onToggleAllFolders={showAllFiles ? toggleAllRepoFolders : handleToggleAllFolders}
      areAllFoldersExpanded={showAllFiles ? repoFoldersOpen : foldersExpanded}
      collapseDisabled={showAllFiles ? !repoReady : allFolderPaths.length === 0}
      onToggleHideViewed={onToggleHideViewed}
      hideViewedFiles={hideViewedFiles}
      onToggleFilesCollapsed={phoneFolds ? reviewState!.onToggleAllFilesCollapsed : undefined}
      filesCollapsed={reviewState?.allFilesAllCollapsed}
      viewedCount={viewedFiles.size}
      totalCount={files.length}
      onCopyRawDiff={onCopyRawDiff}
      canCopyRawDiff={canCopyRawDiff}
      copyRawDiffStatus={copyRawDiffStatus}
      showViewedControls={showViewedControls}
      onToggleShowViewedControls={onToggleShowViewedControls}
      showStageControls={showStageControls}
      onToggleShowStageControls={onToggleShowStageControls}
      autoViewed={autoViewed}
      onToggleAutoViewed={onToggleAutoViewed}
      notice={controlsNotice}
      groupByKind={groupByKind}
      onToggleGroupByKind={onToggleGroupByKind}
      groupBy={onSelectGroupBy ? effectiveGroupBy : undefined}
      onSelectGroupBy={onSelectGroupBy}
      statusGroupingAvailable={statusGroupingAvailable}
    />
  );

  const rowActiveIndex =
    isAllFilesActive || isSemanticDiffActive || isCallFlowActive || isPROverviewActive || isPRArtifactsActive
      ? -1
      : activeFileIndex;
  const treeActivePath =
    rowActiveIndex >= 0 ? files[rowActiveIndex]?.path ?? null : isAllFilesActive && scrollHighlightIndex != null ? files[scrollHighlightIndex]?.path ?? null : null;
  const annotationCounts = annotationCountMap;
  const noFilterMatches = visiblePaths?.size === 0 && (
    !showAllFiles || hasSearchQuery || (!!repoReady && !repoFiles?.filtering &&
      (repoReady.paths?.length ?? repoReady.dirs.get('')?.length) === 0)
  );
  const showChangesTree = !hasSearchQuery && !showAllFiles;
  const showRepoTree = !hasSearchQuery && showAllFiles && !!repoReady;
  const showTree = showChangesTree || showRepoTree;
  const [repoVisited, setRepoVisited] = useState(false);
  useEffect(() => {
    if (showRepoTree) setRepoVisited(true);
  }, [showRepoTree]);

  const searchField = isSearchVisible ? (
    <PanelSearchField
      inputRef={searchInputRef}
      query={searchQuery}
      resultCount={searchMatches.length}
      isPending={isSearchPending}
      onChange={(value) => onSearchChange?.(value)}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          return;
        }
        if (holdsImeEscape(event)) return;
        if (event.key === 'Enter' && searchMatches.length > 0 && !isSearchPending && !isImeCompositionKey(event)) {
          event.preventDefault();
          onStepSearchMatch?.(event.shiftKey ? -1 : 1);
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          if (searchQuery) {
            onSearchClear?.();
          } else {
            onSearchClose?.();
            event.currentTarget.blur();
          }
        }
      }}
      onClear={onSearchClear}
      onClose={onSearchClose}
    />
  ) : null;

  const fileFilter = header?.fileFilterInput;
  const filterInTree = showTree && !isSearchVisible;
  const filterControls = fileFilter ? (
    <ReviewFileFilterControls
      input={fileFilter}
      active={header?.fileFilterActive ?? false}
      shown={visiblePaths?.size}
      total={files.length}
      renderRow={filterInTree ? undefined : (toggle) => (
        <div className="flex items-center justify-end gap-1">
          {searchField && <div className="min-w-0 flex-1">{searchField}</div>}
          {toggle}
        </div>
      )}
    />
  ) : null;
  const filterEmptyState = noFilterMatches && fileFilter ? (
    <NoMatchingReviewFiles onClear={fileFilter.clear} />
  ) : null;
  const searchAccessory = filterInTree && filterControls ? (
    <ReviewTreeSearchAccessory>
      {filterControls}
      {filterEmptyState && (
        <div className="z-10 col-span-full row-start-3 self-start">
          {filterEmptyState}
        </div>
      )}
    </ReviewTreeSearchAccessory>
  ) : undefined;

  return (
    <aside
      data-review-sidebar=""
      {...compactRowsProps(panelWidth)}
      {...panelPointerProps}
      className="review-sidebar border-r flex flex-col flex-shrink-0 overflow-hidden"
      style={{ width: panelWidth }}
    >
      {header && <ReviewPanelHeader model={header} width={panelWidth} showFileFilter={false} />}

      {/* Worktree picker */}
      {worktrees && worktrees.length > 0 && onSelectWorktree && (
        <div className="px-2 py-1.5 border-b border-border/30">
          <WorktreePicker
            worktrees={worktrees}
            activeWorktreePath={activeWorktreePath ?? null}
            currentBranch={currentBranch}
            onSelect={onSelectWorktree}
            disabled={isLoadingDiff}
          />
        </div>
      )}

      {/* Evolog picker — only shown when jj-evolog diff type is active */}
      {activeDiffType === 'jj-evolog' &&
        onSelectBase &&
        selectedBase &&
        jjEvologs &&
        jjEvologs.length >= 2 &&
        detectedEvoBase && (
          <div className="px-2 py-1.5 border-b border-border/30 flex items-center gap-2">
            <span className="text-xs text-muted-foreground flex-shrink-0">
              from evolution
            </span>
            <div className="flex-1 min-w-0">
              <EvoLogPicker
                entries={jjEvologs}
                selectedCommitId={selectedBase}
                detectedCommitId={detectedEvoBase}
                onSelect={onSelectBase}
                disabled={isLoadingDiff}
              />
            </div>
          </div>
        )}

      {/* The list: the nav rows scroll with it; the tools and progress rows
          stick to its top. Then the file tree, All files or search results. */}
      <OverlayScrollArea ref={scrollAreaRef} className={showTree ? 'flex-none' : 'flex-1 min-h-0'}>
        <div
          {...reviewPanelBodyProps(header)}
          data-review-panel-list=""
          data-review-file-filter={fileFilter ? '' : undefined}
          className={searchAccessory ? 'px-2' : 'px-2 pb-1'}
          style={countColumnVars(totalAdditions, totalDeletions)}
        >
          <nav
            aria-label="Review views"
            className={`flex flex-col empty:hidden ${fileFilter ? '' : 'pb-1'}`}
            data-review-views-nav=""
          >
          {onSelectAllFiles && files.length > 0 && (
            <AllChangesRow
              active={isAllFilesActive}
              onClick={onSelectAllFiles}
              additions={totalAdditions}
              deletions={totalDeletions}
            />
          )}
          {prOverviewNumber && prOverviewTitle && onSelectPROverview && (
            <SidebarActionRow
              active={isPROverviewActive}
              onClick={onSelectPROverview}
              title={`${prOverviewNumber} · ${prOverviewTitle}`}
            >
              <PRPlatformIcon platform={prOverviewPlatform ?? 'github'} className="w-3.5 h-3.5 flex-shrink-0" />
              <span className="font-mono flex-shrink-0">{prOverviewNumber}</span>
              <span className="truncate text-muted-foreground/80">{prOverviewTitle}</span>
            </SidebarActionRow>
          )}
          {onSelectPRArtifacts && prArtifactCount !== undefined && (
            <SidebarActionRow
              active={isPRArtifactsActive}
              onClick={onSelectPRArtifacts}
              title="View attachments shared in this pull request or merge request"
            >
              <Paperclip className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Artifacts</span>
              <span className="ml-auto rounded bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums text-muted-foreground" data-nav-count="">
                {prArtifactCount}
              </span>
            </SidebarActionRow>
          )}
          {semanticDiffAvailable && onSelectSemanticDiff && (
            <SemanticDiffRow active={isSemanticDiffActive} onClick={onSelectSemanticDiff} count={semanticDiffCount} />
          )}
          {callFlowEnabled && onSelectCallFlow && (
            <CallFlowRow
              active={isCallFlowActive}
              onClick={onSelectCallFlow}
              count={callFlowCount}
              loading={callFlowLoading}
              error={callFlowError}
            />
          )}
          </nav>
          {panelControls}
          {searchAccessory ? null : filterControls ?? searchField}
          {showAllFiles && repoFiles?.filtering && repoReady && !hasSearchQuery && (
            <div className="px-2 py-1 text-xs text-muted-foreground" role="status">Filtering files…</div>
          )}

          {!filterInTree && filterEmptyState ? filterEmptyState : hasSearchQuery ? (
            isSearchPending ? (
              <div className="py-6 text-center text-xs text-muted-foreground/50">Searching…</div>
            ) : searchGroups.length > 0 ? (
              searchGroups.map((group) => (
                <SearchFileGroup
                  key={group.filePath}
                  group={group}
                  searchQuery={searchQuery}
                  activeSearchMatchId={activeSearchMatchId ?? null}
                  onSelectMatch={onSelectSearchMatch}
                />
              ))
            ) : (
              <div className="py-6 text-center text-xs text-muted-foreground/50">No matches found</div>
            )
          ) : showAllFiles && !repoReady ? (
            <RepoListingPlaceholder state={repoState} onRetry={repoFiles?.reload} />
          ) : null}
        </div>
      </OverlayScrollArea>
      <div
        className={showTree ? 'relative min-h-0 flex-1' : 'hidden'}
        style={countColumnVars(totalAdditions, totalDeletions)}
      >
        <div
          className={`absolute inset-0 px-2 pb-2 ${showChangesTree ? '' : 'invisible pointer-events-none'}`}
          inert={!showChangesTree}
          data-changes-tree-wrap=""
        >
          {treeMounts && <ChangesTreeView
            key={touchRows ? 'touch' : 'pointer'}
            touch={touchRows}
            searchAccessory={showChangesTree ? searchAccessory : undefined}
            handleRef={changesTreeRef}
            grouping={blocks ? effectiveGroupBy : 'none'}
            tree={plainTree}
            extraFiles={extraFiles}
            groups={blocks}
            initiallyFoldedGroups={INITIALLY_FOLDED}
            activePath={treeActivePath}
            viewedFiles={viewedFiles}
            hiddenFiles={hiddenFiles}
            hideViewedFiles={hideViewedFiles}
            showViewedControls={showViewedControls}
            stagedFiles={rowStagedFiles}
            getSectionEntry={getSectionEntry}
            annotationCounts={annotationCounts}
            markdownPreviewedPaths={markdownPreviewedPaths}
            repoRoot={repoRoot}
            onSelectFile={onSelectFile}
            onDoubleClickFile={onDoubleClickFile}
            memory={changesMemory}
            onSetFilesViewed={onSetFilesViewed}
          />}
        </div>
        {repoReady && (showRepoTree || repoVisited) && (
          <div
            className={`absolute inset-0 px-2 pb-2 ${showRepoTree ? '' : 'invisible pointer-events-none'}`}
            inert={!showRepoTree}
            data-repo-tree-wrap=""
          >
            <RepoTreeView
              key={touchRows ? 'touch' : 'pointer'}
              touch={touchRows}
              searchAccessory={showRepoTree ? searchAccessory : undefined}
              handleRef={repoTreeRef}
              repo={repoReady}
              loadDir={repoFiles!.loadDir}
              files={files}
              visiblePaths={visiblePaths}
              activePath={activeRepoPath ?? treeActivePath}
              viewedFiles={viewedFiles}
              showViewedControls={showViewedControls}
              stagedFiles={repoStagedFiles}
              getSectionEntry={getSectionEntry}
              annotationCounts={annotationCounts}
              markdownPreviewedPaths={markdownPreviewedPaths}
              repoRoot={repoRoot}
              onSelectFile={onSelectFile}
              onDoubleClickFile={onDoubleClickFile}
              onOpenRepoFile={onOpenRepoFile}
              snapshotId={snapshotId}
              memory={repoMemory}
            />
          </div>
        )}
      </div>
    </aside>
  );
};

const INITIALLY_FOLDED: ReadonlySet<string> = new Set(['generated']);

/** The All files list while it loads, or why there is none. */
export const RepoListingPlaceholder: React.FC<{ state: RepoFiles['state'] | undefined; onRetry?: () => void }> = ({ state, onRetry }) => {
  if (!state || state.status === 'idle' || state.status === 'loading') {
    return <div className="py-6 text-center text-xs text-muted-foreground/60" data-repo-files-loading>Listing the repository…</div>;
  }
  if (state.status === 'unavailable') {
    return <div className="px-3 py-6 text-center text-xs text-muted-foreground/70" data-repo-files-unavailable={state.reason}>{state.message}</div>;
  }
  if (state.status === 'error') {
    return (
      <div className="px-3 py-6 text-center text-xs text-muted-foreground/70" data-repo-files-error>
        <div>The repository could not be listed.</div>
        {onRetry && (
          <button type="button" className="mt-2 text-primary hover:underline" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }
  return null;
};

/** What each kind block holds (`fileKind` in packages/core/file-kind.ts),
 *  for its heading's tooltip and spoken name. The label stays "Code"
 *  (approved design record "review-file-kinds"); this says what it means. */
const KIND_COVERS: Record<FileKindBlock['kind'], string> = {
  code: 'Everything that is not a test, documentation or a generated file, config included',
  test: 'Test files (such as *.test.ts, *_test.go, test_*.py) and files in test folders (tests, __tests__, spec, e2e, fixtures)',
  docs: 'Documentation: Markdown and other prose, READMEs, changelogs, licences, and files in docs folders',
  generated: 'Generated files: lockfiles, minified and source-map files, and files marked linguist-generated in .gitattributes',
};

export type FileGroupBy = 'none' | 'kind' | 'status';

interface FileGroupBlock {
  key: string;
  group: 'kind' | 'status';
  label: string;
  icon?: React.ReactNode;
  tooltip: string;
  tree: FileTreeNode[];
  paths: string[];
  additions: number;
  deletions: number;
}

// --- Search result components ---

function highlightQuery(text: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const regex = new RegExp(`(${trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  const parts = text.split(regex);
  // split with a capturing group puts matches at odd indices (1, 3, 5...)
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="search-match-highlight">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

export const SearchFileGroup: React.FC<{
  group: ReviewSearchFileGroup;
  searchQuery: string;
  activeSearchMatchId: string | null;
  onSelectMatch?: (matchId: string) => void;
}> = ({ group, searchQuery, activeSearchMatchId, onSelectMatch }) => {
  const [collapsed, setCollapsed] = useState(false);
  const fileName = group.filePath.split('/').pop() || group.filePath;
  const dirPath = group.filePath.includes('/') ? group.filePath.slice(0, group.filePath.lastIndexOf('/')) : '';

  return (
    <div className="mb-1">
      {/* File header */}
      <button
        className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded text-xs hover:bg-muted transition-colors group"
        onClick={() => setCollapsed((prev) => !prev)}
      >
        <svg
          className={`w-3 h-3 text-muted-foreground/50 transition-transform flex-shrink-0 ${collapsed ? '' : 'rotate-90'}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        <svg
          className="w-3.5 h-3.5 text-muted-foreground/60 flex-shrink-0"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
          />
        </svg>
        <span className="truncate text-foreground font-medium">{fileName}</span>
        {dirPath && <span className="truncate text-muted-foreground/50 text-xs">{dirPath}</span>}
        <span className="ml-auto flex-shrink-0 text-xs text-muted-foreground/50 bg-muted rounded px-1.5 py-0.5">
          {group.matches.length}
        </span>
      </button>

      {/* Match rows */}
      {!collapsed && (
        <div className="ml-3 border-l border-border/30 pl-2">
          {group.matches.map((match) => (
            <SearchMatchRow
              key={match.id}
              match={match}
              searchQuery={searchQuery}
              isActive={activeSearchMatchId === match.id}
              onSelect={() => {
                onSelectMatch?.(match.id);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const SearchMatchRow: React.FC<{
  match: ReviewSearchMatch;
  searchQuery: string;
  isActive: boolean;
  onSelect: () => void;
}> = ({ match, searchQuery, isActive, onSelect }) => {
  const sideColor =
    match.side === 'addition'
      ? 'text-success'
      : match.side === 'deletion'
        ? 'text-destructive'
        : 'text-muted-foreground/60';

  return (
    <button
      className={`w-full text-left px-2 py-1 rounded-sm text-xs font-mono transition-colors flex items-start gap-1.5 ${
        isActive ? 'bg-[var(--sidebar-fill-strong)] text-foreground' : 'hover:bg-muted/50 text-muted-foreground'
      }`}
      onClick={onSelect}
    >
      <span className="flex-shrink-0 text-muted-foreground/40 w-7 text-right tabular-nums">{match.lineNumber}</span>
      <span className={`flex-shrink-0 w-3 text-center ${sideColor}`} title={match.side === 'addition' ? 'Added line' : match.side === 'deletion' ? 'Removed line' : 'Unchanged line'} data-search-side={match.side}>{match.side === 'addition' ? '+' : match.side === 'deletion' ? '−' : ''}</span>
      <span className="truncate leading-relaxed">{highlightQuery(match.snippet, searchQuery)}</span>
    </button>
  );
};
