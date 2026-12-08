import { CodeViewMinimap } from './minimap/CodeViewMinimap';
import type { MinimapNote } from './minimap/DiffMinimapSlot';
import { COMPACT_FILE_HEADER_HEIGHT, COMPACT_HUNK_SEPARATOR_HEIGHT, FILE_HEADER_HEIGHT, HUNK_SEPARATOR_HEIGHT } from '../utils/diffChromeMetrics';
import React, { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ContextNoteAnchor } from '../utils/contextNoteAnchor';
import { createPortal } from 'react-dom';
import { RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import { revealFirstChange } from '../utils/revealFirstChange';
import { DEFAULT_CODE_VIEW_FILE_METRICS, getSingularPatch, hydratePartialDiff, processFile } from '@pierre/diffs';
import { withBlankContextPrefixes } from '@plannotator/core/diff-files';
import type {
  CodeViewItem,
  CodeViewLineSelection,
  CodeViewOptions,
  DiffLineAnnotation,
  FileDiffLoadedFiles,
  FileDiffMetadata,
  PostRenderPhase,
  SelectedLineRange,
  VirtualFileMetrics,
} from '@pierre/diffs';
import { CodeView, EditProvider, type CodeViewAnnotationArgs, type CodeViewHandle, useStableCallback, useWorkerPool } from '@pierre/diffs/react';
import type { DiffTokenEventBaseProps } from '@pierre/diffs';
import type {
  CodeAnnotation,
  CodeAnnotationType,
  ConventionalDecoration,
  ConventionalLabel,
  DiffAnnotationMetadata,
  ImageAttachment,
  TokenAnnotationMeta,
} from '@plannotator/ui/types';
import { CommentPopover } from '@plannotator/ui/components/CommentPopover';
import { usePierreTheme } from '../hooks/usePierreTheme';
import { useIsWorkerPoolReadyOrDisabled, useWorkerPoolThemeSync } from '../workerPool';
import { codeViewLineOptions } from '../utils/codeViewLineOptions';
import { useConfigValue } from '@plannotator/ui/config';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import type { PowerUpConfig, PowerUpFileState, PowerUpStatus } from '../semDiff/powerUp';
import { POWER_UP_PERIOD_MS, POWER_UP_ROW, powerUpCss } from '../semDiff/powerUpCss';
import type { SemanticFileState } from '../semDiff/semanticFileState';
import { heldOldLines, openHeldFolds as openFoldsHolding, semanticFileDiff } from '../semDiff/semanticDrawing';
import { semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';
import { guardSemanticDrawing, itemIdOf, itemInstance } from '../semDiff/guardSemanticDrawing';
import type { DiffFile, AnnotationScrollTarget } from '../types';
import type { MarkdownFileView } from '../utils/markdownPreview';
import { buildFileTree, getVisualFileOrder } from '../utils/buildFileTree';
import { keepArrowClicks } from '../utils/keepArrowClicks';
import { joinReading, type Reading } from '../utils/readingEngaged';
import { holdScrollLength, type LengthHold } from '../utils/holdScrollLength';
import { scrollWithPage, type PageScroll } from '../utils/scrollWithPage';
import { keepPlace, lineAtTop, type WholeFilePlace } from '../utils/wholeFileKeepsPlace';
import { holdPagePlace } from '@plannotator/guide-viewer/pagePlace';
import { newLineOf } from '../utils/newLineOf';
import { fileKind } from '@plannotator/core/file-kind';
import { packageFileKind } from '@plannotator/core/package-changes';
import { getFileKindOrder } from '../utils/fileKindTree';
import { buildCodeNavRequest } from '../utils/buildCodeNavRequest';
import { getDiffSelection, getLineNumberFromNode, getSideFromNode, snapshotDiffSelection, rangeForGutterClick, type DiffSelectionSnapshot } from '../utils/diffSelection';
import { isContentConsistentWithPatch } from '../utils/patchConsistency';
import { isLineRangeInPatch } from '../utils/patchParser';
import { hashString } from '../utils/hashString';
import {
  resolveLineSelectionBehavior,
  type LineSelectionSource,
} from '../utils/lineSelectionBehavior';
import {
  changeJumpDirection,
  findChangeElement,
  listDiffChanges,
  placementOf,
  placeUnrendered,
  readingLineFor,
  renderedUnifiedRange,
  resolveChangeJump,
  type ChangePlacement,
  type DiffChange,
} from '../utils/changeNavigation';
import { isContentlessBinaryPatch, isImagePreviewCandidate, isOversizedReviewStubPatch, parseLfsPointerDiff } from '@plannotator/shared/diff-paths';
import { OversizedFileNotice } from './OversizedFileNotice';
import { ToolbarHost, type ToolbarHostHandle } from './ToolbarHost';
import type { DiffSelectionActions } from './SelectionChooser';
import { FileHeader } from './FileHeader';
import { createKeptWholeFiles, warmsUpAtRest, wholeFileLines, type WholeFileText } from '../utils/wholeFileText';
import { loadReviewFileContents } from '../utils/loadReviewFileContents';
import { collectHeaderHeightHints, headerHeightFor, type HeaderHeightHint } from '../utils/headerHeightHints';
import { ReviewStateProvider, useReviewStateOptional, type ReviewState } from '../dock/ReviewStateContext';
import { DiffBottomBar } from './DiffBottomBar';
import { hasFirstCodePainted, markFirstCodePainted } from '../utils/firstCodePaint';
import { BinaryFileNotice } from './BinaryFileNotice';
import { ChangeNotice } from './ChangeNotice';
import { changeNotice } from '../utils/changeNotice';
import { GeneratedFileNotice } from './GeneratedFileNotice';
import { EditSessionHud } from './EditSessionHud';
import { FileCommentBanner } from './FileCommentBanner';
import { annotationMatchesPrScope, isFileScopedAnnotation, lineRangeForAnnotation } from '../utils/annotationScope';
import { openInLineForDiff } from '../utils/openInLine';
import { useEditSession } from '../edit/useEditSession';
import type { EditSelectionAnnotationRequest, EditSelectionComment } from '../edit/useEditSession';
import type { SuggestionHunk } from '../edit/deriveSuggestions';
import { lineAnnotationMetadata } from '../utils/annotationDisplay';
import { InlineAnnotation } from './InlineAnnotation';
import { InlineAIMarker } from './InlineAIMarker';
import {
  hostFileNoteSignatures,
  hostLineNoteSignatures,
  NO_HOST_FILE_NOTES,
  NO_HOST_LINE_NOTES,
  projectHostLineNotes,
  type HostFileNote,
  type HostLineNote,
} from './hostLineNotes';
import { dropHostLineMarks, HOST_LINE_MARKS_CSS, keepHostLineMarks, NO_HOST_LINE_MARKS, type HostLineMark, type OnHostLineMark } from './hostLineMarks';
import { applyFileLanguageFixes } from '../utils/highlightLanguage';
import type { AIChatEntry } from '../hooks/useAIChat';
import type { ReviewSearchMatch } from '../utils/reviewSearch';
import { semanticMinimapNotes, type SemanticMinimapNote } from '../semDiff/semanticMinimapNotes';
import type { SemanticDiffOperation } from '@plannotator/sem-jiff';
import {
  applyItemSearchHighlights,
  clearItemSearchHighlights,
  swapActiveSearchHighlight,
} from '../utils/reviewSearchHighlight';

// Pierre picks each file's grammar from its name when the file renders.
applyFileLanguageFixes();

/** The left panel's file order the all-files surface follows. */
export type AllFilesOrder = 'tree' | 'kind' | 'list';

/**
 * AllFilesCodeView (migration phases P1 + P2 + P3 + P4)
 *
 * Renders every changed file through ONE Pierre `CodeView` inside a single
 * scroll container. This IS the all-files surface — the legacy per-file
 * `FileDiff` list (`AllFilesDiffView` + `LazyFileDiff`) and its
 * `allFilesCodeView` config flag were deleted once the migration completed.
 *
 * P1 established the static, uncontrolled `initialItems` skeleton. P2 locked
 * down item identity and routed navigation + line selection through CodeView's
 * own APIs. P3 moved collapse + the full Plannotator FileHeader INTO CodeView
 * via the `renderCustomHeader` render slot.
 *
 * P4 (this phase) routes annotations through CodeView item state:
 *
 *  - CodeView is typed with `<DiffAnnotationMetadata>` so each diff item's
 *    `annotations: DiffLineAnnotation<DiffAnnotationMetadata>[]` and
 *    `renderAnnotation(annotation, fileDiff, item)` are fully typed.
 *  - Annotations are grouped per file (the same projection AllFilesDiffView
 *    builds: side 'additions'/'deletions', lineNumber = ann.lineEnd, metadata =
 *    DiffAnnotationMetadata) and seeded onto each item at build time. When the
 *    `annotations` prop changes we rebuild ONLY the affected items' annotation
 *    arrays, bump `item.version`, and call `viewer.updateItem(item)` — so a
 *    single annotation add/edit/delete re-renders just its owning file.
 *  - `renderAnnotation` renders the existing `InlineAnnotation` from
 *    `annotation.metadata`, routing onSelect/onEdit/onDelete by the OWNING item
 *    (no active-file side channel). Edit routes through the ToolbarHost handle.
 *  - Selecting an annotation in the sidebar expands its owning file
 *    (item.collapsed=false + version bump + updateItem) and
 *    `scrollTo({ type: 'item' | 'range' })` to it.
 *  - The annotation toolbar already flows through CodeView's
 *    `onGutterUtilityClick` / `onLineSelectionEnd` callbacks (P2): file identity
 *    comes from `context.item.id`, and ToolbarHost is fed that file's patch so
 *    original-code extraction reads the correct file. Drafts-by-file/range and
 *    AI markers are preserved by ToolbarHost/useAnnotationToolbar unchanged.
 *
 * P6 (this phase) makes search work over CodeView's recycled DOM:
 *
 *  - The raw-patch search INDEX is unchanged (App still owns useReviewSearch).
 *    Only DOM application + navigation move here for the all-files surface.
 *  - Navigation: when an active match changes, expand its owning file (if
 *    collapsed) and `viewer.scrollTo({ type: 'line', id, lineNumber, side })` so
 *    the line lands in view — robust against virtualization (no DOM dependency).
 *  - Highlighting survives element recycling by re-applying `<mark>` per ITEM via
 *    `onPostRender`: on mount/update we (re)apply that item's matches; on unmount
 *    we clear its marks. CodeView reuses item elements from a pool, so a one-shot
 *    mutation would stick to a reused row or vanish — re-applying on every render
 *    keeps marks correct after scrolling far enough to recycle. A separate effect
 *    re-applies across all currently-rendered items when the query/matches change
 *    (no render is otherwise triggered), and an O(1) effect swaps just the active
 *    match's styling when stepping between matches.
 *
 * P7 finished the edges that made CodeView the sole all-files renderer:
 *
 *  - No center split dragger: the legacy all-files view never had one, and a
 *    single global drag line across every file is noise on files where a
 *    split is meaningless (new/deleted files). Split columns use Pierre's
 *    default even 1fr/1fr layout; the single-file DiffViewer keeps its
 *    per-file dragger.
 *  - Token code navigation: Cmd/Ctrl-click a token routes through
 *    `onCodeNavRequest` (parity with the single-file DiffViewer and the legacy
 *    all-files view), with the `pn-token-nav` affordance. The hover-only
 *    `pn-token-hover` class is painted here too, but only when a hover handler
 *    is wired: a read-only or portable host passes none and gets neither
 *    class. File identity comes from the CodeView callback context's owning
 *    item, never an active-file side channel.
 *  - Safari scroll guardian: NOT carried forward. The old DiffViewer guardian
 *    targeted the OverlayScrollbars viewport wrapping many separate FileDiff
 *    shadow nodes and restored scrollTop on a ">200 -> 0" jump heuristic.
 *    CodeView owns its own scroll model and deliberately rebases its DOM
 *    scrollTop, so that heuristic would fight Pierre. CodeView therefore keeps
 *    its native bounded scroll viewport on every form factor. A page-scroll
 *    proxy was physically rejected on iPhone because the document could outrun
 *    Pierre's virtual window and expose a large blank tail.
 *
 * The worker pool remains a later phase.
 *
 * EXPERIMENTAL edit-to-suggestion (flag-gated, default OFF): the plain
 * all-files panel can opt into Pierre's experimental edit mode. One file at a
 * time enters an in-place editor (lazy-loaded chunk); on completion the net
 * change is diffed against the pre-session content and becomes ordinary
 * suggestion annotations. The item's pristine FileDiffMetadata is deep-cloned
 * before the session and restored (version bump + updateItem) when it ends,
 * because Pierre's editor mutates the metadata in place. See
 * ../edit/useEditSession.ts and ../edit/pierreEditAdapter.ts.
 */
export interface AllFilesLineTarget {
  path: string;
  range: SelectedLineRange;
  token: number;
}

export interface AllFilesCodeViewProps {
  files: DiffFile[];
  diffStyle: 'split' | 'unified';
  diffOverflow?: 'scroll' | 'wrap';
  diffIndicators?: 'bars' | 'classic' | 'none';
  lineDiffType?: 'word-alt' | 'word' | 'char' | 'none';
  disableLineNumbers?: boolean;
  disableBackground?: boolean;
  expandUnchanged?: boolean;
  /** 'simple': no "N unmodified lines" row between hunks, for code that isn't a change. */
  hunkSeparators?: 'line-info' | 'simple';
  fontFamily?: string;
  fontSize?: string;
  // Annotation state (P4). Mirrors AllFilesDiffView's annotation surface so
  // line annotations render through CodeView item state.
  annotations: CodeAnnotation[];
  /** What the host draws itself under lines (hostLineNotes.ts): read-only, never annotations, above them on a shared
   *  line. Absent: none, as before. */
  hostLineNotes?: readonly HostLineNote[];
  /** What the host draws itself about a whole file (hostLineNotes.ts): in the file's header, under its path, above its
   *  first lines and the person's own file comments; read-only, never annotations. Absent: none, as before. */
  hostFileNotes?: readonly HostFileNote[];
  /** The host's marks at the right edge of lines (hostLineMarks.ts): a button at each marked line's end, never over
   *  code. Only a view of one file draws them. Absent: none, as before. */
  hostLineMarks?: readonly HostLineMark[];
  /** Hears the marks: hover, keyboard focus, a press (hostLineMarks.ts). */
  onHostLineMark?: OnHostLineMark;
  selectedAnnotationId: string | null;
  scrollTargetAnnotation: AnnotationScrollTarget | null;
  lineTarget?: AllFilesLineTarget | null;
  powerUp?: PowerUpConfig | null;
  onPowerUpStatus?: (status: PowerUpStatus) => void;
  pendingSelection: SelectedLineRange | null;
  reviewBase?: string;
  reviewSnapshotId?: string;
  semDiffClient?: SemDiffClient | null;
  /** Each file's "Show in the diff" switch, shared with the file's own tab (semDiff/semanticChoices.ts). Absent: this view's own. */
  semanticChoices?: SemanticChoices;
  /** False when there is no source behind the diff to expand into (static
   *  patch review): the augmentation stage completes as a no-op instead of
   *  firing a /api/file-content request the server answers 400. */
  contextExpansionAvailable?: boolean;
  /**
   * Where a host with no review server reads a file's whole text from, for a
   * view of one file. It replaces the `/api/file-content` request, and it is
   * asked only when a person opens an arrow (or a comment on a closed line is
   * revealed): a diff nobody opens costs no read and no tokenizing of a whole
   * file. Null, a side left null, or text that no longer fits the patch takes
   * the arrows away and leaves the file as the patch shows it. Absent: as before.
   */
  fetchFileContent?: (file: DiffFile, signal: AbortSignal, how?: { background?: boolean }) => Promise<{ oldContent: string | null; newContent: string | null } | null>;
  /**
   * Before/After image preview for a hunkless image chunk (#1598), rendered in
   * place of the binary notice. A render prop rather than a flag so the
   * preview (and its fetches) never enter hosts that leave it unset: the
   * guide chain and the read-only guides.show viewer keep the plain notice.
   */
  renderImagePreview?: (args: {
    file: DiffFile;
    /** The notice to show when the server cannot display the file. */
    fallback: React.ReactNode;
    /** The notice to show when every side is over the byte cap. */
    tooLargeFallback?: React.ReactNode;
    onHeightChange: () => void;
    /** Set for a Git LFS pointer change: the preview reports whether it shows
     *  images (`true`, pointer hunks hidden) or fell back (`false`, they return). */
    onPreviewChange?: (shown: boolean) => void;
  }) => React.ReactNode;
  lfsImagePreviewAvailable?: boolean;
  /** Git LFS image files known to have no side in the local cache: drawn as their pointer diff from the start. */
  lfsFallbackPaths?: ReadonlySet<string>;
  /**
   * Package changes under a package.json or lockfile header. A render prop
   * like `renderImagePreview`, so read-only hosts (the guide chain,
   * guides.show) that leave it unset never fetch or draw it.
   */
  renderPackageChanges?: (args: { file: DiffFile; onHeightChange: () => void }) => React.ReactNode;
  renderImageViewControl?: (args: { file: DiffFile; iconOnly: boolean; touch: boolean }) => React.ReactNode;
  headerHeightHint?: HeaderHeightHint;
  /** Files whose hint is a loading stand-in (their picture sizes are still to come): what such a card measured outranks the hint that replaces it. */
  provisionalHintPaths?: ReadonlySet<string>;
  /**
   * Rendered Markdown previews. A previewed Markdown file shows its card in
   * the header slot (measured like an image preview) and its item's diff is
   * swapped for a hunkless one, so no rows draw under it; Source swaps the
   * real diff back. Absent (the guide chain, guides.show): no preview at all.
   */
  markdownPreview?: {
    previewedPaths: ReadonlySet<string>;
    isPreviewable: (file: DiffFile) => boolean;
    /** Navigation needs a view for a file (a search hit: Source; a comment
     *  made in a rendered view: that view). */
    show: (filePath: string, view: MarkdownFileView) => void;
    /** The file's Source / Changes / Read control, drawn in its header. */
    renderViewControl: (args: { file: DiffFile; iconOnly: boolean; touch: boolean }) => React.ReactNode;
    /** The file the edit session holds (null when none): its view must not change mid-edit. */
    onEditingFileChange?: (filePath: string | null) => void;
    /**
     * Registers how to find the Markdown file a view key should act on: the
     * file holding focus or under the pointer, else the top-most Markdown
     * file in view (never the last file just because the list fits).
     */
    registerViewTarget?: (resolve: (() => string | null) | null) => void;
    render: (args: { file: DiffFile; onHeightChange: () => void }) => React.ReactNode;
  };
  /** Compact coarse-pointer shell. Adjusts custom-header chrome and Pierre's
   * matching virtualization metric without changing desktop geometry. */
  compactTouchLayout?: boolean;
  // Annotation / toolbar wiring (P2). Mirrors AllFilesDiffView's surface so the
  // toolbar opens against the file CodeView reports for a selection.
  onLineSelection: (range: SelectedLineRange | null) => void;
  onAddAnnotationForFile: (
    filePath: string,
    type: CodeAnnotationType,
    text?: string,
    suggestedCode?: string,
    originalCode?: string,
    conventionalLabel?: ConventionalLabel,
    decorations?: ConventionalDecoration[],
    tokenMeta?: TokenAnnotationMeta,
  ) => void;
  onEditAnnotation: (
    id: string,
    text?: string,
    suggestedCode?: string,
    originalCode?: string,
    conventionalLabel?: ConventionalLabel | null,
    decorations?: ConventionalDecoration[],
  ) => void;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onExplainAnnotation?: (id: string) => void;
  agentFindingSources?: ReadonlySet<string>;
  // Header actions (P3). Mirror AllFilesDiffView's header surface.
  /** A file's comment box: its words and what was attached (pictures, files). */
  onAddFileCommentForFile?: (filePath: string, text: string, images?: ImageAttachment[]) => void;
  viewedFiles?: Set<string>;
  onToggleViewed?: (filePath: string) => void;
  /** Chrome preference (#1277): false hides the header Viewed buttons; the `v`
   *  shortcut and viewed state are unaffected. */
  showViewedControls?: boolean;
  stagedFiles?: Set<string>;
  onStage?: (filePath: string) => void;
  canStageFiles?: boolean;
  /** Same preference for the header Git Add buttons (`a` shortcut still works). */
  showStageControls?: boolean;
  /** Per-file staging gate — false for committed files in since-base mode. The
   * All-files surface lists committed files too, so mode-level canStageFiles is
   * not enough; without this the `a` shortcut / header would `git add` a
   * committed file (a no-op that still flips local staged/viewed state). */
  canStagePath?: (filePath: string) => boolean;
  stagingFile?: string | null;
  stageError?: string | null;
  /** Repo-relative paths marked `linguist-generated` in `.gitattributes`
   * (#1317). Their diffs SEED collapsed (GitHub-style) and their headers show
   * a "generated" tag. Presentation-only: the diff data is fully present, so
   * annotations, search, and augmentation behave normally once expanded. */
  generatedFiles?: Set<string>;
  /** Generated files the user explicitly expanded — session-local state the
   * OWNER keeps (outside this component) so expansion survives remounts and
   * fileSetKey re-seeds. Read at item-seed time via ref so expanding never
   * rebuilds the identity or remounts CodeView. */
  expandedGeneratedFiles?: Set<string>;
  /** Report a generated file's collapse change so the owner can maintain
   * expandedGeneratedFiles. Fires only for paths in generatedFiles. */
  onGeneratedFileCollapsedChange?: (filePath: string, collapsed: boolean) => void;
  prUrl?: string;
  prDiffScope?: string;
  // Search (P6). The raw-patch index lives in App (useReviewSearch); these feed
  // the per-item <mark> application + scrollTo navigation over the recycled DOM.
  searchQuery?: string;
  searchMatches?: ReviewSearchMatch[];
  activeSearchMatchId?: string | null;
  activeSearchMatch?: ReviewSearchMatch | null;
  // Token code navigation (P7). Cmd/Ctrl-click a token resolves symbol defs/refs.
  onCodeNavRequest?: (request: import('@plannotator/shared/code-nav').CodeNavRequest) => void;
  /**
   * Token hover cards. Absent (the default) means the feature is not wired at
   * all. Deliberately raw: the view reports the token event and its file, and
   * the caller decides what a hoverable symbol is. Stitching a fragmented
   * identifier is app-only work, and this component is also compiled into the
   * read-only portable guide viewer, which passes neither handler.
   *
   * Return `false` when the token is not a symbol a card can open for (a
   * comment, punctuation, a keyword): the view then paints no hover underline
   * or hand cursor on it.
   */
  onTokenHoverEnter?: (props: DiffTokenEventBaseProps, filePath: string) => boolean | void;
  onTokenHoverLeave?: () => void;
  /** The token under the pointer, and the last one clicked: where code
   *  review's F12 looks. The portable viewer passes none. */
  onTokenTarget?: (kind: 'enter' | 'leave' | 'click', props: DiffTokenEventBaseProps, filePath: string) => void;
  // File-tree active-file highlight follows scroll. The second argument
  // reports whether the newly active item is COLLAPSED, which auto-mark-viewed
  // needs (a folded card shows no content, so time parked on it is not
  // reading time). Optional and additive — existing one-argument handlers are
  // unaffected.
  onVisibleFileChange?: (filePath: string | null, info?: { collapsed: boolean }) => void;
  /**
   * Auto-mark-viewed: the reader MOVED ON from `filePath`. Fired on a downward
   * active-file transition once the passed file's successor has reached the
   * viewport top (so the file genuinely scrolled out above rather than merely
   * losing the active race), and on every at-bottom tick for the final file,
   * which can never scroll out above. Collapsed items never fire.
   *
   * Optional: without it this component behaves exactly as before.
   */
  onFileScrolledPast?: (filePath: string) => void;
  /** Tokenized request to reveal a file through CodeView's own item navigation.
   *  Guided Review uses this for outline chips, sidebar/AI jumps and `code:`
   *  links. The token lets repeated requests for the same path fire again;
   *  `lines` (new side, 1-based) scroll to and flash those lines instead of
   *  the file's top. */
  fileScrollTarget?: { filePath: string; token: number; lines?: { start: number; end: number } } | null;
  // Which left panel drives the item order: 'tree' (folders-first visual
  // order), 'kind' (the tree split into Code / Tests / Generated blocks) or
  // 'list' (files array verbatim — the sections view's order).
  fileOrder?: AllFilesOrder;
  // Collapse-all lives in the dock tab strip: register the toggle handler and
  // mirror the collapsed flag so the header button can drive/reflect it.
  registerCollapseAllToggle?: (toggle: (() => void) | null) => void;
  onAllCollapsedChange?: (collapsed: boolean) => void;
  /** The person pressed Collapse all / Expand all: `collapsed` is what the
   *  press did (never called for a reseed or a single file's toggle). */
  onCollapseAllPressed?: (collapsed: boolean) => void;
  /** Seed every file collapsed (commit diffs open as a folded overview under
   * the commit-description header). The collapse-all toggle still works. */
  defaultCollapsed?: boolean;
  /** Guide-only seed captured once for this component mount. Local collapse
   * changes therefore do not alter CodeView's key; a true outer remount captures
   * the shell's latest value. */
  mountCollapsed?: boolean;
  /** Restore an inner CodeView position after an outer virtualized shell remounts. */
  initialScrollPosition?: number;
  /** Persist the current inner CodeView position outside this component. */
  onScrollPositionChange?: (position: number) => void;
  /** Report collapse changes so an outer shell can preserve them across remounts. */
  onFileCollapsedChange?: (filePath: string, collapsed: boolean) => void;
  /** Content rendered ABOVE the first file, inside the scroller — it scrolls
   * away with the diff (not pinned). Implemented as layout.paddingTop +
   * a portal into CodeView's scroll container, since CodeView owns both the
   * scroller and the virtualized items. */
  leadingContent?: React.ReactNode;
  minimap?: boolean;
  minimapMarks?: readonly MinimapNote[];
  // Only handle [/]/z/v/a/c/x keyboard nav when this surface is the active panel.
  isActive?: boolean;
  // AI props (optional — surfaced into the toolbar). File-aware variants: this
  // surface owns which file the selection lives in (activeFilePath), so the
  // index-based onAskAI/aiHistoryForSelection (which resolve the file from the
  // single-file panel's focus) must not be used here.
  aiAvailable?: boolean;
  onAskAIForFile?: (filePath: string, question: string) => void;
  isAILoading?: boolean;
  onViewAIResponse?: (questionId?: string) => void;
  /** Line-scoped questions rendered as inline sparkle markers. */
  aiMessages?: AIChatEntry[];
  /**
   * A host's context notes (the Inbox's code review): an agent's words on lines, drawn under their last line by
   * `renderContextNote`, as line annotations of their own (`context-note`), never as comments. Absent: nothing changes.
   */
  contextNotes?: readonly ContextNoteAnchor[];
  /** Draws one context note by its id. Without it, `contextNotes` draws nothing. */
  renderContextNote?: (id: string) => React.ReactNode;
  onClickAIMarker?: (questionId: string) => void;
  getAIHistoryForFile?: (filePath: string) => AIChatEntry[];
  /** Let wheel/touch gestures continue into a containing page when this nested
   * viewer reaches either vertical boundary. Guided Review file cards opt in. */
  allowScrollChaining?: boolean;
  /**
   * The height (px) the scroller's content needs: Pierre's virtual list (every
   * file at its laid-out height) plus its edge padding. Reported when it
   * changes, so a host that sizes the viewer can fit it to its content (the
   * Inbox's PR page: a file box as tall as its lines). Absent: nothing measured.
   */
  onContentHeightChange?: (height: number) => void;
  /** No scroller of its own: as tall as its content, windowed and sticky against the page's scroller. Read once, at mount. */
  scrollsWithPage?: boolean;
  /**
   * Files that sit flush, a header's own hairline the only seam (the Inbox's PR page, one file per viewer that scrolls
   * with the page). Every list counts no spacing around a hunk separator (#2713). Here a file whose whole text is not
   * read yet draws no row after its last hunk (neither "More unchanged context may be available" nor "N unmodified
   * lines"), and gives back the room it is laid out in, so the next file's header sits right under the last code row,
   * as in the code review app; once the text is read (an arrow above it), what is left below shows as "N unmodified
   * lines". The header draws its hairline whether stuck or not.
   */
  flushFiles?: boolean;
  /** A narrow header keeps the folder before the name (FileHeader `keepsFolder`). */
  headerKeepsFolder?: boolean;
  /**
   * Portable / read-only host (the exported Guided Review viewer): no line or
   * gutter selection, no annotation toolbar or comment popovers, no global
   * keyboard shortcuts, no /api/file-content augmentation, no open-in
   * affordance. Everything the diff LOOKS like is unchanged — this only turns
   * off surfaces that require the review server or mutate review state.
   * See adr/decisions/007-portable-guided-reviews-20260815.md (D2, D4).
   */
  readOnly?: boolean;
  /**
   * A host with no review server that still takes line comments (the Inbox's
   * guide reader): line and range selection, the comment toolbar and the
   * inline comments work as in the app, while the keyboard shortcuts and the
   * header's open-in affordance stay off as for `readOnly`. Ignored when
   * `readOnly` is set.
   */
  commentOnly?: boolean;
  /** A host's own "Open in" for a file's header (the Inbox's). Absent: none beyond the app's own. */
  fileOpenIn?: (filePath: string) => React.ReactNode;
  /**
   * Selected lines can only be asked about (the VS Code Guide tab, where
   * there are no comments): with `commentOnly` and `aiAvailable`, the
   * selection toolbar opens on its Ask box. Ignored without `aiAvailable`.
   */
  askOnly?: boolean;
  /**
   * A host's choices for selected lines before the comment box (the Inbox's
   * code review: Comment · Ask). Absent: a selection opens the
   * comment box at once, as always.
   */
  selectionActions?: DiffSelectionActions;
  /** EXPERIMENTAL flag-gated edit-to-suggestion mode. Only the plain all-files
   * dock panel passes this — Guided Review surfaces deliberately do NOT (the
   * GuideViewportManager drops CodeViews that leave its outer window, which would
   * destroy an active editor's state; scoping edit mode to this surface is the
   * simple safe v1 choice). When absent/false, no edit UI renders and no
   * editor is ever constructed (code-split hosts also never fetch the editor
   * chunk; the single-file build inlines it, functionally inert). */
  enableEditSuggestions?: boolean;
  /** Sink for suggestions derived from a completed edit session. Required for
   * edit mode to activate. */
  onAddSuggestionsForFile?: (filePath: string, hunks: SuggestionHunk[]) => void;
  /** Sink for a comment authored through the edit session's Selection Action
   * ("Make annotation"): a line-scoped comment anchored to PRISTINE new-side
   * lines snapshotted at selection time (see edit/selectionAnchor.ts). */
  onAddEditorCommentForFile?: (filePath: string, comment: EditSelectionComment) => void;
}

/** Where a host's context note sits: its file, side and lines (it draws under `lineEnd`); in its own module. */
export type { ContextNoteAnchor } from '../utils/contextNoteAnchor';

/** A file's context notes as line annotations of their own kind (never `CodeAnnotation`s: no comment chrome, no count). */
export function projectFileContextNotes(
  notes: readonly ContextNoteAnchor[],
  filePath: string,
): DiffLineAnnotation<DiffAnnotationMetadata>[] {
  return notes
    .filter((note) => note.filePath === filePath)
    .map((note) => ({
      side: note.side === 'new' ? ('additions' as const) : ('deletions' as const),
      lineNumber: note.lineEnd,
      metadata: {
        annotationId: `context-note:${note.id}`,
        type: 'comment' as CodeAnnotationType,
        kind: 'context-note' as const,
        contextNoteId: note.id,
      },
    }));
}

// Diffshub-style stable path-based id allocation. Plannotator's file list is
// normally one entry per (new) path, so ids are identity (id === path) in the
// common case. Pathological patches (e.g. a delete + re-add of the same path,
// or repeated paths) would otherwise collapse two files onto one CodeView item,
// breaking selection/scroll identity — so a per-base suffix disambiguates them
// while still keeping filePath <-> itemId maps for constant-time lookups.
interface ItemIdentity {
  items: CodeViewItem<DiffAnnotationMetadata>[];
  /** Maps a file path to the CodeView item id that owns it. */
  filePathToItemId: Map<string, string>;
  /** Maps a file path to ALL item ids rendering it (duplicate display paths
   * produce twins; updates keyed by path must fan out to every twin). */
  filePathToItemIds: Map<string, string[]>;
  /** Maps a CodeView item id back to the originating file path. */
  itemIdToFilePath: Map<string, string>;
  /** Maps a CodeView item id to its originating DiffFile. Keyed by the unique
   * item id (not path) so duplicate display paths resolve to the correct file. */
  itemIdToFile: Map<string, DiffFile>;
}

// The first rendered line of a file's diff, used to anchor file-scoped comments.
// Pierre suppresses the header-prefix slot whenever a custom header is present
// (renderDiffChildren makes them mutually exclusive), so file comments can't
// live "between header and body" — instead they ride the line-annotation slot
// Project a file's LINE annotations into Pierre's DiffLineAnnotation shape (side,
// lineNumber = lineEnd, metadata = DiffAnnotationMetadata). File-scoped comments
// are deliberately excluded — they render in the file header (renderCustomHeader),
// not the gutter (see fileCommentsByPath).
export function projectFileAIMarkers(
  aiMessages: AIChatEntry[],
  filePath: string,
): DiffLineAnnotation<DiffAnnotationMetadata>[] {
  return aiMessages
    .filter(
      ({ question }) =>
        question.filePath === filePath &&
        question.lineStart != null &&
        question.lineEnd != null,
    )
    .map(({ question, response }) => ({
      side: question.side === 'new' ? ('additions' as const) : ('deletions' as const),
      lineNumber: question.lineEnd!,
      metadata: {
        annotationId: question.id,
        type: 'comment' as CodeAnnotationType,
        kind: 'ai-marker' as const,
        questionId: question.id,
        promptPreview: question.prompt.slice(0, 40) + (question.prompt.length > 40 ? '...' : ''),
        hasResponse: !!response.text && !response.error,
        isStreaming: response.isStreaming,
      },
    }));
}

export function projectFileAnnotations(
  annotations: CodeAnnotation[],
  aiMessages: AIChatEntry[],
  filePath: string,
  prUrl: string | undefined,
  prDiffScope: string | undefined,
  contextNotes: readonly ContextNoteAnchor[] = EMPTY_CONTEXT_NOTES,
  hostLineNotes: readonly HostLineNote[] = NO_HOST_LINE_NOTES,
): DiffLineAnnotation<DiffAnnotationMetadata>[] {
  const reviewAnnotations = annotations
    .filter(
      (a) =>
        a.filePath === filePath &&
        (a.scope ?? 'line') === 'line' &&
        annotationMatchesPrScope(a, prUrl, prDiffScope),
    )
    .map((ann) => ({
      side: ann.side === 'new' ? ('additions' as const) : ('deletions' as const),
      lineNumber: ann.lineEnd,
      metadata: lineAnnotationMetadata(ann),
    }));
  // The host's notes first: on a line with both, what others said reads above the person's own comment.
  const markers = projectFileAIMarkers(aiMessages, filePath);
  const hostNotes = projectHostLineNotes(hostLineNotes, filePath);
  // No context notes: the same array as before context notes existed.
  if (contextNotes.length === 0) return [...hostNotes, ...reviewAnnotations, ...markers];
  return [...hostNotes, ...projectFileContextNotes(contextNotes, filePath), ...reviewAnnotations, ...markers];
}

function buildItemIdentity(
  files: DiffFile[],
  visualOrder: number[],
  annotations: CodeAnnotation[],
  aiMessages: AIChatEntry[],
  prUrl: string | undefined,
  prDiffScope: string | undefined,
  patchHashes: string[],
  seedCollapsed: boolean,
  generatedFiles: Set<string> | undefined,
  expandedGeneratedFiles: Set<string> | undefined,
  contextNotes: readonly ContextNoteAnchor[] = EMPTY_CONTEXT_NOTES,
  hostLineNotes: readonly HostLineNote[] = NO_HOST_LINE_NOTES,
): ItemIdentity {
  const items: CodeViewItem<DiffAnnotationMetadata>[] = [];
  const filePathToItemId = new Map<string, string>();
  const filePathToItemIds = new Map<string, string[]>();
  const itemIdToFilePath = new Map<string, string>();
  const itemIdToFile = new Map<string, DiffFile>();
  const usedIds = new Set<string>();
  const nextSuffixByBase = new Map<string, number>();

  const allocateId = (path: string): string => {
    if (!usedIds.has(path)) {
      usedIds.add(path);
      return path;
    }
    let suffix = nextSuffixByBase.get(path) ?? 2;
    let id = `${path}?${suffix}`;
    while (usedIds.has(id)) {
      suffix++;
      id = `${path}?${suffix}`;
    }
    nextSuffixByBase.set(path, suffix + 1);
    usedIds.add(id);
    return id;
  };

  for (const index of visualOrder) {
    const file = files[index];
    if (!file) continue;
    // getSingularPatch throws when a patch doesn't parse to exactly one file.
    // The legacy per-file surface isolated such failures to one FileDiff; here
    // one bad patch must not take down the whole all-files surface — skip the
    // file (it remains reachable via the tree / single-file panel).
    let fileDiff: FileDiffMetadata;
    try {
      fileDiff = getSingularPatch(withBlankContextPrefixes(file.patch));
    } catch (err) {
      console.warn(`AllFilesCodeView: skipping unparseable patch for ${file.path}`, err);
      continue;
    }
    const id = allocateId(file.path);
    // cacheKey seeds worker highlighting (a later phase), whose cache is a
    // singleton that SURVIVES fileSetKey remounts — so the key must be unique
    // per item (duplicate display paths) AND per diff content (the same path
    // across a base/whitespace/PR switch carries different contents). The
    // content hash is the same one fileSetKey uses.
    fileDiff.cacheKey = `${id}#${patchHashes[index] ?? ''}`;
    // Seed annotations at build time so the first render (and any remount via
    // fileSetKey) already paints existing annotations without an extra update.
    const fileAnnotations = projectFileAnnotations(annotations, aiMessages, file.path, prUrl, prDiffScope, contextNotes, hostLineNotes);
    // Generated files (#1317) seed collapsed like GitHub's diff view, unless
    // the user already expanded them this session. A view-state seed only —
    // the item carries the full fileDiff either way.
    const seedFileCollapsed = seedCollapsed
      || (generatedFiles?.has(file.path) === true && expandedGeneratedFiles?.has(file.path) !== true);
    items.push({
      id,
      type: 'diff',
      fileDiff,
      version: 0,
      annotations: fileAnnotations,
      ...(seedFileCollapsed && { collapsed: true }),
    });
    // First occurrence of a path wins the canonical lookup so the file tree
    // (keyed by path) navigates to the primary item for that path.
    if (!filePathToItemId.has(file.path)) {
      filePathToItemId.set(file.path, id);
    }
    const twins = filePathToItemIds.get(file.path);
    if (twins) twins.push(id);
    else filePathToItemIds.set(file.path, [id]);
    itemIdToFilePath.set(id, file.path);
    itemIdToFile.set(id, file);
  }

  return { items, filePathToItemId, filePathToItemIds, itemIdToFilePath, itemIdToFile };
}

/**
 * The diff a previewed Markdown file's item carries: the same file with no
 * hunks, so Pierre draws nothing under the header slot that holds the
 * preview. A distinct cacheKey keeps highlight caches apart.
 */
function reviewStateMatchesIgnoringFocus(previous: ReviewState | null, next: ReviewState | null): boolean {
  if (previous === next) return true;
  if (previous == null || next == null) return false;
  const keys = Object.keys(next) as (keyof ReviewState)[];
  if (keys.length !== Object.keys(previous).length) return false;
  return keys.every((key) => key === 'focusedFileIndex' || previous[key] === next[key]);
}

interface FileHeaderSlotProps {
  item: CodeViewItem<DiffAnnotationMetadata>;
  version: number;
  inputs: object;
  render: (item: CodeViewItem<DiffAnnotationMetadata>, settled: boolean) => React.ReactNode;
}

const FileHeaderSlot = memo(
  function FileHeaderSlot({ item, render }: FileHeaderSlotProps) {
    const [settled, setSettled] = useState(false);
    useEffect(() => startTransition(() => setSettled(true)), []);
    return <>{render(item, settled)}</>;
  },
  (previous, next) => previous.item === next.item && previous.version === next.version && previous.inputs === next.inputs,
);

function markdownPreviewFileDiff(full: FileDiffMetadata): FileDiffMetadata {
  return {
    ...full,
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
    cacheKey: `${full.cacheKey ?? ''}#md-preview`,
  };
}

/**
 * Slack allowed when deciding a file has scrolled out ABOVE the viewport for
 * auto-mark-viewed. The active-file rule uses a +50px threshold, so a file can
 * become "not active" while a sliver of it is still on screen; this epsilon
 * keeps the pass check honest without demanding pixel-exact alignment on a
 * momentum-scrolled frame.
 */
const SCROLLED_PAST_EPSILON_PX = 8;

/** The reader's own input that can move the list (scrollbar and tree clicks are pointer presses). */
const READER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * How long the scroll a remount's restore makes belongs to the view (from the
 * moment it is issued). Short and self-ending: after it, every scroll counts
 * for Viewed as you scroll exactly as before, whatever produced it.
 */
const RESTORE_SCROLL_WINDOW_MS = 300;

/** Input types that take no typing: a key pressed on one can move the list. */
const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** Typing into a field (the file filter, a comment) is not moving the list. */
function isTextEntryTarget(event: Event): boolean {
  const target = event.composedPath()[0] ?? event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/** The one VirtualizedFileDiff method the image-header sizing needs. */
type HeaderMetricsTarget = { setMetrics(metrics?: Partial<VirtualFileMetrics>, force?: boolean): void };
const isHeaderMetricsTarget = (value: unknown): value is HeaderMetricsTarget =>
  typeof value === 'object' && value !== null && typeof (value as HeaderMetricsTarget).setMetrics === 'function';

// A file in a box as tall as its layout (`scrollsWithPage`). The box holds the padding, so the code draws what the
// layout counts; under the last row only Pierre's own room for its sideways scrollbar (itemMetrics' paddingBottom).
// The line under a header shows only while the header is stuck (browsers without scroll-state queries draw none).
const SCROLLS_WITH_PAGE_CSS = `
  [data-diffs-header] { container-type: scroll-state; container-name: sticky-header; }
  [data-expand-index] [data-separator-content] { justify-self: start; }
  :host([data-reading-whole-file]) [data-expand-button] { cursor: progress; animation: reading-whole-file 2s cubic-bezier(0.4, 0, 0.6, 1) infinite; }
  @keyframes reading-whole-file { 50% { opacity: 0.5; } }
  @media (prefers-reduced-motion: reduce) { :host([data-reading-whole-file]) [data-expand-button] { animation: none; } }
`;
const STUCK_HEADER_LINE_CSS = `
  @container sticky-header scroll-state(stuck: top) {
    [data-diffs-header]::after { content: ''; position: absolute; left: 0; bottom: -1px; width: 100%; height: 1px; background: var(--border); }
  }
`;
// Flush files (`flushFiles`): the header's own hairline is the seam, and an unread file's trailing row is not drawn
// (the viewer gives its room back, the separator's height).
const FLUSH_FILES_CSS = `
  :host([data-trailing-unread]) [data-separator][data-separator-last] { visibility: hidden; }
`;

const WARM_UP_REST_MS = 150;
const WARM_UP_STEP_MS = 120;
// How long revealing a comment on a closed line waits for its file's whole text.
const REVEAL_WAIT_MS = 30_000;
const LINE_TARGET_FLASH_MS = 1_600;
const REVEAL_ON_ARRIVAL_MS = 2_000;

const inStepRoots = new WeakSet<ShadowRoot>();

const streamRoots = new Set<ShadowRoot>();
const POWER_UP_SCROLL_REST_MS = 150;
const streamState = { scrolling: false };

function restartPowerUpStream(): void {
  for (const root of streamRoots) {
    if (!root.host.isConnected) {
      streamRoots.delete(root);
      continue;
    }
    stampPowerUpPhase(root.querySelectorAll(POWER_UP_ROW));
  }
}

function stampPowerUpPhase(rows: Iterable<Element>): void {
  const now = document.timeline.currentTime;
  const phase = `${-((typeof now === 'number' ? now : performance.now()) % POWER_UP_PERIOD_MS)}ms`;
  for (const row of rows) (row as HTMLElement).style.setProperty('--pu-phase', phase);
}

function keepPowerUpInStep(node: HTMLElement): void {
  const root = node.shadowRoot;
  if (!root || inStepRoots.has(root)) return;
  inStepRoots.add(root);
  streamRoots.add(root);
  stampPowerUpPhase(root.querySelectorAll(POWER_UP_ROW));
  new MutationObserver((records) => {
    if (streamState.scrolling) return;
    const rows: Element[] = [];
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.oldValue === null && record.target instanceof Element && record.target.matches(POWER_UP_ROW)) rows.push(record.target);
        continue;
      }
      for (const added of record.addedNodes) {
        if (!(added instanceof Element)) continue;
        if (added.matches(POWER_UP_ROW)) rows.push(added);
        if (added.firstElementChild) rows.push(...added.querySelectorAll(POWER_UP_ROW));
      }
    }
    if (rows.length > 0) stampPowerUpPhase(rows);
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-semantic-origin'] });
}

const EMPTY_AI_MESSAGES: AIChatEntry[] = [];
const EMPTY_CONTEXT_NOTES: readonly ContextNoteAnchor[] = [];
const noopAIMarkerClick = () => {};

const SCROLL_SPEED_FRESH_MS = 100;
const FRAME_MS = 16;
const SWAP_LEAD_MS = 100;

function stickyHeaderHeight(node: HTMLElement | undefined): number {
  return node?.shadowRoot?.querySelector('[data-diffs-header]')?.getBoundingClientRect().height || FILE_HEADER_HEIGHT;
}

/**
 * The diff in its own boundary: a draw that throws (a "+" on a line, the comment box under it) says so in the diff's
 * place, and the page around it stays (ui's RegionBoundary). The selection a "+" sets is the host's, above the
 * boundary: Try again clears it first, or the diff would draw it again and fail again. The words typed in the comment
 * box are not in it (the toolbar's draft store keeps them by file and lines), so they are there when the box opens again.
 */
export const AllFilesCodeView: React.FC<AllFilesCodeViewProps> = (props) => (
  <RegionBoundary name="Diff" onRetry={() => props.onLineSelection(null)}>
    <AllFilesCodeViewBody {...props} />
  </RegionBoundary>
);

const AllFilesCodeViewBody: React.FC<AllFilesCodeViewProps> = ({
  files,
  diffStyle,
  diffOverflow,
  diffIndicators,
  lineDiffType,
  disableLineNumbers,
  disableBackground,
  expandUnchanged,
  hunkSeparators = 'line-info',
  fontFamily,
  fontSize,
  annotations,
  hostLineNotes = NO_HOST_LINE_NOTES,
  hostFileNotes = NO_HOST_FILE_NOTES,
  hostLineMarks = NO_HOST_LINE_MARKS,
  onHostLineMark,
  selectedAnnotationId,
  scrollTargetAnnotation,
  lineTarget,
  powerUp,
  onPowerUpStatus,
  pendingSelection,
  reviewBase,
  reviewSnapshotId,
  semDiffClient,
  semanticChoices,
  contextExpansionAvailable = true,
  fetchFileContent,
  renderImagePreview,
  lfsImagePreviewAvailable = false,
  lfsFallbackPaths,
  renderImageViewControl,
  renderPackageChanges,
  headerHeightHint,
  provisionalHintPaths,
  markdownPreview,
  compactTouchLayout,
  onLineSelection,
  onAddAnnotationForFile,
  onEditAnnotation,
  onSelectAnnotation,
  onDeleteAnnotation,
  onExplainAnnotation,
  agentFindingSources,
  onAddFileCommentForFile,
  viewedFiles,
  onToggleViewed,
  showViewedControls = true,
  stagedFiles,
  onStage,
  canStageFiles = false,
  showStageControls = true,
  canStagePath,
  stagingFile,
  stageError,
  generatedFiles,
  expandedGeneratedFiles,
  onGeneratedFileCollapsedChange,
  prUrl,
  prDiffScope,
  searchQuery = '',
  searchMatches = [],
  activeSearchMatchId = null,
  activeSearchMatch = null,
  onCodeNavRequest,
  onTokenHoverEnter,
  onTokenHoverLeave,
  onTokenTarget,
  onVisibleFileChange,
  onFileScrolledPast,
  fileScrollTarget,
  fileOrder,
  registerCollapseAllToggle,
  onAllCollapsedChange,
  onCollapseAllPressed,
  defaultCollapsed,
  mountCollapsed,
  initialScrollPosition = 0,
  onScrollPositionChange,
  onFileCollapsedChange,
  leadingContent,
  minimap = false,
  minimapMarks,
  isActive = true,
  readOnly = false,
  commentOnly = false,
  fileOpenIn,
  selectionActions,
  askOnly = false,
  aiAvailable = false,
  onAskAIForFile,
  isAILoading = false,
  onViewAIResponse,
  aiMessages = EMPTY_AI_MESSAGES,
  contextNotes = EMPTY_CONTEXT_NOTES,
  renderContextNote,
  onClickAIMarker,
  getAIHistoryForFile,
  allowScrollChaining = false,
  onContentHeightChange,
  flushFiles = false,
  headerKeepsFolder = false,
  scrollsWithPage = false,
  enableEditSuggestions = false,
  onAddSuggestionsForFile,
  onAddEditorCommentForFile,
}) => {
  const mountCollapsedRef = useRef(mountCollapsed);
  const seedCollapsed = mountCollapsedRef.current ?? defaultCollapsed;
  const guideMount = mountCollapsedRef.current !== undefined;

  // showFileHeader: true suppresses usePierreTheme's `[data-title]` hide rule.
  // With renderCustomHeader the built-in header runs in 'custom' mode (only the
  // header-custom slot, no [data-title] element), so that rule is moot either
  // way — we keep `true` to be explicit that the built-in title is irrelevant
  // here (our FileHeader owns all header chrome).
  const separatorHeight = compactTouchLayout ? COMPACT_HUNK_SEPARATOR_HEIGHT : HUNK_SEPARATOR_HEIGHT;
  const pierreTheme = usePierreTheme({
    fontFamily,
    fontSize,
    showFileHeader: true,
    compactTouchLayout,
  });
  // Worker-pool highlighting: wait for the pool so the first tokenization
  // wave runs in workers (not a main-thread fallback), and keep the pool's
  // theme pair in step with the UI theme.
  const workerPoolReady = useIsWorkerPoolReadyOrDisabled();
  useWorkerPoolThemeSync(pierreTheme.syntaxTheme);
  const viewerRef = useRef<CodeViewHandle<DiffAnnotationMetadata> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const engagedRef = useRef(false);
  const readingRef = useRef<Reading | null>(null);
  const restoringRef = useRef(false);
  const scrollSpeedRef = useRef({ pxPerMs: 0, at: 0 });
  const engage = useCallback(() => {
    if (restoringRef.current) return;
    engagedRef.current = true;
    readingRef.current?.engage();
  }, []);
  const selectionSnapshotRef = useRef<DiffSelectionSnapshot | null>(null);
  // State mirror of the scroll container so the leading-content portal can
  // mount once CodeView has rendered it (a plain ref can't trigger that).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const scrollsWithPageRef = useRef(scrollsWithPage);
  const pageScrollRef = useRef<PageScroll | null>(null);
  const attachScrollContainer = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
    pageScrollRef.current?.undo();
    pageScrollRef.current = el && scrollsWithPageRef.current ? scrollWithPage(el) : null;
  }, []);
  // Every named jump goes through the handle; with the page as the scroller it says so first.
  const attachViewer = useCallback((viewer: CodeViewHandle<DiffAnnotationMetadata> | null) => {
    viewerRef.current =
      viewer && scrollsWithPageRef.current
        ? {
            ...viewer,
            scrollTo: (target) => {
              engage();
              pageScrollRef.current?.expectJump();
              return viewer.scrollTo(target);
            },
          }
        : viewer && {
            ...viewer,
            scrollTo: (target) => {
              engage();
              return viewer.scrollTo(target);
            },
          };
  }, [engage]);
  // Whole file's place (noted below, where the files are known), put back after CodeView has taken the change. Only a
  // place noted for the value now drawn is used, and it is used once: a render never drawn leaves nothing behind.
  const wholeFileRef = useRef<{ drawn: boolean | undefined; noted: { for: boolean | undefined; place: WholeFilePlace } | null; held: WholeFilePlace | null }>({
    drawn: expandUnchanged,
    noted: null,
    held: null,
  });
  useLayoutEffect(() => {
    const kept = wholeFileRef.current;
    const place = kept.noted && kept.noted.for === expandUnchanged ? kept.noted.place : null;
    kept.noted = null;
    kept.drawn = expandUnchanged;
    const view = viewerRef.current?.getInstance();
    const root = scrollRef.current;
    const page = pageScrollRef.current?.page;
    if (!place || !view || !root || !page) return;
    kept.held = place;
    return keepPlace(view, root, page, place, expandUnchanged === true, () => {
      if (kept.held === place) kept.held = null;
    });
  }, [expandUnchanged]);
  // Measured height of the leading content (commit description card) — becomes
  // CodeView's layout.paddingTop so the virtualized items start below it and
  // the card scrolls away with the content like normal document flow.
  const [leadingHeight, setLeadingHeight] = useState(0);
  const leadingElRef = useRef<HTMLDivElement | null>(null);
  const attachLeadingEl = useCallback((el: HTMLDivElement | null) => {
    leadingElRef.current = el;
    if (el) setLeadingHeight(el.offsetHeight);
  }, []);
  useEffect(() => {
    const el = leadingElRef.current;
    if (!el) {
      setLeadingHeight(0);
      return;
    }
    const observer = new ResizeObserver(() => setLeadingHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollEl, leadingContent]);

  // The content's height, for a host that fits the viewer to it. Pierre keeps its list element's height at the
  // virtual total (every item's laid-out height), so observing that element follows line wraps, inline comments,
  // Split/Unified and a fold without reading the rows. The list is re-found if Pierre replaces it.
  const contentHeightRef = useRef(onContentHeightChange);
  contentHeightRef.current = onContentHeightChange;
  const reportsContentHeight = !!onContentHeightChange;
  // A flush file's hidden trailing row (flushFiles, below): its room is given back, from the report as from the page.
  const [trailingUnread, setTrailingUnread] = useState(false);
  useEffect(() => {
    if (!scrollEl || !reportsContentHeight || typeof ResizeObserver === 'undefined') return;
    let last = -1;
    let list: Element | null = null;
    const report = () => {
      if (!list) return;
      const style = getComputedStyle(list);
      const height = Math.ceil((list as HTMLElement).offsetHeight + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0')) - (trailingUnread ? separatorHeight : 0);
      if (height <= 0 || height === last) return;
      last = height;
      contentHeightRef.current?.(height);
    };
    const sizes = new ResizeObserver(report);
    const bind = () => {
      const next = scrollEl.firstElementChild;
      if (next === list) return;
      if (list) sizes.unobserve(list);
      list = next;
      if (list) {
        sizes.observe(list);
        report();
      }
    };
    bind();
    const children = new MutationObserver(bind);
    children.observe(scrollEl, { childList: true });
    return () => {
      children.disconnect();
      sizes.disconnect();
    };
  }, [scrollEl, reportsContentHeight, trailingUnread]);

  const toolbarHostRef = useRef<ToolbarHostHandle>(null);

  // NOTE: no center split dragger on this surface (parity with the legacy
  // all-files view, which never had one). One global drag line spanning every
  // file is noise on files where a split is meaningless (new/deleted files),
  // and the columns default to Pierre's even 1fr/1fr split. The single-file
  // DiffViewer keeps its per-file dragger.

  // The file path CodeView currently reports as visible (active-file highlight).
  // Reset on diff switch so stepping/highlighting never anchors on an old file.
  const visibleFileRef = useRef<string | null>(null);
  // The ITEM behind visibleFileRef. Auto-mark-viewed compares item positions
  // (a path can own several items when a diff renders it twice), so the path
  // alone cannot answer "did we move down?".
  const visibleItemIdRef = useRef<string | null>(null);
  const visibleOffsetRef = useRef(0);
  // The item the reader has left but whose pass geometry has not resolved yet.
  const passCandidateItemRef = useRef<string | null>(null);
  // Whether a REAL scroll has happened on the current file set. The at-bottom
  // branch below is true from the very first tick when the diff fits the
  // viewport, and that tick is the mount seed — emitting there would mark a
  // file the reviewer merely arrived at, without touching anything, which is
  // the one thing auto-mark-viewed must never do.
  const hasScrolledRef = useRef(false);
  // A remount (a file filter, a diff switch, a sort change) puts the reader
  // back on their file, and that restore, clamped when the list got shorter,
  // fires scroll events nobody made: on a short list it lands at the bottom and
  // would mark the last file. So the restore's own scroll belongs to the view:
  // from its scrollTo for RESTORE_SCROLL_WINDOW_MS, or until the reader's next
  // wheel, touch, pointer press or key (outside a text field) once the
  // restore's first scroll event has been seen; input before that event is
  // ignored, so it cannot hand the restore's scroll to the reader.
  const viewScrollRef = useRef(false);
  const restoreScrollSeenRef = useRef(false);
  const restoreRafRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endViewScroll = useCallback(() => {
    if (restoreTimerRef.current != null) clearTimeout(restoreTimerRef.current);
    restoreTimerRef.current = null;
    viewScrollRef.current = false;
    restoreScrollSeenRef.current = false;
  }, []);
  useEffect(() => () => {
    if (restoreRafRef.current != null) cancelAnimationFrame(restoreRafRef.current);
    endViewScroll();
  }, [endViewScroll]);
  // Whether a scroll that counts has happened on this file set (see
  // viewScrollRef). Gates the at-bottom signal and new pass candidates.
  const readerScrolledRef = useRef(false);
  // Listened for only where auto-view is wired: a read-only or portable host
  // gets no window key listener from this view.
  const tracksReaderInput = onFileScrolledPast != null && !readOnly;
  useEffect(() => {
    if (!tracksReaderInput) return;
    const readerMoved = (event: Event) => {
      if (!viewScrollRef.current || !restoreScrollSeenRef.current) return;
      if (event.type === 'keydown' && isTextEntryTarget(event)) return;
      endViewScroll();
    };
    for (const type of READER_INPUT_EVENTS) window.addEventListener(type, readerMoved, { capture: true, passive: true });
    return () => {
      for (const type of READER_INPUT_EVENTS) window.removeEventListener(type, readerMoved, { capture: true });
    };
  }, [tracksReaderInput, endViewScroll]);

  // The file CodeView last reported a selection / line-click in. The toolbar is
  // keyed off this file's path + patch, but the value is sourced from the
  // CodeView callback context (item.id) — never from geometry inference.
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  // Mirror ref so stable callbacks (Ask AI) read the active file at CALL time.
  const activeFilePathRef = useRef(activeFilePath);
  activeFilePathRef.current = activeFilePath;
  const [selectedLines, setSelectedLines] = useState<CodeViewLineSelection | null>(null);
  // A range whose toolbar must open only after the ToolbarHost remounts against
  // the newly-activated file (its patch/filePath props changed this render).
  const pendingToolbarRange = useRef<SelectedLineRange | null>(null);

  // File-scoped comment popover anchor (P3). Anchored by the FileHeader button
  // ref handed through the render slot — NOT by querying the recycled/portaled
  // header DOM (CodeView reuses header elements, so a DOM lookup is unreliable).
  const [fileCommentAnchor, setFileCommentAnchor] = useState<{ el: HTMLElement; filePath: string } | null>(null);
  // Per-file-comment-button ref map so the `c` keyboard shortcut can anchor the
  // popover without DOM querying. Eagerly populated/cleared by FileHeader's
  // fileCommentButtonRef callback as header slots mount/unmount (clicking also
  // refreshes the entry via handleFileComment).
  const fileCommentButtonRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Previous snapshots of header-driving props (see the header-refresh effect
  // below). Declared up here with the other refs so the diff-switch reset effect
  // can resync them.
  const prevViewedRef = useRef<Set<string> | undefined>(viewedFiles);
  const prevStagedRef = useRef<Set<string> | undefined>(stagedFiles);
  const prevStagingRef = useRef<string | null | undefined>(stagingFile);
  const prevStageErrorRef = useRef<string | null | undefined>(stageError);
  // Previous line-card snapshots for the per-item annotation-sync effect (P4).
  const prevAnnotationsRef = useRef<CodeAnnotation[]>(annotations);
  const prevAIMessagesRef = useRef<AIChatEntry[]>(aiMessages);
  const prevContextNotesRef = useRef<readonly ContextNoteAnchor[]>(contextNotes);

  // Order items to mirror whichever left panel is active: 'tree' replays the
  // file-tree's visual order (folders-first); 'list' keeps the files array
  // order verbatim — which the sections view already arranged top-down
  // (committed → staged → unstaged → untracked). Scrolling this surface then
  // always tracks the visible left-panel list one-to-one.
  const kindOrderGenerated = fileOrder === 'kind' ? generatedFiles : undefined;
  const kindOrderKey = useMemo(
    () => (kindOrderGenerated ? [...kindOrderGenerated].sort().join('\n') : ''),
    [kindOrderGenerated],
  );
  const visualOrder = useMemo(() => {
    if (fileOrder === 'list') return files.map((_, index) => index);
    if (fileOrder === 'kind') return getFileKindOrder(files, kindOrderGenerated);
    const tree = buildFileTree(files);
    return getVisualFileOrder(tree);
    // The generated set is content-keyed (kindOrderKey): an equal set from a
    // refreshed payload must not reorder or remount anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, fileOrder, kindOrderKey]);

  // `initialItems` + the identity maps are recomputed whenever the file set
  // changes. CodeView is uncontrolled (the Diffshub pattern) and only seeds
  // `initialItems` once per instance, so changing `files` in place would NOT
  // re-seed it. The ALL_FILES dock panel is reused (single fixed panel id,
  // `getPanel().api.setActive()`), and diff-type/base/PR-scope/PR/whitespace
  // switches all call `setFiles(...)` WITHOUT recreating the panel — so this
  // component instance survives a diff switch. To keep CodeView in sync with
  // the new diff we remount it via `fileSetKey` (below), which re-runs the
  // `initialItems` seed against the freshly computed identity. This restores
  // the legacy AllFilesDiffView behavior (which reads `files` live).
  // NOTE: `annotations` is intentionally NOT in the dep list. The identity (and
  // the CodeView remount it drives via fileSetKey) must only change when the
  // FILE SET changes — otherwise every annotation add/edit/delete would remount
  // the whole CodeView and lose scroll/selection state. Existing annotations are
  // seeded into items on (re)build via the latest refs for the first paint;
  // subsequent annotation/AI-message changes are applied incrementally per item
  // by the annotation-sync effect below (updateItem on only the changed file).
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const aiMessagesRef = useRef(aiMessages);
  aiMessagesRef.current = aiMessages;
  // The host's notes: seeded at build from the latest, then applied per file by their own sync effect below.
  const hostLineNotesRef = useRef(hostLineNotes);
  hostLineNotesRef.current = hostLineNotes;
  const contextNotesRef = useRef(contextNotes);
  contextNotesRef.current = contextNotes;
  // Per-file patch content hashes — shared by fileSetKey (remount detection)
  // and the items' cacheKeys (highlight cache identity). Hashed once per
  // files-identity change.
  const patchHashes = useMemo(() => files.map((f) => hashString(f.patch)), [files]);
  // Generated-file collapse seeding (#1317). The generated SET is content-keyed
  // (generatedKey) so a refreshed payload carrying an equal set never rebuilds
  // the identity or remounts CodeView; the user's EXPANDED set is read via ref
  // so expanding a file (session state owned by App) never rebuilds either —
  // the live Pierre item already reflects it, and the ref makes any LATER
  // rebuild (diff switch, order change) re-seed those files expanded.
  const expandedGeneratedRef = useRef(expandedGeneratedFiles);
  expandedGeneratedRef.current = expandedGeneratedFiles;
  const generatedKey = useMemo(
    () => (generatedFiles && generatedFiles.size > 0 ? [...generatedFiles].sort().join('\n') : ''),
    [generatedFiles],
  );
  const identity = useMemo<ItemIdentity>(
    () => buildItemIdentity(
      files,
      visualOrder,
      annotationsRef.current,
      aiMessagesRef.current,
      prUrl,
      prDiffScope,
      patchHashes,
      seedCollapsed === true,
      generatedFiles,
      expandedGeneratedRef.current,
      contextNotesRef.current,
      hostLineNotesRef.current,
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, visualOrder, prUrl, prDiffScope, patchHashes, seedCollapsed, generatedKey],
  );
  const { filePathToItemId, filePathToItemIds, itemIdToFilePath, itemIdToFile } = identity;
  // Whole file in a box that scrolls with the page: the reader stays on their line (wholeFileKeepsPlace.ts). Noted while
  // rendering, before any file's CodeView takes the new option (each draws it in its layout effect, the files above this
  // one first), afresh each render; a second change while the first is still being held keeps the first one's place.
  // The page is held from here, so that none of them moves it; the layout effect above takes the hold over, and a frame
  // later a render React never committed lets it go.
  {
    const kept = wholeFileRef.current;
    kept.noted = null;
    const page = expandUnchanged !== kept.drawn ? pageScrollRef.current?.page : undefined;
    const root = scrollRef.current;
    if (page && root) {
      const view = viewerRef.current?.getInstance();
      const id = kept.held ? null : identity.items.length === 1 ? identity.items[0].id : view?.getScrollAnchor(view.getScrollTop())?.id;
      const place = kept.held ?? (id ? lineAtTop(root, page, id) : null);
      if (place) {
        kept.noted = { for: expandUnchanged, place };
        let frame = 0;
        const release = holdPagePlace(page, () => {
          cancelAnimationFrame(frame);
          release();
        });
        frame = requestAnimationFrame(release);
      }
    }
  }

  // Items whose header slot carries an image preview (#1598). Only these get a
  // measured header height; without `renderImagePreview` (the guide chain,
  // guides.show) the set is empty and nothing below runs.
  const imagePreviewItemIds = useMemo(() => {
    const ids = new Set<string>();
    if (renderImagePreview) {
      for (const [id, file] of itemIdToFile) {
        if (isImagePreviewCandidate(file.patch, file.path, file.oldPath, lfsImagePreviewAvailable)) ids.add(id);
      }
    }
    // Package changes cards are measured the same way.
    if (renderPackageChanges) {
      for (const [id, file] of itemIdToFile) if (packageFileKind(file.path)) ids.add(id);
    }
    return ids;
  }, [itemIdToFile, renderImagePreview, renderPackageChanges, lfsImagePreviewAvailable]);

  // Markdown files shown as a rendered preview (see the `markdownPreview` prop).
  const markdownPreviewRef = useRef(markdownPreview);
  markdownPreviewRef.current = markdownPreview;
  const previewedPaths = markdownPreview?.previewedPaths;
  const isPreviewable = markdownPreview?.isPreviewable;
  const previewItemIds = useMemo(() => {
    const ids = new Set<string>();
    if (!previewedPaths || !isPreviewable) return ids;
    for (const [id, file] of itemIdToFile) {
      if (previewedPaths.has(file.path) && isPreviewable(file)) ids.add(id);
    }
    return ids;
  }, [itemIdToFile, previewedPaths, isPreviewable]);
  const previewItemIdsRef = useRef(previewItemIds);
  previewItemIdsRef.current = previewItemIds;

  // A Git LFS pointer change whose images preview hides its pointer hunks, as
  // the single-file view does: hidden until the preview settles, back when it
  // falls back (nothing in the local cache).
  const lfsItemIds = useMemo(() => {
    const ids = new Set<string>();
    if (!renderImagePreview || !lfsImagePreviewAvailable) return ids;
    for (const [id, file] of itemIdToFile) {
      if (isImagePreviewCandidate(file.patch, file.path, file.oldPath, true) && parseLfsPointerDiff(file.patch)) ids.add(id);
    }
    return ids;
  }, [itemIdToFile, renderImagePreview, lfsImagePreviewAvailable]);
  const lfsItemIdsRef = useRef(lfsItemIds);
  lfsItemIdsRef.current = lfsItemIds;
  // Known per file set and snapshot (a new snapshot's `renderImagePreview`): a
  // card known to fall back draws its pointer diff straight away when it scrolls
  // back in, instead of a loading placeholder that then drops. A new file set or
  // snapshot asks every preview again.
  const lfsFallbackScope = useMemo(() => ({}), [itemIdToFile, renderImagePreview]);
  const lfsFallbackScopeRef = useRef(lfsFallbackScope);
  lfsFallbackScopeRef.current = lfsFallbackScope;
  const [lfsFallback, setLfsFallback] = useState<{ scope: object; ids: ReadonlySet<string> }>(() => ({ scope: lfsFallbackScope, ids: new Set() }));
  const lfsFallbackItemIds = useMemo<ReadonlySet<string>>(() => {
    const reported = lfsFallback.scope === lfsFallbackScope ? lfsFallback.ids : new Set<string>();
    if (!lfsFallbackPaths || lfsFallbackPaths.size === 0) return reported;
    const ids = new Set(reported);
    for (const id of lfsItemIds) {
      const path = itemIdToFile.get(id)?.path;
      if (path != null && lfsFallbackPaths.has(path)) ids.add(id);
    }
    return ids;
  }, [lfsFallback, lfsFallbackScope, lfsFallbackPaths, lfsItemIds, itemIdToFile]);
  const lfsPreviewChangeRef = useRef(new Map<string, (shown: boolean) => void>());
  const lfsPreviewChange = useCallback((id: string) => {
    let report = lfsPreviewChangeRef.current.get(id);
    if (!report) {
      report = (shown: boolean) => setLfsFallback((previous) => {
        const scope = lfsFallbackScopeRef.current;
        const ids = previous.scope === scope ? previous.ids : new Set<string>();
        if (ids.has(id) === !shown) return previous.scope === scope ? previous : { scope, ids };
        const next = new Set(ids);
        if (shown) next.delete(id);
        else next.add(id);
        return { scope, ids: next };
      });
      lfsPreviewChangeRef.current.set(id, report);
    }
    return report;
  }, []);
  // A file the sizes said could not be shown and now can (its Git LFS objects
  // were fetched, then the page refreshed: same snapshot): its card's earlier
  // fallback no longer holds, so its preview is asked again.
  const lfsFallbackPathsRef = useRef(lfsFallbackPaths);
  useEffect(() => {
    const before = lfsFallbackPathsRef.current;
    lfsFallbackPathsRef.current = lfsFallbackPaths;
    if (!before || before === lfsFallbackPaths) return;
    const left = new Set([...before].filter((path) => !lfsFallbackPaths?.has(path)));
    if (left.size === 0) return;
    setLfsFallback((previous) => {
      const ids = new Set([...previous.ids].filter((id) => !left.has(itemIdToFile.get(id)?.path ?? '')));
      return ids.size === previous.ids.size ? previous : { scope: previous.scope, ids };
    });
  }, [lfsFallbackPaths, itemIdToFile]);
  const lfsFallbackItemIdsRef = useRef(lfsFallbackItemIds);
  lfsFallbackItemIdsRef.current = lfsFallbackItemIds;
  // Items drawn without hunks: Markdown/SVG previews and LFS image previews.
  const hunklessItemIds = useMemo(() => {
    if (lfsItemIds.size === 0) return previewItemIds;
    const ids = new Set(previewItemIds);
    for (const id of lfsItemIds) if (!lfsFallbackItemIds.has(id)) ids.add(id);
    return ids;
  }, [previewItemIds, lfsItemIds, lfsFallbackItemIds]);

  // Per-file file-scoped comments, namespaced to the active PR/diff-scope. These
  // render in the file HEADER (renderCustomHeader, below the path) when the file
  // is expanded — not in the gutter — so they read as a file-level note rather
  // than a stray line comment.
  const fileCommentsByPath = useMemo(() => {
    const map = new Map<string, CodeAnnotation[]>();
    for (const a of annotations) {
      if (!isFileScopedAnnotation(a) || !annotationMatchesPrScope(a, prUrl, prDiffScope)) continue;
      const arr = map.get(a.filePath);
      if (arr) arr.push(a);
      else map.set(a.filePath, [a]);
    }
    return map;
  }, [annotations, prUrl, prDiffScope]);

  // The host's notes on whole files, by path; their files' headers are measured too (the notes grow the header).
  const hostFileNotesByPath = useMemo(() => {
    const map = new Map<string, HostFileNote[]>();
    for (const note of hostFileNotes) {
      const list = map.get(note.filePath);
      if (list) list.push(note);
      else map.set(note.filePath, [note]);
    }
    return map;
  }, [hostFileNotes]);
  const hostFileNotesByPathRef = useRef(hostFileNotesByPath);
  hostFileNotesByPathRef.current = hostFileNotesByPath;
  // The width file cards are laid out in: the list less the minimap's margin.
  // An image card's picture height depends on it, so its hint must use it.
  const [listWidth, setListWidth] = useState(0);
  // Only a picture diff passes a hint. ResizeObserver reports once per frame at
  // most; re-render only when the width really changed (a taller pane does nothing).
  const hintsWanted = !!headerHeightHint;
  useEffect(() => {
    if (!scrollEl || !hintsWanted) return;
    let last = scrollEl.clientWidth;
    setListWidth(last);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const width = scrollEl.clientWidth;
      if (width === last) return;
      last = width;
      setListWidth(width);
    });
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl, hintsWanted]);
  const headerHeightHints = useMemo(
    () => collectHeaderHeightHints([...itemIdToFile].map(([itemId, file]) => [itemId, file.path] as const), headerHeightHint, listWidth),
    [itemIdToFile, headerHeightHint, listWidth],
  );
  const headerHeightHintsRef = useRef(headerHeightHints);
  headerHeightHintsRef.current = headerHeightHints;
  const provisionalHintPathsRef = useRef(provisionalHintPaths);
  provisionalHintPathsRef.current = provisionalHintPaths;
  // Items whose header slot reports its real height: image previews, Markdown
  // preview cards, and files with file comments (a screenshot makes one tall).
  const measuredHeaderItemIds = useMemo(() => {
    if (previewItemIds.size === 0 && hostFileNotesByPath.size === 0 && fileCommentsByPath.size === 0 && headerHeightHints.size === 0) return imagePreviewItemIds;
    const ids = new Set([...imagePreviewItemIds, ...previewItemIds, ...headerHeightHints.keys()]);
    for (const path of hostFileNotesByPath.keys()) for (const id of filePathToItemIds.get(path) ?? []) ids.add(id);
    for (const path of fileCommentsByPath.keys()) for (const id of filePathToItemIds.get(path) ?? []) ids.add(id);
    return ids;
  }, [imagePreviewItemIds, previewItemIds, hostFileNotesByPath, fileCommentsByPath, filePathToItemIds, headerHeightHints]);
  const imagePreviewItemIdsRef = useRef(measuredHeaderItemIds);
  imagePreviewItemIdsRef.current = measuredHeaderItemIds;

  // A previewed item carries a hunkless diff; its real one (raw patch, or the
  // full-content augmentation once it lands) waits here until Source.
  const fullDiffsRef = useRef(new Map<string, FileDiffMetadata>());
  const previewAppliedRef = useRef(new Set<string>());
  const semanticEnabled = useConfigValue('diffSemantic');
  const powerUpMotion = useConfigValue('diffPowerUpMotion');
  const semanticEnabledRef = useRef(semanticEnabled);
  semanticEnabledRef.current = semanticEnabled;
  const semClientRef = useRef(semDiffClient ?? null);
  semClientRef.current = semDiffClient ?? null;
  const semStateRef = useRef(new Map<string, SemanticFileState>());
  const semTextsRef = useRef(new Map<string, { file: DiffFile; oldText: string; newText: string; generation: string; signal: AbortSignal }>());
  const arrowLoadedRef = useRef(new Set<string>());
  const pendingSummaryRef = useRef(new Map<string, SemDiffResult['summary']>());
  const retiredControllersRef = useRef<{ controller: AbortController; generation: string }[]>([]);
  const viewRunsRef = useRef(new AbortController());
  useEffect(() => {
    const runs = new AbortController();
    viewRunsRef.current = runs;
    return () => runs.abort();
  }, []);
  const powerUpFilesRef = useRef(new Map<string, PowerUpFileState>());
  const powerUpRef = useRef(powerUp ?? null);
  powerUpRef.current = powerUp ?? null;
  const semDiffsRef = useRef(new Map<string, { plain: FileDiffMetadata; semantic: FileDiffMetadata; patch?: string }>());
  /** Item id -> the semantic patch the fork threw on while drawing it: that file stays plain for that patch. */
  const semUndrawableRef = useRef(new Map<string, string>());
  // Stable identity of the current diff. Changes whenever the file set or any
  // file's patch CONTENT changes (diff type / base / whitespace / PR switch),
  // and is used as the CodeView `key` to force a remount + fresh seed.
  const contentKey = useMemo(
    // prUrl/prDiffScope are part of the key so a pure scope switch (layer ↔
    // full-stack, same file set) remounts and re-seeds annotations through the
    // current scope filter — the incremental sync bails on an unchanged
    // annotations ref and can't otherwise detect the filter change.
    // fileOrder is part of the key: CodeView seeds initialItems once per
    // instance, so an order change must remount to re-seed in the new order.
    // seedCollapsed is part of the key: normal surfaces can change their live
    // default, while guide mounts keep their captured seed stable.
    // generatedKey is part of the key (hashed — it can hold many paths): the
    // generated set only changes with a served payload, and a changed set must
    // remount so items re-seed through the new per-file collapse defaults.
    // The user's expandedGenerated set is deliberately NOT in the key —
    // expansion is live item state, and remounting on expand would lose
    // scroll/selection state.
    () => `${fileOrder ?? 'tree'}:${seedCollapsed ? 'c' : 'e'}:g${generatedKey ? hashString(generatedKey) : ''}:${prUrl ?? ''}:${prDiffScope ?? ''}:${reviewSnapshotId ?? ''}:${files.length}:${files.map((f, i) => `${f.path}#${patchHashes[i]}`).join('|')}`,
    [files, patchHashes, prUrl, prDiffScope, reviewSnapshotId, fileOrder, seedCollapsed, generatedKey],
  );
  const fileSetKey = `${contentKey}:${semDiffClient ? 'sem' : 'plain'}`;
  const restoredContentKeyRef = useRef(contentKey);
  useEffect(() => {
    engagedRef.current = false;
    const page = scrollsWithPageRef.current ? pageScrollRef.current?.page : scrollEl;
    const reading = page ? joinReading(page) : null;
    readingRef.current = reading;
    if (scrollsWithPageRef.current && page && page.scrollTop > 0) engage();
    const engaged = engage;
    const focused = (event: FocusEvent) => {
      const target = event.composedPath()[0];
      if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement)) engaged();
    };
    const types = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of types) document.addEventListener(type, engaged, { capture: true, passive: true });
    document.addEventListener('focusin', focused, true);
    const moves = page === document.documentElement ? window : page;
    let last = { top: page?.scrollTop ?? 0, at: performance.now() };
    const moved = () => {
      if (!page) return;
      const now = { top: page.scrollTop, at: performance.now() };
      const gap = now.at - last.at;
      scrollSpeedRef.current = { pxPerMs: Math.abs(now.top - last.top) / (gap > SCROLL_SPEED_FRESH_MS ? FRAME_MS : Math.max(1, gap)), at: now.at };
      last = now;
      if (now.top > 0) engage();
    };
    moves?.addEventListener('scroll', moved, { passive: true });
    return () => {
      for (const type of types) document.removeEventListener(type, engaged, { capture: true });
      document.removeEventListener('focusin', focused, true);
      moves?.removeEventListener('scroll', moved);
      reading?.leave();
      if (readingRef.current === reading) readingRef.current = null;
    };
  }, [fileSetKey, scrollEl, engage]);

  // CodeView seeds its items once per mount (keyed on fileSetKey): a new mount
  // starts previewed files hunkless. An identity rebuilt without a remount
  // (an equal file set re-parsed) is never seen by CodeView, so it re-seeds
  // nothing. Idempotent per key (render may run twice).
  const measuredHeaderOnceRef = useRef(new Set<string>());
  /** Measured header-slot height per measured-header item id (see syncHeaderMetrics). */
  const measuredHeaderHeightsRef = useRef(new Map<string, number>());
  /** The same, measured while the card was collapsed. */
  const measuredCollapsedHeightsRef = useRef(new Map<string, number>());
  const seededPreviewKeyRef = useRef<string | null>(null);
  if (seededPreviewKeyRef.current !== fileSetKey) {
    seededPreviewKeyRef.current = fileSetKey;
    // Item ids are file paths: a measurement from the last diff (another base,
    // whitespace mode, PR or commit range) is not this diff's card.
    measuredHeaderOnceRef.current = new Set();
    measuredHeaderHeightsRef.current = new Map();
    measuredCollapsedHeightsRef.current = new Map();
    fullDiffsRef.current = new Map();
    previewAppliedRef.current = new Set();
    semStateRef.current = new Map();
    semDiffsRef.current = new Map();
    semUndrawableRef.current = new Map();
    pendingSummaryRef.current = new Map();
    semTextsRef.current = new Map();
    powerUpFilesRef.current = new Map();
    for (const item of identity.items) {
      if (item.type !== 'diff' || !hunklessItemIds.has(item.id)) continue;
      fullDiffsRef.current.set(item.id, item.fileDiff);
      item.fileDiff = markdownPreviewFileDiff(item.fileDiff);
      previewAppliedRef.current.add(item.id);
    }
  }

  // Visual-order list of file paths (for [/] stepping). Derived from items so it
  // matches CodeView's rendered order exactly.
  const orderedItemIds = useMemo(
    () => identity.items.map((item) => item.id),
    [identity.items],
  );

  // Path -> DiffFile lookup for the on-demand content augmentation (P5). The
  // post-render callback resolves item.id -> path -> DiffFile to know which
  // file's patch/oldPath to fetch + reparse.
  const activePatch = useMemo(
    () => (activeFilePath ? files.find((f) => f.path === activeFilePath)?.patch ?? '' : ''),
    [files, activeFilePath],
  );

  // --- Search (P6) ------------------------------------------------------------
  // Group search matches by the CodeView item id that owns the file, so each
  // item's onPostRender (and the bulk reapply effect) can apply ONLY its own
  // matches. Matches are file-keyed (filePath); resolve to itemId via the bridge.
  const matchesByItemId = useMemo(() => {
    const map = new Map<string, ReviewSearchMatch[]>();
    if (searchMatches.length === 0) return map;
    for (const match of searchMatches) {
      const itemId = filePathToItemId.get(match.filePath);
      if (itemId == null) continue;
      const group = map.get(itemId);
      if (group) group.push(match);
      else map.set(itemId, [match]);
    }
    return map;
  }, [searchMatches, filePathToItemId]);

  // Read search state through refs so the stable onPostRender callback always
  // sees the latest values without changing the CodeView options identity (which
  // would churn the options object and reset CodeView).
  const matchesByItemIdRef = useRef(matchesByItemId);
  matchesByItemIdRef.current = matchesByItemId;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const activeSearchMatchIdRef = useRef(activeSearchMatchId);
  activeSearchMatchIdRef.current = activeSearchMatchId;

  // The CodeView callback context gives us the owning item directly, so file
  // identity comes from `item.id` instead of header-geometry inference. If the
  // toolbar is already keyed to this file, open immediately; otherwise activate
  // the file first and defer until ToolbarHost remounts against its patch.
  const routeSelectionToToolbar = useCallback(
    (range: SelectedLineRange, filePath: string) => {
      if (activeFilePath === filePath) {
        toolbarHostRef.current?.handleLineSelectionEnd(range);
      } else {
        pendingToolbarRange.current = range;
        setActiveFilePath(filePath);
        // Paint the highlight on the TARGET item directly. The mirror effect
        // below can't be trusted to do this: it no-ops on value-equal ranges
        // (so a text-drag selecting the same line numbers as the previous
        // file's selection would leave the highlight stranded there), and it
        // pairs pendingSelection with activeFilePath, which hasn't committed
        // yet.
        const itemId = filePathToItemId.get(filePath);
        if (itemId != null) setSelectedLines({ id: itemId, range });
        // Publish the new range alongside the new active file so the
        // pendingSelection mirror effect never sees the PREVIOUS file's range
        // paired with the new activeFilePath (one-frame wrong highlight).
        // openToolbar re-publishes the same range when the deferred flush
        // runs — harmless duplicate.
        onLineSelection(range);
      }
    },
    [activeFilePath, onLineSelection, filePathToItemId],
  );

  // Once ToolbarHost has remounted against the newly-active file, flush the
  // deferred selection so the toolbar opens with the correct file + range.
  // Keyed on activeFilePath AND activePatch: two different files can carry
  // byte-identical patch text (two empty new files, the same one-line change),
  // in which case switching the active file does NOT change activePatch — and
  // a patch-only dependency would never flush, silently swallowing the
  // selection.
  useEffect(() => {
    if (pendingToolbarRange.current && activePatch) {
      toolbarHostRef.current?.handleLineSelectionEnd(pendingToolbarRange.current);
      pendingToolbarRange.current = null;
    }
  }, [activeFilePath, activePatch]);

  const handleAddAnnotation = useCallback(
    (
      type: CodeAnnotationType,
      text?: string,
      suggestedCode?: string,
      originalCode?: string,
      conventionalLabel?: ConventionalLabel,
      decorations?: ConventionalDecoration[],
      tokenMeta?: TokenAnnotationMeta,
    ) => {
      if (!activeFilePath) return;
      onAddAnnotationForFile(
        activeFilePath,
        type,
        text,
        suggestedCode,
        originalCode,
        conventionalLabel,
        decorations,
        tokenMeta,
      );
    },
    [activeFilePath, onAddAnnotationForFile],
  );

  // Ask AI + AI history routed by THIS surface's active file (the file the
  // toolbar selection lives in) — never by the single-file panel's focus index.
  const handleAskAIForActiveFile = useMemo(() => {
    if (!onAskAIForFile) return undefined;
    return (question: string) => {
      const filePath = activeFilePathRef.current;
      if (filePath) onAskAIForFile(filePath, question);
    };
  }, [onAskAIForFile]);

  const aiHistoryForActiveFile = useMemo(
    () => (getAIHistoryForFile && activeFilePath ? getAIHistoryForFile(activeFilePath) : []),
    [getAIHistoryForFile, activeFilePath],
  );

  // Edit routes through the ToolbarHost handle (same as AllFilesDiffView). The
  // annotation's id resolves to the full CodeAnnotation so the toolbar opens
  // pre-filled. ToolbarHost is keyed to the active file's patch; startEdit
  // positions itself by last-known mouse position, so it works regardless of
  // which file the clicked annotation belongs to.
  // useStableCallback + ref read: this handler is baked into slot-portal
  // elements (InlineAnnotation onEdit) that only republish on version bumps,
  // so it must resolve the annotation at CALL time, never from a captured
  // closure.
  const handleEditAnnotation = useStableCallback((id: string) => {
    const ann = annotationsRef.current.find((a) => a.id === id);
    if (!ann) return;
    toolbarHostRef.current?.startEdit(ann);
  });
  // Same for Explain: the portal'd card keeps whatever handler it was given, so
  // it calls the latest one (the Ask AI provider may have changed since).
  const handleExplainAnnotation = useStableCallback((id: string) => onExplainAnnotation?.(id));
  const explainHandler = onExplainAnnotation ? handleExplainAnnotation : undefined;

  // Render a single annotation from item state. CodeView calls it as
  // (annotation, file or fileDiff, item): the owning item is the THIRD argument
  // (it was the second before @pierre/diffs 1.6). Its method-style prop type is
  // checked bivariantly, so a two-argument handler still compiles and silently
  // gets the fileDiff as `item`: keep the tuple type. Guard `'side' in
  // annotation && item.type === 'diff'` (the Diffshub pattern) so file-item
  // annotations (none here) and metadata-less annotations are skipped. Actions
  // route by the OWNING item, not an active-file side channel.
  const renderAnnotation = useStableCallback(
    (...[annotation, , item]: CodeViewAnnotationArgs<DiffAnnotationMetadata>) => {
      if (!('side' in annotation) || item.type !== 'diff') return null;
      if (!annotation.metadata) return null;
      if (annotation.metadata.kind === 'host-note') {
        const id = annotation.metadata.annotationId;
        return hostLineNotesRef.current.find((note) => note.id === id)?.render() ?? null;
      }
      if (annotation.metadata.kind === 'context-note') {
        const id = annotation.metadata.contextNoteId;
        const drawn = id && renderContextNote ? renderContextNote(id) : null;
        return drawn ? <div className="context-note-slot" data-context-note={id}>{drawn}</div> : null;
      }
      if (annotation.metadata.kind === 'ai-marker') {
        return (
          <InlineAIMarker
            questionId={annotation.metadata.questionId!}
            promptPreview={annotation.metadata.promptPreview!}
            hasResponse={annotation.metadata.hasResponse!}
            isStreaming={annotation.metadata.isStreaming!}
            onClick={onClickAIMarker ?? noopAIMarkerClick}
          />
        );
      }
      const filePath = itemIdToFilePath.get(item.id);
      return (
        <InlineAnnotation
          metadata={annotation.metadata}
          filePath={filePath}
          isSelected={selectedAnnotationId === annotation.metadata.annotationId}
          onSelect={onSelectAnnotation}
          onEdit={handleEditAnnotation}
          onDelete={onDeleteAnnotation}
          onExplain={explainHandler}
          agentFindingSources={agentFindingSources}
          explainDisabled={isAILoading}
        />
      );
    },
  );

  // Reset to a fresh state when the file set changes (diff switch). CodeView
  // itself is remounted via `fileSetKey`; this clears the React-side toolbar /
  // selection / active-file / header state so nothing keys off a file from the
  // old diff.
  useEffect(() => {
    // Keep the reader's place across a diff switch/refresh: if the file they
    // were on still exists in the new diff, scroll the remounted CodeView back
    // to it (rAF lets the seed render settle first). Matters most for the
    // staleness-refresh flow — "Refresh" must not dump the user at the top.
    const previousVisible = visibleFileRef.current;
    const offset = restoredContentKeyRef.current === contentKey ? -visibleOffsetRef.current : 0;
    restoredContentKeyRef.current = contentKey;
    endViewScroll();
    readerScrolledRef.current = false;
    if (previousVisible) {
      const restoreId = filePathToItemId.get(previousVisible);
      if (restoreId != null) {
        // A second remount in the same frame replaces the first one's restore.
        if (restoreRafRef.current != null) cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = requestAnimationFrame(() => {
          restoreRafRef.current = null;
          if (tracksReaderInput) {
            // The window opens as the restore's scroll is issued.
            endViewScroll();
            viewScrollRef.current = true;
            restoreTimerRef.current = setTimeout(endViewScroll, RESTORE_SCROLL_WINDOW_MS);
          }
          restoringRef.current = true;
          try {
            viewerRef.current?.scrollTo({ type: 'item', id: restoreId, align: 'start', offset });
          } finally {
            restoringRef.current = false;
          }
        });
      }
    }
    setActiveFilePath(null);
    setSelectedLines(null);
    pendingToolbarRange.current = null;
    visibleFileRef.current = null;
    visibleItemIdRef.current = null;
    passCandidateItemRef.current = null;
    hasScrolledRef.current = false;
    // An edit session cannot survive the CodeView remount (Pierre tears the
    // editor down without a completion callback), and fileSetKey also changes
    // on sort-order / collapse-default flips, not just diff switches. The
    // session controller drops a clean session silently; a dirty one prompts
    // to keep its recovered edits as suggestions (this effect runs
    // post-commit, so the synchronous confirm inside is safe).
    editSession.handleFileSetChange();
    // A pending editor-selection comment entry is anchored to the OLD diff's
    // pristine coordinates — stale once the file set changes.
    setSelectionAnnotationRequest(null);
    setFileCommentAnchor(null);
    fileCommentButtonRefs.current.clear();
    // Resync the header-refresh snapshots to the current props so the post-
    // remount header-refresh effect computes deltas against THIS diff, not the
    // previous one (the remounted items already seed from live props).
    prevViewedRef.current = viewedFiles;
    prevStagedRef.current = stagedFiles;
    prevStagingRef.current = stagingFile;
    prevStageErrorRef.current = stageError;
    // Line cards are seeded into the remounted items at build time, so resync
    // both snapshots here to avoid a spurious refresh post-remount.
    prevAnnotationsRef.current = annotations;
    prevAIMessagesRef.current = aiMessages;
    prevContextNotesRef.current = contextNotes;
    // Garbage-collect STALE-generation content fetches. Generation-aware on
    // purpose: this passive effect runs AFTER the remounted CodeView's seed
    // layout effect has already fired the new diff's first postRender wave —
    // prefetchWholeFile has started the NEW generation's fetches by the time we get
    // here, and a blanket abort+clear would kill our own generation's work
    // (re-fetch storm at best; an unaugmented initial window if the rAF
    // second wave loses the race). Stale generations are already inert — the
    // dedup guard ignores them and isStale() blocks their writes — so this
    // sweep is pure cleanup.
    keptWholeFilesRef.current.keepOnly(fileSetKey);
    for (const key of arrowLoadedRef.current) if (!key.startsWith(`${fileSetKey}::`)) arrowLoadedRef.current.delete(key);
    retiredControllersRef.current = retiredControllersRef.current.filter((entry) => {
      if (entry.generation === fileSetKey) return true;
      entry.controller.abort();
      return false;
    });
    for (const [itemId, entry] of augmentRef.current) {
      if (entry.generation === fileSetKey) continue;
      entry.controller.abort();
      augmentRef.current.delete(itemId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileSetKey]);

  // --- Collapse via CodeView item state (Diffshub pattern + anchor fix) ------

  const [allCollapsed, setAllCollapsed] = useState(seedCollapsed === true);

  // Reset the global collapse toggle when the file set changes — items re-seed
  // with the current default on CodeView remount.
  useEffect(() => setAllCollapsed(seedCollapsed === true), [identity.items, seedCollapsed]);

  // Re-derive the collapse-all mirror from live item state after any
  // per-file toggle. Matters most for commit diffs (seeded all-collapsed):
  // without this, expanding one file left the dock button on "Expand all",
  // and clicking it re-collapsed the file the user just opened.
  const syncAllCollapsedMirror = useStableCallback(() => {
    const handle = viewerRef.current;
    if (handle == null) return;
    const anyExpanded = identity.items.some(
      ({ id }) => handle.getItem(id)?.collapsed !== true,
    );
    setAllCollapsed(!anyExpanded);
  });

  const reportFileCollapsed = useStableCallback((itemId: string, collapsed: boolean) => {
    // A picture card folded or opened off screen (Expand all) takes its header
    // or its hinted height now, not when it is next drawn.
    syncHeaderMetrics(itemId);
    const filePath = itemIdToFilePath.get(itemId);
    if (!filePath) return;
    onFileCollapsedChange?.(filePath, collapsed);
    // Generated files (#1317): let the owner track explicit expansion so it
    // survives remounts. Every collapse mutation funnels through here —
    // toggle, viewed+collapse, collapse/expand-all, the collapsed-placeholder
    // strip, and the navigation-driven expansions (guide outline, search
    // match, sidebar comment) — so the owner's set always mirrors the live
    // item state.
    if (generatedFiles?.has(filePath)) onGeneratedFileCollapsedChange?.(filePath, collapsed);
  });

  const toggleItemCollapsed = useStableCallback((itemId: string) => {
    const handle = viewerRef.current;
    const viewer = handle?.getInstance();
    const item = handle?.getItem(itemId);
    if (handle == null || viewer == null || item == null) return;

    // Collapsing a file that is mid-edit ends its session first (Pierre would
    // otherwise end it implicitly; routing through finishIfEditing keeps the
    // suggestion capture + pristine restore on our one code path).
    if (item.collapsed !== true) editSession.finishIfEditing(itemId);

    // If the item top is above scrollTop, re-anchor after the update so the
    // collapsing file stays in view (it would otherwise shift the content
    // below it upward, jumping the scroll). Diffshub anchor fix.
    const itemTop = viewer.getTopForItem(itemId);
    item.collapsed = item.collapsed !== true;
    item.version = (item.version ?? 0) + 1;
    if (!handle.updateItem(item)) return;
    syncAllCollapsedMirror();
    reportFileCollapsed(itemId, item.collapsed === true);

    if (itemTop != null && itemTop < viewer.getScrollTop()) {
      viewer.scrollTo({ type: 'item', id: itemId, align: 'start' });
    }
  });

  // Collapse a file (idempotent) — used by viewed+collapse so marking a file
  // viewed also folds it away, matching the legacy view.
  const collapseItem = useStableCallback((itemId: string) => {
    const handle = viewerRef.current;
    const item = handle?.getItem(itemId);
    if (handle == null || item == null || item.collapsed === true) return;
    editSession.finishIfEditing(itemId);
    item.collapsed = true;
    item.version = (item.version ?? 0) + 1;
    handle.updateItem(item);
    syncAllCollapsedMirror();
    reportFileCollapsed(itemId, true);
  });

  const isItemCollapsed = useCallback((itemId: string): boolean => {
    return viewerRef.current?.getItem(itemId)?.collapsed === true;
  }, []);

  const readerItemId = useStableCallback((): string | null => {
    const viewer = viewerRef.current?.getInstance();
    if (viewer == null) return null;
    const scrollTop = viewer.getScrollTop();
    let best: string | null = null;
    for (const rendered of viewer.getRenderedItems()) {
      const top = viewer.getTopForItem(rendered.id);
      if (top != null && top <= scrollTop + 1) best = rendered.id;
    }
    return best ?? viewer.getRenderedItems()[0]?.id ?? null;
  });

  const foldAnchorRef = useRef<{ id: string; scrollTop: number } | null>(null);
  const setAllItemsCollapsed = useStableCallback((collapsed: boolean) => {
    const handle = viewerRef.current;
    if (handle == null) return;
    const kept = foldAnchorRef.current;
    foldAnchorRef.current = null;
    const viewer = handle.getInstance();
    const anchor = !collapsed && kept && viewer?.getScrollTop() === kept.scrollTop ? kept.id : readerItemId();
    for (const { id } of identity.items) {
      const item = handle.getItem(id);
      if (item == null || (item.collapsed === true) === collapsed) continue;
      if (collapsed) editSession.finishIfEditing(id);
      item.collapsed = collapsed;
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
      reportFileCollapsed(id, collapsed);
    }
    const target = anchor ?? identity.items[0]?.id;
    if (!target || viewer == null) return;
    viewer.scrollTo({ type: 'item', id: target, align: 'start' });
    if (!collapsed) return;
    const settled = { id: target, scrollTop: -1 };
    foldAnchorRef.current = settled;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (foldAnchorRef.current === settled) settled.scrollTop = viewer.getScrollTop();
    }));
  });

  const pendingAllCollapsedRef = useRef<boolean | null>(null);
  useEffect(() => {
    const pending = pendingAllCollapsedRef.current;
    if (!workerPoolReady || pending == null) return;
    pendingAllCollapsedRef.current = null;
    setAllItemsCollapsed(pending);
  }, [workerPoolReady, setAllItemsCollapsed]);

  const handleToggleAllCollapsed = useStableCallback(() => {
    const handle = viewerRef.current;
    if (handle == null) {
      const next = !(pendingAllCollapsedRef.current ?? allCollapsed);
      pendingAllCollapsedRef.current = next;
      setAllCollapsed(next);
      onCollapseAllPressed?.(next);
      return;
    }
    // If anything is open, collapse all; otherwise expand all. Computed from
    // live item state so it stays correct after manual per-file toggles.
    const anyExpanded = identity.items.some(
      ({ id }) => handle.getItem(id)?.collapsed !== true,
    );
    setAllItemsCollapsed(anyExpanded);
    setAllCollapsed(anyExpanded);
    onCollapseAllPressed?.(anyExpanded);
  });

  // The collapse-all control lives in the dock tab strip, not in this
  // component — register the handler (and mirror the collapsed flag) so the
  // header button can drive and reflect this view.
  useEffect(() => {
    registerCollapseAllToggle?.(handleToggleAllCollapsed);
    return () => registerCollapseAllToggle?.(null);
  }, [registerCollapseAllToggle, handleToggleAllCollapsed]);
  useEffect(() => {
    onAllCollapsedChange?.(allCollapsed);
  }, [onAllCollapsedChange, allCollapsed]);

  // Force CodeView to re-render an item's slots (header included) WITHOUT
  // otherwise mutating it. Pierre renders `renderCustomHeader` into a portal
  // driven by an internal store that only republishes on item mount / unmount /
  // updateItem. Because `renderCustomHeader` is a stable callback (its identity
  // never changes), the memoized SlotPortals will NOT re-render when external
  // React state captured by the closure (viewedFiles / stagedFiles /
  // stagingFile / stageError) changes. Bumping `item.version` + `updateItem`
  // republishes the slot so the header reflects the new state — the same path
  // collapse already uses.
  const refreshItem = useCallback((itemId: string) => {
    const handle = viewerRef.current;
    const item = handle?.getItem(itemId);
    if (handle == null || item == null) return;
    item.version = (item.version ?? 0) + 1;
    handle.updateItem(item);
  }, []);

  // --- Measured header height for image-preview items (#1598) ---------------
  //
  // Pierre sizes every item from `itemMetrics` and line estimates; it never
  // measures the custom header slot. That is fine for the fixed-height
  // FileHeader, but an image preview lives in the same slot and is a few
  // hundred pixels tall. Left alone, Pierre models the card as a bare 33px
  // header: once the scroll passes that 33px the card leaves the virtual
  // window, unmounts, and the code below jumps up into its place.
  //
  // So for image-preview items we measure the whole header slot and hand the
  // height to that item's own VirtualizedFileDiff through the public
  // `setMetrics` (per instance; every other item keeps the shared metrics).
  // Pierre then lays the card out at its real height, keeps it mounted while
  // any of it is on screen, and puts the next file below it. Instances persist
  // per CodeView record, so an override survives the card scrolling out of the
  // window and back. Code files never take this path.
  const itemMetricsRef = useRef<Partial<VirtualFileMetrics>>({});
  const relayoutQueuedRef = useRef(false);
  /** The item's VirtualizedFileDiff, captured from onPostRender. */
  const headerMetricsInstancesRef = useRef(new Map<string, HeaderMetricsTarget>());
  /** What was last applied to each instance (header height + shared metrics). */
  const appliedHeaderMetricsRef = useRef(
    new WeakMap<HeaderMetricsTarget, { height: number; base: Partial<VirtualFileMetrics> }>(),
  );

  const syncHeaderMetrics = useCallback(
    (itemId: string) => {
      const instance = headerMetricsInstancesRef.current.get(itemId);
      if (instance == null) return;
      const base = itemMetricsRef.current;
      const baseHeight = base.diffHeaderHeight ?? DEFAULT_CODE_VIEW_FILE_METRICS?.diffHeaderHeight ?? 0;
      const collapsed = viewerRef.current?.getItem(itemId)?.collapsed === true;
      const height = headerHeightFor(itemId, {
        measured: measuredHeaderHeightsRef.current,
        measuredOnce: measuredHeaderOnceRef.current,
        hints: headerHeightHintsRef.current,
        baseHeight,
        collapsed: collapsed ? { measured: measuredCollapsedHeightsRef.current.get(itemId) } : null,
      });
      const applied = appliedHeaderMetricsRef.current.get(instance);
      // Nothing to do when this exact height is already applied over the
      // current shared metrics, or when the item never had an override and
      // still matches the shared header height.
      if (applied ? applied.height === height && applied.base === base : height === baseHeight) return;
      // Same shape as CodeView's own per-item metrics (its defaults first),
      // with only the header height replaced.
      instance.setMetrics({ ...DEFAULT_CODE_VIEW_FILE_METRICS, ...base, diffHeaderHeight: height });
      appliedHeaderMetricsRef.current.set(instance, { height, base });
      // setMetrics only marks the instance dirty; the version bump makes
      // CodeView re-lay out from this item down.
      refreshItem(itemId);
      if (relayoutQueuedRef.current) return;
      relayoutQueuedRef.current = true;
      queueMicrotask(() => {
        relayoutQueuedRef.current = false;
        viewerRef.current?.getInstance()?.render(true);
      });
    },
    [refreshItem],
  );

  // A card whose height is known before it is drawn (an image card: its sizes
  // come with the diff) takes that height on every item up front, not at its
  // first draw. Otherwise a card that first draws while the reader scrolls up
  // enters as a bare header and grows, dropping everything below it.
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const seededHintsRef = useRef<{ hints: ReadonlyMap<string, number>; viewer: object; identity: ItemIdentity; provisional: ReadonlySet<string> } | null>(null);
  /** Header slots on screen now (each has its ResizeObserver): these re-measure themselves. */
  const headerObserversRef = useRef(new Map<string, ResizeObserver>());
  const seedHintedHeaderMetrics = useCallback(() => {
    const viewer = viewerRef.current?.getInstance();
    const hints = headerHeightHintsRef.current;
    const currentIdentity = identityRef.current;
    const seeded = seededHintsRef.current;
    if (viewer == null || (hints.size === 0 && !seeded?.hints.size)) return;
    if (seeded && seeded.hints === hints && seeded.viewer === viewer && seeded.identity === currentIdentity) return;
    // A card whose hint changed (the list width, the picture settings or its
    // sizes) and that is not drawn now would keep the height measured under
    // the old one and jump when scrolled back to: let the fresh hint apply. A
    // drawn card re-measures itself. A card whose hint is the same keeps its
    // measurement (it may hold what no hint knows, such as comments).
    // A card whose hint is gone (a loading stand-in the sizes answer replaced
    // with nothing: its Git LFS sides cannot be shown) and that is not drawn
    // now drops the stand-in it was laid out at; what it measured stays (a Git
    // LFS card that falls back drops it when its pointer hunks come back).
    // Stand-ins replaced by the sizes: a card already measured keeps that (as
    // with no hints before them), so nothing drawn above the reader re-lays out.
    const dropped: string[] = [];
    if (seeded && seeded.hints !== hints) {
      for (const [itemId, hint] of hints) {
        if (seeded.hints.get(itemId) === hint || seeded.provisional.has(itemId)) continue;
        if (headerObserversRef.current.has(itemId)) continue;
        measuredHeaderHeightsRef.current.delete(itemId);
        measuredHeaderOnceRef.current.delete(itemId);
      }
      for (const itemId of seeded.hints.keys()) {
        if (!hints.has(itemId) && !headerObserversRef.current.has(itemId)) dropped.push(itemId);
      }
    }
    const provisionalPaths = provisionalHintPathsRef.current;
    const provisional = new Set<string>();
    if (provisionalPaths?.size) {
      for (const itemId of hints.keys()) {
        const path = currentIdentity.itemIdToFilePath.get(itemId);
        if (path != null && provisionalPaths.has(path)) provisional.add(itemId);
      }
    }
    seededHintsRef.current = { hints, viewer, identity: currentIdentity, provisional };
    for (const itemId of hints.keys()) {
      if (!imagePreviewItemIdsRef.current.has(itemId)) continue;
      const instance = itemInstance(viewer, itemId);
      if (!isHeaderMetricsTarget(instance)) continue;
      headerMetricsInstancesRef.current.set(itemId, instance);
      syncHeaderMetrics(itemId);
    }
    for (const itemId of dropped) {
      const instance = itemInstance(viewer, itemId);
      if (!isHeaderMetricsTarget(instance)) continue;
      headerMetricsInstancesRef.current.set(itemId, instance);
      syncHeaderMetrics(itemId);
    }
  }, [syncHeaderMetrics]);
  useEffect(() => {
    seedHintedHeaderMetrics();
  }, [headerHeightHints, identity, seedHintedHeaderMetrics]);

  // A ref callback per item id, so a header re-render does not re-observe.
  const headerMeasureRefs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const getHeaderMeasureRef = useCallback(
    (itemId: string) => {
      let callback = headerMeasureRefs.current.get(itemId);
      if (callback) return callback;
      callback = (el: HTMLElement | null) => {
        headerObserversRef.current.get(itemId)?.disconnect();
        headerObserversRef.current.delete(itemId);
        if (el == null || typeof ResizeObserver === 'undefined') return;
        const report = () => {
          const height = Math.ceil(el.getBoundingClientRect().height);
          // 0 means hidden (an inactive dock panel), not a real size: keep
          // the last measurement instead of collapsing the card.
          if (height <= 0) return;
          const baseHeight = itemMetricsRef.current.diffHeaderHeight ?? 0;
          if (viewerRef.current?.getItem(itemId)?.collapsed === true) {
            // A collapsed card says nothing about its expanded height: keep that apart.
            if (height === baseHeight) measuredCollapsedHeightsRef.current.delete(itemId);
            else measuredCollapsedHeightsRef.current.set(itemId, height);
          } else {
            measuredHeaderOnceRef.current.add(itemId);
            if (height === baseHeight) measuredHeaderHeightsRef.current.delete(itemId);
            else measuredHeaderHeightsRef.current.set(itemId, height);
          }
          syncHeaderMetrics(itemId);
        };
        // The first measurement comes from the observer (after layout, before
        // the frame is painted), never from here: this callback runs inside
        // React's commit, before the card's own layout effects re-render it
        // (an image card learns its width there and only then reserves its
        // picture's room). A height read now is a passing one; handed to
        // Pierre, it shrinks the card for one layout, Pierre keeps the rows
        // below still by scrolling up by the difference, and when the real
        // height lands the card (now the anchor) pushes them back down:
        // a jump of the card's height.
        const observer = new ResizeObserver(report);
        observer.observe(el);
        headerObserversRef.current.set(itemId, observer);
      };
      headerMeasureRefs.current.set(itemId, callback);
      return callback;
    },
    [syncHeaderMetrics],
  );

  useEffect(() => {
    const observers = headerObserversRef.current;
    return () => {
      for (const observer of observers.values()) observer.disconnect();
      observers.clear();
    };
  }, []);

  // An item that stops being measured goes back to the fixed header height.
  const prevMeasuredHeaderItemIdsRef = useRef(measuredHeaderItemIds);
  useEffect(() => {
    const prev = prevMeasuredHeaderItemIdsRef.current;
    if (prev === measuredHeaderItemIds) return;
    prevMeasuredHeaderItemIdsRef.current = measuredHeaderItemIds;
    for (const id of prev) {
      if (measuredHeaderItemIds.has(id)) continue;
      measuredHeaderHeightsRef.current.delete(id);
      syncHeaderMetrics(id);
    }
  }, [measuredHeaderItemIds, syncHeaderMetrics]);

  // --- Lazy full-content hunk expansion via CodeView item updates (P5) --------

  // Per-item augmentation bookkeeping. `status` guards against double-fetch /
  // fetch storms (an item can re-fire onPostRender on every scroll-driven
  // remount of its element); `controller` lets us abort an in-flight fetch when
  // the diff switches or the component unmounts. Keyed by CodeView item id.
  // `generation` is the fileSetKey at fetch start. It makes stale entries
  // self-invalidating across diff switches: the remounted CodeView's first
  // postRender wave fires BEFORE the diff-switch reset effect can clear this
  // map (layout vs passive effect timing), so an entry from the previous diff
  // must not satisfy the dedup guard — and a fetch from the previous diff must
  // never write into the new diff's (same-id) item.
  const augmentRef = useRef<
    Map<
      string,
      { status: 'pending' | 'done' | 'error'; controller: AbortController; generation: string }
    >
  >(new Map());
  // reviewBase / itemIdToFile / fileSetKey read through refs so the stable
  // onPostRender callback always sees the latest values without changing
  // identity (which would otherwise churn the CodeView options object).
  const reviewBaseRef = useRef(reviewBase);
  reviewBaseRef.current = reviewBase;
  const reviewSnapshotIdRef = useRef(reviewSnapshotId);
  reviewSnapshotIdRef.current = reviewSnapshotId;
  const contextExpansionAvailableRef = useRef(contextExpansionAvailable);
  contextExpansionAvailableRef.current = contextExpansionAvailable;
  const fetchFileContentRef = useRef(fetchFileContent);
  fetchFileContentRef.current = fetchFileContent;
  const keptWholeFilesRef = useRef(createKeptWholeFiles());
  // Shared with the semantic diff's read of the same file (#4147).
  const readWholeFileFromReview = useStableCallback((file: DiffFile, signal: AbortSignal): Promise<WholeFileText | null> =>
    loadReviewFileContents(
      { path: file.path, oldPath: file.oldPath, base: reviewBaseRef.current, snapshot: reviewSnapshotIdRef.current, patch: file.patch },
      signal,
    ),
  );
  const wholeFileReader = fetchFileContent ?? (!readOnly && contextExpansionAvailable ? readWholeFileFromReview : undefined);
  const wholeFileReaderRef = useRef(wholeFileReader);
  wholeFileReaderRef.current = wholeFileReader;
  const itemIdToFileRef = useRef(itemIdToFile);
  itemIdToFileRef.current = itemIdToFile;
  const fileSetKeyRef = useRef(fileSetKey);
  fileSetKeyRef.current = fileSetKey;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  // --- Edit-to-suggestion sessions (EXPERIMENTAL, flag-gated) -----------------
  // One file at a time; the editor chunk lazy-loads on first entry; the item's
  // pristine FileDiffMetadata is deep-cloned before the session and restored
  // (via version bump + updateItem) when it ends. See useEditSession.
  const editEnabled = enableEditSuggestions && onAddSuggestionsForFile != null;
  // A pending "Make annotation" request from the edit session's Selection
  // Action popover. The Pierre popover (shadow DOM) only snapshots the
  // selection; the actual comment entry is the app's own CommentPopover,
  // anchored at the snapshotted rect — focusing an input inside the editor's
  // popover would blur the editor, collapse the selection, and tear the
  // popover down mid-typing, so entry deliberately lives OUTSIDE the editor.
  const [selectionAnnotationRequest, setSelectionAnnotationRequest] =
    useState<EditSelectionAnnotationRequest | null>(null);
  const editSession = useEditSession({
    enabled: editEnabled,
    viewerRef,
    itemIdToFileRef,
    fileSetKeyRef,
    reviewBaseRef,
    reviewSnapshotIdRef,
    annotationsRef,
    onAddSuggestions: onAddSuggestionsForFile,
    onSelectionAnnotation: onAddEditorCommentForFile ? setSelectionAnnotationRequest : undefined,
    refreshItem,
  });
  // Surface a mid-session comment inside the editor as a marker as soon as it
  // lands in the annotations prop. Stable callback; no-op outside a session.
  const refreshEditSessionMarkers = editSession.refreshMarkers;
  useEffect(() => {
    refreshEditSessionMarkers();
  }, [annotations, refreshEditSessionMarkers]);

  const lastScrollTsRef = useRef(0);
  const warmUpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warmedUpRef = useRef(new Map<string, string>());
  const highlightPool = useWorkerPool();
  const highlightPoolRef = useRef(highlightPool);
  highlightPoolRef.current = highlightPool;
  const scheduleWarmUp = useCallback((delay: number) => {
    if (warmUpTimerRef.current != null) clearTimeout(warmUpTimerRef.current);
    warmUpTimerRef.current = setTimeout(() => warmUpVisibleFile(), delay);
  }, []);
  const warmUpVisibleFile = useStableCallback(() => {
    warmUpTimerRef.current = null;
    const restingFor = Date.now() - lastScrollTsRef.current;
    if (restingFor < WARM_UP_REST_MS) return scheduleWarmUp(WARM_UP_REST_MS - restingFor + 10);
    const poolStats = highlightPoolRef.current?.getStats();
    if (poolStats != null && poolStats.queuedTasks + poolStats.activeTasks > 0) return scheduleWarmUp(WARM_UP_STEP_MS);
    const viewer = viewerRef.current?.getInstance();
    const scroller = scrollRef.current;
    if (viewer == null || scroller == null) return;
    const port = scroller.getBoundingClientRect();
    const viewTop = Math.max(port.top, 0);
    const viewBottom = Math.min(port.bottom, window.innerHeight);
    const generation = fileSetKeyRef.current;
    const pool = highlightPoolRef.current;
    if (pool == null || !pool.isWorkingPool()) return;
    let next: { id: string; lines: number; fileDiff: FileDiffMetadata; text: WholeFileText } | null = null;
    for (const rendered of viewer.getRenderedItems()) {
      if (rendered.type !== 'diff' || rendered.item.fileDiff.isPartial !== true || rendered.item.fileDiff.cacheKey == null) continue;
      if (warmedUpRef.current.get(rendered.id) === generation || previewAppliedRef.current.has(rendered.id)) continue;
      const box = rendered.element?.getBoundingClientRect();
      if (box == null || box.bottom <= viewTop || box.top >= viewBottom) continue;
      const text = keptWholeFilesRef.current.peek(rendered.id, generation);
      if (text == null || text.oldContent == null || text.newContent == null || !warmsUpAtRest(text)) continue;
      const lines = wholeFileLines(text);
      if (next == null || lines < next.lines) next = { id: rendered.id, lines, fileDiff: rendered.item.fileDiff, text };
    }
    if (next == null) return;
    warmedUpRef.current.set(next.id, generation);
    const file = itemIdToFileRef.current.get(next.id);
    if (file == null) return scheduleWarmUp(WARM_UP_STEP_MS);
    try {
      const whole = hydratePartialDiff('clone', next.fileDiff, {
        oldFile: { name: file.oldPath || file.path, contents: next.text.oldContent ?? '' },
        newFile: { name: file.path, contents: next.text.newContent ?? '' },
      });
      pool.primeDiffHighlightCache(whole).catch(() => {});
    } catch {
      return scheduleWarmUp(WARM_UP_STEP_MS);
    }
    scheduleWarmUp(WARM_UP_STEP_MS);
  });
  useEffect(() => () => {
    if (warmUpTimerRef.current != null) clearTimeout(warmUpTimerRef.current);
  }, []);

  const AUGMENT_APPLY_IDLE_MS = 150;
  const pendingAugmentAppliesRef = useRef(new Map<string, () => void>());
  const augmentFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushAugmentApplies = useCallback(() => {
    augmentFlushTimerRef.current = null;
    const idleFor = Date.now() - lastScrollTsRef.current;
    if (idleFor < AUGMENT_APPLY_IDLE_MS) {
      augmentFlushTimerRef.current = setTimeout(flushAugmentApplies, AUGMENT_APPLY_IDLE_MS - idleFor + 10);
      return;
    }
    const applies = [...pendingAugmentAppliesRef.current.values()];
    pendingAugmentAppliesRef.current.clear();
    for (const apply of applies) apply();
  }, []);
  const queueAugmentApply = useCallback((itemId: string, apply: () => void) => {
    pendingAugmentAppliesRef.current.set(itemId, apply);
    if (augmentFlushTimerRef.current == null) augmentFlushTimerRef.current = setTimeout(flushAugmentApplies, AUGMENT_APPLY_IDLE_MS);
  }, [flushAugmentApplies]);
  useEffect(() => () => {
    if (augmentFlushTimerRef.current != null) clearTimeout(augmentFlushTimerRef.current);
  }, []);
  const landingsRef = useRef(new Map<string, () => boolean>());
  const landingFrameRef = useRef<number | null>(null);
  const landInFrame = useCallback((itemId: string, decide: () => boolean) => {
    landingsRef.current.set(itemId, decide);
    landingFrameRef.current ??= requestAnimationFrame(() => {
      landingFrameRef.current = null;
      const decisions = [...landingsRef.current.values()];
      landingsRef.current.clear();
      if (decisions.map((decide) => decide()).includes(true)) viewerRef.current?.getInstance()?.render(true);
    });
  }, []);
  useEffect(() => () => {
    if (landingFrameRef.current != null) cancelAnimationFrame(landingFrameRef.current);
  }, []);

  const [semanticNotes, setSemanticNotes] = useState<ReadonlyMap<string, SemanticMinimapNote[]>>(new Map());
  const openHeldFolds = useStableCallback((itemId: string, fileDiff: FileDiffMetadata, annotations: readonly { side: string; lineNumber: number }[] | undefined): FileDiffMetadata => {
    const path = itemIdToFileRef.current.get(itemId)?.path;
    const pick = selectedLinesRef.current;
    const held = heldOldLines(annotations, annotationsRef.current.filter((a) => a.filePath === path), pick?.id === itemId ? pick.range : null);
    return openFoldsHolding(fileDiff, held, itemId);
  });
  // The person's own "Show in the diff" choice for a file, shared with its tab (undefined: none).
  const choiceKeyOf = useStableCallback((itemId: string): string | null => {
    const file = itemIdToFileRef.current.get(itemId);
    return file ? semanticChoiceKey(file.path, file.patch) : null;
  });
  const semanticChoicesRef = useRef(semanticChoices);
  semanticChoicesRef.current = semanticChoices;
  const choiceOf = useStableCallback((itemId: string): boolean | undefined => {
    const key = semanticChoicesRef.current ? choiceKeyOf(itemId) : null;
    return key ? semanticChoicesRef.current!.get(key) : undefined;
  });
  // The fork threw while drawing this file's semantic diff (guardSemanticDrawing): say so once in the
  // console and draw that file plain; its note stays, as one not shown in the diff.
  const semanticDrawFailed = useStableCallback((instance: object, error: unknown) => {
    const itemId = itemIdOf(viewerRef.current?.getInstance(), instance);
    const pair = itemId == null ? undefined : semDiffsRef.current.get(itemId);
    if (itemId == null || !pair || semUndrawableRef.current.get(itemId) === (pair.patch ?? '')) return;
    semUndrawableRef.current.set(itemId, pair.patch ?? '');
    console.warn(`Semantic diff of ${itemIdToFilePath.get(itemId) ?? itemId} could not be drawn; showing its plain diff: ${error instanceof Error ? error.message : String(error)}`);
    queueMicrotask(() => {
      if (semDiffsRef.current.get(itemId) === pair) showSemantic(itemId, false);
    });
  });
  const showSemantic = useStableCallback((itemId: string, wanted: boolean) => {
    const pair = semDiffsRef.current.get(itemId);
    const handle = viewerRef.current;
    const item = handle?.getItem(itemId);
    if (!pair || handle == null || item == null || item.type !== 'diff') return;
    if (itemId === editSession.editingItemIdRef.current) return;
    const on = wanted && semUndrawableRef.current.get(itemId) !== (pair.patch ?? '');
    if (on) guardSemanticDrawing(itemInstance(handle.getInstance(), itemId), semanticDrawFailed);
    const state = semStateRef.current.get(itemId);
    const pending = pendingSummaryRef.current.get(itemId);
    pendingSummaryRef.current.delete(itemId);
    if (state && state.status !== 'working') semStateRef.current.set(itemId, { status: on ? 'semantic' : 'off', summary: pending ?? state.summary });
    const next = on ? openHeldFolds(itemId, pair.semantic, item.annotations) : pair.plain;
    const notePath = itemIdToFilePath.get(itemId);
    setSemanticNotes((current) => {
      if (!on && !current.has(itemId)) return current;
      const map = new Map(current);
      if (on && notePath) map.set(itemId, semanticMinimapNotes(notePath, (pair.semantic as { semanticOperations?: readonly SemanticDiffOperation[] }).semanticOperations ?? []));
      else map.delete(itemId);
      return map;
    });
    if (previewAppliedRef.current.has(itemId)) {
      fullDiffsRef.current.set(itemId, next);
      refreshItem(itemId);
      return;
    }
    item.fileDiff = next;
    item.version = (item.version ?? 0) + 1;
    handle.updateItem(item);
  });

  const heldLengthRef = useRef<LengthHold | null>(null);
  const toggleInPlace = useStableCallback((itemId: string, on: boolean) => {
    const root = scrollRef.current;
    const page = root && (scrollsWithPageRef.current ? pageScrollRef.current?.page ?? null : root);
    const node = itemNodeRef.current.get(itemId);
    const most = page ? Math.ceil(node?.isConnected ? node.getBoundingClientRect().height : page.clientHeight) : 0;
    holdScrollLength(heldLengthRef, root, page, most);
    showSemantic(itemId, on);
  });
  useEffect(() => () => void heldLengthRef.current?.(), [fileSetKey]);
  // The switch flipped in the file's own tab: this view's drawing of it follows.
  useEffect(() => semanticChoices?.subscribe((key, on) => {
    if (!semanticEnabledRef.current) return;
    for (const itemId of semDiffsRef.current.keys()) {
      if (choiceKeyOf(itemId) !== key) continue;
      const status = semStateRef.current.get(itemId)?.status;
      if (status === 'semantic' || status === 'off') {
        if ((status === 'semantic') !== on) toggleInPlace(itemId, on);
      }
    }
  }), [semanticChoices, choiceKeyOf, toggleInPlace]);

  const allMinimapMarks = useMemo(
    () => (semanticNotes.size === 0 ? minimapMarks : [...(minimapMarks ?? []), ...[...semanticNotes.values()].flat()]),
    [minimapMarks, semanticNotes],
  );

  const semanticWasEnabledRef = useRef(semanticEnabled);
  const semanticAskedForRef = useRef(new Set<string>());
  useEffect(() => {
    if (semanticEnabled && !semanticWasEnabledRef.current) semanticAskedForRef.current = new Set([...itemNodeRef.current.keys()].filter((itemId) => !semDiffsRef.current.has(itemId)).map((itemId) => `${fileSetKeyRef.current}::${itemId}`));
    semanticWasEnabledRef.current = semanticEnabled;
    for (const itemId of semDiffsRef.current.keys()) showSemantic(itemId, semanticEnabled);
    for (const itemId of semStateRef.current.keys()) if (!semDiffsRef.current.has(itemId) || itemId === editSession.editingItemIdRef.current) refreshItem(itemId);
  }, [semanticEnabled, showSemantic, refreshItem]);

  const reportPowerUp = useStableCallback(() => {
    if (!onPowerUpStatus) return;
    let asking = 0;
    let links = 0;
    let answered = 0;
    let unavailable: PowerUpFileState['state'] | null = null;
    for (const entry of powerUpFilesRef.current.values()) {
      if (entry.state === 'asking') asking++;
      else if (entry.state === 'ok') {
        answered++;
        links += entry.links.length;
      } else unavailable ??= entry.state;
    }
    onPowerUpStatus({ asking, answered, links, unavailable });
  });

  const swapsUnseen = useStableCallback((itemId: string, secondOpinion: boolean) => {
    const scroller = scrollRef.current;
    const page = scroller && (scrollsWithPageRef.current ? pageScrollRef.current?.page ?? null : scroller);
    const engaged = engagedRef.current || readingRef.current?.engaged() === true || (page?.scrollTop ?? 0) > 0;
    const asked = !secondOpinion && semanticAskedForRef.current.delete(`${fileSetKeyRef.current}::${itemId}`);
    if (!engaged || asked) return true;
    if (!page) return false;
    const pageBox = page === document.documentElement ? { top: 0, bottom: window.innerHeight } : page.getBoundingClientRect();
    const viewTop = Math.max(0, pageBox.top);
    const viewBottom = Math.min(window.innerHeight, pageBox.bottom);
    const ownBox = scroller.getBoundingClientRect();
    if (viewBottom <= viewTop || ownBox.width === 0 || ownBox.height === 0) return false;
    if (page.scrollHeight - page.scrollTop - page.clientHeight <= viewBottom - viewTop) return false;
    const node = itemNodeRef.current.get(itemId);
    const anyNode = node?.isConnected ? node : [...itemNodeRef.current.values()].find((candidate) => candidate.isConnected);
    const speed = performance.now() - scrollSpeedRef.current.at < SCROLL_SPEED_FRESH_MS ? scrollSpeedRef.current.pxPerMs : 0;
    const margin = Math.max(stickyHeaderHeight(anyNode), speed * SWAP_LEAD_MS);
    if (node?.isConnected) return node.getBoundingClientRect().top >= viewBottom + margin;
    const viewer = viewerRef.current?.getInstance();
    const top = viewer?.getTopForItem(itemId);
    return top != null && viewer != null && top >= viewer.getScrollTop() + viewer.getHeight() + margin;
  });

  const applySemanticResult = useStableCallback((
    itemId: string,
    file: DiffFile,
    oldText: string,
    newText: string,
    generation: string,
    stale: () => boolean,
    result: SemDiffResult,
    onDropped: () => void,
    swap = true,
    signal?: AbortSignal,
    secondOpinion = false,
  ) => {
    queueAugmentApply(itemId, () => {
      if (stale()) {
        if (fileSetKeyRef.current === generation && semTextsRef.current.get(itemId)?.signal === signal && semStateRef.current.get(itemId)?.status === 'working') onDropped();
        return;
      }
      const liveHandle = viewerRef.current;
      const item = liveHandle?.getItem(itemId);
      if (liveHandle == null || item == null || item.type !== 'diff' || itemId === editSession.editingItemIdRef.current) {
        onDropped();
        return;
      }
      const links = result.secondOpinion?.links ?? [];
      const powered = powerUpRef.current?.active === true;
      const semantic = semanticFileDiff(
        result,
        file,
        oldText,
        newText,
        `${generation}::${itemId}#semantic${links.length > 0 ? `:${links.map((link) => link.candidateId).join(',')}` : ''}`,
        (op, index) => (links.some((link) => link.operationIndex === index) ? { ...op, origin: 'second-opinion' } : powered ? { ...op, origin: 'engine' } : op),
      );
      if (!semantic) {
        onDropped();
        return;
      }
      const previous = semDiffsRef.current.get(itemId);
      const plain = previous?.plain ?? (previewAppliedRef.current.has(itemId) ? fullDiffsRef.current.get(itemId) ?? item.fileDiff : item.fileDiff);
      const landed = { plain, semantic, patch: result.patch };
      semDiffsRef.current.set(itemId, landed);
      landInFrame(itemId, () => {
        if (stale() || semDiffsRef.current.get(itemId) !== landed) return false;
        const drawnSemantic = previous != null && semStateRef.current.get(itemId)?.status === 'semantic';
        // Switched off by the person (here or in the file's tab): it stays off.
        if (choiceOf(itemId) === false) {
          semStateRef.current.set(itemId, { status: 'off', summary: result.summary });
          pendingSummaryRef.current.delete(itemId);
          if (drawnSemantic) {
            showSemantic(itemId, false);
            return true;
          }
          refreshItem(itemId);
          return false;
        }
        if (swap &&!arrowLoadedRef.current.has(`${generation}::${itemId}`) && swapsUnseen(itemId, secondOpinion)) {
          semStateRef.current.set(itemId, { status: 'off', summary: result.summary });
          pendingSummaryRef.current.delete(itemId);
          showSemantic(itemId, semanticEnabledRef.current);
          return true;
        }
        if (drawnSemantic) pendingSummaryRef.current.set(itemId, result.summary);
        else semStateRef.current.set(itemId, { status: 'off', summary: result.summary });
        refreshItem(itemId);
        return false;
      });
    });
  });

  const runPowerUp = useStableCallback((itemId: string) => {
    const client = semClientRef.current;
    const texts = semTextsRef.current.get(itemId);
    const powerUp = powerUpRef.current;
    if (!client || !texts || !powerUp?.active) return;
    const { file, oldText, newText, generation, signal } = texts;
    const stale = () => signal.aborted || fileSetKeyRef.current !== generation || powerUpRef.current !== powerUp;
    const hadLinks = (powerUpFilesRef.current.get(itemId)?.links.length ?? 0) > 0;
    powerUpFilesRef.current.set(itemId, { state: 'asking', links: [] });
    reportPowerUp();
    void client.diff(file.path, oldText, newText, signal, powerUp).then((result) => {
      if (stale()) return;
      const report = result?.secondOpinion;
      if (!result || !report) {
        powerUpFilesRef.current.set(itemId, { state: 'failed', links: [] });
        reportPowerUp();
        return;
      }
      if (report.state !== 'ok') {
        powerUpFilesRef.current.set(itemId, { state: report.state, links: [] });
        reportPowerUp();
        return;
      }
      powerUpFilesRef.current.set(itemId, { state: 'ok', links: report.links });
      reportPowerUp();
      if (report.links.length === 0 && !hadLinks && !semDiffsRef.current.has(itemId)) return;
      applySemanticResult(itemId, file, oldText, newText, generation, stale, result, () => {}, true, undefined, true);
    });
  });

  const runSemantic = useStableCallback((
    itemId: string,
    file: DiffFile,
    oldText: string | null,
    newText: string | null,
    generation: string,
    signal: AbortSignal,
    swap = true,
  ) => {
    const client = semClientRef.current;
    if (!client || oldText == null || newText == null || !client.supports(file.path)) return;
    const stale = () => signal.aborted || fileSetKeyRef.current !== generation;
    semTextsRef.current.set(itemId, { file, oldText, newText, generation, signal });
    semStateRef.current.set(itemId, { status: 'working' });
    refreshItem(itemId);
    const settleEmpty = () => {
      semStateRef.current.delete(itemId);
      refreshItem(itemId);
    };
    void client.diff(file.path, oldText, newText, signal).then((result) => {
      if (stale()) {
        if (semTextsRef.current.get(itemId)?.signal === signal && semStateRef.current.get(itemId)?.status === 'working') settleEmpty();
        return;
      }
      if (!result) settleEmpty();
      else applySemanticResult(itemId, file, oldText, newText, generation, stale, result, settleEmpty, swap, signal);
      runPowerUp(itemId);
    });
  });

  const rejectedKey = powerUp?.rejected.join(',') ?? '';
  const powerUpActive = powerUp?.active === true;
  const powerUpStream = powerUpActive && powerUpMotion === 'stream';
  const powerUpStreamRef = useRef(powerUpStream);
  powerUpStreamRef.current = powerUpStream;
  useEffect(() => {
    if (!powerUpStream) return;
    for (const node of scrollRef.current?.querySelectorAll<HTMLElement>('diffs-container') ?? []) keepPowerUpInStep(node);
    restartPowerUpStream();
  }, [powerUpStream]);
  const powerUpRetry = powerUp?.retry ?? 0;
  const settingsRevision = powerUp?.settingsRevision ?? 0;
  const previousSettingsRevision = useRef(settingsRevision);
  useEffect(() => {
    const providerChanged = previousSettingsRevision.current !== settingsRevision;
    previousSettingsRevision.current = settingsRevision;
    if (!powerUpActive || providerChanged) {
      const client = semClientRef.current;
      const config = powerUpRef.current;
      const restoring = new Set<string>();
      for (const [itemId, entry] of powerUpFilesRef.current) {
        const texts = semTextsRef.current.get(itemId);
        if (entry.links.length === 0 || !client || !texts) continue;
        restoring.add(itemId);
        const { file, oldText, newText, generation, signal } = texts;
        const stale = () => signal.aborted || fileSetKeyRef.current !== generation || powerUpRef.current !== config;
        if (powerUpActive) {
          showSemantic(itemId, false);
          semDiffsRef.current.delete(itemId);
          semStateRef.current.delete(itemId);
          refreshItem(itemId);
        }
        void client.diff(file.path, oldText, newText, signal).then((result) => {
          if (stale()) return;
          if (result) applySemanticResult(itemId, file, oldText, newText, generation, stale, result, () => {}, true, undefined, true);
          if (powerUpActive) runPowerUp(itemId);
        });
      }
      powerUpFilesRef.current = new Map();
      reportPowerUp();
      if (powerUpActive) {
        for (const itemId of semTextsRef.current.keys()) if (!restoring.has(itemId)) runPowerUp(itemId);
      }
      return;
    }
    for (const [itemId, entry] of powerUpFilesRef.current) {
      if (entry.state !== 'ok' || entry.links.some((link) => powerUpRef.current?.rejected.includes(link.candidateId))) runPowerUp(itemId);
    }
    for (const itemId of semTextsRef.current.keys()) if (!powerUpFilesRef.current.has(itemId)) runPowerUp(itemId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rejectedKey, powerUpActive, powerUpRetry, settingsRevision]);

  const prefetchWholeFile = useCallback((itemId: string) => {
    const hostRead = fetchFileContentRef.current;
    const semClient = semClientRef.current;
    if (hostRead && (!semClient || !semanticEnabledRef.current)) return;
    const augmentState = augmentRef.current;
    const generation = fileSetKeyRef.current;
    const existing = augmentState.get(itemId);
    if (existing) {
      if (existing.generation === generation) return;
      existing.controller.abort();
    }
    const file = itemIdToFileRef.current.get(itemId);
    if (file == null) return;
    const controller = new AbortController();
    const bothSides = file.status === 'modified' || file.status === 'renamed';
    const reads = hostRead ? bothSides && semClient != null && semClient.supports(file.path) : bothSides && !readOnlyRef.current && contextExpansionAvailableRef.current;
    if (!reads) {
      augmentState.set(itemId, { status: 'done', controller, generation });
      return;
    }
    augmentState.set(itemId, { status: 'pending', controller, generation });
    const isStale = () => controller.signal.aborted || fileSetKeyRef.current !== generation;
    (hostRead ? hostRead(file, controller.signal, { background: true }) : readWholeFileFromReview(file, controller.signal)).then(
      (data) => {
        if (isStale()) return;
        if (data) keptWholeFilesRef.current.keep(itemId, generation, data);
        augmentState.set(itemId, { status: 'done', controller, generation });
        if (warmUpTimerRef.current == null) scheduleWarmUp(WARM_UP_REST_MS);
        if (data?.oldContent != null && data.newContent != null && isContentConsistentWithPatch(file.patch, data.oldContent, data.newContent)) {
          runSemantic(itemId, file, data.oldContent, data.newContent, generation, controller.signal);
        }
      },
      () => {
        if (!isStale()) augmentState.set(itemId, { status: 'error', controller, generation });
        else if (augmentState.get(itemId)?.controller === controller) augmentState.delete(itemId);
      },
    );
  }, [readWholeFileFromReview, scheduleWarmUp, runSemantic]);

  // A host's reader, for the arrows: Pierre shows them on a partial diff once it has a loader, and calls it on the first
  // click. It parks the click's opening, swaps in the whole file and highlights that off the main thread.
  const [wholeFileGone, setWholeFileGone] = useState(false);
  const wholeFileGoneRef = useRef(wholeFileGone);
  wholeFileGoneRef.current = wholeFileGone;
  useEffect(() => setWholeFileGone(false), [fileSetKey]);
  const wholeFileFailedRef = useRef(0);
  const loadWholeFile = useStableCallback((fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
    const generation = fileSetKeyRef.current;
    const entry = [...itemIdToFileRef.current].find(([, candidate]) => candidate.path === fileDiff.name);
    const read = wholeFileReaderRef.current;
    // No text to open: no arrows, and a promise that stays open, since Pierre logs a rejection and throws on an empty answer.
    const none = () => {
      if (fetchFileContentRef.current && fileSetKeyRef.current === generation) setWholeFileGone(true);
      return new Promise<never>(() => {});
    };
    if (!entry || !read) return none();
    const [itemId, file] = entry;
    if (previewAppliedRef.current.has(itemId)) return new Promise<never>(() => {});
    const controller = new AbortController();
    const prior = augmentRef.current.get(itemId);
    if (prior?.status === 'pending') prior.controller.abort();
    else if (prior) retiredControllersRef.current.push({ controller: prior.controller, generation: prior.generation });
    augmentRef.current.set(itemId, { status: 'pending', controller, generation });
    // The arrows say a read is on its way (SCROLLS_WITH_PAGE_CSS): the click's rows arrive with it.
    const shown = viewerRef.current?.getInstance()?.getRenderedItems().find((candidate) => candidate.id === itemId)?.element;
    shown?.setAttribute('data-reading-whole-file', '');
    return keptWholeFilesRef.current.read(itemId, generation, () => read(file, controller.signal)).finally(() => shown?.removeAttribute('data-reading-whole-file')).then(
      (data) => {
        augmentRef.current.set(itemId, { status: 'done', controller, generation });
        if (data?.oldContent == null || data.newContent == null) return none();
        // The file may have moved on since this diff was captured: whole text that no longer fits would break the layout.
        if (!isContentConsistentWithPatch(file.patch, data.oldContent, data.newContent)) return none();
        if (semTextsRef.current.get(itemId)?.generation !== generation) runSemantic(itemId, file, data.oldContent, data.newContent, generation, viewRunsRef.current.signal);
        return {
          oldFile: { name: file.oldPath || file.path, contents: data.oldContent },
          newFile: { name: file.path, contents: data.newContent },
        };
      },
      // The read failed: the arrows stay, and Pierre's next click asks again. Nobody is waiting on one this view let go of.
      (cause: unknown) => {
        augmentRef.current.set(itemId, { status: 'done', controller, generation });
        if (controller.signal.aborted || fileSetKeyRef.current !== generation) return new Promise<never>(() => {});
        wholeFileFailedRef.current += 1;
        throw cause;
      },
    );
  });
  // Only a file with both sides has anything to open.
  const opensWholeFiles = !!wholeFileReader && !wholeFileGone && files.some((file) => file.status === 'modified' || file.status === 'renamed');
  // Flush, one file per viewer (the PR page): while its whole text is unread, Pierre would close the file with a
  // "More unchanged context may be available" row (a loader, a partial diff). It is hidden and its room given back.
  const flushesFiles = flushFiles && scrollsWithPage && files.length === 1;
  const hidesTrailingRow = (item: CodeViewItem<DiffAnnotationMetadata>) =>
    item.type === 'diff' &&
    opensWholeFiles &&
    item.collapsed !== true &&
    item.fileDiff.isPartial &&
    (item.fileDiff.type === 'change' || item.fileDiff.type === 'rename-changed') &&
    item.fileDiff.hunks.length > 0;
  // Nothing is read for it: the row stays hidden until an arrow above it opens the file's whole text.
  const syncTrailingRow = (node: HTMLElement, item: CodeViewItem<DiffAnnotationMetadata>) => {
    const unread = hidesTrailingRow(item);
    node.toggleAttribute('data-trailing-unread', unread);
    setTrailingUnread(unread);
  };

  // A comment on a line an arrow opened, after a reload: the gap is closed again. Open what holds it (a first read if
  // need be), then scroll, once the rows are there. Answers whether it took the jump on.
  const markExpanded = useStableCallback((itemId: string) => {
    arrowLoadedRef.current.add(`${fileSetKeyRef.current}::${itemId}`);
  });
  const revealClosedLines = useStableCallback((itemId: string, ann: CodeAnnotation | null, range: SelectedLineRange, onDone: () => void): (() => void) | null => {
    const file = itemIdToFileRef.current.get(itemId);
    const side = range.side === 'deletions' ? 'old' : 'new';
    if (!file || !wholeFileReaderRef.current || (ann && isFileScopedAnnotation(ann))) return null;
    if (isLineRangeInPatch(file.patch, Math.min(range.start, range.end), Math.max(range.start, range.end), side)) return null;
    markExpanded(itemId);
    let frame = 0;
    let asked = false;
    const failures = wholeFileFailedRef.current;
    const deadline = performance.now() + REVEAL_WAIT_MS;
    const step = () => {
      const viewer = viewerRef.current?.getInstance();
      const rendered = viewer?.getRenderedItems().find((candidate) => candidate.id === itemId);
      const instance = rendered?.type === 'diff' ? rendered.instance : null;
      const fileDiff = rendered?.type === 'diff' ? rendered.item.fileDiff : null;
      if (wholeFileGoneRef.current || wholeFileFailedRef.current !== failures || performance.now() > deadline) return onDone();
      if (instance && fileDiff && !fileDiff.isPartial) {
        for (const line of [range.start, range.end]) instance.revealLine(newLineOf(fileDiff, line, side));
        return onDone();
      }
      // The arrows' own path, opening nothing yet: it starts the read.
      if (instance && fileDiff && !asked) {
        asked = true;
        instance.expandHunk(0, 'up', 0);
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  });

  // (Re)apply search marks for ONE item's node. Called on every render of that
  // item (onPostRender mount/update) so marks survive CodeView's element
  // recycling — a recycled element is cleared and re-marked for whatever file it
  // now shows. `node` is the item's `<diffs-container>` element. Reads search
  // state through refs so the stable onPostRender callback stays identity-stable.
  const applyItemHighlights = useCallback((node: HTMLElement, itemId: string) => {
    const matches = matchesByItemIdRef.current.get(itemId) ?? [];
    applyItemSearchHighlights(node, searchQueryRef.current, matches, activeSearchMatchIdRef.current);
  }, []);

  // CodeView fires onPostRender for an item whenever it enters / updates within
  // the rendered window. Phase 'mount' (and 'update' for the first paint of a
  // freshly-seeded item) is the direct analogue of LazyFileDiff's
  // IntersectionObserver firing — so we trigger augmentation there. We ride
  // CodeView's existing virtualization rather than layering our own observer on
  // top (which would double-virtualize and fight the element pool).
  //
  // P6: the same per-item render cycle drives search-mark reconciliation. On
  // mount/update we (re)apply this item's marks (defends against recycling); on
  // unmount we clear them so a future reuse of the element starts clean. Marks
  // are reapplied via rAF so they land after CodeView has (re)written the item's
  // line DOM for this render — applying synchronously here could mark a tree
  // that's about to be overwritten.
  // Element -> owning item id, maintained by onPostRender below. CodeView
  // recycles <diffs-container> elements across items, so this is re-registered
  // on every mount/update and dropped on unmount.
  const nodeToItemIdRef = useRef(new WeakMap<HTMLElement, string>());
  const firstChangeShownRef = useRef(new Set<string>());
  const itemNodeRef = useRef(new Map<string, HTMLElement>());
  const revealOnArrivalRef = useRef(new Map<string, number>());

  const revealWhenDrawn = useStableCallback((itemId: string) => {
    const until = revealOnArrivalRef.current.get(itemId);
    if (until == null) return;
    if (performance.now() > until) {
      revealOnArrivalRef.current.delete(itemId);
      return;
    }
    const node = itemNodeRef.current.get(itemId);
    if (node != null && node.shadowRoot?.querySelector('[data-diff-span]') != null) {
      revealOnArrivalRef.current.delete(itemId);
      firstChangeShownRef.current.add(itemId);
      revealFirstChange(node);
      return;
    }
    requestAnimationFrame(() => revealWhenDrawn(itemId));
  });

  const revealOnArrival = useStableCallback((itemId: string) => {
    if (guideMount) return;
    const waiting = revealOnArrivalRef.current.has(itemId);
    revealOnArrivalRef.current.set(itemId, performance.now() + REVEAL_ON_ARRIVAL_MS);
    if (!waiting) requestAnimationFrame(() => revealWhenDrawn(itemId));
  });

  useEffect(() => {
    if (!scrollEl || !opensWholeFiles) return;
    let tapStart: { itemId: string; x: number; y: number } | null = null;
    const readAheadOfExpand = (event: Event) => {
      if (event.type === 'pointermove' && event instanceof PointerEvent && event.movementX === 0 && event.movementY === 0) return;
      const path = event.composedPath();
      if (!path.some((node) => node instanceof Element && (node.hasAttribute('data-expand-button') || node.hasAttribute('data-unmodified-lines')))) return;
      const host = path.find((node): node is HTMLElement => node instanceof HTMLElement && node.tagName === 'DIFFS-CONTAINER');
      const itemId = host ? nodeToItemIdRef.current.get(host) : undefined;
      if (itemId == null) return;
      if (event.type === 'click') {
        markExpanded(itemId);
        return;
      }
      const touch = (event as TouchEvent).changedTouches?.[0];
      if (event.type === 'touchstart') tapStart = touch ? { itemId, x: touch.clientX, y: touch.clientY } : null;
      else if (event.type === 'touchend') {
        if (tapStart?.itemId === itemId && touch && Math.hypot(touch.clientX - tapStart.x, touch.clientY - tapStart.y) < 10) markExpanded(itemId);
        tapStart = null;
        return;
      } else if (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' ')) markExpanded(itemId);
      if (fetchFileContentRef.current && !semanticEnabledRef.current) return;
      const rendered = viewerRef.current?.getInstance()?.getRenderedItems().find((candidate) => candidate.id === itemId);
      if (rendered?.type !== 'diff' || rendered.item.fileDiff.isPartial !== true) return;
      rendered.instance.expandHunk(0, 'up', 0);
    };
    const stopKeepingClicks = keepArrowClicks(scrollEl);
    scrollEl.addEventListener('pointermove', readAheadOfExpand, { passive: true });
    scrollEl.addEventListener('touchstart', readAheadOfExpand, { passive: true, capture: true });
    scrollEl.addEventListener('focusin', readAheadOfExpand);
    scrollEl.addEventListener('keydown', readAheadOfExpand, { capture: true });
    scrollEl.addEventListener('touchend', readAheadOfExpand, { passive: true, capture: true });
    scrollEl.addEventListener('click', readAheadOfExpand, { capture: true });
    return () => {
      stopKeepingClicks();
      scrollEl.removeEventListener('pointermove', readAheadOfExpand);
      scrollEl.removeEventListener('touchstart', readAheadOfExpand, { capture: true });
      scrollEl.removeEventListener('focusin', readAheadOfExpand);
      scrollEl.removeEventListener('keydown', readAheadOfExpand, { capture: true });
      scrollEl.removeEventListener('touchend', readAheadOfExpand, { capture: true });
      scrollEl.removeEventListener('click', readAheadOfExpand, { capture: true });
    };
  }, [scrollEl, opensWholeFiles]);

  useEffect(() => {
    if (!semanticEnabled) return;
    for (const itemId of itemNodeRef.current.keys()) if (!semDiffsRef.current.has(itemId)) prefetchWholeFile(itemId);
  }, [semanticEnabled, prefetchWholeFile]);

  // The host's line marks (hostLineMarks.ts): this view's file's, kept on its lines each time the file draws, and
  // again on every drawn file when they change.
  const onlyPath = files.length === 1 ? files[0]!.path : null;
  const lineMarks = useMemo(() => (onlyPath ? hostLineMarks.filter((mark) => mark.filePath === onlyPath) : NO_HOST_LINE_MARKS), [hostLineMarks, onlyPath]);
  const lineMarksRef = useRef(lineMarks);
  lineMarksRef.current = lineMarks;
  const onHostLineMarkRef = useRef(onHostLineMark);
  onHostLineMarkRef.current = onHostLineMark;
  useEffect(() => {
    for (const node of itemNodeRef.current.values()) if (node.shadowRoot) keepHostLineMarks(node.shadowRoot, lineMarks, onHostLineMarkRef.current);
  }, [lineMarks, onHostLineMark]);

  const handlePostRender = useStableCallback(
    (
      node: HTMLElement,
      _instance: unknown,
      phase: PostRenderPhase,
      context: CodeViewItem<DiffAnnotationMetadata>,
    ) => {
      if (context.type !== 'diff') return;
      if (!hasFirstCodePainted()) requestAnimationFrame(() => setTimeout(markFirstCodePainted, 0));
      if (phase === 'unmount') {
        clearItemSearchHighlights(node);
        if (node.shadowRoot) dropHostLineMarks(node.shadowRoot);
        nodeToItemIdRef.current.delete(node);
        if (itemNodeRef.current.get(context.id) === node) itemNodeRef.current.delete(context.id);
        return;
      }
      // Image-preview items take a per-item header height (see
      // syncHeaderMetrics). Capture the instance and (re)apply: a change to
      // the shared itemMetrics resets every instance, and this is the first
      // point after that reset where the item renders again.
      seedHintedHeaderMetrics();
      if (imagePreviewItemIdsRef.current.has(context.id) && isHeaderMetricsTarget(_instance)) {
        headerMetricsInstancesRef.current.set(context.id, _instance);
        syncHeaderMetrics(context.id);
      }
      // Track which item currently owns this <diffs-container> element so the
      // text-drag selection handler can resolve file identity from the
      // selection's shadow-root host. Registered on every mount/update because
      // CodeView recycles elements across items.
      nodeToItemIdRef.current.set(node, context.id);
      itemNodeRef.current.set(context.id, node);
      if (heldSelectionIdRef.current === context.id && context.fileDiff.isPartial !== true) setWholeAfterHold((n) => n + 1);
      if (flushesFiles) syncTrailingRow(node, context);
      if (powerUpStreamRef.current) keepPowerUpInStep(node);
      if (node.shadowRoot) keepHostLineMarks(node.shadowRoot, lineMarksRef.current, onHostLineMarkRef.current);
      prefetchWholeFile(context.id);
      const itemId = context.id;
      requestAnimationFrame(() => applyItemHighlights(node, itemId));
      if (!guideMount && !hasScrolledRef.current && !firstChangeShownRef.current.has(itemId)) {
        firstChangeShownRef.current.add(itemId);
        requestAnimationFrame(() => {
          if (!hasScrolledRef.current) revealFirstChange(node);
        });
      }
    },
  );

  // Parity with DiffViewer: dragging a text selection across multiple lines of
  // diff CONTENT (not the line-number gutter) opens the annotation toolbar for
  // that range. CodeView's enableLineSelection only starts drags from the
  // number column, so without this the all-files surface would silently lose
  // the select-code-text-to-annotate interaction the single-file panel has.
  // The owning file comes from the selection's shadow-root host element (each
  // item renders into its own <diffs-container>), mapped via nodeToItemIdRef.
  const handleContentTextSelection = useStableCallback(() => {
    requestAnimationFrame(() => {
      const root = scrollRef.current;
      const selection = getDiffSelection(root);
      if (!selection || selection.isCollapsed || !selection.toString().trim()) return;
      const anchorLine = getLineNumberFromNode(selection.anchorNode);
      const focusLine = getLineNumberFromNode(selection.focusNode);
      if (anchorLine == null || focusLine == null) return;
      // Single-line drags keep native copy behavior (same rule as DiffViewer).
      if (anchorLine === focusLine) return;
      const rootNode = selection.anchorNode?.getRootNode();
      const host = rootNode instanceof ShadowRoot ? rootNode.host : null;
      const itemId = host instanceof HTMLElement ? nodeToItemIdRef.current.get(host) : undefined;
      if (itemId == null) return;
      // Text drags inside an active editor are the editor's own selection.
      if (itemId === editSession.editingItemIdRef.current) return;
      const filePath = itemIdToFilePath.get(itemId);
      if (filePath == null) return;
      routeSelectionToToolbar(
        {
          start: Math.min(anchorLine, focusLine),
          end: Math.max(anchorLine, focusLine),
          side: getSideFromNode(selection.anchorNode),
        },
        filePath,
      );
      selection.removeAllRanges();
    });
  });

  // (Re)attach on fileSetKey: the CodeView remount recreates the container
  // element scrollRef points at, dropping any previously-attached listener.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const onPointerDown = () => {
      if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = null;
      }
      selectionSnapshotRef.current = snapshotDiffSelection(root);
    };
    const onCancel = () => {
      selectionSnapshotRef.current = null;
    };
    const onPointerUp = () => {
      clearTimer = setTimeout(() => {
        selectionSnapshotRef.current = null;
      }, 200);
    };
    root.addEventListener('pointerdown', onPointerDown, true);
    root.addEventListener('pointercancel', onCancel, true);
    root.addEventListener('pointerup', onPointerUp, true);
    const handler = () => handleContentTextSelection();
    root.addEventListener('mouseup', handler, true);
    return () => {
      if (clearTimer) clearTimeout(clearTimer);
      root.removeEventListener('pointerdown', onPointerDown, true);
      root.removeEventListener('pointercancel', onCancel, true);
      root.removeEventListener('pointerup', onPointerUp, true);
      root.removeEventListener('mouseup', handler, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileSetKey]);

  // Abort all in-flight content fetches on unmount.
  useEffect(() => {
    const augmentState = augmentRef.current;
    return () => {
      for (const { controller } of augmentState.values()) controller.abort();
      for (const { controller } of retiredControllersRef.current.splice(0)) controller.abort();
      augmentState.clear();
    };
  }, []);

  // When the query or the match set changes (but no item re-render is triggered),
  // re-apply marks across every currently-rendered item. onPostRender only fires
  // when an item mounts/updates/recycles, so a pure query change wouldn't repaint
  // existing rows without this. We read live rendered items from the viewer (each
  // carries its `<diffs-container>` element) and apply each item's own matches.
  // rAF defers one frame so any pending CodeView render settles first.
  useEffect(() => {
    const handle = viewerRef.current;
    if (handle == null) return;
    const raf = requestAnimationFrame(() => {
      const viewer = viewerRef.current?.getInstance();
      if (viewer == null) return;
      for (const rendered of viewer.getRenderedItems()) {
        if (rendered.type !== 'diff' || rendered.element == null) continue;
        applyItemHighlights(rendered.element, rendered.id);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [searchQuery, matchesByItemId, applyItemHighlights]);

  // O(1) active-match swap when stepping between matches: recolor just the
  // previously-active and newly-active marks across the whole container instead
  // of rebuilding every item's marks. Mirrors DiffViewer's swap effect.
  useEffect(() => {
    const container = scrollRef.current;
    if (container == null) return;
    swapActiveSearchHighlight(container, activeSearchMatchId);
  }, [activeSearchMatchId]);

  // Navigate to the active match: expand its owning file (if collapsed) and
  // scrollTo the line. scrollTo is DOM-independent (resolves the line top from
  // CodeView's layout model), so it works even when the target row is far
  // outside the rendered window — the line's marks then paint via onPostRender as
  // CodeView renders the row. rAF defers the scroll one frame so an expand's
  // layout settles before resolving the line top.
  // Gated on isActive (also a dep): scrolling while this panel is HIDDEN
  // resolves layout against a display:none container and there is no retry —
  // bail instead, and the isActive flip re-runs this effect so a match
  // selected while the panel was hidden scrolls once the panel is shown.
  // (Defined after the Markdown preview swap below, which must run first.)
  //
  // Source <-> Preview: swap each changed item's diff in place (hunkless
  // while previewed) and republish only that item.
  useEffect(() => {
    const handle = viewerRef.current;
    if (handle == null) return;
    const applied = previewAppliedRef.current;
    for (const { id } of identity.items) {
      const want = hunklessItemIds.has(id);
      if (want === applied.has(id)) continue;
      const item = handle.getItem(id);
      if (item == null || item.type !== 'diff') continue;
      if (want) {
        // Never swap the document out from under an edit session.
        if (id === editSession.editingItemIdRef.current) continue;
        fullDiffsRef.current.set(id, item.fileDiff);
        item.fileDiff = markdownPreviewFileDiff(item.fileDiff);
        applied.add(id);
      } else {
        const full = fullDiffsRef.current.get(id);
        if (full) item.fileDiff = full;
        fullDiffsRef.current.delete(id);
        applied.delete(id);
        // The header slot is back to the fixed FileHeader height.
        measuredHeaderHeightsRef.current.delete(id);
      }
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
      if (!want) syncHeaderMetrics(id);
    }
    // editingItemId: a swap held back for the editing file runs once it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hunklessItemIds, identity, editSession.editingItemId]);

  // A search hit in a previewed file shows that file as Source (v1: hits are
  // in the diff text).
  // The file in an edit session always shows its diff (the swap never takes
  // it out from under the editor), so a hit there scrolls, whatever its view.
  const activeMatchItemId = activeSearchMatch != null ? filePathToItemId.get(activeSearchMatch.filePath) ?? '' : '';
  const activeMatchPreviewed = activeSearchMatch != null
    && hunklessItemIds.has(activeMatchItemId)
    && activeMatchItemId !== editSession.editingItemId;

  // A match is brought into view once, when it becomes the active one (a new search, Enter / Shift+Enter), here or as
  // soon as this view is shown. The effect below also re-runs when the view becomes active again (in a guide, the
  // pointer entering the file's card) or re-renders, and must not then pull the reader back to the match. Brought only
  // as far as its card (LFS lines hidden), it goes on to its line once that line is drawn.
  const seenMatchRef = useRef<ReviewSearchMatch | null>(null);
  const matchRevealedRef = useRef<'no' | 'card' | 'line'>('no');
  if (activeSearchMatch !== seenMatchRef.current) {
    seenMatchRef.current = activeSearchMatch;
    matchRevealedRef.current = 'no';
  }
  useEffect(() => {
    if (!isActive) return;
    if (activeSearchMatch == null) return;
    const itemId = filePathToItemId.get(activeSearchMatch.filePath);
    if (itemId == null) return;
    // A Git LFS image card's pointer lines are hidden under its preview: the hit
    // brings the card into view rather than scrolling to a line that is not drawn.
    const hiddenLfsLines = activeMatchPreviewed && !previewItemIdsRef.current.has(itemId);
    const revealed = matchRevealedRef.current;
    if (revealed === 'line' || (revealed === 'card' && hiddenLfsLines)) return;
    if (activeMatchPreviewed && !hiddenLfsLines) {
      markdownPreviewRef.current?.show(activeSearchMatch.filePath, 'source');
      return;
    }
    const handle = viewerRef.current;
    if (handle == null) return;

    const item = handle.getItem(itemId);
    if (item != null && item.collapsed === true) {
      item.collapsed = false;
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
      syncAllCollapsedMirror();
      reportFileCollapsed(itemId, false);
    }

    // ReviewSearchSide: 'addition' -> additions, 'deletion' -> deletions,
    // 'context' -> additions (context rows carry the NEW-side line number in the
    // search index, so the additions side resolves the correct row).
    const side: 'additions' | 'deletions' =
      activeSearchMatch.side === 'deletion' ? 'deletions' : 'additions';
    const lineNumber = activeSearchMatch.lineNumber;
    const raf = requestAnimationFrame(() => {
      const viewer = viewerRef.current;
      if (viewer == null) return;
      matchRevealedRef.current = hiddenLfsLines ? 'card' : 'line';
      if (hiddenLfsLines) viewer.scrollTo({ type: 'item', id: itemId, align: 'start' });
      else viewer.scrollTo({ type: 'line', id: itemId, lineNumber, side, align: 'center' });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeSearchMatch, filePathToItemId, isActive, syncAllCollapsedMirror, reportFileCollapsed, activeMatchPreviewed]);

  // --- Annotations through CodeView item state (P4) ---------------------------

  // Set an item's review annotations and AI markers to the current per-file
  // projection, then republish that item only. This preserves CodeView scroll
  // state while streaming answers update their inline marker.
  const syncItemAnnotations = useCallback(
    (
      filePath: string,
      itemId: string,
      allAnnotations: CodeAnnotation[],
      allAIMessages: AIChatEntry[],
    ) => {
      const handle = viewerRef.current;
      const item = handle?.getItem(itemId);
      if (handle == null || item == null || item.type !== 'diff') return;
      item.annotations = projectFileAnnotations(
        allAnnotations,
        allAIMessages,
        filePath,
        prUrl,
        prDiffScope,
        contextNotesRef.current,
        hostLineNotesRef.current,
      );
      item.fileDiff = openHeldFolds(itemId, item.fileDiff, item.annotations);
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
    },
    [prUrl, prDiffScope, openHeldFolds],
  );

  // Keep review annotations incremental: a single add/edit/delete republishes
  // only files whose annotation signature changed. New diffs seed the current
  // projection during build, so this path never remounts CodeView.
  useEffect(() => {
    const handle = viewerRef.current;
    const prev = prevAnnotationsRef.current;
    prevAnnotationsRef.current = annotations;
    if (handle == null || prev === annotations) return;

    const signatures = (list: CodeAnnotation[]) => {
      const map = new Map<string, string>();
      for (const a of list) {
        const scope = a.scope ?? 'line';
        if (scope !== 'line' && scope !== 'file') continue;
        if (!annotationMatchesPrScope(a, prUrl, prDiffScope)) continue;
        // File comments carry different render-affecting fields than line notes
        // (no line/side/suggestion; they DO surface source + profile badges).
        const sig = scope === 'file'
          ? JSON.stringify([
              'F', a.id, a.text ?? '', a.source ?? '', a.author ?? '',
              a.reviewProfileLabel ?? '', a.conventionalLabel ?? '',
              (a.decorations ?? []).join(','), a.createdAt ?? 0, a.reasoning ?? '',
              (a.images ?? []).map((image) => image.path),
            ])
          : JSON.stringify([
              a.id, a.lineEnd, a.side, a.type,
              a.text ?? '', a.suggestedCode ?? '', a.originalCode ?? '',
              a.conventionalLabel ?? '', (a.decorations ?? []).join(','),
              a.severity ?? '', a.reasoning ?? '', a.author ?? '',
              a.reviewProfileLabel ?? '', a.source ?? '', a.createdAt ?? 0,
            ]);
        map.set(a.filePath, `${map.get(a.filePath) ?? ''}${sig}\n`);
      }
      return map;
    };

    const nextSig = signatures(annotations);
    const prevSig = signatures(prev);
    const changedPaths = new Set<string>();
    nextSig.forEach((sig, path) => {
      if (prevSig.get(path) !== sig) changedPaths.add(path);
    });
    prevSig.forEach((_sig, path) => {
      if (!nextSig.has(path)) changedPaths.add(path);
    });

    for (const path of changedPaths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        syncItemAnnotations(path, itemId, annotations, aiMessages);
      }
    }
  }, [annotations, aiMessages, prUrl, prDiffScope, filePathToItemIds, syncItemAnnotations]);

  // AI answers stream independently of review annotations. Any message change
  // republishes only the files represented by the previous or next message set;
  // projectFileAnnotations performs the final line-scope/path filter.
  useEffect(() => {
    const handle = viewerRef.current;
    const prev = prevAIMessagesRef.current;
    // If the worker-pool gate still hides CodeView, retain the old snapshot.
    // The workerPoolReady dependency replays this sync once the handle exists.
    if (handle == null) return;
    prevAIMessagesRef.current = aiMessages;
    if (prev === aiMessages) return;

    const changedPaths = new Set<string>();
    for (const { question } of [...prev, ...aiMessages]) {
      if (question.filePath) changedPaths.add(question.filePath);
    }
    for (const path of changedPaths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        syncItemAnnotations(path, itemId, annotations, aiMessages);
      }
    }
  }, [aiMessages, annotations, filePathToItemIds, syncItemAnnotations, workerPoolReady]);

  // The host's notes come and change on their own (a read of the forge after the diff drew): only files whose notes
  // moved are drawn again.
  const prevHostLineNotesRef = useRef(hostLineNotes);
  useEffect(() => {
    const handle = viewerRef.current;
    const prev = prevHostLineNotesRef.current;
    // If the worker-pool gate still hides CodeView, retain the old snapshot; workerPoolReady replays this sync.
    if (handle == null) return;
    prevHostLineNotesRef.current = hostLineNotes;
    if (prev === hostLineNotes) return;
    const nextSig = hostLineNoteSignatures(hostLineNotes);
    const prevSig = hostLineNoteSignatures(prev);
    const changedPaths = new Set<string>();
    nextSig.forEach((sig, path) => {
      if (prevSig.get(path) !== sig) changedPaths.add(path);
    });
    prevSig.forEach((_sig, path) => {
      if (!nextSig.has(path)) changedPaths.add(path);
    });
    for (const path of changedPaths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        syncItemAnnotations(path, itemId, annotations, aiMessages);
      }
    }
  }, [hostLineNotes, annotations, aiMessages, filePathToItemIds, syncItemAnnotations, workerPoolReady]);

  // The host's notes on whole files: only headers whose notes moved are drawn again.
  const prevHostFileNotesRef = useRef(hostFileNotes);
  useEffect(() => {
    const handle = viewerRef.current;
    const prev = prevHostFileNotesRef.current;
    if (handle == null) return;
    prevHostFileNotesRef.current = hostFileNotes;
    if (prev === hostFileNotes) return;
    const nextSig = hostFileNoteSignatures(hostFileNotes);
    const prevSig = hostFileNoteSignatures(prev);
    const changedPaths = new Set<string>();
    nextSig.forEach((sig, path) => {
      if (prevSig.get(path) !== sig) changedPaths.add(path);
    });
    prevSig.forEach((_sig, path) => {
      if (!nextSig.has(path)) changedPaths.add(path);
    });
    for (const path of changedPaths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        refreshItem(itemId);
      }
    }
  }, [hostFileNotes, filePathToItemIds, refreshItem, workerPoolReady]);

  // Context notes come and go on their own (a host's agent wrote one, a note moved): only the files whose notes
  // changed are republished. No notes before or after: nothing runs.
  useEffect(() => {
    const handle = viewerRef.current;
    const prev = prevContextNotesRef.current;
    if (handle == null) return;
    prevContextNotesRef.current = contextNotes;
    if (prev === contextNotes) return;
    const sig = (list: readonly ContextNoteAnchor[]) => {
      const map = new Map<string, string>();
      for (const n of list) map.set(n.filePath, `${map.get(n.filePath) ?? ''}${n.id}:${n.side}:${n.lineStart}-${n.lineEnd}\n`);
      return map;
    };
    const before = sig(prev);
    const after = sig(contextNotes);
    const changedPaths = new Set<string>();
    after.forEach((s, path) => {
      if (before.get(path) !== s) changedPaths.add(path);
    });
    before.forEach((_s, path) => {
      if (!after.has(path)) changedPaths.add(path);
    });
    for (const path of changedPaths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        syncItemAnnotations(path, itemId, annotations, aiMessages);
      }
    }
  }, [contextNotes, annotations, aiMessages, filePathToItemIds, syncItemAnnotations, workerPoolReady]);

  // --- Header actions ---------------------------------------------------------

  const handleToggleViewedAndCollapse = useStableCallback((filePath: string, itemId: string) => {
    const wasViewed = viewedFiles?.has(filePath) ?? false;
    onToggleViewed?.(filePath);
    // Mark-as-viewed also collapses (legacy behavior); un-viewing leaves it.
    // collapseItem bumps the version + updateItem so the header re-renders to
    // the viewed state. Un-viewing performs no collapse, so it would otherwise
    // skip the version bump and leave the (now stale) Viewed badge on screen —
    // force a header refresh so the Viewed button reverts both ways.
    if (!wasViewed) {
      collapseItem(itemId);
    } else {
      refreshItem(itemId);
    }
  });

  const handleFileComment = useStableCallback((filePath: string, anchorEl: HTMLElement) => {
    fileCommentButtonRefs.current.set(filePath, anchorEl);
    setFileCommentAnchor({ el: anchorEl, filePath });
  });

  // Header chrome (Viewed badge, staging spinner / Added checkmark, stage-error
  // text) is driven by external React props, but the custom header is rendered
  // into Pierre's slot portal which only republishes on updateItem — never when
  // a stable render callback's captured props change. So whenever any of those
  // header-driving props change, force a re-render of every affected item.
  //
  // Direct paths (the `a` key and the header Git Add button both call
  // onStage(filePath) without bumping any version; the header Viewed button's
  // un-view branch likewise) are all covered here, so the header stays in sync
  // regardless of which surface triggered the change. We track the previous
  // snapshots (declared with the other refs above) and refresh exactly the
  // items whose state actually changed.
  useEffect(() => {
    const handle = viewerRef.current;
    if (handle == null) {
      // Update snapshots even when no viewer is mounted yet so the first real
      // diff doesn't refresh everything spuriously.
      prevViewedRef.current = viewedFiles;
      prevStagedRef.current = stagedFiles;
      prevStagingRef.current = stagingFile;
      prevStageErrorRef.current = stageError;
      return;
    }

    const changedPaths = new Set<string>();
    const collectSetDelta = (
      next: Set<string> | undefined,
      prev: Set<string> | undefined,
    ) => {
      if (next === prev) return;
      next?.forEach((p) => {
        if (!prev?.has(p)) changedPaths.add(p);
      });
      prev?.forEach((p) => {
        if (!next?.has(p)) changedPaths.add(p);
      });
    };

    collectSetDelta(viewedFiles, prevViewedRef.current);
    collectSetDelta(stagedFiles, prevStagedRef.current);
    // Generated tags (#1317) deliberately have no delta here: any
    // content-changed generated set remounts CodeView via fileSetKey
    // (generatedKey), so a delta on the live items is unreachable.
    // stagingFile / stageError are single-file scalars: the file that just
    // started/stopped staging (or whose error appeared/cleared) needs a refresh.
    if (stagingFile !== prevStagingRef.current) {
      if (stagingFile) changedPaths.add(stagingFile);
      if (prevStagingRef.current) changedPaths.add(prevStagingRef.current);
    }
    if (stageError !== prevStageErrorRef.current) {
      // stageError is shown on the file currently/last staging, so refresh that
      // file in both the appear and clear directions.
      if (stagingFile) changedPaths.add(stagingFile);
      if (prevStagingRef.current) changedPaths.add(prevStagingRef.current);
    }

    prevViewedRef.current = viewedFiles;
    prevStagedRef.current = stagedFiles;
    prevStagingRef.current = stagingFile;
    prevStageErrorRef.current = stageError;

    for (const path of changedPaths) {
      // All twins of a duplicate path share viewed/staged state (it's keyed by
      // path), so refresh every item rendering it.
      for (const itemId of filePathToItemIds.get(path) ?? []) {
        refreshItem(itemId);
      }
    }
  }, [viewedFiles, stagedFiles, stagingFile, stageError, filePathToItemIds, refreshItem]);

  // The control-visibility preferences affect every header at once, so a
  // toggle refreshes all items (same slot-portal republish constraint as the
  // per-file sync above).
  const prevShowViewedRef = useRef(showViewedControls);
  const prevShowStageRef = useRef(showStageControls);
  useEffect(() => {
    const changed =
      prevShowViewedRef.current !== showViewedControls ||
      prevShowStageRef.current !== showStageControls;
    prevShowViewedRef.current = showViewedControls;
    prevShowStageRef.current = showStageControls;
    if (!changed || viewerRef.current == null) return;
    for (const itemIds of filePathToItemIds.values()) {
      for (const itemId of itemIds) refreshItem(itemId);
    }
  }, [showViewedControls, showStageControls, filePathToItemIds, refreshItem]);

  // The Explain action on agent findings shows in the portal'd comment cards,
  // so a change in whether it is offered or busy republishes the files that
  // carry an agent's comments (same slot-portal constraint as above).
  const explainKey = onExplainAnnotation
    ? `${isAILoading}|${[...(agentFindingSources ?? [])].join('\0')}`
    : '';
  const prevExplainKeyRef = useRef(explainKey);
  useEffect(() => {
    if (prevExplainKeyRef.current === explainKey) return;
    prevExplainKeyRef.current = explainKey;
    const paths = new Set<string>();
    for (const a of annotationsRef.current) if (a.source && a.filePath) paths.add(a.filePath);
    for (const path of paths) {
      for (const itemId of filePathToItemIds.get(path) ?? []) refreshItem(itemId);
    }
  }, [explainKey, filePathToItemIds, refreshItem]);

  // --- Line selection through CodeView (replaces geometry-based inference) ---

  const handleSelectedLinesChange = useStableCallback(
    (selection: CodeViewLineSelection | null) => {
      setSelectedLines(selection);
      onLineSelection(selection ? selection.range : null);
    },
  );

  // Mirror ref so the pendingSelection effect below can compare against the
  // live CodeView selection without re-running on every drag delta.
  const selectedLinesRef = useRef(selectedLines);
  selectedLinesRef.current = selectedLines;
  const heldSelectionIdRef = useRef<string | null>(null);
  const [wholeAfterHold, setWholeAfterHold] = useState(0);
  const drawnSelectedLines = useMemo(() => {
    heldSelectionIdRef.current = null;
    if (selectedLines == null) return null;
    const file = itemIdToFile.get(selectedLines.id);
    if (!file) return selectedLines;
    const { start, end, side, endSide } = selectedLines.range;
    const drawn = (line: number, lineSide: typeof side) => isLineRangeInPatch(file.patch, line, line, lineSide === 'deletions' ? 'old' : 'new');
    if (drawn(start, side) && drawn(end, endSide ?? side)) return selectedLines;
    const item = viewerRef.current?.getItem(selectedLines.id);
    if (item?.type === 'diff' && item.fileDiff.isPartial !== true) return selectedLines;
    heldSelectionIdRef.current = selectedLines.id;
    return null;
  }, [selectedLines, itemIdToFile, wholeAfterHold]);

  // Reconcile the App-level `pendingSelection` (the range the toolbar / AI is
  // operating on) with CodeView's highlighted lines. CodeView selection is
  // CONTROLLED here, and `onSelectedLinesChange` fires on EVERY drag delta —
  // each delta already paints `selectedLines` on the owning item (correct id)
  // AND publishes the range to App. So when pendingSelection matches the live
  // selection, this effect must do NOTHING: re-deriving the highlight from
  // `activeFilePath` mid-drag would clear it (activeFilePath only updates at
  // pointer-up) or paint it on the previously-active file. It only acts on:
  //   1. pendingSelection cleared (annotation submitted / cancelled / AI done)
  //      → drop the highlight instead of leaving it stuck on the file.
  //   2. A toolbar-originated range CodeView doesn't know about (gutter-utility
  //      click on a not-yet-active file, draft restore) → paint it on the
  //      active file's item.
  // The controlled line highlight for a selected annotation (null for file-scoped
  // / unresolved). Shared by the compose-end restore and the selection-replay
  // effect so the two can't diverge.
  const lineSelectionForAnnotation = useStableCallback(
    (ann: CodeAnnotation | null | undefined): CodeViewLineSelection | null => {
      if (!ann || isFileScopedAnnotation(ann)) return null;
      const itemId = filePathToItemId.get(ann.filePath);
      return itemId != null ? { id: itemId, range: lineRangeForAnnotation(ann) } : null;
    },
  );
  // Mirror so the effect below can restore the selected comment's highlight when
  // a compose ends, without taking selectedAnnotationId as a dep.
  const selectedAnnotationIdRef = useRef(selectedAnnotationId);
  selectedAnnotationIdRef.current = selectedAnnotationId;
  useEffect(() => {
    if (pendingSelection == null) {
      // Compose ended — restore the selected line comment's highlight instead of
      // clearing, mirroring single-file's `pendingSelection ?? annotationRange`.
      const ann = selectedAnnotationIdRef.current
        ? annotationsRef.current.find((a) => a.id === selectedAnnotationIdRef.current)
        : null;
      setSelectedLines(lineSelectionForAnnotation(ann));
      return;
    }
    const current = selectedLinesRef.current;
    if (
      current != null &&
      current.range.start === pendingSelection.start &&
      current.range.end === pendingSelection.end &&
      current.range.side === pendingSelection.side
    ) {
      // Selection originated inside CodeView — already on the right item.
      return;
    }
    // A host that paints lines before anyone touched this view (the Inbox's guide card, one file: a picture's
    // part opened these lines) has no active file yet: its only file is the one.
    const owner = activeFilePath ?? (filePathToItemId.size === 1 ? [...filePathToItemId.keys()][0]! : null);
    if (owner) {
      const itemId = filePathToItemId.get(owner);
      if (itemId != null) {
        setSelectedLines({ id: itemId, range: pendingSelection });
      }
    }
  }, [activeFilePath, pendingSelection, filePathToItemId]);

  const handleLineSelectionInteraction = useStableCallback(
    (
      source: LineSelectionSource,
      range: SelectedLineRange | null,
      item: CodeViewItem<DiffAnnotationMetadata>,
    ) => {
      if (range == null || item.type !== 'diff') return;
      // The file being edited owns its pointer interactions — opening the
      // annotation toolbar over an active editor would fight its focus.
      if (item.id === editSession.editingItemIdRef.current) return;
      const filePath = itemIdToFilePath.get(item.id);
      if (filePath == null) return;
      if (resolveLineSelectionBehavior({
        source,
        compactTouchLayout: compactTouchLayout === true,
      }) === 'preserve-selection') {
        pendingToolbarRange.current = null;
        setActiveFilePath(filePath);
        setSelectedLines({ id: item.id, range });
        onLineSelection(range);
        return;
      }
      routeSelectionToToolbar(range, filePath);
    },
  );

  const handleLineSelectionEnd = useStableCallback(
    (range: SelectedLineRange | null, item: CodeViewItem<DiffAnnotationMetadata>) => {
      handleLineSelectionInteraction('range-gesture', range, item);
    },
  );

  const handleGutterUtilityClick = useStableCallback(
    (range: SelectedLineRange, item: CodeViewItem<DiffAnnotationMetadata>) => {
      const snapshot = selectionSnapshotRef.current;
      selectionSnapshotRef.current = null;
      let effectiveRange = range;
      if (snapshot) {
        const snapshotItemId = snapshot.host ? nodeToItemIdRef.current.get(snapshot.host) : undefined;
        if (!snapshot.host || !snapshotItemId || snapshotItemId === item.id) {
          effectiveRange = rangeForGutterClick(range, snapshot);
        }
      }
      handleLineSelectionInteraction('gutter-comment-action', effectiveRange, item);
    },
  );

  // --- Token code navigation (P7) ---------------------------------------------
  // Cmd/Ctrl-click a token resolves symbol defs/refs (parity with DiffViewer and
  // the legacy all-files view). File identity comes from the owning item, not an
  // active-file side channel. Only wired when onCodeNavRequest is provided.
  const handleTokenClick = useStableCallback(
    (props: DiffTokenEventBaseProps, event: MouseEvent, item: CodeViewItem<DiffAnnotationMetadata>) => {
      if (onTokenTarget && item.type === 'diff') {
        const clickedPath = itemIdToFilePath.get(item.id);
        if (clickedPath != null) onTokenTarget('click', props, clickedPath);
      }
      if (!onCodeNavRequest || item.type !== 'diff') return;
      // Alt is an unadvertised alias for the same path as Cmd/Ctrl (the host
      // opens one clear definition at once, else the References panel).
      if (!(event.metaKey || event.ctrlKey || event.altKey)) return;
      const filePath = itemIdToFilePath.get(item.id);
      if (filePath == null) return;
      onCodeNavRequest(buildCodeNavRequest(props, filePath));
    },
  );

  const handleTokenEnter = useStableCallback(
    (props: DiffTokenEventBaseProps, event: PointerEvent, item: CodeViewItem<DiffAnnotationMetadata>) => {
      if (onCodeNavRequest && (event.metaKey || event.ctrlKey)) {
        props.tokenElement.classList.add('pn-token-nav');
      }
      if (onTokenTarget && item.type === 'diff') {
        const pointedPath = itemIdToFilePath.get(item.id);
        if (pointedPath != null) onTokenTarget('enter', props, pointedPath);
      }
      if (!onTokenHoverEnter || item.type !== 'diff') return;
      // File identity comes from the owning item, exactly as handleTokenClick
      // resolves it — never from an active-file side channel.
      const filePath = itemIdToFilePath.get(item.id);
      if (filePath == null) return;
      // The hovered-token treatment (underline + pointer cursor), the same one
      // DiffViewer paints and the one the announcement dialog's try-it shows.
      // This view is the DEFAULT review surface, so leaving it out meant the
      // affordance the demo advertises was absent from the surface most
      // reviewers actually use. Gated on the hover handler, so a read-only or
      // portable host (which passes none) still paints nothing, and on its
      // answer, so a comment or a `;` that can never open a card does not
      // look clickable.
      if (onTokenHoverEnter(props, filePath) !== false) {
        props.tokenElement.classList.add('pn-token-hover');
      }
    },
  );

  const handleTokenLeave = useStableCallback((props: DiffTokenEventBaseProps) => {
    props.tokenElement.classList.remove('pn-token-nav');
    props.tokenElement.classList.remove('pn-token-hover');
    onTokenTarget?.('leave', props, '');
    onTokenHoverLeave?.();
  });

  // --- Active-file tracking via CodeView rendered items (no header geometry) ---

  const reportVisibleFile = useStableCallback(() => {
    const viewer = viewerRef.current?.getInstance();
    if (viewer == null) return;
    const rendered = viewer.getRenderedItems();
    if (rendered.length === 0) return;
    const scrollTop = viewer.getScrollTop();
    const isCollapsed = (itemId: string) => viewerRef.current?.getItem(itemId)?.collapsed === true;
    // The active file is the last rendered item whose top is at or above the
    // current scroll position (with a small threshold), i.e. the file the user
    // is currently reading. Falls back to the first rendered item.
    let bestId = rendered[0].id;
    for (const renderedItem of rendered) {
      const top = viewer.getTopForItem(renderedItem.id);
      if (top == null) continue;
      if (top <= scrollTop + 50) bestId = renderedItem.id;
    }
    // At-bottom override (legacy parity): a short final file pinned at the
    // container bottom never gets its top above scrollTop+threshold, so the
    // loop would leave an earlier file active while the user reads the last
    // one. Uses CodeView's cached accessors — raw container.scrollHeight /
    // clientHeight reads here forced a synchronous layout on EVERY scroll
    // event, right after the frame's DOM writes (measurable jank).
    const atBottom =
      viewer.getScrollTop() + viewer.getHeight() >= viewer.getScrollHeight() - 2;
    if (atBottom) {
      bestId = rendered[rendered.length - 1].id;
    }
    const path = itemIdToFilePath.get(bestId) ?? null;
    visibleOffsetRef.current = Math.max(0, scrollTop - (viewer.getTopForItem(bestId) ?? scrollTop));
    if (path !== visibleFileRef.current) {
      // Auto-mark-viewed (Rule 1): the file the reader just left becomes a
      // PASS CANDIDATE. It is not marked yet — the geometry still has to say
      // it genuinely scrolled out above.
      // Only the reader's own scroll leaves a file; a restore jumping over it does not.
      const previousItemId = visibleItemIdRef.current;
      if (previousItemId != null && previousItemId !== bestId && readerScrolledRef.current) {
        passCandidateItemRef.current = previousItemId;
      }
      visibleItemIdRef.current = bestId;
      visibleFileRef.current = path;
      onVisibleFileChange?.(path, { collapsed: isCollapsed(bestId) });
    }
    // Resolve the candidate — possibly a tick or two after the transition. The
    // active-file rule switches at scrollTop+50 while a pass demands the
    // successor actually reach the viewport top, so one scroll frame can land
    // inside that gap; judging only on the transition tick would skip the file
    // for good. An upward move (or a return to the candidate itself) drops it:
    // going back is not moving on.
    if (onFileScrolledPast && passCandidateItemRef.current != null) {
      const candidateId = passCandidateItemRef.current;
      const candidateIndex = orderedItemIds.indexOf(candidateId);
      const currentIndex = orderedItemIds.indexOf(bestId);
      const candidatePath = itemIdToFilePath.get(candidateId);
      if (candidateIndex === -1 || candidatePath == null || currentIndex <= candidateIndex
          || isCollapsed(candidateId)) {
        passCandidateItemRef.current = null;
      } else {
        // Successor top comes from getTopForItem, which is defined for every
        // item (not just the rendered window), so no extra geometry is needed.
        const successorTop = viewer.getTopForItem(orderedItemIds[candidateIndex + 1]);
        if (successorTop != null && successorTop <= scrollTop + SCROLLED_PAST_EPSILON_PX) {
          passCandidateItemRef.current = null;
          onFileScrolledPast(candidatePath);
        }
      }
    }
    // The last file can never scroll out above, so reaching the end of the
    // diff is its completion signal. Re-fires on every at-bottom tick; the
    // owner's dwell floor decides whether it actually marks. Gated on a real
    // scroll by the reader having happened, because a diff shorter than the
    // viewport is at-bottom from the mount seed onwards, and a restore onto a
    // shorter list lands there by itself.
    if (atBottom && readerScrolledRef.current && path != null && onFileScrolledPast
        && !isCollapsed(bestId)) {
      onFileScrolledPast(path);
    }
  });

  // Coalesced to one run per animation frame — CodeView fires onScroll per
  // scroll EVENT, which can outpace frames during momentum scrolling. Also
  // stamps scroll activity for the augmentation idle-flush.
  const scrollReportRafRef = useRef<number | null>(null);
  const streamRestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleScroll = useStableCallback((position: number) => {
    lastScrollTsRef.current = Date.now();
    const scroller = scrollRef.current;
    if (scroller && powerUpStreamRef.current) {
      if (streamRestTimerRef.current == null) {
        streamState.scrolling = true;
        scroller.style.setProperty('--pu-content', 'none');
      } else clearTimeout(streamRestTimerRef.current);
      streamRestTimerRef.current = setTimeout(() => {
        streamRestTimerRef.current = null;
        streamState.scrolling = false;
        restartPowerUpStream();
        scroller.style.removeProperty('--pu-content');
      }, POWER_UP_SCROLL_REST_MS);
    }
    scheduleWarmUp(WARM_UP_REST_MS);
    hasScrolledRef.current = true;
    if (viewScrollRef.current) restoreScrollSeenRef.current = true;
    else readerScrolledRef.current = true;
    onScrollPositionChange?.(position);
    if (scrollReportRafRef.current != null) return;
    scrollReportRafRef.current = requestAnimationFrame(() => {
      scrollReportRafRef.current = null;
      reportVisibleFile();
    });
  });

  useEffect(() => () => {
    if (scrollReportRafRef.current != null) cancelAnimationFrame(scrollReportRafRef.current);
    if (streamRestTimerRef.current != null) clearTimeout(streamRestTimerRef.current);
    streamState.scrolling = false;
  }, []);

  // CodeView's onScroll only fires on actual scroll, so seed the initial
  // active-file highlight once the viewer has rendered its first window. rAF
  // gives CodeView a frame to mount + measure before we read rendered items.
  // Re-runs on `fileSetKey` because a diff switch remounts CodeView, so the
  // new diff's first file must be re-reported as the active file.
  useEffect(() => {
    const raf = requestAnimationFrame(() => reportVisibleFile());
    return () => cancelAnimationFrame(raf);
  }, [reportVisibleFile, fileSetKey]);

  // Outer Guide file shells survive while this CodeView is evicted. Restore
  // their last inner position once after this component mount; later parent
  // renders may expose a newer live ref value, but must not snap active scrolling.
  const hasRestoredInitialScrollRef = useRef(false);
  useEffect(() => {
    if (hasRestoredInitialScrollRef.current || initialScrollPosition <= 0) return;
    hasRestoredInitialScrollRef.current = true;
    const raf = requestAnimationFrame(() => {
      restoringRef.current = true;
      try {
        viewerRef.current?.scrollTo({ type: 'position', position: initialScrollPosition });
      } finally {
        restoringRef.current = false;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [fileSetKey, initialScrollPosition]);

  // --- [/]/z/v/a/c/x navigation + header actions driven by CodeView ----------

  const scrollToItem = useCallback((itemId: string) => {
    const viewer = viewerRef.current;
    if (viewer == null) return;
    viewer.scrollTo({ type: 'item', id: itemId, align: 'start' });
    revealOnArrival(itemId);
  }, [revealOnArrival]);

  // Read-only mirror of pendingSelection so the selection effect can yield to an
  // active compose WITHOUT taking pendingSelection as a dep (which would re-run
  // it on every drag delta).
  const pendingSelectionRef = useRef(pendingSelection);
  pendingSelectionRef.current = pendingSelection;

  // Whether CodeView can draw both ends of a new-side `range` in `itemId`: lines in the patch, or in the file's whole
  // text once it is open. Pierre's range scroll leaves the view where it was (and drops a scroll asked for just before
  // it) when it cannot, so a caller with somewhere else to land asks first.
  const canDrawLines = (itemId: string, range: SelectedLineRange): boolean => {
    if (range.side === 'deletions') return false;
    const file = itemIdToFileRef.current.get(itemId);
    if (!file) return false;
    const ends = [range.start, range.end];
    if (ends.every((line) => isLineRangeInPatch(file.patch, line, line, 'new'))) return true;
    const rendered = viewerRef.current?.getInstance()?.getRenderedItems().find((candidate) => candidate.id === itemId);
    const fileDiff = rendered?.type === 'diff' ? rendered.item.fileDiff : null;
    return !!fileDiff && !fileDiff.isPartial && ends.every((line) => line >= 1 && line <= fileDiff.additionLines.length);
  };

  // Scroll to `range` in `itemId` (opening a closed gap that holds it first) and
  // flash it, unless an active compose owns the selection. Returns the cleanup.
  // `fallback` is where to land instead when the lines cannot be drawn, and while a gap opens.
  const jumpToLines = useStableCallback((itemId: string, range: SelectedLineRange, onArrive?: () => void, fallback?: () => void): (() => void) => {
    let raf = 0;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const jump = () => {
      raf = requestAnimationFrame(() => {
        onArrive?.();
        if (fallback && !canDrawLines(itemId, range)) {
          fallback();
          revealOnArrival(itemId);
          return;
        }
        viewerRef.current?.scrollTo({ type: 'range', id: itemId, range });
        revealOnArrival(itemId);
        if (pendingSelectionRef.current != null) return;
        const flash: CodeViewLineSelection = { id: itemId, range };
        setSelectedLines(flash);
        clear = setTimeout(() => setSelectedLines((current) => (current === flash ? null : current)), LINE_TARGET_FLASH_MS);
      });
    };
    const stopOpening = revealClosedLines(itemId, null, range, jump);
    // Opening the gap takes frames: land on the fallback while it does.
    if (stopOpening) fallback?.();
    else jump();
    return () => {
      stopOpening?.();
      cancelAnimationFrame(raf);
      clearTimeout(clear);
    };
  });

  // File-level navigation for surfaces whose lightweight navigation UI lives
  // outside CodeView (Guided Review's outline). Expand before scrolling so a
  // viewed/collapsed target reveals code rather than only its file header.
  // rAF waits for CodeView's initial seed/remount to publish the imperative
  // handle; token semantics allow the same file to be requested repeatedly.
  useEffect(() => {
    if (!fileScrollTarget) return;
    engage();
    const itemId = filePathToItemId.get(fileScrollTarget.filePath);
    if (itemId == null) return;
    const { lines } = fileScrollTarget;
    let stopJump: (() => void) | undefined;
    const raf = requestAnimationFrame(() => {
      const handle = viewerRef.current;
      const item = handle?.getItem(itemId);
      if (handle == null || item == null) return;
      if (item.collapsed === true) {
        item.collapsed = false;
        item.version = (item.version ?? 0) + 1;
        handle.updateItem(item);
        syncAllCollapsedMirror();
        reportFileCollapsed(itemId, false);
      }
      // With the page as the scroller the host moves it to the file; this would fight that move.
      const toFileTop = () => {
        if (!scrollsWithPageRef.current) viewerRef.current?.scrollTo({ type: 'item', id: itemId, align: 'start' });
      };
      // A guide `code:` link with a line lands on that line, as a line target does. Lines that cannot be drawn
      // (past the end, a deleted file, a closed gap with nothing to open it) land on the file's top, as before.
      if (lines) {
        stopJump = jumpToLines(itemId, { start: lines.start, end: lines.end, side: 'additions' }, undefined, toFileTop);
        return;
      }
      toFileTop();
      revealOnArrival(itemId);
    });
    return () => {
      cancelAnimationFrame(raf);
      stopJump?.();
    };
  }, [fileScrollTarget?.filePath, fileScrollTarget?.token, fileSetKey, filePathToItemId, syncAllCollapsedMirror, reportFileCollapsed, engage]);

  // --- Selected-annotation highlight + navigation ----------------------------

  // SELECTION (inline card OR sidebar) paints the line highlight + repaints the
  // card ring — but NEVER scrolls. Clicking a comment in the diff must not move
  // the viewport. `annotations` is read through the ref so this fires only on
  // selection change, not on any add/edit/delete while one is selected.
  const prevSelectedFileRef = useRef<string | null>(null);
  useEffect(() => {
    const ann = selectedAnnotationId
      ? annotationsRef.current.find((a) => a.id === selectedAnnotationId)
      : null;
    const newFile = ann?.filePath ?? null;

    // Repaint the inline card's selected ring on the previously- AND
    // newly-selected file: renderAnnotation only re-runs on updateItem, so a bare
    // selection-state change wouldn't otherwise reach the portal'd cards.
    const filesToRefresh = new Set<string>();
    if (prevSelectedFileRef.current) filesToRefresh.add(prevSelectedFileRef.current);
    if (newFile) filesToRefresh.add(newFile);
    prevSelectedFileRef.current = newFile;
    for (const path of filesToRefresh) {
      for (const itemId of filePathToItemIds.get(path) ?? []) refreshItem(itemId);
    }

    // An active compose (toolbar open) owns selectedLines — clicking/deselecting a
    // comment must not clobber the in-progress range highlight. Mirrors
    // single-file DiffViewer's `pendingSelection ?? selectedAnnotationRange`.
    if (pendingSelectionRef.current != null) return;

    // Replay the selected line comment's range as the controlled highlight (the
    // same state a drag paints); file-scoped / deselection clears it.
    setSelectedLines(lineSelectionForAnnotation(ann));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAnnotationId, filePathToItemId, filePathToItemIds, refreshItem]);

  // NAVIGATION (sidebar only) — expand the owning file if collapsed and scroll
  // to the comment. Keyed on the navigation token so it fires per sidebar click
  // (re-clicking the same comment re-centers it) and NEVER on a bare in-diff
  // selection. rAF defers the scroll a frame so the expand's layout has settled.
  const handledLineTargetRef = useRef<AllFilesLineTarget | null>(null);
  useEffect(() => {
    if (!lineTarget || handledLineTargetRef.current === lineTarget) return;
    const itemId = filePathToItemId.get(lineTarget.path);
    const handle = viewerRef.current;
    if (itemId == null || handle == null) return;
    const item = handle.getItem(itemId);
    if (item != null && item.collapsed === true) {
      item.collapsed = false;
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
      syncAllCollapsedMirror();
      reportFileCollapsed(itemId, false);
    }
    return jumpToLines(itemId, lineTarget.range, () => {
      handledLineTargetRef.current = lineTarget;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineTarget, filePathToItemId]);

  const handledScrollTargetRef = useRef<AnnotationScrollTarget | null>(null);
  useEffect(() => {
    if (!scrollTargetAnnotation) return;
    if (handledScrollTargetRef.current === scrollTargetAnnotation) return;
    const ann = annotationsRef.current.find((a) => a.id === scrollTargetAnnotation.id);
    if (!ann) return;
    const itemId = filePathToItemId.get(ann.filePath);
    const handle = viewerRef.current;
    if (itemId == null || handle == null) return;
    // A comment made in a Markdown preview lives in the preview; a line
    // comment lives in the source diff. Switch first; this runs again once
    // the item swapped.
    const previewControl = markdownPreviewRef.current;
    const previewed = previewItemIdsRef.current.has(itemId);
    if (previewControl && ann.markdownPreview && !previewed) {
      previewControl.show(ann.filePath, ann.markdownPreview.view === 'whole' ? 'read' : 'changes');
      return;
    }
    if (previewControl && previewed && !isFileScopedAnnotation(ann)) {
      previewControl.show(ann.filePath, 'source');
      return;
    }
    handledScrollTargetRef.current = scrollTargetAnnotation;

    const item = handle.getItem(itemId);
    if (item != null && item.collapsed === true) {
      item.collapsed = false;
      item.version = (item.version ?? 0) + 1;
      handle.updateItem(item);
      syncAllCollapsedMirror();
      reportFileCollapsed(itemId, false);
    }

    const isFile = isFileScopedAnnotation(ann);
    const range = lineRangeForAnnotation(ann);
    let raf = 0;
    const jump = () => {
      raf = requestAnimationFrame(() => {
        const viewer = viewerRef.current;
        if (viewer == null) return;
        if (isFile) viewer.scrollTo({ type: 'item', id: itemId, align: 'start' });
        else viewer.scrollTo({ type: 'range', id: itemId, range });
        revealOnArrival(itemId);
      });
    };
    const stopOpening = revealClosedLines(itemId, ann, range, jump);
    if (!stopOpening) jump();
    return () => {
      stopOpening?.();
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTargetAnnotation, filePathToItemId, previewItemIds]);

  // N / Shift+N: the next / previous change across the expanded files (#1543).
  // CodeView renders only a window of files (and of lines within a file), so a
  // change off screen is placed by its file's order or by the rendered rows,
  // and the jump goes through CodeView's own line scroll.
  const changeCursorRef = useRef<{ itemId: string; unifiedIndex: number } | null>(null);
  const jumpChange = useStableCallback((direction: 'next' | 'prev'): boolean => {
    const handle = viewerRef.current;
    const viewer = handle?.getInstance();
    if (handle == null || viewer == null) return false;
    const container = viewer.getContainerElement() ?? scrollRef.current;
    if (container == null) return false;
    const view = container.getBoundingClientRect();
    const scrolled = viewer.getScrollTop();
    const readingLine = readingLineFor(view, direction, {
      atTop: scrolled <= 1,
      atBottom: scrolled + viewer.getHeight() >= viewer.getScrollHeight() - 1,
    });

    const renderedElements = new Map<string, HTMLElement>();
    for (const rendered of viewer.getRenderedItems()) {
      if (rendered.type === 'diff' && rendered.element != null) renderedElements.set(rendered.id, rendered.element);
    }
    let firstRendered = Infinity;
    orderedItemIds.forEach((id, index) => {
      if (renderedElements.has(id) && index < firstRendered) firstRendered = index;
    });

    const spots: Array<{ itemId: string; change: DiffChange; placement: ChangePlacement; el: HTMLElement | null }> = [];
    orderedItemIds.forEach((itemId, index) => {
      const item = handle.getItem(itemId);
      if (item == null || item.type !== 'diff' || item.collapsed === true) return;
      const changes = listDiffChanges(item.fileDiff?.hunks);
      if (changes.length === 0) return;
      const element = renderedElements.get(itemId);
      let rows: { min: number; max: number } | null | undefined;
      for (const change of changes) {
        if (element == null) {
          spots.push({ itemId, change, placement: index < firstRendered ? 'before' : 'after', el: null });
          continue;
        }
        const el = findChangeElement(element, change);
        if (el != null) {
          spots.push({ itemId, change, placement: placementOf(el.getBoundingClientRect(), readingLine), el });
          continue;
        }
        // A row of a rendered file outside its rendered lines.
        if (rows === undefined) rows = renderedUnifiedRange(element);
        const placement = placeUnrendered(rows, change, element.getBoundingClientRect().bottom, readingLine);
        spots.push({ itemId, change, placement, el: null });
      }
    });
    if (spots.length === 0) return false;

    const cursor = changeCursorRef.current;
    let current: number | null = null;
    if (cursor != null) {
      const index = spots.findIndex(
        (spot) => spot.itemId === cursor.itemId && spot.change.unifiedIndex === cursor.unifiedIndex,
      );
      const rect = index === -1 ? null : spots[index].el?.getBoundingClientRect();
      if (rect && rect.bottom > view.top && rect.top < view.bottom) current = index;
    }
    const target = resolveChangeJump(spots.map((spot) => spot.placement), direction, current, spots.map((spot) => spot.el));
    // No change that way: leave the key to anyone else.
    if (target == null) return false;
    const spot = spots[target];
    changeCursorRef.current = { itemId: spot.itemId, unifiedIndex: spot.change.unifiedIndex };
    handle.scrollTo({
      type: 'line',
      id: spot.itemId,
      lineNumber: spot.change.lineNumber,
      side: spot.change.side,
      align: 'center',
    });
    return true;
  });

  useEffect(() => {
    if (!isActive || readOnly || commentOnly) return;
    const handler = (e: KeyboardEvent) => {
      // composedPath()[0] pierces shadow DOM: window-level e.target retargets
      // to the shadow HOST (e.g. <diffs-container>), which would hide a
      // typeable element living inside a shadow root from this guard.
      const el = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      )
        return;
      // N / Shift+N — the next / previous change (the only Shift key here).
      const changeDirection = changeJumpDirection(e);
      if (changeDirection) {
        if (jumpChange(changeDirection)) e.preventDefault();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (orderedItemIds.length === 0) return;

      // The item the user is currently reading (active-file tracking).
      const currentId = visibleFileRef.current
        ? filePathToItemId.get(visibleFileRef.current) ?? null
        : null;
      const currentPath = currentId ? itemIdToFilePath.get(currentId) ?? null : null;

      // x — collapse/expand the current file.
      if (e.key === 'x' && currentId) {
        e.preventDefault();
        toggleItemCollapsed(currentId);
        return;
      }

      // z — re-expand + scroll to a collapsed file. Legacy used a collapse
      // history stack; we approximate with the nearest collapsed item AT or
      // BEFORE the current position in visual order (the file you most likely
      // just collapsed), falling back to the nearest one after it.
      if (e.key === 'z') {
        const collapsedIds = orderedItemIds.filter((id) => isItemCollapsed(id));
        if (collapsedIds.length === 0) return;
        e.preventDefault();
        const currentIdx = currentId ? orderedItemIds.indexOf(currentId) : -1;
        const target =
          [...collapsedIds]
            .reverse()
            .find((id) => orderedItemIds.indexOf(id) <= currentIdx) ?? collapsedIds[0];
        toggleItemCollapsed(target);
        scrollToItem(target);
        return;
      }

      // c — open the file-scoped comment popover for the current file. The
      // anchor element comes from the eager fileCommentButtonRef registration;
      // isConnected guards against an element whose header was recycled out of
      // the rendered window between registration and keypress.
      if (e.key === 'c' && currentPath && onAddFileCommentForFile) {
        e.preventDefault();
        const btn = fileCommentButtonRefs.current.get(currentPath);
        if (btn?.isConnected) setFileCommentAnchor({ el: btn, filePath: currentPath });
        return;
      }

      // v — toggle viewed (and collapse on mark-viewed) for the current file.
      if (e.key === 'v' && currentPath && currentId) {
        e.preventDefault();
        handleToggleViewedAndCollapse(currentPath, currentId);
        return;
      }

      // a — stage/unstage the current file (per-file gate: never a committed
      // file in since-base mode).
      if (e.key === 'a' && currentPath && (canStagePath ? canStagePath(currentPath) : canStageFiles)) {
        e.preventDefault();
        onStage?.(currentPath);
        return;
      }

      if (e.key !== '[' && e.key !== ']') return;
      e.preventDefault();

      const currentIdx = currentId ? orderedItemIds.indexOf(currentId) : -1;
      let targetIdx: number;
      if (e.key === ']') {
        targetIdx = currentIdx < orderedItemIds.length - 1 ? currentIdx + 1 : orderedItemIds.length - 1;
      } else {
        targetIdx = currentIdx > 0 ? currentIdx - 1 : 0;
      }

      scrollToItem(orderedItemIds[targetIdx]);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    isActive,
    readOnly,
    commentOnly,
    orderedItemIds,
    filePathToItemId,
    itemIdToFilePath,
    scrollToItem,
    toggleItemCollapsed,
    isItemCollapsed,
    onAddFileCommentForFile,
    handleToggleViewedAndCollapse,
    canStageFiles,
    canStagePath,
    onStage,
    jumpChange,
  ]);

  // --- Markdown view: the editing file, and the file a view key acts on ------

  const editingFilePath = editSession.editingItemId != null
    ? itemIdToFilePath.get(editSession.editingItemId) ?? null
    : null;
  const onEditingFileChange = markdownPreview?.onEditingFileChange;
  useEffect(() => {
    onEditingFileChange?.(editingFilePath);
  }, [onEditingFileChange, editingFilePath]);
  useEffect(() => () => onEditingFileChange?.(null), [onEditingFileChange]);

  // Last pointer position over this view (null once it leaves).
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const resolveViewTarget = useStableCallback((): string | null => {
    const viewer = viewerRef.current?.getInstance();
    const isPreviewable = markdownPreviewRef.current?.isPreviewable;
    if (viewer == null || !isPreviewable) return null;
    // Only files in the viewport count (rendered items include overscan), so
    // P never switches a file the person cannot see.
    const container = viewer.getContainerElement();
    const view = container?.getBoundingClientRect();
    const rendered = viewer.getRenderedItems().filter((item) => {
      if (!view) return true;
      const rect = item.element.getBoundingClientRect();
      return rect.bottom > view.top + 1 && rect.top < view.bottom - 1;
    });
    const markdownPathOf = (itemId: string): string | null => {
      const file = itemIdToFile.get(itemId);
      return file && isPreviewable(file) ? file.path : null;
    };
    // 1. The file holding focus.
    const active = document.activeElement;
    if (active && active !== document.body) {
      const holder = rendered.find((item) => item.element.contains(active));
      if (holder) return markdownPathOf(holder.id);
    }
    // 2. The file under the pointer.
    const pointer = pointerRef.current;
    if (pointer) {
      const under = rendered.find((item) => {
        const rect = item.element.getBoundingClientRect();
        return pointer.y >= rect.top && pointer.y < rect.bottom;
      });
      if (under) return markdownPathOf(under.id);
    }
    // 3. The top-most Markdown file in the viewport.
    for (const item of rendered) {
      const path = markdownPathOf(item.id);
      if (path) return path;
    }
    return null;
  });
  const registerViewTarget = markdownPreview?.registerViewTarget;
  useEffect(() => {
    if (!registerViewTarget) return;
    registerViewTarget(resolveViewTarget);
    return () => registerViewTarget(null);
  }, [registerViewTarget, resolveViewTarget]);

  // --- Custom header render slot (the full Plannotator FileHeader) -----------

  const fileHeaderInputs = useMemo(
    () => ({}),
    [
      itemIdToFilePath, itemIdToFile, markdownPreview, previewItemIds, fileCommentsByPath, renderImagePreview, lfsImagePreviewAvailable, lfsFallbackItemIds, editEnabled,
      editSession.editingItemId, measuredHeaderItemIds, compactTouchLayout, headerKeepsFolder, readOnly, commentOnly, fileOpenIn,
      viewedFiles, generatedFiles, onToggleViewed, showViewedControls, stagedFiles, stagingFile, onStage, canStagePath,
      canStageFiles, showStageControls, stageError, onAddFileCommentForFile, hostFileNotesByPath, renderPackageChanges,
      selectedAnnotationId, onSelectAnnotation, onEditAnnotation, onDeleteAnnotation, explainHandler, agentFindingSources,
      isAILoading,
    ],
  );
  const renderCustomHeader = useStableCallback((item: CodeViewItem<DiffAnnotationMetadata>) => (
    <FileHeaderSlot item={item} version={item.version ?? 0} inputs={fileHeaderInputs} render={renderFileHeaderContent} />
  ));

  const renderFileHeaderContent = useStableCallback((item: CodeViewItem<DiffAnnotationMetadata>, settled: boolean) => {
    if (item.type !== 'diff') return null;
    const filePath = itemIdToFilePath.get(item.id);
    if (filePath == null) return null;
    // Resolve by item id (NOT files.find by path): duplicate display paths each
    // have their own DiffFile, and a path lookup would render the FIRST file's
    // stats on every duplicate's header.
    const file = itemIdToFile.get(item.id);
    if (file == null) return null;

    const collapsed = item.collapsed === true;
    const previewControl = markdownPreview;
    const previewable = !!previewControl && previewControl.isPreviewable(file);
    const previewed = previewable && previewItemIdsRef.current.has(item.id);
    const allFileComments = fileCommentsByPath.get(filePath) ?? [];
    // Comments made in the preview are highlighted in it.
    const fileComments = previewed ? allFileComments.filter((comment) => !comment.markdownPreview) : allFileComments;
    const isOversizedStub = isOversizedReviewStubPatch(file.patch);
    const isBinaryNotice = !isOversizedStub && isContentlessBinaryPatch(file.patch);
    const notice = isOversizedStub || isBinaryNotice ? null : changeNotice(file.patch);
    const remeasure = () => refreshItem(item.id);
    const imageFallback = isOversizedStub
      ? <OversizedFileNotice onHeightChange={remeasure} />
      : isBinaryNotice ? <BinaryFileNotice onHeightChange={remeasure} /> : null;
    const imagePreview = collapsed || !renderImagePreview || !isImagePreviewCandidate(file.patch, file.path, file.oldPath, lfsImagePreviewAvailable)
      ? null
      // Already known to fall back in this snapshot: no placeholder flashing above the pointer diff again.
      : lfsFallbackItemIdsRef.current.has(item.id)
        ? imageFallback
        : renderImagePreview({
          file,
          fallback: imageFallback,
          tooLargeFallback: isOversizedStub ? <OversizedFileNotice onHeightChange={remeasure} /> : undefined,
          onHeightChange: remeasure,
          ...(lfsItemIdsRef.current.has(item.id) ? { onPreviewChange: lfsPreviewChange(item.id) } : {}),
        });
    // Edit-to-suggestion affordance (flag-gated). Slot portals republish on
    // updateItem BEFORE React commits state, so read the session's refs.
    const isEditingThis = editEnabled && editSession.editingItemIdRef.current === item.id;
    const editDisabledReason = editEnabled
      ? (previewed ? 'Switch to Source to edit this file' : editSession.editUnavailableRef.current.get(filePath) ?? null)
      : null;

    return (
      <div
        className="flex flex-col"
        // Measured headers (image previews, file comments, see measuredHeaderItemIds)
        // report their real height to the virtualizer (see syncHeaderMetrics).
        ref={imagePreviewItemIdsRef.current.has(item.id) ? getHeaderMeasureRef(item.id) : undefined}
      >
        <FileHeader
        compactTouchLayout={compactTouchLayout}
        keepsFolder={headerKeepsFolder}
        readOnly={readOnly || commentOnly || !settled}
        openIn={fileOpenIn?.(filePath)}
        filePath={filePath}
        patch={file.patch}
        // Read at the click: this file's picked lines (a selection or the
        // picked comment's, both painted as selectedLines), else its first change.
        openInLine={() => {
          const picked = selectedLinesRef.current;
          return openInLineForDiff(file.patch, picked?.id === item.id ? picked.range : null);
        }}
        status={file.status}
        oldPath={file.oldPath}
        onEditFile={editEnabled ? () => editSession.startEdit(item.id) : undefined}
        isEditing={isEditingThis}
        editDisabledReason={editDisabledReason}
        isViewed={viewedFiles?.has(filePath)}
        isGenerated={generatedFiles?.has(filePath) === true}
        isTest={fileKind(filePath, generatedFiles) === 'test'}
        renderMarkdownView={previewable
          ? (fit) => previewControl!.renderViewControl({ file, ...fit })
          : imagePreview && renderImageViewControl
          ? (fit) => renderImageViewControl({ file, ...fit })
          : undefined}
        onToggleViewed={onToggleViewed ? () => handleToggleViewedAndCollapse(filePath, item.id) : undefined}
        showViewedControl={showViewedControls}
        viewedKeyHint={!readOnly && !commentOnly}
        isStaged={stagedFiles?.has(filePath)}
        isStaging={stagingFile === filePath}
        onStage={onStage ? () => onStage(filePath) : undefined}
        canStage={canStagePath ? canStagePath(filePath) : canStageFiles}
        showStageControl={showStageControls}
        stageError={stagingFile === filePath ? stageError : null}
        onFileComment={onAddFileCommentForFile ? (anchorEl) => handleFileComment(filePath, anchorEl) : undefined}
        // Eager registration so the `c` shortcut can anchor the popover for a
        // file whose button was never clicked. Detach (null) deletes the entry
        // — React detaches the old ref before attaching the new one in the
        // same commit, so a slot republish never leaves the map stale.
        fileCommentButtonRef={
          onAddFileCommentForFile
            ? (el) => {
                if (el) fileCommentButtonRefs.current.set(filePath, el);
                else fileCommentButtonRefs.current.delete(filePath);
              }
            : undefined
        }
        collapseToggle={
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleItemCollapsed(item.id);
            }}
            data-pn-touch-target={compactTouchLayout || undefined}
            data-pn-touch-target-icon={compactTouchLayout || undefined}
            className="flex items-center justify-center w-6 h-6 rounded hover:bg-foreground/10 transition-colors flex-shrink-0"
            title={collapsed ? 'Expand diff' : 'Collapse diff'}
            data-file-collapse-toggle={collapsed ? 'collapsed' : 'expanded'}
          >
            <svg
              className={`w-3 h-3 transition-transform ${collapsed ? '' : 'rotate-90'}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        }
        onCollapseToggle={() => toggleItemCollapsed(item.id)}
        semantic={(() => {
          const semState = semStateRef.current.get(item.id);
          if (!semState || !semanticEnabledRef.current) return undefined;
          return {
            state: semState,
            onToggle: () => {
              const on = semState.status !== 'semantic';
              toggleInPlace(item.id, on);
              const choices = semanticChoicesRef.current;
              const key = choices ? choiceKeyOf(item.id) : null;
              if (choices && key) choices.set(key, on);
            },
          };
        })()}
        />
        {/* A collapsed generated file must read as an intentional fold, never
            a failed render: an explicit placeholder strip with the counts,
            clickable through the SAME toggle funnel as the chevron. */}
        {collapsed && generatedFiles?.has(filePath) === true && (
          <GeneratedFileNotice
            additions={file.additions}
            deletions={file.deletions}
            onExpand={() => toggleItemCollapsed(item.id)}
            onHeightChange={() => refreshItem(item.id)}
          />
        )}
        {/* A hunkless image chunk previews its Before/After images (#1598)
            when the host opts in; the notices below are its fallback. */}
        {imagePreview}
        {/* Package changes under a manifest's header. A lockfile's card stays
            visible while the file is folded (lockfiles seed collapsed as
            generated files): the card is the readable part of it. */}
        {renderPackageChanges && (!collapsed || packageFileKind(filePath)?.role === 'lockfile') && packageFileKind(filePath)
          ? renderPackageChanges({ file, onHeightChange: remeasure })
          : null}
        {/* Files over the review size cap arrive as a contents-free stub, so
            Pierre renders nothing below the header. Explain why rather than
            leaving a bare header that reads as a broken diff. */}
        {!collapsed && !imagePreview && isOversizedStub && (
          <OversizedFileNotice onHeightChange={() => refreshItem(item.id)} />
        )}
        {/* The general fallback under that specific case: any OTHER hunkless
            binary chunk draws nothing either. Gated on the marker so a
            marker-carrying stub is explained exactly once, by the line above. */}
        {!collapsed && !imagePreview && isBinaryNotice && (
          <BinaryFileNotice onHeightChange={() => refreshItem(item.id)} />
        )}
        {!collapsed && !imagePreview && notice && <ChangeNotice text={notice} onHeightChange={() => refreshItem(item.id)} />}
        {/* EXPERIMENTAL edit-session HUD: session controls + state in a slim
            strip below the header, above the file content. Appears/disappears
            with session start/end, which both go through a version-bumped
            updateItem, so the slot height is re-measured on each transition. */}
        {isEditingThis && (
          <EditSessionHud
            onComplete={editSession.completeEdit}
            onCancel={editSession.cancelEdit}
            dirtyStore={editSession.dirtyStore}
          />
        )}
        {/* The host's notes on the whole file (the PR page: others' comments on it), above the person's own, shown
            only when the file is expanded. The header is measured while a file has any (measuredHeaderItemIds). */}
        {!collapsed && (hostFileNotesByPathRef.current.get(filePath) ?? []).map((note) => (
          <div key={note.id} data-host-file-note={note.id}>{note.render()}</div>
        ))}
        {/* File-scoped comments live in the header (below the path), shown only
            when the file is expanded. The header is measured while a file has any. */}
        {!collapsed && fileComments.length > 0 && (
          <FileCommentBanner
            comments={fileComments}
            selectedAnnotationId={selectedAnnotationId}
            onSelect={onSelectAnnotation}
            onEdit={onEditAnnotation}
            onDelete={onDeleteAnnotation}
            onExplain={explainHandler}
            agentFindingSources={agentFindingSources}
            explainDisabled={isAILoading}
            // Re-measure the item when a comment expands/collapses/edits — the
            // custom-header height isn't auto-observed, so without this the
            // content below would overlap until an unrelated refresh.
            onHeightChange={() => refreshItem(item.id)}
          />
        )}
        {/* The rendered Markdown, in place of the (hunkless) diff rows. */}
        {!collapsed && previewed && previewControl!.render({ file, onHeightChange: remeasure })}
      </div>
    );
  });

  // Pass-through allowlist only (CODE_VIEW_DIFF_OPTION_KEYS). hunkSeparators,
  // stickyHeaders, itemMetrics, and the selection callbacks are CodeView-level
  // options. The selection/gutter callbacks receive a context whose `.item` is
  // the owning CodeViewItem, which is how file identity flows without geometry
  // inference. itemMetrics must reflect the custom header height and the
  // unsafeCSS-customized hunk separator height (see constants above), otherwise
  // CodeView's virtualization estimate drifts.
  // usePierreTheme forces `line-height: 1.5` ONLY when a custom font size is
  // set. In that case CodeView's pre-measure row-height estimate must match
  // (fontPx * 1.5) or virtualization/scroll estimates drift. With no custom
  // size, Pierre's default lineHeight estimate is correct — leave it unset.
  const customLineHeight = useMemo(() => {
    if (!fontSize) return undefined;
    const px = parseFloat(fontSize);
    return Number.isFinite(px) && px > 0 ? Math.round(px * 1.5) : undefined;
  }, [fontSize]);

  // The host's notes in the header, when every file here carries the same known height of them (a view of one file,
  // as the PR page draws): the header is that much taller from the first layout, so measuring it finds nothing to fix
  // and the file is not drawn a second time. Otherwise 0, and the measured header height covers them.
  const hostHeaderExtra = useMemo(() => {
    if (hostFileNotes.length === 0 || files.length === 0) return 0;
    let shared: number | null = null;
    for (const file of files) {
      const notes = hostFileNotesByPath.get(file.path) ?? [];
      if (notes.some((note) => note.height === undefined)) return 0;
      const sum = notes.reduce((total, note) => total + note.height!, 0);
      if (shared !== null && sum !== shared) return 0;
      shared = sum;
    }
    return shared ?? 0;
  }, [hostFileNotes, hostFileNotesByPath, files]);
  const itemMetrics = useMemo<Partial<VirtualFileMetrics>>(
    () => ({
      diffHeaderHeight: (compactTouchLayout ? COMPACT_FILE_HEADER_HEIGHT : FILE_HEADER_HEIGHT) + hostHeaderExtra,
      // The 32 is the line-info row's; a simple one's height is the library's own.
      ...(hunkSeparators === 'line-info' && { hunkSeparatorHeight: separatorHeight }),
      // Counted, every open file was laid out 8px taller per gap than it is. In a box as tall as the layout the rows
      // float in that room; in the scroller, a list that just outgrows the view is pushed down by it, under the
      // pointer, when a file opens (#2713: Pierre's sticky window sits at the bottom of the room it is given).
      spacing: 0,
      // Spacing 0 would count no room under the last row, but the code keeps Pierre's 8px there (its padding plus its
      // sideways scrollbar's gutter): counted, the bar is not cut off by the box or drawn over the next file.
      paddingBottom: 8,
      ...(customLineHeight != null && { lineHeight: customLineHeight }),
    }),
    [compactTouchLayout, customLineHeight, hunkSeparators, hostHeaderExtra, separatorHeight],
  );
  itemMetricsRef.current = itemMetrics;
  const minimapPulseRef = useRef<(() => void) | null>(null);
  const [minimapShown, setMinimapShown] = useState(false);
  const minimapOn = minimap && !scrollsWithPage && !compactTouchLayout;
  const minimapMetrics = useMemo(
    () => ({
      headerHeight: itemMetrics.diffHeaderHeight ?? FILE_HEADER_HEIGHT,
      lineHeight: itemMetrics.lineHeight ?? 20,
      separatorHeight: hunkSeparators === 'line-info' ? separatorHeight : 4,
      paddingBottom: itemMetrics.paddingBottom ?? 8,
    }),
    [itemMetrics, hunkSeparators, separatorHeight],
  );
  const getMinimapViewer = useCallback(() => viewerRef.current?.getInstance(), []);
  const getMinimapScroller = useCallback(() => scrollRef.current, []);

  // The host's line marks: buttons inside each file's shadow root, so only a view of one file can say which file's lines.
  const lineMarksCss = lineMarks.length > 0 ? HOST_LINE_MARKS_CSS : '';

  const options = useMemo<CodeViewOptions<DiffAnnotationMetadata>>(
    () => ({
      themeType: pierreTheme.type,
      unsafeCSS: `${scrollsWithPage ? `${pierreTheme.css}${SCROLLS_WITH_PAGE_CSS}${flushFiles ? FLUSH_FILES_CSS : STUCK_HEADER_LINE_CSS}` : pierreTheme.css}${powerUpActive ? powerUpCss(powerUpMotion, diffIndicators ?? 'bars') : ''}${lineMarksCss}`,
      ...(pierreTheme.syntaxTheme && { theme: pierreTheme.syntaxTheme }),
      // How each line is drawn, long lines whole (codeViewLineOptions.ts).
      ...codeViewLineOptions({ diffStyle, overflow: diffOverflow, diffIndicators, lineDiffType }),
      disableLineNumbers,
      disableBackground,
      expandUnchanged,
      ...(opensWholeFiles && { loadDiffFiles: loadWholeFile }),
      pointerEventsOnScroll: true,
      enableLineSelection: !readOnly,
      enableGutterUtility: !readOnly,
      hunkSeparators,
      stickyHeaders: true,
      // Flush files together (no inter-file gap) — file boundaries already read
      // via the sticky header. Keep Pierre's default 8px list edge padding.
      // leadingHeight reserves space for the leading-content portal (commit
      // description card) so items start below it and it scrolls with them.
      // Scrolling with the page, the box around the viewer holds the padding: rows laid out edge to edge have no slack to float in.
      layout: scrollsWithPage ? { gap: 0, paddingTop: 0, paddingBottom: 0 } : { gap: 0, paddingTop: leadingHeight, paddingBottom: 8 },
      itemMetrics,
      // Opt-in safety net for the hand-maintained itemMetrics above: Pierre
      // compares its virtualization estimates against measured DOM heights and
      // warns on drift. Explicit env opt-in (VITE_PIERRE_VALIDATE_HEIGHTS=1)
      // rather than blanket DEV: validation runs getBoundingClientRect() per
      // rendered item per frame inside the scroll loop — it made the dev
      // server's scrolling visibly choppy on its own. Still doubly gated: the
      // option only takes effect when the library itself runs a development
      // build (NODE_ENV), so it is inert in production even if it leaks.
      ...(import.meta.env.DEV &&
        import.meta.env.VITE_PIERRE_VALIDATE_HEIGHTS === '1' && {
          __devOnlyValidateItemHeights: true,
        }),
      onLineSelectionEnd(range, context) {
        handleLineSelectionEnd(range, context.item);
      },
      onGutterUtilityClick(range, context) {
        handleGutterUtilityClick(range, context.item);
      },
      // P7: token code navigation. CodeView appends the owning-item context as
      // the final arg to every shared callback (same as the selection/gutter
      // callbacks), so file identity comes from context.item — no geometry or
      // active-file inference. Only wired when onCodeNavRequest is provided.
      ...((onCodeNavRequest || onTokenHoverEnter || onTokenTarget) && {
        // Pierre's renderer-options builder drops onToken* before it evaluates
        // shouldUseTokenTransformer, so the handlers alone never wrap tokens
        // (no data-char) and token events never fire. Enable it explicitly.
        useTokenTransformer: true,
        onTokenClick(props, event, context) {
          handleTokenClick(props, event, context.item);
        },
        onTokenEnter(props, event, context) {
          handleTokenEnter(props, event, context.item);
        },
        onTokenLeave(props, _event, _context) {
          handleTokenLeave(props);
        },
      }),
      // P5: lazily augment an item with full file content when it enters the
      // rendered window. P6: (re)apply / clear search marks per item so they
      // survive recycling. CodeView appends the item context as the final arg.
      onPostRender(node, _instance, phase, context) {
        handlePostRender(node, _instance, phase, context.item);
        minimapPulseRef.current?.();
      },
    }),
    [
      pierreTheme.type,
      pierreTheme.css,
      pierreTheme.syntaxTheme,
      powerUpActive,
      powerUpMotion,
      lineMarksCss,
      diffStyle,
      diffOverflow,
      diffIndicators,
      lineDiffType,
      disableLineNumbers,
      disableBackground,
      expandUnchanged,
      hunkSeparators,
      opensWholeFiles,
      loadWholeFile,
      readOnly,
      itemMetrics,
      leadingHeight,
      scrollsWithPage,
      flushFiles,
      handleLineSelectionEnd,
      handleGutterUtilityClick,
      onCodeNavRequest,
      onTokenHoverEnter,
      onTokenTarget,
      handleTokenClick,
      handleTokenEnter,
      handleTokenLeave,
      handlePostRender,
    ],
  );

  // A change to the shared itemMetrics (font size, compact layout) makes
  // CodeView reset every instance to them, dropping the image-header
  // overrides. Mounted items re-apply from onPostRender; this re-applies to
  // items outside the window too, once CodeView has run its reset.
  const lastItemMetricsRef = useRef(itemMetrics);
  useEffect(() => {
    if (lastItemMetricsRef.current === itemMetrics) return;
    lastItemMetricsRef.current = itemMetrics;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        appliedHeaderMetricsRef.current = new WeakMap();
        for (const itemId of headerMetricsInstancesRef.current.keys()) syncHeaderMetrics(itemId);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [itemMetrics, syncHeaderMetrics]);

  const reviewState = useReviewStateOptional();
  const steadyReviewStateRef = useRef(reviewState);
  if (!reviewStateMatchesIgnoringFocus(steadyReviewStateRef.current, reviewState)) steadyReviewStateRef.current = reviewState;
  const steadyReviewState = steadyReviewStateRef.current;

  // After all hooks: hold the surface until the worker pool can take the
  // first tokenization wave (≈100-300ms once per session; instant after).
  if (!workerPoolReady) {
    return <div className="relative h-full" />;
  }

  const codeView = (
    <CodeView<DiffAnnotationMetadata>
      // Remount on diff switch so uncontrolled `initialItems` re-seeds from
      // the freshly computed identity. Without this, switching diff
      // type/base/whitespace/PR with the all-files panel open would keep the
      // OLD diff on screen (the panel instance is reused, not recreated).
      key={fileSetKey}
      ref={attachViewer}
      containerRef={attachScrollContainer}
      // Containment mirrors Pierre's own production wrapper (diffshub
      // CodeViewWrapper): without it, every forced layout during scrolling
      // recomputes the whole document instead of the clipped subtree.
      // overflow-anchor:none disables the BROWSER's scroll anchoring, which
      // otherwise fights CodeView's own anchor resolution whenever item
      // heights change (our augmentation applies).
      // No focus ring on this root: CodeView gives it tabindex=-1, so a click
      // in the diff focuses it (it is never a Tab stop), and a key press after
      // (Shift to extend a selection) makes it :focus-visible. The global
      // `:focus-visible` outline (theme.css, the Inbox's inbox.css) then rings
      // the whole diff, and the clipping around it leaves only stray lines
      // above and below the file. `!`: theme.css's rule is unlayered.
      className={`relative ${minimapOn && minimapShown ? 'mr-6' : ''} ${scrollsWithPage ? 'overflow-x-clip [contain:layout_style]' : `h-full overflow-y-auto overflow-x-clip ${allowScrollChaining ? 'overscroll-auto' : 'overscroll-contain'} [contain:strict] [will-change:scroll-position]`} [overflow-anchor:none] focus-visible:outline-none! [&_diffs-container]:overflow-clip [&_diffs-container]:[contain:layout_paint_style]`}
      initialItems={identity.items}
      options={options}
      selectedLines={drawnSelectedLines}
      onSelectedLinesChange={handleSelectedLinesChange}
      onScroll={handleScroll}
      renderCustomHeader={renderCustomHeader}
      renderAnnotation={renderAnnotation}
      // Edit-to-suggestion (flag-gated): only wired when enabled so the
      // flag-off surface is byte-identical to the pre-feature one.
      {...(editEnabled && {
        editorOptions: editSession.editorOptions,
        onItemEditChange: editSession.onItemEditChange,
        onItemEditComplete: editSession.onItemEditComplete,
      })}
    />
  );

  return (
    <div
      className="relative h-full"
      // The hidden trailing row's room, given back (flushFiles): the next file's header meets the last code row.
      style={flushesFiles && trailingUnread ? { marginBottom: -separatorHeight } : undefined}
      data-history-owner={editSession.editingItemId ? 'edit-session' : undefined}
      onPointerMove={markdownPreview ? (event) => { pointerRef.current = { x: event.clientX, y: event.clientY }; } : undefined}
      onPointerLeave={markdownPreview ? () => { pointerRef.current = null; } : undefined}
    >
      {/* EditProvider only mounts when the experimental flag is on; its
          factory declines attaches until the lazy editor chunk has loaded
          (the chunk loads on first Edit click, never before). */}
      {(() => {
        const viewer = editEnabled ? <EditProvider createEditor={editSession.createEditor}>{codeView}</EditProvider> : codeView;
        return steadyReviewState ? <ReviewStateProvider value={steadyReviewState}>{viewer}</ReviewStateProvider> : viewer;
      })()}
      {diffOverflow !== 'wrap' && <DiffBottomBar root={scrollEl} />}
      {minimapOn && (
        <CodeViewMinimap
          key={fileSetKey}
          getViewer={getMinimapViewer}
          getScrollElement={getMinimapScroller}
          items={identity.items}
          itemIdToFile={identity.itemIdToFile}
          viewedFiles={viewedFiles}
          annotations={annotations}
          marks={allMinimapMarks}
          metrics={minimapMetrics}
          split={diffStyle === 'split'}
          expandUnchanged={expandUnchanged === true}
          pulseRef={minimapPulseRef}
          onShownChange={setMinimapShown}
        />
      )}

      {/* Leading content (commit description card) lives INSIDE the scroll
          container at content-top: absolutely positioned children of a scroller
          are part of its scrollable overflow, so the card scrolls away with
          the diff. layout.paddingTop (measured height) keeps items below it. */}
      {leadingContent && scrollEl &&
        createPortal(
          <div ref={attachLeadingEl} className="absolute top-0 left-0 right-0">
            {leadingContent}
          </div>,
          scrollEl,
        )}

      {!readOnly && (
      <ToolbarHost
        ref={toolbarHostRef}
        patch={activePatch}
        filePath={activeFilePath ?? ''}
        isFocused={true}
        onLineSelection={onLineSelection}
        onAddAnnotation={handleAddAnnotation}
        onEditAnnotation={onEditAnnotation}
        aiAvailable={aiAvailable}
        onAskAI={handleAskAIForActiveFile}
        isAILoading={isAILoading}
        onViewAIResponse={onViewAIResponse}
        aiHistoryMessages={aiHistoryForActiveFile}
        askOnly={askOnly && !!aiAvailable}
        selectionActions={selectionActions}
      />
      )}

      {!readOnly && fileCommentAnchor && onAddFileCommentForFile && (
        <CommentPopover
          key={`file:${prUrl ?? ''}:${prDiffScope ?? ''}:${fileCommentAnchor.filePath}`}
          anchorEl={fileCommentAnchor.el}
          contextText={fileCommentAnchor.filePath.split('/').pop() || fileCommentAnchor.filePath}
          isGlobal={false}
          draftKey={`file:${prUrl ?? ''}:${prDiffScope ?? ''}:${fileCommentAnchor.filePath}`}
          onSubmit={(text, images) => {
            onAddFileCommentForFile(fileCommentAnchor.filePath, text, images);
            setFileCommentAnchor(null);
          }}
          onClose={() => setFileCommentAnchor(null)}
        />
      )}

      {/* Comment entry for the edit session's "Make annotation" action. The
          anchor rect and the pristine line range were snapshotted at click
          time, so this stays valid even if the editor selection has since
          collapsed or the session has ended (pristine coordinates are
          session-invariant). */}
      {!readOnly && selectionAnnotationRequest && onAddEditorCommentForFile && (
        <CommentPopover
          key={`edit-selection:${selectionAnnotationRequest.filePath}:${selectionAnnotationRequest.lineStart}-${selectionAnnotationRequest.lineEnd}`}
          anchorRect={selectionAnnotationRequest.anchorRect}
          contextText={selectionAnnotationRequest.selectedText.replace(/\s+/g, ' ').trim()}
          isGlobal={false}
          allowImages={false}
          onSubmit={(text) => {
            onAddEditorCommentForFile(selectionAnnotationRequest.filePath, {
              lineStart: selectionAnnotationRequest.lineStart,
              lineEnd: selectionAnnotationRequest.lineEnd,
              exact: selectionAnnotationRequest.exact,
              selectedText: selectionAnnotationRequest.selectedText,
              text,
            });
            // The editor kept its ranged selection while the entry was open;
            // collapse it so the Selection Action popover does not re-open
            // over the just-annotated lines.
            editSession.collapseSelection();
            setSelectionAnnotationRequest(null);
          }}
          onClose={() => setSelectionAnnotationRequest(null)}
        />
      )}
    </div>
  );
};
