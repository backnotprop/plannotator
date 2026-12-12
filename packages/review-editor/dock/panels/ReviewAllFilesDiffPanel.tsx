import React, { useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { NoMatchingReviewFiles } from '../../components/ReviewFileFilter';
import type { IDockviewPanelProps } from 'dockview-react';
import { LazyBlockBoundary } from '@plannotator/ui/components/LazyBlockBoundary';
import { MarkdownPreviewFailed } from '../../components/DiffViewer';
import { AllFilesCodeView } from '../../components/AllFilesCodeView';
import { CommitDescriptionHeader } from '../../components/CommitDescriptionHeader';
import { ImageDiffPreview } from '../../components/ImageDiffPreview';
import { ImageViewMenu } from '../../components/image-diff/ImageViewMenu';
import { differencesSupported } from '../../components/image-diff/differences';
import { isSvgPath, svgViewOf, useSvgViewVersion } from '../../components/image-diff/svgView';
import { useSvgViews } from '../../components/image-diff/SvgViews';
import { imageSizesPending, useImageSizes, useImageSizesReady } from '../../components/image-diff/imageSizes';
import { imagePreviewHeight, lfsShowsPointerDiff, scrollbarThickness } from '../../components/image-diff/previewHeight';
import { useImageDiffSettings } from '../../components/image-diff/imageDiffSettings';
import { COMPACT_FILE_HEADER_HEIGHT, FILE_HEADER_HEIGHT } from '../../utils/diffChromeMetrics';
import { isImagePreviewCandidate, isReviewImagePath } from '@plannotator/core/diff-paths';
import { MarkdownViewMenu } from '../../components/MarkdownViewMenu';
import { PackageChangesCard } from '../../components/PackageChangesCard';
import { useCommitFolding } from './commitFolding';
// Lazy: loaded the first time a Markdown file is previewed.
const MarkdownFilePreview = React.lazy(async () => ({ default: (await import('../../components/MarkdownFilePreview')).MarkdownFilePreview }));
import type { DiffFile } from '../../types';
import { useReviewState, useReviewStateOptional } from '../ReviewStateContext';
import { PaneSlotContext, usePaneDiffStyle } from '../../workspace/paneContext';

/**
 * A Markdown card's view control. Reads review state itself: Pierre's header
 * slot republishes only on updateItem, but a context consumer inside it still
 * re-renders, so Changes <-> Read updates the label without touching the item.
 */
function ReviewMarkdownViewControl({ file, iconOnly, touch }: { file: DiffFile; iconOnly: boolean; touch: boolean }) {
  const preview = useReviewStateOptional()?.markdownPreview;
  if (!preview) return null;
  return (
    <MarkdownViewMenu
      filePath={file.path}
      view={preview.viewOf(file.path)}
      views={preview.viewsFor(file)}
      status={file.status}
      onChoose={(view) => preview.choose(file.path, view)}
      iconOnly={iconOnly}
      touch={touch}
      disabledReason={preview.lockReason(file.path)}
    />
  );
}

const IMAGE_PREVIEW_INSET = 32;

function usePaneWidth(enabled: boolean): number {
  const slot = useContext(PaneSlotContext);
  const element = slot ? slot.store.paneElement(slot.paneIndex) : null;
  const [width, setWidth] = useState(() => (enabled ? element?.clientWidth ?? 0 : 0));
  useLayoutEffect(() => {
    if (!enabled || !element) return;
    const read = () => setWidth(element.clientWidth);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, element]);
  return enabled && width === 0 && element ? element.clientWidth : width;
}

export const ReviewAllFilesDiffPanel: React.FC<IDockviewPanelProps> = () => {
  const state = useReviewState();
  const paneDiffStyle = usePaneDiffStyle(state.diffStyle);
  // Comments outside the diff live in whole-file views, not on the diff.
  const diffOnlyAnnotations = useMemo(
    () => (state.allAnnotations.some((a) => a.outsideDiff) ? state.allAnnotations.filter((a) => !a.outsideDiff) : state.allAnnotations),
    [state.allAnnotations],
  );

  // A commit diff heads the surface with the full commit message and opens
  // its files folded — the description gives the "what/why", the collapsed
  // file list the shape, and each file expands on demand. The card rides
  // INSIDE the scroller (leadingContent), so it scrolls away with the diff.
  const commitInfo = state.commitInfo;
  // Folded per commit, unless Expand all was pressed on a commit: then the next commit opens expanded too.
  const commitFolding = useCommitFolding(commitInfo?.sha ?? state.commitRangeKey ?? null);
  // Before/After previews for changed images (#1598), only when the server
  // advertised it. Stable per snapshot so header slots do not churn.
  const snapshotId = state.snapshotId;
  const compact = state.isCompactTouchLayout;
  const renderImagePreview = useMemo(
    () =>
      state.imagePreviewAvailable
        ? ({ file, fallback, tooLargeFallback, onHeightChange, onPreviewChange }: Parameters<NonNullable<React.ComponentProps<typeof AllFilesCodeView>['renderImagePreview']>>[0]) => (
            <ImageDiffPreview
              key={`${snapshotId ?? ''}:${file.path}`}
              lfsSupported={state.lfsImagePreviewAvailable}
              filePath={file.path}
              status={file.status}
              patch={file.patch}
              snapshotId={snapshotId}
              variant="all-files"
              compact={compact}
              fallback={fallback}
              tooLargeFallback={tooLargeFallback}
              onHeightChange={onHeightChange}
              onPreviewChange={onPreviewChange}
            />
          )
        : undefined,
    [state.imagePreviewAvailable, state.lfsImagePreviewAvailable, snapshotId, compact],
  );

  // Package changes under each package.json and lockfile header, wherever
  // the server can read the files behind the diff (never a static patch).
  const renderImageViewControl = useMemo(
    () =>
      state.imagePreviewAvailable
        ? ({ file, iconOnly, touch }: { file: DiffFile; iconOnly: boolean; touch: boolean }) => (
            <ImageViewMenu
              filePath={file.path}
              comparable={file.status !== 'added' && file.status !== 'deleted'}
              differencesAvailable={differencesSupported()}
              iconOnly={iconOnly}
              touch={touch}
            />
          )
        : undefined,
    [state.imagePreviewAvailable],
  );

  const packageReviewBase = state.reviewBase;
  const renderPackageChanges = useMemo(
    () =>
      state.contextExpansionAvailable !== false
        ? ({ file, onHeightChange }: { file: DiffFile; onHeightChange: () => void }) => (
            <PackageChangesCard
              key={`${snapshotId ?? ''}:${file.path}`}
              filePath={file.path}
              reviewBase={packageReviewBase}
              reviewSnapshotId={snapshotId}
              onHeightChange={onHeightChange}
              compactTouchLayout={compact}
            />
          )
        : undefined,
    [state.contextExpansionAvailable, packageReviewBase, snapshotId, compact],
  );

  // Rendered Markdown views (one Source / Changes / Read menu per Markdown
  // file). The card fetches its own contents, lazily, when CodeView mounts
  // its header slot.
  const preview = state.markdownPreview;
  const reviewBase = state.reviewBase;
  const reviewSnapshotId = state.feedbackDiffContext?.snapshotId;
  const imagesAvailable = state.imagePreviewAvailable === true;
  const baseMarkdownPreview = useMemo(
    () =>
      preview
        ? {
            previewedPaths: preview.previewedPaths,
            isPreviewable: preview.isPreviewable,
            show: preview.show,
            onEditingFileChange: preview.setEditingFile,
            registerViewTarget: preview.registerViewTarget,
            renderViewControl: ({ file, iconOnly, touch }: { file: DiffFile; iconOnly: boolean; touch: boolean }) => (
              <ReviewMarkdownViewControl file={file} iconOnly={iconOnly} touch={touch} />
            ),
            render: ({ file, onHeightChange }: { file: DiffFile; onHeightChange: () => void }) => (
              <LazyBlockBoundary key={`${reviewSnapshotId ?? ''}:${file.path}`} fallback={(notice) => <MarkdownPreviewFailed notice={notice} />}>
              <React.Suspense fallback={null}>
              <MarkdownFilePreview
                key={`${reviewSnapshotId ?? ''}:${file.path}`}
                filePath={file.path}
                oldPath={file.oldPath}
                status={file.status}
                patch={file.patch}
                reviewBase={reviewBase}
                reviewSnapshotId={reviewSnapshotId}
                imageSnapshotId={snapshotId}
                imagesAvailable={imagesAvailable}
                variant="all-files"
                onHeightChange={onHeightChange}
              />
              </React.Suspense>
              </LazyBlockBoundary>
            ),
          }
        : undefined,
    [preview, reviewBase, reviewSnapshotId, snapshotId, imagesAvailable],
  );

  // Stable element identity per commit — an inline JSX literal would be a new
  // object every context re-render and churn the measuring ResizeObserver in
  // AllFilesCodeView (leadingContent is in its effect deps).
  const svgVersion = useSvgViewVersion();
  // A changed SVG: Image / Source through the same seam (image-diff/SvgViews.tsx).
  const markdownPreview = useSvgViews(baseMarkdownPreview, { files: state.files, enabled: imagesAvailable, snapshotId, compact });

  // A picked range of commits has no description card: one line names it.
  const commitRangeLine = state.commitRangeLine ?? null;
  const leadingContent = useMemo(
    () => (commitInfo
      ? <CommitDescriptionHeader key={commitInfo.sha} info={commitInfo} />
      : commitRangeLine
        ? (
          <div className="border-b border-border/50 bg-card/30 px-4 py-2 text-xs text-muted-foreground tabular-nums" data-commit-range-line="">
            {commitRangeLine}
          </div>
        )
        : undefined),
    [commitInfo, commitRangeLine],
  );

  const hasImages = useMemo(
    () => imagesAvailable && state.files.some((file) => isImagePreviewCandidate(file.patch, file.path, file.oldPath, state.lfsImagePreviewAvailable) || isSvgPath(file.path)),
    [imagesAvailable, state.files, state.lfsImagePreviewAvailable],
  );
  const imageSizesReady = useImageSizesReady(snapshotId, hasImages);
  // Re-read when the sizes route answers after the diff: every card's height
  // must be known before it is drawn.
  const imageSizes = useImageSizes(snapshotId);
  // Git LFS images none of whose sides can be shown (not in the local cache, or
  // over the preview limit): drawn as their pointer diff from the start, never
  // as a preview that then falls back, and measured as such.
  const lfsFallbackPaths = useMemo(() => {
    const paths = new Set<string>();
    if (!state.lfsImagePreviewAvailable) return paths;
    for (const file of state.files) {
      if (!isReviewImagePath(file.path) && !isReviewImagePath(file.oldPath)) continue;
      if (lfsShowsPointerDiff(imageSizes?.[file.path], file.status, file.patch)) paths.add(file.path);
    }
    return paths;
  }, [imageSizes, state.files, state.lfsImagePreviewAvailable]);
  const paneWidth = usePaneWidth(hasImages);
  // Side by side / Swipe / Onion and Actual size change every picture card's height.
  const imageSettings = useImageDiffSettings();
  const filesByPath = useMemo(() => new Map(state.files.map((file) => [file.path, file])), [state.files]);
  const pictureHeaderHeightHint = useCallback(
    (_itemId: string, path: string, listWidth: number) => {
      // The list's own width once it has one (the minimap takes a margin of the pane).
      const cardWidth = listWidth > 0 ? listWidth : paneWidth;
      if (!hasImages || cardWidth <= 0) return undefined;
      const file = filesByPath.get(path);
      if (!file) return undefined;
      const svg = isSvgPath(file.path) || isSvgPath(file.oldPath);
      if (svg ? svgViewOf(file.path) !== 'image' : !isImagePreviewCandidate(file.patch, file.path, file.oldPath, state.lfsImagePreviewAvailable)) return undefined;
      const preview = imagePreviewHeight({
        sizes: imageSizes?.[path],
        status: file.status,
        patch: file.patch,
        width: cardWidth - IMAGE_PREVIEW_INSET,
        mode: imageSettings.mode,
        zoom: imageSettings.zoom,
        dpr: typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
        scrollbar: scrollbarThickness(),
        differences: imageSettings.differences && differencesSupported(),
        lfs: state.lfsImagePreviewAvailable,
        // Sizes still to come: the card's loading boxes, so its first frame does not grow it under the reader.
        pending: imageSizesPending(snapshotId),
      });
      return preview == null ? undefined : (compact ? COMPACT_FILE_HEADER_HEIGHT : FILE_HEADER_HEIGHT) + preview;
    },
    [hasImages, paneWidth, filesByPath, imageSizes, snapshotId, compact, svgVersion, imageSettings.mode, imageSettings.zoom, imageSettings.differences, state.lfsImagePreviewAvailable],
  );
  // A code-only diff passes none, so its list keeps no width observer.
  const headerHeightHint = hasImages ? pictureHeaderHeightHint : undefined;
  // Pictures the sizes have not reached yet: their hint is the loading stand-in.
  const provisionalHintPaths = useMemo(() => {
    const paths = new Set<string>();
    if (!hasImages || !imageSizesPending(snapshotId)) return paths;
    for (const file of state.files) if (!imageSizes?.[file.path]) paths.add(file.path);
    return paths;
  }, [hasImages, snapshotId, imageSizes, state.files]);
  if (!imageSizesReady) return null;

  if (state.filteredDiffFiles?.length === 0 && state.onClearFileFilter) {
    return <NoMatchingReviewFiles onClear={state.onClearFileFilter} />;
  }
  return (
    <>
    <AllFilesCodeView
      files={state.filteredDiffFiles ?? state.files}
      {...(state.callTreeHunkNotes && state.callTreeHunkNotes.length > 0 ? { hostLineNotes: state.callTreeHunkNotes } : {})}
      diffStyle={paneDiffStyle}
      diffOverflow={state.diffOverflow}
      diffIndicators={state.diffIndicators}
      lineDiffType={state.lineDiffType}
      disableLineNumbers={state.disableLineNumbers}
      disableBackground={state.disableBackground}
      expandUnchanged={state.expandUnchanged}
      fontFamily={state.fontFamily}
      fontSize={state.fontSize}
      annotations={diffOnlyAnnotations}
      selectedAnnotationId={state.selectedAnnotationId}
      scrollTargetAnnotation={state.scrollTargetAnnotation}
      pendingSelection={state.pendingSelection}
      reviewBase={state.reviewBase}
      reviewSnapshotId={state.feedbackDiffContext?.snapshotId}
      semDiffClient={state.semDiffClient}
      semanticChoices={state.semanticChoices}
      lineTarget={state.allFilesLineTarget}
      powerUp={state.powerUp}
      onPowerUpStatus={state.onPowerUpStatus}
      contextExpansionAvailable={state.contextExpansionAvailable}
      renderImagePreview={renderImagePreview}
      lfsImagePreviewAvailable={state.lfsImagePreviewAvailable}
      lfsFallbackPaths={lfsFallbackPaths}
      renderImageViewControl={renderImageViewControl}
      renderPackageChanges={renderPackageChanges}
      markdownPreview={markdownPreview}
      compactTouchLayout={state.isCompactTouchLayout}
      onLineSelection={state.onLineSelection}
      onAddAnnotationForFile={state.onAddAnnotationForFile}
      onEditAnnotation={state.onEditAnnotation}
      onSelectAnnotation={state.onSelectAnnotation}
      onDeleteAnnotation={state.onDeleteAnnotation}
      onExplainAnnotation={state.aiAvailable ? state.onExplainAnnotation : undefined}
      agentFindingSources={state.agentFindingSources}
      onAddFileCommentForFile={state.onAddFileCommentForFile}
      viewedFiles={state.viewedFiles}
      onToggleViewed={state.onToggleViewed}
      generatedFiles={state.generatedFiles}
      expandedGeneratedFiles={state.expandedGeneratedFiles}
      onGeneratedFileCollapsedChange={state.onGeneratedFileCollapsedChange}
      showViewedControls={state.showViewedControls}
      stagedFiles={state.stagedFiles}
      onStage={state.onStage}
      canStageFiles={state.canStageFiles}
      showStageControls={state.showStageControls}
      canStagePath={state.canStagePath}
      stagingFile={state.stagingFile}
      stageError={state.stageError}
      prUrl={state.prMetadata?.url}
      prDiffScope={state.prDiffScope}
      // Debounced like ReviewDiffPanel: searchMatches derive from the
      // debounced query, so painting marks from the raw query mid-debounce
      // mismatches mark ids and re-walks every rendered item per keystroke.
      searchQuery={state.isSearchPending ? '' : state.debouncedSearchQuery}
      searchMatches={state.searchMatches}
      activeSearchMatchId={state.activeSearchMatchId}
      activeSearchMatch={state.allFilesActiveSearchMatch}
      onCodeNavRequest={state.onCodeNavRequest}
      onTokenHoverEnter={state.onTokenHoverEnter}
      onTokenHoverLeave={state.onTokenHoverLeave}
      onTokenTarget={state.onTokenTarget}
      onVisibleFileChange={state.onAllFilesVisibleFileChange}
      onFileScrolledPast={state.onAllFilesFileScrolledPast}
      fileOrder={state.allFilesOrder}
      registerCollapseAllToggle={state.registerAllFilesCollapseToggle}
      onAllCollapsedChange={state.onAllFilesCollapsedChange}
      isActive={state.isAllFilesActive}
      aiAvailable={state.aiAvailable}
      onAskAIForFile={state.onAskAIForFile}
      isAILoading={state.isAILoading}
      onViewAIResponse={state.onViewAIResponse}
      getAIHistoryForFile={state.getAIHistoryForFile}
      defaultCollapsed={commitFolding.defaultCollapsed}
      onCollapseAllPressed={commitFolding.onCollapseAllPressed}
      leadingContent={leadingContent}
      minimap
      // EXPERIMENTAL edit-to-suggestion mode. This plain all-files panel is
      // the ONLY surface that opts in (Guided Review's viewport manager
      // evicts CodeViews, which would destroy an active editor session).
      enableEditSuggestions={state.editSuggestionsEnabled}
      onAddSuggestionsForFile={state.onAddSuggestionsForFile}
      onAddEditorCommentForFile={state.onAddEditorCommentForFile}
      headerHeightHint={headerHeightHint}
      provisionalHintPaths={provisionalHintPaths}
    />
    </>
  );
};
