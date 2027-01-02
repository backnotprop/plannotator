import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { focusSentReply, revealMoveLine } from '../thread/focusSentReply';
import { perfInteraction, perfKeystroke } from '../perfMarks';
import { useThreadArmed } from '../threadArmed';
import { postDecisions, threadHasQuestionCards } from '../decisionExport';
import { ThreadPullsButton } from '../threadPulls/ThreadPulls';
import { machineOf } from '../inboxUrl';
import { createPortal } from 'react-dom';
import { pendingWelcome, useWelcomeWords, welcomeIntoBox, withFirstCard } from '../coordinator/welcomeValue';
import { WorkerHeader } from '../coordinator/workerHeader';
import { WorkerHeading } from '../coordinator/WorkerHeading';
import { startTransition, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useOpeningPlace } from '../thread/openingPlace';
import { firstWindow } from '../panes/firstWindow';
import { completeFold, useFirstHistory } from '../thread/firstHistory';
import { ChatHistory } from '../thread/ChatHistory';
import { openOrder, useOpenAll } from '../thread/openAll';
import { capturePlace, holdPlace, landingBlock, landOn, openerOf, opensFile, parsePlaceLayout, placeInView, placeLayoutKey, placeSelector, placeShown, restorePlace, type ThreadPlace } from '../threadPlace';
import { AnnotationType, type Annotation } from '@plannotator/ui/types';
import type { InboxNoteBlock } from '@plannotator/core/inbox-context-notes';
import { noteReviews } from '../contextNotes/model';
import { INBOX_PERMISSION_FULL, isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { inboxLaunchedSession } from '@plannotator/core/inbox-run-line';
import { ThreadTagLine } from './ThreadTagLine';
import { inboxNoteAuthor, INBOX_ASSISTANT_WAITING_HOST, INBOX_UPLOAD_MAX_BYTES, inboxActionInDraft, inboxActionPersonMark, inboxLaunchInOrca, inboxLaunchInRex, inboxLaunchInT3, inboxLaunchRexUnstoppable, inboxLaunchStops, inboxPersonAnsweredSince, inboxSessionlessSend, inboxTagsOnly, isInboxAssistantRelay, isInboxNote, inboxT3WaitOf, type InboxAnnotationRecord, type InboxAttachmentState, type InboxDraftFile, type InboxMessageWire, type InboxQuestion, type InboxReplyDraft, type InboxReplyDraftTag, type InboxThread, type InboxUpload, isAgentAuthor, isPersonAuthor } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { replySendTags, useSeenTags } from '../thread/sendTags';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { SentBy, StartedBy } from './StartedBy';
import { EarlierMessages, useEarlierUsage } from '../thread/EarlierMessages';
import { ThreadMetaLine } from '../thread/ThreadMetaLine';
import { commentGroups } from '../thread/sentFeedbackRows';
import { PersonMessage, openPersonMessage } from '../coordinator/PersonMessage';
import { RunDivider, runFolds, ScheduledFoot } from '../scheduled/thread';
import { useMessageRefRepos } from '../messageRefRepo';
import { InboxApiError, InboxHeldError, inboxApi, type OutboxView, type TagMode, type ThreadModel } from '../api';
import { createHeldPicks, heldPickLostWords } from '../heldPicks';
import { typedBack } from '../typedBack';
import { ThreadSessions } from './ThreadSessions';
import { useSuperLine, useSwarmAddLink, useSwarmParticipants, useSwarmReply, useThreadSwarm } from '../swarm/useThreadSwarm';
import { snoozeBackAbove } from '../snoozeBack';
import { FootLine } from './FootLine';
import { HeldLine, HeldScopeContext, useHeldWrite } from './heldWrite';
import { annotationOf, attachmentFeedback, attachmentImageUrl, fileCommentCounts, inboxViewKind, isFileComment, OWN_MESSAGE_COMMENT_ROW, readableVersion } from '../attachments';
import { withPictures } from '../commentPictureFiles';
import { CommentPictures, questionUploading } from '../commentPictures';
import { fileQuestionRecords, type FileQuestions } from '../fileQuestions';
import { ArchivedFoot } from '../parts/ArchivedFoot';
import { ThreadMeta } from '../parts/ThreadMeta';
import { replyViewingOf } from '../replyViewing';
import { useNewestFiles } from '../thread/useNewestFiles';
import { AttachmentTiles, changedCount } from './AttachmentTiles';
import { InlineDiagrams } from './InlineDiagrams';
import type { AttachmentPaneHandle } from './AttachmentPane';
import { AttachmentPanePart } from './AttachmentPaneLazy';
import { PanePart, usePartReady } from '../lazyParts';
import type { PageStart } from './htmlPageFrame';
import type { OpenInSurface } from './OpenIn';
import { ReferencedFilePane } from './referencedFilePaneLazy';
import { stepsOf } from '../stepping';
import { chooseOption } from '../thread/pictureChoices';
import { choiceLetters, optionOf, optionSetAddress, optionSetOf, parseOptionSetId, openChoiceSetOf } from '../optionSets';
import { PrototypeWindow } from './prototypeWindowLazy';
import { openingOption, type PrototypeOption } from './prototypeOptions';
import { pressedPages, pressedQuestion, prototypeNames, type PrototypePress, type PrototypeQuestion } from '../prototypes';
import type { MediaHost } from '../mediaLightbox';
import { artifactKey, artifactOfFile, latestDiagramFor, openArtifactKey, threadArtifacts, threadLinkAttachments } from '../artifacts';
import { ArtifactsView, HtmlArtifactOpen } from './ArtifactsView';
import { useArtifactSize } from './ArtifactSize';
import { ArtifactsBar, ThreadArtifactBody, ThreadArtifactControls } from './ThreadLinksView';
import { threadLinks } from '../threadLinks';
import { useDefaultRefHost } from '../defaultRefHost';
import { fileViewFor, openingView, parseFileView, readFileViewChoice, writeFileViewChoice, type FileView } from '../fileView';
import { fullScreenExit } from '../fullScreenOrigin';
import { takeArrivalFocus } from '../threadStep';
import { AnnotationsChip, AnnotationsList, type AnnotationsListProps, type CommentEdit, type CommentsListAt } from './AnnotationsChip';
import { agentName, formatCount, fullTime, plural, whenTime } from '../format';
import { inboxRowSnoozed, inboxSnoozeWhen } from '@plannotator/core/inbox-snooze';
import { foldSnippet, holdingsOf, isDelivered, isPersonReply, keptFirstWords, lastNonNote, lookBoundary, newSinceLook, personLookSeq, planFolds, snippetText, startWithdrawn } from '../folding';
import { highlightSearchHits } from '../search/highlight';
import { HostMark, Icon } from '../icons';
import { createCountStore, NewPill } from '../parts/NewPill';
import { HoldingChips, SnippetText } from '../parts/FoldLine';
import { useOpenNewLast, waitTogether, waitingWith } from '../waitingTogether';
import { useFollowEnd } from '../followEnd';
import { endHere, followBy, lookThrough, measureFirstLines, stillAtEnd, unseenArrivals, useSeenOnSight } from '../seenOnSight';
import { GuideCard } from './GuideCard';
import { ReviewCard } from './ReviewCard';
import { ReviewViewNote, reviewOpenPlan } from '../pulls/reviewsModel';
import { inboxThreadHadReview } from '@plannotator/core/inbox-review';
import { ThreadMore, type CopyMenuHost, type ThreadMoreLaunch } from './CopyMenus';
import { RunLine, RunLineAfter } from './RunLine';
import { ChatAction } from './ChatAction';
import { RunStopPlace } from './RunStop';
import { FootDescriptions } from './FootDescriptions';
import { originalOf, ReplyContext, replyContexts } from '../coordinator/ReplyContext';
import { repliesBelow } from '../repliesTo';
import { useWorkerLinks } from '../coordinator/workerLinks';
import { coordinatorChatSpeaker, speaksForCoordinator } from '../coordinator/coordinatorSpeaker';
import { runLineSpeaks } from './runLineSpeaks';
import { OwnStartMark } from '../parts/ownStartMark';
import { CloudWakeLine } from '../cloud/CloudWakeLine';
import { isInboxCloudHost } from '@plannotator/core/inbox-cloud';
import { PermissionCard } from './PermissionCard';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { threadLink } from '../rowMenu';
import { ArmScope, useMessageArms } from '../messageArming';
import { usePassedNew, useReturnPlace, useWatchNew } from '../thread/pillWatch';
import { ReplyDraftStamp, ReplyWriting, useDraftLine } from './reply/ReplyDraftStatus';
import { useScreenReport } from '../thread/useScreenReport';
import { useReloadFlush } from '../thread/reloadFlush';
import { VoiceRecoveryActions } from '../thread/VoiceRecoveryActions';
import { LATE_VOICE_MISSED, useLateVoiceMiss } from '../lateVoice';
import { replyBoxSetAside } from '../floaters/model';
import { inboxReplyDraftPage, landInReplyDraft, replySendStarts, uploadsGone, uploadsWent, type ReplyBoxTook, type ReplyDraftFiles } from '../replyDraft';
import { keepsReplyDraft, lostDraftFilesOf, replyDraftHost, useChatUploader } from '../machineDrafts';
import { createTypedSaves, isTypedChange } from '../typedAnswers';
import { saveOverConflicts } from '../pickConflict';
import { usePageLeave } from '../pageLeave';
import { useReplyHasWords } from '../replyText';
import { GUIDE_REQUEST_WORDS, guideRequestTarget, guideTargetCanEnd } from '../guideRequest';
import { conflictText, DRAFT_OFFER_TEXT, DraftFootNote, unsentWords } from './DraftLabel';
import { canMarkUnread, canToggleRead } from '../markRead';
import { NewMessageButton, NewMessageComposer, NewMessagePopover, hostName, useLiveSessions, type NewMessageMode } from './NewMessage';
import { deliveryLine, handedItem, restartNote, uncertainItem, waitInputs, type DeliveryLine } from '../deliveryLine';
import { askerMarks, OwnerLine, ReplyDelivery } from '../parts/ReplyDelivery';
import { LostReplies, useLostReplies } from '../parts/LostReply';
import { shownFeed, useFloatingFoot } from '../coordinator/floatingFoot';
import { DeliveryLineText } from './DeliveryLineText';
import { T3WaitLine } from './T3WaitLine';
import { TakeBackButton, UndeliveredText } from './Undelivered';
import { useThreadTakeBack } from '../thread/useThreadTakeBack';
import { useBoxAway } from '../thread/useBoxAway';
import { useStopAtComment } from '../thread/useStopAtComment';
import { useSendNow } from '../useSendNow';
import { TakeBackLine } from '../parts/TakeBackLines';
import { useHandoffUndo } from '../useHandoffUndo';
import { SendToAnotherSession } from '../compose/SendToAnotherSession';
import { SavedLine } from '../compose/ResumeSession';
import { addressedHostName, ownerLineNameOf, restartNameOf } from '../thread/lineNames';
import { COMPOSE_CLONE_EVENT, type ComposeCloneRequest } from '../compose/model';
import { labelOf, useSessionLabels } from '../sessionLabels';
import { useAgentPlaces } from '../agents/placeMark';
import { placeSaid, pickedIn } from '../thread/foldedLine';
import { givenName, useAgentNames } from '../agents/agentNames';
import { pickAs, usePickSave } from '../data/actions/picks'; import { pickAwayWords, pickFailedWords, pickKept } from '../data/actions/keptPicks';
import { sameThreadFiles, useThreadAttachments } from '../data/queries/files';
import { MessageView } from '../parts/MessageView';
import { drawMessageHead, HeadMark } from '../parts/MessageHead';
import { FoldedActs } from '../parts/FoldedActs';
import { footFollower, markUnder } from '../thread/footRoom';
import { filesNear } from '../parts/filesNear';
import { drawActionItems, drawMessageBody, openSentRow, type MessageBodyData } from '../parts/MessageBodyView';
import { QuestionsOnlySwitch, QuestionsOnlyView, useQuestionsOnly } from '../thread/QuestionsOnly';
import { speakerWords } from '../thread/speaker';
import { AuthorNamesProvider, useThreadAuthors } from '../thread/authorNames';
import { LaunchDeleteConfirm } from '../parts/LaunchDeleteConfirm';
import { messageFilePress } from '../thread/messageFilePress';
import type { MessageActs } from '../parts/messageActs';
import { useSendReply } from '../data/actions/send'; import { laterArmedAt, laterPutBackHere } from '../data/later';
import { forgetLateCopy, forgetUnlessLate, gaveUp, landedRecord, lateKeysOf, replyLanded, sendErrors, unconfirmed, unconfirmedSend, UNCONFIRMED_MS, type UnconfirmedSend } from '../data/actions/sendLanded';
import { refusalWords } from '../apiError';
import { outboxLine, quotedPrompt } from '../machines';
import { messageTiles, noteOpenIn, pendingReply, previewPicks } from '../thread/pendingReply';
import { beginReply, carriedBy, replyFeed, tailSend } from '../thread/replyQueue';
import { useNextEditor } from '../thread/sendNextReply';
import { sendable, sendFilesOf } from '../thread/sendFiles';
import { focusCardAgain, useSendMarks, useThreadSends } from '../thread/useThreadSends';
import { useSendsDrawn } from '../data/actions/sendDraw';
import { FailedReply } from '../parts/SendingReply';
import { createLiveLine, SendStatus, SendStrip } from '../thread/SendStrip';
import { ShipItFoot } from '../thread/ShipItFoot';
import { ShipItPill } from '../thread/ShipItPill';
import { shipCommandWords, shipOnOlder, useShipCommand, withoutShipSkill } from '../thread/shipCommand';
import { pickComposerMode } from '../fullScreenComposer';
import { ReuseContext, sourceOf, type ReuseApi } from '../reuse';
import { attachedAnnouncement, pastedSignature, useFileDrop } from '../compose/ComposeFiles';
import { useReplyComposer } from './reply/useReplyComposer';
import type { ReplyComposerWiringView } from './reply/replyComposerWiring';
import { AskerEndedNote, CLOSED_ROUTE, LEAVE, RouteChoice, askerCanEnd, askerHasEnded, isRedirected, mergeRouteRows, othersLive, redirectedName, raceWhat, routeRace, useEndedSessions, type RouteState } from './ReplyRoute';
import { handOffOf, handedTo, useHandOffPick } from '../thread/handOffPick';
import { ReaskNote } from './ReaskNote';
import { CombineLeftNote } from './Tidy';
import { reaskNoteAgent, reaskOffered, reaskTargets, reaskTooltip } from '../reask';
import { ChangedNotice, StaleGuard, type JumpTarget } from './ReplacedQuestion';
import { useMessageWalks } from '../thread/messageWalks';
import { ReplyBox } from './reply/ReplyBox';
import { replyVoiceParts } from './reply/replyVoice';
import { SEND_MAY_NOT_HAVE_GONE, SEND_NOT_SENT, sendFailure, UPLOADING_LINE } from '../sendFailure';
import type { ReplyBoxRecipients } from './reply/replyBoxSeams';
import { aimable, headFolder, knownRecipients, latestBy, RECIPIENTS_MAX, sessionFolder, toggleRecipient, type RecipientRow } from '../replyRecipients';
import { replyRecipientList } from '../thread/recipientList';
import { recipientRowActions } from '../thread/recipientRowActions';
import { threadMovesOf, type ThreadMove } from '../thread/threadMoves';
import { CloudMoveLive, ThreadMoveLine } from '../parts/ThreadMoveLine';
import { followedSession, useReplyAim, wordsHeldAt, wordsSession } from '../thread/replyAim';
import { isStartRow, replyStartsOf } from '../thread/replyStart';
import { START_NOT_HERE, startsNamed } from '../thread/newAgents'; import { useAgentsAndStarts, useThreadLaunches } from '../thread/useNewAgents';
import { threadWithStarts } from '../thread/startedWith'; import { ReplyTagNote, StartedLines } from './StartedLines'; import { swarmAddOffer } from '../swarm/MakeSwarm';
import { addAgentPeople, addedIds } from '../thread/replyAddAgent';
import { GoneWords } from '../thread/ThreadGone'; import { useGoneUntilLive } from '../thread/goneUntilLive'; import { heldEnded, sendChecksLive } from '../thread/sendChecksLive';
import { coverVoice, useThreadVoice } from '../thread/useThreadVoice';
import { useLateVoice } from '../thread/useLateVoice';
import type { FullScreenComposerValue } from './FullScreenComposer';
import type { ActionRow } from './ReplyAnswers';
import { actionSavesPending, actionSavesSettled } from '../actionSaves';
import { failedCommentWrite, noteLeftBehind, watchCommentWrites, withCommentWrites, withLeftBehind } from '../commentSaves';
import { notSavedLine, editUnsaved, saveEdit, saveMessageComment, removeUnsaved, ownWrites, saveFirst, savedOnly, notRemoved, unsavedOf, useUnsavedLine, useThreadComments, waitingWords } from '../unsavedComments';
import { createPickQueue, keepSavedQuestions } from '../pickQueue';
import { draftAnswersOf, messageAnswersOf } from '../thread/draftAnswers';
import { optionPick, optionSetOpener } from '../thread/optionSetOpener';
import { questionFooter } from '../thread/questionFooter';
import { TagNotes, useTagConnections, useTaggable } from './TagPicker';
import {
  activeHandoff,
  handoffName,
  messageTags,
  namesList,
  readsConnection,
  replyHandoff,
  replyTagLines,
  tagName,
  tagOptions,
  tagPeople,
  threadParticipants,
  type TagOption,
} from '../tags';
import type { MentionSource } from '@plannotator/ui/utils/mentions';
import { TAG_TOKEN_CLASS, ThreadSkillFilter } from './ComposerField';
import { INBOX_REPLY_SKILL_AUDIENCE, annotationSkillTexts, inboxSkillFilter, inboxSkillsBlock, withSkillsBlock } from '../skills';
import { fetchSkillCatalog, getCachedSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import { type ActionMark } from './ActionChecklist';
import { Tip } from './Tip';
import { ReplyLinks, SentQuoteLine } from './ReplyQuote';
import { arrowReply, quoteToSend, selectedWordsIn } from '../replyQuote';
import { useDiagramQuoteHost } from '../ask/DiagramThreadScope';
import { useReplyQuote } from '../useReplyQuote';
import { useTileArrows } from '../useTileArrows';
import type { ThreadPaneProps } from '../thread/paneProps';
export type { ThreadPaneProps };
import { DeliveredLine, EndedActions, WithdrawnLine } from '../parts/EndedActions';
import { MessageReactHost, useMessageReactApi } from '../thread/MessageReactHost';
import { newestAgentMessage } from '../thread/footAck';
import { ClosedReplyButtons } from '../thread/ClosedReplyButtons';
import { threadChipName } from '../threadChip';
import { OpenQuestionsButton } from './OpenQuestions';
import { fitWholeFootRowForms, footRowOpenQuestionsForm, footRowTokens, laidOutChildren, markFootClose, markFootWraps, pillHitsButtons, type OpenQuestionsLabelForm } from '../footFit';
import { useTextUnderFoot } from '../footLine';
import { usePhoneFootFit } from '../thread/phoneFootFit';
import { useThreadHeadFit } from '../thread/useThreadHeadFit'; import { useThreadFind } from '../find/useThreadFind';
import { useInboxTypeKey } from '../inboxFont';
import { openCounts, openQuestionsShown, reaskItemLabel, skipToggledAnswer, stillAnswerable, threadOpenActions, threadOpenQuestions, type OpenQuestion } from '../openQuestions';
import { newUuid } from '../uuid';
import { planHoldsFiles, planMessageOf, planPartKey, PlanWaitingChip, usePlanThread, usePlanWaiting, type PlanSendMark } from '../plan/usePlanThread';
import { ShortcutHint, useShortcutAria, useShortcutHintShown, withShortcut } from '../shortcuts/hint';
import { lastInput, traversedJustNow } from '../lastInput';
import { bareKeyAllowed, inOverlay, keyboardFocused, keyTarget, modalOpen, pauseSingleKeysAfterSend } from '../shortcuts/guards';
import { INBOX_SHORTCUT_EXTRAS } from '../shortcuts/extras';
import { useShortcutScope } from '../panes/scope';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import type { StepsButtonProps } from '../steps/StepsButton';
import { useChatSendLine } from '../coordinator/useChatSendLine';
import { useThreadWork } from '../parts/ThreadWork';
import '../parts/workFoot.css'; import { ProjectName } from './ProjectName'; import { useThreadBrowser } from '../browser/useThreadBrowser'; import { OpenBesideContext } from '../linkCards';
import { stepsButtonSig, stepsWaitTarget } from '../steps/model';
import { useStepsAfterStop, useThreadSteps } from '../steps/useThreadSteps';
import { sentCommentWordsOf, useSentReplies } from '../thread/useSentReplies';
import { useKeptScroll } from '../thread/keptScroll';
import { paneOverThread, useThreadSidePane } from '../threadPane/useThreadSidePane';
import { leftoverWords } from '../thread/leftover';
import { answersItself, replyKeysToRenew, routeReplyContents, routeSendAnnotations, sendContentsOf, sendTargetsOf, targetsAtPress, tookOverReply, wordsMessage, type SendTarget, type SentContents } from '../sendTargets';
import { carriedFile, FilePanePending, fileNamedIn, inFileHost } from '../thread/filePending';
import { FOLD_STEP, isSuperseded, NO_ANNOTATIONS, NO_IDS, NO_OUTBOX, NO_SENT_ANSWERS, askingSessionOf, emptyAnswerFor, inView, isOtherAgent, isScriptPost, moveMessageFocus, newBelow, otherSendSessions, reducedMotion, replyKeyOf, reviewOutcomesOf, SCRIPT_AUTHOR_NAME, spanWords, stillHidden, threadAskerName, topVisibleMessage, type FoldState } from '../thread/helpers';
import { ThreadTickRail } from '../parts/ThreadTickRail';
import { drawnMessages, isPermissionPrompt, permissionAnswerReplies, withoutUndrawnNotes } from '../thread/drawnMessages'; import { promptsAsCards, useWithoutPromptPicks } from '../thread/promptAnswers';
import { isQuietNote, QuietNote } from '../parts/QuietNote'; import { formerAgents, isOthersPrompt, launchedAtOf } from '../thread/switchNotes';
import { NO_SKILLS_HINT_MS, SHOW_NEW_MESSAGE_BUTTON, THREAD_GONE_TEXT, useCanvasReply, type SendOptions } from '../thread/replyBox';
import { useSideCommand } from '../ask/sideCommand';
import { AckPill } from '../parts/AckPill';
import { ThreadBarTitle } from '../thread/ThreadBarTitle';
import { SkipChip } from '../parts/SkipChip';
import { useNamedTagOptions, useThreadSessions } from '../thread/useThreadSessions';
import { measureOpenPlaces } from '../thread/openPlaces';
import { takeMergedFiles as takeMergedFilesInto, takeOffered, takeTheirWords as takeTheirWordsInto } from '../thread/draftTakes';
import { focusReplyEnd as focusReplyEndOf } from '../thread/replyCaret';
import { readFeedbackTexts } from '../data/queries/feedbackTexts';
import { ReviewContextLine } from '../thread/ReviewContextLine';
import { inboxThreadMentions, replyWordsWithMentions } from '../threadMentions';
import { labelledAuthorName } from '../parts/AuthorName';
import { MessageBody } from '../parts/MessageBody/MessageBody';
import { useNextChatDraft } from '../coordinator/useNextChatDraft';
import { enterSendsIn, useCoordinatorReplyNames } from '../coordinator/coordinatorReplyNames';

export { AckPill, MessageBody, routeSendAnnotations, sendTargetsOf, type SendTarget };

export function ThreadPane({ coordinatorChat = false, showSubagents, fileHost, filePress, coordinatorWorker = false, onPaneFocus, inReviews = false, reviewView = null, onInReviews, notice, firstCard, headLine = null, footNote = null, thread: threadRead, threadSteps = null, codeReview = false, pullReview, machine = null, onMachineUpdate, onNewMessageWith, outbox = NO_OUTBOX, outboxAll, onDismissOutbox, sent, onQuestions, onSentRead, onSentThere, onPickSaves, onChanged, onTakenBack, draftChanged = 0, filesChanged = 0, draftSignal = null, filesSignal = null, onClose, file, onOpenFile, onOpenGuide, lookSeq, seenThrough = null, onSeen, covered = false, parked = false, onScreenChange, row, drawn = null, onMarkRead, onMarkUnread, onAck, onAction, onArchive, inDone = false, onDone, pinned = false, onPin, priority, onSnooze, onUnsnooze, snoozeBlocked, replyRequest, onReplyOpened, onSide, onSideWords, replyWords = null, onReplyWordsTaken, backLabel = 'Inbox', fileBackLabel, cardChip, phone = false, stacked = false, fileStacked = false, namedFile = null, onOpenNamedFile, remote = false, onBackToList, onToast, linkOf, onInboxLink, fullFromSide = false, fullExitFile = null, landing = null, onLanded, artifacts: artifactsRoute = false, onArtifacts, links: linksRoute = false, onLinks, decide = null, threadAlone = false, paired = false, fullSidebar = true, onFull, run: runLine, attachCommand = null, loadHistory, onRunChanged, openedWith = null, snoozeBack = null, agentContext = null, agentFilter = null, onAgentFilter, replyPart = null, onReplyPartTaken, onReplyPartOutcome, onOpenCanvas = null, sketchHeader = null, sketchHeaderKey = '', speakerNames = null, tagSeam = null, onMessageAgent = null, questionsExtra = null, coordinatorArtifacts = null, gone = false }: ThreadPaneProps) {
  /**
   * The questions this pane's own saves brought back (by `<message id>/<key>`), and how many saves landed. The thread
   * drawn is the one read, its questions never older than these: a read that left before the last keys were saved
   * and arrives after them no longer puts an older answer back in the field being typed in (pickQueue.ts).
   */
  const savedQuestions = useRef(new Map<string, InboxQuestion>());
  const savesLanded = useRef(0);
  const places = useAgentPlaces();
  const keptRead = useRef<{ read: InboxThread; saves: number; thread: InboxThread } | null>(null);
  if (keptRead.current?.read !== threadRead || keptRead.current.saves !== savesLanded.current) {
    keptRead.current = { read: threadRead, saves: savesLanded.current, thread: keepSavedQuestions(withoutUndrawnNotes(threadRead), savedQuestions.current) };
  }
  const { thread: threadDrawn, starts: startedWith } = threadWithStarts(keptRead.current.thread); // the agents a reply started: lines under it, not messages
  const thread = useWithoutPromptPicks(threadDrawn, runLine !== undefined);
  // "Open in" (OpenIn.tsx): apps on this computer; a new tab only through the tailnet or on a phone.
  const openIn: OpenInSurface | undefined = phone || remote === true ? 'tab' : remote === null ? undefined : 'apps';
  // The person answered since a list (a reply or a 👍): that list no longer waits, by the row's rule (`steps_waiting`).
  const stepsAnswered = (since: string) => inboxPersonAnsweredSince(thread.messages, since);
  const root = thread.messages[0]!;
  // A thread the person started (compose) is about the agent it is addressed to, never the person.
  const startedTo = root.started_by_person && root.to ? root.to : null;
  // An own start's agent is its entry's name (`run.own`, config.json `inboxStarts`), never "Cloud agent".
  const cloudName = runLine?.own?.name ?? [...thread.messages].reverse().find((m) => m.cloud_wake)?.cloud_wake?.name ?? null;
  const addresseeName = (host: string, session?: string | null) => (isInboxCloudHost(host) && cloudName ? cloudName : addressedHostName(host, session, thread.messages));
  const asker = startedTo ? addresseeName(startedTo.host, startedTo.session) : threadAskerName(thread.messages);
  // Launch: the person started this agent from New message, or a reply started a new session (packages/server/inbox-launch.ts). A saved reply's Resume not taken yet is no launch here: the saved line speaks for it.
  const { launchedAt, switched, otherPrompts } = launchedAtOf(thread.messages);
  const [launched, startedAs] = [launchedAt.launch ?? null, (switched ? root : launchedAt).launch ?? null]; // startedAs: the top line's; a coordinator given to another agent says that further down
  // Thread steps (approval "inbox-thread-steps"): the lists with steps, newest first; none while the switch is off.
  const stepLists = useStepsAfterStop(useThreadSteps(thread.thread_id, threadSteps?.on ?? false, threadSteps?.subscribe ?? null, undefined, parked), !coordinatorChat && runLine?.state === 'stopped' ? inboxLaunchedSession(launchedAt) : null);
  // Launch is on for this thread (a launched thread whose read carries a run line).
  const launchOn = !!launched && runLine !== undefined, promptsOn = promptsAsCards({ launchedAt, otherPrompts }, runLine !== undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const htmlArmed = useThreadArmed(thread.thread_id);
  const launchAct = async <T,>(action: () => Promise<T>, done?: string | ((result: T) => { lead: string; detail?: string })) => {
    setLaunchError(null);
    try {
      const result = await action();
      if (done) onToast?.({ icon: 'check', ...(typeof done === 'string' ? { lead: done } : done(result)) });
      onRunChanged?.();
    } catch (cause) {
      setLaunchError(cause instanceof InboxApiError ? cause.message : 'That did not work; try again.');
    }
  };
  // A failed clone's Change the URL (E5): New message with the URL in the folder menu's filter and the same words.
  const changeCloneUrl = launched
    ? (url: string) => {
        const detail: ComposeCloneRequest = { url, agent: launched.agent, machine: machine?.id ?? null, folder: runLine?.clone?.folder_shown ?? null, body: root.body };
        window.dispatchEvent(new CustomEvent(COMPOSE_CLONE_EVENT, { detail }));
      }
    : undefined;
  // While the agent rests there is no line: the attach command still comes with the thread (a phone has no Open in Terminal).
  const attach = runLine?.attach_command ?? attachCommand;
  // Terminal is on the Inbox's computer: never from a phone or the tailnet, and only with a session or a refused folder.
  // Not for another machine's thread either (remote launch): its Terminal is on that machine; Copy attach command is the way in. Nor on boat: no terminal here reaches that session.
  const openTerminal = launched && !phone && remote !== true && !machine && !inboxLaunchInRex(launched) && !launched.boat && (launched.session_ref || runLine?.untrusted) ? () => void launchAct(() => inboxApi.launchOpen(launched.id)) : null;
  const launchMenu: ThreadMoreLaunch | null =
    launched && runLine !== undefined && !launched.deleted_at
      ? {
          name: hostName(launched.agent),
          copyAttach: attach
            ? () => void copyTextToClipboard(attach).then((ok) => onToast?.(ok ? { icon: 'check', lead: 'Copied', detail: 'the attach command' } : { icon: 'warn', lead: 'Not copied' }))
            : null,
          // A resting agent (no line) still runs in the background: Stop is offered then too.
          stop: inboxLaunchStops(!!launched.session_ref, runLine?.state ?? null, inboxLaunchRexUnstoppable(launched), inboxLaunchInT3(launched) || inboxLaunchInOrca(launched), runLine?.turn_error === true) ? () => void launchAct(() => inboxApi.launchStop(launched.id, machine?.id ?? null)) : null,
          // On a phone too (owner ruling 2026-11-11: one person, the same app on every device).
          // None for a session it only resumed (`adopted_session`): the Inbox did not start it.
          remove: launched.adopted_session ? null : () => setConfirmDelete(true),
        }
      : null;
  // Archived (resolved). What an agent wrote after the archive line behaves as
  // an open thread's: its questions are live, Reply goes to it, its files take
  // comments; the thread stays archived. `resolved` is the thread with nothing
  // after the archive: read only, as before.
  const archived = thread.resolved_at !== null;
  const archiveSeq = thread.archive_seq ?? null;
  const afterArchive = (message: InboxMessageWire) => archived && archiveSeq !== null && (message.seq ?? 0) > archiveSeq;
  const liveMessage = (message: InboxMessageWire) => !gone && (!archived || afterArchive(message));
  const fileReadOnly = (message: InboxMessageWire) => !liveMessage(message) || isPersonAuthor(message.author);
  const cameBack = archived && thread.messages.some((m) => m.author.kind === 'agent' && afterArchive(m));
  const resolved = archived && !cameBack;
  // Whom a reply to `message` goes to, named: a second agent by its own name, the thread's first agent as `asker`
  // (so a thread with one agent reads as it always did). Handoff "multi-agent-thread-model", option A.
  const firstAgent = startedTo ?? (root.author.kind === 'agent' ? root.author : null);
  const recipientName = (message: InboxMessageWire | null | undefined) => (isScriptPost(message) ? SCRIPT_AUTHOR_NAME : authors.sharedName(message ?? undefined) ?? (isOtherAgent(message, firstAgent) ? agentName(message!.author) : asker)); // two agents: as the "to" list names it (`authors`, set below; called after)
  const agentMessages = thread.messages.filter((m) => m.author.kind === 'agent');
  const lastAgent = agentMessages[agentMessages.length - 1] ?? root;

  // Action items: Done / Can't do it into the reply draft, or taken back, through the window or, without it, straight to the server.
  const markAction = async (messageId: string, key: string, mark: ActionMark | null): Promise<boolean> => {
    let actions: InboxQuestion[] | null = null;
    if (onAction) actions = await onAction(messageId, key, mark, thread.thread_id);
    else {
      try {
        ({ actions } = await inboxApi.markAction(messageId, key, mark, true));
      } catch {
        // Refused: reading the thread again shows it as it is.
      }
      await onChanged();
    }
    if (!actions) return false;
    // A Send waiting on this save reads the thread right after it, before React draws it: give it the saved items now.
    const saved = actions;
    const latest = threadRef.current;
    threadRef.current = { ...latest, messages: latest.messages.map((m) => (m.id === messageId ? { ...m, actions: saved } : m)) };
    return true;
  };

  // Picks saved at once; shown before the server answers, then from the server.
  const [pending, setPending] = useState<ReadonlyMap<string, QuestionAnswer | null>>(new Map());
  // The question whose prototypes are open in the full window (PrototypeWindow.tsx).
  const [proto, setProto] = useState<PrototypePress | null>(null);
  const onPickSavesNow = useRef(onPickSaves);
  onPickSavesNow.current = onPickSaves;
  /** The pane closed: the window holds no read for its saves; a save still out says only when the last has landed. */
  const paneGone = useRef(false);
  /** Words typed in an answer, waiting for their pause (typedAnswers.ts); a click, Send, blur, close or the page going saves them. */
  const [typedSaves] = useState(() => createTypedSaves());
  /** A pick's save and a Send's replies (data/actions): their answers go into the held thread. */
  const pickSave = usePickSave();
  const sendReply = useSendReply();
  const { drawSend, pending: sendsDrawn, rowKey, hasSend } = useSendsDrawn(thread.thread_id, thread.messages, outbox);
  const [pickQueue] = useState(() =>
    createPickQueue(
      (ids) => {
        if (!paneGone.current || ids.size === 0) onPickSavesNow.current?.(ids);
      },
      { flush: () => typedSaves.flushAll(), waiting: () => typedSaves.size() > 0, has: (id) => typedSaves.has(id) },
    ),
  );
  /** Each question's answer as the person last left it here (saved or not): what the next change is compared with. */
  const lastAnswers = useRef(new Map<string, QuestionAnswer | null>());
  /**
   * The newest revision each question's saves (or a refusal) said the Inbox holds. Never cleared as the pane moves to
   * another thread, unlike `revisions`: words saved as a thread closes run after the move. Ids are unique, and a
   * revision only grows.
   */
  const landedRevisions = useRef(new Map<string, number>());
  /** Questions replaced under an answer being saved, until the person has read that (`acknowledgeStale`). */
  const replacedSaves = useRef(new Set<string>());
  const revisions = useRef(new Map<string, number>());
  const threadRef = useRef(thread);
  threadRef.current = thread;

  /**
   * The reply box: open or not here, its words in `replyText` (replyText.ts), so a key typed re-renders the
   * field alone, never this pane and its messages. Read the words with `replyText.get()` (or `boxRef`) where
   * they are acted on. The stamp and writing indicators follow the field separately.
   */
  const [replyOpen, setBoxOpen] = useState(false);
  const boxOpen = coordinatorChat || replyOpen, chatEnter = enterSendsIn(coordinatorChat);
  /** A save of this window's landed: the box takes the draft's files (set below, once the tiles exist). */
  const takeMergedFiles = useRef<(threadId: string, draft: InboxReplyDraft, wanted: readonly string[]) => void>(() => {});
  /** Only another window changed the words: the box takes them (set below, once the tiles exist); what it did. */
  const takeTheirWords = useRef<(threadId: string, draft: InboxReplyDraft, was: string) => ReplyBoxTook>(() => 'differs');
  const ownedFor = useRef<string | null>(null);
  const ownedBox = useRef<(threadId: string) => { text: string; files: ReplyDraftFiles } | null>(() => null);
  /** What the press of Send being handed to the controller is for (`pressSend`); read by `send` inside that press. */
  const pressOptions = useRef<SendOptions>({});
  const replyComposer = useReplyComposer({
    threadId: thread.thread_id, phone,
    send: () => send(pressOptions.current),
    wiring: {
      page: inboxReplyDraftPage,
      mentions: inboxThreadMentions,
      draft: { ...replyDraftHost, openField: boxOpen,
        onFiles: (threadId, draft, wanted) => takeMergedFiles.current(threadId, draft, wanted),
        onWords: (threadId, draft, was) => takeTheirWords.current(threadId, draft, was),
        ownedBox: (threadId) => ownedBox.current(threadId),
        onOffer: (threadId) => threadId === threadRef.current.thread_id && boxRef.current.open && takeOffered(offerHost(), true) },
      // A paste is said in the thread's polite live region ("Attached pasted-image-….png").
      // A paste of 32 KB or more becomes a pasted text tile (approval "inbox-paste-attachment"), anchored in the box's
      // words; Put back, Undo and the browser's undo return it there. Full screen's card writes the same words.
      files: {
        onPasted: (names) => announce(attachedAnnouncement(names)),
        onAlready: (name) => announce(`${name} is already in your reply`),
        onPutBack: () => announce('The pasted text is back in your reply.'),
        machine: machine?.id ?? null, uploader: useChatUploader(coordinatorChat, machine?.id ?? null),
        setText: (text) => changeReply(text, true),
        // The thread pane goes while files upload (a phone's Back): they land in the draft all the same.
        onUnmountUploads: keepsReplyDraft(thread.thread_id) ? (uploads) => landLater(threadRef.current.thread_id, uploads) : undefined,
      },
      view: () => replyBoxView(),
    },
  });
  /** A press of Send (the box's, the foot's, full screen's, the route choice's, the replaced pick's): once, through the controller. */
  const pressSend = (options: SendOptions = {}) => {
    pressOptions.current = options;
    welcomeIntoBox(thread.thread_id, boxWords, replyText);
    const going = replyComposer.handle.send();
    pressOptions.current = {};
    return going;
  };
  const replyText = replyComposer.handle.replyText;
  const box = { open: boxOpen };
  const setBox = useCallback(
    (next: { open: boolean; text: string }) => {
      replyText.set(next.text);
      setBoxOpen(next.open);
    },
    [replyText],
  );
  const replyDraft = replyComposer.handle.wired!.draft;
  const keptWords = (replyDraft.conflict ?? replyDraft.unsaved ?? replyDraft.draft?.body)?.trim() ?? '';
  /** The words a Send carries, as they are now: the box's, or (the box closed) those kept as its draft. */
  const boxWords = () => (box.open ? replyText.get().trim() : keptWords);
  /** The box closed: the files its draft keeps (attached, dropped, pasted, long pastes), which a Send carries too. */
  const draftPastes = box.open || replyDraft.conflict !== null ? 0 : (replyDraft.draft?.files?.length ?? 0);
  /** A draft put back in the box opens it without taking focus (the thread's keys and the page keep working). */
  const restoringRef = useRef(false);
  /** The thread whose draft was put back already (once per visit). */
  const restoredFor = useRef<string | null>(null);
  const replyFiles = replyComposer.handle.wired!.files;
  const replyUploads = replyFiles.uploaded.map((upload) => upload.upload_id);
  /**
   * The files the draft was last given: a reply draft keeps them beside the words, so a reload, another window or
   * the phone brings the tiles back (Put back still works for a long paste). A tile that finishes uploading or is
   * removed saves the draft; one a draft brought back does not save it again.
   */
  const filesSaved = useRef('');
  const takeDraftFiles = (files: readonly InboxDraftFile[], words: string, mode: 'replace' | 'add' = 'replace', alsoKeep: readonly string[] = []) => {
    replyFiles.restoreDraft(files, words, mode, alsoKeep, lostDraftFilesOf(threadRef.current.thread_id));
    // What the draft holds is saved already; tiles the person attached before it was read (`add`) are saved with it:
    // the box's next save names what changed from the draft's files.
    const held = mode === 'add' ? files : replyFiles.draftFiles();
    filesSaved.current = pastedSignature(held);
    replyDraft.boxTook(threadRef.current.thread_id, held.map((file) => file.upload_id));
  };
  /** Every upload this pane's box finished: a file whose save has not landed comes back as a tile when the box opens again. */
  const uploadsSeen = useRef(new Map<string, InboxUpload>());
  for (const upload of replyFiles.uploaded) uploadsSeen.current.set(upload.upload_id, upload);
  /**
   * The draft's files with this window's changes not saved yet (`withMyChanges`), as tiles. A file added here whose
   * upload this pane no longer knows is left out: it still goes with the next save, and the box takes it from that.
   */
  const draftFilesWithMine = (files: readonly InboxDraftFile[]): InboxDraftFile[] =>
    replyDraft.withMyChanges<InboxDraftFile | { upload_id: string; pasted?: InboxDraftFile['pasted'] }>(files).flatMap((file) => {
      if ('name' in file) return [file];
      const upload = uploadsSeen.current.get(file.upload_id);
      return upload ? [{ ...upload, ...(file.pasted ? { pasted: file.pasted } : {}) }] : [];
    });
  const filesNow = pastedSignature(replyFiles.draftFiles());
  /** Files that leave the box still uploading go on, and join this thread's draft once in (where its draft is kept). */
  const landLater = (threadId: string, uploads: readonly Promise<InboxUpload | null>[]) => {
    for (const upload of uploads) void landInReplyDraft(threadId, upload);
  };
  ownedBox.current = (threadId) =>
    threadId === threadRef.current.thread_id && ownedFor.current === threadId && boxRef.current.open
      ? { text: boxRef.current.text, files: replyFiles.draftFiles(boxRef.current.text) }
      : null;
  const draftTakes = () => ({ threadRef, boxRef, replyDraft, replyFiles, setBox, takeDraftFiles, draftFilesWithMine, filesSaved, announce });
  takeTheirWords.current = (threadId, draft, was) => takeTheirWordsInto(draftTakes(), threadId, draft, was);
  takeMergedFiles.current = (threadId, draft, wanted) => takeMergedFilesInto(draftTakes(), threadId, draft, wanted);
  // The sessions the reply box's text tags with `@` (approval "inbox-tag-agents"), as the field reports them.
  const [typedTags, setTaggedIds] = useState<readonly string[]>([]);
  // What Send does with the agents tagged in the words (approval "inbox-tag-handoff", A2): an Ask until a link says otherwise.
  const [typedMode, setTagMode] = useState<TagMode>('ask');
  const handPick = useHandOffPick(useMemo(() => typedTags.filter((id) => !isStartRow(id)), [typedTags]), typedMode); const { taggedIds, tagMode } = handPick; // "Hand off" in the "to" list (thread/handOffPick.ts)
  const onTagsChange = useCallback((ids: readonly string[]) => {
    setTaggedIds(tagSeam ? [] : ids); // a coordinator's chat: a tag is the agent's name in the words, never a recipient
    if (ids.length === 0) setTagMode('ask');
  }, [tagSeam]);
  /** `discarded`: Discard closed it, so a file still uploading stops instead of joining the draft. */
  const closeBox = (discarded = false) => {
    // A Send waiting to be confirmed: read back now, so a reply that went leaves no stale "Draft" foot.
    const earlier = unconfirmed.get(thread.thread_id);
    if (earlier) forgetUnconfirmed(earlier, 'closed', discarded);
    // Cancel and Escape keep the words and files as a draft (saved now; a file still uploading joins it once in);
    // Discard drops them.
    replyDraft.flush();
    ownedFor.current = null;
    setBox({ open: false, text: '' });
    setTaggedIds([]); handPick.set(null);
    if (!discarded && keepsReplyDraft(thread.thread_id)) landLater(thread.thread_id, replyFiles.detach());
    replyFiles.reset();
  };
  /** T6's down arrow or Escape: the box closes and keeps its draft, which floats in the corner (approval "inbox-reply-floaters"). */
  const setAside = () => {
    if (coordinatorChat) {
      replyDraft.flush();
      textRef.current?.blur();
      return;
    }
    if (boxAway.hide()) return;
    closeBox();
    replyBoxSetAside(thread.thread_id);
  };
  /**
   * The questions the person chose to skip with this Send ("Skip them" on the
   * chip), as `<message id>/<key>`: the ones the chip counted when it was
   * pressed, so a question that lands later is never skipped. Null, the
   * default: a Send skips nothing (approval "inbox-explicit-skip",
   * 2026-10-21). It holds for one Send.
   */
  const [skipArmed, setSkipArmed] = useState<ReadonlySet<string> | null>(null);
  const threadSends = useThreadSends();
  /** The Sends this pane pressed, by their bubble's key. */
  const ownSends = useRef(new Set<string>());
  /** Left and opened again while its Send is out: the box is as it would be had the person stayed, until that one ends. */
  const earlierSend = sendsDrawn.find((d) => !d.queued && !d.held && !d.went && !ownSends.current.has(d.message.id));
  const [earlierOut, setEarlierOut] = useState<string | null>(null);
  const sendOutEarlier = !!earlierSend || earlierOut === thread.thread_id;
  const sending = threadSends.sending.has(thread.thread_id) || sendOutEarlier || sendsDrawn.some(d => d.queued && !d.failed && !d.went && !d.held);
  const [restored, setRestored] = useState(0); // a Send given up that a gone page kept, taken back (`lateKeysOf`)
  useSendMarks(sending, threadRef);
  const { error, setError } = replyComposer.handle.wired; // the line under the box: the controller's, cleared as files come in
  /** A failed Send's own words, behind Details on its line (decision D3), for as long as that line is the error shown. */
  const [errorDetails, setErrorDetails] = useState<{ for: string; text: string } | null>(null);
  /** The error line names a machine that needs an update (a Delete it refused): its Update follows the words. */
  const [errorUpdate, setErrorUpdate] = useState<{ for: string; machine: string } | null>(null);
  const voice = useThreadVoice(thread.thread_id, (outcome, takenIn) => onLateVoice(outcome, takenIn), parked);
  const lateMiss = useLateVoiceMiss(thread.thread_id);
  /** When a Send from full screen's composer last went: the card says "Sent to …" for a moment. */
  const [composerSentAt, setComposerSentAt] = useState<number | null>(null);
  /**
   * A Send from full screen's composer is on its way or just went: focus stays in the card (the box-close
   * effect and the Send leave it be), never in the thread under the file.
   */
  const sendingFromComposer = useRef(false);
  const sendKeys = useRef<Map<string, string> | null>(null);
  /**
   * What the last Send that did not finish carried (words, pasted files,
   * annotations). A retry with other contents takes a new key for the reply
   * that carries them, so it is never answered as the earlier reply (which
   * may have gone through) and silently dropped.
   */
  const sendContents = useRef<Map<string, SentContents> | null>(null);
  // The box is read-only while a Send is on its way (approval "inbox-reply-drafts"; the controller holds it): the words
  // it carries are the words in the box, and nothing typed meanwhile can be saved as a draft the Send then clears.
  const textRef = replyComposer.handle.textRef;
  const bodyRef = useRef<HTMLDivElement>(null);
  // The bottom bar's line shows only while thread text scrolls under it (approval "inbox-reaction-tray", B1; footLine.ts).
  const textUnder = useTextUnderFoot(bodyRef, thread.thread_id);
  const footRef = useFloatingFoot(coordinatorChat, () => followEnd.settle()); // the coordinator chat's box floats over its feed
  const sendRef = replyComposer.handle.sendRef;
  const guardRef = useRef<HTMLDivElement>(null);

  // Replaced questions. A pick the person saved can be superseded while this
  // thread is open; the stale guard then says so before Send, once per
  // replacement. `seenReplaced` is every superseded question this pane has
  // shown (a replacement already on screen when the thread opened is read on
  // its card, so it never raises the guard); `stale` the ones that dropped a
  // pick since, until the person acts on the panel.
  const seenReplaced = useRef<{ threadId: string; ids: Set<string> } | null>(null);
  const [stale, setStale] = useState<string[]>([]);
  const [guard, setGuard] = useState(false);
  useEffect(() => {
    const superseded = thread.messages.flatMap((m) => (m.questions ?? []).filter((q) => q.state === 'superseded'));
    const seen = seenReplaced.current;
    if (!seen || seen.threadId !== thread.thread_id) {
      seenReplaced.current = { threadId: thread.thread_id, ids: new Set(superseded.map((q) => `${q.message_id}/${q.key}`)) };
      return;
    }
    const fresh: string[] = [];
    for (const q of superseded) {
      const id = `${q.message_id}/${q.key}`;
      if (seen.ids.has(id)) continue;
      seen.ids.add(id);
      if (q.answer !== null) fresh.push(id);
    }
    if (fresh.length > 0) setStale((current) => [...current, ...fresh.filter((id) => !current.includes(id))]);
  }, [thread]);

  // ── Folding (design record "Land", not in this repo) ──────────────────────
  // Read messages fold to one line; the thread opens at "New since you
  // looked". What is new is decided against the boundary from BEFORE this
  // look (the window's `lookSeq`, else the first thread this pane was given),
  // so the "New" marks last until the person leaves the thread.
  const one = thread.messages.length + sendsDrawn.length < 2;
  // The thread's name as the list shows it: nothing when unnamed or when the subject already starts with it.
  const nameChip = threadChipName(thread.thread_name, thread.subject ?? '(no subject)');
  // The bar's name: in Reviews, the review's title once it landed, the name its row and heading show (`ReviewView.name`).
  const barName = reviewView?.name ?? nameChip;
  const heading = reviewView?.title ?? (thread.pull_keys?.length || thread.review_started ? thread.thread_name : null) ?? thread.subject ?? '(no subject)';
  // The agent sessions this thread involves (approval "inbox-tag-agents"): overlapping marks in the head.
  const { participants, swarmAlso } = useSwarmParticipants(thread, useMemo(() => threadParticipants(thread), [thread]));
  const lookRef = useRef<{ threadId: string; seq: number | null } | null>(null);
  if (!lookRef.current || lookRef.current.threadId !== thread.thread_id) lookRef.current = { threadId: thread.thread_id, seq: lookBoundary(thread) };
  const opened = lookSeq !== undefined ? lookSeq : lookRef.current.seq;
  // A reply the person sends during this visit is a look at everything before
  // it (the list's rule), so what it answers stops being new at once.
  const boundary = useMemo(
    () => (opened === null ? null : Math.max(opened, personLookSeq(thread.messages))),
    [opened, thread.messages],
  );
  const fresh = useMemo(() => newSinceLook(thread.messages, boundary), [thread.messages, boundary]);
  const showNew = !one && fresh.size > 0 && !sendsDrawn.length;
  // "Back from snooze" (snoozeBack.ts): the message it sits above is decided once, like the fold below.
  const snoozeBackPlace = useRef<{ threadId: string; until: string; above: string | null } | null>(null);
  if (!snoozeBack) snoozeBackPlace.current = null;
  else if (snoozeBackPlace.current?.threadId !== thread.thread_id || snoozeBackPlace.current.until !== snoozeBack) {
    snoozeBackPlace.current = { threadId: thread.thread_id, until: snoozeBack, above: snoozeBackAbove(thread.messages, fresh) };
  }
  const snoozeBackWords = snoozeBack ? `Back from snooze · ${inboxSnoozeWhen(snoozeBack)}` : '';
  // A long thread's far messages draw their tooltips and menus plain until they come near the view (messageArming.tsx).
  const { arms, drawAway } = useMessageArms();
  const [foldState, setFoldState] = useState<FoldState | null>(null);
  let fold = foldState && completeFold(foldState, thread);
  if (fold !== foldState) setFoldState(fold);
  if (!fold || fold.threadId !== thread.thread_id) {
    const plan = runFolds(planFolds(thread.messages, fresh, boundary), thread.messages);
    fold = { threadId: thread.thread_id, omitted: (firstWindow(thread)?.start ?? 1) - 1, folded: coordinatorChat ? new Set<string>() : plan.folded, hidden: plan.hidden, shown: plan.hidden.map(() => 0), stepped: NO_IDS };
    setFoldState(fold);
  }
  // Opened from Reviews: decided once too, on the Inbox's fold (`reviewOpenPlan`). A reply sent or a Done ticked here never
  // makes anything vanish, and neither does a row that comes or goes. Decided again only when the same thread moves between
  // the Inbox's view and this one. A window that can't tell what was read (`boundary`, null) leaves nothing out.
  const reviewPlan = useRef<{ key: string; left: ReadonlySet<string> } | null>(null);
  const reviewPlanKey = `${thread.thread_id}:${inReviews ? 'reviews' : 'inbox'}`;
  if (reviewPlan.current?.key !== reviewPlanKey) {
    const wasReviews = reviewPlan.current?.key === `${thread.thread_id}:reviews`;
    const folds = wasReviews ? runFolds(planFolds(thread.messages, fresh, boundary), thread.messages) : fold;
    const plan = inReviews && reviewView ? reviewOpenPlan({ messages: thread.messages, firstReviewId: boundary === null ? null : reviewView.firstReviewId, latestReviewId: reviewView.latestReviewId, fresh, folds }) : null;
    reviewPlan.current = { key: reviewPlanKey, left: new Set(plan?.left ?? []) };
    if (plan || wasReviews) {
      const hidden = plan?.hidden ?? folds.hidden.map((run) => [...run]);
      fold = { threadId: thread.thread_id, folded: plan?.folded ?? folds.folded, hidden, shown: hidden.map(() => 0), stepped: NO_IDS };
      setFoldState(fold);
    }
  }
  // The coordinator chat is a feed: whatever asks for a fold (a header click, a pane that became the chat), nothing folds.
  if (coordinatorChat && fold.folded.size > 0) setFoldState((fold = { ...fold, folded: new Set<string>() }));
  // The row went while the person is here: the link to what was left out went with it, so nothing stays left out.
  if (!reviewView && reviewPlan.current.left.size > 0) reviewPlan.current = { ...reviewPlan.current, left: NO_IDS };
  const foldRef = useRef(fold);
  foldRef.current = fold;
  // Opened from Reviews: what came before the first review stays out of this view until the thread opens whole, expand-all or a link shows it.
  const [earlierShownIn, setEarlierShownIn] = useState<string | null>(null);
  const hiddenEarlier = earlierShownIn !== thread.thread_id ? reviewPlan.current.left : NO_IDS;
  if (landing && hiddenEarlier.has(landing.messageId)) setEarlierShownIn(thread.thread_id);
  const walks = useMessageWalks(thread.messages, fresh, sendsDrawn, fold);
  const hiddenNow = new Set([...fold.hidden.flatMap((ids, index) => stillHidden(ids, fold.shown[index])), ...hiddenEarlier]);
  const earlierPress = useEarlierUsage(thread.thread_id, !parked && !coordinatorChat, fold.folded.size > 0 || hiddenNow.size > 0 || !!fold.omitted);
  const allOpen = !fold.omitted && thread.messages.every((m) => !fold.folded.has(m.id)) && hiddenNow.size === 0;
  const sectionRef = useRef<HTMLElement>(null);
  const boxAway = useBoxAway({ persistent: coordinatorChat, threadId: thread.thread_id, open: box.open, mine: threadSends.wordsAway.has(thread.thread_id), earlier: sendOutEarlier, textRef: replyComposer.handle.textRef, sectionRef, restoringRef, focusTaken: () => focusSent.current || sendingFromComposer.current });
  useWorkerLinks(sectionRef);
  const openItemsKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'openItems' });
  /** After a fold changes: keep the message the person acted on in place, then move focus. */
  const anchorRef = useRef<{ id: string | null; top: number; focus: string | null; folding: boolean; room?: boolean } | null>(null);
  // A middle fold may need blank space at the end to keep the newest messages in place.
  // Shrink it as the person scrolls or the thread changes so arrivals and sends never land in blank space.
  const roomRef = useRef<HTMLDivElement>(null);
  const shrinkRoom = useCallback(() => {
    const body = bodyRef.current;
    const room = roomRef.current;
    if (!body || !room) return;
    const height = room.offsetHeight;
    if (height === 0) return;
    // The view's padding under the room is scrollable too: only what is above it counts as in view.
    const pad = parseFloat(getComputedStyle(body).paddingBottom) || 0;
    const seen = Math.max(0, Math.ceil(body.getBoundingClientRect().bottom - pad - room.getBoundingClientRect().top));
    if (seen < height) room.style.height = `${seen}px`;
  }, []);
  // After a Send (`toEnd`) the thread stays at its end until the person scrolls up. `stopHold` ends that, and the place held after a file (`holdRef`, threadPlace.ts `holdPlace`); everything that scrolls the thread calls it first.
  const { followEnd, holdRef, stopHold, toEnd } = useFollowEnd(bodyRef, roomRef, thread.thread_id, phone);
  const [liveLine] = useState(createLiveLine);
  const announce = liveLine.say;
  const articleOf = (id: string) => bodyRef.current?.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(id)}"]`) ?? null;
  const headOf = (id: string) => articleOf(id)?.querySelector<HTMLElement>('[data-fold-head]') ?? null;
  // The header's attachments band (design record "inbox-attachments-header",
  // variant Count): open per message, never remembered. It starts closed on
  // every visit to a thread, and a message that folds closes its band.
  const [headerFiles, setHeaderFiles] = useState<{ threadId: string; open: ReadonlySet<string> }>(() => ({ threadId: thread.thread_id, open: new Set() }));
  const headerOpen: ReadonlySet<string> = headerFiles.threadId === thread.thread_id ? headerFiles.open : NO_IDS;
  const setHeaderOpen = (id: string, open: boolean) =>
    setHeaderFiles((current) => {
      const ids = new Set(current.threadId === thread.thread_id ? current.open : []);
      if (open) ids.add(id);
      else ids.delete(id);
      return { threadId: thread.thread_id, open: ids };
    });
  /** Escape on the count or inside its band closes the band, focus back on the count; the thread stays open. */
  const closeHeaderOnEscape = (id: string) => (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !headerOpen.has(id)) return;
    event.preventDefault();
    setHeaderOpen(id, false);
    bodyRef.current?.querySelector<HTMLElement>(`[data-header-files="${CSS.escape(id)}"]`)?.focus();
  };
  /**
   * The message the person just opened with its head: its body fades in
   * (inbox.css). Folding is instant, and nothing else that opens messages
   * (the first draw, Expand all, a jump) animates.
   */
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const keepTop = (jumpedTo: string | null = null) => {
    const id = jumpedTo && inView(bodyRef.current, articleOf(jumpedTo)) ? jumpedTo : topVisibleMessage(bodyRef.current);
    anchorRef.current = { id, top: id ? (articleOf(id)?.getBoundingClientRect().top ?? 0) : 0, focus: null, folding: false };
    return id;
  };
  const openAll = useOpenAll(thread.thread_id, bodyRef, keepTop);
  const toggleMessage = (id: string) => {
    const folding = !fold.folded.has(id) && !openAll.waits(id);
    if (folding) setHeaderOpen(id, false);
    setRevealedId(folding ? null : id);
    anchorRef.current = { id, top: articleOf(id)?.getBoundingClientRect().top ?? 0, focus: id, folding };
    if (openAll.waits(id)) return void openAll.openNow(id);
    setFoldState((current) => {
      if (!current) return current;
      const folded = new Set(current.folded);
      if (folding) folded.add(id);
      else folded.delete(id);
      // Only a step's own lines fade in, once: a line folded again later draws still.
      return { ...current, folded, stepped: NO_IDS };
    });
  };
  const expandLoaded = () => {
    perfInteraction('expand-all', thread.messages.length);
    const at = keepTop();
    if (allOpen) {
      openAll.stop();
      const last = thread.messages[thread.messages.length - 1]!;
      // The last real message stays open with it when notes trail it (it carries the reply's line).
      const lastReal = lastNonNote(thread.messages);
      setFoldState((current) => (current ? { ...current, folded: new Set(thread.messages.filter((m) => m !== last && m !== lastReal).map((m) => m.id)), shown: current.hidden.map(() => 0), stepped: NO_IDS } : current));
      setHeaderFiles({ threadId: thread.thread_id, open: new Set([...headerOpen].filter((id) => id === last.id)) });
      announce('Earlier messages folded');
    } else {
      openAll.start(openOrder(thread.messages.map((m) => m.id), new Set([...fold.folded, ...hiddenNow]), at), new Set([...fold.folded].filter((id) => !hiddenNow.has(id))));
      setFoldState((current) => (current ? { ...current, folded: new Set(), shown: current.hidden.map((ids) => ids.length), stepped: NO_IDS } : current));
      setEarlierShownIn(thread.thread_id);
      announce(`All ${thread.messages.length} messages open`);
    }
  };
  // Take the visible fold rows at the moment of the press, before any of their bodies can change the layout.
  // The middle fold is a summary of undisplayed messages, not a visible message: leave it and history alone.
  const expandVisible = () => {
    if (allOpen || openAll.opening) return;
    const body = bodyRef.current;
    if (!body) return;
    const ids = [...body.querySelectorAll<HTMLElement>(':scope > [data-message-article][data-folded]')]
      .filter((article) => inView(body, article))
      .map((article) => article.getAttribute('data-message-article')!)
      .filter((id) => fold.folded.has(id));
    if (!ids.length) { announce('No folded messages in view'); return; }
    earlierPress('all');
    stopHold();
    keepTop(ids[0]);
    setFoldState((current) => {
      if (!current || current.threadId !== thread.thread_id) return current;
      const folded = new Set(current.folded);
      for (const id of ids) folded.delete(id);
      return { ...current, folded, stepped: NO_IDS };
    });
    announce(`${plural(ids.length, 'visible message')} opened`);
  };
  // Anchor the message below the fold. The newly shown messages fill the space above it.
  const stepLoaded = (index: number, all: boolean) => {
    const ids = fold.hidden[index];
    if (!ids) return;
    const shown = fold.shown[index] ?? 0;
    const rest = stillHidden(ids, shown);
    if (rest.length === 0) return;
    const n = all ? rest.length : Math.min(FOLD_STEP, rest.length);
    const coming = rest.slice(rest.length - n);
    // The message just below the fold: the newest one shown of the run, else the one after the run.
    const at = thread.messages.findIndex((m) => m.id === ids[ids.length - 1]);
    const keep = shown > 0 ? ids[ids.length - shown]! : (thread.messages[at + 1]?.id ?? null);
    stopHold();
    anchorRef.current = { id: keep, top: keep ? (articleOf(keep)?.getBoundingClientRect().top ?? 0) : 0, focus: coming[coming.length - 1]!, folding: false, room: true };
    setFoldState((current) => (current ? { ...current, shown: current.shown.map((s, i) => (i === index ? s + n : s)), stepped: all ? NO_IDS : new Set(coming) } : current));
    const left = rest.length - n + (index === 0 ? fold.omitted ?? 0 : 0);
    announce(`${plural(n, 'earlier message')} shown${left > 0 ? `, ${formatCount(left)} still folded` : ''}`);
  };
  const earlier = useFirstHistory(thread, loadHistory, !!(landing || file || artifactsRoute || linksRoute || decide || !coordinatorChat), stepLoaded, expandLoaded);
  const expandAll = () => { if (!allOpen) earlierPress('all'); earlier.expand(); };
  const stepRun = (i: number, all: boolean) => earlier.step(i, all, fold.hidden[i]!.length - (fold.shown[i] ?? 0));
  /** Open a message that is folded or hidden in the middle fold; true when it was. */
  const history = useRef<ChatHistory>(null);
  const unfold = useCallback((messageId: string): boolean => {
    const showing = [arms.back(messageId), openAll.openNow(messageId), history.current?.reveal(messageId) ?? false].includes(true);
    const current = foldRef.current;
    const run = current.hidden.findIndex((ids, index) => stillHidden(ids, current.shown[index]).includes(messageId));
    if (!current.folded.has(messageId) && run < 0) return showing;
    setFoldState((state) => {
      if (!state) return state;
      const folded = new Set(state.folded);
      folded.delete(messageId);
      if (run < 0) return { ...state, folded };
      // The run opens from its newest side down to the message, no further: the rest stays folded above it.
      const ids = state.hidden[run]!;
      const reach = Math.max(state.shown[run] ?? 0, ids.length - ids.indexOf(messageId));
      return { ...state, folded, shown: state.shown.map((s, i) => (i === run ? reach : s)), stepped: NO_IDS };
    });
    return true;
  }, []);
  useOpenNewLast(thread, unfold);

  // Each message's `#123` refs, its cards' and the Links view's link into the repo messageRefRepo.ts picks for it.
  const refRepos = useMessageRefRepos(thread, row);
  /** A jump to a question inside an attached file (issue #2828): opens the file on its card; false for any other question. Set below, once the file opener is. */
  const fileJumpRef = useRef<(target: { messageId: string; key: string }) => boolean>(() => false);
  /** The card the open file brings into view (its record key), once per ask. */
  const [fileQuestionFocus, setFileQuestionFocus] = useState<{ key: string; seq: number } | null>(null);

  const returnPlace = useReturnPlace(thread.thread_id, bodyRef, threadRef, drawAway);
  const questionsOnly = useQuestionsOnly(thread.thread_id, thread.messages, questionsExtra);
  /** Scroll to a card or a message, focus it, and ring it briefly; a folded message opens first. */
  const passedJump = useRef(questionsExtra?.jump);
  passedJump.current = questionsExtra?.jump;
  const jumpTo = useCallback((target: JumpTarget) => {
    // A question inside an attached file (issue #2828): its card is in the file, which opens on it. The questions view on: its card, else the thread.
    if ((target.kind === 'question' && (fileJumpRef.current(target) || passedJump.current?.(`${target.messageId}/${target.key}`))) || questionsOnly.intercept(target, jumpTo)) return;
    // Save the place for the pill's Back. A place held after a file closed must not pull the thread back while the message unfolds.
    returnPlace.save();
    stopHold();
    if (unfold(target.messageId)) requestAnimationFrame(() => jumpNow(target));
    else jumpNow(target);
  }, [unfold]);
  const jumpNow = (target: JumpTarget) => {
    const body = bodyRef.current;
    if (!body) return;
    openPersonMessage(articleOf(target.messageId));
    const inMessage = `[data-message-id="${CSS.escape(target.messageId)}"]`;
    const element =
      target.kind === 'message'
        ? body.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(target.messageId)}"]`)
        : target.kind === 'action'
          ? // An action item is a row of its message's checklist (ActionChecklist), not a question card.
            body.querySelector<HTMLElement>(`${inMessage} [data-action-card="${CSS.escape(target.key)}"]`)
          : body.querySelector<HTMLElement>(`${inMessage} [data-question-key="${CSS.escape(target.key)}"]`);
    if (!element) return;
    stopHold();
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView?.({ block: landingBlock(body, element), behavior: reduced ? 'auto' : 'smooth' });
    if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
    element.focus({ preventScroll: true });
    if (target.kind !== 'message' || target.ring) {
      element.classList.remove('ib-q-target-out');
      element.classList.add('ib-q-target');
      setTimeout(() => {
        element.classList.add('ib-q-target-out');
        element.classList.remove('ib-q-target');
        setTimeout(() => element.classList.remove('ib-q-target-out'), 700);
      }, 1400);
    }
  };

  // ── Landing on a search result (`msg=`; the approved "inbox-search" design) ──
  // jumpTo's way to a message (unfold, centre, focus), the ring, and the
  // query's words highlighted in that message with the CSS Custom Highlight
  // API, cleared on the first click or key in the thread.
  const landedOn = useRef<string | null>(null);
  const clearHits = useRef<(() => void) | null>(null);
  /** The message and words the landing highlight is on, while it lasts. */
  const landedHits = useRef<{ messageId: string; terms: readonly string[] } | null>(null);
  /**
   * Drawing comment highlights wraps words in marks, which moves the text the
   * landing highlight's ranges are in: paint it again over the new text.
   */
  const repaintHits = useCallback((messageId: string) => {
    const hits = landedHits.current;
    if (!hits || hits.messageId !== messageId || !clearHits.current) return;
    const article = bodyRef.current?.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(messageId)}"]`);
    if (!article) return;
    clearHits.current();
    clearHits.current = highlightSearchHits(article, hits.terms).clear;
  }, []);
  const landingRef = useRef(landing);
  landingRef.current = landing;
  const onLandedRef = useRef(onLanded);
  onLandedRef.current = onLanded;
  useEffect(() => {
    const target = landingRef.current;
    if (!target) {
      // Landed (msg= dropped): the same result opened again lands again.
      landedOn.current = null;
      return;
    }
    const key = `${thread.thread_id}/${target.messageId}`;
    if (landedOn.current === key) return;
    const present = thread.messages.some(m => m.id === target.messageId);
    // An omitted search result or link is only stale if the full read also lacks it.
    if (!present && firstWindow(thread)) return;
    landedOn.current = key;
    // Not in this thread (a stale link): nothing to land on. Ringed in the questions view (true), or it turns off ('later'): lands here once the messages show (`questionsOnly.on` below).
    const inView = present ? questionsOnly.land(target) : true;
    if (inView === 'later') landedOn.current = null;
    else if (inView) onLandedRef.current?.();
    if (inView !== false) return;
    const land = () => {
      const body = bodyRef.current;
      const article = articleOf(target.messageId);
      if (!body || !article) {
        onLandedRef.current?.();
        return;
      }
      openPersonMessage(article);
      const inMessage = `[data-message-id="${CSS.escape(target.messageId)}"]`;
      const key = target.questionKey ? CSS.escape(target.questionKey) : null;
      const card = key ? body.querySelector<HTMLElement>(`${inMessage} [data-question-key="${key}"]`) : null;
      // An action item is a row of its message's checklist (ActionChecklist), not a question card.
      const actionRow = key && !card ? body.querySelector<HTMLElement>(`${inMessage} [data-action-card="${key}"]`) : null;
      const element = card ?? actionRow ?? article;
      stopHold();
      holdRef.current = landOn(body, element, reducedMotion(), sectionRef.current ?? body);
      // The card's prompt is what names it (its aria-labelledby): focus it there when asked, else the card. An
      // action row's prompt is its task, the row's toggle.
      const promptId = target.focus === 'prompt' ? card?.getAttribute('aria-labelledby') : null;
      const prompt = promptId
        ? card!.querySelector<HTMLElement>(`#${CSS.escape(promptId)}`)
        : target.focus === 'prompt' && actionRow
          ? actionRow.querySelector<HTMLElement>('[data-action-toggle]')
          : null;
      const focused = prompt ?? element;
      if (!focused.hasAttribute('tabindex')) focused.setAttribute('tabindex', '-1');
      focused.focus({ preventScroll: true });
      element.classList.remove('ib-q-target-out');
      element.classList.add('ib-q-target');
      setTimeout(() => {
        element.classList.add('ib-q-target-out');
        element.classList.remove('ib-q-target');
        setTimeout(() => element.classList.remove('ib-q-target-out'), 700);
      }, 1400);
      clearHits.current?.();
      clearHits.current = highlightSearchHits(article, target.terms).clear;
      landedHits.current = { messageId: target.messageId, terms: target.terms };
      onLandedRef.current?.();
    };
    // A folded message opens first, then the landing measures it. A place held after a file must not pull it back. No Back from decision mode's way in.
    if (target.focus !== 'prompt') returnPlace.save();
    stopHold();
    if (unfold(target.messageId)) requestAnimationFrame(() => requestAnimationFrame(land));
    else requestAnimationFrame(land);
    // articleOf reads the body's ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landing?.messageId, landing?.questionKey, thread, unfold, questionsOnly.on]);
  useEffect(() => {
    landedOn.current = null;
  }, [thread.thread_id]);
  // The highlight lasts for the visit: the first click or key in the thread clears it.
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const clear = () => {
      clearHits.current?.();
      clearHits.current = null;
      landedHits.current = null;
    };
    section.addEventListener('pointerdown', clear, true);
    section.addEventListener('keydown', clear, true);
    return () => {
      section.removeEventListener('pointerdown', clear, true);
      section.removeEventListener('keydown', clear, true);
    };
  }, []);
  useEffect(
    () => () => {
      clearHits.current?.();
      clearHits.current = null;
    },
    [thread.thread_id],
  );

  // Attachments (step 2): the files as they are now, and the annotations that ride the next Send.
  // Read again when a message's files change; a real read that did not change them says so (App's filesSignal).
  const filesRevision = useRef(thread);
  if (!sameThreadFiles(filesRevision.current, thread)) filesRevision.current = thread;
  const { model: files, failed: filesFailed, load: reloadFiles, loadSent: reloadSentFiles, saveRecord, dropRecord, removeComment } = useThreadAttachments(thread.thread_id, filesRevision.current, filesChanged, filesSignal);
  const attachments: InboxAttachmentState[] = useMemo(() => files?.attachments ?? [], [files]);
  // The images the messages' text shows, captured as files (approval "inbox-image-viewer"): opened, stepped and commented like attachments.
  const inlineImages: InboxAttachmentState[] = useMemo(() => files?.inline_images ?? [], [files]);
  /** Every file the viewer opens: the attached files and the images in the text. */
  const allFiles: InboxAttachmentState[] = useMemo(() => [...attachments, ...inlineImages, ...(files?.ghost_files ?? [])], [attachments, inlineImages, files?.ghost_files]);
  const records = useThreadComments(thread.thread_id, files?.annotations ?? NO_ANNOTATIONS);
  /** The person's own messages: their images are named "image in my … message" in the feedback (replyFileLinks.ts). */
  // Keyed on the ids, so the set stays the same object while they stay: each of the person's message bodies reads it.
  const personIdsKey = thread.messages
    .filter((m) => isPersonAuthor(m.author))
    .map((m) => m.id)
    .join(' ');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the ids, on purpose
  const personMessageIds = useMemo(() => new Set(personIdsKey ? personIdsKey.split(' ') : []), [personIdsKey]);
  // Code review: `/review-recheck` is offered (and matched at Send) only once a review happened in this thread; `/canvas` only where + → Canvas is.
  const reviewHappened = useMemo(() => inboxThreadHadReview(thread.messages), [thread.messages]), canvasHere = onOpenCanvas !== null;
  const shipOffered = thread.resolved_at === null, skillFilter = useMemo(() => withoutShipSkill(inboxSkillFilter(reviewHappened, canvasHere), shipOffered), [reviewHappened, canvasHere, shipOffered]);
  const sideCommand = useShipCommand(useSideCommand({ threadId: thread.thread_id, ask: onSideWords, filter: skillFilter, current: () => boxWords(), change: (words) => changeReplyLive.current(words), clear: () => (boxRef.current.open || openBox(), changeReplyLive.current('')), focusEnd: () => focusReplyEnd(), setError }), { archived: !shipOffered, change: (words) => changeReplyLive.current(words), focusEnd: () => focusReplyEnd() }); // `/ship` (thread/shipCommand.ts, not archived) rides the Send, a skill named ship behind it; `/side` and `/btw` (ask/sideCommand.tsx), listed where Side shows, ask in the side chat.
  // Each review's outcome: the person's latest verdict reply on it.
  const reviewOutcomes = useMemo(() => reviewOutcomesOf(thread.messages), [thread.messages]);

  // The session that asked, and whether it is still there (only hosts whose
  // sessions poll the Inbox can be known to have ended). It is the session
  // the Send actually reaches: the latest agent message's when words or
  // annotations ride on it, else the last message a pick or a skip answers.
  // Only finished uploads count: a tile still uploading or refused is not what Send carries.
  // What a Send leaves unanswered: every question still open with no pick (one being saved counts as picked).
  const unanswered = thread.messages.flatMap((m) =>
    m.author.kind === 'agent'
      ? (m.questions ?? []).filter((q) => {
          if (q.state !== 'open') return false;
          const id = `${m.id}/${q.key}`;
          return !(pending.has(id) && pending.get(id) !== null);
        }).map((q) => ({ id: `${m.id}/${q.key}`, question: q }))
      : [],
  );
  /** What this Send skips: only what the person chose with "Skip them", while still unanswered. */
  const skipIds = skipArmed ? new Set(unanswered.filter((u) => skipArmed.has(u.id)).map((u) => u.id)) : new Set<string>();
  /** Keep open, the default: this Send leaves every unanswered question open. */
  const keepOpen = skipIds.size === 0;
  const toggleKeepOpen = () => setSkipArmed(keepOpen ? new Set(unanswered.map((u) => u.id)) : null);
  const skipping = !keepOpen;
  // Only the empty/nonempty transition affects the chat action, who answers, or a file’s Send.
  const withWords = askingSessionOf(thread, { skip: skipIds, carries: true });
  const withoutWords = askingSessionOf(thread, { skip: skipIds, carries: false });
  useReplyHasWords(replyText, coordinatorChat || !!file || withWords?.message !== withoutWords?.message);
  const hasWords = boxWords() !== '';
  const carriesOther = records.length > 0 || replyFiles.files.some(sendable) || draftPastes > 0 || handPick.to !== null;
  const sendCarries = hasWords || carriesOther;
  const wordsAsking = sendCarries ? withWords : withoutWords;
  const askerToWatch = wordsAsking && askerCanEnd(wordsAsking) ? wordsAsking.session : null;
  // New message (record 5.x): the project's live sessions, and what the button opened.
  const { model: live, load: loadLive } = useLiveSessions(thread.thread_id, askerToWatch, true, undefined, parked);
  // A launched agent that stopped is not "ended": a reply starts it again (`claude respawn`), so no route choice; nor one whose turn failed.
  const launchResumes = !!launched && !launched.deleted_at && runLine !== undefined && runLine?.state !== 'missing' && (runLine?.state !== 'failed' || runLine.turn_error === true);
  // Only the launched session (the root's `to`, the one the server's sweep starts again): another agent in the thread that ended is gone.
  const resumingSession = launchResumes ? inboxLaunchedSession(launchedAt) : null;
  // Every other session this Send reaches is checked too (handoff "multi-agent-thread-model", failure 2): a pick
  // on an ended session's question, while the words go to a live one, opens the choice for that answer.
  const otherSessions = otherSendSessions(thread, { skip: skipIds, carries: sendCarries, records }, wordsAsking).filter((s) => s.session !== resumingSession);
  const otherEnded = useEndedSessions(thread.thread_id, otherSessions.map((s) => s.session), parked);
  const endedOthers = otherEnded.ended;
  const wordsEnded = !resolved && wordsAsking?.session !== resumingSession && askerHasEnded(wordsAsking, live);
  const endedOther = resolved || wordsEnded ? null : (otherSessions.filter((s) => endedOthers.has(s.session)).at(-1) ?? null);
  /** The session the ended note and the choice are about: the words', else another this Send answers that ended. */
  const asking = endedOther ?? wordsAsking;
  const askerEnded = wordsEnded || endedOther !== null;
  const launches = useThreadLaunches(thread, machine ?? null, { resolved, ended: askerEnded, open: box.open, off: !!tagSeam, draft: replyDraft.draft?.tags });
  const { start: replyStart, resume: replyResume } = replyStartsOf(launches.block, thread, asking, launches.asleep);
  /** Each session whose replies the choice sends on: every one of this Send's sessions that ended. */
  const endedSends = new Set([...(wordsEnded && wordsAsking ? [wordsAsking.session] : []), ...otherSessions.filter((s) => !resolved && endedOthers.has(s.session)).map((s) => s.session)]);
  // Tags (approval "inbox-tag-agents"): who the person can tag with `@`, read while the reply box is open. In a
  // thread with more than one agent, read with the box closed too: the recipient pill and the message heads name
  // agents by their folders (approval "inbox-reply-recipient"), and a head must not change when the box opens.
  const multiAgent = participants.length > 1 || activeHandoff(thread) !== null || tookOverReply(thread) !== null;
  const taggable = useTaggable(thread.thread_id, (box.open || !!file || multiAgent || swarmAlso.team) && !resolved, parked);
  // Each session's label (issue #2450): an agent message's author reads it, as the list read it.
  const sessionLabels = useSessionLabels();
  const { sessions } = useThreadSessions(participants, agentContext, machine, sessionLabels);
  const tagOwner = handedTo(thread) ?? wordsAsking?.session ?? taggable?.owner?.session ?? null; // handed off: the new owner, before it writes too
  const agentNames = useAgentNames();
  const authors = useThreadAuthors({ participants, thread, live, taggable, labels: sessionLabels, givenNameOf: (session) => givenName(agentNames, session), sessions, machine, renameHost: { machine, onToast, announce }, newMessage: onMessageAgent }); // who wrote each message, as the "to" list names them
  const tagOpts: TagOption[] = useNamedTagOptions(useMemo(() => tagOptions(taggable, tagOwner, thread.project.id, whenTime), [taggable, tagOwner, thread.project.id]), agentNames, box.open, tagSeam, authors.kept); // a coordinator's chat: its own list
  // Until the list is read (or from an older Inbox) `@` is plain text.
  const swarmAdd = useSwarmAddLink(thread, participants, onChanged, (error) => onToast?.({ icon: 'warn', lead: 'Not made a swarm', detail: error })); // Swarm on: the add line's Make this a swarm
  // A kept draft keeps its tags (InboxReplyDraft.tags): the box tags them again while their `@label` stands, and each save names the box's own.
  const draftTagKey = replyDraft.draft?.tags?.map((tag) => tag.session).join('\n') ?? '';
  const draftTagIds = useMemo(() => (draftTagKey ? draftTagKey.split('\n') : undefined), [draftTagKey]);
  const tagsNamed = useRef(false);
  const listOpts = useAgentsAndStarts(tagOpts, launches, thread.project, typedTags, draftTagIds, authors.had, replyDraft.draft?.tags);
  const seenTags = useSeenTags(listOpts);
  useEffect(() => {
    tagsNamed.current = false;
  }, [thread.thread_id]);
  useEffect(() => {
    // Until the box has tagged someone, its empty list says nothing: the draft's own tags wait to be tagged again.
    if (tagSeam || (typedTags.length === 0 && !tagsNamed.current)) return;
    tagsNamed.current = true;
    replyDraft.tags(typedTags.flatMap((id) => (seenTags.has(id) ? [{ session: id, label: seenTags.get(id)!.label }] : [])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typedTags, tagOpts, tagSeam]);
  const composerTags = useMemo(
    () =>
      taggable
        ? {
            options: listOpts, fullNames: authors.had,
            onChange: onTagsChange,
            ...(draftTagIds && !tagSeam ? { restore: draftTagIds } : {}),
            // One line under the box (approval "inbox-tag-handoff", A2): "Asks X · Add instead · Hand off instead".
            note: tagSeam ? undefined : (box: { id: string; tagged: readonly TagOption[]; focusField: () => void }) => <ReplyTagNote {...box} mode={tagMode} swarm={swarmAdd.link} onMode={setTagMode} />,
          }
        : undefined,
    [taggable, listOpts, onTagsChange, tagMode, swarmAdd.link, draftTagIds, tagSeam],
  );
  // The mode a Send of the words uses now, who it hands the thread to, and who the thread was handed to before.
  const { sendMode, handingTo, handedOff, replyName } = replyHandoff(thread, taggedIds, tagOpts, tagMode);
  /** Whom the box's words go to: the hand-off's agent, else the session of the message they answer (wordsMessage). */
  const replyTo = replyName ?? recipientName(wordsMessage(thread));
  // The agent that wrote last after the archive (the archived came-back note): named as a reply to it would be.
  const cameBackName = cameBack ? recipientName(thread.messages.filter((m) => m.author.kind === 'agent' && afterArchive(m)).at(-1)) : asker;
  // The same agents in a file comment's composer (markdown, text and HTML files): a tag there sends the
  // whole reply to that agent, and the composer says so under the field.
  const commentMentions = useMemo<MentionSource | undefined>(
    () =>
      tagOpts.length === 0
        ? undefined
        : {
            people: tagPeople(tagOpts),
            kinds: ['agent'],
            matchDetail: false, fullNames: authors.had,
            tokenClassName: TAG_TOKEN_CLASS,
            // A session on an older Plannotator cannot be tagged: nothing is inserted (its row says to update).
            onPickBlocked: () => {},
            renderNotice: (people) => (
              <TagNotes tagged={people.flatMap((p) => tagOpts.filter((o) => o.id === p.id))} owner={tagOpts.find((o) => o.owner) ?? null} where="comment" />
            ),
          },
    [tagOpts],
  );
  const anyOtherLive = asking !== null && othersLive(asking, live).length > 0;
  /** Another session can take an ended session's reply: a live one, or a new one (the start row). */
  const anotherTakes = anyOtherLive || replyStart !== null;
  // Who gets the reply (approval "inbox-reply-recipient"): in a thread with more than one agent, or one whose only
  // agent ended while another can take it (it does the old route choice's job).
  const pillActive = !resolved && (multiAgent || (askerEnded && anotherTakes) || swarmAlso.of(taggable).length > 0);
  /** Whom the words go to unless the person aims them: the session of the message they answer (wordsMessage). */
  const rcptDefault = wordsSession(wordsMessage(thread));
  /** Send already stopped once to show that the recipient has ended: pressed again, the reply waits for it. */
  const rcptAsked = useRef(false);
  /** Sessions a Send was refused for as not live any more (the race): ended in the list from then on. */
  const [rcptGone, setRcptGone] = useGoneUntilLive(live); // refused as gone, until a newer live read lists it again
  const rcptAgents = useMemo(
    (): RecipientRow[] => (pillActive ? replyRecipientList({ participants, also: swarmAlso.of(taggable), thread, askerEnded, asking, live, taggable, gone: rcptGone, rcptDefault, start: replyStart, givenNameOf: (session) => givenName(agentNames, session), removeOn: !machine || (machine.marks ?? []).includes('remove-agent'), groupOf: authors.groupOf, adds: thread.swarm || tagSeam ? [] : addAgentPeople(tagOpts) }) : []),
    [pillActive, participants, swarmAlso, thread, askerEnded, asking, live, taggable, rcptGone, rcptDefault, replyStart, agentNames, machine, authors.groupOf, tagSeam, tagOpts],
  );
  /** Whether a session can be the first recipient (a typed tag's, not in the list, is live). */
  const rcptAlone = (id: string) => rcptAgents.find((r) => r.session === id)?.alone !== false;
  const saveOpenDraft = () => {
    const text = replyText.get();
    const files = replyFiles.draftFiles(text);
    if (boxRef.current.open && (text.trim() !== '' || files.length > 0)) replyDraft.save(text, files);
  };
  const { quote, quoteRef, quotedMessage, setQuote, forgetQuote, removeQuote, jumpToQuote, quoteWordsAtPress } = useReplyQuote({
    threadId: thread.thread_id,
    messages: thread.messages,
    replyDraft,
    boxOpen: box.open,
    boxOpenNow: () => boxRef.current.open,
    saveDraft: saveOpenDraft,
    announce,
    textRef,
    bodyRef,
    jumpToMessage: (messageId) => jumpTo({ kind: 'message', messageId }),
  });
  // The choice (thread/replyAim.ts): the first answers its own latest message, the rest ride as tags. It follows the
  // agent that wrote last until the box holds something or the person picks; kept with the draft (its `recipients`).
  const rcptAim = useReplyAim({
    threadId: thread.thread_id, active: pillActive, boxOpen: box.open, boxOpenNow: () => boxRef.current.open, follow: followedSession(thread, rcptAgents, rcptDefault), text: replyText,
    carries: replyFiles.files.length > 0 || records.length > 0 || thread.messages.some(answersItself) || [...pending.values()].some(Boolean) || voice.busy || quote !== null || (!box.open && (keptWords !== '' || draftPastes > 0)), saved: replyDraft.draft?.recipients, hasDraft: !!replyDraft.draft,
  });
  const { listOpen: rcptOpen, setListOpen: setRcptOpen } = rcptAim;
  /**
   * The choice, without a session this window does not list (a restored draft's): the pill and Send both read it.
   * A restored one led by an agent that can't take the reply alone is led by the next that can, else the default.
   */
  const rcptKnown = knownRecipients(rcptAim.picked, (id) => rcptAgents.some((r) => r.session === id) || tagOpts.some((o) => o.id === id));
  const rcptPicked = rcptAim.restored && rcptKnown ? aimable(rcptKnown, rcptAlone) : rcptKnown;
  const rcptLead = rcptAim.lead ? [rcptAim.lead] : [];
  const rcptIds: string[] = handingTo ? [handingTo.id] : [...new Set([...(rcptPicked ?? rcptLead), ...taggedIds])];
  const rcptChosen: RecipientRow[] = rcptIds.flatMap((id) => {
    const row = rcptAgents.find((r) => r.session === id);
    if (row) return [row];
    const option = tagOpts.find((o) => o.id === id);
    return option ? [{ session: id, host: option.host, label: option.name ?? option.label, short: option.name ?? option.label, state: 'live' as const }] : [];
  });
  const rcptNames = namesList(rcptChosen.map((r) => r.label));
  /** Whom the box's words go to, named: the pill's names where it shows, else as before (the field's name, full screen's card). */
  const coordinatorReply = useCoordinatorReplyNames(coordinatorChat ? thread : null, pillActive ? rcptChosen : [], replyName, rcptDefault); // a coordinator's chat: "Message <its name>"
  const replyToNames = coordinatorReply ?? (pillActive && rcptNames ? rcptNames : replyTo);
  useEffect(() => {
    setRcptGone(new Map());
    rcptAsked.current = false;
  }, [thread.thread_id]);
  // The draft's saves name the choice (the server keeps it with the words).
  useEffect(() => {
    if (pillActive) replyDraft.aim(rcptAim.picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rcptAim.picked, pillActive]);
  const aimReply = (pick: readonly string[]) => {
    rcptAim.pick(pick);
    rcptAsked.current = false;
    replyDraft.aim(pick);
    saveOpenDraft();
  };

  const noteId = `ib-asker-note-${thread.thread_id}`;
  const conflictId = `ib-draft-conflict-${thread.thread_id}`;
  // The choice at Send, when the session that asked has ended.
  const [route, setRoute] = useState<RouteState>(CLOSED_ROUTE);
  /** A Send waits for the read of a session it reaches (useEndedSessions' `check`): a second press meanwhile does nothing. */
  const checkingEnded = useRef(false);
  /** Counts the Sends that started posting: a Send that waited for the ended check goes only if none started meanwhile. */
  const sendStarts = useRef(0);
  /** The newest render's `send`: a Send that waited for the ended check goes on with the state of now, not of the press. */
  const latestSend = useRef<(options?: { despiteReplaced?: boolean; routed?: boolean; stayFull?: boolean; endedChecked?: ReadonlySet<string>; plan?: PlanSendMark; liveChecked?: boolean }) => Promise<void>>(async () => {});
  /** What the route choice is for: a reply, or a Re-ask (the same choice, its own words). */
  const [routeFor, setRouteFor] = useState<'reply' | 'reask'>('reply');
  const reaskRef = useRef<HTMLButtonElement>(null);
  const routeForRef = useRef(routeFor);
  routeForRef.current = routeFor;
  useEffect(() => {
    if (!asking) return;
    setRoute((current) => (current.open ? mergeRouteRows(current, asking, live) : current));
    // Only a new read of the live sessions merges; `asking` follows the thread.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);
  const [newMessage, setNewMessage] = useState<NewMessageMode>(null);
  const pressNewMessage = async () => {
    if (newMessage?.kind === 'pick' || newMessage?.kind === 'none') {
      setNewMessage(null);
      return;
    }
    const now = await loadLive();
    const sessions = now?.sessions ?? [];
    closeBox();
    setRoute(CLOSED_ROUTE);
    setNewMessage(sessions.length === 0 ? { kind: 'none' } : sessions.length === 1 ? { kind: 'compose', target: sessions[0]! } : { kind: 'pick' });
  };

  const fileRecords = useMemo(() => records.filter(isFileComment), [records]);
  // Comments on the text of agents' messages (approval "inbox-message-comments"), by message.
  const messageComments = useMemo(() => {
    const byMessage = new Map<string, Annotation[]>();
    for (const record of records) {
      if (!record.message) continue;
      byMessage.set(record.message_id, [...(byMessage.get(record.message_id) ?? []), annotationOf(record)]);
    }
    return byMessage;
  }, [records]);
  /** Comments whose words were not found in their message (the reply box's list marks them). */
  const [unanchoredComments, setUnanchoredComments] = useState<ReadonlySet<string>>(NO_IDS);
  const [revealedComment, setRevealedComment] = useState<string | null>(null);
  const noteUnanchored = useCallback((report: { attempted: readonly string[]; unanchored: readonly string[] }) => {
    setUnanchoredComments((current) => {
      const next = new Set(current);
      for (const id of report.attempted) next.delete(id);
      for (const id of report.unanchored) next.add(id);
      return next.size === current.size && [...next].every((id) => current.has(id)) ? current : next;
    });
  }, []);
  // A comment sent or removed is no longer waiting: its unanchored mark goes with it.
  useEffect(() => {
    setUnanchoredComments((current) => {
      if (current.size === 0) return current;
      const waiting = new Set(records.map((r) => r.id));
      const next = new Set([...current].filter((id) => waiting.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [records]);
  /** A message comment's row in the reply box's list: "Claude Code's message, 2:58 PM"; on the person's own, "Your message, 2:58 PM". */
  const messageCommentName = (record: InboxAnnotationRecord) => {
    const message = thread.messages.find((m) => m.id === record.message_id);
    if (message?.author.kind === 'person' && !inboxNoteAuthor(message)) return `${OWN_MESSAGE_COMMENT_ROW} ${whenTime(record.message?.at ?? message.created_at)}`;
    const who = message ? authors.nameOf(message) : 'Agent';
    return `${who}'s message, ${whenTime(record.message?.at ?? message?.created_at ?? '')}`;
  };
  const addMessageComment = async (messageId: string, annotation: Annotation): Promise<boolean> => {
    if (editUnsaved(annotation.id, annotation)) return true;
    const message = thread.messages.find((m) => m.id === messageId);
    // A native diagram's editor keeps the words and explains the refusal.
    if (!message || annotation.diagramAnchor?.family === 'plannotator-diagram') {
      saveRecord((await inboxApi.saveMessageAnnotation(messageId, annotation)).annotation);
      return true;
    }
    const refused = await saveMessageComment(thread.thread_id, message, annotation, records.find((r) => r.id === annotation.id)?.updated_at ?? null);
    if (!refused) return true;
    // Offer Update when a linked Inbox predates message deletions (approval "inbox-toolbar-delete").
    const home = machineOf(messageId) ?? machineOf(thread.thread_id);
    if (home !== null && annotation.type === AnnotationType.DELETION && refused.cause.status === 422 && machine?.message_deletions !== true) {
      const line = `${machine?.name ?? 'That machine'} needs an update to delete words`;
      setError(line);
      setErrorUpdate({ for: line, machine: home });
    } else sayUnsaved(refused, footHeld.say);
    return refused.kept !== null;
  };
  /** Something here takes annotations: an attached file, or a guided review's diffs. */
  const takesAnnotations = allFiles.length > 0 || records.length > 0 || thread.messages.some((m) => m.guide);
  /**
   * The open file is full screen (approval "inbox-one-fullscreen"): it fills
   * the window under one floating toolbar, which always starts showing (the
   * Inbox does not follow plan review's shared hide-tools choice). A step
   * keeps it.
   */
  // The view rides the address (`view=full|side`; fileView.ts): a link without it opens by the remembered choice, else by kind.
  const fileAttachment = file ? (allFiles.find((a) => a.id === file.id) ?? null) : null;
  const viewOf = (narrow: boolean) =>
    file ? fileViewFor(fileAttachment ?? carriedFile(thread.messages, file.id) ?? { kind: 'file' }, { address: parseFileView(file.view) ?? (coordinatorChat || coordinatorWorker ? 'side' : null), choice: readFileViewChoice(), narrow }) : 'side';
  /** The view the file is in, as the address carries it (a phone's or a stacked window's room left out). */
  const full = viewOf(false) === 'full';
  /** What the window shows: full screen also wherever there is no room for the file beside the thread. */
  const shownFull = viewOf(phone || fileStacked) === 'full';
  /** The view the open file is in, carried by every route change that keeps the frame (a step, a version, a linked page). */
  const currentView: FileView = full ? 'full' : 'side';
  const fileRef = useRef(file);
  fileRef.current = file;
  const fullRef = useRef(full);
  fullRef.current = full;
  /**
   * Switch the open file's view (Escape's last rung, ×, Write the reply: never saved). Into full screen from beside
   * the thread is a new history entry and back out of it the browser's Back (fullScreenOrigin.ts), so Back and ×
   * agree; the view already shown, or `in-place` (Undo of a swap in place), only writes it into the address.
   */
  const setFull = (next: boolean, how: 'pick' | 'exit' | 'in-place' = 'pick') => {
    const current = fileRef.current;
    if (!current) return;
    const view: FileView = next ? 'full' : 'side';
    if (how === 'in-place' || next === fullRef.current) onOpenFile({ ...current, view }, { replace: true });
    else onOpenFile({ ...current, view }, { move: next ? 'switch-full' : how === 'exit' ? 'exit-full' : 'show-side' });
  };
  /**
   * The person picked a view with a button: it applies now and to every
   * file opened next. A phone or a stacked window has no such button and
   * saves nothing. `next` is the view on screen when the person pressed the
   * switch's pressed half (it saves the choice, the frame stays). When the
   * remembered choice changes, the window's toast says so once, with Undo:
   * the old choice back and, if the press moved this file and it is still
   * the one open, its old view; another file open by then keeps its frame.
   */
  const pickView = (next: FileView) => {
    const pickedOn = fileRef.current?.id ?? null;
    const viewBefore = currentView;
    // Side by side picked in a full screen opened from the thread swaps it in place: so does its Undo, and × then closes the file again.
    const undoInPlace = viewBefore === 'full' && !fullFromSide;
    setFull(next === 'full');
    if (phone || fileStacked || coordinatorChat || coordinatorWorker) return;
    const before = readFileViewChoice();
    writeFileViewChoice(next);
    if (before === next) return;
    const lead = next === 'side' ? 'Files open side by side now' : 'Files open full screen now';
    const detail = next === 'side' ? 'until you choose Full screen' : 'until you choose Side by side';
    onToast?.({
      icon: 'check',
      lead,
      detail,
      speech: `${lead}, ${detail}.`,
      onUndo: () => {
        writeFileViewChoice(before);
        if (viewBefore !== next && pickedOn !== null && fileRef.current?.id === pickedOn) setFull(viewBefore === 'full', undoInPlace ? 'in-place' : 'pick');
      },
    });
  };
  /** Bumped when the person opens a file, so focus moves into its pane. */
  const [paneFocus, setPaneFocus] = useState(0);
  const paneRef = useRef<AttachmentPaneHandle>(null);
  /** An HTML page opened by a link that named a query or fragment (`mock.html?variant=2`): the page opens with it. */
  const [pageStart, setPageStart] = useState<PageStart | null>(null);
  /**
   * The thread's artifacts (artifacts.ts): one list, read by the Artifacts view
   * (newest first) and by the viewer's stepping and its peek (thread order, the
   * guided reviews left out: they open their own reader).
   */
  const artifactList = useMemo(() => threadArtifacts(thread.messages, attachments, inlineImages, authors.sharedName), [thread.messages, attachments, inlineImages, authors.sharedName]);
  /** Every file of the thread in thread order: what the pane steps through, and what its pill's sheet lists. */
  const steps = useMemo(() => stepsOf(artifactList), [artifactList]);
  const namedSet = useMemo(() => optionSetOf(thread.messages, steps, file?.set ?? null), [thread.messages, steps, file?.set]);
  /** The choice on screen (the address's `@<choice>`; a link without one: the first choice that shows the file). */
  const option = namedSet && file ? optionOf(namedSet, file.id, parseOptionSetId(file.set)?.choice ?? null) : null;
  const optionSet = option ? namedSet : null;
  /**
   * The set a file opened from the pane keeps: the one on screen when the file is one of its choices. `at`: its
   * place in the set when the pane stepped there, so a picture two choices share opens as the next choice.
   */
  const setFor = (attachmentId: string, at: number | null = null): string | null => {
    if (!optionSet) return null;
    const found = optionOf(optionSet, attachmentId, at === null ? null : (optionSet.choices[at]?.choice ?? null));
    return found ? optionSetAddress(optionSet, found.choice.choice) : null;
  };
  const openOptionSet = optionSetOpener(thread.messages, steps, (image, set) => openFromMessage(image, null, undefined, set));
  /** The Artifacts view swaps the thread's body for the grid (the messages never change). */
  const artifactsOn = artifactsRoute;
  // The thread's web links (threadLinks.ts). With none, nothing here changes: the same button, the same view.
  const refHost = useDefaultRefHost();
  const linkList = useMemo(() => threadLinks(thread.messages, refRepos.repoOf, refHost), [thread.messages, refRepos, refHost]);
  /** Links and no artifacts: the button opens on them, its count theirs. */
  const linksOnly = !coordinatorArtifacts && linkList.count > 0 && files !== null && artifactList.length === 0;
  const linksOn = !coordinatorArtifacts && artifactsOn && linkList.count > 0 && (linksRoute || linksOnly);
  // A coordinator's chat: every artifact of the chat and its threads (coordinator/CoordinatorArtifacts.tsx).
  const artifactCount = coordinatorArtifacts ? (coordinatorArtifacts.count ?? 0) : artifactList.length;
  const artifactsButton = onArtifacts !== undefined && (coordinatorChat
    ? !!coordinatorArtifacts && ((coordinatorArtifacts.count ?? 0) > 0 || artifactsOn)
    : (files !== null && artifactList.length + linkList.count > 0) || artifactsOn);
  const artifactsButtonRef = useRef<HTMLButtonElement>(null);
  const artifactsHeadingRef = useRef<HTMLHeadingElement>(null);
  const linksHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusArtifact = useRef<((key: string) => void) | null>(null);
  /** The tile last opened from the grid: focus comes back to it when its file or guide closes. */
  const artifactOpened = useRef<string | null>(null);
  const openFile = (attachment: Pick<InboxAttachmentState, 'id' | 'kind' | 'ref'>, version: 'current' | 'sent' = 'current', focus: string | null = null, view: FileView | null = null, set: string | null = null) => {
    // A tile's ⋯ names a view for this file alone. The file already open keeps the view it is in (a comment
    // card in the reply box, its tile again: a one-off view from the ⋯ stays). Else the remembered choice,
    // else today's rule (fileView.ts).
    const kept = file && file.id === attachment.id ? currentView : null;
    // A coordinator's files open as tabs; a picture in a message's text opens as in any thread.
    const opening = view ?? kept ?? ((coordinatorChat || coordinatorWorker) && !inlineImages.some((i) => i.id === attachment.id) ? 'side' : openingView(attachment));
    // Full screen over a file beside the thread: its × and Escape come back beside the thread (fullScreenOrigin.ts).
    const overSide = file !== null && !shownFull && opening === 'full';
    onOpenFile({ id: attachment.id, version, focus, view: opening, set }, overSide ? { move: 'open-full' } : undefined);
  };
  const { pressAttachment, openFileRef } = messageFilePress(paneRef, file, allFiles, filePress, onOpenNamedFile);
  /** A tile, or a link in a message: the file as it is now, focus in its pane (a typed comment in the open file waits as its draft). */
  /** `set`: a question's picture choices the viewer then steps through (optionSets.ts); absent: the choices of the open question that shows this file (openChoiceSetOf), else every file of the thread. */
  /** `version`: the version the agent sent (a file the person's reply names, commented at that version, or moved since). */
  const openFromMessage = (attachment: Pick<InboxAttachmentState, 'id' | 'kind' | 'ref'> & { name?: string }, view: FileView | null = null, opening?: () => void, set: string | null = null, version: 'current' | 'sent' = 'current') => {
    pressAttachment(attachment, view, () => {
      opening?.();
      openFile(attachment, inboxViewKind(attachment.kind, attachment.name ?? '') === 'plannotator-diagram' ? 'sent' : version, null, view, set ?? openChoiceSetOf(thread.messages, steps, attachment.id));
      setPaneFocus((n) => n + 1);
    });
  };
  /** A file the person's sent reply names (its feedback heading): beside the thread, at the version the comments were on. */
  const openFromReply = (attachment: InboxAttachmentState, version: 'current' | 'sent') => openFromMessage(attachment, null, undefined, null, version);
  /** A comment made a file a message names one of its attachments (or it already was one): that attachment opens in its place. */
  const openAttachedRef = async (id: string, focus: string | null) => {
    await reloadFiles();
    void onChanged();
    onOpenFile({ id, version: 'current', focus, view: null }, { replace: true });
  };
  const openRecord = (record: InboxAnnotationRecord) => {
    // A comment on a guided review's diff: open that guide.
    if (record.guide) {
      onOpenGuide(record.message_id);
      return;
    }
    // A comment on a message's text: that message, its passage brought into view and rung.
    if (record.message) {
      // A place held after a file must not pull the thread back over the passage (show() scrolls inside rAF).
      stopHold();
      const show = () => {
        stopHold();
        const inMessage = `[data-message-id="${CSS.escape(record.message_id)}"]`;
        const id = CSS.escape(record.id);
        const mark = bodyRef.current?.querySelector<HTMLElement>(`${inMessage} [data-bind-id="${id}"], ${inMessage} [data-highlight-id="${id}"], ${inMessage} [data-diagram-badge="${id}"], ${inMessage} [data-html-embed-comments~="${id}"]`);
        // A comment on a diagram part (or an element of a live html block): the diagram (block) is rung, and its own selection brings the part into view.
        const onDiagram = annotationOf(record).diagramAnchor != null || annotationOf(record).htmlBlockAnchor != null;
        const target = mark?.closest<HTMLElement>('[data-diagram-block]') ?? mark ?? articleOf(record.message_id);
        if (!target) return;
        target.scrollIntoView?.({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        target.classList.remove('ib-q-target-out');
        target.classList.add('ib-q-target');
        if (onDiagram) setRevealedComment(record.id);
        setTimeout(() => {
          target.classList.add('ib-q-target-out');
          target.classList.remove('ib-q-target');
          if (onDiagram) setRevealedComment((current) => (current === record.id ? null : current));
          setTimeout(() => target.classList.remove('ib-q-target-out'), 700);
        }, 1400);
      };
      if (unfold(record.message_id)) requestAnimationFrame(() => requestAnimationFrame(show));
      else show();
      return;
    }
    const attachment = allFiles.find((a) => a.id === record.attachment_id);
    if (!attachment) return;
    const go = () => openFile(attachment, record.version === 'current' ? 'current' : 'sent', record.id, null, setFor(attachment.id) ?? openChoiceSetOf(thread.messages, steps, attachment.id));
    // Another file than the one open: a typed comment in the open file waits as its draft.
    if (paneRef.current && file && file.id !== attachment.id) paneRef.current.leave(attachment.name, go);
    else go();
  };
  const countsByPath = useMemo(() => fileCommentCounts(fileRecords), [fileRecords]);
  const editRecord = async (record: InboxAnnotationRecord, text: string) => {
    if (editUnsaved(record.id, { text })) return;
    if (!record.guide && !record.live) return saveEdit(record, text);
    try {
      const next = { ...annotationOf(record), text };
      const result = record.live
        ? await inboxApi.saveLiveAnnotation(thread.thread_id, record.live.site_id, next)
        : await inboxApi.saveGuideAnnotation(record.message_id, next);
      saveRecord(result.annotation);
    } catch (cause) {
      footHeld.say(cause, 'The comment was not saved.');
    }
  };
  const removeRecord = async (record: InboxAnnotationRecord) => {
    try {
      if ((await (removeUnsaved(record.id) ?? removeComment(record.id))) === false) setError('The comment was not removed.');
    } catch (cause) {
      footHeld.say(cause, 'The comment was not removed.');
    }
  };
  /** The list of comments: open or not, one state for its four ways in (reply box, foot, highlights, full-screen card). */
  const [commentsList, setCommentsList] = useState<CommentsListAt | null>(null);
  const [commentEdit, setCommentEdit] = useState<CommentEdit | null>(null);
  const openListAt = (id: string | null, card?: boolean) => {
    if (id === null) setCommentsList(null);
    else if (listHome && records.some((record) => record.id === id)) setCommentsList((open) => ({ at: id, press: (open?.press ?? 0) + 1, card }));
  };
  const commentsListProps: AnnotationsListProps = {
    records,
    attachments: allFiles,
    onEdit: editRecord,
    onRemove: removeRecord,
    onOpen: openRecord,
    messageName: messageCommentName,
    unanchored: unanchoredComments,
    editing: commentEdit,
    onEditing: setCommentEdit,
  };
  /** The annotations as Plannotator's feedback text: each file version's text read now, so line numbers are what the person read. */
  const buildFeedback = async (pending: readonly InboxAnnotationRecord[]): Promise<string> => {
    const texts = await readFeedbackTexts(pending, allFiles);
    return attachmentFeedback(pending, allFiles, texts, thread.project.root, {
      personMessageIds,
      // A comment on a question's words names the question and the choice (approval "inbox-annotate-own-and-questions").
      messageBodies: new Map(thread.messages.map((m) => [m.id, m.body])),
      // A comment that tags agents is marked in the export (approval "inbox-tag-agents").
      tagNames: (ids) => ids.map((id) => tagOpts.find((o) => o.id === id)?.label ?? 'an agent'),
      // A comment on a question's prototype is filed under the option it shows (approval "inbox-question-tradeoffs").
      prototypeNames: prototypeNames(thread.messages, thread.project.root),
      all: records,
    });
  };

  /** The thread the reply box's files belong to (a file still uploading as the thread changes joins its draft). */
  const filesFor = useRef(thread.thread_id);
  useEffect(() => {
    // Another thread: nothing of the last one carries over. Its files are in its draft already; one still
    // uploading joins it once in (a thread whose draft is not kept, on an older linked machine: it stops).
    const previous = filesFor.current;
    filesFor.current = thread.thread_id;
    if (previous !== thread.thread_id && keepsReplyDraft(previous)) landLater(previous, replyFiles.detach());
    setPending(new Map());
    setBox({ open: false, text: '' });
    ownedFor.current = null;
    replyFiles.reset();
    setError(sendErrors.get(thread.thread_id) ?? null);
    sendErrors.delete(thread.thread_id);
    setNewMessage(null);
    setStale([]);
    setGuard(false);
    setRoute(CLOSED_ROUTE);
    setSkipArmed(null);
    returnPlace.forget();
    // A Send given up with no answer may still land: its keys stay with its words (`late`, across a reload too), so Send again is that reply.
    lateKeysOf(thread.thread_id, () => threadRef.current.thread_id === thread.thread_id && !threadSends.blocked(), (late) => ([sendKeys.current, sendContents.current] = [late?.keys ?? null, late?.contents ?? null]), () => setRestored((n) => n + 1));
    revisions.current.clear();
    savedQuestions.current.clear();
    lastAnswers.current.clear();
  }, [thread.thread_id]);

  // The "↓ N new" pill while new messages the person has not seen are below
  // the view (its count: those messages, never everything new this visit).
  // `pill` here is only whether the pill shows; its count changes on most scroll steps past new messages, so it
  // lives in `pillCount`, which only the pill reads: a scroll redraws the pill, never every message of the thread.
  const [chrome, setChrome] = useState<{ pill: boolean; back: 'up' | 'down' | null }>({ pill: false, back: null });
  const [pillCount] = useState(createCountStore);
  /** The new messages the person has had on screen this visit (newBelow), and which can count (thread/pillWatch.ts). */
  const { passedIds, watch: pillWatch } = usePassedNew(thread.thread_id);
  /** Whether what is on screen now counts as shown: the tab visible and nothing over the thread. */
  const showingRef = useRef(true);
  const updateChrome = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const shown = showingRef.current && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
    const { count, back } = returnPlace.pill(body, newBelow(body, passedIds(), shown, pillWatch.current), pillWatch.current);
    pillCount.set(count);
    setChrome((current) => (current.pill === (count > 0 || back !== null) && current.back === back ? current : { pill: count > 0 || back !== null, back }));
  }, [passedIds, pillCount, pillWatch, returnPlace.pill]);

  // ── Seen on sight (design record "inbox-new-in-open-thread", variant A) ──
  // An agent message that arrives while the thread is open counts as seen once
  // its first lines have been on screen for a second, the window in front and
  // nothing over the thread; the window then records the look up to it.
  /** Arrivals the person has seen this visit (kept for the visit: the pill leaves them out). */
  const [sighted, setSighted] = useState<{ threadId: string; ids: ReadonlySet<string> }>(() => ({ threadId: thread.thread_id, ids: new Set() }));
  const sightedIds: ReadonlySet<string> = sighted.threadId === thread.thread_id ? sighted.ids : NO_IDS;
  const arrivals = useMemo(() => (onSeen ? unseenArrivals(thread.messages, seenThrough) : []), [onSeen, thread.messages, seenThrough]);
  /** The arrivals still to be seen (and those seen whose look is not recorded yet): the pill counts these first. */
  const arrivalIds = useMemo(() => new Set(arrivals.map((m) => m.id)), [arrivals]);
  useWatchNew(pillWatch, arrivalIds, showNew ? fresh : NO_IDS, arms.element);
  const candidates = arrivals.filter((m) => !sightedIds.has(m.id) && !fold.folded.has(m.id) && !hiddenNow.has(m.id) && !openAll.waits(m.id)).map((m) => m.id);
  /** A file over the thread: full screen, or where it cannot sit beside it (a phone, a stacked window). */
  const fileCovers = file !== null && shownFull;
  const arrivalsRef = useRef(arrivals);
  arrivalsRef.current = arrivals;
  const sightedRef = useRef(sightedIds);
  sightedRef.current = sightedIds;
  const sawOne = useCallback(
    (id: string) => {
      if (sightedRef.current.has(id)) return;
      const ids = new Set(sightedRef.current).add(id);
      sightedRef.current = ids;
      // A transition: on a long thread the redraw this costs runs in slices between frames, not as one long task
      // while the person scrolls. `data-sighted` draws nothing; only newBelow and the dwell read it.
      startTransition(() => setSighted({ threadId: thread.thread_id, ids }));
      // The look goes as far as every arrival up to it was seen, never past one that was not.
      const through = lookThrough(arrivalsRef.current, ids);
      if (through !== null) onSeen?.(through);
    },
    [onSeen, thread.thread_id],
  );
  // On a phone the pill sits in the foot and covers none of the thread.
  useSeenOnSight({ bodyRef, element: arms.element, candidates, covered: covered || fileCovers || artifactsOn || questionsOnly.on, pill: chrome.pill && !phone, onSeen: sawOne });
  // The Artifacts view in the messages' place covers them: none of the thread's keys act under it.
  const paneCovered = covered || fileCovers || artifactsOn;
  showingRef.current = !paneCovered;
  // The status and Cancel go under the cover with the box (the pane stays mounted): a recording is cancelled and a take waiting for its final words lands.
  useEffect(() => {
    if (paneCovered) coverVoice(voice.session);
  }, [paneCovered, voice.session]);
  const reportArrivals = useScreenReport({
    threadId: thread.thread_id, covered: paneCovered, messagesHidden: questionsOnly.on, onChange: onScreenChange,
    body: () => bodyRef.current, articleOf, atEnd: () => stillAtEnd(bodyRef.current, endRef.current),
  });

  // The Artifacts view: opening it moves focus to its heading, leaving it returns focus to the Artifacts
  // button (the messages keep the scroll they had: keptScroll.ts). Only on a change in this
  // pane, never on the first draw (a reload or a link lands where the window puts focus).
  useKeptScroll(bodyRef, artifactsOn || questionsOnly.on || (coordinatorChat && (parked || (file !== null && shownFull))), thread.thread_id);
  const artifactsWas = useRef(artifactsOn);
  useLayoutEffect(() => {
    if (artifactsWas.current === artifactsOn) return;
    artifactsWas.current = artifactsOn;
    if (artifactsOn) {
      (linksOn ? linksHeadingRef : artifactsHeadingRef).current?.focus({ preventScroll: true });
      return;
    }
    const button = artifactsButtonRef.current;
    if (button) button.focus();
    else sectionRef.current?.querySelector<HTMLElement>('.ib-subject')?.focus({ preventScroll: true });
  }, [artifactsOn]);
  // ── Your place in the thread, around a file (threadPlace.ts) ──
  // Beside a file the thread is a narrow column, under a full-screen file it is covered, and on a phone or a
  // stacked window it is display:none (WebKit then forgets its scrollTop). Each time that changes, the place
  // on screen is read and put back once the new layout is laid out: the tile or image the person opened at the
  // same distance from the top, else the first thing that was in view. A hidden layout keeps the place it was
  // given, so closing the file brings the thread back where it was. Never the open-time landing (the New
  // divider): that runs once per thread.
  const placeKey = placeLayoutKey({ thread: thread.thread_id, file: fileCovers ? 'covered' : file ? 'side' : 'none', grid: artifactsOn, guide: covered });
  /** The last tile, image or link a click or key in the thread was aimed at, and whether it came from the keyboard. */
  const lastOpener = useRef<{ el: HTMLElement; keyboard: boolean; at: number } | null>(null);
  /** What had focus in the thread when a key (O) opened a file: it has focus again when the file closes. */
  const keyOpener = useRef<{ el: HTMLElement; message: string | null } | null>(null);
  /** The file open last: its tile takes focus when the file closes and focus would be lost. */
  const lastFileId = useRef<string | null>(null);
  if (file) lastFileId.current = file.id;
  /** The tile or image the open file was opened from by keyboard: focus goes back to it when the file closes. */
  const returnFocus = useRef<{ el: HTMLElement; selector: string | null } | null>(null);
  /**
   * `saved`: the place to put back. `placedTop`: the scrollTop it was put back at; a scroll elsewhere (the person,
   * `n`, a jump to a card) means the place on screen is the one to read next time, else `saved` is kept as it
   * was (beside a file the thread is narrower and taller, and reading it there would lose what a clamp cost).
   */
  const place = useRef<{ committed: string; read: string | null; saved: ThreadPlace | null; placedTop: number | null }>({ committed: placeKey, read: null, saved: null, placedTop: null });
  // Read in render, not in an effect: by the time any effect runs React has committed the new layout (the
  // thread already narrowed, hidden or uncovered), so the old place can no longer be measured.
  if (place.current.committed !== placeKey && place.current.read !== placeKey) {
    place.current.read = placeKey;
    const was = parsePlaceLayout(place.current.committed);
    const body = bodyRef.current;
    const sameThread = was.thread === thread.thread_id;
    // The opener counts only when it opens the file that is opening now (not a button pressed a moment ago).
    const recent = lastOpener.current && performance.now() - lastOpener.current.at < 2000 ? lastOpener.current : null;
    const opener = sameThread && was.file === 'none' && file && recent && opensFile(recent.el, file.id) ? recent : null;
    stopHold();
    const untouched = was.file !== 'none' && place.current.saved !== null && place.current.placedTop !== null && body !== null && Math.abs(body.scrollTop - place.current.placedTop) <= 1;
    if (!sameThread) place.current.saved = null;
    else if (placeShown(was) && body && !untouched) {
      place.current.saved = capturePlace(body, opener?.el ?? null);
      place.current.placedTop = null;
    }
    // A file opening from the messages on screen: remember what opened it by keyboard, for focus on the way back.
    if (sameThread && was.file === 'none' && file && placeShown(was)) returnFocus.current = opener?.keyboard ? { el: opener.el, selector: placeSelector(opener.el) } : null;
    // A file opened from its tile or image is no longer O's: focus goes back to that opener instead.
    if (opener) keyOpener.current = null;
  }
  useLayoutEffect(() => {
    const was = parsePlaceLayout(place.current.committed);
    place.current.committed = placeKey;
    place.current.read = null;
    const now = parsePlaceLayout(placeKey);
    if (placeLayoutKey(was) === placeKey) return;
    const body = bodyRef.current;
    // The file closed: whatever focus it is owed is settled here (the Artifacts grid gives focus back itself).
    const focusBack = now.file === 'none' && was.file !== 'none' ? returnFocus.current : null;
    if (now.file === 'none') returnFocus.current = null;
    if (!body || !placeShown(now)) return;
    const saved = place.current.saved;
    const placed = () => {
      place.current.placedTop = body.scrollTop;
    };
    // A file opening beside the thread moves the thread only when what was opened would leave the view: the
    // narrower column keeps what the person sees above it (the message's head row) where it can.
    if (saved && now.file === 'side' && was.file === 'none' && placeInView(body, saved)) placed();
    else if (saved && restorePlace(body, saved)) {
      placed();
      stopHold();
      holdRef.current = holdPlace(body, saved, placed, undefined, sectionRef.current ?? body);
    }
    const lost = () => {
      const active = document.activeElement;
      return !active || active === document.body || !active.isConnected;
    };
    // O remembers where focus was in the thread (keyOpener). Only a close the address agrees with uses it: a layout
    // that passes through "no file" while a file steps or changes view keeps it.
    const closing = now.file === 'none' && was.file !== 'none';
    const closed = closing && !/[#&]file=/.test(window.location.hash);
    const opener = closed ? keyOpener.current : null;
    // Back closing the file keeps what O remembered, for Forward opening it again; any other close forgets it.
    if (closed && !traversedJustNow()) keyOpener.current = null;
    // A message head drawn again while the file was open (it folded or unfolded) is found by its message.
    const keyBack =
      opener && opener.el.isConnected && body.contains(opener.el)
        ? opener.el
        : opener?.message
          ? body.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(opener.message)}"] [data-fold-head]`)
          : null;
    // Opened by O from a place in the thread: back to that place, the thread where it was.
    if (keyBack && lastInput() === 'keyboard' && lost()) keyBack.focus({ preventScroll: true });
    // Focus back on what opened the file by keyboard, if nothing else has it.
    if (focusBack && lost()) {
      const target = focusBack.el.isConnected && body.contains(focusBack.el) ? focusBack.el : focusBack.selector ? body.querySelector<HTMLElement>(focusBack.selector) : null;
      target?.focus({ preventScroll: true });
    }
    // A file closed with the pane holding focus (Escape, ×) and nothing above took it: focus is never left on the
    // page. After a pointer close nothing takes focus: a ring on a tile the person never chose.
    if (closing && lastInput() === 'keyboard' && lost()) {
      // The thread keeps its place (restorePlace above), so focus goes to something the person can see: the
      // file's tile, else the head of the message it came in, else the first message head in view, and only
      // then the subject. Nothing scrolls for it.
      const view = body.getBoundingClientRect();
      const seen = (el: HTMLElement | null | undefined): el is HTMLElement => {
        if (!el || el.tabIndex < 0) return false;
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.bottom > view.top && r.top < view.bottom;
      };
      const id = lastFileId.current;
      const tiles = id ? [...body.querySelectorAll<HTMLElement>(`[data-attachment-id="${CSS.escape(id)}"]`)] : [];
      const tile = tiles.find(seen);
      const head = tiles[0]?.closest('[data-message-article]')?.querySelector<HTMLElement>('[data-fold-head]');
      const target = tile ?? (seen(head) ? head : [...body.querySelectorAll<HTMLElement>('[data-fold-head]')].find(seen)) ?? sectionRef.current?.querySelector<HTMLElement>('.ib-subject');
      target?.focus({ preventScroll: true });
    }
    // Only the layout matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onClick = (event: MouseEvent) => {
      const el = openerOf(event.target, body);
      lastOpener.current = el ? { el, keyboard: event.detail === 0, at: performance.now() } : null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const el = openerOf(event.target, body);
      lastOpener.current = el ? { el, keyboard: true, at: performance.now() } : null;
    };
    body.addEventListener('click', onClick, true);
    body.addEventListener('keydown', onKey, true);
    return () => {
      body.removeEventListener('click', onClick, true);
      body.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // A file or a guided review opened from the grid closes: focus back on its tile, unless something took it.
  const gridCovered = file !== null || covered;
  const gridCoveredWas = useRef(gridCovered);
  // A step in the viewer moves on to another file: focus comes back to the tile of the file last open.
  if (file && artifactOpened.current && !artifactOpened.current.startsWith('guide:')) {
    const open = artifactOfFile(artifactList, file.id);
    artifactOpened.current = open ? artifactKey(open) : file.id;
  }
  useEffect(() => {
    const was = gridCoveredWas.current;
    gridCoveredWas.current = gridCovered;
    if (!was || gridCovered || !artifactsOn) return;
    const key = artifactOpened.current;
    if (!key) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      focusArtifact.current?.(key);
    });
    return () => cancelAnimationFrame(frame);
  }, [gridCovered, artifactsOn]);

  // Agent arrivals are announced and enter with their first lines in view when the reader is at the end.
  const known = useRef<{ threadId: string; ids: Set<string> } | null>(null);
  const endRef = useRef<number | null>(null);
  const atEndBefore = useMemo(() => stillAtEnd(bodyRef.current, endRef.current), [thread.messages]);
  const openedOn = useRef<{ threadId: string; ids: ReadonlySet<string> } | null>(null);
  if (openedOn.current?.threadId !== thread.thread_id) openedOn.current = { threadId: thread.thread_id, ids: new Set(thread.messages.map((m) => m.id)) };
  const { ids: openedIds } = openedOn.current;
  const arrivedIds = useMemo(() => new Set(thread.messages.filter((m) => m.author.kind === 'agent' && !openedIds.has(m.id)).map((m) => m.id)), [thread.messages, openedIds]);
  useLayoutEffect(() => {
    const ids = thread.messages.map((m) => m.id);
    const before = known.current;
    known.current = { threadId: thread.thread_id, ids: new Set(ids) };
    if (!before || before.threadId !== thread.thread_id) return;
    const added = thread.messages.filter((m) => m.author.kind === 'agent' && !before.ids.has(m.id));
    if (added.length === 0) return;
    const first = added[0]!;
    reportArrivals(added, atEndBefore);
    // Its questions come in records of their own, which can be drawn after it: its text says at once that it asks.
    const asks = added.some((m) => (m.questions ? m.questions.some((q) => q.state === 'open') : parseInboxQuestionBlocks(m.body).length > 0));
    announce(
      added.length === 1 ? `New message from ${authors.nameOf(first)}${asks ? ', with a question' : ''}` : `${added.length} new messages${asks ? ', with a question' : ''}`,
    );
    // Room a fold step borrowed keeps only its part still in view under the arrival, so following it ends on the thread, not in blank.
    shrinkRoom();
    const body = bodyRef.current;
    const article = articleOf(first.id);
    if (!body || !article || followEnd.arrived(article) || !atEndBefore) return;
    const by = followBy(measureFirstLines(article), shownFeed(body));
    if (by > 0) {
      stopHold();
      body.scrollBy?.({ top: by, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
    // `announce` and `articleOf` are this render's; only a new thread payload matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const trackEnd = () => (markUnder(headRef.current, body), void (endRef.current = endHere(body)));
    trackEnd();
    // A shorter view (the reply box opening, a smaller window) trims a fold step's borrowed room to what is
    // still in view, so the person can never scroll down into it.
    const resize = () => {
      shrinkRoom();
      updateChrome();
      markUnder(headRef.current, body);
    };
    body.addEventListener('scroll', trackEnd, { passive: true });
    body.addEventListener('scroll', updateChrome, { passive: true });
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', updateChrome);
    // The thread's own box changes without a scroll or a window resize when the foot grows (the reply box, the stale
    // guard, the New-message composer) or a file opens beside it.
    const follow = coordinatorChat ? null : footFollower(body, () => endRef.current);
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => (follow?.(), resize())) : null;
    resized?.observe(body);
    return () => {
      body.removeEventListener('scroll', trackEnd);
      body.removeEventListener('scroll', updateChrome);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', updateChrome);
      resized?.disconnect();
    };
  }, [updateChrome, shrinkRoom, coordinatorChat]);

  // The room a step borrowed shrinks on every scroll; a new thread starts without it.
  useEffect(() => {
    const body = bodyRef.current;
    if (roomRef.current) roomRef.current.style.height = '0px';
    if (!body) return;
    body.addEventListener('scroll', shrinkRoom, { passive: true });
    return () => body.removeEventListener('scroll', shrinkRoom);
  }, [thread.thread_id, shrinkRoom]);

  useOpeningPlace(bodyRef, thread.thread_id, foldState, phone);
  useLayoutEffect(() => {
    if (bodyRef.current && coordinatorChat) return history.current?.watch(bodyRef.current);
  }, [coordinatorChat, thread.thread_id]);

  // After a fold or an open: the message the person acted on stays where it
  // was, and keeps focus. Then the header subject and the pill follow. Only
  // when the fold, the thread or the file beside it changed (never on a keystroke in the reply box).
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const body = bodyRef.current;
    if (anchor && body) {
      followEnd.pressed();
      const article = anchor.id ? articleOf(anchor.id) : null;
      if (article) {
        body.scrollTop += article.getBoundingClientRect().top - anchor.top;
        const room = roomRef.current; // A step of the middle fold: when the thread below is too short to scroll that far, borrow the room it lacks.
        const short = Math.ceil(article.getBoundingClientRect().top - anchor.top);
        if (anchor.room && room && short > 1) {
          room.style.height = `${room.offsetHeight + short}px`;
          body.scrollTop += article.getBoundingClientRect().top - anchor.top;
        }
        const under = anchor.room && capturePlace(body, article); // What came in changes height as it settles (a card, a picture's fit): the message under it is held meanwhile.
        if (under) holdRef.current = holdPlace(body, under, undefined, undefined, sectionRef.current ?? body);
        // A long message folded from below its top: bring its line into view.
        if (anchor.folding && article.getBoundingClientRect().top < body.getBoundingClientRect().top) article.scrollIntoView?.({ block: 'start' });
      }
      const focus = anchor.focus ? headOf(anchor.focus) : null;
      if (focus) {
        focus.focus({ preventScroll: true });
        const r = focus.getBoundingClientRect();
        const b = body.getBoundingClientRect();
        // After a fold step the message under it stays: only with none there is the focus brought into view.
        const out = anchor.room ? !article && (r.bottom <= b.top || r.top >= b.bottom) : r.top < b.top + 8 || r.bottom > b.bottom - 8;
        if (out) focus.scrollIntoView?.({ block: 'nearest' });
      }
    }
    // Whatever changed (an arrival, a send, a fold), borrowed room keeps only its part in view.
    if (!anchor?.room) shrinkRoom();
    updateChrome();
  }, [foldState, openAll.opening, thread, file?.id, updateChrome, sighted, paneCovered, shrinkRoom, returnPlace.here]);

  /**
   * n goes to the first new message (at the divider); the pill to what it
   * counts (newBelow): the first arrival not yet seen below the view, else
   * the first message new at the open below it, which is the first new one
   * unless the person has read past it. Both forget the place a link saved (no Back after them).
   */
  const jumpNew = useCallback((below = false) => {
    const body = bodyRef.current;
    const first = body?.querySelector<HTMLElement>('[data-message-article][data-new]');
    if (!body || !first) return;
    const target = below ? (newBelow(body, passedIds(), false)[0] ?? first) : first;
    const divider = target === first ? body.querySelector<HTMLElement>('[data-new-divider]') : null;
    returnPlace.forget();
    stopHold();
    drawAway(target.dataset.messageArticle!);
    (divider ?? target).scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target.querySelector<HTMLElement>('[data-fold-head]')?.focus({ preventScroll: true });
  }, [passedIds, returnPlace.forget]);

  // Opened by J / K from inside a thread (App.tsx, threadStep.ts): focus where N puts it, the first
  // new message, else the newest one, once the messages have drawn.
  useEffect(() => {
    const id = thread.thread_id;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!takeArrivalFocus(id)) return;
        const body = bodyRef.current;
        if (body?.querySelector('[data-message-article][data-new]')) return jumpNew();
        const heads = body ? [...body.querySelectorAll<HTMLElement>('[data-fold-head]')] : [];
        const last = heads.at(-1) ?? sectionRef.current?.querySelector<HTMLElement>('.ib-subject');
        last?.focus({ preventScroll: true });
        last?.scrollIntoView?.({ block: 'nearest' });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [thread.thread_id, jumpNew]);

  // The thread's keys (shortcuts/thread.shortcuts.ts; approval "inbox-keyboard-shortcuts"). Shift+J / Shift+K move
  // between messages (and the middle fold; J / K are threads since the swap addendum, App.tsx), n goes to the first new one; R opens the reply box, O the newest file. Enter
  // and Space are the buttons' own. None while typing, composing, under a dialog or menu, with single keys off
  // (guards.ts `bareKeyAllowed`), nor while words selected in a message show their toolbar. Keys aimed at the
  // thread count, and at the open file for R; from the list (the open thread's row for R and O, any row for
  // Shift+J / Shift+K / n: the `readFromList` extra) they reach this thread too. Not while the thread pane covers
  // the thread (threadPane/): a key in it or from the page itself is not the thread's.
  const keyOrigin = (event: KeyboardEvent): 'thread' | 'file' | 'row' | 'list' | null => {
    const target = keyTarget(event);
    if (!target || target === document.body) return paneOverThread(sectionRef.current) ? null : 'thread';
    if (sectionRef.current?.contains(target) && !target.closest('[data-thread-pane]')) return 'thread';
    if (worker && headRef.current?.contains(target)) return 'thread';
    if (coordinatorWorker && target.closest('.ib-co-tabs [role="tab"]')?.getAttribute('data-key') === thread.thread_id) return 'thread';
    if (target.closest('[data-attachment-pane]')) return 'file';
    const row = target.closest('.ib-listcol [data-thread-id]');
    if (row) return row.getAttribute('data-thread-id') === thread.thread_id ? 'row' : 'list';
    if (target.closest('.ib-listcol')) return 'list';
    return null;
  };
  const [openItemsRequest, setOpenItemsRequest] = useState(0);
  // H (approval "inbox-keyboard-keys-2026-11-07", item 3): opens the header ⋯ menu at Snooze's times; it never snoozes by itself.
  const [snoozeRequest, setSnoozeRequest] = useState(0);
  const readKeysOn = !one && !artifactsOn && !questionsOnly.on;
  const readKeyAllowed = (event: KeyboardEvent) => {
    if (!readKeysOn || !bareKeyAllowed(event)) return false;
    const origin = keyOrigin(event);
    return origin === 'thread' || (INBOX_SHORTCUT_EXTRAS.readFromList && !file && (origin === 'row' || origin === 'list'));
  };
  const moveMessage = (step: 1 | -1) => moveMessageFocus(bodyRef.current, step, drawAway);
  /** The Reply button's path, from a key: from a file in full screen, back beside the thread first (the strip's Write a reply). */
  const replyByKey = () => {
    // From a file in full screen, back beside the thread first, even with the box open (the composer opens it behind the file).
    // A file full screen is all a narrow window shows, so this leaves it: an unsaved comment on it waits as its draft.
    if (file && shownFull) (phone || fileStacked ? () => fileToThread(writeReplyFromFile) : writeReplyFromFile)();
    else if (boxAway.shown) focusReplyEnd();
    else openBox();
  };
  /** The file O opens: its tile shows the O keycap. */
  const { newestFile, newestFileId, followed } = useNewestFiles(attachments, artifactList);
  const openNewestByKey = (view: FileView | null = null) => {
    if (!newestFile) {
      announce('No files in this thread.');
      return;
    }
    const active = document.activeElement;
    keyOpener.current =
      !file && active instanceof HTMLElement && bodyRef.current?.contains(active)
        ? { el: active, message: active.matches('[data-fold-head]') ? (active.closest('[data-message-article]')?.getAttribute('data-message-article') ?? null) : null }
        : null;
    openFromMessage(newestFile.attachment, view);
  };
  /**
   * F (approval "inbox-keyboard-shortcuts", temporary: never saved as the view files open in). No file open: the
   * newest one, full screen. Beside the thread: full screen. In full screen: back the way × goes (beside the thread
   * when it came from there, else the file closes), so F twice is where the person started.
   */
  const fullScreenByKey = () => {
    if (!file) return openNewestByKey('full');
    if (!full) {
      setFull(true);
      setPaneFocus((n) => n + 1);
      return;
    }
    paneRef.current?.exitFull();
  };
  useShortcutScope({
    scope: inboxThreadShortcuts,
    handlers: {
      nextMessage: { when: readKeyAllowed, handle: () => moveMessage(1) },
      previousMessage: { when: readKeyAllowed, handle: () => moveMessage(-1) },
      firstNew: { when: readKeyAllowed, handle: () => jumpNew() },
      reply: {
        when: (event) => {
          // Only where the Reply button is (or the box is already open): never where the foot shows something else.
          if (!bareKeyAllowed(event) || !(box.open || sectionRef.current?.querySelector('[data-reply-button]'))) return false;
          const origin = keyOrigin(event);
          return origin === 'thread' || origin === 'row' || origin === 'file';
        },
        handle: replyByKey,
      },
      openNewest: {
        when: (event) => {
          if (!bareKeyAllowed(event) || artifactsOn) return false;
          const origin = keyOrigin(event);
          return origin === 'thread' || origin === 'row';
        },
        handle: questionsOnly.leave(() => openNewestByKey()),
      },
      send: {
        when: (event) => {
          // The foot's Send (the closed foot's, or the open reply box's), from wherever focus is in the thread: the page,
          // a question's field or choice, an action row, a file beside it. The one place this is decided; the reply
          // box's (and compose's) own keydown prevents the default first, so it never doubles here. Not typing-guarded:
          // Mod+Enter is no character, so a field is where it is most needed. A menu, dialog or popover layer keeps its
          // keys (not this thread's list of comments, which a stopped Send opens: the next one goes from it), a link keeps ⌘Enter
          // (open in a tab), a held key sends once (and `send` ignores a second). Never while
          // something covers the thread (a file in full screen, a guide, Artifacts): its Send is not on screen.
          if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || paneCovered) return false;
          // The open-items list is up (focus may not have reached its first row yet): its keys are the menu's.
          if (reaskRef.current?.getAttribute('aria-expanded') === 'true') return false;
          const target = keyTarget(event);
          if (target && ((inOverlay(target) && !target.closest('.ib-pfoot [data-comments-list]')) || target.closest('[role="menu"], [role="listbox"], iframe, a[href]'))) return false;
          const origin = keyOrigin(event);
          if ((origin !== 'thread' && origin !== 'row' && origin !== 'file') || modalOpen()) return false;
          const button = sendRef.current;
          if (button && button.isConnected && !button.disabled && button.getClientRects().length > 0) return true;
          // Typed or picked an instant ago: the Send is drawn once the save has landed. The key waits for it.
          return pending.size > 0 || actionSavesPending();
        },
        // Exactly the click: its guards (stale, route choice, uploads) and its wait for notes and picks still saving.
        handle: () => {
          const ready = (b: HTMLButtonElement | null) => !!b && b.isConnected && !b.disabled && b.getClientRects().length > 0;
          const press = () => {
            sentByChord.current = true;
            sendRef.current!.click();
          };
          if (ready(sendRef.current)) {
            press();
            return;
          }
          // Waits for the saves in flight, then the draw that brings the Send; nothing to send then: nothing happens.
          // The person may have moved on meanwhile (opened the reply box and be typing, a guide or a dialog came up):
          // then the key is spent, never a Send of half-typed words.
          const wasOpen = boxRef.current.open;
          void (async () => {
            await actionSavesSettled();
            // An answer that was not saved says so; the key is spent, never a Send of the older answer.
            if (!(await pickQueue.settled())) {
              pickNotSaved();
              return;
            }
            for (let i = 0; i < 8 && !ready(sendRef.current); i += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            if (boxRef.current.open !== wasOpen || !showingRef.current || modalOpen()) return;
            if (ready(sendRef.current)) press();
          })();
        },
      },
      openItems: {
        when: (event) => {
          // Only where the button shows (nothing open, or the reply box, route choice or stale guard hides it), and not
          // with its list open: then Q is the menu's type-ahead. A key from a file beside the thread is the file's own.
          if (!bareKeyAllowed(event) || paneCovered) return false;
          const origin = keyOrigin(event);
          if (origin !== 'thread' && origin !== 'row') return false;
          const trigger = reaskRef.current;
          return !!trigger && trigger.isConnected && trigger.getAttribute('aria-expanded') !== 'true' && trigger.getClientRects().length > 0;
        },
        handle: () => setOpenItemsRequest((n) => n + 1),
      },
      artifacts: {
        // Shift+O (item 1): the header's Artifacts button, both ways. Only where it shows: not under a file in full
        // screen or a guide, and a key from the file beside the thread is the file's.
        when: (event) => {
          if (!bareKeyAllowed(event) || !artifactsButton || !onArtifacts || covered || fileCovers) return false;
          const origin = keyOrigin(event);
          return origin === 'thread' || origin === 'row';
        },
        handle: () => onArtifacts?.(!artifactsOn),
      },
      snooze: {
        // The clock in the header, where it shows (the Artifacts grid keeps it, except on a phone). A row the keyboard
        // is on takes H itself (InboxList.tsx: its menu).
        when: (event) => {
          if (!bareKeyAllowed(event) || covered || fileCovers) return false;
          const origin = keyOrigin(event);
          if (origin === 'row' || origin === 'list') {
            const target = keyTarget(event);
            if (target?.closest('[data-thread-id]') && keyboardFocused(target)) return false;
          } else if (origin !== 'thread') return false;
          const clock = sectionRef.current?.querySelector<HTMLElement>('[data-thread-more][data-snooze-key]');
          return !!clock && clock.getAttribute('aria-expanded') !== 'true' && clock.getClientRects().length > 0;
        },
        handle: () => setSnoozeRequest((n) => n + 1),
      },
      fullScreen: {
        when: (event) => {
          // A phone or a stacked window shows files full screen only: there is nothing to switch.
          if (!bareKeyAllowed(event) || artifactsOn || phone || fileStacked) return false;
          const origin = keyOrigin(event);
          return origin === 'thread' || origin === 'row' || origin === 'file';
        },
        handle: fullScreenByKey,
      },
    },
  });
  useTileArrows(sectionRef, paneCovered);

  // Another window (or a phone's Send) saved, sent or discarded this thread's draft, or this one did:
  // its copy here follows. A box with no edits since its last save or read takes the new words (or
  // closes when the draft is gone); a box with edits keeps them, and the conflict shows (replyDraft.ts).
  const reloadDraft = replyDraft.reload;
  // The box as it is now: open as of this render (or as a change in this event made it), its words as they are now.
  const liveBox = (open: boolean): { open: boolean; readonly text: string } => ({
    open,
    get text() {
      return replyText.get();
    },
  });
  const boxRef = useRef(liveBox(box.open));
  boxRef.current = liveBox(box.open);
  const hasFilesRef = useRef(false);
  hasFilesRef.current = replyFiles.files.length > 0;
  /** Read the reply draft again: another window (or this one) saved or discarded it (`event: drafts`). */
  const draftMoved = (revision?: string) => {
    // The box's words as the answer comes (a restore or typing may change them meanwhile): edits there win, and the
    // next save is refused if the draft moved. Words held for another computer, put to the person now, go in the box.
    return reloadDraft(() => (boxRef.current.open ? { text: boxRef.current.text, files: replyFiles.draftFiles(boxRef.current.text) } : null), revision).then((answer) => {
      if (answer?.offered !== undefined && boxRef.current.open) return void (setBox({ open: true, text: answer.offered }), takeDraftFiles(draftFilesWithMine(answer.draft?.files ?? []), answer.offered));
      if (!answer?.replaceBox) return;
      if (answer.draft) {
        setBox({ open: true, text: answer.draft.body });
        takeDraftFiles(answer.draft.files ?? [], answer.draft.body);
        if (!laterPutBackHere(thread.thread_id, answer.draft.body)) announce('This reply changed in another window.');
      } else {
        // Sent or discarded elsewhere: nothing of it is left to show (a file still uploading here keeps the box open).
        takeDraftFiles([], '');
        const others = replyFiles.current().length > 0;
        setBox({ open: others, text: '' });
        if (!others) setTaggedIds([]);
        announce('This reply was sent or discarded in another window.');
      }
    });
  };
  const draftMovedNow = useRef(draftMoved);
  draftMovedNow.current = draftMoved;
  useEffect(() => {
    if (draftChanged === 0) return;
    void draftMovedNow.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChanged, reloadDraft]);
  // The earlier Send ends (`earlierSend`). It went: the draft is read again, which empties the box, or keeps what another
  // device added to it meanwhile. It did not: the words are back, and the line says why.
  const finishSentNow = useRef<(uploads: readonly string[], words: boolean) => void>(() => {});
  useLayoutEffect(() => {
    if (!earlierSend) return;
    const id = thread.thread_id;
    setEarlierOut(id);
    void earlierSend.ended.then(async (went) => {
      const here = () => threadRef.current.thread_id === id && !!sectionRef.current;
      if (!here()) return setEarlierOut((now) => (now === id ? null : now));
      if (went) {
        const words = earlierSend.words.trim();
        const uploads = (earlierSend.message.attachments ?? []).map((a) => a.id);
        const kept = boxRef.current.open ? boxRef.current.text : (replyDraft.draft?.body ?? '');
        // What went leaves the box and this window's copy of the draft, as in a box that stayed open (a file added since
        // stays). Words changed from another device meanwhile are not what went: they stay.
        if ((words !== '' || uploads.length > 0) && kept.trim() === words) finishSentNow.current(uploads, true);
        announce('Your reply went.');
        await draftMovedNow.current().catch(() => undefined);
      } else {
        const mine = await replyDraft.keepRefused(id, earlierSend.words, { unknown: true, keep: true });
        if (mine !== undefined) setBox({ open: true, text: mine }); // beside the choice, the other window's words are the draft's
        if (sendErrors.has(id)) setError(sendErrors.get(id)!);
        sendErrors.delete(id);
      }
      setEarlierOut((now) => (now === id ? null : now));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each Send found on its way
  }, [earlierSend?.message.id, thread.thread_id]);
  useEffect(() => draftSignal?.subscribe((revision) => void draftMovedNow.current(revision)), [draftSignal]);

  // A file finished uploading, or a tile was removed (its ×): the draft keeps the tiles as they are now (the words
  // unchanged). A Send on its way, a closed box (Cancel kept the draft as it was) and a draft's own tiles save nothing.
  const filesThread = useRef(thread.thread_id);
  useEffect(() => {
    // Just come to another thread: the files are still the last one's (its box empties next), never this draft's.
    const arrived = filesThread.current !== thread.thread_id;
    filesThread.current = thread.thread_id;
    if (arrived || filesNow === filesSaved.current) return;
    const current = boxRef.current;
    if (current.open && sending) return; // saved once the Send ends, if it is still in the box then
    filesSaved.current = filesNow;
    if (!current.open) return;
    replyDraft.save(current.text, replyFiles.draftFiles(current.text));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesNow, sending]);
  // Left with a Send still out: a file added since the press joins the thread's draft once that Send has ended, unless
  // it went (`uploadsWent`). Never one the draft held: gone from it then, it was discarded on another device.
  const filesInSend = useRef<readonly InboxUpload[]>([]);
  useEffect(() => {
    filesInSend.current = sending && keepsReplyDraft(thread.thread_id) ? replyFiles.uploaded.filter((f) => !replyDraft.draft?.files?.some((d) => d.upload_id === f.upload_id)) : [];
  });
  useEffect(() => {
    const id = thread.thread_id;
    return () => {
      // One after the other: each save names the draft the one before it left.
      let before = Promise.resolve();
      for (const upload of filesInSend.current) before = landInReplyDraft(id, before.then(() => upload));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the thread left, or the pane gone
  }, [thread.thread_id]);

  // A conflict appears (both windows hold words): said once in the thread's live region.
  const conflictShown = replyDraft.conflict !== null;
  const conflictSentElsewhere = replyDraft.draft === null;
  useEffect(() => {
    if (!conflictShown) return;
    announce(conflictText(conflictSentElsewhere));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictShown]);
  const offerShown = !!replyDraft.offer && replyDraft.conflict === null;
  useEffect(() => {
    if (offerShown) announce(DRAFT_OFFER_TEXT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerShown]);

  // The thread's draft, once read, goes back in the box (open, without focus), unless the person already wrote there.
  useEffect(() => {
    if (replyDraft.loadedFor !== thread.thread_id || restoredFor.current === thread.thread_id) return;
    restoredFor.current = thread.thread_id;
    // Words a conflict left unsaved here come back before the draft another window holds.
    const kept = replyDraft.conflict ?? replyDraft.unsaved ?? replyDraft.draft?.body ?? null;
    if (kept === null || replyDraft.offer) return;
    const current = boxRef.current;
    if (current.open && current.text.trim()) return;
    if (!current.open) restoringRef.current = true;
    setBox({ open: true, text: kept });
    // Its files come back as tiles (a long paste's Put back still works), beside any the person attached before the
    // draft was read. With words a conflict left here too: this window's files waiting on the choice show, so Keep
    // mine keeps them.
    takeDraftFiles(draftFilesWithMine(replyDraft.draft?.files ?? []), kept, 'add');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyDraft.loadedFor, replyDraft.draft, replyDraft.conflict, thread.thread_id]);

  // The update control's restart guard: an unsent reply is the one thing a
  // restart (a page reload) would lose.
  // Words and files are kept as a draft (words also sent as the page goes). The restart guard asks while a file
  // the draft does not hold yet, or words not saved yet (a save waiting or on its way, words a conflict left
  // unsaved, a file landing in a closed box's draft: replyDraftUnsaved, read when the guard asks), would be lost.
  const unsentSubject = thread.subject ?? 'this thread';
  // A file the reply draft holds on the server is not lost by a restart. One still uploading, waiting for its save,
  // refused (its upload gone), or on a thread whose drafts are not kept (an older linked machine) would be: the guard asks.
  const heldFiles = new Set((replyDraft.draft?.files ?? []).map((file) => file.upload_id));
  const unsentFiles = box.open && replyFiles.files.some((file) => !(file.state === 'done' && file.upload && keepsReplyDraft(thread.thread_id) && heldFiles.has(file.upload.upload_id)));

  // The page's Reload (the stale page notice's, the "Reconnecting…" line's: app/usePageReload.ts) saves first: the reply
  // box's words as its draft, and every answer on the cards. Files in the box that the draft does not keep would be lost,
  // so they stop the reload too, as do words in the box of a linked machine's thread whose older Plannotator keeps no draft from here.
  useReloadFlush(async () => {
    const current = boxRef.current;
    const text = current.open ? current.text : null;
    const [reply, answers] = await Promise.all([replyDraft.settle(text, text === null ? undefined : replyFiles.draftFiles(text)), pickQueue.settled()]);
    const awayWords = !keepsReplyDraft(thread.thread_id) && text !== null && text.trim() !== '';
    return reply && answers && !unsentFiles && !awayWords;
  });

  const questionById = (id: string): InboxQuestion | undefined => {
    for (const message of threadRef.current.messages) {
      for (const q of message.questions ?? []) if (`${q.message_id}/${q.key}` === id) return q;
    }
    return undefined;
  };

  /** Picks held for another machine (linked machines; heldPicks.ts, the rule decision mode keeps too). */
  const [heldPicks] = useState(() => createHeldPicks(revisions.current));
  const outboxNow = useRef(outbox);
  outboxNow.current = outbox;
  const footHeld = useHeldWrite(setError, { entries: outboxAll, shown: outbox, machine, thread: thread.thread_id }); // a comment held for that machine: a status on the foot's line
  const sayUnsaved = useUnsavedLine(records, setError);
  const machineNow = useRef(machine);
  machineNow.current = machine;
  const onToastNow = useRef(onToast);
  onToastNow.current = onToast;
  /** Settles held picks the outbox says are done: a delivered one is the thread's own; any other is unpicked, with a toast. */
  const settleHeldPicks = useCallback((entries: readonly OutboxView[]) => {
    for (const { pick, entry } of heldPicks.settle(entries).lost) {
      setPending((current) => {
        if (current.get(pick.id) !== pick.answer) return current;
        const next = new Map(current);
        next.delete(pick.id);
        return next;
      });
      onToastNow.current?.({ icon: 'warn', lead: heldPickLostWords(entry, machineNow.current, threadRef.current.messages), wrap: true });
    }
  }, [heldPicks]);
  useEffect(() => settleHeldPicks(outbox), [outbox, settleHeldPicks]);

  /** An answer left unsaved with no pane to show why: the toast outlives it. Names the thread, as the pane is gone. */
  const unsavedWhenGone = () => {
    const subject = threadRef.current.subject ?? 'this thread';
    onToastNow.current?.({ icon: 'warn', lead: pickAwayWords(subject, threadRef.current.messages.some((m) => pickKept(m.id))), wrap: true });
  };
  useEffect(() => {
    paneGone.current = false;
    return () => {
      paneGone.current = true;
      // Whatever still saves is no longer the person's run of answers: the window reads as records come.
      onPickSavesNow.current?.(new Set(), true);
      if (pickQueue.unsaved() > 0) unsavedWhenGone();
    };
    // Only as the pane goes; `unsavedWhenGone` reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickQueue]);

  /** A wait said an answer was not saved: its error shows, or (nothing said why) this one. Never a silent stop. */
  const pickNotSaved = () => setError((current) => current ?? 'The pick was not saved.');

  /**
   * The save of one answer, run by the queue. `keepalive`: started as the page hides or goes, so it outlives the page.
   * `knownAtPick`: the question as drawn when the person answered, for a save that runs after the pane moved to
   * another thread (the thread closing saves the words waiting there).
   */
  const answerSave = (messageId: string, key: string, answer: QuestionAnswer | null, knownAtPick: InboxQuestion | undefined, options: { keepalive?: boolean; card?: 'skip' | 'reopen' } = {}, threadId = threadRef.current.thread_id) => async (): Promise<boolean> => {
      const id = `${messageId}/${key}`;
      // Read when the save starts, never when the answer changed: the save running now raises the revision.
      const known = questionById(id) ?? knownAtPick;
      let revision = Math.max(revisions.current.get(id) ?? 0, landedRevisions.current.get(id) ?? 0, known?.revision ?? 0);
      /**
       * The words stay on the card: held for another machine (linked machines), it applies when that machine takes it;
       * not saved, they are still the person's answer, and the next wait saves them.
       */
      let kept = false;
      // Each question's state as this save found it: its answer goes into the held thread before the save's promise
      // settles (data/actions/picks.ts), so the state it changed is read now, not after.
      const statesBefore = new Map((threadRef.current.messages.find((m) => m.id === messageId)?.questions ?? []).map((q) => [`${q.message_id}/${q.key}`, q.state] as const));
      try {
        // `unsentOnly`: a save that lands after its question went with a reply never reopens what the agent has.
        // Another window's answer landing first (pickConflict.ts holds the rule): this one goes again on top of it, or
        // the Inbox's is drawn, quietly; a newer answer of it waiting decides instead, at the revision the Inbox holds.
        const outcome = await saveOverConflicts((at, tries) => pickSave.mutateAsync({ messageId, key, revision: at, answer, keepalive: options.keepalive && tries === 0, card: options.card }), revision, {
          landed: (now) => {
            revision = now;
            landedRevisions.current.set(id, Math.max(landedRevisions.current.get(id) ?? 0, now));
          },
          newer: () => pickQueue.hasNewer(id) || typedSaves.has(id),
        });
        if ('stood' in outcome) {
          if (outcome.stood === 'adopted') {
            lastAnswers.current.delete(id);
            await onChanged();
          }
          return true;
        }
        const result = outcome.saved;
        for (const q of result.questions) {
          revisions.current.set(`${q.message_id}/${q.key}`, q.revision);
          landedRevisions.current.set(`${q.message_id}/${q.key}`, Math.max(landedRevisions.current.get(`${q.message_id}/${q.key}`) ?? 0, q.revision));
          savedQuestions.current.set(`${q.message_id}/${q.key}`, q);
        }
        savesLanded.current += 1;
        // Only words changed (each question's state as before): what the list and drafts show did not move.
        const stateKept = !options.card && result.questions.every((q) => {
          const was = statesBefore.get(`${q.message_id}/${q.key}`) ?? questionById(`${q.message_id}/${q.key}`)?.state;
          return was !== undefined && was === q.state;
        });
        // A Send waiting on this save reads the thread right after it, before
        // React draws the saved picks: give it the saved questions now, or it
        // sends a stale revision (refused) or leaves out a note just saved.
        const latest = threadRef.current;
        threadRef.current = { ...latest, messages: latest.messages.map((m) => (m.id === messageId ? { ...m, questions: result.questions } : m)) };
        onQuestions(messageId, result.questions, stateKept);
        return true;
      } catch (cause) {
        const newer = pickQueue.hasNewer(id) || typedSaves.has(id);
        if (!newer) void typedBack(cause, { threadId, messageId }, [answer?.other, answer?.text, answer?.note]);
        if (cause instanceof InboxHeldError) {
          kept = true;
          // Queued picks on one question apply there in order: the next one goes with the revision this one makes.
          heldPicks.hold(cause.outbox.key, { id, answer, revision });
          onToastNow.current?.({ icon: 'clock', lead: cause.message, wrap: true });
          // The outbox may have settled it already (its frame came before this answer).
          settleHeldPicks(outboxNow.current);
          return true;
        }
        // The agent replaced the question meanwhile: reading the thread again redraws it as Replaced. The pick has
        // nowhere to go: the toast says so, and a Send stops at the stale guard, even with no answer saved on it.
        if (isSuperseded(cause)) {
          replacedSaves.current.add(id);
          setStale((current) => (current.includes(id) ? current : [...current, id]));
          if (answer && !newer) onToastNow.current?.({ icon: 'warn', lead: "Pick not saved. That question was replaced, so this answer won't be sent.", wrap: true });
          await onChanged();
          return true;
        }
        // It went with a reply while this save waited: that reply stands, and the agent has what was saved before.
        if (cause instanceof InboxApiError && cause.code === 'question_already_sent') {
          if (answer && !newer) onToastNow.current?.({ icon: 'warn', lead: 'Pick not saved. That question was already sent, so your last change did not go.', wrap: true });
          await onChanged();
          return true;
        }
        // A card whose key the Inbox does not know: no pick can ever land, so it is not owed (a Send must not stop on it
        // forever); the toast says where the answer can still go.
        if (cause instanceof InboxApiError && cause.code === 'question_not_found') {
          if (answer && !newer) onToastNow.current?.({ icon: 'warn', lead: `Pick not saved: ${refusalWords(cause.code, cause.raw, cause.message, known && quotedPrompt(known.prompt))} Answer it with Reply instead.`, wrap: true });
          await onChanged();
          return true;
        }
        // Not saved: the words stay, the person is told, and the next Send saves them or stops. A newer answer decides instead.
        kept = true;
        if (!newer) {
          if (paneGone.current) unsavedWhenGone();
          else setError(pickFailedWords(cause, messageId, key));
        }
        await onChanged();
        return false;
      } finally {
        setPending((current) => {
          if (kept) return current;
          if (!current.has(id) || current.get(id) !== answer) return current;
          const next = new Map(current);
          next.delete(id);
          return next;
        });
      }
  };

  const pick = (messageId: string, key: string, answer: QuestionAnswer | null, from?: 'card') => {
    const id = `${messageId}/${key}`;
    const known = questionById(id);
    const before = lastAnswers.current.has(id) ? lastAnswers.current.get(id) : (known?.answer ?? null);
    lastAnswers.current.set(id, answer);
    setPending((current) => new Map(current).set(id, answer));
    setError(null);
    const save = answerSave(messageId, key, answer, known, pickSave.press({ messageId, key, answer, card: pickAs(known, before, answer, from === 'card') }));
    // Typing ("Other…", a text answer, a note): saved once the typing pauses (typedAnswers.ts).
    if (isTypedChange(before, answer, known?.suggested_text ?? null)) {
      typedSaves.type(id, () => pickQueue.put(id, save));
      return;
    }
    // A click: this answer carries the words typed in it, and any words waiting in another answer go now too.
    typedSaves.drop(id);
    typedSaves.flushAll();
    pickQueue.put(id, save);
  };

  /**
   * The page hides or goes (a closed tab, a reload, a phone switching apps) with words waiting for their pause: each
   * is saved now with a keepalive request, so it outlives the page. One whose question has no save out starts at once
   * through the line (its answer read as ever when the page stays); one with a save still out cannot wait for it, so
   * it also goes on its own, naming the revision that save makes.
   */
  const saveTypedOnLeave = () => {
    for (const { id } of typedSaves.take()) {
      const answer = lastAnswers.current.get(id) ?? null;
      const slash = id.indexOf('/');
      const messageId = id.slice(0, slash);
      const key = id.slice(slash + 1);
      const known = questionById(id);
      if (!pickQueue.busy(id)) {
        pickQueue.put(id, answerSave(messageId, key, answer, known, { keepalive: true }));
        continue;
      }
      const revision = Math.max(revisions.current.get(id) ?? 0, landedRevisions.current.get(id) ?? 0, known?.revision ?? 0) + 1;
      pickQueue.put(id, answerSave(messageId, key, answer, known));
      void inboxApi.pick(messageId, key, revision, answer, { unsentOnly: true, keepalive: true }).catch(() => {});
    }
  };
  usePageLeave(saveTypedOnLeave);
  // Leaving an answer's field (a click elsewhere, Tab) saves its words now, as the reply box's draft is.
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('fieldset[data-question-key]') && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) typedSaves.flushAll();
    };
    section.addEventListener('focusout', onFocusOut);
    return () => section.removeEventListener('focusout', onFocusOut);
  }, [typedSaves]);
  // The pane moving to another thread, or closing: the words waiting go now, before anything of the next thread.
  useLayoutEffect(() => () => typedSaves.flushAll(), [thread.thread_id, typedSaves]);

  const answersOf = (message: InboxMessageWire) => messageAnswersOf(message, pending);


  // A question's prototypes in one full window (PrototypeWindow.tsx): its options' pages, or its one shared page.
  const protoWindow = (() => {
    if (!proto) return null;
    const message = thread.messages.find((m) => m.id === proto.messageId);
    const q = message && pressedQuestion(message.questions, proto);
    const drawn = message && pressedPages(q, proto, message, thread.project.root);
    if (!message || !drawn) return null;
    const { shown, pages, shared } = drawn, letters = choiceLetters(shown.choices.map((c) => c.label));
    const options: PrototypeOption[] = shown.choices.map((c, i) => ({ label: c.label, ...letters[i]!, recommended: 'recommended' in c && c.recommended === true, page: pages[i] ?? null, pickable: q?.choices.some((x) => x.label === c.label) }));
    if (!options.some((o) => o.page)) return null;
    const start = openingOption(options);
    const answer = q ? answersOf(message).get(q.key) : undefined;
    const locked = !q || !isAgentAuthor(message.author) || !liveMessage(message) || !stillAnswerable(q);
    return (
      <PrototypeWindow
        key={`${message.id}/${proto.key}`}
        threadId={thread.thread_id}
        options={options}
        start={start}
        shared={shared}
        picked={answer?.selected ?? []}
        readOnly={locked}
        records={records}
        attachments={allFiles}
        onSaved={saveRecord}
        onPick={(label) => { const next = q && chooseOption(message, q, answer, label); if (q && next) pick(message.id, q.key, next); }}
        onClose={() => setProto(null)}
      />
    );
  })();

  const footerFor = (message: InboxMessageWire) => (key: string): string | null => {
    const q = message.questions?.find((x) => x.key === key);
    return q ? questionFooter(thread.messages, message, q, (id) => sendsDrawn.some(d => d.message.id === id)) : null;
  };


  // What a Send carries: every picked, unsent answer, per message. A pick on a
  // superseded question is never one of them (its state is "superseded").
  const picked = thread.messages.flatMap((m) => (m.questions ?? []).filter((q) => q.state === 'picked'));
  const picksCount = picked.length, skipsPicked = picked.filter((q) => q.answer?.skipped).length; // a skip waiting for the Send reads as skipped
  // Picks the agent's replacement dropped since the person's last reply: the
  // reply box shows them struck, never in "N picks".
  const lastReplyAt = thread.messages.filter(isPersonReply).at(-1)?.created_at ?? '';
  const dropped = thread.messages.flatMap((m) =>
    (m.questions ?? []).filter((q) => {
      if (q.state !== 'superseded' || q.answer === null) return false;
      const by = thread.messages.find((x) => x.id === q.superseded_by?.message_id);
      return !by || by.created_at > lastReplyAt;
    }),
  );
  const staleQuestions = stale
    .map((id) => thread.messages.flatMap((m) => m.questions ?? []).find((q) => `${q.message_id}/${q.key}` === id))
    .filter((q): q is InboxQuestion => q !== undefined && q.state === 'superseded');
  // Files dragged anywhere over the thread: the whole pane takes them, and a drop opens the reply box with them
  // when it is closed. Not where no reply can be written (archived, Artifacts, the replaced-questions guard, a New message).
  const paneDrop = useFileDrop(
    (list) => {
      if (!boxRef.current.open || boxAway.away) openBox();
      replyComposer.handle.addFiles(list);
    },
    // The same conditions that hide the box (the guard shows only while a replaced question waits).
    !resolved && !artifactsOn && !(guard && staleQuestions.length > 0) && newMessage?.kind !== 'compose',
  );
  /** Acting on the panel: these replacements were seen, so Send goes as asked from now on. */
  const acknowledgeStale = () => {
    replacedSaves.current.clear();
    setStale([]);
    setGuard(false);
  };
  // The action items whose Done, Can't do it or Skip waits in the draft (approval "inbox-action-items-in-reply"):
  // listed in the reply box, counted beside Send ("Draft · 1 done"), carried by the Send.
  const draftActions: ActionRow[] = thread.messages.flatMap((m) =>
    !isAgentAuthor(m.author)
      ? []
      : (m.actions ?? []).flatMap((a) => {
          const mine = inboxActionInDraft(a) ? inboxActionPersonMark(a.action_result) : null;
          if (!mine) return [];
          return [{ id: `${m.id}/${a.key}`, messageId: m.id, number: a.position + 1, prompt: a.prompt, outcome: mine.outcome, note: mine.note, seen: a.action_result?.by === 'agent' }];
        }),
  );
  const [draftCant, draftSkipped] = (['cant', 'skip'] as const).map((o) => draftActions.filter((a) => a.outcome === o && !a.seen).length);
  /** Picks, annotations or action items wait for a Send. */
  const waiting = !boxAway.away && (picksCount > 0 || records.length > 0 || draftActions.length > 0);
  /** The box is closed and its words are kept as a draft (Cancel or Escape kept them): Edit draft brings them back. */
  const draftKept = !box.open && (replyDraft.draft !== null || replyDraft.conflict !== null);
  // On a phone, holding Reply opens the reaction tray (owner, 2026-11-07, approval "inbox-reaction-tray"); a tap still replies.
  /** What a phone's Edit draft counts (approval "reply-bar-pairs"): the picks, comments and marked action items. */
  const draftCount = picksCount + records.length + draftActions.length;
  /** The same in words: "your reply, 1 pick, 1 comment". */
  const draftWords = unsentWords({ reply: draftKept, picks: picksCount - skipsPicked, comments: records.length, done: draftActions.length - draftCant - draftSkipped, cant: draftCant, skipped: draftSkipped + skipsPicked }, false);

  const draftAnswers = draftAnswersOf(thread.messages, pending, authors.nameOf);

  // Context notes (approval "inbox-context-notes"): in a thread with a review, an agent's `:::note` block is a chip
  // that opens the review it is drawn on (the newest at or before its message) at its lines.
  // A note written before the thread's first review is drawn on none: its chip names the lines, with no way to them.
  const hasReview = useMemo(() => thread.messages.some((m) => m.guide?.review), [thread.messages]);
  const reviewOfNote = useMemo(() => noteReviews(thread.messages), [thread.messages]);
  const noteChips = (messageId: string): { onOpen?: (note: InboxNoteBlock) => void } => {
    const review = reviewOfNote.get(messageId);
    return review ? { onOpen: (note) => onOpenGuide(review, { path: note.file, line: note.lineStart, ...(note.side === 'old' ? { side: 'old' as const } : {}) }) } : {};
  };

  // What each of the person's replies carried, from the records: its action items ("inbox-action-items-in-reply"),
  // answers and comments, drawn under its words as the quiet list (thread/useSentReplies.ts, parts/SentFeedback).
  const { sentActionsByReply, sentAnswersByReply, sentCommentsByReply } = useSentReplies(thread.messages, files, authors.nameOf);

  const openBox = () => {
    if (coordinatorChat) return focusReplyEndOf(textRef);
    if (boxAway.reveal()) return;
    setNewMessage(null);
    setRoute((current) => ({ ...current, open: false, error: null }));
    if (boxRef.current.open) return setError(null); // open already: its words are newer than any draft
    // A draft's words come back as they were; the picks are listed beside them, never written in.
    const kept = replyDraft.wordsNow();
    const text = kept.trim() ? kept : '';
    setBox({ open: true, text }); boxRef.current = liveBox(true); // Open now: a draft read answered before the next draw goes in the box.
    // Its files come back as tiles (Cancel, another thread or a reload took them out of the box, never the draft), with
    // this window's changes not saved yet; the box's next save counts from them. With a conflict too: a file whose save
    // waits on the person's choice shows, so Keep mine keeps it (an empty box would send its removal).
    const files = draftFilesWithMine(replyDraft.draft?.files ?? []);
    if (files.length > 0) takeDraftFiles(files, text);
    else replyDraft.boxTook(thread.thread_id, replyFiles.draftFiles(text).map((file) => file.upload_id));
    setError(null);
  };

  /** Write a reply from an open file (the strip's button, R): full screen goes back beside the thread, the box opens. */
  const focusSent = useRef(false);
  /** The next Send was pressed by ⌘Enter (`send` in the thread's key scope), not clicked. */
  const sentByChord = useRef(false);
  const writeReplyFromFile = () => {
    // On the device's own route (fileToThread): a phone or a stacked window has no room beside the thread, so the file closes.
    const closes = phone || fileStacked;
    if (closes) onOpenFile(null);
    else setFull(false);
    // The box open already (the full-screen composer opens it): its words stay as they are, and focus goes back to it
    // where the caret was. The file closed, the words came from the card and have no caret here yet: at their end.
    if (boxRef.current.open) closes ? focusReplyEnd() : requestAnimationFrame(() => textRef.current?.focus());
    openBox();
  };
  const focusReplyEnd = () => void (boxAway.reveal() || focusReplyEndOf(textRef));
  /**
   * From full screen to the thread, on the device's own route: beside the thread where there is room (as
   * Write the reply goes), else the file closes (a phone's or a stacked window's Back to the thread). A
   * comment not saved yet in the file waits as its draft (nothing asks).
   */
  const fileToThread = (then: () => void = () => {}) => {
    const go = () => {
      if (phone || fileStacked) onOpenFile(null);
      else setFull(false);
      then();
    };
    if (paneRef.current) paneRef.current.leave(null, go);
    else go();
  };
  /** The composer's Open in thread: the thread's reply box, with the same words. */
  const replyInThread = () =>
    fileToThread(() => {
      if (boxRef.current.open) focusReplyEnd();
      else openBox();
    });
  /**
   * The reply's words changed, in the thread's box or in full screen's composer (`behind`: the box opens
   * behind full screen without taking focus). One draft: the box holds the words and the draft saves them.
   */
  const changeReply = (text: string, behind = false) => {
    // Read-only while a Send is on its way: the words it carries are the words in the box.
    if (sending) return;
    // A key typed (not a restore): pn:keystroke when the next frame comes 50 ms or more after the key.
    if (!behind) perfKeystroke();
    // The words changed (or emptied): a Send waiting to be confirmed no longer matches them.
    const earlier = unconfirmed.get(thread.thread_id);
    if (earlier && text.trim() !== earlier.words) forgetUnconfirmed(earlier, text.trim() === '' ? 'emptied' : 'edited');
    if (behind && !boxRef.current.open) restoringRef.current = true;
    // The person wrote here: from now a draft read with other words waits for their next edit (an untouched box takes it).
    ownedFor.current = thread.thread_id;
    setBox({ open: true, text });
    // Open now, for the rest of this event: an `openBehind` after it (a paste in full screen's card) keeps these words.
    boxRef.current = liveBox(true);
    // A long paste's tile keeps its place in the words, edit by edit (this pane does not render for a key).
    replyFiles.follow();
    // The files beside the words go in the draft too, a long paste placed in these words (approval "inbox-paste-attachment").
    const files = replyFiles.draftFiles(text);
    filesSaved.current = pastedSignature(files);
    replyDraft.save(text, files);
  };

  const nextChat = useNextChatDraft(thread.thread_id, sending,
    replyDraft.loadedFor === thread.thread_id, hasWords || !!quote || (restoredFor.current !== thread.thread_id && !!replyDraft.draft), changeReply, setQuote);
  const onLateVoice = useLateVoice({ thread, threadRef, boxRef, textRef, boxOpen: box.open, sending, changeReply });

  /** The reply box opens behind full screen, without taking focus (full screen's composer writes into it). */
  const openBehind = () => {
    if (boxRef.current.open) return;
    restoringRef.current = true;
    openBox();
  };
  /**
   * Files from full screen's composer (its paperclip, or a drop on the card) are the reply box's files, as
   * the box's own paperclip and drop take them: the box opens behind full screen and the Send carries them.
   */
  const attachFromComposer = (list: FileList, picked: boolean) => {
    openBehind();
    (picked && phone ? replyFiles.attach : replyFiles.add)(list);
    setError(null);
  };

  /** Back from the choice to the reply: the draft and its choice kept, focus at the end of the text. */
  const routeBack = useCallback(() => {
    setRoute((current) => ({ ...current, open: false, error: null }));
    if (routeForRef.current === 'reask') {
      setRouteFor('reply');
      requestAnimationFrame(() => reaskRef.current?.focus());
      return;
    }
    requestAnimationFrame(() => {
      const text = textRef.current;
      if (text) {
        text.focus();
        text.setSelectionRange(text.value.length, text.value.length);
      } else {
        sendRef.current?.focus();
      }
    });
  }, []);

  /** What the person added after a Send that went without its answer, in words (thread/leftover.ts). */
  const leftoverText = (earlier: UnconfirmedSend) => leftoverWords(earlier, { comments: records.map((r) => r.id), picks: picked.map((q) => `${q.message_id}/${q.key}`), uploads: replyUploads });

  /** The remembered unconfirmed Send turned out to have landed: finish it, and say what is still to send. */
  const finishLanded = (earlier: UnconfirmedSend) => {
    unconfirmed.delete(threadRef.current.thread_id);
    const leftover = leftoverText(earlier);
    finishSent(earlier.uploads, true);
    setError(leftover);
    announce(leftover ?? 'Your reply went.');
  };

  /**
   * The remembered unconfirmed Send stops matching (the words changed or emptied, or the box closed): it is
   * forgotten, its own clear of the draft is expected (a refused save is this window's doing, never "another
   * window"), and the thread is read for it, so the line says honestly where the earlier reply is.
   */
  const forgetUnconfirmed = (earlier: UnconfirmedSend, after: 'edited' | 'emptied' | 'closed', discarded = false) => {
    const id = threadRef.current.thread_id;
    replyDraft.expectOwnClear(earlier.words);
    const edited = after === 'edited';
    // One given up with no answer may land later: still watched (the thread read that shows it says it went), so only the line changes.
    if (earlier.late && after !== 'closed') setError(edited ? 'Your earlier reply may have gone; Send sends your edited words as another reply.' : null);
    // Discarded: its words leave the browser too; the page still watches for it, to say so if it went.
    if (earlier.late) return void (discarded && forgetLateCopy(id));
    unconfirmed.delete(id);
    setError(edited ? 'Your earlier reply may have gone; Send sends your edited words as another reply.' : null);
    void replyLanded(id, earlier.key).then(async (landed) => {
      if (threadRef.current.thread_id !== id) return;
      if (landed === 'yes') {
        const line = edited ? 'Your earlier reply went; Send sends your edited words as another reply.' : 'Your reply went.';
        setError(line);
        announce(line);
        // Its clear_draft went with it: a closed box's foot no longer shows a draft of those words.
        if (after === 'closed') await replyDraft.reload();
      } else if (landed === 'no') setError(null);
      else if (landed === 'gone') setError(THREAD_GONE_TEXT);
    });
  };

  // A thread read shows the remembered Send's reply landed: finished now (while the box still holds its words),
  // or forgotten. Not while a Send of this thread is on its way (it ends the record itself); looked at again as it ends,
  // and once a record a gone page kept is taken back (`restored`: after a reload it comes after the thread is drawn).
  useEffect(() => {
    const earlier = sending ? null : landedRecord(thread);
    if (!earlier) return;
    if (box.open && replyText.get().trim() === earlier.words) {
      finishLanded(earlier);
      void reloadFiles();
    } else {
      // The words changed since (or the box is closed): the earlier reply went, the box's words are new, and so are their keys.
      unconfirmed.delete(thread.thread_id);
      [sendKeys.current, sendContents.current] = [null, null];
      replyDraft.expectOwnClear(earlier.words);
      const leftover = leftoverText(earlier);
      const line = box.open && replyText.get().trim() ? 'Your earlier reply went; Send sends your edited words as another reply.' : (leftover ?? 'Your reply went.');
      setError(line);
      announce(line);
      if (!box.open) void replyDraft.reload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, sending, restored]);

  // Leaving the thread forgets it: a later Send is always an ordinary one. Not one given up with no answer (`late`):
  // it may still land, and a read of the thread when it is open again finishes it.
  useEffect(() => () => forgetUnlessLate(thread.thread_id), [thread.thread_id]);

  const finishSent = (carriedUploads: readonly string[], carriedWords: boolean, sendThread: string = threadRef.current.thread_id) => {
    unconfirmed.delete(sendThread);
    uploadsWent(carriedUploads);
    if (carriedWords) replyDraft.sent(sendThread);
    else replyDraft.release(sendThread);
    if (threadRef.current.thread_id !== sendThread) return;
    sendKeys.current = null;
    sendContents.current = null;
    setRoute(CLOSED_ROUTE);
    setSkipArmed(null);
    const sentFiles = new Set(replyFiles.current().filter((f) => f.upload && uploadsGone.has(f.upload.upload_id)).map((f) => f.key));
    const later = replyFiles.current().some((f) => !sentFiles.has(f.key));
    replyFiles.forget(sentFiles);
    if (!later) ownedFor.current = null;
    const wanted = boxAway.wanted();
    setBox({ open: later || wanted, text: '' });
    if (wanted) focusSent.current = false;
    if (carriedWords && quoteRef.current === quote) forgetQuote();
    if (!wanted) { setTaggedIds([]); setTagMode('ask'); } // else they are the next words' own, as the field reported them
    handPick.set(null);
    // The pill's choice resets after Send: the next reply follows the last writer until the box holds something or the person aims it.
    rcptAim.forget();
    rcptAsked.current = false;
  };
  finishSentNow.current = finishSent;

  /**
   * `stayFull`: the Send is full screen's composer's. It stays in full screen and the card says it went. What
   * the person must read in the thread first (a replaced pick's guard, where an ended session's reply goes)
   * takes them there, on the device's route.
   */
  type ReplySendOptions = { despiteReplaced?: boolean; routed?: boolean; stayFull?: boolean; endedChecked?: ReadonlySet<string>; plan?: PlanSendMark; liveChecked?: boolean };
  /** A press of Send either sends or says why not, the reply kept: a fault on the way never leaves it doing nothing. */
  const send = async (options: ReplySendOptions = {}): Promise<void> => {
    try {
      await sendReplyOnce(options);
    } catch (error) {
      console.error('Send', error);
      setError(SEND_NOT_SENT);
    }
  };
  const sendReplyOnce = async (options: ReplySendOptions = {}): Promise<void> => {
    const byChord = sentByChord.current;
    sentByChord.current = false;
    // A plan card's Start / Send back, this Send's own (plan/usePlanThread.ts); a new press asks again where an ended session's reply goes (its list open: a second Send).
    const planMark = planThread.markOf(options, () => void (rcptAsked.current = false));
    if (nextChat.showingNext || sending || voice.busy || voice.others.busyNow() || checkingEnded.current || (!planMark && sideCommand.wants(boxWords()) && (await sideCommand.take(boxWords()))) || (!planMark && sideCommand.shipIdle(boxWords(), root.ship_it, picked.length + records.length + replyFiles.files.filter(sendable).length + draftPastes > 0 || skipping))) return;
    if (threadSends.blocked()) {
      setError('Your reply in another thread is still sending. Send again in a moment.');
      return;
    }
    if (staleQuestions.length > 0 && !options.despiteReplaced) {
      setGuard(true);
      if (options.stayFull) fileToThread();
      return;
    }
    if (questionUploading(thread.thread_id)) {
      setError(UPLOADING_LINE);
      return;
    }
    let gateEnded = askerEnded; const liveCheck = options.routed || resolved || rcptAsked.current || options.liveChecked !== undefined ? [] : heldEnded(askerEnded, asking, pillActive && !handingTo ? rcptChosen : null); // held reads say ended: read again first (sendChecksLive.ts)
    if (liveCheck.length > 0) return sendChecksLive({ threadId: thread.thread_id, sessions: liveCheck, checking: checkingEnded, starts: sendStarts, onThread: () => threadRef.current.thread_id, reread: () => void loadLive(), go: (live) => ((sentByChord.current = byChord), latestSend.current({ ...options, plan: planMark, liveChecked: live })) }); let gateAsking = asking;
    if (!options.routed && !askerEnded && !resolved && !options.endedChecked && (otherEnded.unchecked || (!!planMark && planThread.unchecked))) {
      checkingEnded.current = true;
      const starts = sendStarts.current;
      const startedOn = thread.thread_id;
      let ended: ReadonlySet<string>;
      try {
        ended = new Set([...(await otherEnded.check()), ...(planMark ? await planThread.check() : [])]);
      } finally {
        checkingEnded.current = false;
      }
      if (sendStarts.current !== starts || threadRef.current.thread_id !== startedOn) return;
      sentByChord.current = byChord;
      return latestSend.current({ ...options, plan: planMark, endedChecked: ended });
    }
    if (!options.routed && !askerEnded && !resolved && options.endedChecked) {
      const found = options.endedChecked;
      const other = otherSessions.filter((s) => found.has(s.session) || endedOthers.has(s.session)).at(-1) ?? null;
      if (other) {
        gateEnded = true;
        gateAsking = other;
      }
    }
    const gateOtherLive = gateAsking !== null && othersLive(gateAsking, live).length > 0;
    const planEnded = planThread.endedOf(planMark, options.endedChecked); // unaimed, its Send asks where it goes, though a later agent wrote last
    /** This Send's sessions that ended, with what the read it waited for found (its state may not show it yet). */
    const sendEnded = new Set([...endedSends, ...(planEnded ? [planEnded.session] : []), ...(options.endedChecked && !resolved ? otherSessions.filter((s) => options.endedChecked!.has(s.session)).map((s) => s.session) : [])]);
    const empty = !planMark && picked.length === 0 && records.length === 0 && boxWords() === '' && !replyFiles.files.some(sendable) && draftPastes === 0 && !skipping && !handingTo;
    if (pillActive && !options.routed) {
      const gone = (rcptChosen.length > 0 && rcptChosen.every((r) => r.state === 'ended')) || (!!planEnded && !rcptPicked);
      const carriesNow = carriesOther || boxWords() !== '';
      const reaches = carriesNow || !!planEnded || rcptChosen.some((r) => sendEnded.has(r.session));
      if (gone && reaches && rcptAgents.some((r) => r.state === 'live' || r.state === 'old') && !rcptAsked.current && options.liveChecked !== true) {
        if (empty) return void setError('Write a reply or pick an answer first.');
        rcptAsked.current = true;
        setError(null);
        if (!box.open) openBox();
        setRcptOpen(true);
        planThread.hold(planMark, 'list');
        if (options.stayFull) fileToThread();
        return;
      }
      const lead = handingTo ? null : rcptPicked?.[0];
      if (lead && carriesNow && !rcptAlone(lead)) {
        if (!box.open) openBox();
        setRcptOpen(true);
        planThread.hold(planMark, 'list');
        if (options.stayFull) fileToThread();
        return;
      }
    }
    if (!pillActive && gateEnded && gateOtherLive && gateAsking && !options.routed && options.liveChecked !== true) {
      if (empty) return void setError('Write a reply or pick an answer first.');
      setError(null);
      setRoute((current) => mergeRouteRows({ ...current, open: true, error: null, focus: current.focus + 1 }, gateAsking, live));
      planThread.hold(planMark, 'route');
      if (options.stayFull) fileToThread();
      return;
    }
    const chosen =
      options.routed && route.selected && route.selected !== LEAVE && route.selected !== asking?.session
        ? (route.rows.find((row) => row.live.session === route.selected && !row.ended)?.live ?? null)
        : null;
    const first = pillActive && !handingTo ? (rcptPicked?.[0] ?? rcptAim.lead ?? rcptDefault) : null;
    const aimed = first !== null && first !== rcptDefault && !isStartRow(first) ? first : null;
    // The message the chip's default answered at the press: an agent writing while the Send is on its way never moves the words.
    const pressWords = pillActive && !handingTo && first !== null && !aimed && !isStartRow(first) ? wordsMessage(thread) : undefined;
    const firstLive = first ? (live?.sessions.find((s) => s.session === first) ?? null) : null;
    const aimedTo = firstLive ? { host: firstLive.host, session: firstLive.session } : isStartRow(first) ? replyStart?.to : undefined;
    const pillExtra = pillActive && !handingTo && rcptPicked ? rcptPicked.slice(1) : [];
    // live or not as this window last read it. One not live any more is the server's refusal (409), never another agent.
    const aimedHost = aimed
      ? (firstLive?.host ?? rcptAgents.find((r) => r.session === aimed)?.host ?? tagOpts.find((o) => o.id === aimed)?.host ?? rcptGone.get(aimed) ?? null)
      : null;
    const aimedAway: { host?: string; session: string } | undefined = aimed ? { session: aimed, ...(aimedHost ? { host: aimedHost } : {}) } : undefined;
    const to = chosen ? { host: chosen.host, session: chosen.session } : (aimedTo ?? (rcptAgents.some((r) => r.session === aimed && r.state === 'live') ? aimedAway : undefined)); // a live pick the project's list lacks takes an ended asker's parts too
    sendingFromComposer.current = options.stayFull === true;
    sendStarts.current += 1;
    const sendThread = thread.thread_id;
    const here = () => threadRef.current.thread_id === sendThread;
    /** The line for the thread's next visit, kept back until the Send has ended: a look-up may still find the reply. */
    let lineAway: string | null = null;
    const fail = (line: string | null) => {
      const shown = here() && !!sectionRef.current;
      lineAway = shown ? null : line;
      if (shown) setError(line);
    };
    const left = () => !here() && (fail('Not sent: you left the thread before it went. Your words are kept in its draft.'), true);
    const threadSendEnds = threadSends.start(sendThread);
    const drawnWords = planMark ? boxWords() : sideCommand.shipDrawn(boxWords(), root.ship_it);
    const boxFiles = box.open ? sendFilesOf(replyFiles.take()) : null; // the sent message's from here on, uploaded or not
    const sendQuote = quoteToSend(quote, thread.messages); // Keep the quote from the press through any draft saves.
    const previewTo = chosen ?? aimedAway;
    const preview = pendingReply(thread, drawnWords, pending, boxFiles ? boxFiles.shown : replyDraft.draft?.files ?? [], authors.nameOf, drawnWords ? sendQuote : undefined, noteOpenIn(bodyRef.current), previewTo);
    ownSends.current.add(preview.message.id);
    if (coordinatorChat && records.length) preview.comments = commentGroups(records, thread.messages, allFiles, authors.nameOf);
    const drawing = drawSend(preview);
    if (!empty || drawnWords !== '') {
      if (box.open && !coordinatorChat && !options.stayFull) pauseSingleKeysAfterSend();
      threadSends.takeWords(sendThread); // a closed box's too: its draft's words are in this Send
      announce(`Sending your reply to ${replyToNames}.`);
      toEnd();
    }
    const sendEnds = beginReply(sendThread, replySendStarts(sendThread, new Set([...(boxFiles?.keys ?? []), ...(preview.message.attachments ?? []).map((a) => a.id)])));
    setError(null);
    /** Replies of this Send that went (or were already there, a retry's replays). */
    let went = 0, total = 0;
    /** The Send claimed the thread's draft, and whether it went (else the claim is given back). */
    let claimed = false;
    let done = false;
    /** The reply that carries the box's words, once its POST went out (its idempotency key), and why the Send stopped. */
    let wordsKey: string | null = null;
    let failure: unknown = null;
    /** The session the request being posted names (`to`): the one a "not live any more" refusal is about. */
    let postingTo: { host?: string; session: string } | undefined;
    /** This Send's words, the requests it posts, and the uploads they carry. */
    let sendWords = '';
    /** The Send carries the draft (its words, or a long paste kept beside them): its clear_draft goes, and the draft is done. */
    let sendClears = false;
    const requests: { messageId: string; input: Parameters<typeof inboxApi.reply>[1] }[] = [];
    let sentUploads: string[] = [];
    let sentKeys: NonNullable<UnconfirmedSend['late']> = { keys: null, contents: null }; // this Send's keys, kept if it may land late
    /** Opens the line of saves again once this Send's replies have left. */
    let releasePicks: (() => void) | null = null;
    const commentWrites = watchCommentWrites();
    const savedFirst = saveFirst(sendThread, (all) => all);
    try {
      // A Done or a note under an action item still on its way (a note saves on leaving its field): answered first.
      await actionSavesSettled();
      // A reply names its questions by revision and the server sends what is saved, so the newest answers land first.
      // One that was not saved stops the Send: the older answer would go in its place.
      releasePicks = await pickQueue.forSend();
      if (!releasePicks) {
        pickNotSaved();
        return;
      }
      // A question replaced under an answer during the wait: as a Send pressed after it does, it stops for the guard.
      if (replacedSaves.current.size > 0 && !options.despiteReplaced) {
        setGuard(true);
        // The guard draws once the thread shows the question replaced; until a read brings that, the error says why.
        const drawn = threadRef.current.messages.some((m) =>
          (m.questions ?? []).some((q) => q.state === 'superseded' && replacedSaves.current.has(`${q.message_id}/${q.key}`)),
        );
        if (!drawn) pickNotSaved();
        if (options.stayFull) fileToThread();
        return;
      }
      if (left()) return;
      let current = threadRef.current;
      // The box's words, or (the box closed) the words kept as its draft: the foot's Send carries them too.
      // Before anything goes, the draft's saves are answered (a save landing after the Send would bring the
      // words back), and the Send names the `updated_at` its words were saved as, so the server clears that
      // draft only, never a newer one another window saved meanwhile. The Send claims the thread as it starts: the
      // words waiting are saved, every save in flight is answered, and no save of this thread runs until it ends.
      // A Send of these same words earlier could not be confirmed (the Inbox was down): its reply is looked for
      // first. There, that Send is finished and nothing goes again; not there, this is an ordinary new Send.
      const earlier = unconfirmed.get(current.thread_id);
      // One given up with no answer (`late`) stays watched until this Send goes or it is seen: it may still land.
      if (!earlier?.late) unconfirmed.delete(current.thread_id);
      if (earlier && Date.now() - earlier.at < UNCONFIRMED_MS && box.open && earlier.words === boxWords()) {
        const landed = await replyLanded(current.thread_id, earlier.key);
        if (left()) return; // Left during the look: nothing is finished in the other thread; read again on return.
        if (landed === 'unknown') {
          unconfirmed.set(current.thread_id, earlier);
          setError('Still no answer from the Inbox, so nothing was sent. Try again in a moment.');
          return;
        }
        if (landed === 'gone') {
          setError(THREAD_GONE_TEXT);
          return;
        }
        if (landed === 'yes') {
          // It went. Anything added since stays, named, for an ordinary Send.
          drawing.carries(earlier.key);
          drawing.went();
          finishLanded(earlier);
          await onChanged();
          drawing.read();
          await reloadFiles();
          return;
        }
      }
      let words = boxWords();
      let draftSavedAs: string | null = null;
      /** The files a closed box's draft keeps (attached on any device, long pastes too): they go with its words. */
      let draftUploads: string[] = [];
      let draftTags: InboxReplyDraftTag[] | undefined;
      const savedAs = await replyDraft.claim();
      claimed = true;
      if (box.open) {
        if (words !== '' || replyFiles.draftFiles().length > 0) draftSavedAs = savedAs;
      } else if (replyDraft.unsavedNow() !== null) {
        // Words left unsaved here as they are after the claim (which saves what it can): they go, and the draft stays.
        words = (replyDraft.unsavedNow() ?? '').trim();
      } else {
        // The box is closed: the words as the draft holds them now (another window may have changed them).
        const fresh = await replyDraft.reload();
        const kept = fresh === undefined ? replyDraft.draft : fresh.draft;
        words = kept?.body.trim() ?? '';
        draftSavedAs = kept?.updated_at ?? null;
        draftUploads = (kept?.files ?? []).map((file) => file.upload_id);
        draftTags = kept?.tags;
      }
      sendWords = words;
      sendClears = words !== '' || draftUploads.length > 0 || (box.open && replyFiles.draftFiles().length > 0);
      const shipping = planMark || !shipOffered ? null : shipCommandWords(words); if (shipping !== null) words = shipping; // `/ship` off the words; their reply carries `ship_it`
      let uploads = boxFiles ? boxFiles.shown.map((f) => f.upload_id) : draftUploads;
      /** The files still uploading at the press are waited for. The person may leave meanwhile: the Send has all it needs, and goes. */
      let kept: { keys: Map<string, string>; contents: typeof sendContents.current } | null = null;
      if (boxFiles && boxFiles.waiting.length > 0) {
        if (left()) return;
        kept = { keys: sendKeys.current ?? earlier?.late?.keys ?? new Map(), contents: sendKeys.current ? sendContents.current : (earlier?.late?.contents ?? null) };
        // The pane's are free for another thread's Send, and answers are saved meanwhile: this Send carries those of its press.
        [sendKeys.current, sendContents.current] = [null, null];
        releasePicks();
        releasePicks = null;
        const arrived = await threadSends.waitForFiles(sendThread, boxFiles, pickQueue);
        if ('line' in arrived) return fail(arrived.line);
        [uploads, releasePicks] = [arrived.uploads, arrived.release];
        if (here()) current = threadRef.current;
      }
      // Only the questions the person chose to skip, and only while still open (sendTargetsOf reads the
      // thread as it is now): a pick saved meanwhile is sent instead, a question that landed is left open.
      const skip = skipArmed ?? new Set<string>();
      // `records` is the list as this Send was pressed: a comment whose save had not answered yet is not in it. Every
      // comment write on its way is answered first and the reply names what the server holds. One that failed stops
      // the Send, so the reply never goes without a comment the person made (or with one they removed).
      const stopsAt = await savedFirst;
      if (stopsAt) return stopAtComment(sendThread, stopsAt.id, options.stayFull === true);
      const writes = await commentWrites.settled(); // after `savedFirst`: a film's comment is written only once its frames are read
      const ours = new Set([current.thread_id, ...current.messages.map((m) => m.id), ...allFiles.map((a) => a.id), ...records.map((r) => r.id)]);
      const failed = failedCommentWrite(ownWrites(writes, current.thread_id), ours);
      if (failed) return fail(failed.remove ? 'The comment was not removed.' : 'The comment was not saved.');
      const pendingAnnotations = notRemoved(withCommentWrites(savedOnly(records), writes, current.thread_id));
      const carries = words !== '' || pendingAnnotations.length > 0 || uploads.length > 0 || shipping !== null || !!handingTo; // a hand-off goes with no words too
      // One reply per session, its picks, skips and action items in the draft. The latest agent message rides
      // last only to carry the words, the annotations and the pasted files; with none, a target with nothing to
      // send is left out.
      // Aimed with the pill at a session that wrote here: the words answer its latest message.
      const aimedAt = aimed ? latestBy(current, aimed) : wordsHeldAt(pressWords, wordsMessage(current));
      const plain = targetsAtPress(sendTargetsOf(current, skip, aimedAt), kept && [...picked.map((q) => `${q.message_id}/${q.key}`), ...draftActions.map((a) => a.id)]).filter(
        (t, index, all) => t.questions.length > 0 || t.skip.length > 0 || t.actions.length > 0 || (carries && index === all.length - 1),
      );
      // Aimed at a session that never wrote here: the reply carrying the words goes to it alone (`to`). When that
      // reply would also answer another session's own questions, it splits in two: the answers go to the session
      // that asked them, with no words, and the words go only to the aimed one. Each half keeps its own key.
      const wordsTo = aimed && !aimedAt && carries ? aimedAway : undefined;
      // A comment on another session's message rides a reply to that message (routeSendAnnotations).
      const { targets, carried } = routeReplyContents(current, plain, pendingAnnotations, words !== '' || uploads.length > 0 || shipping !== null || !!handingTo, planMessageOf(planMark, current.messages));
      if (targets.length === 0) {
        setError(unsavedOf(current.thread_id).length > 0 ? waitingWords(current) : 'Write a reply or pick an answer first.');
        return;
      }
      /** One request of this Send: its target, the key it keeps across retries, its comments, and where it goes. */
      const parts = targets.map((t) => ({ target: t, key: replyKeyOf(t.message), own: carried.get(t.message.id) ?? [], wordsTo: undefined as typeof wordsTo }));
      if (wordsTo && parts.at(-1)!.target.message.id === plain.at(-1)?.message.id) {
        const tail = parts.at(-1)!;
        const t = tail.target;
        const wordsPart = { target: { message: t.message, questions: [], skip: [], actions: [] }, key: `w:${wordsTo.session}`, own: tail.own, wordsTo };
        // Where the tail's own answers go: their asker, or (it ended) the live agent the pill names.
        const owner = t.message.author.kind === 'agent' ? (t.message.author.session ?? null) : null;
        const answersTo = to && 'session' in to && owner && sendEnded.has(owner) ? to.session : owner;
        if ((t.questions.length > 0 || t.skip.length > 0 || t.actions.length > 0) && answersTo !== wordsTo.session) {
          tail.own = [];
          parts.push(wordsPart);
        } else {
          // One agent gets both: one reply, as before.
          parts[parts.length - 1] = { ...wordsPart, target: t };
        }
      }
      const lastKey = parts.at(-1)!.key;
      const planKey = planPartKey(parts, planMark, current.messages); // the reply to the plan's session carries the card's answer
      // Every tag of this Send (the words', the pill's other recipients' and every carried comment's), once each, on the last reply.
      const { sendTags, ownTag } = replySendTags(
        parts, [...taggedIds, ...pillExtra], { typed: typedTags, draft: draftTags, words: sendWords, seen: seenTags, fullNames: authors.had },
        tagSeam ? null : tagOpts, // a coordinator's chat: a tag (words' or a comment's) names the agent to use, and goes to no one
        sendMode,
        addedIds(pillExtra, rcptAgents), // picked under "Add an agent": added, as "Add instead" adds
      );
      const starts = startsNamed(box.open ? typedTags : (draftTags ?? []).map((tag) => tag.session), [...listOpts, ...seenTags.values()]);
      if (!starts) return fail(START_NOT_HERE); const makesSwarm = box.open && !!swarmAddOffer(swarmAdd.link, typedTags.flatMap((id) => seenTags.get(id) ?? []), tagMode)?.armed; // as the line under the box says
      // The line under the sent reply names the pill's recipients as the pill does ("Claude Code (plannotator)").
      // A typed `@` keeps its own label: the words carry it, and the sent reply paints it from the label.
      const pillNamed = new Set(pillExtra.filter((id) => !taggedIds.includes(id)));
      if (pillNamed.size > 0) {
        for (const [id, list] of sendTags) sendTags.set(id, list.map((t) => (pillNamed.has(t.session) ? { ...t, label: rcptAgents.find((r) => r.session === t.session)?.label ?? t.label } : t)));
      }
      // Left during the lookup or the claim: the keys now are the other thread's, so nothing goes (the claim kept the words).
      if (!kept && left()) return;
      // A Send given up whose record a gone page kept came back while another thread's Send was on its way: its keys now.
      if (!kept && !sendKeys.current && earlier?.late) [sendKeys.current, sendContents.current] = [earlier.late.keys, earlier.late.contents];
      const keys = kept?.keys ?? sendKeys.current ?? new Map<string, string>();
      // One key per session's reply (and one for words aimed away from it), kept for a retry.
      for (const p of parts) if (!keys.has(p.key)) keys.set(p.key, p.key === lastKey ? preview.key : newUuid());
      // A retry whose words, files or annotations changed, or that carries a pick or skip the last try did
      // not: each reply carrying them is a new one (a replay of the old key would drop the new answer). A pick
      // that went with the last try and is now sent only leaves the list, which keeps the key.
      const contents = sendContentsOf(parts, (p) => (p.key === lastKey ? [words, uploads, sendTags.get(lastKey) ?? [], p.wordsTo ?? null, sendQuote ?? null, ...(starts.length ? [starts] : [])] : null), (p) => (p.key === planKey ? planMark : undefined));
      for (const id of replyKeysToRenew(kept ? kept.contents : sendContents.current, contents)) keys.set(id, id === lastKey ? preview.key : newUuid());
      if (here()) [sendKeys.current, sendContents.current] = [keys, contents];
      sentKeys = { keys, contents };
      // The words and the annotations ride the last reply, after its picks;
      // a comment on another session's message rides the reply to it. The
      // skills each reply's words and comments reference ride it too, as one
      // block at its end (skills.ts: a human-only skill's SKILL.md pasted in, its folder named).
      for (const [index, part] of parts.entries()) {
        const { target, own } = part;
        const last = index === parts.length - 1;
        const annotationsFeedback = own.length > 0 ? await buildFeedback(own) : '';
        const skills = await inboxSkillsBlock([last ? words : '', ...annotationSkillTexts(own)], INBOX_REPLY_SKILL_AUDIENCE, undefined, skillFilter, thread.thread_id);
        const feedback = withSkillsBlock(annotationsFeedback, skills);
        // The agents tagged anywhere in this Send ride the last reply (a tag in a file comment sends the whole reply).
        const tags = sendTags.get(part.key) ?? [];
        const files = withPictures(last ? uploads : [], own);
        requests.push({ messageId: target.message.id, input: {
          idempotency_key: sentKeys.keys?.get(part.key) ?? newUuid(),
          words: last ? replyWordsWithMentions(thread.thread_id, words) : '',
          questions: target.questions,
          ...(target.skip.length > 0 ? { skip: target.skip } : {}),
          ...(target.actions.length > 0 ? { actions: target.actions } : {}),
          ...(feedback ? { feedback } : {}),
          ...(own.length > 0 ? { annotation_ids: own.map((r) => r.id) } : {}),
          // From the floating box, the file on screen rides the reply that carries the words (the server drops it when a comment on that file already names it).
          ...(last && options.stayFull && file && fileAttachment ? { viewing: replyViewingOf(fileAttachment, file, current.messages) } : {}), ...(last ? canvasReply.sketch() : {}), // and from the thread's canvas, what the agent reads of it
          // The pasted files ride the reply that carries the words, as attachments.
          ...(files.length > 0 ? { uploads: files } : {}),
          // The message the words answer (approval "inbox-reply-quote") rides the reply that carries them.
          ...(last && sendQuote && words.trim() !== '' ? { quote: sendQuote } : {}),
          ...(tags.length > 0 ? { tags } : {}), ...(last ? ownTag : {}), ...(last && starts.length > 0 ? { starts, ...(makesSwarm && swarmAdd.link?.starts ? { swarm: true as const } : {}) } : {}),
          ...(part.key === planKey && planMark ? { plan: planMark } : {}),
          // The reply that carries the box's words: their draft goes with the Send (that draft, or one holding exactly these words when the `updated_at` they were saved as is not known here).
          ...(last && sendClears ? { clear_draft: draftSavedAs ?? '' } : {}), ...(last && shipping !== null ? { ship_it: true as const } : {}),
          // Only a message an ended session of this Send asked goes to the session picked; an answer to a live session's message still goes to that session. The words aimed with the pill at a session that never wrote here go to it alone.
          ...(part.wordsTo
            ? { to: part.wordsTo }
            : to && target.message.author.kind === 'agent' && !!target.message.author.session && sendEnded.has(target.message.author.session) && ('session' in to || target.message.author.session === asking?.session)
              ? { to }
              : {}),
        } });
      }
      // The tiles this Send carries, by the uploads its requests carry: a file pasted while it is in flight stays.
      sentUploads = requests.flatMap((r) => r.input.uploads ?? []);
      total = requests.length;
      noteLeftBehind(requests.at(-1)!.input.idempotency_key, unsavedOf(current.thread_id).length);
      drawing.carries(requests.at(-1)!.input.idempotency_key, preview.answers.length ? pendingReply(here() ? threadRef.current : current, drawnWords, new Map(), [], authors.nameOf, undefined, undefined, previewTo) : undefined);
      /** The reply that handed the thread over (approval "inbox-tag-handoff"), for the toast's Undo. */
      let handedReply: InboxMessageWire | null = null;
      /** The thread as the last reply's answer brought it (that reply asks for it on this Inbox's own threads). */
      let sentRead: ThreadModel | null = null;
      let held = false, writtenId: string | null = null;
      await pendingWelcome.get(sendThread)?.save();
      for (const [index, request] of requests.entries()) {
        if (request.input.words || request.input.ship_it) wordsKey = request.input.idempotency_key;
        postingTo = request.input.to && 'session' in request.input.to ? request.input.to : undefined;
        const last = index === requests.length - 1;
        const answer = await sendReply.mutateAsync({ messageId: request.messageId, input: last && !machine ? { ...request.input, with_thread: true } : request.input, shown: current, later: last ? laterArmedAt(sendThread) : null });
        const written = answer.reply as InboxMessageWire | null;
        if (written?.handoff && !answer.replayed) handedReply = written;
        if (last) {
          sentRead = answer.thread_read ?? null; if (shipping !== null) await shipOnOlder(answer, sendThread);
          if (answer.held) { held = true; drawing.held(answer.held); announce(outboxLine(answer.held, machine)?.text ?? ''); } else if (written) drawing.written((writtenId = written.id));
        }
        uploadsWent(request.input.uploads ?? []);
        went += 1;
      }
      done = true;
      if (!held) drawing.went();
      // A chat leaves focus where the person put it, including in the next draft.
      // From full screen's composer it stays in the card, which says the reply went.
      focusSent.current = !coordinatorChat && !options.stayFull;
      if (!held && options.stayFull) {
        setComposerSentAt(Date.now());
        announce(`Sent to ${replyToNames}.`);
      }
      finishSent(sentUploads, sendClears, sendThread);
      // No toast: the line in the thread says it and holds Undo, and covers nothing. A screen reader hears it.
      if (handedReply) announce(`Handed this thread to ${handoffName(handedReply)}. Your later replies go there. Undo in the thread takes it back for a few seconds.`);
      if (!options.stayFull && here()) setFull(false);
      if (machine) sendEnds.written();
      await (machine && writtenId && onSentThere ? onSentThere(writtenId) : sentRead && onSentRead && (await onSentRead(sentRead)) ? null : onChanged());
      if (handedReply && phone) requestAnimationFrame(() => here() && revealMoveLine(bodyRef.current));
      await swarmAdd.sent(makesSwarm, starts.length > 0); // the add line's Make this a swarm: the thread becomes one now that the agents are in
      await reloadSentFiles();
      focusSentReply(focusSent, () => (here() ? [bodyRef.current, sectionRef.current] : null), byChord);
    } catch (cause) {
      failure = cause;
      if (isSuperseded(cause)) {
        // The race: the agent replaced a picked question as the person sent.
        // Nothing went; the thread is read again and the panel says why.
        await onChanged();
        setGuard(true);
        return;
      }
      // The race: the chosen session ended before the reply went. Its row
      // greys and the next live one is selected; the error says what went
      // when an earlier part of this Send already had.
      const raceTo = postingTo;
      if (raceTo && cause instanceof InboxApiError && cause.code === 'session_not_live') {
        if (pillActive && !chosen) {
          // The pill's list opens with that agent ended (the route choice is gone, approval "inbox-reply-recipient").
          const host = raceTo.host ?? rcptAgents.find((r) => r.session === raceTo.session)?.host ?? null;
          setRcptGone((current) => new Map([...current, [raceTo.session, host]]));
          fail(raceWhat(host, { went, total }));
          rcptAsked.current = true;
          if (!box.open && here()) openBox();
          if (here()) setRcptOpen(true);
        } else {
          setRoute((current) => routeRace(current, raceTo.session, { went, total }));
        }
        if (went > 0) await onChanged();
        void loadLive();
        return;
      }
      const failed = sendFailure(cause, onChanged);
      fail(failed.line);
      if (here()) setErrorDetails(failed.details ? { for: failed.line, text: failed.details } : null);
    } finally {
      const checks = claimed && !done && wordsKey !== null && !(failure instanceof InboxApiError && failure.status >= 400 && failure.status < 500);
      if (done) drawing.read();
      else if (!checks) drawing.stopped();
      if (claimed && !done) {
        let wentAnyway: 'yes' | 'unknown' | 'no' | 'gone' = 'no';
        if (checks) {
          wentAnyway = await replyLanded(sendThread, wordsKey!);
          if (wentAnyway !== 'yes') drawing.stopped();
        }
        if (wentAnyway === 'yes') {
          drawing.went();
          finishSent(sentUploads, sendClears, sendThread);
          fail(null);
          announce('Your reply went.');
          void Promise.resolve(onChanged()).finally(drawing.read);
          void reloadFiles();
        } else if (wentAnyway === 'gone') {
          replyDraft.release(sendThread);
          fail(THREAD_GONE_TEXT);
        } else if (wentAnyway === 'unknown' || (checks && gaveUp(failure))) {
          // Not known (the Inbox may be down), or not there yet after a POST given up with no answer (it may still be
          // on its way: `late`, watched for, its keys kept): the draft stays as it is on the server, the box keeps the
          // words, and the next Send of them first looks for this reply (unconfirmed).
          replyDraft.release(sendThread);
          unconfirmed.set(sendThread, unconfirmedSend(wordsKey!, sendWords, sentUploads, requests, gaveUp(failure) || unconfirmed.get(sendThread)?.late ? sentKeys : undefined));
          fail(SEND_MAY_NOT_HAVE_GONE);
          void replyDraft.keepRefused(sendThread, sendWords, { unknown: true });
        } else {
          replyDraft.release(sendThread);
          const boxHere = here() && !!sectionRef.current && boxRef.current.open; // on the screen or away
          // Not waited for: the words are marked as theirs at once, and the box comes back as the drawn message goes.
          void replyDraft.keepRefused(sendThread, sendWords, { away: !boxHere });
          const text = boxHere ? replyText.get() : '';
          // The pane gone, its box cannot be read: the draft still holds the words and the files (or the conflict does).
          const files = boxHere ? replyFiles.draftFiles(text) : [];
          if (text.trim() !== '' || files.length > 0) replyDraft.saveNow(text, files);
        }
      }
      if (lineAway && here() && sectionRef.current) setError(lineAway);
      else if (lineAway) sendErrors.set(sendThread, lineAway);
      commentWrites.stop();
      releasePicks?.();
      if (!done && boxFiles) replyFiles.letGo(boxFiles.keys);
      threadSendEnds();
      sendEnds.finish();
      if (sendingFromComposer.current) focusCardAgain(sendingFromComposer);
    }
  };
  latestSend.current = send;

  const resolve = async (next: boolean) => {
    setError(null);
    if (onArchive) {
      onArchive(next);
      return;
    }
    try {
      await inboxApi.resolve(root.id, next);
      await onChanged();
    } catch (cause) {
      footHeld.say(cause, 'The thread did not change.');
    }
  };

  // The last message is the person's: say where it is. A New message names
  // the session's host it went to, and is delivered as a turn (step 8). The
  // Inbox's own notes (Mark read's set-aside note, a late Undo's reopened
  // note) are read past: they are not the person's reply, and the line stays
  // on the reply before them.
  const last = lastNonNote(thread.messages) ?? thread.messages[0]!;
  // A launched session's permission prompts (with launch on): each is its own card (PermissionCard), the
  // reply that carried its answer is not shown (the card says it), nor the follow-up that withdrew one
  // (the card says that too). While the session waits on one, the card's header is the run line. The tick rail reads the same rule (thread/drawnMessages.ts).
  const isPermMessage = (m: InboxMessageWire) => isPermissionPrompt(m, promptsOn);
  const permMessages = thread.messages.filter(isPermMessage);
  const permAnswerReplies = permissionAnswerReplies(permMessages);
  const permWaiting = permMessages.some((m) => !isOthersPrompt(m, otherPrompts) && (m.questions ?? []).some((q) => q.state === 'open' || q.state === 'picked'));
  const runInCard = permWaiting && runLine?.state === 'waiting_answer';
  const newestId = thread.messages.at(-1)?.id ?? null;
  // A card arrived after the open only when the open's first fresh read did not have it (PermissionCard `arrived`).
  // Before that read lands, `thread` may be a copy from an earlier visit, so nothing counts as arrived.
  const arrivedAfterOpen = (id: string) => !!openedWith && !openedWith.has(id);
  const permFollowUp = (m: InboxMessageWire): string | null => {
    const by = m.questions?.[0]?.superseded_by?.message_id;
    return by ? (thread.messages.find((x) => x.id === by)?.body.trim() ?? null) : null;
  };
  // The session already switched to Full permissions from an earlier prompt: no confirm again (the store's rule too).
  const permFullUsed = (m: InboxMessageWire): boolean => {
    const session = m.author.kind === 'agent' ? m.author.session : null;
    return permMessages.some(
      (x) => x.id !== m.id && x.author.kind === 'agent' && x.author.session === session && (x.questions ?? []).some((q) => q.state === 'sent' && !!q.answer?.selected.includes(INBOX_PERMISSION_FULL)),
    );
  };
  const messagesById = useMemo(() => new Map(thread.messages.map(m => [m.id, m])), [thread.messages]);
  const mediaHost: MediaHost = { threadId: thread.thread_id, projectRoot: thread.project.root, readOnly: (file) => { const sent = messagesById.get(file.message_id); return !sent || fileReadOnly(sent); } };
  const askedBy = (message: InboxMessageWire) => message.reply_to ? messagesById.get(message.reply_to) : undefined;
  const feed = useMemo(() => questionsOnly.on || !sendsDrawn.length ? thread.messages : replyFeed(thread.messages, sendsDrawn), [questionsOnly.on, sendsDrawn, thread.messages]);
  const contexts = useMemo(() => {
    if (!coordinatorChat) return null;
    const drawn = drawnMessages(feed, { launchOn: promptsOn, hidden: hiddenEarlier });
    return replyContexts(feed.filter(m => !m.taken_back_at && drawn(m)), sentAnswersByReply);
  }, [coordinatorChat, feed, promptsOn, hiddenEarlier, sentAnswersByReply]);
  // The other way round, in every thread: the replies the person's message links down to (repliesTo.ts).
  const replyLinks = useMemo(() => repliesBelow(feed.filter(drawnMessages(feed, { launchOn: promptsOn, hidden: hiddenEarlier })).filter(m => !m.taken_back_at)), [feed, promptsOn, hiddenEarlier]);
  const jumpToReply = (messageId: string) => jumpTo({ kind: 'message', messageId, ring: true });
  // A reply the person sent to another session names the session that took it
  // ("Claude Code (another session)" when it is the asker's own host).
  const toName = (message: InboxMessageWire, to: { host: string; session: string }) => // two agents: as the "to" list names it
    authors.sessionName(to.session) ?? (isRedirected(message) ? redirectedName(to, askedBy(message), thread.messages) : addresseeName(to.host, to.session));
  // Where the person's last message is addressed: its own `to`, or, for a reply in a thread the
  // person started, the thread's (the server hands it to that session), unless it answers another
  // session that wrote in it (that session takes it, as any plain reply).
  const earlierDelivered = (message: InboxMessageWire): string | null => {
    if ((message === last && !lastIsEarlier) || !isPersonAuthor(message.author) || (isInboxNote(message) && !isInboxAssistantRelay(message)) || !isDelivered(message, root) || inboxTagsOnly(message, askedBy(message))) return null;
    const name = message.delivery ? toName(message, message.delivery) : message.to ? toName(message, message.to) : recipientName(askedBy(message));
    return message.delivery?.at ? `Delivered to ${name}, ${whenTime(message.delivery.at)}` : `Delivered to ${name}`;
  };
  const lastTo = isPersonAuthor(last.author) && (!isInboxNote(last) || isInboxAssistantRelay(last)) && !inboxTagsOnly(last, askedBy(last)) ? (last.to ??(startedTo && last.reply_to && !isOtherAgent(askedBy(last), startedTo) ? startedTo : null)) : null; // only its tags get one (Add an agent)
  // The session the person's last reply goes to, when its connection wakes it: a message addressed to a
  // session (`lastTo`), or a reply to an agent message sent through a waking connection (`wakes`).
  const repliedTo = isPersonAuthor(last.author) && !lastTo ? askedBy(last) : undefined;
  const askedSession = repliedTo?.author.kind === 'agent' && repliedTo.author.session && !isInboxPermissionSession(repliedTo.author.session) ? repliedTo.author.session : null; // a permission answer waits on no session
  // Its connection wakes it when the asking message came through one (`wakes`), or, for a message sent
  // another way from such a session (the stdio shim run inside Claude Code), when that session polls now.
  const wakingSession = askedSession && repliedTo?.wakes === true ? askedSession : null;
  const replySession = lastTo?.session ?? askedSession;
  const shownRun = runLineSpeaks(runLine, replySession ?? root.to?.session ?? null, launchedAt) ? runLine : null;
  const listHome = !resolved && !(guard && staleQuestions.length > 0) && newMessage?.kind !== 'compose' && (box.open || !(route.open && asking));
  // An ordinary thread draws no line for it (parts/ThreadWork.tsx): only the run's notices.
  const footWork = (listHome || !coordinatorChat) && shownRun?.state === 'working' && !shownRun.own;
  const work = useThreadWork({
    threadId: thread.thread_id, machine: machine?.id ?? null, feed, hidden: parked || covered || questionsOnly.on,
    inFoot: listHome, launched: !!shownRun, coordinator: coordinatorChat, onJump: messageId => jumpTo({ kind: 'message', messageId }), onPanel: showSubagents,
  });
  const runInMessage = !!shownRun && !coordinatorChat && !footWork;
  const [stopSlot, setStopSlot] = useState<HTMLElement | null>(null);
  // Replacing a receipt can briefly clamp WebKit's scrollTop during commit without a net resize.
  useLayoutEffect(() => followEnd.settle(), [followEnd, thread, shownRun, sending, sendsDrawn.length]);
  const replyWaiting = !!replySession && !last.delivery && !(lastTo === null && sent?.checked_at);
  const ackTarget = newestAgentMessage(feed);
  // A 👍 the Inbox sent through to a waking session and that session has not taken yet (the person's reply
  // is not the last message then: the 👍 is offered only before it): its line reads the same connection.
  const ackSession = ackTarget?.author.kind === 'agent' && ackTarget.author.session ? ackTarget.author.session : null;
  const ackWaiting = ackSession && ackTarget?.ack?.note_id && !ackTarget.ack.delivered_at && readsConnection(ackTarget.wakes, ackTarget.author.kind === 'agent' ? ackTarget.author.host : null) ? ackTarget : null;
  const recipientSession = replySession ?? (ackWaiting ? ackSession : null);
  const waitingOnWake = replyWaiting || (!replySession && ackWaiting !== null);
  // How that session is connected now ("Queued", "Sending", Send now), and, for compose, whether it
  // stopped before it took it (after the asker grace). Read every few seconds while the reply waits.
  const { model: pendingLive, load: loadPendingLive } = useLiveSessions(thread.thread_id, recipientSession, waitingOnWake, 3_000, parked);
  const undelivered = !!lastTo && !last.delivery && ((pendingLive?.asker?.session === lastTo.session && pendingLive.asker.live === false) || lastTo.host === INBOX_ASSISTANT_WAITING_HOST); // the Inbox assistant's could-not-place: no session will ever take it
  // Taken by that session's connection, which stopped while delivering it (it may move), or taken with no turn started (Try again).
  const { stuck, noTurn } = askerMarks(pendingLive, replySession, last);
  useLostReplies(thread.messages, row, onChanged, unfold);
  const recipientConnection = pendingLive?.asker?.session === recipientSession ? pendingLive?.asker?.connection : undefined;
  const ackConnection = ackWaiting && !replySession && pendingLive?.asker?.session === ackSession ? pendingLive.asker.connection : undefined;
  // A reply that tags agents (approval "inbox-tag-agents", Lines): one line per tagged session, each with
  // its own state and Send now, under the owner's line. Their connections are read while one still waits.
  const lastTags = isPersonAuthor(last.author) && !isInboxNote(last) ? messageTags(last) : [];
  // A reply waiting on a gone launched agent can still move: not taken, not archived. The line offers it while another session could take it.
  const waitingCanMove = !!lastTo && !startWithdrawn(last) && !isDelivered(last, thread.messages[0]!) && !resolved;
  const anotherCanTake = (pendingLive?.sessions ?? []).some((s) => s.session !== lastTo?.session && !lastTags.some((tag) => tag.session === s.session && tag.delivery && !tag.handed_away));
  const runLineEl = shownRun && <RunLine run={shownRun} canOpen={!!openTerminal} canReaddress={waitingCanMove && anotherCanTake} machine={machine?.id ?? null} machineName={machine?.name ?? null} onChanged={() => onRunChanged?.()} onChangeUrl={changeCloneUrl} />;
  const ownerHost = lastTo?.host ?? (repliedTo?.author.kind === 'agent' ? (repliedTo.author.host ?? null) : null);
  const waitingTags = lastTags.filter((t) => readsConnection(t.wakes, t.host) && !t.delivery).map((t) => t.session);
  const { connections: tagConnections, load: loadTagConnections } = useTagConnections(thread.thread_id, waitingTags, waitingTags.length > 0, parked);
  const tagLines = replyTagLines(last, lastTags, (tag) => authors.sessionName(tag.session), (tag) => tagName(tag, ownerHost, replySession), tagConnections, whenTime);
  const lineInputs = {
    time: whenTime, sendingNow: !!last.deliver_now_at, connection: recipientConnection, stuck, noTurn, handed: handedItem(recipientConnection, last.id), together: last.delivery?.together,
    ...waitInputs(recipientConnection, last.id, { ...last, into_turn: last.delivery?.into_turn ?? null }),
  };
  const deliveredNow: DeliveryLine | null =
    !isPersonAuthor(last.author) || inboxTagsOnly(last, askedBy(last)) || startWithdrawn(last)
      ? null
      : lastTo
        ? deliveryLine({
            name: last.delivery ? toName(last, last.delivery) : last.to ? toName(last, last.to) : (authors.sessionName(lastTo.session) ?? addresseeName(lastTo.host, lastTo.session)),
            deliveredAt: last.delivery?.at ?? (recipientConnection?.polls ? (sent?.checked_at ?? null) : null),
            // A Codex reply whose `codex queue` ran out of time may not have gone: saved, not queued.
            wakes: !recipientConnection?.polls && !uncertainItem(recipientConnection, last.id, last),
            undelivered: undelivered ? { host: authors.sessionName(lastTo.session) ?? addresseeName(lastTo.host, lastTo.session), ...(lastTo.host === INBOX_ASSISTANT_WAITING_HOST ? { assistant: true } : {}) } : null,
            ...lineInputs,
          })
        : deliveryLine({
            name: recipientName(repliedTo),
            // A reply that tags agents: the owner's own delivery, never another recipient's.
            deliveredAt: lastTags.length > 0 ? (last.delivery?.at ?? sent?.recipients?.find((r) => r.owner)?.delivered_at ?? null) : (sent?.checked_at ?? null),
            readBy: sent?.read_by ? hostName(sent.read_by) : null,
            wakes: (wakingSession !== null || (askedSession !== null && recipientConnection != null)) && !uncertainItem(recipientConnection, last.id, last),
            askerEnded: wordsEnded && wordsAsking && !(repliedTo && inboxSessionlessSend(repliedTo)) ? { name: wordsAsking.name } : null, // never for a reply to a script's post
            ...lineInputs,
          });
  // A hand-off inside its Undo window (approval "inbox-tag-handoff") goes to nobody yet: its line says when.
  const heldHandoff = isPersonAuthor(last.author) && !!last.handoff && !last.handoff.settled_at && !last.handoff.undone_at;
  const cloudLast = isPersonAuthor(last.author) && (!isInboxNote(last) || isInboxAssistantRelay(last)) && (last.cloud_wake != null || (isInboxCloudHost(lastTo?.host) && !recipientConnection?.polls && !last.delivery)) ? last : null;
  // The earlier messages that wait on the same agent go in with the last one: its line speaks for all (approval "inbox-send-all").
  const waitingAlso = deliveredNow?.wait && tagLines.length === 0 ? waitingWith(thread.messages, last, recipientConnection) : [];
  const delivered: DeliveryLine | null = cloudLast
    ? null
    : heldHandoff && deliveredNow
      ? { state: 'queued', text: `Goes to ${handoffName(last)} once the Undo window ends.` }
      : waitTogether(deliveredNow && { ...deliveredNow, text: withLeftBehind(last.idempotency_key, deliveredNow.text) }, waitingAlso, recipientConnection);
  // A reply the T3 wake cannot put in (its thread's machine says why): one line with the fix, until it is delivered.
  const t3Waits = delivered && !last.delivery && !last.taken_back_at && (delivered.state === 'saved' || delivered.state === 'queued') ? inboxT3WaitOf(last) : null;
  const t3Wait = t3Waits === 'queued' || !handedItem(recipientConnection, last.id) ? t3Waits : null;
  // No Send now because that session runs an older plugin than a restart loads (the "Steps" line,
  // owner approval "restart-warning"): only while the reply waits for a working session.
  const restart = delivered?.state === 'queued' && !last.deliver_now_at ? restartNote(recipientConnection) : null;
  const restartName = restartNameOf(restart, lastTo, repliedTo, asker, authors.sessionName);
  const ownerLineName = ownerLineNameOf(last, lastTo, repliedTo, toName, recipientName, authors.sessionName);
  const { sendNowState, sendNow, sendNowError, tagSendNow, sendTagNow, held: sendHeld } = useSendNow(last.id, onChanged, loadPendingLive, loadTagConnections, footHeld.scope);
  const { takeBack, takeBackOf } = useThreadTakeBack({
    threadId: thread.thread_id,
    messages: thread.messages,
    allowed: !sending && (!machine || (machine.marks ?? []).includes('take-back')),
    lastBlocked: (message) => message === last && (delivered?.state === 'delivered' || delivered?.state === 'undelivered' || handedItem(recipientConnection, last.id)),
    nameOf: (message) => (message.to ? toName(message, message.to) : recipientName(askedBy(message))),
    settle: () => (boxRef.current.open ? replyDraft.settle(boxRef.current.text, replyFiles.draftFiles(boxRef.current.text)) : replyDraft.settle(null)),
    reload: async () => (await replyDraft.reload(() => null))?.draft,
    fill: (body, files, late) => {
      setBox({ open: true, text: body });
      takeDraftFiles(late ? draftFilesWithMine(files) : [...files], body, late ? 'add' : 'replace');
    },
    compose: (draft) => onTakenBack?.(draft),
    changed: onChanged, scope: footHeld.scope, typed: () => (boxRef.current.open ? boxRef.current.text : ''),
  });
  const takeBackLast = gone ? null : takeBackOf(last);
  // A plain reply saved for a session that ended (or one its session will never deliver): Send to another session, and Resume where it can (compose/ResumeSession.tsx).
  const savedFor = (delivered?.ended || delivered?.stuck || delivered?.inboxOff) && !lastTo && askedSession && !isDelivered(last, thread.messages[0]!) ? askedSession : null;
  const savedCard = !!savedFor && !!delivered?.ended && !shownRun && !t3Wait && !delivered.wait && tagLines.length === 0;
  const takingBack = (takeBack.state?.id === last.id && takeBack.state.busy) || (sendNowState?.id === last.id && sendNowState.busy) || sendHeld.now.waiting, sendingNow = takingBack; // one write for the reply at a time: Take back and Send now both busy while either is on its way (held too)

  // Take a hand-off back inside its Undo window (the toast's Undo, or the line's): the reply goes as an Ask.
  const { state: handoffUndo, undo: undoHandoff, held: handoffHeld } = useHandoffUndo(onChanged, announce, footHeld.scope);
  // The lines that say who the thread is with now (thread/threadMoves.ts): a hand-off not taken back and the sessions a
  // reply added, above that reply, and an agent the person removed. The given name, else the header's (a removed one's
  // title), else the tag's label or the agent.
  const threadMoves = threadMovesOf(thread, (session, fallback, kind) => (kind === 'handoff' ? null : authors.sessionName(session)) ?? givenName(agentNames, session) ?? (kind === 'removed' ? labelOf(sessionLabels, session) : null) ?? fallback);
  const moveLine = (move: ThreadMove, message?: InboxMessageWire) => {
    const handoff = move.kind === 'handoff' && message ? message : null;
    const mine = !!handoff && handoffUndo?.id === handoff.id;
    const undo = handoff ? { busy: mine && (handoffUndo!.busy || handoffHeld.waiting), error: mine ? handoffUndo!.error : null, view: handoffHeld.view, onUndo: () => void undoHandoff(handoff.id) } : null;
    const key = move.at ? `${move.kind}-${move.session}-${move.at}` : `move-${message?.id}`;
    return <ThreadMoveLine key={key} move={move} time={whenTime(move.at ?? message?.created_at ?? '')} quiet={sessions.length > 1} held={!!handoff && !handoff.handoff?.settled_at} undo={undo} />;
  };

  const waitingHoldsUp = [...new Set(lastAgent.questions?.filter((q) => q.state === 'open').flatMap((q) => q.holds_up) ?? [])];
  const [holdsOpen, setHoldsOpen] = useState(false);

  // The note sits at the top of the foot before the person replies: with the
  // reply box open, or with something waiting to send, or while the agent's
  // message is the last one. Never over the choice, the stale guard, a New
  // message, or a resolved thread; once the person's reply is the last
  // message, its own line says where it went.
  const showAskerNote =
    askerEnded &&
    asking !== null &&
    !route.open &&
    !(guard && staleQuestions.length > 0) &&
    newMessage?.kind !== 'compose' &&
    (box.open || waiting || !isPersonAuthor(last.author));

  // Re-ask (approval "inbox-reask"): one note per session that still has an
  // open question here, asking it for them again in one message (reask.ts).
  const reaskList = resolved && !cameBack ? [] : reaskTargets(thread.messages, liveMessage);
  const reaskShown = reaskOffered(reaskList, thread.messages.filter(liveMessage));
  const reaskOpen = reaskList.reduce((n, t) => n + (t.kind === 'reask' ? t.open : 0), 0);
  const [reasking, setReasking] = useState(false);
  /** One idempotency key per target message, kept for a retry. */
  const reaskKeys = useRef<Map<string, string> | null>(null);
  const sendReask = async (routed = false) => {
    if (reasking || reaskList.length === 0) return;
    const notes = reaskList.filter((t) => t.kind === 'reask');
    // The one session asked has ended and another is live: who asks again is the person's choice, as for a reply.
    const single = notes.length === 1 ? notes[0]! : null;
    const routable = !!single && !!asking && single.session === asking.session && askerEnded && anyOtherLive;
    if (routable && !routed) {
      setError(null);
      setRouteFor('reask');
      setRoute((current) => mergeRouteRows({ ...current, open: true, error: null, focus: current.focus + 1 }, asking!, live));
      return;
    }
    const chosen =
      routed && route.selected && route.selected !== LEAVE && route.selected !== asking?.session
        ? (route.rows.find((row) => row.live.session === route.selected && !row.ended)?.live ?? null)
        : null;
    const to = chosen ? { host: chosen.host, session: chosen.session } : undefined;
    setReasking(true);
    toEnd();
    setError(null);
    let went = 0;
    let total = 0;
    /** Opens the line of saves again once this Re-ask has gone. */
    let releasePicks: (() => void) | null = null;
    try {
      // A pick still being saved goes too: wait for it, then take the targets
      // from the thread as saved (threadRef), not as drawn when Re-ask was
      // pressed: a note just saved has a newer revision, a question just
      // picked is no longer open. One that was not saved stops it, as it stops a Send.
      releasePicks = await pickQueue.forSend();
      if (!releasePicks) {
        pickNotSaved();
        return;
      }
      const targets = resolved && !cameBack ? [] : reaskTargets(threadRef.current.messages, liveMessage);
      const freshNotes = targets.filter((t) => t.kind === 'reask');
      // The routed note follows the session the person chose for, wherever its latest message is now.
      const routedNote = single ? (freshNotes.find((t) => t.session === single.session) ?? null) : null;
      total = targets.reduce((n, t) => n + (t.kind === 'picks' ? t.replies.length : 1), 0);
      if (!reaskKeys.current) reaskKeys.current = new Map();
      const keyFor = (id: string) => {
        const key = reaskKeys.current!.get(id) ?? newUuid();
        reaskKeys.current!.set(id, key);
        return key;
      };
      // A session with only picks: a plain reply carries them, so the Re-ask strands none (owner's rule 2).
      for (const target of targets.filter((t) => t.kind === 'picks')) {
        for (const reply of target.replies) {
          await inboxApi.reply(reply.message.id, { idempotency_key: keyFor(`picks:${reply.message.id}`), words: '', questions: reply.questions });
          went += 1;
        }
      }
      for (const target of freshNotes) {
        await inboxApi.reask(target.message.id, { idempotency_key: keyFor(target.message.id), ...(to && target === routedNote ? { to } : {}) });
        went += 1;
      }
      reaskKeys.current = null;
      setRoute(CLOSED_ROUTE);
      setRouteFor('reply');
      await onChanged();
    } catch (cause) {
      if (to && cause instanceof InboxApiError && cause.code === 'session_not_live') {
        setRoute((current) => routeRace(current, to.session, { went, total }));
        void loadLive();
        return;
      }
      const why = cause instanceof InboxApiError ? cause.message : 'Try again.';
      setError(went > 0 ? `${went} of ${total} went; the rest did not. ${why}` : `Nothing was asked again. ${why}`);
      if (went > 0) await onChanged();
    } finally {
      releasePicks?.();
      setReasking(false);
    }
  };

  // Request guided review (the header's ⋯, guideRequest.ts): the person's reply asking for a guided review of the
  // thread's code changes, to the session a typed reply reaches. Hidden on an archived thread, for a host that gets
  // no guided reviews, and while the session it would reach has ended, as the window knows it. That session is the
  // target's (after a hand-off, the new owner's), read with the asker's liveness when it is the same session, else
  // on its own.
  const guideTarget = guideRequestTarget(thread);
  const guideSession = guideTarget && guideTargetCanEnd(guideTarget) ? guideTarget.to.session : null;
  const guideWatch = guideSession !== null && guideSession !== askerToWatch ? guideSession : null;
  const { model: guideLive } = useLiveSessions(thread.thread_id, guideWatch, guideWatch !== null, undefined, parked);
  const guideLiveNow = guideSession === null ? null : guideSession === askerToWatch ? live : guideLive;
  const guideEnded = guideSession !== null && guideLiveNow?.asker?.session === guideSession && guideLiveNow.asker.live === false;
  const guideOffered = guideTarget !== null && !guideEnded;
  /** One request at a time (a double click sends one). */
  const requestingGuide = useRef(false);
  /** The key of a request that did not land, kept for a retry of that same request: the message it answers, and the key. */
  const guideKey = useRef<{ message: string; key: string } | null>(null);
  /**
   * An ordinary reply of words alone, through the reply route: stored, shown as the person's message with its
   * Delivered or Queued line, and waking the session as a typed reply does. The reply box, its draft, picks and
   * comments are left as they are: the request carries none of them.
   */
  const requestGuide = async () => {
    if (requestingGuide.current || sending) return;
    const target = guideRequestTarget(threadRef.current);
    if (!target) return;
    requestingGuide.current = true;
    toEnd();
    setError(null);
    // A retry of the same request keeps its key; a request to another message (another thread, or the agent wrote
    // again) is a new one, never a key the Inbox has seen on another reply (`idempotency_key_reused`).
    if (guideKey.current?.message !== target.message.id) guideKey.current = { message: target.message.id, key: newUuid() };
    try {
      await inboxApi.reply(target.message.id, { idempotency_key: guideKey.current.key, words: GUIDE_REQUEST_WORDS, questions: [] });
      guideKey.current = null;
      announce(`Asked ${hostName(target.to.host)} for a guided review.`);
      await onChanged();
    } catch (cause) {
      setError(`The guided review request was not sent. ${cause instanceof InboxApiError ? cause.message : 'Try again.'}`);
    } finally {
      requestingGuide.current = false;
    }
  };

  // Open questions in this thread (approval "inbox-thread-open-questions", option A): the "N open questions"
  // button lists them (Re-ask at its foot), and a row takes the person to the card (unfolding its message).
  const openQFromServer = resolved && !cameBack ? { questions: [], replaced: 0 } : threadOpenQuestions(thread.messages, liveMessage);
  // Its open action items too (owner, 2026-10-30): counted beside the questions and listed after them.
  const openActions = resolved && !cameBack ? [] : threadOpenActions(thread.messages, liveMessage);
  const planWaiting = usePlanWaiting(thread.messages, resolved && !cameBack); // and a plan waiting for Start (plan/PlanWaiting.tsx)
  // A pick still being saved shows on its row at once, as on its card (a Skip from the list goes quiet: "Skipped").
  const openQ = {
    ...openQFromServer,
    questions: openQFromServer.questions.map((q): OpenQuestion => {
      if (!pending.has(q.id)) return q;
      const answer = pending.get(q.id) ?? null;
      return { ...q, picked: answer !== null, question: { ...q.question, answer, state: answer ? 'picked' : 'open' } };
    }),
  };
  /**
   * Skipping from the list (approval "oq-skip-select", variant A): the select
   * mode's button sets each question skipped or not, exactly as the card's own
   * Skip / Unskip does. The same starting answer (the saved or pending pick,
   * else the question's empty answer as the card builds it from the message),
   * the same toggle (skipToggledAnswer, ui's toggleSkip), and the same save
   * (`pick`, serialized per thread): a pick marked skipped that goes with the
   * next Send. Nothing is sent now. A question already as asked is left alone.
   */
  const setSkippedFromList = (questions: readonly OpenQuestion[], skipped: boolean) => {
    for (const q of questions) {
      const message = thread.messages.find((m) => m.id === q.messageId);
      if (!message) continue;
      const current = pending.has(q.id) ? pending.get(q.id)! : (questionById(q.id)?.answer ?? q.question.answer);
      if ((current?.skipped === true) === skipped) continue;
      const base = current ?? emptyAnswerFor(message, q);
      pick(q.messageId, q.key, skipToggledAnswer(base));
    }
  };
  const endedActions = showAskerNote ? (
    <EndedActions
      sendElsewhere={
        anotherTakes
          ? () => {
              openBox();
              setRcptOpen(true);
            }
          : null
      }
      done={inDone ? 'not-done' : 'done'} onDone={() => onDone?.(!inDone)}
    />
  ) : null;
  // Shown whenever a question is listed (open, or answered in the draft) or an action item waits, or Re-ask or "Decide
  // these" is offered (they live in the list, so never out of reach). Every question answered in the draft: the icon
  // alone, "? ⌄" (approval "reply-bar-pairs": the draft counts those), so the list and its Unskip stay in reach.
  const openQShown = openQuestionsShown(openQ.questions, reaskShown, openActions.length) || decide !== null;
  const measureOpenQuestions = () => (questionsOnly.on ? questionsOnly.measure(openQ.questions, openActions) : measureOpenPlaces(bodyRef.current, foldRef.current, openQ.questions, openActions));

  // The error after a failed Send (or Re-ask) sits ABOVE the button row it belongs to (approval
  // "thread-foot-status-right"), in the two states that have one: the reply box and the closed foot.
  const errorAbove = !resolved && !(guard && staleQuestions.length > 0) && newMessage?.kind !== 'compose' && !(route.open && asking);
  /**
   * Full screen's composer (approval "inbox-fullscreen-composer"): the thread's reply as the card shows and
   * sends it. The card has no words of its own: it shows the box's (or, the box closed, the kept draft's) and
   * writes through `changeReply`, so typing in either is the one draft; Send is this thread's Send.
   */
  const composerShown = !!file && shownFull && !resolved;
  const recovery = !box.open && voice.view.kept && !lateMiss;
  const notSaved = records.find((r) => r.unsaved === 'failed');
  const lineError = error ?? (notSaved ? notSavedLine(notSaved) : null) ?? (recovery ? 'Unfinished dictation in this browser.' : lateMiss ? LATE_VOICE_MISSED : null);
  const lateMissActions = (recovery || lateMiss) && (
    <VoiceRecoveryActions threadId={thread.thread_id} session={voice.session} recovery={recovery} lateMiss={lateMiss} />
  );
  // The card reads the open box's words from `replyText` itself (`words`): a key re-renders the card, never this pane.
  const composer: FullScreenComposerValue | null =
    composerShown
      ? {
          threadId: thread.thread_id,
          phone,
          reply: {
            to: coordinatorReply ?? replyTo,
            value: box.open || sendOutEarlier ? '' : replyDraft.wordsNow(),
            words: box.open && !sending ? replyText : undefined, hasWords,
            onChange: (text) => changeReply(text, true),
            quote: quote && quotedMessage ? { message: quotedMessage, words: quote.words, onRemove: () => setQuote(null) } : null,
            onLateVoice,
            onSend: () => void pressSend({ stayFull: true }),
            sending, enterSends: chatEnter,
            canSend: !voice.others.busy && (hasWords || picksCount > 0 || records.length > 0 || draftActions.length > 0 || (box.open && replyFiles.files.some(sendable)) || draftPastes > 0),
            picks: picksCount,
            annotations: records.length,
            comments: {
              ...commentsListProps,
              // A comment on a message's text shows in the thread: back to it first, and to the passage once it is drawn.
              onOpen: (record) => (record.message ? fileToThread(() => requestAnimationFrame(() => requestAnimationFrame(() => openRecord(record)))) : openRecord(record)),
              list: commentsList?.card ? commentsList : null,
              onList: (next) => setCommentsList(next && { ...next, card: true }),
            },
            files: box.open && !sending ? replyFiles.files : [],
            onFiles: (list) => attachFromComposer(list, true),
            onDropFiles: (list) => attachFromComposer(list, false),
            onPaste: (event) => {
              if (!replyFiles.paste(event)) return;
              openBehind();
              setError(null);
            },
            onRemoveFile: (key) => replyFiles.remove(key),
            onPutBack: (key, field) => replyFiles.putBack(key, field),
            actions: draftActions.length,
            // Questions with no pick (the foot's button also counts picked ones not sent yet), and the open action items.
            openQuestions: unanswered.length,
            openActions: openActions.length,
            conflict: replyDraft.conflict !== null,
            error: footHeld.isHeld(error) ? null : lineError, held: footHeld.isHeld(error) && error ? <HeldLine text={error} machine={machine} at="card" /> : null,
            errorActions: error ? sideCommand.debug(error) ?? undefined : lateMissActions,
            sentAt: composerSentAt,
            onOpenThread: replyInThread,
            tags: composerTags,
            skillFilter,
          },
        }
      : null;
  const errorMore = error !== null && errorDetails?.for === error ? errorDetails.text : null;
  const errorUpdateFor = error !== null && errorUpdate?.for === error && onMachineUpdate ? errorUpdate.machine : null;
  const errorLine = <FootLine line={lineError} held={footHeld.isHeld(error)} machine={machine} above={errorAbove} updateFor={errorUpdateFor} onUpdate={onMachineUpdate} details={errorMore} extra={error ? sideCommand.debug(error) : lateMissActions} />;
  // What describes Send and Edit draft in the closed foot: the draft note (drawn at the row's end on a computer, hidden
  // text on a phone) and what this Send does with the unanswered questions (hidden text; the list shows it).
  const draftNoteId = `ib-foot-draft-${thread.thread_id}`;
  const skipNoteId = `ib-foot-skip-${thread.thread_id}`;
  const footStatusIds = [draftNoteId, waiting && unanswered.length > 0 ? skipNoteId : null].filter(Boolean).join(' ');
  /**
   * The Reply arrow on a message: the pill aims at that message's agent, and the words stay. On an older message the
   * box quotes it; with words selected in the message, those words (approval "inbox-reply-quote"). With nothing
   * selected, on a message no agent wrote after (`arrowReply`), it is a plain Reply, as before (a quote there is dropped).
   */
  const replyToMessage = (message: InboxMessageWire, given?: string) => {
    const pressed = quoteWordsAtPress.current;
    quoteWordsAtPress.current = null;
    if (sendsDrawn.some(d => d.message === message)) return boxRef.current.open ? focusReplyEnd() : openBox(); // on its way: no id to quote yet
    const article = bodyRef.current?.querySelector(`[data-message-article="${CSS.escape(message.id)}"] .ib-msg`) ?? null;
    const words = given ?? (pressed?.id === message.id ? pressed.words : null) ?? selectedWordsIn(article);
    const { quote: arrowQuote, aim: session } = arrowReply(thread.messages, message, words, !!quoteRef.current);
    // Explicit Reply in a chat always quotes its message, including the latest one.
    if (coordinatorChat && !words) nextChat.selectQuote({ of: message.id });
    else if (arrowQuote !== undefined) nextChat.selectQuote(arrowQuote);
    if (words) window.getSelection()?.removeAllRanges();
    // The box open already: focus goes to it, the caret after its words (never left on the arrow, where keys are shortcuts).
    if (!pillActive || !session) return boxRef.current.open ? focusReplyEnd() : openBox();
    aimReply([session]);
    setRcptOpen(false);
    if (boxRef.current.open) {
      focusReplyEnd();
      return;
    }
    openBox();
  };
  /** Discard: the Draft line's (a phone, above the box) and the bin's (a computer, the row's far right). */
  const discardReply = () => {
    // An empty box with nothing saved has nothing to discard: it only closes, and says nothing that is not so.
    const had = replyText.get().trim() !== '' || replyFiles.files.length > 0 || replyDraft.view.read().draft !== null;
    replyDraft.discard();
    voice.session.discard();
    forgetQuote();
    closeBox(true);
    if (had) announce('Draft discarded.');
  };
  /** The live-session choice open under the box: it stands in for the box's Send and bin. */
  const routeChoiceOpen = route.open && asking;
  const offerHost = () => ({ replyDraft, replyText, setBox, takeDraftFiles, draftFilesWithMine, changeReply, focusReplyEnd, announce, textRef });
  const restoreDraft = () => takeOffered(offerHost());
  /** After a conflict, "Discard mine": only this window's words and file changes go; the other window's draft stays and comes into the box (read again: words held for another computer that waited on this choice are offered now). */
  const discardMine = () => {
    const draft = replyDraft.takeTheirs();
    const theirs = draft?.body ?? '';
    setBox({ open: true, text: theirs });
    takeDraftFiles(draft?.files ?? [], theirs);
    announce(theirs.trim() ? 'Your words were discarded; the other window’s are in the box.' : 'Your words were discarded.');
    requestAnimationFrame(() => textRef.current?.focus());
    draftMoved();
  };
  // The box's row (approval "inbox-reply-box", T6; ReplyRow.tsx). What goes with the reply: chips on a computer that
  // has room for them, else the one summary line (always on a phone, on its own line over the row).
  const replySkip = { count: coordinatorChat && openQShown ? 0 : keepOpen ? unanswered.length : skipIds.size, keepOpen, onToggle: toggleKeepOpen };
  const replySummaryShown = replySkip.count > 0 || dropped.length > 0 || (takesAnnotations && records.length > 0) || (commentsList !== null && !commentsList.card);
  const [replyFold, setReplyFold] = useState(false);
  const replyFitKey = [draftAnswers.length, unanswered.length, skipIds.size, dropped.length, records.length, takesAnnotations, rcptChosen.map((r) => r.session).join(',')].join('|');
  const replyChips = (
    <>
      {/* The answers the list above shows, a pick still being saved included, so the two numbers agree. */}
      {!sending && draftAnswers.length > 0 && (
        <span className="ib-rchip" data-picks-chip="">
          <Icon name="check" size={13} />
          {plural(draftAnswers.length, 'pick')}
        </span>
      )}
      <SkipChip count={replySkip.count} keepOpen={keepOpen} onToggle={toggleKeepOpen} />
      {dropped.length > 0 && (
        <Tip content="Replaced; this pick won't be sent">
          <span className="ib-rchip ib-dropped" data-dropped-picks-chip="">
            {dropped.length} {dropped.length === 1 ? 'pick' : 'picks'} on a replaced question
          </span>
        </Tip>
      )}
      {takesAnnotations && <AnnotationsChip {...commentsListProps} list={commentsList?.card ? null : commentsList} onList={setCommentsList} />}
    </>
  );
  /** "27 files": the files are in the scroll region with the words; this brings them into view there. */
  const replyScrollRef = useRef<HTMLDivElement>(null);
  // A classic (always shown) scrollbar on the scroll region: its width, so the chevron sits clear of it (inbox.css).
  useEffect(() => {
    const region = replyScrollRef.current;
    const holder = region?.parentElement;
    if (!region || !holder || typeof ResizeObserver === 'undefined') return;
    const fit = () => holder.style.setProperty('--ib-rsb', `${Math.max(0, region.offsetWidth - region.clientWidth)}px`);
    const observer = new ResizeObserver(fit);
    observer.observe(region);
    fit();
    return () => observer.disconnect();
  }, [boxAway.shown]);
  const showReplyFiles = () => {
    const region = replyScrollRef.current;
    const files = region?.querySelector<HTMLElement>('[data-reply-files]');
    if (!region || !files) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    region.scrollTo({ top: files.offsetTop - region.offsetTop, behavior: reduce ? 'auto' : 'smooth' });
  };
  /** "No skills are installed" in the row's middle cell for a moment, after a press on Skills with none to pick. */
  const [noSkillsHint, setNoSkillsHint] = useState(false);
  const noSkillsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (noSkillsTimer.current) clearTimeout(noSkillsTimer.current);
  }, []);
  /**
   * Skills (the cube): a real `/` at the caret (after a space when it follows a word), so the field's own skill picker
   * opens. With no skill to pick here, no `/` (it would open nothing and stay in the words) and no focus on the field
   * (a phone's keyboard would come up for nothing): "No skills are installed" shows in the row for about 2 s instead,
   * and the live region says it.
   */
  const openSkillsFromBox = () => {
    const field = textRef.current;
    if (!field) return;
    const slash = () => {
      if (textRef.current !== field) return;
      field.focus();
      const at = field.selectionStart ?? field.value.length;
      const before = field.value.slice(0, at);
      document.execCommand('insertText', false, at === 0 || /\s$/.test(before) ? '/' : ' /');
    };
    const none = () => {
      setNoSkillsHint(true);
      announce('No skills are installed to pick from.');
      if (noSkillsTimer.current) clearTimeout(noSkillsTimer.current);
      noSkillsTimer.current = setTimeout(() => setNoSkillsHint(false), NO_SKILLS_HINT_MS);
    };
    // A command of the Inbox's own (`/side`) is something to pick even with no skill installed.
    if (sideCommand.commands || getCachedSkillCatalog().some(skillFilter)) return slash();
    void fetchSkillCatalog().then((catalog) => (catalog.some(skillFilter) ? slash() : none()));
  };
  const { draftAboveRef, measure } = useDraftLine(phone && !coordinatorChat && boxAway.shown && !routeChoiceOpen);
  const draftStamp = <ReplyDraftStamp view={replyDraft.view} text={replyText} files={replyFiles.files.length > 0} measure={measure} onDiscard={coordinatorChat ? undefined : replyComposer.handle.discard} disabled={sending} />;
  // The reply's recipients, as the box's control takes them (reply/ReplyBoxRecipients.tsx): a phone's in the box's
  // row, a computer's the field's lead. A row picked alone, or ticked in or out, aims the reply and says to whom.
  const rcptFolderOf = (session: string) => sessionFolder(session, thread, taggable) ?? thread.project.name;
  const rcptBox: ReplyBoxRecipients | undefined = useSwarmReply(thread, rcptAim.lead, !pillActive ? undefined : {
    rows: rcptAgents,
    chosen: rcptChosen,
    open: rcptOpen,
    onOpen: setRcptOpen,
    onChange: (to) => {
      handPick.set(null); aimReply(to);
      announce(`This reply goes to ${namesList(to.map((id) => rcptAgents.find((r) => r.session === id)?.label ?? id))}.`);
    },
    // The agents typed with `@` count toward the most one reply goes to.
    toggle: (row) => toggleRecipient(rcptPicked ?? rcptLead, row.session, RECIPIENTS_MAX - taggedIds.filter((id) => !(rcptPicked ?? rcptLead).includes(id)).length, rcptAlone),
    ...recipientRowActions({ threadId: thread.thread_id, onToast, changed: onChanged, labels: authors.labels, folderOf: rcptFolderOf, rows: rcptAgents, picked: rcptPicked, aim: aimReply, field: () => textRef.current, machine, announce }),
    section: sectionRef.current,
    labels: authors.labels,
    folderOf: rcptFolderOf,
    handOff: coordinatorChat || tagSeam ? undefined : handOffOf(handPick, tagOpts, handingTo, announce), // a coordinator's chat keeps no tags (the server reads none): its switch hands it
  });
  const routeChoice = asking ? (
    <RouteChoice
      kind={routeFor}
      reaskCount={reaskOpen}
      name={`route-${thread.thread_id}`}
      asking={asking}
      project={thread.project.name}
      state={route}
      sending={sending}
      onSelect={(id) => setRoute((current) => ({ ...current, selected: id, error: null }))}
      onSubmit={() => void (routeFor === 'reask' ? sendReask(true) : pressSend({ routed: true }))}
      onBack={routeBack}
      onShowAll={() => setRoute((current) => ({ ...current, showAll: true }))}
    />
  ) : null;

  // While new messages are below the view: a pill that goes to them.
  // On a phone the pill sits over the middle of the foot's row; when a button lies under that middle, above the foot.
  const footRowRef = useRef<HTMLDivElement>(null);
  /**
   * How far the closed foot shortened so the buttons and the draft status share one line (footFit.ts
   * `fitWholeFootRow`: Edit, the open questions count, the draft's words, tighter spacing).
   * Null: no status, no layout, or even the shortest form does not fit (the status wraps above).
   */
  const [rowFit, setRowFit] = useState<{ level: number; max: OpenQuestionsLabelForm } | null>(null);
  const rowLevel = rowFit?.level ?? null;
  // A phone draws no status at the row's end (approval "reply-bar-pairs"): Edit draft carries the draft's count.
  const footStatusShown = (waiting || draftKept) && !phone;
  // The list lives where it opened: another thread, another view, the box opening or closing, or anything taking the foot's place, takes it away.
  useEffect(() => setCommentsList(null), [thread.thread_id, shownFull, box.open, route.open, artifactsOn, listHome, boxAway.away]);
  const stopAtComment = useStopAtComment({ threadId: thread.thread_id, busy: sending || boxAway.away, records, setLine: setError, open: (id, card) => openListAt(id, card && composerShown) }); // its effect runs after the one above
  /**
   * Closes the foot's list. `back`: to the count that shows at this width; where the foot has none (a phone, approval
   * "reply-bar-pairs") to the highlight it was opened at; else the foot's first button (no comment left).
   */
  const closeFootList = (back: boolean) => {
    const at = commentsList?.at ?? null;
    setCommentsList(null);
    if (!back) return;
    const row = footRowRef.current;
    const links = [...(row?.querySelectorAll<HTMLElement>('[data-comments-link]') ?? [])];
    const link = links.find((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible');
    const mark = !link && at ? bodyRef.current?.querySelector<HTMLElement>(`[data-bind-id="${CSS.escape(at)}"], [data-highlight-id="${CSS.escape(at)}"]`) : null;
    // A highlight takes no Tab stop of its own: focusable by script only, so the Tab order is unchanged.
    if (mark && !mark.hasAttribute('tabindex')) mark.setAttribute('tabindex', '-1');
    (link ?? mark ?? row?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  };
  const footRowShown = listHome && !boxAway.shown;
  // What the row shows; a change re-fits it (with its width).
  // The Reply keycap (Show keys on buttons) takes room too: turning it on or off re-fits the row.
  // So does the checklist button ("3/6"), which arrives after its own read and changes width as steps tick, or as
  // another session's list adds or drops its "+1".
  const replyKeyShown = useShortcutHintShown({ scope: inboxThreadShortcuts, action: 'reply' });
  const artifactsKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'artifacts' });
  const sendAria = useShortcutAria({ scope: inboxThreadShortcuts, action: 'send' });
  const openItemsKeyShown = useShortcutHintShown({ scope: inboxThreadShortcuts, action: 'openItems' });
  const typeKey = useInboxTypeKey();
  const footSig = [footWork, work.inFoot, work.active, showAskerNote, anyOtherLive, footStatusShown, draftKept, picksCount, records.length, unanswered.length, keepOpen, skipIds.size, openQShown, openQ.questions.length, openActions.length, phone, replyKeyShown, openItemsKeyShown, stepsButtonSig(stepLists, stepsAnswered)].join('|');
  const rowFittedFor = useRef('');
  const fitRowRef = useRef<(force?: boolean) => void>(() => {});
  fitRowRef.current = (force = false) => {
    const row = footRowRef.current;
    const key = `${row?.getBoundingClientRect().width}|${footSig}`;
    if (!row || (!force && key === rowFittedFor.current)) return;
    rowFittedFor.current = key;
    markFootClose(row.querySelector<HTMLElement>('[data-foot-buttons]')!); // fresh each fit: when the row's fit decides, no button's own fit marks it
    const fit = footStatusShown ? fitWholeFootRowForms(row) : null; // only with the draft status (a computer's foot)
    markFootWraps(row);
    setRowFit((current) => (current?.level === fit?.level && current?.max === fit?.max ? current : fit));
  };
  // Every render (after the open questions button drew itself), and whenever the row's width changes.
  useLayoutEffect(() => fitRowRef.current());
  useEffect(() => {
    const row = footRowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitRowRef.current());
    observer.observe(row);
    // Words measured in a fallback font fit differently once the real one loads.
    void document.fonts?.ready.then(() => fitRowRef.current(true));
    return () => observer.disconnect();
    // The row comes and goes (the reply box, the route choice, the stale guard, compose).
  }, [footRowShown]);
  // An ended session's foot on one line on a phone (thread/phoneFootFit.ts), fitted again when what sets a button's width changes.
  const phoneFit = usePhoneFootFit(footRowRef, phone && showAskerNote && footRowShown, [footSig, typeKey, waiting, anotherTakes]);
  const [pillAbove, setPillAbove] = useState(false);
  const pillOnRow = (showNew || chrome.back !== null) && phone && !waiting && !draftKept;
  const placePill = useCallback(() => {
    const row = footRowRef.current;
    const pill = row?.querySelector<HTMLElement>('.ib-npill');
    const buttons = row?.querySelector('[data-foot-buttons]');
    if (!row || !pill || !buttons) return;
    const box = row.getBoundingClientRect();
    if (box.width <= 0) return;
    const size = pill.getBoundingClientRect();
    const hits = pillHitsButtons(box, size, laidOutChildren(buttons).map((el) => el.getBoundingClientRect()));
    setPillAbove((current) => (current === hits ? current : hits));
  }, []);
  // Every render (a button came or went, the count changed) and whenever the row resizes.
  useLayoutEffect(() => {
    if (pillOnRow) placePill();
  });
  useEffect(() => {
    const row = footRowRef.current;
    if (!pillOnRow || !row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => placePill());
    observer.observe(row);
    return () => observer.disconnect();
  }, [pillOnRow, placePill]);
  const newPill = (
    <div className="ib-npill-wrap" data-above={phone && pillAbove ? '' : undefined}>
      <NewPill count={pillCount} back={chrome.back} onJump={questionsOnly.leave(jumpNew)} onBack={questionsOnly.leave(() => { stopHold(); returnPlace.goBack(); })} onDrawn={pillOnRow ? placePill : undefined} />
    </div>
  );

  // The warning toast's Reply, a guide's Write the reply, Reviews' Reply: the reply box opens, once.
  useEffect(() => {
    if (replyRequest !== thread.thread_id) return;
    onReplyOpened?.();
    if (boxRef.current.open) focusReplyEnd();
    openBox();
    // openBox reads this render's picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyRequest, thread.thread_id]);

  // Ask AI's Reply in the thread: the question joins the reply, and a draft's words stay above it.
  useEffect(() => {
    // While a Send is on its way the box takes no words: these wait for it to end.
    if (!replyWords || sending) return;
    onReplyWordsTaken?.();
    const kept = boxRef.current.open ? boxRef.current.text : replyDraft.wordsNow();
    changeReply(kept.trim() ? `${kept.trimEnd()}\n\n${replyWords}` : replyWords);
    // changeReply reads this render's Send state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyWords, sending]);

  // A board's Add to reply: its words after the draft's, its picture beside them. Its toast's Undo works once and takes out exactly that press's words and file, in the box or, once Cancel or Esc closed it, in the saved draft; a Send, Discard or another thread ends it.
  const changeReplyLive = useRef(changeReply);
  changeReplyLive.current = changeReply;
  const canvasReply = useCanvasReply(replyFiles, sending, () => pressSend(), onReplyPartOutcome, replyPart, onReplyPartTaken, (words) => (boxRef.current.open || openBox(), changeReply(words), setError(null), [...replyFiles.files.map((f) => f.name), ...draftFilesWithMine(replyDraft.draft?.files ?? []).map((f) => f.name)])); // the canvas's part: its words in place of the box's, then its files, sketch and own Send

  // Mark read: pressed while the thread is marked read, offered while something here waits on the person.
  const readAt = row?.read_at ?? null;
  const markReadOffered = !resolved && row != null && onMarkRead !== undefined;
  const markReadEnabled = markReadOffered && canToggleRead(row!, drawn);
  // Mark unread is offered on a thread the person read by opening it, an agent having written last (markRead.ts
  // `canMarkUnread`), as the row's hover action does: the list still holding the row in New (`seenHeldInNew`), the
  // look still on its way (App.tsx `looking`) and a thread whose questions still wait included (the owner, 2026-11-02,
  // then 2026-11-25: on an opened thread with questions too). Mark read stays beside it in the ⋯ while the thread
  // waits on the person (`markReadEnabled`). On a thread marked read Mark unread is the way back to the top (the owner,
  // 2026-12-01, in place of Move back). `E` stays Mark read's.
  const markUnreadOffered = markReadOffered && readAt === null && onMarkUnread !== undefined && canMarkUnread(row!);
  // The header's ⋯ More offers it where that button does not: a thread marked read, and a phone, whose bar has no read
  // button (approval "inbox-thread-header": its ⋯ sheet leads with the read actions).
  const markUnreadInMenu = markReadOffered && onMarkUnread !== undefined && canMarkUnread(row!);

  const openAttachment = file ? allFiles.find((a) => a.id === file.id) ?? null : null;
  const latestDiagram = openAttachment?.kind === 'plannotator-diagram' ? latestDiagramFor(artifactList, openAttachment) : null;
  // The pane's own chunk not in yet (a press quicker than its warming): the pane a file shows while it loads.
  const paneReady = usePartReady(AttachmentPanePart, openAttachment !== null);
  const filePending = file !== null && ((files === null && !filesFailed && fileNamedIn(thread.messages, file.id)) || (openAttachment !== null && !paneReady)), fileOpen = openAttachment !== null || (namedFile !== null && file === null) || filePending;
  const swarmUi = useSuperLine(useThreadSwarm({ thread, names: authors.kept, had: authors.had, machine, title: barName || heading, phone, fileOpen, closeFile: () => (file ? onOpenFile(null) : onOpenNamedFile?.(null)), onToast, changed: onChanged, files: { openIn, media: mediaHost, open: async (sent) => { if (!allFiles.some((a) => a.id === sent.id)) await reloadFiles(); openFromMessage(sent); } } }), thread);
  const browser = useThreadBrowser({ threadId: thread.thread_id, phone, fileOpen, closeFile: () => (file ? onOpenFile(null) : onOpenNamedFile?.(null)), covered: covered || artifactsOn, other: swarmUi, records, onSaved: saveRecord, onRemove: removeComment, onSend: () => void send() }); const sidePane = useThreadSidePane({ disabled: coordinatorChat || coordinatorWorker, threadId: thread.thread_id, messages: thread.messages, open: { questions: openQ.questions, actions: openActions }, checklist: { shown: threadSteps?.on ?? false, lists: stepLists }, phone, fileOpen, closeFile: () => (file ? onOpenFile(null) : onOpenNamedFile?.(null)), covered: covered || artifactsOn, other: swarmUi, jumpTo, host: sectionRef, body: bodyRef });
  // The questions inside the open Markdown file (issue #2828): its cards answer like the body's, through the same
  // pick, draft and Send. A version changed since it was sent may ask otherwise: only the sent text takes answers then.
  const fileOwner = openAttachment ? thread.messages.find((m) => m.id === openAttachment.message_id) : undefined;
  const fileQuestionRecordsShown = openAttachment ? fileQuestionRecords(fileOwner, openAttachment.id) : [];
  const fileQuestions: FileQuestions | null =
    fileOwner && openAttachment && fileQuestionRecordsShown.length > 0
      ? {
          records: fileQuestionRecordsShown,
          answers: answersOf(fileOwner),
          locked:
            !isAgentAuthor(fileOwner.author) ||
            !liveMessage(fileOwner) ||
            (file!.version === 'current' && openAttachment.changed_since_sent),
          onPick: (key, answer) => pick(fileOwner.id, key, answer),
          footerFor: footerFor(fileOwner), moved: !!thread.messages[0]?.moved_to,
          focus: fileQuestionFocus,
        }
      : null;
  fileJumpRef.current = (target) => {
    const message = threadRef.current.messages.find((m) => m.id === target.messageId);
    const asked = message?.questions?.find((q) => q.key === target.key)?.attachment;
    const attachment = asked ? allFiles.find((a) => a.id === asked.id) : undefined;
    if (!asked || !attachment) return false;
    setFileQuestionFocus((current) => ({ key: target.key, seq: (current?.seq ?? 0) + 1 }));
    // The sent text holds the card when the file changed since.
    if (file?.id !== attachment.id) openFromMessage(attachment, null, undefined, null, attachment.changed_since_sent ? 'sent' : 'current');
    return true;
  };
  // A file beside the thread hides the list (App.tsx `fileOpen`, from the route, so before the
  // attachments load too): the way back to it leads the header, as on an iPad (approved 2026-10-12).
  const backBesideFile = !coordinatorChat && (file !== null || namedFile !== null) && !phone && !stacked && !fileStacked && onBackToList !== undefined;
  // The thread's full screen: the control pressed goes away or hides (the list's edge, ‹ Inbox), so focus follows to
  // ‹ Inbox, or back to the thread, when it was on the one pressed or nowhere. A change only, never on the first draw. Leaving can stack the thread
  // (the window too narrow for the list beside it): the window measures that after this pane's effects, in the same
  // frame, so focus is checked again until the frame ends, and falls back to the stacked ‹ Inbox, then the subject.
  const aloneWas = useRef(threadAlone);
  const aloneFocus = useRef(false);
  const lastKey = useRef(false);
  useEffect(() => {
    const key = () => {
      lastKey.current = true;
    };
    const press = () => {
      lastKey.current = false;
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', press, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', press, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (aloneWas.current !== threadAlone) {
      aloneWas.current = threadAlone;
      aloneFocus.current = true;
      requestAnimationFrame(() => {
        aloneFocus.current = false;
      });
    }
    if (!aloneFocus.current) return;
    const active = document.activeElement;
    // The list's edge hides the list (a click, Enter): the list stays drawn, hidden, so focus left on it is lost too.
    const lost = !active || active === document.body || !active.isConnected || (threadAlone && active.closest('.ib-listcol') !== null);
    if (!lost) return;
    // After a pointer press (the list's edge, ‹ Inbox) the control focused draws no ring (nor its tooltip), the browser's
    // own rule for a click; after a key it does.
    const quiet = !lastKey.current;
    const section = sectionRef.current;
    const order = threadAlone ? ['[data-full-back]'] : ['[data-stack-back]', 'h2.ib-subject'];
    for (const selector of order) {
      const el = section?.querySelector<HTMLElement>(selector);
      if (el) {
        el.focus(quiet ? { preventScroll: true, focusVisible: false } : { preventScroll: true });
        return;
      }
    }
  }, [threadAlone, stacked]);
  const backToList = () => {
    const name = openAttachment?.name ?? null;
    const go = () => {
      onBackToList!(name);
    };
    if (paneRef.current) paneRef.current.leave(null, go);
    else go();
  };

  // Pin to the sidebar (approval "inbox-pinned-threads"): the header ⋯ menu's first item (Pin thread /
  // Unpin thread), the phone's way to pin.
  // A click shows its state at once and its request waits for the one before it, so a quick
  // pin-then-unpin sends both, in order, and ends where the person left it.
  const [pinWant, setPinWant] = useState<{ thread: string; pinned: boolean } | null>(null);
  const pinChain = useRef<{ thread: string; tail: Promise<unknown>; pending: number }>({ thread: '', tail: Promise.resolve(), pending: 0 });
  const pinShown = pinWant?.thread === thread.thread_id ? pinWant.pinned : pinned;
  // What the last click asked for, read synchronously, so two clicks before a render still alternate.
  const pinWantRef = useRef<{ thread: string; pinned: boolean } | null>(null);
  const togglePin = () => {
    if (!onPin) return;
    const threadId = thread.thread_id;
    const current = pinWantRef.current?.thread === threadId ? pinWantRef.current.pinned : pinShown;
    const next = !current;
    pinWantRef.current = { thread: threadId, pinned: next };
    setPinWant({ thread: threadId, pinned: next });
    const chain = pinChain.current.thread === threadId ? pinChain.current : (pinChain.current = { thread: threadId, tail: Promise.resolve(), pending: 0 });
    chain.pending++;
    chain.tail = chain.tail
      .then(() => onPin(next))
      .catch(() => {})
      .then(() => {
        // The last request answered (and the list was read again): the list's state takes over.
        if (--chain.pending === 0) {
          if (pinWantRef.current?.thread === threadId) pinWantRef.current = null;
          setPinWant((want) => (want?.thread === threadId ? null : want));
        }
      });
  };
  // The ⋯ menu leads with the read actions (the owner, 2026-11-11: no read or Snooze icon in the bar, the title gets
  // the room): Mark read whenever it can be done (never disabled: the menu lists what can be done), and Mark unread
  // (`markUnreadInMenu`), first on a thread marked read.
  const menuMarkRead = markReadOffered && readAt === null ? () => onMarkRead!(true) : undefined;
  // A thread's PRs: read and changed on the thread's own machine, one that takes them (mark `pulls`). A coordinator's
  // chat offers none: PRs belong to the threads doing the work.
  const pullsOffered = !coordinatorChat && (!machine || (machine.marks ?? []).includes('pulls'));
  // A linked machine's thread: what its messages name is read, and attached when commented on, through its door.
  const fileRefsHere = !machine || (machine.marks ?? []).includes('file-refs');
  const [addingPull, setAddingPull] = useState(false);
  // Export decisions › Post on a pull request › Add a pull request…: the PR the person adds next gets the post.
  const [postAfterAdd, setPostAfterAdd] = useState(false);
  const decisionsPostable = !coordinatorChat && !machine && threadHasQuestionCards(thread);
  const postOn = (ref: string) => void postDecisions(thread.thread_id, ref, onToast);
  const snoozeProps = snoozeBlocked && !resolved ? { snoozed: false, onPick: () => {}, onUnsnooze: () => {}, blocked: snoozeBlocked } : onSnooze && onUnsnooze && !resolved ? { snoozed: !!row?.snoozed, onPick: onSnooze, onUnsnooze } : undefined;

  const worker = useContext(WorkerHeader), titleFace = !phone /* a phone's bar draws none: its buttons keep their room */, bare = titleFace && !coordinatorChat && !worker;
  const find = useThreadFind({ thread, bodyRef, launchOn: promptsOn, unfold, stopHold, loadHistory, folds: [foldRef, setFoldState], earlier: [hiddenEarlier, earlierShownIn, setEarlierShownIn] }, { offered: !one && !artifactsOn && !questionsOnly.on, tab: !!worker });
  const headSig = [phone, artifactsOn, artifactsButton, artifactCount, linkList.count, linksOn, one, !!sketchHeader, sketchHeaderKey, markReadOffered, markUnreadOffered, readAt !== null, backLabel, typeKey, sidePane.sig, questionsOnly.sig(openCounts(openQ.questions, openActions).total + (planWaiting ? 1 : 0) + (questionsExtra?.open ?? 0))].join('|'), headRef = useThreadHeadFit(headSig, phone, !!worker);

  /** What a message's body draws from (parts/MessageBodyView.tsx); `only`: one question's card (the questions view). */
  const bodyData = (message: InboxMessageWire, name: string, only?: string): MessageBodyData => {
    const isAgent = message.author.kind === 'agent';
    const questions = message.questions ?? [];
    // Nothing left to answer: every question was sent (a skip its agent was not told of still takes a note) or superseded.
    const allSent = questions.length > 0 && !questions.some(stillAnswerable);
    return {
      message,
      answers: answersOf(message),
      footers: questions.map((q) => footerFor(message)(q.key)),
      replaced: walks.replaced(message, pending),
      readOnly: !isAgent || !liveMessage(message) || questions.length === 0 || allSent, movedThread: !!thread.messages[0]?.moved_to,
      live: liveMessage(message),
      sentAnswers: isPersonAuthor(message.author) ? (sentAnswersByReply.get(message.id) ?? walks.sendOf.get(message)?.answers ?? NO_SENT_ANSWERS) : undefined,
      sentActions: isPersonAuthor(message.author) ? sentActionsByReply.get(message.id) : undefined,
      sentComments: isPersonAuthor(message.author) ? sentCommentsByReply.get(message.id) : undefined,
      files: isPersonAuthor(message.author) ? allFiles : null,
      personMessageIds: isPersonAuthor(message.author) ? personMessageIds : null,
      root: thread.project.root, threadAttachments: threadLinkAttachments(thread.messages),
      repo: refRepos.repoOf(message.id),
      codeReview,
      notes: codeReview && isAgent && hasReview ? reviewOfNote.has(message.id) : null,
      refRepo: refRepos.refRepoOf(message.id),
      name,
      comments: (isAgent || !isInboxNote(message)) && liveMessage(message) && !walks.sendOf.has(message) ? (messageComments.get(message.id) ?? NO_ANNOTATIONS) : null,
      openComment: commentsList?.at ?? null,
      revealedComment,
      side: !!onSide, openFile: file && /shows\s*:/i.test(message.body ?? '') ? file.id : null,
      farMachine: machine?.name ?? null,
      fileRefs: !!onOpenNamedFile && fileRefsHere,
      acts, ...(only ? { only } : {}),
    };
  };
  /** Who wrote a message, as the thread names them (thread/speaker.ts): its heads and bodies, and the questions view's. */
  const formerSpeakers = formerAgents(thread.messages); // A coordinator chat's agents before a switch.
  const speakerOf = (m: InboxMessageWire) => {
    const named = (names: typeof speakerNames) => authors.speakerOf(m, names, m.author.kind === 'agent' ? (labelOf(sessionLabels, m.author.session) ?? null) : null);
    return coordinatorChat ? coordinatorChatSpeaker(m, speakerNames, named) : named(speakerNames);
  };
  const { queuedTail, sendTail } = tailSend(feed, sendsDrawn);
  const lastOwnLine = (last === feed.at(-1) || (!coordinatorChat && (!queuedTail || delivered?.wait || delivered?.stuck || delivered?.noTurn || delivered?.sendNow))) && (!shownRun || (shownRun.state === 'working' && (delivered?.wait || delivered?.noTurn))) && !t3Wait && tagLines.length === 0 && (delivered?.wait || !savedCard) ? delivered : null;
  const lastIsEarlier = sendTail && !lastOwnLine && !cloudLast && (!!shownRun || tagLines.length === 0);
  const visibleOutbox = outbox.filter(entry => (questionsOnly.on || !sendsDrawn.some(d => d.key === entry.key)) && !thread.messages.some(m => m.idempotency_key === entry.key));
  const chatSend = useChatSendLine(coordinatorChat && listHome && launchResumes && !footWork && !shownRun?.own && !questionsOnly.on,
    sendsDrawn.at(-1), last.idempotency_key ?? '', delivered, machine);
  const sendStrip = <SendStrip outbox={visibleOutbox} machine={machine} messages={thread.messages} onDismiss={onDismissOutbox} sends={questionsOnly.on ? sendsDrawn : []} live={liveLine} threadId={thread.thread_id} />;
  const permCard = (message: InboxMessageWire) => <PermissionCard message={message} projectFolder={thread.project.root_shown ?? thread.project.root} time={whenTime(message.created_at)} run={isOthersPrompt(message, otherPrompts) ? null : (runLine ?? null)} phone={phone} newest={message.id === newestId} arrived={arrivedAfterOpen(message.id)} followUp={permFollowUp(message)} terminal={launchMenu && !isOthersPrompt(message, otherPrompts) ? { launch: launched!.id, rex: inboxLaunchInRex(launched!), opens: thread.agent_opens === true, copyAttach: launchMenu.copyAttach } : null} fullUsed={permFullUsed(message)} machine={machine} onChanged={onChanged} />;

  // The view's header: in the phone's bar, in a row below the bar elsewhere. Nothing until the thread's files
  // are known: before that "Links" would stand alone and then turn into the toggle.
  const artifactSize = useArtifactSize();
  const viewSwitch = coordinatorArtifacts ? (
    <ThreadArtifactControls sizes={artifactSize} links={0} artifacts={artifactCount} linksOn={false} onLinks={() => {}} />
  ) : files !== null && (
    <ThreadArtifactControls sizes={artifactSize} links={linkList.count} artifacts={artifactList.length} linksOn={linksOn} onLinks={(on) => onLinks?.(on)} />
  );

  // The copy menus (CopyMenus.tsx): the header's ⋯ and each open message's.
  /** The newest of what a message's handlers call: a message that did not draw again still reaches these (parts/MessageView.tsx). */
  const quoteAtPress = (messageId: string) => void (quoteWordsAtPress.current = { id: messageId, words: selectedWordsIn(bodyRef.current?.querySelector(`[data-message-article="${CSS.escape(messageId)}"] .ib-msg`) ?? null) });
  const tryPrototype = (messageId: string, key: string, question?: PrototypeQuestion) => setProto({ messageId, key, question });
  const newest: MessageActs = { openFromReply, jumpTo, noteChips, openFromMessage, openOptionSet, pick: (m, k, a) => pick(m, k, a, 'card'), markAction, saveMessageComment: addMessageComment, deleteMessageComment: (id) => removeUnsaved(id) ?? removeComment(id), noteUnanchored, repaintHits, openListAt, onSide, toggleMessage, replyToMessage, quoteAtPress, setHeaderOpen, closeHeaderOnEscape, tryPrototype, takeBackOf, setPageStart, openFileRef, jumpToQuote, authorMenu: authors.acts };
  const acts = useRef(newest);
  acts.current = newest;
  const planThread = usePlanThread({ thread, listOpen: rcptOpen, picked: rcptAim.picked, routeOpen: route.open, box: () => `${boxWords()}\n${replyUploads.join()}`, parked, resuming: resumingSession, files: attachments, records, steps: stepLists, openId: file && !full && !phone && !fileStacked ? file.id : null, open: openFromMessage, send: (plan) => latestSend.current({ plan }), change: (m) => acts.current.replyToMessage(m) });
  // A diagram's part quoted into the reply box (ask/diagramPartActions.tsx): ↩ with those words, where ↩ shows (MessageHead).
  useDiagramQuoteHost((id) => thread.messages.some((m) => m.id === id && liveMessage(m)), (id, words) => { const m = thread.messages.find((x) => x.id === id); if (m) acts.current.replyToMessage(m, words); });
  const reactApi = useMessageReactApi({ thread, onAck, agentOf: authors.nameOf, liveOf: liveMessage, reply: (m) => acts.current.replyToMessage(m), onToast, onChanged, announce });
  const copyHost: CopyMenuHost = {
    thread,
    phone,
    onToast, onChanged,
    react: reactApi,
    linkOf: linkOf ?? ((messageId) => threadLink(thread.thread_id, null, window.location.origin, messageId)),
  };
  const newestCopyHost = useRef(copyHost);
  const groupedActs = !phone && !coordinatorChat;
  newestCopyHost.current = copyHost;

  // The one thing every reuse button in this pane calls. Stable between changes of what it shows, so the buttons and the
  // pictures' layer (which measures) draw only when a file comes or goes.
  const reuseToggle = useRef<ReuseApi['toggle']>(() => {});
  reuseToggle.current = (f, version) => {
    const source = sourceOf(f, version ?? readableVersion(f), attachmentImageUrl);
    if (resolved) {
      onNewMessageWith?.(source);
      return;
    }
    if (boxRef.current.open && replyFiles.holding(source.sha256)) {
      replyFiles.removeHolding(source.sha256);
      announce(`${source.name} taken out of your reply`);
      return;
    }
    openBehind();
    replyFiles.addExisting(source);
    setError(null);
    // Full screen's card shows the file under its Reply tab: a comment's words wait on theirs, and the person sees it went in.
    pickComposerMode(thread.thread_id, 'reply');
  };
  // A refused tile holds nothing: it says why, and the button can try again. A tile answers to both hashes: the one the
  // page knew and the bytes the Inbox gave, which is a stat for a big changed file until it is read.
  const reuseHeld = replyFiles.files
    .filter((f) => f.state !== 'refused')
    .flatMap((f) => [f.reuse?.sha256, f.upload?.sha256, f.upload?.shown_sha256])
    .filter(Boolean)
    .join();
  const reuseOffered = newMessage?.kind !== 'compose' && replyFiles.canReuse && (!resolved || Boolean(onNewMessageWith));
  const reuseApi = useMemo<ReuseApi | null>(
    () =>
      reuseOffered
        ? {
            target: resolved ? 'new' : 'reply',
            fileOf: (id) => allFiles.find((f) => f.id === id),
            isAdded: (f, version) => !resolved && box.open && reuseHeld.split(',').includes(sourceOf(f, version ?? readableVersion(f), attachmentImageUrl).sha256),
            toggle: (f, version) => reuseToggle.current(f, version),
          }
        : null,
    [reuseOffered, resolved, allFiles, box.open, reuseHeld],
  );
  const stepsProps: StepsButtonProps = {
    lists: stepLists, chat: coordinatorChat,
    phone,
    onWaiting: (list, step) => {
      const target = stepsWaitTarget(step, list.agent.session ?? null, openQ.questions, openActions, (id) => { const author = thread.messages.find((m) => m.id === id)?.author; return author?.kind === 'agent' ? (author.session ?? null) : null; });
      return target ? () => jumpTo(target) : null;
    },
    boardCard: threadSteps?.boardCard ?? null,
    onPane: sidePane.into('working'),
    answeredSince: stepsAnswered,
    messages: thread.messages,
  };
  const nextRecipient = pillActive && rcptPicked?.[0] && !isStartRow(rcptPicked[0]) ? rcptPicked[0] : null;
  const next = useNextEditor({
    draft: nextChat, sending, thread, files: replyFiles, carried: carriedBy(sendsDrawn), answers: draftAnswers,
    pending, saves: pickQueue, nameOf: authors.nameOf, toEnd, linked: !!machine, skillFilter,
    tags: [...taggedIds, ...(rcptPicked?.slice(1) ?? [])], tagOptions: tagSeam ? null : [...seenTags.values(), ...tagOpts], mode: sendMode, typedTags, starts: startsNamed(typedTags, [...listOpts, ...seenTags.values()]),
    recipient: nextRecipient ? { session: nextRecipient, host: rcptAgents.find(r => r.session === nextRecipient)?.host ?? undefined } : undefined,
    draw: drawSend, post: sendReply.mutateAsync, onSentRead, onSentThere, onChanged, hasSend, outbox, setError, emptied: () => void (!coordinatorChat && !boxAway.hide() && !replyText.get().trim() && setBox({ open: false, text: '' })),
    blocked: voice.busy || voice.others.busy || questionUploading(thread.thread_id),
  });
  // A file takes the action slot even during upload. Send waits for it. A coordinator's card, changed, can be sent alone.
  const welcomeWords = useWelcomeWords(thread.thread_id), chatReady = !!welcomeWords || waiting || sendCarries || replyFiles.files.length > 0 || skipping || !!planThread.sendWord;
  const chatStop = footWork && !!launchMenu?.stop && !chatReady && !voice.busy && !sending;
  const chatAction = coordinatorChat && (
    <ChatAction
      action={voice.view.phase === 'listening' ? 'finish' : chatStop ? 'stop' : chatReady || sending || voice.busy ? 'send' : 'empty'}
      slot={setStopSlot}
      sendRef={sendRef}
      sendAria={sendAria}
      phone={phone}
      sendWord={planThread.sendWord}
      answers={(nextChat.field ? next.picks.size : draftAnswers.length) + (welcomeWords ? 1 : 0)} hasWords={nextChat.field ? nextChat.typed : hasWords}
      sending={sending && !next.send}
      disabled={(nextChat.showingNext && !next.send) || voice.busy || voice.others.busy}
      onSend={() => void pressSend()}
      onFinish={voice.session.stop}
    />
  );
  // The same controls beside the field in chats and beside Reply in ordinary threads.
  const stepsButton = !chatSend && !work.active ? work.steps(stepsProps, footWork ? shownRun : null) : null;
  const footTools = (
    <>
      {phone && !coordinatorChat && <ShipItPill thread={thread} />}
      {/* A coordinator's box: the step first, then the open questions, as drawn ("A · Line above"). */}
      {coordinatorChat && stepsButton}
      {openQShown && (
        <OpenQuestionsButton
          questions={openQ.questions} actions={openActions} decide={decide}
          reask={reaskShown ? { label: reaskItemLabel(reaskOpen), tooltip: reaskTooltip(reaskList), busy: reasking, onReask: () => void sendReask() } : null}
          onPane={sidePane.into('waiting')} triggerRef={reaskRef} phone={phone} measure={measureOpenQuestions}
          onPick={(q) => jumpTo({ kind: 'question', messageId: q.messageId, key: q.key })}
          onPickAction={(a) => jumpTo({ kind: 'action', messageId: a.messageId, key: a.key })}
          onSetSkipped={setSkippedFromList}
          rowForm={coordinatorChat ? (phone ? 'count' : 'short') : rowFit && footStatusShown ? footRowOpenQuestionsForm(rowFit.level, rowFit.max) : (phoneFit?.form ?? null)}
          openRequest={openItemsRequest} keyShortcuts={openItemsKeys}
          keyHint={!coordinatorChat && <ShortcutHint scope={inboxThreadShortcuts} action="openItems" className="ib-kbd ib-btn-kbd" />}
          // The foot's skip chip, moved into the list (approval "reply-bar-pairs"; "inbox-explicit-skip").
          skip={(waiting || (coordinatorChat && hasWords)) && unanswered.length > 0 ? { count: keepOpen ? unanswered.length : skipIds.size, keepOpen, onToggle: toggleKeepOpen } : null}
        />
      )}
      {/* A plan waiting for Start (plan/PlanWaiting.tsx), then the agents' steps (approval "inbox-thread-steps", A1): beside the open questions, by their list's rules. */}
      <PlanWaitingChip messages={thread.messages} closed={resolved && !cameBack} onJump={(messageId) => jumpTo({ kind: 'message', messageId })} />
      {/* The session ended (the note above says so): what the person can do about it; one line on a phone too (thread/phoneFootFit.ts). */}
      {endedActions}
      {!phone && !coordinatorChat && <ScheduledFoot messages={thread.messages} machine={machine} />}{!coordinatorChat && stepsButton}
    </>
  );
  /** What the open box shows and does (components/reply/ReplyBox.tsx), read by its controller as the box is drawn. */
  const replyBoxView = (): ReplyComposerWiringView => ({
    open: box.open,
    sending,
    nextText: boxAway.away ? undefined : nextChat.field, nextFiles: next.keys, sendNext: next.send,
    sendingWords: threadSends.wordsAway.has(thread.thread_id) || sendOutEarlier,
    slots: {
      phone, offerShown, onRestoreDraft: restoreDraft, takeBack: takeBack.state, onJump: jumpTo, draftStamp: nextChat.field && boxAway.shown ? null : draftStamp, draftAboveRef,
      conflict:
        replyDraft.conflict === null
          ? null
          : {
              id: conflictId,
              text: conflictText(conflictSentElsewhere),
              onKeepMine: () => {
                const mine = replyText.get();
                replyDraft.keepMine(mine, replyFiles.draftFiles(mine));
                announce('Your words are saved.');
                requestAnimationFrame(() => textRef.current?.focus());
              },
              onDiscard: discardMine,
            },
      changedNotice: staleQuestions.length > 0 && <ChangedNotice questions={staleQuestions} thread={thread} onJump={jumpTo} />,
      quote: nextChat.field ? nextChat.quote : sending ? null : quote,
      quotedMessage: nextChat.field ? thread.messages.find(m => m.id === nextChat.quote?.of) : quotedMessage,
      onRemoveQuote: () => removeQuote(nextChat.selectQuote), scrollRef: replyScrollRef, replyToNames, placeholder: coordinatorChat ? `Message ${coordinatorReply ?? heading}` : 'Write a reply. Type / for a skill',
      askerNoteId: showAskerNote ? noteId : null, tags: composerTags, onShowFiles: showReplyFiles, onCanvas: onOpenCanvas, draftAnswers: nextChat.field ? draftAnswers.filter(a => next.picks.has(a.id)) : draftAnswers, draftActions: nextChat.field ? [] : draftActions, replySkip, dropped: dropped.length,
      comments: takesAnnotations ? { props: commentsListProps, list: commentsList, onList: setCommentsList } : null,
      replySummaryShown: !nextChat.field && replySummaryShown, chips: replyChips, fold: replyFold, onFold: setReplyFold, fitKey: replyFitKey, routeChoiceOpen: !!routeChoiceOpen, routeChoice, sendAria,
    },
    recipients: rcptBox,
    voice: { handle: voice, parts: replyVoiceParts },
    skills: { onOpen: openSkillsFromBox, noneHint: noSkillsHint, filter: skillFilter, commands: sideCommand.commands },
    errorLine: lineError && errorLine, change: changeReply,
    chord: () => {
      if (route.open) setRoute((current) => ({ ...current, focus: current.focus + 1 }));
      if (next.send) { next.send(); return true; }
      if (route.open || sending || checkingEnded.current) return true;
      welcomeIntoBox(thread.thread_id, boxWords, replyText); sentByChord.current = true; // Enter and ⌘Enter send without `pressSend`
      return false;
    },
    escape: () => (route.open ? routeBack : setAside)(),
    close: setAside, discard: discardReply, enterSends: chatEnter ? () => route.open || sendRef.current?.disabled === false : undefined, // only while Send is there to press, never Stop
    attach: (list) => (phone ? replyFiles.attach(list) : replyFiles.add(list)),
  });
  const workerName = thread.thread_name?.trim() || heading;
  const controls = (
      <div className="ib-phead" ref={headRef} data-worker-tools={worker ? '' : undefined} data-artifacts-on={artifactsOn ? '' : undefined}>
        {/* A phone leads with the way back to the list; the ⋯ menu (with Archive) sits at the right, where the close was. */}
        {worker ? null : phone && artifactsOn ? (
          // On a phone Artifacts is a screen of its own: its way back is to the thread (the browser's Back, so the swipe agrees).
          <>
            <button type="button" className="ib-pback" onClick={() => onArtifacts?.(false)} aria-label="Back to the thread" data-artifacts-phone-back="">
              <Icon name="chevL" size={18} />
              <span className="ib-pback-l">Thread</span>
            </button>
            {viewSwitch}
          </>
        ) : phone ? (
          <button type="button" className="ib-pback" onClick={onClose} aria-label={`Back to ${backLabel}`} data-phone-back="">
            <Icon name="chevL" size={18} />
            <span className="ib-pback-l"><ProjectName name={backLabel} /></span>
          </button>
        ) : (
          <>
            {/* A stacked thread covers the list: the way back to it leads, where the list was. */}
            {stacked && (
              <>
                <Tip content={`Back to ${backLabel}`}>
                  <button type="button" className="ib-pback" onClick={onClose} aria-label={`Back to ${backLabel}`} data-stack-back="">
                    <Icon name="chevL" size={16} />
                    <span className="ib-pback-l"><ProjectName name={backLabel} /></span>
                  </button>
                </Tip>
                <span className="ib-vsep" aria-hidden="true" />
              </>
            )}
            {/* The thread in full screen (approval "inbox-files-tabs", amendment 2026-10-30, B): the button that hid
                the sidebar and the list becomes the way back to them. A file beside the thread leads with its own. */}
            {threadAlone && !stacked && !backBesideFile && (
              <>
                <Tip content={fullSidebar ? 'Show the sidebar and the list' : 'Show the list'}>
                  <button type="button" className="ib-pback" onClick={() => onFull?.(false)} aria-label={`Back to ${backLabel}`} data-full-back="">
                    <Icon name="chevL" size={16} />
                    <span className="ib-pback-l"><ProjectName name={backLabel} /></span>
                  </button>
                </Tip>
                <span className="ib-vsep" aria-hidden="true" />
              </>
            )}
            {/* Hiding the list is the list column's edge (click it, drag to resize), not a button here. */}
            {/* A file beside the thread hides the list: the same way back leads; it closes the file. */}
            {backBesideFile && (
              <>
                <Tip content={openAttachment ? `Close ${openAttachment.name} and show ${fileBackLabel ?? 'the list'}` : `Back to ${fileBackLabel ?? backLabel}`}>
                  <button type="button" className="ib-pback" onClick={backToList} aria-label={`Back to ${fileBackLabel ?? backLabel}`} data-file-back="">
                    <Icon name="chevL" size={16} />
                    <span className="ib-pback-l"><ProjectName name={fileBackLabel ?? backLabel} /></span>
                  </button>
                </Tip>
                <span className="ib-vsep" aria-hidden="true" />
              </>
            )}
          </>
        )}
        {/* The bar: the subject first, then icons with tooltips (approval "inbox-thread-artifacts"): Artifacts, Expand / Fold all, ⋯ More (read actions, Snooze, Archive), the close. */}
        {phone && artifactsOn && !worker ? null : (
          <>
            {/* The thread's title, always in the bar and nowhere in the body (the owner, 2026-11-15): its name (the list's
                rule, `threadChipName`; in Reviews, `barName`) with its heading after it, muted, else its heading; cut, a
                tap opens it whole (thread/ThreadBarTitle.tsx). The pane's h2, the focus target when focus has nowhere else to go. */}
            {!worker && <ThreadBarTitle key={thread.thread_id} thread={thread} name={barName} heading={heading} face={titleFace} project={phone || coordinatorChat ? null : thread.project.name} />}{!artifactsOn && swarmUi.button}
            {!artifactsOn && browser.button}{!artifactsOn && sidePane.button}{sketchHeader}
            {/* The thread's PRs (approval "inbox-pr-binding"): Artifacts' sibling (the owner, 2026-12-09), at its icon's size;
                none, no button (the ⋯ menu's Add a pull request shows it with its card open on the Add field). */}
            {!artifactsOn && pullsOffered && (
              <ThreadPullsButton
                threadId={thread.thread_id}
                summary={row?.pulls}
                adding={addingPull}
                onAddingDone={() => {
                  setAddingPull(false);
                  setPostAfterAdd(false);
                }}
                onPost={decisionsPostable ? postOn : undefined}
                postOnAdd={postAfterAdd}
                review={pullReview}
              />
            )}
            {/* Questions sit right before Artifacts, after the PRs (the owner, 2026-12-17). */}
            {!artifactsOn && <QuestionsOnlySwitch state={questionsOnly} count={openCounts(openQ.questions, openActions).total + (planWaiting ? 1 : 0) + (questionsExtra?.open ?? 0)} actions={openActions.length} />}{artifactsButton && !(phone && coordinatorChat) && (
              <Tip content={withShortcut(artifactsOn ? 'Back to the thread' : linksOnly ? plural(linkList.count, 'link') : plural(artifactCount, 'artifact'), { scope: inboxThreadShortcuts, action: 'artifacts' })}>
                <button
                  ref={artifactsButtonRef}
                  type="button"
                  className="ib-iconbtn ib-artbtn"
                  aria-label={linksOnly ? `Links, ${linkList.count}` : `Artifacts, ${artifactCount}`}
                  aria-keyshortcuts={artifactsKeys}
                  aria-pressed={artifactsOn}
                  onClick={() => onArtifacts?.(!artifactsOn)}
                  data-artifacts-button=""
                >
                  <Icon name="artifacts" size={17} />
                  {(linksOnly ? linkList.count : artifactCount) > 0 && (
                    <span className="ib-artbtn-n" aria-hidden="true">
                      {linksOnly ? linkList.count : artifactCount}
                    </span>
                  )}
                </button>
              </Tip>
            )}
            {!one && !artifactsOn && !coordinatorChat && !worker && (
              <>
                {!phone && <Tip content="Expand visible messages">
                  <button type="button" className="ib-iconbtn" data-expand-visible="" onClick={expandVisible} aria-label="Expand visible messages" aria-disabled={allOpen || !!openAll.opening}>
                    <Icon name="eye" size={16} />
                  </button>
                </Tip>}
                <Tip content={allOpen ? 'Fold the earlier messages' : 'Expand all messages'}>
                  <button type="button" className="ib-iconbtn" data-expand-all="" onClick={expandAll} aria-label={allOpen ? 'Fold the earlier messages' : 'Expand all messages'}>
                    <Icon name={allOpen ? 'fold' : 'unfold'} size={16} />
                  </button>
                </Tip>
              </>
            )}
            {find.inBar}<ThreadMore
              {...copyHost} find={find.inMenu}
              expandVisible={phone && !one && !artifactsOn && !coordinatorChat && !worker ? { run: expandVisible, disabled: allOpen || !!openAll.opening } : undefined}
              chatActions={worker || (phone && coordinatorChat) ? {
                steps: worker ? { lists: stepLists, pane: sectionRef } : undefined,
                artifacts: artifactsButton ? { label: linksOnly ? `Links, ${linkList.count}` : `Artifacts, ${artifactCount}`, open: () => onArtifacts?.(!artifactsOn) } : null,
              } : undefined}
              pin={onPin ? { pinned: pinShown, onToggle: togglePin } : undefined}
              priority={priority}
              markRead={menuMarkRead} canMarkRead={markReadEnabled}
              markUnread={markUnreadInMenu ? onMarkUnread : undefined}
              archive={{ archived, onToggle: () => void resolve(!archived), done: archived || !onDone ? undefined : { action: inDone ? 'not-done' : 'done', onPick: () => onDone(!inDone) } }}
              launch={launchMenu} details={{ thread, launched: startedAs, coordinatorChat, home: live?.home, withName: startedTo ? authors.sessionName(startedTo.session) ?? addresseeName(startedTo.host, startedTo.session) : root.author.kind === 'agent' ? (root.author.session && authors.sessionName(root.author.session)) || agentName(root.author) : null, sessions: { participants, first: nextRecipient ?? wordsAsking?.session ?? null, authors, computer: machine?.name ?? null, onToast } }}
              snooze={snoozeProps}
              snoozeRequest={snoozeRequest}
              requestGuide={guideOffered ? () => void requestGuide() : undefined}
              addPull={pullsOffered && !artifactsOn ? () => setAddingPull(true) : undefined}
              postDecisions={
                decisionsPostable && !artifactsOn
                  ? {
                      post: postOn,
                      addPullThenPost: () => {
                        setPostAfterAdd(true);
                        setAddingPull(true);
                      },
                    }
                  : undefined
              }
            />

            {worker || phone || backBesideFile || ((stacked || threadAlone) && !paired) ? null : (
              <>
                <span className="ib-vsep" aria-hidden="true" />
                <Tip content="Close">
                  <button type="button" className="ib-iconbtn" onClick={onClose} aria-label="Close the thread">
                    <Icon name="x" />
                  </button>
                </Tip>
              </>
            )}
          </>
        )}
      </div>
  );
  return (
    <CommentPictures thread={thread.thread_id} records={records}>
    <OpenBesideContext.Provider value={browser.openAt}>
    <ReuseContext.Provider value={reuseApi}><HeldScopeContext.Provider value={footHeld.scope}><AuthorNamesProvider value={authors.sharedName} menu={authors.acts}><OwnStartMark name={runLine?.own?.name} session={startedTo?.session}>
    <section
      ref={sectionRef}
      onFocusCapture={onPaneFocus}
      onPointerDownCapture={onPaneFocus} {...boxAway.caretEvents}
      data-co-chat={coordinatorChat ? '' : undefined} inert={coordinatorChat && parked || undefined}
      className={`ib-pane${(fileOpen && !coordinatorChat) || swarmUi.beside ? ' ib-withfile' : ''}`}
      data-full={threadAlone && !fileOpen && !swarmUi.beside ? '' : undefined}
      aria-label={worker ? workerName : thread.subject ?? 'Thread'}
      data-thread-id={thread.thread_id}
      {...paneDrop.handlers}
    >
      <ReplyWriting threadId={thread.thread_id} open={box.open} onOpen={openBox} text={replyText} kept={keptWords !== ''} sending={sending}
        loading={replyDraft.loadedFor !== thread.thread_id} subject={unsentSubject} unsentFiles={unsentFiles} files={replyFiles.files.length > 0} pane={sectionRef} />
      {paneDrop.over && (
        <div className="ib-panedrop" aria-hidden="true" data-pane-drop="">
          <span className="ib-panedrop-card">
            <Icon name="clip" size={20} />
            <span>
              <b>Drop to attach to your reply</b>
              <span className="ib-panedrop-sub">Images, PDFs, any file up to {INBOX_UPLOAD_MAX_BYTES / (1024 * 1024)} MB</span>
            </span>
          </span>
        </div>
      )}
      {worker && <WorkerHeading threadId={thread.thread_id} name={workerName} controls={headRef} />}
      {worker ? worker.slot && createPortal(controls, worker.slot) : controls}
      {headLine}<div
        className={`ib-pbody${one ? '' : ' ib-folding'}`}
        ref={bodyRef}
        hidden={artifactsOn || questionsOnly.on}
        data-acts={groupedActs ? '' : undefined}
        // Something stands after a name here (its tool, a model): every head's name column is wider, so the rows still line up.
        data-session-labels={thread.messages.some((m) => m.author.kind === 'agent' && speakerWords(speakerOf(m)).quiet !== null) ? '' : undefined}
      >
        {/* The tick rail, pinned inside the scroller so the wheel over it scrolls the thread (computers, no file open, not in Artifacts); a new one per thread. */}
        {!fileOpen && !phone && !artifactsOn && <ThreadTickRail key={thread.thread_id} threadId={thread.thread_id} messages={thread.messages} bodyRef={bodyRef} onJump={jumpTo} launchOn={promptsOn} hidden={hiddenEarlier} />}
        {/* A focus target (the way back's fallback, a stacked thread), never a tab stop. Reactions on every message: one host. */}
        <MessageReactHost body={bodyRef} api={reactApi} copy={newestCopyHost} phone={phone} takeBackOf={(m) => (gone ? null : acts.current.takeBackOf(m))} />
        {reviewView && <ReviewContextLine view={reviewView} thread={thread} onOpenGuide={onOpenGuide} />}
        <ThreadTagLine threadId={thread.thread_id} phone={phone} />
        {reviewView?.fromThread && (
          <p className="ib-rvfrom" data-review-from="">
            Review from thread{' '}
            <button type="button" className="ib-rvctx-link" dir="auto" onClick={reviewView.onWholeThread} data-review-from-link="">
              {reviewView.fromThread}
            </button>
          </p>
        )}
        <ThreadMeta machine={machine} cardChip={cardChip} messages={thread.messages} />
        {notice}
        {startedAs && !startedAs.adopted_session && <StartedBy coordinatorChat={coordinatorChat} launched={startedAs} root={thread.messages[0]} project={thread.project.name} />}
        {confirmDelete && launched && (
          <LaunchDeleteConfirm
            launched={launched}
            onCancel={() => setConfirmDelete(false)}
            onDelete={() => {
              setConfirmDelete(false);
              // A scratch folder that was not the one the Inbox made (a link, another folder, gone) is kept: the toast says so.
              void launchAct(
                () => inboxApi.launchDelete(launched.id, machine?.id ?? null),
                (result) => (result.scratch_removed === false ? { lead: 'Session deleted', detail: 'its scratch folder was kept' } : { lead: 'Session deleted' }),
              );
            }}
          />
        )}
        {launchError && (
          <p className="ib-error" role="alert" data-launch-error="">
            {launchError}
          </p>
        )}
        {startedTo && !startedAs && (root.coordinator_note?.kind === 'send' ? <SentBy root={root} project={thread.project} /> : (
          <div className="ib-tmeta" data-started-by="">
            <span>You started this thread</span>
            <span className="ib-tdot" aria-hidden="true" />
            <span>
              to {authors.sessionName(startedTo.session) ?? addresseeName(startedTo.host, startedTo.session)} in <bdi>{thread.project.name}</bdi>
            </span>
          </div>
        ))}
        {handedOff && (
          // The thread was handed to another session (approval "inbox-tag-handoff"): who has it now.
          <div className="ib-tmeta" data-thread-owner="">
            <HostMark host={handedOff.to!.host} agent={handedOff.to!.session} />
            <span>
              Now with <b>{handoffName(handedOff)}</b>
            </span>
            <span className="ib-tdot" aria-hidden="true" />
            <span>handed off {whenTime(handedOff.created_at)}</span>
          </div>
        )}
        {/* By this window's clock: an archived thread stays open across its time with no list read to end it. */}
        {row?.snoozed && inboxRowSnoozed(row) && (
          <div className="ib-readline" data-snooze-line="">
            <Icon name="clock" size={16} />
            <div>Snoozed until {inboxSnoozeWhen(row.snoozed.until)}</div>
            {onUnsnooze && (
              <button type="button" onClick={onUnsnooze} data-unsnooze="">
                Unsnooze
              </button>
            )}
          </div>
        )}
        {/* Seen: a swarm's summary or two or more sessions. The start lines above and the count and time: a screen reader's (parts/quietTop.css); the eye's in ⋯ Details. */}
        {!reviewView && (
          <ThreadMetaLine drawn={!one || !!swarmUi.row} body={bodyRef} sessions={sessions.length > 1 || !!swarmUi.row} words={`${sessions.length} ${!!swarmUi.row} ${!!row?.snoozed && inboxRowSnoozed(row)} ${snoozeBack}`}>
            {swarmUi.row ?? (sessions.length > 1 && <ThreadSessions sessions={sessions} phone={phone} agentFilter={agentFilter} onAgentFilter={onAgentFilter} foot={swarmUi.make} />)}
            <span className="ib-tmeta-rest" data-thread-meta-rest="">
              {plural(firstWindow(thread)?.total ?? thread.messages.length, 'message')}, {spanWords(root.created_at, thread.messages[thread.messages.length - 1]!.created_at)}
            </span>
          </ThreadMetaLine>
        )}
        <ChatHistory key={`history-${thread.thread_id}`} ref={history} body={bodyRef} enabled={coordinatorChat && !landing && !snoozeBack && !artifactsOn && !questionsOnly.on}>
        {feed.flatMap((message, index) => withFirstCard(firstCard, message.id, (() => {
          const preview = walks.sendOf.get(message);
          const held = preview && (outbox.find(entry => entry.key === preview.key) ?? (preview.listed ? undefined : preview.held));
          const before: React.ReactNode[] = [];
          // The middle of a long read run: one fold ("Show 20 earlier · N hidden") in place of the part still hidden.
          // What is still hidden always starts at the run's first message, so no slice is needed here.
          const run = walks.runAt.get(message.id) ?? -1;
          const isNew = showNew && fresh.has(message.id);
          // "New since you looked", above the first new message (not above the first message of the thread).
          // "Back from snooze" takes that line's words when it sits there, and otherwise draws the same line itself.
          // With more than 20 new, the older new ones start behind a fold (planFolds): the line sits above that fold.
          const backHere = snoozeBackPlace.current?.above === message.id;
          const waits = openAll.waits(message.id);
          // The line above the first new message stays drawn while that message waits its turn.
          if (run < 0 && (hiddenNow.has(message.id) || (waits === 'undrawn' && walks.firstFresh !== index))) return before;
          const markers = work.markersAt(index);
          if (markers) before.push(...markers);
          if (isNew && index > 0 && walks.firstFresh === index) {
            before.push(
              <div className="ib-newdiv" key="new-divider" data-new-divider="" data-snooze-back-line={backHere ? '' : undefined} role="separator" aria-label={backHere ? `${snoozeBackWords}: ${plural(fresh.size, 'new message')}` : `New since you looked: ${plural(fresh.size, 'message')}`}>
                {backHere ? snoozeBackWords : 'New since you looked'}
              </div>,
            );
          } else if (backHere) {
            before.push(
              <div className="ib-newdiv" key="snooze-back-line" data-snooze-back-line="" role="separator" aria-label={snoozeBackWords}>
                {snoozeBackWords}
              </div>,
            );
          }
          if (run >= 0) before.push(<EarlierMessages key={`fold-${run}`} run={run} fold={fold} messages={thread.messages} stepRun={stepRun} stepsOnly={coordinatorChat} press={earlierPress} />);
          if (hiddenNow.has(message.id) || waits === 'undrawn') return before;
          for (const move of threadMoves.byMessage.get(message.id) ?? []) before.push(moveLine(move, message));
          const isAgent = message.author.kind === 'agent';
          // A named session's message leads with that name, its tool after it, quieter (speaker.ts): "plannotator-ops ·
          // Claude Code", the whole of it on hover and to a screen reader. The session's poll names it. Display only: no
          // tool takes a label, but Claude Code's comes from the transcript, which the session's own model can
          // append to, so it never proves who wrote (its tool and mark stay, and the server refuses "You").
          // In a thread with two or more sessions each is named as the "to" list names it ("Claude Code 2").
          const speaker = speakerOf(message); // one rule with the questions view: thread/speaker.ts
          const [{ kind, named, name }, { quiet: authorLabel, tip: nameTip, said: nameSaid }] = [speaker, speakerWords(speaker)];
          // The day too when it is not today, and the whole moment on hover.
          const time = whenTime(message.created_at);
          const fullWhen = fullTime(message.created_at);
          // A permission prompt: its card, or nothing for the reply that answered it and the follow-up that withdrew it.
          if (isPermMessage(message) || permAnswerReplies.has(message.id)) {
            if (isPermMessage(message) && (message.questions?.length ?? 0) > 0) {
              before.push(
                <article className="ib-message pc-item" key={message.id} data-author="agent" data-message-article={message.id}>
                  <div data-message-id={message.id}>
                    {permCard(message)}
                  </div>
                </article>,
              );
            }
            if (message === last && runInMessage && !runInCard) before.push(<div className="ib-msg" key="perm-run">{runLineEl}</div>);
            return before;
          }
          if (isQuietNote(message)) { // the Inbox's own note: one quiet line in place of the message, never "You"
            before.push(<QuietNote key={message.id} message={message} agent={message.to ? toName(message, message.to) : 'the agent'}>{message === last && runInMessage && !runInCard && <RunLine run={shownRun} canOpen={!!openTerminal} machine={machine?.id ?? null} machineName={machine?.name ?? null} onChanged={() => onRunChanged?.()} />}</QuietNote>);
            return before;
          }
          if (message.scheduled_run) {
            const tail = message === last && runInMessage && !runInCard && runLineEl;
            before.push(<RunDivider key={message.id} message={message} messages={thread.messages} run={runLine} tail={tail} />);
            return before;
          }
          const open = one || (!fold.folded.has(message.id) && !waits);
          if (!open) {
            const holdings = holdingsOf(message, {
              delivered: !coordinatorChat && isDelivered(message, root),
              waiting: waitingAlso.includes(message),
              picked: pickedIn(message.id, pending),
            });
            const snippet = foldSnippet(message, thread.messages, keptFirstWords, (replyId) => sentCommentWordsOf(files, replyId));
            const label = `${nameSaid}${placeSaid(message, places)}, ${time}${isNew ? ', new' : ''}${holdings.length > 0 ? `. ${holdings.map((h) => h.say).join(', ')}` : ''}. ${snippetText(snippet)}`;
            before.push(
              <article
                className="ib-message ib-folded"
                key={rowKey(message)}
                data-author={message.author.kind}
                data-message-article={message.id}
                data-folded=""
                data-fold-new={fold.stepped.has(message.id) ? '' : undefined}
                data-new={isNew ? '' : undefined}
                data-sighted={sightedIds.has(message.id) ? '' : undefined}
                data-arrival={arrivalIds.has(message.id) ? '' : undefined}
                data-arrived={arrivedIds.has(message.id) ? '' : undefined}
                tabIndex={-1}
                ref={arms.ref(message.id)}
              >
                <ArmScope arms={arms} id={message.id}>
                <button type="button" className={`ib-fline${isNew ? ' ib-fl-unread' : ''}`} data-fold-head="" aria-expanded={false} aria-label={label} onClick={() => { earlierPress('row'); toggleMessage(message.id); }}>
                  <HeadMark message={message} bare={bare} />
                  <Tip content={nameTip} cut={!authorLabel && !named}>
                    {authorLabel ? (
                      labelledAuthorName({ agent: name, label: authorLabel, hidden: true })
                    ) : (
                      <span className="ib-fl-nm" data-session-name={named ? '' : undefined}>
                        {named ? <bdi>{name}</bdi> : name}
                      </span>
                    )}
                  </Tip>
                  {/* An answers snippet is shortened (each prompt cut at a word): its whole text always; words only while cut. */}
                  <Tip content={snippetText(snippet)} cut={snippet.kind !== 'answers'}>
                    <span className="ib-fl-sn" dir="auto" data-snippet={snippet.kind}><SnippetText snippet={snippet} /></span>
                  </Tip>
                  <HoldingChips holdings={holdings} />
                  <Tip content={fullWhen}><span className="ib-fl-tm">{time}</span></Tip>
                </button>
                {groupedActs && <FoldedActs arms={arms} message={message} time={time} live={liveMessage(message)} face={reactApi.offered(message) ? (reactApi.plain() ? 'plain' : 'skills') : null} acts={acts} copy={newestCopyHost} />}
                </ArmScope>
              </article>,
            );
            return before;
          }
          const messageFiles = messageTiles(message, attachments);
          const fileCount = isAgent ? messageFiles.length : 0;
          const filesOpen = fileCount > 0 && headerOpen.has(message.id);
          const bandId = `ib-hatts-${message.id}`;
          const sentTags = messageTags(message).filter((t) => !t.handed_away);
          const ownerOfSent = message.to ?? (askedBy(message)?.author.kind === 'agent' ? askedBy(message)!.author : null);
          const tagNames = sentTags.map((t) => authors.sessionName(t.session) ?? tagName(t,ownerOfSent && 'host' in ownerOfSent ? ownerOfSent.host : null, ownerOfSent && 'session' in ownerOfSent ? ownerOfSent.session : null)).join(', ');
          const revealed = revealedId === message.id;
          const earlier = earlierDelivered(message);
          const originals = contexts?.get(message.id);
          const below = isAgent ? undefined : replyLinks.get(message.id);
          const contents = (children: React.ReactNode) => coordinatorChat && !isAgent && !message.coordinator_note && !isInboxNote(message)
            ? <PersonMessage message={message} answers={preview?.answers ?? sentAnswersByReply.get(message.id)}
                comments={preview?.comments ?? sentCommentsByReply.get(message.id)?.groups}
                landed={landing?.messageId === message.id || landedOn.current === `${thread.thread_id}/${message.id}`} stopHold={stopHold} onOpenRow={(jump) => openSentRow(jump, allFiles, acts)}>{children}</PersonMessage>
            : children;
          const ownReply = coordinatorChat && speaksForCoordinator(message, speakerNames, formerSpeakers);
          before.push(
            <article
              className="ib-message"
              key={rowKey(message)}
              data-sending={preview && !preview.failed ? '' : undefined} data-outbox={held?.key} data-outbox-state={held?.state}
              data-send-tail={message === feed.at(-1) && !isAgent && launchOn ? '' : undefined}
              data-author={coordinatorChat && message.coordinator_note ? 'agent' : message.author.kind}
              data-message-article={message.id}
              data-co-reply={ownReply ? '' : undefined} aria-label={coordinatorChat ? nameSaid : undefined}
              data-open={one ? undefined : ''}
              data-new={isNew ? '' : undefined}
              data-sighted={sightedIds.has(message.id) ? '' : undefined}
              data-arrival={arrivalIds.has(message.id) ? '' : undefined}
              data-arrived={arrivedIds.has(message.id) ? '' : undefined}
              tabIndex={-1}
              ref={arms.ref(message.id)}
            >
              <ArmScope arms={arms} id={message.id} rests>
              <MessageView
                data={{
                  message, coordinatorReply: ownReply,
                  phone, bare, groupedActs, menuReply: phone && !coordinatorChat,
                  one,
                  isNew,
                  revealed,
                  time,
                  fullWhen,
                  name,
                  nameSaid,
                  nameTip,
                  named,
                  kind,
                  authorLabel, nameMenu: authors.menuOf(message),
                  folder: multiAgent ? headFolder(message, thread, taggable) : thread.project.name, home: thread.project.name,
                  toLabel: isAgent ? 'you' : inboxTagsOnly(message, askedBy(message)) ? tagNames : message.to ? toName(message, message.to) : recipientName(askedBy(message)),
                  ended: isAgent && askerEnded && message.id === asking?.message.id, soloTo: !multiAgent && sentTags.length === 0 && !askerEnded,
                  tagNames: sentTags.length > 0 && !inboxTagsOnly(message, askedBy(message)) ? tagNames : null,
                  fileCount,
                  filesOpen,
                  changed: fileCount > 0 ? changedCount(messageFiles) : 0,
                  filesNear: fileCount > 0 && !coordinatorChat && !originals && !planHoldsFiles(message) && !message.attachments?.some((a) => inboxViewKind(a.kind, a.name) === 'plannotator-diagram') && filesNear(message.body),
                  live: liveMessage(message),
                  face: reactApi.offered(message) ? (reactApi.plain() ? 'plain' : 'skills') : null,
                  acts,
                  copy: newestCopyHost,
                }}
                draw={drawMessageHead}
              />
              <div className="ib-msg" data-revealed={revealed ? '' : undefined}>
                {fileCount > 0 && (
                  <div className="ib-hatts" id={bandId} role="region" aria-label="Attachments in this message" hidden={!filesOpen} onKeyDown={closeHeaderOnEscape(message.id)} data-header-band={message.id}>
                    {filesOpen && (
                      <>
                        <AttachmentTiles
                          attachments={messageFiles} followed={followed}
                          annotationCounts={countsByPath}
                          onOpen={openFromMessage}
                          onOpenAs={phone || fileStacked ? undefined : openFromMessage}
                          openId={file && !full && !phone && !fileStacked ? file.id : null}
                          placement="header"
                          openIn={openIn} media={mediaHost} pinOf={(a) => ({ threadId: thread.thread_id, key: openArtifactKey(artifactList, a.id) })}
                        />
                        <p className="ib-hatts-note">Also at the end of the message.</p>
                      </>
                    )}
                  </div>
                )}
                {contents(<>
                {(message.reask?.length ?? 0) > 0 ? (
                  <ReaskNote
                    message={message}
                    agent={message.to ? toName(message, message.to) : (authors.sharedName(askedBy(message)) ?? reaskNoteAgent(askedBy(message)?.author, asker))}
                    picks={walks.picks.get(message.id) ?? 0}
                  />
                ) : (
                <>
                {reviewView?.asked && message.id === thread.messages[0]?.id && <p className="ib-rvasked" data-review-asked="">{reviewView.asked}</p>}
                {originals ? (
                  <ReplyContext originals={originals} name={m => speakerOf(m).name} jump={jumpToQuote} />
                ) : !coordinatorChat && isPersonAuthor(message.author) && message.quote && (
                  <SentQuoteLine message={messagesById.get(message.quote.of)} words={message.quote.words} phone={phone} onJump={() => jumpToQuote(message.quote!)} />
                )}
                {voice.others.wrap(<MessageView data={bodyData(previewPicks(message, sendsDrawn), name)} draw={drawMessageBody} />)}
                </>
                )}
                {(message.attachments?.length ?? 0) > 0 && (
                  <InlineDiagrams files={attachments.filter((a) => a.message_id === message.id)} records={fileRecords}
                    readOnly={fileReadOnly(message)} onSaved={saveRecord} onRemoved={dropRecord} artifacts={artifactList} onOpenLatest={openFromMessage}
                    onOpenFile={onOpenNamedFile && fileRefsHere ? (ref) => openFileRef(message.id, { from: 'root', path: ref.path, line: ref.start, lineEnd: ref.end }) : undefined}
                    onSide={onSide} />
                )}
                {/* An agent's files, and the person's own (compose): the same tiles and viewers. */}
                {(message.attachments?.length ?? 0) > 0 && !planHoldsFiles(message) && (
                  <AttachmentTiles placement={coordinatorChat ? 'coordinator' : 'foot'}
                    attachments={messageFiles} followed={followed}
                    annotationCounts={countsByPath}
                    onOpen={openFromMessage}
                    onOpenAs={phone || fileStacked ? undefined : openFromMessage}
                    openId={file && !full && !phone && !fileStacked ? file.id : null}
                    openIn={openIn} media={mediaHost} pinOf={(a) => ({ threadId: thread.thread_id, key: openArtifactKey(artifactList, a.id) })}
                    newestId={newestFileId} newestKeycap={!file} pageOf={isAgent ? message : undefined}
                  />
                )}
                </>)}
                {below && (coordinatorChat
                  ? <ReplyContext down originals={below.map(m => originalOf(m, sentAnswersByReply))} name={m => speakerOf(m).name} jump={quoted => jumpToReply(quoted.of)} />
                  : <ReplyLinks replies={below} phone={phone} onJump={jumpToReply} />)}
                {isAgent && message.combine_left && <CombineLeftNote left={message.combine_left} />}
                {message.guide &&
                  (codeReview && message.guide.review ? (
                    <ReviewCard guide={message.guide} outcome={reviewOutcomes.get(message.id) ?? null} verdict={!thread.pull_theirs && !message.guide.walkthrough} onInReviews={onInReviews} onOpen={() => onOpenGuide(message.id)} />
                  ) : (
                    <GuideCard guide={message.guide} onOpen={() => onOpenGuide(message.id)} />
                  ))}
                {isAgent && message.ack && (
                  <AckPill ack={message.ack} agent={name} wakes={message.wakes === true} connection={message.id === ackWaiting?.id ? ackConnection : undefined} messageId={message.id} shipIt={root.ship_it} />
                )}
                {message === lastAgent && liveMessage(lastAgent) && waitingHoldsUp.length > 0 && (
                  <div className="ib-waitfoot">
                    <b>Waiting on this answer</b>
                    <span className="ib-badge ib-b-hold">Holds up {waitingHoldsUp.length}</span>
                    <span className="ib-sp" />
                    <button type="button" className="ib-mut" onClick={() => setHoldsOpen((v) => !v)} aria-expanded={holdsOpen} data-fold-row="">{holdsOpen ? 'Hide' : 'Show'} <FoldChev open={holdsOpen} />
                    </button>
                  </div>
                )}
                {message === lastAgent && holdsOpen && waitingHoldsUp.length > 0 && (
                  <ul className="ib-holds">
                    {waitingHoldsUp.map((held) => (
                      <li key={held}>{held}</li>
                    ))}
                  </ul>
                )}
                {preview?.failed ? <FailedReply failure={preview.failed} /> : preview && !(message === feed.at(-1) && (chatSend || (coordinatorChat && footWork && !held))) && <SendStatus held={held} machine={machine} listed={!!preview.listed} earlier={queuedTail && message !== feed.at(-1)} />}
                {message === feed.at(-1) && runInMessage && !runInCard && runLineEl}{message === feed.at(-1) && !shownRun && launched && message.author.kind === 'agent' && <RunLineAfter coordinatorChat={coordinatorChat} launchId={launched.id} agent={launched.agent} machine={machine?.id ?? null} reply={message.id} />}
                {message === last && !shownRun && (delivered || inboxTagsOnly(last, askedBy(last))) && tagLines.length > 0 && (
                  // Lines (approval "inbox-tag-agents"): the owner first (none when only its tags get it), then each tagged session.
                  <ul className="ib-tg-dl" data-tag-lines="" tabIndex={-1}>
                    {delivered && <OwnerLine host={ownerHost} session={replySession} name={ownerLineName} delivered={delivered} takeBackLast={takeBackLast} takingBack={takingBack} sendingNow={sendingNow} sendNow={sendNow} />}
                    {tagLines.map(({ tag, name, line }) => (
                      <li key={tag.session} data-tag-line={tag.session} data-delivery={line.state}>
                        <HostMark host={tag.host} agent={tag.session} />
                        {line.wait ? <UndeliveredText wait={line.wait} name={name} /> : <DeliveryLineText line={line} />}
                        {(line.sendNow || line.noTurn) && (
                          <button
                            type="button"
                            className="ib-sendnow"
                            data-send-now={tag.session}
                            aria-label={line.noTurn ? `Try again with ${name}` : `Send now to ${name}`}
                            disabled={tagSendNow?.id === last.id && tagSendNow.session === tag.session && tagSendNow.busy}
                            onClick={() => void sendTagNow(tag.session)}
                          >
                            {line.noTurn ? 'Try again' : 'Send now'}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <StartedLines of={message.id} kept={!!thread.messages[0]?.agent_names} starts={startedWith} last={message === last} machine={machine?.id ?? null} machineName={machine?.name ?? null} onChanged={() => { onRunChanged?.(); void onChanged(); }} />
                {message === last && sendHeld.tag.view(tagSendNow?.id === last.id ? tagSendNow.error : null, (text) => <p className="ib-error" role="alert" data-send-now-error="">{text}</p>)}
                {startWithdrawn(message) ? <WithdrawnLine name={toName(message, message.to!)} /> : earlier !== null && <DeliveredLine text={earlier} />}
                {message !== last && <LostReplies message={message} thread={thread} asked={askedBy(message)} nameOf={(tag) => tag ? tagName(tag, null, null) : message.to ? toName(message, message.to) : recipientName(askedBy(message))} time={whenTime} changed={onChanged} parked={parked} />}
                {message === last && cloudLast && <CloudWakeLine wake={cloudLast.cloud_wake} fallbackName={addresseeName(lastTo?.host ?? 'cloud')} time={whenTime} />}
                {message === last && !shownRun && t3Wait && !delivered?.wait && tagLines.length === 0 && (
                  <T3WaitLine reason={t3Wait}>{takeBackLast && <TakeBackButton busy={takingBack} onPress={takeBackLast} />}</T3WaitLine>
                )}
                {message === last && lastOwnLine && !(message.started_with && !message.delivery) && <ReplyDelivery name={ownerLineName} delivered={lastOwnLine} takeBackLast={takeBackLast} takingBack={takingBack} sendingNow={sendingNow}
                  sendNow={sendNow} restart={restart} restartName={restartName} underRun={!!shownRun} />}
                {takeBack.state?.id === message.id && <TakeBackLine state={takeBack.state} id={message.id} held={takeBack.held} />}
                {message === last && delivered?.state !== 'delivered' && sendHeld.now.view(sendNowError, (text) => <p className="ib-error" role="alert" data-send-now-error="">{text}</p>)}
                {message === last && savedFor && delivered && (
                  <SavedLine
                    card={savedCard}
                    message={last}
                    delivered={delivered}
                    name={ownerLineName}
                    ended={{ host: repliedTo?.author.kind === 'agent' ? (repliedTo.author.host ?? '') : '', session: savedFor }}
                    taken={lastTags.filter((tag) => tag.delivery && !tag.handed_away).map((tag) => tag.session)}
                    thread={thread}
                    live={live}
                    resumable={replyResume}
                    takeBack={takeBackLast ? { busy: takingBack, press: takeBackLast } : null}
                    onReload={loadLive}
                    onMoved={onChanged}
                  />
                )}
                {/* A launched agent that is gone: the reply waiting on it can move, addressed to it or answering it. */}
                {message === last && (shownRun ? shownRun.state === 'missing' && waitingCanMove : (delivered?.state === 'undelivered' && !delivered.noTurn) || !!delivered?.inboxOff) && lastTo && (
                  <SendToAnotherSession
                    messageId={last.id}
                    stuck={delivered?.stuck === true}
                    ended={lastTo}
                    taken={lastTags.filter((tag) => tag.delivery && !tag.handed_away).map((tag) => tag.session)}
                    project={thread.project.name}
                    live={pendingLive}
                    onReload={loadPendingLive}
                    onMoved={onChanged}
                  />
                )}
              </div>
              </ArmScope>
            </article>,
          );
          return before;
        })())).concat(work.markersAt(feed.length) ?? [])}
        </ChatHistory>
        {threadMoves.end.map((move) => moveLine(move))}<CloudMoveLive threadId={thread.thread_id} />
        {(coordinatorChat || footWork) && shownRun && !runInCard && <RunStopPlace value={!coordinatorChat || (footWork && !chatStop) ? false : stopSlot}><div className="ib-co-runfoot" data-co-run-foot={coordinatorChat ? '' : undefined}><RunLine coordinatorChat={coordinatorChat} footWork={footWork} run={shownRun} canOpen={!!openTerminal} canReaddress={waitingCanMove && anotherCanTake} machine={machine?.id ?? null} machineName={machine?.name ?? null} onChanged={() => onRunChanged?.()} onChangeUrl={changeCloneUrl} /></div></RunStopPlace>}
        {reviewView && <ReviewViewNote view={reviewView} />}
        {/* Held replies, "Sending…", the live regions (thread/SendStrip.tsx, the foot's held status): at the questions view's end while it is on. */}
        {!questionsOnly.on && sendStrip}
        {(showNew || returnPlace.here !== null) && (!phone || (coordinatorChat && !(pillOnRow && footRowShown))) && newPill}
        {!questionsOnly.on && footHeld.live(error, true)}
        {/* The room a step of the middle fold borrows (roomRef, shrinkRoom). */}
        <div className="ib-fold-room" ref={roomRef} aria-hidden="true" data-fold-room="" />
      </div>
      {questionsOnly.on && !artifactsOn && (
        <QuestionsOnlyView
          state={questionsOnly} messages={thread.messages} open={{ questions: openQ.questions, actions: openActions }} live={liveMessage} speaker={speakerOf} jump={jumpTo} files={allFiles} tail={<>{sendStrip}{footHeld.live(error, true)}</>}
          card={(m, key, name) => voice.others.wrap(<MessageView data={bodyData(m, name, key)} draw={drawMessageBody} />)}
          whole={(m) => (isPermMessage(m) ? permCard(m) : null)}
          actions={(m, records, name) => drawActionItems(bodyData(m, name), records)}
        />
      )}
      {/* An html block opened big from the Artifacts grid or wall (HtmlArtifactOpen.tsx), with the message's own comments. */}
      <HtmlArtifactOpen threadId={thread.thread_id} messages={thread.messages} commentsOf={(m) => ((m.author.kind === 'agent' || !isInboxNote(m)) && liveMessage(m) ? (messageComments.get(m.id) ?? NO_ANNOTATIONS) : null)} acts={acts} />
      {/* A coordinator's worker keeps its tab's bar on a phone too, so the grid's own bar holds the way back. */}
      {artifactsOn && (!phone || worker) && <ArtifactsBar onBack={() => onArtifacts?.(false)}>{viewSwitch}</ArtifactsBar>}
      {artifactsOn && coordinatorArtifacts && (
        <ThreadArtifactBody links={null} heading={linksHeadingRef} size={artifactSize.size}>
          {coordinatorArtifacts.view(artifactsHeadingRef)}
        </ThreadArtifactBody>
      )}
      {artifactsOn && !coordinatorArtifacts && (
        <ThreadArtifactBody links={linksOn ? linkList : null} heading={linksHeadingRef} size={artifactSize.size}>
          <ArtifactsView
            ref={artifactsHeadingRef}
            focusTile={focusArtifact}
            threadId={thread.thread_id}
            artifacts={files === null ? null : artifactList}
            annotationCounts={countsByPath}
            openId={file && !shownFull ? file.id : null}
            // Focus comes back to the tile the file opened from.
            onOpen={(artifact) => openFromMessage(artifact.attachment, null, () => (artifactOpened.current = artifactKey(artifact)))}
            onOpenGuide={(artifact) => {
              artifactOpened.current = artifactKey(artifact);
              onOpenGuide(artifact.messageId);
            }}
            onOpenAs={phone || fileStacked ? undefined : (artifact, view) => openFromMessage(artifact.attachment, view, () => (artifactOpened.current = artifactKey(artifact)))}
            openIn={openIn} phone={phone} media={mediaHost} />
        </ThreadArtifactBody>
      )}
      {gone && <GoneWords words={boxWords()} />}<div className="ib-pfoot" onClickCapture={event => boxAway.onFootClick(event, !!next.send)} data-next-reply={nextChat.field ? '' : undefined} data-sending-reply={sending ? '' : undefined} ref={footRef} hidden={artifactsOn || gone} data-under={textUnder ? '' : undefined}>
        {footNote}
        {/* One status region, always mounted, so a screen reader announces the note when it appears. */}
        <div role="status" id={noteId} data-asker-note="">
          {/* With the pill there, the open box's pill says who gets the reply (and that it ended): no note above it. */}
          {showAskerNote && !(pillActive && box.open) && asking && <AskerEndedNote asking={asking} project={thread.project.name} anyLive={anotherTakes} />}
        </div>
        {cameBack && (
          <div className="ib-acts ib-archnote" data-came-back="">
            <span className="ib-st">
              Archived · {cameBackName} wrote after you archived it. Your reply goes to {replyTo === cameBackName ? 'it' : replyTo}; the thread stays
              archived.
            </span>
            <button type="button" className="ib-btn" onClick={() => void resolve(false)}>
              Unarchive
            </button>
          </div>
        )}
        {work.strip({ ...stepsProps, pending: chatSend, run: footWork ? shownRun : null,
          empty: coordinatorChat && !resolved ? <div className="ib-work-room" aria-hidden="true" /> : null })}
        {nextChat.choice}
        {listHome && box.open && (
          <ReplyBox
            {...replyComposer.box.props}
            away={boxAway.away}
            variant={coordinatorChat ? { kind: 'chat', action: chatAction, tools: footTools } : undefined}
            sendWord={planThread.sendWord}
          />
        )}
        {resolved ? (
          <ArchivedFoot movedTo={root.moved_to} shipIt={root.ship_it} asker={asker} onUnarchive={() => void resolve(false)} end={<ShipItFoot thread={thread} />} />
        ) : guard && staleQuestions.length > 0 ? (
          <StaleGuard
            ref={guardRef}
            questions={staleQuestions}
            thread={thread}
            words={boxWords()}
            otherPicks={picksCount}
            annotations={records.length}
            onAnswerNew={(target) => {
              acknowledgeStale();
              requestAnimationFrame(() => jumpTo(target));
            }}
            onSendAnyway={() => {
              acknowledgeStale();
              void pressSend({ despiteReplaced: true });
            }}
            onKeepEditing={() => {
              acknowledgeStale();
              requestAnimationFrame(() => (sendRef.current ?? textRef.current)?.focus());
            }}
          />
        ) : newMessage?.kind === 'compose' ? (
          <NewMessageComposer
            key={newMessage.target.session}
            thread={thread}
            target={newMessage.target}
            onCancel={() => setNewMessage(null)}
            onSending={toEnd}
            onSent={async () => {
              setNewMessage(null);
              await onChanged();
            }}
          />
        ) : boxAway.shown ? null : route.open && asking && !boxAway.away ? (
          routeChoice
        ) : (
          <>
          {lineError && errorLine}
          {/* Buttons on the left in today's order, the draft status at the right end (approval "thread-foot-status-right",
              option A). Too narrow for one line, the status takes its own line ABOVE the buttons (wrap-reverse; one item
              per line aligns to the start), so it never wraps between them. Approval "reply-bar-pairs": one count per
              thing. The open questions count the unanswered ones and hold the skip for this Send; on a phone Edit draft
              carries the draft's count ("Draft 2") and no status is drawn. */}
          <div className="ib-acts ib-footrow" data-foot-row="" data-fit={rowLevel ? footRowTokens(rowLevel) : phoneFit?.tokens || undefined} ref={footRowRef}>
            <div className="ib-footbtns" data-foot-buttons="">
              <ClosedReplyButtons phone={phone} draft={waiting || draftKept}
                draftCount={draftCount} draftWords={draftWords} footStatusIds={footStatusIds} openBox={openBox}
                busy={sending || voice.others.busy} onSend={() => void pressSend()} sendRef={sendRef} />
              {footTools}
              {/* The in-thread New message button is off (approval "inbox-acknowledge", 2026-10-15): Reply and compose cover it.
                  Its route, door row and code stay; turn SHOW_NEW_MESSAGE_BUTTON on to bring it back. */}
              {SHOW_NEW_MESSAGE_BUTTON && !archived && <NewMessageButton live={live} mode={newMessage} onClick={() => void pressNewMessage()} />}
            </div>
            {footStatusShown && (
              <div className="ib-footstatus" data-foot-status="">
                <DraftFootNote
                  id={draftNoteId}
                  unsent={{ reply: draftKept, picks: picksCount - skipsPicked, comments: records.length, done: draftActions.length - draftCant - draftSkipped, cant: draftCant, skipped: draftSkipped + skipsPicked }}
                  onComments={() => setCommentsList((open) => (open ? null : { at: null }))}
                  commentsOpen={commentsList !== null && !commentsList.card}
                />
              </div>
            )}
            {phone ? <ScheduledFoot messages={thread.messages} machine={machine} /> : <ShipItFoot thread={thread} />}
            <FootDescriptions draftId={draftNoteId} skipId={skipNoteId} draft={(waiting || draftKept) && phone ? draftWords : null} open={waiting ? unanswered.length : 0} skipped={skipIds.size} keepOpen={keepOpen} />
            {/* A phone has no room to float the pill over the messages (it sat on a sender's row): it sits in this
                row's empty middle, laid over it, so the foot and the thread's view keep their size and Reply stays put.
                When a button sits under that middle (Reply, Re-ask and the open questions), it floats just above the
                foot instead, never over a button. With Send waiting (picks or kept words), no pill. */}
            {pillOnRow && newPill}
          </div>
          {commentsList && !commentsList.card && (
            <div className="ib-annat ib-annfoot">
              <div className="ib-annat-in">
                <AnnotationsList {...commentsListProps} at={commentsList.at} press={commentsList.press} onClose={closeFootList} />
              </div>
            </div>
          )}
          </>
        )}
        {!archived && (
          <NewMessagePopover
            thread={thread}
            asker={asker}
            askerHost={root.author.kind === 'agent' ? root.author.host : null}
            replyTo={replyToNames}
            live={live}
            mode={newMessage}
            onPick={(target) => setNewMessage({ kind: 'compose', target })}
            onReplyInstead={() => openBox()}
            onClose={() => setNewMessage(null)}
          />
        )}
        {lineError && !errorAbove && errorLine}
      </div>
    </section>
    {protoWindow}{swarmUi.pane}{sidePane.pane}{browser.pane}{inFileHost(fileHost, openAttachment?.kind === 'html' && !shownFull, <>{filePending && <FilePanePending focus={file.focus} full={shownFull} phone={phone} locked={phone || fileStacked} exitCloses={fullScreenExit(fullFromSide, phone || fileStacked) === 'close'} messages={thread.messages} fileId={file.id} agent={asker} projectName={thread.project.name} pin={{ threadId: thread.thread_id, key: openArtifactKey(artifactList, file.id) }} openIn={openIn} composer={composer} readOnlyOf={fileReadOnly} set={file.set ?? null} onClose={() => onOpenFile(null, { closes: true })} onExitFull={() => setFull(false, 'exit')} onSide={() => pickView(full ? 'side' : currentView)} onFull={() => pickView('full')} />}
    {openAttachment && paneReady && (
      <ThreadSkillFilter.Provider value={skillFilter}>
      <PanePart onFailed={AttachmentPanePart.retry} load={AttachmentPanePart.preload}>
      <AttachmentPanePart.Part
        ref={paneRef}
        pageStart={pageStart}
        attachment={openAttachment}
        onOpenDiagramFile={onOpenNamedFile && fileRefsHere ? (ref) => openFileRef(openAttachment.message_id, { from: 'root', path: ref.path, line: ref.start, lineEnd: ref.end }) : undefined}
        pin={{ threadId: thread.thread_id, key: openArtifactKey(artifactList, openAttachment.id) }}
        latestDiagram={latestDiagram} onOpenLatestDiagram={latestDiagram ? () => openFromMessage(latestDiagram, currentView) : undefined}
        attachments={allFiles}
        // The files' annotations only: a guided-review comment is on the guide's diff, not on a file.
        records={fileRecords}
        earlierRecords={files?.earlier_annotations}
        mentionSource={commentMentions}
        agent={authors.sharedName(thread.messages.find((m) => m.id === openAttachment.message_id)) ?? asker}
        projectName={thread.project.name}
        projectRoot={thread.project.root}
        repo={thread.project.repo ?? null}
        version={file!.version}
        onVersion={(version) => onOpenFile({ id: openAttachment.id, version, focus: null, view: currentView, set: optionSet && option ? optionSetAddress(optionSet, option.choice.choice) : null })}
        full={shownFull}
        onSide={onSide}
        fullLocked={phone || fileStacked}
        // Full screen opened from the thread alone: × and Escape close the file, back to the thread as it was.
        exitCloses={fullScreenExit(fullFromSide, phone || fileStacked) === 'close'}
        // A full screen opened over another file beside the thread goes back to that file: a comment not saved yet waits as the full screen file's draft.
        exitLeavesFor={fullExitFile && fullExitFile !== openAttachment.id ? (allFiles.find((a) => a.id === fullExitFile)?.name ?? 'that file') : null}
        phone={phone}
        armedStart={htmlArmed.armedStart}
        onArmed={htmlArmed.onArmed}
        openIn={openIn}
        steps={optionSet ? optionSet.steps : steps}
        allSteps={steps}
        optionSet={optionSet} optionPick={optionPick(optionSet, thread.messages, (id) => (pending.has(id) ? pending.get(id)! : (questionById(id)?.answer ?? null)), pick)}
        // The choice on screen: a picture two choices share is one file, so the file alone cannot say which.
        stepAt={optionSet && option ? option.index : null}
        // A step keeps the frame the person is in, and the option set it is in (a step out of it, from the sheet, leaves the set), and replaces the route.
        onStep={(attachmentId, version, at) => onOpenFile({ id: attachmentId, version, focus: null, view: currentView, set: setFor(attachmentId, at ?? null) }, { replace: true })}
        // A link in an attached HTML page to another file of the thread: a new entry, so Back returns to the page; the frame stays.
        onOpenLinked={(attachmentId) => onOpenFile({ id: attachmentId, version: 'current', focus: null, view: currentView })}
        onInboxLink={onInboxLink}
        // A page the attached page links to: in the route (`linked=`), so each one is a history entry and Back steps back through them.
        linked={file!.linked ?? null}
        onLinked={(linked, options) => onOpenFile({ id: openAttachment.id, version: file!.version, focus: null, linked, view: currentView }, options)}
        onToggleFull={(pick) => {
          if (pick) pickView(full ? 'side' : 'full');
          // × and Escape's last rung, where they go back beside the thread: back to the view full screen was opened from.
          else setFull(!full, 'exit');
        }}
        // The switch's pressed half: the view on screen becomes the choice; the frame stays.
        onKeepView={() => pickView(currentView)}
        focusId={file!.focus}
        focusRequest={paneFocus}
        fromPerson={(thread.messages.find((m) => m.id === openAttachment.message_id)?.author.kind ?? (files?.ghost_files?.some((sent) => sent.id === openAttachment.id) ? 'person' : null)) === 'person'} noteName={inboxNoteAuthor(thread.messages.find((m) => m.id === openAttachment.message_id) ?? {})?.name}
        readOnly={!!files?.ghost_files?.some((sent) => sent.id === openAttachment.id) || fileReadOnly(thread.messages.find((m) => m.id === openAttachment.message_id) ?? root)}
        onSaved={saveRecord}
        onRemoved={dropRecord}
        onToast={onToast}
        questions={fileQuestions}
        onOpenAt={(attachmentId, version, focus) => onOpenFile({ id: attachmentId, version, focus, view: currentView, set: setFor(attachmentId) }, { replace: true })}
        onClose={() => onOpenFile(null, { closes: true })}
        strip={{
          picks: picksCount,
          annotations: records.length,
          onWriteReply: writeReplyFromFile,
        }}
        composer={composer}
      />
      </PanePart>
      </ThreadSkillFilter.Provider>
    )}
    {!openAttachment && file === null && namedFile && (
      <ReferencedFilePane threadId={thread.thread_id} fileRef={namedFile} skillMessage={namedFile.skill ? thread.messages.find((m) => m.id === namedFile.messageId) : undefined} agent={asker} phone={phone} full={phone || fileStacked || !!namedFile.full} onOpen={(ref) => onOpenNamedFile?.(ref)} onClose={() => onOpenNamedFile?.(null)} onAttached={openAttachedRef} />
    )}</>)}
    </OwnStartMark></AuthorNamesProvider></HeldScopeContext.Provider></ReuseContext.Provider>
    </OpenBesideContext.Provider>
    </CommentPictures>
  );
}
