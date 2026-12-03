// Eager renderer registration (side-effect imports, evaluated before every
// other module below). These keep Plannotator's first paint and identity
// minting byte-identical now that @plannotator/ui loads KaTeX and the username
// dictionary lazily for hosts: math is typeset on the first commit and names
// come from the full dictionary. The Mermaid runtime is deliberately NOT
// registered here: since Mermaid 12 (ELK layout by default) it loads on the
// first diagram through `utils/mermaid`'s own `import('mermaid')`, so a plan
// with no diagram never pays for it in a chunked build (the share portal, any
// @plannotator/ui host), nor in the single-file builds, which pack it as a
// chunk served on request. Guarded by tests/entry-assets.test.ts; do not drop
// or reorder any of these lines.
import '@plannotator/ui/utils/math-eager';
import '@plannotator/ui/utils/identity-tater';
import '@plannotator/ui/utils/tater-sprites-eager';
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { shouldPrintOnKey } from './printShortcut';
import { toast, Toaster } from 'sonner';
import {
  compactDocumentTitle as resolveCompactDocumentTitle,
  documentHeaderName,
  documentTabTitle,
  type DocumentTitleInput,
} from './documentTitle';
import { type Origin, getAgentName } from '@plannotator/shared/agents';
import { isNothingToSendFeedbackBody } from '@plannotator/shared/annotate-decision';
import { isDiagramRenderKind, shouldStripFrontmatter } from '@plannotator/shared/annotatable';
import {
  annotateBundleBaseName,
  annotateBundleIndexOf,
  annotateBundleRelativePath,
  annotateBundleRoot,
  annotateBundleTargetText,
  parseAnnotateBundle,
  type AnnotateBundleFile,
} from '@plannotator/shared/annotate-bundle';
import { setExtraMarkdownExtensions } from '@plannotator/ui/utils/markdownExtensions';
import { repoLabel } from '@plannotator/ui/utils/repoLabel';
import { installPlainTextPaste } from '@plannotator/ui/utils/pasteInsert';
import { documentRendersHtml, htmlAssetRouteFromDocument, resolveHtmlLinkIntent } from '@plannotator/ui/utils/htmlLinkNavigation';
import { ImageLightbox } from '@plannotator/ui/components/ImageLightbox';
import { LINK_WAITS_FOR_DRAFT_TITLE, linkWaitsForDraftDescription, typedCommentDraft } from './htmlLinkDraftGuard';
import { createPortal } from 'react-dom';
import { annotateFileFeedback, annotateMessageFeedback, wrapFeedbackForClipboard, type AnnotateFeedbackTemplates } from '@plannotator/shared/feedback-templates';
import { parseMarkdownToBlocks, exportAnnotations, exportAnnotationEntry, exportLinkedDocAnnotations, exportEditorAnnotations, exportCodeFileAnnotations, exportMessageAnnotations, formatDraftAnnotationsForAsk, extractFrontmatter, wrapFeedbackForAgent, Frontmatter, type LinkedDocAnnotationEntry, type MessageAnnotationEntry } from '@plannotator/ui/utils/parser';
import { primeSkillCatalog, primeSkillContentsForExport } from '@plannotator/ui/utils/skillCatalog';
import { Viewer, ViewerHandle } from '@plannotator/ui/components/Viewer';
import type { AnnotationRestoreReport } from '@plannotator/ui/hooks/useAnnotationHighlighter';
import { HtmlViewer } from '@plannotator/ui/components/html-viewer';
import { MarkdownEditor, type MarkdownEditorHandle } from '@plannotator/ui/components/MarkdownEditor';
import { AnnotationPanel } from '@plannotator/ui/components/AnnotationPanel';
import { loadableImageSrc } from '@plannotator/ui/components/ImageRegions';
import { DocumentAIChatPanel } from '@plannotator/ui/components/ai/DocumentAIChatPanel';
import { SparklesIcon } from '@plannotator/ui/components/SparklesIcon';
import { ExportModal } from '@plannotator/ui/components/ExportModal';
import { ImportModal } from '@plannotator/ui/components/ImportModal';
import { ConfirmDialog } from '@plannotator/ui/components/ConfirmDialog';
import { Annotation, AnnotationType, Block, EditorMode, type CodeAnnotation, type DocumentRenderAs, type InputMethod, type ImageAttachment, type ActionsLabelMode } from '@plannotator/ui/types';
import { NativeDiagramProvider } from '@plannotator/ui/components/diagram/NativeDiagramProvider';
import { ThemeProvider } from '@plannotator/ui/components/ThemeProvider';
import { RefHoverCards } from '@plannotator/ui/components/RefHoverCard';
import { refCardRouteTransport, setRefCardTransport } from '@plannotator/ui/utils/refCard';
import { registerRefCardProvider } from '@plannotator/ui/utils/refCardProviders';
import { linearLinkCardProvider } from '@plannotator/ui/utils/linearLinkCards';
import { profileLinkCardProvider } from '@plannotator/ui/utils/profileLinkCards';
import { xProfileCardProvider } from '@plannotator/ui/utils/xProfileCards';
import { Tooltip, TooltipProvider } from '@plannotator/ui/components/Tooltip';
import { AnnotationToolstrip } from '@plannotator/ui/components/AnnotationToolstrip';
import { StickyHeaderLane } from '@plannotator/ui/components/StickyHeaderLane';
import { TaterSpriteRunning } from '@plannotator/ui/components/TaterSpriteRunning';
import { TaterSpritePullup } from '@plannotator/ui/components/TaterSpritePullup';
import { useSharing } from '@plannotator/ui/hooks/useSharing';
import { shareableDocumentMarkdown } from '@plannotator/ui/utils/sharing';
import { getCallbackConfig, CallbackAction, executeCallback, type ReturnLink } from '@plannotator/ui/utils/callback';
import { useAgents } from '@plannotator/ui/hooks/useAgents';
import { useActiveSection } from '@plannotator/ui/hooks/useActiveSection';
import { tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import { getIdentity } from '@plannotator/ui/utils/identity';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { configStore, useConfigValue } from '@plannotator/ui/config';
import { CompletionOverlay } from '@plannotator/ui/components/CompletionOverlay';
import { useStarAskDoneScreen } from '@plannotator/ui/components/StarAskDoneScreen';
import { useLaunchAnnouncement } from '@plannotator/ui/components/LaunchAnnouncement';
import { useUpdateCheck } from '@plannotator/ui/hooks/useUpdateCheck';
import { useUpdateToast } from '@plannotator/ui/hooks/useUpdateToast';
import { useUpdateCheckSetting } from '@plannotator/ui/hooks/useUpdateCheckSetting';
import { useCookieHostSetting } from '@plannotator/ui/hooks/useCookieHostSetting';
import { parseUpdateAdvert, parseUpdateCheckFailing, type UpdateAdvert, type UpdateCheckFailingAdvert } from '@plannotator/ui/utils/updateNotice';
import { claimAutoUpdateNotice, describeAutoUpdateNotice, parseAutoUpdateNotice, type AutoUpdateNotice } from '@plannotator/ui/utils/autoUpdateNotice';
import { LookAndFeelAnnouncementDialog } from '@plannotator/ui/components/LookAndFeelAnnouncementDialog';
import { getObsidianSettings, getEffectiveVaultPath, isObsidianConfigured, CUSTOM_PATH_SENTINEL } from '@plannotator/ui/utils/obsidian';
import { getBearSettings } from '@plannotator/ui/utils/bear';
import { getOctarineSettings, isOctarineConfigured } from '@plannotator/ui/utils/octarine';
import { getNotionSettings, getNotionParentPageId, isNotionConfigured, setNotionAvailable } from '@plannotator/ui/utils/notion';
import { getDefaultNotesApp } from '@plannotator/ui/utils/defaultNotesApp';
import { agentSwitchTargetLabel, getAgentSwitchDefaults, getAgentSwitchSettings, getEffectiveAgentName } from '@plannotator/ui/utils/agentSwitch';
import { adoptServerSession, currentServerSession, noteServerSessionMismatch, withServerSession, withServerSessionQuery } from '@plannotator/ui/utils/serverSession';
import { aiChatStorageKey } from '@plannotator/ui/utils/aiChatPersistence';
import { assertSendOk, decisionSendSignal, PLAN_REVISED_CODE, refusalCode, throwUnreachable } from '@plannotator/ui/utils/sendFailure';
import { SharedEventSource } from '@plannotator/ui/utils/sharedEventSource';
import { dismissSendFailureToast, sendSettled, sendStarted, showSendFailureToast } from '@plannotator/ui/components/SendFailureToast';
import { ServerSessionReplacedBanner } from '@plannotator/ui/components/ServerSessionReplacedBanner';
import { getPlanSaveSettings } from '@plannotator/ui/utils/planSave';
import {
  isSessionBridgeProvider,
  type AIProviderOption,
} from '@plannotator/ui/utils/aiProvider';
import type { SessionAskAction } from '@plannotator/ui/components/ai/SessionAskNotice';
import { useAIProviderConfig } from '@plannotator/ui/hooks/useAIProviderConfig';
import { useDocumentTextSize } from '@plannotator/ui/hooks/useDocumentTextSize';
import { useDocumentFont } from '@plannotator/ui/hooks/useDocumentFont';
import { useDocumentSourceLineNumbers } from '@plannotator/ui/hooks/useDocumentSourceLineNumbers';
import { useAIProviderActivation } from '@plannotator/ui/hooks/useAIProviderActivation';
import { usePlanLookDialog } from '@plannotator/ui/hooks/usePlanLookDialog';
import { TerminalToolsAnnouncementDialog } from '@plannotator/ui/components/TerminalToolsAnnouncementDialog';
import {
  markTerminalToolsAnnouncementSeen,
  needsTerminalToolsAnnouncement,
  terminalToolsAnnouncementCanShow,
} from '@plannotator/ui/utils/terminalToolsAnnouncement';
import { InboxAnnouncementDialog } from '@plannotator/ui/components/InboxAnnouncementDialog';
import {
  inboxAnnouncementEligible,
  isVSCodeWebview,
  markInboxAnnouncementSeen,
  needsInboxAnnouncement,
} from '@plannotator/ui/utils/inboxAnnouncement';
import { AskSessionAnnouncementDialog } from '@plannotator/ui/components/AskSessionAnnouncementDialog';
import {
  askSessionAnnouncementEligible,
  askSessionAnnouncementPendingThisLoad,
  connectedAskSessionAgent,
  markAskSessionAnnouncementSeen,
} from '@plannotator/ui/utils/askSessionAnnouncement';
import { askSessionSetupHint } from '@plannotator/ui/utils/askSessionSetupHint';
import { useFirstRunAnnouncementWindow } from '@plannotator/ui/hooks/useFirstRunAnnouncementWindow';
import { AgentToolAnnouncementDialog } from '@plannotator/ui/components/AgentToolAnnouncementDialog';
import {
  agentToolAnnouncementEligible,
  agentToolAnnouncementPendingThisLoad,
  agentToolOfferHostOf,
  markAgentToolAnnouncementSeen,
} from '@plannotator/ui/utils/agentToolAnnouncement';
import { useAgentToolSetting } from '@plannotator/ui/hooks/useAgentToolSetting';
import { useLatchedTrue } from '@plannotator/ui/hooks/useLatchedTrue';
import { buildDefaultPrompt, draftAnnotationsToSend, useAIChat } from '@plannotator/ui/hooks/useAIChat';
import { askScopeFromContext as askScopeFromContextFor } from './askScope';
import { getPlanMaxWidth, type UIPreferences } from '@plannotator/ui/utils/uiPreferences';
import { goalSetupMaxWidth } from './goalSetupWidth';
import { getEditorMode, saveEditorMode } from '@plannotator/ui/utils/editorMode';
import { getInputMethod, refreshInputMethodStamp } from '@plannotator/ui/utils/inputMethod';
import { getHtmlChromeState, mergeHtmlChromeState, saveHtmlChromeState, shouldRestoreHtmlChrome } from '@plannotator/ui/utils/htmlChrome';
import {
  buildAnnotationDocumentGroups,
  getAnnotationScopePreference,
  resolveInitialAnnotationScope,
  setAnnotationScopePreference,
  ROOT_DOCUMENT_GROUP_KEY,
  type AnnotationScope,
} from '@plannotator/ui/utils/annotationScope';
import { useInputMethodSwitch } from '@plannotator/ui/hooks/useInputMethodSwitch';
import { usePrintMode } from '@plannotator/ui/hooks/usePrintMode';
import { requestVimDocumentFocus } from '@plannotator/ui/hooks/useVimDocumentFocus';
import { useResizablePanel } from '@plannotator/ui/hooks/useResizablePanel';
import { ResizeHandle } from '@plannotator/ui/components/ResizeHandle';
import { OverlayScrollArea } from '@plannotator/ui/components/OverlayScrollArea';
import {
  getDocumentScrollViewport,
  ScrollViewportProvider,
} from '@plannotator/ui/hooks/useScrollViewport';
import { useScrollKeyRouting } from '@plannotator/ui/hooks/useScrollKeyRouting';
import { useOverlayViewport } from '@plannotator/ui/hooks/useOverlayViewport';
import { useCompactTouchLayout, useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { useEdgeSwipe } from '@plannotator/ui/hooks/useEdgeSwipe';
import { usePanelDrag } from '@plannotator/ui/hooks/usePanelDrag';
import { usePanelPresence } from '@plannotator/ui/hooks/usePanelPresence';
import { usePanelScrollLock } from '@plannotator/ui/hooks/usePanelScrollLock';
import { useViewportEnvironment } from '@plannotator/ui/hooks/useViewportEnvironment';
import {
  getPermissionModeSettings,
  needsPermissionModeSetup,
  PERMISSION_MODE_OPTIONS,
  type PermissionMode,
} from '@plannotator/ui/utils/permissionMode';
import { PermissionModeSetup } from '@plannotator/ui/components/PermissionModeSetup';
import { ImageAnnotator } from '@plannotator/ui/components/ImageAnnotator';
import { deriveImageName } from '@plannotator/ui/components/AttachmentsButton';
import { useSidebar, type SidebarTab } from '@plannotator/ui/hooks/useSidebar';
import { usePlanDiff, type VersionInfo, type VersionEntry, type PlanDiffFetchers } from '@plannotator/ui/hooks/usePlanDiff';
import { useLinkedDoc, type LinkedDocSessionState } from '@plannotator/ui/hooks/useLinkedDoc';
import { useCodeFilePopout } from '@plannotator/ui/hooks/useCodeFilePopout';
import { useAnnotationDraft, type DraftEditedDocument, type DraftSavedFileChange } from '@plannotator/ui/hooks/useAnnotationDraft';
import { useDocumentDrafts } from './hooks/useDocumentDrafts';
import { composeSessionDraft } from './documentDrafts';
import { useArchive } from '@plannotator/ui/hooks/useArchive';
import { useEditorAnnotations } from '@plannotator/ui/hooks/useEditorAnnotations';
import { useExternalAnnotations, type ExternalSessionClosed } from '@plannotator/ui/hooks/useExternalAnnotations';
import { closedReviewCopy } from '@plannotator/ui/utils/agentClosed';
import { useExternalAnnotationHighlights } from '@plannotator/ui/hooks/useExternalAnnotationHighlights';
import { useUndoHistory } from '@plannotator/ui/hooks/useUndoHistory';
import { buildPlanAgentInstructions } from '@plannotator/ui/utils/planAgentInstructions';
import { buildAnnotateAgentInstructions, resolveAnnotateInstructionsSurface } from '@plannotator/ui/utils/annotateAgentInstructions';
import { useFileBrowser, type DirState } from '@plannotator/ui/hooks/useFileBrowser';
import { getFileEditStatus } from '@plannotator/ui/components/sidebar/FileBrowser';
import { isVaultBrowserEnabled } from '@plannotator/ui/utils/obsidian';
import { isFileBrowserEnabled, getFileBrowserSettings } from '@plannotator/ui/utils/fileBrowser';
import { generateId } from '@plannotator/ui/utils/generateId';
import { SidebarTabs } from '@plannotator/ui/components/sidebar/SidebarTabs';
import { SidebarContainer } from '@plannotator/ui/components/sidebar/SidebarContainer';
import type { ArchivedPlan } from '@plannotator/ui/components/sidebar/ArchiveBrowser';
import type { PickerMessage } from '@plannotator/ui/components/sidebar/MessagesBrowser';
import { PlanDiffViewer } from '@plannotator/ui/components/plan-diff/PlanDiffViewer';
import { CodeFilePopout, type CodeFileAnnotationInput } from '@plannotator/ui/components/CodeFilePopout';
import type { PlanDiffMode } from '@plannotator/ui/components/plan-diff/PlanDiffModeSwitcher';
import {
  GoalSetupSurface,
  type GoalSetupActionState,
  type GoalSetupSurfaceHandle,
} from '@plannotator/ui/components/goal-setup/GoalSetupSurface';
import type { GoalSetupBundle } from '@plannotator/shared/goal-setup';
import type { AIContext } from '@plannotator/core/ai-context';
import type { CommentAskAIContext } from '@plannotator/ui/components/CommentPopover';
import {
  basenameFromPath,
  hasSourceSaveConflictSnapshot,
  isSourceSaveFilePath,
  type SourceSaveCapability,
  type SourceSaveResponse,
} from '@plannotator/shared/source-save';
import type { AgentTerminalCapability } from '@plannotator/shared/agent-terminal';
import { observeActionsLabelMode } from './actionsLabelMode';
// Demo content toggle. Default: the original Real-time Collaboration plan.
// Opt-in diff-engine stress test: `VITE_DIFF_DEMO=1 bun run dev:hook` swaps
// in the 20-case Auth Service Refactor test plan. dev-mock-api.ts reads the
// same env var on the server side so V2/V3 stay paired.
import { DEMO_PLAN_CONTENT as DEFAULT_DEMO_PLAN_CONTENT } from './demoPlan';
import { DIFF_DEMO_PLAN_CONTENT } from './demoPlanDiffDemo';
import { canUseAnnotateWideMode, parseAnnotateOpenView, resolveAnnotateOpenView, resolveFocusShortcutAction, resolveWideModeExitLayout, type AnnotateOpenView, type WideModeLayoutSnapshot, type WideModeType } from '@plannotator/ui/utils/wideMode';
import { modKey } from '@plannotator/ui/utils/platform';
import {
  annotateSidebarShortcuts,
  useAnnotateSidebarShortcuts,
  useAnnotationModeShortcuts,
  useDocumentViewShortcuts,
  useDoubleTapShortcuts,
  useHtmlAnnotateShortcuts,
  useHistoryShortcuts,
} from '@plannotator/ui/shortcuts';
import {
  applyCollectionMutation,
  hasActiveHistoryOverlay,
  isHumanHistoryMutation,
  isNativeHistoryOwner,
  syncHistoryHighlight,
  type CollectionMutation,
  type HistoryDirection,
} from '@plannotator/ui/utils/undoHistory';
const USE_DIFF_DEMO =
  import.meta.env.VITE_DIFF_DEMO === '1' ||
  import.meta.env.VITE_DIFF_DEMO === 'true';
const DEMO_PLAN_CONTENT = USE_DIFF_DEMO
  ? DIFF_DEMO_PLAN_CONTENT
  : DEFAULT_DEMO_PLAN_CONTENT;
import {
  useCheckboxOverrides,
  type CheckboxOverrideSnapshot,
  type CheckboxToggleMutation,
} from './hooks/useCheckboxOverrides';
import { useQuestionAnswers } from './hooks/useQuestionAnswers';
import {
  countQuestionAnswers,
  describeFeedbackLoss,
  planDenyFeedbackFields,
  isAnswersOnlyFeedback,
  isQuestionAnswerRow,
  questionAnswerRemapper,
} from './questionDecision';
import {
  buildQuestionPanelRows,
  focusQuestionCard,
  nextOpenQuestionKey,
  questionProgress,
  type QuestionPanelRow,
} from '@plannotator/ui/utils/questionAnswers';
import {
  usePlanDiffNavigationAutoExit,
  usePlanDiffViewAutoExit,
} from './hooks/usePlanDiffViewAutoExit';
import { AppHeader } from './components/AppHeader';
import { useLiveAnnotateVersion, type LiveAnnotateVersion } from './hooks/useLiveAnnotateVersion';
import { useHtmlRefresh, type HtmlRefreshedDocument } from './hooks/useHtmlRefresh';
import { useAnnotationJump } from './hooks/useAnnotationJump';
import { planRevisionBlocker, usePlanRevisions, type PlanRevisionSnapshot } from './hooks/usePlanRevisions';
import { useReviewLoop } from './hooks/useReviewLoop';
import { useReviewLoopPanel } from './components/ReviewLoopPanel';
import { mergeHostMessages, reviewLoopCommentInputs, reviewLoopDraftGoesNow, reviewLoopEndState, reviewLoopPlaces, reviewLoopSentToDraw, withoutSent, type ReviewLoopCommentInput } from './reviewLoop';
import { blockAtLine, blockLines, linesText, trackPlace } from '@plannotator/ui/utils/place';
import type { ReviewAnchor, ReviewThreadNode } from '@plannotator/core/review-loop-threads';
import { AgentNudgeBanner } from './components/AgentNudgeBanner';
import { useDocumentWebMcp } from './webmcp/useDocumentWebMcp';
import { useWebMcpActivity } from '@plannotator/ui/webmcp';
import type { CompactPlanAction } from '@plannotator/ui/components/PlanHeaderMenu';
import { FolderAnnotationEmptyState } from './components/FolderAnnotationEmptyState';
import { CompactAnnotationControls } from './components/CompactAnnotationControls';
import { CompactEditControls } from './components/CompactEditControls';
import { CompactPlanStage } from './components/CompactPlanStage';
import {
  CompactPlanCompletion,
  CompactPlanReview,
  type CompactPlanReviewAction,
} from './components/CompactPlanReview';
import {
  COMPACT_PLAN_ARTIFACT,
  openCompactPlanNavigator,
  shouldPresentDesktopPlanPanel,
  toggleCompactPlanNavigator,
  type CompactPlanSurface,
} from './compactPlanSurface';
import {
  AnnotateAgentTerminalPanel,
  type AnnotateAgentTerminalPanelHandle,
} from './components/AnnotateAgentTerminalPanel';
import {
  saveAnnotateAgentTerminalSide,
  type AnnotateAgentTerminalSide,
} from '@plannotator/ui/utils/annotateAgentTerminal';
import {
  AGENT_TERMINAL_LG_BREAKPOINT,
  getAgentTerminalLayout,
} from './agentTerminalLayout';
import {
  buildAgentTerminalDeliveryRecord,
  buildTerminalAskPrompt,
  isMatchingAgentTerminalDelivery,
  shouldSendAgentTerminalFeedback,
  type AgentTerminalDeliveryRecord,
  type AnnotateFeedbackTarget,
} from './agentTerminalIntegration';
import { resolveDocumentAreaClassName } from './documentAreaLayout';
import { askAIAnnotationParams } from './askAIDrafts';
import {
  askDocumentParams,
  describeAskDocument,
  EMPTY_ASK_DOCUMENT_LATCH,
  type AskDocument,
  type AskDocumentLatch,
} from './askDocumentContext';
import {
  buildPlanEditPanelItem,
  buildDirectEditsSection,
  buildSavedFileChangePanelItems,
  buildSavedFileChangesSection,
  computeEditStats,
  isEmptyFeedbackSentinel,
  normalizeEditedMarkdown,
} from '@plannotator/shared/direct-edits';
import {
  buildAnnotateApprovalBody,
  buildCompleteAnnotateFeedback,
} from './annotateSubmission';
import { applyRestoredAnchors } from './restoredAnchors';
import { annotationOwnsHighlight } from '@plannotator/ui/utils/annotationOwnsHighlight';
import { buildReplyAnnotation } from '@plannotator/ui/utils/annotationReply';
import { stampLivePage } from './livePageStamp';
import { blocksForDocument, blocksForRenderAs, collectSubmittedAnnotations, mergeExternalAnnotations, mergeExternalsIntoMessageEntries, resolveFeedbackSections } from './feedbackDocuments';
import { buildDecisionSpec, type DecisionActionId, type DecisionMenuItem } from '@plannotator/ui/utils/decisionSpec';
import { DecisionNoteDialog, type DecisionControlProps, type DecisionHandler } from '@plannotator/ui/components/DecisionControl';
import { AgentSwitchMenuSection, PermissionModeMenuLine } from '@plannotator/ui/components/PlanDecisionMenuExtras';
import { resolvePlanDecisionAction } from './planDecision';
import {
  compactPrimaryIdForDecision,
  compactRowIdForDecisionItem,
  resolveAnnotateDecisionAction,
} from './annotateDecision';
import {
  openAnnotateClientLeaseStream,
  shouldConnectAnnotateClientLease,
  type AnnotateClientLeaseConfig,
} from './annotateClientLease';
import {
  editableDocumentKey,
  useEditableDocuments,
  type EnabledSourceSaveCapability,
  type SavedFileChangeDraftData,
} from './editableDocuments';
import {
  validateSavedFileChanges,
} from './savedFileChangeValidation';
import { fetchSourceDocumentSnapshot, probeSourceSave } from './sourceDocumentClient';
import { reconcileSourceDocuments, type SourceDocumentReconcileEvent } from './sourceDocumentReconciliation';
import {
  buildSourceWatchSubscription,
  dirnameBrowserPath,
  normalizeBrowserPath,
  pathIsInsideDir,
} from './sourceDocumentPaths';
import { pickRestoredSingleFileDraftToDisplay } from './draftRestoreSelection';
import { scrollableEditSurface } from './editScroll';
import { configurePlannotatorUI } from '@plannotator/ui/configure';
import { flushToolbarCounts } from '@plannotator/ui/utils/usageCount';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

// Plannotator's own plan review and annotate: the selection toolbar's Copy
// copies rich text, and on a touch screen the toolbar sits below the selection
// (clear of iOS's edit menu), inside the screen, with thumb-sized buttons;
// @plannotator/ui hosts keep both unchanged unless they opt in.
// A click on a #12 or a pasted PR / issue URL in the text opens its card pinned (utils/refCardClick).
configurePlannotatorUI({ richCopy: true, touchSelectionToolbar: true, refCardClick: true });

type NoteAutoSaveResults = {
  obsidian?: boolean;
  bear?: boolean;
  octarine?: boolean;
  notion?: boolean;
};

type MessageAnnotationState = {
  messageId: string;
  text: string;
  timestamp?: string;
  linkedDocSession: LinkedDocSessionState;
  codeAnnotations: CodeAnnotation[];
  selectedCodeAnnotationId: string | null;
};

const countLinkedDocSessionAnnotations = (session: LinkedDocSessionState): number => {
  let total =
    session.root.annotations.length +
    session.root.globalAttachments.length;
  for (const doc of session.docs.values()) {
    total += doc.annotations.length + doc.globalAttachments.length;
  }
  return total;
};

/** Nothing sent by the review loop (the loop off): every annotation is feedback, as before. */
const NO_REVIEW_SENT: ReadonlySet<string> = new Set();

const countMessageAnnotations = (state: MessageAnnotationState): number =>
  countLinkedDocSessionAnnotations(state.linkedDocSession) +
  state.codeAnnotations.length;

const createEmptyMessageState = (message: PickerMessage): MessageAnnotationState => ({
  messageId: message.messageId,
  text: message.text,
  timestamp: message.timestamp,
  linkedDocSession: {
    root: {
      markdown: message.text,
      renderAs: 'markdown',
      rawHtml: '',
      shareHtml: '',
      annotations: [],
      selectedAnnotationId: null,
      globalAttachments: [],
    },
    docs: new Map(),
  },
  codeAnnotations: [],
  selectedCodeAnnotationId: null,
});

const normalizeMessageState = (
  state: MessageAnnotationState,
  message: PickerMessage,
): MessageAnnotationState => ({
  ...state,
  text: message.text,
  timestamp: message.timestamp,
  linkedDocSession: {
    root: {
      ...state.linkedDocSession.root,
      // The root document for a message is immutable and comes from the picker.
      // Keep it as the source of truth so transient UI state cannot cache an
      // empty markdown value for a message.
      markdown: message.text,
      renderAs: state.linkedDocSession.root.renderAs ?? 'markdown',
      rawHtml: state.linkedDocSession.root.rawHtml ?? '',
      shareHtml: state.linkedDocSession.root.shareHtml ?? '',
    },
    docs: new Map(state.linkedDocSession.docs),
  },
});

const buildMessageAnnotationCounts = (
  states: Map<string, MessageAnnotationState>
): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const [messageId, state] of states) {
    const count = countMessageAnnotations(state);
    if (count > 0) counts.set(messageId, count);
  }
  return counts;
};

const draftBannerMessage = (banner: { count: number; timeAgo: string; hasEdits: boolean; documents?: number; documentComments?: number }): string => {
  const linked = banner.documents
    ? `${banner.documents} linked document${banner.documents !== 1 ? 's' : ''}`
    : '';
  // Every comment on the linked documents (none on the root): "on", not "including".
  const onDocuments = !linked
    ? ''
    : banner.documentComments === banner.count
      ? ` on ${linked}`
      : ` (including comments on ${linked})`;
  const parts = [
    banner.count > 0 ? `${banner.count} annotation${banner.count !== 1 ? 's' : ''}${onDocuments}` : '',
    banner.hasEdits ? 'unsent direct edits' : '',
  ].filter(Boolean);
  return `Found ${parts.join(' and ')} from ${banner.timeAgo}. Would you like to restore them?`;
};

type SourceFileEditWarningAction = 'send-feedback' | 'approve' | 'close';
type CompactPlanTransientSurface = Extract<
  CompactPlanSurface,
  { readonly type: 'annotations' | 'ai' | 'review' }
>['type'];

interface HistorySelection {
  annotationId: string | null;
  codeAnnotationId: string | null;
}

type DocumentHistoryAction =
  | {
      kind: 'annotation';
      mutation: CollectionMutation<Annotation>;
      beforeSelection: HistorySelection;
      afterSelection: HistorySelection;
    }
  | {
      kind: 'code-annotation';
      mutation: CollectionMutation<CodeAnnotation>;
      beforeSelection: HistorySelection;
      afterSelection: HistorySelection;
    }
  | {
      kind: 'checkbox';
      mutation: CheckboxToggleMutation;
      beforeSelection: HistorySelection;
      afterSelection: HistorySelection;
    };

const itemId = (item: { id: string }): string => item.id;

/** The review loop: the server kept the review reopenable in its tab after this decision (its answer's `reopenable`). */
const reopenableAfter = async (res: Response): Promise<boolean> =>
  ((await res.json().catch(() => null)) as { reopenable?: unknown } | null)?.reopenable === true;


/** Hint shown following the cursor while hovering a sidebar/panel resize handle. */
const RESIZE_HANDLE_TOOLTIP = 'Click to close · Drag to resize';

const App: React.FC = () => {
  useViewportEnvironment();
  // A plain-text paste into our text fields is inserted by the page: Chrome 155-156 on macOS drops
  // dictated (synthetic ⌘V) text otherwise. Remove once Chrome 157 is stable (pasteInsert.ts).
  useEffect(() => installPlainTextPaste(), []);
  const [markdown, setMarkdown] = useState(DEMO_PLAN_CONTENT);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const annotationsRef = useRef<Annotation[]>(annotations);
  useEffect(() => {
    annotationsRef.current = annotations;
  }, [annotations]);
  const [codeAnnotations, setCodeAnnotations] = useState<CodeAnnotation[]>([]);
  const codeAnnotationsRef = useRef(codeAnnotations);
  codeAnnotationsRef.current = codeAnnotations;
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const [selectedCodeAnnotationId, setSelectedCodeAnnotationId] = useState<string | null>(null);
  const selectionRef = useRef<HistorySelection>({ annotationId: null, codeAnnotationId: null });
  selectionRef.current = { annotationId: selectedAnnotationId, codeAnnotationId: selectedCodeAnnotationId };
  const restoreCheckboxOverridesRef = useRef<(snapshot: CheckboxOverrideSnapshot) => void>(() => {});
  const checkboxSelectionBeforeRef = useRef<HistorySelection | null>(null);
  const editableDocuments = useEditableDocuments();
  const activeEditableDocument = editableDocuments.activeDocument;
  const displayedMarkdown = activeEditableDocument?.currentText ?? markdown;
  // Save-to-notes writes the document text; sessions without any (live app,
  // a folder before a file is opened) hide those actions instead of saving
  // an empty note. Always true in plan review.
  const notesSaveAvailable = displayedMarkdown.trim().length > 0;
  const [sourceFilePath, setSourceFilePath] = useState<string | undefined>();
  // Per-document draft copies (/api/draft/document), advertised by local-file
  // and folder annotate servers. See hooks/useDocumentDrafts.ts.
  const [documentDraftsEnabled, setDocumentDraftsEnabled] = useState(false);
  // Mirrors linkedDocHook.filepath (declared later) so the parse memos below
  // can key frontmatter behavior off the ACTIVE document's path. Kept in sync
  // by an effect after the hook is created.
  const [linkedDocParsePath, setLinkedDocParsePath] = useState<string | null>(null);
  // Render mode of the ACTIVE document. Declared here, above the other surface
  // state, because the block memo below branches on it: a whole-file diagram
  // source (.mmd/.mermaid/.dot/.gv) renders as ONE diagram block instead of
  // being parsed as markdown.
  const [renderAs, setRenderAs] = useState<DocumentRenderAs>('markdown');
  const diagramDocumentKind = isDiagramRenderKind(renderAs) ? renderAs : null;
  const activeParseDocPath = linkedDocParsePath ?? sourceFilePath;
  // Frontmatter stripping is a markdown convention — for non-markdown
  // annotatable sources (.yaml/.txt/…) a leading `--- … ---` pair is real
  // content (multi-document YAML), so it must survive parsing.
  const parseFrontmatter = shouldStripFrontmatter(activeParseDocPath);
  const parseFrontmatterRef = useRef(parseFrontmatter);
  useEffect(() => {
    parseFrontmatterRef.current = parseFrontmatter;
  }, [parseFrontmatter]);
  const frontmatter = useMemo(
    () => (parseFrontmatter ? extractFrontmatter(displayedMarkdown).frontmatter : null),
    [displayedMarkdown, parseFrontmatter],
  );
  const blocks = useMemo(
    () => blocksForRenderAs(displayedMarkdown, renderAs, parseFrontmatter, activeParseDocPath),
    [renderAs, displayedMarkdown, parseFrontmatter, activeParseDocPath],
  );
  // The text shown before this one (an agent's edit on disk, another file): a thread's lines follow from the
  // text they were counted in to this one when it is that one (packages/core/place.ts, by `text_hash`).
  const [shownTexts, setShownTexts] = useState<{ current: string; previous: string | null }>({ current: displayedMarkdown, previous: null });
  if (shownTexts.current !== displayedMarkdown) setShownTexts({ current: displayedMarkdown, previous: shownTexts.current });
  // The document as the page last applied it: what an edit replaces (`applyEditedDocument`).
  const markdownRef = useRef(markdown);
  markdownRef.current = markdown;
  // A config file's version diff shows its chunks as code, in the language
  // (and under the same size limit) its document block already resolved.
  const planDiffCodeDocument = useMemo(
    () => (renderAs === 'code' ? { language: blocks[0]?.language } : undefined),
    [renderAs, blocks],
  );
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showExitWarning, setShowExitWarning] = useState(false);
  /** The drafts turning the Live mode on would send first, while the person decides; null when nothing is asked. */
  const [liveModeAsk, setLiveModeAsk] = useState<number | null>(null);
  const [showSourceFileEditWarning, setShowSourceFileEditWarning] = useState(false);
  const [sourceFileEditWarningAction, setSourceFileEditWarningAction] = useState<SourceFileEditWarningAction>('send-feedback');
  const sourceFileEditWarningContinuationRef = useRef<(() => void | Promise<void>) | null>(null);
  // The decision-control note flow (#1436 mechanism): the note is committed
  // into `annotations` as a GLOBAL_COMMENT and submitted one render later,
  // because the payload builders close over `allAnnotations`. The route is
  // captured at menu-choice time — re-deriving it after the commit would see
  // the note itself and misroute a gate "Approve with a note" to feedback.
  // L3: cleared only on submission SUCCESS — a failed POST keeps the captured
  // route/framing armed so a retry cannot silently reframe the decision.
  // `dispatched` marks the one automatic submit after the commit lands;
  // after a failure, retries go through the primary.
  const [pendingDecisionSubmit, setPendingDecisionSubmit] = useState<{
    noteId: string;
    route: 'feedback' | 'approve';
    approvalFraming: boolean;
    dispatched: boolean;
  } | null>(null);
  // Compact/touch decision surfaces: composer items open DecisionNoteDialog,
  // confirm items open one ConfirmDialog (the desktop popover lives inside
  // DecisionControl; compact has no popover to morph). L2: only the item ID
  // is state — the dialog contents resolve from the LIVE spec at render, so
  // a spec update while a dialog is up can never show or confirm stale copy.
  const [compactDecisionComposer, setCompactDecisionComposer] = useState<DecisionMenuItem['id'] | null>(null);
  const [compactDecisionConfirm, setCompactDecisionConfirm] = useState<DecisionMenuItem['id'] | null>(null);
  // The keydown effects mount above the decision callbacks; call through a
  // render-assigned ref (same pattern as headerHandlersRef) so keyboard and
  // header share literally one submitPrimaryDecision.
  const submitPrimaryDecisionRef = useRef<() => void>(() => {});
  const [decisionNoteRequest, setDecisionNoteRequest] = useState(0);
  // The `document-view` scope is registered above `handleEditToggle`; the
  // handler is read through a render-assigned ref (same pattern as above) so
  // the chord and the card's `Edit` control share one enter path.
  const handleEditToggleRef = useRef<() => void>(() => {});
  const [isPanelOpen, setIsPanelOpen] = useState(() => window.innerWidth >= 768);
  const [rightSidebarTab, setRightSidebarTab] = useState<'annotations' | 'ai'>('annotations');
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorMode>(getEditorMode);
  const [inputMethod, setInputMethod] = useState<InputMethod>(getInputMethod);
  const [compactInputMethod, setCompactInputMethod] = useState<InputMethod>(getInputMethod);
  const taterMode = useConfigValue('taterMode');
  const gridEnabled = useConfigValue('gridEnabled');
  // Settings → Display → Text size and Document font: the document's blocks only.
  useDocumentTextSize();
  useDocumentFont();
  useDocumentSourceLineNumbers();
  const vimModeEnabled = useConfigValue('vimModeEnabled');
  const vimHudEnabled = useConfigValue('vimHudEnabled');
  const vimHudKeyPanelEnabled = useConfigValue('vimHudKeyPanelEnabled');
  const handleVimHudKeyPanelChange = useCallback((enabled: boolean) => {
    configStore.set('vimHudKeyPanelEnabled', enabled);
    requestVimDocumentFocus();
  }, []);
  // Settings → Display's Auto-open Sidebar, Sticky Actions and Plan Width, read
  // from the config registry so a config.json value applies once init() runs.
  // Settings also reports file-browser changes through onUIPreferencesChange;
  // the nonce gives uiPrefs a new identity then, so the memos keyed on it
  // (vault path, Files tab) recompute as they did before.
  const tocEnabledSetting = useConfigValue('tocEnabled');
  const stickyActionsEnabledSetting = useConfigValue('stickyActionsEnabled');
  const planWidthSetting = useConfigValue('planWidth');
  const [uiPrefsNonce, setUiPrefsNonce] = useState(0);
  const uiPrefs = useMemo<UIPreferences>(
    () => ({
      tocEnabled: tocEnabledSetting,
      stickyActionsEnabled: stickyActionsEnabledSetting,
      planWidth: planWidthSetting,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- uiPrefsNonce only forces a new identity
    [tocEnabledSetting, stickyActionsEnabledSetting, planWidthSetting, uiPrefsNonce],
  );
  const handleUIPreferencesChange = useCallback(() => setUiPrefsNonce((n) => n + 1), []);

  // Plan-area width (inside the OverlayScrollArea, after sidebar/panel
  // shrinkage) drives the action button label compactness. ResizeObserver
  // fires every frame during a resize drag, so we store only the BUCKET
  // ('full' | 'short' | 'icon') in state — App.tsx then re-renders at
  // most twice across an entire drag (once per threshold crossing) instead
  // of on every pixel, which would chug the whole tree.
  //
  //   full  → "Global comment" / "Copy plan"  — fits when planArea >= 800
  //   short → "Comment" / "Copy"              — fits when planArea >= 680
  //   icon  → labels hidden                    — fallback below that
  const planAreaRef = useRef<HTMLDivElement>(null);
  const [actionsLabelMode, setActionsLabelMode] = useState<ActionsLabelMode>('full');
  const [isApiMode, setIsApiMode] = useState(false);
  // Warm the skill-reference catalog once per API session so export enrichment
  // covers comments whose composer never opened (draft restore, panel edits).
  useEffect(() => {
    if (isApiMode) primeSkillCatalog();
  }, [isApiMode]);
  // Hover cards for issue, PR and MR links (ui RefHoverCard): the server reads them with this
  // computer's gh / glab (GET /api/ref, ref-cards.ts). Only when a Plannotator server serves
  // the page, never on a share link. A card shows only when the forge answered (`onlyWithData`).
  // Linear issue links get one too, read with the Linear API key (ui linearLinkCards); without a key they stay plain.
  // (The transport is installed further down, once `isSharedSession` exists.)
  const refCardRootRef = useRef<HTMLDivElement>(null);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [gitUser, setGitUser] = useState<string | undefined>();
  const [isWSL, setIsWSL] = useState(false);
  // The server's update advert (the machine's once-a-day check): the Options
  // dot, the menu's command and the toast. The browser never asks GitHub.
  const [updateAdvert, setUpdateAdvert] = useState<UpdateAdvert | null>(null);
  // Checking for updates has failed for hours: the Options menu says so, with the command.
  const [updateCheckFailing, setUpdateCheckFailing] = useState<UpdateCheckFailingAdvert | null>(null);
  const updateInfo = useUpdateCheck(updateAdvert, updateCheckFailing);
  // Opened from a share link (hash): nobody here to tell about updates.
  const [openedWithHash] = useState(() => typeof window !== 'undefined' && !!window.location.hash);
  // True when the compiled CLI will install new releases itself (#1634); the
  // "new version available" toast is then redundant and stays hidden.
  const [autoUpdateActive, setAutoUpdateActive] = useState(false);
  // The update-notice switch for Settings: present when the server reports it.
  const updateCheckSetting = useUpdateCheckSetting();
  const cookieHostSetting = useCookieHostSetting();
  // One-time notice after a background auto-update (#1634); the compiled
  // CLI's server attaches it to the initial payload.
  const [autoUpdateNotice, setAutoUpdateNotice] = useState<AutoUpdateNotice | undefined>();
  const [autoUpdateSetting, setAutoUpdateSetting] = useState<{ env?: boolean } | undefined>();
  useEffect(() => {
    if (!autoUpdateNotice || !claimAutoUpdateNotice(autoUpdateNotice)) return;
    const { title, description } = describeAutoUpdateNotice(autoUpdateNotice);
    const t = setTimeout(() => {
      toast(title, {
        description,
        duration: autoUpdateNotice.kind === 'failed' ? 10000 : 6000,
        action: { label: 'Release notes', onClick: () => window.open(autoUpdateNotice.releaseUrl, '_blank', 'noopener,noreferrer') },
        // The failed notice names the update log's path: keep that line selectable
        // so it can be copied (every other toast is select-none, see <Toaster>).
        classNames: { toast: '!w-auto', description: autoUpdateNotice.kind === 'failed' ? '!text-foreground/70 select-text' : '!text-foreground/70' },
      });
    }, 1500);
    return () => clearTimeout(t);
  }, [autoUpdateNotice]);
  // Markdown edit mode (prototype): CM6 live-preview editor over the raw plan
  // text. originalMarkdownRef is the as-submitted baseline for the edit diff —
  // set once at plan load, never by linked-doc navigation or edit commits.
  const [isEditingMarkdown, setIsEditingMarkdown] = useState(false);
  const isEditingMarkdownRef = useRef(isEditingMarkdown);
  useEffect(() => {
    isEditingMarkdownRef.current = isEditingMarkdown;
  }, [isEditingMarkdown]);
  const [editStats, setEditStats] = useState<{ added: number; removed: number } | null>(null);
  // Bumped on every edit commit so the Viewer remounts: web-highlighter mutates
  // the Viewer DOM, and reconciling changed blocks against the old subtree throws.
  const [editGeneration, setEditGeneration] = useState(0);
  // True while the open editor buffer differs from what it mounted with.
  const [editorDirty, setEditorDirty] = useState(false);
  // True while the open editor buffer differs from the as-submitted baseline.
  const [editorDiffersFromBaseline, setEditorDiffersFromBaseline] = useState(false);
  const [agentFeedbackRevision, setAgentFeedbackRevision] = useState(0);
  // Two-step guard for the "Cancel" (discard edits + exit) action.
  const [confirmCancelEdits, setConfirmCancelEdits] = useState(false);
  const originalMarkdownRef = useRef<string | null>(null);
  // Last COMMITTED editor text (null = no edits). The Direct Edits diff reads
  // this — never the shared `markdown` state, which linked-doc navigation,
  // message switching, and checkbox toggles repurpose.
  const editedMarkdownRef = useRef<string | null>(null);
  // What the current edit session mounted with, for live dirty tracking.
  const editSessionBaseRef = useRef<string>('');
  const markdownEditorHandleRef = useRef<MarkdownEditorHandle | null>(null);
  const suspendedRootEditableKeyRef = useRef<string | null>(null);
  const [globalAttachments, setGlobalAttachments] = useState<ImageAttachment[]>([]);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [gate, setGate] = useState(false);
  const [approvalNotesSupported, setApprovalNotesSupported] = useState(false);
  const [clientLease, setClientLease] = useState<AnnotateClientLeaseConfig | null>(null);
  const [annotateSource, setAnnotateSource] = useState<'file' | 'message' | 'folder' | null>(null);
  // A review of several files (annotate-bundle): a folder-like session over
  // this explicit, ordered list (annotateSource stays 'folder').
  const [bundleFiles, setBundleFiles] = useState<AnnotateBundleFile[] | null>(null);
  const bundlePaths = useMemo(() => bundleFiles?.map((file) => file.path) ?? null, [bundleFiles]);
  const [recentMessages, setRecentMessages] = useState<PickerMessage[]>([]);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const messageStateCacheRef = useRef<Map<string, MessageAnnotationState>>(new Map());
  const [cachedMessageAnnotationCounts, setCachedMessageAnnotationCounts] = useState<Map<string, number>>(new Map());
  const [goalSetupBundle, setGoalSetupBundle] = useState<GoalSetupBundle | null>(null);
  const goalSetupSurfaceRef = useRef<GoalSetupSurfaceHandle>(null);
  const [goalSetupAction, setGoalSetupAction] = useState<GoalSetupActionState>({
    canSubmit: false,
    isSubmitting: false,
    submitted: false,
    submitLabel: 'Submit',
  });
  const [sourceInfo, setSourceInfo] = useState<string | undefined>();
  // Server-resolved annotate copy-wrapper templates (config-aware) so
  // clipboard Copy matches Send Feedback instead of the plan-deny wrap (#1107).
  const [feedbackTemplates, setFeedbackTemplates] = useState<AnnotateFeedbackTemplates | null>(null);
  const [sourceConverted, setSourceConverted] = useState(false);
  // HTML plans render edge-to-edge (full-viewport) instead of in the centered,
  // card-chromed markdown column. Branch the document-area containers on this.
  const isHtmlSurface = renderAs === 'html';
  const [rawHtml, setRawHtml] = useState('');
  const [htmlDiffHtml, setHtmlDiffHtml] = useState<string | null>(null);
  const [shareHtml, setShareHtml] = useState('');
  // Live app annotation (mode "annotate-app"): the HtmlViewer navigates the
  // loopback proxy origin instead of rendering srcdoc HTML. Pinpoint-only,
  // vim/edit/diff/share hidden, annotations stamped with the page they were
  // made on.
  const [liveApp, setLiveApp] = useState<{ appUrl: string; origin: string; token: string; targetUrl?: string } | null>(null);
  // A folder session's folder (not a review of several files): names the tab
  // before a file is chosen.
  const [sessionFolderPath, setSessionFolderPath] = useState<string | null>(null);
  const [livePageUrl, setLivePageUrl] = useState('');
  // Interact/Annotate mode for HTML and live-app surfaces. Armed = the bridge
  // captures clicks for pinpoint annotation; disarmed (Interact) = clicks are
  // fully native while committed markers stay visible/clickable and text
  // drag-selection commenting stays live. Session-only, never persisted.
  // Annotate sessions apply their startup preference when /api/plan loads.
  const [htmlAnnotateArmed, setHtmlAnnotateArmed] = useState(true);
  const handleHtmlAnnotateToggle = useCallback(() => setHtmlAnnotateArmed((v) => !v), []);
  const handleHtmlToolsToggle = useCallback(() => setHtmlToolsHidden((v) => !v), []);
  const handleHtmlAnnotateExit = useCallback(() => setHtmlAnnotateArmed(false), []);
  // Session-level force-markdown preference (`--markdown`). When set, folder/linked HTML
  // files are converted instead of rendered raw — threaded into /api/doc as &convert=1.
  const [convertHtml, setConvertHtml] = useState(false);
  // Gate for the chrome-persistence writer: only start saving once the persisted
  // state has been applied, so a pre-restore render can't clobber the cookie.
  const htmlChromeRestoredRef = useRef(false);
  // The restore's own commit still renders pre-restore values; the writer
  // consumes this flag to skip that exact run (see the save effect).
  const skipNextHtmlChromeSaveRef = useRef(false);
  // Header "Hide tools": removes ALL floating chrome over the page (sidebar
  // tongue tabs + comment/attachments cluster) from the DOM. The header
  // button itself is the way back, so hidden state can never strand.
  // Initialized TRUE to match DEFAULT_HTML_CHROME_STATE: an HTML surface opens
  // with the tools hidden, and seeding false here would flash the floating
  // chrome for the frames before the restore effect runs. A fresh cookie still
  // wins in both directions (the restore effect applies it).
  const [htmlToolsHidden, setHtmlToolsHidden] = useState(true);
  const [imageBaseDir, setImageBaseDir] = useState<string | undefined>(undefined);
  // Plan review: the directory of the plan file on disk, when its contents match the plan.
  const [planDir, setPlanDir] = useState<string | undefined>(undefined);
  // Plan review: the history file holding the exact plan on screen (absolute),
  // so Ask AI can name the plan by path instead of pasting it.
  const [planPath, setPlanPath] = useState<string | undefined>(undefined);
  // Plan review: the plan's own file (the agent's, e.g. ~/.claude/plans/x.md),
  // when its text is the plan on screen. "Ask this session" is named this
  // one, never the history copy, which is outside its project.
  const [planOwnFilePath, setPlanOwnFilePath] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  // 'done': an annotate Done with nothing to send (no feedback went out).
  const [submitted, setSubmitted] = useState<'approved' | 'denied' | 'done' | 'exited' | null>(null);
  // The review loop: a final message the person moved away from to read the page again; a review its server keeps
  // reopenable after the person ended it (the message's button and a press outside it reopen it); Done that told
  // the agent how the review ended.
  const [finalOverlayDismissed, setFinalOverlayDismissed] = useState(false);
  const [reopenable, setReopenable] = useState(false);
  const reopeningRef = useRef(false);
  const [doneTold, setDoneTold] = useState(false);
  // A decided review has nothing left to retry: take any send failure down.
  useEffect(() => {
    if (submitted) dismissSendFailureToast();
  }, [submitted]);
  // The agent that opened this review closed it (POST /api/host/close); the
  // reviewer's unsent comments stay in the draft for a reopen.
  const [agentClosed, setAgentClosed] = useState<ExternalSessionClosed | null>(null);
  // Set below once the draft hooks exist; read by the session-closed handler.
  const flushPendingDraftsRef = useRef<() => void>(() => {});
  const [pendingPasteImage, setPendingPasteImage] = useState<{ file: File; blobUrl: string; initialName: string } | null>(null);
  const [showPermissionModeSetup, setShowPermissionModeSetup] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('bypassPermissions');
  const [sharingEnabled, setSharingEnabled] = useState(true);
  const [shareBaseUrl, setShareBaseUrl] = useState<string | undefined>(undefined);
  const [pasteApiUrl, setPasteApiUrl] = useState<string | undefined>(undefined);
  const [repoInfo, setRepoInfo] = useState<{ display: string; branch?: string; host?: string } | null>(null);
  // `plannotator annotate --title` (#2289): the tab and the header name this instead.
  const [sessionTitle, setSessionTitle] = useState<string | null>(null);
  const [projectRoot, setProjectRoot] = useState<string | null>(null);
  const [agentTerminalCapability, setAgentTerminalCapability] = useState<AgentTerminalCapability | null>(null);
  const [isAgentTerminalOpen, setIsAgentTerminalOpen] = useState(false);
  // Durable placement preference (server config > cookie > 'left'). Read through
  // ConfigStore rather than component state so the Settings dialog's copy of the
  // Position control and the terminal's own popover stay in step.
  const agentTerminalSide = useConfigValue('agentTerminalSide');
  const [isAgentTerminalRunning, setIsAgentTerminalRunning] = useState(false);
  const [isAgentTerminalReady, setIsAgentTerminalReady] = useState(false);
  const [agentTerminalSessionId, setAgentTerminalSessionId] = useState<number | null>(null);
  const [agentTerminalDelivery, setAgentTerminalDeliveryState] = useState<AgentTerminalDeliveryRecord | null>(null);
  const agentTerminalDeliveryRef = useRef<AgentTerminalDeliveryRecord | null>(null);
  const agentTerminalSessionSeqRef = useRef(0);
  const agentTerminalRef = useRef<AnnotateAgentTerminalPanelHandle>(null);
  const [wideModeType, setWideModeType] = useState<WideModeType | null>(null);
  const wideModeSnapshotRef = useRef<WideModeLayoutSnapshot | null>(null);
  // config.json `annotateView`: the view an annotate session opens in. Decided
  // once, when the session's document first loads; a choice the person makes
  // before that (or any time after) wins, and nothing is written back.
  const [configuredAnnotateView, setConfiguredAnnotateView] = useState<AnnotateOpenView | null>(null);
  const [pendingAnnotateOpenView, setPendingAnnotateOpenView] = useState<AnnotateOpenView | null>(null);
  const annotateOpenViewSettledRef = useRef(false);
  const initialSidebarPreferenceAppliedRef = useRef(false);
  const lastAppliedTocEnabledRef = useRef(uiPrefs.tocEnabled);
  const goalSetupMode = goalSetupBundle !== null;

  const [initialExportTab, setInitialExportTab] = useState<'share' | 'annotations' | 'notes'>();
  const [isPlanDiffActive, setIsPlanDiffActive] = useState(false);
  const [planDiffMode, setPlanDiffMode] = useState<PlanDiffMode>('classic');
  const [previousPlan, setPreviousPlan] = useState<string | null>(null);
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  // Plan review on a host that pushes revised plans into the open tab (Pi):
  // `planRevision` from /api/plan, null when the server never revises.
  const [initialPlanRevision, setInitialPlanRevision] = useState<number | null>(null);
  // The last revision loaded in place; keys the diff base so it re-seeds.
  const [appliedPlanRevision, setAppliedPlanRevision] = useState<number | null>(null);
  // The version an agent's edit to the open file became (#2037): a new diff
  // identity, so the diff base re-seeds from that version's own previous one.
  const [liveSavedVersion, setLiveSavedVersion] = useState<number | null>(null);
  // The editable-document key of the session's own file (single-file
  // annotate), so a reload of THAT file, not of a linked one, saves a version.
  const rootSourceKeyRef = useRef<string | null>(null);
  // /api/plan's `liveVersions`: the server keeps this file's history and
  // takes live versions (absent with PLANNOTATOR_ANNOTATE_HISTORY=0, for a
  // file that is not Markdown/text, and from servers older than #2037).
  const [liveVersionsSupported, setLiveVersionsSupported] = useState(false);
  const [aiSessionEnabled, setAISessionEnabled] = useState(false);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiProviders, setAiProviders] = useState<Array<{ id: string; name: string; capabilities?: Record<string, boolean>; models?: Array<{ id: string; label: string; default?: boolean }> }>>([]);
  const [aiDefaultProvider, setAiDefaultProvider] = useState<string | null>(null);
  const { aiConfig, applyConfigChange } = useAIProviderConfig({
    providers: aiProviders,
    defaultProvider: aiDefaultProvider,
    available: aiAvailable,
    origin,
  });
  // Explicit provider activation: runs deferred (Codex) model discovery on a
  // user gesture and merges the refreshed metadata, so the model picker and
  // reasoning-effort control populate past the static fallback. Never called
  // on load — that would reintroduce the eager `codex app-server` spawn.
  const activateAIProvider = useAIProviderActivation({
    // Only providers the server lists for Ask AI: a saved id that the
    // resolver has not replaced yet (e.g. codex-sdk on a session-bridge
    // server) must not start that provider's discovery.
    providers: aiProviders,
    onCapabilities: (providers, defaultProvider) => {
      setAiProviders(providers);
      setAiDefaultProvider(defaultProvider);
    },
  });
  // The first-run chooser, or the one-time notice for someone moved from Grid
  // to Clean when Clean became the default. Shared with the code review app.
  const {
    prompt: lookAndFeelPrompt,
    open: showLookAndFeelAnnouncement,
    dismiss: dismissLookAndFeelAnnouncement,
  } = usePlanLookDialog(gridEnabled);
  // One-time terminal-tools announcement (Plannotator TUI + Herdr Annotate),
  // shared with the code review editor through one cookie. Latched at mount:
  // the dismiss writes the cookie, and re-reading it per render would unmount
  // the dialog under its own click handler.
  const [terminalToolsIntroPending, setTerminalToolsIntroPending] = useState(
    needsTerminalToolsAnnouncement,
  );
  // One-time Plannotator Inbox announcement, after the terminal-tools one
  // (never on the same load). Latched at mount for the same reason.
  const [inboxIntroPending, setInboxIntroPending] = useState(needsInboxAnnouncement);
  // One-time "Ask this session" announcement, after the terminal-tools one
  // (never on the same load). Latched at mount for the same reason.
  const [askSessionIntroPending, setAskSessionIntroPending] = useState(
    askSessionAnnouncementPendingThisLoad,
  );
  // The `plannotator` agent tool switch (Settings row + one-time offer on Pi
  // and OpenCode 2), from the server's serverConfig.
  const agentTool = useAgentToolSetting();
  // One-time offer to turn the agent tool on, after the terminal-tools
  // announcement (never on the same load). Latched at mount for the same reason.
  const [agentToolIntroPending, setAgentToolIntroPending] = useState(
    agentToolAnnouncementPendingThisLoad,
  );
  const isMobile = useIsMobile();
  const isBelowAgentTerminalBreakpoint = useIsMobile(AGENT_TERMINAL_LG_BREAKPOINT);
  const isCompactTouchLayout = useCompactTouchLayout();
  const usesDocumentScroll = isCompactTouchLayout;
  const effectiveEditorMode: EditorMode = isCompactTouchLayout ? 'selection' : editorMode;
  const effectiveInputMethod = isCompactTouchLayout ? compactInputMethod : inputMethod;
  const [compactPlanSurface, setCompactPlanSurface] = useState<CompactPlanSurface>(COMPACT_PLAN_ARTIFACT);
  const compactPlanSurfaceTriggerRef = useRef<HTMLElement | null>(null);
  const [compactNavigatorTab, setCompactNavigatorTab] = useState<SidebarTab>('toc');
  const navigationScrollPositions = useRef(new Map<string, number>());
  const [compactPendingFilePath, setCompactPendingFilePath] = useState<string | null>(null);
  const compactPendingFileRef = useRef<string | null>(null);
  const isCompactNavigatorOpen = isCompactTouchLayout && compactPlanSurface.type === 'navigator';
  const isCompactFilesSurfaceOpen =
    isCompactNavigatorOpen && compactPlanSurface.type === 'navigator' && compactPlanSurface.tab === 'files';
  const isCompactContentsSurfaceOpen =
    isCompactNavigatorOpen && compactPlanSurface.type === 'navigator' && compactPlanSurface.tab === 'toc';
  const isCompactAnnotationsOpen = isCompactTouchLayout && compactPlanSurface.type === 'annotations';
  const isCompactAIOpen = isCompactTouchLayout && compactPlanSurface.type === 'ai';
  const isCompactReviewOpen = isCompactTouchLayout && compactPlanSurface.type === 'review';
  const navigatorSelector = '#pn-compact-plan-navigator';
  const navigatorDrag = usePanelDrag({
    selector: navigatorSelector,
    onClose: () => closeCompactNavigator(),
  });
  const navigatorPresence = usePanelPresence(isCompactNavigatorOpen, isCompactTouchLayout);
  const annotationsPresence = usePanelPresence(isCompactAnnotationsOpen, isCompactTouchLayout);
  const aiPresence = usePanelPresence(isCompactAIOpen, isCompactTouchLayout);
  usePanelScrollLock(isCompactTouchLayout && (
    navigatorPresence.present || annotationsPresence.present || aiPresence.present || isCompactReviewOpen
  ));
  const effectivePanelOpen = shouldPresentDesktopPlanPanel(isCompactTouchLayout, isPanelOpen);

  // Resolved high, not at render time, because `isRightPanelVisible` is what
  // decides whether the right-hand annotations/AI surface is actually on screen
  // — and consumers of that fact (notably the Ask AI model-discovery effect)
  // read it well before the JSX. Computing it late let those consumers fall
  // back to `effectivePanelOpen`, which stays true under a right-docked
  // terminal and so reported an invisible surface as open.
  const showAgentTerminalControls =
    annotateMode &&
    annotateSource !== 'message' &&
    agentTerminalCapability !== null &&
    !goalSetupMode;
  const {
    shouldRender: shouldRenderAgentTerminal,
    isVisible: isAgentTerminalVisible,
    isLeftVisible: isLeftAgentTerminalVisible,
    showOnLeft: showAgentTerminalOnLeft,
    showOnRight: showAgentTerminalOnRight,
    isRightPanelVisible,
    dockClassName: agentTerminalDockClassName,
    placement: agentTerminalPlacement,
  } = getAgentTerminalLayout({
    showControls: showAgentTerminalControls,
    isOpen: isAgentTerminalOpen,
    isRunning: isAgentTerminalRunning,
    isWideMode: wideModeType !== null,
    isBelowBreakpoint: isBelowAgentTerminalBreakpoint,
    side: agentTerminalSide,
    isRightPanelOpen: effectivePanelOpen,
  });

  // Compact interactions never write into the remembered desktop rail/panel
  // state. Crossing back to a fine-pointer workspace simply removes the
  // transient foreground surface and reveals the incumbent desktop layout.
  useEffect(() => {
    if (isCompactTouchLayout) return;
    setCompactPlanSurface(COMPACT_PLAN_ARTIFACT);
    compactPlanSurfaceTriggerRef.current = null;
    compactPendingFileRef.current = null;
    setCompactPendingFilePath(null);
    // Keep the session-only compact method ready to inherit the latest
    // explicit desktop choice without letting compact changes write it back.
    setCompactInputMethod(inputMethod);
  }, [inputMethod, isCompactTouchLayout]);
  const viewerRef = useRef<ViewerHandle>(null);
  const historyContext = [
    annotateSource ?? 'plan',
    selectedMessageId ?? 'message',
    linkedDocParsePath ?? sourceFilePath ?? 'root',
    livePageUrl || 'page',
  ].join(':');
  const applyDocumentHistory = useCallback((action: DocumentHistoryAction, direction: HistoryDirection) => {
    if (action.kind === 'checkbox') {
      const snapshot = direction === 'undo'
        ? action.mutation.beforeOverrides
        : action.mutation.afterOverrides;
      const checkboxAnnotations = direction === 'undo'
        ? action.mutation.beforeAnnotations
        : action.mutation.afterAnnotations;
      restoreCheckboxOverridesRef.current(snapshot);
      setAnnotations((current) => {
        const withoutBlockAnnotations = current.filter((annotation) =>
          annotation.blockId !== action.mutation.blockId
          || !annotation.id.startsWith('ann-checkbox-')
        );
        const next = checkboxAnnotations.reduce(
          (items, entry) => applyCollectionMutation(
            items,
            { kind: 'add', item: entry.annotation, index: entry.index },
            'redo',
            itemId,
          ),
          withoutBlockAnnotations,
        );
        annotationsRef.current = next;
        return next;
      });
      const selection = direction === 'undo' ? action.beforeSelection : action.afterSelection;
      setSelectedAnnotationId(selection.annotationId);
      setSelectedCodeAnnotationId(selection.codeAnnotationId);
      selectionRef.current = selection;
      return;
    }

    const selection = direction === 'undo' ? action.beforeSelection : action.afterSelection;
    if (action.kind === 'code-annotation') {
      setCodeAnnotations((current) => {
        const next = applyCollectionMutation(current, action.mutation, direction, itemId);
        codeAnnotationsRef.current = next;
        return next;
      });
    } else {
      setAnnotations((current) => {
        const next = applyCollectionMutation(current, action.mutation, direction, itemId);
        annotationsRef.current = next;
        return next;
      });
      const annotation = action.mutation.kind === 'edit'
        ? (direction === 'undo' ? action.mutation.before : action.mutation.after)
        : action.mutation.item;
      const shouldPaint = annotationOwnsHighlight(annotation)
        && ((action.mutation.kind === 'add' && direction === 'redo')
          || (action.mutation.kind === 'delete' && direction === 'undo')
          || action.mutation.kind === 'edit');
      if (annotationOwnsHighlight(annotation)) {
        syncHistoryHighlight(viewerRef.current, annotation, shouldPaint);
      }
    }
    setSelectedAnnotationId(selection.annotationId);
    setSelectedCodeAnnotationId(selection.codeAnnotationId);
    selectionRef.current = selection;
  }, []);
  const annotationHistory = useUndoHistory<DocumentHistoryAction>({
    context: historyContext,
    apply: applyDocumentHistory,
  });
  useEffect(() => {
    if (submitted) annotationHistory.clear();
  }, [annotationHistory, submitted]);
  // Desktop uses the main document element as its native scroll viewport.
  // Compact coarse-pointer browsers use the page scroller so Mobile Safari
  // receives the document scroll gesture it requires to collapse its chrome.
  const {
    viewport: scrollViewport,
    onViewportReady: handleViewportReady,
  } = useOverlayViewport();
  const mainViewportRef = useRef<HTMLElement | null>(null);
  const handleDocumentViewportReady = useCallback((next: HTMLElement | null) => {
    mainViewportRef.current = next;
    handleViewportReady(next && usesDocumentScroll
      ? getDocumentScrollViewport()
      : next);
  }, [handleViewportReady, usesDocumentScroll]);

  useEffect(() => {
    if (!mainViewportRef.current) return;
    handleViewportReady(usesDocumentScroll
      ? getDocumentScrollViewport()
      : mainViewportRef.current);
  }, [handleViewportReady, usesDocumentScroll]);

  // #1647: Down/PageDown/Space do nothing on load because <main> scrolls, not
  // the window, and nothing has focus yet. Route those keys to the document
  // only while the browser has no scroll target of its own. HTML/live-app
  // surfaces are excluded (the framed page owns its keys), and vim owns
  // keyboard focus when enabled.
  useScrollKeyRouting({
    viewport: scrollViewport,
    enabled: !isHtmlSurface && !liveApp && !vimModeEnabled,
  });

  usePrintMode();

  // Sidebar (shared TOC + Version Browser)
  const sidebar = useSidebar(false);

  // Resizable panels
  const panelResize = useResizablePanel({
    storageKey: 'plannotator-panel-width',
    // Drag the right panel skinny → snap it shut (matches the contents sidebar).
    onSnapClose: () => setIsPanelOpen(false),
    // Single click on the handle (no drag) collapses it.
    onClick: () => setIsPanelOpen(false),
    // Render-free drag: write the live width to a :root var the panel reads,
    // so dragging never re-renders this (heavy) App.
    apply: (w) => document.documentElement.style.setProperty('--rpanel-w', `${w}px`),
  });
  const tocResize = useResizablePanel({
    storageKey: 'plannotator-toc-width',
    defaultWidth: 240, minWidth: 160, maxWidth: 400, side: 'left',
    // Drag the contents panel skinny → snap it shut (prototype behavior).
    onSnapClose: sidebar.close,
    // Single click on the handle (no drag) collapses it.
    onClick: sidebar.close,
    // Render-free drag: write the live width to a :root var the panel reads.
    apply: (w) => document.documentElement.style.setProperty('--toc-w', `${w}px`),
  });
  const agentTerminalResize = useResizablePanel({
    storageKey: 'plannotator-agent-terminal-width',
    defaultWidth: 360,
    minWidth: 280,
    maxWidth: 640,
    // The handle follows the edge the panel actually docks against, which for a
    // 'hidden' preference opened for the session is the left fallback.
    side: agentTerminalPlacement,
    onSnapClose: () => hideAgentTerminal(),
    // Single click on the handle (no drag) collapses it.
    onClick: () => hideAgentTerminal(),
    apply: (w) => document.documentElement.style.setProperty('--agent-terminal-w', `${w}px`),
  });
  const isResizing = panelResize.isDragging || tocResize.isDragging || agentTerminalResize.isDragging;

  // Whether the document has any TOC-eligible headings (tocHeadings: levels 1
  // to 3, what the list shows). Drives the empty-doc auto-close behavior below — must
  // be declared before the effects that reference it (TDZ in dep arrays).
  const hasTocEntries = useMemo(() => tocHeadings(blocks).length > 0, [blocks]);

  const exitWideMode = useCallback((options?: {
    restore?: boolean;
    sidebarTab?: SidebarTab;
    panelOpen?: boolean;
  }) => {
    if (wideModeType === null) {
      if (options?.sidebarTab) sidebar.open(options.sidebarTab);
      if (options?.panelOpen === true) setIsPanelOpen(true);
      else if (options?.panelOpen === false) setIsPanelOpen(false);
      return;
    }

    const snapshot = wideModeSnapshotRef.current;
    const layout = resolveWideModeExitLayout(snapshot, options);

    setWideModeType(null);
    wideModeSnapshotRef.current = null;

    if (layout.sidebarOpen && layout.sidebarTab) {
      sidebar.open(layout.sidebarTab);
    } else {
      sidebar.close();
    }

    if (layout.panelOpen !== undefined) {
      setIsPanelOpen(layout.panelOpen);
    }
  }, [wideModeType, sidebar.close, sidebar.open]);

  const openSidebarTab = useCallback((tab: SidebarTab) => {
    if (isCompactTouchLayout) {
      setCompactNavigatorTab(tab);
      setCompactPlanSurface(openCompactPlanNavigator(tab));
      return;
    }
    if (wideModeType !== null) {
      exitWideMode({ restore: false, sidebarTab: tab, panelOpen: false });
      return;
    }
    sidebar.open(tab);
  }, [exitWideMode, isCompactTouchLayout, wideModeType, sidebar.open]);

  const toggleSidebarTab = useCallback((tab: SidebarTab) => {
    if (isCompactTouchLayout) {
      setCompactNavigatorTab(tab);
      setCompactPlanSurface((surface) => toggleCompactPlanNavigator(surface, tab));
      return;
    }
    if (wideModeType !== null) {
      exitWideMode({ restore: false, sidebarTab: tab, panelOpen: false });
      return;
    }
    sidebar.toggleTab(tab);
  }, [exitWideMode, isCompactTouchLayout, wideModeType, sidebar.toggleTab]);

  const closeCompactNavigator = useCallback((restoreFocus = true) => {
    setCompactPlanSurface(COMPACT_PLAN_ARTIFACT);
    if (!restoreFocus) return;
    window.setTimeout(() => {
      document
        .getElementById('pn-compact-plan-navigator-trigger')
        ?.focus({ preventScroll: true });
    }, 0);
  }, []);

  const openCompactPlanSurface = useCallback((type: CompactPlanTransientSurface) => {
    const activeElement = document.activeElement;
    compactPlanSurfaceTriggerRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    setCompactPlanSurface({ type });
  }, []);

  const switchCompactPlanSurface = useCallback((type: CompactPlanTransientSurface) => {
    setCompactPlanSurface({ type });
  }, []);

  const closeCompactPlanSurface = useCallback((restoreFocus = true) => {
    const trigger = compactPlanSurfaceTriggerRef.current;
    compactPlanSurfaceTriggerRef.current = null;
    setCompactPlanSurface(COMPACT_PLAN_ARTIFACT);
    if (!restoreFocus) return;
    window.setTimeout(() => {
      const fallback = document.getElementById('pn-compact-plan-options-trigger');
      const focusTarget = trigger?.isConnected ? trigger : fallback;
      focusTarget?.focus({ preventScroll: true });
    }, 0);
  }, []);

  const hideAgentTerminal = useCallback(() => {
    setIsAgentTerminalOpen(false);
  }, []);

  /**
   * RIGHT-SLOT INVARIANT (see also getAgentTerminalLayout in
   * ./agentTerminalLayout, and the panel render site below).
   *
   * A right-docked Agent TUI and the annotations/AI panel compete for the same
   * slot, and the coordination between them is deliberately ASYMMETRIC:
   *
   *  - Panel wins over terminal, destructively. Asking for annotations or Ask
   *    AI is a request for that specific surface, so the terminal gives up the
   *    slot: `isAgentTerminalOpen` goes false. Nothing is lost — a running
   *    agent stays mounted off-layout, so reopening returns to the same
   *    session rather than a fresh PTY.
   *  - Terminal wins over panel, non-destructively. Opening the terminal only
   *    suppresses the panel visually (`isRightPanelVisible`); `isPanelOpen`
   *    and the selected tab are left alone, so dismissing the terminal
   *    restores exactly the surface the user had.
   *
   * Making this symmetric (closing the panel outright when the terminal opens)
   * was considered and rejected: the terminal is frequently a short detour
   * from an annotation pass, and clearing the panel would make every detour
   * cost the user their place. The asymmetry is the UX, not an oversight.
   */
  const replaceRightAgentTerminalWithPanel = useCallback((tab: 'annotations' | 'ai') => {
    hideAgentTerminal();
    setRightSidebarTab(tab);
    setIsPanelOpen(true);
  }, [hideAgentTerminal]);

  const handleAnnotationPanelToggle = useCallback(() => {
    if (isCompactTouchLayout) {
      openCompactPlanSurface('annotations');
      return;
    }
    if (wideModeType !== null) {
      exitWideMode({ restore: false, panelOpen: true });
      setRightSidebarTab('annotations');
      return;
    }
    // Right-slot invariant: only a VISIBLE right-docked terminal is holding the
    // slot. A collapsed-but-running one is off-layout and must not be evicted.
    if (agentTerminalPlacement === 'right' && isAgentTerminalVisible) {
      replaceRightAgentTerminalWithPanel('annotations');
      return;
    }
    setRightSidebarTab('annotations');
    setIsPanelOpen(prev => rightSidebarTab === 'annotations' ? !prev : true);
  }, [agentTerminalPlacement, exitWideMode, isAgentTerminalVisible, isCompactTouchLayout, openCompactPlanSurface, replaceRightAgentTerminalWithPanel, rightSidebarTab, wideModeType]);

  const dismissTerminalToolsAnnouncement = useCallback(() => {
    markTerminalToolsAnnouncementSeen();
    setTerminalToolsIntroPending(false);
  }, []);

  const dismissInboxAnnouncement = useCallback(() => {
    markInboxAnnouncementSeen();
    setInboxIntroPending(false);
  }, []);

  const dismissAskSessionAnnouncement = useCallback(() => {
    markAskSessionAnnouncementSeen();
    setAskSessionIntroPending(false);
  }, []);

  const dismissAgentToolAnnouncement = useCallback(() => {
    markAgentToolAnnouncementSeen();
    setAgentToolIntroPending(false);
  }, []);

  // "Turn it on": the offer stays open to show the outcome, so only the
  // cookie is written here; Done closes it.
  const saveAgentTool = agentTool.save;
  const turnOnAgentTool = useCallback(async () => {
    await saveAgentTool(true);
    markAgentToolAnnouncementSeen();
  }, [saveAgentTool]);

  const handleAIChatToggle = useCallback(() => {
    if (isCompactTouchLayout) {
      openCompactPlanSurface('ai');
      return;
    }
    if (wideModeType !== null) {
      exitWideMode({ restore: false, panelOpen: true });
      setRightSidebarTab('ai');
      return;
    }
    // Right-slot invariant: see replaceRightAgentTerminalWithPanel above.
    if (agentTerminalPlacement === 'right' && isAgentTerminalVisible) {
      replaceRightAgentTerminalWithPanel('ai');
      return;
    }
    setRightSidebarTab('ai');
    setIsPanelOpen(prev => rightSidebarTab === 'ai' ? !prev : true);
  }, [agentTerminalPlacement, exitWideMode, isAgentTerminalVisible, isCompactTouchLayout, openCompactPlanSurface, replaceRightAgentTerminalWithPanel, rightSidebarTab, wideModeType]);

  /**
   * Record the durable placement. Writing through ConfigStore is the whole
   * update: `agentTerminalSide` is a useConfigValue subscriber, so the terminal
   * popover and the Settings dialog observe the same value.
   */
  const handleAgentTerminalSideChange = useCallback((side: AnnotateAgentTerminalSide) => {
    saveAnnotateAgentTerminalSide(side);
  }, []);

  const setAgentTerminalDelivery = useCallback((delivery: AgentTerminalDeliveryRecord | null) => {
    agentTerminalDeliveryRef.current = delivery;
    setAgentTerminalDeliveryState(delivery);
  }, []);

  const closeAgentTerminal = useCallback(() => {
    if (agentTerminalRef.current) {
      agentTerminalRef.current.stop();
      return;
    }
    setIsAgentTerminalRunning(false);
    setIsAgentTerminalReady(false);
    setAgentTerminalSessionId(null);
    setAgentTerminalDelivery(null);
    hideAgentTerminal();
  }, [hideAgentTerminal, setAgentTerminalDelivery]);

  const handleAgentTerminalReadyChange = useCallback((ready: boolean) => {
    setIsAgentTerminalReady(ready);
    setAgentTerminalDelivery(null);
    if (!ready) {
      setAgentTerminalSessionId(null);
      return;
    }
    agentTerminalSessionSeqRef.current += 1;
    setAgentTerminalSessionId(agentTerminalSessionSeqRef.current);
  }, [setAgentTerminalDelivery]);

  /**
   * Explicit intent to see the terminal now: the rail toggle, Shift Shift, or
   * a message routed to the agent. Deliberately does NOT rewrite a 'hidden'
   * preference — asking for the panel once is not the same as asking for it
   * every session, so the open is session-scoped and the preference survives.
   */
  const openAgentTerminal = useCallback(() => {
    if (wideModeType !== null) {
      exitWideMode({ restore: false, panelOpen: false });
    }
    setIsAgentTerminalOpen(true);
  }, [exitWideMode, wideModeType]);

  const toggleAgentTerminal = useCallback(() => {
    if (isAgentTerminalOpen) {
      hideAgentTerminal();
      return;
    }
    openAgentTerminal();
  }, [hideAgentTerminal, isAgentTerminalOpen, openAgentTerminal]);

  useEffect(() => {
    if (annotateMode && annotateSource !== 'message' && agentTerminalCapability) return;
    closeAgentTerminal();
  }, [agentTerminalCapability, annotateMode, annotateSource, closeAgentTerminal]);

  // Choosing "Hidden" closes the terminal, from either surface that offers the
  // Position control (the terminal's own popover, which then disappears, and
  // the Settings dialog, which is how you get it back). Keyed on the preference
  // alone, so a later explicit open in the same session is not undone: the
  // effect does not re-run until the preference changes again.
  useEffect(() => {
    if (agentTerminalSide !== 'hidden') return;
    closeAgentTerminal();
  }, [agentTerminalSide, closeAgentTerminal]);

  // Sync sidebar open state when the "Auto-open Sidebar" preference changes in
  // Settings. Deliberately does NOT react to the document or render mode —
  // switching files (e.g. in annotate-folder) leaves the sidebar exactly as the
  // user left it.
  useEffect(() => {
    if (wideModeType !== null) return;
    if (lastAppliedTocEnabledRef.current === uiPrefs.tocEnabled) return;
    lastAppliedTocEnabledRef.current = uiPrefs.tocEnabled;
    if (uiPrefs.tocEnabled && hasTocEntries) sidebar.open('toc');
    else if (!uiPrefs.tocEnabled) sidebar.close();
  }, [wideModeType, sidebar.close, sidebar.open, uiPrefs.tocEnabled, hasTocEntries]);

  // Auto-close the sidebar when blocks parse with no TOC entries. Fires
  // only on blocks/hasTocEntries change (not on sidebar state) so a user
  // who manually re-opens the empty sidebar is left alone — until the
  // document changes again (e.g. picking a new file in annotate-folder).
  useEffect(() => {
    if (blocks.length === 0) return;
    if (hasTocEntries) return;
    if (sidebar.activeTab === 'toc' && sidebar.isOpen) {
      sidebar.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, hasTocEntries]);

  // Clear diff view on Escape key. defaultPrevented respects the
  // one-Escape-one-rung contract: an Escape consumed by a popover
  // (useDismissablePopover) or another owned surface must not also exit
  // the diff view.
  useEffect(() => {
    if (!isPlanDiffActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !isImeCompositionKey(e)) {
        setIsPlanDiffActive(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isPlanDiffActive]);

  const linkedDocSidebar = useMemo(() => ({
    ...sidebar,
    // useLinkedDoc opens the relevant desktop rail after activating a file.
    // Compact navigation is a foreground task instead: selecting a destination
    // closes it, and the later async document activation must not resurrect it.
    open: (tab?: SidebarTab) => {
      if (isCompactTouchLayout) return;
      openSidebarTab(tab ?? 'toc');
    },
    toggleTab: toggleSidebarTab,
  }), [
    isCompactTouchLayout,
    openSidebarTab,
    sidebar.activeTab,
    sidebar.close,
    sidebar.isOpen,
    toggleSidebarTab,
  ]);

  const snapshotActiveEditableDocument = useCallback(() => {
    if (!activeEditableDocument) return;
    if (isEditingMarkdown) {
      const live = markdownEditorHandleRef.current?.getMarkdown();
      if (live != null) editableDocuments.updateActiveText(live, { forceNotify: true });
      return;
    }
    editableDocuments.updateActiveText(displayedMarkdown, { forceNotify: true });
  }, [activeEditableDocument, displayedMarkdown, editableDocuments, isEditingMarkdown]);

  const getLinkedDocumentMarkdown = useCallback((filepath: string, fallback?: string) => {
    return editableDocuments.getCurrentText(`file:${filepath}`) ?? fallback;
  }, [editableDocuments]);

  const restoreLinkedDocumentEditableKey = useCallback(() => {
    const restoreKey = suspendedRootEditableKeyRef.current;
    suspendedRootEditableKeyRef.current = null;
    editableDocuments.setActiveKey(restoreKey);
  }, [editableDocuments]);

  const handleLinkedDocumentLoaded = useCallback((doc: { markdown?: string; filepath?: string; renderAs?: 'markdown' | 'html'; sourceSave?: SourceSaveCapability }) => {
    if (annotateSource !== 'folder') {
      if (activeEditableDocument?.sourceSave?.enabled) {
        suspendedRootEditableKeyRef.current = activeEditableDocument.key;
        editableDocuments.setActiveKey(null);
      }
      return undefined;
    }

    if (doc.renderAs === 'html' || !doc.filepath || doc.markdown == null) {
      editableDocuments.setActiveKey(null);
      return undefined;
    }

    const sourceSave = doc.sourceSave ?? null;
    const key = editableDocumentKey(sourceSave, `file:${doc.filepath}`);
    editableDocuments.openDocument({ key, text: doc.markdown, sourceSave });
    const currentText = editableDocuments.getCurrentText(key) ?? doc.markdown;
    const record = editableDocuments.getDocument(key);

    if (isEditingMarkdown) {
      editSessionBaseRef.current = currentText;
      setEditorDirty(false);
      setEditorDiffersFromBaseline(record ? currentText !== record.diskBaseline : false);
    }

    return currentText;
  }, [activeEditableDocument, annotateSource, editableDocuments, isEditingMarkdown]);

  const handleLinkedDocumentActivated = useCallback(() => {
    if (!compactPendingFileRef.current) return;
    compactPendingFileRef.current = null;
    setCompactPendingFilePath(null);
    setCompactPlanSurface((surface) =>
      surface.type === 'navigator' ? COMPACT_PLAN_ARTIFACT : surface,
    );
  }, []);

  const handleBeforeDocumentNavigation = useCallback(() => {
    annotationHistory.clear();
    snapshotActiveEditableDocument();
  }, [annotationHistory, snapshotActiveEditableDocument]);

  // Linked document navigation
  const linkedDocHook = useLinkedDoc({
    markdown, annotations, selectedAnnotationId, globalAttachments,
    setMarkdown, setAnnotations, setSelectedAnnotationId, setGlobalAttachments,
    renderAs, rawHtml, shareHtml, setRenderAs, setRawHtml, setShareHtml,
    viewerRef, sidebar: linkedDocSidebar, sourceFilePath, sourceConverted,
    onBeforeNavigate: handleBeforeDocumentNavigation,
    onDocumentLoaded: handleLinkedDocumentLoaded,
    onDocumentActivated: handleLinkedDocumentActivated,
    getDocumentMarkdown: getLinkedDocumentMarkdown,
    onAfterBack: restoreLinkedDocumentEditableKey,
    scrollViewport,
  });

  // Active document's version-diff baseline: the root document's own
  // previousPlan/versionInfo (set once from /api/plan) when no linked/folder
  // doc is open, or the active document's own baseline when one is —
  // captured from its /api/doc response and cached across navigation by
  // useLinkedDoc. /api/doc only ever populates these for eligible folder
  // files, so any other linked doc naturally resolves to null/null here,
  // same as the (now-removed) blanket "linkedDocHook.isActive ? null : ..."
  // suppression used to force.
  const activeDiffPreviousPlan = linkedDocHook.isActive ? linkedDocHook.diffPreviousPlan : previousPlan;
  const activeDiffVersionInfo = linkedDocHook.isActive ? linkedDocHook.diffVersionInfo : versionInfo;
  const activeDocFilepath = linkedDocHook.isActive ? linkedDocHook.filepath : null;
  const activeHtmlPath = linkedDocHook.filepath ?? sourceFilePath ?? null;

  // Per-document version fetchers: only needed while a document with its own
  // diff baseline is active (folder annotate) — usePlanDiff's bare-endpoint
  // defaults already cover the root document.
  const activeDocDiffFetchers = useMemo<PlanDiffFetchers | undefined>(() => {
    if (!activeDocFilepath) return undefined;
    const filepath = activeDocFilepath;
    return {
      fetchVersion: async (version: number) => {
        const res = await fetch(`/api/plan/version?v=${version}&path=${encodeURIComponent(filepath)}`);
        if (!res.ok) throw new Error(`Failed to load version ${version}.`);
        return (await res.json()) as { plan: string; version: number };
      },
      fetchVersions: async () => {
        const res = await fetch(`/api/plan/versions?path=${encodeURIComponent(filepath)}`);
        if (!res.ok) throw new Error('Failed to load versions.');
        return (await res.json()) as { project: string; slug: string; versions: VersionEntry[] };
      },
    };
  }, [activeDocFilepath]);

  // Plan diff computation. On the HTML surface the diff is rendered as the real
  // page with inline highlights (htmlDiffHtml) instead of the markdown block diff,
  // so suppress the markdown diff path there (markdown is empty for HTML).
  // `activeDocFilepath` as the docKey resets the diff-base state whenever the
  // active document changes, so a newly opened document starts from ITS OWN
  // baseline instead of inheriting whatever the previous document had.
  const planDiff = usePlanDiff(
    markdown,
    isHtmlSurface ? null : activeDiffPreviousPlan,
    isHtmlSurface ? null : activeDiffVersionInfo,
    activeDocDiffFetchers,
    // A revision loaded in place is a new root identity: the diff base
    // re-seeds from the revision's own previous version.
    activeDocFilepath ?? (
      liveSavedVersion !== null
        ? `live-version:${liveSavedVersion}`
        : appliedPlanRevision !== null ? `plan-revision:${appliedPlanRevision}` : null
    ),
  );
  // Exit diff view when the active document switches to one with no diff
  // baseline (e.g. a history-less folder file) — otherwise the stale active
  // flag hides the annotation toolstrip until Escape. Gated off HTML surfaces,
  // whose diff view is driven by htmlDiffHtml (usePlanDiff is fed nulls there,
  // so hasPreviousVersion is always false). See usePlanDiffViewAutoExit.
  const exitPlanDiffView = useCallback(() => setIsPlanDiffActive(false), []);
  usePlanDiffViewAutoExit(
    isPlanDiffActive && !isHtmlSurface,
    planDiff.hasPreviousVersion,
    exitPlanDiffView,
  );
  usePlanDiffNavigationAutoExit(
    sidebar.activeTab === 'toc' || isCompactContentsSurfaceOpen,
    exitPlanDiffView,
  );
  const warnFinishEditingFirst = useCallback((target: 'versions' | 'diff') => {
    toast('Finish editing first', {
      description: target === 'versions'
        ? 'Use "Done editing" before changing the comparison version.'
        : 'Use "Done editing" before opening the version diff.',
    });
  }, []);
  const handleSelectBaseVersion = useCallback((version: number) => {
    if (isEditingMarkdown) {
      warnFinishEditingFirst('versions');
      return Promise.resolve();
    }
    return planDiff.selectBaseVersion(version);
  }, [isEditingMarkdown, planDiff.selectBaseVersion, warnFinishEditingFirst]);
  const handleActivatePlanDiff = useCallback(() => {
    if (isEditingMarkdown) {
      warnFinishEditingFirst('diff');
      return;
    }
    setIsPlanDiffActive(true);
  }, [isEditingMarkdown, warnFinishEditingFirst]);

  // Keep the early parse-path mirror in sync with the active linked doc so
  // the blocks/frontmatter memos (declared before this hook) parse with the
  // right frontmatter rule for the file on screen.
  useEffect(() => {
    setLinkedDocParsePath(linkedDocHook.filepath ?? null);
  }, [linkedDocHook.filepath]);

  // Active document's directory — feeds both click-time popout fetches and
  // the validator hook so they resolve against the same base. Drifting
  // these would silently re-introduce the demote-correct-link bug.
  const activeDocBaseDir = useMemo(
    () => linkedDocHook.filepath
      ? dirnameBrowserPath(linkedDocHook.filepath)
      : imageBaseDir?.includes('/') ? imageBaseDir : undefined,
    [linkedDocHook.filepath, imageBaseDir],
  );

  // Code file popout (read-only syntax-highlighted overlay)
  const codeFilePopout = useCodeFilePopout({
    buildUrl: useCallback((codePath: string) => {
      return activeDocBaseDir
        ? `/api/doc?path=${encodeURIComponent(codePath)}&base=${encodeURIComponent(activeDocBaseDir)}`
        : `/api/doc?path=${encodeURIComponent(codePath)}`;
    }, [activeDocBaseDir]),
  });

  // Archive browser
  const archive = useArchive({
    markdown, viewerRef, linkedDocHook,
    setMarkdown, setAnnotations, setSelectedAnnotationId, setSubmitted,
  });
  const documentReadOnly = archive.archiveMode;
  useEffect(() => {
    annotationHistory.clear();
  }, [annotationHistory, archive.archiveMode]);
  // The review loop (experimental "persistent-comments", a host that carries
  // sends): rounds in this tab. What a send carried is no longer feedback to
  // send (`reviewSent`); unavailable, it is empty and everything is today's.
  const reviewLoop = useReviewLoop({ enabled: isApiMode && !goalSetupMode && !documentReadOnly });
  const reviewSent = reviewLoop.available ? reviewLoop.index.sent : NO_REVIEW_SENT;
  // A Refresh lands the bytes and, for the root document, the version diff
  // the server recomputed against them (previousPlan/versionInfo still name
  // the saved baseline). The view returns to normal mode with the "Show
  // changes" toggle available whenever a diff came back; a refresh of a
  // linked doc keeps the root's version fields untouched, as before.
  const applyRefreshedHtml = useCallback((refreshed: HtmlRefreshedDocument) => {
    annotationHistory.clear();
    setRawHtml(refreshed.rawHtml);
    setShareHtml('');
    setIsPlanDiffActive(false);
    if (linkedDocHook.isActive) {
      setHtmlDiffHtml(null);
      return;
    }
    setHtmlDiffHtml(refreshed.diffHtml ?? null);
    setPreviousPlan(refreshed.previousPlan ?? null);
    setVersionInfo(refreshed.versionInfo ?? null);
  }, [annotationHistory, linkedDocHook.isActive]);
  // Annotations a Refresh could no longer anchor: the panel shows an
  // "Unanchored" chip on them. Set from the refresh's restore report only,
  // so the chip is exactly the toast's list; a document change clears it.
  const [htmlUnanchoredIds, setHtmlUnanchoredIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleHtmlRefreshUnanchored = useCallback((ids: string[]) => {
    setHtmlUnanchoredIds(new Set(ids));
  }, []);
  useEffect(() => {
    setHtmlUnanchoredIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [activeHtmlPath]);
  // The markdown half of the same chip. A restore that fails closed leaves the
  // comment in the panel with nothing highlighted in the document and, until
  // now, nothing on screen saying so — only a console warning. The Viewer
  // reports each restore pass, so an annotation the pass re-anchored clears its
  // own chip and one it could not adds it.
  const [markdownUnanchoredIds, setMarkdownUnanchoredIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleRestoreReport = useCallback(({ attempted, unanchored, moved }: AnnotationRestoreReport) => {
    // A restore across a document change (a draft reopened after the file was
    // edited, a plan revision) re-anchors comments by their text, but their
    // stored blockId still names the old position, which the export turns into
    // a line label. Write back where each text is now ('' when it is gone), so
    // the label is true or absent, never wrong. An unchanged document reports
    // no `moved` entries and this is a no-op.
    if (moved && moved.length > 0) {
      setAnnotations((current) => {
        const next = applyRestoredAnchors(current, moved);
        if (next !== current) annotationsRef.current = next;
        return next;
      });
    }
    setMarkdownUnanchoredIds((prev) => {
      if (prev.size === 0 && unanchored.length === 0) return prev;
      const next = new Set(prev);
      for (const id of attempted) next.delete(id);
      for (const id of unanchored) next.add(id);
      if (next.size === prev.size && [...next].every((id) => prev.has(id))) return prev;
      return next;
    });
  }, []);
  useEffect(() => {
    setMarkdownUnanchoredIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [activeDocFilepath, selectedMessageId]);
  const htmlRefresh = useHtmlRefresh({
    enabled: isApiMode && annotateMode && isHtmlSurface && !liveApp && !documentReadOnly,
    activePath: activeHtmlPath,
    onSnapshot: applyRefreshedHtml,
    onUnanchored: handleHtmlRefreshUnanchored,
  });
  const htmlShareContext = useMemo(
    () => ({ activePath: activeHtmlPath, reloadGeneration: htmlRefresh.reloadGeneration }),
    [activeHtmlPath, htmlRefresh.reloadGeneration],
  );
  const latestHtmlShareContextRef = useRef(htmlShareContext);
  latestHtmlShareContextRef.current = htmlShareContext;

  const canUseWideMode = useMemo(() => canUseAnnotateWideMode({
    archiveMode: archive.archiveMode,
    isPlanDiffActive,
  }), [archive.archiveMode, isPlanDiffActive]);

  const enterViewMode = useCallback((type: WideModeType) => {
    if (!canUseWideMode) return;
    if (wideModeType === null) {
      wideModeSnapshotRef.current = {
        sidebarIsOpen: sidebar.isOpen,
        sidebarTab: sidebar.activeTab,
        panelOpen: isPanelOpen,
      };
    }
    if (isAgentTerminalOpen) hideAgentTerminal();
    setWideModeType(type);
    sidebar.close();
    setIsPanelOpen(false);
  }, [canUseWideMode, hideAgentTerminal, isAgentTerminalOpen, isPanelOpen, wideModeType, sidebar.activeTab, sidebar.close, sidebar.isOpen]);

  const toggleViewMode = useCallback((type: WideModeType) => {
    annotateOpenViewSettledRef.current = true;
    if (wideModeType === type) {
      exitWideMode();
    } else {
      enterViewMode(type);
    }
  }, [enterViewMode, exitWideMode, wideModeType]);

  useEffect(() => {
    if (!canUseWideMode && wideModeType !== null) {
      exitWideMode();
    }
  }, [canUseWideMode, exitWideMode, wideModeType]);

  // Markdown file browser (also handles vault dirs via isVault flag)
  const fileBrowser = useFileBrowser();
  const vaultPath = useMemo(() => {
    if (!isVaultBrowserEnabled()) return '';
    return getEffectiveVaultPath(getObsidianSettings());
  }, [uiPrefs]);
  const showFilesTab = useMemo(
    () => !!projectRoot || isFileBrowserEnabled() || isVaultBrowserEnabled(),
    [projectRoot, uiPrefs]
  );

  // Shared gate for the chrome-level keyboard commands (sidebars, focus mode):
  // never while a dialog, an overlay, a submission, or a text field owns the
  // keystroke. Annotate-only commands layer their own conditions on top.
  const chromeShortcutBlocked = useCallback((event: KeyboardEvent) => {
    if (archive.archiveMode || goalSetupMode) return true;
    if (event.defaultPrevented) return true;
    if (document.querySelector('[data-plannotator-confirm-dialog="true"]')) return true;
    if (showExport || showImport ||
        showSourceFileEditWarning ||
        showExitWarning || showPermissionModeSetup || pendingPasteImage) return true;
    return submitted || isSubmitting || isExiting;
  }, [
    archive.archiveMode,
    goalSetupMode,
    showExport,
    showImport,
    showSourceFileEditWarning,
    showExitWarning,
    showPermissionModeSetup,
    pendingPasteImage,
    submitted,
    isSubmitting,
    isExiting,
  ]);

  const canHandleDocumentChromeShortcut = useCallback((event: KeyboardEvent) => {
    if (chromeShortcutBlocked(event)) return false;
    // The editor owns its own keystrokes: chrome commands stand down while a
    // markdown edit session is open (the exit chord has its own path below).
    if (isEditingMarkdown) return false;

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    return tag !== 'INPUT' && tag !== 'TEXTAREA' && !target?.isContentEditable;
  }, [
    chromeShortcutBlocked,
    isEditingMarkdown,
  ]);

  const canHandleAnnotateSidebarShortcut = useCallback(
    (event: KeyboardEvent) => annotateMode && canHandleDocumentChromeShortcut(event),
    [annotateMode, canHandleDocumentChromeShortcut],
  );

  const canHandleAnnotationHistoryShortcut = useCallback((event: KeyboardEvent) => {
    if (event.defaultPrevented || documentReadOnly || submitted || isSubmitting || isExiting) return false;
    if (isEditingMarkdown || pendingPasteImage || isNativeHistoryOwner(event)) return false;
    return !hasActiveHistoryOverlay(document);
  }, [documentReadOnly, isEditingMarkdown, isExiting, isSubmitting, pendingPasteImage, submitted]);

  useHistoryShortcuts({
    handlers: {
      undo: {
        when: (event) => canHandleAnnotationHistoryShortcut(event) && annotationHistory.canUndo,
        handle: () => { annotationHistory.undo(); },
      },
      redo: {
        when: (event) => canHandleAnnotationHistoryShortcut(event) && annotationHistory.canRedo,
        handle: () => { annotationHistory.redo(); },
      },
    },
  });

  // Focus mode from the keyboard. Mirrors the document card's `Focus` control —
  // including its availability — so the shortcut can never park the layout in a
  // state with no visible way back. HTML surfaces cannot ENTER focus mode (they
  // own their own persisted chrome and never render that control), but exit stays
  // available everywhere: a linked-doc navigation can flip the surface to HTML
  // while focus mode is active, and without the exit path that layout is stuck.
  const handleToggleFocusMode = useCallback(() => {
    annotateOpenViewSettledRef.current = true;
    const action = resolveFocusShortcutAction({
      canUseWideMode: canUseWideMode && !isHtmlSurface,
      wideModeType,
    });
    if (action === 'enter-focus') enterViewMode('focus');
    else if (action === 'exit') exitWideMode();
  }, [canUseWideMode, enterViewMode, exitWideMode, isHtmlSurface, wideModeType]);

  useDocumentViewShortcuts({
    handlers: {
      toggleFocusMode: {
        when: (event) =>
          canHandleDocumentChromeShortcut(event)
          && ((canUseWideMode && !isHtmlSurface) || wideModeType !== null),
        handle: handleToggleFocusMode,
      },
      // Enter only. `canEditMarkdown` is the same gate the card's `Edit`
      // control uses, so the chord is a no-op on every read-only surface
      // (archive, HTML/live, plan diff, gate, linked docs). The exit half
      // lives below: while the editor has focus the chrome guard stands down
      // on purpose, so it needs its own listener.
      toggleEditMode: {
        when: (event) => canEditMarkdown && canHandleDocumentChromeShortcut(event),
        handle: () => handleEditToggleRef.current(),
      },
    },
  });

  useAnnotateSidebarShortcuts({
    handlers: {
      toggleContents: {
        when: canHandleAnnotateSidebarShortcut,
        handle: () => toggleSidebarTab('toc'),
      },
      toggleFiles: {
        when: (event) => canHandleAnnotateSidebarShortcut(event) && showFilesTab && !archive.archiveMode,
        handle: () => toggleSidebarTab('files'),
      },
    },
  });

  useDoubleTapShortcuts({
    scope: annotateSidebarShortcuts,
    handlers: {
      toggleAgentTui: {
        when: (event) =>
          canHandleAnnotateSidebarShortcut(event) &&
          annotateSource !== 'message' &&
          agentTerminalCapability !== null,
        handle: () => toggleAgentTerminal(),
      },
    },
  });

  const fileBrowserDirs = useMemo(() => {
    // A bundle's root only labels its files: the Files tab lists the bundle
    // itself (bundleDirState below), never a walk of that directory.
    const projectDirs = projectRoot && !bundleFiles ? [projectRoot] : [];
    const userDirs = isFileBrowserEnabled()
      ? getFileBrowserSettings().directories
      : [];
    return [...new Set([...projectDirs, ...userDirs])];
  }, [projectRoot, bundleFiles, uiPrefs]);

  // The bundle as a fixed file-browser section: its files in the given order
  // (never sorted), labelled relative to the deepest directory holding them
  // all. It is not fetched or watched; the Files tab and the WebMCP document
  // list see it beside any directories the user configured.
  const bundleDirState = useMemo<DirState | null>(() => {
    if (!bundleFiles) return null;
    const root = annotateBundleRoot(bundleFiles.map((file) => file.path));
    // The file browser joins `${dir.path}/${node.path}`; the filesystem root
    // is therefore the empty string, so "/" + "a/b.md" stays absolute.
    const dirPath = root.replace(/[\\/]+$/, '');
    return {
      path: dirPath,
      name: `${bundleFiles.length} files in this review`,
      tree: bundleFiles.map((file) => {
        const relative = annotateBundleRelativePath(file.path, dirPath);
        return { name: relative, path: relative, type: 'file' as const };
      }),
      isLoading: false,
      error: null,
      hasLoadedTree: true,
    };
  }, [bundleFiles]);
  const navigatorFileBrowser = useMemo(
    () => (bundleDirState ? { ...fileBrowser, dirs: [bundleDirState, ...fileBrowser.dirs] } : fileBrowser),
    [bundleDirState, fileBrowser],
  );

  // Clear active file when file browser is disabled
  useEffect(() => {
    if (!showFilesTab) fileBrowser.setActiveFile(null);
  }, [showFilesTab]);

  // When vault is disabled, prune any stale vault dirs immediately
  useEffect(() => {
    if (!vaultPath) fileBrowser.clearVaultDirs();
  }, [vaultPath]);

  useEffect(() => {
    if ((sidebar.activeTab === 'files' || isCompactFilesSurfaceOpen) && showFilesTab) {
      // Load regular dirs
      if (fileBrowserDirs.length > 0) {
        const regularLoaded = fileBrowser.dirs.filter(d => !d.isVault).map(d => d.path);
        const needsRegular = fileBrowserDirs.some(d => !regularLoaded.includes(d))
          || regularLoaded.some(d => !fileBrowserDirs.includes(d));
        if (needsRegular) fileBrowser.fetchAll(fileBrowserDirs);
      }
      // Load vault dir; addVaultDir atomically replaces any existing vault entry so
      // switching vault paths never accumulates stale sections
      if (vaultPath && !fileBrowser.dirs.find(d => d.isVault && d.path === vaultPath && !d.error)) {
        fileBrowser.addVaultDir(vaultPath);
      }
    }
  }, [fileBrowserDirs, isCompactFilesSurfaceOpen, showFilesTab, sidebar.activeTab, vaultPath]);

  const buildCurrentMessageState = React.useCallback((): MessageAnnotationState | null => {
    if (annotateSource !== 'message' || !selectedMessageId) return null;
    const msg = recentMessages.find((m) => m.messageId === selectedMessageId);
    if (!msg) return null;
    const snapshot = linkedDocHook.snapshotSession();
    return normalizeMessageState({
      messageId: msg.messageId,
      text: msg.text,
      timestamp: msg.timestamp,
      linkedDocSession: snapshot,
      codeAnnotations: [...codeAnnotations],
      selectedCodeAnnotationId,
    }, msg);
  }, [
    annotateSource,
    selectedMessageId,
    recentMessages,
    linkedDocHook.snapshotSession,
    codeAnnotations,
    selectedCodeAnnotationId,
  ]);

  const getMessageStatesWithCurrent = React.useCallback((): Map<string, MessageAnnotationState> => {
    const states = new Map(messageStateCacheRef.current);
    const current = buildCurrentMessageState();
    if (current) states.set(current.messageId, current);
    return states;
  }, [buildCurrentMessageState]);

  const saveCurrentMessageState = React.useCallback((): Map<string, MessageAnnotationState> => {
    const states = getMessageStatesWithCurrent();
    messageStateCacheRef.current = states;
    setCachedMessageAnnotationCounts(buildMessageAnnotationCounts(states));
    return states;
  }, [getMessageStatesWithCurrent]);

  const buildMessageAnnotationEntries = React.useCallback((): MessageAnnotationEntry[] => {
    if (annotateSource !== 'message' || recentMessages.length === 0) return [];
    // Must be a PURE read: this runs on the render path via
    // currentFeedbackPayload (useMemo) -> getCurrentFeedbackPayload.
    // saveCurrentMessageState() writes React state
    // (setCachedMessageAnnotationCounts), which during render is an infinite
    // re-render loop in multi-message mode (#949). getMessageStatesWithCurrent
    // returns the same merged data without the setState side effect; the cache
    // persistence happens in event handlers (handleSelectMessage) instead.
    const states = getMessageStatesWithCurrent();
    return recentMessages.map((msg) => {
      const state = states.get(msg.messageId) ?? createEmptyMessageState(msg);
      const linkedDocs: Map<string, LinkedDocAnnotationEntry> = new Map();
      for (const [filepath, doc] of state.linkedDocSession.docs) {
        linkedDocs.set(filepath, {
          ...doc,
          blocks: doc.markdown ? blocksForDocument(filepath, doc.markdown) : undefined,
        });
      }
      return {
        messageId: msg.messageId,
        text: msg.text,
        timestamp: msg.timestamp,
        annotations: state.linkedDocSession.root.annotations,
        globalAttachments: state.linkedDocSession.root.globalAttachments,
        blocks: parseMarkdownToBlocks(state.linkedDocSession.root.markdown),
        linkedDocs,
        codeAnnotations: state.codeAnnotations,
      };
    });
  }, [annotateSource, recentMessages, getMessageStatesWithCurrent]);

  const activeMessageAnnotationCounts = React.useMemo(() => {
    const counts = new Map(cachedMessageAnnotationCounts);
    const current = buildCurrentMessageState();
    if (current) {
      const count = countMessageAnnotations(current);
      if (count > 0) counts.set(current.messageId, count);
      else counts.delete(current.messageId);
    }
    // The review loop's sent comments stay on their message, and are no longer feedback to send.
    if (reviewSent.size > 0) {
      for (const [messageId, state] of getMessageStatesWithCurrent()) {
        let sent = state.linkedDocSession.root.annotations.filter((annotation) => reviewSent.has(annotation.id)).length;
        for (const doc of state.linkedDocSession.docs.values()) sent += doc.annotations.filter((annotation) => reviewSent.has(annotation.id)).length;
        const left = Number(counts.get(messageId) ?? 0) - sent;
        if (left > 0) counts.set(messageId, left);
        else counts.delete(messageId);
      }
    }
    return counts;
  }, [cachedMessageAnnotationCounts, buildCurrentMessageState, reviewSent, getMessageStatesWithCurrent]);

  const messageFeedbackAnnotationCount = React.useMemo(
    () => Array.from(activeMessageAnnotationCounts.values()).reduce((sum, count) => sum + count, 0),
    [activeMessageAnnotationCounts]
  );

  const annotatedMessageIds = React.useMemo(
    () => Array.from(activeMessageAnnotationCounts.keys()),
    [activeMessageAnnotationCounts]
  );

  // File browser file selection: open via linked doc system
  // For vault dirs (isVault), use the Obsidian doc endpoint; otherwise use generic /api/doc
  const handleSelectMessage = React.useCallback((messageId: string) => {
    const msg = recentMessages.find((m) => m.messageId === messageId);
    if (!msg || messageId === selectedMessageId) return;

    annotationHistory.clear();

    const states = saveCurrentMessageState();
    const targetState = normalizeMessageState(
      states.get(messageId) ?? createEmptyMessageState(msg),
      msg,
    );

    setSelectedMessageId(messageId);
    linkedDocHook.restoreSession(targetState.linkedDocSession);
    setCodeAnnotations([...targetState.codeAnnotations]);
    setSelectedCodeAnnotationId(targetState.selectedCodeAnnotationId);
  }, [
    recentMessages,
    selectedMessageId,
    saveCurrentMessageState,
    linkedDocHook.restoreSession,
    annotationHistory,
  ]);

  const handleFileBrowserSelect = React.useCallback(async (
    absolutePath: string,
    dirPath: string,
    selectOptions?: { revealSidebar?: boolean; restoreScroll?: boolean },
  ): Promise<void> => {
    const normalizedAbsolutePath = normalizeBrowserPath(absolutePath);
    const dirState = fileBrowser.dirs.find(d => d.path === dirPath);
    const normalizedDirPath = normalizeBrowserPath(dirPath);
    const dirPrefix = normalizedDirPath === "/" || /^[A-Za-z]:\/$/.test(normalizedDirPath)
      ? normalizedDirPath
      : `${normalizedDirPath}/`;
    const relativePath = normalizedAbsolutePath === normalizedDirPath
      ? ""
      : normalizedAbsolutePath.startsWith(dirPrefix)
        ? normalizedAbsolutePath.slice(dirPrefix.length)
        : undefined;
    const editableStatus = getFileEditStatus(
      absolutePath,
      editableDocuments.fileEditStatuses,
      relativePath,
      dirState?.workspaceStatus,
    );
    const editableKey = editableStatus?.key ?? `file:${absolutePath}`;
    const editableRecord = editableDocuments.getDocument(editableKey);
    if (editableRecord?.missingOnDisk && editableRecord.sourceSave?.enabled) {
      linkedDocHook.openLoaded({
        filepath: editableRecord.path ?? absolutePath,
        markdown: editableRecord.currentText,
        renderAs: 'markdown',
        sourceSave: editableRecord.sourceSave,
      }, 'files', { notifyDocumentLoaded: false, restoreScroll: selectOptions?.restoreScroll });
      editableDocuments.setActiveKey(editableKey);
      if (isEditingMarkdown) {
        editSessionBaseRef.current = editableRecord.currentText;
        setEditorDirty(false);
        setEditorDiffersFromBaseline(editableRecord.currentText !== editableRecord.diskBaseline);
        setEditStats(
          editableRecord.currentText !== editableRecord.diskBaseline
            ? computeEditStats(editableRecord.diskBaseline, editableRecord.currentText)
            : null,
        );
      }
      fileBrowser.setActiveFile(absolutePath);
      return;
    }

    const buildUrl = dirState?.isVault
      ? (path: string) => `/api/reference/obsidian/doc?vaultPath=${encodeURIComponent(dirPath)}&path=${encodeURIComponent(path)}`
      // `doc=1`: file-browser selections always want annotatable document
      // rendering — without it, extensions that overlap the code-file set
      // (.yaml, .json, .toml, …) would come back as code-file popout payloads.
      : (path: string) => `/api/doc?path=${encodeURIComponent(path)}&base=${encodeURIComponent(dirPath)}&doc=1${convertHtml ? '&convert=1' : ''}`;
    fileBrowser.setActiveFile(absolutePath);
    await linkedDocHook.open(absolutePath, buildUrl, 'files', {
      revealSidebar: selectOptions?.revealSidebar,
      restoreScroll: selectOptions?.restoreScroll,
    });
  }, [editableDocuments, linkedDocHook, fileBrowser, convertHtml, isEditingMarkdown]);

  // --- Review of several files (annotate-bundle) ---------------------------
  // Opening a bundle file goes through the file-browser selection path, so
  // the active file, the doc URL and the linked document stay in step exactly
  // as in a folder session. The open document's place in the bundle drives
  // the header switcher, the Ask AI surface line and the export order.
  const bundleIndex = bundleFiles
    ? annotateBundleIndexOf(bundleFiles, linkedDocHook.isActive ? linkedDocHook.filepath : null)
    : -1;
  const openBundleFile = React.useCallback((path: string, options?: { revealSidebar?: boolean; restoreScroll?: boolean }) => {
    if (!bundleDirState) return Promise.resolve();
    return handleFileBrowserSelect(path, bundleDirState.path, options);
  }, [bundleDirState, handleFileBrowserSelect]);
  const openBundleFileAt = React.useCallback((index: number) => {
    const file = bundleFiles?.[index];
    // The switcher moves through the files without popping the sidebar open.
    if (file) void openBundleFile(file.path, { revealSidebar: false });
  }, [bundleFiles, openBundleFile]);
  // The first file opens as soon as the session loads.
  const bundleOpenedRef = useRef(false);
  useEffect(() => {
    if (!bundleFiles || bundleOpenedRef.current || isLoading) return;
    bundleOpenedRef.current = true;
    openBundleFileAt(0);
  }, [bundleFiles, isLoading, openBundleFileAt]);

  // Route linked doc opens through the correct endpoint based on current context
  const handleOpenLinkedDoc = React.useCallback((
    docPath: string,
    openOptions?: { revealSidebar?: boolean },
  ) => {
    const activeDirState = fileBrowser.dirs.find(d => d.path === fileBrowser.activeDirPath);
    if (activeDirState?.isVault && fileBrowser.activeDirPath) {
      linkedDocHook.open(docPath, (path) =>
        `/api/reference/obsidian/doc?vaultPath=${encodeURIComponent(fileBrowser.activeDirPath!)}&path=${encodeURIComponent(path)}`
      , undefined, openOptions);
    } else if (fileBrowser.activeFile && fileBrowser.activeDirPath) {
      // When viewing a file browser doc, resolve links relative to current file's directory
      const baseDir = (linkedDocHook.filepath && dirnameBrowserPath(linkedDocHook.filepath)) || fileBrowser.activeDirPath;
      linkedDocHook.open(docPath, (path) =>
        `/api/doc?path=${encodeURIComponent(path)}&base=${encodeURIComponent(baseDir)}${convertHtml ? '&convert=1' : ''}`
      , undefined, openOptions);
    } else {
      // Pass the current file's directory as base for relative path resolution
      const baseDir = linkedDocHook.filepath
        ? dirnameBrowserPath(linkedDocHook.filepath)
        : imageBaseDir?.includes('/') ? imageBaseDir : planDir;
      if (baseDir) {
        linkedDocHook.open(docPath, (path) =>
          `/api/doc?path=${encodeURIComponent(path)}&base=${encodeURIComponent(baseDir)}${convertHtml ? '&convert=1' : ''}`
        , undefined, openOptions);
      } else {
        linkedDocHook.open(docPath, undefined, undefined, openOptions);
      }
    }
  }, [fileBrowser.dirs, fileBrowser.activeDirPath, fileBrowser.activeFile, linkedDocHook, imageBaseDir, planDir, convertHtml]);

  // A link click inside a raw-HTML document (the bridge swallowed the
  // navigation; see resolveHtmlLinkIntent for what the href means).
  const [htmlLinkFragment, setHtmlLinkFragment] = useState<{ path: string; hash: string } | null>(null);
  // A link to a local image inside the page opens in the image lightbox.
  const [htmlImageLightbox, setHtmlImageLightbox] = useState<{ src: string; alt: string } | null>(null);
  const handleHtmlLinkClick = React.useCallback((href: string) => {
    // The page's own asset route (the `<base href>` the server installed) and
    // the directory it serves: an image link is shown through that route, so
    // the lightbox reads only what the page itself can already load.
    const assetRouteUrl = htmlAssetRouteFromDocument(rawHtml);
    const intent = resolveHtmlLinkIntent(href, {
      baseDir: activeDocBaseDir,
      // Server-absolute links (`/x.html`, or the same spelled with this
      // server's own origin) mean "the site root this session opened from".
      rootDir: imageBaseDir?.includes('/') ? imageBaseDir : activeDocBaseDir,
      serverOrigin: window.location.origin,
      convertHtml,
      assetRoot: assetRouteUrl && activeDocBaseDir ? { dir: activeDocBaseDir, url: assetRouteUrl } : null,
    });
    if (intent.kind === 'external') {
      window.open(intent.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (intent.kind === 'image') {
      setHtmlImageLightbox({ src: intent.url, alt: intent.label });
      return;
    }
    if (intent.kind === 'unsupported') {
      toast(`Can't open ${intent.label}`, {
        description: intent.reason === 'outside-asset-root'
          ? "Images open only from this page's own folder."
          : intent.reason === 'no-asset-root'
            ? "This page's local images aren't available here."
            : 'Only markdown, text and HTML documents open in Plannotator.',
      });
      return;
    }
    if (intent.kind !== 'document') return;
    // A comment being typed would be left over the next document: the link waits (htmlLinkDraftGuard.ts).
    const draft = typedCommentDraft();
    if (draft) {
      toast(LINK_WAITS_FOR_DRAFT_TITLE, { description: linkWaitsForDraftDescription(intent.path.split('/').pop() || intent.path) });
      draft.focus();
      return;
    }
    setHtmlLinkFragment(intent.hash ? { path: intent.path, hash: intent.hash } : null);
    // Following a link between HTML documents must not pop the sidebar open:
    // the page owns the viewport on this surface, and the header's own Back
    // control is the way out, so the sidebar is left exactly as the user had
    // it. A markdown target keeps the markdown convention (the sidebar's
    // "Viewing / Back to …" header is its only way back), and `--markdown`
    // sessions convert HTML to markdown, so they follow that convention too.
    const openOptions = intent.rendersHtml ? { revealSidebar: false } : undefined;
    // A link to another file of the same review opens it as that bundle file.
    if (bundleFiles && annotateBundleIndexOf(bundleFiles, intent.path) >= 0) {
      void openBundleFile(intent.path, openOptions);
      return;
    }
    // Folder sessions route through the file-browser selection handler so the
    // active file, the sidebar and the linked doc stay in step.
    const activeDirState = fileBrowser.dirs.find(d => d.path === fileBrowser.activeDirPath);
    if (fileBrowser.activeFile && fileBrowser.activeDirPath && !activeDirState?.isVault) {
      void handleFileBrowserSelect(intent.path, fileBrowser.activeDirPath, openOptions);
      return;
    }
    handleOpenLinkedDoc(intent.path, openOptions);
  }, [
    activeDocBaseDir,
    convertHtml,
    rawHtml,
    imageBaseDir,
    fileBrowser.dirs,
    fileBrowser.activeDirPath,
    fileBrowser.activeFile,
    handleFileBrowserSelect,
    handleOpenLinkedDoc,
    bundleFiles,
    openBundleFile,
  ]);

  // The header Back control for a linked HTML document. It exists because an
  // HTML surface keeps the sidebar closed (and a link click deliberately
  // leaves it closed), so the sidebar's "Viewing / Back to …" header is not a
  // way out anyone can count on. Named after the document it returns to, which
  // is always the session's root: useLinkedDoc keeps one root snapshot, not a
  // stack, so back() from any depth lands there.
  // A review of several files has no root document: leaving a document the
  // bundle files link to goes back to the bundle file it was opened from (the
  // last one shown), never to the folder's empty "choose a file" state.
  const [lastBundlePath, setLastBundlePath] = useState<string | null>(null);
  useEffect(() => {
    if (bundleFiles && bundleIndex >= 0) setLastBundlePath(bundleFiles[bundleIndex]!.path);
  }, [bundleFiles, bundleIndex]);
  const bundleBackPath = bundleFiles ? lastBundlePath ?? bundleFiles[0]?.path ?? null : null;

  const htmlLinkedDocBackTarget = useMemo(() => {
    if (!isHtmlSurface || !linkedDocHook.isActive) return null;
    // A bundle file is not a detour: the switcher moves between the files.
    if (bundleIndex >= 0) return null;
    const root = bundleBackPath ?? sourceFilePath;
    if (!root) return 'Back';
    return `Back to ${basenameFromPath(root)}`;
  }, [isHtmlSurface, linkedDocHook.isActive, sourceFilePath, bundleIndex, bundleBackPath]);

  // Wrap linked doc back to also clear file browser active file
  // `restoreScroll: false` is for a caller that scrolls to a target itself
  // (a jump to a comment): the reader's old place must not fight that scroll.
  // The header's Back passes its click event, which never turns it off.
  const handleLinkedDocBack = React.useCallback((options?: { restoreScroll?: boolean }) => {
    if (bundleBackPath) {
      // The bundle file is reopened (it is a linked document, not the root),
      // so ask for the reader's place in it explicitly, as back() restores
      // the root's.
      void openBundleFile(bundleBackPath, {
        revealSidebar: false,
        restoreScroll: options?.restoreScroll !== false,
      });
      return;
    }
    linkedDocHook.back(options?.restoreScroll === false ? { restoreScroll: false } : undefined);
    if (isEditingMarkdown) {
      setIsEditingMarkdown(false);
      setEditorDirty(false);
      setEditorDiffersFromBaseline(false);
    }
    fileBrowser.setActiveFile(null);
    archive.clearSelection();
  }, [linkedDocHook, isEditingMarkdown, fileBrowser, archive, bundleBackPath, openBundleFile]);

  // Derive annotation counts per file from linked doc cache (includes active doc's live state)
  const allAnnotationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [fp, cached] of linkedDocHook.getDocAnnotations()) {
      const count = cached.annotations.length + cached.globalAttachments.length;
      if (count > 0) counts.set(fp, count);
    }
    return counts;
  }, [linkedDocHook.getDocAnnotations, annotations, globalAttachments]);

  // FileBrowser counts: all files under any loaded dir (regular + vault)
  const fileAnnotationCounts = useMemo(() => {
    const allDirPaths = fileBrowser.dirs.map(d => d.path);
    if (allDirPaths.length === 0) return allAnnotationCounts;
    const counts = new Map<string, number>();
    for (const [fp, count] of allAnnotationCounts) {
      // A bundle's files count wherever they live.
      if (allDirPaths.some(dir => pathIsInsideDir(fp, dir)) || (bundleFiles && annotateBundleIndexOf(bundleFiles, fp) >= 0)) {
        counts.set(fp, count);
      }
    }
    return counts;
  }, [allAnnotationCounts, fileBrowser.dirs, bundleFiles]);

  const hasFileAnnotations = fileAnnotationCounts.size > 0;

  // Annotations in other files (not the current view) — for the right panel "+N" indicator
  const otherFileAnnotations = useMemo(() => {
    const currentFile = linkedDocHook.filepath;
    let count = 0;
    let files = 0;
    for (const [fp, n] of allAnnotationCounts) {
      if (fp !== currentFile) {
        count += n;
        files++;
      }
    }
    return count > 0 ? { count, files } : undefined;
  }, [allAnnotationCounts, linkedDocHook.filepath]);

  // Flash highlight for annotated files in the sidebar
  const [highlightedFiles, setHighlightedFiles] = useState<Set<string> | undefined>();
  const flashTimerRef = React.useRef<ReturnType<typeof setTimeout>>();
  const handleFlashAnnotatedFiles = React.useCallback(() => {
    const filePaths = new Set(allAnnotationCounts.keys());
    if (filePaths.size === 0) return;
    // Open sidebar to the files tab so the flash is visible
    if (isCompactTouchLayout
      ? !isCompactFilesSurfaceOpen
      : (!sidebar.isOpen || sidebar.activeTab !== 'files')) {
      openSidebarTab('files');
    }
    // Cancel any pending clear from a previous flash
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    // Clear first so re-triggering restarts the CSS animation
    setHighlightedFiles(undefined);
    requestAnimationFrame(() => {
      setHighlightedFiles(filePaths);
      flashTimerRef.current = setTimeout(() => setHighlightedFiles(undefined), 1200);
    });
  }, [allAnnotationCounts, isCompactFilesSurfaceOpen, isCompactTouchLayout, openSidebarTab, sidebar]);

  // Context-aware back label for linked doc navigation
  const backLabel = bundleBackPath ? annotateBundleBaseName(bundleBackPath)
    : annotateSource === 'folder' ? 'file list'
    : annotateSource === 'file' ? 'file'
    : annotateSource === 'message' ? 'message'
    : 'plan';

  // Viewer identity must change when the rendered document changes: web-highlighter
  // mutates the Viewer DOM, so reconciling new content against the old subtree throws
  // removeChild errors — a changed key remounts it cleanly instead. StickyHeaderLane
  // observes a node inside Viewer, so it re-anchors off the same token.
  // A linked document reloaded from disk (an agent's edit, applyEditedDocument) remounts too: the old
  // highlights' DOM would otherwise outlive its words.
  const viewerContentKey = linkedDocHook.isActive
    ? `doc:${linkedDocHook.filepath}:${editGeneration}`
    : annotateSource === 'message' && selectedMessageId
      ? `msg:${selectedMessageId}`
      : `plan:${editGeneration}`;

  // Track active section for TOC highlighting
  const headingCount = useMemo(() => blocks.filter(b => b.type === 'heading').length, [blocks]);
  const activeSection = useActiveSection(planAreaRef, headingCount, scrollViewport);

  const { editorAnnotations, deleteEditorAnnotation } = useEditorAnnotations();
  // `last`: the agent's next messages join the picker; the selection stays.
  // A screen opened on one message names it from the list (`opened`).
  const reviewOpenedMessageRef = useRef<string | null>(null);
  const handleHostMessages = useCallback((incoming: unknown) => {
    if (annotateSource !== 'message') return;
    const merged = mergeHostMessages(recentMessages, incoming, recentMessages.length === 0 ? markdown : null);
    if (!merged) return;
    if (merged.opened) {
      reviewOpenedMessageRef.current = merged.opened;
      setSelectedMessageId(merged.opened);
    }
    setRecentMessages(merged.messages);
  }, [annotateSource, recentMessages, markdown]);

  const { externalAnnotations, updateExternalAnnotation, deleteExternalAnnotation } = useExternalAnnotations<Annotation>({
    enabled: isApiMode && !goalSetupMode && !documentReadOnly,
    onSessionClosed: (event) => {
      // The agent close keeps the draft, so a comment typed in the last
      // debounce window is sent before the session reads as closed.
      flushPendingDraftsRef.current();
      setAgentClosed(event);
      setSubmitted((current) => current ?? 'exited');
    },
    onReviewThreads: reviewLoop.receive,
    onMessages: handleHostMessages,
  });

  // Drive DOM highlights for SSE-delivered external annotations. Disabled
  // while a linked doc overlay is open (Viewer DOM is hidden) and while the
  // plan diff view is active (diff view has its own annotation surface).
  const { reset: resetExternalHighlights } = useExternalAnnotationHighlights({
    viewerRef,
    externalAnnotations,
    enabled: isApiMode && !goalSetupMode && !linkedDocHook.isActive && !isPlanDiffActive && !isEditingMarkdown,
    planKey: markdown,
  });

  // Merge local + SSE annotations, deduping draft-restored externals against
  // live SSE versions. Prefer the SSE version when both exist (same source,
  // type, and originalText). This avoids the timing issues of an effect-based
  // cleanup — draft-restored externals persist until SSE actually re-delivers them.
  const allAnnotations = useMemo(
    () => mergeExternalAnnotations(annotations, externalAnnotations),
    [annotations, externalAnnotations],
  );
  // What is still feedback to send: everything, unless the review loop sent some of it.
  const feedbackAllAnnotations = useMemo(() => withoutSent(allAnnotations, reviewSent), [allAnnotations, reviewSent]);
  const feedbackExternalAnnotations = useMemo(() => withoutSent(externalAnnotations, reviewSent), [externalAnnotations, reviewSent]);
  // Annotations on the documents not open now that the review loop did not send (today: linkedDocHook's count).
  const feedbackDocAnnotationCount = useMemo(() => {
    if (reviewSent.size === 0) return linkedDocHook.docAnnotationCount;
    const { root, documents } = linkedDocHook.getFeedbackDocuments();
    let sent = root ? root.annotations.filter((annotation) => reviewSent.has(annotation.id)).length : 0;
    for (const [path, doc] of documents) {
      if (path !== linkedDocHook.filepath) sent += doc.annotations.filter((annotation) => reviewSent.has(annotation.id)).length;
    }
    return Math.max(0, linkedDocHook.docAnnotationCount - sent);
  }, [reviewSent, linkedDocHook.docAnnotationCount, linkedDocHook.getFeedbackDocuments, linkedDocHook.filepath]);

  // Multi-message annotate-last entries for the export and the submit body.
  // Each message's entry is built from LOCAL annotations only, so SSE
  // externals (agent / WebMCP comments) ride the current message's entry.
  const buildFeedbackMessageEntries = useCallback((withSent = false) => {
    const entries = mergeExternalsIntoMessageEntries(buildMessageAnnotationEntries(), selectedMessageId, externalAnnotations);
    if (withSent || reviewSent.size === 0) return entries;
    return entries.map((entry) => ({
      ...entry,
      annotations: withoutSent(entry.annotations, reviewSent),
      linkedDocs: new Map([...entry.linkedDocs].map(([path, doc]) => [path, { ...doc, annotations: withoutSent(doc.annotations, reviewSent) }])),
    }));
  }, [buildMessageAnnotationEntries, selectedMessageId, externalAnnotations, reviewSent]);

  // Plan diff state — memoize filtered annotation lists to avoid new references per render
  const diffAnnotations = useMemo(() => allAnnotations.filter(a => !!a.diffContext), [allAnnotations]);
  const viewerAnnotations = useMemo(() => allAnnotations.filter(a => !a.diffContext), [allAnnotations]);
  // Any-annotations flag used by Close/Approve/Send guards. Consolidates the
  // four-term check that was inlined across the annotate-mode header + keyboard paths.
  const messageMultiSelectMode = annotateSource === 'message' && recentMessages.length > 1;
  const hasAnyAnnotations = useMemo(
    () => messageMultiSelectMode
      ? messageFeedbackAnnotationCount > 0 || feedbackExternalAnnotations.length > 0 || editorAnnotations.length > 0
      : feedbackAllAnnotations.length > 0
        || codeAnnotations.length > 0
        || editorAnnotations.length > 0
        || feedbackDocAnnotationCount > 0
        || globalAttachments.length > 0,
    [
      messageMultiSelectMode,
      messageFeedbackAnnotationCount,
      feedbackExternalAnnotations.length,
      feedbackAllAnnotations.length,
      codeAnnotations.length,
      editorAnnotations.length,
      feedbackDocAnnotationCount,
      globalAttachments.length,
    ],
  );
  const feedbackAnnotationCount = messageMultiSelectMode
    ? messageFeedbackAnnotationCount + editorAnnotations.length
    : feedbackAllAnnotations.length +
      codeAnnotations.length +
      editorAnnotations.length +
      feedbackDocAnnotationCount +
      globalAttachments.length;

  // Lazily fetch the SKILL.md contents of referenced HUMAN-ONLY skills so the
  // exported feedback can inject their instructions (a human referencing a
  // human-only skill IS the human invocation). Runs whenever comment state
  // changes — covering typed comments, panel edits, draft restore, and
  // external annotations — and bumps a generation so memoized exports
  // recompute once content lands. A submit that races the fetch degrades to
  // the name + directory fallback inside skillReferenceExportBlock.
  const [skillContentGeneration, setSkillContentGeneration] = useState(0);
  useEffect(() => {
    if (!isApiMode) return;
    // Only reviewer-written comments prime skill contents. Annotations with a
    // `source` arrived through the unauthenticated external-annotations API
    // and can never cause injection (see skillReferenceExportBlock), so their
    // references must not trigger content fetches either.
    const texts: Array<string | undefined> = [];
    for (const a of allAnnotations) if (!a.source) texts.push(a.text);
    for (const a of codeAnnotations) if (!a.source) texts.push(a.text);
    for (const entry of linkedDocHook.getDocAnnotations().values()) {
      for (const a of entry.annotations) if (!a.source) texts.push(a.text);
    }
    if (messageMultiSelectMode) {
      for (const state of getMessageStatesWithCurrent().values()) {
        for (const a of state.linkedDocSession.root.annotations) if (!a.source) texts.push(a.text);
        for (const doc of state.linkedDocSession.docs.values()) {
          for (const a of doc.annotations) if (!a.source) texts.push(a.text);
        }
        for (const a of state.codeAnnotations) if (!a.source) texts.push(a.text);
      }
    }
    let cancelled = false;
    primeSkillContentsForExport(texts).then((changed) => {
      if (changed && !cancelled) setSkillContentGeneration((g) => g + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [
    isApiMode,
    allAnnotations,
    codeAnnotations,
    linkedDocHook.docAnnotationCount,
    linkedDocHook.getDocAnnotations,
    messageMultiSelectMode,
    getMessageStatesWithCurrent,
    activeMessageAnnotationCounts,
  ]);

  // The ONE split every feedback export reads: the session's root document
  // under its own heading and every other document once under its path. The
  // live state is the ACTIVE document, which getDocAnnotations() also carries,
  // so exporting both used to print the open document twice (folder sessions
  // always; any session submitted while a linked document was open).
  // `withSent`: what the person exports, copies or saves keeps the review loop's sent comments too.
  const getFeedbackSections = useCallback((withSent = false) => {
    const feedbackDocuments = linkedDocHook.getFeedbackDocuments();
    if (withSent && reviewSent.size > 0) {
      return resolveFeedbackSections({ feedbackDocuments, live: { annotations: allAnnotations, globalAttachments, blocks }, externalAnnotations, sourceFilePath, sourceConverted, annotateSource, bundleOrder: bundlePaths });
    }
    return resolveFeedbackSections({
      // The review loop's sent comments are no longer feedback to send (none sent: the documents as they are).
      feedbackDocuments: reviewSent.size === 0 ? feedbackDocuments : {
        root: feedbackDocuments.root ? { ...feedbackDocuments.root, annotations: withoutSent(feedbackDocuments.root.annotations, reviewSent) } : null,
        documents: new Map([...feedbackDocuments.documents].map(([path, doc]) => [path, { ...doc, annotations: withoutSent(doc.annotations, reviewSent) }])),
      },
      live: { annotations: feedbackAllAnnotations, globalAttachments, blocks },
      externalAnnotations: feedbackExternalAnnotations,
      sourceFilePath,
      sourceConverted,
      annotateSource,
      bundleOrder: bundlePaths,
    });
  }, [
    linkedDocHook.getFeedbackDocuments,
    reviewSent,
    allAnnotations,
    externalAnnotations,
    feedbackAllAnnotations,
    globalAttachments,
    blocks,
    feedbackExternalAnnotations,
    sourceFilePath,
    sourceConverted,
    annotateSource,
    bundlePaths,
  ]);

  const annotationsOutput = useMemo(() => {
    const sections = getFeedbackSections(true);
    const hasDocAnnotations = Array.from(sections.linkedDocuments.values()).some(
      (d) => d.annotations.length > 0 || d.globalAttachments.length > 0
    );
    const hasPlanAnnotations = sections.annotations.length > 0 || sections.globalAttachments.length > 0;
    const hasEditorAnnotations = editorAnnotations.length > 0;
    const hasCodeAnnotations = codeAnnotations.length > 0;

    if (!hasPlanAnnotations && !hasDocAnnotations && !hasEditorAnnotations && !hasCodeAnnotations) {
      return 'User reviewed the document and has no feedback.';
    }

    let output = hasPlanAnnotations
      ? exportAnnotations(
          sections.blocks,
          sections.annotations,
          sections.globalAttachments,
          annotateSource === 'message' ? 'Message Feedback' : bundleFiles ? 'Review Feedback' : annotateSource === 'folder' ? 'Folder Feedback' : annotateSource === 'file' ? 'File Feedback' : 'Plan Feedback',
          annotateSource ?? 'plan',
          { sourceConverted: sections.sourceConverted },
        )
      : '';

    if (hasDocAnnotations) {
      output += exportLinkedDocAnnotations(sections.linkedDocuments, sections.linkedDocumentsHeading);
    }

    if (hasEditorAnnotations) {
      output += exportEditorAnnotations(editorAnnotations);
    }

    if (hasCodeAnnotations) {
      output += exportCodeFileAnnotations(codeAnnotations);
    }

    // Secondary sections open with a separating blank line; drop it when no
    // primary section precedes them (same rule as buildCompleteAnnotateFeedback).
    return output.replace(/^\n+/, '');
    // skillContentGeneration re-runs this once lazily fetched human-only skill
    // contents land in the export registry (module state the exporters read).
  }, [getFeedbackSections, editorAnnotations, codeAnnotations, annotateSource, bundleFiles, skillContentGeneration]);

  // Code-file comments are intentionally not serialized into share URLs in v1.
  // Hide share entry points once they exist so we do not silently drop feedback.
  const canShareCurrentSession = sharingEnabled && codeAnnotations.length === 0;

  const resolveRawHtmlForShare = useCallback(async (): Promise<string | null> => {
    if (renderAs !== 'html' || !rawHtml) return null;
    if (shareHtml) return shareHtml;
    if (!isApiMode) return rawHtml;

    const params = new URLSearchParams();
    const { activePath } = htmlShareContext;
    if (activePath) params.set('path', activePath);
    const query = params.toString();
    const res = await fetch(`/api/share-html${query ? `?${query}` : ''}`);
    const data = (await res.json().catch(() => ({}))) as { shareHtml?: unknown; error?: string };
    if (!res.ok || data.error || typeof data.shareHtml !== 'string') {
      throw new Error(data.error || 'Failed to prepare HTML for sharing');
    }
    if (latestHtmlShareContextRef.current !== htmlShareContext) {
      throw new Error('HTML changed while preparing the share link');
    }
    setShareHtml(data.shareHtml);
    return data.shareHtml;
  }, [htmlShareContext, isApiMode, rawHtml, renderAs, shareHtml]);

  // URL-based sharing
  const {
    isSharedSession,
    isLoadingShared,
    shareUrl,
    shareUrlSize,
    shortShareUrl,
    isGeneratingShortUrl,
    shortUrlError,
    pendingSharedAnnotations,
    sharedGlobalAttachments,
    clearPendingSharedAnnotations,
    generateShortUrl,
    importFromShareUrl,
    shareLoadError,
    clearShareLoadError,
  } = useSharing(
    // A diagram source ships fenced so the share portal's markdown parse
    // renders the same diagram (see shareableDocumentMarkdown).
    shareableDocumentMarkdown(markdown, renderAs),
    allAnnotations,
    globalAttachments,
    setMarkdown,
    setAnnotations,
    setGlobalAttachments,
    () => {
      // When loaded from share, mark as loaded
      setIsLoading(false);
    },
    shareBaseUrl,
    pasteApiUrl,
    renderAs === 'html' ? rawHtml : undefined,
    resolveRawHtmlForShare,
    setRawHtml,
    setShareHtml,
    setRenderAs,
    htmlRefresh.reloadGeneration,
    renderAs,
  );

  useEffect(() => {
    if (initialSidebarPreferenceAppliedRef.current) return;
    if (isLoading || isLoadingShared) return;
    if (wideModeType !== null) return;

    initialSidebarPreferenceAppliedRef.current = true;
    if (archive.archiveMode || goalSetupMode || annotateSource === 'folder') return;
    // HTML chrome is owned by the surface-transition effect below, which also
    // covers linked .html docs opened from a markdown session.
    if (renderAs === 'html') return;
    if (uiPrefs.tocEnabled && hasTocEntries) {
      sidebar.open('toc');
    }
  }, [
    annotateSource,
    archive.archiveMode,
    goalSetupMode,
    hasTocEntries,
    isLoading,
    isLoadingShared,
    renderAs,
    sidebar.close,
    sidebar.open,
    uiPrefs.tocEnabled,
    wideModeType,
  ]);

  // Restore-on-entry: every time the session transitions ONTO an HTML surface
  // (a root raw-HTML session, or a linked .html doc opened from markdown),
  // apply the sidebar/panel/toolsHidden state the user last left an HTML
  // session with (first-ever run: both closed, tools hidden). A restored
  // toolsHidden:true always has a way back on every layout: the desktop
  // header eye toggle, and the compact Options menu "Show tools" action
  // (compactDocumentActions). Re-restoring on each entry is also what keeps
  // a markdown surface's sidebar state from leaking into the HTML cookie on
  // the way back.
  //
  // A folder annotate session is a partial participant: its file browser owns
  // the left sidebar (and the panel that rides with it), so those two halves
  // are neither restored nor written there — but `toolsHidden` is, because it
  // describes the HTML surface itself and means the same thing everywhere.
  const htmlChromeSideSurfacesOwned = annotateSource === 'folder';
  const prevHtmlChromeSurfaceRef = useRef(false);
  useEffect(() => {
    if (isLoading || isLoadingShared) return;
    if (wideModeType !== null) return;
    const wasHtml = prevHtmlChromeSurfaceRef.current;
    prevHtmlChromeSurfaceRef.current = isHtmlSurface;
    if (!shouldRestoreHtmlChrome({
      isHtmlSurface,
      wasHtmlSurface: wasHtml,
      suppressed: archive.archiveMode || goalSetupMode,
    })) return;
    const chrome = getHtmlChromeState();
    skipNextHtmlChromeSaveRef.current = true;
    // A folder session's file browser owns the left sidebar for the whole
    // session, so only the toolsHidden half is this surface's to restore.
    // Suppressing all three (as it used to) made the flipped default permanent
    // in folder sessions: the eye could never remember "show tools".
    if (!htmlChromeSideSurfacesOwned) {
      if (chrome.sidebarOpen) sidebar.open();
      else sidebar.close();
      setIsPanelOpen(chrome.panelOpen);
    }
    setHtmlToolsHidden(chrome.toolsHidden);
    htmlChromeRestoredRef.current = true;
  }, [
    archive.archiveMode,
    goalSetupMode,
    htmlChromeSideSurfacesOwned,
    isHtmlSurface,
    isLoading,
    isLoadingShared,
    sidebar.close,
    sidebar.open,
    wideModeType,
  ]);

  // The ONLY writer of the HTML chrome record. Every write goes through
  // mergeHtmlChromeState, so a session whose sidebar it does not own (a folder
  // session, whose file browser owns it for the whole session) can never
  // record its own sidebar/panel state over what ordinary HTML sessions left
  // — which a second, raw write did until it was routed through here.
  const saveChrome = useCallback(() => {
    saveHtmlChromeState(mergeHtmlChromeState({
      persisted: getHtmlChromeState(),
      live: { sidebarOpen: sidebar.isOpen, panelOpen: isPanelOpen, toolsHidden: htmlToolsHidden },
      sideSurfacesOwned: htmlChromeSideSurfacesOwned,
    }));
  }, [sidebar.isOpen, isPanelOpen, htmlToolsHidden, htmlChromeSideSurfacesOwned]);

  // Persist the chrome the user leaves an HTML session in (sidebar + panel
  // open state), so the next raw-HTML session opens exactly as they left this
  // one. Gated on the restore having run — a pre-restore render must not save
  // the transient defaults over the user's remembered state — and on being ON
  // the HTML surface, so a linked markdown doc's sidebar use never writes here.
  useEffect(() => {
    if (!isHtmlSurface || !htmlChromeRestoredRef.current) return;
    // The restore effect flips htmlChromeRestoredRef synchronously, but its
    // state updates land a commit LATER — a save in the restore commit itself
    // would still see pre-restore values and clobber the remembered state
    // (self-corrected next flush, but a page ending in between would freeze
    // the inverted value). Skip exactly that one run. If the restore changed
    // any state, the changed deps re-run this effect and save then; if it
    // changed nothing, the cookie already holds exactly those values.
    if (skipNextHtmlChromeSaveRef.current) {
      skipNextHtmlChromeSaveRef.current = false;
      return;
    }
    saveChrome();
  }, [isHtmlSurface, saveChrome]);

  const ensureShareLink = useCallback(async (): Promise<string | null> => {
    const existing = shortShareUrl || shareUrl;
    if (existing) return existing;
    if (!canShareCurrentSession) return null;
    return await generateShortUrl();
  }, [canShareCurrentSession, generateShortUrl, shareUrl, shortShareUrl]);

  // useLayoutEffect + synchronous getBoundingClientRect so the initial
  // bucket is set before the browser paints. Otherwise narrow viewports
  // get a one-frame flash of "Global comment"/"Copy plan" labels before
  // the ResizeObserver callback collapses them.
  useLayoutEffect(() => {
    if (isLoading && !isSharedSession) return;

    const el = planAreaRef.current;
    if (!el) return;
    return observeActionsLabelMode(el, (next) => {
      setActionsLabelMode((prev) => (prev === next ? prev : next));
    });
  }, [isLoading, isSharedSession]);

  // Hover cards (see refCardRootRef above): the transport over GET /api/ref, only while a
  // Plannotator server serves the page, never for a share link.
  useEffect(() => {
    if (!isApiMode || isSharedSession) return;
    setRefCardTransport(refCardRouteTransport('/api/ref'));
    const removeLinearCards = registerRefCardProvider(linearLinkCardProvider);
    const removeProfileCards = registerRefCardProvider(profileLinkCardProvider);
    const removeXCards = registerRefCardProvider(xProfileCardProvider);
    return () => {
      removeLinearCards();
      removeProfileCards();
      removeXCards();
      setRefCardTransport(null);
    };
  }, [isApiMode, isSharedSession]);

  // The user's current direct-edit text: the open editor buffer, else the
  // last commit; null when there is none or it matches the baseline. Never
  // the shared `markdown` state, which linked docs, message switching, and
  // checkbox toggles legitimately mutate. Feeds both the draft auto-save and
  // the Direct Edits feedback section.
  const getEditedMarkdown = useCallback((): string | null => {
    const activeDocument = editableDocuments.getActiveDocumentLive();
    if (activeDocument?.sourceSave?.enabled) {
      const live = isEditingMarkdown ? markdownEditorHandleRef.current?.getMarkdown() : null;
      return normalizeEditedMarkdown(activeDocument.diskBaseline, live ?? activeDocument.currentText);
    }

    const base = originalMarkdownRef.current;
    if (base === null) return null;
    const live = isEditingMarkdown ? markdownEditorHandleRef.current?.getMarkdown() : null;
    return normalizeEditedMarkdown(base, live ?? editedMarkdownRef.current);
  }, [editableDocuments, isEditingMarkdown]);

  const getDraftEditedMarkdown = useCallback((): string | null => {
    if (editableDocuments.getActiveDocumentLive()?.sourceSave?.enabled) return null;
    return getEditedMarkdown();
  }, [editableDocuments, getEditedMarkdown]);

  // This page load's id for the per-document copies (`?client=`): the
  // decision sends it too, so the server clears only the copies this page
  // read, wrote or restored, never ones an earlier page left (#1545).
  const [draftClientId] = useState(() => `${Date.now()}-${generateId()}`);
  const withDraftClient = useCallback((path: string): string => {
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}client=${encodeURIComponent(draftClientId)}`;
  }, [draftClientId]);

  // The comments the drafts keep: what waits, never what was sent (the review's journal draws that back).
  const draftableAnnotations = useMemo(() => withoutSent(annotations, reviewSent), [annotations, reviewSent]);
  const draftFeedbackDocuments = useCallback(() => {
    const documents = linkedDocHook.getFeedbackDocuments();
    if (reviewSent.size === 0) return documents;
    return {
      ...documents,
      root: documents.root ? { ...documents.root, annotations: withoutSent(documents.root.annotations, reviewSent) } : null,
      documents: new Map([...documents.documents].map(([path, doc]) => [path, { ...doc, annotations: withoutSent(doc.annotations, reviewSent) }])),
    };
  }, [linkedDocHook.getFeedbackDocuments, reviewSent]);

  // Every other document's comments, saved under that document's own path.
  const {
    unbackedPaths: unbackedDraftDocuments,
    flushPendingWrite: flushDocumentDrafts,
    adoptRestoredCopies: adoptRestoredDocumentCopies,
    discardCopies: discardDocumentCopies,
  } = useDocumentDrafts({
    enabled: documentDraftsEnabled && isApiMode && !isSharedSession && !goalSetupMode && !documentReadOnly,
    clientId: draftClientId,
    submitted: !!submitted || isSubmitting,
    activePath: linkedDocHook.filepath,
    rootPath: sourceFilePath ?? null,
    getFeedbackDocuments: draftFeedbackDocuments,
    // What was sent lives in the review's journal, which draws it back: the drafts keep only what waits.
    annotations: draftableAnnotations,
    globalAttachments,
    setAnnotations,
    setGlobalAttachments,
    updateStoredAnnotations: linkedDocHook.updateStoredAnnotations,
    viewerRef,
    onBeforeMerge: annotationHistory.clear,
    onRestored: (path, count) => {
      const name = path.split(/[\\/]/).pop() || path;
      toast(`Restored ${count} saved ${count === 1 ? 'comment' : 'comments'} on ${name}`, { duration: 4000 });
    },
  });


  // What the session draft carries. With per-document copies the session
  // draft is the ROOT document's (the file under review, or the folder's own
  // comments) even while another document is open: that document's comments
  // are saved under its own path by useDocumentDrafts. A document the server
  // keeps no path copy for (outside the session's roots, such as an Obsidian
  // vault document, or a copy of the root opened through a self-link) rides
  // the session draft too, so it stays crash-recoverable as before. Without
  // per-document copies it is the open document's, as it always was.
  const { annotations: draftAnnotations, globalAttachments: draftGlobalAttachments } = useMemo(
    () => composeSessionDraft({
      enabled: documentDraftsEnabled,
      live: { annotations: withoutSent(allAnnotations, reviewSent), globalAttachments },
      feedbackDocuments: draftFeedbackDocuments(),
      externalAnnotations,
      rootPath: sourceFilePath ?? null,
      unbackedPaths: unbackedDraftDocuments,
    }),
    [documentDraftsEnabled, draftFeedbackDocuments, externalAnnotations, allAnnotations, reviewSent, globalAttachments, sourceFilePath, unbackedDraftDocuments],
  );

  // Auto-save annotation drafts
  const annotateDraft = useAnnotationDraft({
    annotations: draftAnnotations,
    codeAnnotations,
    globalAttachments: draftGlobalAttachments,
    getEditedMarkdown: getDraftEditedMarkdown,
    getEditedDocuments: editableDocuments.getDraftDocuments,
    getSavedFileChanges: editableDocuments.getDraftSavedFileChanges,
    isApiMode: isApiMode && !goalSetupMode && !documentReadOnly,
    isSharedSession,
    // isSubmitting counts: a save firing while approve/deny is in flight can
    // land after the server's draft delete and ghost a "Draft Recovered"
    // banner into the next session for this plan. Saving resumes if it fails.
    submitted: !!submitted || isSubmitting,
  });
  const { draftBanner, draftChecked, restoreDraft, scheduleDraftSave, scheduleDraftSaveAfterSubmitFailure, getDraftGeneration, dismissDraft, flushPendingSave: flushSessionDraft } = annotateDraft;
  flushPendingDraftsRef.current = () => {
    flushSessionDraft();
    flushDocumentDrafts();
  };

  // Fetch available agents for OpenCode (for validation on approve)
  const { agents: availableAgents, validateAgent, getAgentWarning } = useAgents(origin);

  // Apply shared annotations to DOM after they're loaded
  useEffect(() => {
    if (pendingSharedAnnotations && pendingSharedAnnotations.length > 0) {
      annotationHistory.clear();
      // Small delay to ensure DOM is rendered
      const timer = setTimeout(() => {
        // Clear existing highlights first (important when loading new share URL)
        viewerRef.current?.clearAllHighlights();
        viewerRef.current?.applySharedAnnotations(pendingSharedAnnotations.filter(a => !a.diffContext));
        clearPendingSharedAnnotations();
        // `clearAllHighlights` wiped live external SSE highlights too;
        // tell the external-highlight bookkeeper to re-apply them.
        resetExternalHighlights();
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [annotationHistory, pendingSharedAnnotations, clearPendingSharedAnnotations, resetExternalHighlights]);

  // Markdown edit mode: single consolidated gate. The editor only ever opens on
  // the main plan/file markdown — never on HTML surfaces, archive/goal-setup
  // views, linked docs, messages, folder pickers, diff view, or shared sessions.
  const canEditMarkdown =
    // Diagram sources (.mmd/.dot) are excluded with HTML: the surface is the
    // diagram, not a text column, and Edit Mode would show a code editor over
    // a document that never renders as markdown. A config file (`code`) stays
    // editable: it was a markdown-rendered text file before it got its own view.
    (renderAs === 'markdown' || renderAs === 'code') &&
    // editStats non-null keeps the toggle available after committing an
    // emptied document, so the user can re-enter and undo. Source-backed files
    // are editable even when they start empty.
    (activeEditableDocument?.sourceSave?.enabled || displayedMarkdown !== '' || editStats !== null) &&
    !archive.archiveMode &&
    !goalSetupMode &&
    // A file opened in a folder session or a review of several files (bundles
    // run as folder sessions) is editable when the server granted it source
    // save: any file in the folder, or exactly the bundle's own files.
    (!linkedDocHook.isActive || (annotateSource === 'folder' && activeEditableDocument?.sourceSave?.enabled)) &&
    !isPlanDiffActive &&
    !isSharedSession &&
    annotateSource !== 'message' &&
    !submitted;

  // Swap the document to `next` and re-resolve annotation block anchors against
  // the new parse so exported line labels don't point at stale content.
  // Annotations whose text no longer exists get blockId '' — exportAnnotations
  // omits the line label instead of emitting a wrong one. Returns the remapped
  // objects so callers repaint THOSE, not the pre-remap ones (whose stale
  // startMeta/endMeta would let fromStore() silently highlight wrong content).
  // `list` defaults to current state; draft restore passes the restored set,
  // which isn't in state yet when the remap runs.
  const applyEditedDocument = useCallback((next: string, list?: Annotation[]): Annotation[] => {
    annotationHistory.clear();
    const sourceAnnotations = list ?? annotationsRef.current;
    // Match the display parse (blocks memo) — the active document's
    // frontmatter rule must apply here too or the remapped blockIds drift.
    const newBlocks = parseMarkdownToBlocks(next, { frontmatter: parseFrontmatterRef.current });
    // A comment's block follows its lines from the text replaced to this one, as a thread's place does
    // (packages/core/place.ts): checked there, else its words looked for elsewhere, else kept as followed.
    const before = markdownRef.current;
    const oldBlocks = before !== next ? parseMarkdownToBlocks(before, { frontmatter: parseFrontmatterRef.current }) : null;
    const followed = (a: Annotation): string | null => {
      const block = oldBlocks?.find((entry) => entry.id === a.blockId);
      const lines = block ? blockLines(block) : null;
      if (!lines) return null;
      const place = trackPlace({ lines, lines_text: linesText(before, lines), quote: a.originalText }, next, before);
      return blockAtLine(newBlocks, place.lines[0]);
    };
    // An answer follows its question by key, not by quote: the prompt is the
    // quote, and a reworded prompt is a different question (blockId '' then,
    // so the panel lists the answer as unanchored and it still exports).
    const remapAnswer = questionAnswerRemapper(newBlocks);
    const remapped = sourceAnnotations.map((a) => {
      if (isQuestionAnswerRow(a)) return remapAnswer(a);
      if (a.diffContext || a.type === AnnotationType.GLOBAL_COMMENT || a.id.startsWith('ann-checkbox-')) return a;
      const blk = followed(a) ?? newBlocks.find((b) => b.content.includes(a.originalText))?.id ?? '';
      if (blk === a.blockId) return a;
      // Block moved: also strip startMeta/endMeta — fromStore() anchors by
      // positional parent index without validating text. Text-search is safe.
      return { ...a, blockId: blk, startMeta: undefined, endMeta: undefined };
    });
    setMarkdown(next);
    setEditGeneration((g) => g + 1);
    annotationsRef.current = remapped;
    setAnnotations(remapped);
    return remapped;
  }, [annotationHistory]);

  // The Viewer is remounted after every edit-mode exit (it was unmounted while
  // editing), so highlight DOM is rebuilt from scratch. Re-anchor via the same
  // text-search restore used by draft/share/linked-doc flows, then report
  // annotations whose text vanished. resetExternalHighlights repaints live SSE
  // annotation highlights the same way the share-import path does.
  const repaintHighlights = useCallback((list: Annotation[]) => {
    resetExternalHighlights();
    const planAnnotations = list.filter(annotationOwnsHighlight);
    if (planAnnotations.length === 0) return;
    setTimeout(() => {
      viewerRef.current?.applySharedAnnotations(planAnnotations);
      // web-highlighter restores use data-highlight-id; manual code-block
      // wraps use data-bind-id. Either counts as present.
      const missing = planAnnotations.filter(
        (a) => !document.querySelector(`[data-bind-id="${a.id}"], [data-highlight-id="${a.id}"]`)
      );
      if (missing.length > 0) {
        toast(`${missing.length} annotation${missing.length === 1 ? '' : 's'} no longer match the text`, {
          description: 'The highlighted text was edited. They remain listed in the panel.',
          duration: 5000,
        });
      }
    }, 120);
  }, [resetExternalHighlights]);

  // Commits the open editor buffer: updates markdown state, records the edit
  // for the Direct Edits diff, re-anchors annotations, repaints highlights.
  const commitMarkdownEdits = useCallback(() => {
    if (!isEditingMarkdown) return;
    const edited = markdownEditorHandleRef.current?.getMarkdown();
    setIsEditingMarkdown(false);
    setEditorDirty(false);
    setEditorDiffersFromBaseline(false);

    const base = originalMarkdownRef.current;
    if (edited != null) {
      if (activeEditableDocument?.sourceSave?.enabled) {
        editableDocuments.updateActiveText(edited, { forceNotify: true });
        const sourceEdited = normalizeEditedMarkdown(activeEditableDocument.diskBaseline, edited);
        editedMarkdownRef.current = null;
        setEditStats(sourceEdited !== null ? computeEditStats(activeEditableDocument.diskBaseline, sourceEdited) : null);
        if (sourceEdited !== null && window.innerWidth >= 768) {
          setRightSidebarTab('annotations');
          setIsPanelOpen(true);
        }
      } else {
        const normalizedEdited = normalizeEditedMarkdown(base, edited);
        editedMarkdownRef.current = normalizedEdited;
        setEditStats(base !== null && normalizedEdited !== null ? computeEditStats(base, normalizedEdited) : null);
        // Surface the Direct Edits card so the user sees where their changes went.
        if (base !== null && normalizedEdited !== null && window.innerWidth >= 768) {
          setRightSidebarTab('annotations');
          setIsPanelOpen(true);
        }
      }
    }

    const renderedBaseline = activeEditableDocument?.sourceSave?.enabled ? markdown : displayedMarkdown;
    const remapped = edited != null && edited !== renderedBaseline ? applyEditedDocument(edited) : annotations;
    repaintHighlights(remapped);
    scheduleDraftSave();
  }, [activeEditableDocument, displayedMarkdown, editableDocuments, isEditingMarkdown, annotations, markdown, applyEditedDocument, repaintHighlights, scheduleDraftSave]);

  // Discards direct edits for one document. Source-backed folder edits are
  // file-scoped; normal plan-review edits still have a single document.
  const handleDiscardEdits = useCallback((sourceKey?: string) => {
    const targetKey = sourceKey ?? activeEditableDocument?.key;
    const targetIsActive = !!targetKey && editableDocuments.getActiveKey() === targetKey;
    const targetRecord = targetKey ? editableDocuments.getDocument(targetKey) : null;
    if (sourceKey && !targetRecord?.sourceSave?.enabled) return;

    if (targetKey && targetRecord?.sourceSave?.enabled) {
      const discarded = editableDocuments.discardDocument(targetKey);
      if (!discarded) return;
      if (!targetIsActive) {
        scheduleDraftSave();
        return;
      }

      setIsEditingMarkdown(false);
      setEditorDirty(false);
      setEditorDiffersFromBaseline(false);
      editedMarkdownRef.current = null;
      setEditStats(null);
      if (discarded.missingOnDisk) {
        if (linkedDocHook.isActive) {
          linkedDocHook.back();
          fileBrowser.setActiveFile(null);
        } else {
          const remapped = displayedMarkdown !== ''
            ? applyEditedDocument('')
            : annotations;
          repaintHighlights(remapped);
          originalMarkdownRef.current = '';
        }
        scheduleDraftSave();
        return;
      }
      const remapped = displayedMarkdown !== discarded.diskBaseline
        ? applyEditedDocument(discarded.diskBaseline)
        : annotations;
      repaintHighlights(remapped);
      scheduleDraftSave();
      return;
    }

    const base = originalMarkdownRef.current;
    if (base === null) return;
    setIsEditingMarkdown(false);
    setEditorDirty(false);
    setEditorDiffersFromBaseline(false);
    editedMarkdownRef.current = null;
    setEditStats(null);
    const remapped = markdown !== base ? applyEditedDocument(base) : annotations;
    repaintHighlights(remapped);
    scheduleDraftSave();
  }, [activeEditableDocument, editableDocuments, displayedMarkdown, markdown, annotations, applyEditedDocument, repaintHighlights, linkedDocHook, fileBrowser, scheduleDraftSave]);

  // Restores a recovered draft: annotations always; direct edits when present
  // and the baseline exists. Edits flow through the same helpers
  // commitMarkdownEdits uses, with the RESTORED annotations remapped against
  // the edited document (they aren't in state yet when the remap runs).
  const resolveSavedFileChangeSource = useCallback((
    change: SavedFileChangeDraftData,
  ) => {
    return probeSourceSave(change.path);
  }, []);

  const validateDraftSavedFileChanges = useCallback(async (
    changes: SavedFileChangeDraftData[],
  ): Promise<{ kept: SavedFileChangeDraftData[]; changedOrMissing: SavedFileChangeDraftData[]; unverified: SavedFileChangeDraftData[] }> => {
    if (changes.length === 0) return { kept: [], changedOrMissing: [], unverified: [] };
    const result = await validateSavedFileChanges(changes, resolveSavedFileChangeSource);
    const changedOrMissing = result.dropped
      .filter((entry) => entry.reason === 'changed' || entry.reason === 'missing')
      .map((entry) => entry.change);

    if (changedOrMissing.length > 0) {
      toast('Some saved edit context was not restored', {
        description: 'Those files changed or disappeared after Plannotator saved them.',
        duration: 5000,
      });
    }
    if (result.unverified.length > 0) {
      toast('Some saved edit context could not be verified', {
        description: 'Plannotator kept it for now and will check again before sending feedback.',
        duration: 5000,
      });
    }

    return {
      kept: [...result.valid, ...result.unverified],
      changedOrMissing,
      unverified: result.unverified,
    };
  }, [resolveSavedFileChangeSource]);

  const restoreRootDraft = React.useCallback(async (draft: ReturnType<typeof restoreDraft>) => {
    annotationHistory.clear();
    const {
      annotations: restored,
      codeAnnotations: restoredCode,
      globalAttachments: restoredGlobal,
      editedMarkdown,
      editedDocuments,
      savedFileChanges,
    } = draft;
    if (restoredCode.length > 0) setCodeAnnotations(restoredCode);
    if (restoredGlobal.length > 0) setGlobalAttachments(restoredGlobal);

    const nestedSavedFileChanges = editedDocuments
      .map((doc) => doc.savedChange)
      .filter((change): change is SavedFileChangeDraftData => !!change);
    const savedChangeCandidates = new Map<string, SavedFileChangeDraftData>();
    for (const change of [...savedFileChanges, ...nestedSavedFileChanges]) {
      savedChangeCandidates.set(change.key, change);
    }
    const validatedSaved = await validateDraftSavedFileChanges([...savedChangeCandidates.values()]);
    const validSavedChangeByKey = new Map(validatedSaved.kept.map((change) => [change.key, change]));
    const editedDocumentKeys = new Set(editedDocuments.map((doc) => doc.key));
    const cleanSavedFileChanges = validatedSaved.kept.filter((change) => !editedDocumentKeys.has(change.key));
    const editedDocumentsForRestore: DraftEditedDocument[] = editedDocuments.map((doc) =>
      doc.savedChange
        ? { ...doc, savedChange: validSavedChangeByKey.get(doc.savedChange.key) }
        : doc
    );

    if (cleanSavedFileChanges.length > 0) {
      editableDocuments.restoreSavedFileChanges(cleanSavedFileChanges);
      if (window.innerWidth >= 768) {
        setRightSidebarTab('annotations');
        setIsPanelOpen(true);
      }
    }

    if (editedDocumentsForRestore.length > 0) {
      if (isEditingMarkdown) {
        toast('Draft file edits were not restored', {
          description: 'You already have edits in this session — those take precedence.',
          duration: 5000,
        });
      } else {
        const restoredDocumentKeys = editableDocuments.restoreDraftDocuments(editedDocumentsForRestore);
        if (restoredDocumentKeys.length < editedDocumentsForRestore.length) {
          toast('Some draft file edits were not restored', {
            description: 'You already have edits in this session — those take precedence.',
            duration: 5000,
          });
        }
        const restoredSingleFileDraft = pickRestoredSingleFileDraftToDisplay(
          editedDocumentsForRestore,
          restoredDocumentKeys,
          editableDocuments.getActiveKey(),
        );
        if (restoredSingleFileDraft) {
          editableDocuments.setActiveKey(restoredSingleFileDraft.key);
          const restoredDocument = editableDocuments.getDocument(restoredSingleFileDraft.key);
          if (restoredDocument?.sourceSave?.enabled) {
            const remapped = applyEditedDocument(restoredDocument.currentText, restored);
            repaintHighlights(remapped);
            if (restoredDocument.currentText !== restoredDocument.diskBaseline) {
              setEditStats(computeEditStats(restoredDocument.diskBaseline, restoredDocument.currentText));
              if (window.innerWidth >= 768) {
                setRightSidebarTab('annotations');
                setIsPanelOpen(true);
              }
            }
            scheduleDraftSave();
            return;
          }
        }
        const activeRestoredDocument = editableDocuments.getActiveDocumentLive();
        const activeDraft = activeRestoredDocument?.sourceSave?.enabled && restoredDocumentKeys.includes(activeRestoredDocument.key)
          ? editedDocumentsForRestore.find((doc) => doc.key === activeRestoredDocument.key)
          : undefined;
        if (activeDraft && activeRestoredDocument) {
          const remapped = applyEditedDocument(activeRestoredDocument.currentText, restored);
          repaintHighlights(remapped);
          if (activeRestoredDocument.currentText !== activeRestoredDocument.diskBaseline) {
            setEditStats(computeEditStats(activeRestoredDocument.diskBaseline, activeRestoredDocument.currentText));
            if (window.innerWidth >= 768) {
              setRightSidebarTab('annotations');
              setIsPanelOpen(true);
            }
          }
          scheduleDraftSave();
          return;
        }
      }
    }

    // CRLF normalize is insurance against a hand-edited draft file — a \r
    // here would fabricate a whole-document diff against the LF baseline.
    const base = originalMarkdownRef.current;
    const edited = editedMarkdown !== null ? editedMarkdown.replace(/\r\n?/g, '\n') : null;
    // editStats/isEditingMarkdown guards are defensive: the restore dialog is
    // modal on load, so live edits can't exist yet — but if they ever do,
    // the user's current work wins over the draft.
    if (edited !== null && base !== null && edited !== base && editStats === null && !isEditingMarkdown) {
      editedMarkdownRef.current = edited;
      setEditorDiffersFromBaseline(false);
      setEditStats(computeEditStats(base, edited));
      if (window.innerWidth >= 768) {
        setRightSidebarTab('annotations');
        setIsPanelOpen(true);
      }
      const remapped = applyEditedDocument(edited, restored);
      repaintHighlights(remapped);
      scheduleDraftSave();
      return;
    }
    if (edited !== null && (editStats !== null || isEditingMarkdown)) {
      // Skipped, not silently dropped: the user started editing before the
      // (late) draft banner was answered. Their live work wins.
      toast('Draft edits were not restored', {
        description: 'You already have edits in this session — those take precedence.',
        duration: 5000,
      });
    }

    if (restored.length > 0) {
      setAnnotations(restored);
      // Apply highlights to DOM after a tick
      setTimeout(() => {
        viewerRef.current?.applySharedAnnotations(restored.filter(annotationOwnsHighlight));
      }, 100);
    }
    scheduleDraftSave();
  }, [annotationHistory, validateDraftSavedFileChanges, editStats, isEditingMarkdown, editableDocuments, activeEditableDocument, markdown, applyEditedDocument, repaintHighlights, scheduleDraftSave]);

  // Other documents' comments the recovered draft carried (plan review, a URL,
  // the last message: the server lists their copies, #1545). Each goes back
  // on its own document, never on the root: into the linked-document store,
  // so it counts, lists and exports at once and shows when the document is
  // opened; or, for the document open right now, into the live state.
  const restoreOtherDocuments = React.useCallback((documents: ReturnType<typeof restoreDraft>['documents']) => {
    if (documents.length === 0) return;
    const open = new Set(linkedDocHook.restoreStoredDocuments(documents));
    for (const doc of documents) {
      if (!open.has(doc.path)) continue;
      setAnnotations((prev) => {
        const held = new Set(prev.map((a) => a.id));
        const added = doc.annotations.filter((a) => !held.has(a.id));
        return added.length === 0 ? prev : [...prev, ...added];
      });
      setTimeout(() => {
        viewerRef.current?.clearAllHighlights();
        viewerRef.current?.applySharedAnnotations(annotationsRef.current.filter(annotationOwnsHighlight));
      }, 100);
      setGlobalAttachments((prev) => {
        const held = new Set(prev.map((g) => g.path));
        const added = doc.globalAttachments.filter((g) => !held.has(g.path));
        return added.length === 0 ? prev : [...prev, ...added];
      });
    }
    adoptRestoredDocumentCopies(documents);
  }, [linkedDocHook.restoreStoredDocuments, adoptRestoredDocumentCopies]);

  const handleRestoreDraft = React.useCallback(async () => {
    const draft = restoreDraft();
    await restoreRootDraft(draft);
    restoreOtherDocuments(draft.documents);
  }, [restoreDraft, restoreRootDraft, restoreOtherDocuments]);

  // Dismissing a recovered draft discards every document's comments it
  // offered, not only the root's.
  const handleDismissDraft = React.useCallback(() => {
    const offered = dismissDraft();
    if (offered.length > 0) discardDocumentCopies(offered.map((doc) => doc.path));
  }, [dismissDraft, discardDocumentCopies]);

  // The Viewer ↔ MarkdownEditor swap replaces the content of the scroll
  // container, and a real browser clamps that container to the top as the old
  // subtree leaves it. Carry the offset across the swap so toggling stays in
  // place (#1479); `scrollableEditSurface` decides where the offset lives —
  // desktop scrolls the document viewport, a bounded shell scrolls the editor.
  const editScrollRestoreRef = useRef<number | null>(null);
  const captureEditScroll = useCallback(() => {
    const editorScroller = markdownEditorHandleRef.current?.getContentDOM()?.parentElement ?? null;
    const viewport = usesDocumentScroll ? getDocumentScrollViewport() : mainViewportRef.current;
    const source = scrollableEditSurface(editorScroller, viewport, isEditingMarkdown);
    editScrollRestoreRef.current = source ? source.scrollTop : null;
  }, [isEditingMarkdown, usesDocumentScroll]);

  const handleEditToggle = useCallback(() => {
    annotateOpenViewSettledRef.current = true;
    captureEditScroll();
    if (isEditingMarkdown) {
      commitMarkdownEdits();
      return;
    }
    // Normalize CRLF before it becomes a baseline (e.g. share-imported content) —
    // CM6 emits \n-joined text, and a CRLF baseline would fabricate a full diff.
    const normalized = displayedMarkdown.includes('\r') ? displayedMarkdown.replace(/\r\n?/g, '\n') : displayedMarkdown;
    if (normalized !== displayedMarkdown) {
      if (activeEditableDocument?.sourceSave?.enabled) {
        editableDocuments.updateActiveText(normalized, { forceNotify: true });
      } else {
        setMarkdown(normalized);
      }
    }
    // Safety net for paths that loaded content without setting the baseline.
    if (originalMarkdownRef.current === null) originalMarkdownRef.current = normalized;
    const base = originalMarkdownRef.current;
    editSessionBaseRef.current = normalized;
    if (activeEditableDocument?.sourceSave?.enabled) {
      editableDocuments.beginEdit(normalized);
    }
    setEditorDirty(false);
    setEditorDiffersFromBaseline(
      activeEditableDocument?.sourceSave?.enabled
        ? normalized !== activeEditableDocument.diskBaseline
        : base !== null && normalized !== base
    );
    setIsEditingMarkdown(true);
  }, [activeEditableDocument, displayedMarkdown, editableDocuments, isEditingMarkdown, commitMarkdownEdits, captureEditScroll]);
  handleEditToggleRef.current = handleEditToggle;

  // Open the annotate session in its configured view (config.json
  // `annotateView`), once. A view the toolbar does not offer here falls back
  // to today's default; Edit also waits for the saved-draft lookup and stays
  // off when a draft is offered, so restoring it is never refused.
  useEffect(() => {
    if (annotateOpenViewSettledRef.current || isLoading || !isApiMode) return;
    if (configuredAnnotateView === 'edit' && !draftChecked) return;
    annotateOpenViewSettledRef.current = true;
    const view = resolveAnnotateOpenView(configuredAnnotateView, {
      toolbarShown: annotateMode && !isCompactTouchLayout && !isPlanDiffActive && !archive.archiveMode && !isHtmlSurface
        && !goalSetupMode && !(annotateSource === 'folder' && !markdown && !linkedDocHook.isActive),
      canUseWideMode,
      canEditMarkdown,
    });
    if (view === 'edit' && draftBanner) return;
    // Applied on the next render, after the initial sidebar effect's own
    // update, so leaving the view restores the layout the session opened with.
    if (view) setPendingAnnotateOpenView(view);
  }, [annotateMode, annotateSource, archive.archiveMode, canEditMarkdown, canUseWideMode, configuredAnnotateView, draftBanner, draftChecked, goalSetupMode, isApiMode, isCompactTouchLayout, isHtmlSurface, isLoading, isPlanDiffActive, linkedDocHook.isActive, markdown]);
  useEffect(() => {
    if (!pendingAnnotateOpenView) return;
    setPendingAnnotateOpenView(null);
    if (wideModeType !== null || isEditingMarkdown) return;
    if (pendingAnnotateOpenView === 'edit') handleEditToggle();
    else enterViewMode(pendingAnnotateOpenView);
  }, [enterViewMode, handleEditToggle, isEditingMarkdown, pendingAnnotateOpenView, wideModeType]);

  // Restore after the swap has committed. Two timing facts decide the shape:
  // the editor publishes its handle, and establishes its height, in its own
  // effects — the surface comes up short for one frame, so a single write
  // clamps to the top; and either surface can be the scroller depending on the
  // shell. Write both (the one that cannot scroll clamps to a no-op) now and
  // again once CodeMirror has measured.
  useEffect(() => {
    const target = editScrollRestoreRef.current;
    if (target === null) return;
    editScrollRestoreRef.current = null;
    const viewport = usesDocumentScroll ? getDocumentScrollViewport() : mainViewportRef.current;
    const apply = () => {
      const editorScroller = markdownEditorHandleRef.current?.getContentDOM()?.parentElement ?? null;
      if (viewport) viewport.scrollTop = target;
      if (editorScroller) editorScroller.scrollTop = target;
    };
    apply();
    const frame = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(frame);
  }, [isEditingMarkdown, usesDocumentScroll]);

  // Live dirty tracking for the open editor session. String compare per
  // keystroke is fine at plan sizes; setState bails out on unchanged values.
  const handleEditorChange = useCallback((md: string) => {
    setEditorDirty(md !== editSessionBaseRef.current);
    if (activeEditableDocument?.sourceSave?.enabled) {
      editableDocuments.updateActiveText(md);
      setEditorDiffersFromBaseline(md !== activeEditableDocument.diskBaseline);
    } else {
      const base = originalMarkdownRef.current;
      setEditorDiffersFromBaseline(base !== null && md !== base);
    }
    // Mid-edit keystrokes persist too — a crash loses at most the debounce
    // window. The hook reads the live buffer via getDraftEditedMarkdown.
    if (agentTerminalDeliveryRef.current) {
      setAgentFeedbackRevision((version) => version + 1);
    }
    scheduleDraftSave();
  }, [activeEditableDocument, editableDocuments, scheduleDraftSave]);

  const unsavedEditableDocuments = useMemo(
    () => editableDocuments.getUnsavedDocuments(),
    [editableDocuments, editableDocuments.version],
  );
  const savedFileChanges = useMemo(
    () => editableDocuments.getSavedFileChanges(),
    [editableDocuments, editableDocuments.version],
  );
  const openSourceDocuments = useMemo(
    () => editableDocuments.getSourceDocuments(),
    [editableDocuments, editableDocuments.version],
  );
  const savedFileChangesForValidation = useMemo(() => {
    const sourceByKey = new Map(openSourceDocuments.map((doc) => [doc.key, doc.sourceSave]));
    return savedFileChanges
      .map((change): SavedFileChangeDraftData | null => {
        const sourceSave = sourceByKey.get(change.key);
        return sourceSave ? { ...change, sourceSave } : null;
      })
      .filter((change): change is SavedFileChangeDraftData => change !== null);
  }, [openSourceDocuments, savedFileChanges]);
  const activeSourceSave = activeEditableDocument?.sourceSave?.enabled
    ? activeEditableDocument.sourceSave
    : null;

  // Save-button display is driven by the editableDocuments state machine — one
  // source of truth for dirty/saving/saved, rather than a parallel flag.
  const activeSaveStatus = activeEditableDocument?.saveStatus;
  const hasUnsavedDiskChanges =
    activeSaveStatus === 'dirty' || activeSaveStatus === 'conflict' || activeSaveStatus === 'error' || activeSaveStatus === 'missing';
  // Emphasize the Save control (dot + primary text) whenever there is work to
  // persist or a save is in flight — one predicate drives both so they can't diverge.
  const emphasizeSave = hasUnsavedDiskChanges || activeSaveStatus === 'saving';
  // A rejected save (disk conflict or write error) — surfaced as a destructive
  // dot/label so it reads as "save failed, retry" rather than ordinary unsaved.
  const saveFailed = activeSaveStatus === 'conflict' || activeSaveStatus === 'error';
  const activeSourceBufferDirty =
    activeEditableDocument?.sourceSave?.enabled === true &&
    activeEditableDocument.currentText !== activeEditableDocument.diskBaseline;
  const canOverwriteDiskConflict =
    activeEditableDocument?.sourceSave?.enabled === true &&
    !!activeEditableDocument.diskConflict &&
    activeEditableDocument.currentText !== activeEditableDocument.diskConflict.text;

  // Editing exit control: a source-backed session with unsaved edits gets a
  // two-step "Cancel" (discard + exit). Plan mode and clean source sessions keep
  // the plain "Done" (commit edits + exit), so plan-mode keep behavior is unchanged.
  const cancelMode = isEditingMarkdown && !!activeSourceSave && (
    activeSourceBufferDirty ||
    activeSaveStatus === 'conflict' ||
    activeSaveStatus === 'error'
  );
  const handleEditExitClick = useCallback(() => {
    if (!isEditingMarkdown) { handleEditToggle(); return; }      // enter edit mode
    if (cancelMode) {                                            // discard flow (two-step)
      if (confirmCancelEdits) { setConfirmCancelEdits(false); handleDiscardEdits(); }
      else setConfirmCancelEdits(true);
      return;
    }
    handleEditToggle();                                          // commit edits + exit
  }, [isEditingMarkdown, cancelMode, confirmCancelEdits, handleEditToggle, handleDiscardEdits]);
  // Mod+E while the editor owns focus. The chrome-shortcut guard deliberately
  // stands down inside the editor (contenteditable target + open edit session),
  // so the exit gets its own listener rather than weakening that guard. It
  // mirrors the card's `Done` exactly, including the two-step `Cancel →
  // Discard` refusal: with unsaved source-backed changes the chord is a no-op,
  // never a silent discard.
  //
  // NOTE: mounting atomic-editor's `selectionToolbar()` on this CodeMirror
  // instance would dead-key this chord — that extension claims Mod-e and
  // preventDefaults it before the event ever bubbles out to this listener.
  useEffect(() => {
    if (!isEditingMarkdown) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'e' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      // Native text fields keep Mod+E (macOS "use selection for find", etc.):
      // only serve the chord from CodeMirror's contenteditable or the chrome.
      // CodeMirror's content DOM is contenteditable, never INPUT/TEXTAREA, so
      // this cannot break the exit-from-editor path.
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.closest('.cm-editor')
      ) return;
      if (chromeShortcutBlocked(event)) return;
      event.preventDefault();
      if (cancelMode) return;
      handleEditToggle();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEditingMarkdown, cancelMode, chromeShortcutBlocked, handleEditToggle]);
  // Drop the discard confirmation once it no longer applies — exited the editor,
  // or the doc went clean (e.g. the user saved).
  useEffect(() => {
    if (!cancelMode && confirmCancelEdits) setConfirmCancelEdits(false);
  }, [cancelMode, confirmCancelEdits]);
  // Each file owns its edit state: switching the active file (folder mode keeps
  // the editor open across files) starts the discard confirmation fresh, so an
  // armed "Discard?" on one file can never drop another file's edits on first click.
  useEffect(() => {
    setConfirmCancelEdits(false);
  }, [activeEditableDocument?.key]);

  const hasUnsavedSourceFileBuffers = unsavedEditableDocuments.length > 0;

  // True when the feedback payload carries unsaved direct edits. Source-backed
  // file buffers are ordinary dirty editor state; they only become review
  // context once saved to disk and tracked through savedFileChanges.
  const hasDirectEdits =
    !activeSourceSave &&
    !hasUnsavedSourceFileBuffers &&
    (isEditingMarkdown ? editorDiffersFromBaseline : editedMarkdownRef.current !== null);
  const hasSavedFileChanges = savedFileChanges.length > 0;
  const hasFeedbackContent = hasAnyAnnotations || hasDirectEdits || hasSavedFileChanges;
  // Answers to `:::question` blocks in the open document. Plan review labels
  // its primary "Send answers" when they are the only feedback.
  const questionAnswerCount = useMemo(() => countQuestionAnswers([feedbackAllAnnotations]), [feedbackAllAnnotations]);
  const answersOnlyFeedback = !annotateMode && isAnswersOnlyFeedback({
    answerCount: questionAnswerCount,
    feedbackCount: feedbackAnnotationCount,
    hasDirectEdits,
    hasSavedFileChanges,
  });
  const feedbackLoss = describeFeedbackLoss(feedbackAnnotationCount, hasDirectEdits, questionAnswerCount);

  // The Questions panel section and the header "N/M answered" chip. Empty
  // (no question, no answer) means neither renders.
  const questionRows = useMemo(
    () => (isHtmlSurface ? [] : buildQuestionPanelRows(blocks, viewerAnnotations)),
    [blocks, isHtmlSurface, viewerAnnotations],
  );
  const questionProgressState = useMemo(() => questionProgress(questionRows), [questionRows]);
  const lastQuestionJumpRef = useRef<string | null>(null);
  const jumpToQuestion = useCallback((key: string) => {
    lastQuestionJumpRef.current = key;
    if (isCompactAnnotationsOpen) {
      closeCompactPlanSurface(false);
      requestAnimationFrame(() => { focusQuestionCard(key); });
      return;
    }
    if (focusQuestionCard(key)) return;
    // The cards are not drawn in the plan diff view: leave it, then jump.
    if (isPlanDiffActive) {
      setIsPlanDiffActive(false);
      requestAnimationFrame(() => { focusQuestionCard(key); });
    }
  }, [closeCompactPlanSurface, isCompactAnnotationsOpen, isPlanDiffActive]);
  const handleQuestionChipJump = useCallback(() => {
    const last = lastQuestionJumpRef.current;
    const skipped = questionRows.filter((row) => !row.orphaned && row.status === 'skipped');
    const key = nextOpenQuestionKey(questionRows, last)
      // Nothing open: step through the skipped ones instead, wrapping.
      ?? skipped[(skipped.findIndex((row) => row.key === last) + 1) % Math.max(skipped.length, 1)]?.key
      ?? null;
    if (key) jumpToQuestion(key);
  }, [jumpToQuestion, questionRows]);
  const handleSelectQuestionRow = useCallback((row: QuestionPanelRow) => {
    if (!row.orphaned) jumpToQuestion(row.key);
  }, [jumpToQuestion]);
  const headerQuestionProgress = questionProgressState.total > 0
    ? {
        ...questionProgressState,
        hasOpen: nextOpenQuestionKey(questionRows) !== null,
        onJump: handleQuestionChipJump,
      }
    : undefined;
  const hasUnsentFeedback = feedbackAnnotationCount > 0 || hasDirectEdits;
  const hasOnlySavedFileChanges = hasSavedFileChanges && !hasUnsentFeedback;
  const savedFileChangesLabel = savedFileChanges.length === 1 ? 'saved file change' : 'saved file changes';
  const savedFileChangesVerb = savedFileChanges.length === 1 ? 'is' : 'are';
  const savedFileChangesPronoun = savedFileChanges.length === 1 ? 'it' : 'them';
  const savedFileChangesOnDiskMessage = <>Your {savedFileChangesLabel} {savedFileChangesVerb} already on disk.</>;
  // The plan decision control's confirm when saved file changes are the only
  // feedback: approving loses nothing, the agent just isn't told (the words of
  // the retired "Feedback Won't Be Sent" dialog's saved-files case).
  const savedFileAwarenessOnlyText = `Your ${savedFileChangesLabel} ${savedFileChangesVerb} already on disk. The agent won't be told about ${savedFileChangesPronoun}.`;
  const savedFileAwarenessMixedMessage = hasSavedFileChanges
    ? <> Your {savedFileChangesLabel} will stay on disk, but the agent won't be told about {savedFileChangesPronoun}.</>
    : null;

  // Pinned "Direct edits" card data for the annotation sidebar. Source-backed
  // documents show saved-to-disk changes only; dirty buffers stay in the editor
  // and file tree until the user explicitly saves.
  const directEditsPanelInfo = useMemo(() => {
    if (savedFileChanges.length > 0) {
      return buildSavedFileChangePanelItems(savedFileChanges);
    }

    if (activeEditableDocument?.sourceSave?.enabled) return null;
    if (!editStats) return null;
    const base = originalMarkdownRef.current;
    const edited = editedMarkdownRef.current;
    if (base === null || edited === null) return null;
    return [buildPlanEditPanelItem(base, edited)];
  }, [activeEditableDocument, editStats, savedFileChanges]);

  // "Direct Edits" feedback section: unified diff of user edits vs the
  // as-submitted baseline. getEditedMarkdown owns the read discipline.
  const buildEditsSection = useCallback((): string => {
    if (activeSourceSave || hasUnsavedSourceFileBuffers) return '';
    const base = originalMarkdownRef.current;
    return buildDirectEditsSection(base, getEditedMarkdown(), sourceConverted);
  }, [activeSourceSave, getEditedMarkdown, hasUnsavedSourceFileBuffers, sourceConverted]);

  const buildSavedChangesSection = useCallback((changes = savedFileChanges): string => {
    return buildSavedFileChangesSection(
      changes.map((change) => ({
        path: change.path,
        basename: change.basename,
        beforeText: change.beforeText,
        afterText: change.afterText,
      })),
    );
  }, [savedFileChanges]);

  const getCurrentFeedbackPayload = useCallback((
    checkedSavedFileChanges = savedFileChanges,
    options?: {
      /** Discard flow: every annotation source is dropped, so the builder
       *  emits the legacy zero payload (plus any direct-edit sections). */
      discardAnnotations?: boolean;
      /** Positive-finish framing for the non-gated discard (spec §3.1). */
      approvalFraming?: boolean;
      /** For the person (export, copy, download): the review loop's sent comments too. */
      withSent?: boolean;
    },
  ): string => {
    const discard = options?.discardAnnotations === true;
    const sections = getFeedbackSections(options?.withSent === true);
    return buildCompleteAnnotateFeedback({
      blocks: sections.blocks,
      annotations: discard ? [] : sections.annotations,
      globalAttachments: discard ? [] : sections.globalAttachments,
      linkedDocuments: discard ? new Map() : sections.linkedDocuments,
      linkedDocumentsHeading: sections.linkedDocumentsHeading,
      editorAnnotations: discard ? [] : editorAnnotations,
      codeAnnotations: discard ? [] : codeAnnotations,
      title: annotateSource === 'message'
        ? 'Message Feedback'
        : bundleFiles
          ? 'Review Feedback'
          : annotateSource === 'folder'
            ? 'Folder Feedback'
            : annotateSource === 'file'
              ? 'File Feedback'
              : 'Plan Feedback',
      subject: annotateSource ?? 'plan',
      sourceConverted: sections.sourceConverted,
      directEditsSection: buildEditsSection(),
      savedFileChangesSection: buildSavedChangesSection(checkedSavedFileChanges),
      ...(messageMultiSelectMode && !discard
        ? { messageEntries: buildFeedbackMessageEntries(options?.withSent === true) }
        : {}),
      ...(options?.approvalFraming ? { approvalFraming: true } : {}),
    });
  }, [
    annotateSource,
    bundleFiles,
    buildEditsSection,
    buildFeedbackMessageEntries,
    buildSavedChangesSection,
    codeAnnotations,
    editorAnnotations,
    getFeedbackSections,
    messageMultiSelectMode,
    savedFileChanges,
  ]);

  // The submit body's `annotations`: every document's (and, in multi-message
  // annotate-last, every message's) comments — the same set the feedback text
  // exports, so host counts and the feedback archive match it.
  const getSubmittedAnnotations = useCallback(() => collectSubmittedAnnotations(
    getFeedbackSections(),
    messageMultiSelectMode ? buildFeedbackMessageEntries() : undefined,
  ), [getFeedbackSections, messageMultiSelectMode, buildFeedbackMessageEntries]);

  const withDraftGeneration = useCallback((path: string): string => {
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}draftGeneration=${getDraftGeneration()}`;
  }, [getDraftGeneration]);

  const validateSavedFileChangesBeforeSubmit = useCallback(async (): Promise<SavedFileChangeDraftData[] | null> => {
    if (savedFileChangesForValidation.length === 0) return [];
    const result = await validateSavedFileChanges(savedFileChangesForValidation, resolveSavedFileChangeSource);
    const stale = result.dropped.filter((entry) => entry.reason === 'changed' || entry.reason === 'missing');

    if (stale.length > 0) {
      editableDocuments.clearSavedFileChanges(stale.map((entry) => entry.change.key));
      scheduleDraftSave();
      toast.error('Saved edits changed on disk', {
        description: 'Plannotator removed the stale edit context. Nothing was sent.',
      });
      return null;
    }

    if (result.unverified.length > 0) {
      toast.error('Saved edits could not be verified', {
        description: 'Check the file tree and try sending feedback again.',
      });
      return null;
    }

    return result.valid;
  }, [editableDocuments, resolveSavedFileChangeSource, savedFileChangesForValidation, scheduleDraftSave]);

  const sourceReconcileSeqRef = useRef<Map<string, number>>(new Map());

  // An agent's edit to the open file becomes a version once the file settles
  // (#2037), so the +N/-M badge and the Version Browser show that edit in this
  // session. Only where the server advertises it (`liveVersions`: history on,
  // a Markdown/text file), which also covers a file that was empty at open
  // and so has no version yet: its first text becomes version 1.
  const liveVersion = useLiveAnnotateVersion({
    enabled: annotateMode && liveVersionsSupported && !submitted && !archive.archiveMode,
    onSaved: useCallback((saved: LiveAnnotateVersion) => {
      setPreviousPlan(saved.previousPlan);
      setVersionInfo(saved.versionInfo);
      setLiveSavedVersion(saved.versionInfo.version);
    }, []),
  });
  const scheduleLiveVersion = liveVersion.schedule;
  // Every path that puts the session's own file's disk text on screen (the
  // watcher's reload, "Reload from disk", a save that found the file changed)
  // asks for the version through the same settle timer and hash rule.
  const noteRootDiskText = useCallback((record: { key: string; sourceSave?: SourceSaveCapability | null } | null | undefined) => {
    if (!record || record.key !== rootSourceKeyRef.current || !record.sourceSave?.enabled) return;
    scheduleLiveVersion(record.sourceSave.hash);
  }, [scheduleLiveVersion]);

  const reconcileOpenSourceDocuments = useCallback(async (changedDir?: string) => {
    const activeKey = editableDocuments.getActiveKey();
    if (isEditingMarkdownRef.current && activeKey) {
      const live = markdownEditorHandleRef.current?.getMarkdown();
      if (live != null) editableDocuments.updateActiveText(live, { forceNotify: true });
    }

    const handleReconcileEvent = (event: SourceDocumentReconcileEvent) => {
      const { result } = event;
      if (event.type === 'file-missing') {
        if (!result.alreadyMissing && result.record.key === editableDocuments.getActiveKey()) {
          setEditorDiffersFromBaseline(result.record.currentText !== result.record.diskBaseline);
          if (isEditingMarkdownRef.current) {
            setEditorDirty(result.record.currentText !== editSessionBaseRef.current);
            setEditStats(
              result.record.currentText !== result.record.diskBaseline
                ? computeEditStats(result.record.diskBaseline, result.record.currentText)
                : null,
            );
          }
          toast('File no longer exists on disk', {
            description: `Save ${result.record.basename} to recreate it.`,
            duration: 5000,
          });
        }
        return;
      }

      if (event.type === 'clean-updated') {
        noteRootDiskText(result.record);
        if (result.record.key === editableDocuments.getActiveKey()) {
          const remapped = applyEditedDocument(result.record.currentText);
          repaintHighlights(remapped);
          editSessionBaseRef.current = result.record.currentText;
          setEditorDirty(false);
          setEditorDiffersFromBaseline(false);
          setEditStats(null);
        }
        if (result.clearedSavedChange) {
          toast('File updated from disk', {
            description: `${result.record.basename} changed outside Plannotator, so its old Edits card was cleared.`,
          });
        }
      } else if (event.type === 'conflict') {
        if (result.record.key === editableDocuments.getActiveKey()) {
          setEditorDirty(true);
          setEditorDiffersFromBaseline(true);
          setEditStats(computeEditStats(result.record.diskBaseline, result.record.currentText));
          toast.error('File changed on disk', {
            description: 'Choose whether to overwrite disk or reload the file.',
          });
        }
      }
    };

    const changed = await reconcileSourceDocuments({
      changedDir,
      documents: editableDocuments.getSourceDocuments(),
      sequenceByKey: sourceReconcileSeqRef.current,
      getDocument: editableDocuments.getDocument,
      fetchSnapshot: fetchSourceDocumentSnapshot,
      markFileMissing: editableDocuments.markFileMissing,
      reconcileDiskSnapshot: editableDocuments.reconcileDiskSnapshot,
      onEvent: handleReconcileEvent,
    });
    if (changed) scheduleDraftSave();
  }, [applyEditedDocument, editableDocuments, repaintHighlights, noteRootDiskText, scheduleDraftSave]);
  const reconcileOpenSourceDocumentsRef = useRef(reconcileOpenSourceDocuments);
  useEffect(() => {
    reconcileOpenSourceDocumentsRef.current = reconcileOpenSourceDocuments;
  }, [reconcileOpenSourceDocuments]);

  const sourceWatchSubscription = useMemo(
    () => buildSourceWatchSubscription(openSourceDocuments.map((doc) => doc.sourceSave.path)),
    [openSourceDocuments],
  );

  useEffect(() => {
    if (!sourceWatchSubscription.key || typeof EventSource === 'undefined') return;

    const dirs = sourceWatchSubscription.dirs;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const source = new SharedEventSource(`/api/reference/files/stream?${sourceWatchSubscription.query}`);

    const schedule = (dir?: string) => {
      const key = dir ?? '*';
      const existing = timers.get(key);
      if (existing) clearTimeout(existing);
      timers.set(key, setTimeout(() => {
        timers.delete(key);
        void reconcileOpenSourceDocumentsRef.current(dir);
      }, 120));
    };

    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { type?: string; dirPath?: string };
        const dir = typeof data.dirPath === 'string' && dirs.includes(data.dirPath) ? data.dirPath : undefined;
        if (data.type === 'ready') {
          schedule(dir);
          return;
        }
        if (data.type !== 'changed') return;
        schedule(dir);
      } catch {
        return;
      }
    };

    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      source.close();
    };
  }, [sourceWatchSubscription.key]);

  const handleTaterModeChange = useCallback((enabled: boolean) => {
    configStore.set('taterMode', enabled);
  }, []);

  const handleEditorModeChange = (mode: EditorMode) => {
    setEditorMode(mode);
    saveEditorMode(mode);
  };

  const handleInputMethodChange = (method: InputMethod) => {
    // HTML and live-app surfaces pin the viewer to pinpoint (drag-selection
    // commenting is simultaneously live there, so there is nothing to
    // switch): the toolstrip is not rendered and the Alt shortcut must not
    // flip state the surface ignores or write the html cookie.
    if (liveApp || isHtmlSurface) return;
    if (isCompactTouchLayout) {
      setCompactInputMethod(method);
      return;
    }
    setInputMethod(method);
    // Only the markdown surface reaches here (HTML returned above). Its choice
    // goes through the config registry, so it syncs to config.json's
    // displayOptions.inputMethod; the cookie is the same one utils/inputMethod reads.
    configStore.set('inputMethod', method);
  };

  // Raw-HTML surfaces resolve their own input-method preference (default:
  // Pinpoint — see utils/inputMethod.ts for the persistence decision). Applied
  // whenever the surface flips (session load or linked-doc navigation), so a
  // markdown-era "drag" cookie never suppresses the HTML default.
  const prevSurfaceRef = useRef(isHtmlSurface);
  useEffect(() => {
    if (prevSurfaceRef.current === isHtmlSurface) return;
    prevSurfaceRef.current = isHtmlSurface;
    const method = isHtmlSurface ? getInputMethod('html') : configStore.get('inputMethod');
    setInputMethod(method);
    setCompactInputMethod(method);
  }, [isHtmlSurface]);

  // The markdown selection mode can arrive from config.json after mount:
  // configStore.init() runs once /api/plan answers, after the initial state was
  // taken from the cookie. Apply the stored value when it changes (not on
  // mount, where the cookie read above already decided).
  const storedInputMethod = useConfigValue('inputMethod');
  const prevStoredInputMethodRef = useRef(storedInputMethod);
  useEffect(() => {
    if (prevStoredInputMethodRef.current === storedInputMethod) return;
    prevStoredInputMethodRef.current = storedInputMethod;
    if (isHtmlSurface || liveApp) return;
    setInputMethod(storedInputMethod);
    setCompactInputMethod(storedInputMethod);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a stored-value change applies; a surface flip is handled above
  }, [storedInputMethod]);

  // Alt/Option key: hold to temporarily switch, double-tap to toggle
  useInputMethodSwitch(effectiveInputMethod, handleInputMethodChange);

  // Gates both the toolstrip's own render and its shortcuts, so a mode can never
  // change with no visible pill to report it. HTML/live surfaces have no
  // toolstrip at all: they are comment-only with pinpoint + drag both live,
  // so there is no input method or annotation mode left to switch.
  const toolstripVisible = useMemo(
    () =>
      // A diagram document is excluded with HTML: its single block is
      // `annotation-exclude`, so there is no text to drag-select and the
      // Select/Markup input-method strip would be dead chrome over a diagram.
      !goalSetupMode && !isPlanDiffActive && !archive.archiveMode && !isEditingMarkdown && !isHtmlSurface
      && diagramDocumentKind === null
      && (!isCompactTouchLayout || !(annotateSource === 'folder' && !markdown && !linkedDocHook.isActive)),
    [
      annotateSource,
      archive.archiveMode,
      diagramDocumentKind,
      goalSetupMode,
      isHtmlSurface,
      isCompactTouchLayout,
      isEditingMarkdown,
      isPlanDiffActive,
      linkedDocHook.isActive,
      markdown,
    ],
  );

  const canHandleAnnotationModeShortcut = useCallback(
    (event: KeyboardEvent) => toolstripVisible && canHandleDocumentChromeShortcut(event),
    [canHandleDocumentChromeShortcut, toolstripVisible],
  );

  // Interact/Annotate toggle (Mod+Shift+A) and Show/Hide tools (Mod+Shift+X)
  // — HTML and live-app surfaces only. The bridge mirrors both chords inside
  // the iframe and forwards them, so this parent-side registration covers
  // focus living in the editor chrome. The tools chord is NOT gated on
  // documentReadOnly: the eye renders on read-only documents too.
  useHtmlAnnotateShortcuts({
    handlers: {
      toggleAnnotateMode: {
        when: (event) => isHtmlSurface && !documentReadOnly && canHandleDocumentChromeShortcut(event),
        handle: handleHtmlAnnotateToggle,
      },
      toggleTools: {
        when: (event) => isHtmlSurface && canHandleDocumentChromeShortcut(event),
        handle: handleHtmlToolsToggle,
      },
    },
  });

  useAnnotationModeShortcuts({
    handlers: {
      selectMarkupMode: { when: canHandleAnnotationModeShortcut, handle: () => handleEditorModeChange('selection') },
      selectCommentMode: { when: canHandleAnnotationModeShortcut, handle: () => handleEditorModeChange('comment') },
      selectRedlineMode: { when: canHandleAnnotationModeShortcut, handle: () => handleEditorModeChange('redline') },
      selectQuickLabelMode: { when: canHandleAnnotationModeShortcut, handle: () => handleEditorModeChange('quickLabel') },
    },
  });

  // Check if we're in API mode (served from Bun hook server)
  // Skip if we loaded from a shared URL
  useEffect(() => {
    if (isLoadingShared) return; // Wait for share check to complete
    if (isSharedSession) return; // Already loaded from share

    fetch('/api/plan')
      .then(res => {
        if (!res.ok) throw new Error('Not in API mode');
        return res.json();
      })
      .then((data: { plan: string; origin?: Origin; mode?: 'annotate' | 'annotate-last' | 'annotate-folder' | 'annotate-app' | 'annotate-bundle' | 'archive' | 'goal-setup'; bundle?: unknown; goalSetup?: GoalSetupBundle; filePath?: string; appUrl?: string; targetUrl?: string; liveToken?: string; sourceInfo?: string; title?: string; sourceConverted?: boolean; sourceSave?: SourceSaveCapability; gate?: boolean; approvalNotesSupported?: boolean; clientLease?: AnnotateClientLeaseConfig; renderAs?: DocumentRenderAs; rawHtml?: string; shareHtml?: string; diffHtml?: string; convertHtml?: boolean; sharingEnabled?: boolean; shareBaseUrl?: string; pasteApiUrl?: string; repoInfo?: { display: string; branch?: string; host?: string }; previousPlan?: string | null; versionInfo?: { version: number; totalVersions: number; project: string }; liveVersions?: boolean; planRevision?: number; serverSession?: string; archivePlans?: ArchivedPlan[]; projectRoot?: string; planDir?: string; planPath?: string; planFilePath?: string; isWSL?: boolean; notion?: boolean; markdownExtensions?: string[]; documentDrafts?: boolean; serverConfig?: { displayName?: string; gitUser?: string; annotateView?: unknown; autoUpdate?: boolean; autoUpdateEnv?: boolean; updateCheck?: boolean; updateCheckEnv?: boolean }; autoUpdateNotice?: unknown; updateAvailable?: unknown; updateCheckFailing?: unknown; autoUpdateSupported?: boolean; autoUpdateActive?: boolean; recentMessages?: PickerMessage[]; hostMessages?: unknown; agentTerminal?: AgentTerminalCapability; feedbackTemplates?: AnnotateFeedbackTemplates }) => {
        // Initialize config store with server-provided values (config file > cookie > default)
        configStore.init(data.serverConfig);
        // Save to Notion: offered only when the server has NOTION_TOKEN and the session is local.
        setNotionAvailable(data.notion === true);
        // Stale-tab guard: every decision echoes this server's nonce.
        adoptServerSession(data.serverSession);
        // Extra extensions the user registered as markdown (#1307) — the
        // renderer needs them to treat links to sibling `.livemd`-style docs
        // as openable local documents rather than external links.
        setExtraMarkdownExtensions(data.markdownExtensions);
        // Session-level force-markdown preference (--markdown); threaded into folder/linked
        // /api/doc requests so on-demand HTML files convert too.
        setConvertHtml(data.convertHtml ?? false);
        setAISessionEnabled(data.mode !== 'archive' && data.mode !== 'goal-setup');
        // gitUser drives the "Use git name" button in Settings; stays undefined (button hidden) when unavailable
        setGitUser(data.serverConfig?.gitUser);
        // Only the compiled CLI running the installer-managed binary offers the
        // toggle; OpenCode, Pi and dev runs send no autoUpdateSupported.
        setAutoUpdateSetting(data.autoUpdateSupported === true && typeof data.serverConfig?.autoUpdate === 'boolean' ? { env: data.serverConfig.autoUpdateEnv } : undefined);
        agentTool.adopt(data.serverConfig);
        setAutoUpdateActive(data.autoUpdateActive === true);
        setAutoUpdateNotice(parseAutoUpdateNotice(data.autoUpdateNotice));
        setUpdateAdvert(parseUpdateAdvert(data.updateAvailable));
        setUpdateCheckFailing(parseUpdateCheckFailing(data.updateCheckFailing));
        updateCheckSetting.adopt(data.serverConfig as Record<string, unknown> | undefined);
        cookieHostSetting.adopt(data.serverConfig as Record<string, unknown> | undefined);
        if (data.mode === 'goal-setup' && data.goalSetup) {
          setGoalSetupBundle(data.goalSetup);
          setMarkdown('');
          setSharingEnabled(false);
        } else if (data.mode === 'archive') {
          // Archive mode: show first archived plan or clear demo content
          setMarkdown(data.plan || '');
          if (data.archivePlans) archive.init(data.archivePlans);
          archive.fetchPlans();
          setSharingEnabled(false);
          sidebar.open('archive');
        } else if (data.mode === 'annotate-app' && data.appUrl && data.liveToken) {
          // Live app annotation: full-viewport live surface on the loopback
          // proxy origin. No rawHtml, no version fields, no sharing.
          setRenderAs('html');
          setMarkdown('');
          setLiveApp({
            appUrl: data.appUrl,
            origin: new URL(data.appUrl).origin,
            token: data.liveToken,
            targetUrl: data.targetUrl,
          });
        } else if (data.renderAs === 'html' && data.rawHtml) {
          setRenderAs('html');
          setRawHtml(data.rawHtml);
          setShareHtml(data.shareHtml ?? '');
          setHtmlDiffHtml(data.diffHtml ?? null);
          setMarkdown('');
        } else if (isDiagramRenderKind(data.renderAs) && typeof data.plan === 'string') {
          // Whole-file diagram source: the body is the file's raw text and the
          // `blocks` memo turns it into one diagram block. No source editor
          // (canEditMarkdown excludes diagram surfaces), so no editable
          // document is opened here.
          setRenderAs(data.renderAs);
          const diagramSource = data.plan.replace(/\r\n?/g, '\n');
          setMarkdown(diagramSource);
          originalMarkdownRef.current = diagramSource;
        } else if (data.mode === 'annotate-folder' || data.mode === 'annotate-bundle') {
          // Folder annotation mode: clear demo content, let user pick a file.
          // A bundle opens its first file once loaded (see the effect below).
          setMarkdown('');
        } else if (typeof data.plan === 'string') {
          // An .adoc file renders through the AsciiDoc block parser, and a
          // config or data file (.toml, .yaml, …) as one code block.
          if (data.renderAs === 'asciidoc' || data.renderAs === 'code') setRenderAs(data.renderAs);
          // CM6 joins lines with \n; CRLF input would make an untouched
          // edit round-trip fabricate a whole-document diff. Normalize once.
          const normalizedPlan = data.plan.replace(/\r\n?/g, '\n');
          setMarkdown(normalizedPlan);
          originalMarkdownRef.current = normalizedPlan;
          if (data.mode === 'annotate' && data.sourceSave?.enabled) {
            const key = editableDocumentKey(data.sourceSave, `file:${data.sourceSave.path}`);
            editableDocuments.openDocument({ key, text: normalizedPlan, sourceSave: data.sourceSave });
            rootSourceKeyRef.current = key;
            setLiveVersionsSupported(data.liveVersions === true);
          }
        }
        setIsApiMode(true);
        // A bundle is a folder session over an explicit, ordered list.
        const bundle = data.mode === 'annotate-bundle' ? parseAnnotateBundle(data.bundle) : null;
        const folderLike = data.mode === 'annotate-folder' || data.mode === 'annotate-bundle';
        setBundleFiles(bundle);
        // Whether this host delivers notes sent with an approval: annotate's
        // gate and, since #1057, plan review (both plan servers advertise it).
        // Absent (an older server) reads as false.
        setApprovalNotesSupported(data.approvalNotesSupported === true);
        if (data.mode === 'annotate' || data.mode === 'annotate-last' || folderLike || data.mode === 'annotate-app') {
          setAnnotateMode(true);
          setAnnotateSource(data.mode === 'annotate-last' ? 'message' : folderLike ? 'folder' : 'file');
          setHtmlAnnotateArmed(configStore.get('htmlAnnotateOnStartup'));
          setConfiguredAnnotateView(parseAnnotateOpenView(data.serverConfig?.annotateView));
          setGate(data.gate ?? false);
          setClientLease(data.clientLease ?? null);
        }
        if (folderLike) {
          sidebar.open('files');
        }
        if (data.mode === 'annotate-last' && data.recentMessages && data.recentMessages.length > 0) {
          messageStateCacheRef.current = new Map();
          setCachedMessageAnnotationCounts(new Map());
          // The agent's messages that came after the screen opened (the review
          // loop's `hostMessages`) join the picker; the selection stays.
          const withHost = data.hostMessages ? mergeHostMessages(data.recentMessages, data.hostMessages, null) : null;
          setRecentMessages(withHost ? withHost.messages : data.recentMessages);
          setSelectedMessageId(data.recentMessages[0].messageId);
        } else {
          messageStateCacheRef.current = new Map();
          setCachedMessageAnnotationCounts(new Map());
          const withHost = data.mode === 'annotate-last' && data.hostMessages ? mergeHostMessages([], data.hostMessages, data.plan) : null;
          reviewOpenedMessageRef.current = withHost?.opened ?? null;
          setRecentMessages(withHost ? withHost.messages : []);
          setSelectedMessageId(withHost?.opened ?? null);
        }
        setSourceInfo(data.sourceInfo ?? undefined);
        setDocumentDraftsEnabled(data.documentDrafts === true);
        setFeedbackTemplates(data.feedbackTemplates ?? null);
        setSourceConverted(!!data.sourceConverted);
        if (data.filePath) {
          // A local path's base uses forward slashes on every platform: the
          // `includes('/')` checks on imageBaseDir tell a real path from
          // annotate-last's `last-message`, and a Windows `C:\docs\a.md` has
          // none. A URL keeps its own slashes.
          const isUrlTarget = /^https?:\/\//i.test(data.filePath);
          setImageBaseDir(
            folderLike ? normalizeBrowserPath(data.filePath)
              : isUrlTarget ? data.filePath.replace(/\/[^/]+$/, '')
              : dirnameBrowserPath(data.filePath),
          );
          if (data.mode === 'annotate') {
            setSourceFilePath(data.filePath);
          }
          if (data.mode === 'annotate-folder') {
            setSessionFolderPath(data.filePath);
          }
        }
        setPlanDir(data.planDir ?? undefined);
        setPlanPath(data.mode === undefined && typeof data.planPath === 'string' ? data.planPath : undefined);
        setPlanOwnFilePath(data.mode === undefined && typeof data.planFilePath === 'string' ? data.planFilePath : undefined);
        if (data.sharingEnabled !== undefined) {
          setSharingEnabled(data.sharingEnabled);
        }
        if (data.shareBaseUrl) {
          setShareBaseUrl(data.shareBaseUrl);
        }
        if (data.pasteApiUrl) {
          setPasteApiUrl(data.pasteApiUrl);
        }
        if (data.repoInfo) {
          setRepoInfo(data.repoInfo);
        }
        if (typeof data.title === 'string' && data.title) {
          setSessionTitle(data.title);
        }
        if (data.projectRoot) {
          setProjectRoot(data.projectRoot);
        }
        setAgentTerminalCapability(data.agentTerminal ?? null);
        // Capture plan version history data
        if (data.previousPlan !== undefined) {
          setPreviousPlan(data.previousPlan);
        }
        if (data.versionInfo) {
          setVersionInfo(data.versionInfo);
        }
        // Plan review only (the plan server names no mode for it).
        if (data.mode === undefined && typeof data.planRevision === 'number') {
          setInitialPlanRevision(data.planRevision);
        }
        if (data.origin) {
          setOrigin(data.origin);
          // For Claude Code, check if user needs to configure permission mode.
          // Plan review only: the setting decides what happens after a plan is
          // APPROVED, which is meaningless in annotate / annotate-last /
          // annotate-folder / archive / goal-setup sessions. Plan review is the
          // absence of a mode field (the plan server sends `mode` only for
          // archive; annotate and goal-setup always name themselves).
          if (data.origin === 'claude-code' && data.mode === undefined && needsPermissionModeSetup()) {
            setShowPermissionModeSetup(true);
          }
          // Load saved permission mode preference
          setPermissionMode(getPermissionModeSettings().mode);
        }
        if (data.isWSL) {
          setIsWSL(true);
        }
      })
      .catch(() => {
        // Not in API mode - use default content
        setIsApiMode(false);
        setAISessionEnabled(false);
        setAgentTerminalCapability(null);
        // Demo mode still exercises edit mode; baseline is the demo plan.
        originalMarkdownRef.current = DEMO_PLAN_CONTENT;
      })
      .finally(() => setIsLoading(false));
  }, [isLoadingShared, isSharedSession]);

  // Client-lease: while a local direct structured annotate gate is open, keep
  // exactly one EventSource open so the server can detect this tab going away
  // and auto-dismiss the gate after its grace period instead of hanging the
  // CLI/hook caller forever. Grace only starts once the transport reports a
  // disconnect; abrupt/half-open connection loss is best-effort and not
  // bounded by the grace period. Only ever a presence signal — no message
  // payload is read from the stream.
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    if (!shouldConnectAnnotateClientLease({ annotateMode, isSharedSession, submitted, clientLease })) return;

    const stream = openAnnotateClientLeaseStream(SharedEventSource);
    return () => stream.close();
  }, [annotateMode, isSharedSession, submitted, clientLease]);

  // Which capabilities request has settled, keyed by the inputs that decide
  // it: on the render where an input changes the key no longer matches, so
  // nothing reads a stale "settled" (the agent tool offer waits on this to
  // know whether the "Ask this session" announcement can still take the load).
  const aiCapabilitiesKey = `${aiSessionEnabled}|${isApiMode}|${isSharedSession}|${origin}`;
  const [aiCapabilitiesSettledKey, setAiCapabilitiesSettledKey] = useState<string | null>(null);
  const aiCapabilitiesSettled = aiCapabilitiesSettledKey === aiCapabilitiesKey;
  useEffect(() => {
    if (!aiSessionEnabled || !isApiMode || isSharedSession) {
      setAiAvailable(false);
      setAiProviders([]);
      setAiCapabilitiesSettledKey(aiCapabilitiesKey);
      return;
    }

    let cancelled = false;
    fetch('/api/ai/capabilities')
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (cancelled) return;
        if (data?.available) {
          const providers = data.providers ?? [];
          setAiAvailable(true);
          setAiProviders(providers);
          // Provider/model is resolved by useAIProviderConfig's effect once these
          // states land — just record the server default for it to use.
          setAiDefaultProvider(data.defaultProvider ?? null);
        } else {
          setAiAvailable(false);
          setAiProviders([]);
        }
        setAiCapabilitiesSettledKey(aiCapabilitiesKey);
      })
      .catch(() => {
        if (!cancelled) {
          setAiAvailable(false);
          setAiProviders([]);
          setAiCapabilitiesSettledKey(aiCapabilitiesKey);
        }
      });

    return () => { cancelled = true; };
  }, [aiSessionEnabled, isApiMode, isSharedSession, origin, aiCapabilitiesKey]);

  // Auto-save to notes apps on plan arrival (each gated by its autoSave toggle)
  const autoSaveAttempted = useRef(false);
  const autoSaveResultsRef = useRef<NoteAutoSaveResults>({});
  const autoSavePromiseRef = useRef<Promise<NoteAutoSaveResults> | null>(null);

  useEffect(() => {
    autoSaveAttempted.current = false;
    autoSaveResultsRef.current = {};
    autoSavePromiseRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once on mount;
    // markdown changes from edit commits, linked docs, or discard must NOT reset
    // the arrival auto-save (Bear creates a new note each time).
  }, []);

  useEffect(() => {
    if (!isApiMode || !markdown || isSharedSession || annotateMode || archive.archiveMode) return;
    if (autoSaveAttempted.current) return;

    const body: { obsidian?: object; bear?: object; octarine?: object; notion?: object } = {};
    const targets: string[] = [];

    const obsSettings = getObsidianSettings();
    if (obsSettings.autoSave && obsSettings.enabled) {
      const vaultPath = getEffectiveVaultPath(obsSettings);
      if (vaultPath) {
        body.obsidian = {
          vaultPath,
          folder: obsSettings.folder || 'plannotator',
          plan: markdown,
          ...(obsSettings.filenameFormat && { filenameFormat: obsSettings.filenameFormat }),
          ...(obsSettings.filenameSeparator && obsSettings.filenameSeparator !== 'space' && { filenameSeparator: obsSettings.filenameSeparator }),
        };
        targets.push('Obsidian');
      }
    }

    const bearSettings = getBearSettings();
    if (bearSettings.autoSave && bearSettings.enabled) {
      body.bear = {
        plan: markdown,
        customTags: bearSettings.customTags,
        tagPosition: bearSettings.tagPosition,
      };
      targets.push('Bear');
    }

    const octSettings = getOctarineSettings();
    if (octSettings.autoSave && isOctarineConfigured()) {
      body.octarine = {
        plan: markdown,
        workspace: octSettings.workspace,
        folder: octSettings.folder || 'plannotator',
      };
      targets.push('Octarine');
    }

    const notionSettings = getNotionSettings();
    const notionParentPageId = getNotionParentPageId(notionSettings);
    if (notionSettings.autoSave && notionParentPageId) {
      body.notion = { plan: markdown, parentPageId: notionParentPageId };
      targets.push('Notion');
    }

    if (targets.length === 0) return;
    autoSaveAttempted.current = true;

    const autoSavePromise = fetch('/api/save-notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withServerSession(body)),
    })
      .then(res => res.json())
      .then(data => {
        const results: NoteAutoSaveResults = {
          ...(body.obsidian ? { obsidian: Boolean(data.results?.obsidian?.success) } : {}),
          ...(body.bear ? { bear: Boolean(data.results?.bear?.success) } : {}),
          ...(body.octarine ? { octarine: Boolean(data.results?.octarine?.success) } : {}),
          ...(body.notion ? { notion: Boolean(data.results?.notion?.success) } : {}),
        };
        autoSaveResultsRef.current = results;

        const failed = targets.filter(t => !data.results?.[t.toLowerCase()]?.success);
        if (failed.length === 0) {
          toast.success(`Auto-saved to ${targets.join(' & ')}`);
        } else {
          toast.error(`Auto-save failed for ${failed.join(' & ')}`);
        }

        return results;
      })
      .catch(() => {
        autoSaveResultsRef.current = {};
        toast.error('Auto-save failed');
        return {};
      });
    autoSavePromiseRef.current = autoSavePromise;
  }, [isApiMode, markdown, isSharedSession, annotateMode]);

  // Global paste listener for image attachments
  useEffect(() => {
    if (documentReadOnly) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          const file = item.getAsFile();
          if (file) {
            // Derive name before showing annotator so user sees it immediately
            const initialName = deriveImageName(file.name, globalAttachments.map(g => g.name));
            const blobUrl = URL.createObjectURL(file);
            setPendingPasteImage({ file, blobUrl, initialName });
          }
          break;
        }
      }
    };

    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [documentReadOnly, globalAttachments]);

  // Handle paste annotator accept — name comes from ImageAnnotator
  const handlePasteAnnotatorAccept = async (blob: Blob, hasDrawings: boolean, name: string) => {
    if (documentReadOnly || !pendingPasteImage) return;

    try {
      const formData = new FormData();
      const fileToUpload = hasDrawings
        ? new File([blob], 'annotated.png', { type: 'image/png' })
        : pendingPasteImage.file;
      formData.append('file', fileToUpload);

      const res = await fetch('/api/upload', { method: 'POST', body: formData });
      if (res.ok) {
        const data = await res.json();
        setGlobalAttachments(prev => [...prev, { path: data.path, name }]);
      }
    } catch {
      // Upload failed silently
    } finally {
      URL.revokeObjectURL(pendingPasteImage.blobUrl);
      setPendingPasteImage(null);
    }
  };

  const handlePasteAnnotatorClose = () => {
    if (pendingPasteImage) {
      URL.revokeObjectURL(pendingPasteImage.blobUrl);
      setPendingPasteImage(null);
    }
  };

  const sendToAgentTerminal = useCallback((message: string) => {
    const sent = agentTerminalRef.current?.sendMessage(message) ?? false;
    if (!sent) return false;
    openAgentTerminal();
    return true;
  }, [openAgentTerminal]);

  const getAnnotateFeedbackTarget = useCallback((): AnnotateFeedbackTarget => {
    // A review of several files names every one, whichever is open.
    if (bundlePaths) {
      return { fileHeader: 'Files', filePath: annotateBundleTargetText(bundlePaths) };
    }
    if (linkedDocHook.isActive && linkedDocHook.filepath) {
      return { fileHeader: 'File', filePath: linkedDocHook.filepath };
    }
    if (sourceFilePath) {
      return { fileHeader: 'File', filePath: sourceFilePath };
    }
    if (fileBrowser.activeFile) {
      return { fileHeader: 'File', filePath: fileBrowser.activeFile };
    }
    if (annotateSource === 'folder') {
      return { fileHeader: 'Folder', filePath: fileBrowser.activeDirPath ?? projectRoot ?? 'selected folder' };
    }
    return { fileHeader: 'File', filePath: 'current file' };
  }, [
    annotateSource,
    bundlePaths,
    fileBrowser.activeDirPath,
    fileBrowser.activeFile,
    linkedDocHook.filepath,
    linkedDocHook.isActive,
    projectRoot,
    sourceFilePath,
  ]);

  const buildAnnotateAgentFeedback = useCallback((feedback: string) => {
    if (annotateSource === 'message') {
      return annotateMessageFeedback(feedback);
    }

    return annotateFileFeedback(feedback, getAnnotateFeedbackTarget());
  }, [annotateSource, getAnnotateFeedbackTarget]);

  // Clipboard copy wrapper (#1107): plan review keeps the deliberately forceful
  // plan-deny framing; annotate sessions wrap with the server-resolved template
  // (the same one Send Feedback gets, including custom prompts.annotate.*
  // config), falling back to the built-in annotate defaults when the server
  // didn't ship one. Shared/static and archive sessions never set annotateMode
  // and keep today's behavior.
  const wrapCopiedFeedback = useCallback((feedback: string) => {
    if (annotateMode) {
      if (annotateSource === 'message') {
        return wrapFeedbackForClipboard(feedback, {
          mode: 'annotate-message',
          template: feedbackTemplates?.messageFeedback,
        });
      }
      const target = getAnnotateFeedbackTarget();
      return wrapFeedbackForClipboard(feedback, {
        mode: 'annotate-file',
        template: feedbackTemplates?.fileFeedback,
        filePath: target.filePath,
        fileHeader: target.fileHeader,
      });
    }
    return wrapFeedbackForAgent(feedback);
  }, [annotateMode, annotateSource, feedbackTemplates, getAnnotateFeedbackTarget]);

  // The send-failure toast's Copy feedback reads the page when it is clicked,
  // so it copies what its Retry would send now, not the failed send's text.
  const latestFeedbackRef = useRef({ payload: getCurrentFeedbackPayload, wrap: wrapCopiedFeedback });
  latestFeedbackRef.current = { payload: getCurrentFeedbackPayload, wrap: wrapCopiedFeedback };

  const currentFeedbackPayload = useMemo(() => getCurrentFeedbackPayload(), [
    agentFeedbackRevision,
    editableDocuments.version,
    editorDiffersFromBaseline,
    getCurrentFeedbackPayload,
    savedFileChanges,
  ]);
  const currentAgentFeedbackTarget = useMemo(
    () => getAnnotateFeedbackTarget(),
    [getAnnotateFeedbackTarget],
  );
  const currentAgentFeedbackDelivery = useMemo(() => {
    if (agentTerminalSessionId === null) return null;
    return buildAgentTerminalDeliveryRecord({
      terminalSessionId: agentTerminalSessionId,
      feedback: currentFeedbackPayload,
      targetPath: annotateSource === 'message' ? null : currentAgentFeedbackTarget.filePath,
    });
  }, [
    agentTerminalSessionId,
    annotateSource,
    currentFeedbackPayload,
    currentAgentFeedbackTarget.filePath,
  ]);
  const isCurrentFeedbackDeliveredToAgent = isMatchingAgentTerminalDelivery(
    agentTerminalDelivery,
    currentAgentFeedbackDelivery,
  );
  const showAgentTerminalDeliveryStatus =
    annotateMode &&
    agentTerminalDelivery !== null &&
    isCurrentFeedbackDeliveredToAgent;
  const hasFeedbackToSend =
    hasFeedbackContent &&
    !isCurrentFeedbackDeliveredToAgent;

  // Revised plans the agent pushes into this open review (Pi). Loaded in
  // place: annotations re-anchor by text like an Edit Mode change, and the
  // version diff now compares against the revision's previous version.
  const applyPlanRevision = useCallback((snapshot: PlanRevisionSnapshot) => {
    const normalized = snapshot.plan.replace(/\r\n?/g, '\n');
    originalMarkdownRef.current = normalized;
    setPreviousPlan(snapshot.previousPlan);
    setVersionInfo(snapshot.versionInfo);
    setPlanPath(snapshot.planPath ?? undefined);
    setPlanOwnFilePath(snapshot.planFilePath ?? undefined);
    setAppliedPlanRevision(snapshot.planRevision);
    setIsPlanDiffActive(false);
    const remapped = applyEditedDocument(normalized);
    repaintHighlights(remapped);
    const version = snapshot.versionInfo?.version;
    toast(version ? `Plan updated to version ${version}` : 'Plan updated', {
      description: 'The agent sent a revised plan. Your comments were kept.',
    });
  }, [applyEditedDocument, repaintHighlights]);
  const planRevisions = usePlanRevisions({
    initialRevision: initialPlanRevision,
    active: !submitted && !archive.archiveMode,
    blocker: planRevisionBlocker({
      isEditing: isEditingMarkdown,
      hasDirectEdits,
      linkedDocActive: linkedDocHook.isActive,
    }),
    onApply: applyPlanRevision,
    onBlocked: (_revision, blocker) => {
      toast('The agent sent a revised plan', {
        description: blocker === 'edits'
          ? 'It loads when you finish or discard your edits.'
          : blocker === 'composer'
            ? 'It loads when you finish or close your comment.'
            : 'It loads when you return to the plan.',
      });
    },
  });
  // The decision body names the revision on screen; the server refuses (409)
  // a decision on a plan the agent has since replaced.
  const planRevisionBodyField = (): { planRevision?: number } => {
    const revision = planRevisions.currentRevision();
    return revision === null ? {} : { planRevision: revision };
  };
  const handleStaleRevisionRefusal = () => {
    setIsSubmitting(false);
    toast('The agent revised the plan', {
      description: 'Review the new version, then decide again.',
    });
    planRevisions.refreshNow();
  };

  // API mode handlers
  // Resolves true once the decision is recorded (L3: a note decision stays
  // armed after a false). `discardFeedback` is the confirmed "Approve, discard
  // …" row: the body is a bare approval, so no notes reach the agent even on
  // a host that would deliver them.
  const handleApprove = async (options?: { discardFeedback?: boolean }): Promise<boolean> => {
    setIsSubmitting(true);
    sendStarted();
    let sentFeedback: string | undefined;
    try {
      // Integrations must describe the same document the feedback diff does —
      // mid-edit submits read the live editor buffer, not stale markdown state.
      const currentMarkdown = isEditingMarkdown
        ? markdownEditorHandleRef.current?.getMarkdown() ?? displayedMarkdown
        : displayedMarkdown;
      const obsidianSettings = getObsidianSettings();
      const bearSettings = getBearSettings();
      const octarineSettings = getOctarineSettings();
      const notionSettings = getNotionSettings();
      const planSaveSettings = getPlanSaveSettings();
      const autoSaveResults = (bearSettings.autoSave || notionSettings.autoSave) && autoSavePromiseRef.current
        ? await autoSavePromiseRef.current
        : autoSaveResultsRef.current;

      // Build request body - include integrations if enabled
      const body: { draftGeneration: number; planRevision?: number; obsidian?: object; bear?: object; octarine?: object; notion?: object; feedback?: string; agentSwitch?: string; planSave?: { enabled: boolean; customPath?: string }; permissionMode?: string; reviewEnd?: string } = {
        draftGeneration: getDraftGeneration(),
        ...planRevisionBodyField(),
      };

      // Include permission mode for Claude Code
      if (origin === 'claude-code') {
        body.permissionMode = permissionMode;
      }

      const effectiveAgent = getEffectiveAgentName(getAgentSwitchSettings('plan'));
      if (effectiveAgent) {
        body.agentSwitch = effectiveAgent;
      }

      // Include plan save settings
      body.planSave = {
        enabled: planSaveSettings.enabled,
        ...(planSaveSettings.customPath && { customPath: planSaveSettings.customPath }),
      };

      const effectiveVaultPath = getEffectiveVaultPath(obsidianSettings);
      if (obsidianSettings.enabled && effectiveVaultPath) {
        body.obsidian = {
          vaultPath: effectiveVaultPath,
          folder: obsidianSettings.folder || 'plannotator',
          plan: currentMarkdown,
          ...(obsidianSettings.filenameFormat && { filenameFormat: obsidianSettings.filenameFormat }),
          ...(obsidianSettings.filenameSeparator && obsidianSettings.filenameSeparator !== 'space' && { filenameSeparator: obsidianSettings.filenameSeparator }),
        };
      }

      // Bear creates a new note each time, so don't send it again on approve
      // if the arrival auto-save already succeeded.
      if (bearSettings.enabled && !(bearSettings.autoSave && autoSaveResults.bear)) {
        body.bear = {
          plan: currentMarkdown,
          customTags: bearSettings.customTags,
          tagPosition: bearSettings.tagPosition,
        };
      }

      if (isOctarineConfigured()) {
        body.octarine = {
          plan: currentMarkdown,
          workspace: octarineSettings.workspace,
          folder: octarineSettings.folder || 'plannotator',
        };
      }

      const notionParentPageId = getNotionParentPageId(notionSettings);
      if (notionParentPageId && !(notionSettings.autoSave && autoSaveResults.notion)) {
        body.notion = { plan: currentMarkdown, parentPageId: notionParentPageId };
      }

      // Include annotations as feedback if any exist (for OpenCode "approve with notes").
      // Direct edits count as feedback too — without the editsSection check here,
      // an edit-only approval would silently drop the user's changes.
      const hasDocAnnotations = Array.from(linkedDocHook.getDocAnnotations().values()).some(
        (d) => withoutSent(d.annotations, reviewSent).length > 0 || d.globalAttachments.length > 0
      );
      const checkedSavedFileChanges = await validateSavedFileChangesBeforeSubmit();
      if (checkedSavedFileChanges === null) {
        setIsSubmitting(false);
        return false;
      }
      const editsSection = buildEditsSection();
      const savedChangesSection = buildSavedChangesSection(checkedSavedFileChanges);
      if (!options?.discardFeedback && (feedbackAllAnnotations.length > 0 || codeAnnotations.length > 0 || globalAttachments.length > 0 || hasDocAnnotations || editorAnnotations.length > 0 || editsSection || savedChangesSection)) {
        body.feedback = getCurrentFeedbackPayload(checkedSavedFileChanges);
      }
      // The review loop: the agent reads how the review ended (every thread resolved, or the ones still open).
      // Its own field: the host gives it as a line of its own, outside the notes' prompt.
      const planEnd = reviewLoop.available ? reviewLoopEndState(reviewLoop.index, 'approved') : null;
      if (planEnd) body.reviewEnd = planEnd;
      sentFeedback = body.feedback;

      flushToolbarCounts();
      const res = await fetch(withDraftClient('/api/approve'), {
        method: 'POST',
        signal: decisionSendSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withServerSession(body)),
      }).catch(throwUnreachable);
      if (await noteServerSessionMismatch(res)) {
        setIsSubmitting(false);
        return false;
      }
      if (res.status === 409 && (await refusalCode(res)) === PLAN_REVISED_CODE) {
        handleStaleRevisionRefusal();
        return false;
      }
      // A 500 used to fall through to the Approved screen (#1392).
      await assertSendOk(res);
      setSubmitted('approved');
      return true;
    } catch (error) {
      setIsSubmitting(false);
      showSendFailureToast({
        what: 'approval',
        error,
        onRetry: () => { void headerHandlersRef.current.handleApprove(options); },
        // Approve with notes sends the notes as they are: no deny framing.
        copyText: sentFeedback ? () => latestFeedbackRef.current.payload() : undefined,
      });
      return false;
    } finally {
      sendSettled();
    }
  };

  // ── The review loop's rounds (experimental "persistent-comments") ──────────
  /** Where the page's root document is, as the review's comments name it. */
  const reviewRootAnchor = (): ReviewAnchor => {
    if (annotateSource === 'message') return { kind: 'message', message_id: selectedMessageId ?? '' };
    if (annotateMode) return { kind: 'file', path: sourceFilePath || 'document' };
    return { kind: 'plan', ...(versionInfo?.version ? { version: versionInfo.version } : {}) };
  };
  type ReviewDraftGroup = { on: ReviewAnchor; annotations: Annotation[]; blocks?: Block[]; text?: string; globalAttachments: ImageAttachment[]; codeAnnotations?: CodeAnnotation[]; place: string | null };
  /** The text a group's blocks were read from, when they are the document shown's: its comments' lines then follow it (packages/core/place.ts). */
  const shownText = (groupBlocks: readonly Block[] | undefined) => (groupBlocks !== undefined && groupBlocks === blocks ? { text: displayedMarkdown } : {});
  /** What a round carries, by what it is on: every document's (every message's on `last`) drafts and reference images, what was sent left out. */
  const reviewDraftGroups = (): ReviewDraftGroup[] => {
    if (messageMultiSelectMode) {
      return buildFeedbackMessageEntries().flatMap((entry) => [
        { on: { kind: 'message' as const, message_id: entry.messageId }, annotations: entry.annotations, globalAttachments: entry.globalAttachments, codeAnnotations: entry.codeAnnotations, place: `message ${entry.messageId}` },
        ...[...entry.linkedDocs].map(([path, doc]) => ({ on: { kind: 'file' as const, path }, annotations: doc.annotations, blocks: doc.blocks, ...shownText(doc.blocks), globalAttachments: doc.globalAttachments, place: path })),
      ]);
    }
    const sections = getFeedbackSections();
    return [
      { on: reviewRootAnchor(), annotations: sections.annotations, blocks: sections.blocks, ...shownText(sections.blocks), globalAttachments: sections.globalAttachments, place: null },
      ...[...sections.linkedDocuments].map(([path, doc]) => ({ on: { kind: 'file' as const, path }, annotations: doc.annotations, blocks: doc.blocks, ...shownText(doc.blocks), globalAttachments: doc.globalAttachments, place: path })),
    ];
  };
  /** The drafts as a send carries them (a reply draft is walked up to its thread through the page's annotations and the panel's cards). */
  const reviewCommentsOf = (groups: readonly { on: ReviewAnchor; annotations: readonly Annotation[]; blocks?: readonly Block[]; text?: string }[]): ReviewLoopCommentInput[] => {
    const byId = new Map<string, Annotation>();
    for (const annotation of allAnnotations) byId.set(annotation.id, annotation);
    for (const group of groups) for (const annotation of group.annotations) byId.set(annotation.id, annotation);
    return reviewLoopCommentInputs(groups, { index: reviewLoop.index, byId, offsets: reviewLoop.offsets, entry: (annotation) => exportAnnotationEntry(annotation) });
  };
  /**
   * What a round already carried that is not a comment record and that the
   * page cannot take off every document (a reference image on a document not
   * open, a code-file comment of another message): never in a round's words
   * again. By image path or comment id, per place.
   */
  const reviewSentOtherRef = useRef<Set<string>>(new Set());
  /**
   * The feedback a comment record cannot hold, as the person's words before
   * the comments, in today's sections: direct edits, saved file changes,
   * editor and code-file comments, reference images. No comment ids: the
   * agent answers under the ids of the comments only.
   */
  const reviewOtherFeedback = (groups: readonly ReviewDraftGroup[], checkedSavedFileChanges: SavedFileChangeDraftData[]): { words: string; keys: string[] } => {
    const sent = reviewSentOtherRef.current;
    const keys: string[] = [];
    const code = (messageMultiSelectMode ? groups.flatMap((group) => group.codeAnnotations ?? []) : codeAnnotations).filter((annotation) => !sent.has(`code:${annotation.id}`));
    for (const annotation of code) keys.push(`code:${annotation.id}`);
    const images = groups.flatMap((group) => {
      const fresh = group.globalAttachments.filter((image) => !sent.has(`image:${group.place ?? ''}:${image.path}`));
      for (const image of fresh) keys.push(`image:${group.place ?? ''}:${image.path}`);
      return fresh.length === 0 ? [] : [[`## Reference Images${group.place ? ` (${group.place})` : ''}`, 'Please review these reference images (use the Read tool to view):', ...fresh.map((img, idx) => `${idx + 1}. [${img.name}] \`${img.path}\``)].join('\n')];
    });
    const words = [
      buildEditsSection(),
      buildSavedChangesSection(checkedSavedFileChanges),
      exportEditorAnnotations(editorAnnotations),
      exportCodeFileAnnotations(code),
      ...images,
    ].map((part) => part.trim()).filter(Boolean).join('\n\n');
    return { words, keys };
  };
  /** A round's key, kept until it went: a retry of a press whose answer was lost writes nothing twice. */
  const reviewRoundKeyRef = useRef<string | null>(null);
  /**
   * Send Feedback (Deny on a plan) with the review loop: the round ends, its
   * drafts go to the agent session as comments under their ids, and the tab
   * stays open, the sent comments in place with their threads. Null when
   * nothing at all counts as feedback (the caller goes on: Done); with only
   * what went before still listed, the round ends with nothing new. False
   * when it did not go (said so; the drafts stay).
   */
  const sendReviewRound = async (checkedSavedFileChanges: SavedFileChangeDraftData[]): Promise<boolean | null> => {
    const groups = reviewDraftGroups();
    const comments = reviewCommentsOf(groups);
    const other = reviewOtherFeedback(groups, checkedSavedFileChanges);
    if (comments.length === 0 && !other.words && !hasFeedbackContent) return null;
    const key = reviewRoundKeyRef.current ?? `page-round-${generateId()}`;
    reviewRoundKeyRef.current = key;
    const result = await reviewLoop.send({ mode: 'round', comments, ...(other.words ? { words: other.words } : {}), key });
    if (!result.ok) {
      toast.error('Feedback not sent', { description: `${result.error ?? ''} Your comments are kept.`.trim() });
      return false;
    }
    reviewRoundKeyRef.current = null;
    // A replay answered an earlier press whose answer was lost: what this press added stays, for the next one.
    if (!result.replayed && other.words) {
      for (const sentKey of other.keys) reviewSentOtherRef.current.add(sentKey);
      // What went as the person's words leaves the page where it can: the open document's, the editor's, the saved files'.
      codeAnnotationsRef.current = [];
      setCodeAnnotations([]);
      for (const annotation of editorAnnotations) deleteEditorAnnotation(annotation.id);
      setGlobalAttachments([]);
      if (checkedSavedFileChanges.length > 0) editableDocuments.clearSavedFileChanges(checkedSavedFileChanges.map((change) => change.key));
      // Direct edits that went are the document now: the next round's diff starts from them.
      const edited = buildEditsSection() ? getEditedMarkdown() : null;
      if (edited !== null) {
        originalMarkdownRef.current = edited;
        editedMarkdownRef.current = null;
        setEditStats(null);
        setEditorDiffersFromBaseline(false);
      }
    }
    annotationHistory.clear();
    // The round went and the tab stays the review: the agent's replies come here by themselves.
    toast.success(`Round ${result.send!.round} sent`, { description: `This page updates by itself when ${agentName} replies.` });
    return true;
  };
  /** One draft (or a live thread's reply) sent alone, at once: the round stays open. */
  const sendReviewDraftsNow = async (drafts: readonly Annotation[]) => {
    const group = messageMultiSelectMode || !linkedDocHook.isActive || !linkedDocHook.filepath
      ? { on: reviewRootAnchor(), annotations: [...drafts], blocks, text: displayedMarkdown }
      : { on: { kind: 'file' as const, path: linkedDocHook.filepath }, annotations: [...drafts], blocks, text: displayedMarkdown };
    const comments = reviewCommentsOf([group]);
    if (comments.length === 0) return null;
    const result = await reviewLoop.send({ mode: 'now', comments });
    // What went cannot be undone: its card stays, sent.
    if (result.ok) annotationHistory.clear();
    return result;
  };
  /** Every comment draft of the review, on every document, sent at once (the round stays open): what turning the Live mode on sends first. */
  const sendAllReviewDraftsNow = async () => {
    const comments = reviewCommentsOf(reviewDraftGroups());
    if (comments.length === 0) return null;
    const result = await reviewLoop.send({ mode: 'now', comments });
    if (result.ok) annotationHistory.clear();
    return result;
  };
  const turnLiveMode = async (on: boolean) => {
    const result = await reviewLoop.setLiveMode(on);
    if (!result.ok) toast.error(on ? 'Live mode not turned on' : 'Live mode not turned off', { description: result.error });
  };
  /**
   * The review's Live mode switch: off at once; on at once when no draft
   * waits, else after the person agrees that the drafts waiting go now, as
   * one thread's Live sends its drafts first.
   */
  const toggleLiveMode = () => {
    if (reviewLoop.liveMode) {
      void turnLiveMode(false);
      return;
    }
    const waiting = reviewCommentsOf(reviewDraftGroups()).length;
    if (waiting === 0) void turnLiveMode(true);
    else setLiveModeAsk(waiting);
  };
  const confirmLiveMode = async () => {
    setLiveModeAsk(null);
    const sent = await sendAllReviewDraftsNow();
    if (sent && !sent.ok) {
      toast.error('Drafts not sent', { description: `${sent.error ?? ''} Live mode stays off.`.trim() });
      return;
    }
    await turnLiveMode(true);
  };

  const handleDeny = async (): Promise<boolean> => {
    setIsSubmitting(true);
    sendStarted();
    let sentPayload: string | undefined;
    try {
      const checkedSavedFileChanges = await validateSavedFileChangesBeforeSubmit();
      if (checkedSavedFileChanges === null) {
        setIsSubmitting(false);
        return false;
      }
      // The review loop: Deny ends the round, the review stays open for the revised plan
      // (with the host away, today's decision).
      if (reviewLoop.connected) {
        const round = await sendReviewRound(checkedSavedFileChanges);
        if (round !== null) {
          setIsSubmitting(false);
          return round;
        }
      }
      const planSaveSettings = getPlanSaveSettings();
      const payload = getCurrentFeedbackPayload(checkedSavedFileChanges);
      sentPayload = payload;
      flushToolbarCounts();
      const res = await fetch(withDraftClient('/api/deny'), {
        method: 'POST',
        signal: decisionSendSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withServerSession({
          draftGeneration: getDraftGeneration(),
          ...planRevisionBodyField(),
          // Answers only: `answersOnly` makes the server answer the agent
          // with its plan.answered prompt instead of "not approved".
          ...planDenyFeedbackFields(payload, answersOnlyFeedback),
          planSave: {
            enabled: planSaveSettings.enabled,
            ...(planSaveSettings.customPath && { customPath: planSaveSettings.customPath }),
          },
        }))
      }).catch(throwUnreachable);
      if (await noteServerSessionMismatch(res)) {
        setIsSubmitting(false);
        return false;
      }
      if (res.status === 409 && (await refusalCode(res)) === PLAN_REVISED_CODE) {
        handleStaleRevisionRefusal();
        return false;
      }
      // A 500 used to fall through to the Feedback Sent screen (#1392).
      await assertSendOk(res);
      setSubmitted('denied');
      return true;
    } catch (error) {
      setIsSubmitting(false);
      showSendFailureToast({
        what: 'feedback',
        error,
        onRetry: () => { void headerHandlersRef.current.handleDeny(); },
        copyText: sentPayload === undefined ? undefined : () => {
          const latest = latestFeedbackRef.current;
          return latest.wrap(latest.payload());
        },
      });
      return false;
    } finally {
      sendSettled();
    }
  };

  // Annotate mode handler — sends feedback to the running terminal agent when
  // available, otherwise through the original server feedback channel.
  // Returns whether the submission settled (delivered or posted): the pending
  // note-decision machinery (L3) keeps its captured route armed on failure.
  // Which message(s) a submission is about. Send Feedback and Approve with
  // Notes must resolve this identically — otherwise notes delivered on the
  // approve path anchor to the last message instead of the picked one.
  const getFeedbackMessageScope = (): {
    selectedMessageId?: string;
    feedbackScope?: 'messages';
  } => {
    const scopedSelectedMessageId = messageMultiSelectMode
      ? annotatedMessageIds.length === 1 ? annotatedMessageIds[0] : undefined
      : selectedMessageId ?? undefined;
    return {
      ...(scopedSelectedMessageId ? { selectedMessageId: scopedSelectedMessageId } : {}),
      ...(messageMultiSelectMode && annotatedMessageIds.length > 1 ? { feedbackScope: 'messages' as const } : {}),
    };
  };

  const handleAnnotateFeedback = async (options?: {
    /** Discard-and-finish (post-confirm): annotations dropped, the payload is
     *  the legacy "reviewed, no feedback" record. */
    discardAnnotations?: boolean;
    /** Approval framing on the one feedback string — the non-gated discard
     *  path only, since the empty-menu collapse removed the framed note. */
    approvalFraming?: boolean;
  }): Promise<boolean> => {
    setIsSubmitting(true);
    sendStarted();
    let sentFeedback: string | undefined;
    try {
      snapshotActiveEditableDocument();
      const checkedSavedFileChanges = await validateSavedFileChangesBeforeSubmit();
      if (checkedSavedFileChanges === null) {
        setIsSubmitting(false);
        return false;
      }
      const discard = options?.discardAnnotations === true;
      // The review loop: Send Feedback ends the round and the tab stays open
      // (the agent terminal, when ready, still takes the feedback as today; with
      // the host away, today's decision).
      if (reviewLoop.connected && !discard && !options?.approvalFraming && !isAgentTerminalReady) {
        const round = await sendReviewRound(checkedSavedFileChanges);
        if (round !== null) {
          setIsSubmitting(false);
          return round;
        }
      }
      const payload = getCurrentFeedbackPayload(checkedSavedFileChanges, options);
      // The review loop: every end of the review tells the agent how it ended: Done (nothing left to send, or
      // discarded), and a note with the approval's framing.
      // Its own field (`reviewEnd`): the host gives it as a line of its own, outside the feedback's prompt.
      const ending = reviewLoop.available && (discard || options?.approvalFraming || isEmptyFeedbackSentinel(payload))
        ? reviewLoopEndState(reviewLoop.index, options?.approvalFraming ? 'approved' : 'done')
        : null;
      const feedback = payload;
      sentFeedback = feedback;
      const agentFeedbackDelivery = agentTerminalSessionId === null
        ? null
        : buildAgentTerminalDeliveryRecord({
            terminalSessionId: agentTerminalSessionId,
            feedback,
            targetPath: annotateSource === 'message' ? null : getAnnotateFeedbackTarget().filePath,
          });
      if (isAgentTerminalReady) {
        if (!shouldSendAgentTerminalFeedback(agentTerminalDeliveryRef.current, agentFeedbackDelivery)) {
          dismissDraft();
          setIsSubmitting(false);
          return true;
        }
        const agentFeedback = buildAnnotateAgentFeedback(feedback);
        if (agentFeedbackDelivery && sendToAgentTerminal(agentFeedback)) {
          setAgentTerminalDelivery(agentFeedbackDelivery);
          dismissDraft();
          annotationHistory.clear();
          setIsSubmitting(false);
          return true;
        }
        handleAgentTerminalReadyChange(false);
        toast.error('Agent terminal is not ready. Sending through the original session.');
      }

      const body = {
        draftGeneration: getDraftGeneration(),
        feedback,
        annotations: discard ? [] : getSubmittedAnnotations(),
        codeAnnotations: discard ? [] : codeAnnotations,
        ...getFeedbackMessageScope(),
        // Done with nothing to send: `feedback` stays the legacy zero-state
        // sentence (CLI stdout and --json print it), and this marks it so a
        // host that must not start an agent turn for it can tell (#1701).
        ...(isEmptyFeedbackSentinel(feedback) ? { nothingToSend: true } : {}),
        ...(ending ? { reviewEnd: ending } : {}),
      };
      flushToolbarCounts();
      const res = await fetch(withDraftClient('/api/feedback'), {
        method: 'POST',
        signal: decisionSendSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withServerSession(body)),
      }).catch(throwUnreachable);
      if (await noteServerSessionMismatch(res)) {
        // Another session owns this address now: nothing was submitted, and
        // the draft must not be saved into that session either.
        setIsSubmitting(false);
        return false;
      }
      await assertSendOk(res);
      setReopenable(await reopenableAfter(res));
      dismissDraft();
      // The completion screen must not claim feedback went out when nothing
      // did: the same predicate the servers use to make this a no-op decision.
      // 'denied' doubles as the "feedback sent" overlay state. Done that only
      // told the agent how the review ended is still Done.
      setDoneTold(ending !== null);
      setSubmitted(isNothingToSendFeedbackBody(body) ? 'done' : 'denied');
      return true;
    } catch (error) {
      setIsSubmitting(false);
      scheduleDraftSaveAfterSubmitFailure();
      showSendFailureToast({
        what: 'feedback',
        error,
        onRetry: () => { void headerHandlersRef.current.handleAnnotateFeedback(options); },
        // Copy feedback copies what the panel's Copy does; Done with nothing
        // to send has nothing worth copying.
        copyText: sentFeedback === undefined || isEmptyFeedbackSentinel(sentFeedback)
          ? undefined
          : () => {
              const latest = latestFeedbackRef.current;
              return latest.wrap(latest.payload(undefined, options));
            },
      });
      return false;
    } finally {
      sendSettled();
    }
  };

  // Annotate gate-mode handler — capable transports preserve complete feedback.
  const handleAnnotateApprove = async (options?: {
    /** "Approve, discard n annotations…" (post-confirm): the whole feedback
     *  payload is dropped — text AND annotation arrays — so a capable
     *  transport cannot deliver what the reviewer chose to discard. */
    discardAnnotations?: boolean;
  }): Promise<boolean> => {
    setIsSubmitting(true);
    sendStarted();
    let sentFeedback: string | undefined;
    try {
      snapshotActiveEditableDocument();
      const checkedSavedFileChanges = await validateSavedFileChangesBeforeSubmit();
      if (checkedSavedFileChanges === null) {
        setIsSubmitting(false);
        return false;
      }
      const discard = options?.discardAnnotations === true;
      // hasFeedbackToSend (not hasFeedbackContent) so notes already delivered
      // via the agent terminal are not re-sent on approve.
      const notes = !discard && hasFeedbackToSend
        ? getCurrentFeedbackPayload(checkedSavedFileChanges)
        : '';
      // The review loop: the agent reads how the review ended (every thread resolved, or the ones still open).
      // Its own field (`reviewEnd`): the host gives it as a line of its own, outside the notes' prompt.
      const end = reviewLoop.available ? reviewLoopEndState(reviewLoop.index, 'approved') : null;
      const feedback = notes;
      sentFeedback = feedback;
      flushToolbarCounts();
      const res = await fetch(withDraftClient('/api/approve'), {
        method: 'POST',
        signal: decisionSendSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...withServerSession(buildAnnotateApprovalBody({
          supported: approvalNotesSupported,
          draftGeneration: getDraftGeneration(),
          feedback,
          annotations: discard ? [] : getSubmittedAnnotations(),
          codeAnnotations: discard ? [] : codeAnnotations,
          ...getFeedbackMessageScope(),
        })), ...(end ? { reviewEnd: end } : {}) }),
      }).catch(throwUnreachable);
      if (await noteServerSessionMismatch(res)) {
        setIsSubmitting(false);
        return false;
      }
      await assertSendOk(res);
      setReopenable(await reopenableAfter(res));
      dismissDraft();
      setSubmitted('approved');
      return true;
    } catch (error) {
      setIsSubmitting(false);
      scheduleDraftSaveAfterSubmitFailure();
      showSendFailureToast({
        what: 'approval',
        error,
        onRetry: () => { void headerHandlersRef.current.handleAnnotateApprove(options); },
        copyText: sentFeedback ? () => latestFeedbackRef.current.payload() : undefined,
      });
      return false;
    } finally {
      sendSettled();
    }
  };


  // Exit annotation session without sending feedback
  const handleAnnotateExit = useCallback(async () => {
    setIsExiting(true);
    try {
      flushToolbarCounts();
      // The review loop: Close tells the agent how the review ended too (today's Close posts no body).
      const closing = reviewLoop.available ? reviewLoopEndState(reviewLoop.index, 'closed') : null;
      const res = await fetch(withDraftClient(withServerSessionQuery(withDraftGeneration('/api/exit'))), {
        method: 'POST',
        ...(closing ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewEnd: closing }) } : {}),
      });
      if (await noteServerSessionMismatch(res)) {
        setIsExiting(false);
        return;
      }
      if (res.ok) {
        setReopenable(await reopenableAfter(res));
        setDoneTold(closing !== null);
        setSubmitted('exited');
      } else {
        throw new Error('Failed to exit');
      }
    } catch {
      setIsExiting(false);
    }
  }, [withDraftGeneration, withDraftClient, reviewLoop.available, reviewLoop.index]);

  // The review loop: the person takes up the review they ended. The server decides again and tells the agent; the
  // page is the review again. When it can no longer be (the server stopped), the page stays to read, as before.
  const reopenReview = async () => {
    if (reopeningRef.current) return;
    reopeningRef.current = true;
    try {
      const reopened = await reviewLoop.reopen();
      if (!reopened.ok) {
        if (reopened.final) {
          setReopenable(false);
          setFinalOverlayDismissed(true);
        }
        toast.error('The review was not reopened', { description: reopened.error });
        return;
      }
      setReopenable(false);
      setFinalOverlayDismissed(false);
      setDoneTold(false);
      setIsSubmitting(false);
      setIsExiting(false);
      setSubmitted(null);
    } finally {
      reopeningRef.current = false;
    }
  };

  const handleGoalSetupSubmit = useCallback(() => {
    goalSetupSurfaceRef.current?.submit();
  }, []);

  const handleGoalSetupExit = useCallback(async () => {
    setIsExiting(true);
    try {
      const res = await fetch('/api/exit', { method: 'POST' });
      if (res.ok) {
        setSubmitted('exited');
      } else {
        throw new Error('Failed to exit');
      }
    } catch {
      setIsExiting(false);
    }
  }, []);

  const confirmUnsavedSourceFileEdits = useCallback((
    action: SourceFileEditWarningAction,
    continueAction: () => void | Promise<void>,
  ) => {
    sourceFileEditWarningContinuationRef.current = continueAction;
    setSourceFileEditWarningAction(action);
    setShowSourceFileEditWarning(true);
  }, []);

  const maybeConfirmUnsavedSourceFileEdits = useCallback((
    action: SourceFileEditWarningAction,
    continueAction: () => void | Promise<void>,
  ): boolean => {
    if (!hasUnsavedSourceFileBuffers) return false;
    confirmUnsavedSourceFileEdits(action, continueAction);
    return true;
  }, [confirmUnsavedSourceFileEdits, hasUnsavedSourceFileBuffers]);

  const closeSourceFileEditWarning = useCallback(() => {
    sourceFileEditWarningContinuationRef.current = null;
    setShowSourceFileEditWarning(false);
  }, []);

  const confirmSourceFileEditWarning = useCallback(() => {
    const continuation = sourceFileEditWarningContinuationRef.current;
    sourceFileEditWarningContinuationRef.current = null;
    setShowSourceFileEditWarning(false);
    void continuation?.();
  }, []);

  // Global keyboard shortcuts (Cmd/Ctrl+Enter to submit)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Only handle Cmd/Ctrl+Enter
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTextField = tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(target?.isContentEditable);

      // Let active confirmation dialogs own Cmd/Ctrl+Enter and Escape.
      if (document.querySelector('[data-plannotator-confirm-dialog="true"]')) return;
      // A message over the page (the review loop's round, or a final one moved away from) takes no decision key.
      if (document.querySelector('[data-completion-over-page]')) return;

      // Don't intercept if any modal is open
      if (showExport || showImport ||
          showSourceFileEditWarning ||
          showExitWarning || showPermissionModeSetup || pendingPasteImage) return;

      // Don't intercept if already submitted, submitting, or exiting
      if (submitted || isSubmitting || isExiting || goalSetupAction.isSubmitting) return;

      // Don't intercept in demo/share mode (no API)
      if (!isApiMode) return;

      // Standalone archive is navigable but has no review decision to submit.
      if (documentReadOnly) return;

      // While the markdown editor is open, submit shortcuts belong to editing,
      // not the review session.
      if (isEditingMarkdown) return;

      // Folder files are the active review target; normal linked docs are side
      // references and should not submit the root plan.
      if (linkedDocHook.isActive && annotateSource !== 'folder') return;

      if (goalSetupMode) {
        if (document.querySelector('[data-comment-popover="true"]')) return;
        if (isTextField && !target?.closest('.goal-shell')) return;
        e.preventDefault();
        if (goalSetupAction.canSubmit) goalSetupSurfaceRef.current?.submit();
        return;
      }

      // Don't intercept if typing in an input/textarea outside goal setup.
      if (isTextField) return;

      e.preventDefault();

      // Mod+Shift+Enter opens the note composer instead of submitting.
      if (e.shiftKey) {
        setDecisionNoteRequest((n) => n + 1);
        return;
      }

      // Mod+Enter always equals the visible header primary, in annotate and
      // plan review alike: one submitPrimaryDecision for keyboard, header and
      // compact (spec §4; #1057 brought plan review onto it).
      submitPrimaryDecisionRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    showExport, showImport, showSourceFileEditWarning, showExitWarning,
    showPermissionModeSetup, pendingPasteImage,
    submitted, isSubmitting, isExiting, goalSetupAction.isSubmitting, isApiMode, documentReadOnly, isEditingMarkdown, linkedDocHook.isActive, annotations.length, codeAnnotations.length, externalAnnotations.length, annotateMode,
    hasFeedbackToSend, goalSetupMode, goalSetupAction.canSubmit, isAgentTerminalReady,
    annotateSource, origin, getAgentWarning,
    maybeConfirmUnsavedSourceFileEdits,
  ]);

  const handleAddAnnotation = (ann: Annotation) => {
    if (documentReadOnly) return;
    // Live app sessions stamp every page-located annotation with the page it
    // was made on (restore filters per page; export groups by page).
    const stamped = liveApp ? stampLivePage(ann, livePageUrl) : ann;
    const beforeSelection = selectionRef.current;
    const index = annotationsRef.current.length;
    annotationsRef.current = [...annotationsRef.current, stamped];
    setAnnotations(annotationsRef.current);
    setSelectedAnnotationId(stamped.id);
    setSelectedCodeAnnotationId(null);
    selectionRef.current = { annotationId: stamped.id, codeAnnotationId: null };
    if (isHumanHistoryMutation(stamped)) {
      annotationHistory.record({
        kind: 'annotation',
        mutation: { kind: 'add', item: stamped, index },
        beforeSelection,
        afterSelection: selectionRef.current,
      });
    }
    // Under the review loop, a draft that goes on its own goes now: a reply under a live thread, or any new comment or sub-thread in Live mode.
    if (reviewLoop.available && isHumanHistoryMutation(stamped)) {
      const byId = new Map(annotationsRef.current.map((annotation) => [annotation.id, annotation] as const));
      for (const annotation of allAnnotations) if (!byId.has(annotation.id)) byId.set(annotation.id, annotation);
      if (reviewLoopDraftGoesNow(stamped, { index: reviewLoop.index, byId, liveMode: reviewLoop.liveMode })) {
        void sendReviewDraftsNow([stamped]).then((result) => {
          if (result && !result.ok) toast.error(`Not sent: ${result.error}`);
        });
      }
    }
    // Annotation activity keeps the HTML-surface preferences alive: re-stamp
    // the input method and chrome records so they only expire for users who
    // have not annotated HTML within the staleness TTL (see preferenceTtl.ts).
    if (isHtmlSurface) {
      refreshInputMethodStamp(inputMethod);
      if (htmlChromeRestoredRef.current) {
        saveChrome();
      }
    }
  };

  // Keep selection behavior explicit across mobile/wide-mode transitions.
  const handleSelectAnnotation = React.useCallback((id: string | null) => {
    // Selecting scrolls to the annotation; a Back restore still settling must
    // not pull the page away from it.
    if (id) linkedDocHook.cancelScrollRestore();
    setSelectedAnnotationId(id);
    if (id) setSelectedCodeAnnotationId(null);
    selectionRef.current = {
      annotationId: id,
      codeAnnotationId: id ? null : selectionRef.current.codeAnnotationId,
    };
    if (id && isMobile && !isCompactTouchLayout && wideModeType === null) setIsPanelOpen(true);
  }, [isCompactTouchLayout, isMobile, wideModeType, linkedDocHook.cancelScrollRestore]);

  const handleAddCodeAnnotation = React.useCallback((input: CodeFileAnnotationInput) => {
    if (documentReadOnly) return;
    const annotation: CodeAnnotation = {
      id: generateId('code-ann'),
      type: 'comment',
      scope: 'line',
      filePath: input.filePath,
      lineStart: input.lineStart,
      lineEnd: input.lineEnd,
      side: 'new',
      text: input.text,
      images: input.images,
      originalCode: input.originalCode,
      createdAt: Date.now(),
      author: configStore.get('displayName') || undefined,
    };
    const beforeSelection = selectionRef.current;
    const index = codeAnnotationsRef.current.length;
    codeAnnotationsRef.current = [...codeAnnotationsRef.current, annotation];
    setCodeAnnotations(codeAnnotationsRef.current);
    setSelectedAnnotationId(null);
    setSelectedCodeAnnotationId(annotation.id);
    selectionRef.current = { annotationId: null, codeAnnotationId: annotation.id };
    annotationHistory.record({
      kind: 'code-annotation',
      mutation: { kind: 'add', item: annotation, index },
      beforeSelection,
      afterSelection: selectionRef.current,
    });
  }, [annotationHistory, documentReadOnly]);

  // The code popout is full-viewport modal — the annotation panel is behind it.
  // This handler only fires when the popout is closed (sidebar visible), so
  // reopening the file via codeFilePopout.open() is the correct behavior.
  const handleSelectCodeAnnotation = React.useCallback((id: string) => {
    const annotation = codeAnnotations.find(a => a.id === id);
    if (!annotation) return;
    setSelectedAnnotationId(null);
    setSelectedCodeAnnotationId(id);
    selectionRef.current = { annotationId: null, codeAnnotationId: id };
    codeFilePopout.open(annotation.filePath);
    if (isMobile && !isCompactTouchLayout && wideModeType === null) setIsPanelOpen(true);
  }, [codeAnnotations, codeFilePopout.open, isCompactTouchLayout, isMobile, wideModeType]);

  const handleDeleteCodeAnnotation = React.useCallback((id: string) => {
    if (documentReadOnly) return;
    const index = codeAnnotationsRef.current.findIndex((annotation) => annotation.id === id);
    const annotation = codeAnnotationsRef.current[index];
    if (!annotation) return;
    const beforeSelection = selectionRef.current;
    codeAnnotationsRef.current = codeAnnotationsRef.current.filter((item) => item.id !== id);
    setCodeAnnotations(codeAnnotationsRef.current);
    if (beforeSelection.codeAnnotationId === id) setSelectedCodeAnnotationId(null);
    const afterSelection = beforeSelection.codeAnnotationId === id
      ? { ...beforeSelection, codeAnnotationId: null }
      : beforeSelection;
    selectionRef.current = afterSelection;
    if (isHumanHistoryMutation(annotation)) {
      annotationHistory.record({
        kind: 'code-annotation',
        mutation: { kind: 'delete', item: annotation, index },
        beforeSelection,
        afterSelection,
      });
    }
  }, [annotationHistory, documentReadOnly]);

  const handleEditCodeAnnotation = React.useCallback((id: string, updates: Partial<CodeAnnotation>) => {
    if (documentReadOnly) return;
    const before = codeAnnotationsRef.current.find((annotation) => annotation.id === id);
    if (!before) return;
    const after = { ...before, ...updates };
    codeAnnotationsRef.current = codeAnnotationsRef.current.map((annotation) => annotation.id === id ? after : annotation);
    setCodeAnnotations(codeAnnotationsRef.current);
    if (isHumanHistoryMutation(before)) {
      annotationHistory.record({
        kind: 'code-annotation',
        mutation: { kind: 'edit', before, after },
        beforeSelection: selectionRef.current,
        afterSelection: selectionRef.current,
      });
    }
  }, [annotationHistory, documentReadOnly]);

  // Core annotation removal — highlight cleanup + state filter + selection clear
  const removeAnnotation = (id: string) => {
    if (documentReadOnly) return;
    viewerRef.current?.removeHighlight(id);
    annotationsRef.current = annotationsRef.current.filter((annotation) => annotation.id !== id);
    setAnnotations(annotationsRef.current);
    if (selectionRef.current.annotationId === id) {
      setSelectedAnnotationId(null);
      selectionRef.current = { ...selectionRef.current, annotationId: null };
    }
  };

  // `:::question` answers: upserted into the annotation list and recorded in
  // the annotation history (typing folds into one entry per burst).
  const handleAnswerQuestion = useQuestionAnswers<DocumentHistoryAction>({
    setAnnotations,
    annotationsRef,
    history: annotationHistory,
    toAction: (mutation) => ({
      kind: 'annotation',
      mutation,
      beforeSelection: selectionRef.current,
      afterSelection: selectionRef.current,
    }),
    readOnly: documentReadOnly,
  });

  // Interactive checkbox toggling with annotation tracking
  const checkbox = useCheckboxOverrides({
    blocks,
    annotations,
    addAnnotation: (annotation) => {
      checkboxSelectionBeforeRef.current ??= selectionRef.current;
      const index = annotationsRef.current.length;
      annotationsRef.current = [...annotationsRef.current, annotation];
      setAnnotations(annotationsRef.current);
      setSelectedAnnotationId(annotation.id);
      setSelectedCodeAnnotationId(null);
      selectionRef.current = { annotationId: annotation.id, codeAnnotationId: null };
      return index;
    },
    removeAnnotation: (id) => {
      checkboxSelectionBeforeRef.current ??= selectionRef.current;
      removeAnnotation(id);
    },
    onToggleMutation: (mutation) => {
      const beforeSelection = checkboxSelectionBeforeRef.current ?? selectionRef.current;
      annotationHistory.record({
        kind: 'checkbox',
        mutation,
        beforeSelection,
        afterSelection: selectionRef.current,
      });
      checkboxSelectionBeforeRef.current = null;
    },
  });
  restoreCheckboxOverridesRef.current = checkbox.restoreOverrides;

  const deleteAnnotation = (id: string, history: 'record' | 'silent') => {
    if (documentReadOnly) return;
    const ann = allAnnotations.find(a => a.id === id);
    if (ann?.source) annotationHistory.clear();
    // External annotations (live in SSE hook) route to the SSE hook, not local state.
    // Check membership by ID — source alone is insufficient because share-imported
    // and draft-restored annotations also carry source but live in local state.
    if (ann?.source && externalAnnotations.some(e => e.id === id)) {
      deleteExternalAnnotation(id);
      if (selectionRef.current.annotationId === id) {
        selectionRef.current = { ...selectionRef.current, annotationId: null };
        setSelectedAnnotationId(null);
      }
      return;
    }
    // Checkbox deletion is one composite action: visual state and generated
    // annotation must travel together through history.
    if (id.startsWith('ann-checkbox-')) {
      if (ann) {
        const beforeSelection = selectionRef.current;
        const beforeOverrides = [...checkbox.overrides.entries()] as CheckboxOverrideSnapshot;
        const annotationIndex = annotationsRef.current.findIndex((item) => item.id === id);
        checkbox.revertOverride(ann.blockId);
        removeAnnotation(id);
        if (history === 'record') annotationHistory.record({
          kind: 'checkbox',
          mutation: {
            blockId: ann.blockId,
            beforeOverrides,
            afterOverrides: beforeOverrides.filter(([blockId]) => blockId !== ann.blockId),
            beforeAnnotations: [{ annotation: ann, index: annotationIndex }],
            afterAnnotations: [],
          },
          beforeSelection,
          afterSelection: selectionRef.current,
        });
        return;
      }
      removeAnnotation(id);
      return;
    }
    const index = annotationsRef.current.findIndex((annotation) => annotation.id === id);
    if (!ann || index < 0) {
      removeAnnotation(id);
      return;
    }
    const beforeSelection = selectionRef.current;
    removeAnnotation(id);
    if (history === 'record' && isHumanHistoryMutation(ann)) {
      annotationHistory.record({
        kind: 'annotation',
        mutation: { kind: 'delete', item: ann, index },
        beforeSelection,
        afterSelection: selectionRef.current,
      });
    }
  };
  const handleDeleteAnnotation = (id: string) => deleteAnnotation(id, 'record');
  const deleteAnnotationSilently = (id: string) => deleteAnnotation(id, 'silent');

  const editAnnotation = (
    id: string,
    updates: Partial<Annotation>,
    history: 'record' | 'silent',
  ) => {
    if (documentReadOnly) return;
    const ann = allAnnotations.find(a => a.id === id);
    if (ann?.source) annotationHistory.clear();
    if (ann?.source && externalAnnotations.some(e => e.id === id)) {
      updateExternalAnnotation(id, updates);
      return;
    }
    if (!ann) return;
    const after = { ...ann, ...updates };
    annotationsRef.current = annotationsRef.current.map((annotation) => annotation.id === id ? after : annotation);
    setAnnotations(annotationsRef.current);
    if (history === 'record' && isHumanHistoryMutation(ann)) {
      annotationHistory.record({
        kind: 'annotation',
        mutation: { kind: 'edit', before: ann, after },
        beforeSelection: selectionRef.current,
        afterSelection: selectionRef.current,
      });
    }
  };
  const handleEditAnnotation = (id: string, updates: Partial<Annotation>) =>
    editAnnotation(id, updates, 'record');

  // The person's Reply in the annotations panel: built like a browser agent's
  // reply (the parent's place, threaded under it), then added like any
  // comment the person makes, with its undo step and the highlight a redo or
  // a draft restore would paint for it.
  const handleReplyToAnnotation = (parentId: string, reply: { text: string; mentions?: readonly string[] }) => {
    if (documentReadOnly) return;
    const parent = allAnnotations.find((a) => a.id === parentId);
    if (!parent) return;
    const annotation = buildReplyAnnotation(parent, {
      id: generateId('reply'),
      text: reply.text,
      createdA: Date.now(),
      author: getIdentity(),
      mentions: reply.mentions,
    });
    handleAddAnnotation(annotation);
    if (annotationOwnsHighlight(annotation)) viewerRef.current?.applySharedAnnotations([annotation]);
  };
  const editAnnotationSilently = (id: string, updates: Partial<Annotation>) =>
    editAnnotation(id, updates, 'silent');

  // --- Cross-file annotations (multi-document annotate sessions) ---------------
  // A folder session's feedback is spread over many documents, but the panel
  // only ever showed the open one. These derive the "All files" view: every
  // document that carries feedback, the open one first.
  const currentDocumentPath = linkedDocHook.filepath ?? sourceFilePath ?? null;
  // The open document's group key. A plan-review session's document is the plan
  // itself, which has no path (`sourceFilePath` is annotate-only), so keying the
  // group by path alone dropped it from the "All files" list entirely — the
  // plan's own comments were neither shown nor counted. The synthetic key keeps
  // it in the list; it is still the OPEN document, so its group is `isCurrent`
  // and the panel routes select/edit/delete to the live host state, not to the
  // cross-document store.
  const currentDocumentGroupKey = currentDocumentPath ?? ROOT_DOCUMENT_GROUP_KEY;
  const currentDocumentGroupLabel = currentDocumentPath
    ? undefined
    : (annotateMode ? '(this document)' : '(this plan)');

  const annotationDocumentRoots = useMemo(() => {
    const roots = fileBrowser.dirs.filter((d) => !d.isVault).map((d) => d.path);
    if (projectRoot) roots.push(projectRoot);
    return roots;
  }, [fileBrowser.dirs, projectRoot]);

  // The review loop's threads in the panel (null while unavailable: the panel is today's).
  const reviewHere = useCallback((top: ReviewThreadNode) => {
    const on = top.on;
    if (on.kind === 'message') {
      const current = selectedMessageId ?? '';
      return on.message_id === current || (on.message_id === '' && current === (reviewOpenedMessageRef.current ?? ''));
    }
    if (on.kind === 'file') {
      const current = linkedDocHook.isActive ? linkedDocHook.filepath : annotateMode ? (sourceFilePath || 'document') : null;
      return current !== null && on.path === current;
    }
    return !annotateMode && !linkedDocHook.isActive;
  }, [selectedMessageId, linkedDocHook.isActive, linkedDocHook.filepath, annotateMode, sourceFilePath]);
  // A sent comment the page no longer holds (the page was reloaded, or it came from another tab) is drawn again
  // from the journal: back among the page's annotations, its highlight painted, never sent again
  // (`reviewLoopDraftGoesNow` leaves what was sent alone).
  const reviewView = reviewLoop.available ? reviewLoop.state?.view : undefined;
  // Where each thread on the document shown is, its lines followed through the text's changes (packages/core/place.ts).
  const reviewPlaces = useMemo(
    () => reviewLoopPlaces({
      view: reviewView,
      text: displayedMarkdown,
      previous: [shownTexts.previous, previousPlan].filter((text): text is string => typeof text === 'string'),
      blocks,
      here: reviewHere,
    }),
    [reviewView, displayedMarkdown, shownTexts.previous, previousPlan, blocks, reviewHere],
  );
  useEffect(() => {
    if (!reviewView || isLoading) return;
    const current = annotationsRef.current;
    const held = new Set([...current, ...allAnnotations].map((annotation) => annotation.id));
    const added = reviewLoopSentToDraw({ view: reviewView, held, here: reviewHere, places: reviewPlaces });
    if (added.length === 0) return;
    annotationsRef.current = [...current, ...added];
    setAnnotations(annotationsRef.current);
    // Painted once the text is drawn; never cancelled by this effect running again for the annotations it just added.
    setTimeout(() => viewerRef.current?.applySharedAnnotations(added.filter(annotationOwnsHighlight)), 100);
  }, [reviewView, isLoading, allAnnotations, reviewHere, reviewPlaces]);
  const reviewPanel = useReviewLoopPanel({
    loop: reviewLoop,
    annotations: allAnnotations,
    here: reviewHere,
    person: getIdentity(),
    // Once decided, the review is closed: the page brought back is to be read.
    readOnly: documentReadOnly || !!submitted,
    addDraft: (annotation, paint) => {
      handleAddAnnotation(annotation);
      if (paint) viewerRef.current?.applySharedAnnotations([annotation]);
    },
    sendNow: sendReviewDraftsNow,
    select: handleSelectAnnotation,
    reply: handleReplyToAnnotation,
    edit: handleEditAnnotation,
    notify: (message) => toast.error(message),
    // The threads go under their passage wherever the viewer draws blocks; an HTML page keeps them in the panel.
    threadsInText: renderAs !== 'html' && !isEditingMarkdown && !isPlanDiffActive,
    blocks,
    selected: selectedAnnotationId,
    places: reviewPlaces,
  });

  const annotationDocumentGroups = useMemo(() => {
    return buildAnnotationDocumentGroups({
      cached: Array.from(linkedDocHook.getDocAnnotations(), ([filepath, entry]) => [filepath, entry.annotations] as const),
      current: {
        key: currentDocumentGroupKey,
        label: currentDocumentGroupLabel,
        // With the review loop, the open document's cards are the panel's (the agent's replies, the folds).
        annotations: reviewPanel?.annotations ?? allAnnotations,
      },
      roots: annotationDocumentRoots,
      // A review of several files lists them in review order.
      order: bundlePaths,
    });
  }, [
    linkedDocHook.getDocAnnotations,
    allAnnotations,
    reviewPanel?.annotations,
    currentDocumentGroupKey,
    currentDocumentGroupLabel,
    annotationDocumentRoots,
    bundlePaths,
  ]);

  const otherDocumentAnnotationCount = useMemo(
    () => annotationDocumentGroups.reduce((n, g) => (g.isCurrent ? n : n + g.annotations.length), 0),
    [annotationDocumentGroups],
  );
  // The toggle only exists where it answers something: feedback outside the
  // open document. Message multi-select owns its own cross-message surface.
  const isMultiDocumentSession = otherDocumentAnnotationCount > 0 && !messageMultiSelectMode;

  const [annotationScopeChoice, setAnnotationScopeChoice] = useState<AnnotationScope>(
    () => getAnnotationScopePreference() ?? 'current',
  );
  const scopeAnnotationCountRef = useRef(allAnnotations.length);
  scopeAnnotationCountRef.current = allAnnotations.length;
  const otherDocumentAnnotationCountRef = useRef(otherDocumentAnnotationCount);
  otherDocumentAnnotationCountRef.current = otherDocumentAnnotationCount;
  // A document opened by clicking a card in the All files list: that list is
  // where the reviewer was, so the arrival must not re-resolve the scope out
  // from under them.
  const scopeKeptForPathRef = useRef<string | null>(null);
  // Re-resolve on every other document change, so landing on a file with no
  // feedback while feedback exists elsewhere opens on All files instead of "No
  // annotations yet". Within a document the user's toggle is authoritative.
  useEffect(() => {
    if (scopeKeptForPathRef.current !== null && scopeKeptForPathRef.current === currentDocumentPath) {
      scopeKeptForPathRef.current = null;
      return;
    }
    scopeKeptForPathRef.current = null;
    setAnnotationScopeChoice(resolveInitialAnnotationScope({
      saved: getAnnotationScopePreference(),
      currentCount: scopeAnnotationCountRef.current,
      otherCount: otherDocumentAnnotationCountRef.current,
    }));
    // Keyed on the open document only: recomputing as annotations change would
    // yank the view out from under a toggle the user just made.
  }, [currentDocumentPath]);

  const annotationScope: AnnotationScope = isMultiDocumentSession ? annotationScopeChoice : 'current';
  const handleAnnotationScopeChange = React.useCallback((scope: AnnotationScope) => {
    setAnnotationScopeChoice(scope);
    setAnnotationScopePreference(scope);
  }, []);

  /** Open a document the way a sidebar click would, so the file browser's
   *  active file, the doc URL and the linked document stay in step. */
  const navigateToDocument = React.useCallback(async (path: string): Promise<void> => {
    // Same rule a link click between HTML documents follows (#1532): an
    // HTML destination owns the viewport, so arriving there must not pop the
    // left sidebar open. A markdown destination keeps the markdown
    // convention, where the sidebar's "Viewing / Back to …" header is the
    // way out.
    const openOptions = documentRendersHtml(path, convertHtml) ? { revealSidebar: false } : undefined;
    if (bundleFiles && annotateBundleIndexOf(bundleFiles, path) >= 0) {
      await openBundleFile(path, openOptions);
      return;
    }
    const dir = fileBrowser.dirs.find((d) => !d.isVault && pathIsInsideDir(path, d.path))?.path;
    if (dir) {
      await handleFileBrowserSelect(path, dir, openOptions);
      return;
    }
    // A linked-doc session's source document is reached by going back, not by
    // opening it as a linked doc (useLinkedDoc treats that as a backlink).
    if (sourceFilePath && path === sourceFilePath && linkedDocHook.isActive) {
      // Every caller of this scrolls to its own target once the root is back.
      handleLinkedDocBack({ restoreScroll: false });
      return;
    }
    await linkedDocHook.open(path, undefined, undefined, openOptions);
  }, [bundleFiles, convertHtml, fileBrowser.dirs, handleFileBrowserSelect, handleLinkedDocBack, linkedDocHook, openBundleFile, sourceFilePath]);

  const jumpToAnnotation = useAnnotationJump({
    currentPath: currentDocumentPath,
    navigate: navigateToDocument,
    select: handleSelectAnnotation,
  });

  const handleSelectAnnotationInDocument = React.useCallback((path: string, id: string) => {
    if (path !== currentDocumentPath) scopeKeptForPathRef.current = path;
    jumpToAnnotation(path, id);
  }, [currentDocumentPath, jumpToAnnotation]);

  // Cross-file edits/deletes write straight into the owning document's stored
  // annotations. They are deliberately NOT recorded in the annotation history:
  // that stack describes the open document's surface, and an entry that undoes
  // into a document you are not looking at would restore invisible state.
  // `updateStoredAnnotations` returns false when the path names no stored
  // document — including the open one, whose annotations are host state. Acting
  // on that return is what keeps a cross-file Edit/Delete from being a silent
  // no-op: the open document falls back to the live mutators, and anything else
  // says so instead of appearing to work.
  const applyCrossDocumentMutation = React.useCallback((
    path: string,
    update: (annotations: Annotation[]) => Annotation[],
    live: () => void,
  ) => {
    if (documentReadOnly) return;
    if (linkedDocHook.updateStoredAnnotations(path, update)) return;
    if (normalizeBrowserPath(path) === normalizeBrowserPath(currentDocumentGroupKey)) {
      live();
      return;
    }
    toast.error('Could not update that comment', {
      description: 'Open the file it belongs to and try again.',
    });
  }, [currentDocumentGroupKey, documentReadOnly, linkedDocHook]);

  const handleDeleteAnnotationInDocument = React.useCallback((path: string, id: string) => {
    applyCrossDocumentMutation(
      path,
      (anns) => anns.filter((a) => a.id !== id),
      () => handleDeleteAnnotation(id),
    );
  }, [applyCrossDocumentMutation, handleDeleteAnnotation]);

  const handleEditAnnotationInDocument = React.useCallback((path: string, id: string, updates: Partial<Annotation>) => {
    applyCrossDocumentMutation(
      path,
      (anns) => anns.map((a) => (a.id === id ? { ...a, ...updates } : a)),
      () => handleEditAnnotation(id, updates),
    );
  }, [applyCrossDocumentMutation, handleEditAnnotation]);

  // WebMCP (browser-agent tools). The hook detects `document.modelContext`
  // once and does nothing in a browser without it; the banner state below
  // is only ever set by the agent's `nudge_user` tool.
  const [agentNudge, setAgentNudge] = useState<{ key: number; message: string } | null>(null);
  const showAgentNudge = useCallback((message: string) => {
    setAgentNudge({ key: Date.now(), message });
  }, []);
  const webmcpActivity = useWebMcpActivity();
  const webmcp = useDocumentWebMcp({
    isApiMode,
    isSharedSession,
    goalSetupMode,
    annotateMode,
    annotateSource,
    liveApp,
    livePageUrl,
    archiveMode: archive.archiveMode,
    gate,
    submitted,
    renderAs,
    rawHtml,
    displayedMarkdown,
    blocks,
    allAnnotations,
    isEditingMarkdown,
    editorDiffersFromBaseline,
    sourceStale: !!activeEditableDocument?.missingOnDisk || !!activeEditableDocument?.diskConflict,
    sourceFilePath,
    sourceInfo,
    versionInfo,
    linkedDoc: {
      isActive: linkedDocHook.isActive,
      filepath: linkedDocHook.filepath,
      error: linkedDocHook.error,
      getDocAnnotations: linkedDocHook.getDocAnnotations,
      open: (path: string) => linkedDocHook.open(path),
      cancelScrollRestore: linkedDocHook.cancelScrollRestore,
    },
    fileBrowserDirs: navigatorFileBrowser.dirs,
    fileBrowserActiveFile: fileBrowser.activeFile,
    openFolderFile: handleFileBrowserSelect,
    viewerRef,
    scrollViewport,
    addAnnotation: (annotation) => {
      annotationHistory.clear();
      handleAddAnnotation(annotation);
    },
    editAnnotation: (id, patch) => {
      annotationHistory.clear();
      editAnnotationSilently(id, patch);
    },
    deleteAnnotation: (id) => {
      annotationHistory.clear();
      deleteAnnotationSilently(id);
    },
    selectAnnotation: handleSelectAnnotation,
    showBanner: showAgentNudge,
  });
  const agentHasComments = allAnnotations.some((a) => a.source === 'browser-agent');

  const handleIdentityChange = useCallback((oldIdentity: string, newIdentity: string) => {
    if (documentReadOnly) return;
    annotationHistory.clear();
    setAnnotations(prev => prev.map(ann =>
      ann.author === oldIdentity ? { ...ann, author: newIdentity } : ann
    ));
    setCodeAnnotations(prev => prev.map(ann =>
      ann.author === oldIdentity ? { ...ann, author: newIdentity } : ann
    ));
  }, [annotationHistory, documentReadOnly]);

  const handleAddGlobalAttachment = (image: ImageAttachment) => {
    if (documentReadOnly) return;
    setGlobalAttachments(prev => [...prev, image]);
  };

  const handleRemoveGlobalAttachment = (path: string) => {
    if (documentReadOnly) return;
    setGlobalAttachments(prev => prev.filter(p => p.path !== path));
  };


  const handleTocNavigate = (_blockId: string) => {
    // TableOfContents scrolls to the heading itself; a Back restore still
    // settling must not undo that.
    linkedDocHook.cancelScrollRestore();
  };

  const aiAnnotationsContext = useMemo(
    () => hasAnyAnnotations ? annotationsOutput : undefined,
    [annotationsOutput, hasAnyAnnotations],
  );

  // The same annotations as a plain draft list, for the agents that act on
  // what they read ("Ask this session", the agent terminal): never the
  // feedback export, which they would carry out before Submit (#1748). Read
  // per question, so it costs nothing when nobody asks.
  const getAIDraftList = useCallback(() => {
    const sections = getFeedbackSections();
    return formatDraftAnnotationsForAsk({
      annotations: sections.annotations,
      blocks: sections.blocks,
      globalAttachments: sections.globalAttachments,
      documents: sections.linkedDocuments,
      codeAnnotations,
      editorAnnotations,
    });
  }, [getFeedbackSections, codeAnnotations, editorAnnotations]);

  const aiDocumentPath = linkedDocHook.isActive
    ? linkedDocHook.filepath ?? 'linked document'
    : sourceFilePath ?? (annotateSource === 'message' ? 'agent message' : annotateSource === 'folder' ? 'folder document' : 'plan');
  const aiSourceInfo = linkedDocHook.isActive ? linkedDocHook.filepath ?? undefined : sourceInfo;
  const aiSourceConverted = linkedDocHook.isActive
    ? (linkedDocHook.getDocAnnotations().get(linkedDocHook.filepath ?? '')?.isConverted ?? false)
    : sourceConverted;
  // renderAs now tracks the active file (plan, linked doc, or folder file), so the AI
  // sees the current surface's mode — raw HTML for an .html file, markdown otherwise.
  const aiRenderAs = renderAs;
  const aiDocumentMode = annotateMode || linkedDocHook.isActive;
  const hasAIDocumentContext =
    !aiDocumentMode ||
    annotateSource !== 'folder' ||
    linkedDocHook.isActive ||
    !!sourceFilePath;

  const aiContext = useMemo<AIContext | null>(() => {
    if (!aiSessionEnabled || archive.archiveMode || goalSetupMode) return null;
    if (aiDocumentMode && !hasAIDocumentContext) return null;

    if (aiDocumentMode) {
      return {
        mode: 'annotate',
        annotate: {
          content: aiRenderAs === 'html' && rawHtml ? rawHtml : displayedMarkdown,
          filePath: aiDocumentPath,
          sourceInfo: aiSourceInfo,
          sourceConverted: aiSourceConverted,
          renderAs: aiRenderAs,
          annotations: aiAnnotationsContext,
          // "annotating mock.html, file 2 of 3" in a review of several files.
          ...(bundleFiles && bundleIndex >= 0 && linkedDocHook.isActive
            ? { bundlePosition: { index: bundleIndex + 1, total: bundleFiles.length } }
            : {}),
        },
      };
    }

    return {
      mode: 'plan-review',
      plan: {
        plan: markdown,
        previousPlan: previousPlan ?? undefined,
        version: versionInfo?.version,
        totalVersions: versionInfo?.totalVersions,
        project: versionInfo?.project,
        annotations: aiAnnotationsContext,
      },
    };
  }, [
    aiAnnotationsContext,
    aiDocumentPath,
    aiRenderAs,
    aiSessionEnabled,
    aiSourceConverted,
    aiSourceInfo,
    aiDocumentMode,
    hasAIDocumentContext,
    archive.archiveMode,
    displayedMarkdown,
    goalSetupMode,
    markdown,
    previousPlan,
    rawHtml,
    renderAs,
    versionInfo,
    bundleFiles,
    bundleIndex,
    linkedDocHook.isActive,
  ]);

  // What is on screen, for the note a question carries when it changed.
  const aiAskDocument = useMemo<AskDocument | null>(() => {
    if (!aiContext) return null;
    if (aiContext.mode === 'plan-review') {
      return describeAskDocument({
        kind: 'plan',
        path: planPath,
        ownPath: planOwnFilePath,
        version: versionInfo?.version,
        content: markdown,
      });
    }
    if (aiContext.mode !== 'annotate') return null;
    return describeAskDocument({
      kind: 'document',
      path: aiDocumentPath,
      sourceUrl: liveApp?.targetUrl ?? aiSourceInfo,
      label: annotateSource === 'message' && !linkedDocHook.isActive ? "the agent's message" : undefined,
      renderAs: aiRenderAs,
      converted: aiSourceConverted,
      position: aiContext.annotate.bundlePosition,
      content: aiContext.annotate.content,
    });
  }, [aiContext, aiDocumentPath, aiRenderAs, aiSourceConverted, aiSourceInfo, annotateSource, linkedDocHook.isActive, liveApp, markdown, planOwnFilePath, planPath, versionInfo]);
  // What the agent was last told about the document, recorded once a question
  // carrying it reached the session.
  const askDocumentLatchRef = useRef<AskDocumentLatch>(EMPTY_ASK_DOCUMENT_LATCH);

  const aiChat = useAIChat({
    storageKey: isLoading ? null : aiChatStorageKey(currentServerSession(), 'editor'),
    context: aiContext,
    providerId: aiConfig.providerId,
    model: aiConfig.model,
    reasoningEffort: aiConfig.reasoningEffort,
    threadTitle: aiDocumentMode ? 'Document chat' : 'Plan chat',
  });
  const {
    messages: aiMessages,
    isCreatingSession: aiIsCreatingSession,
    isStreaming: aiIsStreaming,
    permissionRequests: aiPermissionRequests,
    respondToPermission: respondToAIPermission,
    ask: askAI,
    abort: abortAI,
    resetSession: resetAISession,
    resetThread: resetAIThread,
    newChat: startNewAIChat,
    sessionId: aiSessionId,
  } = aiChat;
  const canUseAI = aiAvailable && aiContext !== null;
  const canUseAskAI = canUseAI || isAgentTerminalReady;
  const canUseDocumentAskAI = canUseAskAI;
  const visibleAIMessages = isAgentTerminalReady ? [] : aiMessages;
  const visibleAIProviders = useMemo<AIProviderOption[]>(
    () => isAgentTerminalReady ? [{ id: 'agent-terminal', name: 'Agent terminal' }] : aiProviders,
    [aiProviders, isAgentTerminalReady],
  );
  const visibleAIConfig = isAgentTerminalReady
    ? { providerId: 'agent-terminal', model: null, reasoningEffort: null }
    : aiConfig;

  const terminalAskReadableFilePath = useMemo(() => {
    if (linkedDocHook.isActive && linkedDocHook.filepath) return linkedDocHook.filepath;
    if (sourceFilePath) return sourceFilePath;
    if (fileBrowser.activeFile) return fileBrowser.activeFile;
    return null;
  }, [fileBrowser.activeFile, linkedDocHook.filepath, linkedDocHook.isActive, sourceFilePath]);

  // One mapping for both Ask AI paths (agent terminal and side chat / Ask this
  // session); see `askScope.ts`.
  const askScopeFromContext = useCallback(
    (context?: CommentAskAIContext) =>
      askScopeFromContextFor(context, { documentPath: aiDocumentPath, sourceConverted: aiSourceConverted }),
    [aiDocumentPath, aiSourceConverted],
  );

  // The draft list the agent terminal last received (per terminal session), so
  // an unchanged list is not pasted into it on every question (#1748).
  const terminalDeliveredDraftsRef = useRef<{ sessionId: string; text: string } | null>(null);
  const buildAgentAskPrompt = useCallback((question: string, context?: CommentAskAIContext) => {
    const scopedQuestion = buildDefaultPrompt({
      prompt: question,
      scope: askScopeFromContext(context),
    });
    const terminalSession = String(agentTerminalSessionId ?? 'none');
    const draftList = getAIDraftList();
    const draftAnnotations = draftAnnotationsToSend(terminalDeliveredDraftsRef.current, terminalSession, draftList);
    const prompt = buildTerminalAskPrompt({
      scopedQuestion,
      documentPath: aiDocumentPath,
      draftAnnotations,
      readableFilePath: terminalAskReadableFilePath,
      inlineDocument: terminalAskReadableFilePath
        ? null
        : {
            label: aiRenderAs === 'html' ? 'Current document HTML' : 'Current document text',
            content: aiRenderAs === 'html' && rawHtml ? rawHtml : displayedMarkdown,
          },
    });
    // Called once the prompt reached the terminal.
    const markSent = () => {
      terminalDeliveredDraftsRef.current = { sessionId: terminalSession, text: draftList };
    };
    return { prompt, markSent };
  }, [agentTerminalSessionId, getAIDraftList, aiDocumentPath, aiRenderAs, askScopeFromContext, displayedMarkdown, rawHtml, terminalAskReadableFilePath]);

  // One Ask AI chat for the whole Plannotator session (#1001): switching files,
  // linked documents, Back and plan revisions all keep it (each question then
  // names what is on screen, see `askDocumentContext.ts`). Only archive and
  // goal setup, which are other contexts, start their own. "New chat" is the
  // explicit way to start fresh.
  const aiDocumentKey = archive.archiveMode ? 'archive' : goalSetupMode ? 'goal-setup' : 'session';
  const previousAIDocumentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!aiSessionEnabled) return;
    if (previousAIDocumentKeyRef.current && previousAIDocumentKeyRef.current !== aiDocumentKey) {
      resetAIThread();
    }
    previousAIDocumentKeyRef.current = aiDocumentKey;
  }, [aiDocumentKey, aiSessionEnabled, resetAIThread]);

  // Provider/model/effort selection logic lives in the shared hook above (incl.
  // per-model reasoning effort); the app only composes the session reset (the
  // hook can't own it — see the cycle note in useAIProviderConfig).
  const handleAIConfigChange = useCallback((config: { providerId?: string | null; model?: string | null; reasoningEffort?: string | null }) => {
    // Switching the picker to a provider is an explicit gesture — activate it
    // so its deferred model discovery (Codex) refreshes the advertised list.
    if (config.providerId) activateAIProvider(config.providerId);
    applyConfigChange(config);
    resetAISession();
  }, [activateAIProvider, applyConfigChange, resetAISession]);

  // "Ask this session": the busy choice re-asks the same question with a busy
  // policy. There is no fallback to another provider: a server with a bridge
  // offers nothing else. Undefined unless the server offers a bridge, so hosts
  // without one render exactly what they did before.
  const retryAI = aiChat.retry;
  const hasSessionBridge = useMemo(() => aiProviders.some(isSessionBridgeProvider), [aiProviders]);
  const handleSessionAskAction = useCallback((questionId: string, action: SessionAskAction) => {
    void retryAI(questionId, { busyPolicy: action });
  }, [retryAI]);

  // Opening the Ask AI surface with a provider selected is the other explicit
  // gesture that should surface the provider's real model list.
  // isRightPanelVisible, not effectivePanelOpen: a right-docked Agent TUI
  // suppresses the panel without closing it, and kicking off provider model
  // discovery for a surface nobody can see is exactly the eager work this
  // gesture-gated effect exists to avoid.
  const aiSurfaceOpen = isCompactTouchLayout
    ? compactPlanSurface.type === 'ai'
    : isRightPanelVisible && rightSidebarTab === 'ai';
  useEffect(() => {
    if (!aiAvailable || !aiSurfaceOpen) return;
    activateAIProvider(aiConfig.providerId);
  }, [aiAvailable, aiSurfaceOpen, aiConfig.providerId, activateAIProvider]);

  const openAIChat = useCallback(() => {
    if (isCompactTouchLayout) {
      openCompactPlanSurface('ai');
      return;
    }
    if (wideModeType !== null) {
      exitWideMode({ restore: false, panelOpen: true });
    }
    setRightSidebarTab('ai');
    setIsPanelOpen(true);
  }, [exitWideMode, isCompactTouchLayout, openCompactPlanSurface, wideModeType]);

  const handleAskAI = useCallback((question: string, context?: CommentAskAIContext): boolean => {
    if (isAgentTerminalReady) {
      const terminalAsk = buildAgentAskPrompt(question, context);
      if (sendToAgentTerminal(terminalAsk.prompt)) {
        terminalAsk.markSent();
        return true;
      }
      handleAgentTerminalReadyChange(false);
      if (!canUseAI) {
        toast.error('Agent terminal is not ready');
        return false;
      }
    }

    if (!canUseAI) {
      toast.error('Ask AI is unavailable');
      return false;
    }
    openAIChat();
    const documentParams = askDocumentParams(askDocumentLatchRef, aiAskDocument, {
      hasSession: !!aiSessionId,
      sessionBridge: hasSessionBridge,
    });
    askAI({
      prompt: question,
      scope: askScopeFromContext(context),
      // Decided at submission, so a retry ("Ask when it finishes") keeps the
      // document it was asked about even if the reviewer moved on.
      ...documentParams,
      ...askAIAnnotationParams({
        sessionBridge: hasSessionBridge,
        hasSession: !!aiSessionId,
        feedbackExport: aiAnnotationsContext,
        draftList: getAIDraftList,
      }),
    });
    return true;
  }, [
    aiAskDocument,
    aiAnnotationsContext,
    aiSessionId,
    getAIDraftList,
    hasSessionBridge,
    askAI,
    askScopeFromContext,
    buildAgentAskPrompt,
    canUseAI,
    handleAgentTerminalReadyChange,
    isAgentTerminalReady,
    openAIChat,
    sendToAgentTerminal,
  ]);

  const handleAskGeneralAI = useCallback((question: string) => {
    handleAskAI(question, { kind: 'general', label: aiDocumentMode ? 'Document' : 'Plan', sourcePath: aiDocumentPath });
  }, [aiDocumentMode, aiDocumentPath, handleAskAI]);

  // Bot callback config — read once from URL search params (?cb=&ct=)
  // TODO: bot callbacks post shareUrl which doesn't include code-file annotations.
  // If a user adds code comments and hits the callback button, those comments are silently dropped.
  // Fix: either disable callbacks when codeAnnotations exist, or include annotationsOutput in the payload.
  const callbackConfig = React.useMemo(() => getCallbackConfig(), []);
  // The bot's answer may name where the link came from: the done screen shows
  // it as a link the person clicks (never an automatic move; see callback.ts).
  const [callbackReturnLink, setCallbackReturnLink] = useState<ReturnLink | null>(null);

  const callCallback = React.useCallback(async (action: CallbackAction) => {
    if (!callbackConfig || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const callbackShareUrl = await ensureShareLink();
      if (!callbackShareUrl) {
        toast.error('Failed to create share link');
        return;
      }
      const result = await executeCallback(action, callbackConfig, callbackShareUrl);
      if (result) {
        if (result.type === 'success') {
          toast.success(result.message);
          setCallbackReturnLink(result.returnLink ?? null);
          setSubmitted(action === CallbackAction.Approve ? 'approved' : 'denied');
        } else {
          toast.error(result.message);
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [callbackConfig, ensureShareLink, isSubmitting]);

  const handleCallbackApprove = React.useCallback(() => callCallback(CallbackAction.Approve), [callCallback]);
  const handleCallbackFeedback = React.useCallback(() => callCallback(CallbackAction.Feedback), [callCallback]);

  // Quick-save handlers for export dropdown and keyboard shortcut
  const handleDownloadAnnotations = () => {
    const output = getCurrentFeedbackPayload(undefined, { withSent: true });
    const blob = new Blob([output], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'annotations.md';
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Downloaded annotations');
  };

  const handleQuickSaveToNotes = async (target: 'obsidian' | 'bear' | 'octarine' | 'notion') => {
    if (documentReadOnly) return;
    // A live-app session (or a folder session with no file open) has no
    // document text; saving would write an empty note. Plan review always
    // has text, so this never fires there.
    if (!notesSaveAvailable) {
      toast.error('No document text to save in this session');
      return;
    }

    const body: { obsidian?: object; bear?: object; octarine?: object; notion?: object } = {};
    // Mid-edit saves describe the live buffer, matching handleApprove.
    const quickSaveMarkdown = isEditingMarkdown
      ? markdownEditorHandleRef.current?.getMarkdown() ?? displayedMarkdown
      : displayedMarkdown;

    if (target === 'obsidian') {
      const s = getObsidianSettings();
      const vaultPath = getEffectiveVaultPath(s);
      if (vaultPath) {
        body.obsidian = {
          vaultPath,
          folder: s.folder || 'plannotator',
          plan: quickSaveMarkdown,
          ...(s.filenameFormat && { filenameFormat: s.filenameFormat }),
          ...(s.filenameSeparator && s.filenameSeparator !== 'space' && { filenameSeparator: s.filenameSeparator }),
        };
      }
    }
    if (target === 'bear') {
      const bs = getBearSettings();
      body.bear = {
        plan: quickSaveMarkdown,
        customTags: bs.customTags,
        tagPosition: bs.tagPosition,
      };
    }
    if (target === 'octarine') {
      const os = getOctarineSettings();
      body.octarine = {
        plan: quickSaveMarkdown,
        workspace: os.workspace,
        folder: os.folder || 'plannotator',
      };
    }

    if (target === 'notion') {
      const parentPageId = getNotionParentPageId();
      if (parentPageId) body.notion = { plan: quickSaveMarkdown, parentPageId };
    }

    const targetName = target === 'obsidian' ? 'Obsidian' : target === 'bear' ? 'Bear' : target === 'octarine' ? 'Octarine' : 'Notion';
    try {
      const res = await fetch('/api/save-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withServerSession(body)),
      });
      if (await noteServerSessionMismatch(res)) {
        toast.error('This review was replaced. Reload the page.');
        return;
      }
      const data = await res.json();
      const result = data.results?.[target];
      if (result?.success) {
        toast.success(`Saved to ${targetName}`);
      } else {
        toast.error(result?.error || 'Save failed');
      }
    } catch {
      toast.error('Save failed');
    }
  };

  const handleSaveEditedSourceFile = useCallback(async (options?: { overwriteDiskConflict?: boolean }): Promise<boolean> => {
    const activeDocument = editableDocuments.getActiveDocumentLive();
    const activeSourceSave = activeDocument?.sourceSave;
    if (!activeDocument || !activeSourceSave?.enabled) {
      toast.error('This document cannot be saved to a file');
      return true;
    }

    const edited = isEditingMarkdown
      ? markdownEditorHandleRef.current?.getMarkdown()
      : activeDocument.currentText;
    if (edited == null) {
      toast.error('Editor is not ready');
      return true;
    }

    if (activeDocument.diskConflict && !options?.overwriteDiskConflict) {
      toast.error('Resolve the disk conflict first', {
        description: 'Choose Overwrite disk or Reload from disk.',
      });
      return true;
    }

    const saveBaseSource = options?.overwriteDiskConflict && activeDocument.diskConflict
      ? activeDocument.diskConflict.sourceSave
      : activeSourceSave;
    const savedChangeBaseText = options?.overwriteDiskConflict
      ? activeDocument.diskConflict?.text
      : undefined;
    const savedChangeBaseHash = options?.overwriteDiskConflict
      ? activeDocument.diskConflict?.sourceSave.hash
      : undefined;

    editableDocuments.updateActiveText(edited);
    editableDocuments.markSaving(activeDocument.key);
    try {
      const res = await fetch('/api/source/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withServerSession({
          path: saveBaseSource.scope === 'folder-file' ? saveBaseSource.path : undefined,
          text: edited,
          baseHash: saveBaseSource.hash,
          baseMtimeMs: saveBaseSource.mtimeMs,
          baseEol: saveBaseSource.eol,
          allowMissingBase: true,
        })),
      });
      // A tab on a port a newer session took over: show the reload prompt, write nothing.
      if (await noteServerSessionMismatch(res)) {
        editableDocuments.markError(activeDocument.key, 'This review was replaced; reload the page.');
        return true;
      }
      const data = (await res.json()) as SourceSaveResponse;

      if (!res.ok || !data.ok) {
        const message = !data.ok ? data.message : 'Save failed';
        if (!data.ok && data.code === 'conflict') {
          const hasConflictSnapshot = hasSourceSaveConflictSnapshot(data);
          if (hasConflictSnapshot) {
            const conflictSourceSave: EnabledSourceSaveCapability = {
              ...saveBaseSource,
              hash: data.currentHash,
              mtimeMs: data.currentMtimeMs,
              size: data.currentSize,
              eol: data.currentEol,
            };
            const result = editableDocuments.reconcileDiskSnapshot({
              key: activeDocument.key,
              text: data.currentText,
              sourceSave: conflictSourceSave,
            });
            if (result.type === 'conflict' && editableDocuments.getActiveKey() === activeDocument.key) {
              setEditorDirty(true);
              setEditorDiffersFromBaseline(true);
              setEditStats(computeEditStats(result.record.diskBaseline, result.record.currentText));
              scheduleDraftSave();
              toast.error('File changed on disk', {
                description: 'Choose whether to overwrite disk or reload the file.',
              });
            } else if (result.type === 'conflict') {
              scheduleDraftSave();
              toast.error('File changed on disk', {
                description: 'Choose whether to overwrite disk or reload the file.',
              });
            } else if (result.type === 'clean-updated') {
              noteRootDiskText(result.record);
              if (editableDocuments.getActiveKey() === activeDocument.key) {
                const remapped = applyEditedDocument(result.record.currentText);
                repaintHighlights(remapped);
                editSessionBaseRef.current = result.record.currentText;
                setEditorDirty(false);
                setEditorDiffersFromBaseline(false);
                setEditStats(null);
              }
              scheduleDraftSave();
              toast('File updated from disk', {
                description: `${result.record.basename} changed outside Plannotator, so it was reloaded instead of saved.`,
              });
            } else if (!editableDocuments.getDocument(activeDocument.key)?.diskConflict) {
              editableDocuments.markError(activeDocument.key, message);
              toast.error('File changed on disk', {
                description: 'Plannotator could not load the latest disk version. Try saving again.',
              });
            }
          } else {
            editableDocuments.markError(activeDocument.key, message);
            toast.error('File changed on disk', {
              description: 'Plannotator could not load the latest disk version. Try saving again.',
            });
          }
        } else {
          editableDocuments.markError(activeDocument.key, message);
          toast.error(message);
        }
        return true;
      }

      const nextSourceSave = {
        ...saveBaseSource,
        hash: data.hash,
        mtimeMs: data.mtimeMs,
        size: data.size,
        eol: data.eol,
      };
      editableDocuments.markSaved({
        key: activeDocument.key,
        text: edited,
        sourceSave: nextSourceSave,
        savedChangeBaseText,
        savedChangeBaseHash,
      });
      const normalizedEdited = edited.replace(/\r\n?/g, '\n');
      const savedChangedFromOpen = normalizedEdited !== activeDocument.sessionOpenText;
      editedMarkdownRef.current = null;
      if (editableDocuments.getActiveKey() === activeDocument.key) {
        const live = isEditingMarkdown ? markdownEditorHandleRef.current?.getMarkdown() : null;
        const normalizedLive = live?.replace(/\r\n?/g, '\n');
        editSessionBaseRef.current = normalizedEdited;
        const currentText = normalizedLive ?? editableDocuments.getDocument(activeDocument.key)?.currentText ?? normalizedEdited;
        if (currentText === normalizedEdited) {
          setEditorDirty(false);
          setEditorDiffersFromBaseline(false);
          setEditStats(null);
        } else {
          editableDocuments.updateActiveText(currentText, { forceNotify: true });
          setEditorDirty(true);
          setEditorDiffersFromBaseline(true);
          setEditStats(computeEditStats(normalizedEdited, currentText));
        }
      }
      if (savedChangedFromOpen && window.innerWidth >= 768) {
        setRightSidebarTab('annotations');
        setIsPanelOpen(true);
      }
      scheduleDraftSave();
      toast.success(`Saved ${activeSourceSave.basename}`);
      return true;
    } catch {
      editableDocuments.markError(activeDocument.key, 'Save failed');
      toast.error('Save failed');
      return true;
    }
  }, [applyEditedDocument, editableDocuments, isEditingMarkdown, noteRootDiskText, repaintHighlights, scheduleDraftSave]);

  const handleOverwriteDiskConflict = useCallback(() => {
    void handleSaveEditedSourceFile({ overwriteDiskConflict: true });
  }, [handleSaveEditedSourceFile]);

  const handleReloadDiskConflict = useCallback(() => {
    const activeDocument = editableDocuments.getActiveDocumentLive();
    if (!activeDocument?.diskConflict) return;
    const reloaded = editableDocuments.reloadDiskConflict(activeDocument.key);
    if (!reloaded) return;
    noteRootDiskText(reloaded);
    const remapped = applyEditedDocument(reloaded.currentText);
    repaintHighlights(remapped);
    editSessionBaseRef.current = reloaded.currentText;
    setEditorDirty(false);
    setEditorDiffersFromBaseline(false);
    setEditStats(null);
    scheduleDraftSave();
    toast.success(`Reloaded ${reloaded.basename} from disk`);
  }, [applyEditedDocument, editableDocuments, noteRootDiskText, repaintHighlights, scheduleDraftSave]);

  // Agent Instructions — copy a clipboard payload teaching external agents
  // (Claude Code, Codex, etc.) how to POST annotations into this session via
  // /api/external-annotations. The instruction body lives in a separate module
  // (utils/agentInstructions.ts) so it's easy to edit independently of UI code.
  const handleCopyAgentInstructions = async () => {
    // Annotate sessions get the document twin: same endpoint and validator,
    // no deny/resubmit loop, plus the surface-specific targeting rules.
    const payload = annotateMode
      ? buildAnnotateAgentInstructions(
          window.location.origin,
          resolveAnnotateInstructionsSurface({ liveApp: !!liveApp, annotateSource, renderAs }),
        )
      : buildPlanAgentInstructions(window.location.origin);
    if (await copyTextToClipboard(payload)) {
      toast.success('Agent instructions copied');
    } else {
      toast.error('Failed to copy');
    }
  };

  const handleCopyShareLink = async () => {
    const url = await ensureShareLink();
    if (!url) {
      setInitialExportTab('share');
      setShowExport(true);
      toast.error('Failed to create share link');
      return;
    }
    if (await copyTextToClipboard(url)) {
      toast.success('Share link copied');
    } else {
      toast.error('Failed to copy');
    }
  };

  // Cmd/Ctrl+S keyboard shortcut — while editing, save the active source file;
  // otherwise keep the existing default notes/export behavior.
  useEffect(() => {
    const handleSaveShortcut = (e: KeyboardEvent) => {
      if (e.key !== 's' || !(e.metaKey || e.ctrlKey)) return;
      if (documentReadOnly) return;

      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (showExport ||
          showSourceFileEditWarning ||
          showExitWarning || showPermissionModeSetup || pendingPasteImage) return;

      if (submitted || !isApiMode) return;

      if (isEditingMarkdown && editableDocuments.getActiveDocumentLive()?.sourceSave?.enabled) {
        e.preventDefault();
        void handleSaveEditedSourceFile();
        return;
      }

      e.preventDefault();

      const defaultApp = getDefaultNotesApp();
      const obsOk = isObsidianConfigured();
      const bearOk = getBearSettings().enabled;
      const octOk = isOctarineConfigured();
      const notionOk = isNotionConfigured();

      if (defaultApp === 'download') {
        handleDownloadAnnotations();
      } else if (defaultApp === 'obsidian' && obsOk) {
        handleQuickSaveToNotes('obsidian');
      } else if (defaultApp === 'bear' && bearOk) {
        handleQuickSaveToNotes('bear');
      } else if (defaultApp === 'octarine' && octOk) {
        handleQuickSaveToNotes('octarine');
      } else if (defaultApp === 'notion' && notionOk) {
        handleQuickSaveToNotes('notion');
      } else {
        setInitialExportTab('notes');
        setShowExport(true);
      }
    };

    window.addEventListener('keydown', handleSaveShortcut);
    return () => window.removeEventListener('keydown', handleSaveShortcut);
  }, [
    showExport, showSourceFileEditWarning, showExitWarning,
    showPermissionModeSetup, pendingPasteImage,
    submitted, isApiMode, documentReadOnly, isEditingMarkdown, handleSaveEditedSourceFile, displayedMarkdown, annotationsOutput,
  ]);

  const handlePrint = useCallback(() => {
    if (isHtmlSurface && viewerRef.current?.print) {
      viewerRef.current.print();
    } else {
      window.print();
    }
  }, [isHtmlSurface]);

  // Cmd/Ctrl+P keyboard shortcut — print the active document
  useEffect(() => {
    const handlePrintShortcut = (e: KeyboardEvent) => {
      const blocked = showExport ||
          showSourceFileEditWarning ||
          showExitWarning || showPermissionModeSetup || !!pendingPasteImage || submitted;
      if (!shouldPrintOnKey(e, blocked)) return;

      e.preventDefault();
      handlePrint();
    };

    window.addEventListener('keydown', handlePrintShortcut);
    return () => window.removeEventListener('keydown', handlePrintShortcut);
  }, [
    showExport, showSourceFileEditWarning, showExitWarning,
    showPermissionModeSetup, pendingPasteImage, submitted, handlePrint,
  ]);

  const agentName = useMemo(() => getAgentName(origin), [origin]);

  // Header handlers ref — stores latest handler references so the stable
  // callbacks below always call the current version without needing useCallback
  // dep arrays for every handler. This lets React.memo on AppHeader work.
  const headerHandlersRef = useRef({
    handleApprove,
    handleDeny,
    handleAnnotateApprove,
    handleAnnotateFeedback,
    handleAnnotateExit,
    handleQuickSaveToNotes,
    handleDownloadAnnotations,
    handleCopyAgentInstructions,
    handleCopyShareLink,
    getAgentWarning,
    getDocAnnotations: linkedDocHook.getDocAnnotations,
  });
  headerHandlersRef.current = {
    handleApprove,
    handleDeny,
    handleAnnotateApprove,
    handleAnnotateFeedback,
    handleAnnotateExit,
    handleQuickSaveToNotes,
    handleDownloadAnnotations,
    handleCopyAgentInstructions,
    handleCopyShareLink,
    getAgentWarning,
    getDocAnnotations: linkedDocHook.getDocAnnotations,
  };

  const handleHeaderAnnotateExit = useCallback(() => {
    const close = () => {
      if (hasFeedbackToSend) {
        setShowExitWarning(true);
      } else {
        headerHandlersRef.current.handleAnnotateExit();
      }
    };
    if (maybeConfirmUnsavedSourceFileEdits('close', close)) return;
    close();
  }, [hasFeedbackToSend, maybeConfirmUnsavedSourceFileEdits]);

  // --- Plan review's decision control (#1057) -----------------------------
  // Every plan approval goes through requestPlanApprove, so the unsaved file
  // edit warning runs on every approve path (the primary, Approve with notes,
  // the discard confirm, a note). It resolves true only once the decision is
  // recorded. An OpenCode agent set to run after approval that OpenCode does
  // not have never holds the approval up: OpenCode approves without
  // switching and its toast names the agent it could not find (agent-switch.ts).
  const requestPlanApprove = useCallback((options?: { discardFeedback?: boolean }): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const approve = () => {
        void headerHandlersRef.current.handleApprove(options).then(resolve);
      };
      if (maybeConfirmUnsavedSourceFileEdits('approve', approve)) {
        resolve(false);
        return;
      }
      approve();
    }), [maybeConfirmUnsavedSourceFileEdits]);

  // Deny carries every kind of feedback (direct edits included): on Claude
  // Code's classic hook it is the only channel whose output reaches the agent.
  const requestPlanDeny = useCallback((): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const send = () => {
        void headerHandlersRef.current.handleDeny().then(resolve);
      };
      if (maybeConfirmUnsavedSourceFileEdits('send-feedback', send)) {
        resolve(false);
        return;
      }
      send();
    }), [maybeConfirmUnsavedSourceFileEdits]);

  // --- The unified annotate decision control (spec §3.1/§4) ----------------
  // One primary, one callback: the header's left segment, the global
  // Mod+Enter handler (via submitPrimaryDecisionRef), and the compact primary
  // row all call this. The zero-state Done submit is the SAME /api/feedback
  // POST the keyboard-only silent submit made (byte-identical payload —
  // spec §5.3); gate mode's empty primary is Approve on /api/approve.
  // Runs one captured note decision on its captured route/framing. Cleared
  // only on success (L3); the in-flight ref guards a double dispatch while a
  // POST is outstanding.
  const pendingDispatchInFlightRef = useRef(false);
  const dispatchPendingDecision = useCallback((pending: {
    route: 'feedback' | 'approve';
    approvalFraming: boolean;
  }) => {
    if (pendingDispatchInFlightRef.current) return;
    const { route, approvalFraming } = pending;
    if (!annotateMode) {
      // Plan review: the request helpers own the unsaved-edit warning. A note
      // queued on 'approve' rides the approval's notes.
      // Unlike annotate (L3), a plan decision is NEVER left armed: after a
      // refusal (409 plan_revised), a cancelled warning (unsaved file edits)
      // or a failed POST, the note is an ordinary general
      // comment and the primary means what its label says (Send Feedback),
      // so the reviewer decides again from scratch. A warning confirmed later
      // runs its own continuation, which posts the decision on its own.
      pendingDispatchInFlightRef.current = true;
      const request = route === 'approve' ? requestPlanApprove() : requestPlanDeny();
      void request
        .finally(() => {
          pendingDispatchInFlightRef.current = false;
          setPendingDecisionSubmit(null);
        });
      return;
    }
    const run = async () => {
      pendingDispatchInFlightRef.current = true;
      try {
        const ok = route === 'approve'
          ? await headerHandlersRef.current.handleAnnotateApprove()
          : await headerHandlersRef.current.handleAnnotateFeedback(
              approvalFraming ? { approvalFraming: true } : undefined,
            );
        if (ok) setPendingDecisionSubmit(null);
      } finally {
        pendingDispatchInFlightRef.current = false;
      }
    };
    if (maybeConfirmUnsavedSourceFileEdits(route === 'approve' ? 'approve' : 'send-feedback', run)) return;
    void run();
  }, [annotateMode, maybeConfirmUnsavedSourceFileEdits, requestPlanApprove, requestPlanDeny]);

  const submitPrimaryDecision = useCallback(() => {
    if (isSubmitting || isExiting) return; // double-submit guard while in flight
    if (pendingDecisionSubmit) {
      // L3: a failed note submit stays armed with its captured route/framing;
      // the next primary invocation retries THAT decision, never the bare
      // primary (which would re-derive from live state — dropping a gate's
      // captured approve route, or re-committing the note — once the note
      // raised hasFeedbackToSend).
      dispatchPendingDecision(pendingDecisionSubmit);
      return;
    }
    if (!annotateMode) {
      // Plan review: Approve with nothing to send, else Send Feedback / Send
      // answers (the answers-only flag is decided inside handleDeny).
      void (hasFeedbackToSend ? requestPlanDeny() : requestPlanApprove());
      return;
    }
    if (gate && !hasFeedbackToSend) {
      const approve = () => headerHandlersRef.current.handleAnnotateApprove();
      if (maybeConfirmUnsavedSourceFileEdits('approve', approve)) return;
      approve();
      return;
    }
    const sendFeedback = () => headerHandlersRef.current.handleAnnotateFeedback();
    if (maybeConfirmUnsavedSourceFileEdits('send-feedback', sendFeedback)) return;
    sendFeedback();
  }, [
    annotateMode,
    dispatchPendingDecision,
    gate,
    hasFeedbackToSend,
    isExiting,
    isSubmitting,
    maybeConfirmUnsavedSourceFileEdits,
    pendingDecisionSubmit,
    requestPlanApprove,
    requestPlanDeny,
  ]);
  submitPrimaryDecisionRef.current = submitPrimaryDecision;

  // Note → GLOBAL_COMMENT at submit time (#1436): it rides exportAnnotations
  // and the /api/feedback annotations array exactly like a composer-made
  // global comment — zero server change on either runtime. Deliberately NOT
  // annotationHistory.record: the note lives for one submit, and undoing it
  // after the send would restore nothing the agent has not been told.
  const commitSubmitNote = useCallback((text: string): string | null => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const note: Annotation = {
      id: generateId('global-note'),
      blockId: '',
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.GLOBAL_COMMENT,
      text: trimmed,
      originalText: '',
      createdA: Date.now(),
      author: getIdentity(),
    };
    annotationsRef.current = [...annotationsRef.current, note];
    setAnnotations(annotationsRef.current);
    return note.id;
  }, []);

  const queueNoteDecision = useCallback((
    text: string | undefined,
    route: 'feedback' | 'approve',
    approvalFraming: boolean,
  ) => {
    if (isSubmitting || isExiting) return;
    const noteId = commitSubmitNote(text ?? '');
    if (!noteId) return; // the control never submits an empty note
    setPendingDecisionSubmit({ noteId, route, approvalFraming, dispatched: false });
  }, [commitSubmitNote, isExiting, isSubmitting]);

  // The commit above is a state write, so the payload builders (which close
  // over `allAnnotations`) only see the note on the NEXT render. Submit from
  // an effect once the note is actually in state rather than guessing. One
  // automatic dispatch per arming; after a failure the armed decision waits
  // for the next primary invocation (L3).
  useEffect(() => {
    const pending = pendingDecisionSubmit;
    if (!pending) return;
    if (!annotations.some((a) => a.id === pending.noteId)) {
      // The note left state (panel delete, draft restore, document switch):
      // the captured decision lost its note — disarm rather than replaying
      // its framing over someone else's payload.
      setPendingDecisionSubmit(null);
      return;
    }
    if (pending.dispatched) return;
    setPendingDecisionSubmit({ ...pending, dispatched: true });
    dispatchPendingDecision(pending);
  }, [annotations, dispatchPendingDecision, pendingDecisionSubmit]);

  const runAnnotateDecisionAction = useCallback((id: DecisionActionId, note?: string) => {
    const action = resolveAnnotateDecisionAction(id, { gate });
    switch (action.kind) {
      case 'primary':
        submitPrimaryDecision();
        return;
      case 'note':
        queueNoteDecision(note, action.route, action.approvalFraming);
        return;
      case 'approve-with-notes': {
        const approve = () => headerHandlersRef.current.handleAnnotateApprove();
        if (maybeConfirmUnsavedSourceFileEdits('approve', approve)) return;
        approve();
        return;
      }
      case 'discard': {
        // The DecisionControl / compact ConfirmDialog has already confirmed.
        // Same in-flight guard as the primary path: a confirm left open
        // across an in-flight decision POST must not produce a second one.
        if (submitted || isSubmitting || isExiting) return;
        if (action.route === 'approve') {
          const approve = () =>
            headerHandlersRef.current.handleAnnotateApprove({ discardAnnotations: true });
          if (maybeConfirmUnsavedSourceFileEdits('approve', approve)) return;
          approve();
          return;
        }
        const send = () => headerHandlersRef.current.handleAnnotateFeedback({
          discardAnnotations: true,
          approvalFraming: true,
        });
        if (maybeConfirmUnsavedSourceFileEdits('send-feedback', send)) return;
        send();
      }
    }
  }, [gate, isExiting, isSubmitting, maybeConfirmUnsavedSourceFileEdits, queueNoteDecision, submitPrimaryDecision, submitted]);

  const annotateDecisionSpec = useMemo(() => buildDecisionSpec({
    app: 'annotate',
    gate,
    count: feedbackAnnotationCount,
    hasFeedback: hasFeedbackToSend,
    approvalNotesSupported,
    // M1 ruling: agent-terminal delivered feedback flips the state to empty,
    // but Done still posts the full payload — the spec adjusts its copy.
    feedbackDelivered: isCurrentFeedbackDeliveredToAgent,
  }), [
    approvalNotesSupported,
    feedbackAnnotationCount,
    gate,
    hasFeedbackToSend,
    isCurrentFeedbackDeliveredToAgent,
  ]);

  const annotateDecisionHandlers = useMemo<Record<DecisionActionId, DecisionHandler>>(() => ({
    'primary': () => runAnnotateDecisionAction('primary'),
    'note-with-approval': (note) => runAnnotateDecisionAction('note-with-approval', note),
    'request-changes': (note) => runAnnotateDecisionAction('request-changes', note),
    'note-with-feedback': (note) => runAnnotateDecisionAction('note-with-feedback', note),
    'approve-with-notes': () => runAnnotateDecisionAction('approve-with-notes'),
    'discard-and-finish': () => runAnnotateDecisionAction('discard-and-finish'),
  }), [runAnnotateDecisionAction]);

  // Per-surface Close titles (spec §3.1 / prototype :521-522).
  const annotateCloseTitle = annotateSource === 'message'
    ? 'Dismiss without telling the agent'
    : 'Close session without sending';

  const annotateDecision = useMemo(() => ({
    spec: annotateDecisionSpec,
    handlers: annotateDecisionHandlers,
    closeTitle: annotateCloseTitle,
    // Framed surfaces: clicks inside the iframe never reach the parent
    // document, so iframe focus dismisses the popover instead (spec §2.4).
    dismissOnIframeFocus: isHtmlSurface,
  }), [annotateCloseTitle, annotateDecisionHandlers, annotateDecisionSpec, isHtmlSurface]);

  // Plan review (#1057): the same control from the spec's plan arm. The
  // Approve rows follow what this host receives (approvalNotesSupported on
  // /api/plan), never the agent's name.
  const runPlanDecisionAction = useCallback((id: DecisionActionId, note?: string) => {
    const action = resolvePlanDecisionAction(id);
    switch (action.kind) {
      case 'primary':
        submitPrimaryDecision();
        return;
      case 'note':
        queueNoteDecision(note, action.route === 'approve' ? 'approve' : 'feedback', false);
        return;
      case 'approve':
        // The control / compact confirm has already confirmed a discard. A
        // confirm left open across an in-flight decision must not post twice.
        if (submitted || isSubmitting || isExiting) return;
        void requestPlanApprove(action.discardFeedback ? { discardFeedback: true } : undefined);
    }
  }, [isExiting, isSubmitting, queueNoteDecision, requestPlanApprove, submitPrimaryDecision, submitted]);

  const storedAgentSwitch = useConfigValue('agentSwitch');
  const planApproveTarget = origin === 'opencode' && availableAgents.length > 0
    ? agentSwitchTargetLabel(storedAgentSwitch ?? getAgentSwitchDefaults('plan'), availableAgents) ?? undefined
    : undefined;

  const planDecisionSpec = useMemo(() => buildDecisionSpec({
    app: 'plan',
    gate: true,
    count: feedbackAnnotationCount,
    hasFeedback: hasFeedbackToSend,
    approvalNotesSupported,
    plan: {
      answers: questionAnswerCount,
      directEdits: hasDirectEdits,
      answersOnly: answersOnlyFeedback,
      agentName,
      approveTarget: planApproveTarget,
      ...(hasOnlySavedFileChanges ? { savedFilesOnly: savedFileAwarenessOnlyText } : {}),
    },
  }), [
    hasOnlySavedFileChanges,
    savedFileAwarenessOnlyText,
    agentName,
    answersOnlyFeedback,
    approvalNotesSupported,
    feedbackAnnotationCount,
    hasDirectEdits,
    hasFeedbackToSend,
    planApproveTarget,
    questionAnswerCount,
  ]);

  const planDecisionHandlers = useMemo<Record<DecisionActionId, DecisionHandler>>(() => ({
    'primary': () => runPlanDecisionAction('primary'),
    'note-with-approval': (note) => runPlanDecisionAction('note-with-approval', note),
    'request-changes': (note) => runPlanDecisionAction('request-changes', note),
    'note-with-feedback': (note) => runPlanDecisionAction('note-with-feedback', note),
    'approve-with-notes': () => runPlanDecisionAction('approve-with-notes'),
    'discard-and-finish': () => runPlanDecisionAction('discard-and-finish'),
  }), [runPlanDecisionAction]);

  // Rows under the decisions: OpenCode's agent picker (it replaced
  // ApproveDropdown's caret), or the permission mode Claude Code's Approve
  // already sends, with a way to Settings where it is changed.
  const permissionModeLabel = PERMISSION_MODE_OPTIONS.find((option) => option.value === permissionMode)?.label ?? permissionMode;
  const planMenuFooter = useMemo<DecisionControlProps['menuFooter']>(() => {
    if (origin === 'opencode' && availableAgents.length > 0) {
      return <AgentSwitchMenuSection agents={availableAgents} />;
    }
    if (origin === 'claude-code') {
      return ({ closeMenu }: { closeMenu: () => void }) => (
        <PermissionModeMenuLine
          agentName={agentName}
          modeLabel={permissionModeLabel}
          onChange={() => {
            closeMenu();
            setMobileSettingsOpen(true);
          }}
        />
      );
    }
    return undefined;
  }, [agentName, availableAgents, origin, permissionModeLabel]);

  const planDecision = useMemo(() => ({
    spec: planDecisionSpec,
    handlers: planDecisionHandlers,
    menuFooter: planMenuFooter,
  }), [planDecisionHandlers, planDecisionSpec, planMenuFooter]);

  // The decision surface the compact rows and dialogs follow.
  const activeDecisionSpec = annotateMode ? annotateDecisionSpec : planDecisionSpec;
  const runDecisionAction = annotateMode ? runAnnotateDecisionAction : runPlanDecisionAction;

  const annotateCompactPrimaryId = compactPrimaryIdForDecision(annotateDecisionSpec.primary);

  // L2: the compact dialogs render from the LIVE spec; if the item behind an
  // open dialog left the spec (annotation deleted, state flipped), the dialog
  // closes instead of acting on a stale capture.
  const compactComposerItem = compactDecisionComposer !== null
    ? activeDecisionSpec.items.find(
        (item) => item.id === compactDecisionComposer && item.composer,
      ) ?? null
    : null;
  const compactConfirmItem = compactDecisionConfirm !== null
    ? activeDecisionSpec.items.find(
        (item) => item.id === compactDecisionConfirm && item.confirm,
      ) ?? null
    : null;
  useEffect(() => {
    if (compactDecisionComposer !== null && !compactComposerItem) setCompactDecisionComposer(null);
    if (compactDecisionConfirm !== null && !compactConfirmItem) setCompactDecisionConfirm(null);
  }, [compactComposerItem, compactConfirmItem, compactDecisionComposer, compactDecisionConfirm]);
  const handleHeaderDownloadAnnotations = useCallback(() => headerHandlersRef.current.handleDownloadAnnotations(), []);
  const handleHeaderCopyAgentInstructions = useCallback(() => headerHandlersRef.current.handleCopyAgentInstructions(), []);
  const handleHeaderCopyShareLink = useCallback(() => headerHandlersRef.current.handleCopyShareLink(), []);
  const handleOpenSettings = useCallback(() => setMobileSettingsOpen(true), []);
  const handleCloseSettings = useCallback(() => setMobileSettingsOpen(false), []);
  const handleOpenExport = useCallback(() => { setInitialExportTab(undefined); setShowExport(true); }, []);
  const handleOpenImport = useCallback(() => setShowImport(true), []);
  const handleSaveToObsidian = useCallback(() => headerHandlersRef.current.handleQuickSaveToNotes('obsidian'), []);
  const handleSaveToOctarine = useCallback(() => headerHandlersRef.current.handleQuickSaveToNotes('octarine'), []);
  const handleSaveToNotion = useCallback(() => headerHandlersRef.current.handleQuickSaveToNotes('notion'), []);
  const handleSaveToBear = useCallback(() => headerHandlersRef.current.handleQuickSaveToNotes('bear'), []);

  // The open document's name for the tab, the desktop header and the compact
  // header (#2061): one input, one resolver (documentTitle.ts).
  const planHeading = useMemo(
    () => blocks.find((block) => block.type === 'heading')?.content ?? null,
    [blocks],
  );
  // Settings → General → "Hide the repository owner" names the repository in
  // the tab title as the document header's chip does.
  const hideRepoOwner = useConfigValue('hideRepoOwner');
  const titleRepo = useMemo(
    () => repoInfo && { ...repoInfo, display: repoLabel(repoInfo.display, hideRepoOwner) },
    [repoInfo, hideRepoOwner],
  );
  const documentTitleInput = useMemo<DocumentTitleInput>(() => ({
    apiMode: isApiMode,
    annotateMode,
    archiveMode: archive.archiveMode,
    goalSetupMode,
    annotateSource,
    linkedPath: linkedDocHook.filepath,
    sourceFilePath,
    activeFile: fileBrowser.activeFile,
    folderPath: sessionFolderPath,
    // A review of several files names the open file's place in it.
    bundle: bundleFiles ? { index: bundleIndex, total: bundleFiles.length } : null,
    liveAppUrl: liveApp?.targetUrl ?? null,
    planHeading,
    archiveTitle: archive.currentInfo?.title ?? null,
    repo: titleRepo,
    sessionTitle,
  }), [annotateMode, annotateSource, archive.archiveMode, archive.currentInfo?.title, bundleFiles, bundleIndex, fileBrowser.activeFile, goalSetupMode, isApiMode, linkedDocHook.filepath, liveApp?.targetUrl, planHeading, titleRepo, sessionFolderPath, sessionTitle, sourceFilePath]);
  const compactDocumentTitle = useMemo(() => resolveCompactDocumentTitle(documentTitleInput), [documentTitleInput]);
  const headerDocumentName = useMemo(() => documentHeaderName(documentTitleInput), [documentTitleInput]);
  const tabTitle = useMemo(() => documentTabTitle(documentTitleInput), [documentTitleInput]);
  useEffect(() => {
    document.title = tabTitle;
  }, [tabTitle]);

  // The header's file switcher for a review of several files.
  const bundleSwitcher = useMemo(() => {
    if (!bundleFiles) return undefined;
    const open = bundleIndex >= 0 ? bundleFiles[bundleIndex] : undefined;
    return {
      index: bundleIndex + 1,
      total: bundleFiles.length,
      name: open ? annotateBundleBaseName(open.path) : undefined,
      title: open?.path,
      onPrevious: () => openBundleFileAt(Math.max(0, bundleIndex - 1)),
      onNext: () => openBundleFileAt(bundleIndex < 0 ? 0 : Math.min(bundleFiles.length - 1, bundleIndex + 1)),
    };
  }, [bundleFiles, bundleIndex, openBundleFileAt]);

  const callbackShareUrlReady = callbackConfig
    ? Boolean(shareUrl || shortShareUrl || (renderAs === 'html' && (shareHtml || rawHtml)))
    : true;
  const compactActionBusy = isSubmitting || isExiting || goalSetupAction.isSubmitting;
  const compactReviewActions: CompactPlanReviewAction[] = !isCompactTouchLayout
    ? []
    : callbackConfig && !isApiMode && isSharedSession
      ? [
          {
            id: 'feedback',
            label: 'Send feedback to bot',
            onSelect: handleCallbackFeedback,
            disabled: compactActionBusy || !callbackShareUrlReady,
          },
          {
            id: 'approve',
            label: 'Approve design',
            onSelect: handleCallbackApprove,
            disabled: compactActionBusy || !callbackShareUrlReady,
          },
        ]
      : isApiMode && (!linkedDocHook.isActive || annotateMode) && !archive.archiveMode && !goalSetupMode
        ? [
            ...(annotateMode
              ? [
                  // Spec-driven decision rows: a visible send action exists in
                  // EVERY compact state (touch has no Mod+Enter — spec §3.1;
                  // the missing positive outcome at zero was the defect).
                  {
                    id: 'exit' as const,
                    label: 'Close session',
                    onSelect: handleHeaderAnnotateExit,
                    disabled: compactActionBusy,
                  },
                  {
                    id: annotateCompactPrimaryId,
                    label: annotateDecisionSpec.primary.mobileLabel ?? annotateDecisionSpec.primary.label,
                    subtitle: feedbackAnnotationCount > 0
                      ? `${feedbackAnnotationCount} annotation${feedbackAnnotationCount === 1 ? '' : 's'}`
                      : hasFeedbackToSend
                        ? 'Edited document'
                        : undefined,
                    onSelect: submitPrimaryDecision,
                    disabled: compactActionBusy,
                  },
                  ...annotateDecisionSpec.items.map((item) => ({
                    id: compactRowIdForDecisionItem(item.id),
                    label: item.label,
                    subtitle: item.subtitle,
                    onSelect: () => {
                      if (item.composer) {
                        setCompactDecisionComposer(item.id);
                        return;
                      }
                      if (item.confirm) {
                        setCompactDecisionConfirm(item.id);
                        return;
                      }
                      runAnnotateDecisionAction(item.id);
                    },
                    disabled: compactActionBusy,
                  })),
                ]
              : [
                  // Plan review (#1057): the same spec as the header, the
                  // primary row first, then every caret item as a row.
                  {
                    id: compactPrimaryIdForDecision(planDecisionSpec.primary),
                    label: planDecisionSpec.primary.mobileLabel ?? planDecisionSpec.primary.label,
                    subtitle: answersOnlyFeedback
                      ? `${questionAnswerCount} answer${questionAnswerCount === 1 ? '' : 's'}`
                      : feedbackAnnotationCount > 0
                        ? `${feedbackAnnotationCount} annotation${feedbackAnnotationCount === 1 ? '' : 's'}`
                        : hasFeedbackToSend
                          ? 'Edited document'
                          : undefined,
                    onSelect: submitPrimaryDecision,
                    disabled: compactActionBusy,
                  },
                  ...planDecisionSpec.items.map((item) => ({
                    id: compactRowIdForDecisionItem(item.id),
                    label: item.label,
                    subtitle: item.subtitle,
                    onSelect: () => {
                      if (item.composer) {
                        setCompactDecisionComposer(item.id);
                        return;
                      }
                      if (item.confirm) {
                        setCompactDecisionConfirm(item.id);
                        return;
                      }
                      runPlanDecisionAction(item.id);
                    },
                    disabled: compactActionBusy,
                  })),
                ]),
          ]
        : [];
  const compactModeActions: CompactPlanAction[] = !isCompactTouchLayout
    ? []
    : isApiMode && !linkedDocHook.isActive && archive.archiveMode
      ? [
          { id: 'copy', label: 'Copy plan', onSelect: archive.copy },
          { id: 'done', label: 'Done', onSelect: archive.done },
        ]
      : isApiMode && !linkedDocHook.isActive && goalSetupMode
        ? [
            {
              id: 'exit',
              label: 'Close goal setup',
              onSelect: handleGoalSetupExit,
              disabled: compactActionBusy,
            },
            {
              id: 'approve',
              label: goalSetupAction.submitLabel,
              onSelect: handleGoalSetupSubmit,
              disabled: !goalSetupAction.canSubmit || compactActionBusy,
            },
          ]
        : [];
  const hasReviewDocumentChanges = hasDirectEdits || hasSavedFileChanges;
  const compactCanApprove = compactReviewActions.some((action) => action.id === 'approve');
  const compactFeedbackSummary = showAgentTerminalDeliveryStatus
    ? 'Feedback was sent to the agent. You can keep reviewing or close the session.'
    : feedbackAnnotationCount > 0 && hasReviewDocumentChanges
      ? `${feedbackAnnotationCount} annotation${feedbackAnnotationCount === 1 ? '' : 's'} and document edits are ready.`
      : feedbackAnnotationCount > 0
        ? `${feedbackAnnotationCount} annotation${feedbackAnnotationCount === 1 ? '' : 's'} ${feedbackAnnotationCount === 1 ? 'is' : 'are'} ready.`
        : hasReviewDocumentChanges
          ? 'Document edits are ready to send with your review.'
          : compactCanApprove
            ? annotateMode && !gate
              ? 'No feedback added. You can finish or keep reviewing.'
              : 'No feedback added. You can approve or keep reviewing.'
            : 'No feedback added. You can keep reviewing or close the session.';
  const compactRowsFromDecisionSpec = isApiMode && (!linkedDocHook.isActive || annotateMode)
    && !archive.archiveMode && !goalSetupMode && compactReviewActions.length > 0;
  const compactPrimaryReviewActionId: CompactPlanReviewAction['id'] | undefined =
    compactRowsFromDecisionSpec
      // The compact primary row IS the header primary (spec §3.1), in
      // annotate and plan review alike.
      ? compactPrimaryIdForDecision(activeDecisionSpec.primary)
      : compactReviewActions.some((action) => action.id === 'feedback') &&
        (hasFeedbackToSend || !compactCanApprove)
        ? 'feedback'
        : compactReviewActions.find((action) => action.id === 'approve')?.id
          ?? compactReviewActions.find((action) => action.id !== 'exit')?.id
          ?? compactReviewActions[0]?.id;
  const compactSessionActions: CompactPlanAction[] = !isCompactTouchLayout
    ? []
    : [
        ...(!goalSetupMode
          ? [{
              id: 'annotations' as const,
              label: 'Annotations',
              subtitle: feedbackAnnotationCount > 0
                ? `${feedbackAnnotationCount} item${feedbackAnnotationCount === 1 ? '' : 's'}`
                : undefined,
              onSelect: () => openCompactPlanSurface('annotations'),
            }]
          : []),
        ...(!goalSetupMode && canUseAskAI
          ? [{
              id: 'ai' as const,
              label: 'Ask AI',
              subtitle: visibleAIMessages.length > 0
                ? `${visibleAIMessages.length} message${visibleAIMessages.length === 1 ? '' : 's'}`
                : undefined,
              onSelect: () => openCompactPlanSurface('ai'),
            }]
          : []),
        ...(reviewLoop.available && !goalSetupMode && !documentReadOnly && !submitted
          ? [{
              id: 'live-mode' as const,
              label: reviewLoop.liveMode ? 'Turn Live mode off' : 'Turn Live mode on',
              subtitle: reviewLoop.liveMode ? 'New comments go as they are saved' : undefined,
              onSelect: toggleLiveMode,
            }]
          : []),
        ...(compactReviewActions.length > 0
          ? [{
              id: 'review' as const,
              label: 'Review and finish',
              subtitle: hasFeedbackToSend
                ? 'Feedback ready'
                : compactCanApprove
                  ? 'Approve or send feedback'
                  : 'Close when finished',
              onSelect: () => openCompactPlanSurface('review'),
            }]
          : compactModeActions),
      ];
  const compactDocumentActions: CompactPlanAction[] = !isCompactTouchLayout
    ? []
    : [
        // The header switcher is desktop-only; a review of several files
        // moves between them from here on the compact shell.
        ...(bundleSwitcher && bundleSwitcher.index > 1
          ? [{
              id: 'bundle-previous' as const,
              label: 'Previous file',
              subtitle: bundleFiles?.[bundleSwitcher.index - 2] ? annotateBundleBaseName(bundleFiles[bundleSwitcher.index - 2]!.path) : undefined,
              onSelect: bundleSwitcher.onPrevious,
            }]
          : []),
        ...(bundleSwitcher && bundleSwitcher.index < bundleSwitcher.total
          ? [{
              id: 'bundle-next' as const,
              label: 'Next file',
              subtitle: bundleFiles?.[bundleSwitcher.index] ? annotateBundleBaseName(bundleFiles[bundleSwitcher.index]!.path) : undefined,
              onSelect: bundleSwitcher.onNext,
            }]
          : []),
        ...(canEditMarkdown && !isEditingMarkdown && !isPlanDiffActive && !archive.archiveMode && !isHtmlSurface
          ? [{
              id: 'edit' as const,
              label: 'Edit document',
              subtitle: activeSourceSave ? `Edit ${activeSourceSave.basename}` : 'Edit the plan text directly',
              onSelect: handleEditExitClick,
            }]
          : []),
        // The header Back control is desktop-only too, and an HTML linked
        // document opens with the sidebar untouched, so the compact shell
        // would otherwise have no way out of one.
        ...(htmlLinkedDocBackTarget
          ? [{
              id: 'linked-doc-back' as const,
              label: htmlLinkedDocBackTarget,
              subtitle: 'Leave this document for the one the session opened from',
              onSelect: handleLinkedDocBack,
            }]
          : []),
        // HTML/live surfaces on the compact touch shell: the desktop pen and
        // eye toggles are header-only and hidden here, and Mod+Shift+A is
        // keyboard-only. These menu actions let touch users switch modes
        // and bring hidden tools back.
        ...(isHtmlSurface && !documentReadOnly
          ? [{
              id: 'annotate' as const,
              label: htmlAnnotateArmed ? 'Interact with page' : 'Annotate page',
              subtitle: htmlAnnotateArmed
                ? 'Taps annotate. Switch to use the page itself.'
                : 'Taps use the page. Switch to add annotations.',
              onSelect: handleHtmlAnnotateToggle,
            }]
          : []),
        ...(isHtmlSurface
          ? [{
              id: 'tools' as const,
              label: htmlToolsHidden ? 'Show tools' : 'Hide tools',
              subtitle: htmlToolsHidden
                ? 'Bring the annotation chrome back over the page'
                : 'Remove all floating chrome from over the page',
              onSelect: handleHtmlToolsToggle,
            }]
          : []),
        // The desktop header's Refresh is header-only too; local HTML files
        // (never URL or live-app sessions) get the same action here.
        ...(isHtmlSurface && htmlRefresh.canRefresh
          ? [{
              id: 'refresh' as const,
              label: 'Refresh from disk',
              subtitle: htmlRefresh.isRefreshing
                ? 'Refreshing the HTML file'
                : 'Reload the HTML file and keep the annotations that still match',
              onSelect: () => { void htmlRefresh.refresh(); },
              disabled: htmlRefresh.isRefreshing,
            }]
          : []),
      ];

  // Wide has no cap: the document fills the space between the side panels.
  const planMaxWidth = useMemo(() => getPlanMaxWidth(uiPrefs.planWidth), [uiPrefs.planWidth]);
  const annotateReaderMaxWidth = canUseWideMode && wideModeType === 'wide' ? null : planMaxWidth;
  const agentTerminalPanel = shouldRenderAgentTerminal && agentTerminalCapability ? (
    <div
      key="agent-terminal"
      className={agentTerminalDockClassName}
      aria-hidden={!isAgentTerminalVisible}
      inert={!isAgentTerminalVisible}
    >
      <AnnotateAgentTerminalPanel
        ref={agentTerminalRef}
        capability={agentTerminalCapability}
        width={`var(--agent-terminal-w, ${agentTerminalResize.width}px)`}
        side={agentTerminalSide}
        placement={agentTerminalPlacement}
        onSideChange={handleAgentTerminalSideChange}
        onSessionActiveChange={setIsAgentTerminalRunning}
        onSessionReadyChange={handleAgentTerminalReadyChange}
        onClose={hideAgentTerminal}
      />
      {isAgentTerminalVisible && (
        <ResizeHandle
          {...agentTerminalResize.handleProps}
          className="hidden lg:block z-[55]"
          side={agentTerminalPlacement}
          hideHoverTrack
          tooltip={RESIZE_HANDLE_TOOLTIP}
          onCollapse={hideAgentTerminal}
        />
      )}
    </div>
  ) : null;
  const canShowCollapsedSidebarTabs =
    !isCompactTouchLayout &&
    wideModeType === null &&
    !sidebar.isOpen &&
    !goalSetupMode &&
    !(isHtmlSurface && htmlToolsHidden);
  // Beside a left-docked Agent TUI the rail sits 2px off the terminal's edge
  // and above its resize handle, whose grab zone reaches 8px past the edge
  // (ResizeHandle, side "left") and would otherwise cover the rail's buttons.
  // The handle stays grabbable in the gap, on the terminal side and between
  // the buttons.
  const collapsedSidebarTabsStyle = isLeftAgentTerminalVisible
    ? { left: `calc(var(--agent-terminal-w, ${agentTerminalResize.width}px) + 2px)` }
    : undefined;
  // Only greet in a normal authoring context — not on a read-only shared session
  // (a viewer would also be able to flip the owner's gridEnabled), nor over the
  // goal-setup / permission-mode flows. Deferred (not marked seen) until then.
  const shouldShowLookAndFeelAnnouncement =
    showLookAndFeelAnnouncement &&
    !isSharedSession &&
    !goalSetupMode &&
    !showPermissionModeSetup;
  // The launch dialog (the launch switch; LaunchAnnouncement.tsx): FIRST on the load it is due, as the page opens and
  // before the reader starts working, ahead of every announcement below and the star ask, which yield on that load
  // (`launch.holds`). It waits behind the look-and-feel chooser and the two setup flows, as they do. Never on a
  // shared, archive or read-only page, or the share portal; the VS Code panel shows it too.
  const launch = useLaunchAnnouncement({
    ready: !isLoading,
    eligible:
      isApiMode && !isSharedSession && !archive.archiveMode
      && !goalSetupMode && !showPermissionModeSetup && !shouldShowLookAndFeelAnnouncement,
    firstRunWindow: true,
  });
  // LAST in this app's first-run sequence: it asks for no decision, so it waits
  // behind the look-and-feel chooser and the two setup flows. Archive browsing
  // and a read-only shared plan have no one to address, so it is deferred there
  // rather than consumed — and so is any session with no Plannotator server
  // behind it (`!isApiMode`): the share portal's own root and the demo plan it
  // renders never fetch /api/plan, and `isSharedSession` alone does not cover
  // them. `isApiMode` is settled by the time `isLoading` clears, so this can
  // never defer a real session.
  const shouldShowTerminalToolsAnnouncement = terminalToolsAnnouncementCanShow({
    announcementPending: terminalToolsIntroPending,
    isLoading,
    readOnlySession: isSharedSession || archive.archiveMode || !isApiMode,
    compact: isCompactTouchLayout,
    otherFirstRunDialogVisible:
      shouldShowLookAndFeelAnnouncement || goalSetupMode || showPermissionModeSetup || launch.holds,
  });
  const terminalToolsShownThisLoad = useLatchedTrue(shouldShowTerminalToolsAnnouncement);
  // The Plannotator Inbox announcement: after the terminal-tools one (never on
  // the same load: that one takes the load while it is pending and can show
  // here, i.e. not on the compact shell), before "Ask this session" and the
  // agent-tool offer, which wait while this one takes the load. Shown on the
  // compact shell too; never in the VS Code webview. Same first-run window.
  const inboxEligibleNow = inboxAnnouncementEligible({
    announcementPending: inboxIntroPending,
    isLoading,
    readOnlySession: isSharedSession || archive.archiveMode || !isApiMode,
    vscodeWebview: isVSCodeWebview(),
    otherFirstRunDialogVisible:
      shouldShowLookAndFeelAnnouncement
      || goalSetupMode
      || showPermissionModeSetup
      || shouldShowTerminalToolsAnnouncement
      || launch.holds,
    earlierAnnouncementTakesThisLoad:
      terminalToolsShownThisLoad || (terminalToolsIntroPending && !isCompactTouchLayout),
  });
  const showInboxAnnouncement = useFirstRunAnnouncementWindow({
    pending: inboxIntroPending,
    armed: !isLoading,
    eligible: inboxEligibleNow,
  });
  const inboxShownThisLoad = useLatchedTrue(showInboxAnnouncement);
  const inboxTakesThisLoad = inboxShownThisLoad || inboxEligibleNow;
  // After the terminal-tools announcement, and only while this session is
  // actually connected to its agent (Claude Code, Pi, OpenCode) and Ask AI is
  // reachable here (not taken over by the annotate agent terminal). It may
  // only open before the reader starts working (useFirstRunAnnouncementWindow);
  // otherwise it waits for a later load. Same deferrals as the one above.
  const askSessionAgent = connectedAskSessionAgent(aiProviders);
  const askSessionEligibleNow = askSessionAnnouncementEligible({
    announcementPending: askSessionIntroPending,
    isLoading,
    connectedAgent: askSessionAgent,
    askAIUsable: canUseAI && !isAgentTerminalReady,
    readOnlySession: isSharedSession || archive.archiveMode || !isApiMode,
    compact: isCompactTouchLayout,
    otherFirstRunDialogVisible:
      shouldShowLookAndFeelAnnouncement
      || goalSetupMode
      || showPermissionModeSetup
      || shouldShowTerminalToolsAnnouncement
      || inboxTakesThisLoad
      || launch.holds,
  });
  const showAskSessionAnnouncement = useFirstRunAnnouncementWindow({
    pending: askSessionIntroPending,
    armed: !isLoading,
    eligible: askSessionEligibleNow,
  });
  const askSessionShownThisLoad = useLatchedTrue(showAskSessionAnnouncement);
  // LAST: the one-time offer to turn the `plannotator` agent tool on (Pi and
  // OpenCode 2, where it is off by default). It waits while the "Ask this
  // session" announcement can still take this load (its capabilities answer
  // is outstanding, or it is eligible), so a reader never gets both on one
  // load; one who is never connected still gets the offer. Same deferrals and
  // the same first-run window as the others.
  const showAgentToolAnnouncement = useFirstRunAnnouncementWindow({
    pending: agentToolIntroPending,
    armed: !isLoading,
    eligible: agentToolAnnouncementEligible({
      announcementPending: agentToolIntroPending,
      isLoading,
      setting: agentTool.setting,
      readOnlySession: isSharedSession || archive.archiveMode || !isApiMode,
      compact: isCompactTouchLayout,
      otherFirstRunDialogVisible:
        shouldShowLookAndFeelAnnouncement
        || goalSetupMode
        || showPermissionModeSetup
        || shouldShowTerminalToolsAnnouncement
        || showInboxAnnouncement
        || showAskSessionAnnouncement
        || launch.holds,
      earlierAnnouncementMayShow:
        inboxTakesThisLoad
        || askSessionShownThisLoad
        || (askSessionIntroPending && (!aiCapabilitiesSettled || askSessionEligibleNow)),
    }),
  });
  // The update toast waits behind every first-run dialog of this load, and
  // never shows to a shared or archive session (useUpdateToast).
  useUpdateToast({
    advert: updateAdvert,
    blocked:
      isLoading
      || shouldShowLookAndFeelAnnouncement
      || goalSetupMode
      || showPermissionModeSetup
      || shouldShowTerminalToolsAnnouncement
      || showInboxAnnouncement
      || showAskSessionAnnouncement
      || showAgentToolAnnouncement
      || launch.open,
    autoUpdateActive,
    suppressed: openedWithHash || isSharedSession || archive.archiveMode || !isApiMode,
  });
  // The "Star the repo" ask (approval "star-ask"): claimed once the page loads (the server stops on the decision),
  // shown on the done screen only, once a decision was sent (approved, feedback, done; never a closed session or goal
  // setup's answers), with the announcements' gates (never a shared, archive or read-only page, the share portal, or
  // the VS Code webview), and never on a load that showed the launch dialog. The server decides the rest.
  const starAskFooter = useStarAskDoneScreen({
    ready: !isLoading,
    decided: (submitted === 'approved' || submitted === 'denied' || submitted === 'done') && !goalSetupMode,
    eligible: isApiMode && !goalSetupMode && !isSharedSession && !archive.archiveMode && !isVSCodeWebview() && !launch.shownThisLoad,
  });
  // Read from the host alone, not agentToolOfferApplies: once "Turn it on"
  // succeeds the setting is on, and the open offer must stay to say so.
  const agentToolOfferHost = agentToolOfferHostOf(agentTool.setting);
  const compactNavigatorTabs: SidebarTab[] = [
    ...(hasTocEntries ? ['toc' as const] : []),
    ...(!isHtmlSurface && activeDiffVersionInfo !== null && activeDiffVersionInfo.totalVersions > 1
      ? ['versions' as const]
      : []),
    ...(annotateSource === 'message' && recentMessages.length > 1 ? ['messages' as const] : []),
    ...(showFilesTab && !archive.archiveMode ? ['files' as const] : []),
    ...(isApiMode && !annotateMode && !goalSetupMode ? ['archive' as const] : []),
  ];
  const compactNavigatorAvailable = !goalSetupMode && compactNavigatorTabs.length > 0;
  const effectiveCompactNavigatorTab = compactNavigatorTabs.includes(compactNavigatorTab)
    ? compactNavigatorTab
    : (compactNavigatorTabs[0] ?? 'toc');

  useEdgeSwipe({
    enabled: isCompactTouchLayout && (compactNavigatorAvailable || isCompactAnnotationsOpen || isCompactAIOpen)
      && compactPlanSurface.type !== 'review' && !goalSetupMode,
    drag: { left: navigatorDrag.gesture },
    panel: isCompactNavigatorOpen ? {
      side: 'left', selector: navigatorSelector, onClose: closeCompactNavigator, trackDrag: true,
    } : isCompactAnnotationsOpen || isCompactAIOpen ? {
      side: 'right', selector: `#pn-compact-plan-${compactPlanSurface.type}`, onClose: closeCompactPlanSurface,
    } : undefined,
  });

  useEffect(() => {
    if (isCompactNavigatorOpen && !compactNavigatorAvailable) {
      closeCompactNavigator(false);
    }
  }, [closeCompactNavigator, compactNavigatorAvailable, isCompactNavigatorOpen]);

  const handleNavigatorTabChange = (tab: SidebarTab) => {
    if (isCompactTouchLayout) openSidebarTab(tab);
    else toggleSidebarTab(tab);
    if (tab === 'archive' && !archive.archiveMode) archive.fetchPlans();
  };

  const handleNavigatorFileSelect = async (...args: Parameters<typeof handleFileBrowserSelect>) => {
    // Plan/review linked-doc browsing still swaps the root document under the
    // editor. Folder mode snapshots the active file first.
    if (isEditingMarkdown && annotateSource !== 'folder') {
      toast('Finish editing first', { description: 'Use "Done editing" before opening files.' });
      return;
    }
    // Wider annotatable types are view-only. Switching to one mid-edit would
    // silently downgrade "Done editing" to feedback-only edits.
    if (isEditingMarkdown && !isSourceSaveFilePath(args[0])) {
      toast('Finish editing first', { description: 'Use "Done editing" before opening non-editable files.' });
      return;
    }
    if (!isCompactTouchLayout) {
      void handleFileBrowserSelect(...args);
      return;
    }
    if (compactPendingFileRef.current) return;

    const destination = args[0];
    compactPendingFileRef.current = destination;
    setCompactPendingFilePath(destination);
    try {
      await handleFileBrowserSelect(...args);
    } catch {
      // The shared fetch path reports expected failures through its error
      // state. Treat an unexpected exception as the same retryable outcome.
    }
    if (compactPendingFileRef.current === destination) {
      compactPendingFileRef.current = null;
      setCompactPendingFilePath(null);
      toast('Couldn’t open file', { description: 'The file navigator is still open so you can try again.' });
    }
  };

  const handleNavigatorArchiveSelect = (...args: Parameters<typeof archive.select>) => {
    if (isEditingMarkdown) {
      toast('Finish editing first', { description: 'Use "Done editing" before browsing archived plans.' });
      return;
    }
    archive.select(...args);
    if (isCompactTouchLayout) closeCompactNavigator();
  };

  const handleNavigatorMessageSelect = (messageId: string) => {
    handleSelectMessage(messageId);
    if (isCompactTouchLayout) closeCompactNavigator();
  };

  const handleNavigatorDiffActivate = () => {
    handleActivatePlanDiff();
    if (isCompactTouchLayout && !isEditingMarkdown) closeCompactNavigator();
  };

  const renderPlanSidebar = (presentation: 'desktop' | 'overlay') => {
    const compact = presentation === 'overlay';
    return (
      <SidebarContainer
        presentation={presentation}
        closing={compact && navigatorPresence.closing}
        scrollPositions={compact ? navigationScrollPositions.current : undefined}
        activeTab={compact ? effectiveCompactNavigatorTab : sidebar.activeTab}
        onTabChange={handleNavigatorTabChange}
        onClose={compact ? closeCompactNavigator : sidebar.close}
        width={compact ? '100%' : `var(--toc-w, ${tocResize.width}px)`}
        showAgentTerminalButton={!compact && showAgentTerminalControls}
        isAgentTerminalOpen={isAgentTerminalOpen}
        isAgentTerminalRunning={isAgentTerminalRunning}
        onToggleAgentTerminal={toggleAgentTerminal}
        showContentsTab={!compact || hasTocEntries}
        blocks={blocks}
        annotations={annotations}
        activeSection={activeSection}
        onTocNavigate={(blockId) => {
          handleTocNavigate(blockId);
          if (compact) closeCompactNavigator();
        }}
        linkedDocFilepath={linkedDocHook.filepath}
        onLinkedDocBack={linkedDocHook.isActive && bundleIndex < 0
          ? () => {
              handleLinkedDocBack();
              if (compact) closeCompactNavigator();
            }
          : undefined}
        backLabel={backLabel}
        showFilesTab={showFilesTab && !archive.archiveMode}
        fileAnnotationCounts={fileAnnotationCounts}
        highlightedFiles={highlightedFiles}
        fileEditStatuses={editableDocuments.fileEditStatuses}
        fileBrowser={navigatorFileBrowser}
        onFilesSelectFile={handleNavigatorFileSelect}
        onFilesFetchAll={() => fileBrowser.fetchAll(fileBrowserDirs)}
        onFilesRetryVaultDir={(vaultPath) => fileBrowser.addVaultDir(vaultPath)}
        pendingFileLabel={compact && compactPendingFilePath
          ? compactPendingFilePath.replace(/\\/g, '/').split('/').pop() || compactPendingFilePath
          : null}
        hasFileAnnotations={hasFileAnnotations}
        showVersionsTab={!isHtmlSurface && activeDiffVersionInfo !== null && activeDiffVersionInfo.totalVersions > 1}
        versionInfo={activeDiffVersionInfo}
        versions={planDiff.versions}
        selectedBaseVersion={planDiff.diffBaseVersion}
        onSelectBaseVersion={handleSelectBaseVersion}
        isPlanDiffActive={isPlanDiffActive}
        hasPreviousVersion={planDiff.hasPreviousVersion}
        onActivatePlanDiff={handleNavigatorDiffActivate}
        isLoadingVersions={planDiff.isLoadingVersions}
        isSelectingVersion={planDiff.isSelectingVersion}
        fetchingVersion={planDiff.fetchingVersion}
        onFetchVersions={planDiff.fetchVersions}
        showArchiveTab={isApiMode && !annotateMode && !goalSetupMode}
        archivePlans={archive.plans}
        selectedArchiveFile={archive.selectedFile}
        onArchiveSelect={handleNavigatorArchiveSelect}
        isLoadingArchive={archive.isLoading}
        showMessagesTab={annotateSource === 'message' && recentMessages.length > 1}
        messages={recentMessages}
        selectedMessageId={selectedMessageId}
        onSelectMessage={handleNavigatorMessageSelect}
        messageAnnotationCounts={activeMessageAnnotationCounts}
      />
    );
  };

  // Region cards (#2100) show a crop of their image, loaded the way the
  // document loads it.
  const regionImageBaseDir = linkedDocHook.isActive ? activeDocBaseDir : imageBaseDir;
  const imageRegionThumbSrc = useCallback((src: string) => loadableImageSrc(src, regionImageBaseDir), [regionImageBaseDir]);

  // `#Heading` links in comment text scroll the document to that heading,
  // leaving the phone's annotations stage or the plan diff view first, the way
  // a question jump does.
  const navigateToAnchor = useCallback((hash: string) => {
    linkedDocHook.cancelScrollRestore();
    const go = () => { viewerRef.current?.scrollToAnchor?.(hash); };
    if (!isCompactAnnotationsOpen && !isPlanDiffActive) {
      go();
      return;
    }
    if (isCompactAnnotationsOpen) closeCompactPlanSurface(false);
    if (isPlanDiffActive) setIsPlanDiffActive(false);
    requestAnimationFrame(go);
  }, [closeCompactPlanSurface, isCompactAnnotationsOpen, isPlanDiffActive, linkedDocHook.cancelScrollRestore]);

  const renderAnnotationPanel = (presentation: 'panel' | 'embedded', isOpen = true) => (
    <AnnotationPanel
      isOpen={isOpen}
      presentation={presentation}
      blocks={blocks}
      onNavigateAnchor={isEditingMarkdown ? undefined : navigateToAnchor}
      annotations={reviewPanel?.annotations ?? allAnnotations}
      selectedId={selectedAnnotationId ?? selectedCodeAnnotationId}
      onSelect={reviewPanel?.onSelect ?? handleSelectAnnotation}
      onDelete={handleDeleteAnnotation}
      onEdit={handleEditAnnotation}
      onReply={reviewPanel ? reviewPanel.onReply : handleReplyToAnnotation}
      {...(reviewPanel
        ? {
            onCommentPassage: reviewPanel.onCommentPassage,
            // A passage of a card's words offers what the document's words offer: an HTML page's toolbar is comment-only.
            passageToolbar: isHtmlSurface ? { commentOnly: true } : {},
            cardPassages: reviewPanel.cardPassages,
            cardParts: reviewPanel.cardParts,
            renderCardHeader: reviewPanel.renderCardHeader,
            renderCardFooter: reviewPanel.renderCardFooter,
          }
        : {})}
      codeAnnotations={codeAnnotations}
      onSelectCodeAnnotation={handleSelectCodeAnnotation}
      onDeleteCodeAnnotation={handleDeleteCodeAnnotation}
      onEditCodeAnnotation={handleEditCodeAnnotation}
      sharingEnabled={canShareCurrentSession}
      width={presentation === 'panel' ? `var(--rpanel-w, ${panelResize.width}px)` : undefined}
      editorAnnotations={editorAnnotations}
      onDeleteEditorAnnotation={deleteEditorAnnotation}
      unanchoredIds={(isHtmlSurface ? htmlUnanchoredIds : markdownUnanchoredIds).size > 0
        ? (isHtmlSurface ? htmlUnanchoredIds : markdownUnanchoredIds)
        : undefined}
      onClose={presentation === 'panel' ? () => setIsPanelOpen(false) : closeCompactPlanSurface}
      onQuickCopy={async () => {
        const output = getCurrentFeedbackPayload(undefined, { withSent: true });
        return copyTextToClipboard(wrapCopiedFeedback(output));
      }}
      onShare={canShareCurrentSession ? () => {
        if (presentation === 'panel') setIsPanelOpen(false);
        else closeCompactPlanSurface(false);
        setInitialExportTab('share');
        setShowExport(true);
      } : undefined}
      otherFileAnnotations={otherFileAnnotations}
      annotationScope={isMultiDocumentSession ? annotationScope : undefined}
      onAnnotationScopeChange={isMultiDocumentSession ? handleAnnotationScopeChange : undefined}
      documentGroups={isMultiDocumentSession ? annotationDocumentGroups : undefined}
      onSelectInDocument={handleSelectAnnotationInDocument}
      onDeleteInDocument={handleDeleteAnnotationInDocument}
      onEditInDocument={handleEditAnnotationInDocument}
      directEdits={directEditsPanelInfo?.map((item) => ({
        ...item,
        onDiscard: item.id === 'plan' ? () => handleDiscardEdits() : undefined,
      })) ?? null}
      onOtherFileAnnotationsClick={handleFlashAnnotatedFiles}
      readOnly={documentReadOnly}
      questionRows={questionRows.length > 0 ? questionRows : undefined}
      onSelectQuestion={handleSelectQuestionRow}
      imageRegionSrc={imageRegionThumbSrc}
    />
  );

  const renderDocumentAIChat = () => (
    <DocumentAIChatPanel
      messages={visibleAIMessages}
      isCreatingSession={isAgentTerminalReady ? false : aiIsCreatingSession}
      isStreaming={isAgentTerminalReady ? false : aiIsStreaming}
      onAskGeneral={handleAskGeneralAI}
      onStop={isAgentTerminalReady ? undefined : abortAI}
      permissionRequests={isAgentTerminalReady ? [] : aiPermissionRequests}
      onRespondToPermission={isAgentTerminalReady ? undefined : respondToAIPermission}
      aiProviders={visibleAIProviders}
      aiConfig={visibleAIConfig}
      onAIConfigChange={isAgentTerminalReady ? undefined : handleAIConfigChange}
      {...(hasSessionBridge && !isAgentTerminalReady && {
        onSessionAskAction: handleSessionAskAction,
      })}
      askSessionSetupHint={isAgentTerminalReady ? null : askSessionSetupHint(origin, aiProviders)}
      onNewChat={isAgentTerminalReady ? undefined : startNewAIChat}
    />
  );

  const showCompactPlanCompletion =
    isCompactTouchLayout &&
    compactPlanSurface.type === 'artifact' &&
    compactReviewActions.length > 0 &&
    !isEditingMarkdown &&
    !isPlanDiffActive &&
    !goalSetupMode &&
    !isHtmlSurface &&
    !(annotateSource === 'folder' && !markdown && !linkedDocHook.isActive);
  // Mobile Safari paints the browser-controls backdrop from the document/app
  // canvas, not from the nested document scroller. Keep that canvas continuous
  // with the active surface so a card-backed plan does not end in a dark band.
  const browserCanvas = isHtmlSurface || gridEnabled ? 'background' : 'card';
  // Grid look: the plan card (the paper) runs to the bottom of the view even
  // when the plan is short, instead of stopping halfway down the grid. The
  // document column grows to fill the scroll area and the Viewer's card fills it.
  const gridPaperFillsView = gridEnabled && !isHtmlSurface && !isEditingMarkdown;
  // The plan diff's card fills the same way, so toggling Diff does not make the
  // paper jump from full height to half.
  const gridDiffPaperFillsView = gridEnabled && !isHtmlSurface;
  if (isLoading && !isSharedSession) {
    return (
      <ThemeProvider defaultTheme="dark" manageFavicon>
        <div className="pn-app-viewport bg-background" />
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider defaultTheme="dark" manageFavicon>
      <NativeDiagramProvider>
      <TooltipProvider disableHoverableContent>
      <div
        ref={refCardRootRef}
        data-print-region="root"
        data-pn-browser-canvas={browserCanvas}
        data-pn-compact-touch-layout={usesDocumentScroll ? 'true' : undefined}
        data-pn-swipe-surface={usesDocumentScroll || undefined}
        data-pn-document-scroll={usesDocumentScroll ? 'true' : undefined}
        className={`pn-app-viewport flex flex-col ${usesDocumentScroll ? 'overflow-visible' : 'overflow-hidden'} ${browserCanvas === 'card' ? 'bg-card' : 'bg-background'}`}
      >
        <RefHoverCards rootRef={refCardRootRef} onlyWithData />
        <AppHeader
          sticky={!usesDocumentScroll}
          htmlSurface={isHtmlSurface}
          htmlAnnotateArmed={htmlAnnotateArmed}
          onToggleHtmlAnnotate={isHtmlSurface && !documentReadOnly ? handleHtmlAnnotateToggle : undefined}
          htmlToolsHidden={htmlToolsHidden}
          onToggleHtmlTools={isHtmlSurface ? handleHtmlToolsToggle : undefined}
          canRefreshHtml={htmlRefresh.canRefresh}
          isRefreshingHtml={htmlRefresh.isRefreshing}
          onRefreshHtml={htmlRefresh.refresh}
          onHtmlLinkedDocBack={htmlLinkedDocBackTarget ? handleLinkedDocBack : undefined}
          htmlLinkedDocBackDescription={htmlLinkedDocBackTarget ?? undefined}
          compactTouchLayout={isCompactTouchLayout}
          compactNavigatorAvailable={compactNavigatorAvailable}
          compactNavigatorOpen={isCompactNavigatorOpen}
          onCompactNavigatorToggle={() => toggleSidebarTab(effectiveCompactNavigatorTab)}
          compactDocumentTitle={compactDocumentTitle}
          documentName={headerDocumentName ?? undefined}
          compactSessionActions={compactSessionActions}
          compactDocumentActions={compactDocumentActions}
          bundleSwitcher={bundleSwitcher}
          isApiMode={isApiMode}
          annotateMode={annotateMode}
          archiveMode={archive.archiveMode}
          goalSetupMode={goalSetupMode}
          goalSetupCanSubmit={goalSetupAction.canSubmit}
          goalSetupIsSubmitting={goalSetupAction.isSubmitting}
          goalSetupSubmitLabel={goalSetupAction.submitLabel}
          isSharedSession={isSharedSession}
          origin={origin}
          isSubmitting={isSubmitting}
          isExiting={isExiting}
          isPanelOpen={isRightPanelVisible && rightSidebarTab === 'annotations'}
          aiAvailable={canUseAskAI}
          isAIChatOpen={isRightPanelVisible && rightSidebarTab === 'ai'}
          aiHasMessages={visibleAIMessages.length > 0}
          annotationCount={feedbackAnnotationCount}
          linkedDocIsActive={linkedDocHook.isActive}
          callbackShareUrlReady={callbackShareUrlReady}
          canShareCurrentSession={canShareCurrentSession}
          questionProgress={headerQuestionProgress}
          reviewRound={reviewLoop.available ? reviewLoop.index.count ?? undefined : undefined}
          reviewLiveMode={reviewLoop.available && !documentReadOnly && !submitted ? { on: reviewLoop.liveMode, onToggle: toggleLiveMode } : undefined}
          annotateDecision={annotateMode ? annotateDecision : undefined}
          planDecision={annotateMode ? undefined : planDecision}
          decisionNoteRequest={decisionNoteRequest}
          callbackConfig={callbackConfig}
          taterMode={taterMode}
          mobileSettingsOpen={mobileSettingsOpen}
          gitUser={gitUser}
          autoUpdateSetting={autoUpdateSetting}
          updateCheckSetting={updateCheckSetting.setting}
          cookieHostSetting={cookieHostSetting.setting}
          agentToolSetting={agentTool.setting}
          onAgentToolChange={agentTool.save}
          agentTerminalAvailable={showAgentTerminalControls}
          webmcpAvailable={webmcp.available}
          documentTextSizeAvailable={renderAs === 'markdown' || renderAs === 'asciidoc' || renderAs === 'code'}
          agentConnected={webmcpActivity.calls > 0}
          onCallbackFeedback={handleCallbackFeedback}
          onCallbackApprove={handleCallbackApprove}
          onAnnotateExit={handleHeaderAnnotateExit}
          onGoalSetupExit={handleGoalSetupExit}
          onGoalSetupSubmit={handleGoalSetupSubmit}
          onAnnotationPanelToggle={handleAnnotationPanelToggle}
          onAIChatToggle={handleAIChatToggle}
          onArchiveCopy={archive.copy}
          onArchiveDone={archive.done}
          onTaterModeChange={handleTaterModeChange}
          onIdentityChange={handleIdentityChange}
          onUIPreferencesChange={handleUIPreferencesChange}
          onPermissionModeChange={setPermissionMode}
          onOpenSettings={handleOpenSettings}
          onCloseSettings={handleCloseSettings}
          onOpenExport={handleOpenExport}
          onCopyAgentInstructions={handleHeaderCopyAgentInstructions}
          onDownloadAnnotations={handleHeaderDownloadAnnotations}
          onPrint={handlePrint}
          onCopyShareLink={handleHeaderCopyShareLink}
          onOpenImport={handleOpenImport}
          onSaveToObsidian={handleSaveToObsidian}
          onSaveToBear={handleSaveToBear}
          onSaveToOctarine={handleSaveToOctarine}
          onSaveToNotion={handleSaveToNotion}
          appVersion={typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'}
          updateInfo={updateInfo}
          isWSL={isWSL}
          agentInstructionsEnabled={isApiMode && !archive.archiveMode && !goalSetupMode}
          obsidianConfigured={notesSaveAvailable && isObsidianConfigured()}
          bearConfigured={notesSaveAvailable && getBearSettings().enabled}
          octarineConfigured={notesSaveAvailable && isOctarineConfigured()}
          notionConfigured={notesSaveAvailable && isNotionConfigured()}
        />

        {/* The provider is render-transparent (context only, no DOM), so it can
            open here without changing the shell's element structure or order.
            It has to: the compact navigator renders the SAME TableOfContents as
            the desktop rail, and a TOC outside this provider resolves a null
            viewport, which makes every "jump to heading" tap a silent no-op. */}
        <ScrollViewportProvider viewport={scrollViewport}>

        {navigatorPresence.present && compactNavigatorAvailable && renderPlanSidebar('overlay')}

        {annotationsPresence.present && (
          <CompactPlanStage
            id="pn-compact-plan-annotations"
            closing={annotationsPresence.closing}
            title="Annotations"
            subtitle={compactDocumentTitle}
            count={feedbackAnnotationCount}
            onClose={closeCompactPlanSurface}
          >
            <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1">
              {renderAnnotationPanel('embedded')}
            </div>
          </CompactPlanStage>
        )}

        {aiPresence.present && canUseAskAI && (
          <CompactPlanStage
            id="pn-compact-plan-ai"
            closing={aiPresence.closing}
            title="Ask AI"
            subtitle={compactDocumentTitle}
            count={visibleAIMessages.length}
            onClose={closeCompactPlanSurface}
          >
            <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1">
              {renderDocumentAIChat()}
            </div>
          </CompactPlanStage>
        )}

        {isCompactReviewOpen && compactReviewActions.length > 0 && (
          <CompactPlanStage
            id="pn-compact-plan-review"
            animated={false}
            title="Review"
            subtitle={compactDocumentTitle}
            onClose={closeCompactPlanSurface}
          >
            <CompactPlanReview
              feedbackSummary={compactFeedbackSummary}
              actions={compactReviewActions}
              primaryActionId={compactPrimaryReviewActionId}
              onOpenAnnotations={() => switchCompactPlanSurface('annotations')}
              onOpenAI={canUseAskAI ? () => switchCompactPlanSurface('ai') : undefined}
            />
          </CompactPlanStage>
        )}

        {/* Linked document error banner */}
        {linkedDocHook.error && (
          <div className="bg-destructive/10 border-b border-destructive/20 px-4 py-2 flex items-center gap-2 flex-shrink-0">
            <span className="text-xs text-destructive">{linkedDocHook.error}</span>
            <button
              onClick={linkedDocHook.dismissError}
              className="ml-auto text-xs text-destructive/60 hover:text-destructive"
            >
              dismiss
            </button>
          </div>
        )}

        {activeEditableDocument?.diskConflict && (
          <div className="bg-warning/10 border-b border-warning/25 px-4 py-2 flex items-center gap-3 flex-shrink-0">
            <span className="min-w-0 flex-1 text-xs text-warning-foreground">
              {activeEditableDocument.basename} changed on disk{isEditingMarkdown ? ' while you were editing' : ''}.
            </span>
            {canOverwriteDiskConflict && (
              <button
                type="button"
                onClick={handleOverwriteDiskConflict}
                className="text-xs font-medium text-primary hover:text-primary/80"
              >
                Overwrite disk
              </button>
            )}
            <button
              type="button"
              onClick={handleReloadDiskConflict}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              Reload from disk
            </button>
          </div>
        )}

        {activeEditableDocument?.missingOnDisk && !activeEditableDocument.diskConflict && (
          <div className="bg-warning/10 border-b border-warning/25 px-4 py-2 flex items-center gap-3 flex-shrink-0">
            <span className="min-w-0 flex-1 text-xs text-warning-foreground">
              {activeEditableDocument.basename} no longer exists on disk. Save to recreate it.
            </span>
            <button
              type="button"
              onClick={() => { void handleSaveEditedSourceFile(); }}
              disabled={activeSaveStatus === 'saving'}
              className="text-xs font-medium text-primary hover:text-primary/80 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}
        {showAgentTerminalDeliveryStatus && (
          <div className="border-b border-primary/20 bg-primary/5 px-4 py-2 text-xs text-muted-foreground flex-shrink-0">
            <span className="font-medium text-foreground">Sent to agent.</span>{" "}
            Keep this window open while it runs. Close Plannotator when you're done.
          </div>
        )}

        {/* Main Content */}
        <div data-print-region="content" className={`flex-1 flex ${usesDocumentScroll ? 'overflow-visible' : 'overflow-hidden'} relative z-0 ${isResizing ? 'select-none' : ''}`}>
          {/* Tater sprites — inside content wrapper so z-0 stacking context applies */}
          {taterMode && <TaterSpriteRunning />}
          {showAgentTerminalOnLeft && agentTerminalPanel}
          {/* Left Sidebar: collapsed tab flags (when sidebar is closed) */}
          {canShowCollapsedSidebarTabs && (
            <SidebarTabs
              activeTab={sidebar.activeTab}
              onToggleTab={toggleSidebarTab}
              hasDiff={planDiff.hasPreviousVersion}
              showVersionsTab={!isHtmlSurface && activeDiffVersionInfo !== null && activeDiffVersionInfo.totalVersions > 1}
              showFilesTab={showFilesTab && !archive.archiveMode}
              showMessagesTab={annotateSource === 'message' && recentMessages.length > 1}
              showAgentTerminalTab={showAgentTerminalControls}
              isAgentTerminalOpen={isAgentTerminalOpen}
              isAgentTerminalRunning={isAgentTerminalRunning}
              onToggleAgentTerminal={toggleAgentTerminal}
              hasMessageAnnotations={activeMessageAnnotationCounts.size > 0}
              hasFileAnnotations={hasFileAnnotations}
              className={`hidden lg:flex absolute left-0 top-0 ${isLeftAgentTerminalVisible ? 'z-[56]' : 'z-20'}`}
              style={collapsedSidebarTabsStyle}
            />
          )}

          {/* Left Sidebar: open state (TOC or Version Browser) */}
          {!isCompactTouchLayout && sidebar.isOpen && !goalSetupMode && (
            <div className="contents group/sidebar">
              {renderPlanSidebar('desktop')}
              <ResizeHandle {...tocResize.handleProps} className="hidden lg:block z-[55]" side="left" hideHoverTrack tooltip={RESIZE_HANDLE_TOOLTIP} onCollapse={sidebar.close} />
            </div>
          )}

          {/* Document Area */}
          <OverlayScrollArea
            element="main"
            className={resolveDocumentAreaClassName({
              isHtmlSurface,
              gridEnabled,
              hasCollapsedSidebarTabs: canShowCollapsedSidebarTabs,
            })}
            data-print-region="document"
            overflowX={usesDocumentScroll ? 'visible' : 'hidden'}
            overflowY={usesDocumentScroll ? 'visible' : 'auto'}
            onViewportReady={handleDocumentViewportReady}
          >
            <ConfirmDialog
              isOpen={!!draftBanner}
              onClose={handleDismissDraft}
              onConfirm={handleRestoreDraft}
              title="Draft Recovered"
              message={draftBanner ? draftBannerMessage(draftBanner) : ''}
              confirmText="Restore"
              cancelText="Dismiss"
              showCancel
            />
            <div ref={planAreaRef} className={`${isHtmlSurface ? 'h-full flex flex-col' : 'min-h-full flex flex-col items-center px-2 py-3 md:px-10 md:py-8 xl:px-16'} relative z-10`}>
              {/* Sticky header lane — ghost bar that pins the toolstrip +
                  badges at top: 12px once the user scrolls. Invisible at top
                  of doc; original toolstrip/badges remain the source of
                  truth there. Hidden in plan diff or archive mode, or when
                  sticky actions are disabled. remountToken re-anchors the
                  ResizeObserver when Viewer swaps content (linked docs or
                  message switches). */}
              {!usesDocumentScroll && !goalSetupMode && !isPlanDiffActive && !isHtmlSurface && !archive.archiveMode && !isEditingMarkdown && uiPrefs.stickyActionsEnabled && (
                <StickyHeaderLane
                  inputMethod={inputMethod}
                  onInputMethodChange={handleInputMethodChange}
                  mode={editorMode}
                  onModeChange={handleEditorModeChange}
                  taterMode={taterMode}
                  repoInfo={repoInfo}
                  planDiffStats={planDiff.diffStats}
                  isPlanDiffActive={isPlanDiffActive}
                  hasPreviousVersion={planDiff.hasPreviousVersion}
                  onPlanDiffToggle={() => setIsPlanDiffActive(!isPlanDiffActive)}
                  planDiffBaselineLabel={annotateMode ? 'since last review' : undefined}
                  planDiffBaselineTooltip={annotateMode ? 'Changes since you last reviewed this file' : undefined}
                  archiveInfo={archive.currentInfo}
                  maxWidth={annotateReaderMaxWidth}
                  remountToken={viewerContentKey}
                />
              )}

              {/* Annotation Toolstrip — the mode switcher (selection/redline input +
                  comment/markup mode). Markdown surfaces only: HTML/live surfaces
                  are comment-only with pinpoint + drag both live, so no floating
                  toolstrip ever overlays the rendered page. Hidden during plan
                  diff and archive browsing. */}
              {toolstripVisible && (
                <div
                  data-print-hide
                  className="w-full mb-3 md:mb-4 flex items-center justify-start"
                  style={annotateReaderMaxWidth == null ? undefined : { maxWidth: annotateReaderMaxWidth }}
                >
                  {isCompactTouchLayout ? (
                    <CompactAnnotationControls
                      inputMethod={effectiveInputMethod}
                      onInputMethodChange={handleInputMethodChange}
                    />
                  ) : (
                    <AnnotationToolstrip
                      inputMethod={inputMethod}
                      onInputMethodChange={handleInputMethodChange}
                      mode={editorMode}
                      onModeChange={handleEditorModeChange}
                      taterMode={taterMode}
                      showHelpLink
                    />
                  )}
                </div>
              )}

              {/* Plan Diff View — rendered when diff data exists, hidden when inactive */}
              {goalSetupBundle && (
                <div className="w-full flex justify-center">
                  <GoalSetupSurface
                    ref={goalSetupSurfaceRef}
                    bundle={goalSetupBundle}
                    maxWidth={goalSetupMaxWidth(uiPrefs.planWidth)}
                    onActionStateChange={setGoalSetupAction}
                    onSubmitted={() => setSubmitted('approved')}
                  />
                </div>
              )}

              {planDiff.diffBlocks && planDiff.diffStats && !goalSetupMode && (
                <div className={`w-full flex justify-center${gridDiffPaperFillsView ? ' flex-1 print:flex-none' : ''}`} data-grid-paper-column={gridDiffPaperFillsView ? '' : undefined} style={{ display: isPlanDiffActive ? undefined : 'none' }}>
                  <PlanDiffViewer
                    diffBlocks={planDiff.diffBlocks}
                    diffStats={planDiff.diffStats}
                    diffMode={planDiffMode}
                    onDiffModeChange={setPlanDiffMode}
                    onPlanDiffToggle={() => setIsPlanDiffActive(false)}
                    repoInfo={repoInfo}
                    baseVersionLabel={planDiff.diffBaseVersion != null ? `v${planDiff.diffBaseVersion}` : undefined}
                    baseVersion={planDiff.diffBaseVersion ?? undefined}
                    maxWidth={planMaxWidth}
                    annotations={diffAnnotations}
                    onAddAnnotation={handleAddAnnotation}
                    onSelectAnnotation={handleSelectAnnotation}
                    selectedAnnotationId={selectedAnnotationId}
                    mode={effectiveEditorMode}
                    fillHeight={gridDiffPaperFillsView}
                    codeDocument={planDiffCodeDocument}
                  />
                </div>
              )}
              {/* Folder annotation empty state — shown before user picks a file */}
              {annotateSource === 'folder' && !markdown && !linkedDocHook.isActive && !goalSetupMode && (
                <FolderAnnotationEmptyState
                  compactTouchLayout={isCompactTouchLayout}
                  onChooseFile={() => openSidebarTab('files')}
                />
              )}
              {/* Normal Plan View — always mounted, hidden during diff mode */}
              <div className={`w-full relative ${isHtmlSurface ? 'flex-1 flex flex-col' : `${isCompactTouchLayout && isEditingMarkdown ? 'flex flex-col items-center' : 'flex justify-center'}${isEditingMarkdown ? ' flex-1 min-h-0' : ''}${gridPaperFillsView ? ' flex-1 print:flex-none' : ''}`}`} data-grid-paper-column={gridPaperFillsView ? '' : undefined} style={{ display: goalSetupMode || (isPlanDiffActive && planDiff.diffBlocks) || (annotateSource === 'folder' && !markdown && !linkedDocHook.isActive) ? 'none' : undefined }}>
                {!isCompactTouchLayout && (canUseWideMode || canEditMarkdown) && !isPlanDiffActive && !archive.archiveMode && !isHtmlSurface && (
                  <div
                    data-print-hide
                    className="absolute -top-5 left-0 right-0 mx-auto w-full flex justify-end pointer-events-none"
                    style={annotateReaderMaxWidth === null ? undefined : { maxWidth: annotateReaderMaxWidth ?? 832 }}
                  >
                    <div className={`pointer-events-auto flex items-center gap-1.5 text-[11px] tracking-wide ${taterMode ? 'mr-[60px]' : 'mr-[4px]'}`}>
                      {canUseWideMode && (['wide', 'focus'] as const).map((type, i) => (
                        <React.Fragment key={type}>
                          {i > 0 && <span aria-hidden className="text-muted-foreground/30 select-none">|</span>}
                          <Tooltip
                            side="top"
                            align="end"
                            content={type === 'wide' ? 'Hide panels and expand document width' : `Hide panels, keep document width (${modKey}+.)`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleViewMode(type)}
                              aria-pressed={wideModeType === type}
                              className={`cursor-pointer rounded-sm transition-colors duration-150 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-80 ${
                                wideModeType === type
                                  ? 'text-foreground'
                                  : 'text-muted-foreground/50 hover:text-muted-foreground'
                              }`}
                            >
                              {type.charAt(0).toUpperCase() + type.slice(1)}
                            </button>
                          </Tooltip>
                        </React.Fragment>
                      ))}
                      {canEditMarkdown && (
                        <>
                          {canUseWideMode && <span aria-hidden className="text-muted-foreground/30 select-none">|</span>}
                          {isEditingMarkdown && activeSourceSave && (
                            <>
                              <Tooltip
                                side="top"
                                align="end"
                                content={`Save changes to ${activeSourceSave.basename}`}
                              >
                                <button
                                  type="button"
                                  onClick={() => { void handleSaveEditedSourceFile(); }}
                                  disabled={activeSaveStatus === 'saving'}
                                  className={`flex items-center gap-1 cursor-pointer rounded-sm transition-colors duration-150 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-80 disabled:cursor-not-allowed disabled:opacity-50 ${
                                    saveFailed
                                      ? 'text-destructive'
                                      : emphasizeSave
                                        ? 'text-primary'
                                        : 'text-muted-foreground/50 hover:text-muted-foreground'
                                  }`}
                                >
                                  {/* Invisible widest label reserves the width so Save/Saving/Saved
                                      swap without nudging neighbors (font-agnostic, no fixed px). */}
                                  <span className="grid justify-items-start">
                                    <span aria-hidden className="invisible col-start-1 row-start-1">Saving</span>
                                    <span className="col-start-1 row-start-1">
                                      {activeSaveStatus === 'saving'
                                        ? 'Saving'
                                        : hasUnsavedDiskChanges
                                          ? 'Save'
                                          : 'Saved'}
                                    </span>
                                  </span>
                                  {/* Dot slot is always present — only its color changes — so the
                                      button never reflows when edits appear/clear. */}
                                  <span
                                    aria-hidden
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-150 ${
                                      saveFailed ? 'bg-destructive' : emphasizeSave ? 'bg-primary' : 'bg-transparent'
                                    }`}
                                  />
                                </button>
                              </Tooltip>
                              <span aria-hidden className="text-muted-foreground/30 select-none">|</span>
                            </>
                          )}
                          <Tooltip
                            side="top"
                            align="end"
                            content={
                              !isEditingMarkdown
                                ? 'Edit the document text directly'
                                : cancelMode
                                  ? 'Discard your edits and stop editing'
                                  : 'Commit your edits and return to annotating'
                            }
                          >
                            <button
                              type="button"
                              onClick={handleEditExitClick}
                              aria-pressed={isEditingMarkdown}
                              className={`cursor-pointer rounded-sm transition-colors duration-150 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-80 ${
                                cancelMode
                                  ? (confirmCancelEdits
                                      ? 'text-destructive'
                                      : 'text-muted-foreground/70 hover:text-foreground')
                                  : isEditingMarkdown
                                    ? 'text-primary'
                                    : 'text-muted-foreground/50 hover:text-muted-foreground'
                              }`}
                            >
                              {!isEditingMarkdown
                                ? 'Edit'
                                : cancelMode
                                  ? (confirmCancelEdits ? 'Discard?' : 'Cancel')
                                  : 'Done'}
                            </button>
                          </Tooltip>
                        </>
                      )}
                    </div>
                  </div>
                )}
                {isCompactTouchLayout && isEditingMarkdown && !isHtmlSurface && (
                  <CompactEditControls
                    documentTitle={compactDocumentTitle}
                    sourceBacked={!!activeSourceSave}
                    saveStatus={activeSaveStatus}
                    cancelMode={cancelMode}
                    confirmDiscard={confirmCancelEdits}
                    onSave={() => { void handleSaveEditedSourceFile(); }}
                    onExit={handleEditExitClick}
                  />
                )}
                {renderAs === 'html' ? (
                  <HtmlViewer
                    key={`${liveApp ? 'live-app' : linkedDocHook.isActive ? `doc:${linkedDocHook.filepath}` : 'plan'}${isPlanDiffActive && htmlDiffHtml ? ':diff' : ''}:reload-${htmlRefresh.reloadGeneration}`}
                    ref={viewerRef}
                    rawHtml={isPlanDiffActive && htmlDiffHtml ? htmlDiffHtml : rawHtml}
                    src={liveApp?.appUrl}
                    liveSession={liveApp ? { origin: liveApp.origin, token: liveApp.token } : undefined}
                    currentPageUrl={liveApp ? livePageUrl : undefined}
                    onPageChange={liveApp ? setLivePageUrl : undefined}
                    annotations={viewerAnnotations}
                    onAddAnnotation={handleAddAnnotation}
                    onSelectAnnotation={handleSelectAnnotation}
                    selectedAnnotationId={selectedAnnotationId}
                    mode={effectiveEditorMode}
                    // HTML/live surfaces are always pinpoint: armed = click
                    // pins an element AND drag selects text (both live at
                    // once); Interact (Esc) keeps clicks native while drag
                    // commenting stays available. No input-method switch.
                    inputMethod="pinpoint"
                    annotateModeActive={htmlAnnotateArmed}
                    onAnnotateModeExit={documentReadOnly ? undefined : handleHtmlAnnotateExit}
                    onAnnotateModeToggle={documentReadOnly ? undefined : handleHtmlAnnotateToggle}
                    // Mod+Shift+X from inside the iframe. Offered on read-only
                    // documents too: the eye is not a document mutation.
                    onToolsToggle={handleHtmlToolsToggle}
                    vimModeEnabled={liveApp ? false : vimModeEnabled && htmlAnnotateArmed}
                    vimHudEnabled={!liveApp && vimModeEnabled && htmlAnnotateArmed && vimHudEnabled}
                    vimHudKeyPanelEnabled={vimHudKeyPanelEnabled}
                    onVimHudKeyPanelChange={handleVimHudKeyPanelChange}
                    globalAttachments={globalAttachments}
                    onAddGlobalAttachment={handleAddGlobalAttachment}
                    onRemoveGlobalAttachment={handleRemoveGlobalAttachment}
                    maxWidth={isHtmlSurface ? null : annotateReaderMaxWidth}
                    fullViewport={isHtmlSurface}
                    // Applied on every layout: desktop has the header eye
                    // toggle, and the compact touch shell has the Options
                    // menu "Show tools" action (compactDocumentActions), so
                    // a restored toolsHidden:true always has a way back.
                    hideControls={isHtmlSurface && htmlToolsHidden}
                    diffAvailable={!liveApp && !!htmlDiffHtml}
                    diffActive={!liveApp && isPlanDiffActive && !!htmlDiffHtml}
                    onToggleDiff={() => setIsPlanDiffActive((v) => !v)}
                    onAskAI={canUseDocumentAskAI ? handleAskAI : undefined}
                    onOpenLink={liveApp ? undefined : handleHtmlLinkClick}
                    initialFragment={
                      htmlLinkFragment && htmlLinkFragment.path === activeHtmlPath
                        ? htmlLinkFragment.hash
                        : undefined
                    }
                    onUnanchoredChange={htmlRefresh.reportAnnotationRestore}
                    readOnly={documentReadOnly}
                  />
                ) : isEditingMarkdown ? (
                  <MarkdownEditor
                    markdown={displayedMarkdown}
                    documentId={`edit:${activeEditableDocument?.key ?? 'root'}:${editGeneration}`}
                    editorHandleRef={markdownEditorHandleRef}
                    onMarkdownChange={handleEditorChange}
                    maxWidth={annotateReaderMaxWidth}
                    gridEnabled={gridEnabled}
                  />
                ) : (
                  <Viewer
                    key={viewerContentKey}
                    ref={viewerRef}
                    // The light version of the Inbox's one viewer: the lightbox steps through the document's images (approval "inbox-image-viewer").
                    imageLightboxStepping
                    // Comments on part of an image (#2100, approval "image-region-comments").
                    imageRegionComments
                    // Plan review and annotate show a question's Stakes / Shows / Why / Reversible lines as
                    // plain text (approval "inbox-decision-mode"); picture choices still draw as tiles.
                    questionContractLines={false}
                    onDeleteAnnotation={handleDeleteAnnotation}
                    onEditAnnotation={handleEditAnnotation}
                    onRestoreReport={handleRestoreReport}
                    blocks={blocks}
                    markdown={displayedMarkdown}
                    frontmatter={frontmatter}
                    annotations={viewerAnnotations}
                    onAddAnnotation={handleAddAnnotation}
                    onSelectAnnotation={handleSelectAnnotation}
                    selectedAnnotationId={selectedAnnotationId}
                    mode={effectiveEditorMode}
                    inputMethod={effectiveInputMethod}
                    vimModeEnabled={vimModeEnabled}
                    vimHudEnabled={vimModeEnabled && vimHudEnabled}
                    vimHudKeyPanelEnabled={vimHudKeyPanelEnabled}
                    onVimHudKeyPanelChange={handleVimHudKeyPanelChange}
                    taterMode={taterMode}
                    gridEnabled={gridEnabled}
                    fillHeight={gridPaperFillsView}
                    globalAttachments={globalAttachments}
                    onAddGlobalAttachment={handleAddGlobalAttachment}
                    onRemoveGlobalAttachment={handleRemoveGlobalAttachment}
                    repoInfo={repoInfo}
                    stickyActions={uiPrefs.stickyActionsEnabled && !usesDocumentScroll}
                    planDiffStats={planDiff.diffStats}
                    isPlanDiffActive={isPlanDiffActive}
                    onPlanDiffToggle={() => setIsPlanDiffActive(!isPlanDiffActive)}
                    hasPreviousVersion={planDiff.hasPreviousVersion}
                    planDiffBaselineLabel={annotateMode ? 'since last review' : undefined}
                    planDiffBaselineTooltip={annotateMode ? 'Changes since you last reviewed this file' : undefined}
                    showDemoBadge={!isApiMode && !isLoadingShared && !isSharedSession}
                    maxWidth={annotateReaderMaxWidth}
                    onOpenLinkedDoc={handleOpenLinkedDoc}
                    onOpenCodeFile={codeFilePopout.open}
                    onOpenDiagramFile={!projectRoot || !isApiMode ? undefined : (ref) => {
                      const path = `${projectRoot.replace(/[\\/]$/, '')}/${ref.path}`;
                      if (/\.(?:mdx?|adoc|asciidoc|html?|diagram\.json)$/i.test(ref.path)) handleOpenLinkedDoc(path);
                      else codeFilePopout.open(path + (ref.start ? `:${ref.start}${ref.end ? `-${ref.end}` : ''}` : ''));
                    }}
                    linkedDocInfo={
                      linkedDocHook.isActive
                        ? {
                            filepath: linkedDocHook.filepath!,
                            // A bundle file has no Close: the switcher moves between the files.
                            onBack: bundleIndex >= 0 ? undefined : handleLinkedDocBack,
                            label: annotateSource === 'folder'
                              ? undefined
                              : fileBrowser.dirs.find(d => d.path === fileBrowser.activeDirPath)?.isVault
                                ? 'Vault File'
                                : fileBrowser.activeFile ? 'File' : undefined,
                            backLabel,
                            variant: annotateSource === 'folder' ? 'folder-file' : 'breadcrumb',
                          }
                        : null
                    }
                    imageBaseDir={linkedDocHook.isActive ? activeDocBaseDir : imageBaseDir}
                    codePathBaseDir={activeDocBaseDir}
                    copyLabel={annotateSource === 'message' ? 'Copy message' : annotateSource === 'file' || annotateSource === 'folder' ? 'Copy file' : undefined}
                    archiveInfo={archive.currentInfo}
                    sourceInfo={sourceInfo}
                    openInAppPath={annotateMode ? (linkedDocHook.isActive ? (linkedDocHook.filepath ?? null) : sourceFilePath) : null}
                    messagePickerInfo={
                      annotateSource === 'message' && recentMessages.length > 1
                        ? {
                            // selectedMessageId is always one of recentMessages (set on init,
                            // only changed via handleSelectMessage), so findIndex is >= 0.
                            current: recentMessages.findIndex((m) => m.messageId === selectedMessageId) + 1,
                            total: recentMessages.length,
                            onOpen: () => openSidebarTab('messages'),
                          }
                        : undefined
                    }
                    onToggleCheckbox={checkbox.toggle}
                    checkboxOverrides={checkbox.overrides}
                    onAnswerQuestion={handleAnswerQuestion}
                    actionsLabelMode={actionsLabelMode}
                    onAskAI={canUseDocumentAskAI ? handleAskAI : undefined}
                    readOnly={documentReadOnly}
                    belowBlock={reviewPanel?.belowBlock}
                    aboveTitle={reviewPanel?.aboveTitle}
                  />
                )}
              </div>
              {showCompactPlanCompletion && (
                <CompactPlanCompletion
                  feedbackSummary={compactFeedbackSummary}
                  maxWidth={planMaxWidth}
                  onOpenReview={() => openCompactPlanSurface('review')}
                />
              )}
            </div>
          </OverlayScrollArea>

          {showAgentTerminalOnRight && agentTerminalPanel}

          {/* Right panel region — `group/sidebar` so the collapse button reveals when
              hovering the whole panel, not just the thin handle. The handle and the
              panel(s) are separate sibling conditionals, so they need a shared hover
              ancestor (`contents` = no layout box). */}
          <div className="contents group/sidebar">
          {/* Resize Handle */}
          {isRightPanelVisible && wideModeType === null && !goalSetupMode && (rightSidebarTab === 'annotations' || canUseAskAI) && <ResizeHandle {...panelResize.handleProps} className="hidden md:block z-[55]" side="right" hideHoverTrack tooltip={RESIZE_HANDLE_TOOLTIP} onCollapse={() => setIsPanelOpen(false)} />}

          {/* Annotation Panel */}
          {renderAnnotationPanel(
            'panel',
            isRightPanelVisible && rightSidebarTab === 'annotations' && wideModeType === null && !goalSetupMode,
          )}
          {isRightPanelVisible && rightSidebarTab === 'ai' && wideModeType === null && !goalSetupMode && canUseAskAI && (
            <aside
              data-annotation-panel="true"
              className={`border-l border-border/50 bg-card flex flex-col flex-shrink-0 ${
                isMobile ? 'fixed top-12 bottom-0 right-0 z-[60] w-full max-w-sm shadow-2xl bg-card' : ''
              }`}
              style={isMobile ? undefined : { width: `var(--rpanel-w, ${panelResize.width ?? 288}px)` }}
            >
              <div className="border-b border-border/50">
                <div className="flex h-10 items-center justify-between px-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <SparklesIcon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                    <h2 className="text-xs font-medium text-foreground">
                      AI
                    </h2>
                    {visibleAIMessages.length > 0 && (
                      <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary/10 px-1 font-mono text-[10px] font-medium tabular-nums text-primary">
                        {visibleAIMessages.length}
                      </span>
                    )}
                  </div>
                  {isMobile && (
                    <button
                      onClick={() => setIsPanelOpen(false)}
                      className="relative rounded-md p-1.5 text-muted-foreground transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:text-foreground md:hidden"
                      title="Close panel"
                      aria-label="Close AI panel"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
              {renderDocumentAIChat()}
            </aside>
          )}
          </div>
        </div>
        </ScrollViewportProvider>

        {/* Code File Popout */}
        {codeFilePopout.popoutProps && (
          <CodeFilePopout
            {...codeFilePopout.popoutProps}
            annotations={codeAnnotations.filter((ann) => ann.filePath === codeFilePopout.popoutProps?.filepath)}
            selectedAnnotationId={selectedCodeAnnotationId}
            onAddAnnotation={documentReadOnly ? undefined : handleAddCodeAnnotation}
            onEditAnnotation={documentReadOnly ? undefined : handleEditCodeAnnotation}
            onDeleteAnnotation={documentReadOnly ? undefined : handleDeleteCodeAnnotation}
            onSelectAnnotation={(id) => {
              setSelectedAnnotationId(null);
              setSelectedCodeAnnotationId(id);
            }}
          />
        )}

        {/* Export Modal */}
        <ExportModal
          isOpen={showExport}
          onClose={() => { setShowExport(false); setInitialExportTab(undefined); }}
          shareUrl={shareUrl}
          shareUrlSize={shareUrlSize}
          shortShareUrl={shortShareUrl}
          isGeneratingShortUrl={isGeneratingShortUrl}
          shortUrlError={shortUrlError}
          onGenerateShortUrl={generateShortUrl}
          annotationsOutput={
            // Computed only while the modal is open: composeFeedback runs a
            // unified diff when edits exist — not per-render work.
            showExport
              ? getCurrentFeedbackPayload(undefined, { withSent: true })
              : ''
          }
          annotationCount={allAnnotations.length + codeAnnotations.length}
          taterSprite={taterMode ? <TaterSpritePullup /> : undefined}
          sharingEnabled={canShareCurrentSession}
          markdown={markdown}
          isApiMode={isApiMode && !documentReadOnly}
          initialTab={initialExportTab}
          wrapCopiedAnnotations={wrapCopiedFeedback}
        />

        {/* Import Modal */}
        <ImportModal
          isOpen={showImport}
          onClose={() => setShowImport(false)}
          onImport={importFromShareUrl}
          shareBaseUrl={shareBaseUrl}
        />

        {/* Unsaved source-file edit warning dialog */}
        <ConfirmDialog
          isOpen={showSourceFileEditWarning}
          onClose={closeSourceFileEditWarning}
          onConfirm={confirmSourceFileEditWarning}
          title={sourceFileEditWarningAction === 'close' ? 'Unsaved File Edits' : "File Edits Won't Be Sent"}
          message={
            sourceFileEditWarningAction === 'close'
              ? <>You have unsaved file edits. They are not saved to disk and will be lost if you close this session.</>
              : <>You have unsaved file edits. They are not saved to disk, and {agentName} won't get them if you {sourceFileEditWarningAction === 'approve' ? 'approve' : 'send feedback'}.</>
          }
          subMessage="Save or discard the file edits first if you want Plannotator to keep them."
          confirmText={
            sourceFileEditWarningAction === 'approve'
              ? 'Approve Anyway'
              : sourceFileEditWarningAction === 'close'
                ? 'Close Anyway'
                : 'Send Anyway'
          }
          cancelText="Cancel"
          variant="warning"
          showCancel
        />

        {/* Unsent feedback warning dialog — the ghost X still warns when
            content would be lost. The approve flavour is gone: approving away
            feedback is now the explicit discard menu item with its own
            confirm inside the decision control. */}
        <ConfirmDialog
          isOpen={liveModeAsk !== null}
          onClose={() => setLiveModeAsk(null)}
          onConfirm={() => void confirmLiveMode()}
          title="Turn Live mode on?"
          message={<>{liveModeAsk} draft{liveModeAsk === 1 ? '' : 's'} waiting will be sent now.</>}
          subMessage="Then every thread is live, and each new comment goes as soon as it is saved."
          confirmText="Send and turn on"
          cancelText="Cancel"
          variant="warning"
          showCancel
        />

        <ConfirmDialog
          isOpen={showExitWarning}
          onClose={() => setShowExitWarning(false)}
          onConfirm={() => {
            setShowExitWarning(false);
            handleAnnotateExit();
          }}
          title="Feedback Won't Be Sent"
          message={
            hasOnlySavedFileChanges
              ? <>{savedFileChangesOnDiskMessage} The agent will not get that context if you close.</>
              : <>You have {feedbackLoss} that will be lost if you close.{savedFileAwarenessMixedMessage}</>
          }
          subMessage={hasOnlySavedFileChanges ? 'To tell the agent what changed, use Send Feedback instead.' : 'To send this feedback, use Send Feedback instead.'}
          confirmText="Close Anyway"
          cancelText="Cancel"
          variant="warning"
          showCancel
        />

        {/* Compact/touch decision surfaces: the note composer is a dialog
            (never a textarea inside the scrolling header menu popup), the
            discard confirm is the same ConfirmDialog the desktop control
            raises. Desktop popover state lives inside DecisionControl. */}
        {compactComposerItem?.composer && (
          <DecisionNoteDialog
            isOpen
            onClose={() => setCompactDecisionComposer(null)}
            composer={compactComposerItem.composer}
            subtitle={compactComposerItem.subtitle}
            disabled={isSubmitting || isExiting}
            onSubmit={(note) => {
              const item = compactComposerItem;
              setCompactDecisionComposer(null);
              runDecisionAction(item.id, note);
            }}
          />
        )}
        {compactConfirmItem?.confirm && (
          <ConfirmDialog
            isOpen
            onClose={() => setCompactDecisionConfirm(null)}
            onConfirm={() => {
              const item = compactConfirmItem;
              setCompactDecisionConfirm(null);
              runDecisionAction(item.id);
            }}
            title={compactConfirmItem.confirm.title}
            message={compactConfirmItem.confirm.message}
            confirmText={compactConfirmItem.confirm.confirmText}
            cancelText="Cancel"
            variant="warning"
            showCancel
          />
        )}

        {/* Shared URL load failure warning */}
        <ConfirmDialog
          isOpen={!!shareLoadError && !isApiMode}
          onClose={clearShareLoadError}
          title="Shared Plan Could Not Be Loaded"
          message={shareLoadError}
          subMessage="You are viewing a demo plan. This is sample content — it is not your data or anyone else's."
          variant="warning"
        />

        {/* An image link inside a raw-HTML page (see handleHtmlLinkClick) */}
        {htmlImageLightbox && createPortal(
          <ImageLightbox
            src={htmlImageLightbox.src}
            alt={htmlImageLightbox.alt}
            onClose={() => setHtmlImageLightbox(null)}
          />,
          document.body,
        )}

        <ServerSessionReplacedBanner />

        <Toaster
          position="top-right"
          offset={64}
          toastOptions={{
            // Sonner aborts a swipe-to-dismiss once any text is selected, so a
            // mouse drag across selectable toast text never dismisses it.
            className: 'select-none',
            style: {
              '--normal-bg': 'var(--card)',
              '--normal-border': 'var(--border)',
              '--normal-text': 'var(--foreground)',
              '--success-bg': 'oklch(from var(--success) l c h / 0.15)',
              '--success-border': 'oklch(from var(--success) l c h / 0.3)',
              '--success-text': 'var(--success)',
              '--error-bg': 'oklch(from var(--destructive) l c h / 0.15)',
              '--error-border': 'oklch(from var(--destructive) l c h / 0.3)',
              '--error-text': 'var(--destructive)',
            } as React.CSSProperties,
          }}
        />

        {/* Browser-agent nudge (WebMCP nudge_user): one transient banner,
            rendered only while a message exists. */}
        {agentNudge && (
          <AgentNudgeBanner
            key={agentNudge.key}
            message={agentNudge.message}
            onDismiss={() => setAgentNudge(null)}
            onShowComments={agentHasComments && !isPanelOpen ? () => { setIsPanelOpen(true); setAgentNudge(null); } : undefined}
          />
        )}

        {/* Completion overlay - shown after approve/deny. With the review loop it sits over the page: a press reopens the
            review its server kept reopenable, or brings the page back to read. */}
        {!finalOverlayDismissed && <CompletionOverlay
          {...(reopenable && submitted
            ? { onDismiss: () => void reopenReview(), dismissLabel: 'Reopen review' }
            : reviewLoop.available ? { onDismiss: () => setFinalOverlayDismissed(true) } : {})}
          submitted={submitted}
          title={
            archive.archiveMode ? 'Archive Closed'
            : submitted === 'exited' && agentClosed ? closedReviewCopy(agentClosed).title
            : submitted === 'exited' ? 'Session Closed'
            : goalSetupMode ? 'Answers Submitted'
            : submitted === 'approved'
              ? (annotateMode ? 'Approved' : 'Plan Approved')
              : submitted === 'done' ? 'Done'
              : annotateMode ? 'Feedback Sent'
            : 'Feedback Sent'
          }
          subtitle={
            submitted === 'exited' && agentClosed
              ? closedReviewCopy(
                  agentClosed,
                  // Path-keyed drafts follow a local file through edits; URL,
                  // agent-message and plan drafts do not (their linked
                  // documents have copies too, but the root is keyed by text).
                  liveApp ? 'app'
                    : documentDraftsEnabled && annotateSource === 'folder' ? 'folder'
                    : documentDraftsEnabled && annotateSource === 'file' && !/^https?:\/\//i.test(sourceFilePath ?? '') ? 'file'
                    : 'document',
                ).subtitle
            : submitted === 'exited'
              ? (doneTold ? `${agentName} was told the review is closed.` : 'Annotation session closed without feedback.')
              : archive.archiveMode
                ? 'You can reopen with plannotator archive.'
                : goalSetupMode
                  ? `${agentName} will use your answers to continue.`
                : submitted === 'approved'
                  ? (annotateMode
                      ? `${agentName} will proceed.`
                      : `${agentName} will proceed with the implementation.`)
                  : submitted === 'done'
                    ? (doneTold ? `${agentName} was told the review is done.` : `Nothing was sent to ${agentName}.`)
                  : annotateMode
                    ? `${agentName} will address your feedback on the ${annotateSource === 'message' ? 'message' : annotateSource === 'folder' ? 'files' : 'file'}.`
                    : `${agentName} will revise the plan based on your feedback.`
          }
          agentLabel={agentName}
          footer={starAskFooter}
          links={callbackReturnLink && (submitted === 'approved' || submitted === 'denied')
            ? [{ ...callbackReturnLink, sameTab: true }]
            : undefined}
        />}

        <LookAndFeelAnnouncementDialog
          isOpen={shouldShowLookAndFeelAnnouncement}
          variant={lookAndFeelPrompt === 'moved' ? 'moved' : 'first-run'}
          gridEnabled={gridEnabled}
          onToggleGrid={(v) => configStore.set('gridEnabled', v)}
          onDismiss={dismissLookAndFeelAnnouncement}
        />

        {/* The launch dialog: first on the load it is due; the others yield. */}
        {launch.dialog}

        {/* One-time Plannotator TUI + Herdr Annotate announcement, shared with
            the code review editor. Renders only once the look-and-feel chooser
            and the setup flows are done, so the first-run dialogs never stack. */}
        {shouldShowTerminalToolsAnnouncement && (
          <TerminalToolsAnnouncementDialog
            isOpen
            onDismiss={dismissTerminalToolsAnnouncement}
          />
        )}

        {/* One-time Plannotator Inbox announcement, shared with the code
            review editor; after terminal tools, before "Ask this session". */}
        {showInboxAnnouncement && (
          <InboxAnnouncementDialog isOpen onDismiss={dismissInboxAnnouncement} />
        )}

        {/* One-time "Ask this session" announcement, last in the chain. */}
        {showAskSessionAnnouncement && askSessionAgent && (
          <AskSessionAnnouncementDialog
            isOpen
            agent={askSessionAgent}
            onDismiss={dismissAskSessionAnnouncement}
          />
        )}

        {/* One-time offer to turn the agent tool on (Pi, OpenCode 2), last. */}
        {showAgentToolAnnouncement && agentToolOfferHost && (
          <AgentToolAnnouncementDialog
            isOpen
            host={agentToolOfferHost}
            onTurnOn={turnOnAgentTool}
            onDismiss={dismissAgentToolAnnouncement}
          />
        )}

        {/* Image Annotator for pasted images */}
        <ImageAnnotator
          isOpen={!!pendingPasteImage}
          imageSrc={pendingPasteImage?.blobUrl ?? ''}
          initialName={pendingPasteImage?.initialName}
          onAccept={handlePasteAnnotatorAccept}
          onClose={handlePasteAnnotatorClose}
        />

        {/* Permission Mode Setup (Claude Code first-time) */}
        <PermissionModeSetup
          isOpen={showPermissionModeSetup}
          onComplete={(mode) => {
            setPermissionMode(mode);
            setShowPermissionModeSetup(false);
          }}
        />
      </div>
      </TooltipProvider>
      </NativeDiagramProvider>
    </ThemeProvider>
  );
};

export default App;
