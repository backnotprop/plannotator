import React, { useCallback, useContext, useMemo, useRef } from 'react';
import { GuideAwayContext, holdGuideSearch, type GuideSearchHold } from './guideAway';
import { GuideHostProvider, type GuideDiffRendererContext, type GuideGlobalComments, type GuideHostValue } from '@plannotator/guide-viewer/host';
import { useReviewState } from '../../dock/ReviewStateContext';
import { AllFilesCodeView, type AllFilesCodeViewProps } from '../AllFilesCodeView';
import { storage } from '@plannotator/ui/utils/storage';
import { chapterDiagramRenderer, overviewDiagramRenderer } from './overviewDiagram';

/**
 * The review app's guide host: adapts ReviewState into the narrow contract the
 * packaged guide chain consumes (`@plannotator/guide-viewer/host`), and names
 * `AllFilesCodeView` as the diff renderer with the full in-app wiring
 * (annotations, staging, viewed, search, AI markers).
 *
 * This is the only place review state reaches the guide chain. The portable
 * viewer provides the same contract with a read-only renderer, so both hosts
 * render byte-identical guides (decision record D2).
 */
type InAppRendererProps = Omit<
  AllFilesCodeViewProps,
  | 'files'
  | 'fileScrollTarget'
  | 'fileOrder'
  | 'mountCollapsed'
  | 'initialScrollPosition'
  | 'onScrollPositionChange'
  | 'onFileCollapsedChange'
  | 'isActive'
  | 'allowScrollChaining'
>;

export { GuideAwayContext };

/** AllFilesCodeView as the guide draws it: the focused file's keys (x, v, N…) only while the guide is on screen. */
const GuideDiffRenderer: React.FC<AllFilesCodeViewProps> = (props) => {
  const away = useContext(GuideAwayContext);
  return <AllFilesCodeView {...props} isActive={!away && props.isActive !== false} />;
};

export const ReviewGuideHost: React.FC<{
  children: React.ReactNode;
  globalComments?: GuideGlobalComments;
  /** The select-to-comment layer over the guide's prose (GuideProseComments). */
  renderProse?: GuideHostValue['renderProse'];
  /** The top bar's Collapse all (GuideDiffControls): folds or opens every file card. */
  collapseAll?: GuideHostValue['collapseAll'];
  /** Kept, hidden, while a file outside the review is shown (Go to Definition): the guide holds still until it is back. */
  away?: boolean;
}> = ({ children, globalComments, renderProse, collapseAll, away = false }) => {
  const state = useReviewState();

  // A search hit chosen while away is not revealed on return (holdGuideSearch).
  const searchHold = useRef<GuideSearchHold<typeof state.allFilesActiveSearchMatch>>({ shown: state.allFilesActiveSearchMatch, held: null });
  searchHold.current = holdGuideSearch(searchHold.current, state.allFilesActiveSearchMatch, away);
  const guideMatch = searchHold.current.shown;

  const getDiffRendererProps = useCallback(
    ({ focused }: GuideDiffRendererContext): InAppRendererProps => ({
      diffStyle: state.diffStyle,
      diffOverflow: state.diffOverflow,
      diffIndicators: state.diffIndicators,
      lineDiffType: state.lineDiffType,
      disableLineNumbers: state.disableLineNumbers,
      disableBackground: state.disableBackground,
      expandUnchanged: state.expandUnchanged,
      fontFamily: state.fontFamily,
      fontSize: state.fontSize,
      annotations: state.allAnnotations,
      selectedAnnotationId: state.selectedAnnotationId,
      scrollTargetAnnotation: state.scrollTargetAnnotation,
      // Only the focused card is the selection target; a shared pending
      // selection painted on every mounted card would highlight the wrong file.
      pendingSelection: focused ? state.pendingSelection : null,
      reviewBase: state.reviewBase,
      reviewSnapshotId: state.feedbackDiffContext?.snapshotId,
      onLineSelection: state.onLineSelection,
      onAddAnnotationForFile: state.onAddAnnotationForFile,
      onEditAnnotation: state.onEditAnnotation,
      onSelectAnnotation: state.onSelectAnnotation,
      onDeleteAnnotation: state.onDeleteAnnotation,
      onAddFileCommentForFile: state.onAddFileCommentForFile,
      viewedFiles: state.viewedFiles,
      onToggleViewed: state.onToggleViewed,
      showViewedControls: state.showViewedControls,
      stagedFiles: state.stagedFiles,
      onStage: state.onStage,
      canStageFiles: state.canStageFiles,
      showStageControls: state.showStageControls,
      canStagePath: state.canStagePath,
      stagingFile: state.stagingFile,
      stageError: state.stageError,
      prUrl: state.prMetadata?.url,
      prDiffScope: state.prDiffScope,
      searchQuery: state.isSearchPending ? '' : state.debouncedSearchQuery,
      searchMatches: state.searchMatches,
      activeSearchMatchId: state.activeSearchMatchId,
      activeSearchMatch: guideMatch,
      onCodeNavRequest: state.onCodeNavRequest,
      aiAvailable: state.aiAvailable,
      onAskAIForFile: state.onAskAIForFile,
      isAILoading: state.isAILoading,
      onViewAIResponse: state.onViewAIResponse,
      aiMessages: state.aiMessages,
      onClickAIMarker: state.onClickAIMarker,
      getAIHistoryForFile: state.getAIHistoryForFile,
    }),
    [state, guideMatch],
  );

  const renderOverviewDiagram = useMemo(() => overviewDiagramRenderer(state.diagramEngine), [state.diagramEngine]);
  const renderChapterDiagram = useMemo(() => chapterDiagramRenderer(state.diagramEngine), [state.diagramEngine]);

  const value = useMemo<GuideHostValue<InAppRendererProps>>(
    () => ({
      files: state.files,
      DiffRenderer: GuideDiffRenderer,
      getDiffRendererProps,
      revealFile: state.guideRevealFile,
      onRevealFile: state.onGuideRevealFile,
      activeSearchMatch: guideMatch,
      generatedFiles: state.generatedFiles,
      renderOverviewDiagram,
      renderChapterDiagram,
      // A chapter diagram's fold outlives the review server's random port (cookies, or a host's own backend).
      diagramFoldStore: storage,
      // What AllFilesCodeView draws, for a file box's first estimate (GuideScreen fits each box to its diff): the
      // layout, and the arrow row after a changed file's last hunk (its default whole-file reader).
      diffStyle: state.diffStyle,
      opensWholeFiles: true,
      ...(globalComments ? { globalComments } : {}),
      ...(renderProse ? { renderProse } : {}),
      ...(collapseAll ? { collapseAll } : {}),
    }),
    [state.files, state.diffStyle, getDiffRendererProps, state.guideRevealFile, state.onGuideRevealFile, guideMatch, state.generatedFiles, renderOverviewDiagram, renderChapterDiagram, globalComments, renderProse, collapseAll],
  );

  // While away, the guide is drawn with what it had when it was left: a search, a new setting or a reveal meant for
  // the file on screen would move or redraw it out of sight, and Back would not find it where it was.
  const shown = useRef(value);
  if (!away) shown.current = value;

  return (
    <GuideAwayContext.Provider value={away}>
      <GuideHostProvider value={shown.current}>{children}</GuideHostProvider>
    </GuideAwayContext.Provider>
  );
};
