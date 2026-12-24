/**
 * The Plannotator Inbox window (`plannotator inbox`), built to its design of
 * record (kept privately, not in this repo). A mail client for
 * what agents send: the list in the approved sections (a row is a thread),
 * the thread read as an email with Plannotator's question cards, pick then
 * Send, and Settings.
 *
 * Routing is the URL hash (`#thread=msg_…`, `#project=prj_…`, `#settings`),
 * the same `#thread=` the MCP tools hand agents. An older link to the removed
 * Decisions page (`#decisions=…`) opens the list.
 */
import { pullReviewLinks, threadPullsBus } from './threadPulls/model';
import { hiddenChangedElsewhere, useHiddenInList } from './pulls/useHiddenInList';
import { markInboxPage } from './pageMarks';
import { because, eventCauses, listAsked, recordCauses, type InboxReadCause } from './readCauses'; import { perfFirstList, perfListBack, perfRecordHeard, perfRefreshPress, perfUntilNextFrame } from './perfMarks';
import { machineOf, selfMachineId } from './inboxUrl';
import type { ActionMark } from './components/ActionChecklist';
import { isMootNoteRefusal } from './actionSaves';
import { typedBack, typedSettled } from './typedBack';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ThemeProvider, useTheme } from '@plannotator/ui/components/ThemeProvider';
import { WarmCodeHighlight } from './components/WarmCodeHighlight';
import { threadDrawReady } from './threadDrawReady';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { probedInboxQueryClient } from './data/heldProbe';
import { useMachineViews } from './data/machineViews'; import { onOwnLaterNew } from './data/later'; import { isInboxLaterId } from '@plannotator/core/inbox-later';
import { useArchivedTotal } from './data/archivedTotal';
import { pruneThreads, readThread, staleMachineThreads, staleThreads } from './data/queries/thread';
import { listCursorOf, listHasRecord, putList, readListTaking, useListModel, type ListCursor } from './data/queries/list';
import { changeDrafts, heldReplyDrafts, readDrafts, useDrafts } from './data/queries/drafts';
import { applyDraftList, takeDraftRow } from './data/apply/draft';
import { applyListRecord } from './data/apply/list';
import { createRecordPause } from './data/apply/recordPause';
import { createLookPoster } from './data/actions/seen';
import { applyStreamRecord, staleMachineRecord } from './data/apply/stream';
import { rereadFilesSentElsewhere, threadFilesCanMove } from './data/queries/files';
import { hearMachines } from './data/machineStates';
import { useRowWrites, type RowDrawing } from './data/actions/rows';
import { keepSavedQuestions } from './data/actions/picks';
import { useSettingsSaves } from './data/actions/settings';
import { useListShown } from './app/useListView';
import { escapeOnPage } from './app/reviewsEscape';
import { useListTags } from './app/useListTags';
import { useDecisionQueue } from './decisions/useDecisionQueue';
import { useDecideSitting, type DecideSitting } from './app/useDecideSitting';
import { decideAway, decideSent, tuckDecide } from './app/decideTuck';
import { useSnoozeBack } from './app/useSnoozeBack';
import { usePageReload } from './app/usePageReload';
import { cardById, takeBoardChanged } from './board/boardChanged';
import { WarmWindowParts } from './lazyParts';
import { useAskAgain } from './askAgain';
import { TooltipProvider, TOOLTIP_SKIP_DELAY_MS } from '@plannotator/ui/components/Tooltip';
import { TIP_DELAY_MS } from './components/Tip';
import { configStore } from '@plannotator/ui/config';
import { selectionToolbarShowing } from './selectionToolbar';
import { storage } from '@plannotator/ui/utils/storage';
import { setSidebarSectionOpen } from './sidebarSections';
import { inboxPullIsOpen, inboxPullStacks, type InboxDecision, type InboxHealth, type InboxListRow, type InboxReplyDraftRow, type InboxListSection, type InboxQuestion, type InboxAgentRow, type InboxAgentsModel, type InboxPull, type InboxPullStack, type InboxTourChange, type InboxComposeLaunch, type InboxReaction, type InboxRestartAgents } from '@plannotator/core/inbox-types';
import { DecisionPill } from './decisions/entry';
import {
  InboxApiError,
  inboxApi,
  onReplySent,
  adoptPageSession,
  pageServerSession,
  setPageSession, waitPageSessionOn,
  subscribeInboxEvents,
  inboxAskOn,
  type InboxEvent, type CardsModel, type DraftView, type InboxRevealId, type InboxStorageModel, type UpdateCheckFailing,
  type ListModel,
  type OutboxView,
  type SettingsModel,
  type UpdateDetails,
  type WhatsNewModel,
  type WhatsNewReleasesModel,
} from './api';
import { listReadRefused, readFirstList } from './firstListRead';
import { adoptRestartedInbox, inboxReconnected, storeReplaced, type RestartHello } from './sessionAdopt';
import { newRecordBatch, noteOwnRecord, noteRecord } from './openThreadReads';
import { patchShownRow, readRowPatch, shownRowOf } from './rowActions';
import { createOwnSaves } from './ownSaves';
import { createKeyedSignal } from './signal';
import { newDecisionWatch } from './decisions/model';
import { readKeptDecisions } from './decisions/keptRead';
import { draftsReadOwed, replyDraftsDiffer, unsentThreads } from './draftsReads';
import { machinesModel, outboxAfterRead, outboxPending, outboxRead as wholeOutbox, rowSnoozes, snoozeBlockedBy, threadAwayLine, trimDelivered } from './machines';
import { ASK_AGENT_TO_UPDATE, ASK_AGENT_TO_UPDATE_THREAD, MachineUpdateDialog } from './components/MachineUpdate';
import { discardPreparedInboxEvents, prepareInboxEvents } from './sharedEvents';
import { useRefreshInbox, useRefreshLanding } from './app/useRefreshInbox';
import { linkFailed, useLinkRetry } from './app/useLinkRetry';
import { flatRows, useListView, type ListSort } from './listView';
import { useShowLight } from './showLight';
import { useHeldRead } from './app/useHeldRead';
import { ListFilterEmpty, PriorityViewEmpty, RecentViewEmpty, clearedFrom } from './components/ListFilter';
import { useLateLook } from './lateLook';
import { addOwnThreads, drawnSection, foldedBand, listGroups, putReadRowBack, refreshHeldDraft, refreshHeldRows, replaceHeldRow, goneRows, hasRows, settleOwn, settlesOnBack, settleThread, showBroughtIn, snoozeChangedRows, shownAfter, waitingCount, type OpenThread, priorityChangedRows } from './held';
import { listAsked as shownList } from './listAsked';
import { inboxEventsServedBy } from './sharedEvents';
import type { InboxListFrame } from '@plannotator/core/inbox-list-delta';
import { deliveriesReadList } from './rowDelivery';
import { inboxAgentsWatched, setInboxAgentsRead, inboxAgentsNow } from './agentsList';
import {
  captureSettle,
  closedFocusRow,
  COVERED_LIST_SETTLES,
  listBody,
  playSettle,
  prefersReducedMotion,
  rowInSlot,
  SETTLE_AFTER_SIDEBAR_MS,
  SETTLE_BEAT_MS,
  SHOW_LIT_AFTER_SLIDE_MS,
  stopSettle,
  type SettleSnapshot,
} from './settle';
import { ReviewWelcome, reviewWelcomeClear, useReviewOnly, useReviewWelcome } from './reviewOnly';
import { plural, shortAgentName, tildePath } from './format';
import { copyMarkdown, threadCopyCount, threadMarkdown } from './copyMarkdown';
import { shellLine, type ConnectContext } from './harnesses';
import { Sidebar } from './components/Sidebar';
import { ActivityChart, ComposeDialog, DecisionMode, ReviewPane } from './appParts';
import { holdPress, takePress } from './newBuild';
import { FilePanels } from './components/filePanel';
import { AccountsProvider } from './useAccounts';
import { WaitingAgents, usePlanRecovery } from './planRecovery';
import { OverviewProvider, useOverview } from './useOverview';
import { InitiativeTagsContext, LiveInitiativesContext, type InitiativeTags } from './hashtags';
import { SidebarShell } from './shell/sidebar';
import { ListReturn } from './app/ListReturn';
import { InboxList } from './components/InboxList';
import { useTidy } from './components/Tidy';
import { useInboxLinkClicks } from './app/useInboxLinkClicks';
import { adoptInboxAddresses, inboxAddresses, inboxLinkHash } from './links';
import { SearchHost, type SearchLanding } from './components/SearchHost';
import { onOpenSearchKey } from './search/searchShortcut';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { inboxThreadShortcuts } from './shortcuts/thread.shortcuts';
import { bareKeyAllowed, inOverlay, isComposingKey, isEditableTarget, isRepeatKey, keyboardFocused, keyTarget, modalOpen, singleKeysLive } from './shortcuts/guards';
import { appKeyAllowed as appKeyAllowedOn, archiveTarget, newPageKeys, refreshAction, refreshKey, refreshKind } from './keyboard/appKeys';
import { inboxAppShortcuts } from './shortcuts/app.shortcuts';
import { ShortcutMap } from './components/ShortcutMap';
import { EmptyState } from './components/EmptyState';
import { Icon } from './icons';
import { TourBar, TourLoading, TourNavigation, loadTour, tourComposeBody, tourComposeTransport, tourView, useReducedMotion, useTourFixture, useTourReplay } from './tour/tourShell'; import { TourCoach, TourMain } from './tour/tourParts';
import { TourEntry, tourEntryModel } from './tour/TourEntry';
import { TOUR_FIT_LINES, TOUR_FIT_TITLE, TourIntro } from './tour/Fit';
import { TOUR_COMPOSE_STEP, TOUR_FIRST_QUESTION_PROMPT, TOUR_PROJECT_ID, TOUR_SETTINGS_STEP, TOUR_START, TOUR_STEPS, TOUR_THREAD, tourCanBack, tourCanForward, tourCoach, tourCoachSpeech, tourReducer, type TourAction, type TourDegraded, type TourUi } from './tour/model';
import { paneThread } from './panes/model';
import { ThreadPanes, paneRoute } from './panes/ThreadPanes';
import { BesideContext, besideOf, splitViewOn } from './panes/beside';
import { useSidebarHold } from './panes/sidebarHold';
import { createPanesOnScreen } from './panes/onScreen';
import { usePaneOpening, usePaneReads, useShownReads } from './panes/usePaneOpens';
import { useCoordinatorPane } from './panes/coordinatorPane';
import { useRoutePanes } from './panes/useRoutePanes';
import { EmptyThreadPanel } from './components/EmptyThreadPanel';
import { AgentNoteDialog } from './components/AgentNoteDialog';
import { ConnectLine } from './components/ConnectLine';
import { FeedbackDialog } from './components/FeedbackDialog';
import { SystemSetupHost } from './system/SetupHost';
import { systemShown } from './system/gate';
import { useSystemProjects } from './system/projects';
import { systemDropped, systemEscapeTo, systemKept } from './system/route';
import { feedbackCopiedToast, feedbackPrompt } from './feedbackPrompt';
import { agentsRead, connectLineNews, noteQuestionRows } from './agents';
import { useRoutinesRow } from './scheduled/ScheduledNav';
import { RoutineChangedLine } from './scheduled/ChangedLine';
import { HiddenPage, spacesShown, useGridOn } from './app/hiddenPages';
import { isFirstRun, QuietPane, SuperDialogHost, useExperimentalSwitches, useWorkDecisionsIntro } from './app/experimentalSwitches';
import { pageLinks } from './app/pageLinks';
import { createStepsBus } from './steps/useThreadSteps';
import { ArchivedBlock } from './components/Archived';
import { NotificationAsk, TabSleptLine } from './components/NotificationAsk';
import { usePlacedListLine } from './listLinePlace';
import { askingBrowser, useInboxNotifications } from './notify';
import { useInboxSound } from './sound';
import { notificationLine, SoundIntroDialog } from './components/SoundIntro';
import { ListLookIntro } from './components/ListLookIntro';
import { LIST_INTRO_SETTLED_MS, listIntroMayAsk, listIntroPageClear, listIntroWanted, type ListIntroLoad } from './listIntro';
import { VoiceIntro } from './components/VoiceIntro';
import { adoptVoiceSettings } from './voice';
import { useVoiceIntro, VOICE_INTRO_MIN_WORDS, VOICE_INTRO_MOMENT_MS } from './voiceIntro';
import { SnoozeIntro } from './components/SnoozeIntro';
import { oneTimeDialogShownThisLoad, snoozeIntroBlockedBy, useSnoozeIntro } from './snoozeIntro';
import { useLineLatch, idleClockArmed, noteRevealThread, openThreadAsks, revealArmed, broRevealIdleCounts, broRevealLeaveCounts, grillMeTipIdleCounts, grillMeTipLeaveCounts, REVEAL_TIMES, starRevealLeaveCounts, useBoardReveal, useLineReveal, useStarReveal } from './reveal';
import { useIdleClock } from './idleClock';
import { launchTipDue } from './compose/launchTip';
import { useLaunchTipClaim } from './data/actions/launchTip';
import { type RevealFeature, turnOnFromReveal as turnOnRevealFeature } from './revealTurnOn';
import { NativeDiagramProvider } from '@plannotator/ui/components/diagram/NativeDiagramProvider';
import { capabilityListener } from './capabilities';
import { openSnoozeMenu } from './snoozeIntroTry';
import { adoptSavedRows, hearRowsEvent, listLookReadMark, readListLook, writeListLookOptions } from './listLook';
import { adoptSavedSidebar, hearSidebarEvent, sidebarLayoutReadMark, useSidebarCustomizerOpen } from './sidebarLayout';
import { adoptShowArchived } from './showArchived';
import { useArchivedGroup } from './data/actions/archivedGroup';
import { sidebarTipDue, useSidebarTip } from './sidebarTip';
import { heldTipDue, straightInRead, useHeldTipHost, useNoticeWithHeldTip } from './app/heldTip';
import { SidebarTipCard } from './components/SidebarTipCard';
import { RefreshTip, refreshTipDue } from './components/RefreshTipCard';
import { SidebarCustomizer } from './components/SidebarCustomizer';
import { customizerDrawnItems } from './sidebarItems';
import { AboutBlock, FailedDialog, GeneralUpdateRow, RestartDialog, UpdateDialog, WhatsNewPage, type WhatsNewError } from './components/Updates';
import { unsentReply } from './unsent';
import { STALE_HEALTH_MS, useStalePage } from './stalePage';
import { StalePageNotice } from './components/StalePageNotice';
import { ReconnectingLine, useReconnectLineShown } from './components/ReconnectingLine';
import { InboxToast, type InboxToastModel, toastSpeech } from './components/Toast';
import { saveTour as saveTourChange, TOUR_DECIDED_COOKIE } from './tour/saveTour';
import { focusFirst, focusWhenDrawn, landFocusAfterTour, type FocusTarget } from './focusLanding';
import { projectWrites } from './projectWrites';
import { priorityWrites } from './priorityWrites';
import { snoozeWrites } from './snoozeWrites';
import { agentWrites, type AgentDeleteAsk } from './agentWrites';
import { archiveWrites } from './archiveWrites';
import { archiveLeave, keepLeft, leftOnBack } from './archiveLeave';
import { paneCount } from './panes/layoutModel';
import { settingsHolds, settingsReadAtLoad, settingsTaken, takeSettingsAtLoad, useFirstRows } from './settingsAtLoad';
import { restartInbox } from './restartInbox';
import { ackErrorToast, errorText, errorToast, INBOX_UNREACHABLE } from './toastError';
import { useBulkWrites } from './components/useCombines';
import { markUnreadWrite, takeLookBack, undoMarkUnread } from './undoMarkUnread';
import { canToggleRead, confirmSetAside, MARK_READ_LOOK_WAIT_MS, MARK_READ_UNDO_MS, MARK_UNREAD_RETRY_WAIT_MS, markReadToast, markUnreadToast, offersRowMarkRead, seenHeldInNew, setAsideCount, setAsideOf, type SetAsideAnswer, type SetAsideCount, warnsBeforeRead } from './markRead';
import { MarkReadWarning } from './components/MarkReadWarning';
import { useShellCover } from './parts/shellCover';
import { AgentDeleteDialog } from './agents/AgentDeleteDialog';
import { agentDeleteThreads } from './agents/agentDelete';
import { type RowMenuAction } from './rowMenu';
import { copyRowLink } from './app/rowCopy';
import { movePin, sameMachinePins, unpinnedWhere } from './pins';
import { saveStar } from './starPop';
import type { PinnedAction } from './components/PinnedRow';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { newBatchId, projectAllArchived, projectBatchToast, type ProjectAction } from './projectMenu';
import { latestAgentSeq, loadLook, personOpened } from './seenOnSight';
import { isPhone, isTouchPhone, trackKeyboard, usePhone } from './phone';
import { installPasteFollowsField } from './pasteTarget';
import { installPlainTextPaste } from '@plannotator/ui/utils/pasteInsert';
import { useStack } from './stack';
import { usePrPaneFocus } from './pulls/prPaneFocus';
import { threadPanelShows, useThreadPanel } from './threadPanel';
import { ListColumnEdge } from './shell/ListColumnEdge';
import { backTo, settleLanding } from './history';
import { adoptSavedTheme, useInboxThemePick } from './theme';
import { adoptSavedReviewSettings } from './reviewAnalysis';
import { adoptSavedType } from './inboxFont';
import { adoptSavedReactions, hearReactionsEvent, onSavedReactionsFailed, reactionsReadMark } from './reactions';
import type { SettingsSection } from './settingsRoute';
import { hiddenKnownAnswers } from './feedbackKnown';
import type { ComposeHeld, ComposeJoined, ComposeRequest, ComposeSent } from './compose/ComposeDialog';
import { heldLaunchToast } from './compose/heldLaunch';
import { ArtifactsWall } from './components/artifactsWallPart'; import { wallRowRoute } from './components/wallRows';
import { readArtifactPins, sayArtifactMarks, sayArtifactPin } from './artifactPins';
import { hearAgentFacesEvent, onAgentFaceRefused, readAgentFaces } from './agents/agentFaces';
import { DraftsPage, draftThrownAway } from './compose/DraftsPage';
import { useBoardWrites } from './board/boardWrites';
import { pullsPageAddress } from './pulls/localRoute';
import { preloadPages, AccountsPage, BoardPage, PullReview, PullsPage, ScheduledRoute, ReviewsOff, SettingsPage, SheetPage, StackPage } from './windowPages';
import { usePulls, useRefCardReviews, useRowsAfterStore } from './pulls/usePulls';
import type { SheetView } from './prs/SheetPage';
import { tileOpens } from './prs/sheetModel';
import { useBoardInProject, useSheetPulls } from './prs/useSheetPulls';
import { type SheetLayout } from './prs/tableModel';
import { repoLabels } from './pulls/labels';
import { pullFilterOf, type PullFilter } from './pulls/model';
import { reviewsOnYou } from './pulls/reviewsModel';
import { useAppReviewView } from './app/reviewView';
import { BoardOff } from './board/BoardOff';
import { BoardIntro } from './board/BoardIntro';
import { BroIntro } from './components/BroIntro';
import { GrillMeTip } from './components/GrillMeTip';
import { RulesIntro } from './components/RulesIntro';
import { useRoutinesReveal } from './components/useRoutinesReveal';
import { useGridNoticeReveal } from './grid/GridNotice';
import { revealFeatureSave } from './revealSaves';
import { PersonalAgentsIntro, usePersonalAgentsBanner } from './components/PersonalAgentsIntro';
import { rulesSet, wantRulesEditor } from './agentRules';
import { StarAskCard } from '@plannotator/ui/components/StarAskCard';
import { InboxStartDialogs } from './startDialogs';
import { CodeReviewOfferOpen } from './components/CodeReviewOffer';
import { useCodeReviewOffer } from './codeReviewOffer';
import { ThemeChooser } from './components/ThemeChooser';
import { openThemeSettings, useThemeChooser } from './themeChooser';
import { boardInitiativeOf, cardsInInitiative, liveInitiatives, newCardProject } from './board/model';
import { tagsAcross } from './tagsAcross';
import { tagById, tagHref, tagListSummary, tagThreadCounts, thisInboxTags, ThreadTagsContext } from './threadTags';
import { TagIcon } from './components/InitiativePeek';
import { useComposeSessions } from './compose/useComposeSessions';
import { useComposerOpener } from './compose/openComposer';
import { COMPOSE_CLONE_EVENT, hostLabel, lastLaunchAgent, launchHistory, projectCanStart, projectPlusOn, SCRATCH_PICK, type ComposeCloneRequest } from './compose/model';
import { machineLaunchesKept } from './compose/useMachineLaunches';
import { usePaletteActions } from './compose/usePaletteActions';
import { reviewBoxPulls } from './compose/reviewBox';
import { NO_RESTART_AGENTS, restartAgentsOf } from './restartAgents';
import { reactionSpeech } from './components/ReactionTray';
import { useInboxBadges } from './tabCount';
import { useThreadTabFull } from './app/useThreadTabFull';
import { pageOffersUpdates, pageOffersWhatsNew, sidebarUpdateNotice, updateForPage } from './updateNotice';
import { actedSince, inputMark, lastInput } from './lastInput';
import { placeFocusAfterTraverse } from './app/traverseFocus';
import { askArrivalFocus, listStep, threadStep } from './threadStep';
import { focusRow, inList, listGroupName, listRowOrder } from './listRows';
import { LIST_STOPS, listKeyTarget } from './listKeys';
import { emitAskChange } from './ask/askEvents';
import { useAskThread, useInboxAsk } from './ask/useInboxAsk';
import { SideButtonContext } from './ask/sideButton';
import { useReplyFloaters } from './floaters/useReplyFloaters';
import { emitFloaterEvent } from './floaters/model';
import { setSessionLabels } from './sessionLabels';
import { setSessionTitles } from './sessionTitles';
import { setReviewSkillsDiagrams } from './skills';
import { SIDEBAR_OPEN_COOKIE, HIDE_AWAY_MACHINES_COOKIE, COMPOSE_LAST_COOKIE, DRAFTS_REFRESH_MS, EMPTY_SET, RECONNECT_SAY_GAP_MS, AGENTS_SESSIONS_REFRESH_MS, SEEN_RETRIES, SEEN_RETRY_MS, LOOK_RECORD_WAIT_MS, RECORD_PAUSE_MS, RECORD_QUIET_MS, RECORD_GATHER_MS, RECORD_LIST_WAIT_MS, WHATS_NEW_RETRIES, WHATS_NEW_RETRY_MS, WHATS_NEW_RELEASES_RETRIES, WHATS_NEW_RELEASES_RETRY_MS, UNSENT_TOAST_MS } from './app/constants';
import { guideRoute, layerClosed, pictureRoute, readRoute, routeOf, type Route } from './app/route';
import { hashOf, writeRoute } from './app/writeRoute';
import { useCombinedHead } from './app/useCombinedHead';
import { useCookieSwitch } from './app/useCookieSwitch';
import { useTickRailHost } from './thread/tickRailPref';
import { useBareMessageLink } from './app/useBareMessageLink';
import { TOUR_ENDED_STATE, settleTourEntry, settleOldExperimental, settleMovedSettings, stripClickSignal, settleReviewsAlias } from './app/boot';
import { closeByPerson, closeInPlace, closeLayer, closeTo, covering, listCovered, tourPageInFront, focusAfterOpen, SETTINGS_LATE_MS, FIRST_RUN_AGENTS_REFRESH_MS, FIRST_RUN_AGENTS_MIN_GAP_MS, platformOf, replyInProgress, listIntroHeldBack } from './app/focus';
export { THREAD_READ_RETRY_MS, THREAD_READ_TIMEOUT_MS } from './app/constants';
// The document UI's settings for the window, before the first render.
import './configureUI';

function Inbox() {
  const [route, setRoute] = useState<Route>(() => {
    settleTourEntry();
    return readRoute();
  });
  // Open or closed as the person left it (⌘B or the toggle): a cookie of the Inbox's own, open when absent.
  const [sidebarOpen, changeSidebar] = useCookieSwitch(SIDEBAR_OPEN_COOKIE, (value) => value !== 'false');
  const queryClient = useQueryClient();
  /** The list as the cache holds it (data/queries/list.ts): its last read, with what records said since. */
  const latest = useListModel(queryClient);
  // Linked machines: a read that began before the latest `machines` frame keeps the frame's state (data/machineViews.ts).
  const [machineViews, machineViewsGate] = useMachineViews();
  /** Linked computers come back so far: what was read of one while it was away was its last (decisions). */
  const [machinesBack, setMachinesBack] = useState(0);
  const machines = useMemo(() => machinesModel(machineViews), [machineViews]);
  const machinesRef = useRef(machines);
  machinesRef.current = machines;
  /** Writes held for other machines, by key (the outbox's own frames keep it): "Sending…" until their machine answers. */
  const [outbox, setOutbox] = useState<ReadonlyMap<string, OutboxView>>(() => new Map());
  /** The list's ⋯ menu "Hide offline machines": this browser's choice, like the sidebar's open sections. */
  const [hideAway, setHideAway] = useCookieSwitch(HIDE_AWAY_MACHINES_COOKIE, (value) => value === 'true');
  // Once a machine is linked: the writes this Inbox holds for one, and the notices about ones that did not land. The
  // `outbox` frames keep them; the `machines` snapshot of every stream that opens reads
  // them again whole, so a frame lost in a reconnect never leaves "Will send when … is back" beside a delivered reply.
  const anyMachineLinked = machines.linked.length > 0;
  const outboxRead = useRef(0);
  /** A whole read is owed: none yet, the stream was away since, or the last one failed. The next `machines` frame makes it. */
  const outboxOwed = useRef(true);
  const outboxRef = useRef(outbox);
  const putOutbox = useCallback((next: Map<string, OutboxView>) => {
    trimDelivered(next);
    outboxRef.current = next;
    setOutbox(next);
  }, []);
  useEffect(() => typedSettled(outbox.values()), [outbox]);
  /** Read the held writes again, when owed; answers the machines whose pending writes settled meanwhile. */
  const reloadOutbox = useCallback(async (): Promise<Set<string>> => {
    const settled = new Set<string>();
    if (!outboxOwed.current) return settled;
    outboxOwed.current = false;
    const mine = ++outboxRead.current, asked = performance.now(), before = outboxRef.current;
    try {
      const { waiting, notices } = await inboxApi.outbox();
      if (mine !== outboxRead.current) return settled;
      const next = wholeOutbox(outboxAfterRead(before, outboxRef.current, [...waiting, ...notices]), asked);
      for (const entry of outboxRef.current.values()) {
        const now = next.get(entry.key);
        if (outboxPending(entry) && (!now || !outboxPending(now))) settled.add(entry.machine);
      }
      putOutbox(next);
    } catch {
      if (mine === outboxRead.current) outboxOwed.current = true;
    }
    return settled;
  }, [putOutbox]);
  useEffect(() => {
    if (anyMachineLinked) void reloadOutbox();
  }, [anyMachineLinked, reloadOutbox]);
  const dismissOutbox = useCallback((key: string) => {
    const entry = outboxRef.current.get(key);
    if (entry) putOutbox(new Map(outboxRef.current).set(key, { ...entry, dismissed: true }));
    void inboxApi.dismissOutbox(key).catch(() => {});
  }, [putOutbox]);
  // Thread decisions are watched separately from the Inbox queue.
  const [decisions, setDecisions] = useState<InboxDecision[] | null>(null);
  const [decide, setDecide] = useState<DecideSitting | null>(null);
  /** What opened decision mode: focus goes back there when the sitting ends. */
  const decideOpener = useRef<HTMLElement | null>(null);
  const [decideLeft, setDecideLeft] = useState(0);
  const decisionWatch = useRef(newDecisionWatch());
  const questionListeners = useRef(new Set<(question: InboxQuestion) => void>());
  /**
   * Thread steps' changes (approval "inbox-thread-steps"): a `steps` record names its thread; presence moving
   * (`event: deliveries`), a reconnect and a catch-up name every thread. The open thread's steps read again.
   */
  const [stepsBus] = useState(createStepsBus);
  /**
   * The questions the open thread is saving, whether one's record came meanwhile (`held`: those records), and the
   * reads they owe (`onPickSaves`): `read` everything, as for a record no one placed; `readHeld` what the held
   * records owe, at once; `readOwn` what a run with no record held owes (the list, the decisions, the drafts).
   */
  const pickSaves = useRef({
    saving: new Set<string>() as ReadonlySet<string>,
    owed: false,
    held: [] as InboxEvent[],
    /**
     * Every save of this run kept each question's state (only the words typed in an answer changed): nothing the list,
     * the decisions or the drafts show moved, so the run's end reads none of them (typedAnswers.ts).
     */
    textOnly: true,
    read: () => {},
    readOwn: (_thread: string | null) => {},
    readHeld: (_held: InboxEvent[], _quiet?: boolean) => {},
  });
  /** What this window's own question saves brought back: their records are echoes, not news (ownSaves.ts). */
  const [ownSaves] = useState(createOwnSaves);
  const subscribeQuestions = useCallback((listener: (question: InboxQuestion) => void) => {
    questionListeners.current.add(listener);
    return () => void questionListeners.current.delete(listener);
  }, []);
  // Only the watched threads' decisions are held (the read lists the whole store's): decisions/keptRead.ts.
  const refreshDecisions = useCallback((fresh?: boolean) => readKeptDecisions((workers, threads) => inboxApi.decisions(workers, threads, fresh === true), decisionWatch.current, setDecisions), []);
  /** The latest list read's sections, for the event stream's `deliveries` (which reads again only while a delivery can move). */
  const latestSectionsRef = useRef<ListModel['sections'] | null>(null);
  latestSectionsRef.current = latest?.sections ?? null;
  /** The list on screen: held until the person acts (the "N new" notice). */
  const [shown, setShownState] = useState<InboxListSection[] | null>(null);
  // Rows archived here stay out of it until the list read after the write lands (archiveLeave.ts).
  const [leaving] = useState(() => new Set<string>());
  const setShown = useCallback<Dispatch<SetStateAction<InboxListSection[] | null>>>((next) => setShownState((current) => keepLeft(typeof next === 'function' ? next(current) : next, leaving)), [leaving]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  /**
   * When the list on screen was last sorted whole (listView.ts `ListSort`): every settle and adopt moves it on, a
   * row shown in place or one row moved alone does not. The List view keeps each row's place until it moves.
   */
  const [listSort, setListSort] = useState<ListSort>({ epoch: 0, keep: null });
  const sortedWhole = useCallback((keep: string | null = null) => setListSort((last) => ({ epoch: last.epoch + 1, keep })), []);
  const priorityShown = useRef(false);
  /** The threads whose opening look is on its way (sent, the list not read again since): their rows on screen and the header read them as looked at (held.ts `lookedRow`), so both offer Mark unread at once. A set: opening A then B before A's look lands keeps A read too. */
  const [looking, setLooking] = useState<ReadonlySet<string>>(() => new Set());
  const stopLooking = useCallback((threadId: string) => {
    setLooking((current) => {
      if (!current.has(threadId)) return current;
      const next = new Set(current);
      next.delete(threadId);
      return next;
    });
  }, []);
  const [settings, setSettings] = useState<SettingsModel | null>(null);
  /** The thread panes (panes/model.ts): the address names the active pane's thread. A second opens beside (panes/beside.ts). */
  const routed = useRoutePanes(route.thread ?? null, route.page === 'inbox', splitViewOn(settings), (thread, replace) => writeRoute(paneRoute(routeRef.current, thread), { replace }));
  // A known chat owns the full workspace while opening. Only its landed transcript
  // can be retained on another route, using the same pane id as before discovery.
  const { windowPanes, openHeld, chatPage } = useCoordinatorPane(routed, route);
  const { panes } = windowPanes;
  const thread = openHeld?.thread ?? null;
  const threadRow = openHeld?.row ?? null;
  /**
   * The first merged list, read: until then the window does not know which machine owns an id, so a fresh load of
   * another machine's thread (`#thread=` after a reload, in a new tab) first reads it here and gets a 404. That 404
   * waits for this list and, when the list names another machine as the owner, reads the thread there.
   */
  const firstList = useRef<{ done: boolean; promise: Promise<void>; resolve: () => void; tried: Promise<void>; settle: () => void } | null>(null);
  if (!firstList.current) {
    let resolve = () => {};
    let settle = () => {};
    const promise = new Promise<void>((r) => (resolve = r));
    firstList.current = { done: false, promise, resolve, tried: new Promise<void>((r) => (settle = r)), settle: () => settle() };
  }
  /**
   * A row action's result, drawn the moment it is pressed while its write is on its way (rowActions.ts): Mark read's
   * and Archive's row state, a Star's pin. Its pending mutation is the drawing (data/actions/rows.ts): taken away when
   * the list read after the write lands (the server's row), or at once when the write fails, with the action's error.
   */
  const rowWrites = useRowWrites();
  const rowPatches = rowWrites.patches;
  const pinPatches = rowWrites.pins;
  /** The agents on this computer (GET /api/inbox/agents): the agent-note dialog and Settings → Agents. Null on an older Inbox. */
  const [agents, setAgentsState] = useState<InboxAgentsModel | null>(null);
  // Every read and every save of the agents takes a number; a read answered after a newer read or save
  // started (a re-read in flight while Turn on saved) never replaces the newer model.
  const agentsSeq = useRef(0);
  const setAgents = useCallback((next: InboxAgentsModel) => {
    agentsSeq.current += 1;
    setAgentsState(next);
  }, []);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  /** The first read of the agents is done (a run that opened the window has finished connecting): the agent-note dialog may decide. */
  const [agentsSettled, setAgentsSettled] = useState(false);
  /**
   * The one-time agent-note dialog: open on this load (with the agents it
   * asks about, fixed when it opens), or shown on it. Decided once per load,
   * after the sound dialog and never on a load that showed it. Since the note
   * is written by itself for the agents proven to load it (approval
   * "inbox-agent-note-auto"), it asks only about the others (Qwen Code,
   * Cursor's copy by hand).
   */
  const [agentNote, setAgentNote] = useState<'none' | 'shown' | { rows: InboxAgentRow[] }>('none');
  /**
   * The connect line above the list (ConnectLine: the last run's news and the
   * notes written by themselves), fixed when it first shows on this load; the
   * Inbox is told at once that it was said, so the next load is clear.
   */
  const [connectLine, setConnectLine] = useState<ReturnType<typeof connectLineNews> | 'gone'>(null);
  const agentNoteDecided = useRef(false);
  /** The note dialog was decided on this load (shown or not): state, so the notification lines re-render when it is. */
  const [agentNoteSettled, setAgentNoteSettled] = useState(false);
  /** The sound dialog's claim has answered on this load (or it was never due). */
  const [soundClaimed, setSoundClaimed] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  /** The last settings read failed (kept apart from settingsError, which a failed save also sets). */
  const [settingsReadFailed, setSettingsReadFailed] = useState(false);
  /** The first settings read is late: the first-run screen draws without it rather than wait blank. */
  const [settingsLate, setSettingsLate] = useState(false);
  const [update, setUpdate] = useState<InboxHealth['update']>(null);
  const [restarting, setRestarting] = useState(false);
  // What this page may offer: nothing until the settings are read.
  const pageUpdate = updateForPage(update, settings);
  // What's new only reads release notes.
  const pageWhatsNew = pageOffersWhatsNew(settings);
  // Checking for updates has failed for hours (packages/server/inbox-updates.ts): the sidebar's quiet row,
  // About's dot and the General row's line.
  const [checkFailing, setCheckFailing] = useState<UpdateCheckFailing | null>(null);
  const pageCheckFailing = pageOffersUpdates(settings) ? checkFailing : null;
  // The sidebar toggle's dot while the sidebar is closed: an update the Update button offers, or checking failing.
  const updateState = pageUpdate?.state ?? null;
  const sidebarToggleNotice = useMemo(
    () => sidebarUpdateNotice(updateState, restarting, !!pageCheckFailing),
    [updateState, restarting, pageCheckFailing],
  );
  /** This run started on a newer version: the sidebar's "What's new in X" link. */
  const [updated, setUpdated] = useState<string | null>(null);
  // Claude Code sessions a /reload-plugins would bring up to date: the sidebar's "Reload Claude Code N" (owner approval "restart-warning").
  const [restartAgents, setRestartAgents] = useState<InboxRestartAgents>(NO_RESTART_AGENTS);
  /** The update control's dialogs and what they read (GET /api/inbox/update). */
  const [updateDialog, setUpdateDialog] = useState<null | 'update' | 'restart' | 'failed'>(null);
  /** The warning before a Mark read that sets questions aside, while it is up (`warnSetAside`). */
  const [readWarning, setReadWarning] = useState<{ count: SetAsideCount; bulk: boolean; answer: (answer: SetAsideAnswer) => void } | null>(null);
  /** The update dialog for a linked machine (approval "inbox-machine-update"), and whether Snooze opened it. */
  const [machineUpdateOpen, setMachineUpdateOpen] = useState<{ id: string; snooze: boolean } | null>(null);
  const [updateDetails, setUpdateDetails] = useState<UpdateDetails | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  /** The person pressed Update now in this tab: once the new binary is in, the Inbox restarts itself. */
  const restartWhenReady = useRef(false);
  const [whatsNew, setWhatsNew] = useState<WhatsNewModel | null>(null);
  const [whatsNewError, setWhatsNewError] = useState<WhatsNewError | null>(null);
  /** What's new's releases panel: loaded once per visit to the page, kept across switches between releases (no flash). */
  const [whatsNewReleases, setWhatsNewReleases] = useState<WhatsNewReleasesModel | null>(null);
  /** The person's Try again on What's new (each press asks GitHub once more, for the release it was pressed on). */
  const [whatsNewRetry, setWhatsNewRetry] = useState(0);
  const whatsNewRetryFor = useRef<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The one-time sound dialog: open on this load, or shown on it (then the notification ask line waits for another load). */
  const [soundDialog, setSoundDialog] = useState<'none' | 'open' | 'shown'>('none');
  /**
   * The one-time list options dialog (approval "inbox-list-options-intro") on this load: not shown, claimed (the
   * Inbox gave it to this page; it opens once the page is free), open, or closed. `listIntroDecided`: this load
   * asked the Inbox and has its answer. `listIntroLatch`: the list as this load began with it, read once when
   * the first list and settings are in (a list that grows later never brings it up mid-session); whether the Inbox has
   * it due for this load follows the line (`lineLatch`).
   * `tourThisLoad`: the tour was on screen in this load, so the dialog never shows on it. `listIntroSettled`: the
   * Inbox page (the list, a thread open or not) has been clear for `LIST_INTRO_SETTLED_MS` since it last came back.
   */
  const [listIntro, setListIntro] = useState<'none' | 'claimed' | 'open' | 'shown'>('none');
  const [listIntroDecided, setListIntroDecided] = useState(false);
  const listIntroAsked = useRef(false);
  const listIntroLatch = useRef<{ firstRun: boolean; rows: number } | null>(null);
  const [listIntroSettled, setListIntroSettled] = useState(false);
  /**
   * A one-time dialog of the line is claimed or open now (a reveal's, voice's, the star ask's, Code review's offer):
   * with the dialogs App keeps itself, the load arms nothing else meanwhile (`lineLatch`). Set from the hooks' stages.
   */
  const [lineStagesBusy, setLineStagesBusy] = useState(false);
  /** The Sidebar tip is claimed or up now (its hook comes after the others'). */
  const [lineTipBusy, setLineTipBusy] = useState(false);
  /** When a date can next change the line, on this page's clock (settings `reveal.again_in` at its read), or null. */
  const [lineAgainAt, setLineAgainAt] = useState<number | null>(null);
  /** The list's rows, for "a question waits in the open thread" (`openThreadAsks`) in checks that run on a timer. */
  const oneTimeRows = useRef<readonly InboxListRow[]>([]);
  /** An update dialog or a restart was on screen in this load: no Snooze announcement on it. */
  const updatingThisLoad = useRef(false);
  /** This page snoozed something in this load: the announcement would tell the person what they just did. */
  const snoozedThisLoad = useRef(false);
  const tourThisLoad = useRef(false);
  /** Sidebar → Help → Feedback or Common questions (components/FeedbackDialog.tsx): open, on that tab, only on the person's click. */
  const [feedbackOpen, setFeedbackOpen] = useState<false | 'message' | 'questions'>(false);
  const soundDialogAsked = useRef(false);
  /** Voice's moment (approval "inbox-one-time-dialogs"): when this page last sent a reply of 40 words or more, for a minute. */
  const [voiceMomentAt, setVoiceMomentAt] = useState<number | null>(null);
  const voiceMoment = voiceMomentAt !== null;
  useEffect(() => onReplySent((reply) => reply.words >= VOICE_INTRO_MIN_WORDS && setVoiceMomentAt(reply.at)), []);
  useEffect(() => {
    if (voiceMomentAt === null) return;
    const timer = setTimeout(() => setVoiceMomentAt(null), Math.max(0, voiceMomentAt + VOICE_INTRO_MOMENT_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [voiceMomentAt]);
  // What a dialog's moment reads about a thread the person had open (reveal.ts): kept as each thread loads.
  useEffect(() => {
    if (thread) noteRevealThread(thread);
  }, [thread]);
  const routeRef = useRef(route);
  routeRef.current = route;
  const { heldRead, settleHeldRead } = useHeldRead(route.thread, routeRef, shownRef);
  /**
   * Real messages that reached the person's Inbox while the tour ran (choice
   * 7): a chip in the tour bar, never an interruption. The tour is in front,
   * so they raise no notification and no sound; both resume when it ends.
   */
  const [tourArrivals, setTourArrivals] = useState<{ count: number; thread: string | null }>({ count: 0, thread: null });
  const sound = useInboxSound({
    settings: settings?.sound,
    onSettings: (next) => setSettings((current) => (current ? { ...current, sound: next } : current)),
  });
  /**
   * Search (the approved "inbox-search" design): the palette's code loads on
   * the first open and stays mounted after. It opens from the sidebar's
   * Search entry (and a phone's list header); no key opens it.
   */
  const [searchMounted, setSearchMounted] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchOpener = useRef<HTMLElement | null>(null);
  /** The landing a search result asked for: the query's words to highlight in that message, a question's card to focus. */
  const searchLanding = useRef<SearchLanding | null>(null);
  /** Decision mode's "Open the thread" (thread only): the question to land on, its prompt focused. */
  const decideLanding = useRef<{ messageId: string; questionKey: string } | null>(null);
  /**
   * Compose (a new message to a connected agent): open with what it starts
   * from (a draft, a session), and the drafts not sent (the sidebar's Drafts
   * row, the Drafts page).
   */
  const [compose, setCompose] = useState<ComposeRequest | null>(null);
  const composeOpener = useRef<HTMLElement | null>(null);
  /** New message opened from an older machine's Update ("Start an agent on <machine>"): its Send tells that machine's row it was asked. */
  const machineAskCompose = useRef<{ request: ComposeRequest; machine: string } | null>(null);
  /** Where focus goes once compose closes or a draft row goes: the opener, else `focusFallback(next)`. */
  const pendingFocus = useRef<{ opener: HTMLElement | null; next: string | null } | null>(null);
  /** New message's drafts, and open threads holding unsent work (approval "inbox-reply-drafts"): data/queries/drafts.ts. */
  const { drafts, replies: replyDrafts } = useDrafts();
  const setDrafts = useCallback((change: (drafts: DraftView[]) => DraftView[]) => changeDrafts(queryClient, change), [queryClient]);
  /**
   * The open thread's reply draft and its files read again (signal.ts): a draft saved or discarded (`event: drafts`),
   * records that need only the files, a re-read of the thread. Signals draw nothing: a read that brings nothing new
   * leaves the window as it is.
   */
  const [draftSignals] = useState(createKeyedSignal);
  const [filesSignals] = useState(createKeyedSignal);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [lastSent, setLastSent] = useState<string | null>(() => storage.getItem(COMPOSE_LAST_COOKIE));
  /** The one toast (Mark read, Archive) with its Undo, and what the live region last said. */
  const [toast, setToast] = useState<InboxToastModel | null>(null);
  // The toast showing now, for a pane taking down only its own (`onToastGone`).
  const toastNow = useRef(toast);
  toastNow.current = toast;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the toast's timer ends, and what was left of it while a swipe holds it. */
  const toastDeadline = useRef(0);
  const toastLeft = useRef<number | null>(null);
  const [said, setSaid] = useState('');
  /**
   * The live stream is dead (liveStream.ts: silent past its window, and a reconnect brought nothing): the list's
   * quiet "Reconnecting…" line, until the stream is heard again.
   */
  const [streamDead, setStreamDead] = useState(false);
  /** When the live region last said "Reconnecting…": said once, and not again for a while (a flaky network). */
  const reconnectSaidAt = useRef<number | null>(null);
  /**
   * This page is older than the Inbox it talks to (stalePage.ts): "Inbox updated to X · Reload". Checked with the
   * first list, on every (re)connect, and when the tab comes back (useStalePage).
   */
  /** The person's own Restart is on its way (it reloads the page by itself): the notice neither shows nor reads. */
  const stalePaused = useRef(false);
  stalePaused.current = restarting;
  const stalePage = useStalePage(undefined, () => stalePaused.current);
  const stalePageRef = useRef(stalePage);
  stalePageRef.current = stalePage;
  /** The thread whose reply box opens once it is on screen (the warning toast's Reply). */
  const [replyFor, setReplyFor] = useState<string | null>(null);
  /** Each pane's thread on screen and whether anything covers it (panes/onScreen.ts). */
  const [panesOnScreen] = useState(createPanesOnScreen);
  const [openThreadCovered, setOpenThreadCovered] = useState(false);
  const { refresh: readAccounts } = useOverview();
  const notifications = useInboxNotifications({
    onFailedTurn: readAccounts,
    settings: settings?.notifications ?? null,
    // Agent news rings the doorbell by its rules and the person's choice (sound.ts); notices it rang for are silent.
    onAgentNews: sound.arrived,
    otherTabInFront: () => sound.otherTabInFront(),
    // A question in the thread the person has open and visible raises nothing (the tab in front is notify.ts's check).
    threadOnScreen: (threadId) => panesOnScreen.shows(threadId) && routeRef.current.thread === threadId,
    onSettings: (next) => setSettings((current) => (current ? { ...current, notifications: next } : current)),
    // A notification click adopts the current list even if a thread is already open (settle.ts).
    openThread: (threadId) => {
      writeRoute({ page: 'inbox', project: null, thread: threadId });
      because('notification'); void refreshList(true);
    },
    openList: () => {
      writeRoute({ page: 'inbox', project: null, thread: null });
      because('notification'); void refreshList(true);
    },
  });
  const { observe: observeEvent, flush: flushNotifications, setReach: setNotifyReach, windowReport, reportWindow } = notifications;

  const settingsRef = useRef(settings);
  // The addresses this Inbox advertises are kept where links are read without Settings in hand (links.ts).
  settingsRef.current = adoptInboxAddresses(settings);
  /**
   * How a link to this Inbox opens in this window (links.ts), or null when it does not: the same history as a row or
   * a search result, so Back and a phone's stack treat it as one. The thread already open replaces its entry (once
   * `msg=` drops, a new one would equal the last and the first Back would do nothing).
   */
  const inboxLink = useCallback((href: string): (() => void) | null => {
    const hash = inboxLinkHash(href, { origin: window.location.origin, addresses: inboxAddresses() });
    if (hash === null) return null;
    return () => {
      searchLanding.current = null;
      const from = routeRef.current;
      const next = routeOf(hash);
      const beside = !!(from.file || from.guide || next.file || next.guide);
      if (from.page === 'inbox' && from.thread && from.thread === next.thread && !beside) writeRoute({ ...from, msg: next.msg }, { replace: true });
      // As a row click does (openRow): the list stays the one on screen, unless the link names its own.
      else if (from.page === 'inbox' && next.page === 'inbox' && next.thread) writeRoute({ ...next, project: next.project ?? from.project, machine: next.machine ?? from.machine, agent: next.agent ?? from.agent, tag: next.tag ?? from.tag });
      else writeRoute(next);
      focusAfterOpen();
    };
  }, []);
  useInboxLinkClicks(inboxLink);
  useBareMessageLink(route, () => showToast({ icon: 'warn', lead: 'Couldn’t find that message.' }));

  const listRow = useRef<string | null>(null);
  useEffect(() => {
    const onHash = () => {
      if (routeRef.current.page === 'inbox') listRow.current = listFocus.current;
      // A Back this window started: its rewrite of the entry it landed on comes first (history.ts settleLanding).
      settleLanding();
      stripClickSignal();
      settleReviewsAlias();
      settleTourEntry();
      settleMovedSettings();
      const oldExperimental = settleOldExperimental();
      setRoute(oldExperimental ? { ...readRoute(), experimental: true } : readRoute());
    };
    const onTraverse = () => {
      const from = routeRef.current;
      onHash();
      placeFocusAfterTraverse(from, listRow.current);
    };
    stripClickSignal();
    settleReviewsAlias();
    settleOldExperimental();
    settleMovedSettings();
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onTraverse);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onTraverse);
    };
  }, []);

  const rootRef = useRef<HTMLDivElement>(null);
  // `.pn-inbox` in the page: html and body carry `data-pn-inbox` (pageMarks.ts). The root is drawn on every render.
  useLayoutEffect(() => markInboxPage(rootRef.current), []);
  const latestRef = useRef(latest);
  /** Why the last list read failed (null: it landed): the first read is tried again unless the Inbox refused it (firstListRead.ts). */
  const listReadFailure = useRef<unknown>(null);
  latestRef.current = latest;
  /**
   * The threads opened in this tab (a row, a link, a notification, Settings'
   * Unarchive). One not on screen whose messages are all seen came in by the
   * person's own hand, not an agent's (held.ts).
   */
  const openedHere = useRef(new Set<string>());
  if (route.thread) openedHere.current.add(route.thread);
  /** The rows as they were just before the list on screen changes, when that change slides (settle.ts). */
  const slideFrom = useRef<SettleSnapshot | null>(null);
  /** Measure the rows now, so the next change of the list on screen slides from here. Nothing under reduced motion. */
  const armSlide = useCallback(() => {
    const body = prefersReducedMotion() ? null : listBody(rootRef.current);
    slideFrom.current = body ? captureSettle(body) : null;
  }, []);
  const lateLook = useLateLook(useCallback(() => shownRef.current, []), setShown, armSlide, useCallback(() => !!routeRef.current.thread, []));
  /**
   * Show's brief light (design record "inbox-polish", item 6): the list on
   * screen when Show was pressed, until the list it brings in is drawn; then
   * the rows it brought in (held.ts showBroughtIn) light up where they landed,
   * once they have slid into place, and the light is taken off after it fades.
   * Only Show lights rows: not a thread's close, not the first load.
   */
  const showFrom = useRef<InboxListSection[] | null>(null);
  const { lit, unseen: unseenNew, light, go: goToNew } = useShowLight();
  /** The thread a compose send just started, to light once its row is drawn (see the layout effect on the list order). One-shot: taken on the next commit, found or not. */
  const [sentLight, setSentLight] = useState<{ thread: string } | null>(null);
  /** Clicking Inbox with a thread open: the close takes the list held whole instead of settling (refreshPress). */
  const refreshPending = useRef(false);
  /** The settle waiting out its beat after a thread closed (settle.ts). */
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The thread just closed, until the list settles: like the open thread, it
   * is never held (held.ts): never in "N new", its row kept as it now is, and
   * it settles where its state puts it (design record "inbox-new-in-open-thread").
   */
  const closing = useRef<OpenThread | null>(null);
  /**
   * Rows this window's own snooze moved while the list held (`moveSnoozedRow`),
   * each with the list as drawn before it: an Unsnooze puts the row back there.
   * Emptied whenever the list settles or adopts, since the slots are gone then.
   */
  const snoozeMoved = useRef(new Map<string, InboxListSection[]>());
  /**
   * The thread the held list treats as open: the route's, else the one
   * closing (with its row as it stood at the close, so an agent message after
   * the close waits behind "N new" like any other); the close's own render
   * reads the route it leaves.
   */
  const heldOpen = (): OpenThread | null => {
    const open = routeRef.current.thread ?? (closing.current ? null : lastRoute.current.thread);
    return open ? { threadId: open } : closing.current;
  };
  const cancelSettle = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
  }, []);
  /**
   * The list on screen catches up: with the person's own reads and actions
   * (`own`: closing a thread; agent activity still waits behind "N new"), or
   * with everything (`all`: Show, another folder or page). `opening`: the
   * thread a covered list settles behind (a phone, a stacked window), which
   * settles as it now is, like the thread just closed.
   */
  const settleList = useCallback(
    (what: 'own' | 'all', slide: boolean, opening?: OpenThread) => {
      cancelSettle();
      // The thread just closed settles as it now is, an arrival there included (held.ts settleOwn).
      const closed = opening ?? closing.current;
      closing.current = null;
      const next = latestRef.current;
      if (!next) return;
      if (slide) armSlide();
      snoozeMoved.current.clear();
      const groups = listGroups(next);
      setShown((current) => (what === 'all' || current === null || !hasRows(current) ? groups : settleOwn(current, groups, openedHere.current, closed)));
      lateLook.settled(what === 'own' && !opening ? closed : null, groups);
      settleHeldRead();
      sortedWhole();
    },
    [armSlide, cancelSettle, sortedWhole, settleHeldRead, lateLook],
  );
  useEffect(() => cancelSettle, [cancelSettle]);

  /** The newest list cursor taken, by Inbox run: a list read that brings nothing new keeps the list held, with its older cursor. */
  const listCursor = useRef<ListCursor | null>(null);
  /** The Inbox's release at the page's first list read: a restarted Inbox on another one is never adopted (sessionAdopt.ts). */
  const loadedVersion = useRef<string | null>(null);
  /** The list header's Tidy hears a list read that brought nothing new (useTidy's `listRead`). */
  const listTidyRead = useRef<(() => void) | null>(null);
  /** A thread on screen was not here, and the list names the machine that holds it: its pane opens it there. */
  const retryMissingThread = () => shownReads.shown().forEach(paneReads.retryMissing);
  const takeRecordList = useCallback(
    (event: InboxEvent | InboxReplyDraftRow) => {
      const held = latestRef.current;
      const next = held ? ('kind' in event ? applyListRecord(held, event) : applyDraftList(held, event)) : null;
      if (!next || held === next) return;
      latestRef.current = next;
      putList(queryClient, next);
      if (!('kind' in event)) return setShown((current) => refreshHeldDraft(current, next, event, heldOpen()));
      const groups = listGroups(next);
      const gone = goneRows(shownRef.current, groups, routeRef.current.thread);
      if (gone.size > 0) armSlide();
      setShown((current) => shownAfter(current, groups, { adopt: false, keep: null, open: heldOpen(), gone }));
      lateLook.read(groups);
    },
    [armSlide, queryClient, lateLook],
  );
  /** The list on screen takes `groups` whole, as Show does; the row of `keep` (the open thread) stays where it is. */
  const adoptGroups = useCallback((groups: InboxListSection[], keep: string | null, how: { slide?: boolean; light?: boolean }) => {
    if (how.slide) armSlide();
    if (how.light) showFrom.current = shownRef.current;
    snoozeMoved.current.clear();
    setShown((current) => shownAfter(current, groups, { adopt: true, keep, open: null, gone: new Set() }));
    lateLook.read(groups);
    sortedWhole(keep);
    settleHeldRead();
  }, [armSlide, sortedWhole, settleHeldRead, lateLook]);
  const landing = useRefreshLanding(shownRef, routeRef, () => listBody(rootRef.current));
  const refreshList = useCallback(async (adopt: boolean, slide = false, refresh?: { light?: boolean; keepOpen?: boolean; pressed?: boolean; /** The list a frame brought (`takeList`): taken as a read's answer is, with no read. */ given?: ListModel }) => {
    if (!refresh?.given) listAsked(); try {
      const machinesMark = machineViewsGate.mark();
      const { next, held, taken } = await readListTaking(queryClient, () => latestRef.current, () => listCursor.current, { firstDone: firstList.current!.done, adopt, settings: routeRef.current.page === 'settings', pressed: refresh?.pressed, given: refresh?.given });
      const failedBefore = listReadFailure.current !== null;
      listReadFailure.current = null;
      // A read that lands after a newer one (a slow answer on a bad network, a catch-up's): the newer list stays.
      if (taken === 'older') return held;
      listCursor.current = listCursorOf(next);
      // Each machine's agents (agentsList.ts): their own store, so a read that moved only them never draws the list.
      setInboxAgentsRead(next);
      // Nothing new (listSame.ts): the list held stays, and nothing is drawn again. A row's own state shows in place
      // as before (an own write's row put back by the read, the open thread's row).
      if (taken === 'same' && held) {
        // Only what moved is set. A set that changes nothing still draws the whole window once whenever the window's
        // last draw came from its own state (React draws it again to find out), so a read with nothing new drew it
        // now and then.
        const drawn = shownRef.current;
        if (adopt && landing.brings(listGroups(held))) adoptGroups(listGroups(held), routeRef.current.thread, { slide, light: refresh?.light });
        else if (drawn !== null && hasRows(drawn) && refreshHeldRows(drawn, listGroups(held), heldOpen()) !== drawn) {
          setShown((current) => (current === null || !hasRows(current) ? current : refreshHeldRows(current, listGroups(held), heldOpen())));
        }
        if (failedBefore) setLoadError(null);
        retryMissingThread();
        listTidyRead.current?.();
        return held;
      }
      ({ adopt, slide, refresh } = straightInRead({ adopt, slide, refresh }, settingsRef.current)); // Settings' "straight into the list": news comes in as Show brings it.
      // The release the Inbox ran at the page's first list read, the one its session is from (sessionAdopt.ts).
      if (!firstList.current!.done) loadedVersion.current = typeof next.version === 'string' ? next.version : null;
      setPageSession(next.serverSession);
      // Before the render: what waits on this read (Mark read after a look, markRead) reads the rows it brought.
      latestRef.current = next;
      putList(queryClient, next);
      // The sessions' labels (issue #2450): every row's agents and the open thread's authors read them.
      setSessionLabels(next.session_labels);
      setSessionTitles(next.session_titles);
      if (!firstList.current!.done) {
        firstList.current!.done = true;
        firstList.current!.resolve();
        perfFirstList(next.sections);
      }
      // Linked machines: the merged list names every machine and its state (an older Inbox names none).
      if (next.machines) machineViewsGate.read(machinesMark, next.machines);
      retryMissingThread();
      setUpdate(next.update);
      setUpdated(next.updated ?? null);
      setRestartAgents(restartAgentsOf(next.restart_agents, next.restart_claude_code));
      setCheckFailing(next.update_check_failing ?? null);
      // Held: the order waits for an action, but each row's own state (a delivery, an agent's read) follows at once.
      const groups = listGroups(next);
      if (refresh?.pressed) adopt &&= landing.brings(groups);
      // A held thread the list no longer has (deleted, archived elsewhere) is never drawn from its copy.
      const listedIds = new Set(groups.flatMap((group) => group.threads.map((row) => row.thread_id)));
      pruneThreads(queryClient, (id) => listedIds.has(id));
      // A refresh beside an open thread keeps that thread's row where it is on screen (held.ts adoptKeepingOpen).
      if (adopt) adoptGroups(groups, refresh?.keepOpen ? routeRef.current.thread : null, { slide, light: refresh?.light });
      else {
        // Archived or deleted elsewhere: the row leaves at once, with the settle's slide (held.ts `goneRows`).
        const gone = goneRows(shownRef.current, groups, routeRef.current.thread);
        if (gone.size > 0) armSlide();
        setShown((current) => shownAfter(current, groups, { adopt, keep: null, open: heldOpen(), gone }));
        lateLook.read(groups);
      }
      setLoadError(null);
      return next;
    } catch (cause) {
      listReadFailure.current = cause;
      setLoadError(errorText(cause, INBOX_UNREACHABLE));
      linkFailed(cause);
      return null;
    }
  }, [armSlide, adoptGroups, queryClient, lateLook]);
  // A link that fails fast (a phone back from the background): the list is read again on a short backoff (linkRetry.ts).
  useLinkRetry(() => (because('link-retry'), refreshList(false)).then((next) => next !== null || listReadFailure.current));
  const settleChanged = useCallback(
    (next: ListModel | null, changed: (drawn: InboxListSection[], groups: InboxListSection[]) => string[]) => {
      const drawn = shownRef.current;
      if (routeRef.current.thread || !next || !drawn) return;
      const groups = listGroups(next);
      const moving = changed(drawn, groups);
      if (moving.length === 0) return;
      armSlide();
      setShown((current) => (current ? moving.reduce((list, threadId) => settleThread(list, groups, threadId), current) : current));
    },
    [armSlide],
  );
  /** A snooze or a Priority change made while the page was not listening: its event is never sent again. */
  const settleMissed = useCallback((next: ListModel) => settleChanged(next, (shown, latest) => [...new Set([...snoozeChangedRows(shown, latest), ...priorityChangedRows(shown, latest)])]), [settleChanged]);
  const refreshSnoozes = useCallback(async () => {
    because('snoozes'); const next = await refreshList(false);
    if (next) flushNotifications(next);
    void refreshDecisions();
    settleChanged(next, snoozeChangedRows);
  }, [refreshList, flushNotifications, refreshDecisions, settleChanged]);
  const refreshPriority = useCallback(async () => settleChanged(await (because('priority'), refreshList(false)), priorityChangedRows), [refreshList, settleChanged]); useEffect(() => onOwnLaterNew((id) => void refreshList(false).then((next) => { if (!next) return; armSlide(); const groups = listGroups(next); setShown((current) => (current === null ? groups : addOwnThreads(current, groups, [id]))); })), [refreshList, armSlide]); // A New message scheduled here (Send later) is the person's own act: its row comes in at once, never behind "N new" (held.ts addOwnThreads).

  /** Each pane's thread reads and open (panes/paneReads.ts). Seen on sight: a look's `through` rises once the server took it. */
  const paneReads = usePaneReads({ client: queryClient, route: routeRef, read: readThread, drawReady: threadDrawReady, latest: () => latestRef.current, firstList: () => firstList.current!, filesSignals }, panes);
  /**
   * Per thread, the looks this tab has sent (the open look, seen on sight) and
   * the list read after each, until they land. Mark read waits for them, so it
   * decides on the state the look gives the thread whenever it is pressed
   * (markRead.ts `seenHeldInNew`).
   */
  const looksInFlight = useRef(new Map<string, Set<Promise<unknown>>>());
  const trackLook = useCallback((threadId: string, look: Promise<unknown>) => {
    const looks = looksInFlight.current;
    const mine = looks.get(threadId) ?? new Set<Promise<unknown>>();
    looks.set(threadId, mine);
    mine.add(look);
    const done = () => {
      mine.delete(look);
      if (mine.size === 0 && looks.get(threadId) === mine) looks.delete(threadId);
    };
    look.then(done, done);
  }, []);
  /**
   * The list read of the records that come after a look (its own record among them), started at once (null: it
   * failed), or undefined when none came within `ms` (data/apply/recordPause.ts). Set by the stream's effect below.
   */
  /** The list that has the person's send in a thread up to `seq`: the stream's, else read. Set by the stream's effect below. */
  const listOfSend = useRef<(threadId: string, seq: number) => Promise<ListModel | null>>(() => Promise.resolve(null));
  const recordRead = useRef<(ms: number) => Promise<ListModel | null | undefined>>(() => Promise.resolve(undefined));
  const lookPoster = useMemo(
    () =>
      createLookPoster({
        retries: SEEN_RETRIES,
        retryMs: SEEN_RETRY_MS,
        track: trackLook,
        landed: (threadId, through) => {
          paneReads.raiseThrough(threadId, through);
          // The look's record brings a list read to every window: this one's is the look's too (one read, not two).
          // No record (the look changed nothing, or the stream is down): the list is read here.
          recordCauses.add('look'); return recordRead.current(LOOK_RECORD_WAIT_MS).then((read) => (read === undefined ? (recordCauses.drop('look'), because('look'), refreshList(false)) : read));
        },
      }),
    [refreshList, trackLook, paneReads],
  );
  useEffect(() => () => lookPoster.stop(), [lookPoster]);
  const seenOnSight = useCallback(
    (threadId: string, through: number) => {
      const current = paneReads.lookOf(threadId);
      if (!current || (current.through !== null && current.through >= through) || loadLook.held(threadId, through)) return;
      lookPoster.post(threadId, through);
    },
    [lookPoster, paneReads],
  );
  const refreshThread = paneReads.refreshThread;
  const shownReads = useShownReads(paneReads, { latest: () => latestRef.current, filesSignals, split: windowPanes.allowed || !!windowPanes.coordinator, open: () => routeRef.current.thread ?? null }, queryClient);

  /** A settings read arrived: the moment the Inbox named for the line, kept on this page's clock (`useLineLatch`). */
  const noteLineAgain = useCallback((reveal: SettingsModel['reveal']) => {
    setLineAgainAt(typeof reveal?.again_in === 'number' ? Date.now() + reveal.again_in : null);
  }, []);
  /**
   * The line of one-time dialogs, read again (reveal.ts `useLineLatch`: once, at the moment the Inbox named, and after
   * a dialog of this load is claimed): only what the line says moves (which dialog is next, the list options and voice
   * dialogs' `due`), so nothing else on the page changes. Quiet: a read that fails waits for the next settings read.
   */
  const rereadLine = useCallback(() => {
    void inboxApi
      .settings()
      .then((next) => {
        noteLineAgain(next.reveal);
        setSettings((current) =>
          current
            ? {
                ...current,
                reveal: next.reveal,
                list_intro: next.list_intro,
                snooze_intro: next.snooze_intro,
                voice: current.voice && next.voice ? { ...current.voice, intro_due: next.voice.intro_due } : current.voice,
              }
            : current,
        );
      })
      .catch(() => {});
  }, [noteLineAgain]);

  /** The words a failed settings read put on Settings: the next read that succeeds takes them away, never a failed save's. */
  const settingsReadError = useRef<string | null>(null);
  const refreshSettings = useCallback(async () => {
    void readAgentFaces();
    try {
      const mark = listLookReadMark();
      const reactionsMark = reactionsReadMark();
      const sidebarMark = sidebarLayoutReadMark();
      const next = await (takeSettingsAtLoad() ?? inboxApi.settings());
      adoptSavedTheme(next.theme);
      adoptSavedType(next);
      adoptSavedReactions(next.reactions, next.reactions_rev, reactionsMark);
      adoptSavedRows(next.rows, next.rows_rev, mark);
      adoptSavedSidebar(next.sidebar, next.sidebar_rev, sidebarMark);
      adoptShowArchived(next.show_archived);
      adoptSavedReviewSettings(next);
      // The name on the person's comments on the PR page and the review, as plan and code review read it; nothing posted
      // carries it. Only with Code review on: off, every comment reads as on main.
      if (next.display_name && next.code_review?.on) configStore.init({ displayName: next.display_name });
      if (!settingsHolds(next, 'voice')) adoptVoiceSettings(next.voice);
      noteLineAgain(next.reveal);
      setSettings((current) => settingsTaken(current, next));
      setSettingsReadFailed(false);
      const failedWith = settingsReadError.current;
      settingsReadError.current = null;
      if (failedWith !== null) setSettingsError((shown) => (shown === failedWith ? null : shown));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      settingsReadError.current = message;
      setSettingsError(message);
      setSettingsReadFailed(true);
    }
  }, []);

  // Settings → Storage's sizes (GET /api/inbox/settings/storage): the server walks every file for them, so only that
  // panel asks, each time it is shown. Kept for the visit. One read at a time, given up after STORAGE_READ_MS so a
  // held connection never locks Storage; a Delete's answer carries fresh sizes and wins over a read that started
  // before it. A read starting clears the last error, so Try again shows the wait again. A failed refresh of sizes
  // already kept leaves them on screen without a word: they are this visit's numbers, read again on the next open.
  const [store, setStore] = useState<InboxStorageModel | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const storeReading = useRef(false);
  const storeTurn = useRef(0);
  const adoptStore = useCallback((next: InboxStorageModel) => {
    storeTurn.current += 1;
    setStore(next);
    setStoreError(null);
  }, []);
  const readStore = useCallback(() => {
    if (storeReading.current) return;
    storeReading.current = true;
    setStoreError(null);
    const turn = storeTurn.current;
    inboxApi
      .storage()
      .then(
        (next) => {
          if (turn === storeTurn.current) adoptStore(next);
        },
        (cause) => setStoreError(cause instanceof Error ? cause.message : String(cause)),
      )
      .finally(() => {
        storeReading.current = false;
      });
  }, [adoptStore]);

  const refreshDrafts = useCallback(async () => {
    try {
      await readDrafts(queryClient);
      setDraftsError(null);
    } catch (cause) {
      setDraftsError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [queryClient]);
  useEffect(() => {
    void refreshDrafts();
  }, [refreshDrafts]);
  /**
   * The Board's cards (approval "inbox-board", step 2): read only while the
   * person has the Board on, once it is known to be on and again when a card
   * line arrives on the event stream, so the Board updates in place. With the
   * Board off nothing reads them (a card line on the stream is skipped too).
   */
  const [cards, setCards] = useState<CardsModel | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const cardsSeq = useRef(0);
  /** Whether the Board is on (`boardEnabled` below), for the reads that run outside a render. */
  const boardOnRef = useRef(false);
  /** When the last cards read started: an opened `#` preview reads them only when that is older than 5 s. */
  const cardsReadAt = useRef(0);
  const refreshCards = useCallback(async (): Promise<CardsModel | null> => {
    if (!boardOnRef.current) return null;
    const mine = ++cardsSeq.current;
    cardsReadAt.current = Date.now();
    try {
      const next = await inboxApi.cards();
      // An older read never replaces a newer one that landed first.
      if (mine === cardsSeq.current) {
        setCards(next);
        setCardsError(null);
      }
      return next;
    } catch (cause) {
      if (mine === cardsSeq.current) setCardsError(cause instanceof Error ? cause.message : String(cause));
      return null;
    }
  }, []);
  /**
   * A visit to the Board: the person's look as it stood when the visit began
   * (cards an agent wrote to after it are bold for the whole visit, as a
   * thread keeps "New since you looked"), and the cards they opened or moved
   * since (no longer bold). Opening the Board records a new look through the
   * newest card it read, so the next visit is bold only for what came after.
   */
  const [boardVisit, setBoardVisit] = useState<{ look: number | null; looks: Readonly<Record<string, number | null>>; handled: ReadonlySet<string> } | null>(null);
  /**
   * The Board is something the person turns on (config.json `inboxBoard`,
   * approval "inbox-board" 2026-10-26): null until the settings are read; an
   * Inbox that predates the switch always has it.
   */
  const boardEnabled = settings ? (settings.board ? settings.board.on : true) : null;
  boardOnRef.current = boardEnabled === true;
  const codeReviewOn = settings?.code_review?.on === true;
  // Chapter diagrams (Settings → Capabilities, under Code review; on unless turned off): off, the review skills a Send
  // pastes carry no diagram line, and a guide that still has a chapter diagram draws it folded.
  const chapterDiagramsOn = settings?.chapter_diagrams?.on !== false;
  setReviewSkillsDiagrams(chapterDiagramsOn);
  useEffect(() => {
    if (boardEnabled !== true) {
      // Off (or not known yet): no card is read, and none kept from before it was turned off.
      cardsSeq.current++;
      setCards(null);
      return;
    }
    void refreshCards();
  }, [boardEnabled, refreshCards]);
  const onBoard = route.page === 'board' && boardEnabled === true;
  /**
   * The project the Board is filtered to (`#board&project=prj_…`). A project the Inbox does not
   * know (a stale or hand-edited link) is no filter once the projects have loaded; before that the
   * id filters as it stands, so a filtered link never flashes every card.
   */
  const boardFilter =
    route.page === 'board' && route.project && (latest === null || latest.projects.some((p) => p.id === route.project)) ? route.project : null;
  /**
   * The initiative the Board is filtered to (`#board&initiative=ini_…`, or `none`; approval
   * "board-initiatives"). One the Inbox does not hold (deleted, a stale link) is no filter once the
   * cards have loaded; before that the id filters as it stands.
   */
  // `#` in a composer names these (approval "board-hashtags"): the Board's live initiatives, with their cards counted.
  // The live initiatives, the same array while their ids and names stay: every message's tag links
  // (`linkHashtags`) follow it, so a list or cards read that changes neither redraws no message.
  const initiativesKey = liveInitiatives(cards?.initiatives)
    .map((i) => `${i.id}\u0000${i.name}`)
    .join('\u0001');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the ids and names, on purpose
  const tagInitiatives = useMemo(() => liveInitiatives(cards?.initiatives), [initiativesKey]);
  // An opened preview reads the cards again (a tag written since in a thread no card links), at most once in 5 s.
  const refreshForPeek = useCallback(() => {
    if (Date.now() - cardsReadAt.current < 5_000) return;
    void refreshCards();
  }, [refreshCards]);
  const listTags = useListTags(latest);
  const liveTags = useMemo(() => (boardEnabled === false && listTags ? { initiatives: listTags, href: tagHref } : { initiatives: tagInitiatives }), [boardEnabled, listTags, tagInitiatives]);
  const across = useMemo(() => (listTags ? tagsAcross(listTags, machines) : null), [listTags, machines]);
  const initiativeTags = useMemo<InitiativeTags>(() => {
    if (boardEnabled === false && listTags) {
      // The Board off: `#` lists the tags, each counted by its threads, and a sent tag opens its list.
      const rows = new Map<string, InboxListRow>();
      for (const row of [...(latest?.sections.flatMap((s) => s.threads) ?? []), ...(latest?.snoozed ?? []), ...(latest?.pins ?? [])]) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
      const projects = new Map((latest?.projects ?? []).map((p) => [p.id, p.name] as const));
      return { initiatives: thisInboxTags(listTags, machines.self), counts: tagThreadCounts([...rows.values()]), cards: [], rows, projects, mentions: new Map(), href: tagHref };
    }
    const counts = new Map<string, number>();
    const live = (cards?.cards ?? []).filter((card) => card.column !== 'dropped');
    for (const card of live) if (card.initiative) counts.set(card.initiative, (counts.get(card.initiative) ?? 0) + 1);
    const rows = new Map<string, InboxListRow>();
    for (const row of [...(latest?.sections.flatMap((s) => s.threads) ?? []), ...(latest?.snoozed ?? []), ...(latest?.pins ?? [])]) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
    // A thread the list leaves out (archived) still has its row in the cards payload.
    for (const [id, row] of Object.entries(cards?.threads ?? {})) if (row && !rows.has(id)) rows.set(id, row);
    const projects = new Map((latest?.projects ?? []).map((p) => [p.id, p.name] as const));
    const mentions = new Map(Object.entries(cards?.initiative_threads ?? {}));
    return { initiatives: tagInitiatives, counts, cards: live, rows, projects, mentions, refresh: refreshForPeek };
  }, [cards, latest, tagInitiatives, refreshForPeek, boardEnabled, listTags, machines.self]);
  // A tag only a linked machine held takes this Inbox's id once a card here is put in it: its link still filters.
  const boardInitiativeAsked = route.page === 'board' && route.initiative && listTags ? (tagById(listTags, route.initiative)?.id ?? route.initiative) : route.page === 'board' ? route.initiative : null;
  const boardInitiative = route.page === 'board' ? boardInitiativeOf(boardInitiativeAsked, cards ? [...(listTags ?? []), ...liveInitiatives(cards.initiatives)] : null) : null;
  useEffect(() => {
    if (!onBoard) {
      setBoardVisit(null);
      return;
    }
    let live = true;
    void refreshCards().then((model) => {
      if (!live || !model) return;
      // A linked machine's cards are bold by that machine's own look (its seqs are its own).
      const looks = Object.fromEntries(Object.entries(model.machines ?? {}).map(([machine, board]) => [machine, board.seen_seq]));
      setBoardVisit({ look: model.seen_seq ?? null, looks, handled: new Set() });
    });
    return () => {
      live = false;
    };
  }, [onBoard, refreshCards]);
  /**
   * The look is recorded once per visit, and only while the Board shows every project: a visit
   * filtered to one project never had the others' cards on screen, so their news stays bold (review
   * of #2284). A visit that starts filtered and then shows every project records it then, through
   * the latest read's cursor (every line up to it is on the page). An Inbox before step 2 has no
   * look to record (no `seen_seq`): nothing is bold beyond this visit there.
   */
  const lookRecorded = useRef(false);
  const boardShowsAll = onBoard && boardFilter === null && boardInitiative === null;
  useEffect(() => {
    if (!boardVisit) {
      lookRecorded.current = false;
      return;
    }
    if (lookRecorded.current || !boardShowsAll || !cards || cards.seen_seq === undefined) return;
    lookRecorded.current = true;
    void inboxApi.seeBoard(cards.cursor).catch(() => {});
    for (const [machine, board] of Object.entries(cards.machines ?? {})) void inboxApi.seeBoard(board.cursor, machine).catch(() => {});
  }, [boardVisit, boardShowsAll, cards]);
  const handleCard = (id: string) =>
    setBoardVisit((visit) => (visit && !visit.handled.has(id) ? { ...visit, handled: new Set([...visit.handled, id]) } : visit));
  const { boardCard, moveCard, seeDrops } = useBoardWrites({ listTags, handleCard, setCards, refreshCards, showToast: (next) => showToast(next) });

  // The Drafts page follows each draft's session (live, ended) while it is open.
  useEffect(() => {
    if (route.page !== 'drafts') return;
    void refreshDrafts();
    const timer = setInterval(() => void refreshDrafts(), DRAFTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [route.page, refreshDrafts]);

  /** Read the agents; while `plannotator inbox` is still connecting them, read again until it is done. */
  const refreshAgents = useCallback(async () => {
    try {
      const mine = ++agentsSeq.current;
      const next = agentsRead(await inboxApi.agents());
      if (mine === agentsSeq.current) setAgentsState(next);
      return next;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // The page can load before the run that opened it starts connecting, so read once more a moment later.
    let extra = 1;
    const read = async () => {
      const next = await refreshAgents();
      if (cancelled) return;
      if (next?.connecting || extra-- > 0) timer = setTimeout(() => void read(), next?.connecting ? 1500 : 2500);
      else setAgentsSettled(true);
    };
    void read();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [refreshAgents]);
  // Settings → Agents reads them again each time it opens: an agent installed meanwhile shows at once.
  const agentsSection = route.page === 'settings' && route.section === 'agents';
  // While it is open it follows the agent sessions too: a session that restarts leaves "Open sessions" by itself.
  useEffect(() => {
    if (!agentsSection) return;
    void refreshAgents();
    const timer = setInterval(() => void refreshAgents(), AGENTS_SESSIONS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [agentsSection, refreshAgents]);

  const loadUpdateDetails = useCallback(async () => {
    try {
      const next = await inboxApi.updateDetails();
      setUpdateDetails(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  // First read, then the event stream keeps the counts, the open thread and the notice live.
  useEffect(() => {
    let unsubscribe = () => {};
    let draftsTimer: ReturnType<typeof setTimeout> | null = null;
    // Drafts have no sequence to replay after a gap. Refresh each open editor too.
    let connected = false;
    const draftsAfterGap = () => {
      void refreshDrafts();
      shownReads.shown().forEach((id) => draftSignals.emit(id));
      emitFloaterEvent('reconnect', null);
    };
    // Pins, deliveries and legacy draft frames share a trailing read. A record's later read covers it.
    let eventListTimer: ReturnType<typeof setTimeout> | null = null;
    let pinsHeard = false;
    let away = false;
    const listAfterEvents = (delay: number, cause: InboxReadCause, failed = 0) => {
      eventCauses.add(cause); if (eventListTimer) clearTimeout(eventListTimer);
      eventListTimer = setTimeout(() => {
        eventListTimer = null; eventCauses.due();
        // The stream stayed up, so nothing else would read again.
        const pins = pinsHeard;
        pinsHeard = false;
        const missed = away;
        away = false;
        void refreshList(false).then((next) => {
          if (next !== null) {
            for (const look of streamWaits.splice(0)) look();
            if (missed) settleMissed(next);
            return void (pins && shownReads.afterDeletion(next));
          }
          pinsHeard ||= pins;
          away ||= missed;
          if (!eventListTimer) listAfterEvents(Math.min(30_000, 2_000 * 2 ** failed), 'link-retry', failed + 1);
        });
      }, delay);
    };
    /** The list a frame carries, drawn; one that is not taken always reads. `shown`: told the list that has the change. */
    const takeFrameList = (frame: InboxListFrame, out: Promise<unknown> | null, read: () => void, shown?: (list: ListModel) => void): void => {
      if (cancelled) return;
      const list = inboxApi.takeList(frame);
      if (list === 'held') {
        listCame(frame.asked);
        return void (latestRef.current && shown?.(latestRef.current));
      }
      if (list) return void refreshList(false, false, { given: list }).then((next) => {
        listCame(frame.asked);
        if (next) shown?.(next);
      });
      // It may be the very list a read is bringing: looked at once more as that one lands.
      const again = () => takeFrameList(frame, null, read, shown);
      if (out) return void out.then(again, again);
      read();
    };
    /** The list the stream carried last: the one shown, and the next records' comes the same way. */
    let streamed: string | null = null;
    let streamWaits: (() => void)[] = [];
    let lateRead: { at: number; list: Promise<ListModel | null> } | null = null;
    /** The list that has the records up to `seq`, from the stream; null: it does not carry this window's. One that does not come is read. */
    const listOnStream = (seq: number): Promise<ListModel | null> | null => {
      if (seq > 0 && seq < Infinity && listHasRecord(listCursor.current, seq)) return Promise.resolve(latestRef.current);
      if (streamed !== shownList() || !(seq > 0 && seq < Infinity)) return null;
      return new Promise((resolve) => {
        const asked = performance.now();
        const here = () => listHasRecord(listCursor.current, seq);
        const look = () => {
          if (!here()) return void streamWaits.push(look);
          clearTimeout(late);
          resolve(latestRef.current);
        };
        const late = setTimeout(() => {
          streamWaits = streamWaits.filter((one) => one !== look);
          if (here()) return resolve(latestRef.current);
          streamed = null;
          if (cancelled) return resolve(null);
          // A send and its record wait side by side: one read for both, when it went out after both began.
          if (!lateRead || lateRead.at < asked) {
            const mine = { at: performance.now(), list: refreshList(false).finally(() => { if (lateRead === mine) lateRead = null; }) };
            lateRead = mine;
          }
          resolve(lateRead.list);
        }, RECORD_LIST_WAIT_MS);
        look();
      });
    };
    const listCame = (asked: string) => {
      streamed = asked;
      for (const look of streamWaits.splice(0)) look();
    };
    let snoozesTimer: ReturnType<typeof setTimeout> | null = null;
    let priorityTimer: ReturnType<typeof setTimeout> | null = null;
    let cardsTimer: ReturnType<typeof setTimeout> | null = null;
    /** The machines as last read (state and list cursor each), and whether one was linked. */
    let machinesSignature = '';
    let machinesLinked = false;
    // Which machines are linked: a link made or removed changes what the list is, not only its rows' states.
    let machinesSet = '';
    let machinesAdopt = false;
    const machinesPause = createRecordPause(async () => {
      const adopt = machinesAdopt;
      machinesAdopt = false; because('linked');
      const list = await refreshList(adopt, false, adopt ? { keepOpen: true } : undefined);
      if (list) flushNotifications(list);
    }, 60, { quietMs: RECORD_QUIET_MS, gatherMs: RECORD_GATHER_MS });
    let cancelled = false;
    /** The records since the last read: the open thread is read again only when they can change it (openThreadReads.ts). */
    let batch = newRecordBatch();
    /** The newest record of the batch: a list made at or after it (a frame's, another read's) has them all. Infinity: only a read will do. */
    let batchSeq = 0;
    /**
     * `own`: the record only echoes this window's own question save (ownSaves.ts): it owes the list, the decisions and
     * the drafts, never the open thread or its files, which the pane drew from the save's answer. `now`: read at
     * once, the records still waiting their pause too (a run of saves that just ended: its reads were held already).
     */
    /** When the last record was heard (debug log on only, perfMarks.ts), for pn:record-refresh. */
    let heard: ReturnType<typeof perfRecordHeard> = null;
    const readAfterRecord = (event: InboxEvent | null, how: { own?: string; now?: boolean; applied?: boolean; files?: boolean } = {}) => {
      // Every answer this window's saves brought back so far is covered by the read about to start (ownSaves.ts).
      if (how.now) ownSaves.readsStarted();
      if (how.own) noteOwnRecord(batch, how.own);
      else noteRecord(batch, event, how.applied, how.files);
      batchSeq = Math.max(batchSeq, event && !how.now && Number.isSafeInteger(event.seq) ? event.seq : Infinity);
      heard = perfRecordHeard(); recordCauses.add(event && !how.own ? 'record' : 'own-save');
      pause.ask(how.now === true);
    };
    // A linked computer counts its own records: its cursor says nothing of this list.
    listOfSend.current = (threadId, seq) => (machineOf(threadId) ? null : listOnStream(seq)) ?? (because('own-act'), refreshList(false));
    /** One read for the records of a pause (data/apply/recordPause.ts); a look of this window joins it. */
    const pause = createRecordPause((): Promise<ListModel | null> => {
        const records = batch;
        batch = newRecordBatch();
        const listed = !eventListTimer && batchSeq > 0 && listHasRecord(listCursor.current, batchSeq) ? latestRef.current : null;
        const seq = eventListTimer ? 0 : batchSeq;
        batchSeq = 0;
        // This read starts after every event that asked for one meanwhile: it is theirs too.
        if (eventListTimer) clearTimeout(eventListTimer);
        eventListTimer = null; recordCauses.due(); eventCauses.due();
        const listRead = listed ? Promise.resolve(listed) : (listOnStream(seq) ?? refreshList(false));
        void listRead.then((next) => next && flushNotifications(next));
        if (decisionsTouched(records)) void refreshDecisions();
        // Each thread on screen reads what these records owe it (panes/shownReads.ts).
        const threadRead = shownReads.afterRecords(records, listRead);
        const lastRecord = heard; // Later arrivals belong to the next batch.
        if (lastRecord !== null) void Promise.allSettled([listRead, threadRead]).then(() => perfUntilNextFrame('record-refresh', lastRecord));
        // Picks and comments are unsent work too: the Drafts row follows them. Read only when these records can change
        // the drafts (draftsReads.ts): of a thread holding unsent work now, or after them (the list read says), or not
        // placed, or when the list read's rows holding unsent work are not the reply drafts shown (a deleted thread or
        // project, which no record says). The Drafts page, which shows each draft's session too, reads after every record, as before.
        const holding = new Set([...heldReplyDrafts(queryClient).map((row) => row.thread_id), ...unsentThreads(latestRef.current)]);
        if (routeRef.current.page === 'drafts' || draftsReadOwed(records, holding)) void refreshDrafts();
        else
          void listRead.then((next) => {
            // A failed list read says nothing: the drafts are read, as before.
            if (!next || draftsReadOwed(records, unsentThreads(next)) || replyDraftsDiffer(heldReplyDrafts(queryClient), next)) void refreshDrafts();
          });
        return listRead;
    // A look on its way has a record of its own, which it waits to join: the pause holds for it.
    }, RECORD_PAUSE_MS, { quietMs: RECORD_QUIET_MS, gatherMs: RECORD_GATHER_MS, held: () => looksInFlight.current.size > 0 });
    recordRead.current = pause.afterLook;
    /** The question record's thread, when this window's own save explains it (ownSaves.ts); null: news. */
    const ownEcho = (event: InboxEvent): string | null =>
      event.kind === 'question' && typeof event.thread_id === 'string' && event.thread_id !== '' && ownSaves.explains(event.question) ? event.thread_id : null;
    // The window's own pick saves owe a read with no record of their own: everything is read, the open thread too.
    pickSaves.current.read = () => readAfterRecord(null);
    // A run of saves on a thread on screen ended with no record held: what shows the pick besides the pane, at once.
    pickSaves.current.readOwn = (open) => {
      // No thread open (a save that landed after its pane closed): the list, as before.
      if (open) readAfterRecord(null, { own: open, now: true });
      else void (because('own-save'), refreshList(false));
    };
    // A run of saves ended with their records held: one read for them all, at once. An echo of the window's own save
    // reads what shows the pick besides the pane (the list, the decisions, the drafts); anything else, what it owes.
    // `quiet`: the run only changed words typed in answers: its own echoes owe nothing, and only news is read.
    pickSaves.current.readHeld = (all, quiet = false) => {
      const held = quiet ? all.filter((event) => !ownEcho(event)) : all;
      if (quiet && held.length === 0) return ownSaves.readsStarted();
      if (held.length === 0) return readAfterRecord(null, { now: true });
      held.forEach((event, i) => {
        const own = ownEcho(event);
        readAfterRecord(own ? null : event, { ...(own ? { own } : {}), now: i === held.length - 1 });
      });
    };
    let adopting = false;
    /** A `hello` from a run that is not the page's: take its session when it is the same Inbox, data and release (sessionAdopt.ts). */
    const adoptAfterRestart = async (hello: RestartHello) => {
      if (adopting || cancelled) return;
      adopting = true;
      try {
        const result = await adoptRestartedInbox(hello, {
          pageSession: pageServerSession,
          loadedVersion: () => loadedVersion.current,
          pageCursor: () => listCursor.current?.cursor ?? null,
          readHealth: () => inboxApi.healthWithin(STALE_HEALTH_MS),
          // What a reload would bring, before any write carries the new session.
          catchUp: async () => {
            const [list] = await Promise.all([(because('reconnect'), refreshList(false)), shownReads.all(), refreshDrafts(), refreshSettings()]);
            // The run the read came from (a read that changed nothing answers the list held, which names the old run).
            return cancelled || !list ? null : (listCursor.current?.session ?? null);
          },
          adopt: adoptPageSession,
        });
        // The open thread's look was refused while the page carried the old session: recorded now, once.
        const open = routeRef.current.thread;
        const log = (globalThis as { __plannotatorInboxEventLog?: unknown }).__plannotatorInboxEventLog;
        if (Array.isArray(log) && result.state !== 'same') log.push({ type: 'session', ...result, at: Date.now() });
        if (storeReplaced(result)) void pageReload.reload(); // a restore (sessionAdopt.ts): saves first, then reloads
        const loaded = open ? paneReads.readOf(open).loaded : null;
        if (result.state === 'adopted' && !cancelled && open && loaded?.thread_id === open && !loadLook.waiting(open)) {
          await inboxApi.seen(open, latestAgentSeq(loaded)).catch(() => {});
          because('look'); void refreshList(false);
        }
      } finally {
        adopting = false;
      }
    };
    // Listen to the tabs' shared stream before the first read, so nothing passed on between the read and the subscription is lost (sharedEvents.ts).
    prepareInboxEvents(); waitPageSessionOn(firstList.current!.tried); // a press before the first list read waits for its page session
    let settingsAsked = settingsReadAtLoad();
    if (settingsAsked) void refreshSettings();
    let firstListTimer: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      // A first read that fails is read again until it lands (firstListRead.ts): the page listens only from then on.
      const first = await readFirstList({
        read: async () => {
          because('first'); const next = await refreshList(true).finally(() => firstList.current!.settle());
          if (!settingsAsked) void refreshSettings();
          settingsAsked = true;
          return next;
        },
        landed: () => latestRef.current,
        refused: () => listReadRefused(listReadFailure.current),
        cancelled: () => cancelled,
        wait: (ms) =>
          new Promise<void>((done) => {
            firstListTimer = setTimeout(done, ms);
          }),
        // The settings read went out with the read that failed, and most likely failed with it.
        onLateLanding: () => void refreshSettings(),
      });
      if (cancelled || !first) {
        // No subscription follows (the effect ended, or the Inbox refused the first read): close the early channel.
        discardPreparedInboxEvents();
        return;
      }
      // The threads already here: a later line of one of their roots is never a new thread (notify.ts).
      flushNotifications(first);
      // A page older than this Inbox (a phone's tab restored from its cache): the stale page notice.
      stalePageRef.current.saw(first.version);
      unsubscribe = subscribeInboxEvents(first.cursor, {
        onRecord: (event) => {
          // A Board card (approval "inbox-board"): only the Board reads it; it never changes the list or a thread.
          // A Board initiative (approval "board-initiatives") reaches the Board through its cards' read too.
          if (event?.kind === 'card' || event?.kind === 'initiative') {
            if (cardsTimer) clearTimeout(cardsTimer);
            cardsTimer = setTimeout(() => void refreshCards(), 60);
            return;
          }
          // As for linked steps via `onSteps`, only the open checklist and its coordinator row read again.
          // Keep these events silent. They do not need a list refresh or an unread mark.
          if (event?.kind === 'steps') {
            stepsBus.emit(event.thread_id);
            return;
          }
          // A thread's PRs (approval "inbox-pr-binding"): silent, like steps. The thread's button and an open card
          // read them again, and the list (its rows' marks).
          if (event?.kind === 'thread_pull') {
            threadPullsBus.emit(event.thread_id);
            listAfterEvents(120, 'thread-pulls');
            return;
          }
          // Into the held threads, in place (data/apply/stream.ts): the open thread is read again only for what a record
          // cannot carry. One the window cannot place, or a project's, marks every held thread stale.
          const stream = applyStreamRecord(queryClient, event);
          rereadFilesSentElsewhere(event, null);
          const applied = stream.kind === 'applied' || stream.kind === 'none';
          if (event) takeRecordList(event);
          // Any other record may be a message that tags a thread (the person's own send too): the next `#`
          // preview reads the cards again, whatever the 5 s guard says.
          cardsReadAt.current = 0;
          const now = routeRef.current;
          if (now.page === 'tour' && event?.kind === 'message' && event.first && event.message.author.kind === 'agent') {
            const threadId = event.message.thread_id;
            setTourArrivals((current) => ({ count: current.count + 1, thread: threadId }));
          }
          // The tour's cards (steps 1 to 10) in front: the chip says it, nothing rings. Everywhere else, step 11
          // included (it sends the person to get their first question), and with the tab in the background,
          // notifications and the sound work as always, so nothing is ever passed over unseen.
          if (!(now.page === 'tour' && (now.step ?? 1) < TOUR_STEPS && tourPageInFront())) observeEvent(event);
          if (event?.kind === 'question') for (const listener of questionListeners.current) listener(event.question);
          // The record of a question this window is saving: read once, when the last of them lands (onPickSaves).
          if (event?.kind === 'question' && pickSaves.current.saving.has(`${event.question.message_id}/${event.question.key}`)) {
            pickSaves.current.owed = true;
            pickSaves.current.held.push(event);
            return;
          }
          const own = event ? ownEcho(event) : null;
          if (own && event?.kind === 'question' && ownSaves.covered(event.question)) {
            emitFloaterEvent('record', null);
            return;
          }
          readAfterRecord(event, own ? { own } : { applied, files: stream.kind !== 'any' && stream.files === true && (event?.kind !== 'message' || threadFilesCanMove(event.message.thread_id)) });
          // A floating draft's window reads its thread again (a new message, a hand-off).
          emitFloaterEvent('record', null);
        },
        onDrafts: (threadId, row, reread) => {
          const revision = reread ? undefined : row?.unsent?.reply_at ?? undefined;
          if (threadId !== null) draftSignals.emit(threadId, revision);
          emitFloaterEvent('draft', threadId, revision);
          if (row) {
            takeDraftRow(queryClient, row);
            return takeRecordList(row);
          }
          // Compose drafts and old servers without a row still need a reconciliation.
          if (draftsTimer) clearTimeout(draftsTimer);
          draftsTimer = setTimeout(() => void refreshDrafts(), 80);
          if (threadId !== null) listAfterEvents(80, 'drafts');
        },
        // An Ask AI chat changed; the window reads it, and nothing else on the page depends on it.
        onAsk: emitAskChange,
        // The sidebar's pins changed (here, in another window, or a deleted thread left them): read `pins` again.
        onPins: () => {
          pinsHeard = true;
          listAfterEvents(60, 'pins');
        },
        // Hidden PRs changed (here, another window, or a read saw one merged): the list, Reviews and the board read again.
        onPullsHidden: () => {
          listAfterEvents(60, 'hidden-pulls');
          hiddenChangedElsewhere();
        },
        // A thread's tags changed (here, in another window): read the list's `tags` again (approval "inbox-thread-tags").
        onTags: () => listAfterEvents(60, 'tags'),
        onSteps: (threadId) => stepsBus.emit(threadId),
        // A linked machine's cards changed (its Board was read again here): the merged Board is read, as for a card record.
        onCards: () => {
          if (cardsTimer) clearTimeout(cardsTimer);
          cardsTimer = setTimeout(() => void refreshCards(), 60);
        },
        // The pinned artifacts changed (another window, a phone): read them again (artifactPins.ts).
        onArtifactPins: () => void readArtifactPins(),
        // `plannotator inbox --open <thread>` / `--review` (this computer): the window used last shows the thread as a row click would (Back returns, the reply being typed kept as its draft), or Reviews.
        onShow: (threadId, target, page) => {
          if (target !== windowReport().id) return;
          const now = routeRef.current;
          if (page) return void (now.page !== page && writeRoute({ page, project: null, thread: null }));
          if (now.page === 'inbox' && now.thread === threadId && !now.file && !now.guide) return;
          writeRoute({ page: 'inbox', project: now.page === 'inbox' && !now.machine ? now.project : null, thread: threadId });
        },
        // A snooze changed (another window, a phone, a linked machine) or ran out: read the list. It is the person's
        // own act, so with no thread open the row goes to its place, as it does in the window they did it in; a return
        // waits behind "N new" (held.ts). A return may ask something: notifications read this list too.
        onSnoozes: () => {
          if (snoozesTimer) clearTimeout(snoozesTimer);
          snoozesTimer = setTimeout(() => void refreshSnoozes(), 60);
        },
        // The person's Priority changed (another window, a phone, an archive): read the list; with no thread open the
        // row goes to its place, as a snooze from elsewhere does.
        onPriority: () => {
          if (priorityTimer) clearTimeout(priorityTimer);
          priorityTimer = setTimeout(() => void refreshPriority(), 60);
        },
        // A thread's PRs read behind the window's answer changed their checks or review: the cards showing them read again.
        onThreadPulls: (threadIds) => {
          for (const id of threadIds) threadPullsBus.emit(id);
        },
        // How the rows look was saved (here, another window, a phone): every list takes it at once.
        // One at or below the last event's count (the count gone back, or a late copy): the settings read decides.
        onRows: (rows, rev, last) => hearRowsEvent(rows, rev, () => void refreshSettings(), last),
        // The sound's switch, volume or choice was saved in any window: this one rings by it at once.
        onSound: sound.hear,
        onSidebar: (sidebar, rev) => hearSidebarEvent(sidebar, rev, () => void refreshSettings()),
        onShowArchived: adoptShowArchived,
        // An agent icon's face was saved (here, another window, a phone): every icon of that agent redraws at once.
        // A linked machine's agent's face or name changed there: its list brings it.
        onAgentFaces: (data) => {
          if (!hearAgentFacesEvent(data)) listAfterEvents(60, 'faces');
        },
        onReactions: (reactions, rev) => hearReactionsEvent(reactions, rev),
        onCapabilities: capabilityListener(setSettings, refreshSettings),
        onStatus: (next, nextUpdated, nextRestart, nextAgents, nextFailing) => {
          setUpdate(next);
          if (nextUpdated !== undefined) setUpdated(nextUpdated);
          if (nextAgents !== undefined || nextRestart !== undefined) setRestartAgents(restartAgentsOf(nextAgents, nextRestart));
          if (nextFailing !== undefined) setCheckFailing(nextFailing);
        },
        // Whether any open Inbox tab can show a notification (Settings → General).
        onReach: setNotifyReach,
        // The live sessions moved (approval "inbox-row-delivery"): read the list again while a row's
        // delivery can still change (queued, sending, saved, not delivered), so its glyph follows.
        onDeliveries: (change) => {
          // A launched thread's run line moves with the same signature: one on screen is read again.
          const carried = change?.carried;
          void shownReads.launched(carried?.runs);
          // Whether a thread's agent can answer Ask AI moves with them; an Inbox that carries the change says it as that thread's `ask`.
          if (!carried) emitAskChange(null);
          // So does each steps list's presence (the in-progress mark turns only while its session works): read
          // again only where a list shows.
          stepsBus.emit(carried ?? 'presence');
          const own = !inboxEventsServedBy();
          // The stream still carries another list, or none for agents drawn here: the report that said so was late or lost.
          if (own && (change?.list ? change.list.asked !== shownList() : carried && change?.agents && inboxAgentsWatched())) reportWindow();
          // A session's label changed (issue #2450), or one ended or came back: the list carries both, so it is read again.
          const readIfOwed = () => {
            if (deliveriesReadList(change, latestSectionsRef.current, inboxAgentsWatched(change?.agents === true, () => listAfterEvents(80, 'agents')))) listAfterEvents(80, 'deliveries');
          };
          if (!change?.list) return readIfOwed();
          // This window's own stream has a list only for what it would read: one not taken always reads. Another tab's has what that tab would.
          takeFrameList(change.list, inboxApi.listOut(), () => (own ? listAfterEvents(80, 'deliveries') : readIfOwed()));
        },
        // Every (re)connect: the permission now, since a reconnect's URL may be stale.
        // "Over your tailnet" published by itself once Tailscale came back: Settings' row shows the address at once.
        onTailscale: (tailscale) => setSettings((current) => (current ? { ...current, tailscale } : current)),
        onConnect: (hello) => {
          // A (re)connect: what happened while the stream was away is not known here; no held thread is drawn from as current.
          staleThreads(queryClient);
          outboxOwed.current = true;
          // A restarted Inbox, provably the same one: writes go on without a reload; then unsaved reply drafts save again.
          void (hello ? adoptAfterRestart(hello) : Promise.resolve()).finally(inboxReconnected);
          if (connected) draftsAfterGap();
          connected = true;
          away = true;
          listAfterEvents(80, 'reconnect');
          reportWindow();
          emitAskChange(null);
          stepsBus.emit('*');
          threadPullsBus.emit('*');
          // The Inbox may have restarted onto a newer release while this page stayed open.
          stalePageRef.current.recheck();
        },
        // The stream went silent past its window (or the tab came back after it): read what a record would make the
        // page read, once, so a message that arrived meanwhile is on screen. Never while the stream is heard.
        onCatchUp: () => {
          outboxOwed.current = true;
          staleThreads(queryClient);
          emitAskChange(null);
          because('catch-up'); void refreshList(false).then((next) => {
            if (!next) return;
            flushNotifications(next);
            settleMissed(next);
          });
          void refreshDecisions();
          void shownReads.all();
          draftsAfterGap();
          // A steps line meanwhile (a record, so replayed too, but read once here like the thread).
          stepsBus.emit('*');
          threadPullsBus.emit('*');
          // A card record reads the Board: while it is open, it is read again too.
          if (routeRef.current.page === 'board') void refreshCards();
          // The rows' look another window saved meanwhile (`event: rows` is not replayed): the settings read has it.
          void refreshSettings();
        },
        onLive: (live) => {
          if (!live) staleThreads(queryClient);
          setStreamDead(!live);
        },
        // Linked machines. A record from another machine: a live one rings like this Inbox's own (a resync never does); the held copies and threads on screen it concerns follow.
        onMachine: (frame) => {
          if (frame.live && frame.record) observeEvent(frame.record);
          staleMachineRecord(queryClient, frame.machine, frame.seq, frame.record);
          shownReads.machineFrame(frame.machine, frame.record);
          rereadFilesSentElsewhere(frame.record, frame.machine);
        },
        onMachines: (next, list) => {
          machineViewsGate.frame(next);
          const back = hearMachines(queryClient, next);
          for (const machine of back) paneReads.machineBack(machine);
          if (back.length > 0) setMachinesBack((n) => n + 1);
          // A machine's state or its list moved: read the merged list, only while a machine is (or just was) linked (an Inbox that never links reads no more).
          const linked = next.some((m) => !m.self);
          if (linked) {
            // The held writes, whole: a snapshot follows every reconnect, and an `outbox` frame may have been missed. One
            // that settled meanwhile is in its thread now: the open thread of that machine is read again.
            void reloadOutbox().then((settled) => shownReads.onMachines(settled));
          }
          const signature = next.map((m) => `${m.id}:${m.state}:${m.list_cursor ?? ''}`).join('|');
          if ((!linked && !machinesLinked) || signature === machinesSignature) return;
          machinesLinked = linked;
          machinesSignature = signature;
          // Each linked machine, and whether its list has been read yet (its rows arrive with that first read).
          const set = next.filter((m) => !m.self).map((m) => `${m.id}:${m.list_cursor === null ? 0 : 1}`).sort().join('|');
          // A machine linked (its first rows) or unlinked (here, or from its side): the list on screen takes the new one at once, so an
          // unlinked machine's rows go with it (the open thread keeps its place). Otherwise its rows follow as any agent's do.
          // A change of membership must not wait behind an outstanding read of the old set.
          machinesAdopt ||= set !== machinesSet;
          machinesSet = set;
          if (machinesAdopt || !list) machinesPause.ask(machinesAdopt);
          else takeFrameList(list, inboxApi.listOut(), () => machinesPause.ask(false), flushNotifications);
        },
        onOutbox: (entry) => {
          putOutbox(new Map(outboxRef.current).set(entry.key, entry));
          // Delivered: the reply is in that machine's thread now (its held copies go stale); the open thread shows it there.
          if (entry.state === 'delivered') void (staleMachineThreads(queryClient, entry.machine), shownReads.onMachines(new Set([entry.machine])));
          // Its link went (here, or there): what waited was not sent. One toast for all one Unlink dropped; Settings → Machines keeps the words.
          const lead = `Not sent to ${entry.machine_name}: it is no longer linked.`;
          if (entry.state === 'dropped' && entry.machine_name && entry.notice && !entry.dismissed && toastNow.current?.lead !== lead) {
            showToast(
              {
                icon: 'warn',
                lead,
                detail: 'Settings → Machines keeps the words.',
                wrap: true,
              },
              UNSENT_TOAST_MS,
            );
          }
        },
      }, windowReport());
    })();
    return () => {
      cancelled = true;
      recordRead.current = () => Promise.resolve(undefined);
      pause.stop();
      pickSaves.current.read = () => {};
      pickSaves.current.readOwn = () => {};
      pickSaves.current.readHeld = () => {};
      if (firstListTimer) clearTimeout(firstListTimer);
      discardPreparedInboxEvents();
      unsubscribe();
      if (eventListTimer) clearTimeout(eventListTimer);
      if (draftsTimer) clearTimeout(draftsTimer);
      if (cardsTimer) clearTimeout(cardsTimer);
      if (snoozesTimer) clearTimeout(snoozesTimer);
      if (priorityTimer) clearTimeout(priorityTimer);
      machinesPause.stop();
      shownReads.stop();
    };
  }, [refreshList, refreshSnoozes, settleMissed, refreshPriority, refreshSettings, refreshThread, refreshDrafts, refreshCards, refreshDecisions, observeEvent, flushNotifications, setNotifyReach, windowReport, reportWindow, queryClient, takeRecordList]);

  // The active pane opened a thread (panes/usePaneOpens.ts, scope.ts): record the look (the page's own thread waits, loadLook.ts), and update its row in place.
  // While any thread is open the list holds still (settle.ts): the look
  // unbolds the row where it is and does not re-sort the list. Where the
  // thread covers the list, the list catches up now, out of sight, before the
  // look (so the row being opened keeps its place): Back shows it as left.
  usePaneOpening(paneReads, panes, (threadId, opened) => loadLook.open(threadId, () => {
    closing.current = null;
    // The thread opening settles as it now is too: an agent message the list
    // held there is the person's to read now, not news for "N new". Held,
    // its row kept the state the list showed (Quiet, say) and Back, which
    // settles nothing when every message is seen, left it there with its
    // questions open.
    if (listCovered() && COVERED_LIST_SETTLES === 'while-covered') settleList('own', false, { threadId });
    setLooking((current) => (current.has(threadId) ? current : new Set(current).add(threadId)));
    const look = (async () => {
      try {
        await firstList.current!.tried;
        await inboxApi.seen(threadId, latestAgentSeq(opened), personOpened(threadId)).catch(() => {});
        // Read the list even when another thread opened meanwhile: this row leaves `looking` next, and must
        // then show the server's row (read), not the one from before the look (bold).
        because('look'); await refreshList(false);
      } finally {
        stopLooking(threadId);
      }
    })();
    trackLook(threadId, look);
  }, (through) => lookPoster.post(threadId, through)));

  // When the list on screen catches up as the route changes (settle.ts). Another page or folder: the list there is
  // drawn as it is now. A thread opening, or replacing another: nothing moves (a slide still playing stops). The
  // thread closing: the person's own reads and actions settle, a beat after the list has widened (at once under
  // reduced motion, with no slide); where the thread covered the list, COVERED_LIST_SETTLES decides. After a
  // keyboard close, focus that the closed pane took with it goes to the thread's row. A close is timed with the
  // debug log on (pn:list-back, perfMarks.ts): from the route's change to the next frame drawn after this commit,
  // the list's swap back to the wide rows included.
  const lastRoute = useRef({ page: route.page, project: route.project ?? null, machine: route.machine ?? null, agent: route.agent ?? null, tag: route.tag ?? null, thread: route.thread });
  /** The docked sidebar is held closed beside a file (#1871); the close gives it back, so the settle waits for its spring. */
  const sidebarHeldNow = useRef(false);
  useLayoutEffect(() => {
    const before = lastRoute.current;
    const now = { page: route.page, project: route.project ?? null, machine: route.machine ?? null, agent: route.agent ?? null, tag: route.tag ?? null, thread: route.thread };
    lastRoute.current = now;
    if (before.page === now.page && before.project === now.project && before.machine === now.machine && before.agent === now.agent && before.tag === now.tag && before.thread === now.thread) return;
    // Another project, machine, agent or tag (the sidebar's filters) is another list: it shows whole.
    if (!(before.page === 'inbox' && now.page === 'inbox' && before.project === now.project && before.machine === now.machine && before.agent === now.agent && before.tag === now.tag)) {
      settleList('all', false);
      return;
    }
    const body = listBody(rootRef.current);
    if (now.thread) {
      // A thread opens: the list holds still, so a settle waiting out its beat
      // never comes, and one still sliding stops where the rows belong.
      cancelSettle();
      if (body) stopSettle(body);
      return;
    }
    const closed = before.thread;
    if (!closed) return;
    perfListBack();
    // Closed by clicking Inbox: the press took the list held whole (refreshPress), so nothing settles here.
    if (refreshPending.current) {
      refreshPending.current = false;
      closing.current = null;
      return;
    }
    closing.current = { threadId: closed, asOf: (latestRef.current ? listGroups(latestRef.current) : []).flatMap((section) => section.threads).find((row) => row.thread_id === closed) ?? null };
    // After a key: its row, else (archived here) the row now in its slot (settle.ts closedFocusRow); a thread from search
    // or a link may have none on screen: the Quiet band, else the first row, so focus is never left on the page. Checked
    // now and once the thread's pane has gone (what had focus in it may outlive this commit by a frame).
    const keepFocus = () => {
      const active = document.activeElement;
      if (!body || lastInput() !== 'keyboard' || (active && active !== document.body && active.isConnected && active.getClientRects().length > 0)) return;
      if (routeRef.current.thread || routeRef.current.page !== 'inbox') return;
      const to = closedFocusRow(closed, openSlot.current?.thread === closed ? openSlot.current.order : null, (id) => inList(body, id)) ?? listRowOrder(body)[0];
      if (to) focusRow(body, to);
    };
    keepFocus();
    requestAnimationFrame(() => requestAnimationFrame(keepFocus));
    if (listCovered() && COVERED_LIST_SETTLES === 'while-covered') {
      // The list as the person left it, except the thread they just closed
      // when a message arrived there that they did not see, or when it now
      // waits on them and is drawn in another group (an agent asked while it
      // was open): it takes the section its state gives it (held.ts
      // settlesOnBack, settleThread).
      closing.current = null;
      const groups = latestRef.current ? listGroups(latestRef.current) : [];
      const next = groups.flatMap((section) => section.threads).find((row) => row.thread_id === closed);
      if (next && shownRef.current && settlesOnBack(shownRef.current, next)) {
        // Back put focus on the row; the settle redraws it in another group, so focus goes with it ([shown] layout effect):
        // after a key, and after a stacked window's Back by mouse (#1866 hands that focus to the row too); never after a phone's tap.
        if (lastInput() === 'keyboard' || !isPhone()) refocusRow.current = closed;
        setShown((current) => (current ? settleThread(current, groups, closed) : current));
      }
      // The list no longer has it (archived or deleted while it was open): its row leaves (archiveLeave.ts).
      else if (leftOnBack(shownRef.current, groups, closed)) setShown((current) => leftOnBack(current, groups, closed) ?? current);
      return;
    }
    if (prefersReducedMotion()) settleList('own', false);
    else settleTimer.current = setTimeout(() => settleList('own', true), sidebarHeldNow.current ? SETTLE_AFTER_SIDEBAR_MS : SETTLE_BEAT_MS);
  }, [route.page, route.project, route.machine, route.agent, route.tag, route.thread, settleList, cancelSettle]);

  useEffect(() => {
    if (route.page === 'settings') {
      void refreshSettings();
      void loadUpdateDetails();
    }
  }, [route.page, refreshSettings, loadUpdateDetails]);
  // Settings open on a read that got no answer: read again once the line is back, and its words go.
  useAskAgain(route.page === 'settings' && settingsReadFailed ? 'settings' : null, () => inboxApi.settings(), () => void refreshSettings());
  // While Settings shows, General's and About's version rows follow the update control as it moves
  // (available, installing, failed, checking failing), not only what they read when Settings opened.
  // Only when the key changes: opening Settings already reads them (the effect above).
  const updateKey = `${update?.state ?? ''}:${update?.version ?? ''}:${checkFailing?.since ?? ''}`;
  const seenUpdateKey = useRef(updateKey);
  useEffect(() => {
    if (seenUpdateKey.current === updateKey) return;
    seenUpdateKey.current = updateKey;
    if (route.page === 'settings') void loadUpdateDetails();
  }, [route.page, updateKey, loadUpdateDetails]);

  // Settings' Archived count in its nav: read while Settings is open, again when the store moves or a Delete changes the sizes.
  const archivedTotal = useArchivedTotal(route.page === 'settings', latest?.cursor ?? null, store);

  // "← Inbox" returns to where the person was before Settings: the last hash that was not a Settings page,
  // so moving between sections never changes where Back goes (Workspaces' BackLink).
  // The tour is never a place to come back to (every way out of it replaces its entry), so a tour step
  // is never recorded here or in whatsNewReturn: both keep the screen from before the tour.
  const settingsReturn = useRef('');
  if (route.page !== 'settings' && route.page !== 'tour') settingsReturn.current = hashOf(route);
  // What's new's "‹ Inbox" returns to the last Inbox screen (not Settings, not another What's new page):
  // the browser's Back when the page was opened from there (history.ts), a new entry otherwise.
  const whatsNewReturn = useRef('');
  if (route.page !== 'settings' && route.page !== 'whats-new' && route.page !== 'tour') whatsNewReturn.current = hashOf(route);
  /**
   * Back from Settings or What's new to where the person was (‹ Inbox, Escape), focus on what is there: an open
   * file's pane, else the open thread's row, else its subject, else a visible row.
   */
  const pageBackRef = useRef(() => {});
  pageBackRef.current = () => {
    const hash = route.page === 'whats-new' ? whatsNewReturn.current : settingsReturn.current;
    const to = routeOf(hash);
    if (route.page !== 'whats-new' || !backTo(hash)) go(to);
    if (route.page === 'settings' && to.page === 'inbox' && !to.thread) return placeFocusAfterTraverse(route, listRow.current);
    focusSoon([
      // A file was open (beside the thread or full screen): its pane, which may cover the row.
      ...(to.file ? ['[data-attachment-pane]'] : []),
      ...(to.thread ? [{ row: to.thread }, 'section.ib-pane h2.ib-subject'] : []),
      { row: null },
      '.ib-bpage h1',
      '.ib-main h1',
    ]);
    // The thread draws again under Settings' way back and puts focus on its subject as it opens; a file that was
    // open is where the person was, so it has focus once the thread has drawn.
    if (to.file) {
      const mark = inputMark();
      // The pane may still be arriving (its own chunk): it takes focus once drawn.
      setTimeout(() => {
        if (!actedSince(mark)) focusWhenDrawn(['[data-attachment-pane]'], undefined, (active) => !active?.closest('[data-attachment-pane], .ib-side'));
      }, 300);
    }
  };

  // Settings is a focused page (design of record inbox-settings-tabs): the sidebar slides away while it
  // is open and comes back on leaving, without writing the person's stored choice. ⌘B there opens it
  // for this visit only.
  const [settingsSidebar, setSettingsSidebar] = useState(false);
  // The thread in full screen (`full` below) and its one way out (`leaveFull` below): Escape's ladder reads them.
  const threadFullRef = useRef(false);
  const leaveFullRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (route.page !== 'settings') setSettingsSidebar(false);
  }, [route.page]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Settings and What's new are focused pages: Escape goes back to where the person was ("‹ Inbox"), unless
      // something on the page used it (a dialog, a menu, a field).
      if (event.key === 'Escape' && (routeRef.current.page === 'settings' || routeRef.current.page === 'whats-new')) {
        const from = keyTarget(event);
        if (event.defaultPrevented || isComposingKey(event) || modalOpen() || (from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"], [aria-expanded="true"]')))) return;
        // A touch phone has its own way back (‹ Inbox); a narrow desktop window keeps Escape, as it keeps its keys.
        if (isTouchPhone()) return;
        pageBackRef.current();
        return;
      }
      // System's drawing in Reviews (approval "system-inbox", 4b: "Reviews, top left, or Esc goes back"): one layer per
      // press, the full window, then the drawing. The drawing's own Escape (a card, a sheet inside) runs first and marks
      // the key used. A PR's pane open over it owns the screen. While System does not show, `&system=` is not on it.
      const systemBack = event.key === 'Escape' ? systemEscapeTo(routeRef.current, systemShown(settingsRef.current)) : null;
      if (systemBack) {
        const from = keyTarget(event);
        if (event.defaultPrevented || isComposingKey(event) || modalOpen() || (from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"]')))) return;
        closeTo(systemBack);
        return;
      }
      // An open file owns Escape (the HTML viewer's ladder, the composers). No thread open: Reviews' diff or PR pane closes (reviewsEscape.ts), else Recent activity's view goes.
      if (event.key !== 'Escape' || !routeRef.current.thread || routeRef.current.file) return escapeOnPage(event, routeRef.current);
      // Something inside the thread already used this Escape (the reply's choice at Send goes back to the reply).
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) return;
      // The Ask AI window is not on the ladder: Escape in it never closes the thread under it.
      if (target?.closest?.('[data-chat-window]')) return;
      // Words selected in a message (approval "inbox-message-comments"): its selection toolbar or label picker owns this Escape.
      if (selectionToolbarShowing()) return;
      // An open guided review closes first; then the Artifacts view, back to the messages
      // (approval "inbox-thread-artifacts": one more rung before Escape closes the thread).
      // A thread in full screen leaves it before it closes (the sidebar and the list come back, the thread stays).
      const now = routeRef.current;
      if (!now.guide && !now.artifacts && threadFullRef.current) {
        leaveFullRef.current();
        return;
      }
      if (now.guide) closeLayer(now, { ...now, guide: null }); else closeByPerson(now.artifacts ? { ...now, artifacts: false } : { ...now, thread: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The one-time sound dialog: due when the Inbox says so (the first start of
  // this version found someone who used an earlier Inbox; kept until claimed),
  // never on a page that came through the tailnet, never before the list has
  // loaded. It waits while a reply is being typed and while an update dialog
  // is open, then asks the Inbox, which says yes to the first page only (a
  // compare-and-set).
  // The line of one-time dialogs (approval "inbox-one-time-dialogs"): an Inbox that keeps one (`reveal.line`, a release
  // build) says which dialog this load may arm (`reveal.next`); a dev build or an older Inbox keeps none, and each
  // dialog goes by its own `due`.
  const lineArms = (id: InboxRevealId) => settings?.reveal?.line !== true || settings.reveal.next === id;
  // Never while a question waits in the open thread (approval "inbox-one-time-dialogs"), nor while a reply is typed.
  const openQuestionHere = () => {
    const now = routeRef.current;
    return openThreadAsks(oneTimeRows.current, now.page === 'inbox' ? (now.thread ?? null) : null);
  };
  const soundDialogDue = latest !== null && settings?.sound?.dialog_due === true && lineArms('sound');
  // Not during the tour: one-time dialogs never open over it (they wait for its end).
  const soundDialogBlocked = updateDialog !== null || restarting || route.page === 'tour';
  useEffect(() => {
    if (!soundDialogDue || soundDialogBlocked || soundDialogAsked.current) return;
    let cancelled = false;
    const timer = setInterval(() => {
      if (cancelled || soundDialogAsked.current || replyInProgress() || openQuestionHere()) return;
      soundDialogAsked.current = true;
      clearInterval(timer);
      inboxApi
        .claimSoundDialog()
        .then((answer) => {
          setSettings((current) => (current ? { ...current, sound: answer.sound } : current));
          if (answer.show && !cancelled) setSoundDialog('open');
        })
        .catch(() => {})
        .finally(() => setSoundClaimed(true));
    }, 700);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [soundDialogDue, soundDialogBlocked]);

  // The one-time agent-note dialog (the approved "inbox-agent-note-dialog"
  // design): asks about each agent that can take a note and was never asked.
  // Decided once per load, once the agents are read (the run that opened the
  // window has finished connecting) and the list has loaded; after the sound
  // dialog, and never on a load that showed it. On the owner's other devices too
  // (owner ruling 2026-11-11; Settings → Agents asks the same thing), never while an update
  // dialog is open or a reply is being typed, and it waits while Settings is open.
  const soundSettled = settings !== null && (!(settings.sound?.dialog_due === true && lineArms('sound')) || soundClaimed);
  const agentNoteOpen = typeof agentNote === 'object';
  // The notification lines (the ask, "tab slept") wait for the sound claim. The list's line is placed with the rows
  // (listLinePlace.ts), not after the note dialog's decision (a second agents read, seconds later): that dialog may be
  // open over it, never opening while the browser's prompt is out (askingBrowser). The first-run screen's ask still
  // waits for the decision and the dialog's close. A load that showed the sound dialog keeps them for the next load:
  // that dialog already said what notifications need. After the note dialog closes the lines are there.
  const askLinesFree = soundSettled && soundDialog === 'none';

  // The list on screen catches up as the route changes (the layout effect above), not here.
  const go = (next: Route) => writeRoute(next);
  /** Back to the screen under this one (closeTo): a thread's list, a file's thread. */
  const close = (next: Route) => closeTo(next);

  const openSearch = (opener?: HTMLElement | null) => {
    // Not over the tour’s cards (steps 1 to 10): search shows the person's own threads, which the tour keeps out of sight.
    if (routeRef.current.page === 'tour' && (routeRef.current.step ?? 1) < TOUR_STEPS) return;
    searchOpener.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSearchMounted(true);
    setSearchOpen(true);
  };
  const openSearchRef = useRef(openSearch);
  openSearchRef.current = openSearch;
  // ⌘K / Ctrl+K opens search: the Inbox's one shortcut, an owner exception (approval amendment 2026-10-14;
  // search/searchShortcut.ts). Capture phase, so it also reaches the open palette, whose keys stop at its dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onOpenSearchKey(event, (opener) => openSearchRef.current(opener));
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const closeSearch = (reason: 'dismissed' | 'opened') => {
    setSearchOpen(false);
    if (reason !== 'dismissed') return;
    // Focus back to what opened it, else the Search entry on screen (a phone's sheet has closed).
    const opener = searchOpener.current;
    searchOpener.current = null;
    requestAnimationFrame(() => {
      if (opener && opener.isConnected && opener.getClientRects().length > 0) opener.focus();
      else focusFirst(['[data-open-search]']);
    });
  };
  const openSearchResult = (hash: string, land: SearchLanding | null) => {
    searchLanding.current = land;
    const now = routeRef.current;
    const next = routeOf(hash);
    // As a row click does (openRow): searched from a project's list, the list stays that project's.
    if (now.page === 'inbox' && next.page === 'inbox' && next.thread) next.project = now.project;
    // Landing in the thread already open (nothing beside it) replaces the entry: once `msg=` drops,
    // a new one would equal the last and the first Back would do nothing.
    const sameThread = now.page === 'inbox' && !!now.thread && now.thread === next.thread && !now.file && !now.guide;
    // Otherwise a new history entry: Back returns to where the search started (on a phone, the list).
    writeRoute(next, sameThread ? { replace: true } : {});
    focusAfterOpen();
  };
  // ── Compose: a new message to a connected agent (compose/ComposeDialog.tsx) ──
  // The Launch tip (compose/launchTip.ts, its claim data/actions/launchTip.ts). A plain New message that never
  // reached the tip (To opened first) leaves it for the next one.
  const { spent: launchTipSpent, tip: launchTip } = useLaunchTipClaim();
  const openCompose = (request: ComposeRequest, opener?: HTMLElement | null) => {
    composeOpener.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setCompose(request);
  };
  // A New message pressed while its part is on its way is done again after a reload onto a new build (newBuild.ts).
  useEffect(() => {
    if (!compose || ComposeDialog.part.isLoaded()) return;
    return holdPress('compose', compose);
  }, [compose]);
  useEffect(() => {
    const again = takePress<ComposeRequest>('compose');
    if (again) openCompose(again);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the window starts
  }, []);
  // A failed clone's Change the URL (E5, from its run line): New message with the URL in the folder menu's filter.
  useEffect(() => {
    const onClone = (event: Event) => {
      const detail = (event as CustomEvent<ComposeCloneRequest>).detail;
      if (!detail?.url) return;
      composeOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setCompose({ clone: detail, body: detail.body });
    };
    window.addEventListener(COMPOSE_CLONE_EVENT, onClone);
    return () => window.removeEventListener(COMPOSE_CLONE_EVENT, onClone);
  }, []);
  /**
   * The draft after this one in the Drafts list (else the one before), for
   * focus once it leaves the list: sent, deleted or discarded.
   */
  const draftNeighbour = (draftId: string): string | null => {
    const list = drafts ?? [];
    const index = list.findIndex((d) => d.id === draftId);
    if (index < 0) return null;
    return (list[index + 1] ?? list[index - 1])?.id ?? null;
  };
  /**
   * Focus somewhere real once what had it is gone: the draft row named, else
   * the Drafts heading, else a New message button. Never left on the page.
   */
  const focusFallback = (draftId: string | null) => {
    // The Drafts page is the page on screen when it has these; the New message
    // buttons are several (sidebar, a phone's list header), so the shown one.
    const row = draftId ? document.querySelector<HTMLElement>(`[data-draft-id="${CSS.escape(draftId)}"] .ib-draft-open`) : null;
    if (row) return row.focus();
    const heading = document.querySelector<HTMLElement>('[data-drafts-page] h1');
    if (heading) return heading.focus();
    for (const button of document.querySelectorAll<HTMLElement>('[data-open-compose]')) {
      button.focus();
      if (document.activeElement === button) return;
    }
  };
  // Runs after the render that closed compose or dropped a draft row, so the DOM is the new one.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || compose) return;
    pendingFocus.current = null;
    const { opener, next } = pending;
    // A hidden opener (a closed phone sheet) does not take focus; then the fallback.
    if (opener?.isConnected) opener.focus();
    if (opener && document.activeElement === opener) return;
    focusFallback(next);
  });
  /** Close compose; focus goes back to what opened it, or, when that is gone (a draft row), `focusFallback(next)`. */
  const closeCompose = (next: string | null = null) => {
    setCompose(null);
    // After the render that closes it (and drops a sent draft's row): see the effect below.
    pendingFocus.current = { opener: composeOpener.current, next };
    composeOpener.current = null;
  };
  const composeSent = (sent: ComposeSent) => {
    // A draft sent leaves the list now; focus goes to the next one.
    const next = sent.draftId ? draftNeighbour(sent.draftId) : null;
    if (sent.draftId) setDrafts((current) => current.filter((d) => d.id !== sent.draftId));
    closeCompose(next);
    // The list holds still, a thread open or none (a write never brings in what waits behind "N new"; approval
    // "inbox-list-view", R7), but the thread the person just started is their own action: it goes into Sent now
    // (held.ts addOwnThreads), the other rows sliding to make room, never behind "N new".
    const at = routeRef.current;
    because('own-act'); void refreshList(false).then((next) => {
      if (!next) return;
      // The new row may only be drawn by this read: the light starts in the commit that carries it. A person who went elsewhere meanwhile gets none.
      const cur = routeRef.current;
      const stayed = cur.page === at.page && cur.project === at.project && cur.thread === at.thread;
      if (stayed) setSentLight({ thread: sent.threadId });
      armSlide();
      const groups = listGroups(next);
      setShown((current) => (current === null ? groups : addOwnThreads(current, groups, [sent.threadId])));
    });
    if (sent.draftId) void refreshDrafts();
    if (!sent.coordinator) showToast(
      {
        icon: 'check',
        // A launch (New <agent> session) starts the agent; its thread's run line says the rest.
        lead: sent.launched ? `Starting ${hostLabel(sent.host, sent.runtime)}` : `Sent to ${hostLabel(sent.host, sent.runtime)}`,
        // The thread's own line says Queued / Sending / Delivered. A long project name is cut on screen (Toast.tsx), never in speech.
        detail: `in ${sent.projectName}`,
        speech: sent.launched
          ? `Starting ${hostLabel(sent.host, sent.runtime)} in ${sent.projectName}. Your message is its first turn.`
          : `Sent to ${hostLabel(sent.host, sent.runtime)} in ${sent.projectName}. It takes it as its next turn.`,
        action: { label: 'Open', onPress: () => {
          dismissToast();
          go({ page: 'inbox', project: routeRef.current.page === 'inbox' ? routeRef.current.project : null, thread: sent.threadId });
        } },
      },
      7000,
    );
  };
  /** "Send to that thread": compose's message went into the open thread that had the typed name; that thread opens. */
  const composeJoined = (joined: ComposeJoined) => {
    if (joined.draftId) setDrafts((current) => current.filter((d) => d.id !== joined.draftId));
    closeCompose(joined.draftId ? draftNeighbour(joined.draftId) : null);
    because('own-act'); void refreshList(false);
    if (joined.draftId) void refreshDrafts();
    go({ page: 'inbox', project: routeRef.current.page === 'inbox' ? routeRef.current.project : null, thread: joined.threadId });
    showToast({ icon: 'check', lead: `Sent to ${joined.agent}`, detail: `in ${joined.threadName}`, speech: `Sent to ${joined.agent} in the thread ${joined.threadName}.` }, 5000);
  };
  /**
   * Remote launch: a new session for a linked machine waits in this Inbox's outbox (the machine is asleep, or slow to
   * answer). Compose has closed; the toast says it starts when that machine is back, and Cancel takes it back while it
   * has not left (`POST /api/inbox/outbox/:key/cancel`) and puts its words back in Drafts.
   */
  const composeHeld = (held: ComposeHeld) => {
    if (held.draftId) setDrafts((current) => current.filter((d) => d.id !== held.draftId));
    closeCompose(held.draftId ? draftNeighbour(held.draftId) : null);
    if (held.draftId) void refreshDrafts();
    const { toast: heldToast, ms } = heldLaunchToast(held, showToast, dismissToast, () => void refreshDrafts());
    showToast(heldToast, ms);
  };
  const lastSentRef = useRef(lastSent);
  const rememberSent = (session: string) => {
    lastSentRef.current = session;
    setLastSent(session);
    storage.setItem(COMPOSE_LAST_COOKIE, session);
  };
  const composeSaved = (draft: DraftView) => {
    // What opened compose: a reopened draft hands focus back to it when it closes again.
    const opener = composeOpener.current;
    closeCompose();
    setDrafts((current) => [draft, ...current.filter((d) => d.id !== draft.id)]);
    void refreshDrafts();
    showToast({
      icon: 'check',
      lead: 'Draft saved',
      // Closing compose keeps what was written (approval "inbox-compose-escape-keeps"): Reopen brings it back as it
      // was. One line on a phone too (design record "inbox-toasts-break-fixes").
      detail: 'It never sends itself',
      speech: 'Draft saved. It waits under Drafts and never sends itself.',
      action: { label: 'Reopen', onPress: () => {
        dismissToast();
        openCompose({ draft }, opener?.isConnected ? opener : null);
      } },
    });
  };
  /** Delete a draft, with Undo: the window re-creates it from what it still holds (no soft delete on the server). */
  const deleteDraft = async (draft: DraftView, alreadyDeleted = false) => {
    const next = draftNeighbour(draft.id);
    const hadFocus = document.activeElement instanceof HTMLElement && !!document.activeElement.closest(`[data-draft-id="${CSS.escape(draft.id)}"]`);
    if (!alreadyDeleted) {
      try {
        await inboxApi.deleteDraft(draft.id);
      } catch (cause) {
        showToast(errorToast(cause, 'The draft was not deleted.'));
        return;
      }
    }
    setDrafts(draftThrownAway(draft.id));
    // The row held focus (its delete button): the next row takes it.
    if (hadFocus) pendingFocus.current = { opener: null, next };
    void refreshDrafts();
    showToast({
      icon: 'check',
      lead: 'Draft deleted',
      onUndo: () => {
        dismissToast();
        void inboxApi
          // Everything the draft kept: its typed thread name and the Board card it was started for (Create thread).
          .saveDraft(draft.id, {
            body: draft.body,
            to: draft.to,
            project: draft.project,
            files: draft.files.map((f) => f.upload_id),
            base: null,
            ...(draft.thread_name ? { thread_name: draft.thread_name } : {}),
            ...(draft.card ? { card: draft.card } : {}),
          })
          .then(() => refreshDrafts())
          .then(() => say('Draft restored.'))
          .catch(() => showToast({ icon: 'warn', lead: 'The draft could not be restored.', wrap: true }));
      },
    });
  };
  // "New review…" is offered with Code review on (as `pullsShown` below). A dependency, not a ref: the palette's
  // Actions are worked out when its words are answered, and the settings can land after that (⌘K just after a
  // load), so the actions must change with them or "review" never offers New review… until the words change.
  const paletteActions = usePaletteActions(searchOpen, lastSentRef, codeReviewOn);

  /** The thread landed on the message `msg=` named: drop it from the hash, so a reload does not jump again. */
  const landed = () => {
    searchLanding.current = null;
    decideLanding.current = null;
    if (routeRef.current.msg) writeRoute({ ...routeRef.current, msg: null }, { replace: true });
  };

  // A phone shows one screen at a time (phone.ts, inbox.css), and its keyboard shrinks the window.
  const phone = usePhone();
  useEffect(() => (phone ? trackKeyboard() : undefined), [phone]);
  // A ⌘V with focus on something that takes no text (a question's choice, the page) goes to the text
  // field the person was writing in: dictation apps paste with a synthetic ⌘V (pasteTarget.ts).
  useEffect(() => installPasteFollowsField(), []);
  // ...and the page inserts that plain-text paste itself: Chrome 155-156 on macOS drops dictated
  // (synthetic ⌘V) text otherwise. Remove once Chrome 157 is stable (pasteInsert.ts).
  useEffect(() => installPlainTextPaste(), []);
  // A window too narrow for two panes (an iPad in portrait, a narrow desktop window): the pane on top covers the one under it (stack.ts).
  // The docked sidebar folded on screen for room, the person's choice unchanged (‹ Inbox from a file, leaving full screen, Open to the side): panes/sidebarHold.ts.
  const { held: sidebarHeld, setHeld: setSidebarHeld, holdIfTight: holdSidebarIfTight } = useSidebarHold(rootRef, routeRef, route, windowPanes.columns, sidebarOpen, phone);
  // The thread in full screen (a click on the list column's edge, or Enter on it; a thread's own tab opens in it, threadTab.ts): the sidebar and the
  // list hide, without writing the person's sidebar choice. A reading mode: it stays on when the person opens another thread (search, a notification,
  // a pin), and ends when no thread is open, with "‹ Inbox", Escape or ⌘B. A stacked window never counts as full screen (`full` below), so widening it returns to it.
  const [threadFull, setThreadFull] = useThreadTabFull(route.thread ?? null);
  useEffect(() => {
    if (!route.thread) setThreadFull(false);
  }, [route.thread]);
  sidebarHeldNow.current = sidebarHeld;
  // Full screen changes the sidebar's and the list's room without a route change: measured again too. Several thread
  // panes give way to one before the list is covered (panes/layoutRoom.ts), so only one thread's room counts here.
  const stack = useStack(rootRef, phone, [hashOf(route), sidebarOpen, sidebarHeld, threadFull]);
  // The thread panel view (threadPanel.ts): the list stays at its short width and the thread's pane stays drawn with
  // no thread open. Off by default, and never on a phone or in a window that stacks.
  const [threadPanelOn, setThreadPanelOn] = useThreadPanel();
  const panelView = threadPanelShows(threadPanelOn, { phone, stacked: stack.thread });
  useLayoutEffect(() => {
    covering.thread = stack.thread;
  }, [stack.thread]);

  const openRow = (row: Pick<InboxListRow, 'thread_id'>) => go({ page: 'inbox', project: route.project, machine: route.machine, agent: route.agent, tag: route.tag, thread: row.thread_id });

  const patchQuestions = (messageId: string, questions: InboxQuestion[], stateKept = false) => {
    ownSaves.saved(questions);
    if (!stateKept) pickSaves.current.textOnly = false;
    // Into the held thread (a pick's save put them there already: data/actions/picks.ts; an action item's did not).
    keepSavedQuestions(queryClient, messageId, questions);
  };

  /**
   * The questions the open thread is saving answers to (a card saves on every
   * change). Each save's answer already brought its questions, so what the
   * reads show waits for the last one: one read for the lot. Only the records
   * of those questions wait, and only while the pane is open, so a save that
   * never answers holds back nothing else; any other record is read as it comes.
   * `paneClosed` only ends the hold: nothing landed, and a read here would put
   * the list on screen ahead of the close's own settle (settle.ts).
   */
  const onPickSaves = useCallback((saving: ReadonlySet<string>, paneClosed = false, threadId: string | null = null) => {
    pickSaves.current.saving = saving;
    if (saving.size > 0) return;
    // While a thread is open the person's own writes never reorder the list
    // (owner ruling 2026-10-11): each row shows its new state in place, and
    // the list catches up when the thread closes (settle.ts).
    // With none open the same (approval "inbox-list-view", R7): a save shows on its row in place and never brings in
    // what waits behind "N new".
    const held = pickSaves.current.held;
    pickSaves.current.held = [];
    // Only words typed in answers changed in this run: no list, decisions or drafts read for it. The Drafts page shows
    // the words, so it reads as before. Decision mode's cards draw from the thread held here, which the saves updated.
    const quiet = pickSaves.current.textOnly && !paneClosed && routeRef.current.page !== 'drafts';
    pickSaves.current.textOnly = true;
    if (!pickSaves.current.owed) {
      // The records of these saves are still to come: read now what they will owe, so they owe nothing then.
      if (quiet) ownSaves.readsStarted();
      else if (!paneClosed) pickSaves.current.readOwn(shownReads.ownOpen(threadId));
      return;
    }
    pickSaves.current.owed = false;
    // The held records' read starts now and reads the list: it is this list read too.
    if (paneClosed) pickSaves.current.read();
    else pickSaves.current.readHeld(held, quiet);
  }, [refreshList]);

  /**
   * The list and the open thread read again after the person's own write. The list never adopts (approval
   * "inbox-list-view", R7: a hover Mark read with nothing open used to bring in everything behind "N new" and slide
   * another row under the pointer): every row shows its own state in place (held.ts `refreshHeldRows`), and the rows
   * written (`written`) take the server's row in place even where an agent's message there waits behind "N new", so
   * the write always shows. A written row the list on screen lost (Undo of an Archive after the list settled
   * without it) goes back in at its place (held.ts `addOwnThreads`), never behind "N new". Agent activity anywhere
   * else keeps waiting for Show.
   */
  const afterWrite = async (written: readonly string[] = []) => {
    if (shownReads.shown().length > 0) await shownReads.all();
    because('own-act'); const next = await refreshList(false);
    if (!next || written.length === 0) return;
    const groups = listGroups(next);
    const rows = new Map(groups.flatMap((section) => section.threads).map((row) => [row.thread_id, row] as const));
    const fresh = written.flatMap((id) => rows.get(id) ?? []);
    if (fresh.length > 0) setShown((current) => (current ? addOwnThreads(fresh.reduce(replaceHeldRow, current), groups, written) : current));
  };

  const rowOf = (threadId: string): InboxListRow | undefined =>
    (latestRef.current ? listGroups(latestRef.current) : []).flatMap((section) => section.threads).find((row) => row.thread_id === threadId);

  const say = useCallback((text: string) => {
    setSaid('');
    setTimeout(() => setSaid(text), 30);
  }, []);
  // The live region says "Reconnecting…" once when the stream dies, never its return, and not again within
  // RECONNECT_SAY_GAP_MS (a network that comes and goes would say it over and over).
  useEffect(() => {
    if (!streamDead) {
      // Live again: the region drops the words, saying nothing new (a screen reader that reads it later finds no stale state).
      setSaid((current) => (current === 'Reconnecting…' ? '' : current));
      return;
    }
    const at = reconnectSaidAt.current;
    if (at !== null && Date.now() - at < RECONNECT_SAY_GAP_MS) return;
    reconnectSaidAt.current = Date.now();
    say('Reconnecting…');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `say` is a fresh closure each render; only the change matters.
  }, [streamDead]);
  // The stale page notice is said as it shows (again after a dismiss), never as it goes.
  useEffect(() => {
    if (stalePage.inbox && !restarting) say(`Inbox updated to ${stalePage.inbox}. Reload the page to use it.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `say` is a fresh closure each render; only the change matters.
  }, [stalePage.inbox]);
  /**
   * Click Inbox to refresh (app/useRefreshInbox.ts): the press takes what the window holds, as Show does; the read
   * behind it brings what a page reload would and nothing more (no look is recorded, so the rows' New stay as the
   * server says). `closeThread`: the sidebar's row with a thread open closes the thread as well.
   */
  const refreshPress = (scope: string | null, closeThread: boolean) => {
    const held = latestRef.current;
    const open = routeRef.current.thread;
    const closed = closeThread && open ? { threadId: open, asOf: rowOf(open) ?? null } : null;
    if (closeThread) {
      refreshPending.current = true;
      go({ page: 'inbox', project: scope, thread: null });
    }
    cancelSettle();
    closing.current = null;
    // After a key, focus stays where it is (the row or title pressed); Show's own focus move is not wanted here.
    focusAfterShow.current = false;
    listOrder.current = listRowOrder(listBody(rootRef.current));
    landing.pressed(held !== null);
    if (!held) return;
    // Closing: the rows take their wide shape in this same draw, so there is no slide to play.
    adoptGroups(listGroups(held), closeThread ? null : open, { slide: !closeThread, light: true });
    if (closed) lateLook.settled(closed, listGroups(held));
  };
  /** The last press, for its timings (perfMarks.ts). A read belongs to the press that started it. */
  const refreshPressed = useRef<ReturnType<typeof perfRefreshPress>>(null);
  const refreshRead = async (scope: string | null) => {
    const pressed = refreshPressed.current;
    const label = scope ? (projects.find((p) => p.id === scope)?.name ?? 'Project') : 'Inbox';
    because('manual'); const next = await refreshList(true, true, { light: true, keepOpen: true, pressed: landing.drew() });
    if (!next) {
      say(`${label} could not refresh`);
      return;
    }
    perfUntilNextFrame('refresh-read', pressed, { rows: next.sections.reduce((n, section) => n + section.threads.length, 0) });
    void refreshDrafts();
    void refreshSettings();
    void shownReads.all();
    say(`${label} refreshed`);
  };
  const { refreshInbox, refreshSpin } = useRefreshInbox({
    press: (scope, closeThread) => {
      refreshPressed.current = perfRefreshPress();
      refreshPress(scope, closeThread);
      perfUntilNextFrame('refresh', refreshPressed.current);
    },
    read: refreshRead,
  });
  const dismissToast = useCallback(() => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = null;
    toastLeft.current = null;
    setToast(null);
  }, []);
  /** The window's one toast: a new one replaces the last, so two never stack. */
  const armToastTimer = (ms: number) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastDeadline.current = Date.now() + ms;
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, ms);
  };
  const showToast = (next: Omit<InboxToastModel, 'id'>, ms = MARK_READ_UNDO_MS) => {
    // An unseen toast (a reaction's Undo for `Z`) never takes the place of one on screen (an error, another Undo): the
    // live region still says it.
    if (next.hidden && toastNow.current && !toastNow.current.hidden) {
      say(toastSpeech(next, isTouchPhone()));
      return;
    }
    toastLeft.current = null;
    const model = { ...next, id: Date.now() };
    toastNow.current = model;
    setToast(model);
    // A narrow desktop window (the phone layout, a mouse and keys) keeps Z, so it hears "Press Z to undo".
    say(toastSpeech(next, isTouchPhone()));
    armToastTimer(ms);
  };
  const hiddenInList = useHiddenInList(afterWrite, showToast);
  /** A swipe in progress pauses the toast's timer; a spring-back resumes it (at least 1.5 s more, so it never vanishes on release). */
  const holdToast = useCallback((held: boolean) => {
    if (held) {
      if (!toastTimer.current) return;
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
      toastLeft.current = Math.max(0, toastDeadline.current - Date.now());
      return;
    }
    if (toastLeft.current === null) return;
    const left = toastLeft.current;
    toastLeft.current = null;
    armToastTimer(Math.max(left, 1500));
    // armToastTimer reads only refs and setToast, so the first render's copy serves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /**
   * A write that failed: the Inbox's own words, or plain ones (toastError.ts); what to do always shows whole. A write
   * held for another machine (linked machines) did not fail: it waits in this Inbox's outbox and applies when that
   * machine takes it, and says so, without the warning.
   */
  const showError = (cause: unknown) => showToast(errorToast(cause, 'The thread did not change.'));
  // A pin held for a linked machine says so with the clock, as a held star does; one refused is taken back and says why.
  useEffect(() => { const held = sayArtifactPin((cause) => showToast(errorToast(cause, 'The pin did not change.', { gone: 'This file is no longer in its thread. The pin did not change.', plain: true }))); const marks = sayArtifactMarks((toast) => showToast(toast), (cause, words) => showToast(errorToast(cause, words?.fallback ?? 'The thread did not change.', { gone: words?.gone, plain: true }))); return () => (held(), marks()); });
  // A tray change the server refused (approval "inbox-reaction-tray"): already taken back on screen; the toast says why.
  useEffect(() => {
    onSavedReactionsFailed((cause) => showToast(errorToast(cause, 'Your saved emoji did not change.')));
    return () => onSavedReactionsFailed(null);
  });
  // A linked machine's agent's face that waits for that machine, or that it refused (agents/agentFaces.ts).
  useEffect(() => {
    onAgentFaceRefused((cause, fallback) => showToast(errorToast(cause, fallback ?? 'The picture did not change.')));
    return () => onAgentFaceRefused(null);
  });
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  /**
   * Send now from a list row (approval "inbox-busy-agent-reply"): the reply
   * waiting on a busy agent goes into its running turn now, as the thread's
   * Send now does. No toast: the row's tick and badge say it.
   */
  const sendNowFromRow = async (row: InboxListRow) => {
    const id = row.delivery?.message_id;
    if (!id) return;
    try {
      await inboxApi.sendNow(id);
    } catch (cause) {
      showError(cause);
      return;
    }
    await afterWrite([row.thread_id]);
    say('Sending it now.');
  };

  /**
   * The looks this tab sent on the thread and the server has not taken yet,
   * waited for (never longer than MARK_READ_LOOK_WAIT_MS), so Mark read and
   * Mark unread decide on the state the look gives the thread whenever they
   * are pressed. Undefined: none was on its way.
   */
  const awaitLooks = async (threadId: string): Promise<Set<Promise<unknown>> | undefined> => {
    const looks = looksInFlight.current.get(threadId);
    if (!looks) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(looks), new Promise<void>((done) => (timer = setTimeout(done, MARK_READ_LOOK_WAIT_MS)))]);
    clearTimeout(timer);
    return looks;
  };

  /**
   * The warning before a Mark read that sets questions aside (the owner's ask, 2026-11-10; markRead.ts
   * `confirmSetAside`, components/MarkReadWarning.tsx). Resolves true to go on. A second ask while one is up cancels
   * the first, so no Mark read waits forever.
   */
  const askingSetAside = useRef<((answer: SetAsideAnswer) => void) | null>(null);
  const warnSetAside = (count: SetAsideCount, bulk: boolean): Promise<boolean> =>
    confirmSetAside(
      count,
      // On by default on the server; absent (settings not read yet, an older Inbox): no warning.
      settings?.mark_read_warning?.on === true,
      (asked) =>
        new Promise<SetAsideAnswer>((resolve) => {
          askingSetAside.current?.({ go: false });
          const answer = (value: SetAsideAnswer) => {
            if (askingSetAside.current === answer) askingSetAside.current = null;
            resolve(value);
          };
          askingSetAside.current = answer;
          setReadWarning({ count: asked, bulk, answer });
        }),
      () => void toggleMarkReadWarning(false),
    );

  /**
   * Mark read, or move it back (the pressed button, `E` again, Undo). The
   * thread leaves the top for Quiet with its waiting questions closed; Undo
   * reopens them as they were. An agent stopped or held up on it makes the
   * toast a warning with Reply. `drawnBefore` (the Undo): the list as drawn
   * when Mark read was pressed; a settle that moved the row since (into folded
   * Quiet) is undone for it, so it comes back where it was (held.ts
   * `putReadRowBack`).
   */
  const markRead = async (threadId: string, read: boolean, drawnBefore: InboxListSection[] | null = null) => {
    // Move back pressed while the Mark read it undoes is still on its way: after it, never before.
    if (!read) await rowWrites.pendingRead(threadId);
    const listAtPress = read ? shownRef.current : null;
    // Mark read is drawn now (rowActions.ts), even while a look on its way is waited for below; Move back waits for
    // its answer. A press that turns out to write nothing takes the drawn row away again. One the warning will ask
    // about is drawn only once the person goes on (never read behind the question; Cancel leaves it as it was).
    const drawnRow = read ? shownRowOf(shownRef.current, threadId) : null;
    let drawing: RowDrawing | null = null;
    const unpatch = () => drawing?.done();
    const undraw = () => {
      if (!drawing) return;
      drawing.failed();
      if (drawnRow) setShown((current) => (current ? replaceHeldRow(current, drawnRow) : current));
    };
    const draw = () => {
      if (drawing) return;
      const patch = readRowPatch(new Date().toISOString());
      drawing = rowWrites.draw(threadId, { patch });
      setShown((current) => (current ? patchShownRow(current, threadId, patch) : current));
    };
    if (read && !warnsBeforeRead(setAsideOf(rowOf(threadId), thread?.thread_id === threadId ? thread : null), settings?.mark_read_warning?.on === true)) draw();
    // A look this tab sent and the server has not taken yet: decide on what it gives (a seen update held in New
    // moves locally), whether Mark read came before the look landed or after. Never longer than
    // MARK_READ_LOOK_WAIT_MS: a look that stalls leaves the thread New on the server, so Mark read writes.
    const looks = read ? await awaitLooks(threadId) : undefined;
    const before = rowOf(threadId);
    if (read && before) {
      const drawn = drawnSection(listAtPress, threadId);
      if (seenHeldInNew(before, drawn)) {
        undraw();
        // Not the row as it was at the press: that can predate the look, bold.
        setShown((current) => (current ? replaceHeldRow(current, before) : current));
        return seenStaysPut(before);
      }
      // Once the look landed nothing waits here any more (the thread closed and the list settled, say).
      if (looks && !canToggleRead(before, drawn)) {
        undraw();
        return;
      }
    }
    // Questions this Mark read would close unanswered (and tell the agent about): the warning asks first; Cancel: false.
    if (read && !(await warnSetAside(setAsideOf(before, thread?.thread_id === threadId ? thread : null), false))) return (undraw(), false);
    if (read) draw();
    // The list holds still, a thread open or not (approval "inbox-list-view", R7): the row stays where it is, not
    // bold, and moves to Quiet when the list next settles.
    const open = routeRef.current.thread;
    const place = threadId === open ? 'open' : 'held';
    try {
      await inboxApi.markRead(threadId, read);
    } catch (cause) {
      if (read) undraw();
      showError(cause);
      return;
    }
    if (read) void afterWrite([threadId]).finally(unpatch);
    else await afterWrite([threadId]);
    if (!read) {
      const now = rowOf(threadId);
      if (drawnBefore && now && shownRef.current && putReadRowBack(shownRef.current, drawnBefore, now)) {
        armSlide();
        setShown((current) => (current ? (putReadRowBack(current, drawnBefore, now) ?? current) : current));
      }
      dismissToast();
      // The row has not left its place, so it has nowhere to come back from.
      say('Moved back.');
      return;
    }
    if (!before) return;
    const { warn, ...copy } = markReadToast(before, place);
    // A Mark read that stood (its look taken back) only got its look back: Undo takes the look alone (takeLookBack), said as Mark unread's toast.
    const stood = (before.read_at ?? null) !== null;
    showToast({
      ...copy,
      icon: warn ? 'warn' : 'check',
      onUndo: () => {
        // Mark read ended the snooze: its Undo puts that back too.
        const restoring = restoreSnooze(threadId, before.snoozed);
        if (!stood) return void restoring.then(() => markRead(threadId, false, listAtPress));
        dismissToast();
        void restoring.then(() => takeLookBack(threadId)).then(() => afterWrite([threadId]).then(() => say(toastSpeech(markUnreadToast(before), isTouchPhone()))), showError);
      },
      ...(warn
        ? {
            onReply: () => {
              void (async () => {
                await markRead(threadId, false, listAtPress);
                if (routeRef.current.thread !== threadId) go({ page: 'inbox', project: routeRef.current.project, machine: routeRef.current.machine, agent: routeRef.current.agent, tag: routeRef.current.tag, thread: threadId });
                setReplyFor(threadId);
              })();
            },
          }
        : {}),
    });
  };

  /**
   * Mark read on a seen update the list still holds in New (markRead.ts `seenHeldInNew`): the thread is
   * already Quiet on the server and its row already reads as read, so nothing is written, nothing moves and there is
   * nothing to undo. The toast names it, as any row's Mark read does.
   */
  const seenStaysPut = (row: InboxListRow) => {
    const { lead, detail } = markReadToast(row, 'held');
    showToast({ lead, detail, icon: 'check' });
  };

  /**
   * Mark unread (the owner's ask, 2026-10-31; markRead.ts `canMarkUnread`): the latest agent message is new again: the
   * row is bold in New (or, with questions waiting, in their group), as if never opened; on a thread marked read the
   * Mark read ends too (store.markUnread). From the open thread the thread closes, as a mail app's Mark unread does:
   * left open, its next look would read it again. Writes and Undo: undoMarkUnread.ts. When the server wrote nothing (a
   * stale row: an agent wrote there behind "N new") the row on screen takes the server's row in place, bold with Mark
   * read: no toast, nothing to undo, and no dead click left behind.
   */
  const markUnread = async (threadId: string) => {
    // The row and the header read as looked at from the moment the look goes out (`looking`), so Mark unread can come
    // first: the server would find the message new still and write nothing, and the look landing after would read
    // the thread again.
    await awaitLooks(threadId);
    await rowWrites.pendingRead(threadId); // A Mark read on its way goes first, or it would land after and stand.
    const before = rowOf(threadId);
    const wasRead = (before?.read_at ?? null) !== null;
    let written: Awaited<ReturnType<typeof inboxApi.markUnread>>;
    // Taken before the write: a look that lands while the write is on its way counts too.
    const looksBefore = looksInFlight.current.get(threadId);
    try {
      written = await markUnreadWrite(threadId, wasRead);
      // The look was slower than the wait (a slow network, a linked machine), so the server had nothing to make
      // unread yet: once the look lands, try once more, or the click is lost and the look reads the thread anyway.
      const slowLooks = written.wrote ? undefined : (looksInFlight.current.get(threadId) ?? looksBefore);
      if (slowLooks) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(slowLooks), new Promise<void>((done) => (timer = setTimeout(done, MARK_UNREAD_RETRY_WAIT_MS)))]);
        clearTimeout(timer);
        const stalled = looksInFlight.current.has(threadId);
        written = await markUnreadWrite(threadId, wasRead);
        if (!written.wrote && stalled) {
          await afterWrite();
          showToast({ lead: 'Not marked unread', detail: 'This thread’s read has not reached the Inbox yet. Try again in a moment.', icon: 'warn' });
          return;
        }
      }
    } catch (cause) {
      showError(cause);
      return;
    }
    if (!written.wrote) {
      // Nothing to make unread: the thread is new already. The row and the header show that, not a look.
      stopLooking(threadId);
      await afterWrite();
      // The held list may keep the old row (an agent wrote there: its news waits behind "N new"): show the server's
      // row in its place, bold with Mark read, so the click is not offered again for nothing.
      const now = rowOf(threadId) ?? written.thread;
      setShown((current) => (current ? replaceHeldRow(current, now) : current));
      say('Already unread.');
      return;
    }
    await afterWrite([threadId]);
    // The open thread closes and the list settles with its row in New (or its questions' group); any other is bold where it is (R7).
    const wasOpen = routeRef.current.thread === threadId;
    if (wasOpen) {
      if (fromCard) backToCard();
      else close({ ...routeRef.current, thread: null, file: null });
    }
    showToast({
      ...markUnreadToast(before ?? { subject: null }),
      icon: 'unread',
      onUndo: () => {
        dismissToast();
        void (async () => {
          try {
            await undoMarkUnread(threadId, written.through_seq, wasRead);
          } catch (cause) {
            showError(cause);
            return;
          }
          await afterWrite([threadId]);
          say('Read again.');
        })();
      },
    });
  };

  const acknowledge = async (threadId: string, messageId: string, on: boolean, agent: string, reaction?: InboxReaction | null, was?: InboxReaction | null) => {
    try {
      await inboxApi.ack(messageId, on, reaction);
    } catch (cause) {
      showToast(ackErrorToast(cause, messageId));
      await afterWrite();
      return;
    }
    await afterWrite([threadId]);
    if (!on) {
      // Only a 👍's own toast goes with it; an error or another Undo on screen stays.
      if (toastNow.current && (toastNow.current.hidden || toastNow.current.icon === 'thumb')) dismissToast();
      say(`${reaction ? reactionSpeech(reaction) : 'Looks good'} taken back.`);
      return;
    }
    if (reaction !== undefined) {
      const words = reaction ? reactionSpeech(reaction) : 'Looks good';
      showToast({
        hidden: true,
        icon: 'thumb',
        lead: words,
        speech: was !== undefined ? `Changed to ${words}.` : `${words}. Goes to ${agent} in 10 seconds.`,
        onUndo:
          was !== undefined
            ? () =>
                void (async () => {
                  try {
                    await inboxApi.ack(messageId, true, was);
                  } catch (cause) {
                    showError(cause);
                    await afterWrite();
                    return;
                  }
                  await afterWrite([threadId]);
                  say(`Back to ${was ? reactionSpeech(was) : 'Looks good'}.`);
                })()
            : () => void acknowledge(threadId, messageId, false, agent, reaction),
      });
      return;
    }
    // Only the open thread's foot offers 👍, so the toast always speaks of that thread.
    showToast({
      icon: 'thumb',
      lead: 'Looks good',
      // One line at 520 px with Undo and its Z for a name up to 40 characters (longer ones are cut, shortAgentName).
      detail: `Goes to ${shortAgentName(agent)} in 10 s`,
      // A phone: the news first and the name last, so a cut with "…" only ever eats the name. "Read" is the phone's word
      // for Marked read, short enough that the news fits whole at 320 px beside Undo and the ×.
      phoneDetail: `Read · Sends in 10 s · ${shortAgentName(agent)}`,
      speech: `Looks good. Goes to ${agent} in 10 seconds.`,
      onUndo: () => void acknowledge(threadId, messageId, false, agent),
    });
  };

  /**
   * An action item's Done, Can't do it or Skip (approval "inbox-action-items-in-reply"):
   * into the reply draft, like a pick, sent only with the person's Send. No
   * toast and no timer; `null` takes it back out of the draft. A note typed
   * under the marked row saves quietly. Resolves the message's action items as
   * saved, or null when it was refused.
   */
  const markAction = async (messageId: string, key: string, mark: ActionMark | null, threadId: string): Promise<InboxQuestion[] | null> => {
    let actions: InboxQuestion[];
    try {
      ({ actions } = await inboxApi.markAction(messageId, key, mark, true));
    } catch (cause) {
      void typedBack(cause, { threadId, messageId }, [mark?.note]);
      // A note typed while the item was sent elsewhere or replaced: the thread redraws it as it is now.
      if (!isMootNoteRefusal(mark, cause)) showError(cause);
      await afterWrite();
      return null;
    }
    await afterWrite();
    if (!mark) say('Taken out of your draft.');
    else if (!mark.quiet) say(`${mark.outcome === 'done' ? 'Done' : mark.outcome === 'skip' ? 'Skipped' : "Can't do it"}. It goes with your reply.`);
    return actions;
  };

  const { snooze, unsnooze, restoreSnooze } = snoozeWrites({ rowOf, threadRow: () => threadRow, showError, showToast, dismissToast, afterWrite, say, armSlide, setShown, shownRef, routeRef, latestRef, listCovered, snoozeMoved, snoozedThisLoad });

  const { setPriority, restorePriority } = priorityWrites({ rowOf, showError, showToast, dismissToast, afterWrite, say, armSlide, setShown, shownRef, routeRef, latestRef, listCovered, sortPriority: () => priorityShown.current && sortedWhole() });
  const closeOpenThread = () => (fromCard ? backToCard() : close({ ...routeRef.current, thread: null, file: null }));
  // Every archive made here: its rows leave the list at once, and the open thread closes (archiveLeave.ts).
  const archiveLeaves = archiveLeave({ shownRef, setShown, armSlide, leaving, routeRef, closeThread: closeOpenThread, panesBeside: () => routeRef.current.page === 'inbox' && paneCount(windowPanes.layout) > 1 });
  const { archive } = archiveWrites({ rowOf, threadRow: () => threadRow, shownRef, routeRef, rowWrites, leave: archiveLeaves, afterWrite, showError, showToast, dismissToast, say, restoreSnooze, restorePriority });
  const bulk = useBulkWrites({ rowOf, rowWrites, setShown, shownRef, latestRef, routeRef, listCovered, armSlide, afterWrite, showToast, dismissToast, say, warnSetAside, restoreSnooze, restorePriority, leave: archiveLeaves, closeThread: closeOpenThread, openThread: (thread) => go({ page: 'inbox', project: null, thread }), outbox }, machines);

  /**
   * Pin a thread to the sidebar, or unpin it (approval "inbox-pinned-threads"),
   * from the row menu, the thread header or the pinned row's menu. A pin is the
   * person's own write and moves no row. Pin says so in the live region only
   * (the row appears in Pinned); Unpin shows the toast "Unpinned · Still in
   * <section>" with Undo, which puts the pin back at its old place.
   */
  const setPin = async (row: Pick<InboxListRow, 'thread_id' | 'subject'>, pinned: boolean) => {
    // Unpin's Undo puts this one thread back where it was, with the time it was first pinned.
    // Its index among its own machine's stars, where the Undo goes.
    const pinsNow = latestRef.current?.pins ?? [];
    const starred = pinsNow.find((pin) => pin.thread_id === row.thread_id);
    const own = starred ? sameMachinePins(pinsNow, starred) : [];
    const index = own.findIndex((pin) => pin.thread_id === row.thread_id);
    const pinnedAt = index >= 0 ? (own[index]!.pinned_at ?? null) : null;
    // Where it still is, from the pinned row (an archived thread has none in the list) or the list.
    const listed = (latestRef.current?.pins ?? []).find((pin) => pin.thread_id === row.thread_id) ?? rowOf(row.thread_id) ?? (threadRow?.thread_id === row.thread_id ? threadRow : null);
    // The star is drawn as pressed (rowActions.ts), its pop waits for the save; the list read after the write brings the Pinned row itself.
    const drawing = rowWrites.draw(row.thread_id, { pin: pinned });
    const unpatch = () => drawing.done();
    try {
      await saveStar(row.thread_id, pinned, () => inboxApi.pin(row.thread_id, pinned));
    } catch (cause) {
      drawing.failed();
      showError(cause);
      return;
    }
    // A new pin is seen: pinning while Pinned is closed opens it (owner's call, direction C).
    if (pinned) setSidebarSectionOpen('pinned', true);
    because('own-act'); await refreshList(false).finally(unpatch);
    const subject = row.subject ?? '(no subject)';
    if (pinned) {
      say(`Starred “${subject}”`);
      return;
    }
    const canUndo = index >= 0 && pinnedAt !== null;
    showToast({
      icon: 'unpin',
      lead: 'Unstarred',
      detail: unpinnedWhere(listed),
      speech: `Unstarred “${subject}”. ${unpinnedWhere(listed)}.`,
      onUndo: canUndo ? () => void restorePin({ thread_id: row.thread_id, index, pinned_at: pinnedAt! }, subject) : undefined,
    });
  };
  /**
   * Unpin's Undo: that one thread pinned again at its old place with its
   * original `pinned_at`. Never a whole remembered order, which would bring
   * back a pin another tab removed meanwhile.
   */
  const restorePin = async (restore: { thread_id: string; index: number; pinned_at: string }, subject: string) => {
    try {
      await saveStar(restore.thread_id, true, () => inboxApi.pinRestore(restore));
    } catch (cause) {
      showError(cause);
      return;
    }
    setSidebarSectionOpen('pinned', true);
    because('own-act'); await refreshList(false);
    dismissToast();
    say(`Starred “${subject}” again.`);
  };
  /**
   * A press on the star a list row shows (the owner, 2026-11-05): Unstar, with what the menus' item does (the toast and
   * `Z`). It opens nothing and marks nothing read. One press at a time per thread: a double click is one unstar.
   */
  const unstarring = useRef(new Set<string>());
  const unstarRow = (row: InboxListRow) => {
    if (unstarring.current.has(row.thread_id)) return;
    unstarring.current.add(row.thread_id);
    void setPin(row, false).finally(() => unstarring.current.delete(row.thread_id));
  };
  /** A pinned row's menu: Unpin, Move up, Move down, Copy link. */
  const pinAction = async (row: InboxListRow, action: PinnedAction, pills = false) => {
    if (action === 'unpin') return void setPin(row, false);
    if (action === 'copy-link') return void rowAction(row, 'copy-link');
    // A move stays among its own machine's stars, and that machine keeps the order.
    const order = sameMachinePins(latestRef.current?.pins ?? [], row).map((pin) => pin.thread_id);
    const next = movePin(order, row.thread_id, action === 'up' ? -1 : 1);
    if (next.every((id, i) => id === order[i])) return;
    try {
      await inboxApi.pinOrder(next);
    } catch (cause) {
      showError(cause);
      return;
    }
    because('own-act'); await refreshList(false);
    // The list's pills run sideways: their menu says Move left and Move right for the same two moves.
    say(pills ? (action === 'up' ? 'Moved left.' : 'Moved right.') : action === 'up' ? 'Moved up.' : 'Moved down.');
  };
  /**
   * A pinned row opens its thread and leaves the list as it is (the project
   * filter and the sections), as a search result does; an archived thread
   * opens as a deep link to it does. The open thread's pinned row does nothing.
   */
  const openPinned = (row: InboxListRow) => {
    const now = routeRef.current;
    if (now.page === 'inbox' && now.thread === row.thread_id) return;
    go({ page: 'inbox', project: now.page === 'inbox' ? now.project : null, thread: row.thread_id });
  };

  /**
   * The row menu's Copy thread (copyMarkdown.ts): the open thread as it is on
   * screen, any other read first (one clipboard item with promised parts, so
   * the write still starts inside the click).
   */
  const copyThreadOf = (row: InboxListRow) => {
    let count = 0;
    const read = thread?.thread_id === row.thread_id ? Promise.resolve(thread) : inboxApi.thread(row.thread_id).then((model) => model.thread);
    const markdown = read.then((open) => {
      count = threadCopyCount(open);
      return threadMarkdown(open);
    });
    void copyMarkdown(markdown).then((ok) =>
      showToast(ok ? { icon: 'check', lead: 'Thread copied', detail: plural(count, 'message') } : { icon: 'warn', lead: "Couldn't copy" }, 4200),
    );
  };
  /**
   * A thread row's right-click menu and its swipe. Copy link and Copy thread ID say so in the window's one toast; Mark
   * read, Mark unread and Archive are the row's hover action and the header's, with their toasts. Mark read, Mark unread
   * and Archive hand back their write (a row's swipe brings an archived row back once it lands).
   */
  const rowAction = (row: InboxListRow, action: RowMenuAction): Promise<boolean | void> | void => {
    if (action === 'pin' || action === 'unpin') return void setPin(row, action === 'pin');
    if (action === 'priority-add' || action === 'priority-remove') return void setPriority(row, action === 'priority-add');
    if (action === 'read') return markRead(row.thread_id, true);
    if (action === 'mark-unread') return markUnread(row.thread_id);
    if (action === 'unsnooze') return void unsnooze(row);
    if (action === 'archive') return archive(row.thread_id, row.thread_id, true);
    if (action === 'unarchive') return archivedHost.unarchive(row);
    if (action === 'hide-pulls') return hiddenInList.hideRow(row.thread_id);
    if (action === 'copy-thread') return void copyThreadOf(row);
    // Rename… (RowMenu.tsx asked for the field): the thread opens, its bar's title a field (thread/ThreadNameField.tsx).
    if (action === 'rename') return void openRow(row);
    copyRowLink(row, action, settings, showToast);
  };

  /**
   * The project menu (design record "inbox-project-menu", approved 2026-10-14): Mark all as read and Archive all on one
   * project, each one batch on the server, with one Undo for the batch (the toast, `Z`). Read rows show their new state
   * in place and take their places when the list next settles (approval "inbox-list-view", R7). Archived rows leave
   * when the server's answer names them (archiveLeave.ts; the ids are the server's), and Undo puts them back where they
   * were. A project left with nothing listed leaves the sidebar (the one the list shows stays until the person leaves it).
   */
  const projectAction = async (projectId: string, action: ProjectAction) => {
    const name = latestRef.current?.projects.find((p) => p.id === projectId)?.name ?? 'the project';
    const before = (latestRef.current?.sections ?? []).flatMap((section) => section.threads).filter((row) => row.project.id === projectId);
    let taken: string[];
    let undo: () => Promise<unknown>;
    /** The batch stopped partway: Undo still covers what it changed, and the toast says the rest did not change. */
    let incomplete: string | null = null;
    let drawnBefore: InboxListSection[] | null = null;
    try {
      if (action === 'read') {
        // The rows Mark all as read takes (single Mark read's rule; never a snoozed one): the warning asks first when it
        // would close questions.
        if (!(await warnSetAside(setAsideCount(before.filter((row) => offersRowMarkRead(row)), { skipSnoozed: true }), true))) return;
        const answer = await inboxApi.markProjectRead(projectId, newBatchId());
        const looked = answer.batch.looked ?? [];
        taken = [...answer.batch.read, ...looked];
        incomplete = answer.error?.message ?? null;
        undo = () => inboxApi.unmarkProjectRead(projectId, answer.batch.read, looked);
      } else {
        drawnBefore = shownRef.current;
        const answer = await inboxApi.archiveProject(projectId, newBatchId());
        taken = [...answer.batch.resolved, ...answer.batch.read];
        incomplete = answer.error?.message ?? null;
        undo = () => inboxApi.unarchiveProject(projectId, answer.batch);
        archiveLeaves.leave(taken);
        archiveLeaves.closeOpen(taken);
      }
    } catch (cause) {
      showToast(errorToast(cause, 'The project did not change.'));
      return;
    }
    await afterWrite(taken);
    archiveLeaves.done(taken);
    if (taken.length === 0) {
      if (incomplete) showToast({ icon: 'warn', lead: `${name} did not change`, detail: incomplete, wrap: true });
      else say(action === 'read' ? `Nothing in ${name} waits on you.` : `Nothing in ${name} to archive.`);
      return;
    }
    const copy = projectBatchToast(action, name, taken.length, before.filter((row) => taken.includes(row.thread_id)));
    showToast({
      ...copy,
      // Stopped partway: the warning, and why, whole (it may wrap); Undo still covers what did apply.
      // The project is on screen (its menu was just used) and in what the live region says.
      ...(incomplete ? { icon: 'warn' as const, detail: incomplete, phoneDetail: undefined, speech: `${copy.lead} in ${name}. ${incomplete}`, wrap: true } : {}),
      onUndo: () => {
        void (async () => {
          archiveLeaves.done(taken);
          try {
            await undo();
          } catch (cause) {
            showToast(errorToast(cause, 'The project did not change.'));
            return;
          }
          archiveLeaves.back(drawnBefore, taken);
          await afterWrite(taken);
          dismissToast();
          say('Moved back.');
        })();
      },
    });
  };

  const { renameProject, renameAgent, setProjectPicture, combineProjects } = projectWrites({ showToast, dismissToast, refreshList, say, latestRef });

  /** The sidebar agent's Delete … session…, asked in place (AgentDeleteDialog): its threads as the list holds them then. */
  const [agentDelete, setAgentDelete] = useState<AgentDeleteAsk | null>(null);
  const askAgentDelete = (agent: AgentDeleteAsk['agent'], machine: string | null) => {
    if (!agent.launch) return;
    setAgentDelete({ agent, machine, threads: agentDeleteThreads(agent, inboxAgentsNow(), machines, windowRows) });
  };
  const { deleteAgent: deleteAgentNow, stopAgent } = agentWrites({ showToast, dismissToast, leave: archiveLeaves, afterWrite, restoreSnooze, say, refreshThread, openThreadId: () => thread?.thread_id ?? null });
  const deleteAgent = (archive: boolean) => {
    setAgentDelete(null);
    return deleteAgentNow(agentDelete, archive);
  };

  // E marks the open thread (or the focused row) read, and again moves it
  // back; Z undoes while the toast is up. Never while typing, never with a
  // modifier (so the reply box keeps its own ⌘Z).
  // An open file (its viewer, the stepping bar, the guard row) and a guided
  // review own the keyboard: E and Z stand down there, and while the sound
  // dialog is up.
  const keysRef = useRef({ markRead, toast, thread, soundDialog, agentNoteOpen: false, feedbackOpen: false });
  keysRef.current = { markRead, toast, thread, soundDialog, agentNoteOpen: typeof agentNote === 'object', feedbackOpen: feedbackOpen !== false };
  /**
   * What E or Z does now, or null when it stands down (the rules: guards.ts
   * for typing, composition and repeat; the rest is the thread's own).
   */
  const threadKeyAction = (event: KeyboardEvent, key: 'e' | 'z' | 'archive'): (() => void) | null => {
    if (event.defaultPrevented || isRepeatKey(event) || isComposingKey(event) || !singleKeysLive()) return null;
    if (keysRef.current.soundDialog === 'open' || keysRef.current.agentNoteOpen || keysRef.current.feedbackOpen || routeRef.current.guide) return null;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target) {
      if (isEditableTarget(target)) return null;
      if (target.closest('dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], iframe, .ib-view, [data-step-guard], .ib-co-dock')) return null;
      if (target === document.body && document.querySelector('.ib-co-dock[data-worker-active]')) return null;
    }
    // Under a dialog (Decide opens over the thread it came from) the letters are the dialog's. After the key's own checks: a page-wide query.
    if (modalOpen()) return null;
    // Words selected in a message: its toolbar takes the letters (a comment starting with them).
    if (selectionToolbarShowing()) return null;
    // With a file open beside the thread, only a key aimed at the thread or the list counts.
    if (routeRef.current.file && !target?.closest('section.ib-pane, .ib-listcol')) return null;
    const { markRead: toggle, toast: current, thread: open } = keysRef.current;
    // Never over the tour: its screens are a replay, and an undo would write to the Inbox underneath.
    if (key === 'z') return routeRef.current.page === 'tour' ? null : (current?.onUndo ?? null);
    if (routeRef.current.page !== 'inbox') return null;
    // A row the keyboard is on wins over the thread open beside the list; a
    // row that merely holds focus (clicked, or put there after a mouse close) does not.
    const rowEl = target?.closest('.ib-listcol [data-row]') ?? null;
    const rowId = rowEl && target && keyboardFocused(target) ? rowEl.getAttribute('data-row') : null;
    if (key === 'archive') {
      // Shift+E (approval "inbox-keyboard-keys-2026-11-07", item 2): Archive, as the menus' item, Z undoing it.
      const to = archiveTarget({ keyRow: rowId, open, routeThread: routeRef.current.thread, resolvedOf: (id) => rowOf(id)?.resolved_at });
      return to ? () => void archive(to.threadId, to.messageId, true) : null;
    }
    const threadId = rowId ?? (open && open.thread_id === routeRef.current.thread ? open.thread_id : null);
    if (!threadId) return null;
    const row = rowOf(threadId);
    if (!row || !canToggleRead(row, drawnSection(shownRef.current, threadId))) return null;
    return () => void toggle(threadId, !(row.read_at ?? null));
  };
  const threadKey = useRef<(() => void) | null>(null);
  /**
   * J / K (approval "inbox-keyboard-shortcuts", J/K swap addendum 2026-10-27): the next or previous thread in the
   * list as it shows (threadStep.ts), opened as Enter opens a row, replacing the open one in history so Back still
   * goes to the list. From the thread focus lands where N puts it (Thread.tsx takes it); from the list it stays on
   * the rows, on the new one. Not from a file, a guided review or the Artifacts view. With no thread open, on the
   * list's rows, they move along the threads: the next one there, past the groups' headers, nothing opened (`listKeyTarget`, no wrap).
   */
  const threadStepKey = (dir: 1 | -1) => ({
    when: (event: KeyboardEvent) => {
      if (!bareKeyAllowed(event)) return false;
      const now = routeRef.current;
      if (now.page !== 'inbox' || now.file || now.guide || now.artifacts) return false;
      const target = keyTarget(event);
      if (!now.thread) return !!target?.closest('.ib-main .ib-lbody') && target.matches(LIST_STOPS);
      return !target || target === document.body || !!target.closest('section.ib-pane, .ib-main .ib-lbody');
    },
    handle: (event: KeyboardEvent) => {
      const now = routeRef.current;
      const body = listBody(rootRef.current);
      if (!now.thread) {
        if (!body) return;
        // Threads only: J K pass over the groups' headers (listKeys.ts), as they step threads with one open.
        const next = listKeyTarget(body, keyTarget(event), dir > 0 ? 'j' : 'k');
        next?.focus({ preventScroll: true });
        next?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      // The open thread's row may have left the list (E moved it to folded Quiet): step from the slot it had.
      const slot = openSlot.current?.thread === now.thread ? openSlot.current.order : [];
      const step = body ? listStep(body, now.thread, dir, slot) : threadStep(listOrder.current, now.thread, dir, slot);
      if (!step) return say('This thread is not in the list on screen.');
      if ('end' in step) return say(step.end === 'last' ? 'Last thread' : 'First thread');
      const fromList = !!keyTarget(event)?.closest('.ib-main .ib-lbody');
      // Into another section: its name, as the eye sees the band.
      const into = listGroupName(body, step.to);
      const from = listGroupName(body, now.thread);
      if (into && from && into !== from) say(into);
      askArrivalFocus(fromList ? null : step.to);
      writeRoute({ page: 'inbox', reviews: now.reviews, project: now.project, machine: now.machine, agent: now.agent, tag: now.tag, thread: step.to }, { replace: true });
      if (fromList) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const list = listBody(rootRef.current);
          if (list) focusRow(list, step.to);
        }));
      }
    },
  });
  useShortcutScope({
    scope: inboxThreadShortcuts,
    handlers: {
      markRead: {
        when: (event) => (threadKey.current = threadKeyAction(event, 'e')) !== null,
        handle: () => threadKey.current?.(),
      },
      undo: {
        when: (event) => (threadKey.current = threadKeyAction(event, 'z')) !== null,
        handle: () => threadKey.current?.(),
      },
      archive: {
        when: (event) => (threadKey.current = threadKeyAction(event, 'archive')) !== null,
        handle: () => threadKey.current?.(),
      },
      nextThread: threadStepKey(1),
      previousThread: threadStepKey(-1),
    },
  });

  // The window's keys (shortcuts/app.shortcuts.ts; approval "inbox-keyboard-shortcuts"): `?` opens the shortcut
  // map; G then I, B or S go to the Inbox, the Board, Settings, focus landing on what is there (never on the page).
  // Single keys, so none while typing or under a dialog (guards.ts), nor over the tour's replay, nor on a touch
  // phone, except `?`: a phone with a hardware keyboard still opens the map (design §5.4).
  const [mapOpen, setMapOpen] = useState(false);
  /** What G P, G D and C need from later in the render: whether Reviews and Drafts show, and whether compose is up. */
  const pagesRef = useRef({ pulls: false, drafts: false, composing: false });
  /** What Shift+R runs: the refresh of the page on screen, set as the page is drawn; null where it has none. */
  const refreshRef = useRef<(() => void) | null>(null);
  const appKeyAllowed = (event: KeyboardEvent, onTouchPhone = false) => appKeyAllowedOn(event, routeRef.current.page, onTouchPhone);
  /** Focus the first of `targets` on screen once the page it is on has drawn (two frames: the route, then its layout). */
  // A page a key opens may still be arriving (its own chunk): focus waits for it (focusWhenDrawn).
  const focusSoon = (targets: readonly FocusTarget[]) => requestAnimationFrame(() => requestAnimationFrame(() => focusWhenDrawn(targets)));
  /**
   * Focus on the list: the open thread's row, else the first row (G I, and the "Skip to the list" link). The list is
   * hidden under a thread in full screen: it comes back first, so its row can take focus.
   */
  const focusTheList = () => {
    const now = routeRef.current;
    if (threadFullRef.current) leaveFullRef.current();
    const open = now.page === 'inbox' ? now.thread : null;
    focusSoon([...(open ? [{ row: open }] : []), { row: null }, '.ib-main .ib-lbody button.ib-band', '.ib-main .ib-empty h2', '.ib-main h1']);
  };
  useShortcutScope({
    scope: inboxAppShortcuts,
    handlers: {
      openMap: { when: (event) => appKeyAllowed(event, true), handle: () => setMapOpen(true) },
      goInbox: {
        when: (event) => appKeyAllowed(event),
        handle: () => {
          const from = routeRef.current;
          if (from.page !== 'inbox') leave({ page: 'inbox', project: null, thread: null });
          if (from.page === 'settings' || from.page === 'accounts') return placeFocusAfterTraverse(from, listRow.current);
          focusTheList();
        },
      },
      goBoard: {
        when: (event) => appKeyAllowed(event) && boardOnRef.current,
        handle: () => {
          if (routeRef.current.page !== 'board') leave({ page: 'board', project: null, thread: null });
          focusSoon(['.ib-bpage h1']);
        },
      },
      // G P and G D (approval "inbox-keyboard-keys-2026-11-07", item 5): only while the sidebar shows their row.
      goSettings: {
        when: (event) => appKeyAllowed(event),
        handle: () => {
          if (routeRef.current.page !== 'settings') leave({ page: 'settings', project: null, thread: null });
          else focusSoon(['.ib-spage h1']);
        },
      },
      // C (item 4): the sidebar pencil's New message; focus goes back to where it was when it closes.
      // G P, G D and C (keyboard/appKeys.ts has their gates).
      ...newPageKeys(() => ({ page: routeRef.current.page, ...pagesRef.current }), {
        goPulls: () => {
          if (routeRef.current.page !== 'reviews') leave({ page: 'reviews', project: null, thread: null });
          focusSoon(['[data-pulls-heading]', '.ib-prlist h1']);
        },
        goDrafts: () => {
          if (routeRef.current.page !== 'drafts') leave({ page: 'drafts', project: null, thread: null });
          focusSoon(['[data-drafts-page] h1']);
        },
        compose: () => openCompose({}),
      }),
      // Shift+R (approval "inbox-refresh-key"): what the page's own refresh does (keyboard/appKeys.ts has its gate).
      ...refreshKey(() => ({ page: routeRef.current.page, run: refreshRef.current })),
    },
  });

  const restart = () => restartInbox(latest?.serverSession, settings?.via === 'tailnet', setRestarting, showToast);

  // The stale page notice's Reload and the "Reconnecting…" line's (app/usePageReload.ts): saves first, then reloads.
  const pageReload = usePageReload(showToast);
  const reconnectLine = useReconnectLineShown(streamDead) ? <ReconnectingLine busy={pageReload.reloading} onReload={() => void pageReload.reload()} /> : null;

  /** Restart onto the binary on disk, after saying what an unsent reply would lose. */
  const requestRestart = () => {
    if (unsentReply()) setUpdateDialog('restart');
    else void restart();
  };

  /** The sidebar button (and What's new's Update): what a press does depends on the state. */
  const pressUpdate = () => {
    if (!update || restarting) return;
    setUpdateError(null);
    if (update.state === 'ready') requestRestart();
    else if (update.state === 'available') {
      setUpdateDialog('update');
      void loadUpdateDetails();
    } else if (update.state === 'failed') {
      setUpdateDialog('failed');
      void loadUpdateDetails();
    }
  };

  /** Update now: the install script runs on the server; the button shows Updating… until the binary is in. */
  const updateNow = async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    try {
      const result = await inboxApi.updateNow();
      restartWhenReady.current = true;
      setUpdate(result.update);
      setUpdateDialog(null);
    } catch (cause) {
      setUpdateError(cause instanceof Error ? cause.message : 'The update could not start.');
    } finally {
      setUpdateBusy(false);
    }
  };

  // The update the person started is in: restart onto it (asking first when a reply would be lost).
  useEffect(() => {
    if (update?.state !== 'ready' || !restartWhenReady.current) return;
    restartWhenReady.current = false;
    if (unsentReply()) setUpdateDialog('restart');
    else void restart();
    // restart() reads only refs and setters it closes over each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update?.state]);

  const remindTomorrow = async () => {
    try {
      const result = await inboxApi.snoozeUpdate();
      setUpdate(result.update);
    } catch {
      // Nothing changes; the button stays.
    }
    setUpdateDialog(null);
  };

  const saveUpdateSwitches = async (change: { update_check?: boolean; auto_update?: boolean; auto_reload?: boolean }) => {
    setSettingsError(null);
    setUpdateError(null);
    try {
      const saved = await inboxApi.saveUpdateSwitches(change);
      setSettings((current) => (current ? { ...current, updates: saved.updates } : current));
      setUpdateDetails((current) =>
        current ? { ...current, auto_update: { ...current.auto_update, on: saved.updates.auto_update.on }, check: { ...current.check, on: saved.updates.update_check.on } } : current,
      );
      because('own-act'); void refreshList(false);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The setting was not saved.';
      setSettingsError(message);
      setUpdateError(message);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    setSettingsError(null);
    try {
      const result = await inboxApi.checkForUpdate();
      setUpdateDetails(result);
      setUpdate(result.update);
      if (!result.checked.ok) setSettingsError(`Couldn't check for updates: ${result.checked.error ?? 'the check failed'}.`);
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : 'The check failed.');
    } finally {
      setChecking(false);
    }
  };

  const openWhatsNew = (version: string) => {
    setUpdateDialog(null);
    go({ page: 'whats-new', project: null, thread: null, version });
  };

  const whatsNewVersion = route.page === 'whats-new' ? (route.version ?? null) : null;
  const onWhatsNewPage = route.page === 'whats-new';
  // The releases panel: once per visit (switching releases keeps it), asked again while the server fetches the list.
  const [whatsNewReleasesNonce, setWhatsNewReleasesNonce] = useState(0);
  useEffect(() => {
    if (!onWhatsNewPage) {
      setWhatsNewReleases(null);
      return;
    }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = (attempt: number) => {
      inboxApi
        .whatsNewReleases()
        .then((model) => {
          if (cancelled) return;
          setWhatsNewReleases(model);
          if (model.refreshing && attempt < WHATS_NEW_RELEASES_RETRIES) retry = setTimeout(() => load(attempt + 1), WHATS_NEW_RELEASES_RETRY_MS);
        })
        // No panel: the notes still read on their own.
        .catch(() => {});
    };
    load(0);
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
    };
  }, [onWhatsNewPage, whatsNewReleasesNonce]);
  const whatsNewReleasesRef = useRef(whatsNewReleases);
  whatsNewReleasesRef.current = whatsNewReleases;
  useEffect(() => {
    if (!whatsNewVersion) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setWhatsNew(null);
    setWhatsNewError(null);
    const retried = whatsNewRetryFor.current === whatsNewVersion;
    whatsNewRetryFor.current = null;
    // Notes this machine never saved are fetched from GitHub by the server,
    // which answers `notes_loading` while that takes longer than it waits.
    const load = (attempt: number) => {
      inboxApi
        .whatsNew(whatsNewVersion, attempt === 0 && retried)
        .then((model) => {
          if (cancelled) return;
          setWhatsNew(model);
          // Notes the panel did not have yet (fetched just now): its row gets their TL;DR.
          const row = whatsNewReleasesRef.current?.releases.find((r) => r.version === model.version);
          if (row && !row.saved) setWhatsNewReleasesNonce((n) => n + 1);
        })
        .catch((cause) => {
          if (cancelled) return;
          if (cause instanceof InboxApiError && cause.code === 'notes_loading' && attempt < WHATS_NEW_RETRIES) {
            retry = setTimeout(() => load(attempt + 1), WHATS_NEW_RETRY_MS);
            return;
          }
          setWhatsNewError({ message: cause instanceof Error ? cause.message : String(cause), code: cause instanceof InboxApiError ? cause.code : null, version: whatsNewVersion });
        });
    };
    load(0);
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
    };
  }, [whatsNewVersion, whatsNewRetry]);
  const { toggleTool, toggleCookieHost, toggleBoard, toggleFloatDrafts, toggleMarkReadWarning, toggleSteps, toggleCodeReview, toggleFullInbox, toggleSystem, toggleChapterDiagrams, toggleScheduled, toggleDecisionMode, toggleExperimental, tailscaleBusy, toggleTailscale, deleteThread, deleteProject } =
    useSettingsSaves({ setSettings, setError: setSettingsError, refresh: refreshSettings, adoptStore, readStore, refreshList });
  const scheduledOn = useRoutinesRow(settings, settingsReadFailed);
  const gridOn = useGridOn(settings, refreshList);
  const { quietOpen } = useExperimentalSwitches(settings); // A super thread's quiet entry open in the pane (super/QuietPane.tsx).
  const projects = latest?.projects ?? [];
  /**
   * This Inbox's own projects, not a linked machine's: Settings → Activity reads its own store, and the Board's cards
   * are made in it (no forward route makes one in another machine's project).
   */
  const ownProjects = useMemo(() => projects.filter((p) => !p.machine || p.machine === selfMachineId()), [projects]);
  useCombinedHead(route, projects);
  const { recentEmpty, priorityEmpty, listSortShown, latestSections, mainSections, latestGroups, latestRows, pinsOn, pinRows, pinnedIds, listedOpenRow, openThreadRow, listShown, snoozeOn, projectsReadable, projectCounts, latestProjectActivity, filterProject, filterMachine, windowRows, threadAgentContext, filterAgent, projectNames, sidebarMachineCounts, filterList, listFilterPicks, setListFilter, listFilterScoped, filterShown, listFilterRows, listSections, listFilterEmpty, listHeld, listTitle, notice, filterTag, threadTagsHost, sidebarTags, listColours } = useListShown({
    latest, projects, route, thread, threadRow, rowPatches, pinPatches, looking, shown, leaving, machines, hideAway, openedHere, heldOpen, heldRead, listSort, combining: bulk.combines.waiting,
    tags: {
      listTags,
      across,
      rowOf,
      showError,
      showToast,
      dismissToast,
      refreshList,
      openTag: (tagId) => leave({ page: 'inbox', project: null, machine: null, agent: null, tag: tagId, thread: null }),
      tagGone: (tag) => {
        if (routeRef.current.page === 'inbox' && routeRef.current.tag && tagById([tag], routeRef.current.tag)) writeRoute({ page: 'inbox', project: null, thread: null }, { replace: true });
      },
    },
  });
  priorityShown.current = !!listSortShown?.priority;
  useInboxBadges(mainSections, route.thread ?? null, latest);
  const { openQueue, decisionModeOn, decideInThread, decideQuestion, sittingDecisions, sittingRead, closeDecide, decisionsTouched } = useDecideSitting({ settings, decisions, setDecisions, decide, setDecide, decideOpener, decisionWatch, refreshDecisions, refreshList, route, rows: latestRows, back: machinesBack });
  const waitingAgents = usePlanRecovery(latestRows, machines.self, readAccounts, (lead) => showToast({ lead, icon: 'check', wrap: true, hidden: !!toastNow.current?.onUndo }, 6000));
  const { decisionQueue, cards: queueCards, refresh: refreshQueue, failed: queueFailed } = useDecisionQueue(decisionModeOn, !!decide?.globalQueue, latestRows, openQueue, machinesBack);
  // Decide starts only inside a thread. The notification index has no place in the first list frame.
  useFirstRows(settings !== null || settingsReadFailed);
  useEffect(() => {
    const tourVisible = route.page === 'tour' && (route.step ?? 1) < TOUR_STEPS && tourPageInFront();
    notifications.queueChanged(tourVisible ? undefined : decisionQueue);
  }, [notifications.queueChanged, decisionQueue, route]);
  const snoozeBack = useSnoozeBack({ thread, route, listedOpenRow, looking, openThreadCovered, lookRef: paneReads.activeLook, trackLook, refreshList, snoozed: latest?.snoozed, refreshSnoozes, seen: inboxApi.seen });
  // The list's Archived group (approval "inbox-archived-group") and Settings → Archived's Unarchive.
  const archivedFilter = useCallback((rows: readonly InboxListRow[]) => filterShown([{ id: 'archived', label: 'Archived', threads: [...rows] }])[0]?.threads ?? rows, [filterShown]);
  const { host: archivedHost, unarchiveFromSettings } = useArchivedGroup({ project: route.page === 'inbox' ? route.project : null, merged: anyMachineLinked, filter: archivedFilter, showToast, showError, afterWrite, archive, go, refreshList });

  const context: ConnectContext | null = settings
    ? { command: settings.mcp_command, mcpUrl: settings.mcp_url, platform: platformOf() }
    : null;

  // "Inbox updated to X · Reload": at the list's top, and at the open thread's when no list is beside it.
  const staleNotice = stalePage.inbox && !restarting ? (
    <StalePageNotice version={stalePage.inbox} busy={pageReload.reloading} onReload={() => void pageReload.reload()} onDismiss={stalePage.dismiss} />
  ) : null;
  const firstRun = isFirstRun(latest);

  // The one-time "Choose how your list looks" dialog (listIntro.ts): after this load's sound and agent-note dialogs are
  // decided, never on a load that showed either or the tour, only with five threads or more and only once the Inbox page (the list, a
  // thread open or not) has been settled for a moment with no file, document, guided review, Artifacts view, search or
  // new message over it (each keeps the claim waiting, unspent); opening another thread, project or machine starts the
  // wait again. It waits while a reply is typed or left open with words or files, or another dialog, an image opened
  // full size or a pinned reference card is over the page (listIntroHeldBack), then claims it from the Inbox (only
  // the first claim ever shows it).
  if (route.page === 'tour') tourThisLoad.current = true;
  if (updateDialog !== null || restarting) updatingThisLoad.current = true;
  if (listIntroLatch.current === null && settings && latest !== null && shown !== null) {
    listIntroLatch.current = {
      firstRun,
      rows: filterList(shown).reduce((n, section) => n + section.threads.length, 0),
    };
  }
  const listIntroAtLoad = listIntroLatch.current;
  // What this load arms of the line (reveal.ts `useLineLatch`): the dialog that is next (settings `reveal.next`), the
  // `ahead` offers and the ones beside it, and whether the list options and voice dialogs are due and next, as the
  // newest settings read has them. Held as it is while a one-time dialog of this load is claimed or open (the others
  // are blocked meanwhile, `revealBlocked`; the Inbox's gap starts with the claim, and the line is read again then, so
  // what follows is armed only once the Inbox names it). A load that had the tour or an update keeps its first read. A tab left loaded since before the line was free used
  // to arm nothing for the rest of its life; and since 2026-11-09 the same tab may show the next dialog once the gap
  // has passed (the owner: "after 40 minutes, the same tab (or a fresh load) can show the next one").
  /** The Inbox keeps a line (a release build): its gap, not the page load, paces the dialogs. */
  const lineKept = settings?.reveal?.line === true;
  const lineBusy =
    soundDialog === 'open' || typeof agentNote === 'object' || listIntro === 'claimed' || listIntro === 'open' || (listIntroAsked.current && !listIntroDecided) || lineStagesBusy || lineTipBusy;
  const lineLatch = useLineLatch({
    read:
      settings && latest !== null
        ? { ...revealArmed(settings), listIntroDue: settings.list_intro?.due === true && lineArms('list_intro'), voiceDue: settings.voice?.intro_due === true && lineArms('voice') }
        : null,
    // With no line, a load that showed or claimed a dialog keeps what it held, as before.
    frozen: tourThisLoad.current || updatingThisLoad.current || lineBusy || (!lineKept && (soundDialog !== 'none' || agentNote !== 'none' || listIntro !== 'none' || listIntroAsked.current)),
    againAt: lineKept ? lineAgainAt : null,
    reread: rereadLine,
  });
  // A dialog of this load was just claimed: the line as the Inbox has it now (nothing next, and when to ask again).
  useEffect(() => {
    if (lineBusy) rereadLine();
  }, [lineBusy, rereadLine]);
  const listIntroClear = listIntroPageClear(route, { search: searchOpen, compose: compose !== null });
  // Every one-time dialog's hold: something typed or open over the page, or a question waiting in the open thread.
  const oneTimeHeldBack = () => listIntroHeldBack() || openQuestionHere();
  // Nothing typed or open: the list intro's rule, and no menu open (a row's, a header's, a sheet) and no toast.
  const revealHeldBack = () => oneTimeHeldBack() || document.querySelector('.ib-pm-pos:not(.ib-zx-pos), [data-inbox-toast]') !== null;
  // The idle clock (idleClock.ts): a calm moment for the dialogs whose own moment is "back on the list", which a person
  // who keeps a thread open beside the list never reaches (the owner, 2026-11-08). Counts only while one of them is
  // armed, on the Inbox page, the tab in front and nothing typed or open.
  const sidebarTipSpent = useRef(false);
  const idleArmedNow = settings && latest !== null && !firstRun && route.page === 'inbox' ? revealArmed(settings) : null;
  const pageIdle = useIdleClock({
    // The Sidebar tip (sidebarTip.ts) takes the idle moment too.
    enabled: idleClockArmed(idleArmedNow, settings?.list_intro?.due === true && lineArms('list_intro')) || (idleArmedNow !== null && ((!phone && !sidebarTipSpent.current && sidebarTipDue(settings)) || refreshTipDue(settings))),
    busy: () => revealHeldBack() || !listIntroClear,
  });
  // The list options' moment (approval "inbox-one-time-dialogs"): back on the list, no thread open, or the page idle.
  const listOptionsClear = listIntroClear && (!route.thread || pageIdle);
  const listIntroLoad: ListIntroLoad = {
    due: listIntroAtLoad !== null && lineLatch?.listIntroDue === true,
    listLoaded: listIntroAtLoad !== null,
    firstRun: listIntroAtLoad?.firstRun ?? false,
    rows: listIntroAtLoad?.rows ?? 0,
    // Read with the page as it is now: the wait's flag clears an effect later, never a render late.
    settled: listIntroSettled && listOptionsClear,
    tourThisLoad: tourThisLoad.current,
    // With a line: on screen now (one that closed no longer holds this load; the gap is the Inbox's). An Inbox that
    // keeps no line (a dev build, an older one) has no gap, so there a load that showed one still shows no other.
    otherDialogThisLoad: lineKept ? soundDialog === 'open' || typeof agentNote === 'object' || lineStagesBusy : soundDialog !== 'none' || agentNote !== 'none',
    othersSettled: soundSettled && agentNoteSettled,
    updating: updateDialog !== null || restarting,
  };
  const listIntroWant = listIntroWanted(listIntroLoad);
  // Watched only while the dialog may still show on this load: each time the Inbox page is clear again, the same wait.
  const listIntroWatch = listIntroWant && (!listIntroDecided || listIntro === 'claimed');
  useEffect(() => {
    setListIntroSettled(false);
    if (!listIntroWatch || !listOptionsClear) return;
    const timer = setTimeout(() => setListIntroSettled(true), LIST_INTRO_SETTLED_MS);
    return () => clearTimeout(timer);
    // Another thread, project or machine opened: the same wait again from there, so it never lands as a page changes.
  }, [listIntroWatch, listOptionsClear, route.thread, route.project, route.machine]);
  const listIntroReady = listIntroMayAsk(listIntroLoad, { modal: false, replying: false });
  useEffect(() => {
    if (!listIntroReady || listIntroAsked.current) return;
    const ask = () => {
      if (listIntroAsked.current || oneTimeHeldBack()) return false;
      listIntroAsked.current = true;
      // Claimed: the Inbox has retired it, so this page shows it, but only once the page is free again (below).
      inboxApi
        .claimListIntro()
        .then((answer) => answer.show && setListIntro('claimed'))
        .catch(() => {})
        .finally(() => setListIntroDecided(true));
      return true;
    };
    if (ask()) return;
    const timer = setInterval(() => {
      if (ask()) clearInterval(timer);
    }, 700);
    return () => clearInterval(timer);
  }, [listIntroReady]);
  // A claim answered after the person opened Settings, the Board, a file, a guided review, the Artifacts view, a
  // search, a new message or an update, began a reply
  // or opened another dialog: it opens when they are back on the Inbox page for a moment with nothing open or typed
  // (never dropped: it is spent).
  const listIntroClaimed = listIntro === 'claimed';
  const listIntroPlaceFree = listIntroLoad.settled && !listIntroLoad.updating;
  useEffect(() => {
    if (!listIntroClaimed || !listIntroPlaceFree) return;
    const open = () => {
      if (oneTimeHeldBack()) return false;
      setListIntro('open');
      return true;
    };
    if (open()) return;
    const timer = setInterval(() => {
      if (open()) clearInterval(timer);
    }, 700);
    return () => clearInterval(timer);
  }, [listIntroClaimed, listIntroPlaceFree]);
  // The one-time voice announcement (voiceIntro.ts): last in the queue, so voice waits a load if another is due.
  const voiceIntro = useVoiceIntro(
    {
      due: lineLatch?.voiceDue === true,
      listLoaded: listIntroLoad.listLoaded,
      firstRun: listIntroLoad.firstRun,
      listIntroDue: listIntroLoad.due,
      tourThisLoad: listIntroLoad.tourThisLoad,
      otherDialogThisLoad: listIntroLoad.otherDialogThisLoad,
      othersSettled: listIntroLoad.othersSettled,
      updating: listIntroLoad.updating,
      moment: voiceMoment,
    },
    listIntroClear,
    `${route.thread}|${route.project}|${route.machine}`,
    oneTimeHeldBack,
  );
  // The one-time Snooze announcement (snoozeIntro.ts): never at load, never with another one-time dialog, the tour or
  // an update on this load; at a calm moment right after the person leaves a thread that still waits on them.
  // Only `reveal.next` is armed (`lineLatch`); an older Inbox reports no queue: its Snooze rule alone (reveal.ts `revealArmed`).
  const snoozeIntroRows = useMemo(() => latestSections.flatMap((section) => section.threads), [latestSections]);
  oneTimeRows.current = snoozeIntroRows;
  const blockedButGap = snoozeIntroBlockedBy({
    tour: tourThisLoad.current,
    updating: updatingThisLoad.current,
    // With a line, each as it is now: a dialog that closed ('shown') no longer holds the rest of the load (the gap is
    // the Inbox's). With no line (no gap), a load that showed one still shows no other.
    sound: lineKept && soundDialog === 'shown' ? 'none' : soundDialog,
    agentNote: lineKept && agentNote === 'shown' ? 'none' : agentNote,
    listIntroWant: listIntroWant && !(lineKept && listIntro === 'shown'),
    listIntro: lineKept && listIntro === 'shown' ? 'none' : listIntro,
    voiceWanted: voiceIntro.wanted && !(lineKept && voiceIntro.stage === 'shown'),
    voiceStage: lineKept && voiceIntro.stage === 'shown' ? 'none' : voiceIntro.stage,
    // Another dialog of the line claimed or open now. `revealBlocked` adds one outside its hooks shown within the gap.
    board: lineStagesBusy || lineTipBusy,
  });
  const revealBlocked = blockedButGap || oneTimeDialogShownThisLoad();
  const revealAt = {
    blocked: revealBlocked,
    rows: snoozeIntroRows,
    toast: toast !== null,
    thread: route.page === 'inbox' ? (route.thread ?? null) : null,
    clear: listIntroClear,
    place: `${route.thread}|${route.project}|${route.machine}`,
    heldBack: revealHeldBack,
  };
  const snoozeIntro = useSnoozeIntro({
    due: lineLatch?.snoozeDue ?? false,
    listLoaded: lineLatch !== null,
    firstRun,
    ...revealAt,
    snoozedHere: snoozedThisLoad.current,
  });
  // The Board reveal (reveal.ts): the same calm moment, back on the list; the claim only stamps it, and the Board's own
  // first-visit dialog (BoardIntro) offers it: "Turn it on" turns it on (its sidebar row appears), "Not now" leaves it.
  const boardReveal = useBoardReveal({
    due: lineLatch?.next === 'board',
    listLoaded: lineLatch !== null,
    firstRun,
    ...revealAt,
    idle: pageIdle,
    on: settings?.board?.on === true,
    onBoardOn: () => setSettings((current) => (current ? { ...current, board: { on: true } } : current)),
  });
  // The Bro mode offer (approval "bro-mode"): unreachable since the writing style replaced Bro mode (`BRO_OFFER_SHOWN`
  // turns its entry off in the queue, so `lineLatch.next` is never 'bro' and a claim shows nothing). Kept as it was: its moment
  // was back on the list from a thread whose last agent message has 150 words or more, after 20 s or more on it
  // (`broRevealLeaveCounts`); the claim only stamped it; BroIntro offered it.
  const broReveal = useLineReveal({
    id: 'bro',
    due: lineLatch?.next === 'bro',
    ...revealAt,
    leaveCounts: (visit, now, _row, next) => broRevealLeaveCounts(visit, now, next),
    idle: pageIdle,
    idleCounts: broRevealIdleCounts,
    mayClaim: () => true,
    holds: () => true,
  });
  // The grill-me tip (shared/inbox/grill-me-tip.ts), beside the line (settings `reveal.aside`; reveals.ts `lastResort`:
  // only when the line has nothing else, so it moves no one): the Inbox gives it to someone who answered 3 question
  // cards but never ran grill-me. Its moment, Bro mode's two keyed to answering: back on the list from
  // a thread where the person answered a question block (`grillMeTipLeaveCounts`), or the page idle on one. Nothing to
  // turn on: the claim stamps it and GrillMeTip says it once.
  const grillMeTipReveal = useLineReveal({
    id: 'grill_me_tip',
    due: lineLatch?.aside.includes('grill_me_tip') === true,
    ...revealAt,
    leaveCounts: (visit, now, _row, next) => grillMeTipLeaveCounts(visit, now, next),
    idle: pageIdle,
    idleCounts: grillMeTipIdleCounts,
    mayClaim: () => true,
    holds: () => true,
  });
  const agentRulesReveal = useLineReveal({
    id: 'agent_rules',
    due: lineLatch?.next === 'agent_rules',
    ...revealAt,
    leaveCounts: (visit, now) => starRevealLeaveCounts(visit, now),
    idle: pageIdle,
    mayClaim: (pageAge) => lineLatch !== null && !firstRun && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: () => !rulesSet(settingsRef.current?.prompts?.rules),
  });
  const openCapabilities = () => void (window.location.hash = '#settings/capabilities');
  // The Routines intro (components/useRoutinesReveal.tsx): three good days of sends, the line's gap from any other dialog.
  const { reveal: routinesReveal, dialog: routinesDialog } = useRoutinesReveal({ due: lineLatch?.next === 'routines', revealAt, idle: pageIdle, listLoaded: lineLatch !== null, firstRun, phone, settings: () => settingsRef.current, setSettings, showToast, dismissToast, refreshSettings, openSettings: openCapabilities });
  const { reveal: workDecisionsReveal, dialog: workDecisionsDialog } = useWorkDecisionsIntro({ latch: lineLatch, revealAt, firstRun, phone, settings: () => settingsRef.current, turnOn: (close) => turnOnFromReveal('thread_pane', close) });
  // Grid's removal notice (grid/GridNotice.tsx; held back while reveals.ts `GRID_REMOVAL_NOTICE_ON` is false): Grid on here.
  const { reveal: gridNoticeReveal, dialog: gridNoticeDialog } = useGridNoticeReveal({ due: lineLatch?.next === 'grid_notice', revealAt, idle: pageIdle, listLoaded: lineLatch !== null, firstRun, phone, gridOn: () => settingsRef.current?.experimental?.grid?.on === true, openFeedback: () => setFeedbackOpen('message') });
  // Personal agents (core/inbox-personal-agents.ts): the Inbox names it only while none is connected. Its banner is
  // loaded before the claim, so the dialog opens with it or, offline, without it, and never changes while open.
  const personalAgentsDue = lineLatch?.next === 'personal_agents';
  const personalAgentsBanner = usePersonalAgentsBanner(personalAgentsDue);
  const personalAgentsReveal = useLineReveal({
    id: 'personal_agents',
    due: personalAgentsDue,
    ...revealAt,
    leaveCounts: (visit, now) => starRevealLeaveCounts(visit, now),
    idle: pageIdle,
    mayClaim: (pageAge) => personalAgentsBanner !== null && lineLatch !== null && !firstRun && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: () => true,
  });
  const [listView, setListView] = useListView();
  const listFilterSource = { rows: listFilterRows, scoped: listFilterScoped, names: projectNames, filter: listFilterPicks, onChange: setListFilter, place: [route.project, route.machine, route.agent, route.tag].join('\n') };
  // The 15 s dialogs' moment (reveal.ts `soonMayClaim`): no leave and no stillness, only Code review's guards (the page
  // clear, nothing typed or open, no toast, settled).
  const soonClear = listIntroClear && updateDialog === null && !restarting;
  // The "themes" dialog (approval "inbox-theme-chooser"; themeChooser.ts): first of the same-day group in the line,
  // for someone still on the default theme, armed while it is `reveal.next`, 15 s into the page.
  const themeNow = useTheme();
  const pickTheme = useInboxThemePick();
  const themeChooser = useThemeChooser({
    due: lineLatch?.next === 'theme_chooser',
    listLoaded: lineLatch !== null,
    firstRun,
    ...revealAt,
    clear: soonClear,
    light: themeNow.lightTheme,
    dark: themeNow.darkTheme,
  });
  // The "Star the repo" ask (approval "star-ask"): beside the line, never in its order (settings `reveal.aside`), at the
  // same calm moment (a thread read and left, 60 s into the page) while no other reveal is showing or claiming; its
  // claim runs the already-starred check, then the corner card shows.
  const otherRevealActive = [snoozeIntro.stage, boardReveal.stage, broReveal.stage, agentRulesReveal.stage, routinesReveal.stage, workDecisionsReveal.stage, gridNoticeReveal.stage, personalAgentsReveal.stage, grillMeTipReveal.stage, themeChooser.stage].some((stage) => stage === 'open' || stage === 'claimed');
  const starReveal = useStarReveal({
    due: lineLatch?.aside.includes('star') === true,
    listLoaded: lineLatch !== null,
    firstRun,
    ...revealAt,
    blocked: revealBlocked || otherRevealActive,
  });
  /** A reveal's "Turn it on" (revealTurnOn.ts): Settings' own save; not saved, the switch goes back off and a toast says so. */
  const turnOnFromReveal = (feature: RevealFeature, close: () => void) =>
    void turnOnRevealFeature(feature, close, { save: revealFeatureSave(feature), setSettings, showToast, dismissToast, refreshSettings, openSettings: openCapabilities });
  /** Try it: the dialog closes, then the real Snooze menu opens (snoozeIntroTry.ts); it never snoozes anything itself. */
  const trySnoozeIntro = () => {
    const left = snoozeIntro.target;
    snoozeIntro.close();
    setTimeout(() => {
      const now = routeRef.current;
      void openSnoozeMenu({
        root: document.querySelector('.pn-inbox') ?? document,
        phone,
        openThread: now.page === 'inbox' ? (now.thread ?? null) : null,
        left,
        openLeft: (threadId) => go({ page: 'inbox', project: now.project ?? null, machine: now.machine, agent: now.agent, tag: now.tag, thread: threadId }),
      });
    }, 0);
  };
  /**
   * The picture's two rows: a neighbour (the row above it in the list, or below when it is the top row), then the thread
   * just left, last, where the menu is aimed (the approved picture's order).
   */
  const snoozeIntroPicture = useMemo(() => {
    if (snoozeIntro.stage !== 'open') return [];
    const index = snoozeIntroRows.findIndex((row) => row.thread_id === snoozeIntro.target);
    if (index < 0) return snoozeIntroRows.slice(0, 2);
    const neighbour = snoozeIntroRows[index > 0 ? index - 1 : index + 1];
    return neighbour ? [neighbour, snoozeIntroRows[index]!] : [snoozeIntroRows[index]!];
  }, [snoozeIntro.stage, snoozeIntro.target, snoozeIntroRows]);
  // The notification lines wait for it too, as for the other one-time dialogs, and stand down while it is due here.
  const linesFree =
    askLinesFree &&
    // The list options and voice wait for their own moments (back on the list; a long reply sent), only while that moment is here.
    (!listIntroWant || listIntroDecided || !listOptionsClear) &&
    listIntro !== 'open' &&
    listIntro !== 'claimed' &&
    (!voiceIntro.wanted || voiceIntro.decided || !voiceMoment) &&
    voiceIntro.stage !== 'open' &&
    voiceIntro.stage !== 'claimed' &&
    snoozeIntro.stage !== 'open' && snoozeIntro.stage !== 'claimed' &&
    boardReveal.stage !== 'open' && boardReveal.stage !== 'claimed' &&
    broReveal.stage !== 'open' && broReveal.stage !== 'claimed' &&
    agentRulesReveal.stage !== 'open' && agentRulesReveal.stage !== 'claimed' &&
    routinesReveal.stage !== 'open' && routinesReveal.stage !== 'claimed' &&
    gridNoticeReveal.stage !== 'open' && gridNoticeReveal.stage !== 'claimed' &&
    personalAgentsReveal.stage !== 'open' && personalAgentsReveal.stage !== 'claimed' &&
    grillMeTipReveal.stage !== 'open' &&
    grillMeTipReveal.stage !== 'claimed' &&
    starReveal.stage !== 'open' &&
    starReveal.stage !== 'claimed' &&
    themeChooser.stage !== 'open' &&
    themeChooser.stage !== 'claimed';
  // Settings → Rows' "Your list" (approval "inbox-rows-settings-page"): the person's newest rows, whatever their group.
  const rowsPageOpen = route.page === 'settings' && route.section === 'rows';
  const rowsPagePreview = useMemo(() => {
    if (!rowsPageOpen || !shown) return undefined;
    const rows = shown.flatMap((section) => (foldedBand(section.id) ? [] : section.threads.map((row) => ({ row, drawn: section.id }))));
    return { rows: rows.sort((a, b) => b.row.last_at.localeCompare(a.row.last_at)).slice(0, 6), projectNames, awayMachines: machines.away };
  }, [rowsPageOpen, shown, projectNames, machines.away]);
  const listIntroRows = useMemo(
    () => (listIntro === 'open' && shown ? flatRows(filterList(shown).filter((section) => section.id !== 'quiet'), null, { epoch: 0, keep: null }).rows.slice(0, 12) : []),
    [listIntro, shown, filterList],
  );
  // Tidy (2026-10-28): the list header's and the Board's ⋮ menu, each reading who it would ask in its scope.
  // Its plan goes stale with every list read: one that moved the latest list but kept the list drawn (a row held
  // behind "N new") counts, and one that brought nothing new says so itself (`listRead`, refreshList).
  const listReadToken = useMemo(() => ({ shown, latest }), [shown, latest]);
  const listTidy = useTidy(route.page === 'inbox' ? (route.project ?? null) : null, 'list', listReadToken, route.page === 'inbox' && !firstRun, machines);
  listTidyRead.current = listTidy.listRead ?? null;
  const boardTidy = useTidy(boardFilter, 'board', cards, route.page === 'board');
  // The first-run screen shows who is running now ("Message Claude Code") and moves on by itself
  // once an agent is installed or turned on: it reads the agents again when the window comes back
  // into focus (the person ran the install command in a terminal) and every few seconds while shown.
  const { model: firstRunSessions } = useComposeSessions(firstRun);
  // Pull requests (approval "inbox-code-review-direction", items 4 and 5): only with Code review on, read while the
  // page is open, and for the sidebar's count once at start and on focus.
  const pullsShown = codeReviewOn;
  pagesRef.current = { pulls: pullsShown, drafts: (drafts?.length ?? 0) + replyDrafts.length > 0, composing: compose !== null };
  const onReviews = route.page === 'reviews' || !!route.reviews;
  const pulls = usePulls(onReviews && pullsShown, pullsShown, (route.reviews?.view ?? route.view) === 'others');
  // The Pull requests board's own list (everywhere, mine): read only while Reviews (its right pane, a phone's row), the
  // board's page, a stack's page or a PR opened from it shows.
  const sheetPulls = useSheetPulls((route.page === 'prs' || route.page === 'reviews') && pullsShown);
  // The board in Reviews' pane: Open or Merged, Grid or Table, kept while the Inbox is open (Reviews' address has no room for them).
  const [paneView, setPaneView] = useState<SheetView>('open');
  const [paneLayout, setPaneLayout] = useState<SheetLayout>('grid');
  const { project: boardProject, docket: boardDocket, board: boardModel, head: sheetHead, name: boardProjectLabel } = useBoardInProject(sheetPulls.model, route, projectNames, projects);
  // What the board shares in Reviews' pane and on its own page; a review thread opens beside Reviews.
  const sheetShared = { model: boardModel, project: boardProject, projectName: boardProjectLabel, docket: boardDocket, error: sheetPulls.error, loading: sheetPulls.loading, phone, onMerged: sheetPulls.refresh, onToast: showToast, machineName: (id: string) => machineViews?.find((m) => m.id === id)?.name ?? null, onOpenThread: (id: string) => go({ page: 'inbox', reviews: reviewsScope(), project: null, thread: id }) };
  // The list a thread from the box opens beside: the one the box opened over.
  const reviewsScope = () => (route.page === 'reviews' ? { project: route.project, view: route.view ?? pullFilterOf(null) } : (route.reviews ?? { project: null, view: pullFilterOf(null) }));
  const reviewPulls = useMemo(() => reviewBoxPulls(pulls.reviews, new Map((projects ?? []).map((p) => [p.id, p.name]))), [pulls.reviews, projects]);
  // The thread's PR list: where each open PR's "Open review thread" goes, read from Reviews' own list as its launchpad is.
  const pullReviewOf = useMemo(() => (pullsShown ? pullReviewLinks(pulls.model, pulls.reviews) : null), [pullsShown, pulls.model, pulls.reviews]);
  useRefCardReviews(pullsShown ? pulls.model : null);
  // A review arrived, a verdict went: the rows and the sidebar's count follow the store, a moment after it changed.
  const pullsReloadRows = pulls.reloadRows;
  useRowsAfterStore(pullsShown, pullsReloadRows, shown, thread?.messages.length);
  // System in Reviews and in Settings (approval "system-inbox"): only while it shows (System on, Code review on).
  const systemOnHere = systemShown(settings);
  const systemProjects = useSystemProjects(systemOnHere && (route.page === 'reviews' || (route.page === 'settings' && route.section === 'capabilities')));
  // A drawing's address while System does not show (turned off, Code review off): dropped in place,
  // so Reviews is today's. Not before the settings are read: System may be on.
  useEffect(() => {
    if (settings === null) return;
    const clean = systemDropped(route, systemOnHere);
    if (clean) writeRoute(clean, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings === null, systemOnHere, route.page, route.system, route.sheet, route.full]);
  // Pull requests lives under Code review: off, `#prs` goes where `#reviews` does, in place.
  useEffect(() => {
    if (route.page !== 'prs' || settings === null) return;
    if (!codeReviewOn) writeRoute({ page: 'reviews', project: null, thread: null }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.page, settings === null, codeReviewOn]);
  // Code review turned off (from another window, say): nothing starts a review from here, and the box says why it went.
  // Its words stay in memory for when it's back.
  const reviewBoxOpen = !!compose?.review;
  useEffect(() => {
    if (settings === null || pullsShown) return;
    if (reviewBoxOpen) {
      closeCompose();
      showToast({ icon: 'warn', lead: 'Code review is off', detail: 'no review was started', wrap: true });
    }
    if (route.page === 'reviews' && route.new) writeRoute({ ...route, new: false }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings === null, pullsShown, reviewBoxOpen, route.page, route.new]);
  // `#reviews&new`: the box opens once, over the page, and the address goes back to the page (Back and a reload do not reopen it).
  useEffect(() => {
    if (route.page !== 'reviews' || !route.new || !pullsShown) return;
    writeRoute({ ...route, new: false }, { replace: true });
    openCompose({ review: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.page, route.new, pullsShown]);
  useEffect(() => {
    if (!firstRun) return;
    let last = Date.now();
    const again = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < FIRST_RUN_AGENTS_MIN_GAP_MS) return;
      last = Date.now();
      void refreshAgents();
    };
    const timer = setInterval(again, FIRST_RUN_AGENTS_REFRESH_MS);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [firstRun, refreshAgents]);
  // ── The onboarding tour (approval "inbox-onboarding-tour") ──────────────
  // A replay of a real thread from building Plannotator, drawn with the window's own list, thread and question card over the tour's fixture (tour/model.ts).
  // Steps 1 to 9 never touch the person's store; step 10, "Make it yours", sets their theme and text size; step 11 is their own first-run screen. The person's Inbox stays loaded underneath and comes back as it was.
  const tourOn = route.page === 'tour';
  const listNotice = useNoticeWithHeldTip(notice, useHeldTipHost(heldTipDue(settings) && !tourOn && !firstRun && lineLatch !== null, () => revealBlocked || lineBusy || !listIntroClear || revealHeldBack() || modalOpen() || (route.thread !== null && (phone || stack.thread || full)) || document.visibilityState === 'hidden')); // The line's one-time tip (app/heldTip.tsx), held back as every one-time thing is.
  // Ask AI, on in every Inbox but the tour's (off, this reads nothing and draws nothing), and
  // only once the settings say which this page is. A linked computer's thread's chat is there (askMachine.ts). Beside it, the canvas's reply.
  const [askReply, setAskReply] = useState<{ threadId: string; words: string } | null>(null), [canvasReply, setCanvasReply] = useState<import('./canvas/replyPart').CanvasReplyFor | null>(null);
  const ask = useInboxAsk({
    on: inboxAskOn(settings, tourOn),
    codeReview: settings?.code_review?.on === true,
    threadId: useAskThread(route.thread ?? null),
    phone,
    openThread: (threadId) => writeRoute({ page: 'inbox', project: null, thread: threadId }),
    replyInThread: (threadId, words) => setAskReply({ threadId, words }), debug: { project: thread && thread.thread_id === route.thread ? thread.project : null, version: settings?.version ?? null, showToast },
  });
  // Floating reply drafts in the corner, beside this thread's Ask chat (approval "inbox-reply-floaters").
  const floaters = useReplyFloaters({
    rows: replyDrafts,
    rowsRead: drafts !== null,
    threadId: route.page === 'inbox' ? route.thread : null,
    phone,
    off: tourOn,
    // Off by default (the owner, 2026-11-08): Settings → Capabilities → Experimental → "Float reply drafts".
    floatDrafts: settings ? settings.float_drafts?.on === true : null,
    ask: ask.corner,
    openThread: (threadId) => writeRoute({ page: 'inbox', project: null, thread: threadId }),
    openDrafts: () => writeRoute({ page: 'drafts', project: null, thread: null }),
    refreshDrafts,
    toast: (next) => showToast(next),
    dismissToast,
  });
  const reducedMotion = useReducedMotion();
  const [tourState, dispatchTourRaw] = useReducer(tourReducer, TOUR_START);
  const tourContent = useTourFixture(tourOn);
  const tourFixture = tourContent.fixture;
  /**
   * The tour's content cannot be had on this load (the fixture did not come, three tries): the tour is never
   * shown, and never an error (the owner: the tour is all positive). The entry screen and the first-run screen's
   * tour line stand down, so the first-run screen shows; Settings → Getting started keeps the tour for later.
   */
  const [tourUnavailable, setTourUnavailable] = useState(false);
  /**
   * The tour's first card (the owner, for 0.28.31: "a fresh reminder"): how the Inbox fits with your agents,
   * then Show me. Shown when the tour is started from a screen, over step 1; never on a reload or a link to a step.
   */
  const [tourIntro, setTourIntro] = useState(false);
  const tourReal = tourFixture?.threads.find((t) => t.id === TOUR_THREAD)?.real_answer ?? '';
  /** Raised when the person acted and the coach card changed: focus goes to its title. */
  const [coachFocus, setCoachFocus] = useState(0);
  const dispatchTour = useCallback((action: TourAction, options?: { focusCoach?: boolean }) => {
    dispatchTourRaw(action);
    if (options?.focusCoach) setCoachFocus((n) => n + 1);
  }, []);
  useTourReplay(tourState, dispatchTour, reducedMotion, say);
  const saveTour = (change: InboxTourChange) => saveTourChange(change, setSettings, showToast);
  // The step rides the address (`#tour=N`): a reload or a link opens that step with the walk's state up to it,
  // and each step the person reaches replaces the entry, so one Back leaves the tour.
  const tourSynced = useRef<number | null>(null);
  useEffect(() => {
    if (!tourOn || !tourFixture) return;
    const want = route.step ?? 1;
    if (want !== tourSynced.current) {
      tourSynced.current = want;
      if (want !== tourState.step) dispatchTourRaw({ type: 'goto', step: want, realAnswer: tourReal, fixture: tourFixture });
      return;
    }
    if (tourState.step !== want) {
      tourSynced.current = tourState.step;
      writeRoute({ page: 'tour', project: null, thread: null, step: tourState.step }, { replace: true });
    }
  }, [tourOn, tourFixture, route.step, tourState.step, tourReal]);
  /** The tour is ending through its own controls (Exit, Finish, the chip), not the browser's Back. */
  const tourEnding = useRef(false);
  /** The screen the tour was started from: Exit and Finish go back to it (the browser's Back when it is the entry under this one). */
  const tourReturn = useRef('');
  /** The tour was started from a screen of this page (Start, Take the tour); not set for a link or a reload. */
  const tourStartedHere = useRef(false);
  const tourWasOn = useRef(false);
  useEffect(() => {
    if (tourOn) {
      tourWasOn.current = true;
      // Reached by a link or a reload, not from a screen: no start point to go back to (never an earlier tour's).
      if (!tourStartedHere.current) tourReturn.current = '';
      // A toast from the Inbox underneath (its Undo writes there) never stays over the tour.
      dismissToast();
      return;
    }
    if (!tourWasOn.current) return;
    tourWasOn.current = false;
    // The tour ended: its start point is forgotten with it.
    tourReturn.current = '';
    tourStartedHere.current = false;
    // Left by the browser's Back (or anything else not through endTour): the same as Exit there, finished from
    // step 10, "Make it yours", once the replay is over (the entry screen does not come back).
    if (!tourEnding.current) {
      saveTour(tourEndRecord(tourState.step >= TOUR_SETTINGS_STEP));
      // The browser's Back took the tour's screen with the focus in it: focus lands on the Inbox, never the page.
      landFocusAfterTour();
    }
    tourEnding.current = false;
    tourSynced.current = null;
    setTourIntro(false);
    dispatchTourRaw({ type: 'goto', step: 1, realAnswer: tourReal });
    setTourArrivals({ count: 0, thread: null });
    // Notifications resume: the list the tour hid is read again, and what it brings is known, not news.
    because('own-act'); void refreshList(false).then((next) => next && flushNotifications(next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourOn]);
  const startTour = () => {
    // A toast's Undo (and Z) belongs to the Inbox under the tour: it never acts while the tour is up.
    dismissToast();
    tourReturn.current = routeRef.current.page === 'tour' ? '' : hashOf(routeRef.current);
    tourStartedHere.current = true;
    dispatchTourRaw({ type: 'goto', step: 1, realAnswer: tourReal });
    tourSynced.current = 1;
    setTourArrivals({ count: 0, thread: null });
    setCoachFocus((n) => n + 1);
    setTourIntro(true);
    saveTour({ seen: true });
    go({ page: 'tour', project: null, thread: null, step: 1 });
  };
  /** What ending the tour records: finished once the person reached step 10 ("Make it yours", after the replay), skipped before. */
  const tourEndRecord = (finished: boolean): InboxTourChange =>
    finished
      ? { finished: true, notify_again: !(notifications.permission === 'granted' && settings?.notifications.enabled === true) }
      : { skipped: true };
  /**
   * Ends the tour: `kind` is what it records, `to` where it goes. A place named (the chip's thread, Settings, a
   * sidebar row on step 11) takes the tour's own entry. Without one it goes back to where the tour was started, as
   * the browser's Back when that is the entry under the tour's own; else (a link or a reload) to that place, again
   * in the tour's entry. Either way a later Back never reopens #tour=N.
   */
  const endTour = (kind: 'exit' | 'finish', to?: Route) => {
    tourEnding.current = true;
    saveTour(tourEndRecord(kind === 'finish' || tourState.step >= TOUR_SETTINGS_STEP));
    if (to) writeRoute(to, { replace: true });
    else {
      const back = tourReturn.current;
      const state = window.history.state as { ibFrom?: unknown } | null;
      // Going back leaves the tour's entry ahead in history: marked, so Forward (or a reload of it) settles it
      // to where the tour went back to instead of reopening the tour (settleTourEntry).
      if (state && state.ibFrom === back) window.history.replaceState({ ...state, [TOUR_ENDED_STATE]: back }, '', window.location.href);
      if (!backTo(back)) writeRoute(routeOf(back), { replace: true });
    }
    showToast(
      kind === 'finish'
        ? { icon: 'check', lead: 'Tour finished', detail: 'Your Inbox is as you left it', speech: 'Tour finished. Your Inbox is as you left it.' }
        : { icon: 'check', lead: 'You left the tour', detail: 'Your Inbox is as it was', speech: 'You left the tour. Your Inbox is back as it was.' },
      4200,
    );
    landFocusAfterTour();
  };
  // During the tour, focus that a control took with it (a screen redrawn by a step, a hash change, Try again)
  // lands on the tour's own place: the coach card, the loading screen, step 11's heading, else Exit. Only focus
  // that was LOST (the last focused element left the page): a click on empty space is left alone.
  useEffect(() => {
    if (!tourOn) return;
    let last: Element | null = document.activeElement;
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element) last = event.target;
    };
    const check = () => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (last && last.isConnected && last !== document.body) return;
      focusFirst(['[data-tour-viewer] [data-tour-viewer-close]', '[data-tour-intro] h2', '[data-tour-coach] h2', '[data-tour-loading] h2', '[data-tour-file-problem] h2', '.ib-main .ib-empty h2', '[data-tour-exit]']);
      last = document.activeElement;
    };
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('hashchange', check);
    const timer = setInterval(check, 250);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('hashchange', check);
      clearInterval(timer);
    };
  }, [tourOn]);
  /** What did not load in the tour (pictures, the mock): the coach says only what is on screen. */
  const [tourDegraded, setTourDegraded] = useState<TourDegraded>({});
  /** What is on screen in the tour that its state does not hold (a comment box open, a drawing, a moment pinned): the coach follows it. */
  const [tourUi, setTourUi] = useState<TourUi>({});
  const degradeTour = useCallback((change: TourDegraded) => setTourDegraded((current) => ({ ...current, ...change })), []);
  const tourIntroShown = tourOn && !!tourFixture && tourIntro && tourState.step === 1;
  useEffect(() => {
    if (tourOn && tourState.step !== 1) setTourIntro(false);
  }, [tourOn, tourState.step]);
  useEffect(() => {
    if (!tourIntroShown) return;
    say(`${TOUR_FIT_TITLE}. ${TOUR_FIT_LINES.join(' ')}`);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-tour-intro] h2')?.focus({ preventScroll: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourIntroShown]);
  /** Step 8's compose, opened from the tour's sidebar or list header: the real dialog over the tour's transport. */
  const tourComposeOpener = useRef<HTMLElement | null>(null);
  const openTourCompose = useCallback((opener: HTMLElement) => {
    tourComposeOpener.current = opener;
    dispatchTourRaw({ type: 'compose', open: true });
  }, []);
  const tourTransport = useMemo(() => (tourFixture ? tourComposeTransport(tourFixture, () => {}) : null), [tourFixture]);
  /**
   * The tour's answer to a click it cannot use (the owner, 2026-10-25: a card or button is never dead): one short
   * line on the coach card for a few seconds, said in the live region.
   */
  const [tourNudge, setTourNudge] = useState<string | null>(null);
  const tourNudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nudgeTour = useCallback(
    (text: string) => {
      setTourNudge(text);
      say(text);
      if (tourNudgeTimer.current) clearTimeout(tourNudgeTimer.current);
      tourNudgeTimer.current = setTimeout(() => setTourNudge(null), 4500);
    },
    [say],
  );
  useEffect(() => () => void (tourNudgeTimer.current && clearTimeout(tourNudgeTimer.current)), []);
  /** A Fast-forward just happened: the next card's announcement starts with it. */
  const tourForwarded = useRef(false);
  /** Fast-forward (the owner, 2026-10-25): the end of this step, said once. */
  const forwardTour = useCallback(() => {
    if (!tourFixture) return;
    setTourNudge(null);
    // Said with the card it lands on (the next announcement), never apart from it, which the card would cut off.
    tourForwarded.current = true;
    dispatchTour({ type: 'forward', realAnswer: tourReal, fixture: tourFixture }, { focusCoach: true });
  }, [tourFixture, tourReal, dispatchTour]);
  /** New message in the tour's sidebar: live on step 9 until its Send; before it the coach says when, after it where the thread is. */
  const openTourComposeOrNudge = useCallback(
    (opener: HTMLElement) => {
      if (tourState.step === TOUR_COMPOSE_STEP && tourState.compose === 'sent') nudgeTour('Your thread is started; it’s in the list.');
      else if (tourState.step === TOUR_COMPOSE_STEP) openTourCompose(opener);
      else nudgeTour('New message comes later in the tour, at step 9.');
    },
    [tourState.step, tourState.compose, openTourCompose, nudgeTour],
  );
  const tourCoachCard =
    tourOn && tourFixture && tourState.step < TOUR_STEPS && !tourIntroShown
      ? tourCoach(tourState, { developer: tourFixture.developer, agent: 'Claude Code' }, tourDegraded, tourUi)
      : null;
  const tourCoachKey = tourCoachCard ? `${tourState.step}:${tourCoachCard.key}:${tourCoachCard.title}` : null;
  const lastTourCoach = useRef<string | null>(null);
  useEffect(() => {
    if (tourCoachKey === lastTourCoach.current) return;
    lastTourCoach.current = tourCoachKey;
    // A new card: the last one's answer to a click goes with it.
    setTourNudge(null);
    if (!tourCoachCard) return;
    // Each change is said once. The replay's own lines say Sending and Delivered; the second arrival leads the next card.
    const forwarded = tourForwarded.current ? 'Fast-forwarded. ' : '';
    tourForwarded.current = false;
    if (!tourCoachCard.wait) say(`${forwarded}${tourCoachSpeech(tourCoachCard, tourState.step)}`);
    else if (forwarded) say(forwarded.trim());
    // Focus never drops to the page: a card that changed under a control that went away takes it.
    requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || !active.isConnected) setCoachFocus((n) => n + 1);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourCoachKey]);
  // The last step (11) is real: Back in the tour bar has no step to go to, and Finish ends it.
  const tourRealStep = tourOn && tourState.step === TOUR_STEPS;
  /** A sidebar row: on step 11 (the real sidebar shows there) it ends the tour, finished, in the tour's own entry. */
  const leave = (to: Route) => (tourRealStep ? endTour('finish', to) : go(to));
  /** The last step’s notifications line: asked on the click only; hidden for the step by Not now (the first real thread asks once more). */
  const [tourAskHidden, setTourAskHidden] = useState(false);
  // The last step is the person’s own screen: its heading takes focus (the coach card is gone) and the change is said.
  const wasRealStep = useRef(false);
  useEffect(() => {
    if (tourRealStep && !wasRealStep.current) {
      // The tour's own toast (Sent to Claude Code) belongs to the replay: the person's own screen starts clean.
      dismissToast();
      say(`Step ${TOUR_STEPS} of ${TOUR_STEPS}: connect your agents. This is your own Inbox; what you connect here stays connected.`);
      requestAnimationFrame(() => requestAnimationFrame(() => focusFirst(['.ib-main .ib-empty h2'])));
    }
    if (!tourRealStep) setTourAskHidden(false);
    wasRealStep.current = tourRealStep;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourRealStep]);
  // The first real thread offers notifications once more, inline, when the tour ended without them (choice 6).
  // Like the ask above the list (askKind): never when notifications are off or the ask was dismissed.
  const notifyAgain = !tourOn && settings?.tour?.notify_again === true && notifications.ask !== null;
  const [notifyAgainThread, setNotifyAgainThread] = useState<string | null>(null);
  useEffect(() => {
    if (!notifyAgain) return;
    if (route.thread && notifyAgainThread === null) setNotifyAgainThread(route.thread);
    // Shown once: leaving the thread it showed in ends it.
    else if (notifyAgainThread !== null && route.thread !== notifyAgainThread) {
      setNotifyAgainThread(null);
      saveTour({ notify_again: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifyAgain, route.thread, notifyAgainThread]);
  // The first-run screen opens on the entry screen until the tour was started, finished or left (Two paths).
  const tourDecided =
    !!settings?.tour && (settings.tour.finished_at !== null || settings.tour.skipped_at !== null || storage.getItem(TOUR_DECIDED_COOKIE) !== null);
  // The first-run screen drew without the settings (their read failed or was late): it stays, and once the
  // settings come it gains its quiet "Take the tour" line rather than turning into the entry screen under the person.
  const firstRunDrawnBare = useRef(false);
  // The Inbox for code review only (reviewOnly.ts): Reviews is home, and neither the tour's entry screen nor the agent note's dialog shows.
  const reviewOnly = useReviewOnly(settings, route);
  const showTourEntry = firstRun && !!settings?.tour && !tourDecided && !firstRunDrawnBare.current && !tourUnavailable && !reviewOnly;
  // The entry screen loads the tour while it shows, so Start is at once; content that cannot be had takes the
  // entry screen away before anyone presses Start (the first-run screen shows instead).
  useEffect(() => {
    if (!showTourEntry) return;
    let gone = false;
    void loadTour().then((fixture) => !gone && fixture === null && setTourUnavailable(true));
    return () => {
      gone = true;
    };
  }, [showTourEntry]);
  // Code review's one-time offer (approval "code-review-offer-card"; codeReviewOffer.ts): the line's day-0 slot, armed
  // from `reveal.next`, at once once the tour's screens are gone and the page is clear; the agent note waits for it.
  // The welcome to the code review Inbox (reviewOnly.ts `useReviewWelcome`) goes the same way, on Reviews, first in the line.
  const offerMoment = {
    blocked: updatingThisLoad.current || (lineKept ? soundDialog === 'open' || typeof agentNote === 'object' : soundDialog !== 'none' || agentNote !== 'none') || oneTimeDialogShownThisLoad(),
    tourScreen: showTourEntry || tourIntroShown || tourOn,
    thread: route.page === 'inbox' ? (route.thread ?? null) : null,
    rows: snoozeIntroRows,
    place: `${route.thread}|${route.project}|${route.machine}`,
    heldBack: revealHeldBack,
    toast: toast !== null,
  };
  const codeReviewOffer = useCodeReviewOffer({ ...offerMoment, due: lineLatch?.next === 'code_review', clear: listIntroClear && updateDialog === null && !restarting, on: settings?.code_review?.on === true });
  const reviewWelcome = useReviewWelcome({ ...offerMoment, due: lineLatch?.next === 'review_welcome', clear: reviewWelcomeClear(route, { search: searchOpen, compose: compose !== null }) && updateDialog === null && !restarting, on: reviewOnly });
  const offerLinesFree = linesFree && ![codeReviewOffer.stage, reviewWelcome.stage].some((stage) => stage === 'open' || stage === 'claimed');
  const inlineAsk = notifyAgain && notifyAgainThread !== null;
  // The ask drawn rows imply (`firstRunAsk`: the Inbox holds a thread); `ask` waits for a list read's flush.
  const listAsk = notifications.firstRunAsk;
  // Nothing is decided before the settings are read: they can come after the rows, and the line would stay away all load.
  const listLine = usePlacedListLine(listAsk && offerLinesFree && !inlineAsk ? 'ask' : notifications.slept && notifications.permission === 'granted' && offerLinesFree ? 'slept' : null, (line) => (line === 'ask' ? listAsk !== null && !inlineAsk : notifications.slept !== null && notifications.permission === 'granted'), settings !== null && latest && shown && route.page === 'inbox' ? `${shown.some((group) => group.threads.length > 0)}|${route.project}|${route.machine}|${route.agent}|${route.tag}` : null);
  // One of the line's dialogs is claimed or open now: the load arms nothing else meanwhile (`lineLatch`).
  const stagesBusy = [voiceIntro.stage, snoozeIntro.stage, boardReveal.stage, broReveal.stage, agentRulesReveal.stage, routinesReveal.stage, workDecisionsReveal.stage, gridNoticeReveal.stage, personalAgentsReveal.stage, grillMeTipReveal.stage, themeChooser.stage, starReveal.stage, codeReviewOffer.stage, reviewWelcome.stage].some((stage) => stage === 'claimed' || stage === 'open');
  useEffect(() => setLineStagesBusy(stagesBusy), [stagesBusy]);
  // The agent-note dialog's moment (approval "inbox-one-time-dialogs": day 0 is setup, one after another): once the
  // tour's screens are gone (the entry screen, its intro, the tour itself), and only when the Inbox's line says this
  // load may (`reveal.setup`: never within the gap of another dialog). Then the
  // claim (`POST /api/inbox/reveal` `agent_note`) stamps the day, so two tabs never both show it; an older Inbox
  // without the line answers with an error, and the dialog shows as before.
  const agentNoteReady =
    agentsSettled &&
    latest !== null &&
    soundSettled &&
    soundDialog === 'none' &&
    updateDialog === null &&
    !restarting &&
    route.page !== 'settings' &&
    route.page !== 'tour' &&
    !showTourEntry &&
    !tourIntroShown &&
    // Code review's day-0 offer goes first (its claim then keeps the day, so the note waits for the next free one).
    codeReviewOffer.settled &&
    !reviewOnly;
  useEffect(() => {
    if (!agentNoteReady || agentNoteDecided.current) return;
    let cancelled = false;
    const decide = () => {
      if (cancelled || agentNoteDecided.current || replyInProgress() || openQuestionHere() || askingBrowser()) return false;
      agentNoteDecided.current = true;
      const model = agentsRef.current;
      const rows = model ? noteQuestionRows(model) : [];
      // Not on this load (the line's gap): decided, so the notification lines need not wait for it.
      if (rows.length === 0 || !model || settingsRef.current?.reveal?.setup === false) {
        setAgentNoteSettled(true);
        return true;
      }
      void inboxApi
        .claimReveal(
          'agent_note',
          undefined,
          rows.map((row) => row.id),
        )
        .then(
          (answer) => answer.show,
          (cause) => !(cause instanceof InboxApiError) || cause.status === 404 || cause.status === 422,
        )
        .then((show) => {
          if (show) setAgentNote({ rows });
          setAgentNoteSettled(true);
        });
      return true;
    };
    if (decide()) return;
    const timer = setInterval(() => {
      if (decide()) clearInterval(timer);
    }, 700);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [agentNoteReady]);
  // The connect line (approval "inbox-agent-note-auto"; ConnectLine): once the agents are read (the run that opened the
  // window has finished connecting and writing notes), the news not said yet shows above the list and on the first-run
  // screen, quiet, never a dialog. Fixed for this load, said at once (`POST /api/inbox/agents/seen`), on every device.
  useEffect(() => {
    if (connectLine !== null || !agentsSettled || !agents || !settings) return;
    const news = connectLineNews(agents);
    if (!news) return;
    setConnectLine(news);
    void inboxApi.agentsSeen(news.report?.at ?? null, news.notes).then(agentsRead).then(setAgents, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, agentsSettled, settings?.via, connectLine]);
  const connectLineEl =
    connectLine && connectLine !== 'gone' ? (
      <ConnectLine
        report={connectLine.report}
        notes={connectLine.notes}
        onDismiss={() => setConnectLine('gone')}
        onSettings={() => {
          setConnectLine('gone');
          go({ page: 'settings', project: null, thread: null, section: 'agents' });
        }}
      />
    ) : null;
  // Started, and the content cannot be had: the tour leaves without a word, back where it was started (the
  // first-run screen, Settings), recording nothing.
  useEffect(() => {
    if (!tourOn || !tourContent.unavailable) return;
    setTourUnavailable(true);
    tourEnding.current = true;
    writeRoute(routeOf(tourReturn.current), { replace: true });
    landFocusAfterTour();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourOn, tourContent.unavailable]);
  // No settings: read again (1 s, doubling to 15 s), so a hung read never leaves the window without them; the first-run screen draws after 1.5 s.
  const settingsMissing = settings === null && latest !== null;
  useEffect(() => {
    if (!settingsMissing) return;
    let gone = false;
    let delay = 1000;
    let timer: ReturnType<typeof setTimeout>;
    const late = setTimeout(() => !gone && setSettingsLate(true), SETTINGS_LATE_MS);
    const again = () => {
      timer = setTimeout(async () => {
        if (gone) return;
        await refreshSettings();
        delay = Math.min(delay * 2, 15000);
        if (!gone) again();
      }, delay);
    };
    again();
    return () => {
      gone = true;
      clearTimeout(timer);
      clearTimeout(late);
    };
  }, [settingsMissing, refreshSettings]);

  // A dock tab already has room. Leave the sidebar in place.
  const fileOpen = route.page === 'inbox' && !!route.thread && (phone || !chatPage) && !!(route.file || route.ref);
  // A thread opened from a Board card (`#thread=…&card=crd_…`): it takes the list's place, led by
  // "‹ Board" and a chip naming the card; both go back to the opened card.
  const fromCard = route.page === 'inbox' && route.thread && route.card ? route.card : null;
  // The thread in full screen: only on a desktop thread beside the list (not a phone, a stacked window or a card's).
  const full = threadFull && route.page === 'inbox' && !!route.thread && !phone && !fromCard && !stack.thread;
  // The Sidebar tip (sidebarTip.ts): once, beside the docked sidebar, at the reveals' calm moment, a desktop only. Outside the
  // line, and behind it: never with the star ask armed or another reveal shown, claiming or open (it lets those go first).
  const sidebarDocked = !phone && route.page === 'inbox' && sidebarOpen && !fileOpen && !sidebarHeld && !full;
  const sidebarCustomizing = useSidebarCustomizerOpen();
  const sidebarTip = useSidebarTip({
    due: !phone && !tourOn && sidebarTipDue(settings) && lineLatch !== null && !lineLatch.aside.includes('star'),
    blocked: revealBlocked || otherRevealActive || starReveal.stage === 'open' || starReveal.stage === 'claimed' || sidebarCustomizing,
    sidebar: sidebarDocked,
    listLoaded: lineLatch !== null,
    firstRun,
    thread: route.page === 'inbox' ? (route.thread ?? null) : null,
    rows: snoozeIntroRows,
    clear: listIntroClear,
    place: `${route.thread}|${route.project}|${route.machine}`,
    heldBack: revealHeldBack,
    toast: toast !== null,
    idle: pageIdle,
  });
  if (sidebarTip.stage !== 'none') sidebarTipSpent.current = true;
  // The tip claimed or up: the load arms nothing else meanwhile and reads the line again (`lineBusy`), as a dialog's claim does.
  const sidebarTipBusy = sidebarTip.stage === 'claimed' || sidebarTip.stage === 'open';
  useEffect(() => setLineTipBusy(sidebarTipBusy), [sidebarTipBusy]);
  // The thread's message rail: shown or not (every window), and its one-time pointer (thread/tickRailPref.ts): not on a stale page.
  useTickRailHost(settings, settings?.reveal?.rail_tip === true && !tourOn && !firstRun && !blockedButGap && !lineBusy && !sidebarTipBusy && !stalePage.inbox, showToast, say);
  threadFullRef.current = full;
  // Every way out of full screen (‹ Inbox, Escape, ⌘B): the sidebar and the list come back as the window has room.
  const leaveFull = () => {
    holdSidebarIfTight();
    setThreadFull(false);
  };
  leaveFullRef.current = leaveFull;
  const backToCard = () =>
    close({ page: 'board', project: route.boardProject ?? null, initiative: route.boardInitiative ?? null, thread: null, board: route.board ?? 'lanes', card: fromCard });
  const guideMessage = route.guide && thread && thread.thread_id === route.thread ? (thread.messages.find((m) => m.id === route.guide && m.guide) ?? null) : null;
  useShellCover(rootRef, !!guideMessage, phone && (searchOpen || !!compose || (decisionModeOn && !!decide && !decide.tucked)));
  // The review is at the place the address named: the address lets it go, so a reload opens it at the top.
  const landGuide = () => {
    const now = routeRef.current;
    if (now.guideAt) writeRoute({ ...now, guideAt: null }, { replace: true });
  };
  // Linked machines: the open thread's machine is away, so its read failed: "MacBook asleep since …", and the answers
  // held for it. A phone and a stacked window show this in the thread's place too, so a held answer is never out of sight.
  const openOwner = route.thread ? machines.linked.find((m) => m.id === machineOf(route.thread!)) : undefined;
  const threadAway = openOwner ? threadAwayLine(openOwner) : null;
  // Or two linked machines claim it, which the thread's place says plainly.
  const threadLoad = paneReads.view(panes.active).load;
  const openWaits = !!route.thread && !(thread && thread.thread_id === route.thread) && threadLoad?.threadId === route.thread;
  const awayWait = openWaits && (((!!threadAway || !!threadLoad?.waiting) && threadLoad?.state === 'failed') || threadLoad?.state === 'refused');
  // The screen on top, which a phone shows alone (inbox.css): the list, a thread, a file.
  // A thread is on top once it has loaded, so a phone keeps the list until there is a thread to show (or its machine is away).
  // A link into a thread in Reviews waits for the rows: drawn before them, the whole thread would show and then fold.
  const reviewRowsPending = !!route.reviews && ((settings === null && !settingsReadFailed) || (pullsShown && !pulls.reviews && !pulls.error));
  const threadReady = !!thread && thread.thread_id === route.thread && !reviewRowsPending;
  const view =
    route.page === 'inbox'
      ? fileOpen
        ? 'file'
        : route.thread && (threadReady || chatPage || awayWait || isInboxLaterId(route.thread)) // A scheduled New message's page (compose/LaterThread.tsx) reads no thread.
          ? 'thread'
          : 'list'
      : route.page;
  // A screen pushed over a shallower one slides in on a phone (inbox.css `data-enter`); one uncovered by
  // closing what was over it (a file back to its thread) does not slide again.
  const viewDepth = (v: string) => (v === 'file' ? 2 : v === 'thread' ? 1 : 0);
  const lastView = useRef(view);
  const entered = useRef<string | null>(null);
  if (lastView.current !== view) {
    entered.current = viewDepth(view) > viewDepth(lastView.current) ? view : null;
    lastView.current = view;
  }

  // A thread that covers the list (stack.ts) takes the focus with it, and gives it back to
  // its row: the list is hidden under it, so focus left on the row clicked (or on the pane's Back) would
  // sit on something nobody can see.
  // The list row that last had focus, and the one to return to on Back (see the resize effect below).
  const listFocus = useRef<string | null>(null);
  const returnRow = useRef<string | null>(null);
  const focusFrom = useRef<{ view: string; thread: string | null }>({ view, thread: null });
  // `‹ Inbox` in the thread's header with a file beside it: the thread whose row takes focus once the file
  // has closed and the list is back (the list is not drawn while the file is open, so it waits for the view).
  const backFromFile = useRef<{ thread: string; name: string | null; label: string } | null>(null);
  useEffect(() => {
    const before = focusFrom.current;
    focusFrom.current = { view, thread: view === 'thread' ? route.thread : null };
    if (before.view === view) return;
    const fromFile = backFromFile.current;
    backFromFile.current = null;
    if (phone) return;
    if (fromFile && before.view === 'file' && view === 'thread' && route.thread === fromFile.thread) {
      // After the stack is measured for the new layout: say what actually happened.
      requestAnimationFrame(() => {
        const covered = rootRef.current?.dataset.stack?.split(' ').includes('thread') ?? false;
        if (!covered) {
          focusFirst([{ row: fromFile.thread }, 'section.ib-pane h2.ib-subject']);
          say(`${fromFile.label} list shown.${fromFile.name ? ` ${fromFile.name} closed.` : ''}`);
        } else {
          // No room for the list beside the thread even without the sidebar: the thread covers it, as when stacked.
          focusFirst(['section.ib-pane [data-stack-back]', 'section.ib-pane h2.ib-subject']);
          say(`${fromFile.name ?? 'The file'} closed.`);
        }
      });
      return;
    }
    if (stack.thread && view === 'thread' && before.view === 'list') {
      focusFirst(['section.ib-pane [data-stack-back]', 'section.ib-pane h2.ib-subject']);
    } else if (stack.thread && view === 'list' && before.view === 'thread' && before.thread) {
      // The row that had focus when the window stacked (below), else the thread's own row.
      const row = returnRow.current ?? before.thread;
      returnRow.current = null;
      focusFirst([{ row }, { row: before.thread }]);
    }
  }, [view, route.thread, stack.thread, phone]);
  // A PR's pane on the Reviews page (its launchpad, or a stack's page) covers the list the same way, and focus follows
  // it as it follows a thread (pulls/prPaneFocus.ts): opened or shrunk over the list, to its `‹ Reviews`; back, to its row.
  const prPane = route.page === 'reviews' && !route.layer ? (route.stack ?? null) : null;
  usePrPaneFocus(prPane, stack.thread, phone, focusFirst);

  // The window resized across the stacking width with a thread open. Into it: a list row that
  // had focus is now hidden under the pane (and redrawn), so focus would drop to the page; it goes to the
  // pane's `‹ Inbox` instead, and Back returns it to that row. Out of it: the pane's Back is
  // gone, so focus goes to the row the person came from, now beside the pane.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      // A row, or its hover action beside it (`.ib-rw[data-row]`).
      const row = target?.closest?.('.ib-listcol [data-thread-id], .ib-listcol [data-row]');
      listFocus.current = row ? (row.getAttribute('data-thread-id') ?? row.getAttribute('data-row')) : null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  // The list on screen changed: play the slide when one was armed (settle.ts),
  // and, after a key, never leave focus on the page. A row that had focus and
  // left the rows on screen (for folded Quiet) hands it to the row now in its
  // slot; Show (whose line goes away) hands it to the first row it brought in.
  const listOrder = useRef<readonly string[]>([]);
  // A compose send's thread, lit once (the Show light, no new motion) when its row is on screen in this commit. A row
  // that is not (another project or filter, a covered list) gets nothing, now or later.
  useLayoutEffect(() => {
    if (!sentLight) return;
    setSentLight(null);
    const body = listBody(rootRef.current);
    if (!body?.getClientRects().length || !inList(body, sentLight.thread)) return;
    // A slide armed for this commit (below) plays first, as for Show.
    light(new Set([sentLight.thread]), slideFrom.current ? SHOW_LIT_AFTER_SLIDE_MS : 0);
  }, [sentLight, light]);
  // The last order that drew the open thread's row, kept when that row leaves the rows on screen: J / K step from its slot.
  const openSlot = useRef<{ thread: string; order: readonly string[] } | null>(null);
  const focusAfterShow = useRef(false);
  /** The row Back over a covered list focused (a key, or a stacked window's mouse Back), which its settle redraws in another group. */
  const refocusRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    const body = listBody(rootRef.current);
    const from = slideFrom.current;
    slideFrom.current = null;
    const order = from?.order ?? listOrder.current;
    if (body && from) playSettle(body, from);
    const showBefore = showFrom.current;
    showFrom.current = null;
    // The first row Show (or a refresh) brought in, in the list's order, its group opened with the press.
    let brought: string | undefined;
    if (showBefore && shown) {
      const ids = showBroughtIn(showBefore, shown);
      if (body) brought = listRowOrder(body).find((id) => ids.has(id));
      // A read that brings nothing in (Show again, a second refresh) leaves the light already on as it is.
      // Each lights when it is in view in the list (showLight.ts): Show never scrolls, and the rows out of view
      // wait for the reader, counted by the list's pill. Only that pill's press goes to them.
      if (ids.size > 0) light(ids, from ? SHOW_LIT_AFTER_SLIDE_MS : 0, body);
    }
    const shownAll = focusAfterShow.current;
    focusAfterShow.current = false;
    const gone = listFocus.current;
    const refocus = refocusRow.current;
    refocusRow.current = null;
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (body && lost && refocus && inList(body, refocus)) {
      focusRow(body, refocus);
    } else if (body && lost && shownAll) {
      // The first row Show brought in; else the first row that was not drawn before (a group it opened), else the top.
      const rows = listRowOrder(body);
      const was = new Set(order);
      const to = brought ?? rows.find((id) => !was.has(id)) ?? rows[0];
      if (to) focusRow(body, to);
    } else if (body && lastInput() === 'keyboard' && gone && lost && inList(body, gone)) {
      // The row is still on screen but was drawn again (its section changed under a held list): focus follows it.
      focusRow(body, gone);
    } else if (body && lastInput() === 'keyboard' && gone && lost) {
      const next = rowInSlot(order, gone, (id) => inList(body, id));
      if (next) focusRow(body, next);
      else [...body.querySelectorAll<HTMLElement>('button.ib-band')].find((el) => el.getClientRects().length > 0)?.focus({ preventScroll: true });
    }
    if (body) listOrder.current = listRowOrder(body);
    const open = routeRef.current.thread;
    if (open && order.includes(open) && !listOrder.current.includes(open)) openSlot.current = { thread: open, order };
  }, [shown]);
  const stackedBefore = useRef({ thread: stack.thread });
  useEffect(() => {
    const was = stackedBefore.current;
    stackedBefore.current = { thread: stack.thread };
    if (phone) return;
    const active = document.activeElement as HTMLElement | null;
    const lost = !active || active === document.body || active.getClientRects().length === 0 || getComputedStyle(active).visibility === 'hidden';
    if (view === 'thread' && was.thread !== stack.thread) {
      if (stack.thread) {
        if (listFocus.current && (lost || active?.closest('.ib-listcol'))) {
          returnRow.current = listFocus.current;
          focusFirst(['section.ib-pane [data-stack-back]', 'section.ib-pane h2.ib-subject']);
        }
      } else if (lost) {
        const row = returnRow.current ?? route.thread;
        returnRow.current = null;
        if (row) focusFirst([{ row }]);
      }
    }
  }, [stack.thread, view, route.thread, phone]);

  // Remote launch: where the person last started an agent on each machine, from the merged list's launched rows.
  // The rows the window has: where the sidebar's Agents section finds each agent's thread, and the last agent started.
  const composeLastAgent = useMemo(() => lastLaunchAgent(windowRows), [windowRows]);
  useComposerOpener(openCompose, composeLastAgent, showToast);
  // "+" on project rows (F1-F7): on while launch is on. This computer's launch block says
  // which rows can start anything (agents, the folder still there): read when "+" comes on, when the tab is shown, and
  // when the projects change; never on a timer.
  const plusOn = projectPlusOn(settings?.launch?.enabled);
  const [plusHere, setPlusHere] = useState<InboxComposeLaunch | null>(null);
  const projectCount = projects.length;
  useEffect(() => {
    if (!plusOn) return;
    let live = true;
    const read = () => {
      if (document.visibilityState === 'hidden') return;
      inboxApi.composeSessions(null, null).then(
        (got) => live && setPlusHere(got.launch ?? null),
        () => {},
      );
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', read);
    };
  }, [plusOn, projectCount]);
  const composeLaunched = useMemo(() => launchHistory(latest ? [...latest.sections.flatMap((section) => section.threads), ...(latest.snoozed ?? [])] : []), [latest]);
  // The project compose treats as current: the list's filter, else the open thread's.
  const composeCurrent = (() => {
    const id = route.page === 'inbox' ? (route.project ?? thread?.project.id ?? null) : null;
    const folder = id ? projects.find((p) => p.id === id) : null;
    return folder ? { id: folder.id, root: folder.root, name: folder.name } : thread && route.thread ? { id: thread.project.id, root: thread.project.root, name: thread.project.name } : null;
  })();

  // The last step’s notifications line (choice 6): asked on the click, in the screen's "Try it".
  const tourAskKind = tourRealStep && !tourAskHidden && notifications.permission !== 'unsupported'
    ? notifications.permission === 'denied'
      ? 'blocked'
      : notifications.permission === 'granted' && settings?.notifications.enabled
        ? null
        : 'ask'
    : null;
  const firstRunScreen = (opts: { tour: boolean }) => (
    <EmptyState
      context={context}
      agents={agents}
      agentsUnavailable={agentsSettled && agents === null ? 'failed' : null}
      onRetry={() => void refreshAgents()}
      sessions={firstRunSessions}
      onAgents={setAgents}
      onMessage={(session, opener) => openCompose({ session }, opener)}
      heading={opts.tour ? 'Now, let’s connect your agents' : undefined}
      lead={opts.tour ? 'Back in your own Inbox. Nothing from the tour was kept.' : undefined}
      onTakeTour={opts.tour || !settings?.tour || tourUnavailable ? undefined : startTour}
      tryPrompt={opts.tour ? TOUR_FIRST_QUESTION_PROMPT : undefined}
      ask={
        opts.tour ? (
          tourAskKind ? (
            <NotificationAsk
              kind={tourAskKind}
              firstRun
              soundOn={sound.settings.enabled}
              movedFrom={null}
              onTurnOn={notifications.turnOn}
              onNotNow={() => setTourAskHidden(true)}
              // The last step: Settings → General, where notifications are, and the tour counts as finished.
              onSettings={() => endTour('finish', { page: 'settings', project: null, thread: null, section: 'general' })}
            />
          ) : notifications.permission === 'granted' && settings?.notifications.enabled ? (
            <div className="ib-tour-notified" data-tour-notified="">
              <Icon name="check" size={15} />
              <span>Notifications are on for this address.</span>
              <button type="button" className="ib-btn ib-ghost ib-sm" onClick={() => notifications.sendTest()}>
                Send a test notification
              </button>
            </div>
          ) : null
        ) : // On this computer and on the owner's other devices (owner ruling 2026-11-11).
        connectLineEl || (notifications.firstRunAsk && askLinesFree && agentNoteSettled && !agentNoteOpen) ? (
          <>
            {connectLineEl}
            {notifications.firstRunAsk && askLinesFree && agentNoteSettled && !agentNoteOpen && (
              <NotificationAsk
                kind={notifications.firstRunAsk}
                firstRun
                soundOn={sound.settings.enabled}
                movedFrom={settings?.notifications.allowed_origin ?? null}
                onTurnOn={notifications.turnOn}
                onNotNow={notifications.notNow}
                onSettings={() => go({ page: 'settings', project: null, thread: null, section: 'general' })}
              />
            )}
          </>
        ) : null
      }
    />
  );

  const reviewView = useAppReviewView({ route, pulls, pullsShown, thread, projectNames, go });
  // The Reviews list: on its own page, or beside a thread opened from it (the thread pane is the Inbox's own).
  const reviewsList = (project: string | null, view: PullFilter, threadId: string | null) => {
    // A PR opened from a project's drawing closes back to it (its own page only).
    const drawingKept = systemKept(route, systemOnHere && !threadId);
    return (
    <PullsPage
      state={pulls}
      {...pullsPageAddress(route, threadId)}
      threadId={threadId}
      onHide={threadId && !stack.thread ? () => setThreadFull(true) : undefined}
      project={project}
      filter={view}
      projects={projects}
      projectNames={projectNames}
      phone={phone}
      // A window too narrow for the list and the PR's pane: the pane covers the list, as a thread does (stack.ts).
      stacked={stack.thread}
      onNew={() => openCompose({ review: {} })}
      onOpenStack={(id) => (id ? writeRoute({ page: 'reviews', project, view, thread: null, stack: id, layer: null, ...drawingKept }, { replace: !!route.stack && !phone }) : closeInPlace({ page: 'reviews', project, view, thread: null, stack: null, layer: null, ...drawingKept }))}
      onScope={({ filter, project: next }) => go(threadId ? { ...route, reviews: { project: next, view: filter } } : { page: 'reviews', project: next, view: filter, thread: null, stack: null, ...drawingKept })}
      onReview={(stack, layer, scope) => go({ page: 'reviews', project, view, thread: null, stack, layer, scope, ...drawingKept })}
      system={
        systemOnHere && !threadId
          ? {
              projects: systemProjects.projects,
              open: route.system ?? null,
              sheet: route.sheet ?? null,
              full: route.full === true,
              // Picking a project opens its drawing in place of a PR's pane; the list keeps its filter.
              onOpen: (system) => (system ? go({ ...route, stack: null, layer: null, system, sheet: null, full: false }) : close({ ...route, system: null, sheet: null, full: false })),
              onSheet: (sheet) => writeRoute({ ...route, sheet }, { replace: true }),
              onFull: (full) => (full ? go({ ...route, full: true }) : close({ ...route, full: false })),
              onMenu: systemProjects.reload,
            }
          : null
      }
      onOpenThread={(id, replace, reply) => {
        if (reply) setReplyFor(id);
        if (typeof reply === 'string') setAskReply({ threadId: id, words: reply });
        writeRoute({ page: 'inbox', reviews: { project, view }, project: null, thread: id }, { replace: !!replace });
      }}
      onOpenCard={boardEnabled ? (cardId) => go({ page: 'board', project: null, thread: null, board: 'lanes', card: cardId }) : undefined}
      onNewReview={(pick, opener, ask) => openCompose({ review: ask ? { pick, ask } : { pick } }, opener)} onReviewLocal={(review, opener) => openCompose({ review }, opener)}
      onOpenGuide={(id, messageId) => go(guideRoute({ project, view }, id, messageId))} onOpenPicture={(id, attachmentId, messageId) => go(pictureRoute({ project, view }, id, attachmentId, messageId))}
      prsSummary={sheetHead}
      onToast={showToast}
      onPullRequests={() => go({ page: 'prs', project, view, thread: null })}
      prBoard={
        <SheetPage
          mode="pane"
          {...sheetShared}
          view={paneView}
          onView={setPaneView}
          onOpenPull={(pull, stack) => go(boardPull(pull, stack, { page: 'prs', project, view, thread: null, stack: stack.id, layer: pull.key, scope: 'layer', prsFrom: 'reviews' }))}
          onOpenStack={(stack) => go({ page: 'prs', project, view, thread: null, stack: stack.id, layer: null })}
          layout={paneLayout}
          onLayout={setPaneLayout}
        />
      }
    />
    );
  };
  /** The Board's ⋮ Refresh (BoardPage's `onChanged` with no card), and Shift+R on the Board. */
  const refreshBoard = () => {
    void refreshCards();
    because('manual'); void refreshList(false);
  };
  /** A board tile's click: a single open PR Reviews lists opens its launchpad; anything else `view`, the PR view. */
  const boardPull = (pull: InboxPull, stack: InboxPullStack, view: Route): Route => {
    const opens = tileOpens(pull, stack, pulls.model);
    return opens === 'pull' ? view : { page: 'reviews', project: view.project ?? null, view: view.view === 'docket' ? 'docket' : undefined, thread: null, stack: opens.launchpad, layer: null };
  };
  /** Where the board is: its own page on a phone, Reviews' right pane on a desktop. */
  const prsHome = (from: Route): Route => (phone ? { page: 'prs', project: from.project ?? null, view: from.view, thread: null, prsView: from.prsView } : { page: 'reviews', project: from.project ?? null, view: from.view, thread: null });
  /** A PR's Back, opened from the board in Reviews, from the board, or from a stack's page. */
  const prsBack = (from: Route): Route =>
    from.prsFrom === 'reviews' ? { page: 'reviews', project: from.project ?? null, view: from.view, thread: null } : from.prsFrom === 'sheet' ? prsHome(from) : { ...from, layer: null, scope: 'layer', prsFrom: 'stack' };
  let main: ReactNode;
  const keepList = route.page === 'settings' || route.page === 'accounts';
  let drawPanes = false, listPage = false;
  if (tourOn && !tourFixture) {
    main = <TourLoading />;
  } else if (tourOn && tourFixture && tourState.step < TOUR_STEPS) {
    main = (
      <TourMain
        fixture={tourFixture}
        state={tourState}
        dispatch={dispatchTour}
        phone={phone}
        stacked={stack}
        reduced={reducedMotion}
        say={say}
        onDegraded={degradeTour}
        onUi={setTourUi}
        onCompose={openTourComposeOrNudge}
        onNudge={nudgeTour}
      />
    );
  } else if (tourOn) {
    main = firstRunScreen({ tour: true });
  } else if (route.page === 'settings') {
    main = (
      <SettingsPage
        settings={settings}
        onTakeTour={settings?.tour ? startTour : undefined}
        context={context}
        error={settingsError}
        onToggleTool={toggleTool}
        onToggleExperimental={(next, feature) => void toggleExperimental(next, feature)}
        onToggleDecisionMode={(next) => void toggleDecisionMode(next)}
        onToggleCookieHost={(next) => void toggleCookieHost(next)}
        landOnExperimental={route.experimental === true}
        onToggleBoard={(next) => void toggleBoard(next)}
        onToggleSteps={(next) => void toggleSteps(next)}
        onToggleScheduled={(next) => void toggleScheduled(next)}
        onToggleFloatDrafts={(next) => void toggleFloatDrafts(next)}
        onToggleMarkReadWarning={(next) => void toggleMarkReadWarning(next)}
        onToggleCodeReview={(next) => void toggleCodeReview(next)}
        onToggleFullInbox={(next) => void toggleFullInbox(next)}
        onToggleSystem={(next) => void toggleSystem(next)}
        onToggleChapterDiagrams={(next) => void toggleChapterDiagrams(next)}
        systemProjects={systemProjects.projects}
        agents={agents}
        onAgents={setAgents}
        onPrompts={(prompts) => setSettings((current) => (current ? { ...current, prompts } : current))}
        machines={machineViews ?? undefined}
        onMachineUpdate={pageOffersUpdates(settings) ? (id) => setMachineUpdateOpen({ id, snooze: false }) : undefined}
        onMachinesChanged={() => {
          const mark = machineViewsGate.mark();
          inboxApi.machines().then((next) => machineViewsGate.read(mark, next.machines), () => {});
          because('linked'); void refreshList(false);
        }}
        onToggleTailscale={(next, replaceExposed) => void toggleTailscale(next, replaceExposed)}
        tailscaleBusy={tailscaleBusy}
        permission={notifications.permission}
        onToggleNotifications={notifications.setEnabled}
        notifyReach={notifications.reach}
        onTestNotification={notifications.sendTest}
        onDeleteThread={deleteThread}
        onDeleteProject={deleteProject}
        store={store}
        storeError={storeError}
        onReadStore={readStore}
        sound={settings?.sound ? sound : undefined}
        archived={<ArchivedBlock refreshKey={latest?.cursor ?? null} onUnarchive={unarchiveFromSettings} />}
        activity={
          <ActivityChart
            projects={ownProjects}
            names={projectNames}
            project={routeOf(settingsReturn.current).project ?? null}
            phone={phone}
            refreshKey={latest?.cursor ?? null}
            onOpenThread={(thread, project) => go({ page: 'inbox', project, thread })}
          />
        }
        archivedTotal={archivedTotal}
        rowsPreview={rowsPagePreview}
        aboutDot={pageUpdate ? true : pageCheckFailing ? 'check-failing' : false}
        updateRow={
          settings && pageOffersUpdates(settings) ? (
            <GeneralUpdateRow
              version={latest?.version ?? settings.version ?? 'dev'}
              details={updateDetails}
              update={pageUpdate}
              restarting={restarting}
              checking={checking}
              failing={updateDetails?.check.failing ?? pageCheckFailing}
              onCheckNow={() => void checkNow()}
              onUpdate={pressUpdate}
              onWhatsNew={openWhatsNew}
            />
          ) : undefined
        }
        about={
          <AboutBlock
            version={latest?.version ?? settings?.version ?? 'dev'}
            details={updateDetails}
            switches={settings?.updates}
            checking={checking}
            error={null}
            onCheckNow={() => void checkNow()}
            onToggle={(change) => void saveUpdateSwitches(change)}
            update={pageUpdate}
            updates={pageOffersUpdates(settings)}
            whatsNewRunning={settings?.via === 'tailnet'}
            onUpdate={pressUpdate}
            onWhatsNew={pageWhatsNew ? openWhatsNew : undefined}
            where={
              settings
                ? { data: tildePath(settings.data_dir, settings.home), mcpUrl: settings.mcp_url, mcpCommand: shellLine(settings.mcp_command) }
                : null
            }
          />
        }
        section={route.section ?? null}
        pairing={route.pair === true}
        agentDecisions={route.agentDecisions}
        onBackToPrompts={() => close({ page: 'settings', project: null, thread: null, section: 'prompts' })}
        phone={phone}
        onSection={(section) =>
          section === null && phone ? close({ page: 'settings', project: null, thread: null, section: null }) : go({ page: 'settings', project: null, thread: null, section })
        }
        onPairing={open => (open ? go : close)({ page: 'settings', project: null, thread: null, section: 'devices', pair: open })}
        onBack={() => pageBackRef.current()}
        onRetry={() => {
          setSettingsError(null);
          void refreshSettings();
        }}
      />
    );
  } else if (route.page === 'whats-new') {
    main = (
      <WhatsNewPage
        version={whatsNewVersion}
        model={whatsNew}
        error={whatsNewError}
        releases={whatsNewReleases}
        update={pageUpdate}
        onBack={() => pageBackRef.current()}
        onUpdate={pressUpdate}
        onOpenRelease={(version) => go({ page: 'whats-new', project: null, thread: null, version })}
        onRetry={() => {
          whatsNewRetryFor.current = whatsNewVersion;
          setWhatsNewRetry((n) => n + 1);
        }}
        onTakeTour={
          settings?.tour && !tourUnavailable && settings.tour.seen_at === null && settings.tour.skipped_at === null && settings.tour.finished_at === null ? startTour : undefined
        }
      />
    );
  } else if (route.page === 'board' && boardEnabled === false) {
    // The Board is off: a #board link says so, with the one way to turn it on (nothing else of it shows).
    main = <BoardOff onTurnOn={() => void toggleBoard(true)} error={settingsError} />;
  } else if (route.page === 'board' && boardEnabled === null) {
    main = <section className="ib-bpage" aria-busy="true" data-board-page="" />;
  } else if (route.page === 'board') {
    // The opened card's threads and a sent card's ticks read the list's rows (pins included).
    const rowById = new Map<string, InboxListRow>();
    for (const section of latestGroups) for (const row of section.threads) rowById.set(row.thread_id, row);
    for (const row of latest?.pins ?? []) if (!rowById.has(row.thread_id)) rowById.set(row.thread_id, row);
    // The cards' own answer names threads the list leaves out (archived): the opened card still names them.
    for (const [id, row] of Object.entries(cards?.threads ?? {})) if (row && !rowById.has(id)) rowById.set(id, row);
    main = (
      <BoardPage
        view={route.board ?? 'lanes'}
        model={cards}
        error={cardsError}
        visitLook={boardVisit ? boardVisit.look : (cards?.seen_seq ?? null)}
        machineLooks={boardVisit?.looks}
        machines={machines}
        handled={boardVisit?.handled ?? EMPTY_SET}
        projects={projects}
        homeProjects={ownProjects}
        // The filtered project, else the project of the card heard from last, else the first.
        defaultProject={newCardProject(boardFilter, ownProjects, cards?.cards ?? [])}
        home={settings?.home ?? null}
        mcpCommand={settings?.mcp_command ?? null}
        phone={phone}
        openCard={route.card ?? null}
        onOpenCard={(id) => {
          if (id) handleCard(id);
          const next: Route = { page: 'board', project: route.project, initiative: boardInitiative, thread: null, board: route.board ?? 'lanes', card: id };
          // Another card replaces the open one's entry; opening the first and closing are entries of their own (a phone's Back closes it).
          if (id === null && route.card) close(next);
          else writeRoute(next, { replace: !!route.card && id !== null });
        }}
        rowOf={(threadId) => rowById.get(threadId) ?? null}
        onView={(next) => go({ page: 'board', project: route.project, initiative: boardInitiative, thread: null, board: next })}
        project={boardFilter}
        // The filter is a place, like the list's project: each pick is a history entry, and Back undoes it.
        onProject={(project) => {
          // An opened card stays open while the Board still shows it.
          const open = route.card ? cardById(cards?.cards, route.card) : undefined;
          go({
            page: 'board',
            project,
            initiative: boardInitiative,
            thread: null,
            board: route.board ?? 'lanes',
            card: open && (project === null || open.project_id === project) ? open.id : null,
          });
        }}
        initiative={boardInitiative}
        onClearFilter={() => go({ page: 'board', project: null, initiative: null, thread: null, board: route.board ?? 'lanes', card: route.card ?? null })}
        // The other half of the one filter: a pick is a history entry too, and Back undoes it.
        onInitiative={(initiative) => {
          const open = route.card ? cardById(cards?.cards, route.card) : undefined;
          const shows = open && cardsInInitiative([open], initiative, liveInitiatives(cards?.initiatives), projects).length > 0;
          go({ page: 'board', project: route.project, initiative, thread: null, board: route.board ?? 'lanes', card: shows ? open.id : null });
        }}
        onMove={moveCard}
        // A card that leaves the lanes from its right-click menu: the one toast, with Undo (`Z`).
        onToast={(next) => (next ? showToast(next) : dismissToast())}
        // One card, or select mode's several: all in one update, then one read (board/boardChanged.ts).
        onChanged={(changed) => takeBoardChanged(changed, { boardCard, handleCard, setCards, refreshBoard, refreshList })}
        onSeeDrops={seeDrops}
        tagsAcross={across}
        tidy={boardTidy}
        onOpenThread={(card, threadId) =>
          go({ page: 'inbox', project: null, thread: threadId, card: card.id, board: route.board ?? 'lanes', boardProject: boardFilter, boardInitiative })
        }
        // The lane marks run this computer's gh / glab: asked once the settings are read.
        marks={settings !== null}
      />
    );
  } else if (route.page === 'prs' && pullsShown && route.stack && route.layer) {
    // A PR opened from the Sheet or a stack's page: the Inbox's own PR view, on the page's list.
    main = (
      <PullReview
        model={sheetPulls.model}
        modelError={sheetPulls.error}
        stackId={route.stack}
        layerKey={route.layer}
        scope={route.scope ?? 'layer'}
        onLayer={(layer, scope) => writeRoute({ ...route, layer, scope }, { replace: true })}
        onBack={() => close(prsBack(route))}
        onPosted={sheetPulls.refresh}
        onSent={() => {
          close(prsBack(route));
          showToast({ icon: 'check', lead: 'Verdict sent', detail: 'in the agent’s thread', speech: 'Your verdict was sent into the agent’s thread.' }, 5000);
        }}
      />
    );
  } else if (route.page === 'prs' && pullsShown && route.stack) {
    const stacks = sheetPulls.model ? inboxPullStacks(sheetPulls.model.pulls) : [];
    const stack = stacks.find((s) => s.id === route.stack || s.layers.some((l) => l.key === route.stack)) ?? null;
    main = (
      <StackPage
        stack={stack && stack.layers.some(inboxPullIsOpen) ? stack : null} id={route.stack} loading={!sheetPulls.model} board={sheetPulls.model} phone={phone}
        repoLabel={stack ? (repoLabels(stacks).get(`${stack.host}/${stack.repo}`.toLowerCase()) ?? stack.repo) : null}
        review={{ onNewReview: (pick, opener, ask) => openCompose({ review: ask ? { pick, ask } : { pick } }, opener), onOpenThread: sheetShared.onOpenThread, onAsked: sheetPulls.reload, reviews: pulls.reviews,
          onOpenGuide: (id, guide) => go(guideRoute(reviewsScope(), id, guide)), onOpenPicture: (id, file, msg) => go(pictureRoute(reviewsScope(), id, file, msg)) }}
        onBack={() => close(prsHome(route))}
        onOpenLayer={(pull, scope) => go({ ...route, layer: pull.key, scope: scope ?? 'layer', prsFrom: 'stack' })}
      />
    );
  } else if (route.page === 'prs' && pullsShown) {
    main = (
      <SheetPage
        {...sheetShared}
        view={route.prsView ?? 'open'}
        onView={(prsView) => writeRoute({ ...route, prsView }, { replace: true })}
        layout={route.prsLayout}
        onLayout={(prsLayout) => writeRoute({ ...route, prsLayout }, { replace: true })}
        onBack={() => close({ page: 'reviews', project: route.project ?? null, view: route.view, thread: null })}
        onOpenPull={(pull, stack) => go(boardPull(pull, stack, { ...route, stack: stack.id, layer: pull.key, scope: 'layer', prsFrom: 'sheet' }))}
        onOpenStack={(stack) => go({ ...route, stack: stack.id, layer: null })}
      />
    );
  } else if (route.page === 'prs') {
    main = <section className="ib-prs" aria-busy="true" data-prs-page="" />;
  } else if (route.page === 'reviews' && pullsShown && route.stack && route.layer) {
    main = (
      <PullReview
        model={pulls.model}
        modelError={pulls.error}
        stackId={route.stack}
        layerKey={route.layer}
        scope={route.scope ?? 'layer'}
        onLayer={(layer, scope) => writeRoute({ ...route, layer, scope }, { replace: true })}
        onBack={() => closeInPlace(layerClosed(route))}
        onPosted={pullsReloadRows}
        onSent={() => {
          closeInPlace(layerClosed(route));
          showToast({ icon: 'check', lead: 'Verdict sent', detail: 'in the agent’s thread', speech: 'Your verdict was sent into the agent’s thread.' }, 5000);
        }}
      />
    );
  } else if (route.page === 'reviews' && pullsShown) {
    main = reviewsList(route.project, route.view ?? 'all', null);
  } else if ((route.page === 'reviews' || route.reviews) && settings !== null && !codeReviewOn) {
    main = <ReviewsOff phone={phone} onSettings={() => go({ page: 'settings', project: null, thread: null, section: 'capabilities' })} />;
  } else if (route.page === 'reviews') {
    main = <div className="ib-listcol" aria-busy="true" />;
  } else if (route.page === 'grid' || route.page === 'spaces') {
    main = <HiddenPage route={route} settings={settings} gridOn={gridOn} phone={phone} outbox={outbox} bulk={bulk} go={go} />;
  } else if (route.page === 'scheduled') {
    main = <ScheduledRoute route={route} settings={settings} rows={windowRows} phone={phone} stacked={stack.thread} onToast={showToast} />;
  } else if (route.page === 'artifacts') {
    // The Artifacts wall (approval "inbox-artifact-stars"): a tile opens its file or guided review in its thread; Back comes here.
    main = (
      <ArtifactsWall
        pinned={route.pinned === true} shelf={route.shelf}
        onPinned={(pinned) => writeRoute({ page: 'artifacts', project: null, thread: null, pinned }, { replace: true })}
        onOpen={(row) => go(wallRowRoute(row))}
        phone={phone}
      />
    );
  } else if (route.page === 'accounts') {
    main = <AccountsPage phone={phone} threads={windowRows} />;
  } else if (route.page === 'drafts') {
    main = (
      <DraftsPage
        replies={replyDrafts}
        onOpenReply={(row) => go({ page: 'inbox', project: null, thread: row.thread_id })}
        drafts={drafts}
        error={draftsError}
        phone={phone}
        onOpen={(draft, opener) => openCompose({ draft }, opener)}
        onDelete={(draft) => void deleteDraft(draft)}
        onCompose={(opener) => openCompose({}, opener)}
      />
    );
  } else if (!latest || !shown) {
    const loading = loadError && <div className="ib-error" style={{ padding: 22 }}>{loadError}</div>;
    // The thread panel view has its two panes from the first paint, so a reload never draws the wide list first. Blank:
    // whether a thread opens here, or the first-run screen takes the window, is not known yet. The column's edge sets
    // the width the person dragged, as it does for the list that takes its place.
    main =
      panelView && !fileOpen && !fromCard ? (
        <>
          <div className="ib-listcol ib-narrow ib-resizable">
            {loading}
            <ListColumnEdge />
          </div>
          <div className="ib-pane" data-thread-panel-loading="" />
        </>
      ) : (
        <div className="ib-listcol">{loading}</div>
      );
  } else if (showTourEntry) {
    main = (
      <TourEntry
        model={tourEntryModel(agents, agentsSettled && agents === null ? 'failed' : null, new Set(firstRunSessions?.projects.flatMap((g) => g.sessions.map((x) => x.host)) ?? []))}
        onStart={startTour}
        onConnect={() => {
          saveTour({ skipped: true });
          // The real first-run screen takes the place of the entry screen: focus goes to its heading.
          requestAnimationFrame(() => requestAnimationFrame(() => focusFirst(['.ib-main .ib-empty h2'])));
        }}
      />
    );
  } else if (firstRun && settings === null && !settingsReadFailed && !settingsLate) {
    // The settings say whether the entry screen shows: a moment's wait, never a flash of the wrong screen.
    main = <div className="ib-listcol" aria-busy="true" />;
  } else if (firstRun) {
    if (settings === null) firstRunDrawnBare.current = true;
    main = firstRunScreen({ tour: false });
  } else {
    drawPanes = true;
    listPage = !fileOpen && !fromCard && !route.reviews && !chatPage;
    main = (
      <>
        {/* Full screen keeps the list for J/K, G I and its scroll position. */}
        {!fileOpen && !fromCard && route.reviews && pullsShown && reviewsList(route.reviews.project, route.reviews.view, route.thread)}
        {listPage && <InboxList columnId="ib-list"
          scope={route.project}
          // One project's list: its window name, the path beside it.
          title={listTitle}
          titleMark={filterTag ? <TagIcon className="ib-ic" /> : undefined}
          titleNote={filterTag && listSections ? tagListSummary(listSections.flatMap((section) => section.threads)) : null}
          path={filterProject ? tildePath(filterProject.root, settings?.home) : null}
          sections={listSections ?? filterShown(listShown ?? shown)}
          listFilter={listFilterSource}
          sort={listSortShown}
          filtered={filterProject !== null}
          projectNames={projectNames}
          machines={machines}
          machineScope={filterMachine?.id ?? null}
          hideAway={hideAway}
          onHideAway={setHideAway}
          // A stacked thread covers the list, which keeps its own width (and scroll) under it.
          narrow={(route.thread !== null || panelView || quietOpen) && !stack.thread}
          onHide={route.thread !== null && !stack.thread ? () => setThreadFull(true) : undefined}
          threadPanel={phone ? undefined : { on: threadPanelOn, onChange: setThreadPanelOn }}
          onCustomizeRows={() => go({ page: 'settings', project: null, thread: null, section: 'rows' })}
          archived={archivedHost}
          selectedThreadId={route.thread}
          lit={lit}
          notice={listNotice}
          covered={route.thread !== null && (phone || stack.thread || full)}
          unseenNew={unseenNew}
          onGoNew={goToNew}
          stale={staleNotice}
          ask={
            <>
              {/* What the last run connected and the notes written by themselves (ConnectLine), then a routine a cloud agent changed. */}
              {connectLineEl}
              <RoutineChangedLine />
              {/* The first real thread's inline ask (the tour's, once) stands in for this line while it shows. */}
              {listLine === 'ask' && listAsk ? (
                <NotificationAsk
                  kind={listAsk}
                  soundOn={sound.settings.enabled}
                  movedFrom={settings?.notifications.allowed_origin ?? null}
                  onTurnOn={notifications.turnOn}
                  onNotNow={notifications.notNow}
                  onSettings={() => go({ page: 'settings', project: null, thread: null, section: 'general' })}
                />
              ) : listLine === 'slept' && notifications.slept ? (
                <TabSleptLine slept={notifications.slept} onDismiss={notifications.dismissSlept} />
              ) : null}
            </>
          }
          // The title refreshes the list it names, the thread beside it staying open (the list adopts, as Show does).
          onRefresh={() => void refreshInbox(route.project, false)}
          // A phone's pull down from the list's top does the same, its ↻ spinning until the read lands (pullRefresh.ts).
          onPullRefresh={() => refreshInbox(route.project, false)}
          refreshSpin={refreshSpin && refreshSpin.scope === route.project ? refreshSpin.key : null}
          onShowNew={() => {
            // Show's line goes away with the press: after a key, focus goes to the first row it brought in.
            focusAfterShow.current = lastInput() === 'keyboard';
            listOrder.current = listRowOrder(listBody(rootRef.current));
            if (latestRef.current) showFrom.current = shown;
            settleList('all', true);
          }}
          // News outside a project or filter view: the whole Inbox, the open thread kept; another list shows whole.
          onShowAll={() => go({ page: 'inbox', project: null, thread: route.thread })}
          onOpen={openRow}
          onMarkRead={(row) => void markRead(row.thread_id, true)}
          onMarkUnread={(row) => void markUnread(row.thread_id)}
          onSendNow={(row) => void sendNowFromRow(row)}
          onRowAction={rowAction}
          bulk={bulk}
          onSnooze={snoozeOn ? (row, until) => void snooze(row, until) : undefined}
          snoozesOf={(row) => rowSnoozes(row, machines)}
          snoozeBlockedOf={(row) => (pageOffersUpdates(settings) ? snoozeBlockedBy(row, machines) : null)}
          onSnoozeBlocked={(row) => {
            const blocked = snoozeBlockedBy(row, machines);
            if (blocked) setMachineUpdateOpen({ id: blocked.id, snooze: true });
          }}
          pinned={pinsOn ? pinnedIds : undefined}
          onUnstar={pinsOn ? unstarRow : undefined}
          // "Keep starred above the list" (starredPills.ts): the starred threads as pills, with the sidebar section's actions.
          starred={pinRows ? { rows: pinRows, onOpen: openPinned, onAction: (row, action) => void pinAction(row, action, true) } : undefined}
          // Tag row colours (tagColours.ts): each row's tint and "Show tag colors" in the ⋮.
          tagColours={listColours ?? undefined}
          tidy={{
            ...listTidy,
            combine: async (pairs) => {
              const failed = await combineProjects(pairs.map((pair) => ({ from: pair.from.id, into: pair.into.id, intoName: pair.into.name })));
              listTidy.refresh();
              return failed;
            },
          }}
          onSearch={(opener) => openSearch(opener)}
          onCompose={(opener) => openCompose({}, opener)}
          phone={phone}
          reconnecting={reconnectLine}
          empty={
            listHeld ? null : recentEmpty ? <RecentViewEmpty /> : priorityEmpty ? <PriorityViewEmpty /> : listFilterEmpty ? (
              <ListFilterEmpty onClear={() => setListFilter(clearedFrom(listFilterPicks, listFilterScoped, filterTag !== null))} />
            ) : filterTag ? (
              <div className="ib-empty-list" data-tag-empty="">
                <b dir="auto">Nothing tagged {filterTag.name} yet</b>
                {threadTagsHost?.unused ? 'Open a thread, then choose Add tag in its ⋯ menu.' : 'Right-click a thread and choose Add tag.'}
              </div>
            ) : projectAllArchived(filterProject) ? (
              <div className="ib-empty-list" data-project-archived="">
                <b dir="auto">Everything in {listTitle} is archived.</b>
                It leaves the sidebar when you go elsewhere, and comes back when an agent writes there.{' '}
                <a href="#settings/archived">See archived threads</a>
              </div>
            ) : null
          }
        />}
        {(panelView || quietOpen) && !route.thread && (quietOpen ? <QuietPane /> : (
          <div className="ib-pane ib-pempty" data-thread-panel-empty="">
            <EmptyThreadPanel onOpen={(thread_id) => openRow({ thread_id })} />
          </div>
        ))}
      </>
    );
  }
  const refreshOpen = route.page === 'inbox' ? (windowPanes.allowed ? paneThread(panes, panes.active) : route.thread) : null;
  refreshRef.current = refreshAction(
    refreshKind({
      page: route.page,
      thread: route.thread,
      fromReviews: !!route.reviews,
      fromCard: !!fromCard,
      pullReview: !!(route.stack && route.layer),
      fileOpen,
      tourOn,
      boardOn: boardEnabled === true,
      pullsShown,
      listReady: !!latest && !!shown && !showTourEntry && !firstRun,
    }),
    {
      inbox: () => void refreshInbox(route.project, false),
      board: refreshBoard,
      reviews: pulls.refresh,
      thread: () => {
        if (refreshOpen) void refreshThread(refreshOpen);
      },
    },
  );

  const tourComposeOpen = tourOn && tourFixture && tourTransport && tourState.compose === 'open';
  return (
    <NativeDiagramProvider>
    <WaitingAgents.Provider value={waitingAgents}>
    <InitiativeTagsContext.Provider value={initiativeTags}>
    <LiveInitiativesContext.Provider value={liveTags}>
    <ThreadTagsContext.Provider value={threadTagsHost}>
    <SideButtonContext.Provider value={ask.sideButton}>
    <BesideContext.Provider value={!windowPanes.allowed ? null : besideOf(windowPanes,route.page === 'inbox' && !phone && !fileOpen && !fromCard && !stack.thread && !route.reviews && !route.full ? route.thread : null, holdSidebarIfTight, { toast: showToast, dismiss: (undo) => void (toastNow.current?.onUndo === undo && dismissToast()), rowOf: (id) => latestRows.get(id) ?? null })}>
    <div
      ref={rootRef}
      className="pn-inbox"
      // Tooltips (Tip, ui's HostTitle) portal here, so the window's tokens (the Soft switches) reach them.
      data-pn-tooltip-root=""
      data-view={tourOn ? (tourFixture && tourState.step < TOUR_STEPS ? tourView(tourState) : 'list') : view}
      data-enter={tourOn ? undefined : (entered.current ?? undefined)}
      // The tour draws its stacked layouts itself (tour/Tour.tsx): the window's stacking rules stay out of it.
      data-stack={!tourOn && (stack.thread || stack.file) ? [stack.thread && 'thread', stack.file && 'file'].filter(Boolean).join(' ') : undefined}
      // The thread in full screen: the list is hidden under it (inbox.css), not taken off the page.
      data-thread-full={full ? '' : undefined}
      data-steps-covered={phone && (searchOpen || compose || tourComposeOpen) ? '' : undefined}
      data-tour={tourOn ? String(tourState.step) : undefined}
    >
      {/* The sidebar's Customize panel (approval "inbox-sidebar-customize"): one for the window, beside the sidebar or, on a phone, a bottom sheet. */}
      {!tourOn && (
        <SidebarCustomizer
          drawn={customizerDrawnItems({ board: Boolean(boardEnabled), grid: gridOn, scheduled: scheduledOn, reviews: Boolean(pullsShown), usage: true, phone, reviewOnly })}
          machines={machines.all.length > 0} reviewOnly={reviewOnly}
          // Opened from Settings on a desktop, where the sidebar is closed: it opens, so the person sees each change.
          onOpen={() => {
            if (!phone && routeRef.current.page === 'settings') setSettingsSidebar(true);
          }}
        />
      )}
      {tourOn && (
        <TourBar
          step={tourFixture ? tourState.step : (route.step ?? 1)}
          phone={phone}
          arrivals={tourArrivals.count}
          onArrivals={() => endTour(tourRealStep ? 'finish' : 'exit', { page: 'inbox', project: null, thread: tourArrivals.thread })}
          onExit={() => endTour(tourRealStep ? 'finish' : 'exit')}
        />
      )}
      {!tourOn && route.page === 'inbox' && !route.reviews && (
        // The page's first stop (not beside the Reviews list, where the Inbox's list is not drawn) (approval "inbox-keyboard-keys-2026-11-07", item 6; WCAG 2.4.1): hidden until a Tab
        // reaches it, it passes the sidebar's stops and lands on the list as G I does, Single-key shortcuts on or off.
        <a
          href="#ib-list"
          className="ib-skip"
          data-skip-to-list=""
          onClick={(event) => {
            event.preventDefault();
            focusTheList();
          }}
        >
          Skip to the list
        </a>
      )}
      {/* A file beside the thread takes the sidebar's room (record 2.2): it closes on the same spring, and the person's choice stays as it was. */}
      <SidebarShell
        className="ib-shell"
        toggleNotice={sidebarToggleNotice}
        open={route.page === 'settings' ? settingsSidebar : sidebarOpen && !fileOpen && !sidebarHeld && !full}
        onOpenChange={(next) => {
          if (routeRef.current.page === 'settings') {
            setSettingsSidebar(next);
            return;
          }
          // ⌘B in full screen leaves it (the sidebar and the list come back) and keeps the person's stored choice. Not
          // while a file is open from it: closing the file comes back to the thread in full screen.
          if (next && full && !fileOpen) {
            leaveFull();
            return;
          }
          setSidebarHeld(false);
          changeSidebar(next);
        }}
        navigation={
          tourOn && !tourRealStep ? (
            <TourNavigation
              fixture={tourFixture}
              state={tourState}
              dispatch={dispatchTour}
              say={nudgeTour}
              onCompose={openTourComposeOrNudge}
              onSettings={() => endTour('exit', { page: 'settings', project: null, thread: null })}
            />
          ) : (
          <Sidebar
            page={route.page === 'tour' ? 'inbox' : fromCard ? 'board' : route.reviews ? 'reviews' : route.page}
            projectId={route.project}
            machineId={route.page === 'inbox' ? (filterMachine?.id ?? null) : null}
            agentFilter={filterAgent ? { id: filterAgent.id, name: filterAgent.name } : null}
            tags={sidebarTags}
            inboxCount={waitingCount(mainSections)}
            reviewOnly={reviewOnly}
            // One machine's list: that machine's projects only.
            projects={filterMachine ? projects.filter((p) => (p.machine ?? machines.self) === filterMachine.id) : projects}
            machines={machines}
            machineCounts={sidebarMachineCounts}
            onMachineUpdate={pageOffersUpdates(settings) ? (id) => setMachineUpdateOpen({ id, snooze: false }) : undefined}
            onMachine={(machineId) =>
              route.page === 'inbox' && route.project === null && route.machine === machineId
                ? void refreshInbox(null, route.thread !== null)
                : leave({ page: 'inbox', project: null, machine: machineId, thread: null })
            }
            // The Agents section (approval "inbox-agents-section"): an agent filters the list to its threads, as a machine does (a second click shows
            // everything again); Add agent is New message with a new session chosen (plain New message where nothing can start here); Add machine, Settings → Machines.
            agentRows={windowRows}
            // Picked: its list, as a machine's (no thread open). Cleared: everything, the thread on screen kept.
            onAgentFilter={(agentId) =>
              agentId
                ? leave({ page: 'inbox', project: null, machine: null, agent: agentId, thread: null })
                : leave({ page: 'inbox', project: null, machine: null, agent: null, thread: route.page === 'inbox' ? route.thread : null })
            }
            onMessageAgent={(session, opener) => openCompose({ session }, opener)}
            agentNewMessage
            onAddAgent={(opener) => openCompose(plusOn ? { launch: { agent: composeLastAgent } } : {}, opener)}
            onAddMachine={machines.self ? () => leave({ page: 'settings', project: null, thread: null, section: 'machines' }) : undefined}
            projectNames={projectNames}
            projectCounts={projectCounts}
            projectActivity={latestProjectActivity}
            projectsReadable={projectsReadable}
            onProjectAction={(projectId, action) => void projectAction(projectId, action)}
            onProjectRename={renameProject}
            onAgentRename={renameAgent}
            onAgentStop={(agent, machine) => void stopAgent(agent, machine)}
            onAgentDelete={askAgentDelete}
            onProjectPicture={setProjectPicture}
            onProjectCombine={async (pair) => (await combineProjects([pair])) === null}
            // "+" on a project row (F1-F7): while agents can be started from New message.
            onProjectNewSession={plusOn ? (projectId, machine) => openCompose({ start: { projectId, machine, agent: composeLastAgent } }) : undefined}
            // Hidden on a row that can't start anything: no agent on that machine, launch off there, or its folder gone.
            projectCanStart={(project, machine, machineLaunch, asleep) => {
              const read = machine ? machineLaunchesKept().get(machine) : undefined;
              return projectCanStart(project, machine ? read?.launch : plusHere, machineLaunch, machine ? { read: !!read, asleep } : undefined);
            }}
            announce={say}
            update={pageUpdate}
            restarting={restarting}
            // The quiet "What's new in X" link.
            updated={pageWhatsNew ? updated : null}
            onSearch={(opener) => openSearch(opener)}
            onCompose={(opener) => openCompose({}, opener)}
            pins={pinRows}
            openThreadId={route.thread}
            onOpenPin={(row) => (tourRealStep ? endTour('finish', { page: 'inbox', project: null, thread: row.thread_id }) : openPinned(row))}
            onPinAction={(row, action) => void pinAction(row, action)}
            draftsCount={(drafts?.length ?? 0) + replyDrafts.length}
            onDrafts={() => leave({ page: 'drafts', project: null, thread: null })}
            onArtifacts={() => leave({ page: 'artifacts', project: null, thread: null })}
            {...pageLinks({ board: Boolean(boardEnabled), grid: gridOn, scheduled: scheduledOn, reviews: Boolean(pullsShown), spaces: spacesShown(settings) }, leave)}
            pullsCount={pullsShown && pulls.reviews ? reviewsOnYou(pulls.reviews) : 0}
            // On the list it shows, Inbox (or a project) refreshes; with a thread open it closes it as before, and refreshes.
            onInbox={() => (route.page === 'inbox' && route.project === null && !route.machine && !route.agent && !route.tag ? void refreshInbox(null, route.thread !== null) : leave({ page: 'inbox', project: null, thread: null }))}
            onProject={(projectId) =>
              route.page === 'inbox' && route.project === projectId ? void refreshInbox(projectId, route.thread !== null) : leave({ page: 'inbox', project: projectId, machine: filterMachine?.id ?? null, thread: null })
            }
            refreshes={route.page === 'inbox' && route.thread === null}
            refreshSpin={refreshSpin}
            onSettings={() => leave({ page: 'settings', project: null, thread: null })}
            onUpdate={pressUpdate}
            onWhatsNew={(version) => (tourRealStep ? endTour('finish', { page: 'whats-new', project: null, thread: null, version }) : openWhatsNew(version))}
            restartAgents={settings ? restartAgents : NO_RESTART_AGENTS}
            checkFailing={pageCheckFailing}
            onCheckFailing={() => leave({ page: 'settings', project: null, thread: null, section: 'about' })}
            onRestartSessions={() => leave({ page: 'settings', project: null, thread: null, section: 'agents' })}
            mcpCommand={settings?.mcp_command ?? null}
            onShortcuts={() => setMapOpen(true)} onTour={settings?.tour && !tourOn ? startTour : undefined} version={latest?.version ?? settings?.version ?? 'dev'}
            onFeedback={setFeedbackOpen /* the Help menu's Feedback or Common questions: the dialog on that tab */}
            onAccounts={() => leave({ page: 'accounts', project: null, thread: null })}
            footHeld={settings === null && !settingsReadFailed && !settingsLate} listHeld={latest === null && loadError === null}
          />
          )
        }
      >
        <main className="ib-main" data-list-away={keepList ? '' : undefined}>
          {!listPage && main}
          {(listPage || keepList) && <ListReturn list={listPage ? main : null} />}
          {(drawPanes || windowPanes.coordinator) && <ThreadPanes windowPanes={windowPanes} held={openHeld} host={{
            route, routeRef, chatPage, review: { rows: latestRows, subscribeQuestions, summary: decisionQueue?.items, back: machinesBack }, rowsPending: reviewRowsPending, paneReads, outbox, dismissOutbox,
            phone, stack, full, fromCard, fileOpen, staleNotice, reconnectLine, notifyAgainIn: notifyAgain ? notifyAgainThread : null, notifications,
            soundOn: sound.settings.enabled, settings, saveTour, go, leave, close, openCompose, pullReviewOf, reviewView, pullsShown, stepsBus,
            boardEnabled, cards, backToCard, openThreadRow, rowOf: (id) => latestRows.get(id) ?? null, snoozeBack, refreshThread, refreshList, listOfSend, shown,
            markRead, markUnread, acknowledge, markAction, archive, pinnedIds, pinsOn, machines, setPin, setPriority, snoozeOn, snooze, unsnooze,
            setMachineUpdateOpen, threadAgentContext, replyFor, setReplyFor, draftSignals, filesSignals, ask, askReply, setAskReply,
            patchQuestions, onPickSaves, afterWrite, rowPatches, decideInThread, decideQuestion, searchLanding, decideLanding, landed, canvasReply, setCanvasReply,
            seenOnSight, trackLook, panesOnScreen, setOpenThreadCovered, listTitle, setThreadFull, leaveFull, showToast,
            covered: !!route.guide || updateDialog !== null || soundDialog === 'open' || agentNoteOpen || feedbackOpen !== false || compose !== null,
            fullSidebar: sidebarOpen && !sidebarHeld, inboxLink, holdSidebarIfTight, backFromFile,
          }}
        />}
        </main>
      </SidebarShell>
      {mapOpen && (
        <ShortcutMap
          onClose={() => setMapOpen(false)}
          onSettings={() => {
            setMapOpen(false);
            leave({ page: 'settings', project: null, thread: null, section: 'general' });
          }}
        />
      )}
      {machineUpdateOpen && (() => {
        const target = machines.linked.find((m) => m.id === machineUpdateOpen.id);
        return target ? (
          <MachineUpdateDialog
            machine={target}
            snooze={machineUpdateOpen.snooze}
            onClose={() => setMachineUpdateOpen(null)}
            onStartAgent={
              plusOn
                ? (machine) => {
                    // A new agent there, in a scratch folder, with the ask as its first message: the person sends it.
                    const request: ComposeRequest = { body: ASK_AGENT_TO_UPDATE, threadName: ASK_AGENT_TO_UPDATE_THREAD, start: { projectId: SCRATCH_PICK, machine, agent: composeLastAgent } };
                    machineAskCompose.current = { request, machine };
                    setMachineUpdateOpen(null);
                    openCompose(request);
                  }
                : undefined
            }
          />
        ) : null;
      })()}
      {agentDelete?.agent.launch && (
        <AgentDeleteDialog
          host={agentDelete.agent.host}
          scratch={agentDelete.agent.launch.scratch ?? null}
          threads={agentDelete.threads.length}
          onCancel={() => setAgentDelete(null)}
          onDelete={(archive) => void deleteAgent(archive)}
        />
      )}
      {readWarning && (
        <MarkReadWarning
          count={readWarning.count}
          bulk={readWarning.bulk}
          onAnswer={(answer) => {
            setReadWarning(null);
            readWarning.answer(answer);
          }}
        />
      )}
      {updateDialog === 'update' && update && (
        <UpdateDialog
          details={updateDetails}
          update={update}
          error={updateError}
          busy={updateBusy}
          onUpdateNow={() => void updateNow()}
          onRemindTomorrow={() => void remindTomorrow()}
          onCancel={() => setUpdateDialog(null)}
          onWhatsNew={() => openWhatsNew(update.version)}
          onAutoUpdate={(next) => void saveUpdateSwitches({ auto_update: next })}
        />
      )}
      {updateDialog === 'restart' && update && (
        <RestartDialog
          update={update}
          subject={unsentReply()?.subject ?? 'this thread'}
          onRestart={() => {
            setUpdateDialog(null);
            void restart();
          }}
          onCancel={() => setUpdateDialog(null)}
        />
      )}
      {updateDialog === 'failed' && update && (
        <FailedDialog
          update={update}
          details={updateDetails}
          home={settings?.home ?? null}
          onRetry={() => void updateNow()}
          onClose={() => setUpdateDialog(null)}
        />
      )}
      {listIntro === 'open' && (
        <ListLookIntro
          rows={listIntroRows}
          initial={readListLook()}
          awayMachines={machines.away}
          projectNames={projectNames}
          phone={phone}
          onDone={(look) => {
            void writeListLookOptions(look);
            setListIntro('shown');
          }}
          onKeep={() => setListIntro('shown')}
          onCustomize={() => {
            setListIntro('shown');
            go({ page: 'settings', project: null, thread: null, section: 'rows' });
          }}
        />
      )}
      {snoozeIntro.stage === 'open' && <SnoozeIntro rows={snoozeIntroPicture} projectNames={projectNames} phone={phone} onTry={trySnoozeIntro} onClose={snoozeIntro.close} />}
      {boardReveal.stage === 'open' && (
        <BoardIntro
          mcpCommand={settings?.mcp_command ?? null}
          phone={phone}
          onClose={() => {
            // Not now (Escape, a click outside): the line's next dialog waits three days.
            void inboxApi.revealNotNow('board');
            boardReveal.close();
          }}
          onTurnOn={() => turnOnFromReveal('board', boardReveal.close)}
        />
      )}
      {reviewWelcome.stage === 'open' && <ReviewWelcome fullInbox={settings?.full_inbox?.on === true} phone={phone} onClose={reviewWelcome.close} />}
      {codeReviewOffer.stage === 'open' && <CodeReviewOfferOpen phone={phone} close={codeReviewOffer.close} onTurnOn={() => turnOnFromReveal('code_review', codeReviewOffer.close)} />}
      {agentRulesReveal.stage === 'open' && (
        <RulesIntro
          phone={phone}
          onClose={() => {
            void inboxApi.revealNotNow('agent_rules');
            agentRulesReveal.close();
          }}
          onAdd={() => {
            agentRulesReveal.close();
            wantRulesEditor();
            window.location.hash = '#settings/prompts';
          }}
        />
      )}
      {routinesDialog}{workDecisionsDialog}<SuperDialogHost onToast={(next) => (next ? showToast(next) : dismissToast())} />
      {gridNoticeDialog}
      {personalAgentsReveal.stage === 'open' && (
        <PersonalAgentsIntro phone={phone} banner={personalAgentsBanner === true} close={personalAgentsReveal.close} />
      )}
      {broReveal.stage === 'open' && (
        <BroIntro
          phone={phone}
          onClose={() => {
            // Not now (Escape, a click outside): the line's next dialog waits three days.
            void inboxApi.revealNotNow('bro');
            broReveal.close();
          }}
          onTurnOn={broReveal.close /* Bro mode's switch is gone (the server refuses it): nothing to save. */}
        />
      )}
      {grillMeTipReveal.stage === 'open' && (
        // Got it, Escape or a click outside: closed for good (the claim stamped it). Not a Not now: no three-day wait.
        <GrillMeTip phone={phone} onClose={grillMeTipReveal.close} />
      )}
      {starReveal.stage === 'open' && (
        <StarAskCard shape="corner" canStar={starReveal.canStar} onLeave={starReveal.close}
          onStar={() => inboxApi.starAskStar().then((answer) => answer.starred === true)}
          onAnswer={(answer) => void inboxApi.starAskAnswer(answer)}
        />
      )}
      {/* The launch dialog, ahead of every other one-time dialog but after the welcome to the code review Inbox (on its load, only once the line's gap after it has passed), and the "Update Claude Code" alert (startDialogs.tsx). */}
      <InboxStartDialogs ready={latest !== null && !firstRun && !tourOn && soonClear} launchDue={settings?.reveal?.launch === true} launchMay={reviewWelcome.launchMay} heldBack={oneTimeHeldBack} agents={agents} rereadAgents={refreshAgents} plannotatorVersion={latest?.version ?? settings?.version} />
      {sidebarTip.stage === 'open' && <SidebarTipCard gone={!sidebarDocked || !listIntroClear || sidebarCustomizing} onSay={say} onLeave={sidebarTip.close} />}{/* The Refresh tip (app/refreshTip.ts): once, at the Inbox control, after the Sidebar tip. */}<RefreshTip due={!tourOn && refreshTipDue(settings) && lineLatch !== null && !lineLatch.aside.includes('star')} blocked={revealBlocked || otherRevealActive || starReveal.stage === 'open' || starReveal.stage === 'claimed' || sidebarTipBusy || sidebarCustomizing} inboxList={route.page === 'inbox' && !route.project && !route.machine && !route.agent && !route.tag && !fileOpen && !full} sidebar={sidebarDocked} phone={phone} listLoaded={lineLatch !== null} firstRun={firstRun} thread={route.page === 'inbox' ? (route.thread ?? null) : null} rows={snoozeIntroRows} clear={listIntroClear} place={`${route.thread}|${route.project}|${route.machine}`} heldBack={revealHeldBack} toast={toast !== null} idle={pageIdle} onSay={say} />
      {themeChooser.stage === 'open' && (
        <ThemeChooser
          inUse={{ light: themeNow.lightTheme, dark: themeNow.darkTheme, mode: themeNow.mode }}
          onPick={(pick) => {
            // Settings' own writes (theme.ts): applied at once, and config.json `theme` for plan review and code review.
            pickTheme(pick);
            themeChooser.close();
          }}
          onOwn={() => {
            themeChooser.close();
            openThemeSettings();
          }}
          // The close button, Escape or a click outside: nothing changes. Final (the claim stamped it).
          onDismiss={themeChooser.close}
        />
      )}
      {voiceIntro.stage === 'open' && (
        <VoiceIntro
          phone={phone}
          onTurnOn={(phonesOnly) => {
            voiceIntro.close();
            void inboxApi
              .saveVoice({ on: true, phones_only: phonesOnly })
              .then((saved) => adoptVoiceSettings(saved.voice))
              // The dialog never comes back: Settings is the way on from here.
              .catch(() =>
                showToast(
                  {
                    icon: 'warn',
                    lead: 'Voice isn’t on',
                    detail: 'The setting wasn’t saved. You can turn it on in Settings.',
                    action: {
                      label: 'Voice settings',
                      onPress: () => {
                        dismissToast();
                        window.location.hash = '#settings/voice';
                      },
                    },
                  },
                  8000,
                ),
              );
          }}
          onKeep={voiceIntro.close}
        />
      )}
      {soundDialog === 'open' && settings && (
        <SoundIntroDialog
          line={notificationLine(settings.notifications.enabled, notifications.permission)}
          playing={sound.playing}
          onPlay={() => sound.preview()}
          onTurnOnNotifications={() => notifications.setEnabled(true)}
          onKeep={() => setSoundDialog('shown')}
          onTurnOff={() => {
            setSoundDialog('shown');
            void sound.setEnabled(false).then((saved) => showToast(saved ? { icon: 'mute', lead: 'Sound off' } : { icon: 'warn', lead: 'Sound setting not saved' }, 4200));
          }}
        />
      )}
      {/* System → Set up a project: B2's System button and B1's Set up call `openSystemSetup()` (system/opener.ts). */}
      <SystemSetupHost settings={settings} phone={phone} showToast={showToast} />
      {feedbackOpen && (
        <FeedbackDialog
          version={latest?.version ?? settings?.version ?? 'dev'} tab={feedbackOpen}
          phone={phone}
          onSend={async (input) => {
            await inboxApi.sendFeedback(input);
          }}
          onCopyPrompt={(draft) => {
            // The copy starts inside the click (the clipboard needs it); the dialog closes so the toast is in view.
            const copied = copyTextToClipboard(feedbackPrompt(settings?.mcp_command ?? null, draft));
            setFeedbackOpen(false);
            void copied.then((ok) => showToast(feedbackCopiedToast(ok), ok ? 6000 : 4200));
          }}
          simpleListOn={listView === 'list'}
          hiddenAnswers={hiddenKnownAnswers(settings)}
          onAction={(kind) => {
            // A known answer or a Common question (feedbackKnown.ts): the real setting, with the dialog closed so its result is in view.
            setFeedbackOpen(false);
            if (kind === 'simple-list') setListView('list');
            else if (kind === 'settings-experimental') {
              go({ page: 'settings', project: null, thread: null, section: 'capabilities' });
              // Lands on the Experimental group, as `#settings/experimental` does (the address never carries it).
              setRoute((current) => (current.page === 'settings' ? { ...current, experimental: true } : current));
            } else go({ page: 'settings', project: null, thread: null, section: kind.slice('settings-'.length) as SettingsSection });
          }}
          onClose={() => setFeedbackOpen(false)}
        />
      )}
      {typeof agentNote === 'object' && agents && (
        <AgentNoteDialog rows={agentNote.rows} noteText={agents.note_text} noteTexts={agents.note_texts} onModel={setAgents} onClosed={() => setAgentNote('shown')} />
      )}
      {tourIntroShown && (
        <div className="ib-tour-layer">
          <TourIntro
            onGo={() => {
              setTourIntro(false);
              setCoachFocus((n) => n + 1);
            }}
          />
        </div>
      )}
      {tourComposeOpen && (
        <ComposeDialog
          request={{ body: tourComposeBody(tourFixture) }}
          phone={phone}
          current={{ id: TOUR_PROJECT_ID, root: '', name: tourFixture.project }}
          lastSent={null}
          home={null}
          transport={tourTransport}
          onSent={(sent) => {
            dispatchTour({ type: 'composeSend' }, { focusCoach: true });
            showToast(
              {
                icon: 'check',
                lead: `Sent to ${hostLabel(sent.host, sent.runtime)}`,
                detail: `in ${sent.projectName}`,
                speech: `Sent to ${hostLabel(sent.host, sent.runtime)} in ${sent.projectName}. It takes it as its next turn.`,
                action: {
                  label: 'Open',
                  onPress: () => {
                    dismissToast();
                    dispatchTour({ type: 'open', thread: sent.threadId }, { focusCoach: true });
                  },
                },
              },
              7000,
            );
          }}
          onSaved={() => {}}
          onDeleted={() => {}}
          onClose={() => {
            dispatchTourRaw({ type: 'compose', open: false });
            const opener = tourComposeOpener.current;
            requestAnimationFrame(() => (opener?.isConnected ? opener.focus() : setCoachFocus((n) => n + 1)));
          }}
          aside={
            <>
              {/* Compose is a modal dialog: the page under it, the tour bar included, is inert. Its own copy keeps Exit in reach. */}
              <TourBar
                over
                step={tourState.step}
                phone={phone}
                arrivals={tourArrivals.count}
                onArrivals={() => endTour('exit', { page: 'inbox', project: null, thread: tourArrivals.thread })}
                onExit={() => endTour('exit')}
              />
              {tourCoachCard ? (
                <div className="ib-tour-layer ib-tour-in-dialog">
                  <TourCoach
                    fixture={tourFixture}
                    coach={tourCoachCard}
                    step={tourState.step}
                    canBack={false}
                    phone={phone}
                    reduced={reducedMotion}
                    focusTick={0}
                    onBack={() => {}}
                    onNext={() => dispatchTour({ type: 'next' }, { focusCoach: true })}
                    canForward={tourCanForward(tourState, tourCoachCard)}
                    onForward={forwardTour}
                    nudge={tourNudge}
                  />
                </div>
              ) : null}
            </>
          }
        />
      )}
      {tourCoachCard && !(tourOn && tourState.compose === 'open') && (
        <div className="ib-tour-layer">
          <TourCoach
            fixture={tourFixture}
            coach={tourCoachCard}
            step={tourState.step}
            canBack={tourCanBack(tourState)}
            phone={phone}
            reduced={reducedMotion}
            focusTick={coachFocus}
            onBack={() => dispatchTour({ type: 'back' }, { focusCoach: true })}
            onNext={() => dispatchTour({ type: 'next' }, { focusCoach: true })}
            canForward={tourCanForward(tourState, tourCoachCard)}
            onForward={forwardTour}
            nudge={tourNudge}
            onSkip={() => dispatchTour({ type: 'next' }, { focusCoach: true })}
            onSettings={() => endTour('finish', { page: 'settings', project: null, thread: null, section: 'appearance' })}
            settingsReady={settings !== null || settingsReadFailed}
          />
        </div>
      )}
      {floaters.layer}
      {ask.layer}
      {toast && !toast.hidden && soundDialog !== 'open' && !agentNoteOpen && <InboxToast toast={toast} phone={phone} onDismiss={dismissToast} onHold={holdToast} />}
      <SearchHost
        mounted={searchMounted} open={searchOpen}
        phone={phone} onSettingsStale={refreshSettings}
        searchTip={settings?.reveal?.search_tip === true && !tourOn && !firstRun && !revealBlocked && !lineBusy}
        tintOf={listColours?.tintOfThread}
        currentProject={route.page === 'inbox' ? route.project : null}
        projects={projects} projectLabels={anyMachineLinked ? projectNames : undefined} linkedMachines={machines.linked}
        onClose={closeSearch}
        onOpenResult={openSearchResult}
        actions={paletteActions}
        onAction={(action) => {
          // New review opens over Reviews: its list is the box's pull requests, and the thread it starts opens beside it.
          if (action.kind === 'review') writeRoute({ page: 'reviews', project: null, thread: null, stack: null, new: true });
          else openCompose(action.kind === 'message' ? { session: action.target.session } : {}, searchOpener.current);
        }}
      />
      {compose && (
        <ComposeDialog
          request={compose}
          phone={phone}
          current={composeCurrent}
          lastSent={lastSent}
          home={settings?.home ?? null}
          board={boardEnabled === true}
          localWindow={!!settings && (settings.via ?? 'local') === 'local'}
          launched={composeLaunched}
          onHeld={composeHeld}
          reviewPulls={compose.review ? reviewPulls : undefined}
          reviewPullsRead={!pulls.reviews ? (pulls.error ? 'failed' : 'reading') : pulls.reviews.hosts.length > 0 && pulls.reviews.hosts.some((host) => host.error) ? 'failed' : 'read'}
          onOpenReviewThread={(id) => writeRoute({ page: 'inbox', reviews: reviewsScope(), project: null, thread: id })}
          launchTip={!tourOn && !launchTipSpent.current && launchTipDue(settings) ? launchTip : null}
          onJoined={composeJoined}
          onSent={(sent) => {
            rememberSent(sent.session);
            composeSent(sent);
            // Sent from an older machine's "Start an agent on <machine>": that machine's row says Asked, then Updated.
            const asked = machineAskCompose.current;
            if (asked && asked.request === compose && sent.machine === asked.machine) {
              machineAskCompose.current = null;
              void inboxApi.machineUpdateAsked(asked.machine, sent.threadId, hostLabel(sent.host, sent.runtime)).catch(() => {});
            }
            // A New review opens beside the list, where it shows as Curating.
            if (compose.review) {
              writeRoute({ page: 'inbox', reviews: reviewsScope(), project: null, thread: sent.threadId });
              pulls.reloadRows();
            }
            // Create thread from a Board card: the new thread is linked to the card, so its Open thread goes there.
            if (sent.cardId) {
              void inboxApi
                .editCard(sent.cardId, { op: 'link', thread_id: sent.threadId })
                .then(() => refreshCards())
                .catch(() => showToast({ icon: 'warn', lead: 'Sent, but not linked to the card', phoneLead: 'Not linked to the card', detail: 'Open the thread from the Inbox.' }, 7000));
            }
            // Launch an agent from Pull requests: the new thread is the PRs' agent's, so verdicts and Reply go there.
            if (sent.pullKeys && sent.pullKeys.length > 0) {
              void inboxApi
                .pullOwner(sent.pullKeys, sent.threadId, sent.pullAsk ?? undefined)
                .then(() => pulls.reload())
                .catch(() => showToast({ icon: 'warn', lead: 'Sent, but not tied to the pull request', phoneLead: 'Not tied to the pull request', detail: 'Open the thread from the Inbox.' }, 7000));
            }
          }}
          onSaved={composeSaved}
          onDeleted={(draft) => {
            closeCompose(draftNeighbour(draft.id));
            void deleteDraft(draft, true);
          }}
          onClose={() => closeCompose()}
        />
      )}
      {decisionModeOn && decide && (
        <DecisionMode
          open={!decide.tucked}
          key={decide.globalQueue ? 'inbox' : 'thread'} globalQueue={decide.globalQueue}
          decisions={decide.globalQueue ? queueCards : sittingDecisions}
          readFailed={decide.globalQueue ? queueFailed : sittingRead.failed}
          onReadAgain={decide.globalQueue ? refreshQueue : sittingRead.retry}
          scope={decide.title} rows={latestRows} outbox={outbox}
          start={decide.start} only={decide.question} startNonce={decide.startNonce}
          phone={phone}
          refresh={decide.globalQueue ? refreshQueue : refreshDecisions}
          subscribeQuestions={subscribeQuestions}
          onLeft={setDecideLeft}
          onTuck={(threadId, fileId, question) => tuckDecide({ setDecide, routeRef, decideLanding, searchLanding }, threadId, fileId, question)}
          onAway={decideAway(showToast)} onSent={decideSent(showToast, setDecide, decide, refreshDecisions)}
          onClose={closeDecide}
        />
      )}
      {decisionModeOn && decide?.tucked && !decide.viewer && !(phone && (fileOpen || route.guide)) && <DecisionPill phone={phone} left={decideLeft} thread={route.page === 'inbox' && route.thread === decide.thread ? null : decide.title} onResume={() => setDecide((current) => (current ? { ...current, tucked: false } : current))} />}
      <div className="ib-sr" aria-live="polite" data-inbox-live="">
        {said}
      </div>
      {guideMessage && thread && (
        // Every guide or review an agent sends opens the full-window review (approval "inbox-one-review-screen").
        <ReviewPane
          outbox={outbox}
          key={guideMessage.id}
          thread={thread}
          message={guideMessage}
          codeReview={codeReviewOn}
          chapterDiagrams={chapterDiagramsOn}
          // From the route as it is now (a verdict lands after the person moved on): only while it still shows this review.
          onBack={() => {
            const now = routeRef.current;
            if (now.guide === guideMessage.id) closeLayer(now, { ...now, guide: null });
          }}
          onClose={() => closeByPerson({ ...route, thread: null, guide: null })}
          onSent={afterWrite}
          onPosted={pullsReloadRows}
          onAsk={ask.askWith}
          // No verdict: back to the thread, its reply box open (the comments ride its Send).
          onWriteReply={() => {
            const now = routeRef.current;
            if (now.guide === guideMessage.id) close({ ...now, guide: null });
            setReplyFor(thread.thread_id);
          }}
          at={route.guideAt ?? null}
          onLanded={landGuide}
        />
      )}
    </div>
    </BesideContext.Provider>
    </SideButtonContext.Provider>
    </ThreadTagsContext.Provider>
    </LiveInitiativesContext.Provider>
    </InitiativeTagsContext.Provider>
    </WaitingAgents.Provider>
    </NativeDiagramProvider>
  );
}

export function InboxApp() {
  // The window's one cache (data/client.ts): threads by id, the writes on their way.
  const [queryClient] = useState(probedInboxQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="system">
        <WarmCodeHighlight />
        <WarmWindowParts preloadPages={preloadPages} />
        <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS} disableHoverableContent>
          <AccountsProvider>
            <OverviewProvider>
              <FilePanels><Inbox /></FilePanels>
            </OverviewProvider>
          </AccountsProvider>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
