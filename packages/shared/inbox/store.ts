/**
 * Plannotator Inbox store: the record log (`store-log/log.ts`; today per-project
 * append-only JSONL under `${dataDir}/inbox/`, `store-log/jsonl-log.ts`), replayed
 * line by line at start and kept in memory.
 *
 * One writer: the Inbox server process. Every change is ONE line, a full
 * snapshot of the record, persisted through the log; the in-memory view is
 * updated from that same line and every subscriber is told, in seq order.
 *
 * The rules (picks, Send, idempotency) live here so the window's API and the
 * MCP tools share them. See schema.ts for the layout.
 */

import { inboxLaunchedSession } from "@plannotator/core/inbox-run-line";
import { createHash, randomUUID } from "node:crypto";
import { parseImageRegion } from "@plannotator/core/image-region";
import type { InboxApprovalLinks } from "@plannotator/core/inbox-approvals";
import { INBOX_LOOK_SHIP_WORDS, type InboxLooked, type InboxLookMark } from "@plannotator/core/inbox-looks";
import { lookViews, lookShipFate, lookShipKey, lookShips, lookShipStanding, threadLooks } from "./looks";
import type { InboxAgentName } from "@plannotator/core/inbox-types";
import type { InboxAgentMove } from "@plannotator/core/inbox-cloud-accounts";
import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { inboxDecisionExcerpt, orderInboxDecisions, type InboxDecisionCandidate } from "./decisions";
import { shipItOn } from "@plannotator/core/inbox-ship-it";
import {
  checkInboxAnswer,
  composeInboxReaskBody,
  composeInboxReplyBody,
  composeInboxReopenedBody,
  composeInboxSetAsideBody,
  composeInboxMovedNoteBody,
  inboxSkipAnswer,
  deriveInboxSubject,
  derivePersonThreadSubject,
  inboxQuestionLabel,
  inboxQuestionState,
  inboxReplyStillOpenOf,
  inboxFileQuestionKey,
  inboxQuestionsInPlaceOrder,
  inboxQuestionWaitsForList,
  inboxQuestionWaitsOnPerson,
  inboxRowWaits,
  isInboxQuestionSupersedable,
  parseInboxQuestionBlocks,
  parseInboxBareKey,
  parseInboxSupersedeRef,
  summarizeInboxQuestions,
  toInboxQuestion,
  type InboxAnswerRefusal,
  type ParsedInboxQuestion,
} from "@plannotator/core/inbox-questions";
import type { InboxPictureItPage } from "@plannotator/core/picture-it-page";
import { artifactActionsAgentText, sameArtifactAction, type ArtifactAction } from "@plannotator/core/artifact-action";
import { withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { inboxAlertWaits } from "./do-it";
import { hasInboxStoreOnlyFields, inboxStoredSkips, inboxSupersedeSkipState, type InboxStoredMessage, type InboxSupersedeSkip, withoutInboxStoreOnlyFields } from "./supersede-skips";
import { planInboxAnsweredInReply, type InboxAnsweredView } from "./answered-in-reply";
import { composeInboxAnsweredReopenedBody, composeInboxNotMarkedBody, normalizeInboxAnsweredRequests } from "./answered-words";
import { inboxFileQuestionTwin } from "@plannotator/core/inbox-file-question-twin";
import { inboxTwinChoicesRefusal } from "@plannotator/core/inbox-choice-twins";
import type { InboxReviewAnchor, InboxReviewBatch, InboxReviewLive } from "@plannotator/core/review-threads";
import { inboxRowPreviewParts, inboxRowPreviewWords, inboxRowSubjectLine } from "@plannotator/core/inbox-folding";
import { inboxLastSent, isInboxPersonSend, type InboxRowLastSent } from "@plannotator/core/inbox-last-sent";
import { isCoordinatorPersonWords, type CoordinatorAnsweredBy } from "./coordinator-asks";
import {
  checkInboxActionResult,
  composeInboxActionsReply,
  composeInboxActionsSection,
  withInboxActionsSection,
  parseInboxActionBlocks,
  parseInboxDoneRef,
  inboxPlanWaiting,
} from "@plannotator/core/inbox-actions";
import { planPlanReply } from "./plan-reply";
import {
  inboxId,
  INBOX_ACK_LABEL,
  INBOX_AUTO_SEND_ACK_NOTES,
  INBOX_RECORD_VERSION,
  type InboxAck,
  type InboxReaction,
  type InboxAddressee,
  type InboxLaunchClone,
  type InboxLaunchInner,
  type InboxLaunchError,
  type InboxLaunchRecord,
  type InboxReplySketch,
  type InboxReplyViewing,
  type InboxSentFrom,
  type InboxAuthor,
  type InboxDecision,
  type InboxGuideRef,
  type InboxLine,
  type InboxMessage,
  type InboxCombineLeft,
  type InboxMessageWire,
  type InboxPicker,
  type InboxStandIn,
  type InboxProject,
  type InboxProjectRepo,
  type InboxQuestion,
  type InboxQuestionRecord,
  type InboxDontAsk,
  type InboxReplyDraft,
  type InboxPin,
  type InboxPriorityBefore,
  type InboxPriorityEntry,
  type InboxPriorityItem,
  type InboxPriorityItemInput,
  type InboxRankedThread,
  type InboxSupersededBy,
  type InboxListRow,
  type InboxListRowSuper,
  type InboxListSection,
  type InboxSuperEventMeta,
  type InboxMovedTo,
  type InboxThread,
  type InboxThreadSummary,
  checkInboxProjectName,
  checkInboxSubject,
  checkInboxThreadName,
  displayInboxSubject,
  type InboxThreadNaming,
  inboxThreadNameKey,
  isInboxAssistantRelay,
  isInboxCoordinatorPick,
  isInboxCoordinatorReply,
  isInboxNote,
  isInboxUndrawnNote,
  inboxSavedResume,
  inboxLaunchInOrca,
  inboxLaunchInT3,
  inboxPersonAnsweredSince,
  inboxPersonAnsweredAt,
  inboxDoneLogOf,
  inboxAgentDoneStands,
  type InboxAgentDone,
  type InboxAgentDoneEntry,
  type InboxDoneLogEntry,
  isInboxActionReport,
  isInboxRunDivider,
  inboxActionInDraft,
  inboxAgentName,
  INBOX_HOST_NAMES,
  INBOX_MCP_WAKING_HOSTS,
  INBOX_THREAD_NAME_MAX,
  isInboxTagSessionId,
  type InboxParticipant,
  type InboxSentRecipient,
  type InboxRecipientTag,
  type InboxTag,
  inboxAskingMessage,
  inboxDefaultSkip,
  inboxScriptAuthor,
  inboxSessionlessSend,
  inboxTagsOnly,
  inboxWordsDefault,
  inboxRemovedNow,
  inboxActiveHandoff,
  inboxHandoffOwner,
  inboxCanRemove,
  inboxFirstPostSinceRemoval,
  inboxHolderOf,
  type InboxRemoval,
  inboxDeliveryState,
  INBOX_SENDING_FOR_MS,
  type InboxDeliveryConnection,
  type InboxDeliveryDecision,
  type InboxDeliverNowBy,
  type InboxQuestionState,
  type InboxRowDelivery,
} from "@plannotator/core/inbox-types";
import { INBOX_COMMENT_PICTURES_MAX, inboxCommentPicture, inboxCommentPictureUploads, inboxRuntimeNamed, inboxTakeBackReason, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { isInboxRunNote } from "@plannotator/core/inbox-run-note";
import { inboxListSections, inboxRowArchived, inboxRowShownOnly, inboxRowUnread, inboxSectionOf } from "./list";
import { inboxProjectLabels } from "./project-name";
import { sameInboxSend } from "./send-same";
import { inboxActivity, type InboxActivitySource } from "./activity";
import { inboxAckLine, inboxStopNoticeId, inboxStopNoticeReply, type InboxWakeContext } from "./connection";
import { inboxClaimDirs, inboxWakeClaimed } from "./claims";
import { InboxDeliveryWaits } from "./delivery-waits";
import { createInboxHandover, type InboxHandover } from "./handover";
import { inboxAnswerStillHeld, inboxHeldReplyBody, inboxNoteSentBefore, inboxSentLinkBefore, inboxTakeBackRefusal, inboxUnsentRecord, type InboxHolder, type InboxSentBefore } from "./take-back";
import { inboxWakeQuote } from "./wake-quote";
import { planSkillReaction } from "./skill-reaction";
import { planGridNudge } from "./grid-nudge-mark";
import { laterActed, personActOfAnnotation, personActOfMessage, personActOfMessageLine, personActOfQuestion } from "./acted";
import { isNewThreadFromMessageAsk } from "@plannotator/core/inbox-reply-quote";
import { inboxReplyQuoteExcerpt, inboxReplyQuoteLead, inboxReplyQuoteTime, type InboxReplyQuote, type InboxReplyQuoteWhose } from "@plannotator/core/inbox-reply-quote";
import { agentWhenTime } from "@plannotator/core/inbox-format";
import { parseQuestionAnswer, QUESTION_ANSWER_FIELDS, type QuestionAnswer, type QuestionAnswerField } from "@plannotator/core/question-block";
import { answerFilesForAgent, answerFilesPending, answerFileUploads, sentAnswerFiles, withAnswerFiles } from "./answer-files";
import { isInboxCloudAuthor, isInboxCloudHost, isInboxCloudSession, type InboxCloudWake } from "@plannotator/core/inbox-cloud";
import type { InboxLineBy, InboxQuestionSummary, InboxT3Held, InboxT3Wait } from "@plannotator/core/inbox-types";
import { grillMeTipAnswered } from "./grill-me-tip";
import { INBOX_HABIT_DAYS, inboxHabitAnswered } from "./habit";
import { INBOX_ASSISTANT_WAITING_HOST, INBOX_CODEX_HOST, INBOX_T3_HOST, inboxT3HeldFields, inboxT3HeldOf, inboxT3WaitOf, isT3ThreadId, withoutT3Held } from "@plannotator/core/inbox-types";
import { permissionThreadForReader } from "./permission-reader";
import { INBOX_PERMISSION_FULL, INBOX_PERMISSION_SESSION_PREFIX, inboxPermissionCommandLine, isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxProjectKey } from "./project-key";
import { DIAGRAM_ANCHOR_EXPECTATION, parseDiagramAnchor } from "@plannotator/core/diagram-anchor";
import { parseSheetAnchor, SHEET_ANCHOR_EXPECTATION, SHEET_BLOCK_ID } from "@plannotator/core/sheet-anchor";
import { parseHtmlBlockAnchor } from "@plannotator/core/html-block-anchor";
import {
  INBOX_ANNOTATION_CURRENT,
  INBOX_LIVE_ANNOTATION_MAX,
  INBOX_LIVE_ELEMENT_MAX,
  INBOX_LIVE_QUOTE_MAX,
  INBOX_LIVE_URL_MAX,
  INBOX_MESSAGE_COMMENT_QUOTE_MAX,
  isInboxId,
  isInboxAnnotationId,
  isInboxAnnotationVersion,
  isInboxAnnotatableAttachment,
  isInboxSpreadsheetAttachment,
  isInboxTimedKind,
  INBOX_VIDEO_BLOCK_ID,
  readInboxAttachmentKind,
  readInboxDiagramId,
  readInboxVideoEnd,
  readInboxVideoTime,
  readInboxVideoMark,
  type InboxAnnotationRecord,
  type InboxAttachment,
  type InboxDraftFile,
  type InboxInlineImage,
  type InboxLiveSiteRef,
} from "@plannotator/core/inbox-types";
import { checkReplyDraftConflict, projectReplyDraft, replyDraftFilesAfter, settleReplyDraftAfterSend } from "@plannotator/core/inbox-reply-draft";
import type { InboxReplyDraftTag, InboxReplyMention } from "@plannotator/core/inbox-types";
import { isInboxGhostRoot, type InboxSwarmRecord } from "@plannotator/core/inbox-swarm-types";
import { isLineRangeInPatch, parseDiffToFiles, type DiffFile } from "@plannotator/core/diff-files";
import { inboxBlobPath, readInboxBlobSizes, releaseInboxSentBlobs, removeInboxBlobs, removeUnusedInboxBlobs } from "./attachments";
import { withInboxBlobCopySizes } from "./blob-copies";
import { inboxMarkupNamesOf, removeInboxMarkups } from "./markups";
import { inboxFileTrashState } from "./artifact-marks";
import { INBOX_VIEWING_TIME, inboxViewingText, pendingInboxUploadBlobs, readInboxUpload, removeInboxAttachmentFiles, removeUnusedInboxUploadFiles } from "./uploads";
import { DECISION_LINES_FILE, decisionLinesOf, type DecisionDataInput } from "./decision-data";
import type { DecisionExportInput } from "./decision-export";
import { inboxDraftsBytes } from "./drafts";
import { pruneInboxAsks } from "./ask";
import { checkInboxReplyDraftInput, type InboxReplyDraftInput, inboxReplyDraftFileIds, inboxReplyDraftKey, readInboxReplyDrafts, removeInboxReplyDraft, writeInboxReplyDraft } from "./reply-drafts";
import { checkInboxPinOrder, checkInboxPinRestore, readInboxPins, writeInboxPins } from "./pins";
import { isInboxArtifactKey, readInboxArtifactPins, writeInboxArtifactPins } from "./artifact-pins";
import { inboxThreadArtifactRefs, type InboxArtifactPin, type InboxArtifactRef } from "@plannotator/core/inbox-artifact-pins";
import type { InboxArtifactMarkRecord } from "@plannotator/core/inbox-artifact-marks";
import { readInboxSnoozes, refuseInboxSnoozeUntil, writeInboxSnoozes, type InboxSnoozeBacks } from "./snoozes";
import { compareRanked } from "@plannotator/core/inbox-priority";
import { readInboxAgentDone, writeInboxAgentDone } from "./agent-done";
import { readInboxDoneMarks, writeInboxDoneMarks, type InboxDoneRecord } from "./done-marks";
import { checkInboxPriorityRestore, INBOX_PRIORITY_NOT_YOURS, priorityNames, readInboxPriority, writeInboxPriority, type InboxPriorityState } from "./priority";
import { readInboxTagColours, readInboxThreadTags, writeInboxTagColours, writeInboxThreadTags, type InboxTagColoursFile, type InboxThreadTagMark } from "./thread-tags";
import { inboxSnoozeRefusal, inboxSnoozeRunning, type InboxSnooze } from "@plannotator/core/inbox-snooze";
import { INBOX_CARD_PR_HINT } from "./cards";
import { INBOX_CARD_REF_HINT, parseInboxCardRef } from "./card-refs";
import {
  INBOX_CARD_COLUMN_LABELS,
  INBOX_CARD_COLS_VERSION,
  inboxCardAutoShip,
  INBOX_CARD_KEY_MAX,
  INBOX_CARD_LINE_MAX,
  INBOX_CARD_LINKS_MAX,
  INBOX_CARD_REASON_MAX,
  INBOX_CARD_TITLE_MAX,
  inboxCardColumnIndex,
  inboxCardColumnOf,
  readInboxCard,
  isInboxCardPriority,
  isInboxCardSentWaiting,
  isInboxCardGivable,
  inboxCardHolder,
  type InboxCardEarlier,
  inboxCardCarried,
  readInboxCardAuthor,
  readInboxCardMovedFrom,
  readInboxCardRouteTo,
  sameInboxCardRoute,
  type InboxCardGive,
  type InboxCardRoute,
  type InboxCardSent,
  type InboxCardUnsent,
  normalizeInboxCardNotes,
  inboxCardHistory,
  inboxCardRefIsLinkOnly,
  inboxCardRefsOf,
  inboxCardDonePrs,
  type InboxCardRef,
  type InboxCardHistoryEntry,
  isInboxCardDropUnseen,
  isInboxCardLiveColumn,
  isInboxCardPersonColumn,
  normalizeInboxCardText,
  stripInboxCardRefusedChars,
  type InboxCard,
  type InboxCardColumn,
  type InboxCardPr,
  type InboxCardWire,
} from "@plannotator/core/inbox-types";
import { correctedSteps, correctionWords, keepCorrections, type StepCorrection } from "./step-corrections";
import { inboxStepsAddress, inboxStepsCheckedAgain, isInboxStepsRecord, normalizeInboxSteps, sameInboxSteps, type InboxSteps } from "@plannotator/core/inbox-types";
import {
  INBOX_THREAD_PULLS_MAX,
  isInboxThreadPullRecord,
  type InboxThreadPull,
  type InboxThreadPullActor,
  type InboxThreadPullRef,
  type InboxThreadPullState,
} from "@plannotator/core/inbox-types";
import type { InboxActivityModel } from "@plannotator/core/inbox-types";
import type { InboxGridNudgeRow } from "@plannotator/core/inbox-types";
import { gridNudgeNeverStale, gridNudgeOfThread } from "./grid-nudge-row";
import {
  inboxHashtags,
  inboxInitiativeBareName,
  inboxInitiativeJoinKey,
  inboxInitiativeNameKey,
  inboxInitiativeTagKey,
  inboxTaggedInitiative,
  INBOX_INITIATIVE_NAME_MAX,
  isInboxInitiativeId,
  isInboxInitiativeRecord,
  type InboxInitiative,
  inboxNextTagColour,
  isInboxTagColour,
  inboxTagOwnColour,
  inboxTagLook,
  inboxTagLookColour,
  INBOX_TAG_RECENT_MAX,
  type InboxTagColours,
  type InboxTagLook,
} from "@plannotator/core/inbox-types";
import type { InboxReviewVerdictRecord } from "@plannotator/core/inbox-review";
import { INBOX_APPROVAL_CHANGED_TEXT, inboxApprovalFacts, inboxApprovalWaits, type InboxApprovalFact, type InboxAttachmentVerdictRecord } from "@plannotator/core/inbox-review";
import type { InboxScheduledChange, InboxScheduledRun, InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import { personWords } from "./person-words";
import { agentNameMoved, enteringSessions, namesOfOlder, namesWithMissed, withEntering, type NameContext } from "./agent-names";
import { checkAgentRenameName, checkAgentRenameSubject } from "./agent-rename-check";
import { InboxError, inboxDir, parseInboxLine } from "./schema";
import type { InboxLinePlace, InboxLog, InboxLogCompaction, InboxLogFactory } from "./store-log/log";
import { InboxRecordDirectory } from "./store-log/directory";
import { INBOX_THREAD_CACHE_LIMITS, InboxThreadCache, type InboxCachedPut, type InboxRecordView, type InboxThreadCacheLimits } from "./store-log/thread-cache";
import { blobsOf, Counted, InboxKeyIndex, InboxMessageIndexes, InboxThreadMarks } from "./store-indexes";
import { usageCountsFrom, usageFirstAgentOf, usageMessageOf, usageQuestionOf, type UsageDayInput, type UsageMessage, type UsageQuestion } from "./usage-days";
import { agentNamesHere, agentRenamesHere, agentToolNamed, archiveSeqAfter, cardAfter, firstLineName, firstLineTagKeys, movesAddress, personRenamesHere, pullEventOf, threadNameIndexKey } from "./store-log/history";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import { deserializeInboxIndex, type InboxIndexFile, type InboxSavedIndex, INBOX_INDEX_VERSION, inboxIndexBytes, removeInboxIndex, inboxIndexClasses, inboxIndexCoverage, inboxIndexFiles, readInboxIndex, serializeInboxIndex, writeInboxIndex } from "./store-log/saved-index";
import { INBOX_FIRST_ID, isInboxBoxId, type InboxBoxId, type InboxScope } from "./inbox-set";
import { InboxPlacement } from "./placement";
import { readInboxProjectTags } from "./project-tags";
import { SWARM_GHOST_SEND_REFUSED } from "./swarm-start";
import { inboxDontAskParagraph, withDontAskAnswer, withDontAskSent } from "./dont-ask";

/** The local person, the only picker on a local Inbox. */
export const INBOX_PERSON: InboxPicker = { id: "person", name: null };

export type InboxListener = (line: InboxLine) => void;

export interface InboxSendInput {
  project_id: string;
  author: Extract<InboxAuthor, { kind: "agent" }>;
  /** Where a new thread starts, when the agent named an Inbox. */
  inbox?: InboxBoxId;
  /**
   * Server only (launch's permission route): the author is a permission
   * question's `perm:<session>` identity. Every other writer is refused that
   * prefix, so a `perm:` author is always the Inbox's own permission card.
   */
  permission?: boolean;
  /**
   * Server only (launch's notes): the note a launched session's failed turn leaves (`InboxMessage.turn_error`).
   * No agent's own call sets it.
   */
  turn_error?: boolean;
  /** Its questions may be ones its agent can settle: hold its alert this long when they all are (do-it.ts). */
  alert_hold_ms?: number;
  /** Server only (launch's notes): `InboxMessage.machine_note`. */
  machine_note?: boolean;
  /** Server only (launch's notes, `writeLaunchNote`): one of the Inbox's own launch notes (`InboxMessage.launch_note`). */
  launch_note?: boolean;
  /** Server only (`swarm propose`, packages/shared/inbox/swarm.ts): a swarm's plan card (`InboxMessage.swarm_plan`). */
  swarm_plan?: boolean;
  /** Server only (packages/server/inbox-scheduled.ts): an agent's routine change (`InboxMessage.scheduled_change`). */
  scheduled_change?: InboxScheduledChange;
  body: string;
  subject?: string | null;
  reply_to?: string | null;
  idempotency_key?: string | null;
  /**
   * A thread name in this project: the open thread of that name, across
   * sessions, or a new one under it. Without it (and without reply_to) the
   * message starts a new thread. Ignored with reply_to.
   */
  thread?: string | null;
  /** The files attached, already recorded (blobs written) by recordInboxAttachments. */
  attachments?: InboxAttachment[];
  /**
   * The question blocks inside attached Markdown files (issue #2828), read by
   * the server from each sent version (`parseInboxQuestionBlocks` as the
   * file's viewer reads it), by the attachment's id. Each becomes a question
   * of this message (`InboxQuestionRecord.attachment`), after the body's, in
   * attachment order. An id that names none of `attachments` is ignored.
   */
  attachment_questions?: readonly { attachment_id: string; questions: readonly ParsedInboxQuestion[] }[];
  /**
   * The images the body shows, already captured (blobs written) by
   * captureInboxInlineImages. Absent: the body shows none (nothing is
   * written); an empty list: it shows some but none could be read.
   */
  inline_images?: InboxInlineImage[];
  film_sizes?: InboxMessage["film_sizes"];
  /** Running apps the body's question choices name as prototypes, already checked and probed by the server (`packages/server/inbox-live.ts`). */
  live_sites?: Omit<InboxLiveSiteRef, "opened_at">[];
  picture_it?: InboxPictureItPage | null;
  /** A guided review the message carries (submit_guide); its blob is written once the message lands. */
  guide?: InboxGuideRef | null;
  /** The folder inside the project the agent sent from, when not its root (`InboxMessage.base_path`). */
  base_path?: string | null;
  /** The sender's own project, when it sent into another project's thread (`InboxMessage.from_project`). */
  from_project?: { name: string; root: string } | null;
  /**
   * Earlier questions of the same thread this message supersedes:
   * `<message id>` (each open question of it) or `<message id>/<key>`. A
   * `Replaces:` line in the body's blocks does the same per block. One id
   * that names no question of the thread refuses the whole send
   * (`invalid_supersedes`); one that names a question no longer open is
   * left as it is (`InboxSendResult.skipped`).
   */
  supersedes?: readonly string[] | null;
  /** Why, in a few words: kept on each question this message supersedes (`InboxSupersededBy.reason`). */
  reason?: string | null;
  /** The agent's word on the pictures it shows (send_message's `look`, read by `readInboxLook`). */
  look?: InboxLookMark | null;
  /**
   * Action items (`:::action` blocks) of the same thread the agent saw done by
   * itself: `<message id>` (each open action item of it) or `<message id>/<key>`.
   * Recorded on the action item (`action_result` by the agent); nothing is sent to
   * the person or back. One id that names no open action item of the thread refuses
   * the whole send (`invalid_done`).
   */
  done?: readonly string[] | null;
  answered_in_reply?: unknown;
  /**
   * The send came through a connection that wakes its session with the
   * person's reply (the Claude Code mod, Pi, OpenCode 2): kept on the message
   * (`InboxMessage.wakes`), the only evidence that the asking session can be
   * told to have ended when it stops polling.
   */
  wakes?: boolean;
}

export interface InboxSendResult {
  message: InboxMessageWire;
  replayed: boolean;
  /**
   * A reply into a thread the person started that this agent may still name
   * (`canNameThread`): `named` when its `thread` named the thread, `refused`
   * (with a code and why) when that name was not valid or another open thread
   * of the project has it, `unnamed` when it gave none. A replay answers what
   * the first call answered (kept on the reply as `thread_naming`). Absent
   * everywhere else.
   */
  naming?: InboxThreadNaming;
  /** The action items this send marked done (`done`), `<message id>/<key>`. Absent when none. */
  done?: string[];
  answered_in_reply?: string[];
  /** Each question marked answered, with the reply and the words it used. */
  answered_in_reply_marks?: { question: string; reply: string; quote: string }[];
  answered_in_reply_skipped?: { question: string; reason: string }[];
  skipped?: InboxSupersedeSkip[];
}

export interface InboxAnswerEntry {
  /**
   * A Send only: the message the question is on, when it is not the message
   * the reply answers. It must be another message of the same thread from
   * the same agent session (one Send to one session is one reply, approval
   * "inbox-explicit-skip"). Absent: the reply's own message.
   */
  message_id?: string;
  key: string;
  /** Null, a Send only: the window could not read it, and sends the pick as it is stored. */
  revision: number | null;
  /** Absent: keep the current pick (Send only). Null: clear the pick. */
  answer?: unknown;
  /** Fields `answer` leaves as they are stored: its window could not read them. */
  keep?: readonly QuestionAnswerField[];
}

export interface InboxReplyInput {
  /** Set only by the owning coordinator's reply route. */
  goal_key?: string;
  words?: string;
  review_anchor?: InboxReviewAnchor;
  review_batch?: InboxReviewBatch;
  questions?: InboxAnswerEntry[];
  idempotency_key: string;
  /** Sent from a card outside the thread: a look only as far as the message it answers (`InboxMessage.read_to`). */
  from_card?: boolean;
  /** `to` takes the place of a session the server read as ended (`InboxMessage.took_over`). */
  took_over?: boolean;
  /** The new session this reply starts (`to` is its placeholder, `{ agent, launch:<id> }`); the server's `prepare` made it. */
  launch?: InboxLaunchRecord;
  /** It carries another reply's words to a new agent (`InboxMessage.started_with`): never from a request's body. */
  started_with?: InboxMessage["started_with"];
  /**
   * The person's annotations on the thread's attachments, as Plannotator's
   * feedback text (the window exports them), appended after the answers.
   */
  feedback?: string;
  /** The annotations that text carries: marked sent with the reply. */
  annotation_ids?: string[];
  /** The files those comments are on as they are now: sha256 by annotation id (`current_sha256`). */
  annotation_files?: ReadonlyMap<string, string>;
  /**
   * The file on screen when the person sent this from full screen's floating box (`planViewing`): the window's
   * `{ attachment_id, time?, page?, as_sent? }`. Context only, so anything off about it drops it and never refuses the Send.
   */
  viewing?: unknown;
  /** Where the person wrote it, as the server told it from the request (`InboxMessage.sent_from`); absent from this computer. */
  sent_from?: InboxSentFrom | null;
  /** Typed in a window, by the server's own check of the request (`InboxStoredMessage.typed`): never from a request's body. */
  typed?: true;
  /** From the thread's canvas (the server checks and words it: inbox-canvas.ts `replySketch`). */
  sketch?: InboxReplySketch;
  /** The Inbox assistant put it here (server inbox-assistant-router.ts): never from a request's body. */
  routed_by?: InboxMessage["routed_by"];
  /**
   * The coordinator's `answer` or `plan`, so the wake and the window say whose answer it is. Never from a request's body.
   */
  coordinator_note?: InboxMessage["coordinator_note"];
  /** Never from a request's body. Absent: the person. */
  picked_by?: InboxPicker;
  /**
   * The person chose another live session to take this reply, because the
   * session that asked has ended (the window's choice at Send). Absent: the
   * reply goes to the asking session, as always. Null: a session was asked
   * for but the server found it not live; nothing is written
   * (`session_not_live`), except that a replay answers what it wrote.
   */
  to?: InboxAddressee | null;
  /**
   * The open questions the person chose to skip with this Send ("Skip them"
   * on the chip; approval "inbox-explicit-skip", 2026-10-21): each is sent as
   * a skip marked `by_reply`, in the same reply. A key alone is a question of
   * the reply's own message; `{ message_id, key }` names one on another
   * message of the same thread and session. A listed question that is no
   * longer open (answered, picked, closed, replaced) is left alone, so a race
   * never refuses the Send; one that is not a question of that message is
   * refused. Absent or empty: nothing is skipped. A Send never skips on its
   * own (the old `skip_unanswered` flag is gone).
   */
  skip?: unknown;
  /**
   * The action items whose Done or Can't do it waits in the person's draft
   * (approval "inbox-action-items-in-reply"): `{ key }` on the reply's own
   * message, `{ message_id, key }` on another message of the same thread and
   * session. Each is marked sent with the reply, under "Action items you asked
   * for". One no longer in the draft (taken back, sent, closed) is left out,
   * so a race never refuses the Send. Absent or empty: none.
   */
  actions?: unknown;
  /**
   * Files the person pasted into the reply box, already copied out of their
   * uploads (`inboxUploadAttachments`): the reply carries them as compose's
   * thread carries its files, and a reply of files alone is a reply.
   */
  attachments?: InboxAttachment[];
  /**
   * The agent sessions the person tagged with `@` (approval "inbox-tag-agents"),
   * as the server resolved them (live, or an MCP agent it knows): each one is
   * handed this reply too and records its own delivery. The owner is dropped
   * (it gets the reply anyway). Absent or empty: nobody is tagged.
   */
  tags?: unknown;
  /** The reply's own agent, picked with `@` too (`InboxMessage.recipient_tag`). A malformed one is left out, never refused. */
  recipient_tag?: unknown;
  /**
   * "Hand off instead" (approval "inbox-tag-handoff", A2): this reply hands
   * the thread to `to` (a live session the server checked), which then owns
   * it: the reply is addressed to it, and so is every later reply in the
   * thread. `from` is the thread's owner until now, as the server read it,
   * with whether its connection wakes it (only then is it sent a notice).
   * Held for the Undo window (`settleHandoffs`, `undoHandoff`).
   */
  handoff?: { to: InboxAddressee; label?: string | null; from: { host: string | null; session: string; wakes: boolean; label?: string | null } | null };
  /**
   * The message this reply quotes (approval "inbox-reply-quote"): `{ of, words?, time? }`, `of` a message of the
   * same thread, `words` the words the person selected in it (absent: the whole message), `time` the quoted
   * message's time as the person's window shows it ("10:04 AM"; absent or not a time: this Inbox's own). The lead
   * the agent reads goes in front of the person's words. Only with words: a reply without any carries no quote.
   * Absent (an older window, or no quote): nothing changes.
   */
  quote?: unknown;
  /**
   * New thread from this message: the words file no `#tag` (they quote the agent's message, not the person), and no
   * "still open" line goes under them (the ask carries those questions on to a new thread).
   */
  author_only?: boolean;
  /**
   * A skill emoji pressed in the reaction tray (approval "inbox-reactions-every-message"): `{ emoji, skill }`, kept on
   * the reply (`InboxMessage.skill_reaction`) so the window reads its words as "🦃 /bro". The words are the window's, exactly
   * a typed `/<skill>` reply's; nothing here changes them. Anything but one emoji and a skill name is a `422`.
   */
  skill_reaction?: unknown;
  /** The subagent of the recipient session this reply is for, as the server resolved it: never from a request's body. */
  for_subagent?: { id: string; name: string };
  /**
   * Nudge pressed on a stale line of Grid (approval "inbox-agent-grid", round 4): `{ quiet_from }`, kept on the reply
   * (`InboxMessage.nudge`). The words are the window's; nothing here changes them. Anything else is a `422`.
   */
  nudge?: unknown;
  /**
   * The person's verdict on the review this reply answers (code review in the
   * Inbox: Approve or Send feedback in the review's header). Only on a reply
   * to a message whose guide is a review; the server passes it only while the
   * person has Code review on. Stored on the reply as `review_verdict`, with
   * how many of the review's comments the reply carries.
   */
  review_verdict?: unknown;
  /**
   * The person's verdict on a file the agent asked to approve (`needs_approval`), from the file's header:
   * `{ attachment_id, sha256, verdict }`. Only on a reply to that file's message, while it waits; the server takes it
   * only from the person's window, phone or linked computer, after checking the bytes (inbox-attachment-approval.ts).
   */
  attachment_verdict?: unknown;
  /**
   * The person's answer to an agent's `:::plan` (shared/inbox/plan-reply.ts): `{ outcome: "start" | "send_back" |
   * "start_anyway", message_id? }`, `message_id` the plan's message (this reply's target, or an earlier message of its
   * session; the target when absent). Kept on the reply as `plan_result`, with a lead line first.
   */
  plan?: unknown;
}

/** The person's Re-ask (approval "inbox-reask"): ask the agent for its open questions again, in one message. */
export interface InboxReaskInput {
  idempotency_key: string;
  /**
   * Another live session takes the note, because the one that asked has
   * ended (the window's choice, as for a reply). Null: a session was asked
   * for but the server found it not live; nothing is written.
   */
  to?: InboxAddressee | null;
  /** Where the person pressed it, as the server told it from the request (`InboxMessage.sent_from`); absent from this computer. */
  sent_from?: InboxSentFrom | null;
  /**
   * Re-ask all (reask-all.ts): the person's picks not sent stay as they are
   * (still picked, still unsent, nothing marked sent) and are not in the note:
   * from the list the person cannot see them, and a Send is the person's.
   * Absent: the thread's own Re-ask, whose picks go with its note.
   */
  leave_picks?: boolean;
}

export interface InboxReplyResult {
  reply: InboxMessage;
  questions: InboxQuestion[];
  replayed: boolean;
  /** Answers a Send left out, the rest sent: their question is not on the message (a stale card's key) or a newer one replaced it. */
  dropped?: InboxDroppedAnswer[];
}

export interface InboxDroppedAnswer {
  message_id: string;
  key: string;
  reason: "not_found" | "superseded";
}

export interface InboxProjectUsage {
  id: string;
  name: string;
  root: string;
  bytes: number;
  threads: { thread_id: string; subject: string | null; bytes: number }[];
  /** The project this folder was combined into, by name. */
  combined_into?: string;
  /** The projects combined into this one, by name: deleting it leaves them, as their own projects again. */
  combined?: string[];
}

/** An attachment found by its id: the record and the message that carries it. */
export interface InboxAttachmentHit {
  attachment: InboxAttachment;
  message: InboxMessage;
}

export interface InboxDiskUsage {
  /** The store's folder (`${dataDir}/inbox`). */
  dir: string;
  bytes: number;
  projects: InboxProjectUsage[];
}

/**
 * Whether a file's last line was torn by a crash, so the next append starts on a fresh line and can't be glued to it.
 * For a file the store never reads into memory, so it has no `tornFiles` entry; the last byte says, without reading the rest.
 */
function endsMidLine(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return false;
  }
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

/**
 * A comment's save or removal sent again by itself names the save it was made over (`was`: its `updated_at`, null for
 * none). Refused when the comment changed since; true when what is kept is what it brings already.
 */
function landedBefore(existing: InboxAnnotationRecord | undefined, was: string | null | undefined, annotation: unknown): existing is InboxAnnotationRecord {
  if (was === undefined || (existing?.updated_at ?? null) === was) return false;
  const kept = (value: unknown) => JSON.parse(JSON.stringify(value ?? null)) as unknown;
  if (existing && isDeepStrictEqual(kept(existing.annotation), kept(annotation))) return true;
  throw new InboxError("annotation_changed", "This comment was changed since.");
}

/** An annotation as stored: without the exporter's `exportLocation`, which only the window sets, on its export copies. */
function withoutExportLocation(annotation: Record<string, unknown>): Record<string, unknown> {
  if (!("exportLocation" in annotation)) return annotation;
  const { exportLocation: _dropped, ...rest } = annotation;
  return rest;
}

/**
 * A live comment's page as the bridge reports it: a path with its query
 * (`/settings?tab=billing`), never a scheme-relative `//host` address, no
 * control characters, at most INBOX_LIVE_URL_MAX characters.
 */
function isLivePagePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= INBOX_LIVE_URL_MAX &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.startsWith("/\\") &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

/** An action item named where a question's answer or skip goes: it is marked on its card (Done, Can't do it). */
/** Why an action item the person marked through the timed path (decision mode, the phone door) is refused: it goes in seconds. */
const PERSON_MARKED_WORDS = "the person already marked it; their answer reaches you in a few seconds";

/** How far ahead of this machine's clock a tag colour or switch time may be: ordinary skew between NTP-synced devices. */
const COLOUR_AT_SLACK_MS = 5 * 60_000;
const DISK_USAGE_TURN_MS = 8;

/** A card skip closed at once (savePicks' `skipNow`) that no reply has carried to its agent yet. */
function untoldSkip(record: InboxQuestionRecord): boolean {
  return !!record.answer?.skipped && record.revision > 0 && record.sent_revision === record.revision && record.sent_reply_id === null && !record.superseded_by && !record.set_aside && !record.answered_in_reply;
}

function actionNotQuestion(field: string, key: string): InboxError {
  return new InboxError("validation_error", `${field}: ${key} is an action item, not a question; mark it Done or Can't do it on its card.`, { field, key });
}

function refusalError(refusal: InboxAnswerRefusal): InboxError {
  switch (refusal.code) {
    case "validation_error":
      return new InboxError("validation_error", `${refusal.field}: ${refusal.message}`, { field: refusal.field });
    case "question_not_found":
      return new InboxError("question_not_found", `No question ${refusal.key} on this message.`, { key: refusal.key });
    case "question_revision_conflict":
      return new InboxError(
        "question_revision_conflict",
        `Question ${refusal.key} changed since you read it (revision ${refusal.current_revision}).`,
        { key: refusal.key, current_revision: refusal.current_revision },
      );
    case "question_already_sent":
      return new InboxError("question_already_sent", `The answer to ${refusal.key} was already sent.`, { key: refusal.key });
    case "question_superseded":
      return new InboxError(
        "question_superseded",
        refusal.superseded_by.key
          ? `Question ${refusal.key} was replaced by a newer question (${refusal.superseded_by.message_id}/${refusal.superseded_by.key}); it can no longer be answered.`
          : `Question ${refusal.key} no longer applies (${refusal.superseded_by.message_id}); it can no longer be answered.`,
        { key: refusal.key, superseded_by: refusal.superseded_by },
      );
  }
}

/** A thread's last message, the Inbox's own notes read past (`isInboxNote`). */
function lastNonNote(messages: readonly InboxMessage[]): InboxMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (!isInboxNote(messages[i]!)) return messages[i];
  return undefined;
}

/** The note that carries a 👍 Looks good to the agent (`ack_of`): never listed in a thread, the ack on its message says it. */
function isAckNote(message: InboxMessage): boolean {
  return isPersonAuthor(message.author) && typeof message.ack_of === "string" && message.ack_of !== "";
}

/**
 * The Inbox's note to an agent whose questions another session moved (`moved_note`): never listed in a thread
 * either (nothing is written there for the person); it reaches that agent only as a reply's wake.
 */
function isMovedNote(message: InboxMessage): boolean {
  return isPersonAuthor(message.author) && !!message.moved_note;
}

/**
 * The host a moved note is marked delivered under when the Inbox withdrew it before any wake took it (its move no
 * longer stands): the Inbox's own marker, as a withdrawn Tidy wake's (`INBOX_TIDY_WITHDRAWN_HOST`).
 */
const INBOX_MOVED_WITHDRAWN_HOST = "plannotator-inbox";

/** The Inbox's note to an agent that a held send's marks of answered questions were skipped (`not_marked`): agent only, as a moved note. */
function isNotMarkedNote(message: InboxMessage): boolean {
  return isPersonAuthor(message.author) && (message.not_marked?.length ?? 0) > 0;
}

/**
 * A note a thread never lists: the 👍's note, the moved-questions note, the not-marked note, and the report of a
 * command the person ran or a secret they saved (`isInboxRunNote`: its card shows it).
 */
function isUnlistedNote(message: InboxMessage): boolean {
  return isAckNote(message) || isMovedNote(message) || isNotMarkedNote(message) || isInboxRunNote(message);
}

/**
 * The person renamed this root after it was written (`renameThread`; compose's own name has the root's time), or an
 * agent did with `rename_thread` (`agentToolNamed`; never a reply's naming): its `thread_name` is no longer the one the
 * first call sent, so a retry of that call does not compare names.
 */
function renamedSince(message: InboxMessage): boolean {
  return (message.named_by?.kind === "person" && message.named_by.at !== message.created_at) || agentToolNamed(message);
}

/** Two tray reactions are the same emoji with the same name (null is 👍 Looks good). */
function sameReaction(a: InboxReaction | null, b: InboxReaction | null): boolean {
  return (a?.emoji ?? null) === (b?.emoji ?? null) && (a?.label ?? "") === (b?.label ?? "");
}

/**
 * An agent message from another session than `than` (a thread's first agent, or the session a thread the
 * person started is addressed to): a second agent in the thread, whom a reply to that message goes to.
 */
function otherSessionThan(message: Pick<InboxMessage, "author"> | null | undefined, than: { host?: string | null; session?: string | null } | null): boolean {
  if (!message || !isAgentAuthor(message.author) || !than) return false;
  return (message.author.session ?? null) !== (than.session ?? null) || (message.author.host ?? null) !== (than.host ?? null);
}

/** A person's reply that tags agents (`tags`, approval "inbox-tag-agents"). */
function hasTags(message: InboxMessage): boolean {
  return (message.tags?.length ?? 0) > 0;
}

/**
 * An author the Inbox's own wake sends a reply to whether or not its message promised one: a T3 thread (the T3
 * wake, once a grant reaches it and covers its mode; its `wakesItem`) or a paired cloud agent (the cloud wake, once
 * it has a wake address). The door and T3 give the id, so it never changes between a send and a read.
 */
function wakesLater(author: Extract<InboxAuthor, { kind: "agent" }>): author is Extract<InboxAuthor, { kind: "agent" }> & { session: string } {
  return (author.host === INBOX_T3_HOST && isT3ThreadId(author.session)) || (isInboxCloudHost(author.host) && isInboxCloudSession(author.session));
}

/**
 * A delivery's `into_turn`, written only for an item the Inbox marked to go
 * in by itself (the connection's report, decided by the server).
 */
function intoTurnOf(by: InboxDeliverNowBy | null | undefined, intoTurn: boolean | undefined): { into_turn?: boolean } {
  return by === "auto" && typeof intoTurn === "boolean" ? { into_turn: intoTurn } : {};
}

/** New message's other agents (`startThread`'s `tags`): each session once, never the one `to` names. */
function newMessageTags(tags: readonly InboxTag[] | undefined, to: string): { tags?: InboxTag[] } {
  const kept = (tags ?? []).filter((tag, i, all) => tag.session !== to && all.findIndex((t) => t.session === tag.session) === i);
  return kept.length > 0 ? { tags: kept } : {};
}

/** The first of `picked` that names one of `agents` with a label the message can keep. */
function recipientTagOf(picked: readonly unknown[], agents: readonly ({ host?: string | null; session?: string | null } | null | undefined)[]): { recipient_tag?: InboxRecipientTag } {
  for (const one of picked) {
    if (!one || typeof one !== "object") continue;
    const { session, label } = one as Record<string, unknown>;
    const agent = typeof session === "string" && session ? agents.find((a) => a?.session === session) : undefined;
    if (!agent || typeof label !== "string" || !label.trim() || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) continue;
    return { recipient_tag: { host: agent.host ?? null, session: agent.session!, label: label.trim() } };
  }
  return {};
}

/**
 * A reply as it is delivered: a saved reply's Resume that failed goes (`inboxSavedResume`): the reply arrived (the
 * session came back by itself), so nothing failed any more, and no run line says it didn't start.
 */
function withoutFailedResume(message: InboxMessage): InboxMessage {
  const { launch, ...rest } = message;
  return launch && inboxSavedResume(launch) && launch.error ? rest : message;
}

/**
 * A start's outcome records for Rex, T3 Code and Orca, each keeping the place the person picked for that message at
 * Send ("Starts in": `rex.place`, `t3.worktree`, `orca.workspace`): a settle never drops it, so Try again and a restart
 * go to the same place (or fail the same way), never elsewhere.
 */
function withPicks(launch: InboxLaunchRecord, outcome: Pick<InboxLaunchRecord, "rex" | "t3" | "orca">): Pick<InboxLaunchRecord, "rex" | "t3" | "orca"> {
  return {
    ...(outcome.rex ? { rex: { ...outcome.rex, ...(launch.rex?.place ? { place: launch.rex.place } : {}) } } : {}),
    ...(outcome.t3 ? { t3: { ...outcome.t3, ...(launch.t3?.worktree ? { worktree: launch.t3.worktree } : {}) } } : {}),
    ...(outcome.orca ? { orca: { ...outcome.orca, ...(launch.orca?.workspace ? { workspace: launch.orca.workspace } : {}) } } : {}),
  };
}

/** The tag a person's message carries for `session`, or null. */
function tagOf(message: InboxMessage, session: string): InboxTag | null {
  return message.tags?.find((tag) => tag.session === session) ?? null;
}

/**
 * The tags a Send asked for, as the server resolved them: each session once,
 * in the order typed, any number, never the reply's owner (who
 * gets it anyway), each entry shaped exactly (fail closed: anything else is
 * a validation error, nothing written).
 */
export function normalizeInboxTags(value: unknown, owner: string | null): InboxTag[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InboxError("validation_error", "tags: a list of tagged sessions.", { field: "tags" });
  const out: InboxTag[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new InboxError("validation_error", "tags: each one { host, session, wakes }.", { field: "tags" });
    const { host, session, name, wakes, ended, label, joined, machine, machine_project } = entry as Record<string, unknown>;
    if (!isInboxTagSessionId(host, session)) {
      throw new InboxError("validation_error", "tags: each session an id.", { field: "tags" });
    }
    if (host !== null && (typeof host !== "string" || host.length > 64)) throw new InboxError("validation_error", "tags: host a string or null.", { field: "tags" });
    if (typeof wakes !== "boolean") throw new InboxError("validation_error", "tags: wakes true or false.", { field: "tags" });
    if (name !== undefined && name !== null && typeof name !== "string") {
      throw new InboxError("validation_error", "tags: name a string.", { field: "tags" });
    }
    if (label !== undefined && label !== null && (typeof label !== "string" || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label))) {
      throw new InboxError("validation_error", "tags: label a short line.", { field: "tags" });
    }
    // A session on another linked computer (inbox-far-tags.ts): that computer's Inbox id.
    if (machine !== undefined && (typeof machine !== "string" || !/^ibx_[0-9A-HJKMNP-TV-Z]{26}$/.test(machine))) {
      throw new InboxError("validation_error", "tags: machine an ibx_ id.", { field: "tags" });
    }
    if (session === owner || out.some((tag) => tag.session === session)) continue;
    out.push({
      host: host as string | null,
      session,
      ...(typeof name === "string" && name ? { name } : {}),
      ...(typeof label === "string" && label.trim() ? { label: label.trim() } : {}),
      wakes,
      ...(ended === true && !wakes ? { ended: true } : {}),
      // "Add instead": the session joins the thread (a member: a later reply reaches it when the box names it).
      ...(joined === true ? { joined: true } : {}),
      ...(typeof machine === "string" ? { machine, ...(typeof machine_project === "string" && machine_project ? { machine_project } : {}) } : {}),
    });
  }
  return out;
}

/**
 * The person's reply is a look at everything before it (from a card, `read_to`). Not a look: a reply taken back, the Inbox's own notes, an
 * action item's report, a routine's run divider (an earlier run's result stays new), what a page sent.
 */
const isPersonLook = (message: InboxMessage) =>
  isPersonAuthor(message.author) && !message.taken_back_at && !message.page_actions && !isInboxNote(message) && !isInboxActionReport(message) && !isInboxRunDivider(message) && !isInboxCoordinatorReply(message);
const takenBackError = () => new InboxError("taken_back", "This message was taken back.");

/** A hand-off still inside its Undo window: nobody is handed the reply yet. */
function handoffHeld(message: InboxMessage): boolean {
  return !!message.handoff && !message.handoff.settled_at && !message.handoff.undone_at;
}

/** A hand-off that moved the thread (not taken back). */
function handoffActive(message: InboxMessage): boolean {
  return isPersonAuthor(message.author) && !!message.handoff && !message.handoff.undone_at && !!message.to;
}

/** The most ids one send may supersede. */
export const INBOX_SUPERSEDES_MAX = 100;

// `<name>-<6 hex of the root>`: in project-key.ts, which other modules read without loading this store.
export { inboxProjectKey };

/**
 * What a list row's delivery (`InboxListRow.delivery`) reads about the live
 * agent sessions, which the store does not hold: the server passes its live
 * sessions (packages/server/inbox-sessions.ts). Both answer from memory.
 */
/** One add or remove of a PR on a thread (approval "inbox-pr-binding"): the store's PR event log, from the lines. */
export interface InboxThreadPullEvent {
  seq: number;
  at: string;
  op: "add" | "remove";
  /** The PR's key. */
  pull: string;
  by: InboxThreadPullActor;
}

/** What `changeThreadPulls` did, and the thread's list after it. */
export interface InboxThreadPullsChange {
  thread_id: string;
  added: InboxThreadPull[];
  /** Asked to add, already on the thread: nothing written. */
  already: InboxThreadPull[];
  removed: InboxThreadPull[];
  /** Asked to remove, not on the thread: not an error. */
  missing: InboxThreadPullRef[];
  pulls: InboxThreadPull[];
}

export interface InboxDeliveryPresence {
  /** How a session is connected now (no grace), or null when it does not poll. */
  connection(session: string): InboxDeliveryConnection | null;
  /** The host a live session said it is (its poll, or an MCP call that named one). Absent or null: not known. */
  hostOf?(session: string): string | null;
  /** The host a linked computer lists a session of its own with. Absent or null: not known. */
  farHostOf?(session: string): string | null;
  /** The folder a live session of this computer works in. Null or absent: not known. */
  rootOf?(session: string): string | null;
  /** Whether the session that asked is still there, with the sessions route's grace (`askerLive`). */
  askerLive(session: string): boolean;
  /** Whether a reply to this session starts it again (a launched thread's own session): it has not ended. Absent: never. */
  launchResumes?(threadId: string, session: string): boolean;
  /** Whether a launched thread's session is gone for good, however lately it was heard from. Absent: never. */
  launchGone?(threadId: string, session: string): boolean;
  /** Runs one list read with the launched sessions' pending replies found in one pass over the messages, dropped when it ends. Absent: none. */
  onePass?<T>(read: () => T): T;
  /**
   * Whether an item may not have reached its session though it was handed on
   * (a Codex `codex queue` call that ran out of time): the row says it is
   * saved for the agent's next read. Absent: never.
   */
  uncertain?(session: string, itemId: string): boolean;
  /** Whether the session's own computer cannot wake it for this item: its row says it is saved. */
  notWoken?(session: string, itemId: string): boolean;
  handed?(session: string, itemId: string): boolean;
  /**
   * Whether the session's connection claimed an item and will never deliver it (its wake was killed while it
   * delivered): the row says it was not delivered, and it may move to another session. Absent: never.
   */
  stuck?(session: string, itemId: string): boolean;
  /** Whether Claude Code took an item and started no turn for it (`taken_no_turn`): the row says it was not delivered. Absent: never. */
  noTurn?(session: string, itemId: string): boolean;
  /** The server's wait before an item goes into a busy session's turn by itself (`INBOX_AUTO_SEND_AFTER_MS`). Absent: never. */
  autoSendAfterMs?: number;
  /**
   * The server's clock for an item waiting on `session`: since when it waits
   * on that busy session, and since when it may go in by itself (null: not
   * yet, the session has not been seen able to take it mid-turn). Null when
   * no clock runs. Absent: never known.
   */
  waitOf?(session: string, itemId: string): { since: string; autoSince: string | null; sendingSince?: string | null } | null;
  /**
   * Whether the Inbox's own wake for this session found it gone (a T3 thread T3 no longer has, a cloud agent no
   * longer paired): nothing will send it a reply later (`owedToAnother`). Absent: never.
   */
  wakeGone?(session: string): boolean;
  /** The sessions this one stands in for: its conversation continues them, and they are not live. Absent: none. */
  standsInFor?(session: string): readonly string[];
}

/** The review app's comment types a guided-review line comment can be. */
const GUIDE_COMMENT_TYPES: ReadonlySet<unknown> = new Set(["comment", "suggestion", "concern"]);

/**
 * The fields of a comment on a guided review that are kept, checked: what the
 * export and the windows read, and nothing else (a field the client adds is
 * dropped; one of the wrong kind is refused, so a bad value can never break a
 * Send). A global comment (`general`) is words only: no suggestion, no quoted
 * lines, no token, no images. The caller sets the location fields.
 */
function guideCommentFields(fields: Record<string, unknown>, scope: "line" | "general"): Record<string, unknown> {
  const refuse = (field: string, what: string): never => {
    throw new InboxError("validation_error", `annotation.${field}: ${what}`, { field: `annotation.${field}` });
  };
  const absent = (value: unknown) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);
  if (scope === "general") {
    if (fields.type !== "comment") refuse("type", '"comment" (a global comment is words).');
    for (const field of ["suggestedCode", "originalCode", "selectedText", "tokenText", "charStart", "charEnd", "images"]) {
      if (!absent(fields[field])) refuse(field, "a global comment is on the whole review and takes none.");
    }
  } else {
    if (!GUIDE_COMMENT_TYPES.has(fields.type)) refuse("type", '"comment", "suggestion" or "concern".');
    if (!absent(fields.images)) refuse("images", "a comment on a guided review takes none.");
  }
  const kept: Record<string, unknown> = { id: fields.id, type: fields.type, scope };
  if (fields.text !== undefined) kept.text = fields.text;
  const strings = scope === "general" ? ["author", "conventionalLabel"] : ["author", "conventionalLabel", "suggestedCode", "originalCode", "selectedText", "tokenText", "anchorText"];
  for (const field of strings) {
    const value = fields[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") refuse(field, "a string.");
    kept[field] = value;
  }
  if (scope === "line") {
    // On a line an expand arrow opened: a PR's review posts it in its main comment, never inline.
    if (fields.outsideDiff === true) kept.outsideDiff = true;
    for (const field of ["charStart", "charEnd"]) {
      const value = fields[field];
      if (value === undefined || value === null) continue;
      if (!Number.isInteger(value) || (value as number) < 0) refuse(field, "a character offset.");
      kept[field] = value;
    }
  }
  const decorations = fields.decorations;
  if (decorations !== undefined && decorations !== null) {
    if (!Array.isArray(decorations) || !decorations.every((d) => typeof d === "string")) refuse("decorations", "a list of words.");
    kept.decorations = decorations;
  }
  const createdAt = fields.createdAt;
  kept.createdAt = typeof createdAt === "number" && Number.isFinite(createdAt) ? createdAt : Date.now();
  return kept;
}

/**
 * A row still says "sending" until its first minute ends (`inboxNotTakenYet`, from `sending_since`): the only words on a
 * row that the clock alone changes. NaN when it is not sending on a clock.
 */
function sendingEndsAt(row: InboxListRow): number {
  return row.delivery?.state === "sending" && row.delivery.sending_since ? Date.parse(row.delivery.sending_since) + INBOX_SENDING_FOR_MS : NaN;
}

/**
 * A "Sent from the page" row after a line that adds actions (`added`): its earlier actions, then the new ones. The
 * earlier list grows in place, so a burst of N actions costs N, never N².
 */
function withAddedPageActions(prev: InboxMessage | undefined, line: InboxMessage): InboxMessage {
  const actions = prev?.page_actions?.actions ?? [];
  actions.push(...line.page_actions!.actions);
  return { ...line, page_actions: { actions } };
}

/** What the live sessions answered while rows were worked out: each call, how to ask it again, its answer, and the threads whose rows stand on it. */
type PresenceCalls = Map<string, { ask: () => unknown; answer: string; threads: Set<string> }>;

/** The rows of the last `listRows()` and what each stands on beside its own thread. */
interface RowsMemo {
  /** Threads a change reached since: their rows are worked out again at the next read. */
  dirty: Set<string>;
  changes: number;
  presence: InboxDeliveryPresence | null;
  autoSendAfterMs: number | undefined;
  handedVersion: number | null;
  calls: PresenceCalls;
  /** The same calls by thread, so a row worked out again leaves none behind. */
  callsOf: Map<string, Set<string>>;
  rows: InboxListRow[];
  at: number;
}

/**
 * A thread's row as `threadFacts` works it out from the thread alone: what `decoratedRow` adds at read time is null in
 * its place (`super` too, when the thread has one), so the row keeps its keys' order.
 */
export type InboxRowFacts = Omit<InboxListRow, "unsent" | "delivery" | "project" | "super" | "section" | "unread" | "session_ended" | "decide_key"> & {
  unsent: null;
  delivery: null;
  project: null;
};

/**
 * What the read-time decoration (`decoratedRow`, `rowDelivery`) reads of a message: a copy of those fields alone, so a
 * summary holds no message record (no body, files or history) and the list reads no message.
 */
const ROW_MESSAGE_FIELDS = [
  "id",
  "project_id",
  "thread_id",
  "reply_to",
  "author",
  "resolved_at",
  "started_by_person",
  "to",
  "tags",
  "wakes",
  "delivery",
  "taken_back_at",
  "passed_on",
  "t3_wait",
  "t3_queued",
  "t3_removed",
  "deliver_now_at",
  "deliver_now_by",
  "wait_started_at",
  "ack",
  "ack_of",
  "set_aside",
  "ship_note",
  "coordinator_note",
  "moved_note",
  "scheduled_run",
  "reopened",
  "not_marked",
  "tidy",
  "action_report",
  "ship_it",
  "agent_checked_seq",
] as const satisfies readonly (keyof InboxMessage)[];
export type InboxRowMessage = Pick<InboxMessage, (typeof ROW_MESSAGE_FIELDS)[number]>;

const NO_DRAFT_MARKS = Object.freeze({ done: 0, cant: 0, skipped: 0 });
const QUIET_QUESTIONS: InboxQuestionSummary = Object.freeze({ open: 0, picked: 0, stopped: false, holds_up: Object.freeze([]) as unknown as string[], prompt: null, actions: 0 });

/** Most threads hold nothing that waits: their rows share one summary of no questions. */
function quietQuestions(summary: InboxQuestionSummary): InboxQuestionSummary {
  return JSON.stringify(summary) === QUIET_JSON ? QUIET_QUESTIONS : summary;
}
const QUIET_JSON = JSON.stringify(QUIET_QUESTIONS);

function toggle(set: Set<string>, id: string, on: boolean): void {
  if (on) set.add(id);
  else set.delete(id);
}

/** Whether a thread's title is this question, whole or cut with "…" (a message sent with no subject takes its first question's). */
function titleAsks(title: string | null, prompt: string): boolean {
  const bare = (text: string) => text.replace(/^#+\s*/, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().replace(/[\s?.!:…]+$/, "").toLowerCase();
  const said = bare(title ?? "");
  return title?.trim().endsWith("…") ? bare(prompt).startsWith(said) : bare(prompt) === said;
}

/** A question's message id: its record id is `<message id>/<key>`. */
const questionMessageId = (id: string): string => id.slice(0, id.indexOf("/"));

function summaryOfRow(row: InboxRowFacts): InboxThreadSummary {
  const { thread_id, project_id, subject, author, created_at, last_at, last_author, message_count, resolved_at, questions, waiting_on_person } = row;
  return { thread_id, project_id, subject, author, created_at, last_at, last_author, message_count, resolved_at, questions, waiting_on_person };
}

function rowMessage(message: InboxMessage): InboxRowMessage {
  const out: Record<string, unknown> = {};
  for (const key of ROW_MESSAGE_FIELDS) if (key in message) out[key] = message[key];
  return out as InboxRowMessage;
}

/** A permission's head keeps its body for the command line; any other keeps only its excerpt (a body is about 2 KB, an excerpt 0.3 KB). */
/** A question Decide may show (`decideWaiting`, before its Re-ask rule). */
function mayDecide(question: InboxQuestion): boolean {
  return inboxQuestionWaitsOnPerson(question) || (!question.orphaned && question.state === "picked" && inboxActionInDraft(question));
}

function packedDoneLog(log: InboxDoneLogEntry[]): Float64Array | InboxDoneLogEntry[] {
  const packed = new Float64Array(log.length);
  for (let i = 0; i < log.length; i++) {
    const ms = Date.parse(log[i]!.at);
    if (!(ms > 0) || new Date(ms).toISOString() !== log[i]!.at) return log;
    packed[i] = log[i]!.by === "person" ? -ms : ms;
  }
  return packed;
}

function unpackedDoneLog(log: Float64Array | InboxDoneLogEntry[]): InboxDoneLogEntry[] {
  if (Array.isArray(log)) return log;
  return Array.from(log, (ms) => ({ by: ms < 0 ? ("person" as const) : ("agent" as const), at: new Date(Math.abs(ms)).toISOString() }));
}

/** What `latestAgentMessages` readers take of a session's latest message. */
export type InboxAgentHead = Pick<InboxMessage, "id" | "thread_id" | "project_id" | "author" | "created_at" | "wakes">;

function agentHead(message: InboxMessage): InboxAgentHead {
  return { id: message.id, thread_id: message.thread_id, project_id: message.project_id, author: message.author, created_at: message.created_at, wakes: message.wakes };
}

function askHead(message: InboxMessage, records: InboxQuestionRecord[], author: InboxAuthor = message.author): InboxAskHead {
  const questions: InboxQuestionRecord[] = [];
  const choicePictures: { key: string; srcs: string[] }[] = [];
  for (const record of records) {
    const question = toInboxQuestion(record, false);
    if (mayDecide(question)) questions.push(record);
    const srcs = question.choices.flatMap((c) => (c.image ? [c.image.src] : []));
    if (srcs.length > 0) choicePictures.push({ key: question.key, srcs });
  }
  const head: InboxAskHead = {
    id: message.id,
    created_at: message.created_at,
    author: author as InboxAskHead["author"],
    wakes: message.wakes === true,
    inline_images: message.inline_images,
    attachments: message.attachments,
    questions,
  };
  if (choicePictures.length > 0) head.choicePictures = choicePictures;
  if (message.from_project !== undefined) head.from_project = message.from_project;
  if (isInboxPermissionSession((author as InboxAskHead["author"]).session)) head.body = message.body;
  else {
    const excerpt = inboxDecisionExcerpt(message.body ?? "");
    // Copied: a cut string keeps the whole text it was cut from alive.
    head.excerpt = excerpt === null ? null : (JSON.parse(JSON.stringify(excerpt)) as string);
  }
  return head;
}

/** A thread's summary: its row facts, and the messages (their row fields) and counts the read-time decoration reads (`decoratedRow`). */
/** A thread's newest message (ms) and each session of one host's newest message in it, with its first message's seq. */
export interface InboxThreadHostWrites {
  moved: number | null;
  sessions: Map<string, { project: string; at: number; seq: number; first: number }>;
}

/** A thread's newest message that is not a moved-questions note or a stop line, as a launch's turn reads it. */
export interface InboxTurnLast {
  person: boolean;
  to: string | null;
  scheduledRun: boolean;
}

export interface InboxThreadFacts {
  row: InboxRowFacts;
  root: InboxRowMessage;
  lastReal: InboxRowMessage;
  asking: InboxRowMessage | null;
  reached: InboxRowMessage | null;
  /** The message `lastReal` answers (`reply_to`), when it is in the store. */
  askedBy: InboxRowMessage | null;
  /** The note carrying `lastReal`'s 👍 (`ack.note_id`), when it is in the store. */
  ackNote: InboxRowMessage | null;
  sent: InboxListRow["sent"];
  recipients: InboxSentRecipient[] | null;
  superMeta: InboxSuperEventMeta | null;
  superEventCount: number;
  draftMarks: { done: number; cant: number; skipped: number };
  guideUnanswered: boolean;
  /** What Decide's queue reads of the thread (`openDecisions`); null when nothing in it can wait. */
  decide: InboxDecideFacts | null;
  /** `threadOwner` without live sessions. */
  owner: { host: string | null; session: string } | null;
  /** Read from the thread's messages while they are in memory, on first ask (undefined until then). */
  lastSent: InboxRowLastSent | null | undefined;
  nudge: InboxGridNudgeRow | null | undefined;
  codex: InboxThreadHostWrites | undefined;
  turnLast: InboxTurnLast | null | undefined;
  /** When the person last answered one of the thread's permission questions, ms. */
  permissionAnsweredAt: number | null | undefined;
  /** When the person last answered in the thread (core `inboxPersonAnsweredAt`), ms. */
  answeredAt: number | null;
  /** The return log (core `inboxDoneLogOf`): each time in ms, negative for the person's; the entries themselves when a time does not read back as written. */
  doneLog: Float64Array | InboxDoneLogEntry[];
}

/**
 * The agent messages of a thread holding a question that may wait (`questionsWaiting`, not closed by an archive), and its Re-ask notes that
 * still wait, so Decide's queue reads no message.
 */
export interface InboxDecideFacts {
  asks: InboxAskHead[];
  reask: InboxReaskNote[];
}
export interface InboxAskHead {
  id: string;
  created_at: string;
  author: Extract<InboxAuthor, { kind: "agent" }>;
  wakes: boolean;
  inline_images: InboxMessage["inline_images"];
  attachments: InboxMessage["attachments"];
  /** The records of its questions Decide may show, in place order: Decide reads them with no thread in memory. */
  questions: InboxQuestionRecord[];
  /** Its questions' picture choices, the ones that have any. */
  choicePictures?: { key: string; srcs: string[] }[];
  body?: string;
  excerpt?: string | null;
  from_project?: InboxMessage["from_project"];
}
interface InboxReaskNote {
  by: { host?: string; session?: string | null };
  wakes: boolean;
  ids: readonly string[];
}

/** What of a ranked item still waits: what it blocks and is blocked by, and when the newest thing it waits on was asked. */
type StandingItem = { blocks: string[]; blocked_by: string[]; newest: string };


/** Where `apply` puts a message in the thread cache: its thread, and its line's length (null: not readable back alone). */
type InboxKept = { thread: string; bytes: number | null };

/** Every thread's messages stay in memory (the cache never evicts). */

/** How many latest lines `eachChangeSince` reads at once: the first batch, and the most once it has grown. */
const CHANGES_READ_FIRST = 64;
const CHANGES_READ_MAX = 4096;
/** One read covers neighbouring lines of a file up to this span, across gaps (older versions) up to this size. */
const CHANGES_READ_SPAN = 4 * 1024 * 1024;
const CHANGES_READ_GAP = 64 * 1024;

type InboxAhead = { entry: number; line: InboxLine | InboxStoredMessageLine | undefined; failed?: unknown };

/**
 * A message's latest line read from its file with its record left as the JSON bytes written (`json`), for a reader that
 * sends it on unchanged (`eachChangeSince(cursor, true)`): only lines whose record a reader would send as stored. `first`
 * is `alertsOn`; `thread` the record's thread.
 */
export interface InboxStoredMessageLine {
  kind: "message";
  seq: number;
  id: string;
  thread: string;
  first: boolean;
  json: Uint8Array;
}

export const isStoredMessageLine = (line: InboxLine | InboxStoredMessageLine): line is InboxStoredMessageLine => "json" in line;

const AS_STORED_KEYS = ["v", "seq", "at", "kind", "id", "record"];

/**
 * A message line whose record every reader sends exactly as its JSON text: today's version and the keys in the order
 * the store writes them (the record last), nothing read changes it (`normalizeStoredMessage`, a shown subject), and
 * nothing in it changes what a reader sends (a held or moved alert). Judged before `normalizeStoredMessage`. The bytes
 * before its record as the store writes them (`storedHeadOf`), or 0.
 */
function storedHeadOf(line: InboxLine): number {
  if (line.kind !== "message" || line.v !== INBOX_RECORD_VERSION) return 0;
  const record = line.record;
  if (record.alert_held_until || record.alerted || hasInboxStoreOnlyFields(record)) return 0;
  if (record.subject && !PLAIN_SUBJECT.test(record.subject) && displayInboxSubject(record.subject) !== record.subject) return 0;
  for (const attachment of record.attachments ?? []) if (attachment?.diagram_id !== undefined) return 0;
  let at = 0;
  for (const key in line) if (key !== AS_STORED_KEYS[at++]) return 0;
  if (at !== AS_STORED_KEYS.length || typeof line.at !== "string" || !PLAIN_ID.test(line.id) || !PLAIN_ID.test(line.at)) return 0;
  // `{"v":1,"seq":` seq `,"at":"` at `","kind":"message","id":"` id `","record":`, one byte a character.
  const head = 13 + String(line.seq).length + 7 + line.at.length + 25 + line.id.length + 11;
  return head < 0xffff ? head : 0;
}

/** A subject shown as stored (`displayInboxSubject` changes nothing): no line break, control, bidi mark or `<`, no space at either end. */
const PLAIN_SUBJECT = /^(?!\s)[^<\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Bidi_Control}]*(?<!\s)$/u;

/** Text written in JSON as itself (no escapes, one byte a character). */
const PLAIN_ID = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

/** Whether `bytes` at `at` hold `text` (ASCII). */
function bytesHold(bytes: Uint8Array, at: number, text: string): boolean {
  if (at < 0 || at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/**
 * A catch-up stopped at a line it could not read: every line after `reached` up to the one at `seq` is still owed.
 * The reader keeps its cursor at `reached` and asks again later; nothing is skipped.
 */
export class InboxCatchUpError extends Error {
  constructor(
    readonly reached: number,
    readonly seq: number,
    cause: unknown,
  ) {
    super(`Inbox catch-up stopped before seq ${seq}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** One buffer the catch-up reads into, again and again: a line is copied or decoded out of it before the next read. */
let readScratch = Buffer.allocUnsafe(0);

function readInto(fd: number, offset: number, length: number): Buffer {
  if (length > CHANGES_READ_SPAN * 2) return readExactly(fd, offset, length);
  if (readScratch.length < length) readScratch = Buffer.allocUnsafe(Math.max(length, CHANGES_READ_SPAN));
  return readExactly(fd, offset, length, readScratch);
}

function readExactly(fd: number, offset: number, length: number, into?: Buffer): Buffer {
  const bytes = into ?? Buffer.allocUnsafe(length);
  let at = 0;
  while (at < length) {
    const read = readSync(fd, bytes, at, length - at, offset + at);
    if (read <= 0) throw new Error(`Inbox file ended before byte ${offset + length}.`);
    at += read;
  }
  return bytes;
}

/**
 * The store's fields a saved index leaves out: what this process holds for its own life (the thread cache, live
 * sessions, listeners, memos, hand-overs) and what a start reads from files of their own (drafts, pins, snoozes,
 * Priority, tags). The rest is what applying the lines built, and a start from the index takes it back.
 */
const INDEX_SKIP = new Set([
  "dir",
  "loadWrites",
  "now",
  "log",
  "cache",
  "messages",
  "questionView",
  "questions",
  "messageSeq",
  "deliveryPresence",
  "projectRepo",
  "handover",
  "heldAnswers",
  "stillOpenWritten",
  "deliveryAlerts",
  "usageRefs",
  "rowsMemo",
  "rankedMemo",
  "addedMemo",
  "standingItems",
  "summaryPool",
  "rowCommentWords",
  "previewLines",
  "askThreads",
  "launchesRead",
  "markCuts",
  "scanEveryThread",
  "indexSaved",
  "listeners",
  "replyDraftListeners",
  "pinListeners",
  "artifactPinListeners",
  "snoozeListeners",
  "priorityListeners",
  "deletionListeners",
  "threadTagListeners",
  "replyDrafts",
  "replyDraftRemovals",
  "replyDraftSentAs",
  "replyDraftKeys",
  "pinList",
  "artifactPinList",
  "snoozeList",
  "snoozeBackAt",
  "priorityState",
  "threadTagMarks",
  "tagColourState",
  "inboxes",
]);

/** What `InboxStore.saveIndexFromFiles` did: read from the last index or every line, and what it wrote. */
export interface InboxIndexSave {
  written: boolean;
  restored: boolean;
  seq: number;
  readMs: number;
  saveMs: number;
  bytes: number;
  error: string | null;
}

/** Lines read by their places, each file opened once until `close`. */
class InboxLineReader {
  private readonly fds = new Map<string, number>();

  read(place: InboxLinePlace): string {
    let fd = this.fds.get(place.file);
    if (fd === undefined) this.fds.set(place.file, (fd = openSync(place.file, "r")));
    const bytes = Buffer.allocUnsafe(place.length);
    let at = 0;
    while (at < place.length) {
      const read = readSync(fd, bytes, at, place.length - at, place.offset + at);
      if (read <= 0) break;
      at += read;
    }
    return bytes.toString("utf8", 0, at);
  }

  close(): void {
    for (const fd of this.fds.values()) closeSync(fd);
    this.fds.clear();
  }
}

/** Older stores kept the raw root ID in an attachment's `diagram_id`: only that derived field is normalized, in place, as a message is read. */
function normalizeStoredMessage(record: InboxMessage): void {
  for (const attachment of record.attachments ?? []) {
    if (attachment?.diagram_id === undefined) continue;
    const id = readInboxDiagramId(attachment.diagram_id);
    if (!id) delete attachment.diagram_id;
    else if (id !== attachment.diagram_id) attachment.diagram_id = id;
  }
}

const isoOrNull = (at: string | null): string | null => (at !== null && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : null);

/** Done's marks go to disk at once, then at most this often while more come: Done on many threads writes the file a few times, not once each. */
const DONE_MARKS_WRITE_MS = 250;

const EMPTY_IDS: ReadonlySet<string> = new Set();

// Kept from one listRows() to the next (`recordingPresence`). Made out here because a closure made inside a read keeps that
// whole read in memory: 1.1 GB instead of 0.2 after 2,000 replies among 5,000 threads.
const askAgain = <A extends unknown[], R>(fn: (...args: A) => R, args: A) => () => fn(...args);
const boundTo = <A extends unknown[], R>(presence: InboxDeliveryPresence, fn: ((...args: A) => R) | undefined) =>
  fn ? (...args: A) => fn.apply(presence, args) : undefined;
const handedIn = (handover: { handedTo(session: string): string[] }) => (session: string, itemId: string) => handover.handedTo(session).includes(itemId);

/** A deleted thread as it stood, read before its lines went. */
interface InboxForgottenThread {
  id: string;
  messages: InboxMessage[];
  questions: InboxQuestionRecord[];
}

/** Put a map's entries in the order of `rank`, in place. */
function reorder<V>(map: Map<string, V>, rank: (key: string, value: V) => number): void {
  const entries = [...map].sort(([a, x], [b, y]) => rank(a, x) - rank(b, y));
  map.clear();
  for (const [key, value] of entries) map.set(key, value);
}

/** A write to a card that went to another computer: nothing changed, and where it is now. */
function cardMovedError(card: InboxCard): InboxError {
  const to = card.moved_to!;
  return new InboxError("card_moved", `Card ${card.id} is on ${to.machine_name} now, as ${to.card}: the person gave it to an agent there. Nothing was changed.`, { card: to.card, machine: to.machine });
}

/** The highest-ranked thing `read` finds in `threads`; `bound` is never below a rank in its thread, so few are read. */
function highest<T extends { rank: number }>(threads: readonly string[], bound: (threadId: string) => number, read: (threadId: string) => T | null): T | null {
  let best: T | null = null;
  for (const thread of threads.map((id) => ({ id, bound: bound(id) })).sort((a, b) => b.bound - a.bound)) {
    if (best && best.rank >= thread.bound) break;
    const found = read(thread.id);
    if (found && (!best || found.rank > best.rank)) best = found;
  }
  return best;
}

const newestRowFirst = (a: InboxListRow, b: InboxListRow) => b.last_at.localeCompare(a.last_at) || b.thread_id.localeCompare(a.thread_id);

export class InboxStore {
  readonly dir: string;
  /** The live sessions, for the rows' delivery; null (tests, tools): not known, every session counts as there. */
  private deliveryPresence: InboxDeliveryPresence | null = null;
  private projectRepo: ((root: string) => InboxProjectRepo | null | undefined) | null = null;
  private seq = 0;
  private readonly latest = new Map<string, InboxLine>();
  /** Where each record's latest line is (store-log/directory.ts): the event log's catch-up walks it by seq. */
  private records = new InboxRecordDirectory();
  /** Each directory entry's key in `latest` (`kind:id`), until records are read from disk by their place. */
  /** Each directory entry's record id (its kind is the directory's). */
  private entryKeys: string[] = [];
  /** The small indexes over every message (store-indexes.ts), read instead of a scan of every message. */
  private messageIndexes = new InboxMessageIndexes();
  /** Each project's thread roots (only added to; a reader checks the root's project). */
  private readonly rootsByProject = new Map<string, Set<string>>();
  /** Each thread's annotation ids. */
  private readonly annotationsByThread = new Map<string, Set<string>>();
  /** Action items the person marked whose Undo window runs (`actionsPending`, `actionsDue`). */
  private readonly actionsWaiting = new Set<string>();
  /** Questions that may wait on the person, by their record alone (`openDecisions`, `waitingQuestionIds`). */
  private readonly questionsWaiting = new Set<string>();
  /** Test-only (`kept().scanEveryThread`): the reads that look at a few threads look at every one, as they did. */
  private scanEveryThread = false;
  /** Each thread's summary (`threadFacts`) as last worked out: any line that changes what it reads drops it. */
  private readonly keptFacts = new Map<string, InboxThreadFacts>();
  private readonly keptHolder = new Map<string, { message_id: string; host: string | null; session: string } | null>();
  private readonly keptFarSessions = new Map<string, Map<string, { machine: string; host: string | null }>>();
  /** One object for each distinct author and owner the summaries hold (never written to): summaries share them. */
  private readonly summaryPool = new Map<string, object>();
  private readonly projectsById = new Map<string, InboxProject>();
  private readonly projectsByRoot = new Map<string, InboxProject>();
  /** Each project's display name (`inboxProjectLabels`), worked out again when the projects change. */
  private projectLabels: Map<string, string> | null = null;
  private projectGroups: { heads: Map<string, string>; members: Map<string, string[]> } | null = null;
  /** Messages, held by thread while in use and read from their lines otherwise (store-log/thread-cache.ts). */
  private readonly cache: InboxThreadCache;
  private readonly messages: InboxRecordView;
  /** Tests only (`kept().failReads`): a catch-up's read of a file it returns true for fails. */
  private readFault: ((file: string) => boolean) | null = null;
  // Only a missing owner delivery or a missing tag delivery can still wake a session.
  // Keep the other rules (reads, membership, Undo, etc.) live in pendingFor.
  private readonly deliveryCandidates = new Map<string, InboxMessage>();
  /** Their ids by thread, so a row reads only its own. */
  private readonly candidatesByThread = new Map<string, Set<string>>();
  /** Each delivery candidate's owner by reply (the session of the agent message it answers), read once: a poll reads no thread. */
  private readonly candidateAsked = new Map<string, string | null>();
  /** The candidates by the session each may wait for. */
  private readonly deliveryWaits = new InboxDeliveryWaits();
  /** Messages taken back (the start's check of sent answers reads only these). */
  private readonly takenBackIds = new Set<string>();
  /** Questions open or picked by their records alone (`threadMayAsk`), and the threads holding them as of a seq and change. */
  private readonly questionsOpenOrPicked = new Set<string>();
  private askThreads: { seq: number; changes: number; threads: Set<string> } | null = null;
  /** `launchedRoots` and `scheduledRunLaunches` as of `launchesSeq`: each row's wake checks read them. */
  private launchesRead: { seq: number; roots: InboxMessage[]; runs: InboxMessage[]; stopping: ReadonlySet<string | null> } | null = null;
  /** The agent sessions with a message through a waking connection (`hasWakingMessage`, read every second). */
  private readonly wakingSessions = new Set<string>();
  /**
   * The ids of the messages an agent was launched for (`launch`: a thread's root, or a reply that started a new session),
   * in log order: the launch sweep reads these, never every message.
   */
  private readonly launchedRootIds = new Set<string>();
  /** Moves with every change to a launched message (`launchesVersion`). */
  private launchesSeq = 0;
  /** `sessionInPlaceOf`, as of `launchesSeq`. */
  private lostSessions: { at: number; now: Map<string, string> } | null = null;
  /** The notes that gave a coordinator's chat to another agent (`coordinator_note` `switch`), in thread order, by thread. */
  private readonly switchNotes = new Map<string, string[]>();
  /** Whether an agent's message in this thread is another agent's in a coordinator's chat (`InboxMessage.coordinator_guest`); set by the server. */
  private coordinatorGuest: (threadId: string, by: { host: string | null; session: string; reply_to: string | null }) => boolean = () => false;
  /** Whether a coordinator coordinates no more (`coordinator_note.coordinator`): the Inbox's waiting notes to it go to nobody. Set by the server. */
  private coordinatorOver: (coordinatorId: string) => boolean = () => false;
  /** Switches still starting when a message written before them was sent on to another agent: that agent has the chat (`coordinatorSwitchOvertaken`). In memory: the server cancels them at once. */
  private readonly switchesOvertaken = new Set<string>();
  /** Each routine's newest run divider that carries a launch and is not the thread's root (the root's is in launchedRootIds), by thread. */
  private readonly scheduledRunByThread = new Map<string, string>();
  /** Each routine's newest run divider (any) and the newest due time its clock wrote a line for, by routine. */
  private readonly scheduledLinesOf = new Map<string, { run?: string; due?: string }>();
  /** Scheduled lines by their run key. */
  private readonly scheduledKeys = new Map<string, string>();
  /** Routines, by id, deleted ones too (packages/server/inbox-scheduled.ts). */
  private readonly scheduledById = new Map<string, InboxScheduledThread>();
  /** The seq of a message's first line: its place in the event log. */
  /** Undelivered Tidy/Combine wakes. Every successful MCP call checks for one. */
  private readonly tidyWakes = new Set<string>();
  /** Each message's first seq, read from the record directory: `get` and `has` as a Map's. */
  private readonly messageSeq = {
    get: (id: string): number | undefined => {
      const entry = this.records.find("message", id);
      return entry < 0 ? undefined : this.records.firstSeqOf(entry);
    },
    has: (id: string): boolean => this.records.find("message", id) >= 0,
  };
  /**
   * Every root ever set to Ship it (only added to; a reader checks the root still is): `archivedShipping` reads these,
   * never every message, as each new thread an agent starts asks it.
   */
  private readonly shipItRoots = new Set<string>();
  /** Every page action's id and the "Sent from the page" row it is in, taken back or not (`recordPageAction`). */
  private readonly pageActionRows = new Map<string, string>();
  /** "Sent from the page" rows whose burst is still going on (`settlePageActions`). */
  private readonly openPageRows = new Set<string>();
  /**
   * A resolved thread's archive line: the seq of the root line that set its
   * current `resolved_at`. Derived from the log in seq order, so a replay
   * finds the same value; nothing is written for it.
   */
  private readonly resolvedSeq = new Map<string, number>();
  /**
   * A thread's last Unarchive: the seq of the root line that cleared its `resolved_at`. Derived from the log in seq
   * order like `resolvedSeq`; read by a linked computer's Combine archive guard (`unarchiveSeq`).
   */
  private readonly unarchivedSeq = new Map<string, number>();
  /**
   * The roots of threads the person started whose address moved ("Send to
   * another session": a later root line names another `to.session`). Derived
   * from the log in seq order, like `resolvedSeq`; read by `threadNamers`.
   */
  private readonly readdressed = new Set<string>();
  /**
   * Mark unread's Undo on a thread marked read (`undoMarkUnread`): what it ended, kept in memory only for the
   * notice's Undo window. A restart drops it, and the window's Undo falls back to a look and a new Mark read.
   */
  private readonly unreadUndo = new Map<string, { read_seq: number; read_at: string | null; seen_seq: number | null; seen_before_read: number | null | undefined; after_seq: number; closed: InboxQuestionRecord[] }>();
  /** Question records, held with their thread's messages while in use and read from their lines otherwise (store-log/thread-cache.ts). */
  private readonly questionView: InboxRecordView<InboxQuestionRecord>;
  /** Questions whose message was not in the store when their first line came: in no thread, so always here. */
  private readonly strayQuestions = new Map<string, InboxQuestionRecord>();
  /** A question record by id, in memory or read with its thread (`get` as a Map's). */
  private readonly questions = {
    get: (id: string): InboxQuestionRecord | undefined => this.strayQuestions.get(id) ?? this.questionView.get(id),
  };
  /** Set-aside questions not replaced (`setAsideOwedThreads`). */
  private readonly setAsideQuestions = new Set<string>();
  /** Questions holding an answer or an action result not sent at its revision (`unsentRows`). */
  private readonly unsentAnswers = new Set<string>();
  /** Questions whose answer names pictures (`answerFilesTakenBack`). */
  private readonly answerPictures = new Set<string>();
  /** The person's sent answers (habit.ts `inboxHabitAnswered`), with when each was picked (ms): the habits a reply's wake reads. */
  private readonly habitAnswers = new Map<string, number>();
  /** Answered question blocks (grill-me-tip.ts `grillMeTipAnswered`): the grill-me tip's count. */
  private readonly blockAnswers = new Set<string>();
  /** Answered cards whose text names a picture of their message (`approvalThreads`). */
  private readonly cardPictures = new Set<string>();
  /** Reply id → the questions whose "Don't ask again" ever named it (only added to; a reader checks the record). */
  private readonly dontAskByReply = new Map<string, Set<string>>();
  /** A question whose message is not the one its id names (`<message id>/<key>`): its message. */
  private readonly oddQuestionMessages = new Map<string, string>();
  /** Each question's link before each reply that sent it, for a take-back of that reply (take-back.ts `InboxSentBefore`). */
  private readonly sentBefore: InboxSentBefore = new Map();
  /** Each message's question ids (a question's message never changes, so the index only grows). */
  /** Each asking message's question ids: one id alone, more as an array in the order they came. */
  private readonly messageQuestions = new Map<string, string | string[]>();
  /** The messages questions name (asking, sent reply, replacing), as the usage facts read them; null for one not seen yet. */
  private readonly questionRefs = new Map<string, UsageMessage | null>();
  /** Each question as the usage facts read it, worked out again when it or a message it names changes. */
  private readonly usageQuestions = new Map<string, UsageQuestion>();
  /**
   * The usage counts' first day (`usageCountsFrom`), taken from the clock at the replay's first message line: a store
   * that starts empty counts every day, and its clock is read only when there is a message to count.
   */
  private usageSince: string | null = null;
  /**
   * While the start reads every line: the threads whose messages the usage counts hold. A thread is counted once, as it
   * leaves memory or when the lines end, and only its later lines count one by one. Null otherwise: every line counts.
   */
  private usageCounted: Set<string> | null = null;
  /** Whether `usageQuestions` is built: once, from the questions and the messages they name, never during the start. */
  private usageQuestionsBuilt = false;
  /** The questions a sent reply or a replacing message is named by (the asking message's are `messageQuestions`). */
  private readonly refQuestions = new Map<string, string[]>();
  /**
   * Reply id → the questions that ever pointed at it (`sent_reply_id`, `answered_in_reply.reply_id`): the coordinator's
   * asks check reads a reply's answers from here (`coordinatorPersonWords`), not from every question of its chat. Only
   * added to; a reader checks each record still points at the reply.
   */
  private readonly questionsByReply = new Map<string, Set<string>>();
  /**
   * Thread routing: every root of each thread name in seq order
   * (`<project>\0<name key>`), kept from each root's first line, so a replay
   * of the log gives the same answers.
   */
  private readonly namedThreads = new Map<string, string[]>();
  /** The roots `namedThreads` holds: threads that route by name, so a rename routes by the new name too. */
  private readonly routedRoots = new Set<string>();
  /**
   * Threads the person started, by the name compose gave them (typed or the
   * suggestion): never routes anything, only keeps a second open thread
   * from taking the name (`threadNameTaken`).
   */
  private readonly personNamed = new Map<string, string[]>();
  /** The person's annotations on attachments, by id. */
  private readonly annotations = new Map<string, InboxAnnotationRecord>();
  /** Per thread, its annotations waiting for a Send (not sent, not removed): a row's `unsent.comments`. */
  private readonly unsentAnnotations = new Map<string, number>();
  /**
   * The words typed in each thread's reply box and not sent (reply-drafts.ts),
   * by thread id: files outside the event log, read at load and kept here.
   */
  private readonly replyDrafts = new Map<string, InboxReplyDraft>();
  /**
   * Per thread, the files its reply draft lost and has not taken back since, each with the `updated_at` of the
   * draft that dropped it. A page's save sent against an older version does not add one again (`saveReplyDraft`):
   * it is that page sending again a change whose answer it never read, after another window took the file out.
   * Kept in memory: after a restart such a file comes back at worst (never one lost).
   */
  private readonly replyDraftRemovals = new Map<string, Map<string, string>>();
  /**
   * Per thread, the idempotency key of the save that made its reply draft (a linked machine's, through the door; the
   * draft file's `last_key`). One key, written over by every save, gone with the draft: a replay of that save (its
   * answer lost) is answered with the draft as it is, nothing written again (`saveReplyDraft`).
   */
  private readonly replyDraftKeys = new Map<string, string>();
  /**
   * Per thread, the older version a Send may still carry of the draft as it is: the window that sent it has only added
   * files since (its saves say so, `sent_as`). That Send landing late then settles the draft as its own version: the
   * words go, the files stay. Any other save ends it. Kept in memory: after a restart the words stay at worst.
   */
  private readonly replyDraftSentAs = new Map<string, string>();
  /**
   * Per thread, the `updated_at` of the last reply draft written, kept after a Discard: a draft made again later is
   * stamped strictly after it, so a Discard sent again naming the thrown-away version never matches the new words.
   */
  private readonly replyDraftLastStamps = new Map<string, string>();
  /**
   * The threads pinned to the window's sidebar, in pin order (pins.ts,
   * approval "inbox-pinned-threads"): a file outside the event log, read at
   * load. Read by nothing that routes, lists or answers an agent.
   */
  private pinList: InboxPin[] = [];
  /** Told when the pins change (no store line is written for them). */
  private readonly pinListeners = new Set<() => void>();
  /**
   * The artifacts the person pinned, in pin order (artifact-pins.ts, approval
   * "inbox-artifact-stars"): a file outside the event log, read at load. Not
   * the thread pins above. Read by nothing that routes, lists or answers an agent.
   */
  private artifactPinList: InboxArtifactPin[] = [];
  private readonly artifactPinListeners = new Set<() => void>();
  /**
   * The snoozed threads (snoozes.ts, approval "inbox-snooze"): a file outside
   * the event log, read at load. Read by nothing that routes, lists or answers
   * an agent; `listRow` never carries it (the server's list model does).
   */
  private snoozeList: InboxSnooze[] = [];
  private snoozeBackAt: InboxSnoozeBacks = new Map();
  /** Told when the snoozes change (no store line is written for them). */
  private readonly snoozeListeners = new Set<() => void>();
  /**
   * The Priority ranking (priority.ts): a file outside the event log, read at
   * load. Read by nothing that routes, lists or answers an agent; `listRow`
   * never carries it (the server's list model does).
   */
  private priorityState: InboxPriorityState = { threads: [], off: [], items: [], added: [] };
  /** The person's Done and Not done (done-marks.ts), by thread: a file outside the event log. */
  private doneMarks: ReadonlyMap<string, InboxDoneRecord> = new Map();
  private agentDoneMarks: ReadonlyMap<string, InboxAgentDone> = new Map();
  private doneMarksWritten = -Infinity;
  private doneMarksTimer: ReturnType<typeof setTimeout> | null = null;
  /** The last `priorityRanking()`: every list read asks for it, and only a store line, the Priority file or a snooze moves it. */
  private rankedMemo: { seq: number; changes: number; state: InboxPriorityState; snoozed: string; rows: InboxRankedThread[] } | null = null;
  /** `priorityState.added` by thread. */
  private addedMemo: { list: readonly InboxPriorityEntry[]; at: ReadonlyMap<string, string> } | null = null;
  /** Per item of the ranking, whether it stands, and the threads that says it from (`standingItem`). */
  private readonly standingItems = new Map<InboxPriorityItem, { standing: StandingItem | null; reads: ReadonlySet<string> }>();
  /** Told when the Priority ranking changes (no store line is written for it). */
  private readonly priorityListeners = new Set<() => void>();
  private readonly deletionListeners = new Set<() => void>();
  /** The Board's cards, by id (approval "inbox-board"). Read by nothing that routes or lists threads. */
  private readonly cards = new Map<string, InboxCard>();
  /** The seq of the line that last wrote to each card (a drop's seen mark is not a write): the Board's unread rule. */
  private readonly cardHeardSeq = new Map<string, number>();
  /**
   * Each agent session's steps per thread, by record id (approval
   * "inbox-thread-steps"), and the id of each (thread, session)'s record.
   * Read by nothing that routes, lists, counts unread or notifies.
   */
  private readonly corrections = new Map<string, StepCorrection[]>();
  private readonly correctionsSent = new Map<string, StepCorrection[]>();
  private readonly stepsById = new Map<string, InboxSteps>();
  private readonly stepsIdOf = new Map<string, string>();
  /** Each thread's steps record ids (a thread's read never scans every list). */
  private readonly stepsIdsByThread = new Map<string, Set<string>>();
  /** Each thread's swarm (inbox-swarm-types.ts), by the thread's id. */
  private readonly swarmsByThread = new Map<string, InboxSwarmRecord>();
  /** Artifacts' marks, the newest line per id (inbox-artifact-marks.ts); never in the event log. */
  private readonly markLines = new Map<string, Extract<InboxLine, { kind: "artifact_mark" }>>();
  /** Mark lines in each project's file, the old ones too: past twice the live ones, the file is compacted. */
  private readonly markLineCount = new Map<string, number>();
  /** Each ghost thread's parent thread, by the ghost thread's id (its root carries `ghost_of`). */
  private readonly ghostParents = new Map<string, string>();
  /** Each thread's PRs (approval "inbox-pr-binding"): the current record per (thread, PR), by id. */
  private readonly pullsById = new Map<string, InboxThreadPull>();
  /** `allThreadPulls()`, the same array until a PR's record is written or a thread goes (`changes`): each list read asks several times. */
  private pullsListed: { changes: number; list: readonly InboxThreadPull[] } | null = null;
  /** Each thread's PR record ids. */
  private readonly pullIdsByThread = new Map<string, Set<string>>();
  /** Each PR's record ids, one per thread that ever held it. */
  private readonly pullIdsByKey = new Map<string, Set<string>>();
  /** Each thread's PR event log, oldest first: one entry per add or remove line (a state line is no event). */
  private readonly pullEvents = new Map<string, InboxThreadPullEvent[]>();
  /** The Board's initiatives, by id, deleted ones too (approval "board-initiatives"). Read by the Board only. */
  private readonly initiativesById = new Map<string, InboxInitiative>();
  /**
   * Hashtags (approval "board-hashtags"): every thread a message (an agent's or the person's) tags, by the
   * tag's key (`inboxInitiativeTagKey`, so a rename needs no rebuild): each thread's latest tagging seq, and
   * the threads in the order of those seqs (`order`, oldest first; a thread tagged again is appended again,
   * its earlier entry stale, compacted when stale entries outnumber live ones). Filled as each message is
   * first applied (load and write alike, both in seq order, `indexTags`), never rescanned and never written
   * to disk; a delete's reload builds it again. Read by `initiativeThreads` only, from the newest end.
   */
  private readonly tagThreads = new Map<string, { latest: Map<string, number>; order: string[] }>();
  /**
   * Thread tags (approval "inbox-thread-tags"): the tag keys in each of the person's messages (`personWords`, so
   * no quoted feedback, code or link), by message, replaced whenever the message's line is applied. Never written to disk; a delete's reload builds it again.
   */
  private readonly personTagsByMessage = new Map<string, { thread: string; keys: readonly string[] }>();
  /** The person's messages that carry a tag, by thread. */
  private readonly personTagMessages = new Map<string, Set<string>>();
  /**
   * The person's marks on threads (thread-tags.ts): Add tag, untick, Remove from. A file outside the event log,
   * read at load, by thread then tag. Read by nothing that routes, lists or answers an agent.
   */
  private threadTagMarks = new Map<string, Map<string, InboxThreadTagMark>>();
  /** Told when the marks change (no store line is written for them). */
  private readonly threadTagListeners = new Set<() => void>();
  /** The tags' colours, the "Show tag colors" switch and the person's own colours (tags.json, thread-tags.ts). */
  private tagColourState: InboxTagColoursFile = { looks: new Map(), show: null, recent: [] };
  /** A guided review's files by its snapshot's sha256 (a blob never changes). */
  private readonly guideFileSets = new Map<string, ReadonlyMap<string, DiffFile>>();
  private readonly listeners = new Set<InboxListener>();
  /** Told when a thread's reply draft is saved or deleted (no store line is written for it). */
  private readonly replyDraftListeners = new Set<(threadId: string) => void>();
  /** How many times the store was read again from disk (a deletion): a reader's derived view is stale once it changes. */
  private reloads = 0;
  /** Deletions taken out of memory without a re-read (`forgetThreads`). */
  private forgets = 0;
  /** A deletion since this start removed every file nothing uses: later ones remove only their own. */
  private filesSwept = false;
  /**
   * Counts the changes that can reach any row: a project's or a routine's line (rows carry their names), a deletion, a
   * re-read, a question put back, the live sessions handed in. `listRows()` then works out every row again. Every other
   * line reaches only its own thread's row (`factsChanged`), as a look and a reply draft do (`rowChanged`).
   */
  private changes = 0;
  /**
   * The last `listRows()` (every thread, no filter; one, so its size is the list's). A row is kept while its thread is
   * not in `dirty`, every answer of the live sessions it was built from still stands (`calls`), and its "sending"
   * minute has not ended: exactly what building it again would give.
   */
  private rowsMemo: RowsMemo | null = null;
  /**
   * Each agent session's latest message id (by its first line's seq), kept as each message is first applied, in
   * the order the sessions first wrote: `latestAgentMessages` and `lastThreadsBySession` read it instead of every
   * message. A re-read builds it again.
   */
  private readonly latestAgentIds = new Map<string, string>();
  /** The first seq of the first message each session wrote: `latestAgentIds` is in this order. */
  private readonly firstWroteSeq = new Map<string, number>();
  /** Each session's first message id (by its first line's seq): one it wrote, or a person's addressed to it. `firstThreadsBySession`. */
  private readonly firstSessionIds = new Map<string, string>();
  /** The `created_at` of each message `firstSessionIds` names, as its latest line says. */
  private readonly firstSessionAt = new Map<string, string>();
  /** The messages a later line addressed to another session: the one their first line named (null for none), which `firstSessionIds` reads. */
  private readonly firstAddressed = new Map<string, string | null>();
  /** Each `latestAgentIds` message as its latest line reads, by session, and the session by message id. */
  private readonly latestAgentHeads = new Map<string, InboxAgentHead>();
  private readonly latestAgentOwners = new Map<string, string>();
  /** A later line of a session's latest message names another author: `latestAgentMessages` reads every message. */
  private latestAgentMoved = false;
  /**
   * Per thread, when the person last did something there that the log holds (acted.ts: a message of theirs, a pick, an
   * action item's mark, a comment, a 👍, a review's ticks), kept as each line is applied: the list row's `acted_at` reads it. A re-read builds it again.
   */
  private readonly personActs = new Map<string, string>();
  /**
   * Per thread, the person's latest send (`personLastSent`) with the `threadVersion` it was read at: a list read with
   * none of the thread's messages changed (no line for it, no re-read) reads it from here, not from the messages.
   */
  /** Per thread, when the person last sent there (`personLastSentAt`) with the `threadVersion` it was read at. */
  private readonly lastSentAts = new Map<string, { version: string; at: string | null }>();
  /** During `buildRows`: the sent comments' words by reply id, null until first needed; undefined outside a build. */
  private rowCommentWords: Map<string, string[]> | null | undefined = undefined;
  /** Per thread, how many message lines were applied to it: `threadVersion`. */
  private readonly threadLines = new Map<string, number>();
  /**
   * A message's row line (`latestPreview`), by record, with what it was worked out from: its questions' states (`asks`).
   * A message line puts a new record, so an entry never outlives the words it read, and a list rebuild reads no body
   * and cleans no prompt again while the states stay the same.
   */
  private readonly previewLines = new WeakMap<InboxMessage, { asks: string; line: ReturnType<typeof inboxRowPreviewParts> }>();
  private readonly now: () => Date;
  readonly handover: InboxHandover = createInboxHandover(this, () => this.now().getTime());
  /** Which Inbox each thread and agent is in, and where a new thread starts. */
  readonly inboxes: InboxPlacement;
  /** Where the records are kept (`store-log/log.ts`). */
  private readonly log: InboxLog;

  private constructor(dataDir: string, now: () => Date, log: InboxLogFactory, limits: InboxThreadCacheLimits) {
    this.dir = inboxDir(dataDir);
    this.now = now;
    this.log = log(this.dir);
    this.inboxes = new InboxPlacement(this.dir, {
      threadsOfSession: (session) => this.threadsOfSession(session),
      activityOf: (threadId) => ((row) => (row ? { open: row.resolved_at === null, at: row.last_at } : null))(this.summaryOf(threadId)?.row),
      openThreadsOf: (projectId) => this.threadsOf(projectId, "all").flatMap((thread) => (thread.resolved_at === null ? [thread.thread_id] : [])),
      continues: (session) => this.cameFrom(session),
      ghostParentOf: (threadId) => this.ghostParentOf(threadId),
      answers: (message) => {
        const asked = message.reply_to && !isInboxNote(message) ? this.messages.get(message.reply_to) : undefined;
        return asked?.author.kind === "agent" ? asked.author : null;
      },
      messagesOf: (threadId) => this.threadMessageIds(threadId).flatMap((id) => this.messages.get(id) ?? []),
      swarmOf: (threadId) => (this.swarmsByThread.get(threadId)?.members ?? []).flatMap((member) => (member.machine ? [] : [member.session.replace(/~\d+$/, "")])),
      farOf: (threadId) => new Map([
        ...[...this.farSessions(threadId)].map(([session, { machine }]) => [session, machine] as const),
        ...(this.swarmsByThread.get(threadId)?.members ?? []).flatMap((member) => (member.machine ? [[member.session.replace(/~\d+$/, ""), member.machine] as const] : [])),
      ]),
      movable: (id) => this.scheduledThread(id) !== null || (this.cards.has(id) && !this.cards.get(id)!.moved_to) || (this.isThreadRoot(id) && !this.ghostParents.has(id)),
      goesWith: (id) => this.goesWith(id),
      settleTags: (threads, from, to) => this.settleTags(threads, from, to),
      left: (inboxes) => this.dropMovedInTags(inboxes),
    });
    this.cache = new InboxThreadCache(
      {
        threadOf: (kind, id) => {
          const entry = this.records.find(kind, id);
          return entry < 0 ? undefined : this.records.threadOf(entry);
        },
        read: (threadId, put) => this.readThread(threadId, put),
        pinned: (threadId) => this.replyDrafts.has(threadId) || (this.unsentAnnotations.get(threadId) ?? 0) > 0,
        leaving: (threadId) => {
          this.countUsageThread(threadId);
          try {
            this.summaryOf(threadId);
          } catch {
            // A record of a shape no summary reads: worked out when a read asks.
          }
        },
      },
      limits,
    );
    this.messages = this.cache.messages;
    this.questionView = this.cache.questions;
    InboxStore.indexClasses ??= inboxIndexClasses(this.indexFields(), [InboxThreadMarks, Counted, InboxKeyIndex]);
  }

  /** The classes a new store's state holds: what a saved index gives back (`saved-index.ts`). */
  private static indexClasses: object[] | null = null;
  /** When the saved index was last written or read, and whether this start read it. */
  private indexSaved: { seq: number; restored: boolean; failed: string | null } = { seq: 0, restored: false, failed: null };
  /** During a start from the saved index: the load's file repairs, written only once that start holds (`commitLoadWrites`). */
  private loadWrites: (() => void)[] | null = null;

  private writeAfterLoad(write: () => void): void {
    if (this.loadWrites) this.loadWrites.push(write);
    else write();
  }

  private commitLoadWrites(): void {
    const writes = this.loadWrites ?? [];
    this.loadWrites = null;
    for (const write of writes) {
      try {
        write();
      } catch {
        // Best effort: the next load prunes it again.
      }
    }
  }

  private indexFields(): Record<string, unknown> {
    const self = this as unknown as Record<string, unknown>;
    const state: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(this)) {
      const value = self[key];
      if (!INDEX_SKIP.has(key) && typeof value !== "function") state[key] = value;
    }
    return state;
  }

  /**
   * Read the store under `dataDir` (created owner-only when missing). `log`: where records are kept; today's JSONL by
   * default. `threadCache`: how many threads' messages stay in memory (`INBOX_THREAD_CACHE_LIMITS` by default).
   * `savedIndex`: start from the saved index when it holds (`saved-index-bun.ts`).
   */
  static open(dataDir: string, options: { now?: () => Date; log?: InboxLogFactory; threadCache?: InboxThreadCacheLimits; savedIndex?: InboxSavedIndex } = {}): InboxStore {
    return InboxStore.openWith(dataDir, options, true);
  }

  /** `full`: also what a start does after the lines (repairs, pins, snoozes, Priority, tags); a store read only to save the index does none of it. */
  private static openWith(dataDir: string, options: { now?: () => Date; log?: InboxLogFactory; threadCache?: InboxThreadCacheLimits; savedIndex?: InboxSavedIndex }, full: boolean): InboxStore {
    const make = () => new InboxStore(dataDir, options.now ?? (() => new Date()), options.log ?? jsonlInboxLog, options.threadCache ?? INBOX_THREAD_CACHE_LIMITS);
    let failed: string | null = null;
    const shape = options.savedIndex?.shape();
    if (options.savedIndex && shape) {
      try {
        const fromIndex = make();
        if (fromIndex.loadFromIndex(full, options.savedIndex, shape)) {
          fromIndex.commitLoadWrites();
          return fromIndex;
        }
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
        try {
          removeInboxIndex(inboxDir(dataDir));
        } catch {
          // The next save writes over it.
        }
      }
    }
    const store = make();
    store.load(full);
    store.indexSaved.failed = failed;
    return store;
  }

  /**
   * Read the store as another process writes it, and write its saved index (the Inbox runs this in a child, so its
   * own loop never carries the work): from the last index and the lines after it when that one holds, else from
   * every line. The index covers each file only as far as this read it. Writes nothing else.
   */
  static saveIndexFromFiles(dataDir: string, index: InboxSavedIndex, options: { now?: () => Date; zstd?: number } = {}): InboxIndexSave {
    const shape = index.shape();
    if (!shape) return { written: false, restored: false, seq: 0, readMs: 0, saveMs: 0, bytes: 0, error: "This build knows no saved index shape." };
    const started = performance.now();
    const store = InboxStore.openWith(dataDir, { now: options.now, log: (dir) => jsonlInboxLog(dir, { readOnly: true }), savedIndex: index }, false);
    const read = Math.round(performance.now() - started);
    const out: InboxIndexSave = { written: false, restored: store.indexSaved.restored, seq: store.seq, readMs: read, saveMs: 0, bytes: 0, error: null };
    const replayed = store.log.replayedTo?.();
    if (!store.log.files || !replayed) return { ...out, error: "This log keeps no saved index." };
    const t = performance.now();
    try {
      const state = serializeInboxIndex(store.indexFields(), InboxStore.indexClasses!, index);
      const files = inboxIndexFiles(store.dir, store.log.files(), replayed);
      out.bytes = writeInboxIndex(store.dir, { version: INBOX_INDEX_VERSION, shape, build: index.writer, seq: store.seq, files, savedAt: store.now().toISOString() }, state, options.zstd);
      out.written = true;
    } catch (err) {
      out.error = err instanceof Error ? err.message : String(err);
    }
    out.saveMs = Math.round(performance.now() - t);
    return out;
  }

  /** Let idle threads' messages leave memory, or every thread's that may go when memory is short (`pressure`). */
  sweepThreads(options: { pressure?: boolean } = {}): number {
    return this.cache.sweep(options);
  }

  // ─────────────────────────── reading ───────────────────────────

  private load(full = true): void {
    this.beginLoad(full);
    this.usageSince = null;
    this.usageCounted = new Set();
    // Threads leave memory during the replay past a wider window, their summaries worked out as they go (`leaving`);
    // the rest are worked out once it ends, so the first list reads none from disk.
    this.cache.replaying(true);
    try {
      const apply = (line: InboxLine, place?: InboxLinePlace) => this.apply(line, place);
      if (!this.log.replay(apply)) {
        this.clearRecords();
        if (this.usageSince !== null) this.messageIndexes.usageDays.countFrom(this.usageSince);
        this.usageCounted = new Set();
        this.log.replay(apply, { sort: true });
      }
      for (const threadId of this.records.threadsWithMessages()) this.countUsageThread(threadId);
      this.usageCounted = null;
      this.endLoad(full);
    } finally {
      this.cache.replaying(false);
      this.usageCounted = null;
    }
  }

  /**
   * Read the saved index and replay only the lines written after it (`saved-index.ts`). False, or a throw, with this
   * store half read, when there is none or it cannot be trusted: the caller reads a new store from the files instead.
   */
  private loadFromIndex(full: boolean, index: InboxSavedIndex, shape: string): boolean {
    if (!this.log.files) return false;
    this.loadWrites = [];
    this.beginLoad(full);
    const saved = readInboxIndex(this.dir, shape);
    if (!saved) return false;
    const files = this.log.files();
    const from = inboxIndexCoverage(this.dir, saved.meta.files, files);
    if (!from) return false;
    let state: Record<string, unknown>;
    try {
      state = deserializeInboxIndex(saved.payload, InboxStore.indexClasses!, index);
    } catch {
      return false;
    }
    const self = this as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(state)) self[key] = value;
    this.seq = Math.max(this.seq, this.log.seqFloor());
    let later = true;
    this.cache.replaying(true);
    try {
      const replayed = this.log.replay(
        (line, place) => {
          if (line.seq <= saved.meta.seq) later = false;
          if (later) this.apply(line, place);
        },
        { from },
      );
      if (!replayed || !later || !this.sameFilesReplayed(saved.meta.files) || !this.indexAgrees()) return false;
      this.endLoad(full);
    } finally {
      this.cache.replaying(false);
    }
    this.indexSaved = { seq: saved.meta.seq, restored: true, failed: null };
    return true;
  }

  /** The replay read the files the index covered, not ones a compaction swap put back after they were checked. */
  private sameFilesReplayed(files: readonly InboxIndexFile[]): boolean {
    const read = this.log.replayedTo?.();
    if (!read) return false;
    for (const file of files) {
      if (file.covered === 0) continue;
      if (read.get(join(this.dir, file.path))?.ino !== file.ino) return false;
    }
    return true;
  }

  /** A few threads' summaries, worked out again from their lines, equal the index's. */
  private indexAgrees(): boolean {
    const threads = [...this.records.threadsWithMessages()];
    const step = Math.max(1, Math.floor(threads.length / 6));
    const picked = new Set<string>();
    for (let i = 0; i < threads.length && picked.size < 6; i += step) picked.add(threads[i]!);
    for (const threadId of threads.slice(-2)) picked.add(threadId);
    for (const threadId of picked) {
      const kept = this.keptFacts.get(threadId);
      if (!kept) continue;
      let fresh: InboxThreadFacts | null;
      try {
        fresh = this.threadFacts(threadId);
      } catch {
        return false;
      }
      // `threadSubject` reads the kept row: the subject is worked out from the lines here.
      if (!fresh || !Bun.deepEquals({ ...kept.row }, { ...fresh.row, subject: displayInboxSubject(this.storedThreadSubject(threadId)) }) || !Bun.deepEquals(kept.decide, fresh.decide) || !Bun.deepEquals(kept.owner, fresh.owner)) return false;
    }
    return true;
  }

  /** The Inbox's child wrote the saved index (`saveIndexFromFiles`), covering the lines to `seq`. */
  noteIndexWritten(seq: number): void {
    this.indexSaved = { ...this.indexSaved, seq: Math.max(this.indexSaved.seq, seq) };
  }

  /**
   * Whether this start read the saved index, how many seqs came after the index it read or its child last wrote, and
   * `failed`: the error that made this start drop the index it was reading and read the files instead.
   */
  indexStatus(): { restored: boolean; seqsSince: number; failed: string | null } {
    return { restored: this.indexSaved.restored, seqsSince: this.seq - this.indexSaved.seq, failed: this.indexSaved.failed };
  }

  private beginLoad(full: boolean): void {
    this.changes += 1;
    if (full) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(this.dir, 0o700);
      } catch {
        // Best effort (Windows, a filesystem without modes).
      }
    }
    this.seq = Math.max(this.seq, this.log.seqFloor());
    this.replyDrafts.clear();
    this.replyDraftRemovals.clear();
    this.replyDraftSentAs.clear();
    this.replyDraftKeys.clear();
    for (const [threadId, { draft, lastKey }] of readInboxReplyDrafts(this.dir)) {
      this.replyDrafts.set(threadId, draft);
      if (lastKey) this.replyDraftKeys.set(threadId, lastKey);
    }
  }

  private endLoad(full: boolean): void {
    this.records.trim();
    if (full) {
      this.repairUnsentAnswers();
      this.loadPins();
      this.loadArtifactPins();
      this.loadSnoozes();
      this.loadPriority();
      this.loadDoneMarks();
      this.loadThreadTags();
    }
    if (Number.isFinite(this.cache.limits.maxThreads) || Number.isFinite(this.cache.limits.maxBytes)) {
      for (const threadId of this.records.threadsWithMessages()) {
        if (this.keptFacts.has(threadId)) continue;
        try {
          this.summaryOf(threadId);
        } catch {
          // A record of a shape no summary reads (an older or broken line): worked out when a read asks, as without limits.
        }
      }
    }
  }

  /**
   * A Send writes its questions' "sent" lines before the reply line. When the
   * reply never landed (the process died, or the append failed), those
   * questions name a reply that does not exist: read them as picked again, so
   * the person can Send them, instead of "already sent" with nothing sent.
   * In memory only; the next pick or Send writes the corrected record.
   */
  private repairUnsentAnswers(replies: Iterable<string> = this.questionsByReply.keys()): void {
    // Only the replies taken back or missing are looked at: their questions' threads are read, no other.
    const named: string[] = [];
    for (const reply of replies) if (this.takenBackIds.has(reply) || this.records.find("message", reply) < 0) named.push(...(this.questionsByReply.get(reply) ?? []));
    for (const id of this.inQuestionOrder(new Set(named))) {
      const record = this.questions.get(id);
      if (!record || record.sent_reply_id === null) continue;
      // A take-back writes the reply's line first, then its answers unsent: a start between the two reads them unsent.
      if (this.takenBackIds.has(record.sent_reply_id)) this.restoreQuestion(this.unsentByTakeBack(record));
      else if (this.records.find("message", record.sent_reply_id) < 0) this.restoreQuestion({ ...record, sent_revision: 0, sent_reply_id: null });
    }
    // Annotations a Send marked before its reply line landed wait again.
    for (const record of this.annotations.values()) {
      if (record.sent_reply_id === null || this.records.find("message", record.sent_reply_id) >= 0) continue;
      this.restoreAnnotation({ ...record, current_sha256: undefined, sent_reply_id: null });
    }
  }

  /** Put a question record back in memory (and in the event log's current view) without writing. */
  private restoreQuestion(record: InboxQuestionRecord): void {
    this.changes += 1;
    const entry = this.records.find("question", record.id);
    const thread = entry >= 0 ? this.records.threadOf(entry) : null;
    if (thread === null) this.strayQuestions.set(record.id, record);
    else {
      // In memory only: its thread stays until a line gives the record back.
      this.cache.use(thread);
      this.cache.set("question", thread, record.id, record, null);
    }
    this.noteQuestionState(record);
    this.factsChanged(this.messageThread(record.message_id));
    this.noteQuestionReplies(record);
    const key = `question:${record.id}`;
    const reader = new InboxLineReader();
    try {
      const line = this.latest.get(key) ?? (entry >= 0 ? this.latestLine(entry, reader) : undefined);
      if (line && line.kind === "question") this.latest.set(key, { ...line, record });
    } finally {
      reader.close();
    }
  }

  /** A question's message, by its id alone. */
  private questionMessage(id: string): string {
    return this.oddQuestionMessages.get(id) ?? questionMessageId(id);
  }

  /** Question ids in the order their first lines came, as a walk of every question meets them. */
  private inQuestionOrder(ids: Iterable<string>): string[] {
    const seqs = new Map<string, number>();
    for (const id of ids) {
      const entry = this.records.find("question", id);
      seqs.set(id, entry < 0 ? Number.POSITIVE_INFINITY : this.records.firstSeqOf(entry));
    }
    return [...seqs.keys()].sort((a, b) => seqs.get(a)! - seqs.get(b)!);
  }

  /** What the indexes over every question say of this one, as its record now reads. */
  private noteQuestionState(record: InboxQuestionRecord): void {
    if (questionMessageId(record.id) !== record.message_id) this.oddQuestionMessages.set(record.id, record.message_id);
    this.noteActionWaiting(record);
    toggle(this.setAsideQuestions, record.id, !!record.set_aside && !record.superseded_by);
    toggle(this.unsentAnswers, record.id, (record.answer !== null || record.action_result != null) && !(record.revision > 0 && record.sent_revision === record.revision));
    toggle(this.answerPictures, record.id, (record.answer?.images?.length ?? 0) > 0);
    toggle(this.blockAnswers, record.id, grillMeTipAnswered(record));
    const picked = inboxHabitAnswered(record) ? Date.parse(record.picked_at ?? "") : Number.NaN;
    if (Number.isFinite(picked)) this.habitAnswers.set(record.id, picked);
    else this.habitAnswers.delete(record.id);
    const told = record.dont_ask?.reply_id;
    if (told) {
      const ids = this.dontAskByReply.get(told);
      if (ids) ids.add(record.id);
      else this.dontAskByReply.set(told, new Set([record.id]));
    }
    toggle(this.cardPictures, record.id, this.cardShowsPicture(record));
  }

  /** A card's answer names a picture of its message (`approvalThreads`): both closed and open readings of it are looked at. */
  private cardShowsPicture(record: InboxQuestionRecord): boolean {
    if (record.kind === "action" || (!record.answered_in_reply && record.answer === null)) return false;
    const shown = this.messageIndexes.pictured.get(record.message_id);
    if (!shown?.refs.length) return false;
    const texts = [false, true].map((closed) => JSON.stringify(toInboxQuestion(record, closed)));
    return shown.refs.some((ref) => texts.some((text) => text.includes(JSON.stringify(ref).slice(1, -1))));
  }

  /** The question's message changed its pictures: whether its card names one, again. */
  private noteCardPicture(id: string): void {
    const record = this.questions.get(id);
    if (record) toggle(this.cardPictures, id, this.cardShowsPicture(record));
  }

  private noteActionWaiting(record: InboxQuestionRecord): void {
    const waits = record.kind === "action" && record.action_result?.by === "person" && !record.action_result.staged && inboxQuestionState(record, false) === "picked";
    if (waits) this.actionsWaiting.add(record.id);
    else this.actionsWaiting.delete(record.id);
    const state = inboxQuestionState(record, false);
    const waiting = state === "open" || (state === "picked" && (record.kind !== "action" || (record.action_result?.by === "person" && record.action_result.staged === true)));
    if (waiting) this.questionsWaiting.add(record.id);
    else this.questionsWaiting.delete(record.id);
    if (state === "open" || state === "picked") this.questionsOpenOrPicked.add(record.id);
    else this.questionsOpenOrPicked.delete(record.id);
  }

  /** Whether a question in the thread may be open or picked (an archive may still close it): a filter before reading the thread. */
  threadMayAsk(threadId: string): boolean {
    if (this.askThreads?.seq !== this.seq || this.askThreads.changes !== this.changes) {
      const threads = new Set<string>();
      for (const id of this.questionsOpenOrPicked) {
        const thread = this.messageThread(this.questionMessage(id));
        if (thread) threads.add(thread);
      }
      this.askThreads = { seq: this.seq, changes: this.changes, threads };
    }
    return this.askThreads.threads.has(threadId);
  }

  /** What is known now of a folder's repo (undefined: not looked up yet), for the links of a decision's card. Never looks. */
  setProjectRepo(known: (root: string) => InboxProjectRepo | null | undefined): void {
    this.projectRepo = known;
  }

  /** A folder's repo is another one than before: the rows of the threads whose cards show it are worked out again. Whether there may be one. */
  repoChanged(root: string): boolean {
    if (!this.rowsMemo) return true;
    const asking = this.rowsMemo.rows.filter((row) => row.decide_key && (this.threadProject(row.thread_id)?.root === root || this.keptFacts.get(row.thread_id)?.decide?.asks.some((ask) => ask.from_project?.root === root)));
    for (const row of asking) this.rowChanged(row.thread_id);
    return asking.length > 0;
  }

  /** Only this thread's row reads what changed: the next `listRows()` works out that one again and keeps the others. */
  private rowChanged(threadId: string): void {
    this.rowsMemo?.dirty.add(threadId);
  }

  private factsChanged(threadId: string | null | undefined): void {
    if (!threadId) return;
    this.rowChanged(threadId);
    this.keptFacts.delete(threadId);
    for (const [item, { reads }] of this.standingItems) if (reads.has(threadId)) this.standingItems.delete(item);
    this.keptHolder.delete(threadId);
    this.keptFarSessions.delete(threadId);
  }

  /**
   * Every message of a thread, read from its latest line by its place in the record directory, as `apply` put it in
   * memory. A line that does not read back as its entry says (another record, another seq) means the directory no
   * longer matches the files: it throws rather than give a wrong record.
   */
  private readThread(threadId: string, put: InboxCachedPut): void {
    const reader = new InboxLineReader();
    try {
      for (const entry of this.records.threadEntries(threadId)) {
        const kind = this.records.kindOf(entry);
        if (kind !== "message" && kind !== "question") continue;
        const place = this.records.placeOf(entry);
        if (!place || this.records.partial(entry)) throw new Error(`Inbox ${kind} in thread ${threadId} has no line to read it back from.`);
        const line = parseInboxLine(reader.read(place));
        if (!line || line.kind !== kind || line.seq !== this.records.latestSeqOf(entry) || this.records.find(kind, line.id) !== entry) {
          throw new Error(`Inbox ${kind} line at ${place.file}:${place.offset} is not the one the record directory names.`);
        }
        if (line.kind === "message") {
          normalizeStoredMessage(line.record);
          put("message", line.id, line.record, place.length);
        } else if (line.kind === "question") put("question", line.id, line.record, place.length);
      }
    } finally {
      reader.close();
    }
  }

  /** The thread a line's record belongs to, for the directory. */
  private threadOfLine(line: InboxLine): string | null {
    switch (line.kind) {
      case "message":
        return line.record.thread_id;
      case "question":
        return this.messageThread(line.record.message_id) ?? null;
      case "annotation":
      case "steps":
      case "thread_pull":
      case "swarm":
        return line.record.thread_id;
      default:
        return null;
    }
  }

  /**
   * One line, replayed in seq order (at start from today's JSONL, and as each write lands). What depends on the
   * order of lines (an archive line, a moved address, a name, a card's last real change, a PR event, a first
   * line's tags) is worked out by `store-log/history.ts`.
   */
  private apply(line: InboxLine, place?: InboxLinePlace): void {
    if (line.kind === "artifact_mark") {
      this.markLines.set(line.id, line);
      this.markCuts = null;
      this.factsChanged(line.record.thread_id);
      this.markLineCount.set(line.record.project_id, (this.markLineCount.get(line.record.project_id) ?? 0) + 1);
      if (line.seq > this.seq) this.seq = line.seq;
      return;
    }
    const storedHead = storedHeadOf(line);
    if (line.kind === "message") normalizeStoredMessage(line.record);
    // Any row may carry a project's or a routine's name. What else a row reads is its own thread's (`factsChanged`), and
    // checklists, PRs, cards and tags are put on it by the server after listRows().
    if (line.kind === "project" || line.kind === "scheduled") this.changes += 1;
    if (line.seq > this.seq) this.seq = line.seq;
    const id = `${line.kind}:${line.id}`;
    if (line.kind === "question") return this.applyQuestionLine(line, place, id);
    if (line.kind !== "message") {
      const previous = this.latest.get(id);
      if (previous && previous.seq > line.seq) return;
      return this.applyRecord(line, place, id, previous, this.threadOfLine(line));
    }
    // A message's record as it was lives in its thread (read back first when evicted), its latest seq in the directory.
    const entry = this.records.find("message", line.id);
    if (entry >= 0 && this.records.latestSeqOf(entry) > line.seq) return;
    const thread = (entry >= 0 ? this.records.threadOf(entry) : null) ?? line.record.thread_id;
    this.cache.use(thread);
    // Nothing the line's apply reads may evict the thread it writes to.
    this.cache.busy(thread, true);
    try {
      const held = entry >= 0 ? this.messages.get(line.id) : undefined;
      this.applyRecord(line, place, id, held && { ...line, record: held }, thread, storedHead);
    } finally {
      this.cache.busy(thread, false);
    }
  }

  /** A question line: its record lives with its thread's messages (read back first when evicted), or with the questions in no thread. */
  private applyQuestionLine(line: Extract<InboxLine, { kind: "question" }>, place: InboxLinePlace | undefined, id: string): void {
    const entry = this.records.find("question", line.id);
    if (entry >= 0 && this.records.latestSeqOf(entry) > line.seq) return;
    const thread = entry >= 0 ? this.records.threadOf(entry) : this.threadOfLine(line);
    if (thread === null) {
      const held = this.strayQuestions.get(line.id);
      inboxNoteSentBefore(this.sentBefore, held, line.record);
      this.strayQuestions.set(line.id, line.record);
      return this.applyRecord(line, place, id, undefined, null);
    }
    this.cache.use(thread);
    this.cache.busy(thread, true);
    try {
      inboxNoteSentBefore(this.sentBefore, entry >= 0 ? this.questionView.get(line.id) : undefined, line.record);
      this.cache.set("question", thread, line.id, line.record, place ? place.length : null);
      this.applyRecord(line, place, id, undefined, thread);
    } finally {
      this.cache.busy(thread, false);
    }
  }

  /**
   * `apply` from where the record's thread is known (and, for a message, in memory). `previous`: the record's latest
   * line before this one (for a message, only its record is read).
   */
  private applyRecord(line: InboxLine, place: InboxLinePlace | undefined, id: string, previous: InboxLine | undefined, thread: string | null, storedHead = 0): void {
    const addsActions = line.kind === "message" && !!(line.record.page_actions as { added?: boolean } | undefined)?.added;
    // Where the cache keeps the record: a line that only adds page actions does not give the record back alone.
    const kept: InboxKept | null = line.kind === "message" ? { thread: thread!, bytes: place && !addsActions ? place.length : null } : null;
    // A message's or a question's latest line is read from its file when asked for (`latestLine`); one that cannot be stays here.
    if ((kept && kept.bytes !== null) || (line.kind === "question" && place && thread !== null)) this.latest.delete(id);
    else this.latest.set(id, line);
    const entry = this.records.put(line, thread, place, addsActions, kept && kept.bytes !== null && line.kind === "message" && line.record.thread_id === thread ? storedHead : 0);
    this.entryKeys[entry] = line.id;
    switch (line.kind) {
      case "message": {
        // A page row's line that adds actions to its earlier ones (recordPageAction): the row in memory has them all.
        const addedActions = addsActions ? line.record.page_actions!.actions : null;
        if (addedActions) line.record = withAddedPageActions(previous?.kind === "message" ? previous.record : undefined, line.record);
        const record = line.record;
        // Its files' bytes are a live record's now: Empty trash no longer needs to hold them for this send.
        releaseInboxSentBlobs([...[...(record.attachments ?? []), ...(record.inline_images ?? [])].map((file) => file.sent_sha256), ...(record.guide ? [record.guide.sha256] : [])]);
        if (record.page_actions) {
          for (const a of addedActions ?? record.page_actions.actions) this.pageActionRows.set(a.id, record.id);
          if (record.page_actions.settled_at || record.taken_back_at) this.openPageRows.delete(record.id);
          else this.openPageRows.add(record.id);
        }
        const prev = previous?.kind === "message" ? previous.record : undefined;
        const archive = archiveSeqAfter(prev?.resolved_at, this.resolvedSeq.get(record.id) ?? null, record, line.seq);
        if (archive === null) this.resolvedSeq.delete(record.id);
        else this.resolvedSeq.set(record.id, archive);
        if (prev?.resolved_at != null && record.resolved_at == null) this.unarchivedSeq.set(record.id, line.seq);
        if (movesAddress(prev, record)) this.readdressed.add(record.id);
        if (prev && prev.to?.session !== record.to?.session && !this.firstAddressed.has(record.id)) this.firstAddressed.set(record.id, prev.to?.session ?? null);
        // A thread the person started routes by name only once an AGENT names it (sendMessage):
        // indexed at that line, in seq order, so later sends with the name join it and a replay
        // routes the same. A name the person typed, or compose's suggestion, never routes another
        // session's send into the person's thread (`personNamed`, for de-duplication only).
        const agentRenamed = agentRenamesHere(prev, record);
        if (agentNamesHere(prev, record) && !agentRenamed) this.indexName(record.project_id, record.thread_name!, record.id);
        // The person renamed it (renameThread): a thread that routes by name (an agent's) routes by the new name
        // too, and keeps answering to every name it had (the index only grows), so an agent's later send with an
        // old name still joins it. A thread that never routed only keeps others from taking the new name.
        if (personRenamesHere(prev, record)) this.indexThreadName(record.project_id, { name: record.thread_name!, routes: this.routedRoots.has(record.id) || record.author.kind === "agent" }, record.id);
        // An agent renamed it (rename_thread): the new name routes only where a reply's naming would have made it
        // route: a thread that routes already, an agent's own, or one the person started that this session may still
        // name (`canNameThread`, judged on the root before this line). Otherwise it is the person's rename's rule: the
        // name only keeps others from taking it, so another session's send never lands in the person's thread.
        if (agentRenamed) {
          const session = record.named_by?.kind === "agent" ? record.named_by.session : null;
          const routes = this.routedRoots.has(record.id) || record.author.kind === "agent" || this.canNameThread(record.id, session);
          this.indexThreadName(record.project_id, { name: record.thread_name!, routes }, record.id);
        }
        const first = this.records.firstSeqOf(entry) === line.seq;
        this.placeMessage(record, line.seq, first, kept!);
        this.messageIndexes.message(prev, record, entry, this.isGhostSay(record), !!prev && this.isGhostSay(prev));
        this.usageLine(prev, record);
        for (const id of this.questionIdsOf(record.id)) this.noteCardPicture(id);
        if (this.questionRefs.has(record.id)) this.usageRefChanged(record);
        this.factsChanged(record.thread_id);
        // The person's 👍 and review ticks are later lines of a message (acted.ts): "Recent activity".
        this.notePersonAct(record.thread_id, personActOfMessageLine(prev, record, line.at));
        if (first) {
          const named = firstLineName(record);
          if (named) this.indexThreadName(record.project_id, named, record.id);
          for (const key of firstLineTagKeys(record)) this.indexTag(key, record.thread_id, line.seq);
        }
        break;
      }
      case "card": {
        // Cards are their own records: nothing here touches routing or the list.
        const { card, heard } = cardAfter(this.cards.get(line.record.id), line.record);
        if (heard) this.cardHeardSeq.set(card.id, line.seq);
        this.cards.set(card.id, card);
        break;
      }
      case "swarm":
        // A thread's swarm (inbox-swarm-types.ts): quiet, as a thread's PRs.
        this.swarmsByThread.set(line.record.thread_id, line.record);
        this.factsChanged(line.record.thread_id);
        break;
      case "thread_pull":
        // A thread's PRs (approval "inbox-pr-binding"): nothing here touches routing, the list's sections, unread or notifications.
        if (isInboxThreadPullRecord(line.record)) {
          const event = pullEventOf(this.pullsById.get(line.record.id), line.record, line.seq);
          this.placeThreadPull(line.record);
          if (event) {
            const events = this.pullEvents.get(line.record.thread_id);
            if (events) events.push(event);
            else this.pullEvents.set(line.record.thread_id, [event]);
          }
        }
        break;
      default:
        this.placeRecord(line);
    }
  }

  /** A message's latest record in memory; `first`: its first line, at `firstSeq` (its place in the thread and the log). */
  private placeMessage(record: InboxMessage, firstSeq: number, first: boolean, kept: InboxKept): void {
    if (record.launch !== undefined || record.scheduled_run || this.launchedRootIds.has(record.id)) this.launchesSeq++;
    this.cache.set("message", kept.thread, record.id, record, kept.bytes);
    this.handover.changed(record);
    if (this.firstSessionAt.has(record.id)) this.firstSessionAt.set(record.id, record.created_at);
    const owner = this.latestAgentOwners.get(record.id);
    if (owner !== undefined) {
      if (isAgentAuthor(record.author) && record.author.session === owner) this.latestAgentHeads.set(owner, agentHead(record));
      else this.latestAgentMoved = true;
    }
    // Tags settle independently, including an agent's words in a ghost thread.
    this.candidateAsked.delete(record.id);
    if ((isPersonAuthor(record.author) && !record.delivery) || record.tags?.some((tag) => !tag.delivery)) {
      this.deliveryCandidates.set(record.id, record);
      const inThread = this.candidatesByThread.get(record.thread_id);
      if (inThread) inThread.add(record.id);
      else this.candidatesByThread.set(record.thread_id, new Set([record.id]));
      const asked = record.reply_to ? this.messages.peek(record.reply_to) : undefined;
      if (asked) this.candidateAsked.set(record.id, asked.author.kind === "agent" ? (asked.author.session ?? null) : null);
      this.deliveryWaits.put(record, record.to ? record.to.session : record.reply_to ? this.candidateAsked.get(record.id) : null);
    } else if (!first) {
      this.deliveryCandidates.delete(record.id);
      this.deliveryWaits.drop(record.id);
      const inThread = this.candidatesByThread.get(record.thread_id);
      if (inThread?.delete(record.id) && inThread.size === 0) this.candidatesByThread.delete(record.thread_id);
    }
    if (record.taken_back_at) this.takenBackIds.add(record.id);
    else if (!first) this.takenBackIds.delete(record.id);
    if (record.tidy?.wake && !record.delivery) this.tidyWakes.add(record.id);
    else if (!first) this.tidyWakes.delete(record.id);
    if (isPersonAuthor(record.author) && !this.ghostParents.has(record.thread_id)) this.indexPersonTags(record);
    this.threadLines.set(record.thread_id, (this.threadLines.get(record.thread_id) ?? 0) + 1);
    if (record.wakes === true && record.author.kind === "agent" && record.author.session) this.wakingSessions.add(record.author.session);
    // A scheduled run's divider is indexed by its routine (`placeScheduledLine`), only its newest run.
    if (record.launch !== undefined && (record.thread_id === record.id || !record.scheduled_run)) this.launchedRootIds.add(record.id);
    if (record.scheduled_run) this.placeScheduledLine(record);
    if (first && record.coordinator_note?.kind === "switch") this.switchNotes.set(record.thread_id, [...(this.switchNotes.get(record.thread_id) ?? []), record.id]);
    if (record.super_event && record.idempotency_key) this.scheduledKeys.set(record.idempotency_key, record.id);
    if (record.thread_id === record.id && shipItOn(record.ship_it)) this.shipItRoots.add(record.id);
    if (record.thread_id === record.id) {
      const roots = this.rootsByProject.get(record.project_id);
      if (roots) roots.add(record.id);
      else this.rootsByProject.set(record.project_id, new Set([record.id]));
    }
    if (!first) return;
    this.records.noteThreadTime(kept.thread, Date.parse(record.created_at));
    this.notePersonAct(record.thread_id, personActOfMessage(record));
    if (isInboxGhostRoot(record) && record.thread_id === record.id) this.ghostParents.set(record.id, record.ghost_of!);
    // A ghost thread's messages are never a session's latest or first thread (the sidebar, routing): only its parent is.
    if (!this.ghostParents.has(record.thread_id)) {
      this.noteAgentMessage(record, firstSeq);
      this.noteFirstSessionMessage(record, firstSeq);
    }
  }

  /** A routine's divider or skip line: the indexes the clock and the launcher read, never the whole thread. */
  private placeScheduledLine(record: InboxMessage): void {
    const run = record.scheduled_run!;
    const runOf = (id: string | undefined) => (id ? (this.messages.get(id)?.scheduled_run?.run ?? 0) : -1);
    if (record.idempotency_key) this.scheduledKeys.set(record.idempotency_key, record.id);
    const lines = this.scheduledLinesOf.get(run.scheduled_id) ?? {};
    if (run.run !== undefined && run.run >= runOf(lines.run)) lines.run = record.id;
    if (run.by === "schedule" && !(lines.due && lines.due >= run.due_at)) lines.due = run.due_at;
    this.scheduledLinesOf.set(run.scheduled_id, lines);
    if (record.launch !== undefined && run.run !== undefined && record.thread_id !== record.id && run.run >= runOf(this.scheduledRunByThread.get(record.thread_id))) {
      this.scheduledRunByThread.set(record.thread_id, record.id);
    }
  }

  /** A record whose latest line is all there is to it: a project, question, annotation, steps or initiative. */
  private placeRecord(line: InboxLine): void {
    switch (line.kind) {
      case "project":
        this.projectsById.set(line.record.id, line.record);
        this.projectsByRoot.set(line.record.root, line.record);
        this.projectLabels = null;
        this.projectGroups = null;
        break;
      case "question": {
        // `apply` put the record in its thread first (or with the questions in no thread), its previous one in `sentBefore`.
        this.noteQuestionState(line.record);
        this.factsChanged(this.messageThread(line.record.message_id));
        this.noteQuestionReplies(line.record);
        this.notePersonAct(this.messageThread(line.record.message_id), personActOfQuestion(line.record));
        const ids = this.messageQuestions.get(line.record.message_id);
        if (ids === undefined) this.messageQuestions.set(line.record.message_id, line.record.id);
        else if (typeof ids === "string") {
          if (ids !== line.record.id) this.messageQuestions.set(line.record.message_id, [ids, line.record.id]);
        } else if (!ids.includes(line.record.id)) ids.push(line.record.id);
        // Named once, read once: the asking message, a sent reply or a replacing message was just written, so its
        // thread is in memory unless the limits let it go since.
        for (const ref of [line.record.message_id, line.record.sent_reply_id, line.record.superseded_by?.message_id]) {
          if (typeof ref !== "string") continue;
          if (ref !== line.record.message_id) {
            const named = this.refQuestions.get(ref);
            if (!named) this.refQuestions.set(ref, [line.record.id]);
            else if (!named.includes(line.record.id)) named.push(line.record.id);
          }
          if (this.questionRefs.has(ref)) continue;
          const message = this.messages.get(ref);
          this.questionRefs.set(ref, message ? usageMessageOf(message) : null);
        }
        if (this.usageQuestionsBuilt) this.usageQuestions.set(line.record.id, usageQuestionOf(line.record, this.usageRefs));
        break;
      }
      case "annotation":
        this.setAnnotation(line.record);
        break;
      case "steps":
        // Steps are their own records: nothing here touches routing, the list, unread or notifications.
        if (isInboxStepsRecord(line.record)) {
          const { corrections, ...list } = line.record as InboxSteps & { corrections?: StepCorrection[] };
          if (Array.isArray(corrections)) this.corrections.set(list.id, corrections.filter((c) => c && typeof c.step === "string" && typeof c.why === "string" && typeof c.by === "string"));
          else this.corrections.delete(list.id);
          this.stepsById.set(list.id, list);
          this.stepsIdOf.set(`${line.record.thread_id}\0${line.record.agent.session}`, line.record.id);
          let ids = this.stepsIdsByThread.get(line.record.thread_id);
          if (!ids) this.stepsIdsByThread.set(line.record.thread_id, (ids = new Set()));
          ids.add(line.record.id);
        }
        break;
      case "scheduled":
        this.scheduledById.set(line.record.id, line.record);
        break;
      case "initiative":
        // The Board's initiatives (approval "board-initiatives"): read by the Board only.
        if (isInboxInitiativeRecord(line.record)) this.initiativesById.set(line.record.id, line.record);
        break;
      default:
        break;
    }
  }

  /**
   * A root's name from its first line (`firstLineName`): an agent's routes; one the person gave (typed, or
   * compose's suggestion) routes nothing and is noted only so no other thread takes the same name.
   */
  private indexThreadName(projectId: string, named: { name: string; routes: boolean }, rootId: string): void {
    if (named.routes) return this.indexName(projectId, named.name, rootId);
    const key = threadNameIndexKey(projectId, named.name);
    const roots = this.personNamed.get(key);
    if (roots) roots.push(rootId);
    else this.personNamed.set(key, [rootId]);
  }

  /**
   * The roots a name routes to (agents' names; the index only grows: a thread
   * the person renamed keeps the names it had and gains the new one), in the
   * order they took the name (by first message across a combined project):
   * one name, one thread, from either folder. The keys stay per folder, so an
   * undo leaves each as it was.
   */
  private rootsNamed(projectId: string, name: string): string[] {
    const key = inboxThreadNameKey(name);
    const group = this.projectGroup(projectId);
    if (group.length === 1) return this.namedThreads.get(`${projectId}\0${key}`) ?? [];
    return group.flatMap((id) => this.namedThreads.get(`${id}\0${key}`) ?? []).sort((a, b) => (this.messageSeq.get(a) ?? 0) - (this.messageSeq.get(b) ?? 0));
  }

  /** Add a root under a thread name; the last one added is the newest of that name. */
  private indexName(projectId: string, name: string, rootId: string): void {
    const key = threadNameIndexKey(projectId, name);
    const roots = this.namedThreads.get(key);
    if (roots) roots.push(rootId);
    else this.namedThreads.set(key, [rootId]);
    this.routedRoots.add(rootId);
  }

  /**
   * The thread a message without reply_to joins, or null for a new thread:
   * with a `name`, the newest OPEN thread of that name in the project (one the
   * person reopened counts). Without a name, always a new thread (the owner,
   * 2026-11-08: joining the session's last unnamed thread put long-lived
   * sessions' news into weeks-old, unrelated threads).
   */
  private routeThread(projectId: string, name: string | null): string | null {
    return name === null ? null : this.newestOpen(projectId, this.rootsNamed(projectId, name));
  }

  /** An archived thread still set to Ship it is its agent's thread: that session's message without reply_to lands there. */
  private archivedShipping(projectId: string, session: string | null | undefined): string | null {
    if (!session) return null;
    // The oldest such thread, as a walk of every message in the log's order found it.
    let found: string | null = null;
    for (const id of this.shipItRoots) {
      const root = this.messages.get(id);
      if (!root || root.resolved_at === null || !shipItOn(root.ship_it) || !this.sameProject(root.project_id, projectId) || !this.isThreadMember(root.id, session)) continue;
      if (found === null || this.messageSeq.get(id)! < this.messageSeq.get(found)!) found = id;
    }
    return found;
  }

  /** The open thread a message with this `thread` name and no reply_to would join in the project, or null. */
  threadRoutedBy(projectId: string, name: unknown): string | null {
    const checked = checkInboxThreadName(name);
    return checked.ok ? this.routeThread(projectId, checked.name) : null;
  }

  /**
   * The newest open thread of `roots` (oldest first): in `projectId`'s own
   * folder when it has one, so a combine never moves a live conversation;
   * else the newest in the rest of a combined project.
   */
  private newestOpen(projectId: string, roots: readonly string[]): string | null {
    const open = roots.filter((rootId) => !this.isResolved(rootId));
    return open.filter((rootId) => this.messages.get(rootId)!.project_id === projectId).at(-1) ?? open.at(-1) ?? null;
  }

  /** The highest seq written: the event-log cursor "now". */
  cursor(): number {
    return this.seq;
  }

  /** The current snapshot of every record changed after `cursor`, in seq order. */
  changesSince(cursor: number): InboxLine[] {
    return [...this.eachChangeSince(cursor)];
  }

  /**
   * `changesSince`, one line at a time, for a reader that sends them as it goes. A record written while the reader
   * waits comes later with its new seq; a re-read (a deletion) meanwhile starts over past the last seq given.
   */
  eachChangeSince(cursor: number): Generator<InboxLine>;
  /** `stored`: a message line whose record is sent as written comes as its JSON text (`InboxStoredMessageLine`), not parsed. */
  eachChangeSince(cursor: number, stored: true): Generator<InboxLine | InboxStoredMessageLine>;
  *eachChangeSince(cursor: number, stored = false): Generator<InboxLine | InboxStoredMessageLine> {
    let reached = cursor;
    let records: InboxRecordDirectory | null = null;
    let epoch = -1;
    let at = 0;
    let ahead: InboxAhead[] = [];
    let aheadFrom = 0;
    let batch = CHANGES_READ_FIRST;
    for (;;) {
      // The directory's put order is the order lines were applied; a compaction or a re-read seeks again past `reached`.
      if (records !== this.records || epoch !== records.orderEpoch()) {
        records = this.records;
        epoch = records.orderEpoch();
        at = records.seek(reached);
        ahead = [];
      }
      if (at >= records.orderLength()) return;
      // A batch of latest lines read at once (no file stays open while the reader waits; small first, so the first
      // lines go out at once, then larger), each checked again when its turn comes: a record written meanwhile comes
      // later with its new seq.
      if (at < aheadFrom || at >= aheadFrom + ahead.length) {
        aheadFrom = at;
        ahead = this.latestLinesAt(records, at, batch, stored);
        batch = Math.min(CHANGES_READ_MAX, batch * 4);
      }
      const { entry, line, failed } = ahead[at - aheadFrom]!;
      at++;
      if (entry < 0 || records.current(at - 1) !== entry) continue;
      // A line that could not be read ends the catch-up just before it: the reader asks again from `reached`.
      if (failed) throw new InboxCatchUpError(reached, records.latestSeqOf(entry), failed);
      if (!line || line.seq <= reached || records.latestSeqOf(entry) !== line.seq) continue;
      reached = line.seq;
      yield line;
    }
  }

  /**
   * The latest lines of the records at `from` and after in the directory's put order, `count` of them at most. Lines
   * held in memory come from there; messages' lines are read from their files in offset order, neighbours in one read.
   */
  private latestLinesAt(records: InboxRecordDirectory, from: number, count: number, stored: boolean): InboxAhead[] {
    const end = Math.min(records.orderLength(), from + count);
    const out: InboxAhead[] = [];
    /** Slots read from files, sorted by file then offset. */
    const wanted: number[] = [];
    for (let at = from; at < end; at++) {
      const entry = records.current(at);
      const fromFile = entry >= 0 && this.fromFile(records, entry);
      out.push({ entry, line: entry < 0 || fromFile ? undefined : this.latest.get(this.entryKey(entry)) });
      if (fromFile) wanted.push(out.length - 1);
    }
    const entryAt = (slot: number) => out[slot]!.entry;
    wanted.sort((a, b) => records.fileOf(entryAt(a)) - records.fileOf(entryAt(b)) || records.offsetOf(entryAt(a)) - records.offsetOf(entryAt(b)));
    for (let i = 0; i < wanted.length; ) {
      const fileId = records.fileOf(entryAt(wanted[i]!));
      let last = i;
      while (last + 1 < wanted.length && records.fileOf(entryAt(wanted[last + 1]!)) === fileId) last++;
      const file = records.fileName(fileId);
      let fd: number | null = null;
      try {
        if (this.readFault?.(file)) throw new Error(`Inbox read of ${file} failed (test).`);
        fd = openSync(file, "r");
        for (let k = i; k <= last; ) {
          const start = records.offsetOf(entryAt(wanted[k]!));
          let stop = start + records.lengthOf(entryAt(wanted[k]!));
          let j = k;
          while (j < last) {
            const next = entryAt(wanted[j + 1]!);
            const offset = records.offsetOf(next);
            if (offset - stop > CHANGES_READ_GAP || offset + records.lengthOf(next) - start > CHANGES_READ_SPAN) break;
            stop = Math.max(stop, offset + records.lengthOf(next));
            j++;
          }
          const bytes = readInto(fd, start, stop - start);
          for (let m = k; m <= j; m++) {
            const slot = wanted[m]!;
            const entry = entryAt(slot);
            const at = records.offsetOf(entry) - start;
            const length = records.lengthOf(entry);
            const head = stored ? records.storedHead(entry) : 0;
            out[slot]!.line =
              (head > 0 && this.storedMessageLine(bytes, at, at + length, entry, head)) ||
              this.checkedLine(bytes.toString("utf8", at, at + length), entry, file, records.offsetOf(entry));
          }
          k = j + 1;
        }
      } catch (error) {
        for (let k = i; k <= last; k++) if (!out[wanted[k]!]!.line) out[wanted[k]!]!.failed = error;
      } finally {
        if (fd !== null) closeSync(fd);
      }
      i = last + 1;
    }
    return out;
  }

  /**
   * A message's latest line with its record's bytes as written (copied out of `bytes`), checked where the store writes
   * its seq, id and record; null when the line is not laid out that way.
   */
  private storedMessageLine(bytes: Buffer, start: number, stop: number, entry: number, head: number): InboxStoredMessageLine | null {
    let end = stop - 1;
    while (end > start + head && bytes[end] !== 125) {
      if (bytes[end]! > 32) return null;
      end--;
    }
    if (end <= start + head) return null;
    const seq = this.records.latestSeqOf(entry);
    const id = this.entryKeys[entry]!;
    if (!bytesHold(bytes, start, `{"v":${INBOX_RECORD_VERSION},"seq":${seq},"at":"`) || !bytesHold(bytes, start + head - id.length - 19, `","id":"${id}","record":`)) return null;
    const thread = this.records.threadOf(entry);
    if (thread === null) return null;
    return { kind: "message", seq, id, thread, first: seq === this.messageSeq.get(id), json: Buffer.from(bytes.subarray(start + head, end)) };
  }

  /** The `latest` key of a directory entry. */
  private entryKey(entry: number): string {
    return `${this.records.kindOf(entry)}:${this.entryKeys[entry]}`;
  }

  /** A thread's message ids, oldest first line first. */
  private memberIds(threadId: string): string[] {
    return this.records.threadMessageEntries(threadId).map((entry) => this.entryKeys[entry]!);
  }

  /** `memberIds`, or the thread's own id when it has no message. */
  private memberIdsOr(threadId: string): string[] {
    const ids = this.memberIds(threadId);
    return ids.length > 0 ? ids : [threadId];
  }

  /** Whether a record's latest line is read from its file: a message's or a question's held nowhere else (`latest`). */
  private fromFile(records: InboxRecordDirectory, entry: number): boolean {
    const kind = records.kindOf(entry);
    if (kind === "message") return !records.partial(entry) && records.fileOf(entry) >= 0;
    return kind === "question" && records.fileOf(entry) >= 0 && !this.latest.has(`question:${this.entryKeys[entry]}`);
  }

  /** A message's or question's latest line as read from its file, checked against its directory entry. */
  private checkedLine(text: string, entry: number, file: string, offset: number): InboxLine {
    const read = parseInboxLine(text);
    const kind = this.records.kindOf(entry);
    if (!read || read.kind !== kind || read.seq !== this.records.latestSeqOf(entry) || this.entryKeys[entry] !== read.id) {
      throw new Error(`Inbox ${kind} line at ${file}:${offset} is not the one the record directory names.`);
    }
    if (read.kind === "message") normalizeStoredMessage(read.record);
    return read;
  }

  /** A record's latest line: in memory, or for a message or question, read from its place in its file. */
  private latestLine(entry: number, reader: InboxLineReader): InboxLine | undefined {
    const line = this.latest.get(this.entryKey(entry));
    const kind = this.records.kindOf(entry);
    if (line || (kind !== "message" && kind !== "question")) return line;
    const place = this.records.placeOf(entry);
    return place ? this.checkedLine(reader.read(place), entry, place.file, place.offset) : undefined;
  }

  /**
   * Counts the store's deletions. Lines are told to subscribers; a deletion
   * is not, so a reader that keeps a derived view (the search index) compares
   * this number instead.
   */
  reloadCount(): number {
    return this.reloads + this.forgets;
  }

  /**
   * Changes whenever one of the thread's messages does (a message line for it, or a re-read): what is derived
   * from its messages alone (`imageCaptureGaps`) is the same while this is.
   */
  threadVersion(threadId: string): string {
    return `${this.reloads}.${this.threadLines.get(threadId) ?? 0}`;
  }

  /** The root id of every thread of `inbox`, in the order the threads began. */
  threadIds(inbox: InboxScope): string[] {
    const out: string[] = [];
    for (const threadId of this.records.threadsWithMessages()) if (this.messageThread(threadId) === threadId && this.inboxes.holds(inbox, threadId)) out.push(threadId);
    return out;
  }

  /** A thread's message ids in seq order. */
  threadMessageIds(threadId: string): readonly string[] {
    return this.memberIds(threadId);
  }

  subscribe(listener: InboxListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The pins changed (pinned, unpinned, reordered, or a deleted thread left them): no store line is written. */
  onPinsChange(listener: () => void): () => void {
    this.pinListeners.add(listener);
    return () => this.pinListeners.delete(listener);
  }

  /** A thread or project was deleted: whatever runs for a thread that is gone can stop. */
  onDeletion(listener: () => void): () => void {
    this.deletionListeners.add(listener);
    return () => this.deletionListeners.delete(listener);
  }

  private pinsChanged(): void {
    for (const listener of this.pinListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  /**
   * Read pins.json and keep the pins of threads that exist. Pruning happens
   * here, on load, rather than when a thread is deleted, because the delete
   * paths (deleteThread, deleteProject) end in a full reload, and because an
   * Inbox that predates pins may have deleted a pinned thread while this file
   * sat on disk: every load is where a pin can outlive its thread, so every
   * load drops it and writes the file back. Called at the end of every load.
   */
  private loadPins(): void {
    const before = this.pinList;
    const read = readInboxPins(this.dir);
    const kept = read.filter((pin) => this.isThreadRoot(pin.thread_id));
    this.pinList = kept;
    if (kept.length !== read.length) {
      this.writeAfterLoad(() => {
        try {
          writeInboxPins(this.dir, kept);
        } catch {
          // Best effort: the next load prunes it again.
        }
      });
    }
    // A reload that dropped a pin the window still draws: tell it.
    if (before.some((pin) => !kept.some((k) => k.thread_id === pin.thread_id))) this.pinsChanged();
  }

  isThreadRoot(threadId: string): boolean {
    return this.messageThread(threadId) === threadId;
  }

  /** The pinned threads, in pin order (the sidebar's order). */
  pins(): readonly InboxPin[] {
    return this.pinList;
  }

  private commitPins(next: InboxPin[]): readonly InboxPin[] {
    const same = next.length === this.pinList.length && next.every((pin, i) => pin.thread_id === this.pinList[i]!.thread_id && pin.pinned_at === this.pinList[i]!.pinned_at);
    if (same) return this.pinList;
    writeInboxPins(this.dir, next);
    this.pinList = next;
    this.pinsChanged();
    return next;
  }

  /**
   * Pin a thread (at the bottom) or unpin it. Any thread may be pinned, an
   * archived one too, with no limit. Pinning a pinned thread, or unpinning one
   * that is not, changes nothing. Writes no store line.
   */
  setPinned(threadId: string, pinned: boolean): readonly InboxPin[] {
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const has = this.pinList.some((pin) => pin.thread_id === threadId);
    if (has === pinned) return this.pinList;
    return this.commitPins(pinned ? [...this.pinList, { thread_id: threadId, pinned_at: this.now().toISOString() }] : this.pinList.filter((pin) => pin.thread_id !== threadId));
  }

  /**
   * Put the pins in an order (Move up, Move down): a permutation of the
   * threads pinned NOW. The threads `order` names that are pinned come first,
   * in that order, then every other pin in its place, so a window that has
   * not seen another tab's pin never drops it. A named thread that is not
   * pinned (another tab unpinned it, or it no longer exists) is skipped: an
   * order never pins and never unpins.
   */
  orderPins(value: unknown): readonly InboxPin[] {
    const order = checkInboxPinOrder(value);
    const byId = new Map(this.pinList.map((pin) => [pin.thread_id, pin]));
    const named: InboxPin[] = [];
    for (const id of order) {
      const pin = byId.get(id);
      if (pin) named.push(pin);
    }
    const namedIds = new Set(named.map((pin) => pin.thread_id));
    return this.commitPins([...named, ...this.pinList.filter((pin) => !namedIds.has(pin.thread_id))]);
  }

  /**
   * Unpin's Undo: pin exactly one thread again at `index` (clamped to the
   * pins as they are now) with the `pinned_at` it had. A thread that is
   * pinned again already (another tab) keeps its place; one that no longer
   * exists is refused (`thread_not_found`).
   */
  restorePin(value: unknown): readonly InboxPin[] {
    const restore = checkInboxPinRestore(value);
    if (!this.isThreadRoot(restore.thread_id)) throw new InboxError("thread_not_found", `No thread ${restore.thread_id}.`);
    if (this.pinList.some((pin) => pin.thread_id === restore.thread_id)) return this.pinList;
    const next = [...this.pinList];
    next.splice(Math.min(restore.index, next.length), 0, { thread_id: restore.thread_id, pinned_at: restore.pinned_at });
    return this.commitPins(next);
  }

  // ─────────────────────────── artifact pins ───────────────────────────

  /** The pinned artifacts changed (pinned, unpinned, or a deleted thread or file left them): no store line is written. */
  onArtifactPinsChange(listener: () => void): () => void {
    this.artifactPinListeners.add(listener);
    return () => this.artifactPinListeners.delete(listener);
  }

  private artifactPinsChanged(): void {
    for (const listener of this.artifactPinListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  /** False when the thread has no artifact for certain (`threadArtifactRefs` is empty): no message is read. */
  threadMayHoldArtifacts(threadId: string): boolean {
    return (this.messageIndexes.threadMarks.get(threadId)?.artifacts ?? 0) > 0;
  }

  /** False when the thread has no look for certain (looks.ts `threadLooks`); `merged`: its pull requests' work landed. */
  threadMayHoldLooks(threadId: string, merged: boolean): boolean {
    const marks = this.messageIndexes.threadMarks.get(threadId);
    return !!marks && (marks.lookCounts > 0 || (merged && marks.lookShows > 0));
  }

  /** False when no agent message of the thread carries a review card (inbox-reviews.ts). */
  threadMayHoldReview(threadId: string): boolean {
    return (this.messageIndexes.threadMarks.get(threadId)?.reviews ?? 0) > 0;
  }

  /** Whether the thread holds a permission prompt's message (an agent message from a `perm:` session): no message is read. */
  threadHasPermissionAsks(threadId: string): boolean {
    return (this.messageIndexes.threadMarks.get(threadId)?.permissionAsks ?? 0) > 0;
  }

  /** Whether a message of the thread has a picture among its files. */
  threadHasImages(threadId: string): boolean {
    return (this.messageIndexes.threadMarks.get(threadId)?.images ?? 0) > 0;
  }

  /** The thread's last message's `created_at` as `Date.parse` reads it (NaN for none). */
  threadLastAt(threadId: string): number {
    const at = this.messageIndexes.threadMarks.get(threadId)?.lastAt;
    if (at !== null && at !== undefined) return at;
    const ids = this.threadMessageIds(threadId);
    return Date.parse(this.messages.get(ids[ids.length - 1] ?? threadId)?.created_at ?? "");
  }

  /** The thread's first agent message's `created_at` as `Date.parse` reads it, or null when no agent wrote in it. */
  threadFirstAgentAt(threadId: string): number | null {
    const at = this.messageIndexes.threadMarks.get(threadId)?.firstAgentAt;
    if (at === undefined) return null;
    if (at !== null) return at;
    for (const id of this.threadMessageIds(threadId)) {
      const message = this.messages.get(id);
      if (message?.author.kind === "agent") return Date.parse(message.created_at);
    }
    return null;
  }

  /** The agent hosts that started a thread (a root's author). */
  rootAgentHosts(): string[] {
    return [...this.messageIndexes.rootAgentHosts.keys()];
  }

  /** Per agent host, the newest `created_at` of its messages in `threadIds`' threads, taken back or not. */
  agentHostsLastAt(): ReadonlyMap<string, string> {
    const threads = this.threadIds("all");
    // The index counts every message: a message whose thread has no root of its own is read past only by the walk.
    if (this.messageIndexes.agentHostsLastAtExact && threads.length === this.records.messageThreadCount()) return this.messageIndexes.agentHostsLastAt;
    const out = new Map<string, string>();
    for (const threadId of threads) {
      for (const id of this.threadMessageIds(threadId)) {
        const message = this.messages.get(id);
        const author = message?.author;
        if (author?.kind !== "agent" || !author.host || typeof message!.created_at !== "string") continue;
        const at = out.get(author.host);
        if (at === undefined || message!.created_at > at) out.set(author.host, message!.created_at);
      }
    }
    return out;
  }

  /**
   * A thread's artifacts in reading order, keyed as the window keys them
   * (inboxThreadArtifactRefs): what a pin may name, and what the Wall lists.
   * The note carrying a 👍 is left out, as the thread the window reads leaves it out.
   */
  threadArtifactRefs(threadId: string): InboxArtifactRef<InboxMessage>[] {
    return inboxThreadArtifactRefs(this.threadMessages(threadId).filter((m) => !isUnlistedNote(m)), this.artifactCuts().get(threadId));
  }

  /** Per thread, the sends a trash ended (the marks' `cut`): a later send of the same file is a new artifact. */
  private artifactCuts(): Map<string, Set<string>> {
    if (this.markCuts) return this.markCuts;
    this.markCuts = new Map();
    for (const { record } of this.markLines.values()) {
      if (!record.cut) continue;
      const cuts = this.markCuts.get(record.thread_id) ?? new Set<string>();
      cuts.add(record.cut);
      this.markCuts.set(record.thread_id, cuts);
    }
    return this.markCuts;
  }
  private markCuts: Map<string, Set<string>> | null = null;

  /**
   * Read artifact-pins.json and keep the pins whose thread and artifact still
   * exist (a deleted thread or project ends in a reload, so every load is
   * where a pin can outlive its artifact). Called at the end of every load.
   */
  private loadArtifactPins(): void {
    const before = this.artifactPinList;
    const read = readInboxArtifactPins(this.dir);
    const kept = this.keyedArtifactPins(read, null);
    this.artifactPinList = kept;
    if (kept.length !== read.length || kept.some((pin, index) => pin !== read[index])) {
      this.writeAfterLoad(() => {
        try {
          writeInboxArtifactPins(this.dir, kept);
        } catch {
          // Best effort: the next load prunes it again.
        }
      });
    }
    if (before.some((pin) => !kept.some((k) => k.key === pin.key))) this.artifactPinsChanged();
  }

  /**
   * A thread's artifacts by every id a pin may name: each key, an attached twin's id folded into it (`also`), and a
   * diagram's earlier and later sends (`revisionKeys`), which share its first send's key.
   */
  private artifactKeysOf(threadId: string): Map<string, string> {
    const keys = new Map<string, string>();
    for (const ref of this.threadArtifactRefs(threadId)) {
      keys.set(ref.key, ref.key);
      for (const id of ref.also) if (!keys.has(id)) keys.set(id, ref.key);
      for (const id of ref.revisionKeys ?? []) keys.set(id, ref.key);
    }
    return keys;
  }

  /**
   * The pins under each artifact's key now: a film or picture pinned while only its attached copy was an artifact
   * keeps its pin once a read captured the copy its text shows (the two fold into one artifact under the shown
   * record's id). Each artifact once. `only` null (a load): every thread, and a pin whose thread or artifact is gone is
   * dropped; a thread id: that thread's pins moved, nothing dropped.
   */
  private keyedArtifactPins(pins: readonly InboxArtifactPin[], only: string | null): InboxArtifactPin[] {
    const keysOf = new Map<string, Map<string, string>>();
    const seen = new Set<string>();
    const out: InboxArtifactPin[] = [];
    for (const pin of pins) {
      const mine = only === null || pin.thread_id === only;
      if (only === null && !this.isThreadRoot(pin.thread_id)) continue;
      let keys = mine ? keysOf.get(pin.thread_id) : undefined;
      if (mine && !keys) keysOf.set(pin.thread_id, (keys = this.artifactKeysOf(pin.thread_id)));
      const key = keys?.get(pin.key) ?? (only === null ? undefined : pin.key);
      if (key === undefined || seen.has(key)) continue;
      seen.add(key);
      out.push(key === pin.key ? pin : { ...pin, key });
    }
    return out;
  }

  /** After a capture added shown records to a thread: its pins under an attached twin's id move to the shown record's. */
  private rekeyArtifactPins(threadId: string): void {
    const before = this.artifactPinList;
    if (!before.some((pin) => pin.thread_id === threadId)) return;
    const next = this.keyedArtifactPins(before, threadId);
    if (next.length === before.length && next.every((pin, index) => pin === before[index])) return;
    try {
      writeInboxArtifactPins(this.dir, next);
    } catch {
      // Best effort: the next load moves it again.
    }
    this.artifactPinList = next;
    this.artifactPinsChanged();
  }

  /** Every pinned artifact, in pin order (the oldest pin first). */
  artifactPins(): readonly InboxArtifactPin[] {
    return this.artifactPinList;
  }

  /** One thread's pinned artifacts, the newest pin first: the order of the thread grid's Pinned group. */
  threadArtifactPins(threadId: string): InboxArtifactPin[] {
    return this.artifactPinList.filter((pin) => pin.thread_id === threadId).reverse();
  }

  /**
   * Pin an artifact of a thread, or unpin it. `key` is the artifact's key
   * (an attachment id, `guide:<message id>` or `html:<message id>:<hash>`) and must be one of the
   * thread's artifacts (an attached record folded into the shown copy of the
   * same file names that artifact: the pin is kept under its key). Pinning a
   * pinned artifact, or unpinning one that is not, changes nothing. Writes no store line.
   */
  setArtifactPinned(threadId: string, key: unknown, pinned: boolean): readonly InboxArtifactPin[] {
    if (!isInboxArtifactKey(key)) throw new InboxError("validation_error", "key: an attachment id (att_), guide:<message id> or html:<message id>:<hash>.", { field: "key" });
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    // An attached twin's id (a window that read the thread before its shown copy was captured), or a diagram's later
    // send, names the one artifact.
    const known = this.artifactKeysOf(threadId).get(key);
    const named = known ?? key;
    const has = this.artifactPinList.some((pin) => pin.key === named || pin.key === key);
    if (has === pinned) return this.artifactPinList;
    if (pinned && known === undefined) {
      throw new InboxError("artifact_not_found", `No artifact ${key} in thread ${threadId}.`);
    }
    const next = pinned
      ? [...this.artifactPinList, { key: named, thread_id: threadId, pinned_at: this.now().toISOString() }]
      : this.artifactPinList.filter((pin) => pin.key !== named && pin.key !== key);
    writeInboxArtifactPins(this.dir, next);
    this.artifactPinList = next;
    this.artifactPinsChanged();
    return next;
  }

  /** The snoozes changed (set, ended, or a deleted thread left them): no store line is written. */
  onSnoozesChange(listener: () => void): () => void {
    this.snoozeListeners.add(listener);
    return () => this.snoozeListeners.delete(listener);
  }

  private snoozesChanged(): void {
    for (const listener of this.snoozeListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  /** Read snoozes.json and keep the snoozes of threads that exist (the same load-time pruning as `loadPins`). */
  private loadSnoozes(): void {
    const before = this.snoozeList;
    const read = readInboxSnoozes(this.dir);
    const kept = read.snoozes.filter((snooze) => this.isThreadRoot(snooze.thread_id));
    const back = new Map([...read.back].filter(([threadId]) => this.isThreadRoot(threadId)));
    this.snoozeList = kept;
    this.snoozeBackAt = back;
    if (kept.length !== read.snoozes.length || back.size !== read.back.size) {
      this.writeAfterLoad(() => {
        try {
          writeInboxSnoozes(this.dir, kept, back);
        } catch {
          // Best effort: the next load prunes it again.
        }
      });
    }
    if (before.some((snooze) => !kept.some((k) => k.thread_id === snooze.thread_id))) this.snoozesChanged();
  }

  /** Every snooze on this Inbox, a return not read yet included. */
  snoozes(): readonly InboxSnooze[] {
    return this.snoozeList;
  }

  /** The threads snoozed now, by this store's clock (a return is not one). */
  snoozedThreads(): Set<string> {
    const now = this.now();
    return new Set(this.snoozeList.filter((entry) => inboxSnoozeRunning(entry.until, now)).map((entry) => entry.thread_id));
  }

  /** When each thread whose snooze is over came back: the list places it by that, read or not. */
  snoozeBacks(): InboxSnoozeBacks {
    return this.snoozeBackAt;
  }

  private commitSnoozes(next: InboxSnooze[], back: InboxSnoozeBacks = this.snoozeBackAt): void {
    // Written in since, a thread is placed by that.
    const standing = new Map([...back].filter(([threadId, at]) => (this.listRow(threadId)?.last_at ?? "") < at));
    writeInboxSnoozes(this.dir, next, standing);
    this.snoozeList = next;
    this.snoozeBackAt = standing;
    this.snoozesChanged();
  }

  /**
   * Snooze a thread until `until`, or move a snooze it has. `at` keeps an
   * earlier snooze's own time (Undo). An archived thread refuses: it has
   * nowhere to come back to. Writes no store line.
   */
  setSnooze(threadId: string, until: unknown, at?: unknown): InboxSnooze {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    if (root.resolved_at !== null && !this.agentAfterArchive(threadId)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    refuseInboxSnoozeUntil(until, this.now());
    const now = this.now();
    // `at` (Undo's earlier snooze) is a real ISO time, not after now; stored normalized like `until`.
    if (at !== undefined && (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(at) || Number.isNaN(Date.parse(at)) || Date.parse(at) > now.getTime())) {
      throw new InboxError("validation_error", "at: an ISO time, not after now.", { field: "at" });
    }
    const snooze: InboxSnooze = { thread_id: threadId, until: new Date(until as string).toISOString(), at: at === undefined ? now.toISOString() : new Date(at as string).toISOString() };
    // Over a return not read yet: Undo puts the thread back where that return had it.
    const lapsed = this.snoozeList.find((entry) => entry.thread_id === threadId && !inboxSnoozeRunning(entry.until, now));
    this.commitSnoozes([...this.snoozeList.filter((entry) => entry.thread_id !== threadId), snooze], lapsed && new Map(this.snoozeBackAt).set(threadId, lapsed.until));
    return snooze;
  }

  /**
   * A snooze write a linked machine held for this one. Its time can pass on the way, and then it is not refused: the
   * person wanted the thread back by then. A snooze still running here returns now, as if the write had landed in
   * time (its mark included). A return not read yet keeps its own mark. Null: the thread is not snoozed now.
   */
  setHeldSnooze(threadId: string, until: unknown, at?: unknown): InboxSnooze | null {
    if (inboxSnoozeRefusal(until, this.now()) !== "past") return this.setSnooze(threadId, until, at);
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const running = this.snoozeList.find((entry) => entry.thread_id === threadId && inboxSnoozeRunning(entry.until, this.now()));
    if (running) this.commitSnoozes([...this.snoozeList.filter((entry) => entry.thread_id !== threadId), { ...running, until: new Date(until as string).toISOString() }]);
    return null;
  }

  /** Unsnooze: the snooze ends, and with it a return's mark. A thread with none changes nothing. `undo`: as if it was never snoozed. */
  clearSnooze(threadId: string, undo = false): void {
    this.dropSnooze(threadId, undo ? null : this.now().toISOString());
  }

  /** `cameBack`: when a snooze still running ends so; null, it did not come back. One past its time came back then, unless `reopened`. */
  private dropSnooze(threadId: string, cameBack: string | null, reopened = false): void {
    const snooze = this.snoozeList.find((entry) => entry.thread_id === threadId);
    if (!snooze) return;
    const at = inboxSnoozeRunning(snooze.until, this.now()) ? cameBack : reopened ? null : snooze.until;
    this.commitSnoozes(this.snoozeList.filter((entry) => entry !== snooze), at === null ? undefined : new Map(this.snoozeBackAt).set(threadId, at));
  }

  /**
   * The person acted on the thread, so its snooze is over: their reply, Mark
   * read, Archive. The act already stands, so a file that cannot be written
   * never fails it; the snooze then runs out by itself.
   */
  endSnooze(threadId: string, reopened = false): void {
    try {
      this.dropSnooze(threadId, null, reopened);
    } catch {
      // See above.
    }
  }

  /**
   * Past its time, the entry goes: a look took the return, or an archived thread
   * was reopened, which brings it back for that reason and not as a return, so
   * no clock and no "Back from snooze". A snooze still running stays.
   */
  private endLapsedSnooze(threadId: string, reopened = false): void {
    const snooze = this.snoozeList.find((entry) => entry.thread_id === threadId);
    if (snooze && !inboxSnoozeRunning(snooze.until, this.now())) this.endSnooze(threadId, reopened);
  }

  // ─────────────────────────── priority ───────────────────────────

  /** The ranking changed (an item, the person's Add or Remove, an Undo, or a deleted thread left the file): no store line is written. */
  onPriorityChange(listener: () => void): () => void {
    this.priorityListeners.add(listener);
    return () => this.priorityListeners.delete(listener);
  }

  private priorityChanged(): void {
    for (const listener of this.priorityListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  /** Read priority.json and keep the entries of threads that exist (the same load-time pruning as `loadPins`). */
  private loadPriority(): void {
    const before = this.priorityState;
    const read = readInboxPriority(this.dir);
    const known = <E extends { thread_id: string }>(list: readonly E[]) => list.filter((e) => this.isThreadRoot(e.thread_id));
    const kept: InboxPriorityState = { threads: known(read.threads), off: known(read.off), items: known(read.items), added: known(read.added) };
    this.priorityState = kept;
    this.standingItems.clear();
    if (kept.threads.length !== read.threads.length || kept.off.length !== read.off.length || kept.items.length !== read.items.length || kept.added.length !== read.added.length) {
      this.writeAfterLoad(() => {
        try {
          writeInboxPriority(this.dir, kept);
        } catch {
          // Best effort: the next load prunes it again.
        }
      });
    }
    const gone = (list: readonly { thread_id: string }[], now: readonly { thread_id: string }[]) => list.some((e) => !now.some((k) => k.thread_id === e.thread_id));
    if (gone(before.threads, kept.threads) || gone(before.off, kept.off) || gone(before.items, kept.items) || gone(before.added, kept.added)) this.priorityChanged();
  }

  /** The marks (`threads`, kept as they are), what the person took out (`off`) and `added`, and the agents' items. */
  priorities(): Readonly<InboxPriorityState> {
    return this.priorityState;
  }

  private priorityBefore(threadId: string): InboxPriorityBefore {
    const { added, off } = this.priorityState;
    return { at: added.find((e) => e.thread_id === threadId)?.at ?? null, off_at: off.find((e) => e.thread_id === threadId)?.at ?? null };
  }

  private commitPerson(threadId: string, next: InboxPriorityBefore): void {
    const was = this.priorityBefore(threadId);
    if (was.at === next.at && was.off_at === next.off_at) return;
    const put = (list: readonly InboxPriorityEntry[], at: string | null) => [...list.filter((e) => e.thread_id !== threadId), ...(at === null ? [] : [{ thread_id: threadId, at }])];
    const state: InboxPriorityState = { ...this.priorityState, off: put(this.priorityState.off, next.off_at), added: put(this.priorityState.added, next.at) };
    writeInboxPriority(this.dir, state);
    this.priorityState = state;
    for (const item of this.standingItems.keys()) if (item.thread_id === threadId) this.standingItems.delete(item);
    this.priorityChanged();
  }

  // The Priority ranking: agents' items. Whether an item still stands is worked out from the
  // log at each read, so an answer (or its Undo) moves it without a write.

  /** The question still waiting that `ref` (`<message id>/<key>`) names, or the one that replaced it; null when it is settled. `reads` gets each thread it looked in. */
  private waitingQuestion(ref: string, reads: Set<string>): InboxQuestion | null {
    const seen = new Set<string>();
    for (let at: string | null = ref; at !== null && !seen.has(at); ) {
      seen.add(at);
      const [message, key]: string[] = at.split("/");
      reads.add(this.messageThread(message!) ?? message!);
      const question: InboxQuestion | undefined = this.questionsOf(message!).find((q) => q.key === key);
      if (!question) return null;
      if (inboxQuestionWaitsForList(question)) return question;
      const next: InboxSupersededBy | null = question.superseded_by;
      at = next?.key ? `${next.message_id}/${next.key}` : null;
    }
    return null;
  }

  /** When the person added the thread to Priority; null once they took it out or it was archived since. */
  private personAdded(threadId: string): string | null {
    const list = this.priorityState.added;
    if (this.addedMemo?.list !== list) this.addedMemo = { list, at: new Map(list.map((e) => [e.thread_id, e.at])) };
    const at = this.addedMemo.at.get(threadId);
    if (at === undefined) return null;
    const archived = this.summaryOf(threadId)?.row.resolved_at ?? null;
    return archived !== null && archived >= at ? null : at;
  }

  private threadClosed(root: InboxMessage): boolean {
    return root.resolved_at !== null && !this.agentAfterArchive(root.id);
  }

  /** Whether something an item says it blocks still waits: unknown names and other computers' ids do. */
  private stillBlocked(ref: string, reads: Set<string>): boolean {
    const [id, key] = ref.split("/");
    reads.add(this.messageThread(id!) ?? id!);
    const message = this.messages.get(id!);
    if (!message) return true;
    if (key) return !this.questionsOf(message.id).some((q) => q.key === key) || this.waitingQuestion(ref, reads) !== null;
    const root = this.messages.get(message.thread_id);
    return !root || !this.threadClosed(root);
  }

  /** What of an item still stands, or null when it has left the ranking: worked out once, until a line touches a thread it read (`factsChanged`). */
  private standingItem(item: InboxPriorityItem): StandingItem | null {
    const kept = this.standingItems.get(item);
    if (kept) return kept.standing;
    const reads = new Set([item.thread_id]);
    const standing = this.standingNow(item, reads);
    this.standingItems.set(item, { standing, reads });
    return standing;
  }

  private standingNow(item: InboxPriorityItem, reads: Set<string>): StandingItem | null {
    const root = this.messages.get(item.thread_id);
    if (!root || this.threadClosed(root)) return null;
    const holds: string[] = [];
    // Ranked with nothing waiting, on a thread the person added: it stands as long as that add does, and not under a later one.
    const added = item.waits.length === 0 ? this.personAdded(item.thread_id) : null;
    let newest: string | null = added !== null && item.at >= added ? item.at : null;
    for (const ref of item.waits) {
      const question = ref.includes("/") ? this.waitingQuestion(ref, reads) : null;
      const message = this.messages.get(question?.message_id ?? ref);
      if (!message || message.taken_back_at) continue;
      if (!question && (this.personAnsweredSince(item.thread_id, message.created_at) || (root.person_read_seq ?? 0) > (this.messageSeq.get(message.id) ?? 0))) continue;
      holds.push(...(question?.holds_up ?? []));
      if (newest === null || message.created_at > newest) newest = message.created_at;
    }
    if (newest === null) return null;
    const named = item.blocks.length > 0 ? item.blocks : priorityNames(holds);
    const blocks = named.filter((ref) => this.stillBlocked(ref, reads));
    if (named.length > 0 && blocks.length === 0) return null;
    return { blocks, blocked_by: item.blocked_by.filter((ref) => this.stillBlocked(ref, reads)), newest };
  }

  /** The person took the thread out, and nothing newer waits there. */
  private takenOut(threadId: string, newest: string): boolean {
    const off = this.priorityState.off.find((e) => e.thread_id === threadId);
    return !!off && off.at >= newest;
  }

  /** An item with nothing waiting stands by the person's add alone, so the Undo of their Remove needs it: it stays in the file until the thread is archived. */
  private undoCanBringBack(item: InboxPriorityItem): boolean {
    const row = item.waits.length === 0 ? this.summaryOf(item.thread_id)?.row : undefined;
    return !!row && (row.resolved_at === null || row.agent_after_archive === true);
  }

  private commitItem(threadId: string, item: InboxPriorityItem | null): void {
    const others = this.priorityState.items.filter((e) => e.thread_id !== threadId && (this.standingItem(e) !== null || this.undoCanBringBack(e)));
    const state: InboxPriorityState = { ...this.priorityState, items: item ? [...others, item] : others };
    writeInboxPriority(this.dir, state);
    this.priorityState = state;
    for (const known of this.standingItems.keys()) if (!state.items.includes(known)) this.standingItems.delete(known);
    this.priorityChanged();
  }

  /**
   * An agent ranks a thread for what waits on the person there: the open questions of `messageId` (else of the thread),
   * the blocking ones when any is, else the agent's last message (nothing, on a thread the person added). Writing it again keeps its age and whatever the new write leaves out. Refused when nothing
   * waits there and the person did not add it, or while they have taken the thread out.
   */
  rankPriority(threadId: string, input: InboxPriorityItemInput, by?: InboxLineBy, messageId?: string): InboxPriorityItem {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    if (this.threadClosed(root)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    const ids = this.memberIds(threadId);
    const open = (list: readonly string[]) => list.flatMap((id) => this.questionsOf(id)).filter(inboxQuestionWaitsForList);
    const asked = messageId ? open([messageId]) : [];
    const waiting = asked.length > 0 ? asked : open(ids);
    const blocking = waiting.filter((q) => q.stopped !== null || q.holds_up.length > 0);
    const questions = blocking.length > 0 ? blocking : waiting;
    const last = messageId ?? ids.findLast((id) => this.messages.get(id)?.author.kind === "agent");
    const kept = this.priorityState.items.find((e) => e.thread_id === threadId);
    const was = kept && this.standingItem(kept) ? kept : undefined;
    const owner = was?.owner ?? was?.by?.session;
    const added = this.personAdded(threadId);
    const waits = questions.length > 0 ? questions.map((q) => `${q.message_id}/${q.key}`) : last && added === null ? [last] : [];
    const at = was?.at ?? this.now().toISOString();
    const item: InboxPriorityItem = {
      thread_id: threadId,
      at: waits.length === 0 && added !== null && added > at ? added : at,
      why: input.why ?? was?.why ?? questions[0]?.prompt ?? displayInboxSubject(root.subject ?? ""),
      urgency: input.urgency ?? was?.urgency ?? "medium",
      blocks: input.blocks ?? was?.blocks ?? [],
      blocked_by: input.blocked_by ?? was?.blocked_by ?? [],
      waits,
      ...(by ? { by } : {}),
      ...(owner && owner !== by?.session ? { owner } : {}),
    };
    const standing = this.standingNow(item, new Set());
    if (!standing) throw new InboxError("priority_nothing_waits", "Nothing in this thread waits on the person, or what it blocks is already done.");
    if (this.takenOut(threadId, standing.newest)) throw new InboxError("priority_taken_out", "The person took this thread out of Priority. It stays out until something new waits on them there.");
    this.commitItem(threadId, item);
    return item;
  }

  /**
   * An agent (`by`) takes its item back; another session's is refused, and with no `by` (the person) any goes. Says
   * whether there was one to take, and whether the thread stays in because the person added it.
   */
  unrankPriority(threadId: string, by?: InboxLineBy): { had: boolean; added?: true } {
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const item = this.priorityState.items.find((e) => e.thread_id === threadId);
    const standing = item && this.standingItem(item) ? item : undefined;
    const owner = standing?.owner ?? standing?.by?.session;
    if (by && owner !== undefined && owner !== by.session) throw new InboxError("priority_not_yours", INBOX_PRIORITY_NOT_YOURS);
    // Another session's item that only the Undo of the person's Remove brings back stays for it.
    if (item && (standing || !by || (item.owner ?? item.by?.session) === by.session)) this.commitItem(threadId, null);
    return { had: standing !== undefined, ...(this.personAdded(threadId) !== null ? { added: true as const } : {}) };
  }

  /** Whether the thread is in Priority now: an agent's item ranks it, or the person added it. */
  ranked(threadId: string): boolean {
    if (this.personAdded(threadId) !== null) return true;
    const item = this.priorityState.items.find((e) => e.thread_id === threadId);
    const standing = item && this.standingItem(item);
    return !!standing && !this.takenOut(threadId, standing.newest);
  }

  /** The ranking of this computer's threads: the agents' items that still stand and what the person added; a snoozed thread is not in it. */
  priorityRanking(): InboxRankedThread[] {
    const snoozed = this.snoozedThreads();
    const memo = this.rankedMemo;
    const snoozedKey = [...snoozed].join(" ");
    if (memo && memo.seq === this.seq && memo.changes === this.changes && memo.state === this.priorityState && memo.snoozed === snoozedKey) return memo.rows.slice();
    const rows = this.buildRanking(snoozed);
    this.rankedMemo = { seq: this.seq, changes: this.changes, state: this.priorityState, snoozed: snoozedKey, rows };
    return rows.slice();
  }

  private buildRanking(snoozed: ReadonlySet<string>): InboxRankedThread[] {
    const items = new Map(this.priorityState.items.map((item) => [item.thread_id, item]));
    return [...new Set([...items.keys(), ...this.priorityState.added.map((e) => e.thread_id)])]
      .flatMap((threadId): InboxRankedThread[] => {
        const item = items.get(threadId);
        const stands = item ? this.standingItem(item) : null;
        const standing = stands && !this.takenOut(threadId, stands.newest) ? stands : null;
        const added = this.personAdded(threadId);
        if (!standing && added === null) return [];
        const row = snoozed.has(threadId) ? null : this.listRow(threadId);
        if (!row || inboxRowArchived(row)) return [];
        const since = added ?? item!.at;
        return [{
          thread_id: threadId,
          name: row.thread_name || row.subject || threadId,
          project: row.project.name,
          since,
          ...(standing ? { why: item!.why, urgency: item!.urgency, blocks: standing.blocks, blocked_by: standing.blocked_by } : { why: null, urgency: null, blocks: [], blocked_by: [] }),
          ...(standing && item!.by ? { by: item!.by } : {}),
          ...(added !== null ? { added } : {}),
        }];
      })
      .sort(compareRanked);
  }

  /**
   * The person's Add to Priority (`on`; adding again keeps its first time) and Remove from Priority, which also keeps
   * agents from ranking the thread there until something newer waits. Answers the state before, for the Undo. Writes no store line.
   */
  setPriority(threadId: string, on: boolean): InboxPriorityBefore {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    if (on && this.threadClosed(root)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    const before = this.priorityBefore(threadId);
    const now = this.now().toISOString();
    const item = this.priorityState.items.find((e) => e.thread_id === threadId);
    if (on) this.commitPerson(threadId, { at: this.personAdded(threadId) ?? now, off_at: null });
    else this.commitPerson(threadId, { at: null, off_at: this.personAdded(threadId) !== null || (item && this.standingItem(item)) ? now : before.off_at });
    return before;
  }

  /** Undo: what the person added or took out there, as `value` (a `before`) says. Answers the state it replaced. */
  restorePriority(threadId: string, value: unknown): InboxPriorityBefore {
    const restore = checkInboxPriorityRestore(value);
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const before = this.priorityBefore(threadId);
    const iso = (at: string | null) => (at === null ? null : new Date(at).toISOString());
    this.commitPerson(threadId, { at: iso(restore.at), off_at: iso(restore.off_at) });
    return before;
  }

  private loadDoneMarks(): void {
    this.doneMarks = new Map([...readInboxDoneMarks(this.dir)].filter(([id]) => this.isThreadRoot(id)));
    this.agentDoneMarks = new Map([...readInboxAgentDone(this.dir)].filter(([id]) => this.isThreadRoot(id)));
  }

  /** The person's Done or Not done on the thread (done-marks.ts writes both), or null. */
  doneMark(threadId: string): InboxDoneRecord | null {
    return this.doneMarks.get(threadId) ?? null;
  }

  /** The last Done an agent gave the thread, whether or not it still counts. */
  agentDoneMark(threadId: string): InboxAgentDone | null {
    return this.agentDoneMarks.get(threadId) ?? null;
  }

  /** The agent's Done that still counts (core `inboxAgentDoneStands`), or null. */
  agentDone(threadId: string): InboxAgentDone | null {
    const mark = this.agentDoneMarks.get(threadId);
    if (!mark) return null;
    const person = this.doneMark(threadId);
    const from = person && !person.done && person.at < mark.at ? person.at : mark.at;
    const log = this.threadMessages(threadId).flatMap((m): InboxAgentDoneEntry[] => {
      if (m.created_at <= from || m.taken_back_at) return [];
      if (m.author.kind === "agent") return [{ by: "agent", session: m.author.session, at: m.created_at, asks: this.questionRecords(m.id).length > 0 }];
      return isInboxPersonSend(m) ? [{ by: "person", session: null, at: m.created_at, asks: false }] : [];
    });
    const lists = this.threadSteps(threadId).map((list) => ({ at: list.updated_at, left: list.steps.some((step) => step.status !== "done" && step.status !== "dropped") }));
    return inboxAgentDoneStands(mark, person, log, lists) ? mark : null;
  }

  /**
   * An agent that keeps `session` from moving the thread to Done: per message of the person's and each session it was
   * for (its owner, its tags), one that never got the words, or another one that has not answered them (written since,
   * or its own Done): while it runs, and once it ended only until any agent has written since. One the person removed
   * after the message holds nothing.
   */
  agentOwing(threadId: string, session: string | null, live: (session: string) => boolean): { session: string; name: string | null; got: boolean } | null {
    const answered = new Set<string>();
    const messages = this.threadMessages(threadId);
    const removed = this.removedFrom(threadId);
    const mark = this.agentDoneMark(threadId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.author.kind === "agent") {
        answered.add(m.author.session ?? "");
        continue;
      }
      if (!isInboxPersonSend(m) || m.taken_back_at || m.passed_on) continue;
      const author = m.reply_to ? this.messages.get(m.reply_to)?.author : undefined;
      const asked = author?.kind === "agent" ? author : null;
      const owner = m.to ?? (asked?.session ? { session: asked.session, host: asked.host, name: asked.name } : null);
      const tags = (m.tags ?? []).filter((tag) => tag.session !== owner?.session && !tag.handed_away);
      for (const one of owner ? [owner, ...tags] : tags) {
        const removal = removed.get(one.session);
        if (removal && removal.at >= m.created_at) continue;
        const got = !this.pendingFor(m, one.session, {}) || this.hadBy(m.id, one.session) || !!tagOf(m, one.session)?.read_at;
        const settled = one.session === session || answered.has(one.session) || (mark?.session === one.session && mark.at > m.created_at) || (!live(one.session) && answered.size > 0);
        if (!got || !settled) return { session: one.session, name: ("name" in one ? one.name : null) ?? (one.host && (INBOX_HOST_NAMES[one.host] ?? one.host)), got };
      }
    }
    return null;
  }

  setAgentDone(threadId: string, mark: InboxAgentDone | null): void {
    if (!mark && !this.agentDoneMarks.has(threadId)) return;
    const marks = new Map(this.agentDoneMarks);
    if (mark) marks.set(threadId, mark);
    else marks.delete(threadId);
    writeInboxAgentDone(this.dir, marks);
    this.agentDoneMarks = marks;
    this.pinsChanged();
  }

  /** No message came since the person moved the thread to Done. */
  personDoneStands(threadId: string): boolean {
    const mark = this.doneMark(threadId);
    return mark?.done === true && !this.threadDoneLog(threadId).some((entry) => entry.at > mark.at);
  }

  /** `at`: an earlier mark's own time (Undo). Writes no store line; the windows and linked machines read the list again, as for a pin. */
  setDoneMark(threadId: string, mark: Omit<InboxDoneRecord, "at"> | null, at = this.now().toISOString()): void {
    const marks = new Map(this.doneMarks);
    if (mark) marks.set(threadId, { ...mark, at });
    else marks.delete(threadId);
    const wait = this.doneMarksWritten + DONE_MARKS_WRITE_MS - performance.now();
    if (!this.doneMarksTimer && wait <= 0) this.writeDoneMarks(marks);
    else this.doneMarksTimer ??= setTimeout(() => this.flushDoneMarks(), wait);
    this.doneMarks = marks;
    this.pinsChanged();
  }

  private writeDoneMarks(marks: ReadonlyMap<string, InboxDoneRecord>): void {
    writeInboxDoneMarks(this.dir, marks);
    this.doneMarksWritten = performance.now();
  }

  /** What waits for the file goes to it now (the Inbox stopping). */
  flushDoneMarks(): void {
    if (!this.doneMarksTimer) return;
    clearTimeout(this.doneMarksTimer);
    this.doneMarksTimer = null;
    try {
      this.writeDoneMarks(this.doneMarks);
    } catch (error) {
      process.stderr.write(`Inbox: Done's marks were not saved: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  /** The standing Mark read closed a question that has not been replaced since. */
  readClosedQuestions(threadId: string): boolean {
    const root = this.messages.get(threadId);
    return !!root && this.threadMessages(threadId).some((m) => m.author.kind === "agent" && this.questionRecords(m.id).some((q) => !q.superseded_by && this.closedByThisRead(q, root)));
  }

  /** When the plan that waits on the person in the thread was sent; null when none does. */
  waitingPlanAt(threadId: string): string | null {
    const plan = inboxPlanWaiting(this.threadMessages(threadId), isInboxNote);
    return plan ? (this.messages.get(plan.message_id)?.created_at ?? null) : null;
  }

  /** A thread's reply draft was saved or deleted: its row's `unsent` (and section) changed with no store line. */
  onReplyDraftChange(listener: (threadId: string) => void): () => void {
    this.replyDraftListeners.add(listener);
    return () => this.replyDraftListeners.delete(listener);
  }

  private replyDraftChanged(threadId: string): void {
    for (const listener of this.replyDraftListeners) {
      try {
        listener(threadId);
      } catch {
        // A listener's failure never fails the save.
      }
    }
  }

  /**
   * The project as every reader sees it: `name` is the real name of its
   * folder (`inboxProjectLabels`), not the slug it was stored with, which
   * stays its folder key. The record on disk is unchanged.
   */
  private labeled(project: InboxProject): InboxProject {
    // Hidden backing projects (e.g. unbound Super Threads) keep their explicit display name
    // and never derive a folder basename ("super") or disambiguate real projects.
    if (project.hidden) return project;
    // A combined project reads the name of the project it went into, and takes no part in the others' clashes.
    this.projectLabels ??= inboxProjectLabels(
      [...this.projectsById.values()].filter((p) => !p.hidden && this.canonicalProjectId(p.id) === p.id),
    );
    const name = this.projectLabels.get(this.canonicalProjectId(project.id));
    return name && name !== project.name ? { ...project, name } : project;
  }

  /** Each project's group head and each head's members (itself first, then oldest first). Built once per project change. */
  private groups(): { heads: Map<string, string>; members: Map<string, string[]> } {
    if (this.projectGroups) return this.projectGroups;
    const headOf = (id: string): string => {
      const seen = new Set([id]);
      let at = this.projectsById.get(id)!;
      for (;;) {
        const next = typeof at.merged_into === "string" ? this.projectsById.get(at.merged_into) : undefined;
        if (!next) return at.id;
        // A loop has no end: every project on it stands alone, so none is hidden.
        if (seen.has(next.id)) return id;
        seen.add(next.id);
        at = next;
      }
    };
    const heads = new Map<string, string>();
    const members = new Map<string, string[]>();
    const oldestFirst = [...this.projectsById.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    for (const project of oldestFirst) {
      const head = headOf(project.id);
      heads.set(project.id, head);
      if (head === project.id) members.set(head, [head, ...(members.get(head) ?? [])]);
      else members.set(head, [...(members.get(head) ?? []), project.id]);
    }
    this.projectGroups = { heads, members };
    return this.projectGroups;
  }

  /** The project whose name and list `projectId`'s threads show under: itself, unless it was combined. */
  canonicalProjectId(projectId: string): string {
    return this.groups().heads.get(projectId) ?? projectId;
  }

  /** Every project of `projectId`'s group, the head first. A project nothing was combined with is alone in it. */
  projectGroup(projectId: string): string[] {
    return this.groups().members.get(this.canonicalProjectId(projectId)) ?? [projectId];
  }

  /** Whether two projects read as one. */
  sameProject(a: string, b: string): boolean {
    return a === b || this.canonicalProjectId(a) === this.canonicalProjectId(b);
  }

  /**
   * The projects combined into `projectId`, each named by its own folder or
   * given name: the name an undo gives it back. Oldest first. Named beside the
   * project they are in, so a clone of it keeps its parent ("billing-svc · old"),
   * never a second "billing-svc".
   */
  combinedInto(projectId: string): InboxProject[] {
    if (this.canonicalProjectId(projectId) !== projectId) return [];
    const members = this.projectGroup(projectId)
      .slice(1)
      .map((id) => this.projectsById.get(id)!);
    const head = this.projectsById.get(projectId);
    const names = inboxProjectLabels(head ? [head, ...members] : members);
    return members.map((project) => ({ ...project, name: names.get(project.id) ?? project.name }));
  }

  /**
   * Combine `projectId` into `intoId`, or undo that (null). One new project line,
   * the pattern of `renameProject`: no message, question, card or file moves, so
   * an undo restores everything, what was sent since included. Messages stay where
   * they were written: a thread stays in its own project, whoever joined it.
   * A project that others were combined into takes them along and brings them back,
   * because they keep pointing at it. `intoId` may be a combined project: its head
   * is what is stored. Refuses a project already inside this one (the two would
   * loop), and a project already in another (`already_combined`: undo it first).
   */
  combineProject(projectId: string, intoId: string | null, by?: InboxLineBy): InboxProject {
    const project = this.projectsById.get(projectId);
    if (!project) throw new InboxError("project_not_found", `No project ${projectId}.`);
    const { merged_into: previous, separated_from: _separated, ...rest } = project;
    let record: InboxProject;
    if (intoId === null) {
      if (typeof previous !== "string") return this.labeled(project);
      record = { ...rest, separated_from: previous };
    } else {
      if (intoId === projectId) throw new InboxError("validation_error", "into: a project cannot be combined into itself.", { field: "into" });
      if (!this.projectsById.has(intoId)) throw new InboxError("project_not_found", `No project ${intoId}.`, { field: "into" });
      const head = this.canonicalProjectId(intoId);
      if (head === projectId) throw new InboxError("validation_error", "into: that project is already combined into this one.", { field: "into" });
      const current = this.canonicalProjectId(projectId);
      if (head === current) return this.labeled(project);
      // Moving it would lose where it was: an undo would leave it alone, not back in that project.
      if (current !== projectId) {
        const name = this.combinedInto(current).find((member) => member.id === projectId)?.name ?? project.name;
        throw new InboxError("already_combined", `${name} is in ${this.project(current)?.name ?? current}. Undo it first.`, { field: "project" });
      }
      record = { ...rest, merged_into: head };
    }
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at: this.stamp(),
      kind: "project",
      id: project.id,
      record,
      ...(by ? { by } : {}),
    });
    return this.labeled(record);
  }

  /** The projects a person sees: one for each group, excluding internal hidden backing projects. */
  listProjects(): InboxProject[] {
    return this.allProjects().filter((project) => !project.hidden && this.canonicalProjectId(project.id) === project.id);
  }

  /** Every project folder, combined ones included: what is on disk (`listProjects` is what a person sees). */
  allProjects(): InboxProject[] {
    return [...this.projectsById.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((project) => this.labeled(project));
  }

  /**
   * A thread's project as readers see it: the group's id and name, with the
   * folder it was written from. `root` stays the thread's own, because readers
   * resolve its files from there and its `origin` is that folder's.
   */
  private shownProject(projectId: string): InboxProject | null {
    const own = this.projectsById.get(projectId);
    if (!own) return null;
    const head = this.project(this.canonicalProjectId(projectId))!;
    return head.id === projectId ? head : { ...head, key: own.key, root: own.root };
  }

  project(id: string): InboxProject | null {
    const project = this.projectsById.get(id);
    return project ? this.labeled(project) : null;
  }

  projectByRoot(root: string): InboxProject | null {
    const project = this.projectsByRoot.get(root);
    return project ? this.labeled(project) : null;
  }

  message(id: string): InboxMessage | null {
    return this.messages.get(id) ?? null;
  }

  /** The person's messages for `session` after the one delivered as `deliveryId`, in its thread: their delivery ids, and whether it has each. */
  laterFor(deliveryId: string, session: string): { id: string; had: boolean }[] {
    const id = inboxStopNoticeReply(deliveryId) ?? deliveryId;
    const seq = this.messageSeq.get(id);
    const threadId = this.messageThread(id);
    if (seq === undefined || threadId === undefined) return [];
    return this.threadMessages(threadId).flatMap((one) =>
      isPersonAuthor(one.author) && !isInboxNote(one) && this.messageSeq.get(one.id)! > seq && this.isFor(one, session)
        ? [{ id: this.deliveryIdOf(one, session), had: one.delivery?.session === session || one.read_by_agent?.session === session || !!tagOf(one, session)?.delivery }]
        : [],
    );
  }

  /** The seq of a message's first line. */
  messageCursor(id: string): number | null {
    return this.messageSeq.get(id) ?? null;
  }

  /** How far a reply of the person's is a look: everything before it, or the message its card showed (`read_to`). */
  private lookSeq(message: InboxMessage): number {
    return this.messageSeq.get(message.read_to ?? message.id) ?? 0;
  }

  /** Whether the store holds the message, from the record directory: no message is read. */
  hasMessage(id: string): boolean {
    return this.records.find("message", id) >= 0;
  }

  /** The thread root's `person_seen_seq`, when it is a number: no message is read. */
  rootSeenSeq(threadId: string): number | null {
    return this.messageIndexes.rootSeen.get(threadId) ?? null;
  }

  /** The latest `created_at` (ms) of the thread's agent messages, taken back or not; null when it has none. */
  agentLatestAt(threadId: string): number | null {
    return this.messageIndexes.agentLatestAt.get(threadId) ?? null;
  }

  /** The threads that hold an agent message of the project (its own id, not its group's), possibly more. */
  agentProjectThreads(projectId: string): ReadonlySet<string> {
    return this.messageIndexes.agentProjectThreads.get(projectId) ?? EMPTY_IDS;
  }

  /** Threads whose root was ever in the project (its own id): a reader checks the root's project. */
  projectRootIds(projectId: string): ReadonlySet<string> {
    return this.rootsByProject.get(projectId) ?? EMPTY_IDS;
  }

  /** The messages that show grill-me use (grill-me-tip.ts `grillMeShown`), in log order, read a thread at a time. */
  grillMeMessages(): InboxMessage[] {
    const thread = (id: string) => this.messageThread(id) ?? "";
    return this.inLogOrder([...this.messageIndexes.grillMe].sort((a, b) => thread(a).localeCompare(thread(b))));
  }

  /** How many sends of the person's own (routines-intro.ts `routinesIntroSend`) each local day holds. */
  personSendsPerDay(): number[] {
    const { sendDays } = this.messageIndexes;
    return [...sendDays.keys()].map((day) => sendDays.count(day));
  }

  /**
   * A thread's messages, taken back too, in `threadMessageIds` order: from memory when the thread is resident, else
   * read from its lines without keeping them, so a walk of every thread neither fills nor empties the thread cache.
   */
  peekThread(threadId: string, questions?: Map<string, InboxQuestionRecord>): InboxMessage[] {
    const ids = this.memberIds(threadId);
    if (this.cache.state(threadId) === "resident") return ids.flatMap((id) => this.messages.get(id) ?? []);
    const read = new Map<string, InboxMessage>();
    if (ids.length > 0) {
      this.readThread(threadId, (kind, id, record) => {
        if (kind === "message") read.set(id, record as InboxMessage);
        else questions?.set(id, record as InboxQuestionRecord);
      });
    }
    return ids.flatMap((id) => read.get(id) ?? this.messages.get(id) ?? []);
  }

  /** The message's alert waits a moment (do-it.ts): it is no news and waits on nobody yet, wherever it is read. */
  alertHeld(id: string): boolean {
    return this.messageIndexes.heldAlerts.has(id);
  }

  /** Whether this line is the one that tells people of its message: its first, or the one that let a held alert go. */
  alertsOn(line: InboxLine): boolean {
    if (line.kind !== "message" || line.record.alert_held_until) return false;
    return line.seq === (line.record.alerted?.seq ?? this.messageSeq.get(line.id));
  }

  /** The thread's open questions whose alert waits: the person's list leaves them out, an agent's own list does not. */
  heldOpen(threadId: string): number {
    return this.threadMessages(threadId).reduce((n, m) => n + (m.alert_held_until ? this.questionsOf(m.id).filter((q) => q.state === "open").length : 0), 0);
  }

  /** The messages whose alert waits, oldest first. */
  heldAlerts(): InboxMessage[] {
    return this.inLogOrder(this.messageIndexes.heldAlerts);
  }

  /**
   * Let a held alert go: the message is written again without the hold, then its questions still open, so every reader
   * of the log (windows, phones, linked computers, coordinators) hears of them as of a message that just came. A
   * question taken back meanwhile is not written again: nobody hears of it.
   */
  releaseAlert(id: string): boolean {
    const message = this.messages.get(id);
    if (!message || message.alert_held_until === undefined) return false;
    const { alert_held_until: _held, ...rest } = message;
    const at = this.stamp();
    this.appendMessage({ ...rest, alerted: { at, seq: this.seq + 1 } }, at);
    for (const record of this.questionRecords(id)) if (inboxQuestionState(record, false) === "open") this.appendQuestion(record, at);
    return true;
  }

  private everyThreadOrNull(): Set<string> | null {
    return this.scanEveryThread ? new Set(this.records.threadsWithMessages()) : null;
  }

  /** The thread of a question's message, unless its thread's archive closed it (`closedByArchive`): no message is read. */
  /** A question's thread, unless an archive after its message closed it; by its id, no record read. */
  private liveQuestionThread(id: string): string | undefined {
    const messageId = this.questionMessage(id);
    const threadId = this.messageThread(messageId);
    if (!threadId) return undefined;
    // Kept only while the root is archived, so it is the archive line `archiveSeq` reads.
    const archiveSeq = this.resolvedSeq.get(threadId);
    return archiveSeq !== undefined && (this.messageSeq.get(messageId) ?? 0) < archiveSeq ? undefined : threadId;
  }

  private threadsOfLiveQuestions(ids: Iterable<string>): Set<string> {
    const out = new Set<string>();
    for (const id of ids) {
      const threadId = this.liveQuestionThread(id);
      if (threadId) out.add(threadId);
    }
    return out;
  }

  /**
   * Every thread `setAsideDue` may list, and maybe more: a set-aside question not named in every note of its thread
   * that names it (`toldSetAside`, whatever their order), or a held reopened note.
   */
  private setAsideOwedThreads(): Set<string> {
    const told = new Set<string>();
    const reopened = new Set<string>();
    for (const note of this.messageIndexes.setAsideNotes.values()) {
      for (const id of note.set_aside) told.add(`${note.thread}\0${id}`);
      for (const id of note.reopened) reopened.add(`${note.thread}\0${id}`);
    }
    const out = new Set<string>();
    for (const id of this.inQuestionOrder(this.setAsideQuestions)) {
      const threadId = this.liveQuestionThread(id);
      if (!threadId) continue;
      const key = `${threadId}\0${id}`;
      if (!told.has(key) || reopened.has(key)) out.add(threadId);
    }
    for (const id of this.messageIndexes.reopenHeld) {
      const threadId = this.messageThread(id);
      if (threadId) out.add(threadId);
    }
    return out;
  }

  /**
   * Every thread with an entry in the approval record (approvals.ts), and maybe more: a yes told, or on an agent's
   * message with pictures its Looks good or 👍, the person's answer, or a card answered. No message is read.
   */
  approvalThreads(): Set<string> {
    const all = this.everyThreadOrNull();
    if (all) return all;
    const { approvalsTold, goodMarks, personReplied, pictured } = this.messageIndexes;
    const out = new Set<string>();
    for (const id of approvalsTold) {
      const threadId = this.messageThread(id);
      if (threadId) out.add(threadId);
    }
    // A look's yes or the person's words on it: only on a message that is an item (marked, before and after, or the
    // last one shown in a thread whose pull requests merged).
    for (const id of [...goodMarks, ...personReplied.keys()]) {
      const shown = pictured.get(id);
      if (shown?.shows && (shown.stands || this.pullsMerged(shown.thread))) out.add(shown.thread);
    }
    // A card's answer, with a picture of its message named in the card.
    for (const id of this.cardPictures) {
      const shown = pictured.get(this.questionMessage(id));
      if (shown) out.add(shown.thread);
    }
    return out;
  }

  /** `threadLooks`' merged: every pull request of the thread merged or closed, one merged. */
  private pullsMerged(threadId: string): boolean {
    const pulls = [...(this.pullIdsByThread.get(threadId) ?? [])].flatMap((id) => {
      const pull = this.pullsById.get(id);
      return pull && pull.removed_at === undefined ? [pull] : [];
    });
    return pulls.length > 0 && pulls.every((p) => p.state === "merged" || p.state === "closed") && pulls.some((p) => p.state === "merged");
  }

  /**
   * Every thread an agent session `keep` takes wrote in (on any host), or the person addressed a message to it in
   * (`to`). No message is read.
   */
  sessionThreads(keep: (session: string) => boolean): Set<string> {
    const all = this.everyThreadOrNull();
    if (all) return all;
    const out = new Set<string>();
    for (const [key, threads] of this.messageIndexes.agentThreads) if (keep(key.slice(key.indexOf("\0") + 1))) for (const id of threads) out.add(id);
    for (const [session, threads] of this.messageIndexes.personTo) if (keep(session)) for (const id of threads.keys()) out.add(id);
    return out;
  }

  /** A thread's messages in seq order (a message's thread never changes, so the index only grows). */
  private threadMessages(threadId: string): InboxMessage[] {
    return (this.memberIds(threadId)).map((id) => this.messages.get(id)!).filter((message) => !message.taken_back_at);
  }

  /** The thread of a stored message, from the record directory: no message is read. */
  private messageThread(id: string): string | undefined {
    const entry = this.records.find("message", id);
    return entry < 0 ? undefined : (this.records.threadOf(entry) ?? undefined);
  }

  /**
   * Every stored message of `inbox`'s threads, thread by thread in the order the threads began and each thread's in log order: a thread in
   * memory from there, any other read from its lines without keeping it, so a walk of every message never fills or
   * empties the thread cache. Callers that need an order across threads sort (`messageCursor`).
   */
  *streamMessages(inbox: InboxScope): Generator<InboxMessage> {
    for (const threadId of this.records.threadsWithMessages()) {
      if (!this.inboxes.holds(inbox, threadId)) continue;
      if (this.cache.state(threadId) === "resident") {
        for (const id of this.memberIds(threadId)) {
          const message = this.messages.get(id);
          if (message) yield message;
        }
        continue;
      }
      if (!this.records.hasMessages(threadId)) continue;
      const read: InboxMessage[] = [];
      this.readThread(threadId, (kind, _id, record) => kind === "message" && read.push(record as InboxMessage));
      yield* read;
    }
  }

  /** The messages of `ids` that exist, in log order (their first line's seq), as a walk of every message meets them. */
  private inLogOrder(ids: Iterable<string>): InboxMessage[] {
    const out: InboxMessage[] = [];
    for (const id of ids) {
      const message = this.messages.get(id);
      if (message) out.push(message);
    }
    return out.sort((a, b) => this.messageSeq.get(a.id)! - this.messageSeq.get(b.id)!);
  }

  /** The messages written under idempotency key `key`, in log order. */
  private keyed(key: string): InboxMessage[] {
    const ids = new Set(this.messageIndexes.keys.get(key).map((entry) => this.entryKeys[entry]!));
    return this.inLogOrder(ids).filter((message) => message.idempotency_key === key);
  }

  /** The questions of `ids` that exist, in the order they were first written, as a walk of every question meets them. */
  private questionsInLogOrder(ids: Iterable<string>): InboxQuestionRecord[] {
    return this.inQuestionOrder(ids).flatMap((id) => this.questions.get(id) ?? []);
  }

  /** The questions a reply sent (`sent_reply_id`), in the order they were first written. */
  sentBy(replyId: string): InboxQuestionRecord[] {
    return this.questionsInLogOrder(this.questionsByReply.get(replyId) ?? []).filter((record) => record.sent_reply_id === replyId);
  }

  /** A thread's annotations (any state), in no promised order. */
  private threadAnnotations(threadId: string): InboxAnnotationRecord[] {
    return [...(this.annotationsByThread.get(threadId) ?? [])].map((id) => this.annotations.get(id)!);
  }

  private questionRecords(messageId: string, get = (id: string) => this.questions.get(id)): InboxQuestionRecord[] {
    const out: InboxQuestionRecord[] = [];
    for (const id of this.questionIdsOf(messageId)) out.push(get(id)!);
    // The body's by position, then each attached file's (issue #2828), the files in the order they were written.
    return inboxQuestionsInPlaceOrder(out);
  }

  private isResolved(threadId: string): boolean {
    return this.messages.get(threadId)?.resolved_at != null;
  }

  /**
   * A message's questions read as closed because the person archived its
   * thread after it arrived. A message an agent sent after the archive line
   * (a reply that brings the thread back) keeps its questions live, so the
   * list places the thread by them; the thread stays resolved.
   */
  private closedByArchive(message: InboxMessage): boolean {
    const archiveSeq = this.archiveSeq(message.thread_id);
    return archiveSeq !== null && (this.messageSeq.get(message.id) ?? 0) < archiveSeq;
  }

  /** The seq of the thread's last Unarchive line, or null when it was never unarchived (as far as the log tells). */
  unarchiveSeq(threadId: string): number | null {
    return this.unarchivedSeq.get(threadId) ?? null;
  }

  /** The seq of a resolved thread's archive line, or null for an open thread. */
  archiveSeq(threadId: string): number | null {
    return this.archiveSeqOf(this.messages.get(threadId) ?? null);
  }

  private archiveSeqOf(root: InboxMessage | null): number | null {
    if (!root || root.resolved_at == null) return null;
    return this.resolvedSeq.get(root.id) ?? Number.MAX_SAFE_INTEGER;
  }

  /**
   * The message is in an open thread, or arrived after its thread's archive
   * line: it behaves as an open thread's (its questions live, answerable,
   * annotatable). A message the archive closed refuses. The thread stays
   * resolved either way.
   */
  messageAnswerable(messageId: string): boolean {
    const message = this.messages.get(messageId);
    return message !== undefined && !this.closedByArchive(message);
  }

  /** The one question state for every reader: closed when the archive closed its message, else as recorded. */
  /** From the record directory and the archive lines: no message is read (a catch-up sends every question). */
  questionWire(record: InboxQuestionRecord): InboxQuestion {
    const thread = this.messageThread(record.message_id);
    const archiveSeq = thread === undefined ? undefined : this.resolvedSeq.get(thread);
    return toInboxQuestion(record, archiveSeq !== undefined && (this.messageSeq.get(record.message_id) ?? 0) < archiveSeq);
  }

  /** The thread of a message, from the record directory: no message is read. */
  threadOfMessage(id: string): string | null {
    return this.messageThread(id) ?? null;
  }

  /** An agent wrote in the thread after its archive line (a reply_to reply): a reply can still come, and be answered. */
  agentAfterArchive(threadId: string): boolean {
    const archiveSeq = this.archiveSeq(threadId);
    if (archiveSeq === null) return false;
    for (const id of this.memberIds(threadId)) {
      if (this.messages.get(id)?.author.kind === "agent" && (this.messageSeq.get(id) ?? 0) > archiveSeq) return true;
    }
    return false;
  }

  /**
   * The seq of a question record's latest line (`<message id>/<key>`): when
   * its pick, answer, replacement or Mark read last changed. An archive closes
   * a question without a question line; `archiveSeq` says when that happened.
   */
  questionLineSeq(questionId: string): number | null {
    const entry = this.records.find("question", questionId);
    return entry < 0 ? null : this.records.latestSeqOf(entry);
  }

  questionsOf(messageId: string): InboxQuestion[] {
    const message = this.messages.get(messageId);
    if (!message) return [];
    const closed = this.closedByArchive(message);
    return this.questionRecords(messageId).map((record) => toInboxQuestion(record, closed));
  }

  /** `questionsOf` for a message already read with its thread's root and questions (`peekThread`): nothing is read again. */
  questionsOfRead(message: InboxMessage, root: InboxMessage | null, peeked?: ReadonlyMap<string, InboxQuestionRecord>): InboxQuestion[] {
    const archiveSeq = this.archiveSeqOf(root?.id === message.thread_id ? root : null);
    const closed = archiveSeq !== null && (this.messageSeq.get(message.id) ?? 0) < archiveSeq;
    const records = peeked ? this.questionRecords(message.id, (id) => peeked.get(id) ?? this.questions.get(id)) : this.questionRecords(message.id);
    return records.map((record) => toInboxQuestion(record, closed));
  }

  private wire(message: InboxStoredMessage): InboxMessageWire {
    const questions = this.questionsOf(message.id);
    // A subject is served as shown (displayInboxSubject), never as stored.
    // The person's own words are the window's (`windowThread` adds them back): an agent reads the body.
    const { own_words: _ownWords, agent_names: _names, ...wired } = withoutInboxStoreOnlyFields(message);
    const shown = message.subject ? { ...wired, subject: displayInboxSubject(message.subject) } : { ...wired };
    if (message.moved_to) shown.moved_to = this.movedToShown(message.moved_to);
    return questions.length > 0 ? { ...shown, questions } : shown;
  }

  /** A stored `moved_to` as the window shows it: with `open` and the thread's name now while that thread is open. */
  private movedToShown(moved: InboxMovedTo): InboxMovedTo {
    const { open: _open, name: _name, ...stored } = moved;
    const target = this.messages.get(moved.thread_id);
    if (!target || target.taken_back_at || target.resolved_at !== null) return stored;
    return { ...stored, open: true, name: target.thread_name || this.threadSubject(target.id) };
  }

  messageWire(id: string): InboxMessageWire | null {
    const message = this.messages.get(id);
    return message ? this.wire(message) : null;
  }

  /**
   * The question a root's subject was derived from (`<message id>/<key>`), or
   * null when the agent gave the subject or it came from the body. A record
   * older than `subject_question` counts as derived when its subject is the
   * one its first question's prompt gives.
   */
  private subjectQuestion(root: InboxMessage): string | null {
    if (root.subject_question !== undefined) return root.subject_question;
    const first = this.questionRecords(root.id)[0];
    if (!first || root.subject === null) return null;
    return deriveInboxSubject("", [first]) === root.subject ? first.id : null;
  }

  /**
   * A thread's subject as the list and the thread show it: the root's, except
   * that a subject derived from a question follows that question's
   * replacement (`superseded_by` with a key), down the chain. An agent-given
   * subject never changes, and a question withdrawn with nothing in its place
   * keeps the subject it gave. Served as shown (`displayInboxSubject`: one
   * line, no leaked tool-call text), never as an older store kept it.
   */
  threadSubject(threadId: string): string | null {
    const kept = this.keptFacts.get(threadId);
    return kept ? kept.row.subject : displayInboxSubject(this.storedThreadSubject(threadId));
  }

  private storedThreadSubject(threadId: string): string | null {
    const root = this.messages.get(threadId);
    if (!root) return null;
    let id = this.subjectQuestion(root);
    if (id === null) return root.subject;
    let record = this.questions.get(id);
    const seen = new Set<string>();
    while (record?.superseded_by?.key && !seen.has(id)) {
      seen.add(id);
      const next = `${record.superseded_by.message_id}/${record.superseded_by.key}`;
      const nextRecord = this.questions.get(next);
      if (!nextRecord) break;
      id = next;
      record = nextRecord;
    }
    if (seen.size === 0 || !record) return root.subject;
    return deriveInboxSubject("", [record]) ?? root.subject;
  }

  /**
   * A thread's short name as it stands now (a name given later counts), or
   * null when it has none. Served like a subject: it goes into an agent's
   * prompt, and a name stored earlier is not checked again.
   */
  threadShortName(threadId: string): string | null {
    const kept = this.keptFacts.get(threadId);
    return displayInboxSubject(kept ? kept.row.thread_name : this.messages.get(threadId)?.thread_name);
  }

  /**
   * The title a person's message shows the agent it reaches, the one place
   * this is decided (#2464, approval "inbox-reply-title"): the wake's first
   * line (the bridge command's `subject`, so Codex and Qwen too). A subject
   * can carry status that goes stale, and a plain reply repeated it every
   * time, so a plain reply takes the thread's short name, or null with none
   * (the connection then says `a reply`).
   * A thread the person started that has a name takes its name as it stands
   * now, the row's title, on everything it delivers, its first message and
   * every first sight included, as a mail's subject goes with it: its
   * subject is only the body's first words. The name is the person's
   * (`named_by.kind` "person": typed in compose, or filled in by the Inbox
   * for them), compose's suggestion left as it was ("auto", or the name a
   * review or PR thread started with; the agent may still name the thread,
   * `threadNamers`), or the agent's that named it ("agent"). A routine's
   * thread keeps the routine's subject, and a thread an agent started its
   * subject. Everything else keeps the thread's subject (`plainReplyFor`
   * says why).
   */
  agentTitle(message: InboxMessage, session: string | null): string | null {
    if (this.plainReplyFor(message, session)) return this.threadShortName(message.thread_id);
    if (this.titledByName(message.thread_id)) return this.threadShortName(message.thread_id) ?? this.threadSubject(message.thread_id);
    return this.threadSubject(message.thread_id);
  }

  /**
   * A thread the person started that has a name (theirs, compose's suggestion, or the agent's that named it), and not
   * a routine's (its lines carry the routine's own subject): `agentTitle` titles it by that name.
   */
  private titledByName(threadId: string): boolean {
    const root = this.messages.get(threadId);
    if (!root?.started_by_person || root.scheduled_run || !root.thread_name?.trim()) return false;
    const kind = root.named_by?.kind;
    return kind === "person" || kind === "auto" || kind === "agent";
  }

  /**
   * The still-open sentences this process wrote, by reply. In memory: a reply
   * that waits through a restart keeps its sentence in the wake, as well as
   * the details line, and nothing is lost.
   */
  private readonly stillOpenWritten = new Map<string, { line: string; at: number }>();

  /**
   * What a wake's details line says about the thread `message` is in, for the
   * session it goes to (approval "inbox-wake-context"): one pass over the
   * thread's own messages, since this runs for each reply a poll hands out.
   * The counts are read_thread's. `replying_to` is the session's own message
   * the person replied to, or else answered a question on, when it is not the
   * session's latest; never on a Re-ask, which replies to nothing.
   */
  wakeContext(message: InboxMessage, session: string | null): InboxWakeContext {
    let messages = 0;
    let open_questions = 0;
    let open_actions = 0;
    let latest: InboxMessage | null = null;
    const answered = new Set<string>();
    for (const member of this.threadMessages(message.thread_id)) {
      if (!isUnlistedNote(member)) messages += 1;
      if (session && member.author.kind === "agent" && member.author.session === session && !member.author.subagent) latest = member;
      const ids = this.questionIdsOf(member.id);
      if (ids.length === 0) continue;
      const closed = this.closedByArchive(member);
      for (const id of ids) {
        const record = this.questions.get(id)!;
        const state = inboxQuestionState(record, closed);
        if (state === "open" || state === "picked") {
          if (record.kind === "action") open_actions += 1;
          else open_questions += 1;
        }
        if (record.sent_reply_id === message.id) answered.add(member.id);
      }
    }
    const own = (id: string | null | undefined) => {
      const target = id ? this.messages.get(id) : undefined;
      if (target?.author.kind !== "agent" || target.author.session !== session) return null;
      // The session never saw what its subagent wrote: named even as the latest.
      return target.author.subagent || (latest && target.id !== latest.id) ? target : null;
    };
    const found = (message.reask?.length ?? 0) > 0 ? null : (own(message.reply_to) ?? (answered.size === 1 ? own([...answered][0]) : null));
    // A reply that quotes this very message says so in its own words (approval "inbox-reply-quote"): not twice.
    const target = found && message.quote?.of === found.id ? null : found;
    const stillOpen = this.stillOpenWritten.get(message.id);
    return {
      messages,
      open_questions,
      open_actions,
      ...(latest ? { last_agent_at: latest.created_at } : {}),
      ...(target ? { replying_to: { id: target.id, at: target.created_at, ...inboxWakeQuote(target.body, this.questionRecords(target.id)), ...(target.author.kind === "agent" && target.author.subagent ? { subagent: target.author.subagent } : {}) } } : {}),
      ...(stillOpen ? { still_open_line: stillOpen.line, still_open_at: stillOpen.at } : {}),
    };
  }

  /**
   * Whether `message` reaches `session` as the person's own reply in a thread
   * that session already has. Not one: a root, or a New message to a session new to the thread (a New message to one that has it counts, Board Ask too);
   * the Inbox's own notes and a Re-ask, which are not an answer from the
   * person; and a wake that is the session's first sight of the thread
   * (tagged, added, handed the thread, a reply sent on from an ended session,
   * words moved from another session), where the subject is what places it.
   * A later reply carrying an added session's joined tag again (Add once more,
   * or a reply written through 0.29.3, when every later reply was tagged so)
   * is a plain reply to it: only the one that added it is a first sight.
   * An action report is a reply: it reaches the agent as one, in the same words.
   */
  private plainReplyFor(message: InboxMessage, session: string | null): boolean {
    if (!isPersonAuthor(message.author)) return false;
    // A New message (the window's, or a Board card's Ask) into a thread the session already has is as plain as a reply:
    // its subject is just as stale. A session new to the thread has not seen the subject, so it keeps it.
    if (!message.reply_to && !this.newMessageInKnownThread(message)) return false;
    if (isInboxNote(message) || (message.reask?.length ?? 0) > 0) return false;
    const tag = session && !this.isOwner(message, session) ? tagOf(message, session) : null;
    if (tag) {
      if (!tag.joined) return false;
      const added = this.threadMessages(message.thread_id).find((m) => isPersonAuthor(m.author) && tagOf(m, session!)?.joined);
      return added?.id !== message.id;
    }
    return !handoffActive(message) && !this.redirectedFrom(message) && !this.continuesThread(message);
  }

  /** A New message (no `reply_to`) to a session that already has the thread: it started or answered in it, or was sent its first message. */
  private newMessageInKnownThread(message: InboxMessage): boolean {
    const session = message.to?.session;
    if (!session || message.thread_id === message.id) return false;
    const root = this.messages.get(message.thread_id);
    if (root?.delivery?.session === session || root?.to?.session === session) return true;
    return this.threadMessages(message.thread_id).some((m) => m.id !== message.id && m.author.kind === "agent" && m.author.session === session);
  }

  /**
   * The agent that asked, when the person sent this reply to another session
   * because the session that asked had ended; else null.
   */
  redirectedFrom(reply: InboxMessage) {
    const asked = reply.to && reply.reply_to ? this.messages.get(reply.reply_to) : null;
    return asked && asked.author.kind === "agent" && asked.author.session !== reply.to!.session ? asked.author : null;
  }

  /**
   * More words in a thread the person started, handed to a session that has
   * seen nothing of it (the person moved them there): it reads the thread
   * first. The root going to that session too (not taken yet, maybe in the
   * same poll) opens the thread, so that is not this.
   */
  continuesThread(reply: InboxMessage): boolean {
    const root = this.messages.get(reply.thread_id);
    return (
      !!reply.to &&
      reply.thread_id !== reply.id &&
      !!root?.started_by_person &&
      root.delivery?.session !== reply.to.session &&
      (root.to?.session !== reply.to.session || this.startedOverFor(reply) !== null) &&
      !this.threadMessages(reply.thread_id).some((m) => m.author.kind === "agent" && m.author.session === reply.to!.session)
    );
  }

  /**
   * The launched message whose agent lost its conversation, while `message` goes to the new session in its place and
   * that one has written nothing here yet: it has seen nothing of the thread. Also in another thread the lost one wrote
   * in. Null otherwise.
   */
  startedOverFor(message: InboxMessage): InboxMessage | null {
    const session = message.to?.session;
    if (!session) return null;
    const messages = this.threadMessages(message.thread_id);
    const startedOver = (m: InboxMessage) => m.launch?.session === session && (m.launch.lost_sessions?.length ?? 0) > 0;
    const launched = messages.find(startedOver) ?? this.launches().roots.find(startedOver);
    const wrote = (sessions: readonly string[]) => messages.some((m) => m.author.kind === "agent" && !!m.author.session && sessions.includes(m.author.session));
    if (!launched || wrote([session])) return null;
    if (launched.thread_id !== message.thread_id) return wrote(launched.launch!.lost_sessions!) ? launched : null;
    // The launched message goes to the new one itself (it was refused and waited again): only what the old one wrote is news.
    const first = !launched.delivery || launched.id === message.id || launched.delivery.session === session;
    return first && !wrote(launched.launch!.lost_sessions!) ? null : launched;
  }

  /**
   * The agent sessions that may still name a thread the person started
   * (approval "inbox-agent-names-own-thread"): the session it is addressed to
   * and, once the address moved, also the first agent that replied in it.
   * Empty when the thread is not one the person started, already carries a
   * name an agent gave (`named_by`), or is unknown. A subject the person set
   * would be marked the same way and so never change.
   */
  threadNamers(threadId: string): string[] {
    const root = this.messages.get(threadId);
    // Compose's own suggestion (`named_by.kind === "auto"`) does not count: the agent still names it.
    if (!root || root.thread_id !== threadId || !root.started_by_person || (root.named_by && root.named_by.kind !== "auto") || !root.to) return [];
    const sessions = [root.to.session];
    if (this.readdressed.has(threadId)) {
      for (const member of this.memberIds(threadId)) {
        const message = this.messages.get(member);
        if (message?.author.kind !== "agent" || !message.author.session) continue;
        if (!sessions.includes(message.author.session)) sessions.push(message.author.session);
        break;
      }
    }
    return sessions;
  }

  /** May this agent session name the thread now? See `threadNamers`. */
  canNameThread(threadId: string, session: string | null | undefined): boolean {
    return !!session && this.threadNamers(threadId).includes(session);
  }

  /**
   * `canNameThread` for a reply about to be written: once the address moved
   * and no agent has replied yet, this sender is about to be the first one.
   */
  private mayNameWithReply(threadId: string, session: string | null): boolean {
    if (!session) return false;
    const namers = this.threadNamers(threadId);
    if (namers.includes(session)) return true;
    if (namers.length === 0 || !this.readdressed.has(threadId)) return false;
    return !(this.memberIds(threadId)).some((member) => this.messages.get(member)?.author.kind === "agent");
  }

  /**
   * Does another OPEN thread of the project already have this name? Naming a
   * thread the person started refuses such a name: a later send with it would
   * otherwise move from that thread (perhaps another session's work) into
   * this one, which is addressed to someone else.
   */
  private threadNameTaken(projectId: string, name: string, exceptRoot: string | null, shownOnly = false): boolean {
    return this.openThreadsNamed(projectId, name, exceptRoot, shownOnly).length > 0;
  }

  /**
   * The OPEN threads of the project that have this name (`threadNameTaken`'s rule), but `exceptRoot`. A thread the
   * person renamed still answers to the names it had (agents' sends route by them); `shownOnly` counts only the name
   * each thread shows now (a name the person gives in compose routes nothing, so only a shown name can clash with it).
   */
  private openThreadsNamed(projectId: string, name: string, exceptRoot: string | null, shownOnly = false): string[] {
    const key = inboxThreadNameKey(name);
    // Threads the person started that still carry their compose name (an agent may have replaced a suggestion).
    const personRoots = this.projectGroup(projectId)
      .flatMap((id) => this.personNamed.get(`${id}\0${key}`) ?? [])
      .filter((rootId) => inboxThreadNameKey(this.messages.get(rootId)?.thread_name ?? "") === key);
    const routed = this.rootsNamed(projectId, name).filter((rootId) => !shownOnly || inboxThreadNameKey(this.messages.get(rootId)?.thread_name ?? "") === key);
    return [...new Set([...routed, ...personRoots])].filter((rootId) => rootId !== exceptRoot && !this.isResolved(rootId));
  }

  /** `forAgent`: with the reports of runs and saved secrets, which an agent that is not woken only gets by reading. */
  thread(threadId: string, forAgent = false): InboxThread | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId || root.taken_back_at) return null;
    const project = this.shownProject(root.project_id);
    if (!project) return null;
    return {
      thread_id: threadId,
      project,
      subject: this.threadSubject(threadId),
      thread_name: root.thread_name ?? null,
      resolved_at: root.resolved_at,
      // The note carrying a 👍 to the agent is not listed: the ack on the message it marks says it.
      messages: this.threadMessages(threadId)
        .filter((m) => !isUnlistedNote(m) || (forAgent && isInboxRunNote(m)))
        .map((m) => this.wire(m)),
    };
  }

  /** `thread(threadId)?.project`, from the root's kept summary. */
  threadProject(threadId: string): InboxProject | null {
    const root = this.rootHead(threadId);
    if (!root || root.thread_id !== threadId || root.taken_back_at) return null;
    return this.shownProject(root.project_id);
  }

  /** A decision's message's `from_project`, from its thread's kept summary when it asks there. */
  askFromProject(threadId: string, messageId: string): InboxMessage["from_project"] {
    const ask = this.keptFacts.get(threadId)?.decide?.asks.find((head) => head.id === messageId);
    return ask ? ask.from_project : this.messages.get(messageId)?.from_project;
  }

  /**
   * The thread as the window reads it (`GET /api/inbox/threads/:id`): each
   * message with its `seq`, and each person reply with the number of
   * annotations it carried (`sent_annotations`). Additive to `thread()`,
   * which the MCP tools return unchanged.
   */
  windowThread(threadId: string): InboxThread | null {
    const thread = this.thread(threadId);
    if (!thread) return null;
    const carried = new Map<string, number>();
    for (const record of this.threadAnnotations(threadId)) {
      if (record.removed_at !== null || record.sent_reply_id === null) continue;
      carried.set(record.sent_reply_id, (carried.get(record.sent_reply_id) ?? 0) + 1);
    }
    const approvals = new Set(this.approvalWaitIds(threadId));
    const names = this.agentNames(threadId) ?? [];
    const lost = new Map<string, { no_turn?: string[]; stuck?: string[] }>();
    for (const { message, session, reason } of this.lostReplies(threadId, lastNonNote(thread.messages)?.id ?? null)) lost.set(message.id, { ...lost.get(message.id), [reason]: [...(lost.get(message.id)?.[reason] ?? []), session] });
    return {
      ...thread,
      archive_seq: this.archiveSeq(threadId),
      messages: thread.messages.map((message) => {
        const seq = this.messageSeq.get(message.id);
        return {
          ...message,
          ...(seq === undefined ? {} : { seq }),
          ...(message.id === threadId && names.length > 1 ? { agent_names: [...names] } : {}),
          ...(approvals.has(message.id) ? { approval_waits: true as const } : {}),
          ...lost.get(message.id),
          ...(isPersonAuthor(message.author) ? { sent_annotations: carried.get(message.id) ?? 0 } : {}),
          // The person's own words as typed, when the store kept them apart (`sendReply`): the window draws them as they are.
          ...(isPersonAuthor(message.author) && typeof this.messages.get(message.id)?.own_words === "string" ? { own_words: this.messages.get(message.id)!.own_words } : {}),
          // When the 👍 reached the agent: its note delivered as a turn, or an agent read it.
          ...(message.ack ? { ack: { ...message.ack, delivered_at: this.ackDeliveredAt(message.ack), ...this.ackNoteWire(message.ack) } } : {}),
        };
      }),
    };
  }

  /** The files of a thread an agent asked to approve, each with its latest verdict (core `inboxApprovalFacts`). */
  approvalFacts(threadId: string): InboxApprovalFact[] {
    return inboxApprovalFacts(this.threadMessages(threadId));
  }

  /**
   * A gated file still waits on the person: no verdict, no newer version, neither it nor its message taken back, not in
   * the trash (a Restore brings the wait back), not closed by the archive, and no Mark read after it (the guided review's rule, `guideUnanswered`: the Mark read sets it aside
   * as it does an open question, until its Undo). Its Approve stays on the file; only the wait ends.
   */
  approvalOpen(fact: InboxApprovalFact): boolean {
    const message = this.messages.get(fact.message_id);
    if (!inboxApprovalWaits(fact) || !message || message.taken_back_at || this.closedByArchive(message) || this.approvalTrashed(fact)) return false;
    const readSeq = this.messages.get(message.thread_id)?.person_read_seq ?? 0;
    return (this.messageSeq.get(message.id) ?? 0) > readSeq;
  }

  approvalTrashed(fact: InboxApprovalFact): boolean {
    const threadId = this.messageThread(fact.message_id);
    return !!threadId && inboxFileTrashState(this, threadId, fact.attachment_id) !== null;
  }

  /**
   * The messages whose file waits (`approvalOpen`): the thread's read and every message record on the event stream say
   * it from here. A thread with none reads no message (a catch-up asks for every message's thread).
   */
  approvalWaitIds(threadId: string): string[] {
    if (!this.messageIndexes.threadMarks.get(threadId)?.approvalAsks) return [];
    const kept = this.keptFacts.get(threadId);
    if (kept && !kept.row.questions.approvals) return [];
    return [...new Set(this.approvalFacts(threadId).filter((fact) => this.approvalOpen(fact)).map((fact) => fact.message_id))];
  }

  /** The files that wait on the person's verdict (`approvalOpen`). */
  approvalsWaiting(threadId: string): number {
    return this.approvalFacts(threadId).filter((fact) => this.approvalOpen(fact)).length;
  }

  threadSummary(threadId: string): InboxThreadSummary | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId || root.taken_back_at) return null;
    // The note carrying a 👍 is not a message of the thread as the person sees it.
    const messages = this.threadMessages(threadId).filter((m) => !isUnlistedNote(m));
    // A Tidy note never moves the row: its time and author are the message before it. Nor does a
    // coordinator's note that no window draws: its chat moves when something new shows in it, as any thread.
    const last = [...messages].reverse().find((m) => !m.tidy && !isInboxUndrawnNote(m)) ?? root;
    // The Inbox's own notes are not the person's reply: the last word is the last other message's.
    const lastWord = lastNonNote(messages) ?? root;
    const questions = messages.flatMap((m) => (this.alertHeld(m.id) ? [] : this.questionsOf(m.id)));
    // A file the agent asked to approve waits as an open question does (counted in `open`, named in `approvals`).
    const approvals = this.approvalsWaiting(threadId);
    const summary = summarizeInboxQuestions(questions);
    return {
      thread_id: threadId,
      project_id: root.project_id,
      subject: this.threadSubject(threadId),
      author: root.author,
      created_at: root.created_at,
      last_at: last.created_at,
      last_author: last.author.kind,
      message_count: messages.length,
      resolved_at: root.resolved_at,
      questions: approvals > 0 ? { ...summary, open: summary.open + approvals, approvals } : summary,
      // A standing Mark read means nothing here waits on the person.
      waiting_on_person: root.resolved_at === null && lastWord.author.kind === "agent" && this.readAt(root, messages) === null,
    };
  }

  /** A project's threads in `inbox` (a combined project's, all of them), the newest activity first. */
  threadsOf(projectId: string, inbox: InboxScope): InboxThreadSummary[] {
    const out: InboxThreadSummary[] = [];
    for (const id of new Set(this.projectGroup(projectId).flatMap((group) => [...(this.rootsByProject.get(group) ?? [])]))) {
      if (!this.inboxes.holds(inbox, id)) continue;
      const facts = this.summaryOf(id);
      if (facts && this.sameProject(facts.root.project_id, projectId)) out.push(summaryOfRow(facts.row));
    }
    return out.sort((a, b) => b.last_at.localeCompare(a.last_at) || b.thread_id.localeCompare(a.thread_id));
  }

  /**
   * Settings → Activity: every thread's messages counted by hour over `[fromMs, toMs)`, for one project (its
   * combined projects too) or all of them (`inboxActivity`, ./activity.ts). Reads the in-memory log only: each
   * thread's message times, its name only when it has a message in the span. Writes and logs nothing.
   */
  activity(span: { fromMs: number; toMs: number; projectId: string | null; inbox: InboxScope }): InboxActivityModel {
    const store = this;
    function* sources(): Iterable<InboxActivitySource> {
      for (const threadId of store.records.threadsWithMessages()) {
        // A thread quiet since before the span is passed over without reading it (the directory's newest time).
        if (!(store.records.threadTime(threadId) >= span.fromMs) || !store.inboxes.holds(span.inbox, threadId)) continue;
        const root = store.rootHead(threadId);
        if (!root || root.thread_id !== threadId || root.taken_back_at) continue;
        const members = store.memberIds(threadId);
        const times: number[] = [];
        for (const id of members) {
          const message = store.messages.get(id);
          const at = Date.parse(message?.created_at ?? "");
          if (Number.isFinite(at) && !message?.taken_back_at) times.push(at);
        }
        yield {
          thread_id: threadId,
          project_id: root.project_id,
          name: () => store.threadShortName(threadId) ?? store.threadSubject(threadId),
          times,
        };
      }
    }
    return inboxActivity(sources(), { ...span, inProject: span.projectId === null ? undefined : (projectId) => this.sameProject(projectId, span.projectId!) });
  }

  /** One row of the list: the thread's summary, its project label and its section. */
  listRow(threadId: string): InboxListRow | null {
    const facts = this.summaryOf(threadId);
    return facts ? this.decoratedRow(threadId, facts) : null;
  }

  /** The pool's object equal to `value`: the same keys in the same order (an undefined one too), the same values. */
  private pooled<T extends object | null>(value: T): T {
    if (value === null) return value;
    const key = `${Object.keys(value).join(",")}\0${JSON.stringify(value)}`;
    const hit = this.summaryPool.get(key);
    if (hit) return hit as T;
    if (this.summaryPool.size >= 10_000) this.summaryPool.clear();
    this.summaryPool.set(key, value);
    return value;
  }

  /** A thread's summary (`threadFacts`), worked out on first ask and kept until a line changes what it reads (`factsChanged`). */
  private summaryOf(threadId: string): InboxThreadFacts | null {
    const kept = this.keptFacts.get(threadId);
    if (kept) return kept;
    if (this.takenBackIds.has(threadId)) return null;
    const facts = this.threadFacts(threadId);
    if (facts) {
      this.keptFacts.set(threadId, facts);
      // The list's last send and Nudge too, while the thread's messages are in memory.
      this.personLastSent(threadId);
      if (!gridNudgeNeverStale({ waiting_since: facts.row.waiting_since, questions: facts.row.questions, section: "quiet" })) this.threadNudge(threadId);
      this.seedThreadReads(threadId);
    }
    return facts;
  }

  /**
   * The memory design's structures: the record directory, the message indexes and each thread's summary (worked out on
   * first ask, kept until a line changes it), beside what working a summary out again gives (`freshRow`), for their
   * checks (store-log/kept-check.ts).
   */
  kept() {
    return {
      directory: this.records,
      indexes: this.messageIndexes,
      cache: this.cache,
      failReads: (fault: ((file: string) => boolean) | null) => {
        this.readFault = fault;
      },
      questionsWaiting: this.questionsWaiting as ReadonlySet<string>,
      /** The indexes over every question, as sorted plain values: `dontAsk` with only the entries whose record still names the reply. */
      questionIndexes: () => {
        const sorted = (ids: Iterable<string>) => [...ids].sort();
        const dontAsk: Record<string, string[]> = {};
        for (const [reply, ids] of [...this.dontAskByReply].sort(([a], [b]) => a.localeCompare(b))) {
          const named = sorted([...this.questionRecordsOfIds(ids)].filter((record) => record.dont_ask?.reply_id === reply).map((record) => record.id));
          if (named.length > 0) dontAsk[reply] = named;
        }
        return {
          setAside: sorted(this.setAsideQuestions),
          unsentAnswers: sorted(this.unsentAnswers),
          answerPictures: sorted(this.answerPictures),
          habitAnswers: Object.fromEntries([...this.habitAnswers].sort(([a], [b]) => a.localeCompare(b))),
          blockAnswers: sorted(this.blockAnswers),
          cardPictures: sorted(this.cardPictures),
          dontAsk,
          odd: Object.fromEntries([...this.oddQuestionMessages].sort(([a], [b]) => a.localeCompare(b))),
        };
      },
      scanEveryThread: (on: boolean) => {
        this.scanEveryThread = on;
      },

      summary: (threadId: string): InboxThreadFacts | null => this.summaryOf(threadId),
      row: (threadId: string, facts: InboxThreadFacts) => this.decoratedRow(threadId, facts),
      freshDecide: (threadId: string): InboxDecideFacts | null => this.threadFacts(threadId)?.decide ?? null,
      freshRow: (threadId: string): InboxListRow | null => {
        const facts = this.threadFacts(threadId);
        return facts ? this.decoratedRow(threadId, facts) : null;
      },
      /** Every record's latest line in seq order and every annotation: what the scans the indexes replaced read. */
      latestLines: () => {
        const reader = new InboxLineReader();
        try {
          const out: InboxLine[] = [];
          for (let entry = 0; entry < this.entryKeys.length; entry++) {
            if (this.records.gone(entry)) continue;
            const line = this.latestLine(entry, reader);
            if (line) out.push(line);
          }
          return out.sort((a, b) => a.seq - b.seq);
        } finally {
          reader.close();
        }
      },
      annotations: () => [...this.annotations.values()],
    };
  }

  /**
   * What a thread's row reads from the thread alone (its messages, questions, annotations and swarm): the row with
   * what `decoratedRow` adds at read time left null in its place (the live sessions, the clock, the reply draft, the
   * project's name and combine, unsent comments, routines), and what that decoration reads.
   */
  private threadFacts(threadId: string): InboxThreadFacts | null {
    // A ghost thread is reached only through its parent thread: never a row (the list, unread, search, the Board, Tidy).
    if (this.ghostParents.has(threadId)) return null;
    const summary = this.threadSummary(threadId);
    if (!summary) return null;
    const root = this.messages.get(threadId)!;
    const all = this.threadMessages(threadId);
    // A run's report is no message the person sees (`isInboxRunNote`): never the row's last line, time, tick or look.
    const messages = all.filter((m) => !isInboxRunNote(m));
    const seqOf = (m: InboxMessage) => this.messageSeq.get(m.id) ?? 0;
    let lastPersonSeq = 0;
    let lastAgentAt: string | null = null;
    let lastAgent: InboxMessage | null = null;
    let waitingSince: string | null = null;
    let superMeta: InboxSuperEventMeta | null = null;
    let superEventCount = 0;
    // The last message with the Inbox's notes read past: rule 7 (Sent), "came back", and the row's delivery.
    const lastReal = lastNonNote(messages) ?? root;
    // A person's item is last: its delivery reads which session asked (`inboxAskingMessage`), from the
    // question states this one pass reads anyway.
    const askingStates = isPersonAuthor(lastReal.author) ? new Map<string, InboxQuestionState[]>() : null;
    for (const message of messages) {
      if (message.author.kind === "agent") lastAgent = message;
      if (message.super_event) {
        superMeta = message.super_event;
        superEventCount += Math.max(1, message.super_event.count ?? 1);
      }
      if (isPersonLook(message)) lastPersonSeq = Math.max(lastPersonSeq, this.lookSeq(message));
      if (message.author.kind === "agent") lastAgentAt = message.created_at;
      if (waitingSince === null || (askingStates && message.author.kind === "agent")) {
        const questions = this.questionsOf(message.id);
        if (waitingSince === null && questions.some((q) => q.state === "open" && !q.orphaned)) waitingSince = message.created_at;
        if (askingStates && message.author.kind === "agent") askingStates.set(message.id, questions.map((q) => q.state));
      }
    }
    const seenSeq = Math.max(root.person_seen_seq ?? 0, lastPersonSeq);
    const unseen = messages.filter((m) => m.author.kind === "agent" && seqOf(m) > seenSeq && !m.alert_held_until).length;
    // A reply that tags agents is read for each recipient by its own delivery:
    // it stays Sent until every session a connection wakes has it (an agent
    // that only reads the Inbox never holds it there).
    const recipients = isPersonAuthor(lastReal.author) && hasTags(lastReal) ? this.recipientsOf(lastReal) : null;
    const taggedChecked = (list: InboxSentRecipient[]): string | null => {
      const awaited = list.filter((r) => r.wakes || r.owner);
      // No owner and nothing that wakes (only agents that read the Inbox through MCP):
      // Sent until one of them reads the thread.
      if (awaited.length === 0) {
        const taken = (lastReal.tags ?? [])
          .map((t) => t.delivery?.at ?? t.read_at ?? null)
          .filter((at): at is string => at !== null)
          .sort();
        return taken[0] ?? null;
      }
      if (awaited.some((r) => r.delivered_at === null)) return null;
      return awaited.reduce<string | null>((latest, r) => (latest === null || r.delivered_at! > latest ? r.delivered_at : latest), null) ?? lastReal.created_at;
    };
    // Who settled it, when that was not the agent it was for: the mark's read, else its own delivery's.
    const readBy = recipients ? null : (root.agent_checked_seq ?? 0) >= seqOf(lastReal) ? root.agent_checked_by : lastReal.delivery?.read_by;
    const own = lastReal.delivery && (!lastReal.delivery.read_by || lastReal.delivery.read_by === root.agent_checked_by) ? lastReal.delivery : null;
    const sent =
      isPersonAuthor(lastReal.author)
        ? {
            at: lastReal.created_at,
            checked_at: recipients
              ? taggedChecked(recipients)
              : !own && (root.agent_checked_seq ?? 0) >= seqOf(lastReal)
                ? (root.agent_checked_at ?? null)
                : // Its recipient's own delivery or read, when the mark waits at a reply to another session.
                  (lastReal.delivery?.at ?? null),
            wakes: this.wakesRecipient(lastReal),
            ...(recipients ? { recipients } : {}),
            ...(readBy ? { read_by: readBy } : {}),
          }
        : null;
    const participants = this.participantsOf(messages);
    const waits = summary.questions.stopped || summary.questions.holds_up.length > 0
      ? inboxRowWaits(messages.filter((m) => !isUnlistedNote(m) && !m.alert_held_until).flatMap((m) => this.questionsOf(m.id)))
      : [];
    // An agent wrote after the person archived the thread (mail apps' rule):
    // it comes back to the list while something there waits (an agent
    // message after the archive the person has not looked at, a live
    // question still open or picked, or the person's reply after the archive
    // the agent has not read), and goes back to the archive on its own once
    // handled. Derived; the thread stays resolved until the person acts.
    const archiveSeq = this.archiveSeq(threadId);
    const agentAfterArchive = archiveSeq !== null && messages.some((m) => m.author.kind === "agent" && seqOf(m) > archiveSeq);
    // Mark read on a came-back thread sends it back to the archive: while
    // that read stands, the person's reply before it no longer holds it out.
    const readAt = this.readAt(root, messages);
    const replyUnread =
      readAt === null &&
      isPersonAuthor(lastReal.author) &&
      seqOf(lastReal) > (archiveSeq ?? 0) &&
      (root.agent_checked_seq ?? 0) < seqOf(lastReal) &&
      !lastReal.delivery;
    const backFromArchive =
      agentAfterArchive &&
      (messages.some((m) => m.author.kind === "agent" && seqOf(m) > archiveSeq! && seqOf(m) > seenSeq && !m.alert_held_until) ||
        summary.questions.open > 0 ||
        summary.questions.picked > 0 ||
        replyUnread);
    // The latest guided review has no answer from the person (shared/inbox/list.ts `inboxSectionOf`): no reply or
    // verdict after it (a verdict rides a reply), no Mark read after it (the Mark read closed it, as it closes
    // questions, until its Undo), and not before the archive line of a thread still archived.
    let latestGuide: InboxMessage | null = null;
    for (const message of messages) if (message.author.kind === "agent" && message.guide != null) latestGuide = message;
    const guideSeq = latestGuide ? seqOf(latestGuide) : 0;
    const guideUnanswered = latestGuide !== null && guideSeq > lastPersonSeq && guideSeq > (root.person_read_seq ?? 0) && !this.closedByArchive(latestGuide);
    // Action items whose Done, Can't do it or Skip waits in the reply draft (approval "inbox-action-items-in-reply").
    let draftDone = 0;
    let draftCant = 0;
    let draftSkipped = 0;
    for (const message of messages) {
      if (!isAgentAuthor(message.author)) continue;
      for (const q of this.questionsOf(message.id)) {
        if (!inboxActionInDraft(q)) continue;
        // The agent saw it done: it counts done, whatever the person had marked (their reason still goes).
        if (q.action_result?.by === "person" && q.action_result.outcome === "cant") draftCant += 1;
        else if (q.action_result?.by === "person" && q.action_result.outcome === "skip") draftSkipped += 1;
        else draftDone += 1;
      }
    }
    const statesOf = (message: InboxMessage) => askingStates?.get(message.id) ?? [];
    // The same "answers itself" test as the window's Send (`answersItself`): a saved pick, or an action item marked in the draft.
    const answersItself = (message: InboxMessage) => this.questionsOf(message.id).some((q) => (q.kind !== "action" && q.state === "picked") || inboxActionInDraft(q));
    const asking = askingStates ? inboxAskingMessage(messages, statesOf, inboxDefaultSkip(messages, statesOf), answersItself) : null;
    // An agent wrote last: the message the person's words would answer, by the Send's own rule (`inboxWordsDefault`).
    const lastAgentReal = lastReal.author.kind === "agent" ? lastReal : null;
    const reached = asking ?? (lastAgentReal ? (inboxWordsDefault(messages.slice(0, messages.indexOf(lastAgentReal) + 1), answersItself) ?? lastAgentReal) : null);
    const row = {
      ...summary,
      author: this.pooled(summary.author),
      questions: quietQuestions(summary.questions),
      ...this.latestPreview(root, messages, unseen > 0 ? seenSeq : null),
      ...(root.started_by_person && !root.thread_name?.trim() ? inboxRowSubjectLine(root.body, summary.subject) : {}),
      unsent: null,
      delivery: null,
      agent_after_archive: agentAfterArchive,
      back_from_archive: backFromArchive,
      read_at: readAt,
      // The 👍 on the latest agent message, while the Mark read it made still holds (a reaction on its own made none).
      ack: readAt !== null && lastAgent?.ack && !lastAgent.ack.standalone ? { label: lastAgent.ack.label, at: lastAgent.ack.at } : null,
      project: null,
      thread_name: root.thread_name ?? null,
      answered_not_sent: (root.resolved_at === null || backFromArchive) && summary.questions.open === 0 && summary.questions.picked > 0,
      // Rule 2a: every open question is in a Re-ask note that still waits (approval "inbox-reask").
      reask_pending: (root.resolved_at === null || backFromArchive) && this.reaskWaiting(messages),
      waiting_since: waitingSince,
      unseen,
      sent,
      guide: messages.some((m) => m.guide != null),
      ...(messages.filter((m) => m.guide != null).at(-1)?.guide?.walkthrough ? { guide_walkthrough: true } : {}),
      ...(guideUnanswered ? { guide_unanswered: true as const } : {}),
      // An agent's plan waits for Start or Send back (core inbox-plan-block.ts): Waiting on you, as an open question.
      ...((root.resolved_at === null || backFromArchive) && inboxPlanWaiting(messages, isInboxNote) ? { plan_waiting: true as const } : {}),
      last_agent_at: lastAgentAt,
      ...(root.started_by_person && root.to ? { addressee: { host: root.to.host, session: root.to.session } } : {}),
      // One session too when a script's post started the thread (`inboxScriptAuthor`; it has no session of its own):
      // the window draws that session, not the script, once it took the thread over (packages/inbox/scriptAuthor.ts).
      ...(participants.length > 1 || (participants.length === 1 && inboxScriptAuthor(root.author)) ? { participants } : {}),
      // With one agent too when its name is not its host's ("Oh My Pi" on a `pi` session): the held line names it so.
      ...(lastAgent?.author.kind === "agent" && (participants.length > 1 || inboxRuntimeNamed(lastAgent.author.host, lastAgent.author.name)) ? { last_agent: { host: lastAgent.author.host, ...(lastAgent.author.name ? { name: lastAgent.author.name } : {}), ...(lastAgent.author.session ? { session: lastAgent.author.session } : {}) } } : {}),
      // What the Stopped / Holds up badge holds (approval "inbox-row-badges"): the window's hover card.
      ...(waits.length > 0 ? { waits } : {}),
      ...(superMeta ? { super: null } : {}),
      ...(this.swarmsByThread.has(threadId) ? { swarm: true as const } : {}),
    };
    // Each message once: `asking` and `reached` are often `lastReal` or each other.
    const heads = new Map<InboxMessage, InboxRowMessage>();
    const head = (message: InboxMessage | null | undefined): InboxRowMessage | null => {
      if (!message) return null;
      let copy = heads.get(message);
      if (!copy) {
        heads.set(message, (copy = rowMessage(message)));
        copy.author = this.pooled(copy.author);
      }
      return copy;
    };
    return {
      row,
      root: head(root)!,
      lastReal: head(lastReal)!,
      asking: head(asking),
      reached: head(reached),
      askedBy: head(lastReal.reply_to ? this.messages.get(lastReal.reply_to) : undefined),
      ackNote: head(lastReal.ack?.note_id ? this.messages.get(lastReal.ack.note_id) : undefined),
      sent,
      recipients,
      superMeta,
      superEventCount,
      draftMarks: draftDone + draftCant + draftSkipped === 0 ? NO_DRAFT_MARKS : { done: draftDone, cant: draftCant, skipped: draftSkipped },
      guideUnanswered,
      decide: this.decideFactsIn(all),
      owner: this.pooled(this.ownerOf(all)),
      lastSent: undefined,
      nudge: undefined,
      codex: undefined,
      turnLast: undefined,
      permissionAnsweredAt: undefined,
      answeredAt: inboxPersonAnsweredAt(all),
      doneLog: packedDoneLog(inboxDoneLogOf(all)),
    };
  }

  private decideFactsIn(messages: readonly InboxMessage[]): InboxDecideFacts | null {
    const asks: InboxAskHead[] = [];
    for (const message of messages) {
      if (!isAgentAuthor(message.author) || message.alert_held_until || this.closedByArchive(message)) continue;
      let waits = false;
      for (const id of this.questionIdsOf(message.id)) if (this.questionsWaiting.has(id)) waits = true;
      if (waits) asks.push(askHead(message, this.questionRecords(message.id), this.pooled(message.author)));
    }
    return asks.length > 0 ? { asks, reask: this.reaskNotesIn(messages) } : null;
  }

  /** A thread's row from its facts and what is read at read time: the live sessions, the clock, the reply draft, the project, unsent comments, routines. */
  private decoratedRow(threadId: string, f: InboxThreadFacts, keyed = true): InboxListRow | null {
    const { root, lastReal, reached } = f;
    // A combined project's rows read the project it went into.
    const project = this.projectsById.get(this.canonicalProjectId(root.project_id));
    if (!project) return null;
    const picks = f.row.questions.picked;
    const draft = this.replyDrafts.get(threadId) ?? null;
    // Comments waiting for a Send: on attached files, the guided review, the messages (kept per thread).
    const comments = this.unsentAnnotations.get(threadId) ?? 0;
    const { done: draftDone, cant: draftCant, skipped: draftSkipped } = f.draftMarks;
    const unsent = draft !== null || picks > 0 || comments > 0 || draftDone + draftCant + draftSkipped > 0
      ? {
          reply_at: draft?.updated_at ?? null,
          picks,
          comments,
          ...(draftDone > 0 ? { done: draftDone } : {}),
          ...(draftCant > 0 ? { cant: draftCant } : {}),
          ...(draftSkipped > 0 ? { skipped: draftSkipped } : {}),
        }
      : null;
    const delivery = this.rowDelivery(f, root.resolved_at !== null && !f.row.agent_after_archive);
    // "Session ended" on the row: the session this thread would reach, by the rule the thread's note uses (a waking
    // connection, not heard from, with the grace). A person's reply with its own `to` is not owed to that session.
    const presence = this.deliveryPresence;
    const reachedSession = reached?.author.kind === "agent" ? reached.author.session : null;
    const movedAway = isPersonAuthor(lastReal.author) && !!lastReal.to;
    const resumes = (session: string | null | undefined) => !!session && presence?.launchResumes?.(root.id, session) === true;
    const askerGone = !!presence && root.resolved_at === null && !movedAway && reached?.wakes === true && !!reachedSession && !presence.askerLive(reachedSession) && !resumes(reachedSession);
    // Each reading is about its own session: a launched one that a reply starts again has not ended, another still has.
    const undelivered = delivery?.reason === "undelivered" && !resumes(this.replyAddressee(root, lastReal, f.askedBy)?.session);
    const sessionEnded = askerGone || undelivered;
    const facts = {
      ...f.row,
      unsent,
      delivery,
      project: { id: project.id, name: this.labeled(project).name },
      ...(f.superMeta ? { super: this.superSummaryOf(f.superMeta, f.superEventCount) } : {}),
    };
    const unseen = facts.unseen;
    // An action item's report that lands after agent news the person has not looked at: the row shows the news
    // (New), not Sent; `sent` stays on the row for its delivery tick. So does a routine's run divider (its run starting,
    // or one that didn't start) after an earlier run's result the person has not opened. So does the person's
    // coordinator's answer or plan reply (`isInboxCoordinatorReply`): the person has not seen what it answered.
    // The Inbox assistant could not place it: the person's message alone, to a session that never takes it.
    const unplaced = root.started_by_person === true && root.to?.host === INBOX_ASSISTANT_WAITING_HOST && lastReal.id === root.id;
    const sentNotLook = isInboxActionReport(lastReal) || isInboxRunDivider(lastReal) || isInboxCoordinatorReply(lastReal);
    const section = inboxSectionOf({ ...(sentNotLook && unseen > 0 ? { ...facts, sent: null } : facts), ...(unplaced ? { unplaced } : {}) });
    // In New only for the person's own unsent words or comments, or a guided review not answered: not bold.
    const shownOnly = inboxRowShownOnly(section, unseen, facts.answered_not_sent, unsent, f.guideUnanswered);
    const row: InboxListRow = { ...facts, ...(sessionEnded && section !== "quiet" ? { session_ended: true } : {}), section, unread: inboxRowUnread(section, unseen, shownOnly) };
    if (keyed && (f.decide || row.questions.open || row.questions.picked || row.questions.staged)) row.decide_key = this.decideKey(row, f);
    return row;
  }

  private decideKey(row: InboxListRow, f: InboxThreadFacts): string {
    const waiting = f.decide ? this.decideWaiting(f) : [];
    return waiting.length > 0 ? createHash("sha1").update(JSON.stringify(this.decisionCards(row, waiting, false))).digest("base64url") : "";
  }

  /**
   * The row's grey line (approval "inbox-row-latest-preview"): while an agent message is unread (after `unreadAfter`,
   * the look's seq), the newest of them; else the newest message, the Inbox's own notes read past (a 👍's, Mark
   * read's, a Tidy's). For an unnamed thread whose latest message is its first, whose title is that message's: only
   * a question it asks that the title does not say.
   * Reads one message's words (kept per record) and, for an answer with no words, the thread's questions.
   */
  private latestPreview(root: InboxMessage, messages: readonly InboxMessage[], unreadAfter: number | null): ReturnType<typeof inboxRowPreviewParts> {
    let latest: InboxMessage | null = null;
    for (let i = messages.length - 1; i >= 0 && !latest; i--) {
      const message = messages[i]!;
      if (unreadAfter !== null ? message.author.kind === "agent" && (this.messageSeq.get(message.id) ?? 0) > unreadAfter : !isInboxNote(message)) latest = message;
    }
    const titled = latest === root && !root.thread_name?.trim();
    if (!latest || (titled && (!isAgentAuthor(latest.author) || isInboxPermissionSession(latest.author.session)))) return { latest_preview: null };
    if (isPersonAuthor(latest.author)) {
      const kept = this.previewLines.get(latest);
      if (kept) return kept.line;
      const words = inboxRowPreviewWords(latest);
      const reply = latest;
      // No words of their own: the answers it carried, from the thread's questions (only then read).
      const answered = words ? undefined : messages.flatMap((m) => {
        if (!isAgentAuthor(m.author)) return [];
        const carried = this.questionsOf(m.id).filter((q) => q.sent_reply_id === reply.id);
        return isInboxPermissionSession(m.author.session) ? carried.map((q) => ({ ...q, permission: true })) : carried;
      });
      // Only comments (no words, no answers): their words, read only then, like the Last sent view's (`personLastSent`).
      const line = inboxRowPreviewParts({ message: latest, words, answered, comments: () => this.sentCommentWords(reply.thread_id, reply.id) });
      // Kept only when it is the reply's own words: its answers are read again each time, as their lines may land after it.
      if (words) this.previewLines.set(latest, { asks: "", line });
      return line;
    }
    // An agent message's questions as records with their state: the line needs only the kind, prompt and state, so
    // no wire copy of each (`questionsOf`) is made for every row of every rebuild.
    const closed = this.closedByArchive(latest);
    const questions = this.questionRecords(latest.id).map((record) => ({ kind: record.kind, prompt: record.prompt, state: inboxQuestionState(record, closed), answer: null }));
    if (titled) {
      const asking = questions.find((q) => q.kind !== "action" && (q.state === "open" || q.state === "picked"));
      if (!asking || titleAsks(this.threadSubject(root.id), asking.prompt)) return { latest_preview: null };
    }
    const asks = questions.map((q) => q.state).join(",");
    const kept = this.previewLines.get(latest);
    if (kept && kept.asks === asks) return kept.line;
    const line = inboxRowPreviewParts({ message: latest, questions });
    this.previewLines.set(latest, { asks, line });
    return line;
  }

  /** The live sessions the rows' delivery reads (the server's); null forgets them. */
  setDeliveryPresence(presence: InboxDeliveryPresence | null): void {
    this.changes += 1;
    this.deliveryPresence = presence;
  }

  private readonly deliveryAlerts = new Map<string, () => unknown>();

  /** A wake can time out or a claim can be abandoned without writing a record. Recheck only the
   * delivery flags the list actually used. A local read may already have picked up the change,
   * so the delivery watcher compares these with its own previous observation. */
  listDeliveryAlerts(): string {
    const active: string[] = [];
    for (const [key, ask] of this.deliveryAlerts) if (ask()) active.push(key);
    // Sorted: a row worked out again moves its keys to the end, which is no news.
    return JSON.stringify(active.sort());
  }

  /**
   * The live sessions as `listRows()` works rows out: each answer is noted with the call that gave it and the thread it
   * was for (`thread()`), so the next read can ask again and work out only the rows whose answers moved. `seen`: what
   * this read was already answered, by call. One read sees one answer: a session that ends between the check and a row
   * worked out again (or between two rows) would leave a row that does not match the answer noted beside it.
   */
  private recordingPresence(presence: InboxDeliveryPresence, memo: Pick<RowsMemo, "calls" | "callsOf" | "autoSendAfterMs">, seen: Map<string, unknown>, thread: () => string): InboxDeliveryPresence {
    const noted = <A extends unknown[], R>(name: string, fn: ((...args: A) => R) | undefined): ((...args: A) => R) | undefined => {
      if (!fn) return undefined;
      return (...args: A): R => {
        const key = `${name}\0${args.join("\0")}`;
        if (!seen.has(key)) seen.set(key, fn(...args));
        const answer = seen.get(key) as R;
        let call = memo.calls.get(key);
        if (!call) {
          const ask = askAgain(fn, args);
          memo.calls.set(key, (call = { ask, answer: JSON.stringify(answer) ?? "undefined", threads: new Set() }));
          if (name === "uncertain" || name === "notWoken" || name === "stuck" || name === "noTurn") this.deliveryAlerts.set(key, ask);
        }
        const id = thread();
        call.threads.add(id);
        const mine = memo.callsOf.get(id);
        if (mine) mine.add(key);
        else memo.callsOf.set(id, new Set([key]));
        return answer;
      };
    };
    const bound = <A extends unknown[], R>(fn: ((...args: A) => R) | undefined) => boundTo(presence, fn);
    return {
      connection: noted("connection", bound(presence.connection))!,
      askerLive: noted("askerLive", bound(presence.askerLive))!,
      hostOf: noted("hostOf", bound(presence.hostOf)),
      launchResumes: noted("launchResumes", bound(presence.launchResumes)),
      uncertain: noted("uncertain", bound(presence.uncertain)),
      notWoken: noted("notWoken", bound(presence.notWoken)),
      handed: noted("handed", handedIn(this.handover)),
      stuck: noted("stuck", bound(presence.stuck)),
      noTurn: noted("noTurn", bound(presence.noTurn)),
      autoSendAfterMs: memo.autoSendAfterMs,
      waitOf: noted("waitOf", bound(presence.waitOf)),
    };
  }

  /**
   * Where a person's message is addressed: its own `to`, or in a thread the person started, that thread's. Not when it
   * answers another session that wrote in it: the reply goes to that one (the thread's rule too). None for a message
   * only its tags get (`inboxTagsOnly`, Swarm's Add an agent): no session owns it.
   */
  private replyAddressee(root: InboxRowMessage, last: InboxRowMessage, askedBy: InboxRowMessage | null): InboxAddressee | null {
    const startedTo = root.started_by_person && root.to ? root.to : null;
    if (inboxTagsOnly(last, askedBy)) return null;
    return last.to ?? (startedTo && last.reply_to && !otherSessionThan(askedBy, startedTo) ? startedTo : null);
  }

  /** Whether `session` has the person's message `id` whatever became of its wake: it read it, or answered it. */
  hadBy(id: string, session: string): boolean {
    const message: InboxStoredMessage | undefined = this.messages.get(id);
    if (!message) return false;
    if (message.read_by_agent?.session === session || message.read_by_tagged?.includes(session)) return true;
    return this.threadMessages(message.thread_id).some((one) => one.reply_to === id && one.author.kind === "agent" && one.author.session === session);
  }

  /**
   * The thread's messages before its last (`lastId`) that a session never got, oldest first, each with that session.
   * `no_turn`: Claude Code took it and never ran it; not while the last message still waits for it too: they go in
   * together, and that one's line speaks for both. `stuck`: it is never sent to that session again, whatever goes there after it, and that session does not have it (`hadBy`).
   */
  private lostReplies(threadId: string, lastId: string | null): { message: InboxMessage; session: string; host: string | null; reason: "no_turn" | "stuck" }[] {
    const { noTurn, stuck } = this.deliveryPresence ?? {};
    const ids = this.candidatesByThread.get(threadId);
    if ((!noTurn && !stuck) || !ids) return [];
    const last = lastId === null ? undefined : this.deliveryCandidates.get(lastId);
    const found: { message: InboxMessage; session: string; host: string | null; reason: "no_turn" | "stuck" }[] = [];
    for (const id of ids) {
      const message = this.deliveryCandidates.get(id);
      if (!message || message.thread_id !== threadId || !isPersonAuthor(message.author) || isInboxNote(message)) continue;
      const waits = (one: InboxMessage, session: string) => this.pendingFor(one, session, { tags: true });
      for (const session of new Set([message.to?.session ?? this.askedSession(message), ...(message.tags ?? []).map((tag) => tag.session)])) {
        if (!session || !waits(message, session)) continue;
        const reason = id !== lastId && stuck?.(session, id) && !this.hadBy(id, session) ? "stuck" : !(last && waits(last, session)) && noTurn?.(session, id) ? "no_turn" : null;
        if (!reason) continue;
        const asked = message.to || !message.reply_to ? null : this.messages.get(message.reply_to)?.author;
        found.push({ message, session, reason, host: tagOf(message, session)?.host ?? message.to?.host ?? (asked?.kind === "agent" ? asked.host : null) });
      }
    }
    return found.length < 2 ? found : found.sort((a, b) => (this.messageSeq.get(a.message.id) ?? 0) - (this.messageSeq.get(b.message.id) ?? 0));
  }

  /**
   * Where the person's latest sent item in the thread is, for its list row:
   * the same inputs, gathered the same way, as the thread's delivery line
   * (packages/inbox/components/Thread.tsx, `deliveryLine` and `ackPillLine`),
   * decided by the one rule (`inboxDeliveryState`), so a row and its thread
   * agree. Memory only: a few map lookups per row.
   */
  private rowDelivery(f: InboxThreadFacts, resolved: boolean): InboxRowDelivery | null {
    // `asking`: the agent message whose session asked (`inboxAskingMessage`, the thread's rule), when a person's item is last.
    const { root, lastReal, asking, sent, recipients, askedBy } = f;
    const presence = this.deliveryPresence;
    // Not read (no presence): undefined, as the thread before it reads the session.
    const connectionOf = (session: string): InboxDeliveryConnection | null | undefined => {
      if (!presence) return undefined;
      const connection = presence.connection(session);
      return connection ? { busy: connection.busy, send_now: connection.send_now, ...(connection.held ? { held: true } : {}), ...(connection.inbox_off ? { inbox_off: true } : {}), ...(connection.polls ? { polls: true } : {}), ...(connection.link_command ? { link_command: connection.link_command } : {}) } : null;
    };
    const askerLive = (session: string): boolean => (presence ? presence.askerLive(session) : true);
    const uncertain = (session: string | null, itemId: string): boolean => (!!session && (presence?.uncertain?.(session, itemId) === true || presence?.notWoken?.(session, itemId) === true)) || (itemId === lastReal.id && lastReal.t3_removed === true);
    const stuck = (session: string | null, itemId: string): boolean => !!session && presence?.stuck?.(session, itemId) === true && !this.hadBy(itemId, session);
    const noTurn = (session: string | null, itemId: string): boolean => !!session && presence?.noTurn?.(session, itemId) === true;
    const handed = (session: string | null, itemId: string): boolean => !!session && (presence?.handed ?? ((s: string, id: string) => this.handover.handedTo(s).includes(id)))(session, itemId);
    // How long it waited on a busy session, and whether it goes in by itself (approval "inbox-busy-agent-reply"):
    // the server's clock while it waits, the item's own record once the Inbox marked it.
    const waitOf = (item: InboxRowMessage, session: string | null) => {
      const clock = session ? (presence?.waitOf?.(session, item.id) ?? null) : null;
      const ack = !!item.ack_of && !INBOX_AUTO_SEND_ACK_NOTES;
      return {
        waitingSince: clock?.since ?? item.wait_started_at ?? null,
        autoSince: clock?.autoSince ?? null,
        sendingSince: clock?.sendingSince ?? null,
        nowBy: item.deliver_now_by ?? null,
        nowAt: item.deliver_now_at ?? null,
        intoTurn: item.delivery?.into_turn ?? null,
        autoSendAfterMs: ack ? null : (presence?.autoSendAfterMs ?? null),
        // "Sending" past its first minute reads queued (inboxNotTakenYet): by the store's clock.
        now: this.now().getTime(),
      };
    };
    const waitWire = (decision: InboxDeliveryDecision) => ({
      ...(decision.wait ? { waiting_since: decision.wait.since, steerable: decision.wait.steerable, auto_send_at: decision.wait.autoSendAt } : {}),
      // Its "Sending" minute's start, so the window turns the row with the thread (rowWait).
      ...(decision.wait?.sending ? { sending_since: decision.wait.sending.from } : {}),
      ...(decision.autoAfterMin !== undefined ? { auto_after_min: decision.autoAfterMin } : {}),
      ...(decision.turnEnded ? { turn_ended: true } : {}),
    });
    /** What it waits on in T3 Code. Handed over, only that T3 holds it is news. */
    const t3WaitWire = (wait: InboxT3Wait | null, decision: InboxDeliveryDecision) => {
      if (!wait || decision.state !== "queued") return {};
      if (wait === "queued") return { t3_queued: true as const };
      return decision.reason === "handed" ? {} : { t3_wait: wait };
    };

    // One its session never got, whatever came after it: the row says so.
    const all = this.lostReplies(root.id, lastReal.id);
    const [lost] = all;
    if (lost) return { kind: lost.message.reply_to ? "reply" : "message", state: "undelivered", reason: lost.reason, send_now: false, message_id: lost.message.id, at: null, host: lost.host, name: null, lost: all.map((one) => `${one.message.id} ${one.session}`) };

    if (isPersonAuthor(lastReal.author)) {
      // Only its tags get it (`inboxTagsOnly`): no owner's delivery to show.
      if (isInboxNote(lastReal) || lastReal.passed_on || inboxTagsOnly(lastReal, askedBy)) return null;
      const last = lastReal;
      const startedTo = root.started_by_person && root.to ? root.to : null;
      const lastTo = this.replyAddressee(root, last, askedBy);
      const repliedTo = lastTo ? undefined : askedBy;
      const askedSession = repliedTo?.author.kind === "agent" && repliedTo.author.session ? repliedTo.author.session : null;
      const wakingSession = askedSession && repliedTo?.wakes === true ? askedSession : null;
      const replySession = lastTo?.session ?? askedSession;
      const replyWaiting = !!replySession && !last.delivery && !(lastTo === null && sent?.checked_at);
      const connection = replyWaiting ? connectionOf(replySession!) : undefined;
      const kind = last.reply_to ? "reply" : "message";
      // The T3 wake says why it cannot go in now: the row waits on T3, as the thread's line does.
      const t3Wait = !last.delivery && !last.taken_back_at ? inboxT3WaitOf(last) : null;
      if (lastTo) {
        const to = last.delivery ?? last.to ?? lastTo;
        // "Claude Code (another session)": a reply sent to another session of the asker's own host.
        const another =
          !!last.to &&
          !!last.reply_to &&
          askedBy?.author.kind === "agent" &&
          askedBy.author.host !== null &&
          askedBy.author.host === to.host &&
          askedBy.author.session !== to.session;
        const decision = inboxDeliveryState({
          delivered: !!last.delivery,
          stuck: !last.delivery && stuck(lastTo.session, last.id),
          noTurn: !last.delivery && noTurn(lastTo.session, last.id),
          handed: !last.delivery && handed(lastTo.session, last.id) && !uncertain(lastTo.session, last.id),
          waitsOnT3: t3Wait !== null,
          undelivered: !last.delivery && !askerLive(lastTo.session),
          askerEnded: false,
          wakes: !uncertain(lastTo.session, last.id),
          sendingNow: !!last.deliver_now_at,
          connection,
          ...waitOf(last, lastTo.session),
        });
        return {
          kind,
          state: decision.state,
          reason: decision.reason,
          send_now: decision.sendNow,
          message_id: last.id,
          at: last.delivery?.at ?? null,
          host: to.host ?? null,
          name: null,
          ...(another ? { another_session: true } : {}),
          ...waitWire(decision),
          ...((decision.reason === "undelivered" || decision.reason === "away") && this.goneOrClaimed(last.id, lastTo.session) ? { may_have_gone: true } : {}),
          ...t3WaitWire(t3Wait, decision),
        };
      }
      // A reply that tags agents: the owner's own delivery, never another recipient's.
      const deliveredAt = recipients
        ? (last.delivery?.at ?? recipients.find((r) => r.owner)?.delivered_at ?? null)
        : (sent?.checked_at ?? null);
      // The session that asked (the thread's own rule, with its defaults): called ended only when its message
      // came through a waking connection and the Inbox has not heard from it (with the grace). Never for a reply to a
      // script's post (`inboxSessionlessSend`, its own question answered): that reply is the script's, not that session's.
      const askingAuthor = asking?.author.kind === "agent" ? asking.author : null;
      const toScript = !!repliedTo && inboxSessionlessSend(repliedTo);
      const askerEnded = !resolved && !toScript && asking?.wakes === true && !!askingAuthor?.session && !askerLive(askingAuthor.session);
      const decision = inboxDeliveryState({
        delivered: !!deliveredAt,
        stuck: replyWaiting && stuck(replySession, last.id),
        noTurn: replyWaiting && noTurn(replySession, last.id),
        handed: replyWaiting && handed(replySession, last.id) && !uncertain(replySession, last.id),
        waitsOnT3: t3Wait !== null,
        undelivered: false,
        askerEnded,
        wakes: (wakingSession !== null || (askedSession !== null && connection != null)) && !uncertain(replySession, last.id),
        sendingNow: !!last.deliver_now_at,
        connection,
        ...waitOf(last, replySession),
      });
      // Named for the session it goes to: the thread's first agent, unless it answers another one.
      const first = root.author.kind === "agent" ? root.author : null;
      const author = repliedTo?.author.kind === "agent" && otherSessionThan(repliedTo, first ?? startedTo) ? repliedTo.author : first;
      return {
        kind,
        state: decision.state,
        reason: decision.reason,
        send_now: decision.sendNow,
        message_id: last.id,
        at: deliveredAt,
        host: author?.host ?? null,
        name: author?.name ?? null,
        // A script's post (no session, host or name): the window names it "Script" (packages/inbox/scriptAuthor.ts).
        ...(inboxScriptAuthor(author) ? { script: true as const } : {}),
        ...(decision.state === "delivered" && sent?.read_by ? { read_by: sent.read_by } : {}),
        ...(decision.reason === "ended" && askingAuthor ? { asking: { host: askingAuthor.host ?? null, name: askingAuthor.name ?? null } } : {}),
        ...waitWire(decision),
        ...t3WaitWire(t3Wait, decision),
      };
    }

    // 👍 Looks good on the latest agent message (the thread's `ackPillLine`): sent through, not withdrawn.
    const target = lastReal;
    const ack = target.ack;
    if (!isAgentAuthor(target.author) || !ack || ack.not_sent) return null;
    const base = { kind: "ack" as const, message_id: target.id, host: target.author.host ?? null, name: target.author.name ?? null, send_now: false, ...(inboxScriptAuthor(target.author) ? { script: true as const } : {}) };
    const note = ack.note_id ? f.ackNote : null;
    const deliveredAt = note?.delivery?.at ?? ack.seen_at ?? null;
    if (deliveredAt) {
      const decision = inboxDeliveryState({ delivered: true, undelivered: false, askerEnded: false, wakes: true, sendingNow: false, connection: undefined, ...(note ? waitOf(note, target.author.session ?? null) : {}) });
      return { ...base, state: "delivered", reason: "delivered", at: deliveredAt, ...waitWire(decision) };
    }
    if (ack.settled_seq == null) return { ...base, state: "queued", reason: "ack_pending", at: null };
    if (target.wakes === true && ack.note_id) {
      const session = target.author.session;
      const decision = inboxDeliveryState({
        delivered: false,
        undelivered: false,
        askerEnded: false,
        wakes: true,
        sendingNow: !!note?.deliver_now_at,
        connection: session ? connectionOf(session) : undefined,
        ...(note ? waitOf(note, session ?? null) : {}),
      });
      // A 👍 offers no Send now of its own (it asks nothing of the agent), and waits for the turn to end (INBOX_AUTO_SEND_ACK_NOTES).
      return { ...base, state: decision.state === "sending" ? "sending" : "queued", reason: decision.reason, at: null, ...waitWire(decision) };
    }
    return { ...base, state: "saved", reason: "reads", at: null };
  }

  /**
   * The list's rows of `inbox`, newest activity first: every thread, or one project's
   * (`projectId`), or the threads an agent session sent any message in
   * (`session`: the threads it started, joined or replied in).
   */
  listRows(filter: { inbox: InboxScope; projectId?: string | null; session?: string | null }): InboxListRow[];
  listRows(filter: { inbox?: InboxScope; projectId?: string | null; session?: string | null } = {}): InboxListRow[] {
    const presence = this.deliveryPresence;
    const rows = presence?.onePass ? presence.onePass(() => this.listRowsRead(filter)) : this.listRowsRead(filter);
    return (filter.inbox ?? "all") === "all" ? rows : rows.filter((row) => this.inboxes.holds(filter.inbox, row.thread_id));
  }

  private listRowsRead(filter: { projectId?: string | null; session?: string | null }): InboxListRow[] {
    if (filter.projectId || filter.session) return this.buildRows(filter);
    // Without live sessions, rowDelivery reads handoffs directly and recordingPresence cannot track them.
    const presence = this.deliveryPresence;
    const handedVersion = presence ? null : this.handover.handedVersion();
    const autoSendAfterMs = presence?.autoSendAfterMs;
    const seen = new Map<string, unknown>();
    const now = this.now().getTime();
    // A clock correction during a read can put a queued row back inside its sending minute.
    // Rebuild once without caching, even if the clock keeps moving backwards.
    const afterRollback = () => {
      this.rowsMemo = null;
      return this.buildRows(filter);
    };
    let memo = this.rowsMemo;
    // Before `at`: the clock was set back, and a tick that turned `queued` may be `sending` again.
    if (memo && !(memo.changes === this.changes && memo.presence === presence && memo.autoSendAfterMs === autoSendAfterMs && memo.handedVersion === handedVersion && now >= memo.at)) memo = null;
    const stale = new Set(memo?.dirty);
    if (memo) {
      for (const [key, { ask, answer, threads }] of memo.calls) {
        const said = ask();
        seen.set(key, said);
        if ((JSON.stringify(said) ?? "undefined") !== answer) for (const id of threads) stale.add(id);
      }
      for (const row of memo.rows) if (now >= sendingEndsAt(row)) stale.add(row.thread_id);
      if (!stale.size) return this.now().getTime() < now ? afterRollback() : memo.rows.slice();
    }
    // Forgotten until this read is whole: one that throws midway leaves nothing half kept.
    this.rowsMemo = null;
    const next: RowsMemo = { dirty: new Set(), changes: this.changes, presence, autoSendAfterMs, handedVersion, calls: memo?.calls ?? new Map(), callsOf: memo?.callsOf ?? new Map(), rows: [], at: now };
    if (!memo) this.deliveryAlerts.clear();
    for (const id of stale) {
      for (const key of next.callsOf.get(id) ?? []) {
        const call = next.calls.get(key)!;
        call.threads.delete(id);
        if (call.threads.size) continue;
        next.calls.delete(key);
        this.deliveryAlerts.delete(key);
      }
      next.callsOf.delete(id);
    }
    let thread = "";
    if (presence) this.deliveryPresence = this.recordingPresence(presence, next, seen, () => thread);
    try {
      if (memo) {
        next.rows = memo.rows.filter((row) => !stale.has(row.thread_id));
        for (thread of stale) {
          const row = this.listRow(thread);
          if (row) next.rows.push(row);
        }
        next.rows.sort(newestRowFirst);
      } else next.rows = this.buildRows(filter, (id) => void (thread = id));
    } finally {
      this.deliveryPresence = presence;
    }
    next.at = this.now().getTime();
    if (next.at < now) return afterRollback();
    this.rowsMemo = next;
    return next.rows.slice();
  }

  /** `listRows` built from the store, every row worked out again. */
  private buildRows(filter: { projectId?: string | null; session?: string | null }, onThread?: (threadId: string) => void): InboxListRow[] {
    // One index of the sent comments for this build, made on first need (`sentCommentWords`).
    this.rowCommentWords = null;
    try {
      return this.buildRowsOnce(filter, onThread);
    } finally {
      this.rowCommentWords = undefined;
    }
  }

  /** From the summaries alone: no message is read for a thread whose summary is kept. */
  private buildRowsOnce(filter: { projectId?: string | null; session?: string | null }, onThread?: (threadId: string) => void): InboxListRow[] {
    const out: InboxListRow[] = [];
    const candidates = filter.session ? this.threadsSessionWroteIn(filter.session) : this.records.threadsWithMessages();
    for (const threadId of candidates) {
      if (filter.projectId) {
        const facts = this.summaryOf(threadId);
        if (!facts || !this.sameProject(facts.root.project_id, filter.projectId)) continue;
      }
      onThread?.(threadId);
      const row = this.listRow(threadId);
      if (row) out.push(row);
    }
    return out.sort(newestRowFirst);
  }

  /** Every thread an agent session (on any host) wrote a message in, taken back or not. */
  private threadsSessionWroteIn(session: string): ReadonlySet<string> {
    return this.messageIndexes.agentThreadsBySession.get(session) ?? EMPTY_IDS;
  }

  /** The threads a session wrote in or the person wrote to it in, in the order they began. */
  private threadsOfSession(session: string): string[] {
    const threads = new Set([...this.threadsSessionWroteIn(session), ...(this.messageIndexes.personTo.get(session)?.keys() ?? [])]);
    return [...threads].sort((a, b) => (this.messageSeq.get(a) ?? 0) - (this.messageSeq.get(b) ?? 0));
  }

  /** Whether `session` wrote in a thread of the project (or one combined with it): no thread is read from disk. */
  wroteInProject(session: string, projectId: string): boolean {
    for (const threadId of this.threadsSessionWroteIn(session)) {
      const facts = this.summaryOf(threadId);
      if (facts && this.sameProject(facts.root.project_id, projectId)) return true;
    }
    return false;
  }

  /**
   * Lightweight summary dates for every thread `session` wrote in, for `createSharedSessions` (`inbox-shared-session.ts`):
   * avoids building full decorated rows (delivery, launch checks, sorting) or scanning unrelated threads.
   */
  sessionThreadDates(session: string): { thread_id: string; resolved_at: string | null; last_at: string }[] {
    const out: { thread_id: string; resolved_at: string | null; last_at: string }[] = [];
    for (const threadId of this.threadsSessionWroteIn(session)) {
      const facts = this.summaryOf(threadId);
      if (!facts || !this.projectsById.has(this.canonicalProjectId(facts.root.project_id))) continue;
      out.push({ thread_id: threadId, resolved_at: facts.row.resolved_at, last_at: facts.row.last_at });
    }
    return out;
  }

  /**
   * The rows of the threads that may hold unsent work, for the Drafts read:
   * the rows `listRows()` gives whose `unsent` is set, and maybe a few more
   * (the caller filters on `unsent` as before). Only these rows are built, not
   * the whole list. A row's `unsent` comes from four places (`listRow`): its
   * reply draft, its comments waiting for a Send, a picked question, and an
   * action item whose result waits in the draft. A question counts here when
   * it holds an answer or an action result not sent yet, which every picked
   * question and every action item in the draft does.
   */
  unsentRows(options: { inbox: InboxScope; openOnly?: boolean }): InboxListRow[];
  unsentRows(options: { inbox?: InboxScope; openOnly?: boolean } = {}): InboxListRow[] {
    const build = (): InboxListRow[] => {
      const threads = new Set<string>([...this.replyDrafts.keys(), ...this.unsentAnnotations.keys()]);
      for (const id of this.unsentAnswers) {
        const threadId = this.messageThread(this.questionMessage(id));
        if (threadId) threads.add(threadId);
      }
      const out: InboxListRow[] = [];
      for (const threadId of threads) {
        if (!this.inboxes.holds(options.inbox, threadId)) continue;
        if (options.openOnly) {
          const facts = this.summaryOf(threadId);
          if (!facts || inboxRowArchived(facts.row)) continue;
          const row = this.decoratedRow(threadId, facts);
          if (row) out.push(row);
        } else {
          const row = this.listRow(threadId);
          if (row) out.push(row);
        }
      }
      return out;
    };
    const presence = this.deliveryPresence;
    return presence?.onePass ? presence.onePass(build) : build();
  }

  /**
   * Decision mode's projection (approval "inbox-decision-mode", brief §10):
   * every question and action item that waits on the person (core's
   * `inboxQuestionWaitsOnPerson`) plus staged marks awaiting Send, across threads, in
   * queue order. What a waiting Re-ask note lists is left out, since the
   * agent is about to ask it again (per note, so a thread where one session
   * was asked to re-ask still shows another session's questions); a thread
   * whose every open question is listed (the list puts it in Sent) shows
   * nothing. Read only; no record.
   */
  /**
   * With `only`: whole decisions for those threads alone, and for every thread with any (those too) how many wait in
   * `counts`, the number its decisions would be: a window that draws a few threads' cards and the rest's counts reads
   * kilobytes, not every card in the store. `bare`: no excerpt and no pictures (Decide's queue index, `summary=1`, reads
   * ids, threads and the order alone, and building every card's excerpt was most of its time). `without`: threads left
   * out (snoozed) before the order is made, so one the window cannot see never moves the others.
   */
  openDecisions(filter: { inbox: InboxScope; projectId?: string | null; only?: ReadonlySet<string>; counts?: Map<string, number>; bare?: boolean; without?: ReadonlySet<string> }): InboxDecision[];
  openDecisions(filter: { inbox?: InboxScope; projectId?: string | null; only?: ReadonlySet<string>; counts?: Map<string, number>; bare?: boolean; without?: ReadonlySet<string> } = {}): InboxDecision[] {
    const candidates: InboxDecisionCandidate[] = [];
    const asking = this.everyThreadOrNull() ?? this.threadsOfLiveQuestions(this.questionsWaiting);
    for (const threadId of this.records.threadsWithMessages()) {
      if (!asking.has(threadId) || filter.without?.has(threadId) || !this.inboxes.holds(filter.inbox, threadId)) continue;
      let facts: InboxThreadFacts | null = null;
      let waiting: { message: InboxAskHead; question: InboxQuestion }[] | null;
      if (this.scanEveryThread) {
        waiting = this.decideByReading(threadId, filter.projectId);
      } else {
        facts = this.summaryOf(threadId);
        waiting = facts?.decide && !(filter.projectId && !this.sameProject(facts.root.project_id, filter.projectId)) ? this.decideWaiting(facts) : null;
      }
      if (!waiting || waiting.length === 0) continue;
      const row = facts ? this.decoratedRow(threadId, facts, false) : this.listRow(threadId);
      if (!row) continue;
      filter.counts?.set(threadId, waiting.length);
      if (filter.only && !filter.only.has(threadId)) continue;
      candidates.push(...this.decisionCards(row, waiting, filter.bare === true));
    }
    return orderInboxDecisions(candidates);
  }

  /** A thread's decisions as `openDecisions` answers them. A row's `decide_key` is made of these, so all a card shows is in it. */
  private decisionCards(row: Pick<InboxListRow, "thread_id" | "subject" | "thread_name" | "project" | "section">, waiting: readonly { message: InboxAskHead; question: InboxQuestion }[], bare: boolean): InboxDecisionCandidate[] {
    const candidates: InboxDecisionCandidate[] = [];
    const threadId = row.thread_id;
    // The thread's own folder: `row.project` is the head of a combined project.
    const root = this.projectRepo ? this.threadProject(threadId)?.root : undefined;
    const repo = root ? (this.projectRepo!(root) ?? null) : null;
    const project = this.projectRepo ? { ...row.project, repo } : row.project;
    for (const { message, question } of waiting) {
      const author = message.author;
      const session = {
        key: author.session ? `s:${author.host ?? ""}\u0000${author.session}` : `m:${message.id}`,
        host: author.host,
        session: author.session,
        name: author.name,
        wakes: message.wakes === true,
      };
      const thread = { id: threadId, subject: row.subject, thread_name: row.thread_name, project, section: row.section };
      const permission = isInboxPermissionSession(author.session);
      const command = permission ? inboxPermissionCommandLine(message.body ?? "", question.prompt) : null;
      if (bare) {
        // The queue index keeps a permission's command line: the browser notification shows it (notify.ts).
        candidates.push({
          seq: this.messageSeq.get(message.id) ?? 0,
          decision: { id: `${message.id}/${question.key}`, question, ...(command ? { command_preview: command } : {}), message: { id: message.id, created_at: message.created_at, author: message.author, excerpt: null }, pictures: { inline: [], attachments: [] }, thread, session },
        });
        continue;
      }
      const from = this.projectRepo ? this.askFromProject(threadId, message.id) : null;
      const fromRepo = from ? this.projectRepo!(from.root) : undefined;
      const ownChoices = new Set(question.choices.flatMap((c) => (c.image ? [c.image.src] : [])));
      const inBlock = (ref: string) =>
        ownChoices.has(ref) ||
        [question.context ?? "", ...question.choices.flatMap((c) => [c.label, c.description ?? ""])].some((text) => text.includes(ref));
      // Another question's picture choices are that question's options, not this one's context: left out, unless
      // this question shows the same picture too.
      const otherChoices = new Set((message.choicePictures ?? []).filter((other) => other.key !== question.key).flatMap((other) => other.srcs));
      const images = (message.inline_images ?? [])
        // Pictures only: a sound or video the text plays is a file of the thread too, never a card's picture.
        .filter((image) => image.kind === "image")
        .filter((image) => !otherChoices.has(image.ref) || inBlock(image.ref))
        .sort((a, b) => Number(inBlock(b.ref)) - Number(inBlock(a.ref)));
      candidates.push({
        seq: this.messageSeq.get(message.id) ?? 0,
        decision: {
          id: `${message.id}/${question.key}`,
          question,
          ...(command ? { command_preview: command } : {}),
          message: { id: message.id, created_at: message.created_at, author: message.author, excerpt: permission ? null : (message.excerpt ?? null), ...(from ? { repo: fromRepo === undefined ? null : (fromRepo ?? repo) } : {}) },
          pictures: {
            inline: images.map((image) => ({
              attachment_id: image.id,
              ref: image.ref,
              name: image.name,
              media_type: image.media_type ?? null,
              width: image.width ?? null,
              height: image.height ?? null,
            })),
            attachments: (message.attachments ?? []).map((file) => ({
              attachment_id: file.id,
              name: file.name,
              kind: file.kind,
              size: file.size,
              media_type: file.media_type ?? null,
              paths: [file.path, ...(file.named_path ? [file.named_path] : [])],
            })),
          },
          thread,
          session,
        },
      });
    }
    return candidates;
  }

  /** A thread's questions that wait on the person, from its summary alone. */
  private decideWaiting(facts: InboxThreadFacts): { message: InboxAskHead; question: InboxQuestion }[] {
    const waiting: { message: InboxAskHead; question: InboxQuestion }[] = [];
    // What a waiting Re-ask note lists is about to be asked again: left out, per note (so per session).
    const reasked = this.reaskListedOf(facts.decide!.reask, true);
    for (const message of facts.decide!.asks) {
      for (const record of message.questions) {
        const question = toInboxQuestion(record, false);
        // A listed question the person picked since still waits for their Send (as the list's rule 2a reads it).
        if (question.state === "open" && reasked.has(`${message.id}/${question.key}`)) continue;
        // A staged Done or Can't do it still needs Send. A mark in the automatic Undo window does not (`mayDecide`).
        waiting.push({ message, question });
      }
    }
    return waiting;
  }

  /** `decideWaiting` worked out from the thread's messages (`kept().scanEveryThread`'s reference). Null: no row. */
  private decideByReading(threadId: string, projectId: string | null | undefined): { message: InboxAskHead; question: InboxQuestion }[] | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return null;
    if (projectId && !this.sameProject(root.project_id, projectId)) return null;
    const waiting: { message: InboxAskHead; question: InboxQuestion }[] = [];
    const reasked = this.reaskListedIds(threadId);
    for (const message of this.threadMessages(threadId)) {
      if (!isAgentAuthor(message.author) || message.alert_held_until || this.closedByArchive(message)) continue;
      for (const question of this.questionsOf(message.id)) {
        const reask = question.state === "open" && reasked.has(`${message.id}/${question.key}`);
        const staged = !question.orphaned && question.state === "picked" && inboxActionInDraft(question);
        if (!reask && (inboxQuestionWaitsOnPerson(question) || staged)) waiting.push({ message: askHead(message, this.questionRecords(message.id)), question });
      }
    }
    return waiting;
  }

  /** The list, placed in its sections; a project filter keeps the sections and drops other rows. */
  listSections(projectId: string | null, inbox: InboxScope): InboxListSection[] {
    return inboxListSections(this.listRows({ inbox, projectId }));
  }

  /**
   * When the person marked the thread read, while that still holds: the
   * thread is open, and no message came after the Mark read except a
   * set-aside note it sent or a note no window draws (`isInboxUndrawnNote`).
   * Null otherwise. Derived, so an agent's next
   * message (or the person's reply) ends it without a write.
   */
  private readAt(root: InboxMessage, messages: readonly InboxMessage[] = this.threadMessages(root.id)): string | null {
    const readSeq = root.person_read_seq;
    if (readSeq == null) return null;
    // On an archived thread only a Mark read after the archive line counts (a thread that came back).
    const archiveSeq = this.archiveSeq(root.id);
    if (archiveSeq !== null && readSeq <= archiveSeq) return null;
    for (const message of messages) {
      if ((message.set_aside || isUnlistedNote(message) || isInboxUndrawnNote(message)) && isPersonAuthor(message.author)) continue;
      if ((this.messageSeq.get(message.id) ?? 0) > readSeq) return null;
    }
    return root.person_read_at ?? null;
  }

  /**
   * Mark read (`read`), or move it back (Undo, the pressed button). Mark read
   * moves the thread to Quiet without archiving it: every question still
   * waiting on the person (open, or picked and not sent) is closed as a skip
   * (`set_aside`), and the thread counts as looked at. It
   * comes back when an agent writes again. Moving back reopens the questions
   * that Mark read closed (not an earlier one's) exactly as they were, a
   * saved pick included (its revision goes up by one, so a pick in flight is
   * refused rather than lost). No write when nothing changes. An archived
   * thread refuses. `keepAck` (Mark unread's move back): a 👍 standing on the
   * Mark read stays, since the person did not take it back, and the reopened
   * notes wait out the Undo window (`tellSetAside` writes them). `questions` false (an agent's
   * command, `plannotator inbox threads read`): the read mark alone; no question is closed or
   * reopened, so nothing is said to an agent in the person's name.
   */
  markRead(threadId: string, read: boolean, keepAck = false, questions = true): InboxListRow {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    // An archived thread refuses, except for what an agent wrote after the
    // archive line (a thread that came back): Mark read handles that part,
    // and the thread goes back to the archive.
    if (root.resolved_at !== null && !this.agentAfterArchive(threadId)) {
      throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    }
    const members = this.threadMessages(threadId);
    const records = members.filter((m) => m.author.kind === "agent" && !this.closedByArchive(m)).flatMap((m) => this.questionRecords(m.id));
    if (read) {
      const waiting = records.filter((r) => {
        if (!questions) return false;
        const state = inboxQuestionState(r, false);
        // An action item the person marked (in their reply draft, or its Undo window running) is theirs: Mark read leaves it.
        return state === "open" || (state === "picked" && r.kind !== "action");
      });
      let latestAgent = 0;
      for (const m of members) if (m.author.kind === "agent") latestAgent = Math.max(latestAgent, this.messageSeq.get(m.id) ?? 0);
      if (this.readAt(root, members) === null || waiting.length > 0) {
        const at = this.stamp();
        // This Mark read's identity: the seq of its root line, kept on each
        // question it closes, so its Undo reopens exactly those.
        const readSeq = this.seq + 1;
        this.appendMessage(
          {
            ...root,
            person_read_seq: readSeq,
            person_read_at: at,
            person_seen_seq: Math.max(root.person_seen_seq ?? 0, latestAgent),
            // The look before, so an Undo puts unseen news back as it was.
            person_seen_before_read: root.person_seen_seq ?? null,
          },
          at,
        );
        for (const record of waiting) {
          this.appendQuestion(
            {
              ...record,
              // An action item keeps no answer: set aside is its whole state.
              answer: record.kind === "action" ? null : inboxSkipAnswer({ key: record.key, kind: record.kind, prompt: record.prompt }, { byReply: false }),
              revision: record.revision + 1,
              set_aside: {
                at,
                read_seq: readSeq,
                previous: {
                  answer: record.answer,
                  revision: record.revision,
                  sent_revision: record.sent_revision,
                  picked_by: record.picked_by,
                  picked_at: record.picked_at,
                  ...(record.kind === "action" ? { action_result: record.action_result ?? null } : {}),
                },
              },
            },
            at,
          );
        }
      } else if ((root.person_seen_seq ?? 0) < latestAgent) {
        // The look was taken back (takeLookBack) and the Mark read still stands: give the look back. A new Mark read
        // here would lose the questions the standing one closed, which Move back reopens by its seq.
        this.appendMessage({ ...root, person_seen_seq: latestAgent }, this.stamp());
      }
    } else {
      // Undo reopens only what its own Mark read closed (owner ruling
      // 2026-10-12): a question an earlier Mark read set aside, and told the
      // agent about, stays closed. With no Mark read on the root there is
      // nothing to undo.
      const closed = questions ? records.filter((r) => this.closedByThisRead(r, root)) : [];
      if (root.person_read_seq != null || closed.length > 0) {
        const at = this.stamp();
        // Move back withdraws a 👍 standing on this Mark read too, so the agent never sees a 👍
        // on a thread the person moved back to the top.
        // A delivered one stays: the agent has it, and the message takes no second one. A reaction on its own
        // (`standalone`) made no Mark read, so it stays too.
        for (const message of keepAck ? [] : members) {
          if (message.author.kind === "agent" && message.ack && !message.ack.standalone && root.person_read_seq != null && message.ack.read_seq === root.person_read_seq && this.ackDeliveredAt(message.ack) === null) {
            this.appendMessage({ ...message, ack: null }, at);
          }
        }
        // The agent was already told not to wait on some of these: tell it
        // they are open again, one note per asking message, so it does not
        // go on believing it need not wait.
        const told = this.toldSetAside(members);
        const byMessage = new Map<string, InboxQuestionRecord[]>();
        for (const record of closed) {
          if (!told.has(record.id) || record.superseded_by) continue;
          const list = byMessage.get(record.message_id) ?? [];
          list.push(record);
          byMessage.set(record.message_id, list);
        }
        // Mark unread's move back holds its reopened notes until its Undo window has passed (`tellSetAside`), so
        // Mark unread then Undo tells the agent nothing; the hold is saved on the root (`reopen_held_at`). A move
        // back while such notes are held keeps holding them.
        const hold = keepAck || root.reopen_held_at != null;
        if (root.person_read_seq != null) {
          // While the read still holds (no message since), the look it counted
          // is taken back too, so news it hid is news again.
          const restoreLook = this.readAt(root, members) !== null && root.person_seen_before_read !== undefined;
          this.appendMessage(
            {
              // Read again: in a one-message thread the root is the agent message whose ack was just withdrawn.
              ...this.messages.get(threadId)!,
              person_read_seq: null,
              person_read_at: null,
              ...(restoreLook ? { person_seen_seq: root.person_seen_before_read } : {}),
              person_seen_before_read: undefined,
              ...(keepAck && byMessage.size > 0 ? { reopen_held_at: at } : {}),
            },
            at,
          );
        }
        for (const record of closed) {
          const previous = record.set_aside!.previous;
          this.appendQuestion(
            {
              ...record,
              answer: previous.answer,
              revision: record.revision + 1,
              sent_revision: previous.sent_revision,
              picked_by: previous.picked_by,
              picked_at: previous.picked_at,
              ...(record.kind === "action" ? { action_result: previous.action_result ?? null } : {}),
              set_aside: null,
            },
            at,
          );
        }
        for (const message of hold ? [] : members) {
          const reopened = byMessage.get(message.id);
          if (!reopened) continue;
          this.appendMessage(
            {
              id: inboxId("msg"),
              project_id: message.project_id,
              thread_id: message.thread_id,
              reply_to: message.id,
              author: { kind: "person" },
              subject: null,
              body: composeInboxReopenedBody(reopened),
              created_at: at,
              resolved_at: null,
              idempotency_key: null,
              reopened: reopened.map((r) => r.id),
            },
            at,
          );
        }
      }
    }
    if (read) this.endSnooze(threadId);
    const row = this.listRow(threadId);
    if (!row) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return row;
  }

  /**
   * Mark unread (the owner's ask, 2026-10-31: "I need a way to mark a
   * message unread"): the thread's latest agent message counts as not looked
   * at again, so the row is New and bold, as if the person had not opened
   * it. On a thread marked read it is also the way back to the top (the
   * owner, 2026-12-01, replacing Move back in the menus): the Mark read no
   * longer stands, and what it closed is reopened as `markRead(id, false)`
   * reopens it (the agent is told when it was told they were set aside), but
   * a 👍 standing on that read stays: the person did not take it back. Before
   * that, Mark unread left a standing Mark read alone (d5877c27fc).
   *
   * `wrote` is false when there was nothing to change: no Mark read standing,
   * and no agent message, the person's own reply after the latest one (a
   * reply is a look), or the latest one already new. `through_seq` is that
   * latest agent message: a look capped there (`markSeen(id, through_seq)`)
   * puts this look back and covers nothing that arrived since (the window's
   * Undo marks a thread that was read read again after it). Every archived
   * thread refuses, one that came back too: its Mark read sends it to the
   * archive, and the window offers Mark unread on none of them.
   */
  markUnread(threadId: string, questions = true): { thread: InboxListRow; wrote: boolean; through_seq: number } {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    if (root.resolved_at !== null) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    const read = root.person_read_seq != null && this.readAt(root) !== null;
    const closed = read && questions ? this.threadMessages(threadId).filter((m) => m.author.kind === "agent" && !this.closedByArchive(m)).flatMap((m) => this.questionRecords(m.id)).filter((r) => this.closedByThisRead(r, root)) : [];
    // `questions` false (an agent's command): the questions the person set aside stay so, and no agent is told otherwise.
    if (read) this.markRead(threadId, false, true, questions);
    const look = this.takeLookBack(threadId);
    if (read) {
      this.unreadUndo.set(threadId, {
        read_seq: root.person_read_seq!,
        read_at: root.person_read_at ?? null,
        seen_seq: root.person_seen_seq ?? null,
        seen_before_read: root.person_seen_before_read,
        after_seq: this.seq,
        closed,
      });
    } else this.unreadUndo.delete(threadId);
    return { ...look, wrote: look.wrote || read };
  }

  /**
   * Mark unread's Undo on a thread it took out of Mark read (`{ undo: true }` on `/mark-unread`): the same Mark read
   * back (its seq and time, so a 👍 standing on it is tied to it again), the look from before it, and the questions it
   * had closed closed again as they were. A reopened note still held (`tellSetAside`) is then owed no more, so the
   * agent is told nothing. A snooze is left as it is. `wrote` false when there is nothing to put back exactly: no Mark
   * unread of a read thread in this run of the Inbox, or the thread changed since (a message, another read); the
   * window then puts the look back and marks the thread read again.
   */
  undoMarkUnread(threadId: string): { thread: InboxListRow; wrote: boolean } {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const undo = this.unreadUndo.get(threadId);
    this.unreadUndo.delete(threadId);
    const row = () => {
      const listed = this.listRow(threadId);
      if (!listed) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
      return listed;
    };
    const members = this.threadMessages(threadId);
    // Nothing since in the thread but what Mark unread wrote: the read it ended would hold again as it was.
    const changed = members.some((m) => (this.messageSeq.get(m.id) ?? 0) > (undo?.after_seq ?? 0));
    if (!undo || root.resolved_at !== null || root.person_read_seq != null || changed) return { thread: row(), wrote: false };
    const at = this.stamp();
    this.appendMessage(
      { ...root, person_read_seq: undo.read_seq, person_read_at: undo.read_at, person_seen_seq: undo.seen_seq, person_seen_before_read: undo.seen_before_read, reopen_held_at: undefined },
      at,
    );
    for (const record of undo.closed) {
      const now = this.questions.get(record.id);
      // Only a question as Mark unread left it: one picked or replaced since stays the person's.
      if (!now || now.set_aside || now.superseded_by || now.revision !== record.revision + 1) continue;
      this.appendQuestion({ ...record, revision: now.revision + 1 }, at);
    }
    return { thread: row(), wrote: true };
  }

  /**
   * The look alone of Mark unread: the latest agent message is new again, a
   * standing Mark read left as it is. Mark all as read's Undo uses it for the
   * threads whose standing Mark read it only gave the look back to (`looked`).
   */
  takeLookBack(threadId: string): { thread: InboxListRow; wrote: boolean; through_seq: number } {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    if (root.resolved_at !== null) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    const members = this.threadMessages(threadId);
    let latestAgent = 0;
    let lastPerson = 0;
    for (const message of members) {
      const seq = this.messageSeq.get(message.id) ?? 0;
      if (message.author.kind === "agent") latestAgent = Math.max(latestAgent, seq);
      else if (isPersonLook(message)) lastPerson = Math.max(lastPerson, this.lookSeq(message));
    }
    const wrote = latestAgent > 0 && lastPerson < latestAgent && (root.person_seen_seq ?? 0) >= latestAgent;
    // Every agent message but the latest stays looked at.
    if (wrote) this.appendMessage({ ...root, person_seen_seq: latestAgent - 1 }, this.stamp());
    const row = this.listRow(threadId);
    if (!row) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return { thread: row, wrote, through_seq: latestAgent };
  }

  /**
   * The root's current Mark read closed this question: its `set_aside`
   * names that Mark read (`read_seq`), or, on a record older than the field,
   * was written at that Mark read's `person_read_at` (the same stamp).
   */
  private closedByThisRead(record: InboxQuestionRecord, root: InboxMessage): boolean {
    const setAside = record.set_aside;
    if (!setAside || root.person_read_seq == null) return false;
    if (setAside.read_seq !== undefined) return setAside.read_seq === root.person_read_seq;
    return root.person_read_at != null && setAside.at === root.person_read_at;
  }

  /**
   * The questions a set-aside note has told the agent not to wait on, and no
   * later reopened note has taken back (thread order decides).
   */
  private toldSetAside(members: readonly InboxMessage[]): Set<string> {
    const told = new Set<string>();
    for (const message of members) {
      if (!isPersonAuthor(message.author)) continue;
      for (const id of message.set_aside ?? []) told.add(id);
      for (const id of message.reopened ?? []) told.delete(id);
    }
    return told;
  }

  /**
   * The questions a Mark read closed that no set-aside note has named yet,
   * closed at least `afterMs` ago and not replaced since, grouped by the
   * message that asked them (thread order).
   */
  private untoldSetAside(threadId: string, afterMs: number): { message: InboxMessage; records: InboxQuestionRecord[] }[] {
    const members = this.threadMessages(threadId);
    const told = this.toldSetAside(members);
    const now = this.now().getTime();
    const out: { message: InboxMessage; records: InboxQuestionRecord[] }[] = [];
    for (const message of members) {
      if (!isAgentAuthor(message.author) || this.closedByArchive(message)) continue;
      const records = this.questionRecords(message.id).filter(
        (r) => r.set_aside && !r.superseded_by && !told.has(r.id) && Date.parse(r.set_aside.at) + afterMs <= now,
      );
      if (records.length > 0) out.push({ message, records });
    }
    return out;
  }

  /**
   * Tell the agents what a Mark read closed (approval 2026-10-11, "tells the
   * asking agent once"): once the Undo window (`afterMs`) has passed and the
   * questions are still closed, one person note per asking message, a reply
   * to it ("Set aside for now; don't wait on these:" and the questions),
   * delivered like any reply (the wake). Each question is
   * named once, across Mark reads. Returns the notes written.
   */
  tellSetAside(threadId: string, afterMs: number): InboxMessage[] {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return [];
    const notes: InboxMessage[] = [];
    for (const { message, records } of this.untoldSetAside(threadId, afterMs)) {
      const at = this.stamp();
      const note: InboxMessage = {
        id: inboxId("msg"),
        project_id: message.project_id,
        thread_id: message.thread_id,
        reply_to: message.id,
        author: { kind: "person" },
        subject: null,
        body: composeInboxSetAsideBody(records),
        created_at: at,
        resolved_at: null,
        idempotency_key: null,
        set_aside: records.map((r) => r.id),
      };
      this.appendMessage(note, at);
      notes.push(note);
    }
    for (const { message, records } of this.heldReopened(threadId, afterMs)) {
      const at = this.stamp();
      const note: InboxMessage = {
        id: inboxId("msg"),
        project_id: message.project_id,
        thread_id: message.thread_id,
        reply_to: message.id,
        author: { kind: "person" },
        subject: null,
        body: composeInboxReopenedBody(records),
        created_at: at,
        resolved_at: null,
        idempotency_key: null,
        reopened: records.map((r) => r.id),
      };
      this.appendMessage(note, at);
      notes.push(note);
    }
    // Nothing owed any more, due or not (a clock stepped back leaves the hold in the future): the hold is dropped. An
    // archived thread keeps it, for its Unarchive.
    const held = this.messages.get(threadId)!;
    if (held.reopen_held_at != null && held.resolved_at === null && this.heldReopened(threadId, null).length === 0) {
      this.appendMessage({ ...held, reopen_held_at: undefined }, this.stamp());
    }
    return notes;
  }

  /** The thread's held reopened notes (`reopen_held_at`) are due: held at least `afterMs` ago, the thread open. */
  private reopenHeldDue(root: InboxMessage, afterMs: number): boolean {
    return root.reopen_held_at != null && root.resolved_at === null && Date.parse(root.reopen_held_at) + afterMs <= this.now().getTime();
  }

  /**
   * The questions Mark unread reopened that the agent was told were set aside, still waiting on the person (open, or
   * picked and not sent: not answered since, not closed again by its Undo or a new Mark read, not replaced) once
   * `afterMs` has passed since (null: whether due or not): each is owed a reopened note.
   */
  private heldReopened(threadId: string, afterMs: number | null): { message: InboxMessage; records: InboxQuestionRecord[] }[] {
    const root = this.messages.get(threadId)!;
    if (afterMs === null ? root.reopen_held_at == null || root.resolved_at !== null : !this.reopenHeldDue(root, afterMs)) return [];
    const members = this.threadMessages(threadId);
    const told = this.toldSetAside(members);
    const out: { message: InboxMessage; records: InboxQuestionRecord[] }[] = [];
    for (const message of members) {
      if (!isAgentAuthor(message.author) || this.closedByArchive(message)) continue;
      const records = this.questionRecords(message.id).filter((r) => {
        const state = inboxQuestionState(r, false);
        return told.has(r.id) && (state === "open" || state === "picked");
      });
      if (records.length > 0) out.push({ message, records });
    }
    return out;
  }

  /**
   * Ship's note to the shipping agent (server inbox-ship.ts): what the watch saw change, or the stop line. A person
   * note addressed to that session (`to`), a reply to its latest message in the thread (else the root), so it wakes
   * that session as any reply does and no other. Null when the thread is gone.
   */
  tellShip(threadId: string, input: { body: string; to: InboxAddressee | null; ship_note: NonNullable<InboxMessage["ship_note"]> }): InboxMessage | null {
    return this.tellNote(threadId, input.body, input.to, { ship_note: input.ship_note });
  }

  /** Ship it's record on the root (server inbox-ship-it.ts): set, changed, or null once the person turned it off. */
  setShipIt(threadId: string, shipIt: InboxMessage["ship_it"]): void {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const at = this.stamp();
    this.appendMessage({ ...root, ship_it: shipIt }, at);
  }

  /**
   * The person's assistant's passed-on note kept under this scoped key, in any thread (server inbox-assistant-relay.ts):
   * a key is one send wherever it went, as the ordinary send's is.
   */
  assistantNoteByKey(key: string): InboxMessage | null {
    for (const message of this.keyed(key)) if (message.coordinator_note?.kind === "assistant") return this.message(message.id);
    return null;
  }

  /**
   * A coordinator's words into a thread it coordinates (server inbox-coordinator-run.ts `tell`): the same kind of note
   * as Ship's, to that session (`to`), marked `coordinator_note` so the wake and the window say whose words they are.
   * `answers`: an agent that never named its host cannot be addressed, so the note answers its newest message instead.
   */
  tellAsCoordinator(threadId: string, input: { body: string; to: InboxAddressee | null; answers?: string; coordinator_note: NonNullable<InboxMessage["coordinator_note"]>; idempotency_key?: string; for_subagent?: { id: string; name: string } }): InboxMessage | null {
    // `idempotency_key`: the sender's scoped key, kept on the note so a retry finds it (server inbox-assistant-relay.ts).
    // `for_subagent`: another agent's words for one subagent of `to` (server inbox-agent-command.ts), handed over as a reply to it is.
    return this.tellNote(threadId, input.body, input.to, { coordinator_note: input.coordinator_note, ...(input.idempotency_key ? { idempotency_key: input.idempotency_key } : {}), ...(input.for_subagent ? { for_subagent: input.for_subagent } : {}) }, input.answers);
  }

  setCoordinatorGuest(guest: (threadId: string, by: { host: string | null; session: string; reply_to: string | null }) => boolean): void {
    this.coordinatorGuest = guest;
  }

  setCoordinatorOver(over: (coordinatorId: string) => boolean): void {
    this.coordinatorOver = over;
  }

  /**
   * The person gives a coordinator's chat to another agent (server inbox-coordinator-switch.ts): the note that tells it
   * to catch up. `launch`: a new agent, started from this note (`to` is then its placeholder); the chat moves when the
   * note is delivered to it (`switchHandoff`). Without one the agent is running: the chat moves with this write.
   */
  switchCoordinatorAgent(
    threadId: string,
    input: { body: string; to: InboxAddressee; launch?: InboxLaunchRecord; coordinator_note: NonNullable<InboxMessage["coordinator_note"]>; idempotency_key?: string },
  ): InboxMessage {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const at = this.stamp();
    const note: InboxMessage = {
      id: inboxId("msg"),
      project_id: root.project_id,
      thread_id: threadId,
      reply_to: threadId,
      author: { kind: "person" },
      subject: null,
      body: input.body,
      created_at: at,
      resolved_at: null,
      idempotency_key: input.idempotency_key ?? null,
      to: { host: input.to.host, session: input.to.session },
      ...(input.launch ? { launch: input.launch } : {}),
      coordinator_note: input.coordinator_note,
    };
    const from = this.threadOwner(threadId);
    const written = input.launch ? note : { ...note, ...this.switchedFrom(from, at) };
    this.appendMessage(written, at);
    if (!input.launch) this.moveUnreadTo(written, from?.session ?? null);
    return written;
  }

  private switchedFrom(from: { host: string | null; session: string } | null, at: string): Pick<InboxMessage, "handoff"> {
    return { handoff: { from: from ? { host: from.host, session: from.session } : null, at, settled_at: at } };
  }

  /** A switch note as its delivery records it: with the hand-off that moves the chat. Any other message, and a switch a later one replaced, unchanged. */
  private withSwitch(message: InboxMessage, at: string, taker = message.to?.session): InboxMessage {
    if (message.coordinator_note?.kind !== "switch" || message.handoff || this.switchReplaced(message)) return message;
    let from = this.threadOwner(message.thread_id);
    // It wrote before its connection said it took the note, in a chat whose agent was gone: the agent before it.
    if (from?.session === taker) {
      const all = this.threadMessages(message.thread_id);
      from = this.ownerOf(all.slice(0, all.findIndex((m) => m.id === message.id)));
    }
    return { ...message, ...this.switchedFrom(from, at) };
  }

  /** A switch that never takes the chat: the person cancelled it, picked another agent since, or a reply of theirs gave the chat to one. */
  private switchReplaced(note: InboxMessage): boolean {
    return !!note.handoff?.undone_at || this.switchNotes.get(note.thread_id)?.at(-1) !== note.id || this.coordinatorSwitchOvertaken(note);
  }

  /** Whether, since this switch was asked for, a reply of the person's gave the chat to another agent (`took_over`). */
  coordinatorSwitchOvertaken(note: InboxMessage): boolean {
    if (this.switchesOvertaken.has(note.id)) return true;
    const all = this.threadMessages(note.thread_id);
    for (let i = all.length - 1; i >= 0 && all[i]!.id !== note.id; i--) if (all[i]!.took_over && all[i]!.to?.session !== note.to?.session) return true;
    return false;
  }

  /** The agent a switch gave the chat to goes by another session now (`InboxHandoff.as`): the chat follows it. */
  rebindCoordinatorSwitch(messageId: string, as: { host: string | null; session: string }): void {
    const note = this.messages.get(messageId);
    if (!note?.handoff || note.handoff.undone_at || note.coordinator_note?.kind !== "switch" || inboxHandoffOwner(note)?.session === as.session) return;
    this.appendMessage({ ...note, handoff: { ...note.handoff, as: { host: as.host, session: as.session } } }, this.stamp());
  }

  /** The agents whose own words are in a thread after `note`, the newest first (another agent's, `coordinator_guest`, never count). */
  writersSince(note: InboxMessage): { host: string | null; session: string }[] {
    const all = this.threadMessages(note.thread_id);
    const out = new Map<string, { host: string | null; session: string }>();
    for (let i = all.length - 1; i >= 0 && all[i]!.id !== note.id; i--) {
      const { author } = all[i]!;
      const session = author.kind === "agent" ? inboxHolderOf(all[i]!) : null;
      if (session && author.kind === "agent" && !out.has(session)) out.set(session, { host: author.host ?? null, session });
    }
    return [...out.values()];
  }

  /** The sessions of the switches that moved nothing (cancelled or replaced): never this chat's agent by writing in it. */
  coordinatorCancelled(threadId: string): InboxMessage[] {
    return (this.switchNotes.get(threadId) ?? []).flatMap((id) => {
      const note = this.messages.get(id);
      return note?.handoff?.undone_at ? [note] : [];
    });
  }

  /** The person cancels a switch its new agent has not taken: the chat stays with its agent. False when it was taken meanwhile. */
  cancelCoordinatorSwitch(messageId: string): boolean {
    const note = this.messages.get(messageId);
    if (!note || note.coordinator_note?.kind !== "switch") return false;
    if (note.handoff) return !!note.handoff.undone_at;
    const at = this.stamp();
    this.appendMessage({ ...note, handoff: { from: null, at, undone_at: at } }, at);
    return true;
  }

  /** The switch that holds the thread now (its new agent took it, and no later hand-off or takeover moved it on), or null. */
  coordinatorSwitchOf(threadId: string): InboxMessage | null {
    if (!this.switchNotes.has(threadId)) return null;
    const holds = inboxActiveHandoff(this.threadMessages(threadId));
    return holds?.coordinator_note?.kind === "switch" ? holds : null;
  }

  hasCoordinatorSwitch(threadId: string): boolean {
    return this.switchNotes.has(threadId);
  }

  /** The thread's newest switch, while its new agent has not taken the chat yet; null when there is none, or it did. */
  coordinatorSwitchWaiting(threadId: string): InboxMessage | null {
    const id = this.switchNotes.get(threadId)?.at(-1);
    const note = id ? this.messages.get(id) : undefined;
    return note && !note.handoff ? note : null;
  }

  /** The sessions a switch took this thread from, oldest first (the one it is with now never among them). */
  coordinatorFormerAgents(threadId: string): { host: string | null; session: string }[] {
    const now = this.coordinatorSwitchOf(threadId);
    const holds = now ? inboxHandoffOwner(now)?.session : undefined;
    const out = new Map<string, { host: string | null; session: string }>();
    for (const id of this.switchNotes.get(threadId) ?? []) {
      const handoff = this.messages.get(id)?.handoff;
      const from = handoff?.undone_at ? null : handoff?.from;
      if (from && from.session !== holds) out.set(from.session, from);
    }
    return [...out.values()];
  }

  /** Tells the agent a switch took the chat from (the hand-off's own notice, `handed_away`). Once; only to a session that runs: the caller checks. */
  tellSwitchedAway(messageId: string): void {
    const note = this.messages.get(messageId);
    const from = note?.handoff?.from;
    if (!note || !from?.host || note.coordinator_note?.kind !== "switch" || tagOf(note, from.session)) return;
    this.appendMessage({ ...note, tags: [...(note.tags ?? []), { host: from.host, session: from.session, wakes: true, handed_away: true }] }, this.stamp());
  }

  /**
   * What the person wrote in the chat that its former agent has not taken goes to the new one with the switch. Not a
   * message the former agent's connection holds now (it may go in there), nor one that starts an agent itself.
   */
  private moveUnreadTo(note: InboxMessage, from: string | null): void {
    if (!from || !note.to || from === note.to.session) return;
    for (const message of this.threadMessages(note.thread_id)) {
      if (!isPersonAuthor(message.author) || message.delivery || message.launch || message.tidy || (isInboxNote(message) && !isInboxAssistantRelay(message)) || !this.isOwner(message, from)) continue;
      if (this.settledFor(message, from) || this.goneOrClaimed(message.id, from)) continue;
      this.appendMessage({ ...message, to: { host: note.to.host, session: note.to.session }, deliver_now_at: null, deliver_now_by: null, wait_started_at: null }, this.stamp());
    }
  }

  private tellNote(threadId: string, body: string, to: InboxAddressee | null, mark: Pick<InboxMessage, "ship_note" | "coordinator_note" | "for_subagent"> & { idempotency_key?: string }, answers = to?.session): InboxMessage | null {
    const input = { body, to };
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return null;
    const members = this.memberIdsOr(threadId);
    let answered: InboxMessage = root;
    for (let i = members.length - 1; i >= 0; i -= 1) {
      const m = this.messages.get(members[i]!);
      if (m && m.author.kind === "agent" && (!answers || m.author.session === answers)) {
        answered = m;
        break;
      }
    }
    const at = this.stamp();
    const note: InboxMessage = {
      id: inboxId("msg"),
      project_id: root.project_id,
      thread_id: threadId,
      reply_to: answered.id,
      author: { kind: "person" },
      subject: null,
      body: input.body,
      created_at: at,
      resolved_at: null,
      idempotency_key: null,
      ...(input.to ? { to: input.to } : {}),
      ...mark,
    };
    this.appendMessage(note, at);
    return note;
  }

  /** The open threads with a set-aside note due (a question a Mark read closed at least `afterMs` ago, not yet named). */
  setAsideDue(afterMs: number): string[] {
    const out: string[] = [];
    const owed = this.everyThreadOrNull() ?? this.setAsideOwedThreads();
    for (const threadId of this.records.threadsWithMessages()) {
      if (!owed.has(threadId)) continue;
      const root = this.messages.get(threadId);
      if (!root || root.thread_id !== threadId) continue;
      // A held reopened note is listed while its hold is saved, owed or not, so `tellSetAside` sends it or drops the hold.
      if (this.untoldSetAside(threadId, afterMs).length > 0 || this.reopenHeldDue(root, afterMs)) out.push(threadId);
    }
    return out;
  }

  /**
   * 👍 Looks good (design record "inbox-acknowledge", approved 2026-10-15,
   * amended 2026-10-16), or take it back (`on: false`: the toast's Undo, the
   * pressed button). It records `ack` on the agent's message; once the Undo
   * window passes, `settleAcks` sends it to the agent. Any agent message takes
   * one (approval "inbox-reactions-every-message", 2026-11-24). On the
   * thread's latest agent message, when no person's message follows it, it
   * also marks the thread read (Quiet until an agent writes again), and Move
   * back on that Mark read withdraws it. Anywhere else it is a reaction on its
   * own (`standalone`): no Mark read, Move back leaves it, and it is sent
   * unless the agent asks a question inside its window. Taking it back
   * removes the ack and undoes the Mark read it made, and a note not
   * delivered yet is then never delivered. Refused on a person's message, on
   * an archived thread, and while a question or action item in the thread is
   * open or picked (as always). No write when nothing changes.
   *
   * `reaction` (approval "inbox-reaction-tray"): the emoji the person picked
   * in the 👍's tray, kept on the ack; undefined keeps an ack's reaction as it
   * is, null makes it 👍 Looks good again. Picking another emoji on a message
   * already marked, inside its Undo window, changes only the emoji: the ack
   * and its window stay, and the note carries the one it has when the window
   * closes. Once sent it never changes (owner, 2026-11-07: "Reaction should go
   * away after sending and only come back when I can send a new one"): another
   * emoji after the window closed is `409 ack_sent`, and so is taking back one
   * that was delivered (Move back leaves a delivered one standing too). The
   * message takes no second one.
   */
  ackMessage(messageId: string, on: boolean, reaction?: InboxReaction | null): { message: InboxMessageWire; thread: InboxListRow } {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const threadId = message.thread_id;
    const root = this.messages.get(threadId)!;
    if (on) {
      if (!isAgentAuthor(message.author)) throw new InboxError("ack_not_allowed", "Only an agent's message takes 👍 Looks good.");
      if (root.resolved_at !== null) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
      // As before reactions reached every message: none while a question or action item in the thread waits, so
      // "Take it as a go" never reaches an agent whose question is still open. A skill emoji is a reply, not this.
      if (this.questionWaits(threadId)) throw new InboxError("question_open", "A question here waits on you: answer it, or Mark read.");
      if (!message.ack) {
        const settle = { settled_seq: null, settled_at: null, seen_at: null, ...(reaction ? { reaction } : {}) };
        let ack: InboxAck;
        let at: string;
        if (this.ackMarksRead(message)) {
          const readBefore = root.person_read_seq ?? null;
          this.markRead(threadId, true);
          const readSeq = this.messages.get(threadId)!.person_read_seq ?? null;
          at = this.stamp();
          ack = { label: INBOX_ACK_LABEL, at, read_seq: readSeq, made_read: readSeq !== readBefore, ...settle };
        } else {
          // A reaction on its own: no Mark read (the person wrote after it, or a newer message).
          at = this.stamp();
          ack = { label: INBOX_ACK_LABEL, at, read_seq: null, made_read: false, standalone: true, ...settle };
        }
        this.appendMessage({ ...this.messages.get(messageId)!, ack }, at);
      } else if (reaction !== undefined && !sameReaction(message.ack.reaction ?? null, reaction)) {
        // Sent (its Undo window closed): a reaction never changes after that (owner, 2026-11-07).
        if (message.ack.settled_seq != null) throw new InboxError("ack_sent", "This reaction was sent already; it can't be changed.");
        // Another emoji on a message already marked, inside its Undo window: only the emoji changes.
        const at = this.stamp();
        const { reaction: _was, ...rest } = message.ack;
        this.appendMessage({ ...message, ack: reaction ? { ...rest, reaction } : rest }, at);
      }
    } else if (message.ack) {
      const ack = message.ack;
      // Delivered (its note reached the session, or an agent read it): it stays, so the message never takes a second one.
      if (this.ackDeliveredAt(ack) !== null) throw new InboxError("ack_sent", "This reaction was sent already; it can't be taken back.");
      const at = this.stamp();
      this.appendMessage({ ...message, ack: null }, at);
      const current = this.messages.get(threadId)!;
      // Undo the Mark read this ack made (not an earlier one it stood on), while it is still the thread's.
      if (ack.made_read && ack.read_seq != null && current.person_read_seq === ack.read_seq && current.resolved_at === null) this.markRead(threadId, false);
    }
    const row = this.listRow(threadId);
    if (!row) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return { message: this.wire(this.messages.get(messageId)!), thread: row };
  }

  /**
   * Whether a 👍 on this agent message also marks the thread read (as 👍 Looks good always did): it is the thread's
   * latest agent message and no person's message (the Inbox's notes aside) follows it (`ackMessage` already refused
   * one while a question waits). Otherwise the reaction stands on its own (`InboxAck.standalone`).
   */
  private ackMarksRead(message: InboxMessage): boolean {
    const members = this.threadMessages(message.thread_id);
    const latest = [...members].reverse().find((m) => m.author.kind === "agent");
    if (latest?.id !== message.id) return false;
    const after = members.slice(members.findIndex((m) => m.id === message.id) + 1);
    return !after.some((m) => isPersonAuthor(m.author) && !m.page_actions && !isInboxNote(m));
  }

  /** A question or action item of an agent's in the thread is open or picked: it waits on the person. */
  private questionWaits(threadId: string): boolean {
    return this.threadMessages(threadId)
      .filter((m) => m.author.kind === "agent")
      .flatMap((m) => this.questionRecords(m.id))
      .some((r) => {
        const state = inboxQuestionState(r, false);
        return state === "open" || state === "picked";
      });
  }

  /**
   * Acks whose Undo window (`afterMs`) has passed while they still stand
   * are sent to the agent (amended 2026-10-16: "send looks good through"):
   * first the ack's line with `settled_seq` (the seq of that line) and
   * `note_id`, then the note it names, a person's reply to the message whose
   * body is `inboxAckLine` (`ack_of`; with the tray reaction the ack has now,
   * also kept as `ack_reaction`), delivered like any reply (the wake).
   * The note's line is the one a held
   * bridge poll wakes on. From then on agents see it in read_thread too.
   * `ackMessage`'s conditions are checked again here for a 👍 that marked the
   * thread read: when the person wrote back after the message inside the
   * window, or the agent wrote again, the ack settles with `not_sent`
   * (`replied` / `wrote_again`) and no note, and no agent ever sees it. A
   * reaction on its own (`standalone`) is sent unless a question waits in
   * the thread by then (`wrote_again`). Returns the messages settled.
   */
  settleAcks(afterMs: number): InboxMessage[] {
    const now = this.now().getTime();
    const out: InboxMessage[] = [];
    for (const message of this.inLogOrder(this.messageIndexes.acks)) {
      const ack = message.ack;
      if (!ack || ack.settled_seq != null || Date.parse(ack.at) + afterMs > now) continue;
      // A reaction on its own is sent, unless the agent asked a question inside its window (as a 👍 on the latest
      // message is not sent once the agent wrote again): no "go" reaches an agent whose question is open.
      const notSent = (ack.standalone ? (this.questionWaits(message.thread_id) ? "wrote_again" : null) : this.ackNotSentReason(message));
      if (notSent) {
        const at = this.stamp();
        const settled: InboxMessage = { ...message, ack: { ...ack, settled_seq: this.seq + 1, settled_at: at, note_id: null, not_sent: notSent } };
        this.appendMessage(settled, at);
        out.push(settled);
        continue;
      }
      const noteId = inboxId("msg");
      const at = this.stamp();
      const settled: InboxMessage = { ...message, ack: { ...ack, settled_seq: this.seq + 1, settled_at: at, note_id: noteId } };
      this.appendMessage(settled, at);
      const noteAt = this.stamp();
      const note: InboxMessage = {
        id: noteId,
        project_id: message.project_id,
        thread_id: message.thread_id,
        reply_to: message.id,
        author: { kind: "person" },
        subject: null,
        body: inboxAckLine(message.id, ack.reaction),
        created_at: noteAt,
        resolved_at: null,
        idempotency_key: null,
        ack_of: message.id,
        ...(ack.reaction ? { ack_reaction: ack.reaction } : {}),
      };
      this.appendMessage(note, noteAt);
      out.push(settled);
    }
    return out;
  }

  /**
   * Why a 👍 can no longer go to the agent when its Undo window ends
   * (`ackMessage`'s rules, again): the agent wrote again after the message
   * (the 👍 would read as the answer to the newer one), or the person wrote
   * back after it (their reply is the answer). The Inbox's own notes and what
   * a page sent do not count. Null when it can go.
   */
  private ackNotSentReason(message: InboxMessage): "replied" | "wrote_again" | null {
    const members = this.threadMessages(message.thread_id);
    const after = members.slice(members.findIndex((m) => m.id === message.id) + 1);
    if (after.some((m) => m.author.kind === "agent")) return "wrote_again";
    if (after.some((m) => isPersonAuthor(m.author) && !m.page_actions && !isInboxNote(m))) return "replied";
    return null;
  }

  /**
   * Review's Looks good on an agent's message, or its Undo (docs/agent-guides/inbox-review.md). Unlike 👍 it takes no
   * notice of open questions and marks nothing read. With something left to merge the agent is told once the Undo
   * window passed (`settleLooks`); otherwise nothing is sent and nobody is woken. Refused on a version that was replaced.
   */
  markLook(messageId: string, good: boolean): InboxLooked | null {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const look = threadLooks(this, message.thread_id).find((l) => l.newest.id === messageId || l.earlier.some((e) => e.message.id === messageId));
    if (!look) throw new InboxError("validation_error", "This message shows nothing to review.");
    if (look.newest.id !== messageId) throw new InboxError("look_replaced", "A newer version took its place.", { message_id: look.newest.id });
    const now = look.state === "good" ? (message.looked ?? null) : null;
    if (good === !!now) return now;
    if (now?.note_id) throw new InboxError("look_sent", "Its agent was told already.");
    const at = this.stamp();
    const looked: InboxLooked | null = good ? { at, ...(lookShips(this, message.thread_id) ? { ship: true as const, note_id: null } : {}) } : null;
    this.appendMessage({ ...message, looked }, at);
    return looked;
  }

  /**
   * These versions were on the person's screen, or Undo (docs/agent-guides/inbox-review.md). Each is about its own
   * message, so a late one never marks a newer version, also when the message is no item any more (a marked one took
   * its place). The first time stands. Nothing is sent, read or approved by it. `skipped`: shows nothing.
   */
  markLooksSeen(ids: Iterable<unknown>, seen: boolean): { done: string[]; skipped: string[] } {
    const done: string[] = [];
    const skipped: string[] = [];
    for (const id of new Set(ids)) {
      if (typeof id !== "string") continue;
      const message = this.messages.get(id);
      const shown = message?.author.kind === "agent" && lookViews(this, message).length > 0;
      if (!message || !shown) {
        skipped.push(id);
        continue;
      }
      done.push(id);
      if (seen === !!message.look_seen) continue;
      const at = this.stamp();
      this.appendMessage({ ...message, look_seen: seen ? { at } : null }, at);
    }
    return { done, skipped };
  }

  /**
   * What `inbox approvals` adds to the record about a message or one of its cards (core inbox-approvals.ts). Lists
   * only grow; `out` and `told` are set, or cleared with null. Nothing is sent and nobody is woken.
   */
  linkApproval(messageId: string, key: string, links: InboxApprovalLinks): InboxApprovalLinks {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (key && !this.questionsOf(messageId).some((q) => q.key === key)) throw new InboxError("question_not_found", `No question ${key} on ${messageId}.`);
    const now = message.approvals?.[key] ?? {};
    const next: InboxApprovalLinks = { ...now };
    for (const list of ["commits", "pulls", "screens", "replaces"] as const) {
      if (links[list]?.length) next[list] = [...new Set([...(now[list] ?? []), ...links[list]!])];
    }
    if (links.out !== undefined) next.out = links.out;
    if (links.told !== undefined) next.told = links.told;
    const at = this.stamp();
    this.appendMessage({ ...message, approvals: { ...message.approvals, [key]: next } }, at);
    return next;
  }

  /** Looks good still inside its Undo window, or a stop interrupted it there. */
  looksPending(): boolean {
    return this.messageIndexes.looks.size > 0;
  }

  /** The person's replies in a thread that carried comments on its files. */
  repliesWithComments(threadId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.threadAnnotations(threadId)) if (r.removed_at === null && r.sent_reply_id !== null) out.add(r.sent_reply_id);
    return out;
  }

  /**
   * Tells the agent of each unmerged look the person said is good, once its Undo window (`afterMs`) passed: the
   * person's reply, once until the agent writes again (`lookShipStanding`), and only while it still stands (`lookShipFate`).
   */
  settleLooks(afterMs: number): void {
    const now = this.now().getTime();
    for (const message of this.inLogOrder(this.messageIndexes.looks)) {
      const looked = message.looked;
      if (!looked?.ship || looked.note_id || Date.parse(looked.at) + afterMs > now) continue;
      // Merged, or the thread archived, inside the window: nothing is left to say.
      if (!lookShips(this, message.thread_id)) {
        const at = this.stamp();
        this.appendMessage({ ...message, looked: { at: looked.at } }, at);
        continue;
      }
      const fate = lookShipFate(this, message);
      if (fate !== "tell") {
        this.appendMessage({ ...message, looked: fate === "keep" ? { at: looked.at } : null }, this.stamp());
        continue;
      }
      const note = lookShipStanding(this, message.thread_id) ?? this.sendReply(message.id, { words: INBOX_LOOK_SHIP_WORDS, questions: [], idempotency_key: lookShipKey(message.id, looked.at) }).reply.id;
      this.appendMessage({ ...this.messages.get(message.id)!, looked: { ...looked, note_id: note } }, this.stamp());
    }
  }

  /**
   * Whether the note carrying a 👍 still stands for it: the message it marks
   * still carries that ack. A 👍 taken back (Undo, the pressed button, Move
   * back) leaves its note in the log, never delivered.
   */
  private ackNoteLive(note: InboxMessage): boolean {
    return !!note.ack_of && this.messages.get(note.ack_of)?.ack?.note_id === note.id;
  }

  /** When a 👍 reached the agent: its note delivered as a turn, else when an agent read it; null while it waits. */
  private ackDeliveredAt(ack: InboxAck): string | null {
    const note = ack.note_id ? this.messages.get(ack.note_id) : undefined;
    return note?.delivery?.at ?? ack.seen_at ?? null;
  }

  /** The window's view of a 👍's note: when it was written, and whether it was asked to go now (and by whom). */
  private ackNoteWire(ack: InboxAck): {
    note_at?: string;
    deliver_now_at?: string | null;
    deliver_now_by?: InboxDeliverNowBy | null;
    wait_started_at?: string | null;
    delivered_into_turn?: boolean | null;
  } {
    const note = ack.note_id ? this.messages.get(ack.note_id) : undefined;
    if (!note) return {};
    return {
      note_at: note.created_at,
      deliver_now_at: note.deliver_now_at ?? null,
      deliver_now_by: note.deliver_now_by ?? null,
      wait_started_at: note.wait_started_at ?? null,
      delivered_into_turn: note.delivery?.into_turn ?? null,
    };
  }

  /**
   * The person's Done or Can't do it on an action item, or taking it back
   * (`outcome: null`). Recorded at once.
   *
   * `staged: true` (the window; approval "inbox-action-items-in-reply"): the
   * mark waits in the person's reply draft, like a pick, and goes with their
   * next Send (`sendReply`'s `actions`); no timer. Marking it again changes the
   * outcome or the note (the time it was first marked stays); `null` takes it
   * out of the draft. Once the agent saw the item done itself (its `done`),
   * the person's staged mark is kept under `action_result.person` and its
   * note can still be changed or taken back until it is sent.
   *
   * Without `staged` (decision mode, the phone door, an older window;
   * approval "inbox-next-actions"): sent by `settleActions` once the Undo
   * window passes; `null` inside the window is the Undo, and a second mark
   * starts the window again.
   *
   * `note_only: true` (a note typed under the marked row): it changes the
   * note of a mark that still waits and never marks an item again: on an
   * item taken back meanwhile it changes nothing, so a late note save never
   * puts back a mark the person took out of their draft.
   *
   * Refused once sent (`action_already_sent`), on an action item that is
   * closed, replaced or that the agent saw done with nothing of the person's
   * waiting (`action_closed`), on a question (`validation_error`), and on a
   * message the archive closed.
   */
  markAction(messageId: string, key: string, input: { outcome?: unknown; note?: unknown; staged?: unknown; note_only?: unknown }): InboxQuestion[] {
    const message = this.targetMessage(messageId);
    const record = this.questionRecords(message.id).find((r) => r.key === key);
    if (!record) throw new InboxError("question_not_found", `No action item ${key} on message ${message.id}.`, { key, message_id: message.id });
    if (record.kind !== "action") throw new InboxError("validation_error", `${key} is a question, not an action item; answer it on its card.`, { field: "key", key });
    if (input.staged !== undefined && input.staged !== null && typeof input.staged !== "boolean") {
      throw new InboxError("validation_error", "staged: a boolean.", { field: "staged" });
    }
    if (input.note_only !== undefined && input.note_only !== null && typeof input.note_only !== "boolean") {
      throw new InboxError("validation_error", "note_only: a boolean.", { field: "note_only" });
    }
    const staged = input.staged === true;
    const checked = checkInboxActionResult(input);
    if (!checked.ok) throw new InboxError("validation_error", checked.message, { field: checked.field });
    const state = inboxQuestionState(record, false);
    const result = record.action_result ?? null;
    // The agent saw it done while the person's mark waited in their draft: only that mark's note is still theirs to change.
    if (result?.by === "agent" && state === "closed" && !record.set_aside && !record.superseded_by && result.person && (staged || checked.outcome === null)) {
      if (record.revision > 0 && record.sent_revision === record.revision) throw new InboxError("action_already_sent", `Action item ${key} was already sent to the agent.`, { key });
      const at = this.stamp();
      const person = checked.outcome === null ? null : { outcome: checked.outcome, note: checked.note, at: result.person.at };
      this.appendQuestion({ ...record, action_result: { ...result, person }, revision: record.revision + 1 }, at);
      return this.questionsOf(messageId);
    }
    if (state === "sent") throw new InboxError("action_already_sent", `Action item ${key} was already sent to the agent.`, { key });
    // A note save that lands after the mark was taken back (two requests, unordered): the take-back wins.
    if (input.note_only === true && state === "open") return this.questionsOf(messageId);
    if (state !== "open" && state !== "picked") throw new InboxError("action_closed", `Action item ${key} is ${state}: it can no longer be marked.`, { key, state });
    if (checked.outcome === null) {
      // Taken back (out of the draft, or inside the Undo window): nothing was sent. Nothing to take back on an open action item.
      if (state === "open") return this.questionsOf(messageId);
      const at = this.stamp();
      this.appendQuestion({ ...record, action_result: null, revision: record.revision + 1, picked_by: null, picked_at: null }, at);
      return this.questionsOf(messageId);
    }
    const at = this.stamp();
    // A staged mark changed (its note, or Done to Can't do it) keeps the time it was first marked.
    const keepAt = staged && result?.by === "person" && result.staged === true && state === "picked";
    this.appendQuestion(
      {
        ...record,
        action_result: {
          outcome: checked.outcome,
          note: checked.note,
          at: keepAt ? result!.at : at,
          by: "person",
          ...(staged ? { staged: true } : {}),
        },
        revision: record.revision + 1,
        picked_by: INBOX_PERSON,
        picked_at: keepAt ? (record.picked_at ?? at) : at,
      },
      at,
    );
    return this.questionsOf(messageId);
  }

  /**
   * The action items the person marked and that are not sent yet, grouped by the
   * message that asked (in log order), for each message whose marked action items
   * are ALL past their Undo window (`afterMs`): two Done clicks seconds apart
   * on one message go together in one reply, once the later one's window
   * passed. A message the archive closed waits (archive holds a pending Done
   * back; Unarchive sends it).
   */
  private actionsDue(afterMs: number): { message: InboxMessage; records: InboxQuestionRecord[] }[] {
    const now = this.now().getTime();
    const byMessage = new Map<string, InboxQuestionRecord[]>();
    // A staged mark goes with the person's Send, never on the timer (approval "inbox-action-items-in-reply").
    for (const record of this.questionsInLogOrder(this.actionsWaiting)) {
      byMessage.set(record.message_id, [...(byMessage.get(record.message_id) ?? []), record]);
    }
    const out: { message: InboxMessage; records: InboxQuestionRecord[] }[] = [];
    for (const [id, records] of byMessage) {
      const message = this.messages.get(id);
      if (!message || this.closedByArchive(message)) continue;
      if (records.some((r) => Date.parse(r.action_result!.at) + afterMs > now)) continue;
      out.push({ message, records });
    }
    return out.sort((a, b) => (this.messageSeq.get(a.message.id) ?? 0) - (this.messageSeq.get(b.message.id) ?? 0));
  }

  /** How many marked action items wait for their Undo window to pass (the server's timer). */
  actionsPending(): number {
    return this.actionsWaiting.size;
  }

  /**
   * Send what the person marked once the Undo window passed: one reply per
   * asking message ("Did 1 action item." and the "Action items you asked for"
   * section), the person's reply like any Send's (delivered by the reply
   * machinery: the wake, Send now), the action items marked sent
   * with it first. Returns the replies written.
   */
  settleActions(afterMs: number): InboxMessage[] {
    const out: InboxMessage[] = [];
    for (const { message, records } of this.actionsDue(afterMs)) {
      const replyId = inboxId("msg");
      const at = this.stamp();
      const sent = records.map((record) => ({ ...record, sent_revision: record.revision, sent_reply_id: replyId }) satisfies InboxQuestionRecord);
      const all = this.questionRecords(message.id).filter((r) => r.kind === "action");
      // What of that message still waits on the person, named on the report's last line (#2059).
      const closed = this.closedByArchive(message);
      const stillOpen = this.questionRecords(message.id)
        .filter((r) => !sent.some((x) => x.id === r.id))
        .filter((r) => {
          const state = inboxQuestionState(r, closed);
          return state === "open" || (r.kind !== "action" && state === "picked");
        })
        .map((r) => ({ kind: r.kind === "action" ? ("action" as const) : ("question" as const), position: r.position, prompt: r.prompt }));
      const body = composeInboxActionsReply({ reported: sent, all: all.map((r) => sent.find((x) => x.id === r.id) ?? r), stillOpen, runs: this.actionRunsOf(message.id) });
      const reply: InboxMessage = {
        id: replyId,
        project_id: message.project_id,
        thread_id: message.thread_id,
        reply_to: message.id,
        author: { kind: "person" },
        subject: null,
        body,
        created_at: at,
        resolved_at: null,
        idempotency_key: null,
        action_report: sent.map((r) => r.id),
      };
      try {
        for (const record of sent) this.appendQuestion(record, at);
        this.appendMessage(reply, at);
      } catch (error) {
        for (const record of records) this.restoreQuestion(record);
        throw error;
      }
      out.push(reply);
    }
    return out;
  }

  /**
   * A note written as the person, at once, about what they did on an agent's message: a `:::run` they ran, a
   * `:::secret` they saved (packages/server/inbox-run-routes.ts). Delivered like any reply (the wake), marked
   * `run_note` (the Inbox's words, not the person's: never their "last sent"). The caller makes sure it never carries
   * a secret's value.
   */
  appendPersonNote(messageId: string, body: string | ((id: string) => string)): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const at = this.stamp();
    const id = inboxId("msg");
    const note: InboxMessage = {
      id,
      project_id: message.project_id,
      thread_id: message.thread_id,
      reply_to: message.id,
      author: { kind: "person" },
      subject: null,
      // A note that names itself ("Don't ask again" asks the agent to answer it by its id).
      body: typeof body === "string" ? body : body(id),
      created_at: at,
      resolved_at: null,
      idempotency_key: null,
      run_note: true,
    };
    this.appendMessage(note, at);
    return note;
  }

  /**
   * "Don't ask again" on a question (core `InboxDontAsk`; server inbox-dont-ask.ts): the record written with only
   * `dont_ask` changed, its revision kept, so a sent answer stays sent. Null takes the tick away.
   */
  setDontAsk(messageId: string, key: string, next: InboxDontAsk | null): InboxQuestion {
    const record = this.questions.get(`${messageId}/${key}`);
    if (!record || record.kind === "action") throw new InboxError("question_not_found", `No question ${messageId}/${key}.`);
    const written: InboxQuestionRecord = { ...record, dont_ask: next };
    this.appendQuestion(written, this.stamp());
    return this.questionWire(written);
  }

  /** When `session` first wrote (or was first written to) in the Inbox; null when never. */
  sessionFirstAt(session: string): string | null {
    const id = this.firstSessionIds.get(session);
    if (id === undefined || !this.hasMessage(id)) return null;
    return this.firstSessionAt.get(id) ?? this.messages.get(id)?.created_at ?? null;
  }

  /** The questions whose "Don't ask again" the person's reply (or note) `replyId` told an agent about. */
  dontAskTold(replyId: string): { record: InboxQuestionRecord; asker: InboxMessage }[] {
    const reply = this.messages.get(replyId);
    if (!reply || !isPersonAuthor(reply.author) || reply.taken_back_at) return [];
    return this.threadMessages(reply.thread_id).flatMap((asker) =>
      this.questionRecords(asker.id)
        .filter((record) => record.dont_ask?.reply_id === replyId)
        .map((record) => ({ record, asker })),
    );
  }

  /**
   * Whether a thread's owner can be known to have ended: it has a waking message, or it holds the thread by address
   * (only a connection can be addressed) and wrote nothing here. An agent that only reads through MCP cannot.
   */
  ownerCanEnd(threadId: string, session: string): boolean {
    return this.hasWakingMessage(session) || !this.threadMessages(threadId).some((message) => message.author.kind === "agent" && message.author.session === session);
  }

  /**
   * The session that owns a thread now (the one the person's plain reply
   * goes to): the new owner of its latest hand-off that was not taken back
   * and that no later reply took over from (window: `activeHandoff`), else
   * today's rule (the latest agent writer, or a session that took over
   * from an ended one since, else the session a thread the person started is
   * addressed to). Null when there is none.
   *
   * `isLive`: a thread whose newest writer the person removed passes to the latest live agent still in it, else the
   * latest (the window's `followedSession`, the same rule).
   */
  threadOwner(threadId: string, isLive?: (session: string) => boolean): { host: string | null; session: string } | null {
    const kept = isLive ? undefined : this.keptFacts.get(threadId);
    return kept ? kept.owner : this.ownerOf(this.threadMessages(threadId), isLive);
  }

  /** A thread's root as its kept summary copies it (`InboxRowMessage`), else the root itself. */
  private rootHead(threadId: string): InboxRowMessage | undefined {
    return this.keptFacts.get(threadId)?.root ?? this.messages.get(threadId);
  }

  /** The root's Ship it, read from its kept summary: each list row asks. */
  threadShipIt(threadId: string): InboxMessage["ship_it"] {
    return this.rootHead(threadId)?.ship_it;
  }

  private ownerOf(messages: readonly InboxMessage[], isLive?: (session: string) => boolean): { host: string | null; session: string } | null {
    // An agent the person removed never owns the thread (inbox-removed.ts): it passes to the latest agent still in it.
    const removed = inboxRemovedNow(messages);
    const kept = (session: string) => !removed.has(session);
    if (isLive && removed.size > 0) {
      const writers = messages.flatMap((m) => {
        const session = m.author.kind === "agent" ? inboxHolderOf(m) : null;
        return session && m.author.kind === "agent" ? [{ host: m.author.host ?? null, session }] : [];
      });
      const newest = writers.at(-1)?.session;
      if (newest && removed.has(newest) && !messages.some((m) => handoffActive(m) || m.took_over)) {
        const live = [...writers].reverse().find((w) => kept(w.session) && isLive(w.session));
        if (live) return live;
      }
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (handoffActive(message)) {
        const holder = inboxHandoffOwner(message)!;
        if (kept(holder.session)) return { host: holder.host ?? null, session: holder.session };
        break;
      }
      if (message.took_over) break;
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      // A permission prompt (launch, `perm:…`) is not its session's words, as in the window's `wordsMessage`.
      // An agent's routine change line (`scheduled_change`) is a note, not its words: it takes no thread.
      // One rule with `inboxCanRemove` (`inboxHolderOf`).
      if (message.author.kind === "agent") {
        const holder = inboxHolderOf(message);
        if (holder && kept(holder)) return { host: message.author.host ?? null, session: holder };
      }
      if (message.took_over && message.to && kept(message.to.session)) return { host: message.to.host, session: message.to.session };
    }
    const root = messages[0];
    if (root?.to && kept(root.to.session)) return { host: root.to.host, session: root.to.session };
    // The agents that wrote, or the thread was addressed to, are all removed: the latest session a reply went to.
    if (removed.size === 0) return null;
    const to = [...messages].reverse().find((message) => isPersonAuthor(message.author) && message.to && kept(message.to.session))?.to;
    return to ? { host: to.host, session: to.session } : null;
  }

  /**
   * The message that gave a thread to the agent it belongs to, and that agent, whoever wrote since (server
   * inbox-thread-agent.ts; not `threadOwner`, the person's rule): the latest hand-off that stands or takeover, else the
   * first message an agent wrote or that is addressed to one, its root in all but old threads. An agent the person
   * removed has it no more. `upTo`: as the thread stood at that message. Null when no agent is left that had it.
   */
  threadHolder(threadId: string, upTo?: string): { message_id: string; host: string | null; session: string } | null {
    if (upTo === undefined && this.keptHolder.has(threadId)) return this.keptHolder.get(threadId) ?? null;
    const all = this.threadMessages(threadId);
    const messages = upTo === undefined ? all : all.slice(0, all.findIndex((message) => message.id === upTo) + 1);
    const removed = inboxRemovedNow(all);
    const held = (message: InboxMessage, host: string | null | undefined, session: string) => (removed.has(session) ? null : { message_id: message.id, host: host ?? null, session });
    let result: { message_id: string; host: string | null; session: string } | null = null;
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      const to = handoffActive(message) ? inboxHandoffOwner(message) : message.took_over ? message.to : null;
      const holder = to ? held(message, to.host, to.session) : null;
      if (holder) {
        result = holder;
        break;
      }
    }
    if (!result) {
      for (const message of messages) {
        const session = isInboxNote(message) ? null : inboxHolderOf(message);
        const holder = session ? held(message, message.author.kind === "agent" ? message.author.host : message.to?.host, session) : null;
        if (holder) {
          result = holder;
          break;
        }
      }
    }
    if (upTo === undefined) this.keptHolder.set(threadId, result);
    return result;
  }

  /** The sessions out of a thread now (approval "inbox-remove-agent-from-thread"), each with the removal that stands. */
  removedFrom(threadId: string): ReadonlyMap<string, InboxRemoval> {
    return inboxRemovedNow(this.threadMessages(threadId));
  }

  /** Whether `messageId` is `session`'s first post in the thread since the removal that stands (the line goes once). */
  firstPostSinceRemoval(threadId: string, session: string, messageId: string): boolean {
    if ((this.messages.get(threadId)?.removed?.length ?? 0) === 0) return false;
    return inboxFirstPostSinceRemoval(this.threadMessages(threadId), session, messageId);
  }

  /**
   * The person removes one of a thread's agents (approval "inbox-remove-agent-from-thread"): an entry on the root's
   * `removed`. It gets no later reply or wake from the thread and leaves its participants, until the person writes to
   * it again; its past messages, and what was already sent to it, stay. Refused for a session that is not in the
   * thread (`not_in_thread`) and for the last agent that could take the person's reply (`last_agent`). A second press
   * for a session already out writes nothing.
   */
  removeFromThread(threadId: string, session: string, by?: InboxLineBy): { removal: InboxRemoval; root: InboxMessage } {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const messages = this.threadMessages(threadId);
    const standing = inboxRemovedNow(messages).get(session);
    if (standing) return { removal: standing, root };
    // A swarm's member counts as in its thread, though it never wrote there (a sub-agent that joined).
    const joined = this.swarmOf(threadId)?.members.find((m) => m.session === session);
    // Nor did an agent a message here started, until it writes.
    const startedHere = messages.find((m) => m.started_with && m.to?.session === session)?.to;
    const member = this.participantsOf(messages).find((p) => p.session === session) ?? (joined ? { host: joined.host, session, name: joined.name } : startedHere ? { host: startedHere.host, session } : undefined);
    if (!member) throw new InboxError("not_in_thread", "That agent is not in this thread.", { field: "session" });
    if (!inboxCanRemove(messages, session)) throw new InboxError("last_agent", "It is the last agent in this thread, so it stays.", { field: "session" });
    const at = this.stamp();
    const removal: InboxRemoval = { host: member.host, session, ...(member.name ? { name: member.name } : {}), at, after: messages.at(-1)!.id, ...(by ? { by } : {}) };
    const next: InboxMessage = { ...root, removed: [...(root.removed ?? []), removal] };
    this.appendMessage(next, at);
    return { removal, root: next };
  }

  /** A finished move of one of the thread's agents to boat or back (server inbox-cloud-move.ts): its line in the thread. */
  recordMove(threadId: string, move: Omit<InboxAgentMove, "at" | "after">): InboxAgentMove {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const at = this.stamp();
    const entry: InboxAgentMove = { ...move, at, after: this.threadMessages(threadId).at(-1)!.id };
    this.appendMessage({ ...root, moves: [...(root.moves ?? []), entry] }, at);
    return entry;
  }

  /** Undo of a Remove: the session's latest removal goes, so the thread is as it was before the press. */
  undoRemoveFromThread(threadId: string, session: string): InboxMessage {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const list = root.removed ?? [];
    const last = list.map((removal) => removal.session).lastIndexOf(session);
    if (last < 0) return root;
    const at = this.stamp();
    const kept = list.filter((_, index) => index !== last);
    const next: InboxMessage = { ...root, removed: kept.length > 0 ? kept : null };
    this.appendMessage(next, at);
    return next;
  }

  /**
   * The sessions the person added to a thread ("Add instead"): each joined
   * tag of the person's messages, once (no delivery, no Send now, no read).
   * Members only: a later reply reaches one when the reply box names it.
   */
  addedSessions(threadId: string): InboxTag[] {
    const out: InboxTag[] = [];
    const messages = this.threadMessages(threadId);
    // One the person removed since is no longer a member (inbox-removed.ts).
    const removed = inboxRemovedNow(messages);
    for (const message of messages) {
      if (!isPersonAuthor(message.author)) continue;
      for (const tag of message.tags ?? []) {
        if (!tag.joined || removed.has(tag.session) || out.some((t) => t.session === tag.session)) continue;
        out.push({ host: tag.host, session: tag.session, ...(tag.name ? { name: tag.name } : {}), ...(tag.label ? { label: tag.label } : {}), wakes: tag.wakes, joined: true });
      }
    }
    return out;
  }

  /**
   * The sessions a thread names on another linked computer (packages/server/inbox-far-tags.ts), each with that
   * computer's Inbox id: a far tag, a hand-off to a far session, a message a far session wrote here. A session the
   * thread names from two computers is left out (no computer may answer for another's session).
   */
  farSessions(threadId: string): Map<string, { machine: string; host: string | null }> {
    const kept = this.keptFarSessions.get(threadId);
    if (kept) return kept;
    const out = new Map<string, { machine: string; host: string | null }>();
    const clash = new Set<string>();
    const add = (session: string | null | undefined, machine: string | undefined, host: string | null | undefined) => {
      if (!session || !machine) return;
      const known = out.get(session);
      if (known && known.machine !== machine) clash.add(session);
      else if (!known) out.set(session, { machine, host: host ?? null });
      else known.host ??= host ?? null;
    };
    for (const message of this.threadMessages(threadId)) {
      if (message.author.kind === "agent") {
        add(message.author.session, message.author.machine, message.author.host);
        // An agent's words in a ghost thread go to the members it names, on any computer.
        if (this.isGhostSay(message)) for (const tag of message.tags ?? []) add(tag.session, tag.machine, tag.host);
      } else {
        for (const tag of message.tags ?? []) add(tag.session, tag.machine, tag.host);
        add(message.to?.session, message.to?.machine, message.to?.host);
      }
    }
    for (const session of clash) out.delete(session);
    this.keptFarSessions.set(threadId, out);
    return out;
  }

  /**
   * Where this store knows `session`: "here" when it wrote here as this computer's own (no `machine`), else the
   * linked computer its messages, tags or addressing name (the first seen), else null. `rootsHere` (Swarm's check):
   * a person's thread whose `to` or tags name it with no `machine` puts it here too, live or not, written or not.
   */
  sessionMachine(session: string, options: { rootsHere?: boolean } = {}): string | null {
    const indexes = this.messageIndexes;
    if (indexes.sessionsHere.has(session) || (options.rootsHere && indexes.sessionsRootHere.has(session))) return "here";
    let found: { machine: string; seq: number } | null = null;
    for (const [id, machine] of indexes.sessionMachines.get(session) ?? []) {
      const seq = this.messageSeq.get(id)!;
      if (!found || seq < found.seq) found = { machine, seq };
    }
    return found?.machine ?? null;
  }

  /** Whether every computer this store knows `session` on is one no longer linked. */
  sessionComputerGone(session: string, linked: ReadonlySet<string>): boolean {
    if ((this.sessionMachine(session) ?? "here") === "here") return false;
    return ![...this.messageIndexes.sessionMachines.get(session)!.values()].some((machine) => linked.has(machine));
  }

  /** Hand-offs still inside their Undo window (or that a stop interrupted). */
  handoffsPending(): number {
    return this.messageIndexes.handoffs.size;
  }

  /**
   * Hand-offs whose Undo window passed: each gets `settled_at` (a new
   * snapshot), so the new owner and the former one are handed it.
   */
  settleHandoffs(afterMs: number): InboxMessage[] {
    const now = this.now().getTime();
    const out: InboxMessage[] = [];
    for (const message of this.inLogOrder(this.messageIndexes.handoffs)) {
      if (!handoffHeld(message) || Date.parse(message.handoff!.at) + afterMs > now) continue;
      const at = this.stamp();
      const settled: InboxMessage = { ...message, handoff: { ...message.handoff!, settled_at: at } };
      this.appendMessage(settled, at);
      out.push(settled);
    }
    return out;
  }

  /**
   * A person's action in an agent's page ("Sent from the page", experimental `views`, server inbox-artifact-actions.ts):
   * its own row answering `messageId`, never a typed reply. The same action id again changes nothing (`replayed`).
   * While the thread's newest message is this message's row still in its burst (not settled), the action joins it;
   * else a new row. Nobody is handed a row until `settlePageActions` settles it.
   */
  recordPageAction(messageId: string, action: ArtifactAction, block?: number): { row: InboxMessage; replayed: boolean } {
    const message = this.targetMessage(messageId);
    // Only an agent's page, and never a launched session's permission prompt (its hook waits on that one question).
    if (!isAgentAuthor(message.author) || isInboxPermissionSession(message.author.session)) {
      throw new InboxError("validation_error", "A page's action goes to the agent message whose page it is.", { field: "message_id" });
    }
    // An action id is used once, for ever: a retry answers what it wrote; the same id on another message (or another
    // action) is refused. A row taken back keeps its ids, so a late retry never brings it back.
    const hadId = this.pageActionRows.get(action.id);
    const had = hadId ? this.messages.get(hadId) : undefined;
    if (had) {
      const before = had.page_actions?.actions.find((a) => a.id === action.id);
      if (had.reply_to !== message.id || !before || !sameArtifactAction(before, action)) {
        throw new InboxError("idempotency_key_reused", "This action id was already used for a different action.", { field: "id" });
      }
      return { row: had, replayed: true };
    }
    const at = this.stamp();
    const entry = { ...action, at, ...(block !== undefined && Number.isInteger(block) && block > 0 ? { block } : {}) };
    // The burst still going on this message: the thread's newest line, not yet settled or taken back.
    const lastId = this.memberIds(message.thread_id).at(-1);
    const last = lastId ? this.messages.get(lastId) : undefined;
    const open = last?.page_actions && !last.page_actions.settled_at && !last.taken_back_at && last.reply_to === message.id ? last : null;
    if (open) {
      // One more action on the row: its line carries only that action (`added`), so a burst writes each action once.
      // The agent's words are written once, when the burst settles.
      this.appendMessage({ ...open, page_actions: { actions: [entry], added: true } as InboxMessage["page_actions"] }, at);
      return { row: this.messages.get(open.id)!, replayed: false };
    }
    const row: InboxMessage = {
      id: inboxId("msg"),
      project_id: message.project_id,
      thread_id: message.thread_id,
      reply_to: message.id,
      author: { kind: "person" },
      subject: null,
      body: artifactActionsAgentText(message.id, []),
      created_at: at,
      resolved_at: null,
      idempotency_key: action.id,
      page_actions: { actions: [entry] },
    };
    this.appendMessage(row, at);
    return { row: this.messages.get(row.id)!, replayed: false };
  }

  /** Rows of page actions quiet for `afterMs`: each gets its agent's words and `settled_at`, so its agent is handed it, once. */
  settlePageActions(afterMs: number): InboxMessage[] {
    const now = this.now().getTime();
    const out: InboxMessage[] = [];
    for (const id of [...this.openPageRows]) {
      const message = this.messages.get(id);
      const page = message?.page_actions;
      if (!message || !page || page.settled_at) continue;
      if (Date.parse(page.actions[page.actions.length - 1]?.at ?? "") + afterMs > now) continue;
      const at = this.stamp();
      const settled: InboxMessage = { ...message, body: artifactActionsAgentText(message.reply_to ?? "", page.actions), page_actions: { actions: page.actions, settled_at: at } };
      this.appendMessage(settled, at);
      out.push(settled);
    }
    return out;
  }

  /** How long until the next open burst of page actions is quiet for `afterMs` (null: none open). */
  pageActionsDueIn(afterMs: number): number | null {
    const now = this.now().getTime();
    let due: number | null = null;
    for (const id of this.openPageRows) {
      const actions = this.messages.get(id)?.page_actions?.actions;
      const lastAt = Date.parse(actions?.[actions.length - 1]?.at ?? "");
      if (!Number.isFinite(lastAt)) continue;
      const wait = Math.max(0, lastAt + afterMs - now);
      due = due === null ? wait : Math.min(due, wait);
    }
    return due;
  }

  /** Settle now every hand-off still held in one thread: the person wrote again in it. */
  settleHandoffsIn(threadId: string): InboxMessage[] {
    const out: InboxMessage[] = [];
    for (const message of this.threadMessages(threadId)) {
      if (!handoffHeld(message)) continue;
      const at = this.stamp();
      const settled: InboxMessage = { ...message, handoff: { ...message.handoff!, settled_at: at } };
      this.appendMessage(settled, at);
      out.push(settled);
    }
    return out;
  }

  /**
   * Whether a person's reply carries anything they wrote: words typed, files, answers, comments. Read from what they
   * sent, never from what an agent reads: the still-open line, the side-thread hint and where they sent it from
   * (`inboxSentFromLine`) are the Inbox's, added after.
   */
  carriesTheirWords(message: InboxMessage): boolean {
    if ((message.own_words ?? message.body).trim() !== "" || (message.attachments?.length ?? 0) > 0 || (message.review_comments_of?.length ?? 0) > 0) return true;
    return this.carriesAnswers(message.id);
  }

  /**
   * The person took a hand-off back inside its Undo window: the reply goes
   * as an Ask instead. A new snapshot: addressed as it would have been
   * without the hand-off, the new owner tagged (this message only), no
   * notice for the former owner, and `undone_at` set (so nothing waits for
   * the window). Refused once it settled (`handoff_settled`): by then the
   * sessions were told.
   */
  undoHandoff(messageId: string): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message || !isPersonAuthor(message.author) || !message.handoff) throw new InboxError("message_not_found", `No hand-off ${messageId}.`);
    if (message.handoff.undone_at) return message;
    if (message.handoff.settled_at) {
      throw new InboxError("handoff_settled", "The hand-off already went: both sessions were told. Hand the thread back with a new reply instead.");
    }
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    const before = asked?.author.kind === "person" && asked.to ? asked.to : null;
    const owner = before?.session ?? (asked?.author.kind === "agent" ? (asked.author.session ?? null) : null);
    const handedTo = message.to!;
    // A hand-off picked from the "to" list with nothing typed carries nothing else: its Undo takes the whole reply back.
    const bare = !this.carriesTheirWords(message);
    const kept = (message.tags ?? []).filter((t) => !t.handed_away && t.session !== handedTo.session);
    // The new owner's tag keeps its computer: a session on a linked computer is woken there (farSessions).
    const tags: InboxTag[] =
      handedTo.session === owner || bare
        ? kept
        : [{ host: handedTo.host, session: handedTo.session, ...(handedTo.machine ? { machine: handedTo.machine } : {}), ...(message.handoff.label ? { label: message.handoff.label } : {}), wakes: true }, ...kept];
    const { to: _to, tags: _tags, ...rest } = message;
    const at = this.stamp();
    const undone: InboxMessage = {
      ...rest,
      ...(before ? { to: { host: before.host, session: before.session, ...(before.machine ? { machine: before.machine } : {}) } } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      handoff: { ...message.handoff, undone_at: at },
      ...(bare ? { taken_back_at: at } : {}),
    };
    this.appendMessage(undone, at);
    return undone;
  }

  /** Acks not settled yet (still inside their Undo window, or a stop interrupted it). */
  acksPending(): number {
    return this.messageIndexes.acks.size;
  }

  /**
   * A thread as an agent reads it (read_thread): an ack shows only once it
   * settled, as `{ label, at, reaction }` (`reaction` always, 👍 Looks good
   * for an ack without a tray emoji); one still inside its Undo window (or taken back) is not
   * there. `heldBack` (a linked computer's read, which marks nothing): an answer whose reply can still be taken back
   * reads as that take-back would leave it, not sent yet (`recordsHeldBack`, as an agent's export reads it).
   */
  agentThread(threadId: string, caller: string | null = null, heldBack = false): InboxThread | null {
    const thread = this.thread(threadId, true);
    if (!thread) return null;
    return permissionThreadForReader({
      ...thread,
      messages: thread.messages.map((message) => {
        let out: InboxMessageWire = message;
        const stored = heldBack && message.questions?.length ? this.messages.get(message.id) : undefined;
        if (stored) out = { ...out, questions: this.recordsHeldBack(this.questionRecords(stored.id)).map((r) => toInboxQuestion(r, this.closedByArchive(stored))) };
        const held = heldBack ? this.heldReplyBody(message.id) : null;
        if (held !== null) out = { ...out, body: held };
        // The writer's own folder, by name only: an agent never reads another folder's absolute path.
        if (message.from_project) out = { ...out, from_project: { name: message.from_project.name } } as unknown as InboxMessageWire;
        // A skill emoji's reply reads as its body to an agent (the `/<skill>` reply it is); the emoji is the window's.
        if (message.skill_reaction) {
          const { skill_reaction: _skill, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        if (message.recipient_tag) {
          const { recipient_tag: _picked, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        // A Grid nudge reads as its words to an agent: the mark is the window's.
        if (message.nudge) {
          const { nudge: _nudge, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        // Looks good reaches an agent as the person's reply once its Undo is over; the mark is the window's.
        if (message.looked !== undefined) {
          const { looked: _looked, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        // The record's links are read with `inbox approvals`.
        if (message.approvals !== undefined) {
          const { approvals: _approvals, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        // So is what was on the person's screen: an agent reads it as Review lists it.
        if (message.look_seen !== undefined) {
          const { look_seen: _seen, ...rest } = out;
          out = rest as InboxMessageWire;
        }
        if (message.ack !== undefined) {
          const { ack, ...rest } = out;
          out = { ...rest, ack: ack && ack.settled_seq != null && !ack.not_sent ? { label: ack.label, at: ack.at, reaction: ack.reaction ?? { emoji: "👍", label: INBOX_ACK_LABEL } } : null } as InboxMessageWire;
        }
        // Who a reply tagged (approval "inbox-tag-agents"), as an agent reads it: the agents and, for
        // the reader, that it was tagged. Delivery state is the person's view, not the agent's.
        if (message.tags && message.tags.length > 0) {
          // A hand-off's stop notice to the former owner is not a tag (approval "inbox-tag-handoff").
          const { tags: all, ...rest } = out;
          const tags = all!.filter((t) => !t.handed_away);
          const taggedYou = caller !== null && !this.isOwner(message, caller) && tags.some((t) => t.session === caller);
          out = {
            ...rest,
            ...(tags.length > 0
              ? { tagged: tags.map((t) => ({ agent: t.name || (t.host ? inboxAgentName({ kind: "agent", host: t.host, name: null }) : "An agent"), session: t.session })) }
              : {}),
            ...(taggedYou ? { tagged_you: true } : {}),
          } as unknown as InboxMessageWire;
        }
        return out;
      }),
    });
  }

  /** One message's settled ack was seen by its agent (its note delivered). No write when already seen. */
  private markAckSeen(messageId: string, at: string): void {
    const message = this.messages.get(messageId);
    const ack = message?.ack;
    if (!message || !ack || ack.settled_seq == null || ack.not_sent || ack.seen_at) return;
    this.appendMessage({ ...message, ack: { ...ack, seen_at: at } }, at);
  }

  /**
   * An agent read the thread's settled acks (read_thread): each gets
   * `seen_at`, so the window's pill says "<agent>
   * saw it". An ack that was not sent (`not_sent`) is never seen. `only`
   * limits it to those messages (a windowed read marks only the acks it showed).
   */
  markAcksSeen(threadId: string, only?: ReadonlySet<string>): void {
    const at = this.stamp();
    for (const message of this.threadMessages(threadId)) {
      const ack = message.ack;
      if (only && !only.has(message.id)) continue;
      if (!ack || ack.settled_seq == null || ack.not_sent || ack.seen_at) continue;
      this.appendMessage({ ...message, ack: { ...ack, seen_at: at } }, at);
    }
  }

  /**
   * The person looked at a thread: its agent messages so far are no longer
   * new. No write when nothing is new. `throughSeq` caps the look at what the
   * window showed: it covers only agent messages whose seq is at or below it,
   * so a message that landed after the window read the thread stays new. A
   * cap at or below the look already recorded writes nothing (a look never
   * goes back), and one past the newest message is the newest message.
   * Without it: every agent message so far (older clients, the phone door).
   */
  markSeen(threadId: string, throughSeq?: number): InboxListRow {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    // What listRow counts as seen: the last look, or the person's own last
    // reply (never the Inbox's notes). Only an agent message after both is
    // new, so only then is a write due.
    let seen = root.person_seen_seq ?? 0;
    let latestAgent = 0;
    for (const id of this.memberIds(threadId)) {
      const seq = this.messageSeq.get(id) ?? 0;
      const message = this.messages.get(id);
      if (message?.author.kind === "agent") {
        if (throughSeq === undefined || seq <= throughSeq) latestAgent = Math.max(latestAgent, seq);
      } else if (message && isPersonLook(message)) seen = Math.max(seen, this.lookSeq(message));
    }
    if (latestAgent > seen) {
      const at = this.stamp();
      this.appendMessage({ ...root, person_seen_seq: latestAgent }, at);
    }
    // A look reads a thread back from its snooze (its small clock goes); before the snooze's time it does nothing to it.
    this.endLapsedSnooze(threadId);
    const row = this.listRow(threadId);
    if (!row) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return row;
  }

  /**
   * An agent read the person's replies in a thread: read_thread read the
   * thread, up to `upToSeq` (a later reply it was not given still reads as
   * unread), or a connection delivered one reply.
   * A Sent row moves to Quiet once its last reply is checked. No write when
   * there is no person reply it has not read.
   *
   * `reader` is the session that read (null: a read that names none). The
   * mark settles a plain reply (no `to`, no tags), so it never moves past one
   * still owed to another session, or to no session when a session reads:
   * only a reply's recipient settles it (a second agent in the thread must
   * not swallow it). A reader new to the thread counts as the recipient of a
   * reply nothing wakes (`owedToAnother`). Undefined: every reply, for
   * a caller that is not a read.
   *
   * `delivered`: one reply reached `reader`, which says nothing of the ones
   * before it. The mark stops at the first it is still owed (`hiddenByMark`),
   * and goes on past `upToSeq` over later ones that were delivered already,
   * whose reader and time stay their own.
   */
  markAgentChecked(threadId: string, upToSeq = Number.POSITIVE_INFINITY, at = this.stamp(), reader?: string | null, delivered = false): void {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return;
    const from = root.agent_checked_seq ?? 0;
    // Worked out once per read, and only when a reply asks for it.
    let newcomer: boolean | undefined;
    const isNewcomer = () => (newcomer ??= this.newcomerTo(threadId, reader ?? null));
    let checked = 0;
    let lastChecked: InboxMessage | null = null;
    let passed: InboxMessage | null = null;
    for (const id of this.memberIds(threadId)) {
      const seq = this.messageSeq.get(id) ?? 0;
      const message = this.messages.get(id);
      if (message?.author.kind !== "person") continue;
      if (seq > upToSeq) {
        if (!delivered) continue;
        if (!message.delivery && !message.taken_back_at) break;
      }
      if (delivered && reader && seq > from && this.hiddenByMark(message, reader)) break;
      if (reader !== undefined && seq > from && this.owedToAnother(message, reader, isNewcomer)) break;
      // A burst of page actions still going on: its later clicks join this row, so a read never marks it (it is
      // handed to its agent once it settles, with every click).
      if (seq > from && message.page_actions && !message.page_actions.settled_at && !message.taken_back_at) break;
      checked = Math.max(checked, seq);
      if (seq <= upToSeq) lastChecked = message;
      else passed = message;
    }
    if (checked === 0 || (root.agent_checked_seq ?? 0) >= checked) {
      // The agent it was for read it after another did: it has it now, so the line goes back to Delivered.
      const asked = lastChecked?.reply_to ? this.messages.get(lastChecked.reply_to) : undefined;
      if (root.agent_checked_by && reader && asked?.author.kind === "agent" && asked.author.session === reader) {
        this.appendMessage({ ...root, agent_checked_at: at, agent_checked_by: undefined }, at);
      }
      return;
    }
    // Undefined when no other agent read it: an earlier read's name goes with the mark it moved. A reply passed over
    // keeps its own: this reader never had it.
    const by = (passed ? passed.delivery?.read_by : lastChecked && this.readByAnother(lastChecked, reader)) || undefined;
    this.appendMessage({ ...root, agent_checked_seq: checked, agent_checked_at: at, agent_checked_by: by }, at);
  }

  /**
   * Whether the thread's mark alone would settle this reply for `session` (`pendingFor`): it still waits, or only a
   * later answer that no agent has yet keeps it from being sent.
   */
  private hiddenByMark(message: InboxMessage, session: string): boolean {
    return this.settledByMark(message, session) && this.pendingFor(message, session, { tags: false, replaced: true });
  }

  /**
   * Whether `session` is done with this reply without its own delivery: the thread's mark passed it, or it has its answers.
   * Its answers changed by a later reply no agent has yet: not settled (that one can still be taken back), only not sent
   * (`pendingFor`).
   */
  private settledFor(message: InboxMessage, session: string): boolean {
    return this.markPassed(message, session) || this.answersHad(message, session, "reached");
  }

  private markPassed(message: InboxMessage, session: string): boolean {
    return this.settledByMark(message, session) && (this.rootHead(message.thread_id)?.agent_checked_seq ?? 0) >= (this.messageSeq.get(message.id) ?? 0);
  }

  /** Whether the Inbox's own wake sent this reply to `session`, or may have. */
  mayHaveGone(replyId: string, session: string): boolean {
    return this.unsure(replyId, session) || this.handover.handedTo(session).includes(replyId) || inboxWakeClaimed(this.dir, replyId, session);
  }

  private goneOrClaimed(replyId: string, session: string): boolean {
    return this.mayHaveGone(replyId, session) || inboxClaimDirs(this.dir, replyId, session).some((dir) => existsSync(dir));
  }

  /** Whether a wake sent this reply to `session` without learning if it went: it is never sent again by itself. */
  unsure(replyId: string, session: string): boolean {
    return this.deliveryPresence?.uncertain?.(session, replyId) === true;
  }

  /** Whether the thread's agent-read mark settles this message for `session`; otherwise only its own delivery does. */
  private settledByMark(message: InboxMessage, session: string): boolean {
    return !message.to && !hasTags(message) && !isMovedNote(message) && !isNotMarkedNote(message) && message.sent_again_to !== session;
  }

  /**
   * The host of `reader`, when its read of this reply is known not to be the agent the reply was for: another host
   * than the session it answers. Null when it may be that agent: its own session, the same host (a raw MCP client
   * takes a new `ses_` id each time it restarts, `owedToAnother`), a host not known, or one the Inbox has no name for.
   */
  private readByAnother(message: InboxMessage, reader: string | null | undefined): string | null {
    if (!reader || message.to || hasTags(message)) return null;
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    if (asked?.author.kind !== "agent" || !asked.author.host || asked.author.session === reader) return null;
    // Both from the names the Inbox knows: an agent's host is free text, "Cursor" and "cursor" are one agent, and so
    // are `claude` and `claude-code`, so the names are what differ.
    if (!Object.hasOwn(INBOX_HOST_NAMES, asked.author.host)) return null;
    const known = this.deliveryPresence?.hostOf?.(reader);
    const wrote = known ? null : this.latestAgentMessages().get(reader)?.author;
    const host = known ?? (wrote?.kind === "agent" ? wrote.host : null);
    return host && Object.hasOwn(INBOX_HOST_NAMES, host) && INBOX_HOST_NAMES[host] !== INBOX_HOST_NAMES[asked.author.host] ? host : null;
  }

  /**
   * A person's plain reply (no `to`, no tags) still owed to a recipient other
   * than `reader`: the session of the agent message it answers (none, for a
   * message sent without a session), not delivered, and not a Tidy note left
   * to its wake. A 👍's note is not a reply: any agent's read sees it, as
   * `markAcksSeen` does.
   *
   * Not owed to another when nothing wakes its recipient and `reader` is
   * new to the thread (`newcomerTo`): a raw MCP client's shim takes a new
   * `ses_` id each time the client restarts, and a script may name a session
   * on send but none on read, so that read is the recipient's own as far as
   * the Inbox can tell. Without it the reply would wait for a session that
   * never comes back, with no ended state to offer the route choice. A
   * waking recipient stays strict (its connection takes the reply, and the
   * route choice opens when it ended), and so does any reader that wrote,
   * owns a message or was tagged in the thread.
   *
   * So does a session the Inbox's own wake reaches whatever its message
   * promised (`wakesLater`), until that wake finds it gone: its id is the
   * same on every read, so a reader new to the thread is another agent.
   */
  private owedToAnother(message: InboxMessage, reader: string | null, isNewcomer = () => this.newcomerTo(message.thread_id, reader)): boolean {
    if (message.to || hasTags(message) || message.delivery || isUnlistedNote(message) || message.taken_back_at) return false;
    if (message.tidy && !message.tidy.wake) return false;
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    if (asked?.author.kind !== "agent") return false;
    if ((asked.author.session ?? null) === reader) return false;
    // Its own computer may still hand it over, whatever it said when it wrote.
    if (asked.wakes === true || asked.author.machine) return true;
    if (wakesLater(asked.author) && this.deliveryPresence?.wakeGone?.(asked.author.session) !== true) return true;
    return !isNewcomer();
  }

  /**
   * Whether `reader`'s read of the thread settles this person's message as
   * far as the agent-read mark goes: the rule `markAgentChecked` applies
   * (read_thread's `unread` for that reader follows it).
   */
  readSettles(message: InboxMessage, reader: string | null): boolean {
    return !this.owedToAnother(message, reader);
  }

  /**
   * After `markAgentChecked` for a read: each plain reply the read showed
   * (`shown`; all without it) that this read settles but the mark could not
   * reach, because an earlier reply still owed to another session holds it
   * (a waking session that has not taken its reply yet, or ended), records
   * its delivery to the session it answers. So a restarted raw MCP client's
   * read, or a read that names no session, settles its reply in a shared
   * thread too, and read_thread's `unread` (`readSettles`) says what the read
   * did. A reply the reader owns is `recordOwnRead`'s. No write when nothing
   * is left.
   */
  settleReadPast(threadId: string, reader: string | null, shown?: ReadonlySet<string>): void {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return;
    let newcomer: boolean | undefined;
    const isNewcomer = () => (newcomer ??= this.newcomerTo(threadId, reader));
    for (const message of this.threadMessages(threadId)) {
      if (!isPersonAuthor(message.author) || message.delivery || isInboxNote(message) || isAckNote(message) || message.tidy) continue;
      if (message.to || hasTags(message) || (shown && !shown.has(message.id))) continue;
      if ((this.messageSeq.get(message.id) ?? 0) <= (this.messages.get(threadId)?.agent_checked_seq ?? 0)) continue;
      const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
      if (asked?.author.kind !== "agent") continue;
      if (reader !== null && asked.author.session === reader) continue;
      if (this.owedToAnother(message, reader, isNewcomer)) continue;
      const at = this.stamp();
      // A session it answers when it had one; else the reader's (a message and a read that both name none: "").
      const session = asked.author.session ?? reader ?? "";
      const readBy = this.readByAnother(message, reader);
      this.appendMessage({ ...withoutFailedResume(message), delivery: { state: "delivered", host: asked.author.host ?? "agent", session, at, ...(readBy ? { read_by: readBy } : {}) } }, at);
      this.recordAgentRead(this.repliesRepeatedBy(message), reader);
    }
  }

  /**
   * Whether `reader` is new to the thread: it never wrote there (null: no
   * agent message sent without a session), owns none of the person's
   * messages and is tagged in none.
   */
  private newcomerTo(threadId: string, reader: string | null): boolean {
    for (const message of this.threadMessages(threadId)) {
      if (message.author.kind === "agent") {
        if ((message.author.session ?? null) === reader) return false;
        continue;
      }
      if (reader !== null && (this.isOwner(message, reader) || tagOf(message, reader))) return false;
    }
    return true;
  }

  /**
   * What the store takes on disk, per project and per thread, read from the
   * log and the files themselves (Settings' "Stored on this machine"). A thread's bytes
   * are the lines of its messages and their questions; a project's are its
   * whole folder, so they include the project line and any torn fragment.
   */
  /** The record log's compaction (`store-log/compact.ts`); null for a log without one. A swap moves the directory's places. */
  logCompaction(): InboxLogCompaction | null {
    const compaction = this.log.compaction;
    if (!compaction) return null;
    return {
      ...compaction,
      swap: (snapshot, compacted, step) =>
        compaction.swap(snapshot, compacted, step, (copy, bytes) => {
          const moved = new Map<number, number>();
          for (let i = 0; i < copy.moves.length; i += 2) moved.set(copy.moves[i]!, copy.moves[i + 1]!);
          // A line kept by the copy moves to its place there; one appended after the snapshot moves by what was dropped.
          // Every record's latest line is one or the other.
          this.records.relocateFile(copy.path, (offset) => moved.get(offset) ?? (offset >= bytes ? offset - bytes + copy.keptBytes : offset));
        }),
    };
  }

  diskUsage(): InboxDiskUsage {
    const read = this.readDiskUsage();
    for (;;) {
      const step = read.next();
      if (step.done) return step.value;
    }
  }

  /** The same in short turns, so other requests are answered between them: one project's file alone can take seconds. */
  async diskUsageInTurns(): Promise<InboxDiskUsage> {
    const read = this.readDiskUsage();
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      const until = performance.now() + DISK_USAGE_TURN_MS;
      do {
        const step = read.next();
        if (step.done) return step.value;
      } while (performance.now() < until);
    }
  }

  private *readDiskUsage(): Generator<void, InboxDiskUsage> {
    const projects: InboxProjectUsage[] = [];
    const blobSizes = yield* withInboxBlobCopySizes(this.dir, yield* readInboxBlobSizes(this.dir));
    // Every blob once in the total; a project and a thread count each blob they use once.
    // Drafts count in the total (compose); their files, uploaded or not yet sent, are blobs already counted. So does the saved index.
    let total = [...blobSizes.values()].reduce((sum, size) => sum + size, 0) + inboxDraftsBytes(this.dir) + this.replyDraftsBytes() + this.decisionLinesBytes() + inboxIndexBytes(this.dir);
    // Size and Delete stay per folder: a combined project keeps its own files, so it keeps its own row, by its own name.
    for (const stored of this.allProjects()) {
      const head = this.canonicalProjectId(stored.id);
      const project = head === stored.id ? stored : (this.combinedInto(head).find((member) => member.id === stored.id) ?? stored);
      const perThread = new Map<string, number>();
      let bytes = 0;
      const projectBlobs = new Set<string>();
      for (const [threadId, blobs] of this.threadBlobs(project.id)) {
        let threadBytes = 0;
        for (const sha256 of blobs) {
          threadBytes += blobSizes.get(sha256) ?? 0;
          projectBlobs.add(sha256);
        }
        perThread.set(threadId, threadBytes);
      }
      for (const sha256 of projectBlobs) bytes += blobSizes.get(sha256) ?? 0;
      const onDisk = yield* this.log.usage(project, ({ kind, id, bytes: lineBytes }) => {
        const messageId =
          kind === "message"
            ? id
            : kind === "question"
              ? this.records.find("question", id) >= 0 ? this.questionMessage(id) : undefined
              : kind === "annotation"
                ? this.annotations.get(id)?.message_id
                : kind === "steps"
                  ? this.stepsById.get(id)?.thread_id
                  : kind === "thread_pull"
                    ? this.pullsById.get(id)?.thread_id
                    : undefined;
        const threadId = messageId ? this.messageThread(messageId) : undefined;
        if (threadId) perThread.set(threadId, (perThread.get(threadId) ?? 0) + lineBytes);
      });
      bytes += onDisk;
      total += onDisk;
      const threads = [...perThread.entries()]
        .map(([threadId, threadBytes]) => ({ thread_id: threadId, subject: this.keptFacts.get(threadId)?.row.subject ?? this.threadSubject(threadId), bytes: threadBytes }))
        .sort((a, b) => b.bytes - a.bytes || a.thread_id.localeCompare(b.thread_id));
      // The ones a Delete leaves on their own: a project deeper in the chain stays in the one it went into.
      const combined = this.combinedInto(project.id).flatMap((member) => (member.merged_into === project.id ? [member.name] : []));
      projects.push({
        id: project.id,
        name: project.name,
        root: project.root,
        bytes,
        threads,
        ...(head === project.id ? {} : { combined_into: stored.name }),
        ...(combined.length > 0 ? { combined } : {}),
      });
      yield;
    }
    projects.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    return { dir: this.dir, bytes: total, projects };
  }

  // ─────────────────────────── writing ───────────────────────────

  private stamp(): string {
    return this.now().toISOString();
  }

  /** Later than `before` whatever the clock says: a comment's `was` tells two saves apart by it. */
  private stampAfter(before: string | undefined): string {
    const at = this.stamp();
    return before !== undefined && at <= before ? new Date(Date.parse(before) + 1).toISOString() : at;
  }

  /** Persist one line through the log (`project`: the record's; null for an initiative), then apply it and tell every subscriber. */
  private write(project: InboxProject | null, line: InboxLine): void {
    this.applyAndTell(line, this.log.append(line, project) ?? undefined);
  }

  private applyAndTell(line: InboxLine, place?: InboxLinePlace): void {
    this.apply(line, place);
    for (const listener of this.listeners) {
      try {
        listener(line);
      } catch {
        // A subscriber's failure never undoes a write or blocks the others.
      }
    }
  }

  /** Every change of a message is written here, so a Board card it gave is settled with it (`settleCard`). `sessionName`: of the session it was sent on to. */
  private appendMessage(message: InboxMessage, at: string, sessionName?: string | null): void {
    const project = this.projectsById.get(message.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${message.project_id}.`);
    const cards = this.cardsOfThread(message.thread_id);
    const before = cards.length > 0 ? this.messages.get(message.id) : undefined;
    const named = this.namesAfter(message);
    const isRoot = message.id === message.thread_id;
    this.inboxes.arriving(message, () => this.messages.get(message.id) ?? null);
    // Before the message, so nobody reads one from an agent with no name.
    if (!isRoot && named) this.writeAgentNames(message.thread_id, named);
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at,
      kind: "message",
      id: message.id,
      record: this.t3HeldStill(isRoot && named ? { ...message, agent_names: [...named] } : message),
    });
    for (const id of cards) this.settleCard(id, before && { before, sessionName });
  }

  /** What names a thread's agents reads of it: its project's name, and where each live session works (agent-names.ts). */
  private nameContext(projectId: string): NameContext {
    const read = new Map<string, string | null | undefined>();
    const folderOf = (session: string) => {
      const root = this.deliveryPresence?.rootOf?.(session);
      if (!root) return undefined;
      const project = this.projectByRoot(root);
      return project && this.sameProject(project.id, projectId) ? null : (project?.name ?? (root.split(/[\\/]/).filter(Boolean).at(-1) || root));
    };
    return {
      project: this.shownProject(projectId)?.name ?? "",
      folderOf: (session) => {
        if (!read.has(session)) read.set(session, folderOf(session));
        return read.get(session);
      },
      cameFrom: (session) => this.cameFrom(session),
    };
  }

  /** The thread's names once `message` is in it: null when it brings nobody new, or the thread has one agent. */
  private namesAfter(message: InboxMessage): readonly InboxAgentName[] | null {
    if (this.ghostParents.has(message.thread_id)) return null;
    const root = message.id === message.thread_id ? message : this.messages.get(message.thread_id);
    const kept = this.messages.get(message.thread_id)?.agent_names;
    const at = this.nameContext(message.project_id);
    const entering = enteringSessions(message, at);
    if (kept) {
      const missing = entering.some((one) => !kept.some((name) => name.session === one.session));
      const next = missing ? withEntering(this.agentNames(message.thread_id)!, entering) : kept;
      return next !== kept || message === root ? next : null;
    }
    const first = root?.author.kind === "agent" ? root.author.session : root?.to?.session;
    if (entering.every((one) => one.session === first)) return null;
    const older = this.agentNames(message.thread_id) ?? [];
    const next = withEntering(older.length > 0 || !root || message === root ? older : namesOfOlder([root], at), entering);
    return next.length > 1 ? next : null;
  }

  /** Written whole on the root, as `removed` is: its place in the thread stays. */
  writeAgentNames(threadId: string, names: readonly InboxAgentName[]): void {
    const root = this.messages.get(threadId);
    const project = root && this.projectsById.get(root.project_id);
    if (!project || JSON.stringify(root.agent_names ?? null) === JSON.stringify(names)) return;
    this.write(project, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at: this.stamp(), kind: "message", id: threadId, record: { ...root, agent_names: [...names] } });
  }

  /** The name of each of a thread's agents: as kept, else as an older thread's are worked out. Null: no such thread. */
  agentNames(threadId: string): readonly InboxAgentName[] | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return null;
    const at = this.nameContext(root.project_id);
    const told = this.swarmsByThread.get(threadId)?.members;
    return root.agent_names ? namesWithMissed(root.agent_names, this.threadMessages(threadId), at, told) : namesOfOlder(this.threadMessages(threadId), at, told);
  }

  sessionLive(threadId: string, session: string): boolean {
    return this.deliveryPresence?.askerLive(session) === true && !this.deliveryPresence.launchGone?.(threadId, session);
  }

  sessionStartsAgain(threadId: string, session: string): boolean {
    return this.deliveryPresence?.launchResumes?.(threadId, session) === true;
  }

  /** The sessions a live one's conversation goes on from: it is the same agent. */
  cameFrom(session: string): readonly string[] {
    return this.deliveryPresence?.standsInFor?.(session) ?? [];
  }

  /** What T3 Code holds of a message is one session's: gone once that session has it, or it is taken back, passed on or another's. */
  private t3HeldStill(message: InboxMessage): InboxMessage {
    if (inboxT3HeldOf(message) === null && !message.tags?.some((tag) => inboxT3HeldOf(tag) !== null)) return message;
    const before = this.messages.get(message.id);
    const over = !!message.taken_back_at || !!message.passed_on;
    const ownerOf = (m: InboxMessage) => m.to?.session ?? this.askedSession(m);
    const next = over || message.delivery || (before && ownerOf(before) !== ownerOf(message)) ? withoutT3Held(message) : message;
    if (!next.tags) return next;
    return { ...next, tags: next.tags.map((tag) => (over || tag.delivery || (before && !tagOf(before, tag.session)) ? withoutT3Held(tag) : tag)) };
  }

  /** What T3 Code on a computer no longer linked held: nothing says any more what became of it, so each reply waits as any does and can be taken back. */
  dropT3HeldAway(linked: ReadonlySet<string>): void {
    for (const message of [...this.deliveryCandidates.values()]) {
      if (inboxT3HeldOf(message) === null && !message.tags?.some((tag) => inboxT3HeldOf(tag) !== null)) continue;
      const far = this.farSessions(message.thread_id);
      const away = (session: string | null) => {
        const machine = session === null ? undefined : far.get(session)?.machine;
        return machine !== undefined && !linked.has(machine);
      };
      const next = away(message.to?.session ?? this.askedSession(message)) ? withoutT3Held(message) : message;
      const tags = next.tags?.map((tag) => (away(tag.session) ? withoutT3Held(tag) : tag));
      if (next === message && !tags?.some((tag, n) => tag !== message.tags![n])) continue;
      this.appendMessage({ ...next, ...(tags ? { tags } : {}) }, this.stamp());
    }
  }

  private appendQuestion(record: InboxQuestionRecord, at: string): void {
    const project = this.projectsById.get(record.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${record.project_id}.`);
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at,
      kind: "question",
      id: record.id,
      record,
    });
  }

  /** The project for `root` (an absolute realpath), created on first use. */
  ensureProject(input: { name: string; root: string; hidden?: true }): InboxProject {
    const existing = this.projectsByRoot.get(input.root);
    if (existing) return this.labeled(existing);
    const at = this.stamp();
    // Six hex of the root's hash keeps two same-named repositories apart; on
    // the rare collision take more of the hash, so one folder never holds two
    // projects (the second project.json would replace the first).
    const taken = new Set([...this.projectsById.values()].map((p) => p.key));
    let key = inboxProjectKey(input.name, input.root);
    const inUse = (candidate: string) => taken.has(candidate) || this.log.keyTaken(candidate);
    for (let length = 12; inUse(key) && length <= 64; length += 13) key = inboxProjectKey(input.name, input.root, length);
    if (inUse(key)) key = `${inboxProjectKey(input.name, input.root)}-${inboxId("prj").slice(-6).toLowerCase()}`;
    const project: InboxProject = {
      id: inboxId("prj"),
      key,
      name: input.name,
      root: input.root,
      created_at: at,
      ...(input.hidden ? { hidden: true as const } : {}),
    };
    const line: InboxLine = { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at, kind: "project", id: project.id, record: project };
    this.applyAndTell(line, this.log.createProject(project, line) ?? undefined);
    return this.labeled(project);
  }

  /**
   * The person's name for a project (Rename… in the project menu), or null
   * for Reset name (back to its folder's name). One new project line with the
   * same id, key, slug and root; the last line wins on every read, so nothing
   * else on disk changes and an older reader ignores the field. A name equal
   * to the current one writes nothing. Refuses an empty or too long name
   * (`checkInboxProjectName`) and an unknown project.
   */
  renameProject(projectId: string, name: string | null, by?: InboxLineBy): InboxProject {
    const project = this.projectsById.get(projectId);
    if (!project) throw new InboxError("project_not_found", `No project ${projectId}.`);
    let displayName: string | null = null;
    if (name !== null) {
      const checked = checkInboxProjectName(name);
      if (!checked.ok) throw new InboxError("validation_error", `name: ${checked.message}`, { field: "name" });
      displayName = checked.name;
    }
    if ((project.display_name ?? null) === displayName) return this.labeled(project);
    const { display_name: _previous, ...rest } = project;
    const record: InboxProject = displayName === null ? rest : { ...rest, display_name: displayName };
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at: this.stamp(),
      kind: "project",
      id: project.id,
      record,
      ...(by ? { by } : {}),
    });
    return this.labeled(record);
  }

  /**
   * The person's name for a thread (Rename… in its ⋯ menu): the root written again with the new `thread_name` and
   * `named_by: person`, the way an agent's naming writes it, so the list, the bar, search and an agent's read all say
   * it. An agent's thread keeps routing by every name it had (`apply` indexes the new one at this line; the old ones
   * stay), so its later sends with the old name or the new one land here, never in a second thread. The thread-name
   * rules apply (`checkInboxThreadName`); a name another open thread of the project has or answers to is refused
   * (`thread_name_taken`), as an agent's naming is. The same name, spelled the same, writes nothing.
   */
  renameThread(threadId: string, name: unknown): { thread_id: string; thread_name: string } {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId || root.taken_back_at) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const checked = checkInboxThreadName(name);
    if (!checked.ok) throw new InboxError("validation_error", `name: ${checked.message}`, { field: "name" });
    if (root.thread_name === checked.name) return { thread_id: threadId, thread_name: checked.name };
    // The one thread that has the name rides the refusal (`thread_id`, as compose's does), called by the name it shows
    // now: one the person renamed still answers to its old name, which nothing shows any more.
    const holders = this.openThreadsNamed(root.project_id, checked.name, threadId);
    if (holders.length > 0) {
      const shown = holders.length === 1 ? (this.messages.get(holders[0]!)?.thread_name ?? null) : null;
      const message =
        shown === null || inboxThreadNameKey(shown) === inboxThreadNameKey(checked.name)
          ? `Another open thread in this project is already named "${shown ?? checked.name}".`
          : `Another open thread in this project, "${shown}", still answers to "${checked.name}".`;
      throw new InboxError("thread_name_taken", message, { field: "name", ...(holders.length === 1 ? { thread_id: holders[0] } : {}) });
    }
    const at = this.stamp();
    this.appendMessage({ ...root, thread_name: checked.name, named_by: { kind: "person", at } }, at);
    return { thread_id: threadId, thread_name: checked.name };
  }

  /**
   * An agent's rename or subject update (`rename_thread` tool): updates `thread_name` and/or `subject` on the thread's
   * root. Accepts either the root `thread_id` or any message id in the thread. Reuses the same `checkInboxThreadName`
   * and `thread_name_taken` rules as `renameThread`. The new name routes only where a reply's naming would (`apply`, at
   * `agentRenamesHere`); a thread that routes keeps every previous name. Writing the exact values already stored is a
   * no-op.
   */
  renameThreadByAgent(
    threadIdOrMessageId: string,
    input: { name?: unknown; subject?: unknown; actor?: { host?: string | null; session?: string | null } },
  ): { thread_id: string; thread_name: string | null; subject: string | null; changed: boolean } {
    const target = this.messages.get(threadIdOrMessageId);
    const rootId = target?.thread_id ?? threadIdOrMessageId;
    const root = this.messages.get(rootId);
    if (!root || root.thread_id !== rootId || root.taken_back_at) throw new InboxError("thread_not_found", `No thread ${threadIdOrMessageId}.`);
    if (input.name === undefined && input.subject === undefined) {
      throw new InboxError("validation_error", "Provide name, subject, or both.");
    }

    let nextName: string | null = root.thread_name ?? null;
    let nameChanged = false;
    if (input.name !== undefined) {
      const name = checkAgentRenameName(input.name);
      if (root.thread_name !== name) {
        const holders = this.openThreadsNamed(root.project_id, name, rootId);
        if (holders.length > 0) {
          const shown = holders.length === 1 ? (this.messages.get(holders[0]!)?.thread_name ?? null) : null;
          const message =
            shown === null || inboxThreadNameKey(shown) === inboxThreadNameKey(name)
              ? `Another open thread in this project is already named "${shown ?? name}".`
              : `Another open thread in this project, "${shown}", still answers to "${name}".`;
          throw new InboxError("thread_name_taken", message, { field: "name", ...(holders.length === 1 ? { thread_id: holders[0] } : {}) });
        }
        nextName = name;
        nameChanged = true;
      }
    }

    let nextSubject: string | null = root.subject ?? null;
    let subjectChanged = false;
    if (input.subject !== undefined) {
      const subject = checkAgentRenameSubject(input.subject);
      if ((root.subject ?? null) !== subject) {
        nextSubject = subject;
        subjectChanged = true;
      }
    }

    if (!nameChanged && !subjectChanged) {
      return { thread_id: rootId, thread_name: root.thread_name ?? null, subject: root.subject ?? null, changed: false };
    }

    const at = this.stamp();
    const updated: InboxMessage = {
      ...root,
      ...(nameChanged
        ? {
            thread_name: nextName!,
            named_by: {
              kind: "agent" as const,
              host: input.actor?.host ?? null,
              session: input.actor?.session ?? "",
              // The root itself, never a reply: how a replay tells this from a reply's naming (`agentToolNamed`).
              message_id: root.id,
              at,
            },
          }
        : {}),
      ...(subjectChanged ? { subject: nextSubject! } : {}),
    };
    this.appendMessage(updated, at);
    return { thread_id: rootId, thread_name: updated.thread_name ?? null, subject: updated.subject ?? null, changed: true };
  }

  /**
   * An agent's message. Where it lands (owner ruling 2026-10-07, "a row is a
   * thread"), first match wins:
   *  1. reply_to: that message's thread, as a reply to it (`thread` ignored);
   *  2. `thread`: the open thread of that name in the project, across
   *     sessions; a new thread under the name when there is none or it is
   *     resolved;
   *  3. otherwise: the session's open default (unnamed) thread in the
   *     project; a new one when it has none or its last one is resolved, or
   *     when the sender has no session.
   * A thread keeps its first message's subject. Routing reads only the
   * store's log, so a replay routes the same way.
   */
  sendMessage(input: InboxSendInput): InboxSendResult {
    if (input.permission !== true && isInboxPermissionSession(input.author.session)) {
      throw new InboxError("validation_error", `agent_session: "${INBOX_PERMISSION_SESSION_PREFIX}" is reserved for the Inbox's own permission questions.`, { field: "agent_session" });
    }
    const body = input.body;
    if (typeof body !== "string" || body.trim() === "") throw new InboxError("validation_error", "body: a message needs a body.", { field: "body" });
    // One line of plain text, checked before anything else (a reply ignores
    // its subject, but leaked tool-call text means the call itself was
    // malformed): nothing is written, so a corrected retry with the same
    // idempotency_key lands once.
    const subjectCheck = checkInboxSubject(input.subject);
    if (!subjectCheck.ok) throw new InboxError("validation_error", `subject: ${subjectCheck.message}`, { field: "subject" });
    let threadName: string | null = null;
    if (input.thread !== undefined && input.thread !== null && !input.reply_to) {
      const checked = checkInboxThreadName(input.thread);
      if (!checked.ok) throw new InboxError("validation_error", `thread: ${checked.message}`, { field: "thread" });
      threadName = checked.name;
    }
    let projectId = input.project_id;
    let threadId: string | null = null;
    let replyTo: string | null = null;
    if (input.reply_to) {
      const parent = this.messages.get(input.reply_to);
      if (!parent) throw new InboxError("message_not_found", `No message ${input.reply_to}.`, { field: "reply_to" });
      // A swarm's ghost thread takes words only through `swarm say` (swarm.ts), so they reach its members.
      if (this.ghostParents.has(parent.thread_id)) throw new InboxError("validation_error", SWARM_GHOST_SEND_REFUSED, { field: "reply_to" });
      projectId = parent.project_id;
      threadId = parent.thread_id;
      replyTo = parent.id;
    }
    if (!this.projectsById.has(projectId)) throw new InboxError("project_not_found", `No project ${projectId}.`);
    // A reply's `thread` routes nothing; it may name a thread the person started (below).
    const replyThread = replyTo && typeof input.thread === "string" && input.thread.trim() !== "" ? input.thread.trim() : null;

    const supersedes = this.normalizeSupersedes(input.supersedes);
    const done = this.normalizeDone(input.done);
    const answeredRequests = normalizeInboxAnsweredRequests(input.answered_in_reply);
    if (!answeredRequests.ok) throw new InboxError("invalid_answered_in_reply", `answered_in_reply: ${answeredRequests.reason}`, { field: "answered_in_reply" });
    const answered = answeredRequests.requests;
    const key = input.idempotency_key?.trim() || null;
    if (key) {
      for (const message of this.keyed(key)) {
        // Across a combined project: a retry from either folder is the same call.
        if (message.idempotency_key !== key || !isAgentAuthor(message.author) || !this.sameProject(message.project_id, projectId)) continue;
        // A retry is the same call: the same body, reply target, thread
        // name (a reply's `thread` included; compared as routing compares
        // names) and superseded ids. The thread it joined is the first
        // call's, whatever the routing would say now, and so is what its
        // naming came to.
        // A reply's `thread` counts only where it could name the thread (the reply kept `thread_naming`):
        // anywhere else it is ignored, and an older store never recorded it. A root the person renamed since keeps
        // no record of the name the call sent: the name is not compared.
        const naming = !!message.thread_naming;
        const liveIds = (sites: readonly { id: string }[] | undefined) => (sites ?? []).map((site) => site.id);
        const same = sameInboxSend(
          { body: message.body, reply_to: message.reply_to, thread_name: renamedSince(message) ? threadName : (message.thread_name ?? null), reply_thread: naming ? (message.reply_thread ?? null) : null, guide: message.guide?.input_sha256 ?? null, supersedes: message.supersedes ?? [], done: message.done ?? [], answered: (message.answered_in_reply ?? []).map((r) => r.question), live: liveIds(message.live_sites) },
          { body, reply_to: replyTo, thread_name: threadName, reply_thread: naming ? replyThread : null, guide: input.guide?.input_sha256 ?? null, supersedes, done, answered: answered.map((r) => r.question), live: liveIds(input.live_sites) },
        );
        if (!same) {
          throw new InboxError(
            "idempotency_key_reused",
            "This idempotency_key was already used for a different message.",
            { message_id: message.id },
          );
        }
        const markedDone = this.doneBy(message.id);
        const keptSkips = inboxStoredSkips(message);
        const markedAnswered = this.answeredInReplyBy(message.id);
        return {
          message: this.wire(message),
          replayed: true,
          ...(message.thread_naming ? { naming: message.thread_naming } : {}),
          ...(markedDone.length > 0 ? { done: markedDone } : {}),
          ...(markedAnswered.length > 0 ? { answered_in_reply: markedAnswered, answered_in_reply_marks: this.answeredMarksBy(message.id) } : {}),
          ...this.answeredSkippedOnReplay(message, markedAnswered),
          ...(keptSkips ? { skipped: keptSkips } : {}),
        };
      }
    }

    if (!replyTo) threadId = this.routeThread(projectId, threadName) ?? (input.author.kind === "agent" && !input.inbox ? this.archivedShipping(projectId, input.author.session) : null);
    // A send across a combined project can land in the other folder's thread. Every message of a thread
    // stays in its root's project (deleting a thread reads one folder), so this one is written there, and
    // its relative files keep starting at the folder it came from.
    let basePath = input.base_path;
    if (threadId && !replyTo) projectId = this.messages.get(threadId)!.project_id;
    if (projectId !== input.project_id && this.sameProject(projectId, input.project_id)) basePath ??= this.projectsById.get(input.project_id)!.root;

    // A reply into a thread the person started may name it, once (approval
    // "inbox-agent-names-own-thread"): its `thread`, checked by the
    // thread-name rules, and refused when another open thread of the project
    // already has the name (`threadNameTaken`). Decided before the reply is
    // written and kept on it (`thread_naming`), so a retry answers the same.
    let naming: InboxThreadNaming | undefined;
    if (replyTo && threadId && this.mayNameWithReply(threadId, input.author.session)) {
      if (replyThread === null) {
        naming = { status: "unnamed" };
      } else {
        const checked = checkInboxThreadName(replyThread);
        if (!checked.ok) {
          naming = { status: "refused", code: "invalid_thread_name", reason: `The name ${checked.message}` };
        } else if (this.threadNameTaken(projectId, checked.name, threadId)) {
          naming = {
            status: "refused",
            code: "thread_name_taken",
            reason: `Another open thread in this project is already named "${checked.name}".`,
          };
        } else {
          naming = { status: "named", name: checked.name };
        }
      }
    }

    const at = this.stamp();
    const id = inboxId("msg");
    const parsed = parseInboxQuestionBlocks(body);
    // Action items (approval "inbox-next-actions"): `:::action` blocks, kept as
    // question records of kind "action", numbered on their own (A1, A2…).
    const actions = parseInboxActionBlocks(body);
    // The questions inside attached Markdown files (issue #2828): after the body's, each with a key no
    // question of this message has (inboxFileQuestionKey), numbered within its file.
    const fileQuestions = this.fileQuestionsOf(input.attachments ?? [], input.attachment_questions ?? [], parsed, actions.map((a) => a.key));
    // Two choices that read the same would be one answer for both (inbox-choice-twins.ts).
    const twins = inboxTwinChoicesRefusal([...parsed, ...fileQuestions.map((f) => ({ ...f.question, file: f.attachment.name }))]);
    if (twins) throw new InboxError("validation_error", twins.message, { field: twins.field });
    const { plan: superseding, skipped } = this.planSupersede(threadId, id, supersedes, [...parsed, ...fileQuestions.map((f) => ({ key: f.key, replaces: f.question.replaces }))], actions, input.author.session);
    const doneIds = this.planDone(threadId, done, superseding, input.author);
    const answering = planInboxAnsweredInReply(this.answeredView(), threadId, answered, input.author, new Set(superseding.keys()), id, at, replyTo);
    const agentSubject = subjectCheck.subject;
    const holdsAlert =
      !!input.alert_hold_ms &&
      !input.guide &&
      actions.length === 0 &&
      fileQuestions.length === 0 &&
      inboxAlertWaits(parsed.map((q) => ({ key: q.key, kind: q.kind, prompt: q.prompt, stopped: q.stopped, choices: q.parsed.choices, reversible: q.parsed.reversible })));
    const message: InboxStoredMessage = {
      id,
      project_id: projectId,
      thread_id: threadId ?? id,
      reply_to: replyTo,
      author: input.author,
      // A message that asks nothing but carries an action item is named by the action item: it is what waits on the person.
      // A cloud agent's picture reads as its alt text: the path it names is never shown.
      subject: threadId ? null : (agentSubject || deriveInboxSubject(body, parsed.length > 0 ? parsed : actions, { picturesAsWords: isInboxCloudAuthor(input.author) })),
      ...(threadId ? {} : { subject_question: !agentSubject && (parsed[0] ?? actions[0]) ? `${id}/${(parsed[0] ?? actions[0])!.key}` : null }),
      ...(supersedes.length > 0 ? { supersedes } : {}),
      ...(done.length > 0 ? { done } : {}),
      ...(answered.length > 0 ? { answered_in_reply: answered } : {}),
      body,
      created_at: at,
      resolved_at: null,
      idempotency_key: key,
      thread_name: threadName,
      ...(input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments.map((attachment) => ({ ...attachment, sent_at: at })) }
        : {}),
      ...(input.inline_images !== undefined ? { inline_images: input.inline_images.map((image) => ({ ...image, sent_at: at })) } : {}),
      ...(input.film_sizes && input.film_sizes.length > 0 ? { film_sizes: input.film_sizes } : {}),
      ...(input.live_sites && input.live_sites.length > 0 ? { live_sites: input.live_sites.map((site) => ({ ...site, opened_at: at })) } : {}),
      ...(input.picture_it && input.attachments?.some((attachment) => attachment.id === input.picture_it!.attachment_id) ? { picture_it: input.picture_it } : {}),
      ...(input.look ? { look: input.look } : {}),
      ...(input.guide ? { guide: input.guide } : {}),
      ...(basePath ? { base_path: basePath } : {}),
      // Only into another project's thread: a send that landed in its own project (or one combined with it) is from there.
      ...(input.from_project && input.from_project.root !== this.projectsById.get(projectId)?.root && !this.projectGroup(projectId).some((id) => this.projectsById.get(id)?.root === input.from_project!.root)
        ? { from_project: { name: input.from_project.name, root: input.from_project.root } }
        : {}),
      ...(input.wakes === true ? { wakes: true } : {}),
      ...(input.turn_error === true ? { turn_error: true as const } : {}),
      ...(input.machine_note === true ? { machine_note: true as const } : {}),
      ...(input.launch_note === true ? { launch_note: true as const } : {}),
      ...(threadId && input.author.session && this.coordinatorGuest(threadId, { host: input.author.host ?? null, session: input.author.session, reply_to: input.reply_to ?? null }) ? { coordinator_guest: true as const } : {}),
      ...(input.swarm_plan === true ? { swarm_plan: true as const } : {}),
      ...(input.scheduled_change ? { scheduled_change: input.scheduled_change } : {}),
      ...(replyThread !== null ? { reply_thread: replyThread } : {}),
      ...(naming ? { thread_naming: naming } : {}),
      ...(skipped.length > 0 ? { supersede_skipped: skipped } : {}),
      ...(holdsAlert ? { alert_held_until: new Date(Date.parse(at) + input.alert_hold_ms!).toISOString() } : {}),
    };
    if (input.inbox && !threadId) this.inboxes.startIn(id, input.inbox);
    this.appendMessage(message, at);
    for (const question of parsed) {
      this.appendQuestion(
        {
          id: `${id}/${question.key}`,
          project_id: projectId,
          message_id: id,
          key: question.key,
          position: question.position,
          kind: question.kind,
          prompt: question.prompt,
          parsed: question.parsed,
          stopped: question.stopped,
          holds_up: question.holds_up,
          asked_by_agent_id: input.author.session,
          answer: null,
          revision: 0,
          sent_revision: 0,
          picked_by: null,
          picked_at: null,
          sent_reply_id: null,
        },
        at,
      );
    }
    for (const { key: fileKey, question, attachment } of fileQuestions) {
      this.appendQuestion(
        {
          id: `${id}/${fileKey}`,
          project_id: projectId,
          message_id: id,
          key: fileKey,
          position: question.position,
          kind: question.kind,
          prompt: question.prompt,
          parsed: question.parsed,
          stopped: question.stopped,
          holds_up: question.holds_up,
          asked_by_agent_id: input.author.session,
          answer: null,
          revision: 0,
          sent_revision: 0,
          picked_by: null,
          picked_at: null,
          sent_reply_id: null,
          attachment: { id: attachment.id, name: attachment.name, key: question.key },
        },
        at,
      );
    }
    for (const action of actions) {
      this.appendQuestion(
        {
          id: `${id}/${action.key}`,
          project_id: projectId,
          message_id: id,
          key: action.key,
          position: action.position,
          kind: "action",
          prompt: action.prompt,
          parsed: { context: action.why, choices: [], aliases: [], recommendation: null, suggested_text: null, line: action.line },
          stopped: action.stopped,
          holds_up: action.holds_up,
          asked_by_agent_id: input.author.session,
          answer: null,
          revision: 0,
          sent_revision: 0,
          picked_by: null,
          picked_at: null,
          sent_reply_id: null,
          action: action.action,
          action_result: null,
        },
        at,
      );
    }
    // The superseded questions last, so whoever reads them finds the message
    // that superseded them. A pick saved on one stays on it, never sent.
    const reason = inboxTakeBackReason(input.reason);
    for (const [questionId, by] of superseding) {
      const record = this.questions.get(questionId)!;
      this.appendQuestion({ ...record, superseded_by: reason ? { ...by, reason } : by }, at);
    }
    for (const [questionId, answer] of answering.marks) this.appendQuestion({ ...this.questions.get(questionId)!, answered_in_reply: answer }, at);
    if (answering.skipped.length > 0) {
      const noteAt = this.stamp();
      this.appendMessage(
        {
          id: inboxId("msg"),
          project_id: message.project_id,
          thread_id: message.thread_id,
          reply_to: message.id,
          author: { kind: "person" },
          subject: null,
          body: composeInboxNotMarkedBody(answering.skipped),
          created_at: noteAt,
          resolved_at: null,
          idempotency_key: null,
          not_marked: answering.skipped.map((s) => s.question),
        },
        noteAt,
      );
    }
    // The action items the agent saw done: closed, nothing sent. A Done or Can't do it the person
    // had waiting in their draft is kept under `person`: its note still goes with their Send (Q3). A skip
    // the person already sent is kept the same way (nothing of it is left to send).
    for (const questionId of doneIds) {
      const record = this.questions.get(questionId)!;
      const result = record.action_result?.by === "person" ? record.action_result : null;
      const mine = result && (result.staged === true || result.outcome === "skip") ? result : null;
      // A sent skip stays sent at its new revision: the person's reply keeps listing it, and a mark on it is still refused.
      const wasSent = record.revision > 0 && record.sent_revision === record.revision;
      this.appendQuestion(
        {
          ...record,
          revision: record.revision + 1,
          ...(wasSent ? { sent_revision: record.revision + 1 } : {}),
          action_result: {
            outcome: "done",
            note: null,
            at,
            by: "agent",
            message_id: id,
            ...(mine ? { person: { outcome: mine.outcome, note: mine.note, at: mine.at } } : {}),
          },
        },
        at,
      );
    }
    // The name, last: the root written again with `thread_name` and
    // `named_by` (append-only; `apply` indexes a name it gains at that line,
    // in seq order, so a replay routes the same). A crash between the reply
    // line and this one leaves the reply saying `named` over an unnamed
    // thread, which a later reply can still name; accepted, as for any
    // half-written send.
    if (naming?.status === "named" && threadId) {
      const root = this.messages.get(threadId)!;
      this.appendMessage(
        {
          ...root,
          thread_name: naming.name,
          named_by: { kind: "agent", host: input.author.host, session: input.author.session!, message_id: id, at },
        },
        at,
      );
    }
    // An agent wrote in an archived thread whose questions moved: it comes back to the person, so where they moved
    // no longer applies (the archived foot would point away from what is now live). The archive line stays.
    if (threadId && input.author.kind === "agent") {
      const root = this.messages.get(threadId)!;
      if (root.resolved_at !== null && root.moved_to) {
        this.appendMessage({ ...root, moved_to: null }, at);
        this.withdrawMovedNotes(threadId, null);
      }
    }
    // A reply from the agent reopens nothing: a resolved thread stays resolved.
    return {
      message: this.wire(message),
      replayed: false,
      ...(naming ? { naming } : {}),
      ...(doneIds.length > 0 ? { done: doneIds } : {}),
      ...(answering.marks.size > 0 ? { answered_in_reply: [...answering.marks.keys()], answered_in_reply_marks: [...answering.marks].map(([question, mark]) => ({ question, reply: mark.reply_id, quote: mark.quote })) } : {}),
      ...(answering.skipped.length > 0 ? { answered_in_reply_skipped: answering.skipped } : {}),
      ...(skipped.length > 0 ? { skipped } : {}),
    };
  }

  /**
   * The questions of a send's attached Markdown files (issue #2828), in
   * attachment order and each file's block order, with the record key each
   * takes (`inboxFileQuestionKey`: the file's key unless the body, an action
   * item or an earlier file has it). Only files this send attaches; an
   * action block in a file is not read (only questions), nor one that
   * repeats a body question (`inboxFileQuestionTwin`).
   */
  private fileQuestionsOf(
    attachments: readonly InboxAttachment[],
    asked: NonNullable<InboxSendInput["attachment_questions"]>,
    body: readonly ParsedInboxQuestion[],
    actionKeys: readonly string[],
  ): { key: string; question: ParsedInboxQuestion; attachment: InboxAttachment }[] {
    if (asked.length === 0) return [];
    const taken = new Set([...body.map((q) => q.key), ...actionKeys]);
    const bodyShapes = body.map((q) => ({ key: q.key, choices: q.parsed.choices }));
    const out: { key: string; question: ParsedInboxQuestion; attachment: InboxAttachment }[] = [];
    for (const attachment of attachments) {
      const entry = asked.find((a) => a.attachment_id === attachment.id);
      if (!entry) continue;
      for (const question of entry.questions) {
        if (inboxFileQuestionTwin({ key: question.key, choices: question.parsed.choices }, bodyShapes)) continue;
        const key = inboxFileQuestionKey(question.key, taken);
        if (key !== null) out.push({ key, question, attachment });
      }
    }
    return out;
  }

  /** send_message's `done` as the store keeps it: trimmed, each once, in order. */
  private normalizeDone(value: unknown): string[] {
    if (value === undefined || value === null) return [];
    const refuse = (message: string) => new InboxError("invalid_done", `done: ${message}`, { field: "done" });
    if (!Array.isArray(value)) throw refuse("a list of ids, each `<message id>/<key>` of an action item (or `<message id>` for all its action items).");
    if (value.length > INBOX_SUPERSEDES_MAX) throw refuse(`at most ${INBOX_SUPERSEDES_MAX} ids.`);
    const out: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string" || entry.trim() === "") throw refuse("each id is a string, `<message id>/<key>` of an action item.");
      const id = entry.trim();
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  /** The action items a message marked done by its `done` (`<message id>/<key>`), in thread order. */
  doneBy(messageId: string): string[] {
    const message = this.messages.get(messageId);
    if (!message) return [];
    const out: string[] = [];
    for (const member of this.threadMessages(message.thread_id)) {
      for (const record of this.questionRecords(member.id)) {
        if (record.kind === "action" && record.action_result?.by === "agent" && record.action_result.message_id === messageId) out.push(record.id);
      }
    }
    return out;
  }

  /** A thread's action items still waiting on the person (open, or marked inside the Undo window), with what to do. */
  openActionsOf(threadId: string | null): { id: string; prompt: string }[] {
    if (threadId === null) return [];
    const out: { id: string; prompt: string }[] = [];
    for (const message of this.threadMessages(threadId)) {
      const closed = this.closedByArchive(message);
      for (const record of this.questionRecords(message.id)) {
        if (record.kind === "action" && isInboxQuestionSupersedable(inboxQuestionState(record, closed))) out.push({ id: record.id, prompt: record.prompt });
      }
    }
    return out;
  }

  /**
   * Which action items a new message marks done (send_message's `done`): each id
   * must name an open action item (open, or marked inside its Undo window) of
   * `threadId`, the thread the message lands in, else the whole send is
   * refused with `invalid_done`, listing that thread's open action items. One this
   * message also supersedes stays superseded.
   */
  private planDone(
    threadId: string | null,
    done: readonly string[],
    superseding: ReadonlyMap<string, InboxSupersededBy>,
    author: Extract<InboxAuthor, { kind: "agent" }>,
  ): string[] {
    if (done.length === 0) return [];
    const out: string[] = [];
    const problems: string[] = [];
    for (const ref of done) {
      const target = parseInboxDoneRef(ref);
      if (!target) {
        problems.push(`"${ref}" is not an action item's id: write <message id>/<key> (the key starts with a-; read_thread gives it).`);
        continue;
      }
      const message = this.messages.get(target.message_id);
      if (!message || !isAgentAuthor(message.author)) {
        problems.push(`${ref}: no agent message ${target.message_id}.`);
        continue;
      }
      if (threadId === null || message.thread_id !== threadId) {
        problems.push(`${ref} is in another thread (${message.thread_id}): send with reply_to ${target.message_id} to mark it done there.`);
        continue;
      }
      // Only the session that wrote an action item marks it done (another agent's action item is not yours to close),
      // or the session a still-waiting Re-ask note was sent to, for the ids that note lists (the asker ended; #2059).
      const writer =
        (message.author.session ?? null) === (author.session ?? null) && (message.author.host ?? null) === (author.host ?? null);
      const granted = writer ? null : this.reaskGrants(threadId, author);
      if (!writer && ![...granted!].some((id) => id === `${message.id}/${target.key}` || (target.key === null && id.startsWith(`${message.id}/`)))) {
        problems.push(`${ref}: that action item is another session's; only the session that wrote an action item marks it done.`);
        continue;
      }
      const records = this.questionRecords(message.id).filter(
        (r) => r.kind === "action" && (target.key === null || r.key === target.key) && (granted === null || granted.has(r.id)),
      );
      if (records.length === 0) {
        problems.push(target.key === null ? `${ref}: that message has no action item.` : `${ref}: message ${target.message_id} has no action item ${target.key}.`);
        continue;
      }
      const resolved = this.closedByArchive(message);
      // Open, or the person's Done or Can't do it waiting in their draft: the agent's done settles that one, and the
      // person's note still goes with their Send (approval "inbox-action-items-in-reply", Q3). One the person marked
      // through the timed path (decision mode, the phone door), inside its Undo window, is theirs and goes as they said.
      // One the person skipped and sent: the agent may still see it done (the person chose not to, the agent did it).
      const open = records.filter((r) => {
        const state = inboxQuestionState(r, resolved);
        const mark = r.action_result?.by === "person" ? r.action_result : null;
        return state === "open" || (state === "picked" && mark?.staged === true) || (state === "sent" && mark?.outcome === "skip");
      });
      if (open.length === 0) {
        const state = inboxQuestionState(records[0]!, resolved);
        problems.push(
          target.key === null
            ? `${ref}: that message has no open action item.`
            : state === "picked"
              ? `${ref}: ${PERSON_MARKED_WORDS}.`
              : `${ref} is not open (it is ${state}).`,
        );
        continue;
      }
      for (const record of open) if (!superseding.has(record.id) && !out.includes(record.id)) out.push(record.id);
    }
    if (problems.length > 0) {
      const open = this.openActionsOf(threadId);
      const listing =
        threadId === null
          ? "This message would start a new thread, which has no action items yet."
          : open.length > 0
            ? `Open action items in this thread: ${open.map((a) => `${a.id} (${a.prompt})`).join("; ")}.`
            : "This thread has no open action items.";
      throw new InboxError("invalid_done", `done: ${problems.join(" ")} Nothing was sent. ${listing}`, { field: "done", open_actions: open });
    }
    return out;
  }

  /** send_message's `supersedes` as the store keeps it: trimmed, each once, in order. */
  private normalizeSupersedes(value: unknown): string[] {
    if (value === undefined || value === null) return [];
    const refuse = (message: string) => new InboxError("invalid_supersedes", `supersedes: ${message}`, { field: "supersedes" });
    if (!Array.isArray(value)) throw refuse("a list of ids, each `<message id>` or `<message id>/<key>`.");
    if (value.length > INBOX_SUPERSEDES_MAX) throw refuse(`at most ${INBOX_SUPERSEDES_MAX} ids.`);
    const out: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string" || entry.trim() === "") throw refuse("each id is a string, `<message id>` or `<message id>/<key>`.");
      const id = entry.trim();
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  private answeredView(): InboxAnsweredView {
    return {
      message: (id) => this.messages.get(id),
      threadMessages: (threadId) => this.threadMessages(threadId),
      questionRecords: (messageId) => this.questionRecords(messageId),
      closedByArchive: (message) => this.closedByArchive(message),
      openQuestionsOf: (threadId) => this.openQuestionsOf(threadId),
      sentTo: (message, session) => this.isFor(message, session),
      reachedSession: (message, session) => {
        if (!this.isFor(message, session)) return false;
        if (this.isOwner(message, session)) {
          const holder = this.heldBy(message);
          if (holder?.session === session) return true;
        }
        const tag = tagOf(message, session);
        return tag !== null && (!!tag.delivery || !!tag.read_at);
      },
    };
  }

  private answeredSkippedOnReplay(message: InboxMessage, marked: readonly string[]): { answered_in_reply_skipped?: { question: string; reason: string }[] } {
    const left = (message.answered_in_reply ?? []).filter((r) => !marked.includes(r.question));
    if (left.length === 0) return {};
    const members = this.threadMessages(message.thread_id);
    const at = members.findIndex((m) => m.id === message.id);
    const reopened = (q: string) => members.slice(at + 1).some((m) => m.reopened?.includes(q));
    const told = (q: string) =>
      members
        .slice(at + 1)
        .find((m) => m.reply_to === message.id && m.not_marked?.includes(q))
        ?.body.split("\n")
        .find((line) => line.startsWith(`- ${q}`))
        ?.slice(2);
    const reason = (q: string) =>
      reopened(q) ? `${q}: the person reopened it after this message marked it answered.` : (told(q) ?? `${q}: it was no longer open to mark when this message arrived.`);
    return { answered_in_reply_skipped: left.map((r) => ({ question: r.question, reason: reason(r.question) })) };
  }

  /** Each question a message marked answered, with the reply and the words it used. */
  answeredMarksBy(messageId: string): { question: string; reply: string; quote: string }[] {
    const message = this.messages.get(messageId);
    if (!message) return [];
    return this.threadMessages(message.thread_id).flatMap((member) =>
      this.questionRecords(member.id).flatMap((r) => (r.answered_in_reply?.message_id === messageId ? [{ question: r.id, reply: r.answered_in_reply.reply_id, quote: r.answered_in_reply.quote }] : [])),
    );
  }

  answeredInReplyBy(messageId: string): string[] {
    const message = this.messages.get(messageId);
    if (!message) return [];
    return this.threadMessages(message.thread_id).flatMap((member) =>
      this.questionRecords(member.id).filter((r) => r.answered_in_reply?.message_id === messageId).map((r) => r.id),
    );
  }

  reopenAnswered(messageId: string, key: string): InboxQuestion[] {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const record = this.questionRecords(messageId).find((r) => r.key === key);
    if (!record) throw new InboxError("question_not_found", `No question ${key} on message ${messageId}.`, { key, message_id: messageId });
    if (!record.answered_in_reply) return this.questionsOf(messageId);
    const at = this.stamp();
    this.appendQuestion({ ...record, answered_in_reply: null }, at);
    this.appendMessage(
      {
        id: inboxId("msg"),
        project_id: message.project_id,
        thread_id: message.thread_id,
        reply_to: message.id,
        author: { kind: "person" },
        subject: null,
        body: composeInboxAnsweredReopenedBody(record),
        created_at: at,
        resolved_at: null,
        idempotency_key: null,
        reopened: [record.id],
      },
      at,
    );
    return this.questionsOf(messageId);
  }

  /** The questions a message superseded (`<message id>/<key>`), in thread order. */
  supersededBy(messageId: string): string[] {
    const message = this.messages.get(messageId);
    if (!message) return [];
    const out: string[] = [];
    for (const member of this.threadMessages(message.thread_id)) {
      for (const record of this.questionRecords(member.id)) if (record.superseded_by?.message_id === messageId) out.push(record.id);
    }
    return out;
  }

  /**
   * A thread's questions and action items that may still be superseded (open, or picked and not sent), with
   * their prompts, as `invalid_supersedes` lists them. An action item the person marked through the timed path
   * (inside its Undo window) is never superseded, so it is not listed either: the refusal and the list agree.
   */
  openQuestionsOf(threadId: string | null): { id: string; prompt: string }[] {
    if (threadId === null) return [];
    const out: { id: string; prompt: string }[] = [];
    for (const message of this.threadMessages(threadId)) {
      const closed = this.closedByArchive(message);
      for (const record of this.questionRecords(message.id)) {
        const state = inboxQuestionState(record, closed);
        if (!isInboxQuestionSupersedable(state)) continue;
        if (record.kind === "action" && state === "picked" && record.action_result?.staged !== true) continue;
        out.push({ id: record.id, prompt: record.prompt });
      }
    }
    return out;
  }

  /**
   * Which questions a new message supersedes, and by what: each id of
   * `supersedes` (replaced by the message's only question when it asks
   * exactly one, else by the message alone: "No longer applies"), then each
   * block's `Replaces:` line (replaced by that block's question, which
   * wins). Every id must name a question of `threadId`, the thread the
   * message lands in (a key alone names the one open question of the thread
   * with it), else the whole send is refused with `invalid_supersedes`,
   * listing that thread's open questions. One no longer open is left as it
   * is and returned in `skipped`. A message named whole gives up its file's wait for approval too: that is read from
   * the `supersedes` the new message keeps (core `inboxApprovalFacts`), so nothing is planned for it here.
   */
  private planSupersede(
    threadId: string | null,
    messageId: string,
    supersedes: readonly string[],
    parsed: readonly { key: string; replaces: string[] }[],
    /**
     * The new message's action items (`:::action`). A question is replaced only by a
     * question and an action item only by an action item: `supersedes` names the new
     * message's only question (or only action item) as the replacement of an old
     * one of the same kind, and a block's `Replaces:` line reaches only
     * records of its own kind.
     */
    actions: readonly { key: string; replaces: string[] }[] = [],
    /** The sending session: a key alone that several open questions share names the one it asked, when only one is its own. */
    caller: string | null = null,
  ): { plan: Map<string, InboxSupersededBy>; skipped: InboxSupersedeSkip[] } {
    const plan = new Map<string, InboxSupersededBy>();
    const skips: { skip: InboxSupersedeSkip; meant: string[] }[] = [];
    const onlyQuestion = parsed.length === 1 ? parsed[0]!.key : null;
    const onlyAction = actions.length === 1 ? actions[0]!.key : null;
    type Family = "question" | "action" | null;
    const requests: { ref: string; by: InboxSupersededBy; where: string; family: Family }[] = [
      ...supersedes.map((ref) => ({ ref, by: { message_id: messageId, key: null }, where: "supersedes", family: null as Family })),
      ...parsed.flatMap((question) =>
        question.replaces.map((ref) => ({ ref, by: { message_id: messageId, key: question.key }, where: "Replaces:", family: "question" as Family })),
      ),
      ...actions.flatMap((action) =>
        action.replaces.map((ref) => ({ ref, by: { message_id: messageId, key: action.key }, where: "Replaces:", family: "action" as Family })),
      ),
    ];
    const familyOf = (record: InboxQuestionRecord): "question" | "action" => (record.kind === "action" ? "action" : "question");
    // `supersedes`: the new message's only block of the old record's kind replaces it, else "No longer applies".
    const byFor = (request: { by: InboxSupersededBy; family: Family }, record: InboxQuestionRecord): InboxSupersededBy =>
      request.family === null ? { message_id: messageId, key: familyOf(record) === "action" ? onlyAction : onlyQuestion } : request.by;
    if (requests.length === 0) return { plan, skipped: [] };
    const problems: string[] = [];
    // Which new block's Replaces: line claimed each old question: two blocks
    // cannot both replace one question.
    const claimedBy = new Map<string, string>();
    const resolvedRequests = requests.flatMap((request) => {
      const bare = parseInboxBareKey(request.ref);
      const named = bare === null ? null : this.bareKeyRef(threadId, bare, request.family, caller);
      if (named !== null && "problem" in named) {
        problems.push(`${request.where} ${request.ref}: ${named.problem}`);
        return [];
      }
      return (named?.refs ?? [request.ref]).map((target) => ({ ...request, target }));
    });
    for (const request of resolvedRequests) {
      const { ref, by, where, family } = request;
      const target = parseInboxSupersedeRef(request.target);
      if (!target) {
        problems.push(`${where} "${ref}" is not an id: write <message id>/<key> (read_thread gives the keys) or <message id>.`);
        continue;
      }
      const message = this.messages.get(target.message_id);
      if (!message || !isAgentAuthor(message.author)) {
        problems.push(`${where} ${ref}: no agent message ${target.message_id}.`);
        continue;
      }
      if (threadId === null || message.thread_id !== threadId) {
        problems.push(
          `${where} ${ref} is in another thread (${message.thread_id}): only questions of the thread this message lands in can be superseded; send with reply_to ${target.message_id} to write in that thread.`,
        );
        continue;
      }
      const records = this.questionRecords(message.id).filter(
        (r) => (target.key === null || r.key === target.key) && (family === null || familyOf(r) === family),
      );
      if (target.key !== null && records.length === 0) {
        const other = this.questionRecords(message.id).some((r) => r.key === target.key);
        problems.push(
          other
            ? `${where} ${ref}: a ${family === "action" ? "action item" : "question"} replaces only a ${family === "action" ? "action item" : "question"}; use supersedes to withdraw it.`
            : `${where} ${ref}: message ${target.message_id} has no question ${target.key}.`,
        );
        continue;
      }
      const resolved = this.closedByArchive(message);
      // `<key>@<revision>`: only while the person has not touched it since. A resend would drop their pick, or put a
      // second open copy beside their answer, so the send is refused and says to reply instead.
      const moved = target.revision === null ? undefined : records.find((r) => r.revision !== target.revision);
      if (moved) {
        const state = inboxQuestionState(moved, resolved);
        // Only what the record shows: who picked, or what state it is in now (a cleared pick, a take-back or a reopened
        // card leaves it open with a newer revision, said as "it has changed").
        const who = isInboxCoordinatorPick(moved.picked_by) ? "the person's coordinator" : "the person";
        const did =
          state === "picked"
            ? `${who} has picked an answer to it`
            : state === "sent"
              ? `${who} has answered it`
              : state === "answered_in_reply"
                ? "it was marked answered in the person's reply"
                : state === "open"
                  ? "it has changed"
                  : state === "superseded"
                    ? "it was replaced"
                    : "it was closed";
        problems.push(
          `${where} ${ref}: ${did} since you asked, so it was not replaced (that could lose an answer). Send what you meant to add as a reply in this thread instead: reply_to ${target.message_id}, without supersedes.`,
        );
        continue;
      }
      // A plain ref to a question the person has picked on: their answer may still be sent, so it is never dropped by a
      // resend that did not mean to (review's trial, 2026-12-16: 2 of 3 agents saw the pick and replaced it anyway).
      // Replacing it on purpose names the revision the pick is at, which this refusal gives; the Replaced card keeps the pick.
      const picked = target.revision === null ? records.filter((r) => r.kind !== "action" && inboxQuestionState(r, resolved) === "picked") : [];
      if (picked.length > 0) {
        for (const record of picked) {
          const answer = record.answer;
          const what = answer?.skipped
            ? "to skip it"
            : [...(answer?.selected ?? []), ...(answer?.other ? [answer.other] : []), ...(answer?.text ? [answer.text] : [])].map((part) => `"${part.length > 80 ? `${part.slice(0, 79)}…` : part}"`).join(" and ") || "an answer";
          const who = isInboxCoordinatorPick(record.picked_by) ? "the person's coordinator" : "the person";
          problems.push(
            `${where} ${ref}: ${who} has picked ${what} on ${record.id} and it may still be sent, so it was not replaced. Send what you meant to add as a reply in this thread instead: reply_to ${target.message_id}, without supersedes. Only if your work changed the question so that pick no longer fits, replace it on purpose with supersedes ["${record.id}@${record.revision}"].`,
          );
        }
        continue;
      }
      // An action item the person marked through the timed path (inside its Undo window) is theirs: it is never
      // superseded, so their answer goes as they said (a message-wide id leaves it out). One waiting in their reply
      // draft (`staged`) may never be sent: it is superseded like a picked question, and leaves the draft as Replaced.
      const personMarked = (r: InboxQuestionRecord) =>
        r.kind === "action" && inboxQuestionState(r, resolved) === "picked" && r.action_result?.staged !== true;
      const open = records.filter((r) => isInboxQuestionSupersedable(inboxQuestionState(r, resolved)) && !personMarked(r));
      if (open.length === 0) {
        const file = where === "supersedes" && target.key === null && threadId !== null ? this.approvalFacts(threadId).find((f) => f.message_id === message.id) : undefined;
        if (file && inboxApprovalWaits(file) && !resolved) continue;
        if (file && records.length === 0) {
          skips.push({ skip: { ref, id: message.id, was: "no_open_question", new_question: null }, meant: [] });
          continue;
        }
        if (records.length === 0) {
          problems.push(`${where} ${ref}: that message has no question.`);
          continue;
        }
        const first = records[0]!;
        const families = new Set(records.map(familyOf));
        const meant =
          request.family === null
            ? [families.has("question") ? onlyQuestion : null, families.has("action") ? onlyAction : null].filter((key): key is string => key !== null)
            : by.key === null
              ? []
              : [by.key];
        skips.push({
          skip: {
            ref,
            id: target.key === null ? message.id : first.id,
            was: target.key === null ? "no_open_question" : inboxSupersedeSkipState(first, resolved, personMarked(first)),
            new_question: null,
          },
          meant,
        });
        continue;
      }
      // A block's own Replaces: line names the replacement exactly, so it wins over the argument.
      if (where === "Replaces:" && by.key !== null) {
        const twice = open.find((record) => claimedBy.has(record.id) && claimedBy.get(record.id) !== by.key);
        if (twice) {
          problems.push(`Replaces: ${twice.id} is named by two questions (${claimedBy.get(twice.id)} and ${by.key}); one question can replace it.`);
          continue;
        }
        for (const record of open) claimedBy.set(record.id, by.key);
      }
      for (const record of open) {
        const replacement = byFor(request, record);
        if (!plan.has(record.id) || replacement.key !== null) plan.set(record.id, replacement);
      }
    }
    if (problems.length > 0) {
      const open = this.openQuestionsOf(threadId);
      const listing =
        threadId === null
          ? "This message would start a new thread, which has no questions yet."
          : open.length > 0
            ? `Open questions in this thread: ${open.map((q) => `${q.id} (${q.prompt})`).join("; ")}.`
            : "This thread has no open questions.";
      throw new InboxError("invalid_supersedes", `${problems.join(" ")} Nothing was sent. ${listing}`, {
        field: "supersedes",
        open_questions: open,
      });
    }
    const replacing = new Set([...plan.values()].map((by) => by.key));
    const merged = new Map<string, { skip: InboxSupersedeSkip; meant: Set<string> }>();
    for (const { skip, meant } of skips) {
      const kept = merged.get(skip.id) ?? { skip, meant: new Set<string>() };
      for (const key of meant) kept.meant.add(key);
      merged.set(skip.id, kept);
    }
    const skipped = [...merged.values()].map(({ skip, meant }) => {
      const alone = [...meant].find((key) => !replacing.has(key));
      return { ...skip, new_question: alone === undefined ? null : `${messageId}/${alone}` };
    });
    const root = threadId === null ? undefined : this.messages.get(threadId);
    if (plan.size === 0 && skipped.length > 0 && root && root.resolved_at !== null && root.moved_to) {
      const subject = root.moved_to.subject;
      throw new InboxError(
        "invalid_supersedes",
        `This thread is archived and its questions moved to thread ${root.moved_to.thread_id}${subject ? ` (${subject})` : ""}: nothing you named is open here, so nothing was sent.`,
        { field: "supersedes", moved_to: root.moved_to.thread_id },
      );
    }
    return { plan, skipped };
  }

  private bareKeyRef(threadId: string | null, key: string, family: "question" | "action" | null, caller: string | null = null): { refs: string[] } | { problem: string } {
    if (threadId === null) return { problem: "a key alone names a question of the thread you reply to; this message would start a new thread." };
    const named: InboxQuestionRecord[] = [];
    const open: InboxQuestionRecord[] = [];
    const own: InboxQuestionRecord[] = [];
    for (const message of this.threadMessages(threadId)) {
      if (!isAgentAuthor(message.author)) continue;
      const resolved = this.closedByArchive(message);
      for (const record of this.questionRecords(message.id)) {
        if (record.key !== key || (family !== null && (record.kind === "action" ? "action" : "question") !== family)) continue;
        named.push(record);
        const state = inboxQuestionState(record, resolved);
        if (isInboxQuestionSupersedable(state) && !(record.kind === "action" && state === "picked" && record.action_result?.staged !== true)) {
          open.push(record);
          if (caller !== null && message.author.session === caller) own.push(record);
        }
      }
    }
    if (open.length === 1) return { refs: [open[0]!.id] };
    // The same key on several open questions (the same words asked again): the caller's own, when it asked only one.
    if (own.length === 1) return { refs: [own[0]!.id] };
    if (open.length > 1) return { problem: `${open.length} open questions in this thread have that key (${open.map((r) => r.id).join(", ")}); write the one you mean as <message id>/<key>.` };
    if (named.length > 0) return { refs: named.map((r) => r.id) };
    return { problem: "no question in this thread has that key; write <message id>/<key>." };
  }

  private targetMessage(messageId: string): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    // A message the archive closed refuses; one an agent sent after the archive line is answerable.
    if (this.closedByArchive(message)) {
      throw new InboxError("thread_resolved", "This thread is resolved; reopen it to answer.");
    }
    return message;
  }

  /**
   * The message a Send's answer or skip is on: the reply's own (`raw`
   * absent), or another message of the same thread written by the same agent
   * session (one Send to one session is one reply, approval
   * "inbox-explicit-skip"). Anything else is refused before anything is
   * written; a message the archive closed refuses as the reply's own does.
   */
  private sendMessageOf(reply: InboxMessage, raw: string | undefined, field: string): InboxMessage {
    if (raw === undefined || raw === reply.id) return reply;
    const other = this.messages.get(raw);
    const sameSession =
      other !== undefined &&
      other.thread_id === reply.thread_id &&
      other.author.kind === "agent" &&
      reply.author.kind === "agent" &&
      !!reply.author.session &&
      other.author.session === reply.author.session &&
      (other.author.host ?? "") === (reply.author.host ?? "");
    if (!sameSession) {
      throw new InboxError("validation_error", `${field}: ${raw} is not a message of this thread from the session the reply goes to.`, { field });
    }
    if (this.closedByArchive(other!)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to answer.");
    return other!;
  }

  /**
   * A Send's `skip` list, checked: each entry a question key (the reply's own
   * message) or `{ message_id?, key }`, on a message `sendMessageOf` accepts,
   * and a question of that message (else refused). Returns the records as
   * they are now; the caller keeps the open ones.
   */
  private planSkips(reply: InboxMessage, raw: unknown, dropped?: InboxDroppedAnswer[]): InboxQuestionRecord[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new InboxError("validation_error", "skip: a list of question keys.", { field: "skip" });
    const out = new Map<string, InboxQuestionRecord>();
    raw.forEach((item, index) => {
      const field = `skip[${index}]`;
      const entry = typeof item === "string" ? { key: item } : item;
      if (!entry || typeof entry !== "object" || typeof (entry as { key?: unknown }).key !== "string") {
        throw new InboxError("validation_error", `${field}: a question key, or { message_id, key }.`, { field });
      }
      const messageId = (entry as { message_id?: unknown }).message_id;
      if (messageId !== undefined && typeof messageId !== "string") throw new InboxError("validation_error", `${field}.message_id: a message id.`, { field: `${field}.message_id` });
      const target = this.sendMessageOf(reply, messageId as string | undefined, `${field}.message_id`);
      const key = (entry as { key: string }).key;
      const record = this.questionRecords(target.id).find((r) => r.key === key);
      // A Skip of a question the message does not have (a stale card's key) is left out, as one that closed meanwhile is.
      if (!record) {
        dropped?.push({ message_id: target.id, key, reason: "not_found" });
        return;
      }
      if (record.kind === "action") throw actionNotQuestion(field, key);
      out.set(record.id, record);
    });
    return [...out.values()];
  }

  /**
   * Check every entry against the message's questions and plan the new
   * records. Nothing is written unless every entry passes.
   */
  private planAnswers(
    message: InboxMessage,
    entries: readonly InboxAnswerEntry[],
    mode: "pick" | "send",
    /** Each entry's index in the request's `questions` (a Send's entries are planned per message). */
    indices?: readonly number[],
    options: { unsentOnly?: boolean; confirmFull?: boolean } = {},
    /** A Send's: an answer whose question the message does not have (a stale card's key) or a newer one replaced is
     *  noted here and left out, never a refusal of the whole Send. */
    dropped?: InboxDroppedAnswer[],
  ): { record: InboxQuestionRecord; answer: QuestionAnswer | null | undefined }[] {
    const records = new Map(this.questionRecords(message.id).map((r) => [r.key, r]));
    const seen = new Set<string>();
    const plan: { record: InboxQuestionRecord; answer: QuestionAnswer | null | undefined }[] = [];
    entries.forEach((entry, position) => {
      const index = indices?.[position] ?? position;
      const field = `questions[${index}]`;
      if (!entry || typeof entry !== "object" || typeof entry.key !== "string") {
        throw new InboxError("validation_error", `${field}.key: required.`, { field: `${field}.key` });
      }
      if (seen.has(entry.key)) throw new InboxError("validation_error", `${field}.key: listed twice.`, { field: `${field}.key` });
      seen.add(entry.key);
      const asStored = mode === "send" && entry.revision === null && entry.answer === undefined;
      if (!asStored && (typeof entry.revision !== "number" || !Number.isInteger(entry.revision) || entry.revision < 0)) {
        throw new InboxError("validation_error", `${field}.revision: a non-negative integer is required.`, { field: `${field}.revision` });
      }
      const record = records.get(entry.key);
      if (!record && dropped) {
        dropped.push({ message_id: message.id, key: entry.key, reason: "not_found" });
        return;
      }
      if (!record) throw new InboxError("question_not_found", `No question ${entry.key} on message ${message.id}.`, { key: entry.key, message_id: message.id });
      if (record.kind === "action") throw actionNotQuestion(`${field}.key`, entry.key);
      // A superseded question takes no pick and no Send: a pick saved on it stays, never sent. A Send leaves it out
      // and goes on (the owner, 2026-12-17: "a way for the system to recover itself … so that other users don't get blocked").
      if (record.superseded_by && dropped) {
        dropped.push({ message_id: message.id, key: entry.key, reason: "superseded" });
        return;
      }
      if (record.superseded_by) {
        const by = { message_id: record.superseded_by.message_id, key: record.superseded_by.key ?? null };
        throw refusalError({ code: "question_superseded", key: entry.key, superseded_by: by });
      }
      if (record.answered_in_reply) {
        throw new InboxError("question_answered_in_reply", "This question was marked answered from the reply. Reopen it on its card to answer it there.", { key: entry.key });
      }
      // Mark read closed it: Move back reopens it, pick included.
      if (record.set_aside) {
        throw new InboxError("question_set_aside", `Question ${inboxQuestionLabel(record)} was closed when the thread was marked read; mark it unread to answer it.`, { key: entry.key });
      }
      if (!asStored && record.revision !== entry.revision) {
        throw refusalError({ code: "question_revision_conflict", key: entry.key, current_revision: record.revision });
      }
      if (entry.keep !== undefined && !(Array.isArray(entry.keep) && entry.keep.every((name) => QUESTION_ANSWER_FIELDS.includes(name)))) {
        throw new InboxError("validation_error", `${field}.keep: a list of an answer's fields.`, { field: `${field}.keep` });
      }
      // `unsentOnly` (decision mode): a question a reply already sent takes no new pick (nor a cleared one). Its
      // revision matches when the pick raced the Send (read before it, saved after), and saving it would reopen an
      // answer the agent already has. Without it a sent question takes a pick again, as the thread-state model has
      // it (the window never offers one; adr/implementation/inbox-thread-state.md).
      // A launched session's permission question is always unsent-only: its answer already went to the hook, and
      // a stale window or phone must never reopen it or rewrite what the thread says Claude was told.
      const permission = message.author.kind === "agent" && isInboxPermissionSession(message.author.session);
      const alreadySent = record.answer !== null && record.revision > 0 && record.sent_revision === record.revision;
      if (mode === "pick" && (options.unsentOnly === true || permission) && alreadySent) {
        throw refusalError({ code: "question_already_sent", key: entry.key });
      }
      // The same for a reply that carries its own answer: once the prompt is answered, the reply posts as text
      // and leaves the answer record alone (sendReply refuses it when nothing else is left to send).
      if (mode === "send" && permission && alreadySent) return;
      let answer: QuestionAnswer | null | undefined;
      if (entry.answer === null) {
        if (mode === "send") throw new InboxError("validation_error", `${field}.answer: a Send cannot clear a pick.`, { field: `${field}.answer` });
        answer = null;
      } else if (entry.answer === undefined) {
        if (mode === "pick") throw new InboxError("validation_error", `${field}.answer: a pick needs an answer (or null to clear).`, { field: `${field}.answer` });
        if (record.answer === null) throw new InboxError("validation_error", `${field}.answer: nothing is picked for ${entry.key}.`, { field: `${field}.answer` });
        if (record.sent_revision === record.revision) throw refusalError({ code: "question_already_sent", key: entry.key });
        answer = undefined;
      } else {
        const checked = checkInboxAnswer(record, entry.answer, `${field}.answer`, entry.keep?.length ? { fields: entry.keep, stored: record.answer } : null);
        if (!checked.ok) throw refusalError(checked.refusal);
        // An answer's files have no cap (the owner, 2026-12-14); a comment's keep theirs.
        answer = withAnswerFiles(checked.answer, record.answer, (images) => this.commentPictures(images, `${field}.answer.images`, Infinity));
        // Full permissions turns every later prompt off: the first time in a session it is picked only with the
        // person's confirmation (`confirm_full`, the window's "Switch this session to Full permissions?").
        // A consent step, not a control: the window that asks can send it.
        if (permission && answer?.selected.includes(INBOX_PERMISSION_FULL) && !(mode === "pick" && options.confirmFull === true) && !this.fullPermissionsUsed(message)) {
          throw new InboxError("validation_error", "Full permissions: confirm it first (confirm_full).", { field: "confirm_full" });
        }
      }
      plan.push({ record, answer });
    });
    return plan;
  }

  /**
   * Whether the session that wrote this permission question already switched to Full permissions from an
   * earlier one in the thread (its answer sent): only the first time asks for `confirm_full`.
   */
  private fullPermissionsUsed(message: InboxMessage): boolean {
    if (!isAgentAuthor(message.author)) return false;
    const session = message.author.session;
    for (const id of this.threadMessageIds(message.thread_id)) {
      if (id === message.id) continue;
      const earlier = this.message(id);
      if (earlier?.author.kind !== "agent" || earlier.author.session !== session) continue;
      for (const record of this.questionRecords(id)) {
        if (record.answer?.selected.includes(INBOX_PERMISSION_FULL) && record.revision > 0 && record.sent_revision === record.revision) return true;
      }
    }
    return false;
  }

  /** Save picks at once (no reply is written): each revision goes up by one. */
  /** `unsentOnly`: refuse a pick on a question a reply already sent (`question_already_sent`), as decision mode asks. */
  /** `confirmFull`: the person confirmed Full permissions on a launched session's permission question. */
  /**
   * `skipNow` (Skip on a question card): a skip of an open or picked question closes it at once, with no reply and no
   * wake. The agent reads it skipped in the thread, and the next reply to it carries it (`untoldSkip`). A question its
   * agent sent with a `Stopped:` line is sent as a reply of its own instead (`sentFrom`: where it was pressed), so that
   * agent is not left waiting.
   */
  savePicks(messageId: string, entries: readonly InboxAnswerEntry[], options: { unsentOnly?: boolean; confirmFull?: boolean; skipNow?: boolean; sentFrom?: InboxSentFrom | null } = {}): InboxQuestion[] {
    const message = this.targetMessage(messageId);
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new InboxError("validation_error", "questions: at least one question is required.", { field: "questions" });
    }
    const plan = this.planAnswers(message, entries, "pick", undefined, options);
    const skip = options.skipNow && plan.length === 1 && plan[0]!.answer?.skipped && ["open", "picked"].includes(inboxQuestionState(plan[0]!.record, this.closedByArchive(message))) ? plan[0]! : null;
    if (skip?.record.stopped) {
      this.sendReply(messageId, { questions: [{ key: skip.record.key, revision: skip.record.revision, answer: skip.answer! }], idempotency_key: `skip-${skip.record.id}-${skip.record.revision}`, sent_from: options.sentFrom });
      return this.questionsOf(messageId);
    }
    const at = this.stamp();
    if (skip) {
      const revision = skip.record.revision + 1;
      this.appendQuestion(withDontAskAnswer({ ...skip.record, answer: skip.answer!, revision, sent_revision: revision, sent_reply_id: null, picked_by: INBOX_PERSON, picked_at: at }), at);
      return this.questionsOf(messageId);
    }
    for (const { record, answer } of plan) {
      // A "Don't ask again" tick waiting on the answer goes with it when the answer becomes a skip or none.
      this.appendQuestion(
        withDontAskAnswer({
          ...record,
          answer: answer ?? null,
          revision: record.revision + 1,
          picked_by: answer ? INBOX_PERSON : null,
          picked_at: answer ? at : null,
        }),
        at,
      );
    }
    return this.questionsOf(messageId);
  }

  /**
   * The person's Send: optional words plus the listed questions' answers,
   * written as ONE reply in the thread. Replaying the same idempotency key on
   * the same message answers the reply it wrote, and writes nothing.
   */
  /**
   * The agent message a project already has under this idempotency key (what
   * `sendMessage` would replay), so a caller can skip work a replay never
   * uses: probing its live sites again, for one, which could refuse a retry
   * after the first send landed.
   */
  agentMessageByKey(projectId: string, key: string): InboxMessage | null {
    const trimmed = key.trim();
    if (!trimmed) return null;
    for (const message of this.keyed(trimmed)) if (message.project_id === projectId && message.author.kind === "agent") return message;
    return null;
  }

  /** The person's reply to this message written under this idempotency key, for a replayed Send. */
  replyByKey(messageId: string, key: string): InboxMessage | null {
    if (!this.messages.has(messageId) || !key) return null;
    for (const message of this.keyed(key)) if (message.reply_to === messageId && isPersonAuthor(message.author)) return message;
    return null;
  }

  sendReply(messageId: string, input: InboxReplyInput): InboxReplyResult {
    const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Send.", { field: "idempotency_key" });
    const replayed = this.replyByKey(messageId, key);
    if (replayed) return { reply: replayed, questions: this.questionsOf(messageId), replayed: true };
    const message = this.targetMessage(messageId);
    // After the message's own refusals (not found, resolved), so a gone
    // session is only ever the reason when it is the reason.
    if (input.to === null) {
      throw new InboxError("session_not_live", "That session is not live any more: the reply was not sent. Pick another session, or leave it for the next agent.");
    }
    const entries = input.questions ?? [];
    if (!Array.isArray(entries)) throw new InboxError("validation_error", "questions: must be a list.", { field: "questions" });
    const words = typeof input.words === "string" ? input.words : "";
    const skillReaction = planSkillReaction(input.skill_reaction);
    const nudge = planGridNudge(input.nudge);
    // One Send to one session is one reply: the answers may be on any of the
    // session's messages in this thread. Each is planned against its own
    // message's questions (revisions included); nothing is written unless
    // every entry passes.
    const byMessage = new Map<string, { entry: InboxAnswerEntry; index: number }[]>();
    entries.forEach((entry, index) => {
      const field = `questions[${index}].message_id`;
      const raw = entry && typeof entry === "object" ? (entry as InboxAnswerEntry).message_id : undefined;
      if (raw !== undefined && typeof raw !== "string") throw new InboxError("validation_error", `${field}: a message id.`, { field });
      const target = this.sendMessageOf(message, raw, field);
      byMessage.set(target.id, [...(byMessage.get(target.id) ?? []), { entry, index }]);
    });
    const plan: { record: InboxQuestionRecord; answer: QuestionAnswer | null | undefined }[] = [];
    // One answer whose question the message does not have (a stale card's key) or a newer one replaced never stops the rest of the Send.
    const dropped: InboxDroppedAnswer[] = [];
    for (const [id, list] of byMessage) {
      const target = this.messages.get(id)!;
      plan.push(...this.planAnswers(target, list.map((x) => x.entry), "send", list.map((x) => x.index), {}, dropped));
    }
    const feedback = typeof input.feedback === "string" ? input.feedback.trim() : "";
    // Every listed answer was on an answered permission question (planAnswers leaves those alone) and the reply
    // has no words of its own: say so, rather than "write a reply".
    if (entries.length > 0 && plan.length === 0 && words.trim() === "" && feedback === "" && (input.attachments ?? []).length === 0) {
      // Nothing but answers left out: nothing to write, not a refusal (the window drops them and says so).
      if (dropped.length > 0) throw new InboxError("nothing_to_send", "Nothing is left to send on this message: its answers' questions are gone or replaced.", { dropped });
      throw refusalError({ code: "question_already_sent", key: entries[0]!.key });
    }
    const carried = this.planSentAnnotations(message.thread_id, input.annotation_ids);
    const viewing = this.planViewing(message.thread_id, input.viewing, carried);
    // Skips only what the person listed ("Skip them"), and only while still open.
    const planned = new Set(plan.map((p) => p.record.id));
    const listed = this.planSkips(message, input.skip, dropped);
    const skips = listed.filter((r) => !planned.has(r.id) && inboxQuestionState(r, false) === "open");
    const attachments = input.attachments ?? [];
    const verdict = this.planReviewVerdict(message, input.review_verdict, carried);
    const fileVerdict = this.planAttachmentVerdict(message, input.attachment_verdict, carried);
    // The reviews whose comments this reply carries (code review in the Inbox): marked on the reply, whichever
    // message it answers (a Send puts guide comments on the thread's newest agent message), so the window can
    // tell a review happened in this thread (`inboxThreadHadReview`).
    const reviewCommentsOf = [...new Set(carried.filter((record) => !!record.guide && this.messages.get(record.message_id)?.guide?.review).map((record) => record.message_id))];
    // The action items whose Done or Can't do it waits in the draft go with this Send (approval "inbox-action-items-in-reply").
    const stagedActions = this.planStagedActions(message, input.actions);
    // Start / Send back on the agent's plan card (shared/inbox/plan-reply.ts): checked before anything is written. The
    // plan is the message `plan.message_id` names: the reply may answer a later message of the plan's session.
    const planReply = planPlanReply({ raw: input.plan, message, thread: this.threadMessages(message.thread_id), carried, carriesWords: words.trim() !== "" || feedback !== "", stepsOf: (session) => this.stepsOf(message.thread_id, session), to: input.handoff?.to ?? input.to });
    // A hand-off carries itself: picked from the "to" list, it goes with no words (the new agent reads the thread).
    if (!planReply && !input.handoff && plan.length === 0 && skips.length === 0 && stagedActions.length === 0 && words.trim() === "" && feedback === "" && attachments.length === 0) {
      // A Send meant only to skip, whose questions closed meanwhile
      // (answered, replaced, a Mark read), or only to carry action items that left the draft meanwhile
      // (taken back, sent from another window, the agent saw it done with no note): nothing to write, not a refusal.
      if (listed.length > 0 || dropped.length > 0 || (Array.isArray(input.actions) && input.actions.length > 0)) {
        throw new InboxError("nothing_to_send", "Nothing is left to send on this message.", dropped.length > 0 ? { dropped } : {});
      }
      throw new InboxError("validation_error", "words: write a reply or send at least one answer.", { field: "words" });
    }

    // The reply says which questions stay open: every one the replied-to
    // message's session asked in this thread (it asked in one message and
    // posted a plain update after it, and the words go to the update), never
    // another session's.
    const asker = message.author.kind === "agent" && message.author.session ? message.author : null;
    // New thread from this message asks the agent to carry its questions on and withdraw them here: no "still open,
    // don't re-ask it" line under those words.
    const stillOpen = input.author_only === true
      ? []
      : asker
      ? this.threadMessages(message.thread_id)
          .filter(
            (m) =>
              m.author.kind === "agent" &&
              m.author.session === asker.session &&
              (m.author.host ?? "") === (asker.host ?? "") &&
              !this.closedByArchive(m),
          )
          .flatMap((m) => this.questionRecords(m.id))
      : this.questionRecords(message.id);
    // Only answers to a coordinator's questions that stand for its workers': they go to those agents (the server's
    // inbox-coordinator-stand-in.ts), and the coordinator hears of them with its next batch, never by a wake.
    const carriedByAnswers = new Set(plan.flatMap((p) => ((p.answer === undefined ? p.record.answer : p.answer)?.images ?? []).map((file) => inboxCommentPicture(file.path)?.file ?? "")));
    const passedOn =
      plan.length + skips.length > 0 &&
      [...plan.map((p) => p.record), ...skips].every((r) => r.stand_in && !r.stand_in.settled) &&
      words.trim() === "" && feedback === "" && !planReply && !viewing && stagedActions.length === 0 && !input.handoff && !input.launch && !(Array.isArray(input.tags) && input.tags.length > 0) &&
      attachments.every((a) => carriedByAnswers.has(a.name));
    const replyId = inboxId("msg");
    const at = this.stamp();
    // The card skips this session was never told of (savePicks' `skipNow`) go with this reply, once, as skips.
    const told = stillOpen.filter((r) => untoldSkip(r) && !planned.has(r.id)).map((r) => ({ ...r, sent_reply_id: replyId }) satisfies InboxQuestionRecord);
    const sentIds = new Set([...plan.map((p) => p.record.id), ...skips.map((r) => r.id), ...told.map((r) => r.id)]);
    const skipped = skips.map(
      (record) =>
        ({
          ...record,
          // planSkips refuses an action item: every skip is a question's.
          answer: inboxSkipAnswer({ key: record.key, kind: record.kind as QuestionAnswer["kind"], prompt: record.prompt }, { byReply: true }),
          revision: record.revision + 1,
          sent_revision: record.revision + 1,
          sent_reply_id: replyId,
          picked_by: INBOX_PERSON,
          picked_at: at,
        }) satisfies InboxQuestionRecord,
    );
    // Whoever sends records the pick as theirs: the person's Send of a pick their coordinator made is the person's
    // pick from then on (and a coordinator's answer is the coordinator's).
    const picker = input.picked_by ?? INBOX_PERSON;
    const answered = plan.map(({ record, answer }) => {
      // A file in the answer names the reply's attachment its upload became.
      const nextAnswer = sentAnswerFiles(answer === undefined ? record.answer : answer, attachments, this.dir);
      const revision = answer === undefined ? record.revision : record.revision + 1;
      const repicked = answer !== undefined || isInboxCoordinatorPick(record.picked_by);
      return {
        ...record,
        answer: nextAnswer,
        revision,
        sent_revision: revision,
        sent_reply_id: replyId,
        ...(repicked || record.picked_by?.id !== picker.id ? { picked_by: picker, picked_at: repicked ? at : (record.picked_at ?? at) } : {}),
      } satisfies InboxQuestionRecord;
    });
    // An answer's file the caller did not attach (`replyAttachments` attaches them): never sent as a name with no file.
    const unattached = answered.flatMap((record) => answerFilesPending(record.answer))[0];
    if (unattached) throw new InboxError("upload_not_found", `The picture ${unattached.file} in your answer was not attached; send again.`, { field: "questions" });
    const actionsSent = stagedActions.map(
      (record) => ({ ...record, sent_revision: record.revision, sent_reply_id: replyId }) satisfies InboxQuestionRecord,
    );
    const updated = [...withDontAskSent([...answered, ...skipped], replyId), ...told];
    // Every message the reply answers questions on (the reply's own first
    // when it has none), in thread order, for the answers section.
    const order = this.threadMessages(message.thread_id).map((m) => m.id);
    const touched = new Set([message.id, ...updated.map((r) => r.message_id)]);
    // An answer's files as the agent reads them: by their paths on disk (this reply's attachments, or an earlier one's).
    const forAgent = (answer: QuestionAnswer) => answerFilesForAgent(answer, (id) => attachments.find((a) => a.id === id) ?? this.attachment(id)?.attachment ?? null);
    const groups = order
      .filter((id) => touched.has(id))
      .map((id) => {
        const all = this.questionRecords(id);
        const sent = updated.filter((r) => r.message_id === id).map((r) => forAgent(r.answer as QuestionAnswer));
        const earlier = all
          .filter((r) => !sentIds.has(r.id) && r.answer !== null && r.sent_revision > 0 && r.sent_revision === r.revision)
          .map((r) => forAgent(r.answer as QuestionAnswer));
        return { message_id: id, questions: all, sent, earlier };
      });
    // Withdrawn questions are not in the section (`answersSection`), so their answers are not repeated.
    const repeats = Object.fromEntries(
      groups
        .filter((group) => group.sent.length > 0)
        .flatMap((group) => group.questions)
        .filter((r) => !sentIds.has(r.id) && !r.superseded_by && r.answer !== null && r.sent_reply_id !== null && r.sent_revision > 0 && r.sent_revision === r.revision)
        .map((r) => [r.id, r.sent_reply_id!]),
    );
    // A quote goes in front of the person's words (approval "inbox-reply-quote"), so the agent reads what they answer.
    const quoted = this.planQuote(message, input, words);
    const quotedWords = quoted ? `${quoted.lead}\n\n${words.trim()}` : words;
    // The picks first, then the annotations as Plannotator's feedback text.
    const replyParts = { questions: [], sent: [], earlier: [], messages: groups, replyTo: message.id, words: quotedWords, stillOpen };
    const replyBody = composeInboxReplyBody(replyParts);
    const actionsSection = this.stagedActionsSection(message, actionsSent, stillOpen);
    // "Don't ask again" (shared/inbox/dont-ask.ts): last, so nothing the store wrote above moves.
    const body = [planReply?.lead ?? "", withInboxActionsSection(replyBody, actionsSection), feedback, inboxDontAskParagraph(updated, replyId)]
      .filter((part) => part !== "")
      .join("\n\n");
    // Where the store wrote the still-open sentence: a wake may leave out that paragraph, never one the person typed.
    const composed = inboxReplyStillOpenOf(replyParts);
    const opened = withInboxActionsSection(composed.head, actionsSection.split("\n\n")[0] ?? "");
    const stillOpenAt = (planReply ? planReply.lead.length + 2 : 0) + (opened === "" ? 0 : opened.length + 2);

    // The questions first, so whoever reads the reply finds them already sent.
    // If any of these writes fails, the questions written so far are put back
    // as they were (on disk, repairUnsentAnswers does the same at the next
    // start), so a failed Send never leaves answers "sent" with no reply.
    // Another live session takes it (the asking one ended), or, for more words
    // on a message of the person's own (a thread they started, before the agent
    // answered), the session that message is addressed to now. Stamped on the
    // line, so only that session is handed it and only its delivery settles it.
    const handoff = input.handoff ?? null;
    const addressed = input.to ?? (isPersonAuthor(message.author) && message.to ? message.to : undefined);
    const to = handoff ? handoff.to : input.to ? addressed : (this.switchedAgentFor(message, addressed?.session ?? null) ?? (plan.length > 0 ? this.handedAgentFor(message, addressed) : null) ?? addressed);
    const recipient = to?.session ?? (message.author.kind === "agent" ? (message.author.session ?? null) : null);
    const typed = normalizeInboxTags(input.tags, recipient);
    // The former owner of a handed-off thread is told (a notice), when its connection wakes it.
    const notice: InboxTag[] =
      handoff?.from && handoff.from.wakes && handoff.from.session !== recipient && !typed.some((t) => t.session === handoff.from!.session)
        ? [{ host: handoff.from.host, session: handoff.from.session, ...(handoff.from.label ? { label: handoff.from.label } : {}), wakes: true, handed_away: true }]
        : [];
    // A reply goes to exactly the agents the reply box names (the owner, 2026-11-23: "every time I send a reply
    // now, it goes to both agents, even though it has a single agent selector"): its recipient and the sessions
    // it tags. A session the person added to the thread ("Add instead") stays a member (the box offers it, and it
    // reads the thread when it next looks), but a later reply reaches it only when the box names it. Through
    // 0.29.3 every later reply carrying words or files was tagged again to each added session.
    const tags = [...typed, ...notice];
    if (composed.stillOpen && body.startsWith(composed.stillOpen, stillOpenAt)) this.stillOpenWritten.set(replyId, { line: composed.stillOpen, at: stillOpenAt });
    const reply: InboxStoredMessage = {
      id: replyId,
      project_id: message.project_id,
      thread_id: message.thread_id,
      reply_to: message.id,
      author: { kind: "person" },
      subject: null,
      body,
      created_at: at,
      resolved_at: null,
      idempotency_key: key,
      ...(to ? { to: { host: to.host, session: to.session, ...(to.machine ? { machine: to.machine } : {}) } } : {}),
      ...(to && input.took_over ? { took_over: true } : {}),
      ...(input.to && input.launch ? { launch: input.launch } : {}),
      ...(input.started_with ? { started_with: input.started_with } : {}),
      ...(attachments.length > 0 ? { attachments: attachments.map((attachment) => ({ ...attachment, sent_at: at })) } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...recipientTagOf([input.recipient_tag, ...(Array.isArray(input.tags) ? input.tags : [])], [to ?? (message.author.kind === "agent" ? message.author : null), handoff?.from]),
      ...(handoff
        ? { handoff: { from: handoff.from ? { host: handoff.from.host, session: handoff.from.session } : null, ...(handoff.label ? { label: handoff.label } : {}), at } }
        : {}),
      ...(verdict ? { review_verdict: verdict } : {}),
      ...(fileVerdict ? { attachment_verdict: fileVerdict } : {}),
      ...(planReply ? { plan_result: { ...planReply.result, at } } : {}),
      ...(viewing ? { viewing } : {}),
      ...(input.sent_from ? { sent_from: input.sent_from } : {}),
      ...(input.sketch ? { sketch: input.sketch } : {}),
      ...(input.routed_by ? { routed_by: input.routed_by } : {}),
      ...(input.coordinator_note ? { coordinator_note: input.coordinator_note } : {}),
      ...(reviewCommentsOf.length > 0 ? { review_comments_of: reviewCommentsOf } : {}),
      ...(quoted ? { quote: quoted.quote } : {}),
      ...(passedOn ? { passed_on: true as const } : {}),
      ...(input.from_card === true ? { read_to: message.id } : {}),
      ...(input.goal_key ? { goal_key: input.goal_key } : {}),
      ...(input.review_anchor ? { review_anchor: input.review_anchor } : {}),
      ...(input.review_batch ? { review_batch: input.review_batch } : {}),
      ...(skillReaction ? { skill_reaction: skillReaction } : {}),
      ...(input.for_subagent ? { for_subagent: input.for_subagent } : {}),
      ...(nudge ? { nudge } : {}),
      // Their own words apart from what the Send added, for the window to draw as they are (never what an agent reads).
      // A skills block a client put in the words (Picture it, Guided review, a branch review's ask) is the Send's too:
      // the window folds it behind the skills line, so it is never kept here.
      own_words: withoutInboxSkillsBlock(words).trim(),
      ...(updated.length > 0 ? { repeats } : {}),
      ...(input.typed === true ? { typed: true as const } : {}),
    };
    // A hand-off still inside its Undo window in this thread goes first (approval "inbox-tag-handoff"):
    // a later reply never reaches the new owner before the hand-off does, and Undo can no longer
    // send the thread back past a reply the new owner already has. A coordinator's answer is not the person acting:
    // it leaves their hand-off's Undo window, their snooze and their Board tags as they are.
    // Nor is a new agent's copy of the reply that may carry the hand-off itself.
    const byPerson = !input.coordinator_note && !input.started_with;
    if (byPerson) this.settleHandoffsIn(message.thread_id);
    try {
      for (const record of [...updated, ...actionsSent]) this.appendQuestion(record, at);
      for (const record of carried) {
        const sha256 = record.version === INBOX_ANNOTATION_CURRENT ? input.annotation_files?.get(record.id) : undefined;
        this.appendAnnotation({ ...record, ...(sha256 ? { current_sha256: sha256 } : {}), sent_reply_id: replyId, updated_at: at }, at);
      }
      this.appendMessage(reply, at);
    } catch (error) {
      for (const { record } of plan) this.restoreQuestion(record);
      for (const record of skips) this.restoreQuestion(record);
      for (const record of told) this.restoreQuestion({ ...record, sent_reply_id: null });
      for (const record of stagedActions) this.restoreQuestion(record);
      for (const record of carried) this.restoreAnnotation(record);
      throw error;
    }
    if (byPerson) this.endSnooze(message.thread_id);
    // Start: the plan's steps become the checklist of the agent the reply goes to (all todo; it marks them as it works).
    if (planReply?.checklist) this.setThreadSteps({ thread_id: message.thread_id, agent: planReply.agent, steps: planReply.checklist });
    // The person's words as typed: never the picks, the action items or the feedback the Send adds.
    if (byPerson && input.author_only !== true && !isNewThreadFromMessageAsk(words)) this.tagThreadCards(reply.thread_id, words);
    return { reply, questions: this.questionsOf(message.id), replayed: false, ...(dropped.length > 0 ? { dropped } : {}) };
  }

  /**
   * After a hand-off, answers to the open questions of the session that handed the thread away go to the session that
   * has the thread now (sendReply asks only for a reply carrying answers; plain words keep their own rules). Null: no
   * hand-off holds the thread, or not the former owner's message.
   */
  private handedAgentFor(message: InboxMessage, addressed: InboxAddressee | undefined): InboxAddressee | null {
    if (addressed || !isAgentAuthor(message.author) || !message.author.session) return null;
    const held = inboxActiveHandoff(this.threadMessages(message.thread_id));
    const now = held && held.coordinator_note?.kind !== "switch" && held.handoff?.from?.session === message.author.session ? inboxHandoffOwner(held) : null;
    return now && held!.to ? { host: now.host ?? held!.to.host, session: now.session } : null;
  }

  /**
   * A reply in a coordinator's chat to what its former agent wrote or was sent (an open question of it, a window that
   * read the thread before the switch) goes to the agent the chat is with now. Null: no switch, or not a former agent's.
   */
  private switchedAgentFor(message: InboxMessage, addressed: string | null): InboxAddressee | null {
    const held = this.coordinatorSwitchOf(message.thread_id);
    const now = held ? inboxHandoffOwner(held) : null;
    const holds = held?.to && now ? { host: now.host ?? held.to.host, session: now.session } : null;
    const asked = addressed ?? (message.author.kind === "agent" ? (message.author.session ?? null) : null);
    return holds && asked && this.coordinatorFormerAgents(message.thread_id).some((former) => former.session === asked) ? holds : null;
  }

  /**
   * A reply's quote (`InboxReplyInput.quote`, approval "inbox-reply-quote"), checked before anything is written: the
   * quote to keep on the reply and the lead its words open with. Null without one, or when the reply carries no words
   * of the person's (a quote rides their words only). Whose message it is, as the agent reading it is told: "your"
   * when the session the reply goes to wrote it, "my" for the person's own, else the other agent named by its host.
   */
  private planQuote(message: InboxMessage, input: InboxReplyInput, words: string): { quote: { of: string; words?: string }; lead: string } | null {
    const raw = input.quote;
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new InboxError("validation_error", "quote: { of, words? }.", { field: "quote" });
    const { of, words: selected, time } = raw as Record<string, unknown>;
    if (typeof of !== "string" || !isInboxId("msg", of)) throw new InboxError("validation_error", "quote.of: a message id.", { field: "quote.of" });
    const target = this.messages.get(of);
    if (!target || target.thread_id !== message.thread_id || isUnlistedNote(target)) {
      throw new InboxError("validation_error", "quote.of: a message of this thread.", { field: "quote.of" });
    }
    if (selected !== undefined && (typeof selected !== "string" || selected.trim() === "" || selected.length > INBOX_MESSAGE_COMMENT_QUOTE_MAX)) {
      throw new InboxError("validation_error", `quote.words: the words selected, at most ${INBOX_MESSAGE_COMMENT_QUOTE_MAX} characters.`, { field: "quote.words" });
    }
    if (words.trim() === "") return null;
    const addressed = input.to ?? (isPersonAuthor(message.author) && message.to ? message.to : undefined);
    const to = input.handoff ? input.handoff.to : input.to ? addressed : (this.switchedAgentFor(message, addressed?.session ?? null) ?? addressed);
    const session = to?.session ?? (message.author.kind === "agent" ? (message.author.session ?? null) : null);
    const whose: InboxReplyQuoteWhose =
      isPersonAuthor(target.author)
        ? { kind: "mine" }
        : session !== null && target.author.session === session
          ? { kind: "yours" }
          : { kind: "theirs", name: target.author.host && Object.hasOwn(INBOX_HOST_NAMES, target.author.host) ? INBOX_HOST_NAMES[target.author.host]! : "another agent" };
    // A message that is only questions: its first question's own words.
    const excerpt =
      typeof selected === "string"
        ? selected
        : inboxReplyQuoteExcerpt(target) || (this.questionRecords(target.id).sort((a, b) => a.position - b.position)[0]?.prompt ?? "");
    const lead = inboxReplyQuoteLead({
      whose,
      id: target.id,
      goal: input.goal_key,
      time: inboxReplyQuoteTime(time) || agentWhenTime(target.created_at),
      text: excerpt,
      selected: typeof selected === "string",
    });
    return { quote: { of: target.id, ...(typeof selected === "string" ? { words: selected } : {}) }, lead };
  }

  /**
   * What a reply says was on screen (`InboxReplyInput.viewing`): the name and the message read from the thread's own
   * file, never from the window. Undefined for a file not of this thread, and for a file the reply carries a comment
   * on: its "Feedback on the attached files" names it already.
   */
  private planViewing(threadId: string, raw: unknown, carried: readonly InboxAnnotationRecord[]): InboxReplyViewing | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const input = raw as { attachment_id?: unknown; time?: unknown; page?: unknown; as_sent?: unknown };
    if (typeof input.attachment_id !== "string") return undefined;
    const hit = this.attachment(input.attachment_id);
    if (!hit || hit.message.thread_id !== threadId || carried.some((record) => record.attachment_id === hit.attachment.id)) return undefined;
    const time = typeof input.time === "string" ? inboxViewingText(input.time) : "";
    const page = typeof input.page === "string" ? inboxViewingText(input.page) : "";
    return {
      name: hit.attachment.name,
      message_id: hit.message.id,
      ...(INBOX_VIEWING_TIME.test(time) ? { time } : {}),
      ...(page ? { page } : {}),
      ...(input.as_sent === true ? { as_sent: true as const } : {}),
    };
  }

  /**
   * A reply's verdict on a file the agent asked to approve (`attachment_verdict`), checked: only on a reply to that
   * file's message, while it waits. Counts the file's comments the reply carries. Undefined without one. A Mark read
   * does not stop it: the person can still approve after setting the wait aside.
   */
  private planAttachmentVerdict(message: InboxMessage, raw: unknown, carried: readonly InboxAnnotationRecord[]): InboxAttachmentVerdictRecord | undefined {
    if (raw === undefined || raw === null) return undefined;
    const refuse = (text: string): never => {
      throw new InboxError("validation_error", `attachment_verdict: ${text}`, { field: "attachment_verdict" });
    };
    if (typeof raw !== "object" || Array.isArray(raw)) return refuse("{ attachment_id, sha256, verdict }.");
    const { attachment_id: id, sha256, verdict } = raw as Record<string, unknown>;
    if (verdict !== "approved" && verdict !== "changes_requested") return refuse('verdict: "approved" or "changes_requested".');
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return refuse("sha256: the digest of the bytes read.");
    const fact = this.approvalFacts(message.thread_id).find((f) => f.attachment_id === id && f.message_id === message.id);
    if (!fact) return refuse("this message asks no approval of that file.");
    // A newer version came while the person read this one: they read what the window says of a changed file.
    if (fact.newer) throw new InboxError("attachment_version_changed", INBOX_APPROVAL_CHANGED_TEXT, { field: "attachment_verdict" });
    if (!inboxApprovalWaits(fact) || this.closedByArchive(message) || this.approvalTrashed(fact)) return refuse(`${fact.name} no longer waits for approval.`);
    const comments = carried.filter((record) => record.attachment_id === fact.attachment_id).length;
    return { attachment_id: fact.attachment_id, sha256, verdict, comments };
  }

  /**
   * A reply's verdict on a review (`review_verdict`), checked: only on a reply
   * to a message whose guide is a review, `approved` or `changes_requested`.
   * Counts the review's comments the reply carries. Undefined without one.
   */
  private planReviewVerdict(message: InboxMessage, raw: unknown, carried: readonly InboxAnnotationRecord[]): InboxReviewVerdictRecord | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!message.guide?.review) throw new InboxError("validation_error", "review_verdict: this message carries no review.", { field: "review_verdict" });
    if (raw !== "approved" && raw !== "changes_requested") {
      throw new InboxError("validation_error", 'review_verdict: "approved" or "changes_requested".', { field: "review_verdict" });
    }
    const comments = carried.filter((record) => record.message_id === message.id && !!record.guide).length;
    return { of: message.id, verdict: raw, comments };
  }

  /** The action items a Send names (`actions`) that wait in the person's draft: each of this thread and session, else refused. */
  private planStagedActions(message: InboxMessage, raw: unknown): InboxQuestionRecord[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new InboxError("validation_error", "actions: a list of { key, message_id? }.", { field: "actions" });
    const out: InboxQuestionRecord[] = [];
    for (const [index, entry] of raw.entries()) {
      const field = `actions[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new InboxError("validation_error", `${field}: { key, message_id? }.`, { field });
      const e = entry as { message_id?: unknown; key?: unknown };
      if (e.message_id !== undefined && typeof e.message_id !== "string") throw new InboxError("validation_error", `${field}.message_id: a message id.`, { field: `${field}.message_id` });
      if (typeof e.key !== "string") throw new InboxError("validation_error", `${field}.key: an action item's key.`, { field: `${field}.key` });
      // An action item on a message the archive closed is no longer in the draft (it reads closed): left out, as
      // one taken back is, so a window that has not caught up never has its Send refused for it.
      const other = e.message_id === undefined ? undefined : this.messages.get(e.message_id as string);
      if (other && other.thread_id === message.thread_id && this.closedByArchive(other)) continue;
      const target = this.sendMessageOf(message, e.message_id as string | undefined, `${field}.message_id`);
      const record = this.questionRecords(target.id).find((r) => r.key === e.key);
      if (!record) throw new InboxError("question_not_found", `${field}: message ${target.id} has no action item ${e.key}.`, { field, key: e.key });
      if (record.kind !== "action") throw new InboxError("validation_error", `${field}: ${e.key} is a question, not an action item.`, { field, key: e.key });
      const wire = { ...record, state: inboxQuestionState(record, false) };
      if (!inboxActionInDraft(wire) || out.some((r) => r.id === record.id)) continue;
      out.push(record);
    }
    return out;
  }

  /**
   * The commands of a message's action items as the person ran them, in words per item key (server
   * inbox-run-routes.ts sets it; the runs and their journal live there). The reply that reports an item carries them:
   * a run from an action item sends the agent nothing by itself. Unset (a store without runs): nothing.
   */
  actionRunWords: ((messageId: string) => Readonly<Record<string, string>>) | null = null;

  private actionRunsOf(messageId: string): Readonly<Record<string, string>> | undefined {
    try {
      return this.actionRunWords?.(messageId);
    } catch {
      // The report goes without them rather than not at all.
      return undefined;
    }
  }

  /** The reply's "Action items you asked for" for the action items it sends, one group per asking message, in thread order. */
  private stagedActionsSection(message: InboxMessage, sent: readonly InboxQuestionRecord[], stillOpen: readonly InboxQuestionRecord[]): string {
    if (sent.length === 0) return "";
    const sentIds = new Set(sent.map((r) => r.id));
    const order = this.threadMessages(message.thread_id).map((m) => m.id);
    const groups = order
      .filter((id) => sent.some((r) => r.message_id === id))
      .map((id) => ({
        message_id: id,
        reported: sent.filter((r) => r.message_id === id),
        all: this.questionRecords(id).filter((r) => r.kind === "action").map((r) => sent.find((x) => x.id === r.id) ?? r),
        runs: this.actionRunsOf(id),
      }));
    // The asking session's action items still open (its questions' still-open line is the reply's own), each
    // named with its message when that is not the one the reply answers: A1 is per message, so never two items.
    const open = stillOpen
      .filter((r) => r.kind === "action" && !sentIds.has(r.id) && inboxQuestionState(r, false) === "open")
      .map((r) => ({ kind: "action" as const, position: r.position, prompt: r.prompt, ...(r.message_id ? { message_id: r.message_id } : {}) }));
    return composeInboxActionsSection({ groups, stillOpen: open, replyTo: message.id });
  }

  /**
   * The person's Re-ask (approval "inbox-reask"): a note to the session that
   * wrote `messageId`, asking it to ask its questions still open in this
   * thread again, together in one new message (with `Replaces:` lines, or
   * `supersedes` for those that no longer apply). Picks the person made and
   * did not send go with the note as answers (marked sent with it); the
   * others stay open until the agent replaces them. The note is the person's
   * reply: delivered like one, and the row sits in Sent while it is the
   * thread's last message. One note per session: a thread where several
   * sessions asked gets one Re-ask per session from the window.
   */
  sendReask(messageId: string, input: InboxReaskInput): InboxReplyResult {
    const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Re-ask.", { field: "idempotency_key" });
    const replayed = this.replyByKey(messageId, key);
    if (replayed) {
      if (!replayed.reask?.length) throw new InboxError("idempotency_key_reused", "That idempotency_key already sent a reply, not a Re-ask.");
      return { reply: replayed, questions: this.questionsOf(messageId), replayed: true };
    }
    const message = this.targetMessage(messageId);
    if (input.to === null) {
      throw new InboxError("session_not_live", "That session is not live any more: nothing was sent. Pick another session, or leave it for the next agent.");
    }
    if (!isAgentAuthor(message.author)) {
      throw new InboxError("validation_error", "Re-ask goes to an agent's message: the questions it asked.", { field: "message_id" });
    }
    // A launched session's permission prompt is never asked again: its hook waits on this one question,
    // and a Re-ask would send the person's unsent picks without their Send.
    if (isInboxPermissionSession(message.author.session)) {
      throw new InboxError("validation_error", "A permission prompt is not asked again: answer it here, or in Terminal.", { field: "message_id" });
    }
    // The questions this session asked in the thread (only this message's
    // when the agent named no session), not one the archive closed.
    const asker = message.author.session ? message.author : null;
    const records = this.threadMessages(message.thread_id)
      .filter((m) =>
        m.author.kind === "agent" && asker
          ? m.author.session === asker.session && (m.author.host ?? "") === (asker.host ?? "")
          : m.id === message.id,
      )
      .filter((m) => !this.closedByArchive(m))
      // Open action items are asked again too (owner, #2059); one the person marked inside its Undo window is not open.
      .flatMap((m) => this.questionRecords(m.id));
    // Re-ask all leaves the picks as they are: none goes, none is marked sent.
    const picked = input.leave_picks ? [] : records.filter((r) => inboxQuestionState(r, false) === "picked" && r.answer !== null);
    const open = records.filter((r) => inboxQuestionState(r, false) === "open");
    if (open.length === 0) throw new InboxError("nothing_to_reask", "No open question or action item is left to ask again.");

    const replyId = inboxId("msg");
    const at = this.stamp();
    const to = input.to ?? undefined;
    // Sent to another session because the one that asked ended: the note says whose questions they are.
    const redirected = to && asker && to.session !== asker.session;
    // The picks go with the note, as a Send would send them, "Don't ask again" ticks with them. Only the session that
    // asked can save their rule (`add_rule`): a redirected note asks for none, and the ticks waiting on it go.
    const sentPicks = picked.map((record) => ({ ...record, sent_revision: record.revision, sent_reply_id: replyId }) satisfies InboxQuestionRecord);
    const answered = redirected
      ? sentPicks.map((record) => (record.dont_ask && record.dont_ask.reply_id === null && !record.dont_ask.rule ? { ...record, dont_ask: null } : record))
      : withDontAskSent(sentPicks, replyId);
    const reaskBody = composeInboxReaskBody({
      reask: open,
      answered: picked.map((record) => ({ record, answer: record.answer as QuestionAnswer })),
      noteId: replyId,
      askedBy: redirected ? (INBOX_HOST_NAMES[asker.host ?? ""] ?? "agent") : null,
    });
    const body = [reaskBody, redirected ? "" : inboxDontAskParagraph(answered, replyId)].filter((part) => part !== "").join("\n\n");
    const note: InboxMessage = {
      id: replyId,
      project_id: message.project_id,
      thread_id: message.thread_id,
      reply_to: message.id,
      author: { kind: "person" },
      subject: null,
      body,
      created_at: at,
      resolved_at: null,
      idempotency_key: key,
      reask: open.map((r) => r.id),
      ...(to ? { to: { host: to.host, session: to.session } } : {}),
      ...(input.sent_from ? { sent_from: input.sent_from } : {}),
    };
    try {
      for (const record of answered) this.appendQuestion(record, at);
      this.appendMessage(note, at);
    } catch (error) {
      for (const record of picked) this.restoreQuestion(record);
      throw error;
    }
    this.endSnooze(message.thread_id);
    return { reply: note, questions: this.questionsOf(message.id), replayed: false };
  }

  /**
   * Rule 2a (approval "inbox-reask"): a thread's messages (in order) sit in
   * Sent only while every question open in them is listed in a Re-ask note
   * that still waits. A note waits until the session it went to (its `to`,
   * else the session of the message it answers) writes again, and only while
   * one of the questions it lists is still open. Another session's new
   * question, or the last listed one answered, superseded or closed, ends it.
   */
  /**
   * The ids a still-waiting Re-ask note sent to `author` (its `to`: the
   * person redirected it because the asker ended) lists: that session may
   * mark those action items done, as the asker could. A note stops granting
   * once that session wrote in the thread after it.
   */
  private reaskGrants(threadId: string, author: Extract<InboxAuthor, { kind: "agent" }>): Set<string> {
    const out = new Set<string>();
    const messages = this.threadMessages(threadId);
    const same = (to: { host?: string; session?: string } | null | undefined): boolean =>
      !!to && (to.session ?? null) === (author.session ?? null) && (to.host ?? "") === (author.host ?? "");
    messages.forEach((note, index) => {
      if (!isPersonAuthor(note.author) || (note.reask?.length ?? 0) === 0 || !same(note.to)) return;
      const wrote = messages
        .slice(index + 1)
        .some((m) => m.author.kind === "agent" && same({ host: m.author.host ?? "", session: m.author.session ?? undefined }));
      if (!wrote) for (const id of note.reask!) out.add(id);
    });
    return out;
  }

  private reaskWaiting(messages: readonly InboxMessage[]): boolean {
    // Most threads have no Re-ask note: they cost nothing more.
    if (!messages.some((m) => isPersonAuthor(m.author) && (m.reask?.length ?? 0) > 0)) return false;
    const states = new Map<string, string>();
    for (const m of messages) if (m.author.kind === "agent") for (const q of this.questionsOf(m.id)) states.set(`${m.id}/${q.key}`, q.state);
    const listed = this.reaskListedIn(messages);
    const open = [...states].filter(([, state]) => state === "open").map(([id]) => id);
    return open.length > 0 && open.every((id) => listed.has(id));
  }

  /**
   * The questions (`<message id>/<key>`) a Re-ask note in these messages lists
   * while the note still waits: the session it went to (its `to`, else the
   * session of the message it answers) has not written since. Per note, so
   * per session: another session's questions in the same thread are not in it.
   */
  private reaskListedIn(messages: readonly InboxMessage[], options: { live?: boolean } = {}): Set<string> {
    return this.reaskListedOf(this.reaskNotesIn(messages), options.live === true);
  }

  /** The Re-ask notes in these messages that still wait: the session each went to has not written since. */
  private reaskNotesIn(messages: readonly InboxMessage[]): InboxReaskNote[] {
    const notes: InboxReaskNote[] = [];
    messages.forEach((note, index) => {
      if (!isPersonAuthor(note.author) || (note.reask?.length ?? 0) === 0) return;
      const asked = note.reply_to ? this.messages.get(note.reply_to) : undefined;
      const by = note.to ?? (asked?.author.kind === "agent" ? { host: asked.author.host ?? "", session: asked.author.session } : null);
      if (!by) return;
      const wrote = messages
        .slice(index + 1)
        .some((m) => m.author.kind === "agent" && m.author.session === by.session && (m.author.host ?? "") === (by.host ?? ""));
      if (wrote) return;
      // Only a session that wakes can be told ended (the thread's rule): the note went `to` a live session, or the
      // asking message came through a connection that wakes its session. An agent that reads the Inbox through MCP
      // may read the thread at any time, so its note always waits.
      notes.push({ by, wakes: note.to ? true : asked?.wakes === true, ids: note.reask! });
    });
    return notes;
  }

  /** `live`: only while the session a note went to is still there (the sessions route's grace): a note to a session that ended waits on nobody who will ask again. */
  private reaskListedOf(notes: readonly InboxReaskNote[], live: boolean): Set<string> {
    const listed = new Set<string>();
    const presence = this.deliveryPresence;
    for (const { by, wakes, ids } of notes) {
      if (live && presence && by.session && wakes && !presence.askerLive(by.session)) continue;
      for (const id of ids) listed.add(id);
    }
    return listed;
  }

  /**
   * The questions of a thread a still-waiting Re-ask note lists: the agent is
   * about to ask them again, so decision mode leaves those still open out (the
   * rest of the thread, another session's questions included, stays).
   *
   * A note waits exactly as the list's rule 2a reads it: until the session it
   * went to writes in the thread again, and only for what it lists that is
   * still open (answered, superseded, set aside or archived, a question is no
   * longer hidden; one the person picks since shows, waiting for its Send).
   * One bound more than the list: only while that session is still there
   * (presence's `askerLive`, with its grace), so a note to a session that ended
   * never hides its questions for good; the list's row may still read Sent then.
   * That bound holds only for a session that wakes (the note went `to` a live
   * session, or the asked message has `wakes`), the one kind that can be told
   * ended: an MCP-only agent's note waits until it writes again. With no
   * presence (tests, tools) every session counts as there.
   */
  reaskListedIds(threadId: string): Set<string> {
    const messages = this.threadMessages(threadId);
    if (!messages.some((m) => isPersonAuthor(m.author) && (m.reask?.length ?? 0) > 0)) return new Set();
    return this.reaskListedIn(messages, { live: true });
  }

  /**
   * Every question record of every project, in the order their first lines came: the ones in memory from there, the
   * rest read from their lines and not kept. Iterate it at once, never across a write or a reload().
   */
  *allQuestionRecords(): Generator<Readonly<InboxQuestionRecord>> {
    yield* this.questionRecordsAt(this.records.entriesOf("question"));
  }

  /** The records of these directory entries, in this order, read as `allQuestionRecords` reads them. */
  private *questionRecordsAt(entries: Iterable<number>): Generator<InboxQuestionRecord> {
    const reader = new InboxLineReader();
    try {
      for (const entry of entries) {
        if (entry < 0) continue;
        const id = this.entryKeys[entry]!;
        const held = this.strayQuestions.get(id) ?? this.questionView.peek(id);
        if (held) {
          yield held;
          continue;
        }
        const line = this.latestLine(entry, reader);
        if (line?.kind === "question") yield line.record;
      }
    } finally {
      reader.close();
    }
  }

  /** These questions' records, in the order their first lines came, read as `allQuestionRecords` reads them. */
  private questionRecordsOfIds(ids: Iterable<string>): Generator<InboxQuestionRecord> {
    return this.questionRecordsAt(this.inQuestionOrder(ids).map((id) => this.records.find("question", id)));
  }

  /**
   * The person's sent answers picked from `at` back over the habits' days (habit.ts, `inboxHabits`'s `all`), and maybe
   * a few more; in the order their first lines came.
   */
  habitAnswersBefore(at: number): Generator<InboxQuestionRecord> {
    const since = at - INBOX_HABIT_DAYS * 86_400_000;
    const ids: string[] = [];
    for (const [id, picked] of this.habitAnswers) if (picked >= since) ids.push(id);
    return this.questionRecordsOfIds(ids);
  }

  /** The answered question blocks (grill-me-tip.ts `grillMeTipAnswered`) whose message is in the store, read only as far as asked. */
  *answeredBlocks(): Generator<InboxQuestionRecord> {
    for (const record of this.questionRecordsOfIds(this.blockAnswers)) if (this.hasMessage(record.message_id)) yield record;
  }

  /** The stored question record (`<message id>/<key>`). */
  questionRecord(id: string): InboxQuestionRecord | null {
    return this.questions.get(id) ?? null;
  }

  /** Every question record of a project, in seq order of their messages. */
  questionRecordsOf(projectId: string): InboxQuestionRecord[] {
    const out: InboxQuestionRecord[] = [];
    for (const record of this.allQuestionRecords()) if (record.project_id === projectId) out.push(record);
    return out.sort(
      (a, b) => (this.messageSeq.get(a.message_id) ?? 0) - (this.messageSeq.get(b.message_id) ?? 0) || a.position - b.position,
    );
  }

  /**
   * The person's reviewed ticks on the guide a message carries (one per
   * section; padded with false or cut to the guide's sections). No write when
   * nothing changed.
   */
  saveGuideReviewed(messageId: string, reviewed: unknown): boolean[] {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!message.guide) throw new InboxError("guide_not_found", "This message carries no guided review.");
    if (!Array.isArray(reviewed) || reviewed.some((value) => typeof value !== "boolean")) {
      throw new InboxError("validation_error", "reviewed: a list of booleans, one per section.", { field: "reviewed" });
    }
    const next = Array.from({ length: message.guide.sections }, (_, i) => reviewed[i] === true);
    if (JSON.stringify(next) !== JSON.stringify(message.guide_reviewed ?? null)) {
      const at = this.stamp();
      this.appendMessage({ ...message, guide_reviewed: next }, at);
    }
    return next;
  }

  /**
   * The files the person ticked Viewed in a review (code review in the Inbox):
   * each a file of the review's patch, once. Either one file's tick (`path`
   * and `viewed` true or false), laid over what is kept, so a tick held for a
   * while never undoes another one made since; or the whole list (`viewed`, a
   * list, in its order; an older window's). No write when nothing changed.
   * Only on a message whose guide is a review.
   */
  saveGuideViewed(messageId: string, viewed: unknown, files: readonly string[], path?: unknown): string[] {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!message.guide?.review) throw new InboxError("guide_not_found", "This message carries no review.");
    const known = new Set(files);
    let next: string[];
    if (path !== undefined) {
      if (typeof path !== "string" || !known.has(path)) throw new InboxError("validation_error", `path: ${JSON.stringify(path)} is not a file of this review.`, { field: "path" });
      if (typeof viewed !== "boolean") throw new InboxError("validation_error", "viewed: true or false for that file.", { field: "viewed" });
      const kept = (message.guide_viewed ?? []).filter((one) => one !== path);
      next = viewed ? [...kept, path] : kept;
    } else {
      if (!Array.isArray(viewed) || viewed.some((value) => typeof value !== "string")) {
        throw new InboxError("validation_error", "viewed: a list of the review's file paths.", { field: "viewed" });
      }
      const unknown = (viewed as string[]).find((one) => !known.has(one));
      if (unknown !== undefined) throw new InboxError("validation_error", `viewed: ${JSON.stringify(unknown)} is not a file of this review.`, { field: "viewed" });
      next = [...new Set(viewed as string[])];
    }
    if (JSON.stringify(next) !== JSON.stringify(message.guide_viewed ?? [])) {
      const at = this.stamp();
      this.appendMessage({ ...message, guide_viewed: next }, at);
    }
    return next;
  }

  /**
   * Resolve (or reopen) the thread a message belongs to. `by`: whose Archive
   * it is. Only the person's ends a snooze (approval "inbox-snooze": nothing an
   * agent writes ends it); an agent's `resolve_message` leaves the snooze, so
   * a thread the agent archives and then writes in again stays snoozed.
   *
   * `movedTo` (an agent's resolve_message `moved_to`): the thread, or a message
   * of it, this thread's questions were moved to. Checked before anything is
   * written: an open thread of the same project, not this one, holding a
   * question the calling `session` asked (open, picked or answered and sent). The root then keeps it
   * (`InboxMessage.moved_to`) so the archived foot says where they went; no
   * message is written. A person's Unarchive drops it, and so does an agent
   * writing in the thread again (sendMessage: the thread came back).
   */
  resolveThread(
    messageId: string,
    resolved: boolean,
    by: "person" | "agent" = "agent",
    movedTo?: { to: string; session: string | null },
  ): InboxThreadSummary {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const root = this.messages.get(message.thread_id);
    if (!root) throw new InboxError("message_not_found", `No thread ${message.thread_id}.`);
    const moved = movedTo ? this.movedToOf(root, resolved, movedTo) : null;
    const isResolved = root.resolved_at !== null;
    if (moved && (!isResolved || JSON.stringify(root.moved_to ?? null) !== JSON.stringify(moved))) {
      // The archive line itself carries where the questions went (or, on an archived thread, one more root line).
      // A note not delivered yet that points elsewhere goes first (its session is told again, with this target).
      this.withdrawMovedNotes(root.id, moved.thread_id);
      const waiting = this.movedNoteRecipients(root.id, movedTo!.session!.trim());
      const at = this.stamp();
      this.appendMessage({ ...root, resolved_at: root.resolved_at ?? at, moved_to: moved }, at);
      this.tellMoved(root, moved, movedTo!.session!.trim(), waiting);
    } else if (isResolved !== resolved) {
      const at = this.stamp();
      // Unarchive drops a Mark read made while the thread was archived (on
      // what came back): it covered only the part after the archive line, and
      // must not hold the reopened thread in Quiet over the questions the
      // archive had closed. Written in the same root line, so a replay agrees.
      const archiveSeq = this.archiveSeq(root.id);
      const readWhileArchived = !resolved && archiveSeq !== null && root.person_read_seq != null && root.person_read_seq > archiveSeq;
      this.appendMessage(
        {
          ...root,
          resolved_at: resolved ? at : null,
          ...(readWhileArchived ? { person_read_seq: null, person_read_at: null, person_seen_before_read: undefined } : {}),
          // Unarchive ends "moved to": the thread is the person's open thread again.
          ...(!resolved && root.moved_to ? { moved_to: null } : {}),
        },
        at,
      );
      // And a note not delivered yet no longer holds ("don't wait on them here"): it is withdrawn, never handed.
      if (!resolved) this.withdrawMovedNotes(root.id, null);
    }
    if (resolved && by === "person") this.endSnooze(root.id);
    if (!resolved && isResolved) this.endLapsedSnooze(root.id, true);
    return this.threadSummary(root.id)!;
  }

  /**
   * The other agent sessions still waiting on a question of this thread (open or picked, never withdrawn, never an
   * action item), each with its latest asking message and those questions, leaving out the caller and any session
   * an earlier moved note of this thread already told.
   */
  private movedNoteRecipients(threadId: string, caller: string): Map<string, { asking: InboxMessage; questions: string[] }> {
    const members = this.threadMessages(threadId);
    // Told: a note that reached it, or one still waiting for its wake. A withdrawn one told it nothing.
    const told = new Set<string>();
    for (const m of members) {
      if (!isMovedNote(m) || !m.reply_to || m.delivery?.host === INBOX_MOVED_WITHDRAWN_HOST) continue;
      const asked = this.messages.get(m.reply_to);
      if (asked?.author.kind === "agent" && asked.author.session) told.add(asked.author.session);
    }
    const out = new Map<string, { asking: InboxMessage; questions: string[] }>();
    for (const m of members) {
      const session = m.author.kind === "agent" ? m.author.session : null;
      // A permission prompt (`perm:`) is no agent a wake reaches: a note to it would wait for ever, as Re-ask all knows.
      if (!session || session === caller || told.has(session) || isInboxPermissionSession(session)) continue;
      // Open or picked as the person left it, the archive aside: on a thread already archived the archive closed
      // them, and they still wait on the person all the same.
      const open = this.questionRecords(m.id).filter((q) => {
        const state = inboxQuestionState(q, false);
        return q.kind !== "action" && (state === "open" || state === "picked");
      });
      if (open.length === 0) continue;
      const entry = out.get(session);
      out.set(session, { asking: m, questions: [...(entry?.questions ?? []), ...open.map((q) => `${m.id}/${q.key}`)] });
    }
    return out;
  }

  /**
   * The moved notes of a thread not delivered yet whose move no longer stands (`keep`: the target that still does;
   * null: none does), marked delivered under the Inbox's own marker so no wake, poll or read hands them. Like
   * `recordTidyWithdrawn`, it settles nothing else.
   */
  private withdrawMovedNotes(threadId: string, keep: string | null): void {
    for (const note of this.threadMessages(threadId)) {
      if (!isMovedNote(note) || note.delivery || note.moved_note!.thread_id === keep) continue;
      const asked = note.reply_to ? this.messages.get(note.reply_to) : undefined;
      const session = asked?.author.kind === "agent" ? (asked.author.session ?? "") : "";
      const at = this.stamp();
      this.appendMessage({ ...note, delivery: { state: "delivered", host: INBOX_MOVED_WITHDRAWN_HOST, session, at } }, at);
    }
  }

  /**
   * Tell each agent whose questions moved, quietly (the owner, 2026-11-21: "The Inbox tells it, quietly"): one
   * unlisted person note per session (`moved_note`), a reply to its latest asking message, delivered like a reply
   * (the wake). Nothing the person sees: never listed in the thread, not a look, no push, nothing new.
   */
  private tellMoved(root: InboxMessage, moved: InboxMovedTo, caller: string, waiting: Map<string, { asking: InboxMessage; questions: string[] }>): void {
    if (waiting.size === 0) return;
    const target = this.messages.get(moved.thread_id);
    const callerAuthor = [...this.threadMessages(moved.thread_id)].reverse().find((m) => m.author.kind === "agent" && m.author.session === caller)?.author;
    const agent = callerAuthor ? inboxAgentName(callerAuthor) : "another agent";
    const body = composeInboxMovedNoteBody({
      from: root.thread_name || this.threadSubject(root.id),
      from_id: root.id,
      agent,
      to: (target?.thread_name || this.threadSubject(moved.thread_id)) ?? moved.subject,
      to_id: moved.thread_id,
    });
    for (const { asking, questions } of waiting.values()) {
      const at = this.stamp();
      this.appendMessage(
        {
          id: inboxId("msg"),
          project_id: asking.project_id,
          thread_id: root.id,
          reply_to: asking.id,
          author: { kind: "person" },
          subject: null,
          body,
          created_at: at,
          resolved_at: null,
          idempotency_key: null,
          moved_note: { thread_id: moved.thread_id, questions },
        },
        at,
      );
    }
  }

  /**
   * The thread's messages with a question still waiting on the person (open or picked as the person left it, the
   * archive aside; never an action item, never a permission prompt's).
   */
  private openAskingMessages(threadId: string): InboxMessage[] {
    return this.threadMessages(threadId).filter(
      (m) =>
        m.author.kind === "agent" &&
        !isInboxPermissionSession(m.author.session) &&
        this.questionRecords(m.id).some((q) => {
          const state = inboxQuestionState(q, false);
          return q.kind !== "action" && (state === "open" || state === "picked");
        }),
    );
  }

  /** resolveThread's `movedTo`, checked: the thread it names and its subject, or a refusal (nothing written). */
  private movedToOf(root: InboxMessage, resolved: boolean, movedTo: { to: string; session: string | null }): InboxMovedTo {
    const refuse = (why: string, code: "validation_error" | "thread_resolved" = "validation_error") =>
      new InboxError(code, `moved_to: ${why} Nothing was archived.`, { field: "moved_to" });
    if (!resolved) throw refuse("only with resolved true (it archives this thread).");
    const named = this.messages.get(movedTo.to.trim());
    const target = named ? this.messages.get(named.thread_id) : undefined;
    if (!target || target.taken_back_at) throw refuse(`no thread or message ${movedTo.to}.`);
    if (target.id === root.id) throw refuse("names this same thread; give the thread its questions went to.");
    if (!this.sameProject(target.project_id, root.project_id)) throw refuse(`thread ${target.id} is in another project; questions move only within a project.`);
    if (target.resolved_at !== null) throw refuse(`thread ${target.id} is archived; move the questions to an open thread.`, "thread_resolved");
    const session = movedTo.session?.trim() || null;
    if (session === null) throw refuse("needs your session (agent_session).");
    const members = this.threadMessages(target.id);
    const wrote = members.some((m) => m.author.kind === "agent" && m.author.session === session);
    if (!wrote) throw refuse(`thread ${target.id} has no message from your session; name the thread you sent the questions in.`);
    // A thread where the caller asked nothing would swallow the old thread's questions. One the person already
    // answered and sent counts (they answered the brief quickly); a withdrawn or Mark-read-closed one does not.
    const asking = members.filter((m) =>
      this.questionsOf(m.id).some(
        (q) => q.kind !== "action" && q.asked_by_agent_id === session && (q.state === "open" || q.state === "picked" || q.state === "sent"),
      ),
    );
    if (asking.length === 0) throw refuse(`thread ${target.id} has no question from your session; ask the questions there first.`);
    // And asked AFTER this thread's newest open question: questions asked again, never an older thread's that only
    // looks like the place they went (it would silence this thread's asker with a believable link).
    const seqOf = (m: InboxMessage) => this.messageSeq.get(m.id) ?? 0;
    const newestOpen = Math.max(0, ...this.openAskingMessages(root.id).map(seqOf));
    if (!asking.some((m) => seqOf(m) > newestOpen)) throw refuse(`thread ${target.id} has no question from your session asked after this thread's open questions; ask them again there first.`);
    return { thread_id: target.id, subject: this.threadSubject(target.id) };
  }

  // ─────────────────────────── attachments and annotations ───────────────────────────

  /** An attachment by its id: the record and the message that carries it. */
  attachment(attachmentId: string): InboxAttachmentHit | null {
    for (const message of this.inLogOrder(this.messageIndexes.attachments.get(attachmentId) ?? [])) {
      // An image the body shows is a file of the thread too, reached by the same id routes.
      const attachment = message.attachments?.find((a) => a.id === attachmentId) ?? message.inline_images?.find((a) => a.id === attachmentId);
      if (attachment) return { attachment, message };
    }
    return null;
  }

  /** The thread's attachments, message by message, in thread order. */
  threadAttachments(threadId: string): InboxAttachmentHit[] {
    return this.threadMessages(threadId).flatMap((message) => (message.attachments ?? []).map((attachment) => ({ attachment, message })));
  }

  /** The images the thread's messages show, captured as files (`inline_images`), message by message, each in text order. */
  threadInlineImages(threadId: string): { attachment: InboxInlineImage; message: InboxMessage }[] {
    return this.threadMessages(threadId).flatMap((message) => (message.inline_images ?? []).map((attachment) => ({ attachment, message })));
  }

  /**
   * The thread's messages (an agent's or the person's) with images their body
   * shows that have no captured record yet, and the sources missing, in text
   * order: a message sent before capture existed, an image written after the
   * send, one past the send's 64, one a read refused for a moment. `refsOf`
   * lists a body's images (inline-images.ts). A message with no local image
   * is never listed.
   */
  imageCaptureGaps(threadId: string, refsOf: (body: string) => readonly string[]): { message: InboxMessage; refs: string[] }[] {
    const out: { message: InboxMessage; refs: string[] }[] = [];
    for (const message of this.threadMessages(threadId)) {
      const refs = refsOf(message.body);
      if (refs.length === 0) continue;
      const have = new Set((message.inline_images ?? []).map((image) => image.ref));
      const missing = refs.filter((ref) => !have.has(ref));
      if (missing.length > 0) out.push({ message, refs: missing });
    }
    return out;
  }

  /**
   * Keep images captured on a later read of the thread: one more line for the
   * message, its latest snapshot with these records added after the ones it
   * has (a source it already has is skipped), in `order` when given. Nothing is written when nothing
   * is new, except that a message with no `inline_images` at all gets its
   * (possibly empty) list once. Returns the message as it is now.
   */
  addCapturedImages(messageId: string, images: readonly InboxInlineImage[], order?: readonly string[]): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const have = new Set((message.inline_images ?? []).map((image) => image.ref));
    const added = images.filter((image) => !have.has(image.ref) && have.add(image.ref));
    if (added.length === 0 && message.inline_images !== undefined) return message;
    const merged = [...(message.inline_images ?? []), ...added];
    // In the order the body shows them (`order`: its sources in text order), when given.
    if (order) {
      const rank = new Map(order.map((ref, index) => [ref, index]));
      merged.sort((a, b) => (rank.get(a.ref) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.ref) ?? Number.MAX_SAFE_INTEGER));
    }
    const next: InboxMessage = { ...message, inline_images: merged };
    this.appendMessage(next, this.stamp());
    this.rekeyArtifactPins(next.thread_id);
    return next;
  }

  /**
   * A file an agent's message names, made one of its attachments because the person commented on it (approval
   * "inbox-file-refs-open-viewer"): one more line for the message, its latest snapshot with `attachment` after the ones
   * it has. A file the message already carries (by its real path) is never added twice: that attachment is returned.
   * Only an agent's message, and not in a resolved thread (as a comment would be refused there).
   */
  attachReferencedFile(messageId: string, attachment: InboxAttachment): InboxAttachment {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!isAgentAuthor(message.author)) throw new InboxError("validation_error", "message_id: only an agent's message takes a file it names.", { field: "message_id" });
    if (this.closedByArchive(message)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const held = (message.attachments ?? []).find((file) => file.path === attachment.path);
    if (held) return held;
    this.appendMessage({ ...message, attachments: [...(message.attachments ?? []), attachment] }, this.stamp());
    return attachment;
  }

  /**
   * What a Combine left where it was, on its new thread's first message (`InboxMessage.combine_left`; inbox-combine-across.ts):
   * one more line for the message, its latest snapshot with it (or without it, `null`). The Inbox's own status: no unread.
   */
  setCombineLeft(messageId: string, left: InboxCombineLeft | null): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const { combine_left: _was, ...rest } = message;
    const next: InboxMessage = left ? { ...rest, combine_left: left } : rest;
    this.appendMessage(next, this.stamp());
    return next;
  }

  /** The person's annotations in a thread still waiting for a Send (not removed, not sent). */
  pendingAnnotations(threadId: string): InboxAnnotationRecord[] {
    return this.threadAnnotationLists(threadId).pending;
  }

  /**
   * A thread's annotation lists from ONE pass over the records: the ones still waiting for a Send
   * (`pendingAnnotations`), the sent ones on files (`earlierAnnotations`) and the sent ones on messages' text
   * (`sentMessageAnnotations`). The thread's files read takes all three at once.
   */
  threadAnnotationLists(threadId: string): { pending: InboxAnnotationRecord[]; earlier: InboxAnnotationRecord[]; onMessages: InboxAnnotationRecord[] } {
    const pending: InboxAnnotationRecord[] = [];
    const earlier: InboxAnnotationRecord[] = [];
    const onMessages: InboxAnnotationRecord[] = [];
    for (const record of this.threadAnnotations(threadId)) {
      if (record.removed_at !== null) continue;
      if (record.sent_reply_id === null) {
        pending.push(record);
        continue;
      }
      // A guided review's comments are in neither sent list; a Send is always the person's.
      if (record.guide || this.messages.get(record.sent_reply_id)?.author.kind !== "person") continue;
      (record.message ? onMessages : earlier).push(record);
    }
    const byTime = (a: InboxAnnotationRecord, b: InboxAnnotationRecord) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
    return { pending: pending.sort(byTime), earlier: earlier.sort(byTime), onMessages: onMessages.sort(byTime) };
  }

  /**
   * The person's comments on files in a thread that a Send already carried: what the file view lists as earlier
   * comments (`earlierCommentsOn` in packages/inbox/earlierComments.ts narrows them to the file open). A sent record
   * is never edited, so its `updated_at` is its reply's `created_at`. Comments on a guided review or a message's text are not on a file.
   */
  earlierAnnotations(threadId: string): InboxAnnotationRecord[] {
    return this.threadAnnotationLists(threadId).earlier;
  }

  /**
   * The person's comments on the text of messages in a thread that a Send already carried: with `earlierAnnotations`,
   * what the window draws a sent reply's comments from (packages/inbox/thread/sentFeedbackRows.ts). A guided
   * review's comments are in neither.
   */
  sentMessageAnnotations(threadId: string): InboxAnnotationRecord[] {
    return this.threadAnnotationLists(threadId).onMessages;
  }

  /**
   * Save an annotation on an attachment's version (a new one, or an edit of
   * one still waiting). Its key is the attachment's path and the version:
   * "current" (the file on disk, whatever its bytes are now) or the sent
   * blob's hash.
   */
  saveAnnotation(input: { attachment_id: string; version: unknown; annotation: unknown; was?: string | null }): InboxAnnotationRecord {
    const hit = this.attachment(input.attachment_id);
    if (!hit) throw new InboxError("attachment_not_found", `No attachment ${input.attachment_id}.`);
    // A PDF and a plain file are downloads: there is nothing in the window to comment on (a spreadsheet is shown as its sheets).
    if (!isInboxAnnotatableAttachment(hit.attachment.kind, hit.attachment.name)) {
      throw new InboxError("annotation_not_allowed", `annotation: ${hit.attachment.name} is offered as a download; it takes no annotations.`, { field: "attachment_id" });
    }
    if (!isInboxAnnotationVersion(input.version)) {
      throw new InboxError("validation_error", "version: \"current\" or the sent version's sha256.", { field: "version" });
    }
    if (input.version !== INBOX_ANNOTATION_CURRENT && input.version !== hit.attachment.sent_sha256) {
      throw new InboxError("validation_error", "version: not a version of this attachment.", { field: "version" });
    }
    const annotation = input.annotation;
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) {
      throw new InboxError("validation_error", "annotation: an object.", { field: "annotation" });
    }
    const id = (annotation as Record<string, unknown>).id;
    if (!isInboxAnnotationId(id)) throw new InboxError("validation_error", "annotation.id: a short id.", { field: "annotation.id" });
    // A comment on a video or a recording is at a moment: `blockId: "video"` and `inboxVideo.time` in seconds (contract 4).
    if (isInboxTimedKind(hit.attachment.kind)) {
      if ((annotation as Record<string, unknown>).blockId !== INBOX_VIDEO_BLOCK_ID) {
        const noun = readInboxAttachmentKind(hit.attachment.kind) === "audio" ? "a recording" : "a video";
        throw new InboxError("validation_error", `annotation.blockId: "${INBOX_VIDEO_BLOCK_ID}" on ${noun}.`, { field: "annotation.blockId" });
      }
      if (readInboxVideoTime(annotation) === null) {
        throw new InboxError("validation_error", "annotation.inboxVideo.time: the moment in seconds from the start (a number, 0 or more).", { field: "annotation.inboxVideo" });
      }
      const end = (annotation as { inboxVideo?: { end?: unknown } }).inboxVideo?.end;
      if (end !== undefined && readInboxVideoEnd(annotation) === null) {
        throw new InboxError("validation_error", "annotation.inboxVideo.end: where the stretch ends, in seconds, after its time.", { field: "annotation.inboxVideo" });
      }
      const mark = (annotation as { inboxVideo?: { mark?: unknown } }).inboxVideo?.mark;
      if (mark !== undefined && readInboxVideoMark(mark) === null) {
        throw new InboxError("validation_error", "annotation.inboxVideo.mark: a pin or a line, in fractions 0 to 1 of the frame.", { field: "annotation.inboxVideo" });
      }
    }
    // A box on a picture (`imageRegion`, @plannotator/core/image-region): only a valid one, on a picture.
    const region = (annotation as { imageRegion?: unknown }).imageRegion;
    if (region !== undefined && (readInboxAttachmentKind(hit.attachment.kind) !== "image" || parseImageRegion(region) === null)) {
      throw new InboxError("validation_error", "annotation.imageRegion: a box inside the picture, in its own pixels.", { field: "annotation.imageRegion" });
    }
    // A comment on a spreadsheet is on cells: `blockId: "sheet"` and a `sheetAnchor` naming the sheet and the range.
    if (isInboxSpreadsheetAttachment(hit.attachment.kind, hit.attachment.name)) {
      if ((annotation as Record<string, unknown>).blockId !== SHEET_BLOCK_ID) {
        throw new InboxError("validation_error", `annotation.blockId: "${SHEET_BLOCK_ID}" on a spreadsheet.`, { field: "annotation.blockId" });
      }
      if (parseSheetAnchor((annotation as Record<string, unknown>).sheetAnchor) === null) {
        throw new InboxError("validation_error", `annotation.sheetAnchor: ${SHEET_ANCHOR_EXPECTATION}`, { field: "annotation.sheetAnchor" });
      }
    }
    if (this.closedByArchive(hit.message)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const existing = this.annotations.get(id);
    // A draft's key is the file's path and the version, so an annotation
    // made through one attachment of a file edits from another of the same file.
    if (existing && (existing.guide || existing.message || existing.live || existing.path !== hit.attachment.path || existing.version !== input.version || existing.thread_id !== hit.message.thread_id)) {
      throw new InboxError("validation_error", "annotation.id: already used on another file or version.", { field: "annotation.id" });
    }
    if (existing && (existing.sent_reply_id !== null || existing.removed_at !== null)) {
      throw new InboxError("annotation_closed", "This annotation was already sent or removed.");
    }
    const at = this.stampAfter(existing?.updated_at);
    const record: InboxAnnotationRecord = {
      id,
      project_id: hit.message.project_id,
      thread_id: hit.message.thread_id,
      message_id: existing?.message_id ?? hit.message.id,
      attachment_id: existing?.attachment_id ?? hit.attachment.id,
      path: hit.attachment.path,
      version: input.version,
      // `exportLocation` is the exporter's line the window computes at Send
      // (a video comment's "At 1:42 …"): never taken from a client.
      annotation: withoutExportLocation(annotation as Record<string, unknown>),
      created_at: existing?.created_at ?? at,
      updated_at: at,
      removed_at: null,
      sent_reply_id: null,
    };
    if (landedBefore(existing, input.was, record.annotation)) return existing;
    this.appendAnnotation(record, at);
    return record;
  }

  /**
   * Save a comment on the diff of the guided review a message carries (a new
   * one, or an edit of one still waiting): the review app's line comment
   * (`CodeAnnotation`) on a file of the guide's patch, one side, a line range.
   * Its key is the message and the file; `version` is the guide snapshot's
   * sha256 and `attachment_id` is empty. Sent with the reply like an
   * attachment's annotation, as the review app's export. A global comment
   * (`scope: "general"`, on the whole review) is the review app's general
   * comment: no file, no lines (its "" / 0 / 0 sentinels), and words.
   */
  saveGuideAnnotation(messageId: string, annotation: unknown): InboxAnnotationRecord {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!message.guide) throw new InboxError("guide_not_found", "This message carries no guided review.");
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) {
      throw new InboxError("validation_error", "annotation: an object.", { field: "annotation" });
    }
    const fields = annotation as Record<string, unknown>;
    const id = fields.id;
    if (!isInboxAnnotationId(id)) throw new InboxError("validation_error", "annotation.id: a short id.", { field: "annotation.id" });
    if (fields.scope === "general") return this.saveGuideGlobalComment(message, message.guide, id, fields);
    const file = fields.filePath;
    if (typeof file !== "string" || file === "") throw new InboxError("validation_error", "annotation.filePath: a file of the guide's patch.", { field: "annotation.filePath" });
    const diff = this.guideFiles(message.guide.sha256).get(file);
    if (!diff) {
      throw new InboxError("validation_error", `annotation.filePath: ${file} is not in the guided review's patch.`, { field: "annotation.filePath" });
    }
    const side = fields.side;
    if (side !== "old" && side !== "new") throw new InboxError("validation_error", 'annotation.side: "old" or "new".', { field: "annotation.side" });
    const start = fields.lineStart;
    const end = fields.lineEnd;
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 1 || (end as number) < (start as number)) {
      throw new InboxError("validation_error", "annotation.lineStart / lineEnd: line numbers, start first.", { field: "annotation.lineStart" });
    }
    // A line an expand arrow opened is outside every hunk by its nature; the file must still be one the patch changes.
    if (fields.outsideDiff !== true && !isLineRangeInPatch(diff.patch, start as number, end as number, side)) {
      const range = start === end ? `line ${start}` : `lines ${start}-${end}`;
      throw new InboxError("validation_error", `annotation.lineStart / lineEnd: ${range} on the ${side} side of ${file} is not in one hunk of the guided review's patch.`, { field: "annotation.lineStart" });
    }
    if (fields.scope !== undefined && fields.scope !== "line") {
      throw new InboxError("validation_error", 'annotation.scope: a guided-review comment is on lines ("line") or on the whole review ("general").', { field: "annotation.scope" });
    }
    if (fields.text !== undefined && typeof fields.text !== "string") throw new InboxError("validation_error", "annotation.text: a string.", { field: "annotation.text" });
    const kept = guideCommentFields(fields, "line");
    if (this.closedByArchive(message)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const existing = this.annotations.get(id);
    if (existing && (!existing.guide || existing.message_id !== message.id || existing.path !== file)) {
      throw new InboxError("validation_error", "annotation.id: already used on another file.", { field: "annotation.id" });
    }
    if (existing && (existing.sent_reply_id !== null || existing.removed_at !== null)) {
      throw new InboxError("annotation_closed", "This annotation was already sent or removed.");
    }
    const at = this.stamp();
    const record: InboxAnnotationRecord = {
      id,
      project_id: message.project_id,
      thread_id: message.thread_id,
      message_id: message.id,
      attachment_id: "",
      path: file,
      version: message.guide.sha256,
      guide: { title: message.guide.title, file, side, line_start: start as number, line_end: end as number },
      annotation: { ...kept, filePath: file, lineStart: start, lineEnd: end, side },
      created_at: existing?.created_at ?? at,
      updated_at: at,
      removed_at: null,
      sent_reply_id: null,
    };
    this.appendAnnotation(record, at);
    return record;
  }

  /**
   * A global comment on a guided review (saveGuideAnnotation with `scope:
   * "general"`): words on the whole review, kept with the thread's other
   * comments until a Send. It names no file and no lines; the record's
   * `path` is "" and its `guide` carries the review app's sentinels.
   */
  private saveGuideGlobalComment(message: InboxMessage, guide: NonNullable<InboxMessage["guide"]>, id: string, fields: Record<string, unknown>): InboxAnnotationRecord {
    if (fields.filePath !== undefined && fields.filePath !== "") {
      throw new InboxError("validation_error", "annotation.filePath: a global comment is on the whole review, on no file.", { field: "annotation.filePath" });
    }
    const text = fields.text;
    const images = this.commentPictures(fields.images);
    if (!(images && (text === undefined || text === "")) && (typeof text !== "string" || text.trim() === "")) {
      throw new InboxError("validation_error", "annotation.text: the words of the comment.", { field: "annotation.text" });
    }
    const kept = guideCommentFields({ ...fields, images: undefined }, "general");
    if (this.closedByArchive(message)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const existing = this.annotations.get(id);
    if (existing && (!existing.guide || existing.message_id !== message.id || existing.guide.scope !== "general")) {
      throw new InboxError("validation_error", "annotation.id: already used on another file.", { field: "annotation.id" });
    }
    if (existing && (existing.sent_reply_id !== null || existing.removed_at !== null)) {
      throw new InboxError("annotation_closed", "This annotation was already sent or removed.");
    }
    const at = this.stamp();
    const record: InboxAnnotationRecord = {
      id,
      project_id: message.project_id,
      thread_id: message.thread_id,
      message_id: message.id,
      attachment_id: "",
      path: "",
      version: guide.sha256,
      guide: { title: guide.title, file: "", side: "new", line_start: 0, line_end: 0, scope: "general" },
      // The review app's general comment: no file, no lines, whatever the client sent for them.
      annotation: { ...kept, ...(images ? { images } : {}), scope: "general", filePath: "", lineStart: 0, lineEnd: 0, side: "new" },
      created_at: existing?.created_at ?? at,
      updated_at: at,
      removed_at: null,
      sent_reply_id: null,
    };
    this.appendAnnotation(record, at);
    return record;
  }

  /**
   * Save a comment on the text of an agent's message (a new one, or an edit
   * of one still waiting; approval "inbox-message-comments", 2026-10-19):
   * Plannotator's text-selection annotation, `originalText` the exact words
   * the person selected, or a comment on a rendered diagram part, with
   * `diagramAnchor` and the part's label as `originalText`, or a comment on an
   * element of a live html block (`htmlBlockAnchor`, with the page's own
   * `htmlAnchor` and `elementContext`), or a Delete on
   * selected words (`type` "DELETION", no words of its own needed; approval
   * "inbox-toolbar-delete"). An agent's message takes one, and the person's own
   * (approval "inbox-annotate-own-and-questions"), never one of the Inbox's own notes (a set-aside or reopened
   * note, a 👍, a Tidy note); only while it can be answered (an archive closes
   * the messages before its line). The
   * record's key is the message: `path` is its id, `version` "current", and
   * `message` names it. Sent with the reply like an attachment's annotation.
   */
  saveMessageAnnotation(messageId: string, annotation: unknown, was?: string | null): InboxAnnotationRecord {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!isAgentAuthor(message.author) && (!isPersonAuthor(message.author) || isInboxNote(message))) {
      throw new InboxError("annotation_not_allowed", "annotation: one of the Inbox's own notes takes no comments.", { field: "message_id" });
    }
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) {
      throw new InboxError("validation_error", "annotation: an object.", { field: "annotation" });
    }
    const fields = annotation as Record<string, unknown>;
    const id = fields.id;
    if (!isInboxAnnotationId(id)) throw new InboxError("validation_error", "annotation.id: a short id.", { field: "annotation.id" });
    // A comment on selected words (a quick label such as 👍 is a comment too), or a Delete on them (approval
    // "inbox-toolbar-delete": the toolbar's Delete, as in plan review); never a general comment.
    const deletion = fields.type === "DELETION";
    if (fields.type !== "COMMENT" && !deletion) throw new InboxError("validation_error", 'annotation.type: "COMMENT" (a comment on the words selected) or "DELETION" (remove them).', { field: "annotation.type" });
    const quote = fields.originalText;
    if (typeof quote !== "string" || quote.trim() === "") throw new InboxError("validation_error", "annotation.originalText: the words selected.", { field: "annotation.originalText" });
    // The comment itself: a quick label (👍) carries its label as its text, so every comment has words to send.
    // A deletion's words are the ones selected; it may carry none of its own.
    const text = fields.text;
    const noText = text === undefined || text === null || text === "";
    const pictured = Array.isArray(fields.images) && fields.images.length > 0;
    if (!((deletion || pictured) && noText) && (typeof text !== "string" || text.trim() === "")) {
      throw new InboxError("validation_error", "annotation.text: the words of the comment.", { field: "annotation.text" });
    }
    // A comment on an element of a live html block in the message (the owner's pick "A · In place", 2026-11-20): the
    // anchor names the block (its place, its source, its lines), and the element is the page's own anchor.
    const htmlBlockAnchor = fields.htmlBlockAnchor === undefined ? undefined : parseHtmlBlockAnchor(fields.htmlBlockAnchor);
    if (htmlBlockAnchor === null) throw new InboxError("validation_error", "annotation.htmlBlockAnchor: { v: 1, index, id, sourceLine }.", { field: "annotation.htmlBlockAnchor" });
    // A comment on a message's words points at no element or page and starts no reply thread.
    const images = this.commentPictures(fields.images);
    for (const field of ["elementContext", "pageUrl", "inReplyTo"] as const) {
      if (field === "elementContext" && htmlBlockAnchor) continue;
      const value = fields[field];
      if (value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)) throw new InboxError("validation_error", `annotation.${field}: a comment on a message's text takes none.`, { field: `annotation.${field}` });
    }
    // What the block's page supplied about the element is capped, as a running site's is.
    if (htmlBlockAnchor) {
      if (quote.length > INBOX_MESSAGE_COMMENT_QUOTE_MAX) throw new InboxError("validation_error", `annotation.originalText: at most ${INBOX_MESSAGE_COMMENT_QUOTE_MAX} characters.`, { field: "annotation.originalText" });
      for (const key of ["elementContext", "htmlAnchor", "htmlAdditionalTargets"] as const) {
        if (fields[key] !== undefined && JSON.stringify(fields[key]).length > INBOX_LIVE_ELEMENT_MAX) {
          throw new InboxError("validation_error", `annotation.${key}: at most ${INBOX_LIVE_ELEMENT_MAX} characters as JSON.`, { field: `annotation.${key}` });
        }
      }
    }
    // A comment on a part of a diagram in the message: the part's label is its "words", and the anchor names the part.
    // The same fail-closed parser as the external-annotations route: what the window and the export read is what is stored.
    const diagramAnchor = fields.diagramAnchor === undefined ? undefined : parseDiagramAnchor(fields.diagramAnchor);
    if (diagramAnchor === null) throw new InboxError("validation_error", `annotation.diagramAnchor: ${DIAGRAM_ANCHOR_EXPECTATION}`, { field: "annotation.diagramAnchor" });
    if (this.closedByArchive(message)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const existing = this.annotations.get(id);
    if (existing && (!existing.message || existing.message_id !== message.id)) {
      throw new InboxError("validation_error", "annotation.id: already used on another message or file.", { field: "annotation.id" });
    }
    if (existing && (existing.sent_reply_id !== null || existing.removed_at !== null)) {
      throw new InboxError("annotation_closed", "This annotation was already sent or removed.");
    }
    const at = this.stampAfter(existing?.updated_at);
    const record: InboxAnnotationRecord = {
      id,
      project_id: message.project_id,
      thread_id: message.thread_id,
      message_id: message.id,
      attachment_id: "",
      path: message.id,
      version: INBOX_ANNOTATION_CURRENT,
      message: { at: message.created_at },
      annotation: { ...withoutExportLocation({ ...fields, images: undefined }), ...(images ? { images } : {}), ...(diagramAnchor ? { diagramAnchor } : {}), ...(htmlBlockAnchor ? { htmlBlockAnchor } : {}) },
      created_at: existing?.created_at ?? at,
      updated_at: at,
      removed_at: null,
      sent_reply_id: null,
    };
    if (landedBefore(existing, was, record.annotation)) return existing;
    this.appendAnnotation(record, at);
    return record;
  }

  /**
   * The running local apps a thread shows: the ones its agents' question
   * choices name as prototypes (each message's `live_sites`, in thread
   * order). One entry per site id.
   */
  liveSites(threadId: string): InboxLiveSiteRef[] {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== root.id) return [];
    const out: InboxLiveSiteRef[] = [];
    const add = (site: InboxLiveSiteRef) => {
      if (!out.some((known) => known.id === site.id)) out.push(site);
    };
    for (const message of this.threadMessages(threadId)) for (const site of message.live_sites ?? []) add(site);
    return out;
  }

  /**
   * Save a comment the person made on a running local site the thread shows
   * (a new one, or an edit of one still waiting): Plannotator's annotation
   * as the live bridge made it, comment-only (an element pin, selected words,
   * or a comment on the whole site), with `elementContext` and the page it
   * was made on (`pageUrl`: a path, kept on the record as `live.page_url`).
   * It rides the next Send like a file's annotation; `message_id` is the
   * thread's latest agent message (the root when no agent wrote yet).
   */
  saveLiveAnnotation(threadId: string, siteId: string, annotation: unknown, opened?: string): InboxAnnotationRecord {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    // `opened`: a site the person opened in Desktop's browser panel (its origin's root, checked by the server).
    const site: Pick<InboxLiveSiteRef, "id" | "url" | "opened_by"> | undefined = this.liveSites(threadId).find((candidate) => candidate.id === siteId)
      ?? (opened ? { id: siteId, url: opened, opened_by: "person" } : undefined);
    if (!site) throw new InboxError("live_site_not_found", "This thread shows no such site.");
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) {
      throw new InboxError("validation_error", "annotation: an object.", { field: "annotation" });
    }
    const fields = annotation as Record<string, unknown>;
    const id = fields.id;
    if (!isInboxAnnotationId(id)) throw new InboxError("validation_error", "annotation.id: a short id.", { field: "annotation.id" });
    // Comment-only, as on every HTML surface: never a deletion or a replacement.
    if (fields.type !== "COMMENT" && fields.type !== "GLOBAL_COMMENT") {
      throw new InboxError("validation_error", 'annotation.type: "COMMENT" or "GLOBAL_COMMENT".', { field: "annotation.type" });
    }
    const text = fields.text;
    // A picture of the page alone (the browser panel's picture button) is a comment too.
    const pictureOnly = Array.isArray(fields.images) && fields.images.length > 0 && (text === undefined || text === "");
    if (!pictureOnly && (typeof text !== "string" || text.trim() === "")) {
      throw new InboxError("validation_error", "annotation.text: the words of the comment.", { field: "annotation.text" });
    }
    // What the page itself supplies (the words or element text, the element's context and anchor) is
    // capped, since it rides into the agent's feedback: a page cannot fill a reply or the store.
    const quoted = fields.originalText;
    if (quoted !== undefined && (typeof quoted !== "string" || quoted.length > INBOX_LIVE_QUOTE_MAX)) {
      throw new InboxError("validation_error", `annotation.originalText: at most ${INBOX_LIVE_QUOTE_MAX} characters.`, { field: "annotation.originalText" });
    }
    for (const key of ["elementContext", "htmlAnchor"] as const) {
      if (fields[key] !== undefined && JSON.stringify(fields[key]).length > INBOX_LIVE_ELEMENT_MAX) {
        throw new InboxError("validation_error", `annotation.${key}: at most ${INBOX_LIVE_ELEMENT_MAX} characters as JSON.`, { field: `annotation.${key}` });
      }
    }
    if (JSON.stringify({ ...fields, text: undefined }).length > INBOX_LIVE_ANNOTATION_MAX) {
      throw new InboxError("validation_error", `annotation: at most ${INBOX_LIVE_ANNOTATION_MAX} characters as JSON, its text aside.`, { field: "annotation" });
    }
    // The page: a path the site serves (`/settings?tab=billing`), never another origin's address.
    const page = fields.pageUrl;
    if (page !== undefined && page !== null && !isLivePagePath(page)) {
      throw new InboxError("validation_error", `annotation.pageUrl: a path on the site, starting with one "/" (at most ${INBOX_LIVE_URL_MAX} characters).`, { field: "annotation.pageUrl" });
    }
    const existing = this.annotations.get(id);
    if (existing && (!existing.live || existing.live.site_id !== site.id || existing.thread_id !== threadId)) {
      throw new InboxError("validation_error", "annotation.id: already used on another file, message or site.", { field: "annotation.id" });
    }
    if (existing && (existing.sent_reply_id !== null || existing.removed_at !== null)) {
      throw new InboxError("annotation_closed", "This annotation was already sent or removed.");
    }
    const lastAgent = [...this.threadMessages(threadId)].reverse().find((m) => m.author.kind === "agent") ?? root;
    const target = (existing && this.messages.get(existing.message_id)) || lastAgent;
    if (this.closedByArchive(target)) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to annotate.");
    const pageUrl = typeof page === "string" ? page : null;
    const images = this.commentPictures(fields.images);
    const at = this.stamp();
    const record: InboxAnnotationRecord = {
      id,
      project_id: root.project_id,
      thread_id: threadId,
      message_id: target.id,
      attachment_id: "",
      path: site.url,
      version: INBOX_ANNOTATION_CURRENT,
      live: { site_id: site.id, url: site.url, page_url: pageUrl, ...(site.opened_by === "person" ? { opened_by: "person" as const } : {}) },
      annotation: withoutExportLocation(images ? { ...fields, images } : fields),
      created_at: existing?.created_at ?? at,
      updated_at: at,
      removed_at: null,
      sent_reply_id: null,
    };
    this.appendAnnotation(record, at);
    return record;
  }

  /** A guided review's files by the paths its patch names (new and old), read from its snapshot blob once. */
  private guideFiles(sha256: string): ReadonlyMap<string, DiffFile> {
    const known = this.guideFileSets.get(sha256);
    if (known) return known;
    const files = new Map<string, DiffFile>();
    try {
      const snapshot = JSON.parse(readFileSync(inboxBlobPath(this.dir, sha256), "utf8")) as { review?: { rawPatch?: unknown } };
      const patch = snapshot.review?.rawPatch;
      if (typeof patch === "string") {
        for (const file of parseDiffToFiles(patch)) {
          files.set(file.path, file);
          if (file.oldPath && !files.has(file.oldPath)) files.set(file.oldPath, file);
        }
      }
    } catch {
      throw new InboxError("guide_not_found", "The guided review is missing from the store.");
    }
    this.guideFileSets.set(sha256, files);
    return files;
  }

  /** One annotation by id, removed or sent ones included; null when this store has none. */
  annotation(id: string): InboxAnnotationRecord | null {
    return this.annotations.get(id) ?? null;
  }

  /** Remove an annotation still waiting for a Send. Removing it again changes nothing. */
  removeAnnotation(id: string, was?: string | null, annotation?: unknown): InboxAnnotationRecord {
    const record = this.annotations.get(id);
    if (!record) throw new InboxError("annotation_not_found", `No annotation ${id}.`);
    if (record.removed_at !== null) return record;
    if (record.sent_reply_id !== null) throw new InboxError("annotation_closed", "This annotation was already sent.");
    landedBefore(record, was, annotation);
    const at = this.stamp();
    const next = { ...record, removed_at: at, updated_at: at };
    this.appendAnnotation(next, at);
    return next;
  }

  /** The annotations a Send names: each in this thread and still waiting. */
  private planSentAnnotations(threadId: string, ids: unknown): InboxAnnotationRecord[] {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids)) throw new InboxError("validation_error", "annotation_ids: must be a list.", { field: "annotation_ids" });
    const seen = new Set<string>();
    return ids.map((id, index) => {
      const field = `annotation_ids[${index}]`;
      const record = typeof id === "string" ? this.annotations.get(id) : undefined;
      if (!record || record.thread_id !== threadId) throw new InboxError("annotation_not_found", `${field}: no such annotation in this thread.`, { field });
      if (seen.has(record.id)) throw new InboxError("validation_error", `${field}: listed twice.`, { field });
      seen.add(record.id);
      if (record.removed_at !== null || record.sent_reply_id !== null) {
        throw new InboxError("annotation_closed", `${field}: already sent or removed.`, { field });
      }
      return record;
    });
  }

  private appendAnnotation(record: InboxAnnotationRecord, at: string): void {
    const project = this.projectsById.get(record.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${record.project_id}.`);
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at,
      kind: "annotation",
      id: record.id,
      record,
    });
  }

  /** Every write to `annotations` goes here, so the per-thread unsent count follows it. */
  private setAnnotation(record: InboxAnnotationRecord): void {
    const unsent = (r: InboxAnnotationRecord | undefined) => (r && r.sent_reply_id === null && r.removed_at === null ? 1 : 0);
    const before = this.annotations.get(record.id);
    this.annotations.set(record.id, record);
    if (before?.thread_id !== record.thread_id) {
      if (before) this.annotationsByThread.get(before.thread_id)?.delete(record.id);
      const ids = this.annotationsByThread.get(record.thread_id);
      if (ids) ids.add(record.id);
      else this.annotationsByThread.set(record.thread_id, new Set([record.id]));
    }
    this.factsChanged(record.thread_id);
    this.factsChanged(before?.thread_id);
    this.notePersonAct(record.thread_id, personActOfAnnotation(record));
    if (before && before.thread_id !== record.thread_id) this.bumpUnsent(before.thread_id, -unsent(before));
    this.bumpUnsent(record.thread_id, unsent(record) - (before && before.thread_id === record.thread_id ? unsent(before) : 0));
  }

  private bumpUnsent(threadId: string, delta: number): void {
    if (delta === 0) return;
    const next = (this.unsentAnnotations.get(threadId) ?? 0) + delta;
    if (next > 0) this.unsentAnnotations.set(threadId, next);
    else this.unsentAnnotations.delete(threadId);
  }

  private restoreAnnotation(record: InboxAnnotationRecord): void {
    this.setAnnotation(record);
    const key = `annotation:${record.id}`;
    const line = this.latest.get(key);
    if (line && line.kind === "annotation") this.latest.set(key, { ...line, record });
  }

  /** Each thread of a project with the blobs its messages' files, body images and guided reviews use. */
  private threadBlobs(projectId: string): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const files of this.messageIndexes.files.values()) {
      if (files.project !== projectId) continue;
      const blobs = out.get(files.thread) ?? new Set<string>();
      for (const sha256 of files.blobs) blobs.add(sha256);
      out.set(files.thread, blobs);
    }
    return out;
  }

  // ─────────────────────────── deleting ───────────────────────────

  // ─────────────────────────── reply drafts ───────────────────────────

  /** The words typed in a thread's reply box and not sent, or null. */
  replyDraft(threadId: string): InboxReplyDraft | null {
    return this.replyDrafts.get(threadId) ?? null;
  }

  /** The draft the save under `input`'s key made, while it is still the draft (null: not that save's, or no key). */
  replyDraftSavedBy(threadId: string, input: { idempotency_key?: unknown }): InboxReplyDraft | null {
    const key = inboxReplyDraftKey(input);
    const draft = this.replyDrafts.get(threadId);
    return key !== null && draft && this.replyDraftKeys.get(threadId) === key ? draft : null;
  }

  /**
   * Save the reply box's words for a thread (a compare-and-set on
   * `updated_at`: `base` is the `updated_at` the writer last read, null to
   * create; another tab's newer save is `409 draft_conflict` with it). An empty
   * body (whitespace only) deletes the draft and answers null. Never a line in
   * the event log: agents, the MCP and search never see it.
   */
  saveReplyDraft(
    threadId: string,
    input: InboxReplyDraftInput,
  ): InboxReplyDraft | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    // The same save again (its answer was lost): the draft it made, as it is. Nothing is written, nothing is told.
    const replayed = this.replyDraftSavedBy(threadId, input);
    if (replayed) return replayed;
    const { body, base, baseBody, files: incoming, baseFiles, allFiles, ops, recipients: given, quote, mentions, tags } = checkInboxReplyDraftInput(this.dir, input);
    const existing = this.replyDrafts.get(threadId) ?? null;
    // The compare-and-set (@plannotator/core/inbox-reply-draft, one set of rules with a linked machine's held draft).
    // A page's file changes: only the words are compared, a file change elsewhere never refuses this save. A whole
    // list (`base_files`): the draft must hold those files too; a file a Send carried since is no upload any more and
    // left every draft (`dropSentUploadsFromReplyDrafts`), so the window that still names it is not told apart by it.
    const conflict = checkReplyDraftConflict(existing, { base, baseBody, baseFiles, allFiles, ops: ops !== null }, (id) => readInboxUpload(this.dir, id) !== null);
    if (conflict) throw new InboxError("draft_conflict", conflict, { draft: existing });
    // A save a step behind (its own words, `base_body`) adds no file the draft lost since the version it names:
    // another window took it out after this page's earlier save of it landed (its answer lost), so the add is
    // that save's, sent again, not a new one. An older page (no `all_files`) names long pastes only: the draft's
    // other files stay (a file it does not know is never dropped by it).
    const removals = ops && existing && existing.updated_at !== base ? this.replyDraftRemovals.get(threadId) : undefined;
    const files = replyDraftFilesAfter(
      existing,
      existing?.files ?? [],
      body,
      ops ? { ops: { ...ops, add: removals ? ops.add.filter((file) => !((removals.get(file.upload_id) ?? "") > (base ?? ""))) : ops.add } } : { files: incoming, allFiles },
    );
    // Nothing left: no words and no file kept beside them.
    if (body.trim() === "" && files.length === 0) {
      this.deleteReplyDraft(threadId);
      return null;
    }
    const sentAs = input.sent_as;
    const added = typeof sentAs === "string" && existing?.body === body && (existing.updated_at === sentAs || this.replyDraftSentAs.get(threadId) === sentAs);
    const draft = this.writeReplyDraft(threadId, existing, body, files, given, quote, mentions, inboxReplyDraftKey(input), tags);
    if (added) this.replyDraftSentAs.set(threadId, sentAs);
    return draft;
  }

  /**
   * Write a thread's draft whole, its `updated_at` strictly later than the last one's. `recipients`: who the reply
   * goes to as the save names it (the recipient pill; empty: none chosen); null keeps the draft's own. `quote`: the
   * message the reply quotes; null takes it away, undefined keeps the draft's own. `mentions`: the threads mentioned
   * in the words; undefined keeps the draft's own that still stand once its words become these (remapped, never matched).
   * `key`: the save's idempotency key, kept on the draft (`last_key`); null (a save with none, a Send's change) clears it.
   */
  private writeReplyDraft(
    threadId: string,
    existing: InboxReplyDraft | null,
    body: string,
    files: readonly InboxDraftFile[],
    recipients: readonly string[] | null = null,
    quote: InboxReplyQuote | null | undefined = undefined,
    mentions: readonly InboxReplyMention[] | undefined = undefined,
    key: string | null = null,
    tags: readonly InboxReplyDraftTag[] | undefined = undefined,
  ): InboxReplyDraft {
    // Strictly later than the last save, so a compare-and-set within one millisecond still tells the two apart. The
    // quote (approval "inbox-reply-quote") and the mentions (approval "inbox-drag-threads") as `projectReplyDraft` says.
    // After a Discard too (no `existing`): strictly later than the draft thrown away.
    const now = this.stamp();
    const last = this.replyDraftLastStamps.get(threadId);
    const at = last !== undefined && now <= last ? new Date(Date.parse(last) + 1).toISOString() : now;
    const draft = projectReplyDraft(threadId, existing, { body, files, recipients, quote, mentions, tags }, at);
    this.replyDraftLastStamps.set(threadId, draft.updated_at);
    writeInboxReplyDraft(this.dir, draft, key);
    this.replyDrafts.set(threadId, draft);
    if (key) this.replyDraftKeys.set(threadId, key);
    else this.replyDraftKeys.delete(threadId);
    this.replyDraftSentAs.delete(threadId);
    this.rowChanged(threadId);
    this.noteReplyDraftRemovals(threadId, existing, draft);
    this.replyDraftChanged(threadId);
    return draft;
  }

  /** The files `existing` held that `draft` (its next version) does not: dropped at its `updated_at`; one back is not. */
  private noteReplyDraftRemovals(threadId: string, existing: InboxReplyDraft | null, draft: InboxReplyDraft): void {
    const kept = new Set((draft.files ?? []).map((file) => file.upload_id));
    let removals = this.replyDraftRemovals.get(threadId);
    for (const id of kept) removals?.delete(id);
    for (const file of existing?.files ?? []) {
      if (kept.has(file.upload_id)) continue;
      if (!removals) this.replyDraftRemovals.set(threadId, (removals = new Map()));
      removals.set(file.upload_id, draft.updated_at);
    }
    if (removals?.size === 0) this.replyDraftRemovals.delete(threadId);
  }

  /**
   * The Send that carried the reply box's draft (`clear_draft`), settled by
   * `settleReplyDraftAfterSend` (@plannotator/core/inbox-reply-draft):
   *  - still the draft those words were saved as (`updated_at`): the words go,
   *    and so do the files the Send carried; a file it did not carry (a phone
   *    or an older page that sent the words alone) stays, as a draft of files only;
   *  - an older `updated_at` (the window may not know the one of a save whose
   *    answer it never read): it goes only while it holds exactly the sent
   *    `words` and only files among the Send's `uploads` (a file alone counts
   *    when the words are empty). A newer, different draft another window
   *    saved meanwhile (other words, or a file this Send did not carry) stays.
   * A draft the sending window only added files to since (`replyDraftSentAs`) settles as its own version.
   * True when the draft changed.
   */
  clearSentReplyDraft(threadId: string, updatedAt: string, words?: string, uploads: readonly string[] = []): boolean {
    const existing = this.replyDrafts.get(threadId);
    if (!existing) return false;
    const own = this.replyDraftSentAs.get(threadId) === updatedAt ? existing.updated_at : updatedAt;
    const after = settleReplyDraftAfterSend(existing, { clearDraft: own, words, uploads });
    if (after.kind === "unchanged") return false;
    if (after.kind === "delete") return this.deleteReplyDraft(threadId);
    // The words went to whom they were aimed at: the files left behind are aimed at no one yet.
    this.writeReplyDraft(threadId, existing, "", after.files, []);
    return true;
  }

  /**
   * A reply sent these uploads, so they are attachments now and no longer
   * uploads: every reply draft naming one (a draft that kept other pastes the
   * Send did not carry, or another thread's) drops it, with a new
   * `updated_at`; a draft left with no words and no paste goes. The ids of the
   * threads whose draft changed.
   */
  dropSentUploadsFromReplyDrafts(uploads: readonly string[]): string[] {
    const sent = new Set(uploads);
    if (sent.size === 0) return [];
    const changed: string[] = [];
    for (const draft of [...this.replyDrafts.values()]) {
      const files = draft.files ?? [];
      const kept = files.filter((file) => !sent.has(file.upload_id));
      if (kept.length === files.length) continue;
      changed.push(draft.thread_id);
      if (draft.body.trim() === "" && kept.length === 0) {
        this.deleteReplyDraft(draft.thread_id);
        continue;
      }
      this.writeReplyDraft(draft.thread_id, draft, draft.body, kept);
    }
    return changed;
  }

  /** Drop a thread's reply draft (Discard); true when there was one. */
  deleteReplyDraft(threadId: string): boolean {
    // Gone whole: a draft made again later starts with no removals (a save against no draft adds every file it names),
    // and with no key: a replay of a save before the Discard is the compare-and-set again.
    this.replyDraftRemovals.delete(threadId);
    this.replyDraftKeys.delete(threadId);
    this.replyDraftSentAs.delete(threadId);
    const had = this.replyDrafts.delete(threadId);
    this.rowChanged(threadId);
    const removed = removeInboxReplyDraft(this.dir, threadId) || had;
    if (removed) this.replyDraftChanged(threadId);
    return removed;
  }

  /** The uploads every reply draft keeps (each file beside its words): the upload sweep keeps them, at any age. */
  replyDraftUploadIds(): Set<string> {
    const out = new Set<string>();
    for (const draft of this.replyDrafts.values()) for (const id of inboxReplyDraftFileIds(draft)) out.add(id);
    return out;
  }

  commentPictureUploadIds(): Set<string> {
    const out = new Set<string>();
    for (const record of this.annotations.values()) {
      if (record.sent_reply_id !== null || record.removed_at !== null) continue;
      for (const id of inboxCommentPictureUploads(record.annotation)) out.add(id);
    }
    // A waiting pick's files too (a picture pasted into a question card's answer).
    for (const id of this.answerPictures) {
      if (!this.unsentAnswers.has(id)) continue;
      const record = this.questions.get(id);
      if (record && record.sent_revision !== record.revision) for (const upload of answerFileUploads(record.answer)) out.add(upload);
    }
    return out;
  }

  /**
   * The uploads the answers a Send lists hold (pictures pasted into a question card): the reply attaches them whichever
   * window sent it (the phone app, an older window, a tab that never drew them). Malformed entries name none; the
   * Send's own checks refuse them.
   */
  replyAnswerUploads(messageId: string, entries: unknown): { upload_id: string; file: string }[] {
    if (!Array.isArray(entries)) return [];
    const out = new Map<string, string>();
    for (const entry of entries) {
      const { key, message_id, answer } = (entry && typeof entry === "object" ? entry : {}) as Partial<InboxAnswerEntry>;
      const record = this.questionRecords(typeof message_id === "string" ? message_id : messageId).find((r) => r.key === key);
      if (!record) continue;
      const given = answer && typeof answer === "object" ? parseQuestionAnswer(answer) : null;
      for (const file of answerFilesPending(given ? withAnswerFiles(given, record.answer, (images) => images) : record.answer)) out.set(file.upload_id, file.file);
    }
    return [...out].map(([upload_id, file]) => ({ upload_id, file }));
  }

  /**
   * Take back made a reply's attachments pending uploads again (`taken`: each attachment id to its new upload): an
   * answer that named one of them names the upload now, so the next Send attaches it again.
   */
  answerFilesTakenBack(taken: ReadonlyMap<string, { upload_id: string; name: string }>): void {
    if (taken.size === 0) return;
    const at = this.stamp();
    for (const record of [...this.questionRecordsOfIds(this.answerPictures)]) {
      const images = record.answer?.images;
      if (!images?.some((file) => taken.has(file.path.split("/")[0]!))) continue;
      const back = images.map((file) => {
        const upload = taken.get(file.path.split("/")[0]!);
        return upload ? { ...file, path: `${upload.upload_id}/${upload.name}` } : file;
      });
      this.appendQuestion({ ...record, answer: { ...record.answer!, images: back } }, at);
    }
  }

  private commentPictures(images: unknown, field = "annotation.images", max = INBOX_COMMENT_PICTURES_MAX): { path: string; name: string; kind?: "file" }[] | undefined {
    if (images === undefined || images === null || (Array.isArray(images) && images.length === 0)) return undefined;
    if (!Array.isArray(images) || images.length > max) {
      throw new InboxError("validation_error", `${field}: at most ${INBOX_COMMENT_PICTURES_MAX} pictures, each { path, name }.`, { field });
    }
    return images.map((image, index) => {
      const { path, name, kind } = (image && typeof image === "object" ? image : {}) as { path?: unknown; name?: unknown; kind?: unknown };
      const file = kind === "file";
      const picture = inboxCommentPicture(path);
      if (!picture || typeof name !== "string" || name.trim() === "" || name.length > 200) {
        throw new InboxError("validation_error", `${field}[${index}]: { path: "<upload id>/<file name>", name } of a picture you uploaded.`, { field });
      }
      const upload = readInboxUpload(this.dir, picture.upload_id);
      if (!upload || (!file && upload.kind !== "image")) throw new InboxError("upload_not_found", `${field}[${index}]: that ${file ? "file" : "picture"} is no longer here; add it again.`, { field });
      return { path: path as string, name: inboxViewingText(name, 200) || (file ? upload.name : "image"), ...(file ? { kind: "file" as const } : {}) };
    });
  }

  /** Bytes Decision data's kept lines take on disk (Settings → Storage). */
  private decisionLinesBytes(): number {
    try {
      return statSync(join(this.dir, DECISION_LINES_FILE)).size;
    } catch {
      return 0;
    }
  }

  /** Bytes the reply drafts take on disk (Settings → Storage). */
  private replyDraftsBytes(): number {
    let total = 0;
    for (const draft of this.replyDrafts.values()) total += Buffer.byteLength(`${JSON.stringify(draft)}\n`);
    return total;
  }

  /**
   * Delete a thread: its messages, questions and annotations are dropped from
   * the project's files (each rewritten whole: temp file, then rename), and
   * every blob no other record uses is removed. The thread is then taken out
   * of memory (`forgetThreads`), so what routes and lists next is exactly what
   * a restart reads.
   */
  deleteThread(threadId: string): void {
    this.deleteThreads([threadId]);
  }

  /**
   * Delete several threads, each exactly as `deleteThread` does, with one rewrite of each project's files for the whole
   * batch (Settings → Storage's "Delete old archived threads"). Every id is checked before anything is deleted. When a
   * write fails partway, or a thread cannot be taken out of memory alone (`threadsToForget`), the store is read again, so memory always
   * matches the disk; the caller tells what went by which ids are gone (`thread(id)` null).
   */
  deleteThreads(threadIds: readonly string[]): void {
    const doomed = threadIds.map((threadId) => {
      const root = this.messages.get(threadId);
      if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
      const project = this.projectsById.get(root.project_id);
      if (!project) throw new InboxError("project_not_found", `No project ${root.project_id}.`);
      return { threadId, project };
    });
    if (doomed.length === 0) return;
    const ids = new Set(threadIds);
    const markups = this.markupsOf((record) => ids.has(record.thread_id));
    const byProject = new Map<string, { project: InboxProject; threads: Set<string>; messages: Set<string>; own: Array<{ threadId: string; messageIds: Set<string> }> }>();
    let forget: InboxForgottenThread[] | null = null;
    let written = false;
    try {
      for (const { threadId, project } of doomed) {
        const messageIds = new Set(this.memberIds(threadId));
        const batch = byProject.get(project.id) ?? { project, threads: new Set<string>(), messages: new Set<string>(), own: [] };
        byProject.set(project.id, batch);
        batch.own.push({ threadId, messageIds });
        // Its ghost thread (Swarm) goes with it: a ghost thread is reached only through its parent, so one left behind
        // is words nobody can open or delete. Its swarm record is the parent's (`thread_id`) and goes in the parent's delete.
        for (const [ghost, parent] of this.ghostParents) {
          if (parent !== threadId || !this.messages.has(ghost)) continue;
          batch.threads.add(ghost);
          for (const id of this.memberIds(ghost)) batch.messages.add(id);
        }
        batch.threads.add(threadId);
        for (const id of messageIds) batch.messages.add(id);
      }
      forget = this.threadsToForget([...byProject.values()].flatMap((batch) => [...batch.threads]));
      // A thread's decision lines are kept and its routine let go just before its own project's files are rewritten:
      // a write that fails partway then leaves every thread of a project not yet reached exactly as it was.
      for (const { project, threads, messages, own } of byProject.values()) {
        for (const { threadId, messageIds } of own) {
          this.keepDecisionLines(this.questionRecordsOfIds([...messageIds].flatMap((id) => this.questionIdsOf(id))), (question) => messageIds.has(question.message_id));
          this.releaseScheduledThreads((id) => id === threadId);
        }
        const asking = new Set([...messages].filter((id) => this.messageQuestions.has(id)));
        this.log.deleteThreads(project, threads, asking, this.seq, (file, offsetOf) => this.records.relocateFile(file, offsetOf));
      }
      written = true;
      this.inboxes.gone(threadIds);
    } finally {
      if (written && forget && this.forgetThreads(forget)) this.afterDeletion(markups, forget);
      else this.reload(markups);
    }
  }

  /**
   * What taking these threads out of memory needs, read before their lines go; null when the store has to be read
   * again instead: a thread that does not read back whole, or one holding a routine's runs (which run is a routine's
   * newest, and its clock's place, are known only from every line).
   */
  private threadsToForget(threadIds: readonly string[]): InboxForgottenThread[] | null {
    try {
      const out: InboxForgottenThread[] = [];
      for (const id of threadIds) {
        const questions = new Map<string, InboxQuestionRecord>();
        const messages = this.peekThread(id, questions);
        const whole = messages.length === this.memberIds(id).length && messages.every((m) => m.thread_id === id && !m.scheduled_run);
        if (!whole) return null;
        const ids = messages.flatMap((m) => this.questionIdsOf(m.id));
        for (const question of ids) {
          const record = questions.get(question) ?? this.questions.get(question);
          if (!record) return null;
          questions.set(question, record);
        }
        if (questions.size !== ids.length) return null;
        out.push({ id, messages, questions: [...questions.values()] });
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Take deleted threads out of memory: everything `apply` kept of their lines, so the store says what a read of the
   * files without them would (`store-delete-threads.test.ts` compares the two whole). False when it could not: read the store again.
   */
  private forgetThreads(threads: readonly InboxForgottenThread[]): boolean {
    try {
      this.takeOut(threads);
      return true;
    } catch {
      return false;
    }
  }

  private takeOut(threads: readonly InboxForgottenThread[]): void {
    this.changes += 1;
    this.forgets += 1;
    this.launchesSeq++;
    this.markCuts = null;
    const messages = threads.flatMap((thread) => thread.messages);
    const latestOf = new Set<string>();
    const firstOf = new Set<string>();
    const wroteFirst = new Set<string>();
    const hosts = new Set<string>();
    /** Messages elsewhere that only a deleted question named, and questions elsewhere that named a deleted message. */
    const refs = new Set<string>(messages.map((m) => m.id));
    const goneQuestions = new Set<string>();

    for (const message of messages) {
      const latest = this.latestAgentOwners.get(message.id);
      if (latest !== undefined) latestOf.add(latest);
      const wrote = isAgentAuthor(message.author) ? message.author.session : null;
      if (wrote && this.firstWroteSeq.get(wrote) === this.messageSeq.get(message.id)) wroteFirst.add(wrote);
      const first = message.author.kind === "agent" ? message.author.session : this.firstAddressed.has(message.id) ? this.firstAddressed.get(message.id) : message.to?.session;
      if (first && this.firstSessionIds.get(first) === message.id) firstOf.add(first);
      if (message.author.kind === "agent" && message.author.host && message.created_at === this.messageIndexes.agentHostsLastAt.get(message.author.host)) hosts.add(message.author.host);
      this.messageIndexes.forget(message, this.records.find("message", message.id), this.isGhostSay(message));
      for (const action of message.page_actions?.actions ?? []) this.pageActionRows.delete(action.id);
      if (message.idempotency_key && this.scheduledKeys.get(message.idempotency_key) === message.id) this.scheduledKeys.delete(message.idempotency_key);
    }
    for (const session of latestOf) {
      this.latestAgentIds.delete(session);
      this.latestAgentHeads.delete(session);
    }
    for (const session of firstOf) this.firstSessionIds.delete(session);

    for (const { questions } of threads) {
      for (const record of questions) {
        const id = record.id;
        goneQuestions.add(id);
        for (const ref of [record.sent_reply_id, record.superseded_by?.message_id, record.answered_in_reply?.reply_id, record.dont_ask?.reply_id]) if (typeof ref === "string") refs.add(ref);
        for (const kept of [this.strayQuestions, this.setAsideQuestions, this.unsentAnswers, this.answerPictures, this.habitAnswers, this.blockAnswers, this.cardPictures, this.oddQuestionMessages, this.questionsOpenOrPicked, this.actionsWaiting, this.questionsWaiting, this.sentBefore, this.usageQuestions]) kept.delete(id);
        this.latest.delete(`question:${id}`);
        this.records.forget("question", id);
      }
    }
    for (const { id: threadId } of threads) {
      this.forgetThread(threadId);
      this.candidatesByThread.delete(threadId);
    }
    for (const { id } of messages) {
      this.deliveryWaits.drop(id);
      for (const kept of [this.messageQuestions, this.deliveryCandidates, this.candidateAsked, this.takenBackIds, this.tidyWakes, this.resolvedSeq, this.unarchivedSeq, this.readdressed, this.openPageRows, this.launchedRootIds, this.shipItRoots, this.firstSessionAt, this.firstAddressed, this.latestAgentOwners, this.personTagsByMessage, this.ghostParents, this.routedRoots]) kept.delete(id);
    }
    const goneRoots = new Set(threads.map((thread) => thread.id));
    for (const named of [this.namedThreads, this.personNamed]) {
      for (const [name, roots] of named) {
        if (!roots.some((root) => goneRoots.has(root))) continue;
        const left = roots.filter((root) => !goneRoots.has(root));
        if (left.length > 0) named.set(name, left);
        else named.delete(name);
      }
    }
    for (const [tag, entry] of this.tagThreads) {
      let had = false;
      for (const root of goneRoots) had = entry.latest.delete(root) || had;
      if (!had) continue;
      entry.order = entry.order.filter((id) => !goneRoots.has(id));
      if (entry.latest.size === 0) this.tagThreads.delete(tag);
    }
    for (const [id, line] of this.markLines) {
      if (!goneRoots.has(line.record.thread_id)) continue;
      this.markLines.delete(id);
      this.markLineCount.set(line.record.project_id, Math.max(0, (this.markLineCount.get(line.record.project_id) ?? 0) - 1));
    }

    this.forgetReferences(refs, goneQuestions);
    for (const session of wroteFirst) this.findFirstWrote(session);
    for (const session of latestOf) this.findLatestOf(session);
    if (wroteFirst.size > 0 || latestOf.size > 0) reorder(this.latestAgentIds, (session) => this.firstWroteSeq.get(session)!);
    for (const session of firstOf) this.findFirstOf(session);
    if (firstOf.size > 0) reorder(this.firstSessionIds, (_session, id) => this.messageSeq.get(id)!);
    for (const host of hosts) this.findHostLastAt(host);
  }

  /** One deleted thread's records by thread: its annotations, steps, PRs, swarm, summary and place in the record directory. */
  private forgetThread(threadId: string): void {
    this.cache.forget(threadId);
    for (const entry of this.records.threadEntries(threadId)) {
      const id = this.entryKeys[entry]!;
      this.latest.delete(this.entryKey(entry));
      this.annotations.delete(id);
      const steps = this.stepsById.get(id);
      if (steps) this.stepsIdOf.delete(`${threadId}\0${steps.agent.session}`);
      this.stepsById.delete(id);
      this.corrections.delete(id);
      const pull = this.pullsById.get(id);
      if (pull) {
        const ids = this.pullIdsByKey.get(pull.pull);
        if (ids?.delete(id) && ids.size === 0) this.pullIdsByKey.delete(pull.pull);
        this.pullsById.delete(id);
      }
    }
    for (const roots of this.rootsByProject.values()) roots.delete(threadId);
    this.factsChanged(threadId);
    for (const kept of [this.annotationsByThread, this.unsentAnnotations, this.stepsIdsByThread, this.pullIdsByThread, this.pullEvents, this.swarmsByThread, this.personTagMessages, this.personActs, this.lastSentAts, this.threadLines, this.switchNotes, this.unreadUndo]) kept.delete(threadId);
    this.records.forgetThread(threadId);
  }

  /** The indexes by the message a question names, without the deleted questions; a question left that names a deleted message reads it as gone. */
  private forgetReferences(refs: ReadonlySet<string>, goneQuestions: ReadonlySet<string>): void {
    for (const ref of refs) {
      for (const index of [this.questionsByReply, this.dontAskByReply]) {
        const ids = index.get(ref);
        if (!ids) continue;
        for (const id of ids) if (goneQuestions.has(id)) ids.delete(id);
        if (ids.size === 0) index.delete(ref);
      }
      const named = this.refQuestions.get(ref)?.filter((id) => !goneQuestions.has(id)) ?? [];
      if (named.length > 0) this.refQuestions.set(ref, named);
      else this.refQuestions.delete(ref);
      if (this.hasMessage(ref)) {
        if (named.length === 0 && !this.messageQuestions.has(ref)) this.questionRefs.delete(ref);
        continue;
      }
      if (named.length === 0) {
        this.questionRefs.delete(ref);
        continue;
      }
      this.questionRefs.set(ref, null);
      if (!this.usageQuestionsBuilt) continue;
      for (const id of named) {
        const question = this.questions.get(id);
        if (question) this.usageQuestions.set(id, usageQuestionOf(question, this.usageRefs));
      }
    }
    this.repairUnsentAnswers(refs);
  }

  /** The deleted thread held the session's latest message: the latest of those left, read from its newest threads. */
  private findLatestOf(session: string): void {
    const threads = [...this.threadsSessionWroteIn(session)].filter((id) => !this.ghostParents.has(id));
    const found = highest(threads, (id) => this.messageSeq.get(this.memberIds(id).at(-1)!) ?? 0, (id) => {
      const message = this.peekThread(id).findLast((m) => isAgentAuthor(m.author) && m.author.session === session);
      return message ? { rank: this.messageSeq.get(message.id)!, message } : null;
    });
    if (found) this.noteAgentMessage(found.message, found.rank);
  }

  /** The same for the first message the session wrote. */
  private findFirstWrote(session: string): void {
    this.firstWroteSeq.delete(session);
    const threads = [...this.threadsSessionWroteIn(session)].filter((id) => !this.ghostParents.has(id));
    const found = highest(threads, (id) => -(this.messageSeq.get(this.memberIds(id)[0]!) ?? 0), (id) => {
      const message = this.peekThread(id).find((m) => isAgentAuthor(m.author) && m.author.session === session);
      return message ? { rank: -this.messageSeq.get(message.id)! } : null;
    });
    if (found) this.firstWroteSeq.set(session, -found.rank);
  }

  /** The same for the session's first message: one it wrote, or one whose first line the person addressed to it. */
  private findFirstOf(session: string): void {
    const threads = new Set([...this.threadsSessionWroteIn(session), ...(this.messageIndexes.personTo.get(session)?.keys() ?? [])]);
    for (const [id, first] of this.firstAddressed) if (first === session) threads.add(this.messageThread(id)!);
    const addressed = (m: InboxMessage) => (m.author.kind === "agent" ? m.author.session : this.firstAddressed.has(m.id) ? this.firstAddressed.get(m.id) : m.to?.session);
    const found = highest([...threads].filter((id) => !this.ghostParents.has(id)), (id) => -(this.messageSeq.get(this.memberIds(id)[0]!) ?? 0), (id) => {
      const message = this.peekThread(id).find((m) => addressed(m) === session);
      return message ? { rank: -this.messageSeq.get(message.id)!, message } : null;
    });
    if (!found) return;
    this.firstSessionIds.set(session, found.message.id);
    this.firstSessionAt.set(found.message.id, found.message.created_at);
  }

  /** The same for an agent host's newest message time. */
  private findHostLastAt(host: string): void {
    this.messageIndexes.agentHostsLastAt.delete(host);
    const found = highest(this.messageIndexes.threadsOfHost(host), (id) => this.records.threadTime(id), (id) => {
      let at: string | null = null;
      for (const m of this.peekThread(id)) if (m.author.kind === "agent" && m.author.host === host && typeof m.created_at === "string" && (at === null || m.created_at > at)) at = m.created_at;
      return at === null ? null : { rank: Date.parse(at), at };
    });
    if (found) this.messageIndexes.agentHostsLastAt.set(host, found.at);
  }

  /**
   * A routine whose thread is deleted lets go of it: its next run or change line starts one new thread. Its runs count
   * on from the deleted thread's last, and its clock keeps its place, so nothing it already ran is run again.
   */
  private releaseScheduledThreads(gone: (threadId: string) => boolean): void {
    for (const record of [...this.scheduledById.values()]) {
      if (!record.thread_id || !gone(record.thread_id)) continue;
      const { run, due } = this.scheduledLines(record.id);
      const handled = record.handled_through !== null && due && due > record.handled_through ? due : record.handled_through;
      const runs = Math.max(run?.scheduled_run?.run ?? 0, record.runs_before ?? 0);
      this.putScheduledThread({ ...record, thread_id: null, handled_through: handled, ...(runs > 0 ? { runs_before: runs } : {}), updated_at: this.now().toISOString() });
    }
  }

  /** Delete a project: its whole folder, then every blob no other record uses. */
  deleteProject(projectId: string): void {
    const project = this.projectsById.get(projectId);
    if (!project) throw new InboxError("project_not_found", `No project ${projectId}.`);
    const markups = this.markupsOf((record) => record.project_id === projectId);
    this.keepDecisionLines(this.allQuestionRecords(), (question) => question.project_id === projectId);
    this.releaseScheduledThreads((id) => this.messages.get(id)?.project_id === projectId);
    const threads = this.threadIds("all").filter((id) => this.messages.get(id)?.project_id === projectId);
    this.log.deleteProject(project, this.seq);
    this.inboxes.gone(threads);
    this.reload(markups);
  }

  /**
   * Settings -> Decision data keeps its numbers when a thread goes (the owner, round 2): one line per question, no
   * words, written before the delete. A crash in between leaves a line beside a question still stored, which the count
   * reads once. A line that cannot be written, or a record that cannot be read, costs a number, never the person's
   * delete: Delete is the way out of a bad thread.
   */
  private keepDecisionLines(candidates: Iterable<InboxQuestionRecord>, which: (question: InboxQuestionRecord) => boolean): void {
    try {
      const questions = [...candidates].filter(which);
      const lines = decisionLinesOf(
        questions,
        this.messages,
        (id) => this.decisionProjectLabel(id),
        (message) => this.closedByArchive(message),
      );
      if (!lines) return;
      const file = join(this.dir, DECISION_LINES_FILE);
      appendFileSync(file, `${endsMidLine(file) ? "\n" : ""}${lines}`, { mode: 0o600 });
    } catch {
      // See above.
    }
  }

  private decisionProjectLabel(id: string): string | null {
    const project = this.projectsById.get(id);
    return project ? this.labeled(project).name : null;
  }

  /** What Decision data counts, from memory: the store's records, not a copy of them. */
  private questionIdsOf(messageId: string): readonly string[] {
    const ids = this.messageQuestions.get(messageId);
    return ids === undefined ? [] : typeof ids === "string" ? [ids] : ids;
  }

  private readonly usageRefs = { get: (id: string) => this.questionRefs.get(id) ?? undefined };

  /** A message line, into the usage counts: during the start's read only in a thread counted already (`usageCounted`). */
  private usageLine(prev: InboxMessage | undefined, record: InboxMessage): void {
    const days = this.messageIndexes.usageDays;
    const counted = this.usageCounted;
    if (!counted) return days.message(prev, record);
    if (this.usageSince === null) days.countFrom((this.usageSince = usageCountsFrom(this.now())));
    const nextIn = counted.has(record.thread_id);
    const prevIn = prev ? counted.has(prev.thread_id) : false;
    if (nextIn && (!prev || prevIn)) days.message(prev, record);
    else if (prevIn || nextIn) days.moved(prevIn ? prev : undefined, nextIn ? record : undefined);
  }

  /** During the start's read, a thread's messages into the usage counts at once, as it leaves memory or the lines end. */
  private countUsageThread(threadId: string): void {
    const counted = this.usageCounted;
    if (!counted || counted.has(threadId)) return;
    if (this.usageSince === null) this.messageIndexes.usageDays.countFrom((this.usageSince = usageCountsFrom(this.now())));
    counted.add(threadId);
    const days = this.messageIndexes.usageDays;
    for (const id of this.threadMessageIds(threadId)) {
      const message = this.messages.get(id);
      if (message) days.message(undefined, message);
    }
  }

  /** A message a question names changed: it, and the questions that read it, as the usage facts read them. */
  private usageRefChanged(record: InboxMessage): void {
    this.questionRefs.set(record.id, usageMessageOf(record));
    if (!this.usageQuestionsBuilt) return;
    for (const id of [...(this.questionIdsOf(record.id)), ...(this.refQuestions.get(record.id) ?? [])]) {
      const question = this.questions.get(id);
      if (question) this.usageQuestions.set(id, usageQuestionOf(question, this.usageRefs));
    }
  }

  /**
   * Work out each question as the usage facts read it, once: from the questions and the copies of the messages they
   * name, so no thread is read. On first use, or when the server is idle after its start (the first report waits minutes).
   */
  prepareUsageFacts(): void {
    if (this.usageQuestionsBuilt) return;
    for (const question of this.allQuestionRecords()) this.usageQuestions.set(question.id, usageQuestionOf(question, this.usageRefs));
    this.usageQuestionsBuilt = true;
  }

  /** What the usage report's day facts read (inbox-usage-facts.ts), from the indexes: no message is read. */
  usageDayInput(): UsageDayInput {
    this.prepareUsageFacts();
    const days = this.messageIndexes.usageDays;
    const questions = this.usageQuestions;
    return {
      days,
      firstAgentAt: (threadId, day) => {
        const kept = days.firstAgentUpTo(threadId, day);
        return kept !== null ? kept : usageFirstAgentOf(this.peekThread(threadId), day);
      },
      launches: () => [...this.launchedRootIds].map((id) => days.launch(id)),
      questions: { [Symbol.iterator]: () => questions.values() },
      reaskListedIds: (threadId) => (days.hasReaskNotes(threadId) ? this.reaskListedIds(threadId) : new Set()),
    };
  }

  /** A message questions name and a question, as `usageDayInput` holds them (the kept check). */
  usageQuestionRef(id: string): UsageMessage | null | undefined {
    return this.questionRefs.get(id);
  }

  usageQuestion(id: string): UsageQuestion | undefined {
    this.prepareUsageFacts();
    return this.usageQuestions.get(id);
  }

  decisionDataInput(): DecisionDataInput {
    return {
      headOf: (id) => (this.projectsById.has(id) ? this.canonicalProjectId(id) : id),
      labelOf: (id) => this.decisionProjectLabel(id),
      messages: { [Symbol.iterator]: () => this.streamMessages("all") },
      byId: this.messages,
      closedByArchive: (message) => this.closedByArchive(message),
      reaskListedIds: (threadId) => this.reaskListedIds(threadId),
      questions: [...this.allQuestionRecords()],
    };
  }

  /**
   * What a thread's decision export reads (decision-export.ts), from memory: its messages and the newest record of
   * each of their questions, with the rules Decision data reads them by. Null for no such thread. `agent`: an agent
   * asks (export-decisions), so a reply whose answers can still be taken back reads as taken back (`recordsHeldBack`).
   */
  decisionExportInput(threadId: string, agent = false): DecisionExportInput | null {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) return null;
    const all = this.threadMessages(threadId);
    const records = all.flatMap((message) => this.questionRecords(message.id));
    const questions = agent ? this.recordsHeldBack(records) : records;
    // The replies those records left read as taken back: gone, as `threadMessages` leaves a taken-back one out.
    const held = new Set(records.flatMap((record, i) => (record !== questions[i] && record.sent_reply_id ? [record.sent_reply_id] : [])));
    return {
      thread: { id: threadId, subject: this.threadSubject(threadId), project: this.decisionProjectLabel(root.project_id) },
      messages: held.size > 0 ? all.filter((message) => !held.has(message.id)) : all,
      byId: this.messages,
      headOf: (id) => (this.projectsById.has(id) ? this.canonicalProjectId(id) : id),
      closedByArchive: (message) => this.closedByArchive(message),
      questions,
    };
  }

  /** The marked-up images the annotations matching `which` name. */
  private markupsOf(which: (record: InboxAnnotationRecord) => boolean): Set<string> {
    const names = new Set<string>();
    for (const record of this.annotations.values()) if (which(record)) for (const name of inboxMarkupNamesOf(this.dir, record.annotation)) names.add(name);
    return names;
  }

  /** Forget every record and what was derived from them, before reading the log again. */
  private clearRecords(): void {
    this.latestAgentIds.clear();
    this.firstWroteSeq.clear();
    this.firstSessionIds.clear();
    this.firstSessionAt.clear();
    this.firstAddressed.clear();
    this.latestAgentHeads.clear();
    this.latestAgentOwners.clear();
    this.latestAgentMoved = false;
    this.personActs.clear();
    this.lastSentAts.clear();
    this.threadLines.clear();
    this.latest.clear();
    this.records = new InboxRecordDirectory();
    this.entryKeys = [];
    this.messageIndexes = new InboxMessageIndexes();
    this.rootsByProject.clear();
    this.annotationsByThread.clear();
    this.actionsWaiting.clear();
    this.questionsWaiting.clear();
    this.keptFacts.clear();
    this.standingItems.clear();
    this.keptHolder.clear();
    this.keptFarSessions.clear();
    this.projectsById.clear();
    this.projectsByRoot.clear();
    this.projectLabels = null;
    this.projectGroups = null;
    this.cache.clear();
    this.annotations.clear();
    this.strayQuestions.clear();
    this.setAsideQuestions.clear();
    this.unsentAnswers.clear();
    this.answerPictures.clear();
    this.habitAnswers.clear();
    this.blockAnswers.clear();
    this.cardPictures.clear();
    this.dontAskByReply.clear();
    this.oddQuestionMessages.clear();
    this.deliveryCandidates.clear();
    this.candidatesByThread.clear();
    this.candidateAsked.clear();
    this.deliveryWaits.clear();
    this.takenBackIds.clear();
    this.questionsOpenOrPicked.clear();
    this.askThreads = null;
    this.launchesRead = null;
    this.launchedRootIds.clear();
    this.launchesSeq++;
    this.switchNotes.clear();
    this.scheduledRunByThread.clear();
    this.scheduledLinesOf.clear();
    this.scheduledKeys.clear();
    this.scheduledById.clear();
    this.pageActionRows.clear();
    this.openPageRows.clear();
    this.tidyWakes.clear();
    this.resolvedSeq.clear();
    this.unarchivedSeq.clear();
    this.readdressed.clear();
    this.sentBefore.clear();
    this.messageQuestions.clear();
    this.questionRefs.clear();
    this.usageQuestions.clear();
    this.usageQuestionsBuilt = false;
    this.refQuestions.clear();
    this.questionsByReply.clear();
    this.namedThreads.clear();
    this.routedRoots.clear();
    this.personNamed.clear();
    this.unsentAnnotations.clear();
    this.cards.clear();
    this.cardHeardSeq.clear();
    this.stepsById.clear();
    this.corrections.clear();
    this.correctionsSent.clear();
    this.stepsIdOf.clear();
    this.stepsIdsByThread.clear();
    this.pullsById.clear();
    this.pullIdsByThread.clear();
    this.pullIdsByKey.clear();
    this.swarmsByThread.clear();
    this.markLines.clear();
    this.markCuts = null;
    this.markLineCount.clear();
    this.ghostParents.clear();
    this.pullEvents.clear();
    this.initiativesById.clear();
    this.tagThreads.clear();
    this.personTagsByMessage.clear();
    this.personTagMessages.clear();
  }

  /**
   * Read the store again from disk (after a deletion), then drop the blobs
   * nothing uses and the deleted records' markups no remaining annotation
   * names. A markup no annotation names yet (uploaded, its comment not saved)
   * is never touched.
   */
  private reload(deletedMarkups: ReadonlySet<string> = new Set()): void {
    this.reloads += 1;
    this.changes += 1;
    this.clearRecords();
    this.load();
    this.afterDeletion(deletedMarkups, null);
  }

  /**
   * What goes with deleted threads outside the record log, then the listeners. `forgotten`: the threads taken out of
   * memory, whose own files go; null, or the first deletion since a start (one a crash stopped may have left files):
   * every file nothing uses goes.
   */
  private afterDeletion(deletedMarkups: ReadonlySet<string>, forgotten: readonly InboxForgottenThread[] | null): void {
    const { files, blobs, attachments } = this.messageIndexes;
    if (forgotten && this.filesSwept) {
      const gone = forgotten.flatMap((thread) => thread.messages);
      const unused = new Set(gone.flatMap(blobsOf).filter((sha256) => !blobs.has(sha256)));
      if (unused.size > 0) for (const sha256 of pendingInboxUploadBlobs(this.dir)) unused.delete(sha256);
      removeInboxBlobs(this.dir, unused);
      removeInboxAttachmentFiles(this.dir, gone.flatMap((message) => message.attachments ?? []).filter((attachment) => !attachments.has(attachment.id)));
    } else {
      const used = pendingInboxUploadBlobs(this.dir);
      const attachmentIds = new Set<string>();
      for (const file of files.values()) {
        for (const sha256 of file.blobs) used.add(sha256);
        for (const id of file.attachments) attachmentIds.add(id);
      }
      removeUnusedInboxBlobs(this.dir, used);
      // A person's sent uploads are files under inbox/uploads/<att_id>/: they go with their message.
      removeUnusedInboxUploadFiles(this.dir, attachmentIds);
      this.filesSwept = true;
    }
    if (forgotten) this.pruneForgotten(new Set(forgotten.map((thread) => thread.id)));
    // A deleted thread's reply draft goes with it.
    for (const threadId of [...this.replyDrafts.keys()]) {
      if (this.isThreadRoot(threadId)) continue;
      removeInboxReplyDraft(this.dir, threadId);
      this.replyDrafts.delete(threadId);
      this.replyDraftRemovals.delete(threadId);
      this.replyDraftKeys.delete(threadId);
      this.replyDraftSentAs.delete(threadId);
      this.changes += 1;
    }
    // So does its Ask AI conversation.
    pruneInboxAsks(this.dir, (threadId) => this.isThreadRoot(threadId));
    if (deletedMarkups.size > 0) {
      const stillNamed = this.markupsOf(() => true);
      removeInboxMarkups(this.dir, [...deletedMarkups].filter((name) => !stillNamed.has(name)));
    }
    // The saved index holds what was deleted: it goes now, and the next one is written without it.
    removeInboxIndex(this.dir);
    for (const listener of this.deletionListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the deletion.
      }
    }
  }

  /** The pins, snoozes, Priority entries and tag marks of deleted threads, dropped as a load drops them. */
  private pruneForgotten(gone: ReadonlySet<string>): void {
    const held = (list: readonly { thread_id: string }[]) => list.some((entry) => gone.has(entry.thread_id));
    if (held(this.pinList)) this.loadPins();
    if (held(this.artifactPinList)) this.loadArtifactPins();
    if (held(this.snoozeList) || [...gone].some((id) => this.snoozeBackAt.has(id))) this.loadSnoozes();
    if (held(this.priorityState.threads) || held(this.priorityState.off) || held(this.priorityState.items) || held(this.priorityState.added)) this.loadPriority();
    this.flushDoneMarks();
    if ([...gone].some((id) => this.doneMarks.has(id) || this.agentDoneMarks.has(id))) this.loadDoneMarks();
    if ([...gone].some((id) => this.threadTagMarks.has(id))) this.loadThreadTags();
  }

  // ──────────── agent connections (step 6: the reply wake) ────────────

  /**
   * The person's replies waiting for an agent connection's `session`: replies
   * to a message that session sent, and New messages and replies addressed to
   * it (`to`; settled only by their delivery), not yet delivered, and not yet read by an
   * agent (read_thread; any agent's read counts, as for the
   * Sent band). Derived from the log, so a reply waits for its session across
   * Inbox restarts and is handed out again until it is delivered. Oldest first.
   *
   * A reply that tags agents (`tags`, approval "inbox-tag-agents") is handed
   * to its owner and to each tagged session, and settled for each one only by
   * its own delivery: another agent's read never settles it (a tagged agent
   * told to read the thread first must not swallow the owner's wake).
   * `options.tags` false (a connection that did not say it understands tags)
   * leaves out what this session was only tagged in: its wake would say "the
   * person replied to you", which is not true.
   */
  pendingReplies(session: string, options: { tags?: boolean } = {}): InboxMessage[] {
    this.findOwners();
    return this.pendingOf(session, options);
  }

  private pendingOf(session: string, options: { tags?: boolean }): InboxMessage[] {
    if (this.beingStopped(session)) return [];
    const out: { message: InboxMessage; seq: number }[] = [];
    this.inSwarmPass(() => {
      for (const id of this.deliveryWaits.of(session)) {
        const message = this.deliveryCandidates.get(id)!;
        if (!isPersonAuthor(message.author) && !this.isGhostSay(message)) continue;
        if (this.pendingFor(message, session, options)) out.push({ message, seq: this.messageSeq.get(message.id) ?? 0 });
      }
    });
    return out.sort((a, b) => a.seq - b.seq).map((entry) => entry.message);
  }

  /** The threads with a message an agent may still be owed. */
  threadsMaybeOwed(): Set<string> {
    return new Set([...this.deliveryCandidates.values()].map((message) => message.thread_id));
  }

  /**
   * `pendingReplies` for many sessions in one pass (the Codex wake, which
   * delivers for every Codex thread itself): each session that has something
   * waiting, with its items oldest first. `all`: every session something waits for.
   */
  pendingRepliesFor(sessions: ReadonlySet<string> | "all", options: { tags?: boolean } = {}): Map<string, InboxMessage[]> {
    if (sessions !== "all" && sessions.size === 0) return new Map();
    this.findOwners();
    const found: { session: string; items: InboxMessage[]; at: number; named: number }[] = [];
    this.inSwarmPass(() => {
      for (const session of sessions === "all" ? this.deliveryWaits.sessions() : sessions) {
        const items = this.pendingOf(session, options);
        if (items.length === 0) continue;
        const first = items.reduce((a, b) => (this.deliveryWaits.placeOf(b.id) < this.deliveryWaits.placeOf(a.id) ? b : a));
        const named = this.isOwner(first, session) ? -1 : first.tags!.findIndex((tag) => tag.session === session);
        found.push({ session, items, at: this.deliveryWaits.placeOf(first.id), named });
      }
    });
    // The session that began to wait first comes first; those one message names, in the order it names them.
    return new Map(found.sort((a, b) => a.at - b.at || a.named - b.named).map(({ session, items }) => [session, items]));
  }

  /** The delivery candidates that may wait for `session` (`pendingFor` says which do). */
  private mayWaitFor(session: string): InboxMessage[] {
    this.findOwners();
    return [...this.deliveryWaits.of(session)].map((id) => this.deliveryCandidates.get(id)!);
  }

  /** Whose the candidates are that were placed before the message they answer was in memory. */
  private findOwners(): void {
    for (const id of this.deliveryWaits.notOwned()) this.askedSession(this.deliveryCandidates.get(id)!);
  }

  /** Whether a person's `message` waits for `session` as its owner, untagged (`pendingReplies`' rule): read_thread lists it, and its mark never passes it unshown. */
  owedTo(message: InboxMessage, session: string): boolean {
    return this.isOwner(message, session) && this.pendingFor(message, session, { tags: false });
  }

  /** Whether a person's `message` waits for `session` (the rules of `pendingReplies`). */
  private pendingFor(message: InboxMessage, session: string, options: { tags?: boolean; replaced?: boolean }): boolean {
    // Swarm: an agent's words reach other agents only inside a ghost thread, and only its swarm's members.
    if (!isPersonAuthor(message.author)) {
      const tag = this.isGhostSay(message) ? tagOf(message, session) : null;
      return !!tag && !tag.delivery && options.tags !== false && !this.ghostKept(message.id, session) && this.isSwarmMember(this.ghostParents.get(message.thread_id)!, session) && this.ghostSaidSinceOn(message);
    }
    // The person's words in a ghost thread (the ghost pane) likewise: only to its swarm's members, while it is on.
    // They always tag whom they are for, so a session they don't tag is out before the members are read (every poll).
    const ghostOf = this.ghostParents.get(message.thread_id);
    if (ghostOf && (!tagOf(message, session) || !this.isSwarmMember(ghostOf, session) || !this.ghostSaidSinceOn(message))) return false;
    // A hand-off inside its Undo window goes to nobody yet; nor does a burst of page actions still going on.
    if (handoffHeld(message) || message.taken_back_at || message.passed_on || (message.page_actions && !message.page_actions.settled_at)) return false;
    // A session removed before it took the message it was started with never gets it.
    if (message.launch?.deleted_at && inboxLaunchedSession(message) === session) return false;
    // The Inbox's own notes (a Mark read's set-aside note, a 👍's) written after the person removed the session from
    // the thread wait while it stays out: only the person writing to it brings it back (inbox-removed.ts).
    // Only a thread someone was removed from is read again (its root's `removed`); every other note skips it.
    if (isInboxNote(message) && (this.messages.get(message.thread_id)?.removed?.length ?? 0) > 0) {
      const removal = this.removedFrom(message.thread_id).get(session);
      if (removal && message.created_at >= removal.at) return false;
    }
    // A scheduled run's divider goes to its own run's session only; a skip line, or a run that didn't start, to none.
    if (message.scheduled_run && message.to?.session !== session) return false;
    const owner = this.isOwner(message, session);
    const tag = owner ? null : tagOf(message, session);
    if (tag) return !tag.delivery && options.tags !== false;
    if (message.delivery || !owner) return false;
    if (message.review_batch && !message.review_batch.lead) return false;
    // A coordinator's chat given to another agent: a switch a later one replaced, and the watch's notes to its former
    // agent, go to nobody (the new agent reads the threads itself as it catches up).
    if (message.coordinator_note?.kind === "switch" && this.switchReplaced(message)) return false;
    if (message.coordinator_note?.kind === "watch" && (this.switchedSince(message) || this.coordinatorOver(message.coordinator_note.coordinator))) return false;
    // A Tidy note in a thread other than the one carrying the session's wake is never delivered.
    if (message.tidy && !message.tidy.wake) return false;
    // A 👍 taken back before it went is never delivered.
    if (isAckNote(message) && !this.ackNoteLive(message)) return false;
    // A moved note only while its thread stays archived pointing where the questions went: once the person unarchives
    // it, or an agent writes there again (both drop `moved_to`), "don't wait on them here" is no longer true.
    if (isMovedNote(message)) {
      const root = this.messages.get(message.thread_id);
      if (!root || root.resolved_at === null || root.moved_to?.thread_id !== message.moved_note!.thread_id) return false;
    }
    // A New message, or a reply the person sent to another session, is
    // settled only by its delivery to the session it names, never by another
    // agent's read; so is a reply that tags agents. One sent again (`sendAgain`) waits whatever was read.
    // So is the note telling a session its questions moved: no read shows it (it is never listed), so only its wake
    // to that session settles it.
    if (this.markPassed(message, session)) return false;
    if (options.replaced) return !this.answersHad(message, session, "reached");
    // Its agent has the answers, or they were answered again: never sent. One that went, or may have, keeps waiting for
    // its proof, and so keeps the claim that says so (Take back reads it).
    return !this.answersHad(message, session, "sent") || this.mayHaveGone(message.id, session);
  }

  /** Whether a switch took the chat from this note's session after it was written. */
  private switchedSince(note: InboxMessage): boolean {
    return (this.switchNotes.get(note.thread_id) ?? []).some((id) => {
      const taken = this.messages.get(id)?.handoff;
      return !!taken && !taken.undone_at && taken.from?.session === note.to?.session && note.created_at <= taken.at;
    });
  }

  /**
   * A Tidy wake the Inbox withdrew before any hand-off (steps turned off, the
   * wake listed only steps): recorded delivered under `host` (the Inbox's own
   * marker) so nothing hands it, and nothing else. Unlike `recordDelivery` it
   * settles nothing in the thread: the person's earlier replies to that
   * session stay owed (no `markAgentChecked`), and no 👍 reads seen.
   */
  recordTidyWithdrawn(noteId: string, host: string): InboxMessage {
    const note = this.messages.get(noteId);
    if (!note || !note.tidy?.wake || !note.to) throw new InboxError("message_not_found", `No Tidy wake ${noteId}.`);
    if (note.delivery) return note;
    const at = this.stamp();
    const withdrawn: InboxMessage = { ...note, delivery: { state: "delivered", host, session: note.to.session, at } };
    this.appendMessage(withdrawn, at);
    return withdrawn;
  }

  /** A cloud wake's state for `session`: in a ghost thread each member's own (its tag's), elsewhere the message's. */
  cloudWakeOf(message: InboxMessage, session: string): InboxCloudWake | null {
    return (this.ghostParents.has(message.thread_id) ? tagOf(message, session)?.cloud_wake : message.cloud_wake) ?? null;
  }

  recordCloudWake(messageId: string, wake: InboxCloudWake, session?: string, host = "cloud"): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message || (!isPersonAuthor(message.author) && !this.isGhostSay(message))) throw new InboxError("message_not_found", `No message ${messageId}.`);
    // Words in a ghost thread are for several members, each woken on its own: the state is kept on its tag.
    const ghost = this.ghostParents.has(message.thread_id);
    if (ghost && (!session || !tagOf(message, session))) throw new InboxError("message_not_found", `No message ${messageId} for ${session ?? "that session"}.`);
    const before = ghost ? this.cloudWakeOf(message, session!) : message.cloud_wake;
    if (before && before.state === wake.state && before.at === wake.at && before.next_at === wake.next_at && before.run_url === wake.run_url) return message;
    const at = this.stamp();
    const next: InboxMessage = ghost ? { ...message, tags: message.tags!.map((t) => (t.session === session ? { ...t, cloud_wake: wake } : t)) } : { ...message, cloud_wake: wake };
    this.appendMessage(next, at);
    if (wake.state === "started" && session && this.isFor(next, session)) return this.recordDelivery(this.deliveryIdOf(next, session), { host, session });
    return next;
  }

  /**
   * What the person's reply or message waits on in T3 Code, as the wake of
   * `session`, whose it is, found it (null: nothing known holds it). One line
   * per change; nothing once it is delivered. On the tag, for a session it only tags.
   */
  recordT3Wait(messageId: string, wait: InboxT3Held | null, session: string): InboxMessage | null {
    const message = this.messages.get(messageId);
    if (!message || !isPersonAuthor(message.author)) return null;
    const owner = this.isOwner(message, session);
    const tag = owner ? null : tagOf(message, session);
    const whose = owner ? message : tag;
    if (!whose || whose.delivery || message.taken_back_at || message.passed_on) return null;
    // A tag's line has no room for why T3 did not get it: only that T3 holds it, or no longer does.
    const held = owner || wait === "queued" || wait === "removed" ? wait : null;
    if (inboxT3HeldOf(whose) === held) return message;
    const at = this.stamp();
    const next: InboxMessage = owner
      ? { ...withoutT3Held(message), ...inboxT3HeldFields(held) }
      : { ...message, tags: message.tags!.map((t) => (t.session === session ? { ...withoutT3Held(t), ...inboxT3HeldFields(held) } : t)) };
    this.appendMessage(next, at);
    return next;
  }

  /** What a delivery of this message to `session` goes by: the message's id, or a former owner's stop notice's own. */
  deliveryIdOf(message: InboxMessage, session: string): string {
    return tagOf(message, session)?.handed_away ? inboxStopNoticeId(message.id) : message.id;
  }

  /**
   * A connection delivered a reply into a session as a turn: the reply
   * records it (`delivery` for its owner, the tag's own `delivery` for a
   * tagged session), and, for the owner, the thread counts as read by the
   * agent up to it, or up to an earlier reply it has not had (the Sent band's "Delivered to <agent>, <time>"). A tagged
   * session's delivery marks nothing for the owner, and `markThrough` bounds
   * the owner's mark (a read's delivery, `recordOwnRead`). Idempotent per session.
   */
  recordDelivery(deliveryId: string, by: { host: string; session: string; intoTurn?: boolean; markThrough?: number; together?: number }): InboxMessage {
    const noticeOf = inboxStopNoticeReply(deliveryId);
    const replyId = noticeOf ?? deliveryId;
    const reply = this.messages.get(replyId);
    if (!reply || (!isPersonAuthor(reply.author) && !this.isGhostSay(reply)) || (!reply.reply_to && !reply.to)) throw new InboxError("message_not_found", `No reply ${replyId}.`);
    // A stop notice says nothing about the words, and nothing at all once the reply moved back to this session.
    if (noticeOf && !tagOf(reply, by.session)?.handed_away) return reply;
    if (!this.isFor(reply, by.session)) {
      throw new InboxError("validation_error", "session: this reply answers another session's message.", { field: "session" });
    }
    if (!this.isOwner(reply, by.session)) {
      const tag = tagOf(reply, by.session)!;
      if (tag.delivery) return reply;
      const at = this.stamp();
      const delivered: InboxMessage = {
        ...reply,
        tags: reply.tags!.map((t) =>
          t.session === by.session ? { ...t, delivery: { state: "delivered" as const, host: by.host, session: by.session, at, ...intoTurnOf(t.deliver_now_by, by.intoTurn) } } : t,
        ),
      };
      this.appendMessage(delivered, at);
      this.stepsDelivered(delivered, by.session);
      this.recordAgentRead(this.repliesRepeatedBy(reply), by.session);
      return delivered;
    }
    if (reply.delivery) return reply;
    const at = this.stamp();
    const kept = this.withSwitch(withoutFailedResume(reply), at);
    const delivered: InboxMessage = { ...kept, delivery: { state: "delivered", host: by.host, session: by.session, at, ...intoTurnOf(reply.deliver_now_by, by.intoTurn), ...(by.together && by.together > 1 ? { together: by.together } : {}) } };
    this.appendMessage(delivered, at);
    if (delivered.handoff && !reply.handoff) this.moveUnreadTo(delivered, delivered.handoff.from?.session ?? null);
    this.stepsDelivered(delivered, by.session);
    // The answers it repeated from an earlier reply reached the agent with it.
    this.recordAgentRead(this.repliesRepeatedBy(reply), by.session);
    // Up to it, but never past a reply still owed, to this session or another.
    this.markAgentChecked(reply.thread_id, Math.min(this.messageSeq.get(reply.id) ?? 0, by.markThrough ?? Number.POSITIVE_INFINITY), at, by.session, true);
    // A 👍 that reached the agent was seen.
    if (isAckNote(reply) && reply.ack_of) this.markAckSeen(reply.ack_of, at);
    return delivered;
  }

  /**
   * `session` read a thread with read_thread: what it was owed among the
   * messages the read showed (`shown`; all of them without it) is settled, for
   * it alone, and only where no wake is left to do it. A tag that does not
   * wake records the read (`read_at`, the window says it saw it). A reply it
   * owns that tags others, when nothing wakes it, is delivered. So is what
   * only a delivery settles on Codex and Qwen, whose wake the Inbox sends once
   * and never again when it is lost: a message addressed to it, a reply it
   * owns that tags others, a waking tag. A connection that polls hands its
   * items until they are delivered, so its session keeps "only the wake
   * delivers". A Tidy note is left to its wake: a read shows it as one line.
   * `markThrough`: how far the read may mark the thread read (a delivery here
   * never marks past a reply the read did not show). No write when nothing is new.
   */
  private cloudPolls: (session: string) => boolean = () => false;

  setCloudPolling(polls: (session: string) => boolean): void {
    this.cloudPolls = polls;
  }

  recordOwnRead(threadId: string, session: string, shown?: ReadonlySet<string>, markThrough?: number): void {
    for (const message of this.threadMessages(threadId)) {
      // A moved note is never shown by a read (it is not listed), so a read never settles it: its wake does.
      if (!isPersonAuthor(message.author) || message.tidy || isMovedNote(message) || isNotMarkedNote(message) || (shown && !shown.has(message.id))) continue;
      const owner = this.isOwner(message, session);
      const tag = owner ? null : tagOf(message, session);
      if (!owner && !tag) continue;
      if (tag && !tag.wakes) {
        if (tag.delivery || tag.read_at) continue;
        const at = this.stamp();
        this.appendMessage({ ...message, tags: message.tags!.map((t) => (t.session === session ? { ...t, read_at: at } : t)) }, at);
        continue;
      }
      if (this.beingStopped(session) || !this.pendingFor(message, session, {})) continue;
      const host = tag ? tag.host : this.recipientOf(message)?.host;
      const wakes = tag ? true : this.wakesRecipient(message);
      // A plain reply it owns that the read mark could not cover (a reply still owed to another
      // session comes before it): its read settles it, as the mark does, so the wake never repeats it.
      const plain = !tag && !message.to && !hasTags(message);
      if (wakes && !plain && !INBOX_MCP_WAKING_HOSTS.includes(host ?? "") && !this.cloudPolls(session)) continue;
      this.recordDelivery(message.id, { host: host ?? "agent", session, markThrough });
    }
  }

  /**
   * Whether `session` is only a guest in this thread: the person tagged it
   * there, and it never wrote there and owns none of the person's messages.
   * Its reads must not count as "the agent read it" (`markAgentChecked`,
   * `markAcksSeen`): that would settle a plain reply still queued for the
   * thread's owner, which a tagged agent told to read the thread first would
   * otherwise swallow. Once it writes in the thread it is a participant.
   */
  isTaggedGuest(threadId: string, session: string | null): boolean {
    if (!session) return false;
    let tagged = false;
    for (const message of this.threadMessages(threadId)) {
      if (message.author.kind === "agent") {
        if (message.author.session === session) return false;
        continue;
      }
      if (this.isOwner(message, session)) return false;
      if (tagOf(message, session)) tagged = true;
    }
    return tagged;
  }

  /**
   * The threads a person's reply tagged `session` in and that session has not
   * taken yet (no delivery, and for a session not woken no read): read_thread
   * lists them, wherever their project is.
   */
  taggedThreadsOf(session: string): string[] {
    const found: string[] = [];
    // A tag not taken yet has no delivery: its message is a delivery candidate.
    for (const message of this.mayWaitFor(session)) {
      if (!isPersonAuthor(message.author) || this.isOwner(message, session)) continue;
      const tag = tagOf(message, session);
      // A hand-off's stop notice is not a tag: the former owner was not tagged here.
      if (tag && !tag.delivery && !tag.read_at && !tag.handed_away) found.push(message.id);
    }
    return [...new Set(this.inLogOrder(found).map((message) => message.thread_id))];
  }

  /**
   * The threads holding a message addressed to `session` (`to`) that it has
   * not taken: read_thread lists them, also when it never wrote there (a New
   * message), wherever their project is.
   */
  addressedThreadsOf(session: string): string[] {
    if (this.beingStopped(session)) return [];
    const found: string[] = [];
    // Pending for its owner means no delivery yet: a delivery candidate.
    for (const message of this.mayWaitFor(session)) {
      if (isPersonAuthor(message.author) && message.to?.session === session && this.pendingFor(message, session, {})) found.push(message.id);
    }
    return [...new Set(this.inLogOrder(found).map((message) => message.thread_id))];
  }

  /**
   * Whether a person's message goes to `session`: its owner (a New message
   * addressed to it, `to`; a reply the person sent to it because the asking
   * session had ended, `to` on a reply; a reply to a message it sent), or a
   * session the reply tags.
   */
  isFor(message: InboxMessage, session: string): boolean {
    return this.isOwner(message, session) || tagOf(message, session) !== null;
  }

  /** Whether `session` owns a person's message: the session it goes to without any tag. */
  isOwner(message: InboxMessage, session: string): boolean {
    if (message.to) return message.to.session === session;
    return this.askedSession(message) === session;
  }

  /** The session of the agent message `message` replies to, or null. A candidate's is kept once its asked message is found. */
  private askedSession(message: InboxMessage): string | null {
    const known = this.candidateAsked.get(message.id);
    if (known !== undefined) return known;
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    const session = asked?.author.kind === "agent" ? (asked.author.session ?? null) : null;
    if (asked && this.deliveryCandidates.has(message.id)) {
      this.candidateAsked.set(message.id, session);
      this.deliveryWaits.owned(message.id, session);
    }
    return session;
  }

  /**
   * The agent session a person's message goes to without any tag (its owner):
   * the session it is addressed to, else the session of the message it
   * replies to; null when there is none (a reply to a message sent without a
   * session, the Inbox's own notes).
   */
  recipientOf(message: InboxMessage): { host: string | null; session: string } | null {
    if (!isPersonAuthor(message.author) || isInboxNote(message)) return null;
    if (message.to) return { host: message.to.host, session: message.to.session };
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    if (asked?.author.kind !== "agent" || !asked.author.session) return null;
    return { host: asked.author.host ?? null, session: asked.author.session };
  }

  /** Whether a person's message goes to a session whose connection delivers it as a turn by itself. */
  private wakesRecipient(message: InboxMessage): boolean {
    if (!isPersonAuthor(message.author) || isInboxNote(message)) return false;
    if (message.to) return true;
    const asked = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    return asked?.author.kind === "agent" && asked.wakes === true;
  }

  /**
   * Who a person's message goes to, the owner first and then each tagged
   * session, each with its own delivery: the Sent row's "1 of 3 delivered".
   * An owner that is not woken counts as delivered once an agent read the
   * thread up to it, as before tags; a tagged session only by its own delivery.
   */
  recipientsOf(message: InboxMessage): InboxSentRecipient[] {
    const out: InboxSentRecipient[] = [];
    const owner = this.recipientOf(message);
    if (owner) {
      const wakes = this.wakesRecipient(message);
      const root = this.messages.get(message.thread_id);
      const read = !wakes && (root?.agent_checked_seq ?? 0) >= (this.messageSeq.get(message.id) ?? 0) ? (root?.agent_checked_at ?? null) : null;
      out.push({ host: owner.host, session: owner.session, owner: true, wakes, delivered_at: message.delivery?.at ?? read });
    }
    for (const tag of message.tags ?? []) {
      out.push({ host: tag.host, session: tag.session, ...(tag.name ? { name: tag.name } : {}), owner: false, wakes: tag.wakes, delivered_at: tag.delivery?.at ?? null });
    }
    return out;
  }

  /**
   * The agent sessions a thread involves, in order of first appearance: the
   * session a thread the person started is addressed to, every agent that
   * wrote, and every session the person tagged. For the overlapping marks.
   */
  participantsOf(messages: readonly InboxMessage[]): InboxParticipant[] {
    // An agent the person removed from the thread is not in it (inbox-removed.ts), until they write to it again.
    const removed = inboxRemovedNow(messages);
    return this.everyParticipantOf(messages).filter((p) => !removed.has(p.session));
  }

  /** `participantsOf` with the removed agents too: every session the thread ever involved. */
  private everyParticipantOf(messages: readonly InboxMessage[]): InboxParticipant[] {
    const out: InboxParticipant[] = [];
    const add = (host: string | null, session: string | null | undefined, name?: string | null) => {
      if (!session || isInboxPermissionSession(session) || out.some((p) => p.session === session)) return;
      out.push({ host, session, ...(name ? { name } : {}) });
    };
    for (const message of messages) {
      if (message.author.kind === "agent") add(message.author.host ?? null, message.author.session, message.author.name);
      else if (message.started_by_person && message.to) add(message.to.host, message.to.session);
      for (const tag of message.tags ?? []) add(tag.host, tag.session, tag.name);
    }
    return out;
  }

  /**
   * Send now: the person asks for a reply or message of theirs to be
   * delivered at once (the bridge command's `now`), into the running turn
   * when one runs. A new snapshot of the same message with `deliver_now_at`
   * (the last line wins); a second press writes nothing. Refused once
   * delivered (`already_delivered`) or for a message that goes to no
   * session (`not_addressed`). Whether that session's connection can do it
   * is the server's check, before this is called. `session` names one
   * recipient (a tagged session's own line); absent, the owner.
   */
  requestDeliverNow(messageId: string, session?: string | null, by: InboxDeliverNowBy = "person"): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (message.taken_back_at) throw takenBackError();
    const tag = session && !this.isOwner(message, session) ? tagOf(message, session) : null;
    if (session && !tag && !this.isOwner(message, session)) {
      throw new InboxError("not_addressed", "That session is not one this message goes to.");
    }
    if (tag) {
      if (tag.delivery) throw new InboxError("already_delivered", "That session already took this.", { delivery: tag.delivery });
      if (tag.deliver_now_at) return message;
      const at = this.stamp();
      const next: InboxMessage = { ...message, tags: message.tags!.map((t) => (t.session === tag.session ? { ...t, deliver_now_at: at, deliver_now_by: by } : t)) };
      this.appendMessage(next, at);
      return next;
    }
    if (!this.recipientOf(message)) {
      throw new InboxError("not_addressed", "Only your reply or message to an agent session can be sent now.");
    }
    if (message.delivery) throw new InboxError("already_delivered", "That session already took this.", { delivery: message.delivery });
    if (message.deliver_now_at) return message;
    const at = this.stamp();
    const next: InboxMessage = { ...message, deliver_now_at: at, deliver_now_by: by };
    this.appendMessage(next, at);
    return next;
  }

  /**
   * What goes into `session`'s running turn by itself now (owner approval
   * "inbox-busy-agent-reply", 2026-10-21): every item the session is handed
   * (`pendingReplies`: the person's replies, messages, Re-ask notes and, while
   * `INBOX_AUTO_SEND_ACK_NOTES` holds, the note carrying a 👍) whose clock
   * (`clockOf`: the server's, started the first time it saw this session busy
   * with Send now possible while the item waited; null while not started) has
   * run `afterMs`, and that was never asked to go now (no `deliver_now_by`, by
   * the person or by an earlier automatic attempt, so it fires once). The
   * Inbox's set-aside and reopened notes never do. Each is marked as a Send
   * now with `deliver_now_by: "auto"` and `wait_started_at` (when it began to
   * wait, `waitedSince`); the caller has checked that the session works now
   * and its connection can take an item mid-turn. Returns the items it marked.
   */
  autoSendDue(
    session: string,
    options: {
      afterMs: number;
      tags?: boolean;
      clockOf: (itemId: string) => { autoSince: number | null; since: number } | null;
    },
  ): InboxMessage[] {
    const now = this.now().getTime();
    const marked: InboxMessage[] = [];
    // One thread's waiting messages go in together (approval "inbox-send-all"): once its oldest is due, so are the rest.
    const dueThreads = new Set<string>();
    for (const item of this.pendingReplies(session, { tags: options.tags })) {
      // The Inbox's own notes wait for the turn to end, the moved-questions note too: never pushed into a busy turn.
      if ((item.set_aside?.length ?? 0) > 0 || (item.reopened?.length ?? 0) > 0 || (item.not_marked?.length ?? 0) > 0 || item.moved_note) continue;
      if (!INBOX_AUTO_SEND_ACK_NOTES && item.ack_of) continue;
      // Tidy goes to a busy session when its turn ends, never into it.
      if (item.tidy) continue;
      const clock = options.clockOf(item.id);
      const owner = this.isOwner(item, session);
      if (!clock || clock.autoSince === null) continue;
      if (clock.autoSince + options.afterMs > now && !(owner && dueThreads.has(item.thread_id))) continue;
      if (owner) dueThreads.add(item.thread_id);
      const tag = owner ? null : tagOf(item, session);
      const asked = owner ? item.deliver_now_at || item.deliver_now_by : !tag || tag.deliver_now_at || tag.deliver_now_by;
      if (asked) continue;
      const at = this.stamp();
      const waited = new Date(clock.since).toISOString();
      const next: InboxMessage = tag
        ? { ...item, tags: item.tags!.map((t) => (t.session === session ? { ...t, deliver_now_at: at, deliver_now_by: "auto" as const, wait_started_at: waited } : t)) }
        : { ...item, deliver_now_at: at, deliver_now_by: "auto", wait_started_at: waited };
      this.appendMessage(next, at);
      marked.push(next);
    }
    return marked;
  }

  /**
   * The session's connection could not put a Send now reply into the running
   * turn (the engine refused it): the mark goes, so the window reads it as
   * queued again and the reply waits for idle as before. Only the session it
   * goes to may say so, for its own mark; a delivered reply or one without the
   * mark is left as it is.
   */
  clearDeliverNow(messageId: string, session: string): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (!this.isFor(message, session)) throw new InboxError("validation_error", "session: this message goes to another session.", { field: "session" });
    if (!this.isOwner(message, session)) {
      const tag = tagOf(message, session)!;
      if (tag.delivery || !tag.deliver_now_at) return message;
      const at = this.stamp();
      this.appendMessage({ ...message, tags: message.tags!.map((t) => (t.session === session ? { ...t, deliver_now_at: null } : t)) }, at);
      return this.messages.get(messageId)!;
    }
    if (message.delivery || !message.deliver_now_at) return message;
    const at = this.stamp();
    const next: InboxMessage = { ...message, deliver_now_at: null };
    this.appendMessage(next, at);
    return next;
  }

  /** A coordinator's own message back, by the person's rules but for a tell: no window ever offers one, so it has none to keep but this. */
  takeBackAsCoordinator(messageId: string, coordinator: string): InboxMessage {
    const message = this.messages.get(messageId);
    const note = message?.coordinator_note;
    if (!message || !note || note.coordinator !== coordinator || note.agent) throw new InboxError("message_not_found", `${messageId} is no message of yours.`);
    return this.takeBack(messageId, note.kind === "tell" ? this.agentHasIt(message) : undefined);
  }

  /** Every message of this coordinator's in the thread that still waits for its agent, oldest first; `stays`: it can't be taken back. */
  coordinatorWaiting(threadId: string, coordinator: string): { id: string; at: string; stays?: true }[] {
    return this.threadMessages(threadId).flatMap((m) => {
      const note = m.coordinator_note;
      if (!note || note.coordinator !== coordinator || note.agent || !["start", "send", "tell", "answer", "plan"].includes(note.kind) || m.taken_back_at || this.agentHasIt(m)) return [];
      const { launch } = m;
      // T3 Code and Orca were given its words as they started it.
      if (launch?.deleted_at || (launch?.session_ref && (inboxLaunchInT3(launch) || inboxLaunchInOrca(launch)))) return [];
      return [{ id: m.id, at: m.created_at, ...(note.kind !== "tell" && this.takeBackBlock(m) ? { stays: true as const } : {}) }];
    });
  }

  private agentHasIt(message: InboxMessage): InboxError | null {
    const holder = this.holderOf(message);
    return holder ? new InboxError("agent_has_it", "The agent already has this message.", { ...holder }) : null;
  }

  takeBack(messageId: string, refused?: InboxError | null): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    if (message.taken_back_at) return message;
    const blocked = refused === undefined ? this.takeBackBlock(message) : refused;
    if (blocked) throw blocked;
    const starts = this.startedBy(message.id);
    if (starts.some((start) => !start.launch?.deleted_at)) throw new InboxError("cannot_take_back", "It started an agent that is still running.");
    for (const start of starts) this.appendMessage({ ...start, taken_back_at: this.stamp() }, this.stamp());
    // The same answers as they went to the workers' agents, first: the cards open again on both sides.
    for (const { reply, held } of this.passedOnBy(message.id)) {
      if (reply) this.takeBack(reply);
      else if (held) this.heldAnswers?.take(held);
    }
    const at = this.stamp();
    // A saved reply's Resume not taken yet goes with it: the resume, starting or failed, never delivers it now.
    const { launch, ...rest } = message;
    const kept = launch && !inboxSavedResume(launch) ? { launch } : {};
    const taken: InboxMessage = { ...rest, ...kept, taken_back_at: at, deliver_now_at: null, ...(message.tags ? { tags: message.tags.map((t) => ({ ...t, deliver_now_at: null })) } : {}) };
    // The answers and action item marks it carried are the person's unsent picks again. The reply's line goes first:
    // a start between the two writes reads them unsent too (repairUnsentAnswers).
    const carried = this.sentBy(message.id);
    this.appendMessage(taken, at);
    // Once the reply's line landed it is taken back: a record whose line failed reads now as the next start reads
    // it (repairUnsentAnswers), so the take-back goes on and its words come back to the box.
    try {
      for (const record of carried) this.appendQuestion(this.unsentByTakeBack(record), at);
    } catch (error) {
      process.stderr.write(`Inbox: a taken-back reply's answers were not all written (they read unsent all the same):${error instanceof Error ? error.message : String(error)}\n`);
      for (const record of carried) {
        const live = this.questions.get(record.id);
        if (live?.sent_reply_id === message.id) this.restoreQuestion(this.unsentByTakeBack(live));
      }
    }
    // The Inbox's own "Don't ask again" note on a sent answer (`appendPersonNote`): the tick it told goes with it, so
    // the card never stays ticked with no agent asked. A rule the person wrote stays (the line is in their rules).
    if (message.run_note) {
      for (const record of [...this.questionRecordsOfIds(this.dontAskByReply.get(message.id) ?? [])]) {
        const told = record.dont_ask;
        if (told?.reply_id !== message.id || record.sent_reply_id === message.id || told.rule?.by === "agent") continue;
        this.appendQuestion({ ...record, dont_ask: told.rule ? { ...told, reply_id: null } : null }, at);
      }
    }
    return taken;
  }

  /** The messages that carry this reply's words to the new agents it started. */
  startedBy(replyId: string): InboxMessage[] {
    const reply = this.messages.get(replyId);
    return reply ? this.threadMessages(reply.thread_id).filter((m) => m.started_with?.reply === replyId && !m.started_with.own) : [];
  }

  /** Why this message cannot be taken back now (refused, or an agent has it), or null: Take back's one rule. */
  private takeBackBlock(message: InboxMessage): InboxError | null {
    const refusal = inboxTakeBackRefusal(message, { comments: this.carriesComments(message.id), loneRoot: this.threadMessages(message.thread_id).every((m) => m.id === message.id) });
    if (refusal) return new InboxError("cannot_take_back", refusal);
    let holder = this.holderOf(message);
    for (const start of holder ? [] : this.startedBy(message.id)) {
      // T3 Code and Orca are given the words as they start it.
      const app = !!start.launch && (inboxLaunchInT3(start.launch) || inboxLaunchInOrca(start.launch)) && !(start.launch.deleted_at && !start.launch.session_ref);
      holder ??= this.holderOf(start) ?? (app ? { by: "handed", session: start.to?.session ?? null, host: start.to?.host ?? null } : null);
    }
    for (const { reply, held } of holder ? [] : this.passedOnBy(message.id)) {
      const sent = reply ? this.messages.get(reply) : undefined;
      const blocked = sent && !sent.taken_back_at ? this.takeBackBlock(sent) : null;
      if (blocked) return blocked;
      if (held && !this.heldAnswers?.takeable(held)) return new InboxError("agent_has_it", "The answer already went to the other computer. Take it back in that agent's thread.");
    }
    return holder ? new InboxError("agent_has_it", "The agent already has this message.", { ...holder }) : null;
  }

  /** Whether `takeBack(messageId)` would take it back now. */
  takeBackable(messageId: string): boolean {
    const message = this.messages.get(messageId);
    if (!message || message.taken_back_at || !isPersonAuthor(message.author)) return false;
    // An agent has most replies: that answer first, before the refusal's reads (agent search asks per hit).
    if (this.holderOf(message)) return false;
    return this.takeBackBlock(message) === null;
  }

  /**
   * The records as an agent other than by its own read of the reply may see them: one whose answer rides on a reply
   * that can still be taken back reads as that take-back would leave it (take-back.ts `inboxAnswerStillHeld`).
   */
  recordsHeldBack(records: readonly InboxQuestionRecord[]): InboxQuestionRecord[] {
    const able = new Map<string, boolean>();
    const takeBackable = (id: string) => able.get(id) ?? able.set(id, this.takeBackable(id)).get(id)!;
    return records.map((record) => (inboxAnswerStillHeld(record, takeBackable) ? this.unsentByTakeBack(record) : record));
  }

  /**
   * A person's reply whose answers or action item marks can still be taken back, as a reader that marks nothing reads
   * it (a linked computer's read, an agent's search): its words alone (`inboxHeldReplyBody`). Null for any other.
   */
  heldReplyBody(messageId: string): string | null {
    const message = this.messages.get(messageId);
    if (message?.author.kind !== "person" || !this.takeBackable(messageId) || !this.carriesAnswers(messageId)) return null;
    return inboxHeldReplyBody(message.body);
  }

  /** Where the answers a reply in a coordinator's chat sent went on to (`InboxStandIn.passed`). */
  private passedOnBy(replyId: string): { reply?: string; held?: string }[] {
    if (!this.messages.get(replyId)?.passed_on) return [];
    return this.sentBy(replyId).flatMap((r) => (r.stand_in?.passed?.revision === r.revision ? [r.stand_in.passed] : []));
  }

  /** Answers held for a linked computer (the server's outbox): whether one can still be taken back, and doing so. */
  heldAnswers: { takeable(key: string): boolean; take(key: string): void } | null = null;

  /** This question's `stand_in` (a coordinator's own question asked in place of a worker's), or null for an ordinary one. */
  setStandIn(questionId: string, standIn: InboxStandIn | null): void {
    const record = this.questions.get(questionId);
    if (!record || record.kind === "action" || JSON.stringify(record.stand_in ?? null) === JSON.stringify(standIn)) return;
    this.appendQuestion({ ...record, stand_in: standIn }, this.stamp());
  }

  /** The worker's question it stands for ended elsewhere: this card reads as that one, and nothing is sent. */
  settleStandIn(questionId: string, settled: NonNullable<InboxStandIn["settled"]>, answer: QuestionAnswer | null, picker: InboxPicker): void {
    const record = this.questions.get(questionId);
    if (!record?.stand_in) return;
    const at = this.stamp();
    const stand_in = { ...record.stand_in, passed: null, settled };
    const revision = record.revision + 1;
    this.appendQuestion(settled.state === "answered" && answer ? { ...record, answer, revision, sent_revision: revision, sent_reply_id: null, picked_by: picker, picked_at: settled.at, stand_in } : { ...record, stand_in }, at);
  }

  /** The worker's question is open again: so is this card, with the person's own pick when the answer was theirs here. */
  reopenStandIn(questionId: string): void {
    const record = this.questions.get(questionId);
    if (!record?.stand_in) return;
    const { settled } = record.stand_in;
    const stand_in = { ...record.stand_in, passed: null, settled: null };
    const own = !settled && !record.answer?.skipped;
    const answered = settled ? settled.state === "answered" : true;
    this.appendQuestion(answered ? { ...record, revision: record.revision + 1, sent_revision: 0, sent_reply_id: null, ...(own ? {} : { answer: null, picked_by: null, picked_at: null }), stand_in } : { ...record, stand_in }, this.stamp());
  }

  /** Whether a reply sent answers or action item marks that stand on their cards now (each record's `sent_reply_id`). */
  carriesAnswers(messageId: string): boolean {
    for (const id of this.questionsByReply.get(messageId) ?? []) if (this.questions.get(id)?.sent_reply_id === messageId) return true;
    return false;
  }

  recordAgentRead(ids: Iterable<string>, reader: string | null): void {
    // The replies read, and each earlier reply whose answers one of them repeats (`repliesRepeatedBy`), each visited
    // and marked once.
    const queue = [...ids];
    const visited = new Set<string>();
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      if (visited.has(id)) continue;
      visited.add(id);
      const message: InboxStoredMessage | undefined = this.messages.get(id);
      if (message?.author.kind !== "person" || isInboxNote(message) || message.taken_back_at) continue;
      for (const earlier of this.repliesRepeatedBy(message)) if (!visited.has(earlier)) queue.push(earlier);
      const owner = reader !== null && this.isOwner(message, reader);
      const known = owner ? !!message.delivery || message.read_by_agent?.session === reader : !!message.read_by_agent || !!this.heldBy(message);
      const tag = reader === null || owner ? null : tagOf(message, reader);
      const tagged = reader !== null && tag?.wakes === true && !tag.delivery && !message.read_by_tagged?.includes(reader);
      if (known && !tagged) continue;
      const at = this.stamp();
      const next: InboxStoredMessage = { ...message, ...(known ? {} : { read_by_agent: { session: reader, at } }), ...(tagged ? { read_by_tagged: [...(message.read_by_tagged ?? []), reader] } : {}) };
      this.appendMessage(next, at);
    }
  }

  /** The questions `reply` sent, by the index: a read asks this of every reply in a long thread, so never from the thread. */
  private sentWith(reply: InboxMessage): InboxQuestionRecord[] {
    return [...(this.questionsByReply.get(reply.id) ?? [])].flatMap((id) => this.questions.get(id) ?? []).filter((r) => r.sent_reply_id === reply.id || this.sentBefore.get(r.id)?.has(reply.id));
  }

  /**
   * The earlier replies whose sent answers `reply`'s answers section repeats (a Send writes the answers already sent
   * on each message it answers on: `earlier`). Whoever reads or gets `reply` has those answers, so each such reply is
   * read too (`recordAgentRead`), and Take back is not offered on it. Read from the thread's records: a question
   * `reply` sent (`sentBefore` keeps that after a later Send), and on its message, every other answer an earlier
   * reply sent that still stood when `reply` was sent.
   */
  private repliesRepeatedBy(reply: InboxStoredMessage): string[] {
    if (reply.repeats) return [...new Set(Object.values(reply.repeats))];
    const seq = this.messageSeq.get(reply.id) ?? 0;
    const touched = this.inLogOrder(new Set(this.sentWith(reply).map((r) => r.message_id))).filter((m) => m.author.kind === "agent" && m.thread_id === reply.thread_id && !m.taken_back_at);
    const out = new Set<string>();
    for (const r of touched.flatMap((m) => this.questionRecords(m.id))) {
      const by = r.sent_reply_id;
      if (!by || by === reply.id || r.answer === null || (this.messageSeq.get(by) ?? 0) >= seq) continue;
      // Picked again before `reply` and not sent with it: `reply` left that answer out.
      if (r.revision !== r.sent_revision && (r.picked_at ?? "") < reply.created_at) continue;
      out.add(by);
    }
    return [...out];
  }

  /**
   * Whether `session` needs nothing more of this reply: it carries answers only, and each was repeated in a later reply
   * the session has, or answered again by a later one that an agent has (`changed` "reached") or that was only sent
   * ("sent"). Words, files, comments and action items are never repeated. The one rule for a wake (`pendingFor`), the
   * mark (`hiddenByMark`) and a move (`settledFor`).
   */
  private answersHad(reply: InboxMessage, session: string, changed: "reached" | "sent"): boolean {
    if (!isPersonAuthor(reply.author) || reply.own_words !== "" || hasTags(reply) || reply.sent_again_to === session) return false;
    if (reply.handoff || reply.launch || reply.plan_result || reply.review_verdict || reply.attachment_verdict || (reply.review_comments_of?.length ?? 0) > 0) return false;
    const sent = this.sentWith(reply);
    if (sent.length === 0) return false;
    // An answer's own file is named in the answers section by its path.
    if (reply.attachments?.some((file) => !reply.body.includes(file.path)) || inboxHeldReplyBody(reply.body) !== "") return false;
    const seq = this.messageSeq.get(reply.id) ?? 0;
    // Read from the questions of those messages alone: a wake's look asks this of every reply still waiting.
    const laterSendsOf = (record: InboxQuestionRecord): InboxStoredMessage[] =>
      [...new Set([record.sent_reply_id, ...(this.sentBefore.get(record.id)?.keys() ?? [])])].flatMap((id) => {
        const later = id === null ? null : this.messages.get(id);
        return later && !later.taken_back_at && (this.messageSeq.get(later.id) ?? 0) > seq ? [later] : [];
      });
    // In the agent's own queue: enough not to send the answer again, not enough to settle it (the queue can give it back).
    const onItsWay = (later: InboxMessage) => changed === "sent" && this.isFor(later, session) && !this.unsure(later.id, session) && this.mayHaveGone(later.id, session);
    const has = (later: InboxMessage) => later.delivery?.session === session || later.read_by_agent?.session === session || !!tagOf(later, session)?.delivery || onItsWay(later);
    return sent.every(
      (r) =>
        laterSendsOf(r).some((later) => changed === "sent" || this.heldBy(later) !== null) ||
        (r.kind !== "action" && this.questionRecords(r.message_id).some((other) => laterSendsOf(other).some((later) => later.repeats?.[r.id] === reply.id && has(later)))),
    );
  }

  /** What keeps a message from being taken back: an agent has it, or it is on its way in (T3 Code on a linked computer too). */
  private holderOf(message: InboxMessage): InboxHolder | null {
    const holder = this.heldBy(message) ?? this.handover.holder(message);
    if (holder) return holder;
    if (message.t3_queued) return { by: "handed", session: message.to?.session ?? null, host: message.to?.host ?? null };
    const tag = message.tags?.find((one) => one.t3_queued && !one.delivery);
    return tag ? { by: "handed", session: tag.session, host: tag.host } : null;
  }

  /** `its`: only the agent the message is for counts, not one it tags, for Remove on one still starting. */
  heldBy(message: InboxMessage, its = false): InboxHolder | null {
    if (message.delivery) return { by: "delivered", session: message.delivery.session, host: message.delivery.host };
    // For one session (a coordinator's words too): neither another agent's read nor the thread's mark, which that or a later message moves, says
    // that this one has them (`settledByMark`).
    const own = (its || message.coordinator_note) && message.to ? message.to : null;
    const read = message.read_by_agent;
    if (read && (!own || !read.session || read.session === own.session)) return { by: "read", session: read.session, host: null };
    const tag = message.tags?.find((t) => (t.delivery || t.read_at) && (!its || t.session === own?.session));
    if (tag) return { by: tag.delivery ? "delivered" : "read", session: tag.session, host: tag.host };
    if (own) return this.unsure(message.id, own.session) ? { by: "handed", session: own.session, host: own.host } : null;
    const root = this.messages.get(message.thread_id);
    if ((root?.agent_checked_seq ?? 0) >= (this.messageSeq.get(message.id) ?? 0)) return { by: "read", session: null, host: root?.agent_checked_by ?? null };
    return null;
  }

  /** A record the taken-back reply it names carried: unsent, naming the Send before that one again (take-back.ts). */
  private unsentByTakeBack(record: InboxQuestionRecord): InboxQuestionRecord {
    const live = (replyId: string) => {
      const reply = this.messages.get(replyId);
      return !!reply && !reply.taken_back_at;
    };
    return inboxUnsentRecord(record, inboxSentLinkBefore(this.sentBefore, record, live));
  }

  /**
   * The words in this reply the person typed, for a connection that can hand them over as their message: under a
   * question or in the box. Null when there are none (picks alone), when they stand in more than one place, or when
   * anything in them might be another's.
   */
  ownWordsOf(messageId: string): string | null {
    const m: InboxStoredMessage | undefined = this.messages.get(messageId);
    if (!m?.typed || !isPersonAuthor(m.author) || isInboxNote(m)) return null;
    const box = m.own_words ?? (m.started_by_person && m.thread_id === m.id ? withoutInboxSkillsBlock(m.body) : null);
    if (box === null) return null;
    if (m.coordinator_note || m.routed_by || m.nudge || m.skill_reaction || m.goal_key || m.reask?.length || m.plan_result || m.review_verdict || m.attachment_verdict || m.review_anchor || m.passed_on || this.carriesComments(m.id)) return null;
    const sent = this.sentBy(m.id);
    // A suggested answer accepted as it stood was written by the agent.
    const suggested = new Set(sent.map(({ parsed }) => parsed.suggested_text?.trim()));
    const answers = sent.flatMap(({ answer }) => (answer ? [answer.other, answer.text, answer.note] : []));
    const typed = [...answers, box].map((text) => text?.trim() ?? "").filter((text) => text !== "");
    const [words] = typed;
    // A quoted line may be an agent's; a leading / or ! is a command to a terminal agent.
    return !words || typed.length > 1 || suggested.has(words) || /^\s*>/m.test(words) || /^[/!]/.test(words) ? null : words;
  }

  /** Whether this reply sent review comments (annotations): they stay with it, so it is not taken back. */
  private carriesComments(messageId: string): boolean {
    for (const record of this.annotations.values()) if (record.sent_reply_id === messageId) return true;
    return false;
  }

  /** The blobs the store's messages use (attachments and guided reviews): the upload sweep keeps them. */
  usedBlobs(): Set<string> {
    return new Set(this.messageIndexes.blobs.keys());
  }

  /** How many files and guided reviews of the store's messages use this blob. */
  blobUses(sha256: string): number {
    return this.messageIndexes.blobs.count(sha256);
  }

  /** The messages carrying any of these attachment or inline image ids, in log order. */
  messagesCarrying(attachmentIds: Iterable<string>): InboxMessage[] {
    const ids = new Set<string>();
    for (const attachment of attachmentIds) for (const id of this.messageIndexes.attachments.get(attachment) ?? []) ids.add(id);
    return this.inLogOrder(ids);
  }

  /** Every thread an agent session of `host` wrote in, taken back or not. */
  threadsWrittenBy(host: string, session: string): ReadonlySet<string> {
    return this.messageIndexes.agentThreads.get(`${host}\0${session}`) ?? new Set();
  }

  // ──────────── New message (step 8) ────────────

  /**
   * The person's New message: their words in a thread, addressed to one agent
   * session (`to`), answering nothing. That session's connection is handed it
   * on its next poll (`pendingReplies`) and delivers it as a turn, like a
   * reply. Replaying the same idempotency key in the thread answers the
   * message it wrote, and writes nothing. Whether the session is live is the
   * server's check: `to` null means it is not, and only a replay answers.
   */
  sendNewMessage(
    threadId: string,
    input: {
      body: unknown;
      to: InboxAddressee | null;
      idempotency_key: unknown;
      /** Where the person wrote it (`InboxMessage.sent_from`); absent from this computer. */
      sent_from?: InboxSentFrom | null;
    },
  ): { message: InboxMessage; replayed: boolean } {
    const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Send.", { field: "idempotency_key" });
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    for (const message of this.threadMessages(threadId)) {
      if (isPersonAuthor(message.author) && message.to && message.idempotency_key === key) return { message, replayed: true };
    }
    if (!input.to) {
      throw new InboxError("session_not_live", "That session is not live any more: the message was not sent. Press New message again to pick a live one.");
    }
    if (root.resolved_at !== null) throw new InboxError("thread_resolved", "This thread is resolved; reopen it to write in it.");
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body) throw new InboxError("validation_error", "body: write a message.", { field: "body" });
    const at = this.stamp();
    const message: InboxMessage = {
      id: inboxId("msg"),
      project_id: root.project_id,
      thread_id: threadId,
      reply_to: null,
      author: { kind: "person" },
      subject: null,
      body,
      created_at: at,
      resolved_at: null,
      idempotency_key: key,
      to: { host: input.to.host, session: input.to.session },
      ...(input.sent_from ? { sent_from: input.sent_from } : {}),
    };
    this.appendMessage(message, at);
    this.endSnooze(threadId);
    this.tagThreadCards(threadId, message.body);
    return { message, replayed: false };
  }
  // ──────────── Tidy ────────────

  /**
   * The person's Tidy for one session (owner-approved design, 2026-10-28):
   * one Inbox note per thread, addressed to the session (`to`), the first
   * carrying its wake (`tidy.wake`, the only one `pendingReplies` hands
   * out). They are Inbox notes, so no row moves. The same `idempotency_key`
   * for the same session answers the notes it wrote and writes nothing.
   * Whether the session may be asked is the server's check.
   */
  sendTidy(input: { run: string; to: InboxAddressee; threadIds: readonly string[]; body: string; idempotency_key: string }): { notes: InboxMessage[]; replayed: boolean } {
    const key = input.idempotency_key.trim();
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Tidy.", { field: "idempotency_key" });
    const done = this.tidyNotes().filter((m) => m.idempotency_key === key && m.to?.session === input.to.session);
    if (done.length > 0) return { notes: done, replayed: true };
    const notes: InboxMessage[] = [];
    for (const threadId of new Set(input.threadIds)) {
      const root = this.messages.get(threadId);
      if (!root || root.thread_id !== threadId) continue;
      const at = this.stamp();
      const note: InboxMessage = {
        id: inboxId("msg"),
        project_id: root.project_id,
        thread_id: threadId,
        reply_to: null,
        author: { kind: "person" },
        subject: null,
        body: input.body,
        created_at: at,
        resolved_at: null,
        idempotency_key: key,
        to: { host: input.to.host, session: input.to.session },
        tidy: { id: input.run, wake: notes.length === 0 },
      };
      this.appendMessage(note, at);
      notes.push(note);
    }
    return { notes, replayed: false };
  }

  /** Same oldest eligible wake as pendingReplies, without visiting unrelated message history. */
  pendingTidyWake(session: string): InboxMessage | undefined {
    if (this.beingStopped(session)) return undefined;
    let oldest: InboxMessage | undefined;
    for (const id of this.tidyWakes) {
      const note = this.messages.get(id)!;
      if (!isPersonAuthor(note.author) || !this.pendingFor(note, session, {})) continue;
      if (!oldest || this.messageSeq.get(id)! < this.messageSeq.get(oldest.id)!) oldest = note;
    }
    return oldest;
  }

  /** Every Tidy note, oldest first. */
  tidyNotes(): InboxMessage[] {
    return this.inLogOrder(this.messageIndexes.tidy);
  }

  // ──────────── Compose: a thread the person starts with a live agent ────────────

  /**
   * The person starts a thread, addressed to one live agent session (`to`):
   * a root person message (`started_by_person`, `reply_to` null) whose
   * subject is derived from the body. No send joins it by default
   * (routing indexes agent roots only), and the agent's answer lands in it by
   * `reply_to`. The session is handed it on its next poll (`pendingReplies`,
   * `isFor` by `to`) and only its delivery settles it. Replaying the same
   * idempotency key answers the thread it wrote and writes nothing; the same
   * key with another body is `idempotency_key_reused`. Whether the session is
   * live is the server's check: `to` null means it is not, and only a replay
   * answers. Question blocks in the body are the person's text: no question
   * records are written.
   */
  startPersonThread(input: {
    project_id: string;
    body: unknown;
    to: InboxAddressee | null;
    idempotency_key: unknown;
    attachments?: InboxAttachment[];
    /** The thread's name (its chip), when the person gave one: checked by the thread-name rules; an agent never replaces it. */
    thread_name?: unknown;
    /**
     * `true` when `thread_name` is compose's suggestion the person left as it
     * was: best effort, so a name that is not valid or another open thread
     * already has is dropped (no refusal), and the first agent that may name
     * the thread replaces it.
     */
    thread_name_auto?: unknown;
    /**
     * `true` with `thread_name_auto` (New review's box): a suggestion another open thread already has is numbered,
     * "Review web-app: uncommitted on main (2)", rather than dropped, so a second review of the same changes is named.
     */
    thread_name_numbered?: unknown;
    /**
     * Compose's Board chip was on (approval "inbox-compose-board-chip"): the
     * root carries `board_request`, and what the agent receives for it asks it
     * to track the work on the Board. Only `true` sets it; a replay keeps the
     * first Send's.
     */
    board_request?: unknown;
    /**
     * Sent from Settings -> Decision data's Ask: the root carries `decision_ask`, and what the agent receives for it
     * says how to answer. Only `true` sets it; a replay keeps the first Send's.
     */
    decision_ask?: unknown;
    /** Sent from Settings → Rows' ask box: the root carries `rows_ask`, and what the agent receives for it carries the Rows instructions. */
    rows_ask?: unknown;
    /** The Inbox the window shows as it is sent (`placeNewThread` picks one when none is named). */
    inbox?: unknown;
    /** "": a coordinator started with no goal (server inbox-compose.ts): the body is the Inbox's, for its agent only. Never from a request's body. */
    own_words?: "";
    /**
     * New message's other agents (Swarm; the server resolved them as a reply's tags): one message, handed to `to` and
     * to each of these, each with its own delivery, as a reply's tags are. `to`'s own session is never one of them.
     */
    tags?: InboxTag[];
    /** `to`'s own session, picked with `@` too (`InboxMessage.recipient_tag`). */
    recipient_tag?: unknown;
    /** Launch: the agent the Inbox starts for this thread (the server's record; `to` is then its placeholder). */
    launch?: InboxLaunchRecord;
    review_live?: InboxReviewLive;
    review_anchor?: InboxReviewAnchor;
    review_batch?: InboxReviewBatch;
    /** Where the person wrote it (`InboxMessage.sent_from`); absent from this computer. */
    sent_from?: InboxSentFrom | null;
    /** A coordinator started it (server inbox-coordinator-run.ts): never from a request's body. */
    coordinator_note?: InboxMessage["coordinator_note"];
    /** The Inbox assistant placed it (server inbox-assistant-router.ts): never from a request's body. */
    routed_by?: InboxMessage["routed_by"];
    /** Typed in a window (`InboxReplyInput.typed`): never from a request's body. */
    typed?: true;
  }): { message: InboxMessage; replayed: boolean } {
    const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Send.", { field: "idempotency_key" });
    const body = typeof input.body === "string" ? input.body.trim() : "";
    const auto = input.thread_name_auto === true;
    let threadName = this.sentThreadName(input.thread_name, auto);
    for (const message of this.keyed(key)) {
      if (!message.started_by_person) continue;
      // A retry is the same Send: the same body and the same name the person typed (compose's suggestion is the body's
      // own). After a rename the root no longer holds the Send's name, so only the body is compared.
      const typed = message.named_by?.kind === "person" ? message.thread_name : null;
      if (message.body !== body || (!renamedSince(message) && typed !== (auto ? null : threadName))) {
        // The thread rides the refusal: a Send keyed for one thing (Side's Debug, one per thread) opens the one it made.
        throw new InboxError("idempotency_key_reused", "This idempotency_key was already used for a different message.", { message_id: message.id, thread_id: message.thread_id });
      }
      return { message, replayed: true };
    }
    if (!input.to) {
      throw new InboxError("session_not_live", "That session is not live any more: nothing was sent. Pick a live session, or keep it as a draft.");
    }
    // Words or files: a message of attached files alone (a long paste) is the person's too, as a reply of files is.
    if (!body && !(input.attachments && input.attachments.length > 0)) throw new InboxError("validation_error", "body: write a message.", { field: "body" });
    if (!this.projectsById.has(input.project_id)) throw new InboxError("project_not_found", `No project ${input.project_id}.`);
    threadName = this.freeThreadName(input.project_id, threadName, auto, input.thread_name_numbered === true);
    const inbox = this.inboxes.asked(input.inbox);
    const at = this.stamp();
    const id = inboxId("msg");
    if (inbox) this.inboxes.startIn(id, inbox);
    const message: InboxMessage = {
      id,
      project_id: input.project_id,
      thread_id: id,
      reply_to: null,
      author: { kind: "person" },
      subject: input.own_words === "" ? threadName ?? "Coordinator" : derivePersonThreadSubject(body, { files: (input.attachments ?? []).map((attachment) => attachment.name) }),
      subject_question: null,
      body,
      created_at: at,
      resolved_at: null,
      idempotency_key: key,
      to: { host: input.to.host, session: input.to.session },
      started_by_person: true,
      ...(input.board_request === true ? { board_request: true as const } : {}),
      ...(input.decision_ask === true ? { decision_ask: true as const } : {}),
      ...(input.rows_ask === true ? { rows_ask: true as const } : {}),
      ...(input.own_words === "" ? { own_words: "" } : {}),
      ...(input.typed === true ? { typed: true as const } : {}),
      ...newMessageTags(input.tags, input.to.session),
      ...recipientTagOf([input.recipient_tag], [input.to]),
      ...(input.launch ? { launch: input.launch } : {}),
      ...(input.review_live ? { review_live: input.review_live } : {}),
      ...(input.review_anchor ? { review_anchor: input.review_anchor } : {}),
      ...(input.review_batch ? { review_batch: input.review_batch } : {}),
      ...(input.sent_from ? { sent_from: input.sent_from } : {}),
      ...(input.coordinator_note ? { coordinator_note: input.coordinator_note } : {}),
      ...(input.routed_by ? { routed_by: input.routed_by } : {}),
      ...(threadName ? { thread_name: threadName, named_by: { kind: auto ? ("auto" as const) : ("person" as const), at } } : {}),
      ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments.map((attachment) => ({ ...attachment, sent_at: at })) } : {}),
    };
    this.appendMessage(message, at);
    return { message, replayed: false };
  }

  /** A Send's thread name, or null for none. A suggestion (`auto`) that is not a valid name is dropped; a typed one is refused. */
  private sentThreadName(name: unknown, auto: boolean): string | null {
    if (name === undefined || name === null || (typeof name === "string" && name.trim() === "")) return null;
    const checked = checkInboxThreadName(name);
    if (checked.ok) return checked.name;
    if (!auto) throw new InboxError("validation_error", `thread_name: ${checked.message}`, { field: "thread_name" });
    return null;
  }

  /**
   * The name a thread would get in this project: a suggestion another open thread has is dropped, or with `numbered`
   * given the first free " (2)", " (3)"…; a typed one is refused.
   */
  private freeThreadName(projectId: string, name: string | null, auto: boolean, numbered = false): string | null {
    if (!name || !this.threadNameTaken(projectId, name, null, true)) return name;
    if (auto && numbered) return this.numberedThreadName(projectId, name);
    if (auto) return null;
    // The thread that has it rides the refusal (`thread_id`), so compose can offer to send there instead; none when
    // more than one has it (an agent's name and a compose name may both be open): there is no one "that thread".
    const holders = this.openThreadsNamed(projectId, name, null, true);
    throw new InboxError("thread_name_taken", `Another open thread in this project is already named "${name}". Pick another name, or leave it empty.`, {
      field: "thread_name",
      ...(holders.length === 1 ? { thread_id: holders[0] } : {}),
    });
  }

  /** `name (n)` for the first n from 2 no open thread in the project has, cut to fit the name limit; null past 99. */
  private numberedThreadName(projectId: string, name: string): string | null {
    for (let n = 2; n < 100; n++) {
      const suffix = ` (${n})`;
      const base = [...name].slice(0, INBOX_THREAD_NAME_MAX - suffix.length).join("").trimEnd();
      const checked = checkInboxThreadName(`${base}${suffix}`);
      if (checked.ok && !this.threadNameTaken(projectId, checked.name, null, true)) return checked.name;
    }
    return null;
  }

  /** What `startPersonThread` would refuse about a thread's name, with nothing written: for a Send with work to do before the write. */
  checkPersonThreadName(input: { project_id: string; thread_name?: unknown; thread_name_auto?: unknown; thread_name_numbered?: unknown }): void {
    const auto = input.thread_name_auto === true;
    this.freeThreadName(input.project_id, this.sentThreadName(input.thread_name, auto), auto, input.thread_name_numbered === true);
  }

  /** The thread the person started with this idempotency key, for a replayed Send. */
  reviewLiveThread(projectId: string, key: string): InboxMessage | null {
    let found: InboxMessage | null = null;
    for (const message of this.inLogOrder(this.messageIndexes.reviewLive.get(key) ?? [])) {
      if (message.project_id !== projectId || message.thread_id !== message.id || message.review_live?.key !== key) continue;
      if (message.resolved_at) continue;
      if (!found || message.created_at > found.created_at) found = message;
    }
    return found;
  }

  reviewAnchorAbove(message: InboxMessage): InboxReviewAnchor | null {
    let at = message.reply_to ? this.messages.get(message.reply_to) : undefined;
    for (let hops = 0; at && hops < 200; hops++) {
      if (at.review_anchor) return at.review_anchor;
      if (at.review_batch?.lead) return null;
      at = at.reply_to ? this.messages.get(at.reply_to) : undefined;
    }
    return null;
  }

  reviewBatchOf(message: InboxMessage): InboxMessage[] {
    const batch = message.review_batch;
    if (!batch?.lead) return [];
    return this.threadMessages(message.thread_id).filter((m) => m.review_batch?.id === batch.id && !m.review_batch.lead && m.review_anchor);
  }

  setReviewResolved(messageId: string, resolved: boolean): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message || !message.review_anchor) throw new InboxError("message_not_found", `No review comment ${messageId}.`);
    if (!!message.review_resolved === resolved) return message;
    const at = this.stamp();
    const next: InboxMessage = { ...message, review_resolved: resolved ? { at } : null };
    this.appendMessage(next, at);
    return next;
  }

  personThreadByKey(key: string): InboxMessage | null {
    for (const message of this.keyed(key)) if (message.started_by_person) return message;
    return null;
  }

  /**
   * "Send to another session": the person re-addresses a message of theirs
   * that no session has taken yet (a thread they started, a New message, or
   * a reply sent to another session) because the session it was for ended.
   * The same message, a new snapshot with the new `to` (the last line wins).
   * Refused once delivered (`already_delivered`); `to` null means the chosen
   * session is not live (`session_not_live`). The same session writes nothing.
   *
   * `targetLive`: the server read that the session it waits on is still there, so it stays on its way
   * (`session_still_live`). `askerEnded`: the session the reply answers has ended (only a waking session can be known to);
   * a plain reply moves only then. `tookOver`: the moved reply takes the thread (`took_over`, the server's `takesOver`). A plain reply a read already
   * settled, or a session that already took it through a tag, is refused as taken. What was saved earlier for the same
   * session goes with it, so none stays owed there with no line saying so. A move is a new delivery for the session it
   * reaches: an old claim on it does not stand. `claimAbandoned` (the server's stuck reading): an earlier one its
   * session claimed and may still deliver (a claim it did not abandon) stays, so it never arrives twice. So does one the
   * Inbox's own wake sent or may have sent (`mayHaveGone`), and one its agent has on another computer (`stays`).
   */
  readdressMessage(
    messageId: string,
    to: InboxAddressee | null,
    options: { targetLive?: boolean; askerEnded?: boolean; tookOver?: boolean; sessionName?: string | null; claimAbandoned?: (session: string, id: string) => boolean; stays?: ReadonlySet<string> } = {},
  ): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const notAddressed = () => new InboxError("not_addressed", "Only a message you addressed to an agent session can be sent to another one.");
    if (!isPersonAuthor(message.author) || isInboxNote(message)) throw notAddressed();
    if (message.taken_back_at) throw takenBackError();
    if (message.passed_on) throw notAddressed();
    if (message.delivery) throw new InboxError("already_delivered", "That session already took this message.", { delivery: message.delivery });
    const taken = () => new InboxError("already_delivered", "That session already took this message.");
    const checkedSeq = this.messages.get(message.thread_id)?.agent_checked_seq ?? 0;
    if (!message.to && checkedSeq >= (this.messageSeq.get(message.id) ?? 0)) throw taken();
    if (this.isResolved(message.thread_id)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    if (!to) throw new InboxError("session_not_live", "That session is not live any more: nothing was changed. Pick another live session.");
    // Through a tag: a notice it was handed away with is not the reply, and a tag it has not taken yet cannot deliver twice.
    const tookIt = (m: InboxMessage) => {
      const tag = tagOf(m, to.session);
      return !!tag?.delivery && !tag.handed_away;
    };
    if (tookIt(message)) throw taken();
    if (message.to && message.to.session === to.session && message.to.host === to.host) return message;
    if (options.targetLive) throw new InboxError("session_still_live", "That session is still running, so it still gets this. Nothing was changed.");
    if (!message.to && !options.askerEnded) throw notAddressed();
    const at = this.stamp();
    // Moved to another session: an earlier mark (the person's Send now or the Inbox's own) belonged to the
    // old one, so it neither goes in at once nor stays blocked from going in by itself; its wait starts again.
    const moved = (m: InboxMessage): InboxMessage => {
      // No old claim on it stands, the Claude Code mod's included (its claims are per session, under its own folder).
      for (const claim of inboxClaimDirs(this.dir, m.id, to.session)) {
        try {
          rmSync(claim, { recursive: true, force: true });
        } catch {
          // A leftover claim: that session reports the reply instead of delivering it.
        }
      }
      // It is that session's own now, not also a tag of it. A Resume of the ended session not taken yet goes: the
      // resume, starting or failed, never delivers it there.
      const { tags: allTags, launch, ...rest } = m;
      const tags = (allTags ?? []).filter((t) => t.session !== to.session);
      return {
        ...rest,
        ...(launch && !inboxSavedResume(launch) ? { launch } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        to: { host: to.host, session: to.session },
        deliver_now_at: null,
        deliver_now_by: null,
        wait_started_at: null,
        ...(options.tookOver ? { took_over: true } : {}),
        // A hand-off's new owner is not this session: back with the former owner it is taken back, else no old label stands.
        ...(m.handoff && !m.handoff.undone_at
          ? { handoff: m.handoff.from?.session === to.session ? { ...m.handoff, undone_at: at } : { ...m.handoff, label: null } }
          : {}),
      };
    };
    const owedTo = (m: InboxMessage): string | null => {
      if (m.to) return m.to.session;
      const asked = m.reply_to ? this.messages.get(m.reply_to) : undefined;
      return asked?.author.kind === "agent" ? (asked.author.session ?? null) : null;
    };
    const from = owedTo(message);
    for (const earlier of this.threadMessages(message.thread_id)) {
      if (earlier.id === message.id) break;
      if (!isPersonAuthor(earlier.author) || earlier.delivery || earlier.passed_on || isInboxNote(earlier) || earlier.tidy) continue;
      if (!from || owedTo(earlier) !== from || tookIt(earlier)) continue;
      if (this.settledFor(earlier, from) || this.mayHaveGone(earlier.id, from) || options.stays?.has(earlier.id)) continue;
      const abandoned = options.claimAbandoned;
      if (abandoned && inboxClaimDirs(this.dir, earlier.id, from).some((dir) => existsSync(dir)) && !abandoned(from, earlier.id)) continue;
      this.appendMessage(moved(earlier), at, options.sessionName ?? null);
    }
    const waiting = options.tookOver ? this.coordinatorSwitchWaiting(message.thread_id) : null;
    if (waiting && waiting.to?.session !== to.session) this.switchesOvertaken.add(waiting.id);
    const next = moved(message);
    this.appendMessage(next, at, options.sessionName ?? null);
    return next;
  }

  /**
   * Try again on a launched session's turn that ended in an error: the person's message that session took goes to
   * it once more, as a new delivery (no `delivery`, no old mark or claim on it, the Claude Code mod's included), and
   * waits for it as it did before it went in. Only a message of the person's that `session` itself took.
   */
  sendAgain(messageId: string, session: string, limitWaitId?: string): InboxMessage {
    const message = this.messages.get(messageId);
    const pause = message && this.messages.get(message.thread_id)?.launch?.limit_pause;
    const ownTell = message?.coordinator_note?.kind === "tell" && pause?.phase === "sending" && pause.id === limitWaitId && pause.session === session && pause.items.some(item => item.id === messageId && item.at === message.delivery?.at);
    if (!message || !isPersonAuthor(message.author) || (isInboxNote(message) && !ownTell) || message.delivery?.session !== session) {
      throw new InboxError("message_not_found", `No message ${messageId} that session took.`);
    }
    for (const claim of inboxClaimDirs(this.dir, message.id, session)) {
      try {
        rmSync(claim, { recursive: true, force: true });
      } catch {
        // A leftover claim: that session reports the message instead of delivering it.
      }
    }
    const at = this.stamp();
    const { delivery: _delivered, ...rest } = message;
    const again: InboxMessage = { ...rest, sent_again_to: session, deliver_now_at: null, deliver_now_by: null, wait_started_at: null };
    this.appendMessage(again, at);
    return again;
  }

  /**
   * Try again on an item `session` waits for that Claude Code took and never ran (`no_turn` in its claim): its claims
   * are removed (`claimants`: every session its conversation went on under), so it goes in there as a new one.
   */
  sendNotRun(messageId: string, session: string, claimants: readonly string[]): void {
    const message = this.messages.get(messageId);
    const tag = message && !this.isOwner(message, session) ? tagOf(message, session) : null;
    if (!message || message.taken_back_at || (tag ? tag.delivery : message.delivery || !this.isOwner(message, session))) return;
    for (const one of claimants) for (const claim of inboxClaimDirs(this.dir, message.id, one)) rmSync(claim, { recursive: true, force: true });
    const waits = { deliver_now_at: null, deliver_now_by: null, wait_started_at: null };
    const at = this.stamp();
    this.appendMessage(tag ? { ...message, tags: message.tags!.map((t) => (t.session === session ? { ...withoutT3Held(t), ...waits } : t)) } : { ...withoutT3Held(message), ...waits }, at);
  }

  /** Whether a message of this session came through a waking connection: only such a session can be called ended. */
  hasWakingMessage(session: string): boolean {
    return this.wakingSessions.has(session);
  }

  /**
   * Launch: the host answered for the agent started for this root. Started:
   * the root moves from its placeholder to the real session (`to`, no
   * liveness check: the session polls a moment later) and records the host's
   * own id; an earlier error is cleared. Failed (or Try again clearing it):
   * `launch.error`; the root keeps its placeholder, so the window shows Not
   * delivered. Deleted: `launch.deleted_at` (no run line, no respawn). One
   * snapshot each.
   */
  settleLaunch(
    messageId: string,
    outcome:
      | { to: InboxAddressee; session_ref: string; delivered?: boolean; rebind?: true; lost?: true; rex?: InboxLaunchRecord["rex"]; t3?: InboxLaunchRecord["t3"]; orca?: InboxLaunchRecord["orca"]; inner?: InboxLaunchInner; not_full?: true }
      | { error: InboxLaunchError | null; rex?: InboxLaunchRecord["rex"]; t3?: InboxLaunchRecord["t3"]; orca?: InboxLaunchRecord["orca"] }
      | { deleted_at: string }
      | { ending_at: string }
      | { deleted_at: null; error: InboxLaunchError | null; stop_failed?: true; ended?: true }
      | { also_folders: string[] }
      | { skip_rm_prompts: boolean }
      | { clone: InboxLaunchClone; made_inode?: string | null }
      | { limit_pause: InboxLaunchRecord["limit_pause"] | null; resumed?: InboxLaunchRecord["limit_resumed"] }
      | { stopped: { at: string; by: "person" | "coordinator" | "command"; held_reply: string | null } | null },
  ): InboxMessage {
    const message = this.messages.get(messageId);
    if (!message?.launch) throw new InboxError("message_not_found", `No launched thread ${messageId}.`);
    if ("to" in outcome) return this.settleLaunchStarted(message, outcome);
    // A start called off for a take-back that did not happen: its line is back.
    // `ended`: its session is gone, so there is none to stop, and Try again starts a new one.
    if ("deleted_at" in outcome && outcome.deleted_at === null) {
      const { deleted_at: _deleted, ending_at: _ending, stop_failed: _failed, ...launch } = message.launch;
      const next: InboxMessage = { ...message, launch: { ...launch, error: outcome.error, ...(outcome.ended ? { session_ref: null } : {}), ...(outcome.stop_failed ? { stop_failed: true } : {}) } };
      this.appendMessage(next, this.stamp());
      return next;
    }
    if ("ending_at" in outcome) {
      const next: InboxMessage = { ...message, launch: { ...message.launch, ending_at: outcome.ending_at } };
      this.appendMessage(next, this.stamp());
      return next;
    }
    if ("also_folders" in outcome) {
      const next: InboxMessage = { ...message, launch: { ...message.launch, also_folders: outcome.also_folders } };
      this.appendMessage(next, this.stamp());
      return next;
    }
    if ("skip_rm_prompts" in outcome) {
      const { skip_rm_prompts: _was, ...launch } = message.launch;
      const next: InboxMessage = { ...message, launch: outcome.skip_rm_prompts ? { ...launch, skip_rm_prompts: true } : launch };
      this.appendMessage(next, this.stamp());
      return next;
    }
    // A Stop (the person's or a coordinator's), kept over a restart (or cleared once the session starts again).
    if ("limit_pause" in outcome) {
      const launch = { ...message.launch };
      delete launch.limit_pause;
      if (outcome.limit_pause) launch.limit_pause = outcome.limit_pause;
      if (outcome.resumed) launch.limit_resumed = outcome.resumed;
      const next = { ...message, launch };
      this.appendMessage(next, this.stamp());
      return next;
    }
    if ("stopped" in outcome) {
      const { stopped_by_person_at: _at, stopped_by_coordinator_at: _byCoordinator, stopped_by_command: _byCommand, held_reply: _held, ...was } = message.launch;
      const { stop_failed: _failed, ...rest } = was;
      const stop = outcome.stopped;
      if (stop && rest.limit_pause) rest.limit_pause = { ...rest.limit_pause, phase: "cancelled" };
      const at = stop ? (stop.by === "person" ? { stopped_by_person_at: stop.at } : { stopped_by_coordinator_at: stop.at, ...(stop.by === "command" ? { stopped_by_command: true as const } : {}) }) : null;
      const next: InboxMessage = { ...message, launch: stop ? { ...rest, ...at, ...(stop.held_reply ? { held_reply: stop.held_reply } : {}) } : rest };
      this.appendMessage(next, this.stamp());
      return next;
    }
    // A clone's folder: a new identity when the Inbox made it again, or none (`null`) once it is gone or no longer
    // the Inbox's, so a later Cancel never removes a folder made at that path since.
    const { made_folder: _madeFolder, made_inode: _madeInode, ...unmade } = message.launch;
    const { ending_at: _ending, ...kept } = message.launch;
    const next: InboxMessage =
      "clone" in outcome
        ? { ...message, launch: { ...(outcome.made_inode === null ? unmade : message.launch), clone: outcome.clone, ...(outcome.made_inode ? { made_folder: true as const, made_inode: outcome.made_inode } : {}) } }
        : "error" in outcome
          ? { ...message, launch: { ...message.launch, error: outcome.error, ...withPicks(message.launch, outcome) } }
          : { ...message, launch: { ...kept, deleted_at: outcome.deleted_at } };
    this.appendMessage(next, this.stamp());
    return next;
  }

  /**
   * Started: the root moves from its placeholder to the real session. `delivered`: the start put the root in as the
   * session's first turn (T3 Code), so the same snapshot records it delivered: no wake ever sees it addressed to the
   * session and undelivered, even if the Inbox stops right after. What was written while it started (the person's
   * replies, a coordinator's tells) is addressed to the placeholder, which no session polls: it moves too, undelivered.
   */
  private settleLaunchStarted(message: InboxMessage, outcome: { to: InboxAddressee; session_ref: string; delivered?: boolean; rebind?: true; lost?: true; rex?: InboxLaunchRecord["rex"]; t3?: InboxLaunchRecord["t3"]; orca?: InboxLaunchRecord["orca"]; inner?: InboxLaunchInner; not_full?: true }): InboxMessage {
    const placeholder = message.to?.session ?? null;
    const at = this.stamp();
    const to = { host: outcome.to.host, session: outcome.to.session };
    const delivered = outcome.delivered === true && !message.delivery;
    const kept = delivered ? this.withSwitch(message, at, outcome.to.session) : message;
    // A limit the lost one waited for is over: what it refused waits as any message does, and is told whole.
    // `not_full`: the agent refused full permissions and runs without them.
    const { full_permissions: _full, ...notFull } = message.launch!;
    const { limit_pause: _paused, ...begun } = outcome.not_full ? notFull : message.launch!;
    const next: InboxMessage = {
      ...kept,
      to,
      // Started in T3 Code: what T3 runs it on (`inner`). Fell back to the background: why (`t3`).
      launch: { ...(outcome.lost ? begun : outcome.not_full ? notFull : message.launch!), session: outcome.to.session, session_ref: outcome.session_ref, error: null, ...(outcome.lost ? { lost_sessions: [...(message.launch!.lost_sessions ?? []), inboxLaunchedSession(message)!] } : {}), ...withPicks(message.launch!, outcome), ...(outcome.inner ? { inner: outcome.inner } : {}) },
      ...(delivered ? { delivery: { state: "delivered" as const, host: outcome.to.host, session: outcome.to.session, at } } : {}),
    };
    this.moveAgentName(message, outcome.to.session, outcome.lost === true);
    this.appendMessage(next, at);
    if (delivered) this.markAgentChecked(message.thread_id, this.messageSeq.get(message.id) ?? 0, at, outcome.to.session);
    if (next.handoff && !message.handoff) this.moveUnreadTo(next, next.handoff.from?.session ?? null);
    // `rebind` (an Orca chat's Claude Code session reached the Inbox): what the person wrote to the launch's placeholder
    // or to the chat's Orca id goes to that session too. Never what another connection holds now.
    const from = outcome.rebind === true ? new Set([placeholder, `launch:${message.launch!.id}`].filter((s): s is string => !!s && s !== outcome.to.session)) : placeholder?.startsWith("launch:") && placeholder !== outcome.to.session ? new Set([placeholder]) : null;
    if (from) {
      this.cardsToStarted(from, to);
      for (const later of this.threadMessages(message.thread_id)) {
        if (later.id === message.id || !isPersonAuthor(later.author) || later.delivery || later.launch) continue;
        if (!later.to || !from.has(later.to.session)) continue;
        if (this.handover.handedTo(later.to.session).includes(later.id)) continue;
        this.appendMessage({ ...later, to }, this.stamp());
      }
    }
    if (outcome.lost) {
      this.cardsToStarted(new Set(next.launch!.lost_sessions), to);
      this.moveFromLost(next.id);
    }
    return next;
  }

  /** The session a start got, or the one in a lost one's place, has the name of the agent it is. */
  private moveAgentName(message: InboxMessage, to: string, lost: boolean): void {
    const kept = this.messages.get(message.thread_id)?.agent_names;
    if (!kept) return;
    const from = [message.to?.session, `launch:${message.launch!.id}`, inboxLaunchedSession(message)].find((session) => !!session && session !== to && kept.some((one) => one.session === session));
    if (from) this.writeAgentNames(message.thread_id, agentNameMoved(kept, from, to, lost && !from.startsWith("launch:")));
  }

  /**
   * What waits for a session whose conversation was lost goes to the one in its place, in order: in its launch's thread
   * and in any other, also where it was only tagged. Also what comes for the old one later: an answer to what it wrote.
   * The last of the person's own words takes a thread the old one had along (`took_over`), so their next reply goes to
   * the new session at once.
   */
  moveFromLost(messageId: string): void {
    const root = this.messages.get(messageId);
    const lost = root?.launch?.lost_sessions;
    if (!root?.to || !lost || root.launch!.session !== root.to.session) return;
    const to = { host: root.to.host, session: root.to.session };
    for (const session of lost) {
      const waiting = this.pendingReplies(session).filter((m) => m.id !== root.id && isPersonAuthor(m.author) && !this.ghostParents.has(m.thread_id) && !(m.launch && this.isOwner(m, session)) && !m.moved_note && m.ship_note?.kind !== "stop" && m.ship_note?.kind !== "done" && m.coordinator_note?.kind !== "switch" && !this.unsure(m.id, session));
      const byThread = new Map<string, InboxMessage[]>();
      for (const message of waiting) byThread.set(message.thread_id, [...(byThread.get(message.thread_id) ?? []), message]);
      for (const [thread, list] of byThread) {
        // Never from an agent the person gave the thread to since.
        const last = this.threadOwner(thread)?.session === session ? list.findLast((m) => !isInboxNote(m) && m.id !== thread && this.isOwner(m, session)) : null;
        for (const message of list) {
          // On its way to the old one: that fails, and this is asked again. Nothing after it goes first.
          if (this.mayHaveGone(message.id, session)) break;
          if (!this.isOwner(message, session)) {
            this.moveTag(message, session, to);
            continue;
          }
          this.appendMessage({ ...message, to, ...(message === last ? { took_over: true } : {}) }, this.stamp());
        }
      }
    }
  }

  /** The session in place of `session`, whose conversation was lost; null for any other. */
  sessionInPlaceOf(session: string): string | null {
    if (this.lostSessions?.at !== this.launchesSeq) {
      const now = new Map<string, string>();
      for (const { launch } of this.launchedRoots()) if (launch?.session && !launch.deleted_at) for (const lost of launch.lost_sessions ?? []) now.set(lost, launch.session);
      this.lostSessions = { at: this.launchesSeq, now };
    }
    return this.lostSessions.now.get(session) ?? null;
  }

  /** A waiting tag of a lost session is the new one's; one that has the message anyway is not tagged twice. */
  private moveTag(message: InboxMessage, from: string, to: { host: string | null; session: string }): void {
    const has = this.isOwner(message, to.session) || !!tagOf(message, to.session);
    const tags = message.tags!.flatMap((t) => (t.session !== from ? [t] : has || t.handed_away ? [] : [{ ...t, ...to, deliver_now_at: null, deliver_now_by: null, wait_started_at: null }]));
    const { tags: _tags, ...rest } = message;
    this.appendMessage({ ...rest, ...(tags.length > 0 ? { tags } : {}) }, this.stamp());
  }

  /**
   * The saved line's Resume (packages/server/inbox-resume-saved.ts): a person's reply saved for a session that ended
   * takes the launch that resumes that session as itself (`adopted_session`). Its `to` stays as it was (none), so it is
   * still that session's to deliver, once, whenever it polls; the start settles it as any launch's (`settleLaunch`).
   * Null when the reply is no longer only saved: moved, taken back, delivered, or already resuming.
   */
  resumeSavedLaunch(messageId: string, launch: InboxLaunchRecord): InboxMessage | null {
    const message = this.messages.get(messageId);
    // Checked as it is written: moved, taken back, delivered or resumed meanwhile, nothing is written (null).
    if (!message || !isPersonAuthor(message.author) || message.launch || message.to || message.delivery || message.taken_back_at) return null;
    const next: InboxMessage = { ...message, launch };
    this.appendMessage(next, this.stamp());
    return next;
  }

  /** Changes whenever `launchedRoots` or `scheduledRunLaunches` would read differently: a reader may keep what it read until then. */
  launchesVersion(): number {
    return this.launchesSeq;
  }

  /** The launched messages, in log order (any project, archived included): threads' roots, and replies that started a new session. */
  launchedRoots(): InboxMessage[] {
    return [...this.launches().roots];
  }

  /** Take back is ending this session's agent (`ending_at`): it is handed nothing, from any thread, until the stop
   * ends or fails. What it is owed (`owedTo`, `hiddenByMark`) stays owed, so a read meanwhile never settles a reply unshown. */
  beingStopped(session: string): boolean {
    return this.launches().stopping.has(session);
  }

  private launches(): NonNullable<InboxStore["launchesRead"]> {
    if (this.launchesRead?.seq === this.launchesSeq) return this.launchesRead;
    const roots = [...this.launchedRootIds].flatMap((id) => {
      const message = this.messages.get(id);
      // A saved reply's Resume a move or a take-back dropped (inboxSavedResume): no launch any more.
      return message?.launch ? [message] : [];
    });
    const runs = [...this.scheduledRunByThread.values()].flatMap((id) => {
      const message = this.messages.get(id);
      return message ? [message] : [];
    });
    this.launchesRead = { seq: this.launchesSeq, roots, runs, stopping: new Set(roots.filter((m) => m.launch!.ending_at).map(inboxLaunchedSession)) };
    return this.launchesRead;
  }

  /** Each routine's newest run that carries a launch, other than its root: the launcher's runs beside its roots. Earlier runs have ended. */
  scheduledRunLaunches(): InboxMessage[] {
    return [...this.launches().runs];
  }

  /** A thread's newest scheduled run that carries a launch, other than its root, or null. */
  scheduledRunOf(threadId: string): InboxMessage | null {
    const id = this.scheduledRunByThread.get(threadId);
    return (id && this.messages.get(id)) || null;
  }

  /** A routine's newest run divider, and the newest due time its clock wrote a run or skip line for. */
  scheduledLines(scheduledId: string): { run: InboxMessage | null; due: string | null } {
    const lines = this.scheduledLinesOf.get(scheduledId);
    return { run: (lines?.run && this.messages.get(lines.run)) || null, due: lines?.due ?? null };
  }

  /** What changes Inbox with a thread or a routine (placement.ts `move`). */
  private goesWith(id: string): string[] {
    const record = this.scheduledThread(id);
    if (record?.triggers?.length) return this.threadIds("all").filter((thread) => this.messages.get(thread)?.super_event?.super_id === id);
    if (record) return record.thread_id ? [record.thread_id] : [];
    if (!this.isThreadRoot(id)) return [];
    const routines = [...this.scheduledById.values()].filter((one) => !one.deleted_at && !one.triggers?.length && one.thread_id === id);
    return [...routines, ...[...this.cards.values()].filter((card) => !card.moved_to && card.threads.length === 1 && card.threads[0] === id)].map((one) => one.id);
  }

  /** The routines and super threads of `inbox` not deleted, oldest first. */
  scheduledThreads(inbox: InboxScope): InboxScheduledThread[];
  scheduledThreads(inbox: InboxScope = "all"): InboxScheduledThread[] {
    return [...this.scheduledById.values()].filter((record) => !record.deleted_at && (inbox === "all" || this.scheduledInbox(record) === inbox)).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  /** A routine is where its one thread is; with none yet, and a super thread (it has many), where it was made or moved to. */
  scheduledInbox(record: InboxScheduledThread): InboxBoxId {
    return this.inboxes.inboxOf(!record.triggers?.length && record.thread_id && this.isThreadRoot(record.thread_id) ? record.thread_id : record.id);
  }

  scheduledThread(id: string): InboxScheduledThread | null {
    const record = this.scheduledById.get(id);
    return record && !record.deleted_at ? record : null;
  }

  /** A routine was ever made here, deleted ones included (the Routines intro is for someone who never met them). */
  scheduledEverMade(): boolean {
    return this.scheduledById.size > 0;
  }

  /** A deleted routine, which the window's Undo brings back. */
  deletedScheduledThread(id: string): InboxScheduledThread | null {
    const record = this.scheduledById.get(id);
    return record?.deleted_at ? record : null;
  }

  /** Every agent's change line about routine `id` (`scheduled_change`), in any thread, in log order. */
  scheduledChangeLines(id: string): InboxMessage[] {
    return this.inLogOrder(this.messageIndexes.scheduledChanges.get(id) ?? []);
  }

  /** One snapshot of a routine (its own file in the inbox folder, on the one seq). `inbox`: where a new one starts; none: with the agent that made it. */
  putScheduledThread(record: InboxScheduledThread, inbox: InboxBoxId | null = null): InboxScheduledThread {
    if (!this.scheduledById.has(record.id)) this.inboxes.startIn(record.id, inbox ?? this.inboxes.startsFor(record.made_by?.session ?? null));
    this.write(null, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at: record.updated_at, kind: "scheduled", id: record.id, record });
    return record;
  }

  /**
   * A routine's run divider or skip line, written as the person's (the prompt is theirs), keyed by its run
   * key: the same key again (a restart in the middle of a check) answers the message written before. The first one
   * starts the thread, named after the routine. A divider with a launch is addressed to its run's
   * placeholder and takes the thread over (`took_over`), so the person's plain reply goes to that run's session.
   */
  writeScheduledLine(input: {
    project_id: string;
    thread_id: string | null;
    name: string;
    body: string;
    key: string;
    scheduled_run: InboxScheduledRun;
    to?: InboxAddressee;
    launch?: InboxLaunchRecord;
    attachments?: InboxAttachment[];
  }): { message: InboxMessage; replayed: boolean } {
    const written = this.scheduledKeys.get(input.key);
    if (written && this.messages.get(written)) return { message: this.messages.get(written)!, replayed: true };
    const root = input.thread_id ? this.messages.get(input.thread_id) : undefined;
    if (input.thread_id && !root) throw new InboxError("thread_not_found", `No thread ${input.thread_id}.`);
    const project_id = root?.project_id ?? input.project_id;
    if (!this.projectsById.has(project_id)) throw new InboxError("project_not_found", `No project ${project_id}.`);
    const at = this.stamp();
    const id = inboxId("msg");
    const checked = checkInboxThreadName(input.name);
    const threadName = !root && checked.ok ? this.freeThreadName(project_id, checked.name, true, true) : null;
    const message: InboxMessage = {
      id,
      project_id,
      thread_id: root?.id ?? id,
      reply_to: root ? (this.threadMessageIds(root.id).at(-1) ?? root.id) : null,
      author: { kind: "person" },
      subject: root ? root.subject : input.name,
      subject_question: null,
      body: input.body,
      created_at: at,
      resolved_at: null,
      idempotency_key: input.key,
      ...(input.to ? { to: { host: input.to.host, session: input.to.session }, ...(root ? { took_over: true } : { started_by_person: true }) } : {}),
      ...(input.launch ? { launch: input.launch } : {}),
      scheduled_run: input.scheduled_run,
      ...(threadName ? { thread_name: threadName, named_by: { kind: "auto" as const, at } } : {}),
      ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments.map((attachment) => ({ ...attachment, sent_at: at })) } : {}),
    };
    this.appendMessage(message, at);
    return { message, replayed: false };
  }

  /** Build the compact `super` row projection from surfaced message metadata + live record. */
  private superSummaryOf(meta: InboxSuperEventMeta, eventCount: number): InboxListRowSuper {
    const live = this.scheduledById.get(meta.super_id);
    const icon = live?.icon ?? meta.icon;
    const name = live?.name ?? meta.name;
    const grouping = live?.grouping ?? meta.grouping;
    return {
      id: meta.super_id,
      ...(name ? { name } : {}),
      source: meta.source,
      ...(meta.toolkit ? { toolkit: meta.toolkit } : {}),
      ...(meta.toolkit_name ? { toolkit_name: meta.toolkit_name } : {}),
      ...(icon ? { icon } : {}),
      ...(meta.key ? { key: meta.key } : {}),
      ...(meta.url ? { url: meta.url } : {}),
      reach: live?.reach ?? "every",
      ...(grouping ? { grouping } : {}),
      event_count: Math.max(1, eventCount),
      ...(meta.curated_reason && !meta.brought ? { landed: true as const } : {}),
    };
  }

  /**
   * Write a surfaced Super Thread event into `InboxStore` (only after dedupe, pacing and any triage).
   * Modeled on `writeScheduledLine`; idempotent on `key`, so retries or restarts never double-post.
   */
  writeSuperLine(input: {
    project_id: string;
    thread_id: string | null;
    name: string;
    subject: string;
    body: string;
    key: string;
    super_event: InboxSuperEventMeta;
    thread_name?: string | null;
  }): { message: InboxMessage; replayed: boolean } {
    const written = this.scheduledKeys.get(input.key);
    if (written && this.messages.get(written)) return { message: this.messages.get(written)!, replayed: true };
    const root = input.thread_id ? this.messages.get(input.thread_id) : undefined;
    if (input.thread_id && !root) throw new InboxError("thread_not_found", `No thread ${input.thread_id}.`);
    const project_id = root?.project_id ?? input.project_id;
    if (!this.projectsById.has(project_id)) throw new InboxError("project_not_found", `No project ${project_id}.`);
    const at = this.stamp();
    const id = inboxId("msg");
    // Only set an explicit thread_name when requested (e.g. rolling Super Threads). For per_item / per_day
    // threads (`thread_name: null`), leave it unset so the UI renders each item's own `subject` (PR title, etc.).
    const desiredName = input.thread_name ?? null;
    const checked = desiredName ? checkInboxThreadName(desiredName) : null;
    const threadName = !root && checked?.ok ? this.freeThreadName(project_id, checked.name, true, true) : null;
    const message: InboxMessage = {
      id,
      project_id,
      thread_id: root?.id ?? id,
      reply_to: root ? (this.threadMessageIds(root.id).at(-1) ?? root.id) : null,
      author: { kind: "agent", host: input.super_event.source, session: null, name: input.name },
      wakes: false,
      subject: root ? root.subject : input.subject.trim().replace(/\s+/g, " ").slice(0, 140) || input.name,
      subject_question: null,
      body: input.body,
      created_at: at,
      resolved_at: null,
      idempotency_key: input.key,
      super_event: input.super_event,
      ...(threadName ? { thread_name: threadName, named_by: { kind: "auto" as const, at } } : {}),
    };
    this.appendMessage(message, at);
    return { message, replayed: false };
  }

  /**
   * Each agent session's latest message (any project): who it is (host, the
   * name it gave), whether its connection wakes it (`wakes`), where and when
   * it last wrote. Tagging lists the agents that read the Inbox only from it.
   */
  latestAgentMessages(): Map<string, InboxAgentHead> {
    // Kept as each message's lines are applied; a message whose author reads otherwise now is read the long way.
    if (this.latestAgentMoved) return new Map([...this.scanLatestAgentMessages()].map(([session, message]) => [session, agentHead(message)]));
    const out = new Map<string, InboxAgentHead>();
    for (const session of this.latestAgentIds.keys()) out.set(session, this.latestAgentHeads.get(session)!);
    return out;
  }

  /** `latestAgentMessages` from every message: the index's check. */
  private scanLatestAgentMessages(): Map<string, InboxMessage> {
    const latest = new Map<string, { message: InboxMessage; seq: number }>();
    for (const message of this.streamMessages("all")) {
      if (!isAgentAuthor(message.author) || !message.author.session) continue;
      const seq = this.messageSeq.get(message.id) ?? 0;
      const known = latest.get(message.author.session);
      if (!known || known.seq < seq) latest.set(message.author.session, { message, seq });
    }
    return new Map([...latest].map(([session, { message }]) => [session, message]));
  }

  /** The person did something in the thread at `at` (acted.ts); an older time leaves the newer one. */
  private notePersonAct(threadId: string | undefined, at: string | null): void {
    if (!threadId || !at) return;
    const next = laterActed(this.personActs.get(threadId), at);
    if (next) this.personActs.set(threadId, next);
  }

  /**
   * When the person last did something in the thread that the log holds (acted.ts), or null. Only the list the
   * window and the phone read carries it (`acted_at`): never anything an agent reads.
   */
  personActedAt(threadId: string): string | null {
    return this.personActs.get(threadId) ?? null;
  }

  /**
   * The person's latest send in the thread (core inbox-last-sent.ts), or null; a message they took back is none. Kept
   * per thread until one of its messages changes (with its summary), so a list read costs a lookup per
   * row; worked out again, it reads from the newest message back. Only the list the window and the phone read carries
   * it (`last_sent`): never anything an agent reads.
   */
  personLastSent(threadId: string): InboxRowLastSent | null {
    const facts = this.factsFor(threadId);
    if (facts?.lastSent !== undefined) return facts.lastSent;
    const ids = this.memberIds(threadId);
    let sent: InboxRowLastSent | null = null;
    for (let i = ids.length - 1; i >= 0 && !sent; i--) {
      const message = this.messages.get(ids[i]!);
      if (message && !message.taken_back_at && isInboxPersonSend(message)) sent = inboxLastSent([message], (id) => this.sentCommentWords(threadId, id));
    }
    if (facts) facts.lastSent = sent;
    return sent;
  }

  /** The thread's `grid_nudge` (shared `gridNudgeOfThread`), kept with its summary. */
  threadNudge(threadId: string): InboxGridNudgeRow | undefined {
    const facts = this.factsFor(threadId);
    if (facts?.nudge !== undefined) return facts.nudge ?? undefined;
    const value = gridNudgeOfThread(this, threadId);
    if (value?.agent) value.agent = this.pooled(value.agent);
    if (facts) facts.nudge = value ?? null;
    return value;
  }

  /** The thread's summary, worked out now when it is not kept; null for a thread no summary reads. */
  private factsFor(threadId: string): InboxThreadFacts | null {
    const kept = this.keptFacts.get(threadId);
    if (kept) return kept;
    try {
      return this.summaryOf(threadId);
    } catch {
      return null;
    }
  }

  /** What the Codex reach and a launch's turn read of a thread, worked out while its messages are in memory. */
  private seedThreadReads(threadId: string): void {
    let codex = false;
    let launched = false;
    for (const id of this.memberIds(threadId)) {
      const message = this.messages.get(id);
      if (!message) continue;
      if (message.author.kind === "agent" && message.author.host === INBOX_CODEX_HOST) codex = true;
      if (message.launch !== undefined || message.scheduled_run) launched = true;
    }
    if (codex) this.threadHostWrites(threadId, INBOX_CODEX_HOST);
    if (launched) this.threadTurnLast(threadId);
    if (this.threadHasPermissionAsks(threadId)) this.permissionAnsweredAt(threadId);
  }

  /** When the person last answered a permission question of the thread (their reply's time, ms), or null; kept with its summary. */
  permissionAnsweredAt(threadId: string): number | null {
    if (!this.threadHasPermissionAsks(threadId)) return null;
    const facts = this.factsFor(threadId);
    if (facts?.permissionAnsweredAt !== undefined) return facts.permissionAnsweredAt;
    let latest: number | null = null;
    for (const id of this.memberIds(threadId)) {
      const message = this.messages.get(id);
      if (!message || !isAgentAuthor(message.author) || !isInboxPermissionSession(message.author.session)) continue;
      for (const question of this.questionsOf(id)) {
        const reply = question.state === "sent" && question.sent_reply_id ? this.messages.get(question.sent_reply_id) : null;
        if (reply) latest = Math.max(latest ?? 0, Date.parse(reply.created_at));
      }
    }
    if (facts) facts.permissionAnsweredAt = latest;
    return latest;
  }

  /** The thread's newest message and each `host` session's newest message there (codex-reachable), kept with its summary. */
  threadHostWrites(threadId: string, host: string): InboxThreadHostWrites {
    const facts = host === INBOX_CODEX_HOST ? this.factsFor(threadId) : null;
    if (facts?.codex !== undefined) return facts.codex;
    const value: InboxThreadHostWrites = { moved: null, sessions: new Map() };
    for (const id of this.memberIds(threadId)) {
      const message = this.messages.get(id);
      if (!message || message.taken_back_at) continue;
      const at = Date.parse(message.created_at);
      if (!Number.isFinite(at)) continue;
      value.moved = Math.max(value.moved ?? at, at);
      const session = message.author.kind === "agent" && message.author.host === host ? message.author.session : null;
      const project = session ? this.projectsById.get(message.project_id) : null;
      if (!session || !project) continue;
      const seq = this.messageSeq.get(id) ?? 0;
      const newest = value.sessions.get(session);
      if (!newest) value.sessions.set(session, { project: project.id, at, seq, first: seq });
      else if (at >= newest.at) Object.assign(newest, { project: project.id, at, seq });
    }
    if (facts) facts.codex = value;
    return value;
  }

  /** The thread's newest message that is not a moved-questions note or a stop line (a launch's turn), kept with its summary. */
  threadTurnLast(threadId: string): InboxTurnLast | null {
    const facts = this.factsFor(threadId);
    if (facts?.turnLast !== undefined) return facts.turnLast;
    const ids = this.memberIds(threadId);
    let value: InboxTurnLast | null = null;
    for (let i = ids.length - 1; i >= 0; i--) {
      const message = this.messages.get(ids[i]!);
      if (!message || message.moved_note || message.ship_note?.kind === "stop" || message.ship_note?.kind === "done") continue;
      value = { person: message.author.kind === "person", to: message.to?.session ?? null, scheduledRun: !!message.scheduled_run };
      break;
    }
    if (facts) facts.turnLast = value;
    return value;
  }

  /**
   * When the person last sent in the thread (`personLastSent`'s time alone), or null. Never reads a send's words or
   * comments; kept per thread until one of its messages changes, worked out again from the newest message back.
   */
  personLastSentAt(threadId: string): string | null {
    const version = this.threadVersion(threadId);
    const kept = this.lastSentAts.get(threadId);
    if (kept?.version === version) return kept.at;
    const ids = this.memberIds(threadId);
    let at: string | null = null;
    for (let i = ids.length - 1; i >= 0 && at === null; i--) {
      const message = this.messages.get(ids[i]!);
      if (message && !message.taken_back_at && isInboxPersonSend(message)) at = message.created_at;
    }
    this.lastSentAts.set(threadId, { version, at });
    return at;
  }

  /**
   * The person's own words in a coordinator's chat (`isCoordinatorPersonWords`) written in (from, to] ms, oldest first:
   * what its asks check reads. Read from the chat's newest message back to the first written at or before `from`, each
   * reply's answers from `questionsByReply`: never the rest of the chat, another thread or the Inbox's annotations.
   */
  coordinatorPersonWords(threadId: string, from: number, to: number): string[] {
    return this.coordinatorPersonWaits(threadId, from, to).map((one) => one.id);
  }

  /** The same messages, each with when it was written and when the chat's agent first wrote after it (null: not yet), in ms. */
  coordinatorPersonWaits(threadId: string, from: number, to: number): { id: string; at: number; answered_at: number | null }[] {
    const ids = this.memberIds(threadId);
    const out: { id: string; at: number; answered_at: number | null }[] = [];
    let answer: number | null = null;
    for (let i = ids.length - 1; i >= 0; i--) {
      const message = this.messages.get(ids[i]!);
      if (!message) continue;
      const t = Date.parse(message.created_at);
      if (t <= from) break;
      if (message.author.kind === "agent" && !message.launch_note && !message.coordinator_guest && !message.taken_back_at && !isUnlistedNote(message)) answer = t;
      if (t > to || message.taken_back_at || isUnlistedNote(message)) continue;
      const answered: CoordinatorAnsweredBy[] = [];
      for (const id of this.questionsByReply.get(message.id) ?? []) {
        const record = this.questions.get(id);
        const by = record && this.messages.get(record.message_id);
        if (record && by) answered.push({ sent_reply_id: record.sent_reply_id, answered_in_reply: record.answered_in_reply ?? null, by: by.author });
      }
      if (!message.goal_key && isCoordinatorPersonWords(message, answered)) out.push({ id: message.id, at: t, answered_at: answer });
    }
    return out.reverse();
  }

  /** When a message of the thread was written, in ms, or null when it has none by that id (or it was taken back): an ask's age. */
  messageWrittenAt(threadId: string, messageId: string): number | null {
    const message = this.messages.get(messageId);
    return message && message.thread_id === threadId && !message.taken_back_at ? Date.parse(message.created_at) || null : null;
  }

  /** A question record now points at a reply: noted in `questionsByReply`. */
  private noteQuestionReplies(record: InboxQuestionRecord): void {
    for (const reply of [record.sent_reply_id, record.answered_in_reply?.reply_id]) {
      if (!reply) continue;
      const ids = this.questionsByReply.get(reply);
      if (ids) ids.add(record.id);
      else this.questionsByReply.set(reply, new Set([record.id]));
    }
  }

  /**
   * The words of the comments a reply carried, oldest first: read for a send with no words of its own (`personLastSent`,
   * a comments-only reply's row line). Inside `buildRows`, from one index of every sent comment built on first need
   * (`rowCommentWords`), so a list of comments-only rows reads the records once, not once per row.
   */
  sentCommentWords(threadId: string, replyId: string): string[] {
    if (this.rowCommentWords !== undefined) {
      this.rowCommentWords ??= this.sentCommentWordsByReply();
      return this.rowCommentWords.get(replyId) ?? [];
    }
    return this.sentCommentWordsByReply((record) => record.thread_id === threadId && record.sent_reply_id === replyId).get(replyId) ?? [];
  }

  /** Each reply's sent comments' words (not removed, oldest first), by reply id, from one pass over the records. */
  private sentCommentWordsByReply(only: (record: InboxAnnotationRecord) => boolean = () => true): Map<string, string[]> {
    const byReply = new Map<string, InboxAnnotationRecord[]>();
    for (const record of this.annotations.values()) {
      if (record.sent_reply_id === null || record.removed_at !== null || !only(record)) continue;
      const list = byReply.get(record.sent_reply_id);
      if (list) list.push(record);
      else byReply.set(record.sent_reply_id, [record]);
    }
    const out = new Map<string, string[]>();
    for (const [replyId, carried] of byReply) {
      carried.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      out.set(replyId, carried.flatMap((record) => (typeof record.annotation.text === "string" && record.annotation.text.trim() ? [record.annotation.text] : [])));
    }
    return out;
  }

  /** A message first applied at `seq`: its session's latest, when it is an agent's and the newest of that session's. */
  private noteAgentMessage(message: InboxMessage, seq: number): void {
    if (!isAgentAuthor(message.author) || !message.author.session) return;
    const session = message.author.session;
    const known = this.latestAgentIds.get(session);
    if (!this.firstWroteSeq.has(session)) this.firstWroteSeq.set(session, seq);
    if (known === undefined || (this.messageSeq.get(known) ?? 0) < seq) {
      if (known !== undefined) this.latestAgentOwners.delete(known);
      this.latestAgentIds.set(session, message.id);
      this.latestAgentOwners.set(message.id, session);
      this.latestAgentHeads.set(session, agentHead(message));
    }
  }

  /** A message first applied at `seq`: the first of its session's (its author's, or the session a person addressed). */
  private noteFirstSessionMessage(message: InboxMessage, seq: number): void {
    const session = message.author.kind === "agent" ? message.author.session : message.to?.session;
    if (!session) return;
    const known = this.firstSessionIds.get(session);
    if (known === undefined || (this.messageSeq.get(known) ?? Number.POSITIVE_INFINITY) > seq) {
      this.firstSessionIds.set(session, message.id);
      this.firstSessionAt.set(message.id, message.created_at);
    }
  }

  /**
   * The thread each session got first (the first message it wrote, or a person's addressed to it) with that message's
   * time and the thread's name as the list shows it (its short name, else its subject). The thread is the same for as
   * long as the message stands, whatever the session writes later: the Agents section's last-resort name.
   */
  firstThreadsBySession(): Map<string, { id: string; name: string | null; at: string }> {
    const out = new Map<string, { id: string; name: string | null; at: string }>();
    for (const session of this.firstSessionIds.keys()) {
      const first = this.firstThreadOf(session);
      if (first) out.set(session, first);
    }
    return out;
  }

  /** `firstThreadsBySession` for one session; null when it has none. */
  firstThreadOf(session: string): { id: string; name: string | null; at: string } | null {
    const id = this.firstSessionIds.get(session);
    const threadId = id === undefined ? undefined : this.messageThread(id);
    if (id === undefined || threadId === undefined) return null;
    return { id: threadId, name: this.threadShortName(threadId) ?? this.threadSubject(threadId), at: this.firstSessionAt.get(id) ?? this.messages.get(id)!.created_at };
  }

  /**
   * The agent sessions on `host` the person's items can wake: sessions whose
   * messages came through a waking connection (`wakes`), sessions a person's
   * message is addressed to (`to`), and sessions a reply tags with a wake.
   * One pass over the messages (the Codex wake builds its index from it once).
   */
  wakingSessionsOfHost(host: string): Set<string> {
    // An agent's words in a ghost thread wake the members they tag, as a person's tags do (Swarm).
    return this.messageIndexes.wakingSessions.sessionsOf(host);
  }

  /** Every session an agent of `host` wrote as, whether a message of it was promised a wake or not. */
  agentSessionsOfHost(host: string): Set<string> {
    return this.messageIndexes.agentSessions.sessionsOf(host);
  }

  /** The sessions of `host` with a message of their own that wakes. A person's message or tag only names a session, however it runs. */
  sessionsThatWoke(host: string): Set<string> {
    return this.messageIndexes.wokeSessions.sessionsOf(host);
  }

  /** The thread `session` last wrote in, or null: one look-up, for what asks often (inbox-subagents.ts). */
  lastThreadOf(session: string): string | null {
    if (this.latestAgentMoved) {
      const message = this.messages.get(this.latestAgentIds.get(session) ?? "");
      return message?.author.kind === "agent" && message.author.session === session ? message.thread_id : null;
    }
    return this.latestAgentHeads.get(session)?.thread_id ?? null;
  }

  /** The thread each agent session last wrote in (any project): compose's "Last: <subject>". */
  lastThreadsBySession(): Map<string, { id: string; subject: string | null; at: string; project_id: string }> {
    const out = new Map<string, { id: string; subject: string | null; at: string; project_id: string }>();
    for (const [session, message] of this.latestAgentMessages()) {
      out.set(session, { id: message.thread_id, subject: this.threadSubject(message.thread_id), at: message.created_at, project_id: message.project_id });
    }
    return out;
  }

  // ─────────────────────────── thread steps ───────────────────────────
  //
  // Approval "inbox-thread-steps" (2026-11-03). One record per (thread, agent
  // session) in its project's steps.jsonl, on the store's one seq: each line
  // the session's whole list, which replaces the last one. Silent: no message,
  // no unread, no notification, and nothing that routes or lists threads
  // reads it. Whether agents may send steps (the person's switch) is the
  // server's to check; the store keeps whatever was written.

  /** The session's steps in `threadId` (a thread or message id), or null when it sent none. */
  stepsOf(threadId: string, session: string): InboxSteps | null {
    const root = this.messageThread(threadId) ?? threadId;
    const id = this.stepsIdOf.get(`${root}\0${session}`);
    return id ? (this.stepsById.get(id) ?? null) : null;
  }

  /** A thread's lists that hold steps, one per agent session, the latest first; its subagents' own are `subagentSteps`. */
  threadSteps(threadId: string): InboxSteps[] {
    return this.stepsIn(threadId).filter((record) => !record.agent.subagent);
  }

  /** The lists a thread's subagents keep of their own (inbox-subagents.md): never their session's, nor judged as one. */
  subagentSteps(threadId: string): InboxSteps[] {
    return this.stepsIn(threadId).filter((record) => !!record.agent.subagent);
  }

  private stepsIn(threadId: string): InboxSteps[] {
    const root = this.messageThread(threadId) ?? threadId;
    const out: InboxSteps[] = [];
    for (const id of this.stepsIdsByThread.get(root) ?? []) {
      const record = this.stepsById.get(id);
      if (record && record.steps.length > 0) out.push(record);
    }
    return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
  }

  /**
   * The person answered in the thread at or after `since` (a list's last write): a message of theirs, or a 👍 Looks
   * good still standing on an agent's message (`inboxPersonAnsweredSince`). Read over the stored messages, so a 👍
   * counts though its note is never listed in the thread. The checklist's waiting rule (the row's `steps_waiting`).
   */
  personAnsweredSince(threadId: string, since: string): boolean {
    const root = this.messageThread(threadId) ?? threadId;
    const facts = this.factsFor(root);
    if (!facts) return inboxPersonAnsweredSince(this.threadMessages(root), since);
    return (facts.answeredAt ?? Number.NEGATIVE_INFINITY) >= (Date.parse(since) || 0);
  }

  /** The thread's return log (core `inboxDoneLogOf`), from its kept summary. */
  threadDoneLog(threadId: string): InboxDoneLogEntry[] {
    const facts = this.factsFor(threadId);
    return facts ? unpackedDoneLog(facts.doneLog) : inboxDoneLogOf(this.threadMessages(threadId));
  }

  /**
   * The person's `reply` answers at least one of `session`'s questions: a question (never an action item) that agent
   * session asked in the thread, sent with this reply and not skipped. A plain reply, a 👍 or a skip answers none. The
   * wake's line that says when to start a checklist (INBOX_STEPS_START_WAKE_LINE) rides only on such a reply.
   */
  answersQuestionsOf(reply: InboxMessage, session: string): boolean {
    if (!isPersonAuthor(reply.author) || reply.ack_of) return false;
    for (const member of this.threadMessages(reply.thread_id)) {
      if (!isAgentAuthor(member.author) || member.author.session !== session) continue;
      for (const id of this.questionIdsOf(member.id)) {
        const record = this.questions.get(id);
        if (record && record.kind !== "action" && record.sent_reply_id === reply.id && record.answer && !record.answer.skipped) return true;
      }
    }
    return false;
  }

  /**
   * The one subagent of `session` this reply is for: the one the person wrote it to, the one whose message they quoted,
   * or the one that asked every question it answers. Null: it is the session's own.
   */
  subagentOf(reply: InboxMessage, session: string): { id: string; name: string } | null {
    if (!isPersonAuthor(reply.author) || reply.ack_of || reply.reask?.length) return null;
    if (reply.for_subagent) return reply.for_subagent;
    const by = (message: InboxMessage | undefined) => (message?.author.kind === "agent" && message.author.session === session ? (message.author.subagent ?? null) : null);
    let found: { id: string; name: string } | null = null;
    for (const member of this.threadMessages(reply.thread_id)) {
      for (const id of this.questionIdsOf(member.id)) {
        if (this.questions.get(id)?.sent_reply_id !== reply.id) continue;
        const one = by(member);
        if (!one || (found && found.id !== one.id)) return null;
        found = one;
      }
    }
    return found ?? (reply.quote ? by(this.messages.get(reply.quote.of)) : null);
  }

  /** Every session's list that holds steps, in threads that still exist (Tidy reads them). */
  /** The threads holding a steps list (not a subagent's) that `keep` takes, from the steps alone: no message is read. */
  threadsWithSteps(keep: (record: InboxSteps) => boolean): Set<string> {
    const all = this.everyThreadOrNull();
    if (all) return all;
    const out = new Set<string>();
    for (const record of this.stepsById.values()) if (record.steps.length > 0 && !record.agent.subagent && keep(record)) out.add(record.thread_id);
    return out;
  }

  allSteps(): InboxSteps[] {
    const out: InboxSteps[] = [];
    for (const record of this.stepsById.values()) {
      if (record.steps.length > 0 && !record.agent.subagent && this.isThreadRoot(record.thread_id)) out.push(record);
    }
    return out;
  }

  stepHistory(list: InboxSteps): StepCorrection[] {
    return this.corrections.get(list.id) ?? [];
  }

  /** Add only to the outgoing words. Neither the thread nor the person's message changes. */
  withStepNotice(reply: InboxMessage, session: string, body: string): string {
    const list = this.stepsOf(reply.thread_id, session);
    const notice = list && this.stepNotice(list, reply.id);
    return notice ? `${body}\n\n${notice}` : body;
  }

  /** Remember exactly what this wake carries. A correction made while it is in flight is still owed. */
  stepNotice(list: InboxSteps, replyId: string): string {
    const pending = this.stepHistory(list).filter((c) => c.pending);
    if (!pending.length) return "";
    const key = `${replyId}\0${list.agent.session}`;
    this.correctionsSent.set(key, pending);
    return pending.map(correctionWords).join("\n");
  }

  private stepsDelivered(reply: InboxMessage, session: string): void {
    const key = `${reply.id}\0${session}`;
    const sent = this.correctionsSent.get(key);
    if (!sent) return;
    this.correctionsSent.delete(key);
    const list = this.stepsOf(reply.thread_id, session);
    if (list) this.acknowledgeStepCorrections(list.id, sent);
  }

  /** A wake and a tool answer both tell the agent. Only release what those words covered, on the latest list. */
  acknowledgeStepCorrections(id: string, sent: StepCorrection[]): void {
    const list = this.stepsById.get(id);
    if (!list) return;
    const history = this.stepHistory(list);
    if (!history.some((c) => sent.includes(c))) return;
    this.writeSteps(list, history.map((c) => sent.includes(c) ? { ...c, pending: false } : c));
  }

  private writeSteps(list: InboxSteps, corrections: StepCorrection[]): void {
    const project = this.projectsById.get(list.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${list.project_id}.`);
    const record = corrections.length ? { ...list, corrections } : list;
    this.write(project, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at: this.now().toISOString(), kind: "steps", id: record.id, record });
  }

  /**
   * Set an agent session's steps in a thread: `steps` is the whole list (an
   * empty one clears it). Refused with a validation_error, nothing written,
   * when the list does not read (inboxSteps limits) or the caller has no
   * session; thread_not_found for an unknown thread. A list that reads the
   * same as the last one writes nothing (`changed` false), unless the last one
   * was stale: then only `checked_at`, that it still stands. `record` is the
   * session's record after the call: null only when it never sent a list and
   * this one is empty (there is no record to name). Only the returned copy
   * carries `kept`, the corrections that prevailed over this call.
   */
  setThreadSteps(input: { thread_id: string; agent: InboxAuthor; steps: unknown; correction?: { by: string; why: string } }): { record: (InboxSteps & { kept?: StepCorrection[] }) | null; changed: boolean } {
    const agent = input.agent;
    if (agent.kind !== "agent" || !agent.session?.trim()) {
      throw new InboxError("validation_error", "agent_session: steps belong to an agent session (the connection fills it).", { field: "agent_session" });
    }
    const message = this.messages.get(input.thread_id?.trim?.() ?? "");
    if (!message) throw new InboxError("thread_not_found", `No thread or message ${input.thread_id}.`, { field: "thread_id" });
    const root = this.messages.get(message.thread_id);
    if (!root) throw new InboxError("thread_not_found", `No thread ${message.thread_id}.`, { field: "thread_id" });
    const session = inboxStepsAddress(agent)!;
    const previous = this.stepsOf(root.id, session);
    const at = this.now().toISOString();
    const checked = normalizeInboxSteps(input.steps, previous?.steps ?? [], at);
    if ("error" in checked) throw new InboxError("validation_error", checked.error, { field: checked.field });
    const history = previous ? this.stepHistory(previous) : [];
    const kept = previous && !input.correction ? keepCorrections(previous, checked.steps, history) : [];
    const receipt = (list: InboxSteps | null) => list && kept.length ? { ...list, kept } : list;
    if (previous ? sameInboxSteps(previous.steps, checked.steps) : checked.steps.length === 0) {
      if (previous && !input.correction && inboxStepsCheckedAgain(previous, Date.parse(at))) this.writeSteps({ ...previous, checked_at: at }, history);
      return { record: receipt(previous), changed: false };
    }
    const record: InboxSteps = {
      id: previous?.id ?? inboxId("stp"),
      project_id: root.project_id,
      thread_id: root.id,
      agent: { kind: "agent", host: agent.host, session, name: agent.name, ...(agent.subagent ? { subagent: agent.subagent } : {}) },
      steps: checked.steps,
      updated_at: at,
    };
    const corrections = previous && input.correction
      ? correctedSteps(previous, checked.steps, history, input.correction.by, input.correction.why)
      : history.map((c) => c.pending && !checked.steps.some((s) => s.step === c.step) ? { ...c, pending: false } : c);
    this.writeSteps(record, corrections);
    return { record: receipt(record), changed: true };
  }

  // ─────────────────────────── a thread's PRs ───────────────────────────
  //
  // Approval "inbox-pr-binding" (2026-11-08). One record per (thread, PR) in
  // its project's pulls.jsonl (kind `thread_pull`), on the store's one seq: a
  // full snapshot per change, the last line per id current. The lines are the
  // event log: an add (no `removed_at`), a remove (`removed_by`,
  // `removed_at`), a re-add (a new line without them), and the reader's state
  // change. Silent: nothing that routes, lists unread or notifies reads it.
  // Who may change it is the server's to check; the store keeps what it is told.

  // ─────────────────────────── Swarm (inbox-swarm-types.ts) ───────────────────────────
  //
  // One record per thread (kind `swarm`, swarm.jsonl), quiet as a thread's PRs. The ghost thread is a real thread whose
  // root carries `ghost_of`; it is never a row (`listRow`), and an agent's words reach other agents only there
  // (`isGhostSay`, `pendingFor`). The rules (who joins, what is said to whom) are packages/shared/inbox/swarm.ts's.

  /**
   * The host this Inbox knows `session` by: its connection's, else the one its messages, or a person's to it, last
   * named, else its linked computer's list's; null when nothing names one. A sub-agent kept under its parent's session
   * (`<session>~<n>`, swarm.ts) has its parent's.
   */
  hostOfSession(session: string): string | null {
    const presence = this.deliveryPresence;
    const known = (id: string) => presence?.hostOf?.(id) || this.messageIndexes.sessionHosts.get(id) || presence?.farHostOf?.(id) || null;
    const parent = session.replace(/~\d+$/, "");
    return known(session) ?? (parent !== session ? known(parent) : null);
  }

  /** A member that joined from a shell that named no host reads as the host its session is known by. */
  private withKnownHosts(swarm: InboxSwarmRecord): InboxSwarmRecord {
    if (swarm.members.every((member) => member.host)) return swarm;
    return { ...swarm, members: swarm.members.map((member) => (member.host ? member : { ...member, host: this.hostOfSession(member.session) })) };
  }

  /** A thread's swarm, or null. */
  swarmOf(threadId: string): InboxSwarmRecord | null {
    const swarm = this.swarmsByThread.get(threadId);
    return swarm ? this.withKnownHosts(swarm) : null;
  }

  /** Every thread's swarm. */
  allSwarms(): InboxSwarmRecord[] {
    return [...this.swarmsByThread.values()].map((swarm) => this.withKnownHosts(swarm));
  }

  /** The thread a ghost thread belongs to; null when `threadId` is not a ghost thread. */
  ghostParentOf(threadId: string): string | null {
    return this.ghostParents.get(threadId) ?? null;
  }

  /** Words in a ghost thread a coordinator's own inbox took for `session` (inbox-coordinator-outside.ts): they wait for it no more. */
  private ghostKept: (messageId: string, session: string) => boolean = () => false;

  setGhostKept(kept: (messageId: string, session: string) => boolean): void {
    this.ghostKept = kept;
  }

  /** An agent's words in a ghost thread, to the members its tags name: the only agent message delivered to agents. */
  isGhostSay(message: InboxMessage): boolean {
    return message.author.kind === "agent" && this.ghostParents.has(message.thread_id) && (message.tags?.length ?? 0) > 0;
  }

  /** The experimental switch `swarm` (the server's; a bare store has it on). Off, no ghost thread's words wait for anyone. */
  private swarmSwitch: () => boolean = () => true;

  setSwarmSwitch(on: () => boolean): void {
    this.swarmSwitch = on;
  }

  /**
   * The sessions words in a ghost thread (an agent's `swarm say`, the person's from the ghost pane) still wait for:
   * each tagged member of its swarm, while the swarm and the switch are on, not yet delivered. Never its author.
   */
  ghostWaitsFor(message: InboxMessage): string[] {
    const parent = this.ghostParents.get(message.thread_id);
    if (!parent || message.id === message.thread_id || !this.ghostSaidSinceOn(message)) return [];
    const author = message.author.kind === "agent" ? message.author.session : null;
    return this.inSwarmPass(() => (message.tags ?? []).filter((tag) => !tag.delivery && tag.session !== author && !this.ghostKept(message.id, tag.session) && this.isSwarmMember(parent, tag.session)).map((tag) => tag.session));
  }

  /** Whether `session` joined the swarm of `threadId`, while it and the switch are on, and the person has not removed it. */
  isSwarmMember(threadId: string, session: string): boolean {
    const swarm = this.swarmsByThread.get(threadId);
    return this.swarmSwitchOn() && !!swarm?.on && swarm.members.some((member) => member.session === session) && !this.swarmRemoved(threadId).has(session);
  }

  /**
   * The sessions the person removed from a swarm's thread (Remove, approval "inbox-remove-agent-from-thread"): out of
   * its members, its status and its ghost thread's "everyone" until the person adds them again. Empty, without reading
   * the thread, when nobody was ever removed from it.
   */
  swarmRemoved(threadId: string): ReadonlyMap<string, InboxRemoval> {
    const known = this.swarmPass?.removed.get(threadId);
    if (known) return known;
    const removed: ReadonlyMap<string, InboxRemoval> = (this.messages.get(threadId)?.removed?.length ?? 0) > 0 ? this.removedFrom(threadId) : new Map();
    this.swarmPass?.removed.set(threadId, removed);
    return removed;
  }

  /**
   * What one synchronous look over many ghost messages reads once: the switch (a read of config.json) and each swarm's
   * removals. Gone when the look ends, and nothing is written inside one, so it never answers from an earlier look.
   */
  private swarmPass: { on: boolean | null; removed: Map<string, ReadonlyMap<string, InboxRemoval>> } | null = null;

  private inSwarmPass<T>(look: () => T): T {
    if (this.swarmPass) return look();
    this.swarmPass = { on: null, removed: new Map() };
    try {
      return look();
    } finally {
      this.swarmPass = null;
    }
  }

  /**
   * The switch's in-process marks: the store's seq the last time this Inbox saw it off, and, once it is seen on again,
   * that seq as the on mark (0 until then). The routes refuse ghost writes while it is off, so whatever was written after
   * the last time it was seen off was written after it came back, even when that write is the first thing to look.
   */
  private swarmSwitchWas: boolean | null = null;
  private swarmSwitchOffSeq = 0;
  private swarmSwitchOnSeq = 0;

  private swarmSwitchOn(): boolean {
    if (this.swarmPass && this.swarmPass.on !== null) return this.swarmPass.on;
    const on = this.swarmSwitch();
    if (this.swarmPass) this.swarmPass.on = on;
    if (!on) this.swarmSwitchOffSeq = this.seq;
    else if (this.swarmSwitchWas === false) this.swarmSwitchOnSeq = this.swarmSwitchOffSeq;
    this.swarmSwitchWas = on;
    return on;
  }

  /**
   * Whether ghost words were written since their swarm (and the switch) was last turned on: words from before a Turn
   * off, or from before the switch went off, are not handed out in a burst when it comes back on.
   */
  private ghostSaidSinceOn(message: InboxMessage): boolean {
    const swarm = this.swarmsByThread.get(this.ghostParents.get(message.thread_id) ?? "");
    const seq = this.messageSeq.get(message.id) ?? 0;
    return seq > (swarm?.on_seq ?? 0) && seq > this.swarmSwitchOnSeq;
  }

  /** Every artifact mark's newest line (shared/inbox/artifact-marks.ts reads them once). */
  artifactMarkLines(): Iterable<Extract<InboxLine, { kind: "artifact_mark" }>> {
    return this.markLines.values();
  }

  /**
   * One artifact's marks, whole, as a new line of its project's artifact-marks.jsonl. Told to no subscriber: marks
   * never enter the event log. A file past twice its live lines is rewritten with the newest line per id.
   */
  writeArtifactMark(record: InboxArtifactMarkRecord): void {
    const project = this.projectsById.get(record.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${record.project_id}.`);
    const line = { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at: this.stamp(), kind: "artifact_mark" as const, id: record.id, record };
    const waited = this.approvalsWaiting(record.thread_id);
    this.log.append(line, project);
    this.apply(line);
    // A file's wait for approval ended or came back with the trash: its thread's root is written again, so every reader
    // of the event log (windows, phones, linked computers) hears that the thread waits, or no longer does.
    const root = this.messages.get(record.thread_id);
    if (root && this.approvalsWaiting(record.thread_id) !== waited) this.appendMessage(root, this.stamp());
    const lines = this.markLineCount.get(project.id) ?? 0;
    if (lines < 64 || !this.log.compactArtifactMarks) return;
    const live = [...this.markLines.values()].filter((l) => l.record.project_id === project.id);
    if (lines <= 2 * live.length) return;
    this.log.compactArtifactMarks(project, live.sort((a, b) => a.seq - b.seq));
    this.markLineCount.set(project.id, live.length);
  }

  /** Write a thread's swarm, whole. */
  writeSwarm(record: InboxSwarmRecord): InboxSwarmRecord {
    const project = this.projectsById.get(record.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${record.project_id}.`);
    const at = this.stamp();
    const seq = this.seq + 1;
    // Turned on (started, or back on after Turn off): ghost words from before this line wait for nobody.
    const turnedOn = record.on && !this.swarmsByThread.get(record.thread_id)?.on;
    const next: InboxSwarmRecord = { ...record, updated_at: at, ...(turnedOn ? { on_seq: seq } : {}) };
    this.write(project, { v: INBOX_RECORD_VERSION, seq, at, kind: "swarm", id: next.id, record: next });
    this.inboxes.swarmJoined(next.thread_id);
    return next;
  }

  /** The ghost thread of `threadId`: its root, written by the Inbox the first time. */
  ghostThreadFor(threadId: string): InboxMessage {
    for (const [ghost, parent] of this.ghostParents) if (parent === threadId && this.messages.has(ghost)) return this.messages.get(ghost)!;
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId || this.ghostParents.has(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const at = this.stamp();
    const id = inboxId("msg");
    const ghost: InboxMessage = { id, project_id: root.project_id, thread_id: id, reply_to: null, author: { kind: "person" }, subject: this.threadSubject(threadId), body: "", created_at: at, resolved_at: null, idempotency_key: null, ghost_of: threadId };
    this.appendMessage(ghost, at);
    return ghost;
  }

  /** Words in a ghost thread, an agent's or the person's, for the members `to` names (one tag each). */
  writeGhostMessage(ghostId: string, author: InboxMessage["author"], body: string, to: InboxTag[], key: string | null = null, attachments: InboxAttachment[] = []): InboxMessage {
    const root = this.messages.get(ghostId);
    if (!root || !this.ghostParents.has(ghostId)) throw new InboxError("thread_not_found", `No ghost thread ${ghostId}.`);
    // A held `swarm say` from a linked computer sent again (its answer was lost): the words it wrote, once.
    const again = key ? this.ghostMessages(ghostId).find((m) => m.idempotency_key === key && m.author.kind === "agent" && author.kind === "agent" && m.author.session === author.session) : undefined;
    if (again) return again;
    // Only a member speaks in it: an agent's words there reach the members they tag (`pendingFor`).
    const parent = this.ghostParents.get(ghostId)!;
    if (author.kind === "agent" && !this.swarmsByThread.get(parent)?.members.some((member) => member.session === author.session)) {
      throw new InboxError("not_in_swarm", "Only a member of the swarm writes in its ghost thread.");
    }
    const at = this.stamp();
    const message: InboxMessage = { id: inboxId("msg"), project_id: root.project_id, thread_id: ghostId, reply_to: ghostId, author, subject: null, body, created_at: at, resolved_at: null, idempotency_key: key, ...(to.length > 0 ? { tags: to } : {}), ...(attachments.length > 0 ? { attachments } : {}) };
    this.appendMessage(message, at);
    return message;
  }

  /**
   * Swarm's Add an agent: the person's message in the swarm's own thread to one more agent, `tag` (joined: the agent works
   * on the thread with the others), whose body carries the `/swarm` skill. It answers the thread's first message and is
   * addressed to nobody else, so only that agent is handed it; a removed agent is back, as any message of the person's
   * to it brings it back. Written once per `key`. Make this a swarm writes the same message to every agent of the thread
   * at once (`tag` a list), addressed (`to`) to one of them when the thread's own agent cannot own it.
   */
  writeSwarmAdd(threadId: string, tag: InboxTag | readonly InboxTag[], body: string, key: string, to?: InboxAddressee): InboxMessage {
    const root = this.messages.get(threadId);
    if (!root || root.thread_id !== threadId || this.ghostParents.has(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const again = this.replyByKey(threadId, key);
    if (again) return again;
    const at = this.stamp();
    const message: InboxMessage = { id: inboxId("msg"), project_id: root.project_id, thread_id: threadId, reply_to: threadId, author: { kind: "person" }, subject: null, body, created_at: at, resolved_at: null, idempotency_key: key, tags: Array.isArray(tag) ? [...tag] : [tag as InboxTag], ...(to ? { to } : {}) };
    this.appendMessage(message, at);
    this.endSnooze(threadId);
    return message;
  }

  /** A ghost thread's messages, oldest first, its root left out. An author with no host reads as its member does. */
  ghostMessages(ghostId: string): InboxMessage[] {
    if (!this.ghostParents.has(ghostId)) return [];
    return this.threadMessages(ghostId)
      .filter((message) => message.id !== ghostId)
      .map((message) => {
        const author = message.author;
        const host = author.kind === "agent" && !author.host && author.session ? this.hostOfSession(author.session) : null;
        return host ? { ...message, author: { ...author, host } as InboxMessage["author"] } : message;
      });
  }

  /** A PR record's latest line in memory (its event, if any, is `apply`'s: `pullEventOf`). */
  private placeThreadPull(record: InboxThreadPull): void {
    this.pullsById.set(record.id, record);
    this.pullsListed = null;
    let ids = this.pullIdsByThread.get(record.thread_id);
    if (!ids) this.pullIdsByThread.set(record.thread_id, (ids = new Set()));
    ids.add(record.id);
    let byKey = this.pullIdsByKey.get(record.pull);
    if (!byKey) this.pullIdsByKey.set(record.pull, (byKey = new Set()));
    byKey.add(record.id);
  }

  /** The thread a thread or message id names, or thread_not_found. */
  private pullThreadRoot(threadId: string): InboxMessage {
    const message = this.messages.get(typeof threadId === "string" ? threadId.trim() : "");
    const root = message ? this.messages.get(message.thread_id) : undefined;
    if (!root) throw new InboxError("thread_not_found", `No thread or message ${threadId}.`, { field: "thread_id" });
    return root;
  }

  /** The thread's PRs now (removed ones left out), in the order they were added. */
  threadPulls(threadId: string): InboxThreadPull[] {
    const root = this.messageThread(threadId) ?? threadId;
    const out: InboxThreadPull[] = [];
    for (const id of this.pullIdsByThread.get(root) ?? []) {
      const record = this.pullsById.get(id);
      if (record && record.removed_at === undefined) out.push(record);
    }
    // Stable: PRs added in one call (one time) keep the order they were named in (the set's first-add order).
    return out.sort((a, b) => a.added_at.localeCompare(b.added_at));
  }

  /** The thread's PRs removed at or after `since` and not back on it, the latest removal first. */
  threadPullsRemoved(threadId: string, since: string): InboxThreadPull[] {
    const root = this.messageThread(threadId) ?? threadId;
    const out: InboxThreadPull[] = [];
    for (const id of this.pullIdsByThread.get(root) ?? []) {
      const record = this.pullsById.get(id);
      if (record?.removed_at !== undefined && record.removed_at >= since) out.push(record);
    }
    return out.sort((a, b) => b.removed_at!.localeCompare(a.removed_at!) || a.id.localeCompare(b.id));
  }

  /** Every PR on a thread that still exists (the state reader picks from them). */
  allThreadPulls(): readonly InboxThreadPull[] {
    if (this.pullsListed?.changes !== this.changes) {
      const list: InboxThreadPull[] = [];
      for (const record of this.pullsById.values()) {
        if (record.removed_at === undefined && this.isThreadRoot(record.thread_id)) list.push(record);
      }
      this.pullsListed = { changes: this.changes, list };
    }
    return this.pullsListed.list;
  }

  /** `allThreadPulls` of one PR, in the same order. */
  threadPullsOfKey(key: string): InboxThreadPull[] {
    const out: InboxThreadPull[] = [];
    for (const id of this.pullIdsByKey.get(key) ?? []) {
      const record = this.pullsById.get(id);
      if (record && record.removed_at === undefined && this.isThreadRoot(record.thread_id)) out.push(record);
    }
    return out;
  }

  /** The thread's PR event log, oldest first. */
  threadPullEvents(threadId: string): readonly InboxThreadPullEvent[] {
    const root = this.messageThread(threadId) ?? threadId;
    return this.pullEvents.get(root) ?? [];
  }

  /**
   * What the person changed in the thread's PRs after `since` (an ISO time),
   * net: a PR they added that is on the thread now and was not before, and
   * one they removed that was on it before and is not now. An add and a
   * remove that cancel out, or a change an agent undid since, say nothing.
   */
  personPullChangesSince(threadId: string, since: string): { added: InboxThreadPull[]; removed: InboxThreadPull[] } {
    const root = this.messageThread(threadId) ?? threadId;
    const events = this.threadPullEvents(root);
    const touched = new Set(events.filter((e) => e.by.kind === "person" && e.at > since).map((e) => e.pull));
    const added: InboxThreadPull[] = [];
    const removed: InboxThreadPull[] = [];
    for (const key of touched) {
      const before = events.filter((e) => e.pull === key && e.at <= since).at(-1);
      const was = before?.op === "add";
      const record = this.pullsById.get(`${root}:${key}`);
      const now = !!record && record.removed_at === undefined;
      if (!record || was === now) continue;
      (now ? added : removed).push(record);
    }
    return { added, removed };
  }

  /**
   * Add and remove PRs on a thread, adds first: one line per PR that changes,
   * `by` the person or an agent session. A PR already on the thread is not
   * added again, and one not on it is not removed (`missing`, not an error).
   * `remove: "all"` takes off every PR that was on the thread before this
   * call. Past INBOX_THREAD_PULLS_MAX PRs on the thread nothing is written
   * (validation_error). A PR removed and added again is a new line with the
   * new `added_by`; it keeps its last known state.
   */
  changeThreadPulls(input: { thread_id: string; add?: readonly InboxThreadPullRef[]; remove?: readonly InboxThreadPullRef[] | "all"; by: InboxThreadPullActor }): InboxThreadPullsChange {
    const root = this.pullThreadRoot(input.thread_id);
    if (input.by.kind === "agent" && !input.by.session.trim()) {
      throw new InboxError("validation_error", "agent_session: a thread's PRs are changed by an agent session (the connection fills it).", { field: "agent_session" });
    }
    const before = this.threadPulls(root.id);
    const liveKeys = new Set(before.map((pull) => pull.pull));
    const toAdd: InboxThreadPullRef[] = [];
    const already: InboxThreadPull[] = [];
    for (const ref of input.add ?? []) {
      if (toAdd.some((r) => r.key === ref.key)) continue;
      const live = before.find((pull) => pull.pull === ref.key);
      if (live) already.push(live);
      else toAdd.push(ref);
    }
    const toRemove: InboxThreadPull[] = [];
    const missing: InboxThreadPullRef[] = [];
    if (input.remove === "all") toRemove.push(...before);
    else {
      for (const ref of input.remove ?? []) {
        const live = before.find((pull) => pull.pull === ref.key);
        if (live) {
          if (!toRemove.includes(live)) toRemove.push(live);
        } else if (!toAdd.some((r) => r.key === ref.key)) missing.push(ref);
        else {
          // Added and removed in one call: neither is written.
          toAdd.splice(toAdd.findIndex((r) => r.key === ref.key), 1);
        }
      }
    }
    const after = liveKeys.size + toAdd.length - toRemove.length;
    if (after > INBOX_THREAD_PULLS_MAX) {
      throw new InboxError(
        "validation_error",
        `pulls: a thread holds at most ${INBOX_THREAD_PULLS_MAX} PRs (this would make ${after}); remove some first. Nothing was changed.`,
        { field: "add" },
      );
    }
    const project = this.projectsById.get(root.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${root.project_id}.`);
    const at = this.now().toISOString();
    const by: InboxThreadPullActor = input.by.kind === "agent" ? { ...input.by, session: input.by.session.trim() } : { kind: "person" };
    const added: InboxThreadPull[] = [];
    for (const ref of toAdd) {
      const id = `${root.id}:${ref.key}`;
      const prev = this.pullsById.get(id);
      const record: InboxThreadPull = {
        id,
        project_id: root.project_id,
        thread_id: root.id,
        pull: ref.key,
        url: ref.url,
        added_by: by,
        added_at: at,
        state: prev?.state ?? "unknown",
        title: prev?.title ?? null,
        base: prev?.base ?? null,
        head: prev?.head ?? null,
        read_at: prev?.read_at ?? null,
      };
      this.write(project, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at, kind: "thread_pull", id, record });
      added.push(record);
    }
    const removed: InboxThreadPull[] = [];
    for (const pull of toRemove) {
      const record: InboxThreadPull = { ...pull, removed_by: by, removed_at: at };
      this.write(project, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at, kind: "thread_pull", id: record.id, record });
      removed.push(record);
    }
    return { thread_id: root.id, added, already, removed, missing, pulls: this.threadPulls(root.id) };
  }

  /**
   * The reader's answer for a PR on a thread: one line only when its state,
   * title or branches changed (a quiet PR writes nothing). Null when the PR
   * is not on the thread (removed meanwhile), or nothing changed.
   */
  setThreadPullState(
    threadId: string,
    key: string,
    /** `read_at`: when another thread's coupling read it (a state copied from there keeps its time). */
    read: { state: InboxThreadPullState; title: string | null; base: string | null; head: string | null; read_at?: string | null; ended_at?: string | null },
  ): InboxThreadPull | null {
    const root = this.messageThread(threadId) ?? threadId;
    const prev = this.pullsById.get(`${root}:${key}`);
    if (!prev || prev.removed_at !== undefined) return null;
    if (read.state === "unknown") return null;
    const title = read.title ?? prev.title;
    const base = read.base ?? prev.base;
    const head = read.head ?? prev.head;
    const over = read.state === "merged" || read.state === "closed";
    const kept = over && prev.state === read.state ? prev.ended_at : undefined;
    const endedAt = !over || read.ended_at === undefined ? kept : (isoOrNull(read.ended_at) ?? kept ?? null);
    if (prev.state === read.state && prev.title === title && prev.base === base && prev.head === head && prev.ended_at === endedAt) return null;
    const project = this.projectsById.get(prev.project_id);
    if (!project) return null;
    const at = this.now().toISOString();
    // A merged or closed PR keeps when it was first read so: a later title or branch change does not move it.
    const ended = prev.state === read.state && over && prev.read_at !== null;
    const { ended_at: _was, ...rest } = prev;
    const record: InboxThreadPull = { ...rest, state: read.state, title, base, head, read_at: ended ? prev.read_at : (read.read_at ?? at), ...(endedAt === undefined ? {} : { ended_at: endedAt }) };
    this.write(project, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at, kind: "thread_pull", id: record.id, record });
    return record;
  }

  /**
   * Whether an agent session is in a thread, for changing its PRs: it wrote
   * there, it owns the thread now, a message of the person's goes to it (a
   * thread addressed to it, a reply it owns, a tag), or the person added it.
   */
  isThreadMember(threadId: string, session: string | null): boolean {
    if (!session) return false;
    const root = this.messageThread(threadId) ?? threadId;
    if (!this.messages.get(root)) return false;
    for (const message of this.threadMessages(root)) {
      if (message.author.kind === "agent") {
        if (message.author.session === session) return true;
        continue;
      }
      if (this.isFor(message, session)) return true;
    }
    if (this.threadOwner(root)?.session === session) return true;
    return this.addedSessions(root).some((tag) => tag.session === session);
  }

  // ─────────────────────────── the Board's cards ───────────────────────────
  //
  // Approval "inbox-board" (2026-10-20). A card is its own record in its
  // project's cards.jsonl: append-only snapshots on the store's one seq
  // counter, so the event stream carries them, and read by nothing that
  // routes or lists threads. Who may move a card (approval
  // "inbox-board-columns-v2"): an agent moves its work through the live
  // columns, ships it and may drop it with a reason; an agent never moves out
  // of Backlog a card the person put there (`moved_by`), and only the person
  // restores a card they dropped. One rule moves a card by itself: every PR it
  // links merged (autoShipCard); nothing else is guessed.

  card(id: string): InboxCard | null {
    return this.cards.get(id) ?? null;
  }

  /** The card a write names: refused when there is none, or when it went to another computer (`moved_to`), naming where it is now. */
  private cardToWrite(id: string): InboxCard {
    const card = this.cards.get(id);
    if (!card) throw new InboxError("card_not_found", `No card ${id}.`);
    if (card.moved_to) throw cardMovedError(card);
    return card;
  }

  /** A card as readers get it: only the linked threads that still exist, and the seq of its last write. */
  cardWire(card: InboxCard): InboxCardWire {
    const inbox = this.inboxes.inboxOf(card.id);
    // A link to a thread of another Inbox stays on the record and shows again when they are in one.
    const threads = card.threads.filter((id) => this.isThreadRoot(id) && this.inboxes.holds(inbox, id));
    // A combined project's cards read the project it went into, as its rows do. The record keeps its own.
    // A card whose initiative was deleted reads as in none (the record keeps the id, for its history).
    // A raw line an older Inbox wrote has no field: it reads the initiative the store kept (apply carries it).
    const held = card.initiative === undefined ? this.cards.get(card.id)?.initiative : card.initiative;
    const tag = held ? this.initiativesById.get(held) : undefined;
    const initiative = tag?.deleted_at === null && (tag.inbox ?? INBOX_FIRST_ID) === inbox ? tag.id : null;
    const priority = card.priority === undefined ? this.cards.get(card.id)?.priority : card.priority;
    return { ...card, project_id: this.canonicalProjectId(card.project_id), threads, initiative, ...(priority === undefined ? {} : { priority }), heard_seq: this.cardHeardSeq.get(card.id) ?? 0, ...(card.sent ? { picked_up: this.cardPickedUp(card) } : {}), ...this.inboxes.placeOf(card.id, inbox) };
  }

  // ─────────────────────────── initiatives ───────────────────────────
  // The Board's initiatives (approval "board-initiatives"): named by the
  // person, across projects; a card is in at most one. Only the person
  // renames them. An agent puts its card in one through the card tool's
  // `initiative` (createCard and updateCard's `initiative_name`), makes one
  // only that way, and may delete one (op `initiative_delete`). Deleting
  // writes no card: a card whose initiative is deleted reads as in none
  // (cardWire), and is back in it if the person undoes the delete. A card made
  // for a thread the person tagged starts in the tagged one, whatever the agent
  // named (createCard). After that whoever sets it last wins, the person or an
  // agent (no write is refused for the other's earlier pick), as any card field.

  /**
   * Every initiative, deleted ones too (a card's history still names them), oldest first. Two made in one
   * millisecond keep the order they were made in (the map's: the log's seq order on load), never their ids', whose
   * random part sorts them either way.
   */
  initiatives(inbox: InboxScope): InboxInitiative[];
  initiatives(inbox: InboxScope = "all"): InboxInitiative[] {
    return this.madeIn(inbox).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  private madeIn(inbox: InboxScope): InboxInitiative[] {
    const all = [...this.initiativesById.values()];
    return inbox === "all" ? all : all.filter((tag) => (tag.inbox ?? INBOX_FIRST_ID) === inbox);
  }

  /** Every live tag of the Inboxes there are, oldest first: a deleted Inbox's wait for its Undo. */
  shownTags(): InboxInitiative[] {
    return this.initiatives("all").filter((tag) => tag.deleted_at === null && (!tag.inbox || this.inboxes.places.stands(tag.inbox) === tag.inbox));
  }

  /** The live tag this one reads as: itself, or, its Inbox deleted or joined to another, the one of its name where its threads went. */
  shownTag(id: string): string | null {
    const tag = this.initiativesById.get(id);
    if (!tag || tag.deleted_at !== null) return null;
    const inbox = tag.inbox ? (this.inboxes.places.stands(tag.inbox) ?? INBOX_FIRST_ID) : INBOX_FIRST_ID;
    return inbox === (tag.inbox ?? INBOX_FIRST_ID) ? id : (this.tagOfName(tag.name, inbox)?.id ?? null);
  }

  private tagOfName(name: string, inbox: InboxBoxId): InboxInitiative | undefined {
    const key = inboxInitiativeNameKey(name);
    return this.madeIn(inbox).find((tag) => tag.deleted_at === null && inboxInitiativeNameKey(tag.name) === key);
  }

  initiative(id: string): InboxInitiative | null {
    return this.initiativesById.get(id) ?? null;
  }

  private liveInitiative(id: unknown): InboxInitiative {
    const found = isInboxInitiativeId(id) ? this.initiativesById.get(id) : undefined;
    if (!found || found.deleted_at !== null) throw new InboxError("initiative_not_found", `No initiative ${String(id)}.`, { field: "initiative" });
    return found;
  }

  /** A tag of another Inbox, as a window that has not heard of the thread's move names it: the one of its name in this Inbox. */
  private tagBefore(id: unknown, inbox: InboxBoxId): InboxInitiative | undefined {
    const named = isInboxInitiativeId(id) ? this.initiativesById.get(id) : undefined;
    return named && (named.inbox ?? INBOX_FIRST_ID) !== inbox ? this.tagOfName(named.name, inbox) : undefined;
  }

  /** A live tag of that Inbox. */
  private tagIn(id: unknown, inbox: InboxBoxId): InboxInitiative {
    const tag = this.liveInitiative(id);
    if ((tag.inbox ?? INBOX_FIRST_ID) !== this.inboxes.means(inbox)) throw new InboxError("initiative_not_found", `No initiative ${tag.id} in this Inbox.`, { field: "initiative" });
    return tag;
  }

  /** A name the person typed, one line; refused when a live initiative (not `self`) already has it, ignoring case. */
  private initiativeName(value: unknown, self: string | null, inbox: InboxBoxId): string {
    const name = this.cardText(value, "name", INBOX_INITIATIVE_NAME_MAX);
    const key = inboxInitiativeNameKey(name);
    const other = this.madeIn(inbox).find((tag) => tag.id !== self && tag.deleted_at === null && inboxInitiativeNameKey(tag.name) === key);
    if (other) throw new InboxError("initiative_exists", `There is already a tag named ${other.name}.`, { field: "name", initiative_id: other.id });
    return name;
  }

  private appendInitiative(record: InboxInitiative, at: string): void {
    this.write(null, { v: INBOX_RECORD_VERSION, seq: this.seq + 1, at, kind: "initiative", id: record.id, record });
  }

  /** A new initiative, named `name`: the person's, or an agent's by command (`plannotator inbox initiatives create`), recorded as that agent's. `inbox`: where (none: the first). */
  createInitiative(input: { name: unknown; by: InboxAuthor; inbox?: unknown }): InboxInitiative {
    const inbox = input.inbox === undefined ? INBOX_FIRST_ID : isInboxBoxId(input.inbox) ? this.inboxes.places.stands(input.inbox) : null;
    if (!inbox) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
    const name = this.initiativeName(input.name, null, inbox);
    return this.appendNewInitiative(name, input.by, inbox);
  }

  /** `like`: the tag whose threads bring it here (`settleTags`); it has that one's colour. */
  private appendNewInitiative(name: string, by: InboxAuthor, inbox: InboxBoxId, like?: string): InboxInitiative {
    const at = this.stamp();
    const record: InboxInitiative = { id: inboxId("ini"), name, created_at: at, created_by: by, updated_at: at, deleted_at: null, ...(inbox === INBOX_FIRST_ID ? {} : { inbox }), ...(like ? { moved_in: true } : {}) };
    this.appendInitiative(record, at);
    const look = like ? this.tagLook(like) : undefined;
    if (look) this.commitTagColours({ ...this.tagColourState, looks: new Map(this.tagColourState.looks).set(record.id, look) });
    else this.giveTagColours();
    return record;
  }

  /**
   * The live initiative of `inbox` a card tool's `initiative` means: its `ini_` id, or
   * its name, ignoring case, or else the first made with the same join key
   * (inboxInitiativeJoinKey). Null when none is, a stale id included.
   */
  initiativeNamed(value: string, inbox: InboxBoxId = INBOX_FIRST_ID): InboxInitiative | null {
    return this.initiativeAnswering(value, inboxInitiativeJoinKey, inbox);
  }

  /**
   * The live initiative `initiative_delete` means: its `ini_` id, or its name
   * ignoring case, spaces and a leading `#` only. Narrower than initiativeNamed:
   * a card put in the wrong one can be moved, a deleted initiative cannot. By name, one of the Inboxes `session` is in.
   */
  initiativeToDelete(value: string, session: string | null): InboxInitiative | null {
    for (const inbox of this.inboxes.lookIn(session)) {
      const found = this.initiativeAnswering(value, (name) => inboxInitiativeNameKey(inboxInitiativeBareName(name)).normalize("NFC").replace(/\s+/gu, ""), inbox);
      if (found) return found;
    }
    return null;
  }

  /** A live one by `ini_` id, else by name ignoring case, else the first made with `name`'s `key` (an empty key matches nothing). */
  private initiativeAnswering(value: string, key: (name: string) => string, inbox: InboxBoxId): InboxInitiative | null {
    const text = value.trim();
    const byId = isInboxInitiativeId(text) ? this.initiativesById.get(text) : undefined;
    if (byId?.deleted_at === null) return byId;
    // In the order they were made, as a tag reads them (`initiatives()` breaks a same-millisecond tie by random id).
    const live = this.madeIn(inbox).filter((i) => i.deleted_at === null);
    const name = text.replace(/\s+/g, " ");
    const exact = live.find((i) => inboxInitiativeNameKey(i.name) === inboxInitiativeNameKey(name));
    if (exact) return exact;
    const wanted = key(name);
    return wanted ? (live.find((i) => key(i.name) === wanted) ?? null) : null;
  }

  /**
   * A card's initiative given by the card tool's `initiative`: `""` is none, and
   * so is that written out (two quote characters, as agents do send it);
   * a live initiative it names (initiativeNamed) is that one; a stale `ini_`
   * id is ignored (null: the card's initiative stays as it is, never one named
   * after the id), and a value only shaped like an id ("ini_abc", cut short or
   * upper-cased) is not found rather than a name; anything else is a new one's
   * name, without a leading `#` ("#Billing" makes "Billing"; "#" alone is
   * refused as an empty name), checked
   * here (one line, the length) and made by `initiativeOfPick` only once the card
   * write can no longer be refused, so a refused card leaves no initiative behind.
   */
  private initiativePick(value: unknown, inbox: InboxBoxId): { id: string | null } | { make: string } | null {
    if (typeof value !== "string") throw new InboxError("validation_error", "initiative: a name, or \"\" for none.", { field: "initiative" });
    const text = value.trim();
    if (text === "" || text === '""' || text === "''") return { id: null };
    const named = this.initiativeNamed(text, inbox);
    if (named) return { id: named.id };
    if (isInboxInitiativeId(text)) return null;
    const name = inboxInitiativeBareName(text);
    if (/^ini_\S*$/iu.test(name)) throw new InboxError("initiative_not_found", `No initiative ${name}.`, { field: "initiative" });
    return { make: this.cardText(name, "initiative", INBOX_INITIATIVE_NAME_MAX) };
  }

  private initiativeOfPick(pick: { id: string | null } | { make: string }, by: InboxAuthor, inbox: InboxBoxId): string | null {
    return "make" in pick ? this.appendNewInitiative(pick.make, by, inbox).id : pick.id;
  }

  /**
   * The person renamed an initiative: every card in it reads the new name (they name it by id). A thread in it as
   * a tag only through a typed `#OldName` gets a mark first, so a rename keeps every thread it holds.
   */
  renameInitiative(id: string, name: unknown): InboxInitiative {
    const current = this.liveInitiative(id);
    const next = this.initiativeName(name, current.id, current.inbox ?? INBOX_FIRST_ID);
    if (next === current.name) return current;
    if (inboxInitiativeTagKey(next) !== inboxInitiativeTagKey(current.name)) this.markTypedMembers(current.id);
    const at = this.stamp();
    const { moved_in: _kept, ...own } = current;
    const record: InboxInitiative = { ...own, name: next, updated_at: at };
    this.appendInitiative(record, at);
    return record;
  }

  /** Deleted (the person, or an agent's `initiative_delete`): its cards read as in none; no card line is written (their ages stay). */
  deleteInitiative(id: string): InboxInitiative {
    const current = this.liveInitiative(id);
    const at = this.stamp();
    const record: InboxInitiative = { ...current, updated_at: at, deleted_at: at };
    this.appendInitiative(record, at);
    return record;
  }

  /**
   * The person's Undo of a delete: its cards read as in it again (they kept
   * its id). Refused when a live one has taken the name since; a live one
   * answers as it is.
   */
  restoreInitiative(id: string): InboxInitiative {
    const current = isInboxInitiativeId(id) ? this.initiativesById.get(id) : undefined;
    if (!current) throw new InboxError("initiative_not_found", `No initiative ${id}.`, { field: "initiative" });
    if (current.deleted_at === null) return current;
    this.initiativeName(current.name, current.id, current.inbox ?? INBOX_FIRST_ID);
    const at = this.stamp();
    const record: InboxInitiative = { ...current, updated_at: at, deleted_at: null };
    this.appendInitiative(record, at);
    return record;
  }

  // ─────────────────────────── thread tags ───────────────────────────
  // A tag is an initiative (approval "inbox-thread-tags", step 1): the same
  // records, with the Board on or off. A thread is in a tag when the person
  // put it there (Add tag: a mark in tags.json), or typed `#Name` in
  // their own words in it and did not take it out after (a removal mark wins
  // over a `#Name` typed before it, not over one typed after). An agent's
  // `#Name` and a card's initiative put no thread in a tag, and a mark moves
  // no card.

  /** The marks changed (Add tag, untick, a rename's marks, or a deleted thread left them): no store line is written. */
  onThreadTagsChange(listener: () => void): () => void {
    this.threadTagListeners.add(listener);
    return () => this.threadTagListeners.delete(listener);
  }

  private threadTagsChanged(): void {
    for (const listener of this.threadTagListeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  /** A person's message's tag keys, kept by message and thread (`personTagsByMessage`). */
  private indexPersonTags(record: InboxMessage): void {
    const had = this.personTagsByMessage.get(record.id);
    const keys = typeof record.body === "string" && /#[\p{L}\p{N}]/u.test(record.body) && !isNewThreadFromMessageAsk(personWords(record.body)) ? [...new Set(inboxHashtags(personWords(record.body)).map((tag) => tag.key))].filter(Boolean) : [];
    if (keys.length === 0) {
      if (!had) return;
      this.personTagsByMessage.delete(record.id);
      this.personTagMessages.get(had.thread)?.delete(record.id);
      return;
    }
    this.personTagsByMessage.set(record.id, { thread: record.thread_id, keys });
    let ids = this.personTagMessages.get(record.thread_id);
    if (!ids) this.personTagMessages.set(record.thread_id, (ids = new Set()));
    ids.add(record.id);
  }

  /**
   * Read tags.json and keep the marks of threads that exist and of tags that were ever made (a deleted
   * thread or project ends in a reload, so every load is where a mark can outlive its thread). Called at the end
   * of every load.
   */
  private loadThreadTags(): void {
    const read = readInboxThreadTags(this.dir);
    const kept = read.filter((mark) => this.isThreadRoot(mark.thread_id) && this.initiativesById.has(mark.tag));
    const had = this.threadTagMarks.size > 0;
    this.threadTagMarks = new Map();
    for (const mark of kept) this.placeThreadTagMark(mark);
    if (kept.length !== read.length) {
      this.writeAfterLoad(() => {
        try {
          writeInboxThreadTags(this.dir, kept);
        } catch {
          // Best effort: the next load prunes it again.
        }
      });
    }
    this.tagColourState = readInboxTagColours(this.dir);
    const gave = this.giveTagColours(false);
    if (had || kept.length > 0 || gave) this.threadTagsChanged();
  }

  /**
   * Each live tag without a colour gets one, oldest first (inbox-tag-colours.ts `inboxNextTagColour`): a new tag, and
   * at load every tag made before colours. Written once; a file that cannot be written leaves them to the next load.
   * Answers whether any was given.
   */
  private giveTagColours(tell = true): boolean {
    const live = this.initiatives("all").filter((tag) => tag.deleted_at === null);
    const looks = this.tagColourState.looks;
    const missing = live.filter((tag) => !looks.has(tag.id));
    if (missing.length === 0) return false;
    const next = new Map(looks);
    for (const tag of missing) {
      const used = live.flatMap((t) => (t.inbox === tag.inbox && next.has(t.id) ? [inboxTagLookColour(next.get(t.id))] : []));
      next.set(tag.id, { colour: inboxNextTagColour(used), by: "auto", at: tag.created_at });
    }
    const state = { ...this.tagColourState, looks: next };
    if (this.loadWrites) this.loadWrites.push(() => writeInboxTagColours(this.dir, state));
    else {
      try {
        writeInboxTagColours(this.dir, state);
      } catch {
        return false;
      }
    }
    this.tagColourState = state;
    if (tell) this.threadTagsChanged();
    return true;
  }

  /** A tag's colour (deleted tags keep theirs for an Undo), or undefined before it has one. */
  tagLook(id: string): InboxTagLook | undefined {
    return this.tagColourState.looks.get(id);
  }

  /** The "Show tag colors" switch and the person's own colours, as the list model carries them. */
  tagColours(): InboxTagColours {
    const { show, recent } = this.tagColourState;
    return { show: show?.on ?? true, show_at: show?.at ?? null, recent: recent.map((r) => ({ ...r })) };
  }

  /**
   * The person picked a tag's colour (a preset or their own `#rrggbb`), or turned Highlight rows off (null), keeping
   * `kept` (the colour it had) so turning it on brings it back; an older Inbox's None sends no `kept`. `at` is when
   * they chose, the same on every machine the window writes it to, so the merged tag's colour agrees everywhere. An own
   * colour (not a quick swatch) goes first in the recent ones. Writes no store line.
   */
  setTagColour(tagId: unknown, colour: unknown, at: unknown, kept?: unknown): InboxTagLook {
    const tag = this.liveInitiative(tagId);
    if (colour !== null && !isInboxTagColour(colour)) throw new InboxError("validation_error", "colour: accent, green, amber, red, grey, a #rrggbb, or null.", { field: "colour" });
    if (kept !== undefined && kept !== null && !isInboxTagColour(kept)) throw new InboxError("validation_error", "kept_colour: a preset or a #rrggbb.", { field: "kept_colour" });
    const when = this.colourStamp(at);
    // A pick held on the way (an outbox, a machine asleep) can land after a newer one: the newer stays.
    const had = this.tagColourState.looks.get(tag.id);
    if (had?.by === "person" && this.colourKeptAt(had.at) > Date.parse(when)) return had;
    const look = inboxTagLook(colour, "person", when, kept as string | null | undefined);
    const looks = new Map(this.tagColourState.looks).set(tag.id, look);
    const recent = inboxTagOwnColour(colour) ? [{ colour, at: when }, ...this.tagColourState.recent.filter((r) => r.colour !== colour)].slice(0, INBOX_TAG_RECENT_MAX) : this.tagColourState.recent;
    this.commitTagColours({ ...this.tagColourState, looks, recent });
    return look;
  }

  /** "Show tag colors" in the list's ⋮, on or off, as of `at`. Writes no store line. */
  setTagColoursShown(on: unknown, at: unknown): InboxTagColours {
    if (typeof on !== "boolean") throw new InboxError("validation_error", "show: true or false.", { field: "show" });
    const when = this.colourStamp(at);
    const kept = this.tagColourState.show;
    if (kept && this.colourKeptAt(kept.at) > Date.parse(when)) return this.tagColours();
    this.commitTagColours({ ...this.tagColourState, show: { on, at: when } });
    return this.tagColours();
  }

  /**
   * When the person chose, as an ISO time (so times compare as times); none given: now. A window or machine whose clock
   * runs ahead is held to this machine's now plus a few minutes, so its pick cannot outrank every later one.
   */
  private colourStamp(at: unknown): string {
    if (at === undefined || at === null) return this.stamp();
    const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
    if (Number.isNaN(ms)) throw new InboxError("validation_error", "at: an ISO time.", { field: "at" });
    return new Date(Math.min(ms, this.now().getTime() + COLOUR_AT_SLACK_MS)).toISOString();
  }

  /**
   * A kept colour time as it compares with a new pick. One already ahead of this clock (a fast machine, or written
   * before the cap) counts as the start of the allowance, so a pick from a window up to that far behind still wins.
   */
  private colourKeptAt(at: string): number {
    const ms = Date.parse(at);
    const now = this.now().getTime();
    return ms > now ? now - COLOUR_AT_SLACK_MS : ms;
  }

  private commitTagColours(state: InboxTagColoursFile): void {
    writeInboxTagColours(this.dir, state);
    this.tagColourState = state;
    this.threadTagsChanged();
  }

  private placeThreadTagMark(mark: InboxThreadTagMark): void {
    let marks = this.threadTagMarks.get(mark.thread_id);
    if (!marks) this.threadTagMarks.set(mark.thread_id, (marks = new Map()));
    marks.set(mark.tag, mark);
  }

  /** The live tags of `inbox`, oldest first, and the one each tag key names (the first live one with it, as a sent tag reads). */
  private liveTags(inbox: InboxBoxId): { live: InboxInitiative[]; byKey: Map<string, string> } {
    const live = this.initiatives(inbox).filter((i) => i.deleted_at === null);
    const byKey = new Map<string, string>();
    for (const tag of live) {
      const key = inboxInitiativeTagKey(tag.name);
      if (key && !byKey.has(key)) byKey.set(key, tag.id);
    }
    return { live, byKey };
  }

  /** Per tag id, the seq of the person's latest message in the thread that types it. */
  private typedTagSeqs(threadId: string, byKey: ReadonlyMap<string, string>): Map<string, number> {
    const out = new Map<string, number>();
    for (const id of this.personTagMessages.get(threadId) ?? []) {
      const entry = this.personTagsByMessage.get(id);
      const seq = this.messageSeq.get(id) ?? 0;
      for (const key of entry?.keys ?? []) {
        const tag = byKey.get(key);
        if (tag && seq > (out.get(tag) ?? -1)) out.set(tag, seq);
      }
    }
    return out;
  }

  private threadTagsWith(threadId: string, tags: { live: InboxInitiative[]; byKey: Map<string, string> }): string[] {
    const typed = this.typedTagSeqs(threadId, tags.byKey);
    const marks = this.threadTagMarks.get(threadId);
    return tags.live
      .filter((tag) => {
        const mark = marks?.get(tag.id);
        const seq = typed.get(tag.id);
        if (!mark) return seq !== undefined;
        return mark.on || (seq !== undefined && seq > mark.seq);
      })
      .map((tag) => tag.id);
  }

  /** The live tags of its Inbox a thread is in, oldest tag first. */
  threadTags(threadId: string): string[] {
    if (!this.isThreadRoot(threadId)) return [];
    if (!this.threadTagMarks.has(threadId) && !this.personTagMessages.get(threadId)?.size) return [];
    return this.threadTagsWith(threadId, this.liveTags(this.inboxes.inboxOf(threadId)));
  }

  /** Every thread in at least one live tag, with its tags (oldest tag first): the list model's rows carry them. */
  allThreadTags(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (this.initiativesById.size === 0) return out;
    const byInbox = new Map<InboxBoxId, ReturnType<InboxStore["liveTags"]>>();
    for (const threadId of new Set([...this.threadTagMarks.keys(), ...this.personTagMessages.keys()])) {
      if (!this.isThreadRoot(threadId)) continue;
      const inbox = this.inboxes.inboxOf(threadId);
      let tags = byInbox.get(inbox);
      if (!tags) byInbox.set(inbox, (tags = this.liveTags(inbox)));
      const ids = this.threadTagsWith(threadId, tags);
      if (ids.length > 0) out.set(threadId, ids);
    }
    return out;
  }

  /** Every mark, by thread then tag. */
  threadTagMarkList(): InboxThreadTagMark[] {
    return [...this.threadTagMarks.values()].flatMap((marks) => [...marks.values()]);
  }

  private commitThreadTagMarks(next: readonly InboxThreadTagMark[]): void {
    if (next.length === 0) return;
    const all = new Map(this.threadTagMarkList().map((mark) => [`${mark.thread_id}\0${mark.tag}`, mark] as const));
    for (const mark of next) {
      all.delete(`${mark.thread_id}\0${mark.tag}`);
      all.set(`${mark.thread_id}\0${mark.tag}`, mark);
    }
    writeInboxThreadTags(this.dir, [...all.values()]);
    // Placed again from the list just written, as a load places them: a pair marked again moves to the end of
    // the file, and the marks read in that order after a restart too.
    this.threadTagMarks = new Map();
    for (const mark of all.values()) this.placeThreadTagMark(mark);
    this.threadTagsChanged();
  }

  /**
   * The person put a thread in a live tag (`on`) or took it out. A thread already where it is asked to be writes
   * nothing. Writes no store line. Answers the thread's tags.
   */
  setThreadTag(threadId: string, tagId: unknown, on: boolean): string[] {
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const inbox = this.inboxes.inboxOf(threadId);
    const tag = this.tagBefore(tagId, inbox) ?? this.tagIn(tagId, inbox);
    if (this.threadTags(threadId).includes(tag.id) === on) return this.threadTags(threadId);
    this.commitThreadTagMarks([{ thread_id: threadId, tag: tag.id, on, seq: this.seq, at: this.stamp() }]);
    return this.threadTags(threadId);
  }

  setCardPriority(id: string, priority: unknown, by: InboxAuthor): InboxCard {
    if (by.kind !== "person") throw new InboxError("card_person_only", "Only the person sets a card's priority.");
    const card = this.cardToWrite(id);
    if (priority !== null && !isInboxCardPriority(priority)) throw new InboxError("validation_error", "priority: urgent, high, medium, low or null.", { field: "priority" });
    if (priority === (card.priority ?? null)) return card;
    const at = this.stamp();
    this.appendCard({ ...card, priority, priority_at: at }, at);
    return this.cards.get(id) ?? card;
  }

  /**
   * The same by the tag's name (`inboxInitiativeNameKey`), as a linked machine names a tag: the live tag of that name,
   * made first (the person's) when none is and the thread goes in. A name no tag has takes nothing out.
   */
  setThreadTagNamed(threadId: string, name: unknown, on: boolean): string[] {
    if (!this.isThreadRoot(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const text = this.cardText(name, "name", INBOX_INITIATIVE_NAME_MAX);
    const inbox = this.inboxes.inboxOf(threadId);
    const found = this.tagOfName(text, inbox);
    if (found) return this.setThreadTag(threadId, found.id, on);
    if (!on) return this.threadTags(threadId);
    return this.setThreadTag(threadId, this.appendNewInitiative(text, { kind: "person" }, inbox).id, true);
  }

  /** Before a rename that changes a tag's key: each thread in it only through a typed `#Name` gets an `on` mark. */
  private markTypedMembers(tagId: string): void {
    const inbox = this.initiativesById.get(tagId)!.inbox ?? INBOX_FIRST_ID;
    const tags = this.liveTags(inbox);
    const at = this.stamp();
    const marks: InboxThreadTagMark[] = [];
    for (const threadId of this.personTagMessages.keys()) {
      if (!this.isThreadRoot(threadId) || !this.inboxes.holds(inbox, threadId) || this.threadTagMarks.get(threadId)?.get(tagId)?.on === true) continue;
      if (this.threadTagsWith(threadId, tags).includes(tagId)) marks.push({ thread_id: threadId, tag: tagId, on: true, seq: this.seq, at });
    }
    this.commitThreadTagMarks(marks);
  }

  /**
   * The threads and cards leave one Inbox for another: each is there in the tags it showed here, by name, and in no other (one typed
   * long ago and taken off never comes back). Tags missing there are made. The same again changes nothing.
   */
  private settleTags(items: readonly string[], from: InboxBoxId, to: InboxBoxId): void {
    const at = this.stamp();
    const marks: InboxThreadTagMark[] = [];
    const carried = (tag: InboxInitiative): InboxInitiative => this.tagOfName(tag.name, to) ?? this.appendNewInitiative(tag.name, tag.created_by, to, tag.id);
    for (const id of items) {
      const card = this.cards.get(id);
      const tag = card?.initiative ? this.initiativesById.get(card.initiative) : undefined;
      if (card && tag?.deleted_at === null && (tag.inbox ?? INBOX_FIRST_ID) === from) this.appendCard({ ...card, initiative: carried(tag).id }, at);
    }
    const here = this.liveTags(from);
    let there = this.liveTags(to);
    for (const threadId of items) {
      if (!this.isThreadRoot(threadId) || (!this.threadTagMarks.has(threadId) && !this.personTagMessages.get(threadId)?.size)) continue;
      const shown = new Set(this.threadTagsWith(threadId, here));
      const names = new Set<string>();
      for (const tag of here.live) {
        if (!shown.has(tag.id)) continue;
        names.add(inboxInitiativeNameKey(tag.name));
        carried(tag);
        there = this.liveTags(to);
      }
      const has = new Set(this.threadTagsWith(threadId, there));
      for (const tag of there.live) {
        const on = names.has(inboxInitiativeNameKey(tag.name));
        if (has.has(tag.id) !== on) marks.push({ thread_id: threadId, tag: tag.id, on, seq: this.seq, at });
      }
    }
    this.commitThreadTagMarks(marks);
  }

  /** Threads left these Inboxes: a tag only they brought (`moved_in`), and nothing else uses, goes with them. */
  private dropMovedInTags(inboxes: ReadonlySet<InboxBoxId>): void {
    const brought = this.shownTags().filter((tag) => tag.moved_in && inboxes.has(tag.inbox ?? INBOX_FIRST_ID));
    if (brought.length === 0) return;
    const used = new Set([...this.allThreadTags().values(), ...readInboxProjectTags(this.dir).values()].flat());
    for (const card of this.cards.values()) if (card.initiative) used.add(card.initiative);
    for (const tag of brought) if (!used.has(tag.id)) this.deleteInitiative(tag.id);
  }

  /** The person put a card in an initiative, or took it out of one (null): one card line, a history entry. */
  setCardInitiative(id: string, initiative: unknown, by: InboxAuthor): InboxCard {
    if (by.kind !== "person") throw new InboxError("initiative_person_only", "Only the person puts a card in an initiative.");
    const card = this.cardToWrite(id);
    const next = initiative === null ? null : this.tagIn(initiative, this.inboxes.inboxOf(id)).id;
    const now = this.cardWire(card).initiative ?? null;
    if (next === now) return card;
    const at = this.stamp();
    const written: InboxCard = { ...card, initiative: next, heard_at: at, heard_by: by };
    this.appendCard(written, at);
    return this.cards.get(id) ?? written;
  }

  /**
   * The same by the tag's name (`inboxInitiativeNameKey`), as a linked machine names a tag: the live tag of that name,
   * made first (the person's) when none is. The card is checked before anything is made.
   */
  setCardInitiativeNamed(id: string, name: unknown, by: InboxAuthor): InboxCard {
    if (by.kind !== "person") throw new InboxError("initiative_person_only", "Only the person puts a card in an initiative.");
    this.cardToWrite(id);
    const text = this.cardText(name, "name", INBOX_INITIATIVE_NAME_MAX);
    const inbox = this.inboxes.inboxOf(id);
    return this.setCardInitiative(id, (this.tagOfName(text, inbox) ?? this.appendNewInitiative(text, by, inbox)).id, by);
  }

  /**
   * The person looked at Dropped: every agent's drop they had not seen (in
   * `projectIds`, or everywhere) is marked seen, one line per card. Not a
   * write to the card itself: `heard_at` stays. Answers the cards it marked.
   */
  markCardDropsSeen(projectIds: ReadonlySet<string> | null = null, cardIds: ReadonlySet<string> | null = null): InboxCard[] {
    const marked: InboxCard[] = [];
    for (const card of this.listCards({ inbox: "all", projectIds, columns: new Set(["dropped"]) })) {
      if (!isInboxCardDropUnseen(card)) continue;
      // Only the drops the person was shown (the window names them): one that landed after the page drew stays unseen.
      if (cardIds && !cardIds.has(card.id)) continue;
      const at = this.stamp();
      const next: InboxCard = { ...card, dropped: { ...card.dropped!, seen_at: at } };
      this.appendCard(next, at);
      marked.push(next);
    }
    return marked;
  }

  /**
   * Cards in the Board's column order, then the latest move first. Filters:
   * the projects; the columns; the agent session a card belongs to.
   */
  listCards(filter: { inbox: InboxScope; projectIds?: ReadonlySet<string> | null; columns?: ReadonlySet<InboxCardColumn> | null; agentSession?: string | null }): InboxCard[];
  listCards(filter: { inbox?: InboxScope; projectIds?: ReadonlySet<string> | null; columns?: ReadonlySet<InboxCardColumn> | null; agentSession?: string | null } = {}): InboxCard[] {
    const out: InboxCard[] = [];
    const heads = filter.projectIds ? new Set([...filter.projectIds].map((id) => this.canonicalProjectId(id))) : null;
    for (const card of this.cards.values()) {
      if (card.moved_to || !this.inboxes.holds(filter.inbox, card.id)) continue;
      // A card the person sent it is an agent's own whatever its project is.
      const given = !!filter.agentSession && card.sent?.to.kind === "agent" && card.sent.to.session === filter.agentSession;
      if (heads && !given && !heads.has(this.canonicalProjectId(card.project_id))) continue;
      if (filter.columns && !filter.columns.has(card.column)) continue;
      if (filter.agentSession && !(card.agent?.kind === "agent" && card.agent.session === filter.agentSession)) continue;
      out.push(card);
    }
    return out.sort(
      (a, b) => inboxCardColumnIndex(a.column) - inboxCardColumnIndex(b.column) || b.moved_at.localeCompare(a.moved_at) || a.id.localeCompare(b.id),
    );
  }

  /** An agent's create is idempotent on its key, per project. */
  private cardByKey(projectId: string, key: string): InboxCard | null {
    for (const card of this.cards.values()) if (card.idempotency_key === key && this.sameProject(card.project_id, projectId)) return card;
    return null;
  }

  private appendCard(card: InboxCard, at: string): void {
    const project = this.projectsById.get(card.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${card.project_id}.`);
    // A give on to another failed (cardBack: the person's write), and since then the agent that has the card wrote on it.
    const { sent } = card;
    if (sent && this.isHolder(sent, card.heard_by)) card = { ...card, unsent: null, sent: { ...sent, spoken: true } };
    else if (sent && sent.spoken === undefined) {
      // Given by an older Inbox: what counted until this write.
      const was = this.cards.get(card.id);
      if (was?.sent?.at === sent.at) card = { ...card, sent: { ...sent, spoken: this.cardSpokenFor(was) } };
    }
    this.write(project, {
      v: INBOX_RECORD_VERSION,
      seq: this.seq + 1,
      at,
      kind: "card",
      id: card.id,
      // Every line since v2 says so: a line without it is read through the pre-v2 map (readInboxCardColumns).
      record: { ...card, cols: INBOX_CARD_COLS_VERSION },
    });
    // Finished: no agent that comes back starts on it.
    if (card.owed && !isInboxCardGivable(card)) {
      const owed = this.messages.get(card.owed.message_id);
      if (owed && !this.agentHas(owed)) this.cardOwedToNobody(card);
    }
  }

  /** The thread roots `ids` (thread or message ids) name, each in `projectId`. */
  private cardThreads(ids: readonly unknown[], projectId: string): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (typeof id !== "string" || !id.trim()) throw new InboxError("validation_error", "thread_id: a thread or message id.", { field: "thread_id" });
      const message = this.messages.get(id.trim());
      if (!message) throw new InboxError("thread_not_found", `No thread or message ${id.trim()}.`);
      if (!this.sameProject(message.project_id, projectId)) {
        const project = this.project(message.project_id);
        throw new InboxError(
          "card_other_project",
          `Thread ${message.thread_id} is in project ${project?.name ?? message.project_id} (${project?.root ?? "?"}), not this card's: a card links threads of its own project only.`,
        );
      }
      if (!out.includes(message.thread_id)) out.push(message.thread_id);
    }
    return out;
  }

  /**
   * The references `prs` (each a PR: the card action's `pr`) and `refs` (any
   * source: an issue, a PR, …) name, through the source registry
   * (card-refs.ts), added to `known` each once: by URL, or by `ref` for a
   * forge (`owner/repo#12` as an issue and as a PR). A link-only ref (Jira,
   * YouTrack, a web link) is the same only by URL: its `ref` is a bare key or
   * a label, and DEMO-1 on two Jira sites are two issues. A link the person
   * gives is marked `by: "person"`, also when an agent linked it first (only
   * such a link's favicon is ever fetched); an agent's link is left unmarked.
   */
  private cardRefs(known: readonly InboxCardRef[], prs: readonly unknown[], refs: readonly unknown[], by: InboxAuthor): InboxCardRef[] {
    const out = [...known];
    const add = (value: unknown, hint: "pr" | "any") => {
      const ref = parseInboxCardRef(value, hint);
      if (!ref) {
        const field = hint === "pr" ? "pr" : "ref";
        const help = hint === "pr" ? INBOX_CARD_PR_HINT : INBOX_CARD_REF_HINT;
        throw new InboxError("validation_error", `${help} Not one: ${JSON.stringify(String(value).slice(0, 200))}.`, { field });
      }
      const person = by.kind === "person";
      const linked: InboxCardRef = { ...ref, via: hint === "pr" ? "pr" : "ref", ...(person ? { by: "person" as const } : {}) };
      const same = (k: InboxCardRef) => k.url === ref.url || (k.ref === ref.ref && !inboxCardRefIsLinkOnly(k) && !inboxCardRefIsLinkOnly(ref));
      const at = out.findIndex(same);
      if (at < 0) out.push(linked);
      else {
        // A PR first linked as context, then given as the card's own `pr`: it is the card's PR now (inboxCardShipPrs in core).
        if (hint === "pr" && out[at]!.via !== "pr") out[at] = { ...out[at]!, via: "pr" };
        // The person linking what an agent linked makes it theirs.
        if (person && out[at]!.by !== "person") out[at] = { ...out[at]!, by: "person" };
      }
    };
    for (const value of prs) add(value, "pr");
    for (const value of refs) add(value, "any");
    return out;
  }

  /** The PRs among a card's references, as step 1's `prs` (still written, for an older Inbox). */
  private prsOf(refs: readonly InboxCardRef[]): InboxCardPr[] {
    return refs.filter((ref) => ref.kind === "pr").map((ref) => ({ ref: ref.ref, url: ref.url }));
  }

  private cardText(value: unknown, field: string, max: number): string {
    const result = normalizeInboxCardText(value, field, max);
    if ("error" in result) throw new InboxError("validation_error", result.error, { field });
    return result.text;
  }

  private cardColumn(value: unknown): InboxCardColumn {
    // The ids before v2 (asked, designing, your_look, icebox, …) are still read, so an older agent keeps working.
    const column = inboxCardColumnOf(value);
    if (column === null) {
      throw new InboxError("validation_error", `column: one of ${Object.keys(INBOX_CARD_COLUMN_LABELS).join(", ")}.`, { field: "column" });
    }
    return column;
  }

  /**
   * A new card in `project_id`. From a thread (`threads`), the title defaults
   * to the thread's subject. Unless a column is given it starts in Todo when
   * an agent makes it (it took an ask) and in Backlog when the person does; a
   * live column, or Done for work already finished; Dropped never. An agent
   * that puts it in In review says what the person owes (`you`). The agent
   * that makes a card is the session it belongs to. Idempotent on
   * `idempotency_key` per project.
   */
  createCard(input: {
    project_id: string;
    by: InboxAuthor;
    title?: unknown;
    column?: unknown;
    say?: unknown;
    you?: unknown;
    threads?: readonly unknown[];
    prs?: readonly unknown[];
    refs?: readonly unknown[];
    idempotency_key?: unknown;
    notes?: unknown;
    /** The person's message that sends the new card to an agent (an older window's New card): checked before the card is written, one line for both. */
    send_thread_id?: unknown;
    /** The person's New card names its own `crd_` id, so what the agent will read shows before the card is made. */
    id?: unknown;
    /** The person's New card on a Board filtered to an initiative: it starts in that one (an `ini_` id; null or absent: none). */
    initiative?: unknown;
    /** The card tool's `initiative` (anyone, agents included): a name, matched or made (initiativePick); `""` is none. */
    initiative_name?: unknown;
    /** The Inbox whose Board the person made it on; none: its thread's, else its tag's, else its agent's. */
    inbox?: unknown;
  }): { card: InboxCard; replayed: boolean; tag_decided?: true } {
    const project = this.projectsById.get(input.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${input.project_id}.`);
    const byAgent = input.by.kind === "agent";
    const id = input.id ?? null;
    if (id !== null && (byAgent || !isInboxId("crd", id))) throw new InboxError("validation_error", "id: a crd_ id, from the person's New card.", { field: "id" });
    const givenInitiative = input.initiative !== undefined && input.initiative !== null;
    if (givenInitiative && byAgent) throw new InboxError("initiative_person_only", "Only the person puts a card in an initiative.", { field: "initiative" });
    const givenName = input.initiative_name !== undefined && input.initiative_name !== null;
    if (givenInitiative && givenName) throw new InboxError("validation_error", "initiative: an id or a name, not both.", { field: "initiative" });
    const initiativeById = givenInitiative ? this.liveInitiative(input.initiative).id : null;
    const sending = input.send_thread_id !== undefined && input.send_thread_id !== null;
    if (sending && byAgent) throw new InboxError("validation_error", "thread_id: only the person sends a card to an agent.", { field: "thread_id" });
    const target = sending ? this.cardSendTarget(project.id, input.send_thread_id) : null;
    const threads = this.cardThreads(input.threads ?? [], project.id);
    if (target && !threads.includes(target.thread)) threads.push(target.thread);
    const inbox =
      this.inboxes.asked(input.inbox) ??
      (threads.length > 0 ? this.inboxes.realInboxOf(threads[0]!) : initiativeById ? (this.initiativesById.get(initiativeById)!.inbox ?? INBOX_FIRST_ID) : this.inboxes.startsFor(input.by.kind === "agent" ? input.by.session : null));
    if (initiativeById) this.tagIn(initiativeById, inbox);
    // Made for a thread of a combined project: filed in that thread's folder, so an undo takes the card along.
    const owner = threads.length > 0 ? this.messages.get(threads[0]!)!.project_id : project.id;
    let titleValue = input.title;
    if ((titleValue === undefined || titleValue === null || titleValue === "") && threads.length > 0) {
      // The agent did not write the subject: characters a title refuses (bidi controls) are dropped, not refused.
      const subject = stripInboxCardRefusedChars(this.threadSubject(threads[0]!) ?? "");
      titleValue = [...subject.replace(/\s+/g, " ").trim()].slice(0, INBOX_CARD_TITLE_MAX).join("");
    }
    if (titleValue === undefined || titleValue === null || titleValue === "") {
      throw new InboxError("validation_error", "title: a short title (or thread_id, whose subject it takes).", { field: "title" });
    }
    const title = this.cardText(titleValue, "title", INBOX_CARD_TITLE_MAX);
    const rawKey = input.idempotency_key;
    if (rawKey !== undefined && rawKey !== null && typeof rawKey !== "string") throw new InboxError("validation_error", "idempotency_key: a string.", { field: "idempotency_key" });
    const key = typeof rawKey === "string" && rawKey.trim() !== "" ? rawKey.trim() : null;
    if (key !== null && ([...key].length > INBOX_CARD_KEY_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(key))) {
      throw new InboxError("validation_error", `idempotency_key: at most ${INBOX_CARD_KEY_MAX} characters, one line.`, { field: "idempotency_key" });
    }
    if (key !== null) {
      const known = this.cardByKey(project.id, key);
      if (known) {
        if (known.title !== title) throw new InboxError("idempotency_key_reused", "This idempotency_key made another card.", { card_id: known.id });
        // A retry that sends: the card the key made is sent now if it was not (sendCard is a no-op when it was).
        if (target) return { card: this.sendCard(known.id, { thread_id: input.send_thread_id }), replayed: true };
        return { card: known, replayed: true };
      }
    }
    if (id !== null && this.cards.has(id)) throw new InboxError("card_exists", `Card ${id} is another card.`);
    // Checked here, after a replay answered (a retry makes no initiative), and made only just before the card is written.
    const pick = givenName ? this.initiativePick(input.initiative_name, this.inboxes.means(inbox)) : null;
    // An agent's card is work it took on (Todo), the person's an idea (Backlog).
    const column = input.column === undefined || input.column === null ? (byAgent ? "todo" : "backlog") : this.cardColumn(input.column);
    if (column === "dropped") throw new InboxError("validation_error", "column: a new card starts in a live column (or done), never dropped.", { field: "column" });
    if (target && !isInboxCardLiveColumn(column)) throw new InboxError("validation_error", "thread_id: a card given to an agent is not finished.", { field: "thread_id" });
    const said = input.say === undefined || input.say === null ? null : this.cardText(input.say, "say", INBOX_CARD_LINE_MAX);
    const you: string | null = input.you === undefined || input.you === null ? null : this.cardText(input.you, "you", INBOX_CARD_LINE_MAX);
    if (you !== null && !isInboxCardPersonColumn(column)) throw this.youRefusal();
    if (byAgent && isInboxCardPersonColumn(column) && you === null) throw this.youRequired(column);
    const refs = this.cardRefs([], input.prs ?? [], input.refs ?? [], input.by);
    const prs = this.prsOf(refs);
    this.checkLinkCounts(threads.length, refs.length);
    // The last check that can refuse (notes) comes before a new initiative is made.
    const notes = this.cardNotes(input.notes);
    // Made for a thread the person tagged (`#Shape`, approval "board-hashtags"): it starts in that initiative,
    // over an agent's name (none is made for it) or "". Only the person's own pick on New card holds.
    const tagged = initiativeById === null ? this.threadTaggedInitiative(threads, this.inboxes.means(inbox)) : null;
    const initiative = tagged ? null : pick ? this.initiativeOfPick(pick, input.by, this.inboxes.means(inbox)) : initiativeById;
    const at = this.stamp();
    const card: InboxCard = {
      id: id ?? inboxId("crd"),
      project_id: owner,
      title,
      column: target ? "in_progress" : column,
      you,
      said,
      threads,
      prs,
      agent: target ? target.to : byAgent ? input.by : null,
      created_at: at,
      created_by: input.by,
      moved_at: at,
      moved_by: input.by,
      heard_at: at,
      heard_by: input.by,
      dropped: null,
      aside_from: null,
      idempotency_key: key,
      notes,
      sent: target ? { at, to: target.to, thread_id: target.thread, spoken: false, before: { column, moved_at: at, moved_by: input.by, agent: null, said, you: null } } : null,
      refs,
      ...(column === "done" && !target ? { done_prs: inboxCardDonePrs({ refs, prs }) } : {}),
      initiative,
    };
    this.inboxes.startIn(card.id, inbox);
    this.appendCard(card, at);
    if (tagged) {
      // The tag is what decided it, unless the agent named that very one.
      const agreed = pick !== null && "id" in pick && pick.id === tagged;
      return { card: this.setCardInitiative(card.id, tagged, { kind: "person" }), replayed: false, ...(agreed ? {} : { tag_decided: true as const }) };
    }
    return { card, replayed: false };
  }

  /**
   * One write to a card: any of a move (`column`), the agent's last word
   * (`say`), the person's line (`you`), a rename, more threads or PRs, and a
   * drop's `reason`. Every write counts as hearing from the card (`heard_at`).
   * `restore` (the person) puts a card in Dropped back where it was. The
   * rules (approval "inbox-board-columns-v2"):
   *  - an agent may put a card in Backlog, but moves one out of it only when
   *    an agent put it there (`moved_by`): what the person parked stays;
   *  - an agent drops with a reason; only the person restores what they dropped;
   *  - an agent that moves a card into In review says what the person owes
   *    (`you`), and `you` is kept only there.
   */
  updateCard(
    id: string,
    input: {
      by: InboxAuthor;
      column?: unknown;
      say?: unknown;
      you?: unknown;
      title?: unknown;
      threads?: readonly unknown[];
      prs?: readonly unknown[];
      refs?: readonly unknown[];
      reason?: unknown;
      restore?: boolean;
      notes?: unknown;
      /** The card tool's `initiative` (anyone): a name, matched or made (initiativePick); `""` takes the card out. */
      initiative_name?: unknown;
    },
  ): InboxCard {
    const card = this.cardToWrite(id);
    const byAgent = input.by.kind === "agent";
    const given = (value: unknown) => value !== undefined && value !== null;
    if (
      !given(input.column) &&
      !given(input.say) &&
      !given(input.you) &&
      !given(input.title) &&
      !(input.threads && input.threads.length > 0) &&
      !(input.prs && input.prs.length > 0) &&
      !(input.refs && input.refs.length > 0) &&
      input.notes === undefined &&
      !given(input.initiative_name) &&
      !input.restore
    ) {
      throw new InboxError("validation_error", "Nothing to change: pass column, say, you, title, thread_id, pr or initiative.");
    }
    let column = card.column;
    if (input.restore) {
      if (byAgent) throw new InboxError("card_person_only", "Only the person restores a cancelled card.");
      if (card.column !== "dropped") {
        throw new InboxError("validation_error", `This card is in ${INBOX_CARD_COLUMN_LABELS[card.column]}, not Cancelled: nothing to restore.`);
      }
      column = card.aside_from ?? "backlog";
    } else if (given(input.column)) {
      column = this.cardColumn(input.column);
    }
    const moves = column !== card.column;
    if (moves && byAgent) {
      if (card.column === "backlog" && card.moved_by?.kind === "person") {
        throw new InboxError(
          "card_backlog_person_only",
          "The person put this card in Backlog; only they move it out (they send it to an agent when it is to be done). You can still say or link.",
          { field: "column" },
        );
      }
      if (card.column === "dropped" && card.dropped?.by.kind === "person") {
        throw new InboxError("card_dropped_by_person", "The person cancelled this card; only they restore it. You can still say or link.");
      }
    }
    let dropped = card.dropped;
    if (moves && column === "dropped") {
      const reason = given(input.reason) ? this.cardText(input.reason, "reason", INBOX_CARD_REASON_MAX) : null;
      if (byAgent && reason === null) throw new InboxError("validation_error", "reason: an agent drops a card with a reason (one line the person reads).", { field: "reason" });
      const at = this.stamp();
      // An agent's drop waits for the person to see it; one they made is seen when made.
      dropped = { at, by: input.by, reason, seen_at: byAgent ? null : at };
    } else if (given(input.reason)) {
      throw new InboxError("validation_error", "reason: only with a drop (column dropped).", { field: "reason" });
    } else if (moves) {
      dropped = null;
    }
    let you = card.you;
    if (moves && !isInboxCardPersonColumn(column)) you = null;
    if (given(input.you)) {
      if (!isInboxCardPersonColumn(column)) throw this.youRefusal();
      you = this.cardText(input.you, "you", INBOX_CARD_LINE_MAX);
    } else if (moves && byAgent && isInboxCardPersonColumn(column)) {
      throw this.youRequired(column);
    }
    const said = given(input.say) ? this.cardText(input.say, "say", INBOX_CARD_LINE_MAX) : card.said;
    const title = given(input.title) ? this.cardText(input.title, "title", INBOX_CARD_TITLE_MAX) : card.title;
    const threads = [...card.threads];
    const linked = (thread: unknown) => typeof thread === "string" && card.threads.includes(this.messages.get(thread.trim())?.thread_id ?? "");
    for (const thread of this.cardThreads((input.threads ?? []).filter((thread) => !linked(thread)), card.project_id)) if (!threads.includes(thread)) threads.push(thread);
    const refs = this.cardRefs(inboxCardRefsOf(card), input.prs ?? [], input.refs ?? [], input.by);
    const prs = this.prsOf(refs);
    this.checkLinkCounts(threads.length, refs.length);
    const notes = input.notes === undefined ? card.notes : this.cardNotes(input.notes);
    // Made (when new) only now, with nothing left to refuse the card's write.
    const pick = given(input.initiative_name) ? this.initiativePick(input.initiative_name, this.inboxes.inboxOf(card.id)) : null;
    const picked = pick ? { initiative: this.initiativeOfPick(pick, input.by, this.inboxes.inboxOf(card.id)) } : {};
    const at = this.stamp();
    // Leaving a live column (or Done) for Dropped remembers it, so restoring goes back there.
    const asideFrom =
      moves && column === "dropped"
        ? isInboxCardLiveColumn(card.column) || card.column === "done"
          ? card.column
          : card.aside_from
        : moves
          ? null
          : card.aside_from;
    const next: InboxCard = {
      ...card,
      title,
      column,
      you,
      said,
      threads,
      prs,
      refs,
      moved_at: moves ? at : card.moved_at,
      moved_by: moves ? input.by : (card.moved_by ?? null),
      heard_at: at,
      heard_by: input.by,
      dropped,
      aside_from: asideFrom,
      notes,
      ...(moves && card.unsent ? { unsent: null } : {}),
      ...picked,
      // Into Done by hand (anyone's ship, a restore to Done): its PRs then never move it there again by themselves.
      ...(moves && column === "done" ? { done_prs: inboxCardDonePrs({ refs, prs }, card.done_prs) } : {}),
    };
    this.appendCard(next, at);
    // A thread the person tagged, linked now to a card in none: the card goes in that initiative.
    const added = threads.filter((thread) => !card.threads.includes(thread));
    const tagged = added.length > 0 && this.cardWire(next).initiative === null ? this.threadTaggedInitiative(added, this.inboxes.inboxOf(card.id)) : null;
    if (tagged) return this.setCardInitiative(id, tagged, { kind: "person" });
    return this.cards.get(id) ?? next;
  }

  /**
   * The person's bulk move (the Board's select mode, `POST /api/inbox/cards/move`): every card to its column, or
   * none. Every move is checked before anything is written: the card is here, its project too, the column is one
   * `updateCard` takes from the person (any but Cancelled, which takes a card's own reason), and no card is named
   * twice. One refused refuses them all, with nothing written. Then, in this one call with nothing awaited between,
   * each card that changes column is written as `updateCard` writes a person's move; a card already in its column is
   * left as it is (no line). Answers every card named, as it is now, in the order asked.
   */
  moveCards(moves: readonly { id: unknown; column: unknown }[], by: InboxAuthor): InboxCard[] {
    if (by.kind !== "person") throw new InboxError("card_person_only", "Only the person moves cards together.");
    if (moves.length === 0) throw new InboxError("validation_error", "moves: at least one card.", { field: "moves" });
    const named = new Set<string>();
    const planned = moves.map(({ id, column }) => {
      const card = typeof id === "string" ? this.cards.get(id) : undefined;
      if (!card) throw new InboxError("card_not_found", `No card ${String(id)}.`);
      if (card.moved_to) throw cardMovedError(card);
      if (named.has(card.id)) throw new InboxError("validation_error", `Card ${card.id} is named twice.`, { field: "moves" });
      named.add(card.id);
      if (!this.projectsById.has(card.project_id)) throw new InboxError("project_not_found", `No project ${card.project_id}.`);
      const to = this.cardColumn(column);
      if (to === "dropped") throw new InboxError("validation_error", "column: a card is cancelled on its own, with its reason.", { field: "column" });
      return { card, to };
    });
    return planned.map(({ card, to }) => (card.column === to ? card : this.updateCard(card.id, { by, column: to })));
  }

  /**
   * The person took a link off a card (the opened card's Remove): the ref with
   * that `url`. Its PRs are read again from what is left (`prs`, for an older
   * Inbox). A link already gone changes nothing, so a retry after a lost
   * answer writes no second line. The history says "Removed …".
   */
  unlinkCardRef(id: string, url: unknown): InboxCard {
    const card = this.cardToWrite(id);
    if (typeof url !== "string" || !url.trim()) throw new InboxError("validation_error", "url: the address of the link to remove.", { field: "url" });
    const refs = inboxCardRefsOf(card);
    const kept = refs.filter((ref) => ref.url !== url.trim());
    if (kept.length === refs.length) return card;
    const at = this.stamp();
    const next: InboxCard = { ...card, refs: kept, prs: this.prsOf(kept), heard_at: at, heard_by: { kind: "person" } };
    this.appendCard(next, at);
    return next;
  }

  /** Hashtags: one tag of a message's first line (`firstLineTagKeys`), indexed to its thread at `seq` (`tagThreads`). Code holds no tag. */
  private indexTag(key: string, threadId: string, seq: number): void {
    let entry = this.tagThreads.get(key);
    if (!entry) this.tagThreads.set(key, (entry = { latest: new Map(), order: [] }));
    if ((entry.latest.get(threadId) ?? -1) >= seq) return;
    entry.latest.set(threadId, seq);
    entry.order.push(threadId);
    if (entry.order.length > 2 * entry.latest.size + 16) {
      // Keep each thread's last entry only, in order.
      const seen = new Set<string>();
      entry.order = entry.order.reverse().filter((id) => !seen.has(id) && !!seen.add(id)).reverse();
    }
  }

  /**
   * Hashtags: for each live initiative that a message tags, the latest-tagged threads (at most `limit`,
   * thread ids, newest tag first) that `linked` (its cards' threads) leaves out, and `total`, how many such
   * threads there are. Walks the index from its newest end and stops at `limit`: no sort, no message parsed,
   * so a tag used in thousands of threads costs the same as one used in a few.
   */
  initiativeThreads(options: { inbox: InboxScope; limit?: number; linked?: (initiativeId: string) => ReadonlySet<string> | undefined }): Record<string, { threads: string[]; total: number }>;
  initiativeThreads(options: { inbox?: InboxScope; limit?: number; linked?: (initiativeId: string) => ReadonlySet<string> | undefined } = {}): Record<string, { threads: string[]; total: number }> {
    const limit = options.limit ?? Infinity;
    const out: Record<string, { threads: string[]; total: number }> = {};
    for (const initiative of this.madeIn(options.inbox ?? "all")) {
      if (initiative.deleted_at !== null) continue;
      const entry = this.tagThreads.get(inboxInitiativeTagKey(initiative.name));
      if (!entry || entry.latest.size === 0) continue;
      const inbox = initiative.inbox ?? INBOX_FIRST_ID;
      const linked = options.linked?.(initiative.id);
      let total = entry.latest.size;
      if (this.inboxes.places.active()) total = [...entry.latest.keys()].filter((id) => this.inboxes.holds(inbox, id)).length;
      if (linked) for (const id of linked) if (entry.latest.has(id) && this.inboxes.holds(inbox, id)) total--;
      const threads: string[] = [];
      const seen = new Set<string>();
      for (let i = entry.order.length - 1; i >= 0 && threads.length < limit; i--) {
        const id = entry.order[i]!;
        if (seen.has(id)) continue;
        seen.add(id);
        if (linked?.has(id) || !this.inboxes.holds(inbox, id)) continue;
        // A delete reloads the store, so every indexed thread exists; checked anyway, cheaply.
        if (this.isThreadRoot(id)) threads.push(id);
      }
      if (total > 0) out[initiative.id] = { threads, total };
    }
    return out;
  }

  /**
   * Hashtags (approval "board-hashtags"): the person's message in a thread
   * that tags a live initiative (`#Shape`; the last one wins) puts the
   * thread's cards in it, as if the person set it on each (a history line
   * each). A cancelled card stays as it is.
   */
  private tagThreadCards(threadId: string, words: string): void {
    const tagged = inboxTaggedInitiative(words, this.madeIn(this.inboxes.inboxOf(threadId)));
    if (!tagged) return;
    for (const card of [...this.cards.values()]) {
      if (card.moved_to || card.column === "dropped" || !card.threads.includes(threadId) || this.inboxes.inboxOf(card.id) !== this.inboxes.inboxOf(threadId)) continue;
      if (this.cardWire(card).initiative === tagged.id) continue;
      this.setCardInitiative(card.id, tagged.id, { kind: "person" });
    }
  }

  /** The initiative of `inbox` the person's latest tag in any of `threads` names (newest message first), or null. */
  private threadTaggedInitiative(threads: readonly string[], inbox: InboxBoxId): string | null {
    const live = this.madeIn(inbox);
    if (!live.some((i) => i.deleted_at === null)) return null;
    let best: { seq: number; id: string } | null = null;
    for (const thread of threads) {
      const messages = this.threadMessages(thread);
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]!;
        if (!isPersonAuthor(message.author)) continue;
        // New thread from this message quotes the agent's words: a #tag there is not the person's.
        if (isNewThreadFromMessageAsk(personWords(message.body))) continue;
        const found = inboxTaggedInitiative(personWords(message.body), live);
        if (!found) continue;
        const seq = this.messageSeq.get(message.id) ?? 0;
        if (!best || seq > best.seq) best = { seq, id: found.id };
        break;
      }
    }
    return best?.id ?? null;
  }

  private cardNotes(value: unknown): string | null {
    const result = normalizeInboxCardNotes(value);
    if ("error" in result) throw new InboxError("validation_error", result.error, { field: "notes" });
    return result.notes;
  }

  private cardLinesOf(card: InboxCard): { seq: number; card: InboxCard }[] {
    const project = this.projectsById.get(card.project_id);
    return (project ? this.log.cardLines(project, card.id) : []).sort((a, b) => a.seq - b.seq);
  }

  /**
   * What happened to a card, newest first (the opened card's History). Read
   * from its project's cards.jsonl when asked (one card opened), so memory
   * holds only each card's latest snapshot, never every line of every card.
   */
  cardHistory(id: string): InboxCardHistoryEntry[] {
    const card = this.cards.get(id);
    if (!card) return [];
    const lines = this.cardLinesOf(card);
    // A line an Inbox from before initiatives wrote has no `initiative`: the card kept its own (as apply reads it).
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]!.card;
      const kept = i > 0 && raw.initiative === undefined ? lines[i - 1]!.card.initiative : raw.initiative;
      const priority = i > 0 && raw.priority === undefined ? lines[i - 1]!.card.priority : raw.priority;
      lines[i] = { seq: lines[i]!.seq, card: readInboxCard({ ...raw, initiative: kept, ...(priority === undefined ? {} : { priority }) }) };
    }
    return inboxCardHistory(lines.length > 0 ? lines.map((line) => line.card) : [card]);
  }

  /**
   * The person gave a card to an agent: `thread_id` is their message for it (a thread they just started, its body
   * inboxCardStartBody, or a message in the card's own thread), addressed to one session. The card links the thread,
   * becomes that agent's (`agent`, so its `card list` shows it) and stands in In progress, as the person's move.
   * `sent` keeps what it was before, for a take-back. Only the person gives, only a card not finished, only into a
   * thread the person wrote in, which may be in another project: the card stays in its own.
   */
  sendCard(id: string, input: { thread_id: unknown; session_name?: unknown }): InboxCard {
    const card = this.cardToWrite(id);
    const { message, thread, to } = this.cardSendTarget(null, input.thread_id, card.threads);
    // A retry of the same send, after an answer that was lost, changes nothing.
    if (isInboxCardSentWaiting(card) && this.cardMessage(card)?.id === message) return card;
    if (!isInboxCardGivable(card)) {
      throw new InboxError("validation_error", `This card is in ${INBOX_CARD_COLUMN_LABELS[card.column]}: only a card that is not finished is given to an agent.`, { field: "op" });
    }
    const at = this.stamp();
    const moves = card.column !== "in_progress";
    // A failed start's thread goes from the card with the next give.
    const failed = card.unsent?.why ? card.unsent.thread_id : null;
    const linked = card.threads.filter((t) => t === thread || t !== failed);
    const launch = card.route && "launch" in card.route.to ? card.route.to.launch : null;
    const { before: _before, ...earlier } = card.sent ?? {};
    const next: InboxCard = {
      ...card,
      column: "in_progress",
      moved_at: moves ? at : card.moved_at,
      moved_by: moves ? { kind: "person" } : (card.moved_by ?? null),
      threads: linked.includes(thread) ? linked : [...linked, thread],
      agent: to,
      said: null,
      you: null,
      heard_at: at,
      heard_by: { kind: "person" },
      sent: {
        at,
        to,
        thread_id: thread,
        message_id: message,
        spoken: false,
        ...(input.session_name ? { session_name: this.cardText(input.session_name, "session_name", 200) } : {}),
        ...(card.route ? { key: card.route.key } : {}),
        ...(launch ? { launch } : {}),
        before: { column: card.column, moved_at: card.moved_at, moved_by: card.moved_by ?? null, agent: card.agent, said: card.said, you: card.you, ...(card.sent ? { sent: earlier as InboxCardSent } : {}) },
      },
      route: null,
      ...(card.unsent ? { unsent: null } : {}),
      ...(card.owed ? { owed: null } : {}),
    };
    this.checkLinkCounts(next.threads.length, next.refs.length);
    this.appendCard(next, at);
    return next;
  }

  /**
   * Before the message that gives a card is written (compose's Send, or New message in its thread, with `card`): the
   * card is still on its way by this very route. Given to another meanwhile, moved to Done or cancelled, nothing is sent.
   */
  checkCardGive(give: InboxCardGive): void {
    const card = this.cardToWrite(give.id);
    if (card.sent?.key === give.key) return;
    if (card.route?.key !== give.key) throw new InboxError("card_sent", "This card was given already.");
    if (!isInboxCardGivable(card)) throw new InboxError("card_not_givable", `This card is in ${INBOX_CARD_COLUMN_LABELS[card.column]}.`);
    this.checkLinkCounts(card.threads.length + 1, 0);
  }

  /** Its message is written (now, or by an earlier try whose answer was lost): the card is given, in the same call. */
  cardGiven(give: InboxCardGive, message: InboxMessage): InboxCard | null {
    const card = this.cards.get(give.id);
    if (!card) return null;
    if (card.route?.key !== give.key || message.taken_back_at) return card.sent?.key === give.key ? card : null;
    return this.sendCard(card.id, { thread_id: message.id, session_name: give.session_name });
  }

  /**
   * Where a card goes when the person sends it: `threadId` is the person's
   * message for it (a thread they started, or a New message in the card's
   * thread), in `projectId` (null: any project here) or already on the card (`linked`: a thread linked
   * while two projects were combined stays linked after an undo), addressed
   * to one agent session. Checked before anything is written, so a refused
   * send leaves no card and no line.
   */
  private cardSendTarget(projectId: string | null, threadId: unknown, linked: readonly string[] = []): { message: string; thread: string; to: InboxAuthor } {
    const sentMessage = typeof threadId === "string" ? this.messages.get(threadId.trim()) : undefined;
    const [thread] = sentMessage && linked.includes(sentMessage.thread_id) ? [sentMessage.thread_id] : this.cardThreads([threadId], projectId ?? sentMessage?.project_id ?? "");
    if (!sentMessage || !isPersonAuthor(sentMessage.author) || !sentMessage.to || (sentMessage.id === sentMessage.thread_id && !sentMessage.started_by_person)) {
      throw new InboxError("validation_error", "thread_id: the person's message for this card (a thread they started, or a message in its thread), addressed to one agent session.", { field: "thread_id" });
    }
    return { message: sentMessage.id, thread: thread!, to: { kind: "agent", host: sentMessage.to.host, session: sentMessage.to.session, name: INBOX_HOST_NAMES[sentMessage.to.host] ?? null } };
  }

  /**
   * Who the person is giving the card to, or null to clear it. The same agent again keeps the one held, with its key:
   * two windows that give one card to one agent send one message. Another agent is taken only from a window that saw the
   * one held (`instead`, its key), and a card sent already only from one that saw that send (`sent`) and after its
   * message was taken back: what the first agent has never goes to a second. `callOff`: as in `unsendCard`.
   */
  setCardRoute(id: string, route: { to: unknown; machine?: unknown; machine_name?: unknown; sent?: unknown; picked_up?: unknown; instead?: unknown } | null, by: InboxAuthor, callOff?: (message: InboxMessage) => void): InboxCard {
    if (by.kind !== "person") throw new InboxError("card_person_only", "Only the person gives a card to an agent.");
    let card = this.cardToWrite(id);
    if (route === null) {
      if (!card.route) return card;
      this.appendCard({ ...card, route: null }, this.stamp());
      return this.cards.get(id) ?? card;
    }
    if (!isInboxCardGivable(card)) throw new InboxError("card_not_givable", `This card is in ${INBOX_CARD_COLUMN_LABELS[card.column]}: only a card that is not finished is given to an agent.`);
    if (card.sent && route.sent !== card.sent.at) throw new InboxError("card_sent", "This card was given already.");
    // The person gave it on because the window showed nobody had taken it (absent: an older window).
    if (route.picked_up === false && this.cardPickedUp(card)) throw new InboxError("agent_has_it", "The agent already has this message.");
    // An Inbox that stopped between the message and the card's own line: the card was given by it.
    const written = card.route ? this.keyed(`card-start:${card.route.key}`).find((m) => !m.taken_back_at) : undefined;
    if (written && this.cardGiven({ id, key: card.route!.key }, written)) throw new InboxError("card_sent", "This card was given already.");
    const to = readInboxCardRouteTo(route.to);
    if (!to) throw new InboxError("validation_error", "to: a running session (session, host, name) or a new one (launch).", { field: "to" });
    const far = route.machine !== undefined && route.machine !== null;
    if (far && !isInboxId("ibx", route.machine)) throw new InboxError("validation_error", "machine: an ibx_ id.", { field: "machine" });
    const at = this.stamp();
    const next: InboxCardRoute = {
      key: randomUUID(),
      at,
      ...(far ? { machine: route.machine as string, machine_name: this.cardText(route.machine_name, "machine_name", 200), card: inboxId("crd") } : {}),
      to,
    };
    if (card.route && sameInboxCardRoute(card.route, next)) return card;
    if (card.route && route.instead !== card.route.key) throw new InboxError("card_sent", "This card is being given in another window.");
    const waits = card.sent && !this.cardSpokenFor(card) ? this.cardMessage(card) : null;
    if (waits && !waits.delivery) {
      if (this.handover.holder(waits)) {
        // On its way into the first agent's session, or claimed by one that is gone: then it is owed to nobody.
        if (this.deliveryPresence?.askerLive(waits.to!.session) !== false) throw new InboxError("agent_has_it", "The agent already has this message.");
        this.appendMessage({ ...waits, passed_on: true, deliver_now_at: null }, at);
      } else if (!this.agentHas(waits)) {
        if (isInboxCardSentWaiting(card)) throw new InboxError("card_sent", "This card was given already.");
        // Moved by hand while its message still waited: that agent must not get it as well.
        card = this.unsendCard(id, card.sent!.at, by, callOff);
      }
    }
    if (card.owed) {
      const owed = card.owed.message_id;
      card = this.settleCard(id)!;
      if (card.sent?.message_id === owed) throw new InboxError("agent_has_it", "The agent already has this message.");
      if (card.owed) card = this.cardOwedToNobody(card, callOff);
    }
    const earlier = this.cardEarlier(card, "session" in to ? to.session : null);
    this.appendCard({ ...card, route: { ...next, ...(earlier ? { earlier } : {}) } }, at);
    return this.cards.get(id) ?? card;
  }

  /**
   * A card of a linked computer, sent to an agent here: made here under the id its route named, with what it held. Asked
   * again before anything was written to it here, it takes what the card holds now (its words changed on the way);
   * after that it is left as it is.
   */
  takeCard(input: Record<string, unknown> & { project_id: string }): { card: InboxCard; replayed: boolean } {
    const project = this.projectsById.get(input.project_id);
    if (!project) throw new InboxError("project_not_found", `No project ${input.project_id}.`);
    if (!isInboxId("crd", input.id)) throw new InboxError("validation_error", "id: a crd_ id.", { field: "id" });
    const from = readInboxCardMovedFrom(input.moved_from);
    if (!from) throw new InboxError("validation_error", "moved_from: the card it was, and its computer.", { field: "moved_from" });
    const known = this.cards.get(input.id);
    if (known && (known.moved_from?.card !== from.card || known.moved_to)) throw new InboxError("card_exists", `Card ${input.id} is another card.`);
    if (known && (known.sent || known.heard_at !== known.moved_from!.at)) return { card: known, replayed: true };
    const person: InboxAuthor = { kind: "person" };
    let refs: InboxCardRef[] = [];
    for (const ref of Array.isArray(input.refs) ? (input.refs as Partial<InboxCardRef>[]) : []) {
      const by: InboxAuthor = ref?.by === "person" ? person : { kind: "agent", host: null, session: null, name: null };
      refs = this.cardRefs(refs, ref?.via === "pr" ? [ref.url] : [], ref?.via === "pr" ? [] : [ref?.url], by);
    }
    this.checkLinkCounts(0, refs.length);
    const title = this.cardText(input.title, "title", INBOX_CARD_TITLE_MAX);
    const notes = this.cardNotes(input.notes);
    const column = this.cardColumn(input.column);
    if (!isInboxCardLiveColumn(column)) throw new InboxError("validation_error", "column: only a card that is not finished is given to an agent.", { field: "column" });
    const priority = input.priority === undefined || input.priority === null ? null : input.priority;
    if (priority !== null && !isInboxCardPriority(priority)) throw new InboxError("validation_error", "priority: urgent, high, medium, low or null.", { field: "priority" });
    const route = input.route as { key?: unknown; to?: unknown } | null | undefined;
    const to = readInboxCardRouteTo(route?.to);
    if (!to || typeof route?.key !== "string" || !/^[0-9a-f-]{36}$/.test(route.key)) throw new InboxError("validation_error", "route: who the card goes to, with its key.", { field: "route" });
    const inbox = this.inboxes.asked(input.inbox) ?? this.inboxes.startsFor("session" in to ? to.session : null);
    const pick = input.initiative_name === undefined || input.initiative_name === null || input.initiative_name === "" ? null : this.initiativePick(input.initiative_name, this.inboxes.means(inbox));
    const initiative = pick ? this.initiativeOfPick(pick, person, this.inboxes.means(inbox)) : null;
    const at = this.stamp();
    const { history, ...origin } = from;
    const card: InboxCard = {
      id: input.id,
      project_id: project.id,
      title,
      column,
      you: null,
      said: null,
      threads: [],
      prs: this.prsOf(refs),
      agent: null,
      created_at: typeof input.created_at === "string" && !Number.isNaN(Date.parse(input.created_at)) ? input.created_at : at,
      created_by: readInboxCardAuthor(input.created_by) ?? person,
      moved_at: at,
      moved_by: person,
      heard_at: at,
      heard_by: person,
      dropped: null,
      aside_from: null,
      idempotency_key: null,
      notes,
      sent: null,
      refs,
      initiative,
      ...(priority === null ? {} : { priority, priority_at: at }),
      route: { key: route.key, at, to, ...(from.earlier ? { earlier: from.earlier } : {}) },
      // The history goes on the card's first line only.
      moved_from: { ...origin, at, ...(history && !known ? { history } : {}) },
    };
    this.appendCard(card, at);
    return { card: this.cards.get(card.id) ?? card, replayed: false };
  }

  /**
   * The card went to a linked computer (`takeCard` there answered): it leaves this Board. `was`: what was carried
   * (inboxCardCarried of the card as read). A card
   * changed since then is refused (`card_changed`) with nothing written, so no edit is lost on the way. So is one whose
   * route no longer names that card (given to another meanwhile); the copy made there then goes back the same way.
   */
  retireCard(id: string, input: { machine?: unknown; machine_name?: unknown; card?: unknown; was?: unknown }, by: InboxAuthor): InboxCard {
    if (by.kind !== "person") throw new InboxError("card_person_only", "Only the person sends a card to another computer.");
    const card = this.cards.get(id);
    if (!card) throw new InboxError("card_not_found", `No card ${id}.`);
    if (!isInboxId("ibx", input.machine) || !isInboxId("crd", input.card)) throw new InboxError("validation_error", "machine and card: where it is now.", { field: "card" });
    if (card.moved_to) {
      if (card.moved_to.card === input.card) return card;
      throw cardMovedError(card);
    }
    const back = card.moved_from?.card === input.card && !card.sent;
    if (!back && card.route?.card !== input.card) throw new InboxError("card_sent", "This card was given already.");
    if (!back && (input.was !== inboxCardCarried(this.cardWire(card)) || !isInboxCardGivable(card))) throw new InboxError("card_changed", "The card changed while it was being sent.");
    const at = this.stamp();
    const next: InboxCard = { ...card, route: null, moved_to: { machine: input.machine, machine_name: this.cardText(input.machine_name, "machine_name", 200), card: input.card, at } };
    this.appendCard(next, at);
    return this.cards.get(id) ?? next;
  }

  /**
   * Take back: the message that gave the card is taken back, and the card stands as it did before; refused once its
   * agent picked it up (`cardPickedUp`). `sent`: the send the person saw. The thread it began goes from the card with
   * it; one that holds more stays. A new session started for it is called off in this same step (`callOff`, the
   * server's: from then on it gets no message, and it is ended after).
   */
  unsendCard(id: string, sent: unknown, by: InboxAuthor, callOff?: (message: InboxMessage) => void): InboxCard {
    if (by.kind !== "person") throw new InboxError("card_person_only", "Only the person takes a card back.");
    const card = this.cardToWrite(id);
    if (!card.sent || card.sent.at !== sent) throw new InboxError("card_sent", "This card was given already.");
    const message = this.cardMessage(card);
    if (!message) throw new InboxError("cannot_take_back", "The message that gave this card is not there any more.");
    if (this.cardPickedUp(card)) throw new InboxError("agent_has_it", "The agent already has this message.");
    if (message.launch && callOff) {
      callOff(message);
      this.cardBack(card);
    } else this.takeBack(message.id);
    return this.cards.get(id)!;
  }

  /**
   * Whether the agent a card was given to has it, or may: the one rule for Take back, for a second give and for what
   * the Board says (`picked_up`). It has the message, a connection or a wake holds it for that agent, it runs in an app
   * that was handed the message, or it wrote on the card.
   */
  cardPickedUp(card: InboxCard): boolean {
    if (!card.sent) return false;
    if (this.cardSpokenFor(card)) return true;
    const message = this.cardMessage(card);
    return !message || this.agentHas(message);
  }

  /** The agent the card was given to wrote on it since. A give of an older Inbox does not say whose word it was. */
  private cardSpokenFor(card: InboxCard): boolean {
    return card.sent!.spoken ?? this.anyoneWrote(card);
  }

  /** Whether `author` is the agent a card was given to, under its own session id or the one its conversation goes on under. */
  private isHolder(sent: Pick<InboxCardSent, "to">, author: InboxAuthor | null | undefined): boolean {
    const to = sent.to.kind === "agent" ? sent.to.session : null;
    const by = author?.kind === "agent" ? author.session : null;
    return !!to && !!by && (by === to || this.deliveryPresence?.standsInFor?.(by).includes(to) === true);
  }

  /** The last agent that really had this card. Named by `next`, the session it goes to now, when that is the same agent. */
  private cardEarlier(card: InboxCard, next: string | null): InboxCardEarlier | null {
    const lines = this.cardLinesOf(card).map((line) => readInboxCard(line.card));
    // Taken back, or never got there: as inboxCardHistory reads it.
    const undone = new Set<string>();
    for (let i = 1; i < lines.length; i++) {
      const was = lines[i - 1]!.sent;
      if (was && (!lines[i]!.sent || lines[i]!.sent!.at < was.at)) undone.add(was.at);
    }
    for (const line of lines.reverse()) {
      const { sent } = line;
      if (sent && undone.has(sent.at)) continue;
      // Its newest line decides for a give.
      if (sent) undone.add(sent.at);
      const agent = sent ? (this.agentHad(line) ? sent.to : null) : inboxCardHolder(line);
      if (agent?.kind !== "agent") continue;
      const own = (id: string) => this.threadMessages(id).some((m) => this.isHolder({ to: agent }, m.author));
      const thread = [...(sent ? [sent.thread_id] : []), ...line.threads.filter(own).reverse()].find((id) => this.isThreadRoot(id));
      const same = next !== null && this.isHolder({ to: agent }, { kind: "agent", host: null, session: next, name: null });
      return { name: inboxAgentName(agent).replace(/\s+/g, " ").trim(), session: same ? next : agent.session, ...(thread ? { thread } : {}) };
    }
    return card.moved_from?.earlier ?? null;
  }

  private agentHad(card: InboxCard): boolean {
    if (this.cardSpokenFor(card)) return true;
    const message = this.messages.get(card.sent!.message_id ?? "") ?? this.cardMessage(card);
    return !message || (!message.taken_back_at && this.agentHas(message));
  }

  private anyoneWrote(card: InboxCard): boolean {
    return (card.moved_at > card.sent!.at && this.isHolder(card.sent!, card.moved_by)) || !!card.said || !!card.you || (card.heard_by?.kind === "agent" && card.heard_at > card.sent!.at);
  }

  private agentHas(message: InboxMessage): boolean {
    if (message.passed_on && !message.delivery) return false;
    const held = this.heldBy(message);
    // A mark past it, made by another agent of the thread, is not the one it is for having it.
    if (held && (held.session !== null || !message.to || !this.pendingFor(message, message.to.session, {}))) return true;
    if (this.handover.holder(message)) return true;
    const { launch, to } = message;
    if (launch?.session_ref && !launch.deleted_at && (inboxLaunchInT3(launch) || inboxLaunchInOrca(launch))) return true;
    return !!to && this.goneOrClaimed(message.id, to.session);
  }

  /** The cards given to an agent, each with whether it was picked up: when this changes the server tells the windows. */
  cardsGiven(): string[] {
    return [...this.cards.values()].flatMap((card) => (card.sent && !card.moved_to && isInboxCardGivable(card) ? [`${card.id} ${this.cardPickedUp(card) ? "picked up" : "waits"}`] : []));
  }

  /** The message that gave this card to its agent, while it is there. */
  cardMessage(card: InboxCard): InboxMessage | null {
    const id = card.sent?.message_id;
    if (!id) return this.threadMessages(card.sent?.thread_id ?? "").findLast((m) => this.sentCard(card, m)) ?? null;
    const message = this.messages.get(id);
    return message && !message.taken_back_at ? message : null;
  }

  /** Whether `message` gave this card. A card an older Inbox gave names only the session it went to. */
  private sentCard(card: InboxCard, message: InboxMessage): boolean {
    const sent = card.sent;
    if (sent?.message_id) return sent.message_id === message.id;
    return !!sent && sent.thread_id === message.thread_id && sent.to.kind === "agent" && isPersonAuthor(message.author) && !isInboxNote(message) && message.to?.session === sent.to.session && message.created_at <= sent.at;
  }

  /** Who asked what the person owes on this card, when that was after its give. */
  private askedSince(card: InboxCard): InboxAuthor | null {
    const history = this.cardHistory(card.id);
    const since = history.slice(0, history.findIndex((entry) => entry.kind === "sent"));
    return since.find((entry) => (entry.kind === "you" ? entry.text : entry.kind === "moved" ? entry.you : null) === card.you)?.by ?? null;
  }

  /** A card its agent does not have after all, as it stood before it was given; moved by hand since, in its column now. */
  private cardBack(card: InboxCard, unsent: InboxCardUnsent | null = null, owed: InboxMessage | null = null): void {
    const at = this.stamp();
    const thread = card.sent!.thread_id;
    // A failed start's thread stays: it says why, and can start it again. One whose first message was taken back is gone.
    const gone = !unsent?.why && this.threadMessages(thread).length === 0;
    const threads = gone ? card.threads.filter((t) => t !== thread) : card.threads;
    const { sent: earlier, ...stood } = card.sent!.before ?? { agent: null, said: null, you: null };
    // What another agent, mostly the one before, wrote on it meanwhile stays.
    const others = this.cardSpokenFor(card) ? null : card;
    const said = others?.said ?? stood.said;
    const before = isInboxCardSentWaiting(card) ? { ...stood, said } : { agent: stood.agent, said, you: isInboxCardPersonColumn(card.column) ? (others?.you ?? stood.you) : null };
    // An agent that had it before this give has it still.
    const had = earlier && this.cardMessage({ ...card, sent: earlier });
    const back = had && this.agentHas(had) ? earlier : null;
    const asked = !!unsent && !!back && !!before.you && this.isHolder(back, this.askedSince(card));
    this.appendCard({ ...card, ...before, sent: back, threads, heard_at: at, heard_by: { kind: "person" }, ...(unsent ? { unsent } : {}), ...(owed ? { owed: { thread_id: owed.thread_id, message_id: owed.id } } : {}) }, at);
    // The failed give is in the card's history; the question waits on the person.
    if (asked) this.appendCard({ ...this.cards.get(card.id)!, unsent: null }, this.stamp());
  }

  /**
   * Cards given to an agent that never got them go back to their columns, saying so: a new session that did not start
   * (`notStarted`: why, from its launch), or a running one that ended, or was stopped since (`stoppedAt`), before it took the message, which is taken back
   * so it can go to another. A message that can't be (its thread holds later ones), or one an older Inbox sent, stays
   * in its thread. One that may have it all the same is left. Answers how many went back.
   */
  returnUnsentCards(notStarted: (root: InboxMessage) => string | null, stoppedAt: (session: string) => number | null = () => null): number {
    let count = 0;
    for (const card of [...this.cards.values()]) {
      // A claim on disk writes no line: its agent may have come back and taken it.
      if (card.owed) this.settleCard(card.id);
      // Moved by another agent, it still waits for the one it was given to.
      const waits = isInboxCardSentWaiting(card) || (!!card.sent && card.moved_by?.kind === "agent" && isInboxCardGivable(card) && !this.cardSpokenFor(card));
      if (!waits || card.moved_to) continue;
      const message = this.cardMessage(card);
      if (message?.delivery) continue;
      const sent = card.sent!;
      let why: string | null = null;
      let stopped: number | null = null;
      if (message?.launch) {
        why = notStarted(message);
        if (why === null) continue;
      } else if (message) {
        const at = message.to ? stoppedAt(message.to.session) : null;
        if (at !== null && at >= Date.parse(sent.at)) stopped = at;
        const delivery = this.listRow(message.thread_id)?.delivery;
        const ended = delivery?.reason === "undelivered" && this.messages.get(delivery.message_id)?.to?.session === message.to?.session;
        if ((!ended && stopped === null) || this.cardPickedUp(card)) continue;
        // Its message is gone (its thread was deleted, or a stop came between a take-back's two lines).
      } else if (!sent.before) continue;
      const agent = sent.to as Extract<InboxAuthor, { kind: "agent" }>;
      const unsent: InboxCardUnsent = {
        at: this.now().toISOString(),
        to: sent.launch ? { launch: sent.launch } : { session: agent.session!, host: agent.host!, name: sent.session_name ?? null },
        thread_id: sent.thread_id,
        why,
      };
      const goes = message && !message.launch && sent.message_id && this.takeBackable(message.id);
      this.cardBack(card, unsent, message);
      if (goes) this.takeBack(message.id);
      // One that ended may come back and take it; a stopped one starts again for any reply, so it never does.
      else if (stopped !== null) this.cardOwedToNobody(this.cards.get(card.id)!);
      count += 1;
    }
    return count;
  }

  /** The cards given by a message of this thread, or owed one: what `settleCard` looks at when a message changes. */
  private cardsOfThread(threadId: string): string[] {
    const out: string[] = [];
    for (const card of this.cards.values()) if (!card.moved_to && (card.sent?.thread_id === threadId || card.owed?.thread_id === threadId)) out.push(card.id);
    return out;
  }

  /**
   * The one rule: a card is with whoever has the message that gave it. Asked after every change of a message
   * (`appendMessage`), when a connection or a wake takes one (`messageHeld`), and before the card goes to another. Taken
   * back: the card stands as before. Gone to another session: the card with it. Had after all by the agent the card came
   * back from, or sent on from there: the card is given again. `change`: the message before the write.
   */
  private settleCard(id: string, change?: { before: InboxMessage; sessionName?: string | null }): InboxCard | null {
    const card = this.cards.get(id);
    if (!card || card.moved_to) return card ?? null;
    const before = change?.before;
    // A card an older Inbox gave names no message: the one that was its own before this change.
    const givenBy = card.sent && (card.sent.message_id ?? (before && this.sentCard(card, before) ? before.id : this.cardMessage(card)?.id));
    const given = givenBy ? this.messages.get(givenBy) : undefined;
    if (given?.taken_back_at) this.cardBack(card);
    else if (given?.to && given.to.session !== (card.sent!.to as Extract<InboxAuthor, { kind: "agent" }>).session) this.cardTo(card, given, change?.sessionName);
    const now = this.cards.get(id)!;
    const owed = now.owed ? this.messages.get(now.owed.message_id) : undefined;
    if (!owed) return now;
    if (owed.taken_back_at || owed.passed_on) {
      const gone = this.threadMessages(owed.thread_id).length === 0;
      this.appendCard({ ...now, owed: null, ...(gone ? { threads: now.threads.filter((t) => t !== owed.thread_id) } : {}) }, this.stamp());
    } else if (!now.route && isInboxCardGivable(now) && ((before?.id === owed.id && before.to?.session !== owed.to?.session) || this.agentHas(owed))) {
      this.sendCard(id, { thread_id: owed.id, ...(change?.sessionName ? { session_name: change.sessionName } : {}) });
    }
    return this.cards.get(id)!;
  }

  /** Its message goes to another session: one the person picked (`sessionName`, null for no name), or the one started for it, whose name and model stay. */
  private cardTo(card: InboxCard, message: InboxMessage, sessionName: string | null | undefined): void {
    const { host, session } = message.to!;
    const agent = card.agent?.kind === "agent" ? card.agent : null;
    const picked = sessionName !== undefined;
    const next: InboxAuthor = { ...(agent && !picked ? agent : { kind: "agent" as const, name: INBOX_HOST_NAMES[host] ?? null }), host, session };
    const { session_name, launch, ...sent } = card.sent!;
    const kept = picked ? (sessionName ? { session_name: sessionName } : {}) : { ...(session_name ? { session_name } : {}), ...(launch ? { launch } : {}) };
    this.appendCard({ ...card, agent: next, sent: { ...sent, ...kept, ...(picked ? { spoken: false } : {}), to: next, message_id: message.id } }, this.stamp());
  }

  /** The message this card came back from leaves that agent for good: taken back, or where its thread holds later ones, left there and owed to nobody. */
  private cardOwedToNobody(card: InboxCard, callOff?: (message: InboxMessage) => void): InboxCard {
    const owed = this.messages.get(card.owed!.message_id);
    if (owed?.launch) callOff?.(owed);
    if (owed && this.takeBackable(owed.id)) this.takeBack(owed.id);
    else if (owed && !owed.taken_back_at) this.appendMessage({ ...this.messages.get(owed.id)!, passed_on: true, deliver_now_at: null }, this.stamp());
    return this.cards.get(card.id)!;
  }

  /** A connection or a wake holds this message now. The delivery never fails on the card: the next look settles it. */
  messageHeld(messageId: string): void {
    const threadId = this.messages.peek(messageId)?.thread_id;
    if (!threadId) return;
    try {
      for (const id of this.cardsOfThread(threadId)) this.settleCard(id);
    } catch (error) {
      process.stderr.write(`Inbox: a card did not follow its message: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  /** Cards of a session known until now by its launch or its app's chat: its own ones, with no message of the person's. */
  private cardsToStarted(was: ReadonlySet<string>, to: InboxAddressee): void {
    for (const card of [...this.cards.values()]) {
      if (card.moved_to || card.agent?.kind !== "agent" || !was.has(card.agent.session ?? "")) continue;
      this.appendCard({ ...card, agent: { ...card.agent, host: to.host, session: to.session } }, this.stamp());
    }
  }

  private checkLinkCounts(threads: number, prs: number): void {
    if (threads > INBOX_CARD_LINKS_MAX || prs > INBOX_CARD_LINKS_MAX) {
      throw new InboxError("validation_error", `A card links at most ${INBOX_CARD_LINKS_MAX} threads and ${INBOX_CARD_LINKS_MAX} PRs.`);
    }
  }

  /**
   * The Inbox ships a card by itself (v2, Q3): every PR it links has merged
   * and none is open (`prs`, the URLs inboxCardAutoShip answered). Rechecked
   * here against the card as it stands, so a card that moved since the
   * states were read, or was already moved to Done for these PRs, is left alone.
   * Not an agent's write: `heard_by` is the person's side (no unread bold),
   * and the history says "Done automatically". Answers the card, or null
   * when nothing was done.
   */
  autoShipCard(id: string, prs: readonly string[]): InboxCard | null {
    const card = this.cards.get(id);
    if (!card || card.moved_to) return null;
    const merged = new Set(prs);
    const urls = inboxCardAutoShip(card, (url) => (merged.has(url) ? "merged" : undefined));
    if (!urls) return null;
    const at = this.stamp();
    const by: InboxAuthor = { kind: "person" };
    const next: InboxCard = {
      ...card,
      column: "done",
      you: null,
      moved_at: at,
      moved_by: by,
      heard_at: at,
      heard_by: by,
      dropped: null,
      aside_from: null,
      auto_shipped: { at, prs: urls },
      done_prs: inboxCardDonePrs(card, card.done_prs),
    };
    this.appendCard(next, at);
    return next;
  }

  private youRefusal(): InboxError {
    return new InboxError(
      "validation_error",
      "you: what the person owes shows only in In review. Move the card there with it, or use say for your own last word.",
      { field: "you" },
    );
  }

  private youRequired(column: InboxCardColumn): InboxError {
    return new InboxError(
      "validation_error",
      `you: a card moved into ${INBOX_CARD_COLUMN_LABELS[column]} says what the person owes, one line (e.g. "pick one of the five hero options").`,
      { field: "you" },
    );
  }
}
