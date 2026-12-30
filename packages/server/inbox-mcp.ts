/**
 * Plannotator Inbox: the MCP tools, served statelessly on the Inbox's `/mcp`
 * (packages/server/inbox.ts) and reached by agents through the stdio shim
 * `plannotator inbox mcp`, which fills `project_path` from its working folder
 * and `agent_session` with the agent host session it runs inside, else its own
 * `ses_` id.
 *
 * The tool list is fixed. Success is `structuredContent` plus one line of
 * text; a refusal is `isError` with `<snake_code>: <message>`. Agents ask,
 * people decide: no tool answers a question, approves or sends on the
 * person's behalf.
 */

import type { CoordinatorStandIn, StandInForgotten } from "./inbox-coordinator-stand-in";
import { realpathSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { applySendArtifactMarks, ARTIFACT_MARK_FIELDS } from "./inbox-mcp-artifact-marks";
import type { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { QUESTION_AUTHORING_GUIDE } from "@plannotator/core/question-block";
import { inboxStoredAgentName } from "@plannotator/core/inbox-format";
import { inboxStepText } from "@plannotator/core/inbox-run-steps";
import { openItemsLabel } from "@plannotator/core/inbox-open-questions";
import { inboxQuestionKeysWithRecommendedMarker, inboxQuestionsToCheck, parseInboxQuestionBlocks, type InboxQuestionToCheck, type PrototypeAppTarget } from "@plannotator/core/inbox-questions";
import { checkSendPrototypes, contentOnlyPrototypeApps } from "./inbox-prototypes";
import { withMendedInput } from "./inbox-mcp-mend";
import { isInboxCloudAuthor } from "@plannotator/core/inbox-cloud";
import { prototypesNotFramedText } from "./inbox-web-prototypes";
import { questionsToCheckFields, questionsToCheckText } from "@plannotator/shared/inbox/questions-to-check";
import { INBOX_DONE_DESCRIPTION } from "@plannotator/core/inbox-actions";
import { INBOX_ANSWERED_IN_REPLY_DESCRIPTION } from "@plannotator/shared/inbox/answered-words";
import { INBOX_NOTE_BLOCK_LINE } from "@plannotator/core/inbox-review";
import { antigravityConversationOfCall, antigravityPrintRun, checkInboxSubject, INBOX_ANTIGRAVITY_HOST, INBOX_CARD_ACTION_ON, INBOX_MCP_WAKING_HOSTS, INBOX_T3_HOST, inboxTidyMcpLine, isInboxCombineRun, INBOX_NAME_THIS_THREAD_HINT, isInboxAssistantRelay, isInboxNote, INBOX_THREAD_NAME_MAX, type InboxGuideRef, type InboxMessage, type InboxProject, isPersonAuthor } from "@plannotator/core/inbox-types";
import { INBOX_APPROVAL_FIELD_DESCRIPTION, INBOX_LOOK_DESCRIPTION, INBOX_LOOK_NAME_DESCRIPTION } from "@plannotator/shared/inbox/connection";
import { INBOX_LOOK_WORDS, readInboxLook } from "@plannotator/core/inbox-looks";
import { approvalReadLines, approvalRefusal, approvalSendLine, markApproval, withApprovalPath } from "./inbox-attachment-approval";
import { inboxBodyWithStyle, INBOX_BODY_GUIDE, INBOX_BRO_LINE, INBOX_WRITING_STYLE_META_KEY, inboxStopNoticeReply, INBOX_ATTACHMENTS_PICTURES_LINE, INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE, INBOX_PEEK_META_KEY, INBOX_REPLY_TO_CHECK, INBOX_THREAD_NEW_ISSUE_RULE, INBOX_MOVED_TO_FIELD_DESCRIPTION, INBOX_MOVED_TO_RULE, INBOX_WAKES_META_KEY, INBOX_SUBAGENT_META_KEY, INBOX_WORKING_FOLDER_META_KEY, INBOX_OFF_TOOL_TEXT, inboxOffRefuses, type InboxAgentWords } from "@plannotator/shared/inbox/connection";
import { inboxSectionOf } from "@plannotator/shared/inbox/list";
import { inboxMcpInstructions, inboxMcpTierOf, type InboxMcpClient, type InboxMcpReminder } from "./inbox-mcp-instructions";
import { withAntigravityLink, type AntigravityLinkNeeded } from "./inbox-mcp-antigravity-link";
import { bodyShowsLocalImages, captureInboxInlineImages, INBOX_INLINE_IMAGES_MAX, type InlineImageFailure } from "@plannotator/shared/inbox/inline-images";
import { inboxMessageImageRefsInOrder, inboxMessageRemoteImageRefsInOrder } from "@plannotator/shared/inbox/message-images";
import { inboxInlineMediaKind } from "@plannotator/core/inbox-inline-media";
import { MEDIA_NOT_SHOWN_MAX, lookAtMedia, mediaNotShownText, type MediaNotShown } from "./inbox-media-not-shown";
import { LINKS_NOT_FOUND_MAX, linksNotFound, linksNotFoundText, type InboxSendLinkPulls, type LinkNotFound } from "./inbox-links-not-found";
import { SEND_WARNINGS_MAX, pagesNotShown, pagesNotShownText, questionMediaNotShown, questionMediaNotShownText, unaskedFileQuestionsText, type PageNotShown, type QuestionMediaNotShown } from "./inbox-send-warnings";
import { questionsWithoutPictureChoices } from "./inbox-picture-choices";
import { questionsPointingOut, questionsPointingOutText, type QuestionPointsOut } from "./inbox-question-points-out";
import { questionsAboutLooks, questionsWithoutPictures, questionsWithoutPicturesText, type QuestionWithoutPictures } from "./inbox-question-pictures";
import { attachedImagesNotInBody, attachedImagesNotInBodyText } from "@plannotator/shared/inbox/attached-images";
import { inboxDoItText } from "@plannotator/shared/inbox/do-it";
import { INBOX_LONG_MESSAGE_TEXT, isLongInboxMessage } from "@plannotator/shared/inbox/long-message";
import { readInboxAttachmentQuestions } from "@plannotator/shared/inbox/attachment-questions";
import { readInboxPictureItPage } from "@plannotator/shared/inbox/picture-it-page";
import { INBOX_TIDY_WITHDRAWN_HOST, inboxTidyBodyStepsOff, inboxTidyIsStepsOnly } from "@plannotator/shared/inbox/tidy";
import { QUESTION_OPENERS_WITH_TEXT_MAX, questionOpenersWithText, questionOpenersWithTextText, type QuestionOpenerWithText } from "@plannotator/shared/inbox/question-openers";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { inboxFirstSendText } from "@plannotator/shared/inbox/send-same";
import type { InboxSendResult, InboxStore } from "@plannotator/shared/inbox/store";
import { inboxSupersedeSkipsText, type InboxSupersedeSkip } from "@plannotator/shared/inbox/supersede-skips";
import { SWARM_GHOST_SEND_REFUSED } from "@plannotator/shared/inbox/swarm-start";
import type { InboxAttachment, InboxListRow, InboxLiveSiteRef, InboxMessageWire, InboxPriorityItemInput } from "@plannotator/core/inbox-types";
import { inboxAgentFilesOf, inboxCloudReadMessage } from "./inbox-agent-files";
import { registerInboxGuideTools } from "./inbox-guides";
import { movedThreadLine, movedThreadText } from "./inbox-moved-line";
import { inboxSendUploadPictures, type InboxSendUpload } from "./inbox-cloud-pictures";
import { lastContactOf, noteSessionRead, staleThreadOf, staleThreadText } from "./inbox-session-reads";
import { INBOX_BODY_CUT_BYTES, INBOX_THREAD_LINES, INBOX_THREAD_WINDOW, clip, inboxFullReadAuthor, inboxFullReadLines, shortTime, sizeText, windowedThread, windowedThreadText } from "./inbox-mcp-read";
import { repliesOfShownAnswers, repliesOfWindowAnswers } from "./inbox-mcp-read-answers";
import { registerInboxSearchTool } from "./inbox-mcp-search";
import { registerInboxCardTool } from "./inbox-mcp-cards";
export { INBOX_BOARD_OFF_TEXT } from "./inbox-mcp-cards";
import { checkStepsInput, INBOX_STEPS_OFF_TEXT, registerInboxStepsTool, rowSteps, STEPS_FIELD, stepsAgent, stepsProgressText, threadStepsText, waitingAloneLine } from "./inbox-mcp-steps";
export { INBOX_STEPS_OFF_TEXT } from "./inbox-mcp-steps";
import { fail, guarded, ok, okComplete, PROJECT_PATH_DESCRIPTION, type ToolResult } from "./inbox-mcp-result";

// The result helpers live in inbox-mcp-result.ts (no import cycle for the tool modules); re-exported for older importers.
export { fail, guarded, ok, okComplete, PROJECT_PATH_DESCRIPTION, type ToolResult };
import type { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { isInsideFolder, projectUnresolved, type InboxProjectRoot } from "./inbox-project-root";
import { registerInboxSnoozeTool, type InboxSnoozeMcpContext } from "./inbox-mcp-snooze";
import { registerInboxRenameTool, type InboxRenameMcpContext } from "./inbox-mcp-rename";
import { registerInboxAddRuleTool, withRulesChanged, type InboxAddRuleMcpContext } from "./inbox-dont-ask";
import { registerInboxHelpTool, type InboxHelpMcpContext } from "./inbox-mcp-help";
import { FAR_WAKES_WAIT_MS } from "./inbox-far-tags";
import { within } from "./inbox-machine-agent-find";
import { farReplyRefusal, farThreadRead, farThreadWords, type InboxFarReadMcpContext } from "./inbox-mcp-far-read";
import { assistantRelayTarget, relayForPerson, type InboxAssistantMcpContext } from "./inbox-assistant-relay";
import { farThreadsFor, mergedThreadRows, type InboxFarFindMcpContext } from "./inbox-mcp-far-find";
import { notePullFoundLater, pullsToLookUp, quietHint, type InboxKnownPulls } from "./inbox-mcp-hints";
import { registerInboxScheduledTool, type InboxScheduledMcpContext } from "./inbox-mcp-scheduled";
import type { InboxSpacesMcpContext } from "./inbox-mcp-spaces";
import { forgejoUrl, type ProjectHostOf } from "./inbox-thread-pulls";
import { INBOX_PRIORITY_LIST_DESCRIPTION, inboxNotRankedText } from "@plannotator/shared/inbox/priority";
import { applyPriorityItem, holdsUpUnranked, PRIORITY_ITEM_FIELD, readPriorityList } from "./inbox-mcp-priority";
import { INBOX_FIELD_DESCRIPTION } from "@plannotator/shared/inbox/agent-inbox-words";
import type { InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { inboxField, sendInbox } from "./inbox-agent-inboxes";
import { BRANCH_FIELD, branchReportOf, checkBranchSend, planBranchSend, type BranchSendPlan, type InboxBranchMcpContext } from "./inbox-mcp-branch";
import { inboxBranchReportedLine, inboxBranchSameLine } from "@plannotator/core/inbox-branch-reports";
import { changePullsAsAgent, checkProjectPullRefs, checkPullRefs, pullsActor, pullsChangeText, PULLS_FIELD, registerInboxThreadPullsTool, threadPullsText, type InboxPullsMcpContext, type InboxPullsMcpLive } from "./inbox-mcp-pulls";

import { INBOX_MCP_TOOLS } from "./inbox-mcp-tool-names";
import { agentDone, agentNotDone } from "./inbox-agent-done";
export { INBOX_MCP_TOOLS };

/**
 * The tools this Inbox serves with the Board on: every one, except `card`
 * while INBOX_CARD_ACTION_ON holds it back in the code, and `routine` (only
 * while Routines are on). `steps` is served to every agent (the owner,
 * 2026-12-04: the checklist is on for everybody); the person's Checklist
 * switch only shows or hides it in the window.
 */
export const INBOX_SERVED_TOOLS: readonly (typeof INBOX_MCP_TOOLS)[number][] = INBOX_MCP_TOOLS.filter((name) => name !== "routine" && (name !== "card" || INBOX_CARD_ACTION_ON));

/**
 * The tools an Inbox serves by default: the Board is off until the person
 * turns it on (config.json `inboxBoard`, approval "inbox-board" 2026-10-26),
 * so `card` is not in its tools/list.
 */
export const INBOX_DEFAULT_SERVED_TOOLS: readonly (typeof INBOX_MCP_TOOLS)[number][] = INBOX_SERVED_TOOLS.filter((name) => name !== "card");

/**
 * The tools an Inbox serves, in tools/list order. `steps`: false only while code review only (the full Inbox's
 * actions are not listed then), never for the person's Checklist switch.
 */
export function inboxServedTools(switches: { board: boolean; steps: boolean; scheduled?: boolean }): (typeof INBOX_MCP_TOOLS)[number][] {
  return [...(switches.board ? INBOX_SERVED_TOOLS : INBOX_DEFAULT_SERVED_TOOLS).filter((name) => switches.steps || name !== "steps"), ...(switches.scheduled ? (["routine"] as const) : [])];
}


export {
  INBOX_MCP_INSTRUCTIONS,
  INBOX_MCP_INSTRUCTIONS_MAX_CHARS,
  INBOX_MCP_RULES_ROOMS,
  INBOX_MCP_TIERS,
  inboxMcpInitializeClient,
  inboxMcpInstructions,
  inboxMcpSent,
  inboxMcpTierOf,
  resolveInboxMcpReminder,
  type InboxMcpClient,
  type InboxMcpReminder,
  type InboxMcpSent,
  type InboxMcpTier,
} from "./inbox-mcp-instructions";

/**
 * Claude Code passes an MCP description to the model up to its first 2,048
 * characters, and the question guide alone is longer, so the lead stays this
 * short: the routing rules live in the server instructions and in `thread`'s
 * own description, and the guide's rules on WHAT to ask still reach the model.
 */
export const SEND_MESSAGE_DESCRIPTION = [
  "Message the person in the Plannotator Inbox (markdown). With no reply_to or thread, it starts a new thread. One message per real need.",
  "",
  QUESTION_AUTHORING_GUIDE,
].join("\n");

export const answeredSkippedText = (skipped: readonly { question: string; reason: string }[] | undefined): string =>
  skipped?.length ? `\nNot marked answered (the message itself went): ${skipped.map((s) => s.reason).join(" ")}` : "";

export const answeredMarksText = (marks: readonly { question: string; reply: string; quote: string }[] | undefined): string =>
  marks?.length ? `\nMarked answered: ${marks.map((m) => `${m.question} with reply ${m.reply}: ${JSON.stringify(m.quote)}`).join("; ")}.` : "";

/**
 * `supersedes`, as an agent reads it (a field description reaches the model
 * whole; send_message's own description is cut at 2,048 characters).
 */
export const SUPERSEDES_DESCRIPTION =
  `Earlier questions in this thread that no longer apply, so the person cannot answer them any more. Withdraw your own questions that are still open (read_thread state open or picked; a sent, skipped or closed one is left as it is, and the result says so) this way as the thread moves on: when this message replaces them, makes them moot or follows up on them, so they stop keeping the thread at the top of the person's list. "<message id>/<key>" for one question (read_thread gives each question's key) or "<message id>" for every open question of that message, as a list of strings, e.g. ["msg_…/q-…"]. With exactly one question in this message, it replaces them; otherwise they read \"No longer applies\". To replace one with a particular new question, put \`Replaces: <message id>/<key>\` in that question's block instead. A question the person has picked on is not replaced by a plain id: the send is refused and says what they picked, so reply instead; only when your work changed the question so their pick no longer fits, replace it with the \`<message id>/<key>@<n>\` the refusal gives. A replaced pick is never sent. Every id must name a question of the thread this message lands in (use reply_to); otherwise nothing is sent and the refusal, invalid_supersedes, lists the thread's open questions. ${INBOX_MOVED_TO_RULE}`;

/**
 * read_thread, as a raw MCP client reads it (the agent tool words its lead
 * itself, INBOX_AGENT_ACTION_LEADS). A thread read is a window, so a long
 * thread costs a few thousand tokens instead of the whole history.
 */
export const READ_THREAD_DESCRIPTION = `Read one Inbox thread (thread_id, or message_id to show that message in full) as a transcript: the questions still waiting on the person (key, state, prompt, choices; very long ones shortened), the newest messages in full (\`limit\`, default ${INBOX_THREAD_WINDOW}), the person's newest message in full, the ${INBOX_THREAD_LINES} messages before them as one line each with their questions' states, and your unread replies among the older ones; a body over ${sizeText(INBOX_BODY_CUT_BYTES)} is cut. \`expand\` shows messages in full, \`before\` reads further back, \`after\` (the result's cursor, or a message id) returns only what is new; \`format: "full"\` returns every full record. A message the person reacted to carries \`ack\` with the person's \`reaction\`: a quick label. Decide from it whether to reply or act. Without an id, list this project's threads, newest activity first, one short row each (subject, name, section in the person's list, open questions, last author and time, the person's last message, \`unread\`: the person wrote something you have not read): only the ones you sent in unless asked_by is "anyone", and only open ones unless include_resolved. ${INBOX_REPLY_TO_CHECK}`;

/**
 * The Inbox-only `Stopped:` / `Holds up:` lines, as a whole block. The body
 * field's description carries it; inbox.test.ts parses it with the store's
 * own parser.
 */
export const INBOX_STOP_EXAMPLE = [
  ":::question",
  "Which database password should I use for staging?",
  "",
  "Stopped: can't run the migration without it",
  "Holds up: staging deploy; release notes",
  "",
  "- [ ] The one in 1Password \"staging-db\"",
  "- [ ] Make a new one",
  ":::",
].join("\n");

/**
 * The optional contract lines (approval "inbox-decision-mode", agent contract
 * lines), as one block: the body field's description carries it, with the
 * rule that most questions need none of them. Taught only here and in the
 * connection's short `body`, never in QUESTION_AUTHORING_GUIDE (plan review;
 * Claude Code's 2,048-character cut). inbox.test.ts parses it with the
 * store's own parser.
 */
export const INBOX_CONTRACT_EXAMPLE = [
  ":::question",
  "Which checkout drawer should ship?",
  "Stakes: ships to all of checkout on Thursday; changing it later costs a week of QA.",
  "",
  "- [ ] A · Total on top — ![Drawer A](drawer-a.png) closest to today",
  "- [ ] B · Total pinned with Pay — ![Drawer B](drawer-b.png) the total never scrolls away",
  "",
  "Recommended: B · Total pinned with Pay",
  "",
  "Why: on a phone only B keeps the total next to the button.",
  ":::",
].join("\n");

/**
 * Option lines (approval "inbox-question-tradeoffs"): Pros, Cons and a
 * prototype per option, one a running app and one an attached file. The help
 * carries it (`plannotator inbox --help`, "Trade-offs and prototypes").
 */
export const INBOX_TRADEOFFS_EXAMPLE = [
  ":::question",
  "Which checkout should ship?",
  "",
  "- [ ] A · Classic — today's layout",
  "    Pros: no retraining",
  "    Cons: Pay sits below the fold on a phone",
  "    Prototype: http://localhost:5173/checkout?v=a",
  "- [ ] B · Total first — the amount and Pay at the top",
  "    Pros: the amount due and Pay are seen first",
  "    Cons: accounting checks a new layout; a long invoice runs to two pages",
  "    Prototype: proto/checkout-b.html",
  "",
  "Recommended: B · Total first",
  "Why: in the pilot, people paid faster with B.",
  ":::",
].join("\n");

/** send_message's `body`: one text on every host (INBOX_BODY_GUIDE); every other card line is in `plannotator inbox --help questions`. */
export const SEND_BODY_DESCRIPTION = INBOX_BODY_GUIDE;

const AGENT_SESSION_DESCRIPTION =
  "Your session id. The `plannotator inbox mcp` shim fills it. read_thread's asked_by \"me\" matches on it.";
/** The words tested on agents (2026-12-28): their work over, never what the person has read, which no agent knows. The plugins know an Inbox that has Done by them (connection.ts `agentLeadOf`). */
export const RESOLVE_MESSAGE_DESCRIPTION =
  "Put the thread a message belongs to in the person's Done list: its work is over, with or without a pull request, and nothing in it is left to do, to wait for or to ask. Do it right after your last message there. What they have not read yet stays new for them. A question you ask there later brings it back; resolved: false does too. Also when you moved its questions to another thread (moved_to).";

/** resolve_message's `agent_session`: whose Done it is, and for `moved_to` (the thread it names must hold a question your session asked). */
const RESOLVE_AGENT_SESSION_DESCRIPTION =
  "Your session id. The `plannotator inbox mcp` shim fills it. moved_to needs it: the thread it names must hold a question your session asked.";

/**
 * The fields every sending tool takes beside its content (send_message and
 * submit_guide): where the message lands and who sent it.
 */
export const SEND_ROUTING_FIELDS = {
  project_path: z.string().optional().describe(PROJECT_PATH_DESCRIPTION),
  subject: z.string().optional().describe("A short one-line subject when this starts a thread. Plain text: no line breaks. Default: the first question's prompt, else the first line."),
  thread: z
    .string()
    .optional()
    .describe(
      `A short thread name (1-${INBOX_THREAD_NAME_MAX} characters, one line). The same name in this project is the same open thread, across sessions (compared without case, spacing or invisible characters). With no thread and no reply_to, the message starts a new thread; to add to a thread, reply_to its latest message or use the same thread name. Ignored with reply_to, with one exception: in a thread the person started (read_thread says name_this_thread: true, or the Inbox's message asks you to name it), your reply's \`thread\` names that thread, once: a few words saying what it is about, not the name of another open thread in the project. ${INBOX_THREAD_NEW_ISSUE_RULE}`,
    ),
  reply_to: z.string().optional().describe(`A message id: post this as a reply in that message's thread. ${INBOX_REPLY_TO_CHECK}`),
  supersedes: z
    .array(z.string())
    .optional()
    .describe(SUPERSEDES_DESCRIPTION),
  reason: z.string().optional().describe("With supersedes: when you take a question back, say why in a few words (one line, up to 160 characters); the person sees it on the closed card."),
  done: z.array(z.string()).optional().describe(INBOX_DONE_DESCRIPTION),
  idempotency_key: z.string().optional().describe("Pass an idempotency_key so a retry never posts twice. Any unique string; sending again with the same key answers the first message."),
  agent_session: z.string().optional().describe(AGENT_SESSION_DESCRIPTION),
  agent_name: z.string().optional().describe("How the person sees you, e.g. \"Claude Code\"."),
  agent_host: z.string().optional().describe("Your agent host, e.g. claude-code, codex, cursor."),
};

export interface InboxMcpContext extends InboxSnoozeMcpContext, InboxRenameMcpContext, InboxAddRuleMcpContext, InboxScheduledMcpContext, InboxBranchMcpContext, InboxFarReadMcpContext, InboxFarFindMcpContext, InboxHelpMcpContext, InboxAssistantMcpContext, InboxSpacesMcpContext {
  /** The send-time check (inbox-asked-before.ts): what a question about to be sent was already answered by. */
  askedBefore?: (threadId: string | null, body: string, base: string) => Promise<import("./inbox-asked-before").AskedBefore | null>;
  /** Key, archive and trash (inbox-artifact-marks.ts): send_message's `key` and `archive`. */
  artifactMarks?: InboxArtifactMarkBook;
  store: InboxStore;
  /** Sessions whose reads change nothing in the person's Inbox (the Inbox assistant's runs): no read marks, no "saw it", nothing settled. */
  quietReaders?: () => ReadonlySet<string>;
  /** A read that handed these messages over whole, with the call's `_meta` (a Codex thread's queued copies, inbox-codex-unqueue.ts). */
  readWhole?: (meta: unknown, session: string, ids: readonly string[], answer: ToolResult) => void;
  /** The session is the agent of the coordinator whose chat the thread is. */
  coordinates?: (threadId: string, session: string) => boolean;
  /** The `subagents` switch (inbox-subagents.md): a message says which subagent of its session wrote it. */
  subagentsOn?: () => boolean;
  /** The thread a session's subagent belongs to; null when its session wrote in none yet. */
  subagentThread?: (session: string, id: string) => string | null;
  /** Whether a reply for one of this session's subagents goes straight to it. */
  subagentDirect?: (session: string) => boolean;
  /** The base of the links agents are handed (inbox-agent-links.ts): the set address, else the tailnet's while it works, else `http://localhost:<port>/`. */
  baseUrl: () => string;
  /** The project for a path an agent named (realpath, git toplevel, a linked worktree folding into its main repository), created on first use. */
  resolveProject: (path: string) => Promise<InboxProject>;
  /**
   * Where a path an agent named files (packages/server/inbox-project-root.ts),
   * the resolution `resolveProject` uses. A message sent from a linked
   * worktree folded into its project keeps that folder as its `base_path`.
   * Absent: only a subfolder of the project's root is kept.
   */
  projectRootOf?: (path: string) => Promise<InboxProjectRoot>;
  /**
   * Record the files a message attaches (realpath, from anywhere on disk, the
   * file rules, a blob of the bytes): `base` resolves relative paths. Absent:
   * attachments are refused.
   */
  recordAttachments?: (paths: readonly string[], project: InboxProject, base: string) => Promise<InboxAttachment[]>;
  /** A thread's PRs and a file's text at one as kept in memory, for `links_not_found` (never a forge read at send). Absent: no PR is asked. */
  linkPulls?: InboxSendLinkPulls;
  /**
   * A question's running-app prototypes (`Prototype: http://localhost:…`): checked and probed before anything is
   * written (inbox-live.ts `checkPrototypeApps`); a refusal names the question and the option. Absent: a body that
   * names one is refused.
   */
  checkPrototypeApps?: (apps: readonly PrototypeAppTarget[], probing?: boolean) => Promise<Omit<InboxLiveSiteRef, "opened_at">[]>;
  /** The clock (epoch ms) send_message's "not read since" line compares with (inbox-session-reads.ts). Default: Date.now. Tests inject. */
  now?: () => number;
  /** The ⌘K search index (packages/server/inbox-search.ts), for the agents' read-only search tool. */
  searchIndex?: InboxSearchIndex;
  /**
   * The projects a path names, WITHOUT making one (search writes nothing):
   * the project at its root, plus the one an older Inbox kept for the very
   * worktree it lies in. `unresolved` when git did not answer in time and no
   * existing repository project holds the folder. Absent: search finds no
   * project for a path. `known`: the path's root, when the caller has it.
   */
  findProjects?: (path: string, known?: InboxProjectRoot) => Promise<{ projects: InboxProject[]; unresolved: boolean; every?: boolean }>;
  /**
   * A cloud agent's call (inbox-agent-door.ts): the files it attached as bytes in this send. A picture the body names
   * by one of their names shows that file (inbox-cloud-pictures.ts); every other picture is read as for any agent.
   */
  inlineImageFiles?: readonly InboxSendUpload[];
  /**
   * Whether the Inbox itself knows the sender's session is woken by the
   * person's reply, whatever its own connection said: a Claude Code, Pi or
   * OpenCode session whose bridge polls now (the stdio shim run inside it
   * sends as that session, and the connection delivers the reply), or a Codex
   * thread the Inbox wakes itself (`meta`: the call's `_meta`; a thread id,
   * not `codex exec`, and a Codex CLI that runs `codex queue`;
   * packages/server/inbox-codex-wake.ts).
   * Absent: only a caller's own connection wakes it (`callerWakes`).
   */
  sessionWakes?: (host: unknown, session: unknown, meta: unknown) => Promise<boolean>;
  /**
   * Whether an agy CLI conversation has not handed over (`InboxAntigravityWake.linkNeeded`, the rule the person's
   * line reads): its results start with the step that links it, and its sends end with it. Absent: never told.
   */
  antigravityLinkNeeded?: AntigravityLinkNeeded;
  /**
   * Whether the T3 wake itself can put a reply into this T3 thread (a saved
   * sign-in reaches it and covers its mode). A thread whose Claude runs the
   * Claude Code mod is woken by the mod only while T3 keeps that Claude.
   * Absent: the send's last sentence does not depend on it.
   */
  t3WakeReaches?: (session: string) => Promise<boolean>;
  /**
   * Whether a send reaches the person by itself: an Inbox window is open, or the message (null: a reply held for
   * another computer, which pushes from there) pushes to a paired phone. Absent: yes.
   */
  noticeReaches?: (messageId: string | null) => boolean;
  /**
   * Whether this session's bridge polls the Inbox now, so a Tidy for that host
   * reaches it by itself. Never a Codex or Qwen Code wake. Absent: never.
   */
  bridgePolls?: (host: string, session: string) => boolean;
  sessionName?: (session: string) => string | null;
  sessionOff?: (session: string) => boolean;
  /** How long a question its agent could settle waits to alert (inbox-alert-hold.ts lets it go). Absent or 0: it alerts at once. */
  alertHoldMs?: number;
  /**
   * Whether the Board is on (config.json `inboxBoard`, read on every
   * request). Off: `card` is not in tools/list, and a call (from a session
   * that listed it while it was on) gets `board_off` with nothing written.
   * Absent: on, as before the switch.
   */
  boardOn?: () => boolean;
  /**
   * Whether agents have thread steps (approval "inbox-thread-steps"): on for
   * every agent whatever the person's Checklist switch says, off only while
   * code review only (read on every request). Off: no `steps` in tools/list,
   * no `steps` field on send_message, nothing about steps in read_thread, and
   * a `steps` call answers `steps_off` with nothing written. Absent: off.
   */
  stepsOn?: () => boolean;
  /** The person keeps several Inboxes: `inbox` on a new thread and a new card (inbox-agent-inboxes.ts). */
  severalInboxes?: () => boolean;
  /** A coordinator follows threads here, from this computer or a linked one: send_message takes `look` (inbox-looks.ts). */
  looksOn?: () => boolean;
  /**
   * The person's Checklist switch (config.json `inboxSteps`, on unless turned
   * off): whether the window shows checklists. Only Tidy reads it here: while
   * it is off, a Tidy wake goes without its steps lines. Absent: `stepsOn`.
   */
  stepsShown?: () => boolean;
  /**
   * A thread's PRs (approval "inbox-pr-binding"): the state reader, for what
   * it knows now (checks) and a read of the PRs an agent just added. Absent:
   * the states as stored, and nothing is read.
   */
  pulls?: InboxPullsMcpLive;
  /** The host of a project's git remote, for a short `group/project!45` (inbox-thread-pulls.ts `parseProjectPullRefs`). Absent: gitlab.com. */
  projectHost?: ProjectHostOf;
  /** Ship: the shipping agent's `thread_pulls` `ship` (inbox-mcp-pulls.ts). */
  shipStep?: InboxPullsMcpContext["shipStep"];
  /** Ship it on a thread: the agent's `thread_pulls` `ship` there (inbox-ship-it.ts). */
  shipItReport?: InboxPullsMcpContext["shipItReport"];
  /**
   * What this Inbox already knows of a project's PRs, read with no forge call (inbox-mcp-hints.ts): for the attach
   * hint's `owner/repo#12` and bare `#12`. Absent: only a PR's URL and a short `group/project!45` count. Its `lookUp`
   * runs only after the send has answered.
   */
  knownPulls?: (projectId: string) => InboxKnownPulls | null;
  /**
   * How agents write to you (config.json `inboxWritingStyle`, read on every request; shared/inbox/writing-style.ts):
   * the text send_message's `body` field carries right after "The message, markdown.", also named exactly in the
   * tool's `_meta` (INBOX_WRITING_STYLE_META_KEY) for the hosts that rewrite the field, unless it is the default
   * sentence (readers know that one by itself). '' or absent: the field is `SEND_BODY_DESCRIPTION`, unchanged, and no
   * `_meta`.
   */
  writingStyle?: () => string;
  /**
   * Whether code review is on (config.json `inboxCodeReview`, read on every
   * request; approval "inbox-code-review-direction"). Off: submit_guide has
   * no `review` field, so a call with one is refused as an unknown field.
   * Absent: off.
   */
  codeReviewOn?: () => boolean;
  /**
   * The person's shared Inbox rules and reminder (config.json
   * `prompts.inbox.rules` / `prompts.inbox.reminder`, read on every
   * connection, so a change applies at the next session). Null when neither
   * is configured: the built-in instructions stand unchanged. Absent: the
   * built-in instructions, as before.
   */
  inboxReminder?: () => InboxMcpReminder | null;
  /** This computer's agent words (`inboxAgentWords(config)`), read on every connection: the instructions' rules. Absent: the full Inbox's. */
  words?: () => InboxAgentWords;
  /**
   * The connecting client's `initialize` `clientInfo` (name, version), for an
   * initialize request: the room the person's text gets follows what that
   * client keeps of the instructions (inboxMcpTierOf). Absent: the tightest
   * room, Claude Code's before 2.1.296.
   */
  mcpClient?: InboxMcpClient;
  /** The New review box started this thread as a walkthrough: every guide sent in it is one. */
  walkthroughThread?: (threadId: string) => boolean;
  /**
   * Whether Chapter diagrams is on (Settings → Capabilities, config.json `inboxChapterDiagrams`, on unless false; read
   * on every request). With Code review on and this off, get_guide_brief and submit_guide name no chapter diagram.
   * Absent: on.
   */
  chapterDiagramsOn?: () => boolean;
  /** A coordinator's own question that stands for one of its workers' (its `For:` line, inbox-coordinator-stand-in.ts). */
  standIn?: () => Pick<CoordinatorStandIn, "check" | "link" | "forgotten" | "threadContextHint"> | null;
}


/**
 * Whether the caller's connection delivers the person's reply into its
 * session as a turn (`INBOX_WAKES_META_KEY` on the `tools/call`): the
 * Claude Code mod, Pi and OpenCode 2 while their wake runs. The stdio shim,
 * raw MCP clients, OpenCode 1 and older connections do not say so.
 */
export function callerWakes(ctx: unknown): boolean {
  const meta = (ctx as { mcpReq?: { _meta?: Record<string, unknown> } } | undefined)?.mcpReq?._meta;
  return meta?.[INBOX_WAKES_META_KEY] === true;
}

/**
 * A connection's own read_thread list for the session's thread list (not a
 * call the agent made, INBOX_PEEK_META_KEY): it makes no project and does not
 * count as the session having looked at the threads it lists. Also a thread or
 * message read by `plannotator inbox call` with no session: nobody read it, so
 * it settles nothing.
 */
export function callerPeeks(ctx: unknown): boolean {
  const meta = (ctx as { mcpReq?: { _meta?: Record<string, unknown> } } | undefined)?.mcpReq?._meta;
  return meta?.[INBOX_PEEK_META_KEY] === true;
}

/** The caller, when it is a session's subagent and the Inbox shows them: who it is, and the thread its words belong to. */
export function subagentCaller(context: Pick<InboxMcpContext, "subagentsOn" | "subagentThread">, ctx: unknown, session: string | undefined): { id: string; name: string; thread: string | null } | null {
  const who = context.subagentsOn?.() ? callerSubagent(ctx) : undefined;
  return who ? { ...who, thread: (session?.trim() && context.subagentThread?.(session.trim(), who.id)) || null } : null;
}

/** Where the person's answer to a subagent goes: to it when its session's connection can hand it over, else to its session. */
export const INBOX_SUBAGENT_DIRECT_TEXT = "The person's answer comes to you by itself, even after you have reported: don't wait for it, go on with what you can.";
export const INBOX_SUBAGENT_REPLY_TEXT = "The person's reply goes to the agent that started you, not to you: go on with what you can.";
/** To a Claude Code session: the id in a subagent's prompt places it (inbox-subagent-place.ts). */
export const inboxSubagentThreadText = (thread: string) => ` If you start a subagent for this thread, put ${thread} in its prompt.`;

/** The subagent that made this call, when its session's connection says so (INBOX_SUBAGENT_META_KEY); else nothing. */
export function callerSubagent(ctx: unknown): { id: string; name: string } | undefined {
  const value = (ctx as { mcpReq?: { _meta?: Record<string, unknown> } } | undefined)?.mcpReq?._meta?.[INBOX_SUBAGENT_META_KEY];
  if (!value || typeof value !== "object") return undefined;
  const { id, name } = value as { id?: unknown; name?: unknown };
  const said = inboxStepText(name, 80);
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) && said ? { id, name: said } : undefined;
}

/**
 * The folder the sender works in now, when its connection says so
 * (`INBOX_WORKING_FOLDER_META_KEY` on the `tools/call`: the Claude Code mod,
 * whose `project_path` is the folder the session started in while a shell
 * `cd` moves the agent). An absolute path of at most 4096 characters with no
 * control characters, else nothing (the send resolves as before).
 */
export function callerWorkingFolder(ctx: unknown): string | undefined {
  const value = (ctx as { mcpReq?: { _meta?: Record<string, unknown> } } | undefined)?.mcpReq?._meta?.[INBOX_WORKING_FOLDER_META_KEY];
  if (typeof value !== "string" || !isAbsolute(value) || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

/**
 * Whether a sender's session is woken by the person's reply: its own
 * connection says so (`callerWakes`), or the Inbox knows that session is
 * woken (`sessionWakes`: its bridge polls now, or a Codex thread it wakes).
 */
export async function senderWakes(context: Pick<InboxMcpContext, "sessionWakes">, ctx: unknown, input: { agent_host?: string; agent_session?: string }): Promise<boolean> {
  if (callerWakes(ctx)) return true;
  if (!context.sessionWakes) return false;
  const meta = (ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta;
  return context.sessionWakes(input.agent_host?.trim(), input.agent_session?.trim(), meta).catch(() => false);
}

/**
 * Tidy for a session no connection wakes (MCP only): its wake note, once, at
 * the end of its next Inbox tool result (delivered then). A session that is
 * woken gets it from its connection when its turn ends instead. A read names
 * no host, so a Codex or Qwen Code read always carries it: that catches a wake
 * that never arrived, at the cost of a second copy after one that did. Only a
 * polling bridge is left to do it alone, or a script's read would take its wake.
 */
async function withTidy(context: InboxMcpContext, result: ToolResult, input: Record<string, unknown>, ctx: unknown): Promise<ToolResult> {
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  if (!session || result.isError) return result;
  const note = context.store.pendingTidyWake(session);
  if (!note) return result;
  const host = typeof input.agent_host === "string" ? input.agent_host : undefined;
  if (await senderWakes(context, ctx, { agent_host: host, agent_session: session })) return result;
  if (note.to && context.bridgePolls?.(note.to.host, session)) return result;
  // Written when the run started: with steps turned off since, it goes without its steps lines, and a wake that
  // listed only steps is withdrawn (recorded delivered by the Inbox itself) with nothing added to the result.
  const stepsOff = !(context.stepsShown ?? context.stepsOn)?.();
  const withdrawn = stepsOff && inboxTidyIsStepsOnly(note.body);
  try {
    // Withdrawn: settles nothing else in the thread (the person's earlier replies stay owed).
    if (withdrawn) context.store.recordTidyWithdrawn(note.id, INBOX_TIDY_WITHDRAWN_HOST);
    else context.store.recordDelivery(note.id, { host: note.to?.host ?? host ?? "agent", session });
  } catch {
    return result;
  }
  if (withdrawn) return result;
  const body = stepsOff ? inboxTidyBodyStepsOff(note.body) : note.body;
  const tidy = `\n\n${inboxTidyMcpLine(note.id, isInboxCombineRun(note.tidy?.id) ? "Combine" : "Tidy")}\n\n${body}`;
  const content = [...result.content];
  const last = content.length - 1;
  if (last >= 0) content[last] = { ...content[last]!, text: `${content[last]!.text}${tidy}` };
  else content.push({ type: "text", text: tidy.trimStart() });
  return { ...result, content, ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, tidy: { id: note.id, text: body } } } : {}) };
}

/** The send tools' last sentence for a caller whose reply arrives by itself. */
export const INBOX_REPLY_ARRIVES_TEXT =
  "The person's reply arrives in this session by itself, as a new message once the session is idle: end your turn, or go on with other work.";

/** One more for Codex and Qwen: the Inbox sends their wake once, and a lost one is not sent again, so the agent has to look. */
export const INBOX_REPLY_LOOK_TEXT = "If it has not arrived when you next work, call read_thread with this thread_id.";

/**
 * The same place for a sender nothing wakes (a chat app, an MCP client, OpenCode 1, an older connection, a session
 * whose bridge does not poll): it tells a person in its chat, and reads the thread itself. The owner approved these
 * words: change them only with the owner.
 */
export const INBOX_REPLY_READ_LATER_TEXT =
  "The person's reply won't arrive in this session by itself. If the person is in this chat, tell them in your reply now: that you put this in their Plannotator Inbox, this link, what you are waiting for, and to tell you here when they have answered. When they next write here, call read_thread with this thread_id before you answer. With no one in the chat, go on with your work and call read_thread with this thread_id later.";

/**
 * One more line for that sender when nothing tells the person either: no Inbox window is open and no paired phone
 * takes a push (`noticeReaches`). The owner approved these words: change them only with the owner.
 */
export const INBOX_NO_NOTICE_TEXT = "No Inbox window is open on this computer, so the person gets no notice of this: in your reply, ask them to open the link.";

/**
 * A T3 Code thread whose Claude runs the Claude Code mod, with no T3 sign-in that can send into it: the mod puts
 * the reply in only while T3 keeps that Claude running. Proposed words: the owner approves them word for word.
 */
export const INBOX_REPLY_T3_WHILE_RUNNING_TEXT =
  "The person's reply arrives in this session by itself while T3 Code keeps it running: end your turn, or go on with other work. If T3 stops this session first, the reply waits in the Inbox until the person connects T3 (`plannotator t3 --help`); when you next work, call read_thread with this thread_id.";

/**
 * An Antigravity CLI conversation the Inbox has no live hand-over for: the agy CLI publishes its agent API only to
 * the commands its agent runs, so the agent hands it over once. The owner approved these words: change them only with the owner.
 */
export const INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT =
  "Run `plannotator inbox antigravity` now with your shell tool. Run it yourself; don't ask the person. It exits at once, and then the person's reply starts a turn here. Run it again only when an Inbox result asks. If you can't run commands, call read_thread with this thread_id later.";

/**
 * Whether a send's result asks an Antigravity CLI conversation that nothing wakes yet to hand its agent API over.
 * `linkNeeded`: and only while it has not handed over (the person's line's rule): a hand-over that is there but
 * cannot be reached now reads the thread later instead.
 */
export function antigravityHandsOver(ctx: unknown, wakes: boolean, input: { agent_host?: string; agent_session?: string }, linkNeeded?: AntigravityLinkNeeded): boolean {
  if (wakes || input.agent_host?.trim() !== INBOX_ANTIGRAVITY_HOST) return false;
  const meta = (ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta;
  // An agy print run (`agy -p`) ends after its turn: nothing links it, so it is told to read the thread later.
  if (antigravityPrintRun(meta)) return false;
  const call = antigravityConversationOfCall(meta);
  return call !== null && call.conversation === input.agent_session?.trim() && call.product === "cli" && (!linkNeeded || linkNeeded(call.conversation, meta));
}

/**
 * What a send tool's result ends with, for this caller. `t3WhileRunning`: woken only while T3 keeps the session.
 * `antigravityHandover`: an Antigravity CLI conversation that would be woken once it hands its agent API over.
 * `unnoticed`: nothing tells the person of the send (`noticeMissed`).
 */
export function replyNextStepText(wakes: boolean, host: string | undefined, t3WhileRunning = false, antigravityHandover = false, unnoticed = false): string {
  if (!wakes) return antigravityHandover ? INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT : unnoticed ? `${INBOX_REPLY_READ_LATER_TEXT}\n${INBOX_NO_NOTICE_TEXT}` : INBOX_REPLY_READ_LATER_TEXT;
  if (t3WhileRunning) return INBOX_REPLY_T3_WHILE_RUNNING_TEXT;
  return INBOX_MCP_WAKING_HOSTS.includes(host?.trim() ?? "") ? `${INBOX_REPLY_ARRIVES_TEXT} ${INBOX_REPLY_LOOK_TEXT}` : INBOX_REPLY_ARRIVES_TEXT;
}

/** Whether nothing tells the person of this send (`messageId`; null: a reply held for another computer): `noticeReaches`. */
export function noticeMissed(context: Pick<InboxMcpContext, "noticeReaches">, messageId: string | null): boolean {
  return context.noticeReaches?.(messageId) === false;
}

/** `noticeReaches` as the Inbox wires it: an Inbox window is open, or this message pushes to a paired phone (`relay.pushes`). */
export function inboxNoticeReaches(reach: { windows: number }, messageId: string | null, relay: { pushes(messageId: string): boolean } | null): boolean {
  return reach.windows > 0 || (messageId !== null && relay?.pushes(messageId) === true);
}

/**
 * Whether a woken T3 thread is woken only while T3 keeps its Claude: its wake is the Claude Code mod's, and no
 * saved sign-in lets the T3 wake send into it once T3 stops that Claude.
 */
export async function t3WokenOnlyWhileRunning(
  context: Pick<InboxMcpContext, "t3WakeReaches">,
  wakes: boolean,
  input: { agent_host?: string; agent_session?: string },
): Promise<boolean> {
  const session = input.agent_session?.trim();
  if (!wakes || input.agent_host?.trim() !== INBOX_T3_HOST || !session || !context.t3WakeReaches) return false;
  return !(await context.t3WakeReaches(session).catch(() => false));
}


function threadUrl(base: string, threadId: string): string {
  return `${base}#thread=${threadId}`;
}

/** An id a stop notice's wake showed reads as its reply; any other id as it is, for an error to name it. */
function ownMessageId<T extends string | number | undefined>(store: InboxStore, id: T): T {
  if (typeof id !== "string") return id;
  const reply = inboxStopNoticeReply(id);
  return (reply && store.message(reply) ? reply : id) as T;
}

function threadOf(store: InboxStore, input: { thread_id?: string; message_id?: string }): string | null {
  if (input.thread_id) {
    const root = store.message(input.thread_id);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `No thread ${input.thread_id}.`);
    if (input.message_id) {
      const message = store.message(input.message_id);
      if (!message) throw new InboxError("message_not_found", `No message ${input.message_id}.`);
      if (message.thread_id !== root.id) {
        throw new InboxError("validation_error", `message_id: ${input.message_id} is in thread ${message.thread_id}, not ${root.id}; pass one of them.`);
      }
    }
    return root.id;
  }
  if (input.message_id) {
    const message = store.message(input.message_id);
    if (!message) throw new InboxError("message_not_found", `No message ${input.message_id}.`);
    return message.thread_id;
  }
  return null;
}

/**
 * What a result adds while a thread the person started still has the name
 * the Inbox derived and the caller may name it (approval
 * "inbox-agent-names-own-thread"): `name_this_thread: true` and the hint, for
 * agents no wake reaches (MCP-only clients, OpenCode 1).
 */
function namingHint(store: InboxStore, threadId: string, session: string | null): { line: string; structured: { name_this_thread: true } } | null {
  return store.canNameThread(threadId, session) ? { line: `\n\n${INBOX_NAME_THIS_THREAD_HINT}`, structured: { name_this_thread: true } } : null;
}

export type AgentSendInput = {
  body: string;
  project_path?: string;
  subject?: string;
  thread?: string;
  /** The Inbox a new thread starts in (`sendInbox`). */
  inbox?: InboxBoxId;
  reply_to?: string;
  idempotency_key?: string;
  /** Files to attach (send_message only): absolute, or relative to working_folder, else project_path. */
  attachments?: string[];
  /** send_message only: one file the person approves (added to `attachments` when missing; inbox-attachment-approval.ts). */
  approval?: string;
  /**
   * Not a tool field: the folder the agent works in now, from its connection
   * (`callerWorkingFolder`). Relative attachments and the body's relative
   * images and links resolve there instead of at project_path.
   */
  working_folder?: string;
  /** The subagent of the sender's session that sends it (`callerSubagent`). */
  subagent?: { id: string; name: string };
  /** Earlier questions of the thread this message supersedes (`<message id>` or `<message id>/<key>`). */
  supersedes?: string[];
  /** Why, in a few words: kept on each question this message supersedes. */
  reason?: string;
  /** Its own action items of the thread the agent saw done (`<message id>/<key>`, or `<message id>`). */
  done?: string[];
  /** send_message only: the word on the pictures it shows, and what changed (inbox-looks.ts). */
  look?: unknown;
  look_name?: unknown;
  answered_in_reply?: { question: string; reply?: string; quote?: string }[];
  /** send_message only: the agent's item in the Priority ranking, or `false` to take it back (inbox-mcp-priority.ts). */
  priority?: boolean | InboxPriorityItemInput;
  agent_session?: string;
  agent_name?: string;
  agent_host?: string;
  /**
   * Not a tool field: a session on another linked computer writing here (inbox-far-tags.ts), that computer's id and
   * name. Its paths are that computer's, so nothing in its body is read from this disk.
   */
  agent_machine?: { id: string; name: string | null; project?: string | null };
};

/** The project a send lands in: reply_to's, else the one at project_path. */
export async function sendProject(
  context: InboxMcpContext,
  input: { reply_to?: string; project_path?: string; thread?: string; subject?: string | null },
): Promise<InboxProject> {
  // Before anything resolves (resolving a path makes its project): a refused send writes nothing.
  refuseIdShapedThread(input.thread, input.reply_to);
  refuseBadSubject(input.subject);
  if (input.reply_to) {
    const parent = context.store.message(ownMessageId(context.store, input.reply_to));
    const far = parent ? null : (context.farThreadMachine?.(input.reply_to) ?? null);
    if (far) throw new InboxError("thread_on_other_machine", farReplyRefusal(input.reply_to, far));
    if (!parent) throw new InboxError("message_not_found", `No message ${input.reply_to}.`);
    // Before attachments are kept: the store refuses it too (store.ts `sendMessage`).
    if (context.store.ghostParentOf(parent.thread_id)) throw new InboxError("validation_error", SWARM_GHOST_SEND_REFUSED, { field: "reply_to" });
    return context.store.project(parent.project_id)!;
  }
  if (!input.project_path) {
    throw new InboxError("validation_error", "project_path: required for a new thread (the shim fills it from its folder).");
  }
  return context.resolveProject(input.project_path);
}

/**
 * The project a thread read from `path` covers (search, and read_thread's
 * list without `findProjects`), and the projects whose threads it lists: that
 * project, plus the project an Inbox from before worktrees folded into their
 * repository made for the very worktree `path` is in (keyed by the
 * worktree's toplevel). Without it, an agent that asked from a worktree
 * before the upgrade would never find the person's reply after it: its
 * thread stays in that project, while `path` now resolves to the main one.
 */
export async function threadReadScope(context: InboxMcpContext, path: string): Promise<{ project: InboxProject; projectIds: Set<string> }> {
  const project = await context.resolveProject(path);
  const projectIds = new Set(context.store.projectGroup(project.id));
  const resolved = await context.projectRootOf?.(path).catch(() => null);
  const earlier = resolved?.worktree ? context.store.projectByRoot(resolved.worktree) : null;
  if (earlier) for (const id of context.store.projectGroup(earlier.id)) projectIds.add(id);
  return { project, projectIds };
}

/** Most projects read_thread's list names under an empty folder. */
const PROJECTS_INSIDE_MAX = 3;

/**
 * The known projects whose root lies strictly inside `path` (whole path
 * segments), with threads, most threads first. Reads only: no project is
 * made and none of their threads are merged into the list.
 */
async function projectsInside(context: InboxMcpContext, path: string, own: InboxProject | null, includeResolved: boolean): Promise<{ name: string; root: string; threads: number }[]> {
  const folder = (await context.projectRootOf?.(path).catch(() => null))?.folder ?? path;
  const found: { name: string; root: string; threads: number }[] = [];
  // Every folder: a combined project's may be the one inside `path`. One line for each group, and none for the caller's own.
  const counted = new Set(own ? [context.store.canonicalProjectId(own.id)] : []);
  for (const candidate of context.store.allProjects()) {
    if (candidate.root === folder || !isInsideFolder(candidate.root, folder)) continue;
    const group = context.store.canonicalProjectId(candidate.id);
    if (counted.has(group)) continue;
    counted.add(group);
    const rows = context.store.listRows({ inbox: "all", projectId: candidate.id }).filter((row) => includeResolved || row.resolved_at === null || row.agent_after_archive === true);
    if (rows.length > 0) found.push({ name: candidate.name, root: candidate.root, threads: rows.length });
  }
  return found.sort((a, b) => b.threads - a.threads || a.root.localeCompare(b.root)).slice(0, PROJECTS_INSIDE_MAX);
}

/** The list rows of `projectIds` (every project when null), of one session's threads when given. */
export function listScopedRows(store: InboxStore, projectIds: ReadonlySet<string> | null, session: string | null) {
  if (projectIds === null) return store.listRows({ inbox: "all", session });
  if (projectIds.size === 1) return store.listRows({ inbox: "all", projectId: [...projectIds][0]!, session });
  return store.listRows({ inbox: "all", session }).filter((row) => projectIds.has(row.project.id));
}

/**
 * The folder an agent sent from, when it is not the project's root
 * (`InboxMessage.base_path`): relative image paths in its body, and links to
 * its attachments, start there. Kept when it is a subfolder of the project,
 * when it lies in a linked worktree of the project's repository (a worktree
 * folds into the main repository's project, but the agent's files are in the
 * worktree, wherever on disk that is), when it is the other folder of a
 * combined project (a reply into a thread of the project it was combined with),
 * or when it is the folder the connection says the agent works in (`working`,
 * `callerWorkingFolder`).
 */
async function sendBasePath(context: InboxMcpContext, projectPath: string | undefined, project: InboxProject, resolved: InboxProjectRoot | null, working = false, senderRoot?: string): Promise<string | null> {
  if (!projectPath || !isAbsolute(projectPath)) return null;
  let real: string;
  try {
    real = realpathSync(projectPath);
  } catch {
    return null;
  }
  if (real === project.root) return null;
  // The folder the connection says the agent works in, wherever it is: before the project
  // stopped following a shell `cd`, that folder was the project_path, so its paths resolved there.
  if (working || isInsideFolder(real, project.root)) return real;
  // A linked worktree, of this project or of the sender's own when it replies from another: that copy is the agent's.
  if (resolved && resolved.worktree !== null && (resolved.root === project.root || resolved.root === senderRoot)) return real;
  const found = await context.findProjects?.(projectPath, resolved ?? undefined).catch(() => null);
  return found?.projects.some((other) => context.store.sameProject(other.id, project.id)) ? real : null;
}

/**
 * The project an agent sent from when it is not `project`, the thread's (a
 * `reply_to` from another folder; approval "inbox-reply-recipient"): its
 * name as the taggable list names a live session there (the project's, else
 * its root's folder name). The window names the agent by it once its session
 * has ended. Null for a send from the thread's project, a folder combined
 * with it or folded into it, or a root git could not settle. Never makes a
 * project.
 */
function senderProject(context: InboxMcpContext, resolved: InboxProjectRoot | null, project: InboxProject): { name: string; root: string } | null {
  if (!resolved || !resolved.settled || resolved.root === project.root) return null;
  const known = context.store.projectByRoot(resolved.root);
  if (known && context.store.sameProject(known.id, project.id)) return null;
  return { name: known?.name ?? (basename(resolved.root) || resolved.root), root: resolved.root };
}

/**
 * Why an image the body shows will not show in the window, by the code the
 * send-time capture's read refused it with (the message-image route's own
 * rules, message-images.ts). A code not listed (a read that raced a change,
 * a blob that could not be written) still shows through the route: no warning.
 */
const IMAGE_NOT_SHOWN_REASONS: Record<string, string> = {
  image_missing: "not a readable file (a folder, a pipe or a device)",
  image_unreadable: "Plannotator can't read this file; on macOS the app running it may need to be allowed",
  image_read_failed: "could not be read",
  not_an_image: "not an image (png, jpg, gif, webp, svg, avif, bmp, ico)",
  image_too_large: "over 10 MB or 50 megapixels",
  image_hidden: "a .env file, or in a hidden folder of the home folder such as ~/.ssh",
  validation_error: "not a file path",
};
const IMAGE_NOT_YET_REASON = "does not exist yet; it will show if it is written there later";
const IMAGE_REMOTE_REASON = "remote images never load in the Inbox";
/** The most images the warning names (the structured list and the text alike); the rest are counted. */
export const IMAGES_NOT_SHOWN_MAX = 10;

export interface ImageNotShown {
  ref: string;
  reason: string;
  /** Nothing is at the path yet: it shows once the file is written there. */
  not_yet?: true;
}

/** The images a sent body shows that the window will not (or not yet): the capture's refusals, then the remote ones. */
function imagesNotShown(body: string, failures: readonly InlineImageFailure[]): ImageNotShown[] {
  const out: ImageNotShown[] = [];
  for (const { ref, code, notYet } of failures) {
    if (code === "image_missing" && notYet) {
      out.push({ ref, reason: IMAGE_NOT_YET_REASON, not_yet: true });
      continue;
    }
    const reason = IMAGE_NOT_SHOWN_REASONS[code];
    if (reason) out.push({ ref, reason });
  }
  for (const ref of inboxMessageRemoteImageRefsInOrder(body)) if (!inboxInlineMediaKind(ref)) out.push({ ref, reason: IMAGE_REMOTE_REASON });
  return out;
}

/** `a (why); b (why)`, at most `max` named, then `…and N more`. */
function namedImages(list: readonly ImageNotShown[], max: number): string {
  const named = list.slice(0, max).map(({ ref, reason }) => `${ref} (${reason})`).join("; ");
  return list.length > max ? `${named}; …and ${list.length - max} more` : named;
}

/** The send tools' warning sentences, or "" when every image shows. Appended to the result text. */
export function imagesNotShownText(list: readonly ImageNotShown[]): string {
  const never = list.filter((image) => !image.not_yet);
  const later = list.filter((image) => image.not_yet);
  let text = "";
  if (never.length > 0) {
    text += ` The message was sent, but ${never.length === 1 ? "this image will not show" : `${never.length} images will not show`}: ${namedImages(never, IMAGES_NOT_SHOWN_MAX)}. Copy the image to a plain folder and link that path, or attach it with attachments.`;
  }
  if (later.length > 0) {
    text += ` ${later.length === 1 ? "This image does not exist yet" : `${later.length} images do not exist yet`}: ${namedImages(later, IMAGES_NOT_SHOWN_MAX)}; ${later.length === 1 ? "it shows" : "they show"} once written there.`;
  }
  return text;
}

export interface StandsForSent {
  question: string;
  for: string;
  as_text?: string[];
}

/** DRAFT words: the owner approves them. */
export function standsForText(sent: readonly StandsForSent[] | undefined): string {
  if (!sent?.length) return "";
  const text = sent.flatMap((one) => one.as_text ?? []);
  return ` ${sent.map((one) => `Your question ${one.question} stands for ${one.for}`).join("; ")}: the person's answer goes straight to that agent, and you hear of it with your next batch.${text.length > 0 ? ` ${text.map((label) => `"${label}"`).join(", ")} ${text.length === 1 ? "is" : "are"} no choice of that agent's question: picked, ${text.length === 1 ? "it goes" : "they go"} to it as text. To name the choice one stands for, put For: <its label> under it.` : ""}`;
}

const NOT_LINKED_MAX = 3;

/** DRAFT words: the owner approves them. */
export function notLinkedText(waiting: readonly StandInForgotten[] | undefined, more: number): string {
  if (!waiting?.length) return "";
  const lines = waiting.map((one) => {
    const prompt = one.prompt.replace(/\s+/g, " ").trim();
    return `- ${one.question}${one.alike ? " (reads like yours)" : ""}: "${prompt.length > 100 ? `${prompt.slice(0, 99)}…` : prompt}"\n  ${one.alike ? "If it is the same question, link them" : "To show it to the person as it is"}: plannotator inbox coordinator pass-up ${one.question}${one.alike ? ` --as ${one.yours}` : ""}`;
  });
  return `\nYour agents still wait for an answer to what is below. When a question of yours asks one of these, link the two (\`pass-up <its id> --as ${waiting[0]!.yours}\`): the person's answer then goes straight to that agent, with nothing for you to carry over. Next time put \`For: <its id>\` in the question block.\n${lines.join("\n")}${more > 0 ? `\nand ${more} more: plannotator inbox coordinator inbox --kind question` : ""}`;
}

/**
 * The send tools' nudge (approval "inbox-decision-mode", agent contract
 * lines): a question the agent is stopped or held up on that has no
 * `Stakes:` line. Never a refusal. "" when there is none.
 */
export function noStakesText(count: number): string {
  if (count <= 0) return "";
  return count === 1
    ? " 1 question you are stopped or held up on has no `Stakes:` line; next time add one (what the choice affects, one sentence) so the person can decide in one look."
    : ` ${count} questions you are stopped or held up on have no \`Stakes:\` line; next time add one to each (what the choice affects, one sentence) so the person can decide in one look.`;
}

/**
 * The send tools' nudge for a question that marks its recommendation inside
 * a choice label (`- [ ] Foo (Recommended)`, the AskUserQuestion habit) with
 * no `Recommended:` line. The card reads one marked choice as the
 * recommendation, but two on a pick-one question name none, so the agent is
 * told the grammar. Never a refusal. "" when there is none.
 */
export function recommendedInLabelText(count: number): string {
  if (count <= 0) return "";
  return count === 1
    ? " 1 question marks its recommendation inside a choice label; next time mark it only with `Recommended: <label>` on its own line after the choices, and keep labels plain."
    : ` ${count} questions mark their recommendation inside a choice label; next time mark each only with \`Recommended: <label>\` on its own line after the choices, and keep labels plain.`;
}

/**
 * Questions asked about pictures with bare text choices, where the pictures
 * are the options (`inbox-picture-choices.ts` says how they are matched).
 */
export { questionsWithoutPictureChoices } from "./inbox-picture-choices";

/**
 * The send_message result's advice for each such question: send it again as
 * picture choices, replacing this one (`reply_to` the message just sent,
 * `supersedes` its `<message id>/<key>`). Never a refusal. "" when there is none.
 */
export function choicesWithoutPicturesText(messageId: string, found: { keys: readonly string[]; pictures: number }): string {
  return found.keys
    .map(
      (key) =>
        ` The question's choices have no pictures, but ${found.pictures} pictures sit above it: visual options are picture choices. Send the question again with reply_to "${messageId}" and supersedes "${messageId}/${key}", each choice as \`- [ ] Label — ![alt](path) what it means\`.`,
    )
    .join("");
}

/** A message id (`msg_` and a 26-character ULID), as an agent might pass one as `thread` by mistake. */
const MESSAGE_ID_SHAPE = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/i;

/**
 * `thread` is a name. A value shaped like a message id is an agent that meant
 * reply_to: refused, instead of silently starting a new thread named after
 * the id. Beside reply_to (which already places the message) it is refused
 * too, because there `thread` may name a thread the person started, and an id
 * is never a name; the refusal then says to leave `thread` out.
 */
export function refuseIdShapedThread(thread: string | undefined, replyTo?: string): void {
  const value = thread?.trim();
  if (!value || !MESSAGE_ID_SHAPE.test(value)) return;
  if (replyTo?.trim()) {
    throw new InboxError(
      "validation_error",
      `thread: "${value}" is a message id, and thread takes a name. You passed reply_to, which already places this message: leave thread out (or, to name a thread the person started, pass a few words).`,
    );
  }
  throw new InboxError(
    "validation_error",
    `thread: "${value}" is a message id, and thread takes a name. To write in an existing thread, pass reply_to ${value} instead.`,
  );
}

/**
 * A `subject` that is not one line of plain text (`checkInboxSubject`):
 * refused before any file is copied or project made, so nothing is written
 * and a corrected retry with the same idempotency_key lands once. The store
 * checks again.
 */
export function refuseBadSubject(subject: unknown): void {
  const checked = checkInboxSubject(subject);
  if (!checked.ok) throw new InboxError("validation_error", `subject: ${checked.message}`, { field: "subject" });
}

/** An agent's message into `project`, routed by the store (send_message, submit_guide). */
export async function sendAgentMessage(
  context: InboxMcpContext,
  project: InboxProject,
  input: AgentSendInput,
  guide?: InboxGuideRef,
  wakes = false,
): Promise<{ structured: Record<string, unknown>; replayed: boolean; notFramed: string[]; questions: number; asked: { key: string; prompt: string }[]; attachments: number; superseded: number; actions: number; done: number; answered: number; imagesNotShown: ImageNotShown[]; mediaNotShown: MediaNotShown[]; linksNotFound: LinkNotFound[]; questionMediaNotShown: QuestionMediaNotShown[]; pagesNotShown: PageNotShown[]; attachedImagesNotInBody: string[]; questionOpenersWithText: QuestionOpenerWithText[]; noStakes: number; recommendedInLabel: number; questionsToCheck: InboxQuestionToCheck[]; choicesWithoutPictures: { keys: string[]; pictures: number }; withoutPictures: QuestionWithoutPictures[]; aboutLooks: string[]; pointsOut: QuestionPointsOut[]; unaskedFiles: string[]; naming: InboxSendResult["naming"] | null; priority: boolean | null; priorityText: string }> {
  const { store } = context;
  refuseIdShapedThread(input.thread, input.reply_to);
  refuseBadSubject(input.subject);
  const look = readInboxLook(input.look, input.look_name);
  if (!look.ok) throw new InboxError("validation_error", `${look.field}: ${look.reason}`, { field: look.field });
  // Before anything is copied: a question that says it stands for another's must be able to. A replay was checked when it was sent.
  const first = input.idempotency_key ? store.agentMessageByKey(project.id, input.idempotency_key) : null;
  const replayed = !!first;
  // Asked once: a git that doesn't answer is not remembered, so each ask would wait for it again.
  const from = (input.project_path && isAbsolute(input.project_path) && (await context.projectRootOf?.(input.project_path).catch(() => null))) || null;
  // A reply names its thread, so nothing above asked where its sender's repository is: unanswered, its folder would be lost.
  if (from?.waits && !replayed) throw projectUnresolved(from.folder);
  const into = input.reply_to ? (store.message(ownMessageId(store, input.reply_to))?.thread_id ?? null) : input.thread?.trim() ? store.threadRoutedBy(project.id, input.thread) : null;
  const standsFor = replayed ? [] : (context.standIn?.()?.check({ body: input.body, session: input.agent_session?.trim() || null, thread_id: into, supersedes: input.supersedes }) ?? []);
  // Where relative paths start: the folder the agent works in, when its connection says (a cd away from its project).
  const working = !!input.working_folder && isAbsolute(input.working_folder);
  const here = working ? input.working_folder : input.project_path;
  const base = here && isAbsolute(here) ? here : project.root;
  // The one file the person approves (`approval`): in the list, added at its end when the agent did not name it there.
  const gated = withApprovalPath(input.attachments, input.approval, base);
  // Pictures sent as bytes in this send (a cloud agent's, inbox-cloud-pictures.ts): each shows in the body, not again below it.
  const uploaded = !first && context.inlineImageFiles?.length ? inboxSendUploadPictures(input.body, context.inlineImageFiles, gated.attachments) : null;
  const attachmentInput = uploaded ? uploaded.attachments : gated.attachments;
  // A replay keeps the first send's files, and reads none: they may be gone from where they were.
  let attachments: InboxAttachment[] | undefined = first?.attachments;
  if (!first && attachmentInput && attachmentInput.length > 0) {
    if (!context.recordAttachments) throw new InboxError("validation_error", "attachments: not taken by this Inbox.");
    try {
      const gateAt = gated.index === null || !uploaded ? gated.index : attachmentInput.indexOf(gated.attachments![gated.index]!);
      attachments = markApproval(await context.recordAttachments(attachmentInput, project, base), gateAt !== null && gateAt >= 0 ? gateAt : null);
    } catch (error) {
      throw approvalRefusal(error, gated.index, gated.index !== null && gated.index >= (input.attachments?.length ?? 0));
    }
  }
  // The question blocks inside attached Markdown files (issue #2828): answerable in the window like the body's.
  // Only from a file that says to ask, or the one to approve; the others are just read.
  const { asked: attachmentQuestions, unasked } = await readInboxAttachmentQuestions(store.dir, attachments ?? []);
  const pictureIt = attachments && attachments.length > 0 ? await readInboxPictureItPage(store.dir, attachments) : null;
  const fromProject = senderProject(context, from, project);
  const basePath = await sendBasePath(context, here, project, from, working, fromProject?.root);
  // A question's prototypes (`Prototype:` lines): each file one of these attachments, each running app checked and
  // probed, before anything is written. A replay of a message already sent probes nothing: an app stopped since the
  // first send must not make a retry read as "not sent".
  // A cloud agent's words (the door's call, or its message carried here from a linked computer): nothing in them is
  // read or asked for on this computer (inbox-no-local-reads.ts).
  const cloud = !!context.noLocalReads || isInboxCloudAuthor({ kind: "agent", host: input.agent_host, session: input.agent_session });
  const prototypes = await checkSendPrototypes(input.body, {
    attachments: attachments ?? [],
    bases: [here && isAbsolute(here) ? here : project.root, basePath ?? "", project.root],
    checkApps: cloud ? contentOnlyPrototypeApps(input.body, context.checkPrototypeApps) : context.checkPrototypeApps,
    probing: !first,
  });
  // The images the body shows, copied now under the message-image route's rules (inline-images.ts):
  // files of the thread, with a sent version. One that cannot be read is captured on a later read.
  // Asynchronous and yielding; the blobs stay staged until the store accepts the message.
  // Pictures sent as bytes go first, so each is taken now: their bytes are not on disk for a later read to find.
  const fromBytes = uploaded && uploaded.pictures.size > 0 ? [...uploaded.pictures.keys()] : null;
  // A session on another computer (inbox-far-send.ts) or a cloud agent (noLocalReads): only the pictures it sent as bytes, never a path on this disk.
  const farAuthor = input.agent_machine ?? context.farAuthor, sealed = !!farAuthor || cloud;
  const { notShown: notPlayed, filmSizes } = cloud ? { notShown: [], filmSizes: [] } : await lookAtMedia(input.body, { root: project.root, base: basePath });
  const captured = !first && (sealed ? !!fromBytes : bodyShowsLocalImages(input.body))
    ? await captureInboxInlineImages(store.dir, {
        body: input.body,
        root: project.root,
        base: basePath,
        anywhere: true,
        sentAt: new Date().toISOString(),
        stage: true,
        ...(uploaded && fromBytes
          ? {
              files: uploaded.pictures,
              refs: sealed ? [...fromBytes] : [...fromBytes, ...inboxMessageImageRefsInOrder(input.body).filter((ref) => !uploaded.pictures.has(ref))],
              max: Math.max(INBOX_INLINE_IMAGES_MAX, fromBytes.length),
            }
          : {}),
      })
    : null;
  // A picture sent as bytes that could not be shown is attached below the message instead, so its file is kept.
  const notShownUploads = uploaded ? [...new Set((captured?.failures ?? []).flatMap((failure) => uploaded.pictures.get(failure.ref)?.id ?? []))] : [];
  if (notShownUploads.length > 0) {
    try {
      attachments = [...(attachments ?? []), ...(await context.recordAttachments!(notShownUploads, project, base))];
    } catch (error) {
      await captured?.discard();
      throw error;
    }
  }
  let result: ReturnType<InboxStore["sendMessage"]>;
  try {
    result = store.sendMessage({
      project_id: project.id,
      author: {
        kind: "agent",
        host: input.agent_host?.trim() || null,
        session: input.agent_session?.trim() || null,
        name: inboxStoredAgentName(input.agent_name),
        ...(input.subagent ? { subagent: input.subagent } : {}),
        ...(farAuthor ? { machine: farAuthor.id, ...(farAuthor.name ? { machine_name: farAuthor.name } : {}), ...(farAuthor.project ? { machine_project: farAuthor.project } : {}) } : {}),
      },
      body: input.body,
      subject: input.subject ?? null,
      reply_to: ownMessageId(context.store, input.reply_to) ?? null,
      idempotency_key: input.idempotency_key ?? null,
      thread: input.thread ?? null,
      ...(input.inbox ? { inbox: input.inbox } : {}),
      attachments,
      ...(attachmentQuestions.length > 0 ? { attachment_questions: attachmentQuestions } : {}),
      inline_images: captured?.images,
      ...(!sealed && filmSizes.length > 0 ? { film_sizes: filmSizes } : {}),
      ...(prototypes.liveSites.length > 0 ? { live_sites: prototypes.liveSites } : {}),
      ...(pictureIt ? { picture_it: pictureIt } : {}),
      guide: guide ?? null,
      base_path: basePath,
      from_project: fromProject,
      supersedes: input.supersedes ?? null,
      ...(input.reason ? { reason: input.reason } : {}),
      done: input.done ?? null,
      ...(look.mark ? { look: look.mark } : {}),
      ...(input.answered_in_reply ? { answered_in_reply: input.answered_in_reply } : {}),
      ...(wakes ? { wakes: true } : {}),
      ...(context.alertHoldMs ? { alert_hold_ms: context.alertHoldMs } : {}),
    });
  } catch (error) {
    await captured?.discard();
    throw error;
  }
  // A replay keeps the records the first send wrote; this send's copies are not used.
  if (result.replayed) await captured?.discard();
  else await captured?.commit();
  const message = result.message;
  if (!result.replayed) context.standIn?.()?.link(message, standsFor);
  const notLinked = result.replayed ? [] : (context.standIn?.()?.forgotten(message) ?? []);
  const contextHint = !result.replayed && context.standIn?.()?.threadContextHint(message);
  const listed = input.priority !== undefined && !result.replayed ? applyPriorityItem(store, message, input.priority) : { priority: null, line: "" };
  const notRanked = input.priority === undefined && !result.replayed && holdsUpUnranked(store, message) ? inboxNotRankedText(message.thread_id) : null;
  const landed = store.project(message.project_id)!;
  // A question inside an attached file (issue #2828) names the file it is in.
  const questions = (message.questions ?? []).filter((q) => q.kind !== "action").map((q) => ({ key: q.key, kind: q.kind, prompt: q.prompt, ...(q.attachment ? { file: q.attachment.name } : {}) }));
  // Action items (`:::action`): their keys, so the agent can mark one done later.
  const actions = (message.questions ?? []).filter((q) => q.kind === "action").map((q) => ({ key: q.key, prompt: q.prompt }));
  const superseded = store.supersededBy(message.id);
  const markedDone = result.done ?? [];
  const markedAnswered = result.answered_in_reply ?? [];
  const notShown = imagesNotShown(input.body, captured?.failures ?? []);
  // Links to a file that opens nothing in the window (a session on another computer names its own disk, a cloud agent none here: not checked).
  // The message is already stored: a check that fails is left out, never an error for a sent message.
  const notFound = sealed ? [] : await linksNotFound(store, message, undefined, context.linkPulls).catch(() => []);
  const questionMedia = questionMediaNotShown(input.body);
  const bigPages = pagesNotShown(message.attachments);
  // A file that only repeats the message's own questions left nothing unasked.
  const askedKeys = new Set((message.questions ?? []).map((q) => q.key));
  const unaskedFiles = result.replayed ? [] : unasked.filter((file) => file.questions.some((q) => !askedKeys.has(q.key))).map((file) => file.name);
  // Pictures sent only as attachments (tiles at the bottom, away from the words about them):
  // the result advises the next message; the send and what the person sees are unchanged.
  // The message is already stored: advice that fails is left out, never an error for a sent message.
  let attachedOnly: string[] = [];
  try {
    attachedOnly = attachedImagesNotInBody(input.body, input.attachments, here && isAbsolute(here) ? here : project.root, basePath ?? project.root);
  } catch {
    attachedOnly = [];
  }
  // A `:::question {#x}` line: text after the name, so no block opened and the person cannot answer it.
  // The result names each line; the send and what the person sees are unchanged, and a failure is left out.
  let openers: QuestionOpenerWithText[] = [];
  try {
    openers = questionOpenersWithText(input.body);
  } catch {
    openers = [];
  }
  // A question the agent is stopped or held up on, with no `Stakes:` line:
  // the result nudges (never refuses), so the person can decide in one look.
  const noStakes = (message.questions ?? [])
    .filter((q) => q.kind !== "action" && (q.stopped !== null || q.holds_up.length > 0) && !q.stakes)
    .map((q) => q.key);
  // A question written with a recommended marker in a choice label (read
  // by the parser or not, with or without a `Recommended:` line).
  const recommendedInLabel = inboxQuestionKeysWithRecommendedMarker(message.body);
  // A pick-one block with no choices, or a `Recommended:` line that names none
  // of the choices: the result asks the agent to look again
  // (the send and what the person sees are unchanged; a failure is left out).
  let toCheck: InboxQuestionToCheck[] = [];
  try {
    toCheck = inboxQuestionsToCheck(message.body);
  } catch {
    toCheck = [];
  }
  // A question with bare text choices, two or more of them each shown by a picture outside it: send_message advises sending it again as picture choices.
  const choicesWithoutPictures = questionsWithoutPictureChoices(message.body);
  // A question about a screen that shows none, or a pick with a gap in its row of pictures. One picture advice per question.
  const withoutPictures = questionsWithoutPictures(message.body, choicesWithoutPictures.keys);
  // Questions about how something looks: the person's to pick, so never the "do it yourself" note.
  const aboutLooks = questionsAboutLooks(message.body);
  // A question whose words point at pictures outside its block ("like these pictures"): the card is often shown alone.
  const pointsOut = questionsPointingOut(message.body, [...choicesWithoutPictures.keys, ...withoutPictures.map((q) => q.question)]);
  const notFramed = result.replayed ? [] : prototypes.liveSites.filter((site) => site.framed === false).map((site) => site.url);
  return {
    notFramed,
    imagesNotShown: notShown,
    mediaNotShown: notPlayed,
    linksNotFound: notFound,
    questionMediaNotShown: questionMedia,
    pagesNotShown: bigPages,
    unaskedFiles,
    attachedImagesNotInBody: attachedOnly,
    questionOpenersWithText: openers,
    noStakes: noStakes.length,
    recommendedInLabel: recommendedInLabel.length,
    questionsToCheck: toCheck,
    choicesWithoutPictures,
    withoutPictures,
    aboutLooks,
    pointsOut,
    superseded: superseded.length,
    actions: actions.length,
    done: markedDone.length,
    answered: markedAnswered.length,
    replayed: result.replayed,
    naming: result.naming ?? null,
    priority: listed.priority,
    priorityText: notRanked ? ` ${notRanked}` : listed.line,
    questions: questions.length,
    asked: (message.questions ?? []).map((q) => ({ key: q.key, prompt: q.prompt })),
    attachments: message.attachments?.length ?? 0,
    structured: {
      message_id: message.id,
      thread_id: message.thread_id,
      /** True when this message started the thread. */
      new_thread: message.thread_id === message.id,
      thread_name: store.message(message.thread_id)?.thread_name ?? null,
      project: { id: landed.id, name: landed.name, root: landed.root },
      questions,
      ...(actions.length > 0 ? { actions } : {}),
      attachments: (message.attachments ?? []).map((a) => ({ id: a.id, name: a.name, kind: a.kind, path: a.path })),
      /** The earlier questions this message superseded (`<message id>/<key>`). */
      superseded,
      /** The action items this message marked done (`done`). */
      ...(markedDone.length > 0 ? { done: markedDone } : {}),
      ...(markedAnswered.length > 0 ? { answered_in_reply: markedAnswered, answered_in_reply_marks: result.answered_in_reply_marks ?? [] } : {}),
      ...(result.answered_in_reply_skipped?.length ? { answered_in_reply_skipped: result.answered_in_reply_skipped } : {}),
      ...(result.skipped ? { skipped: result.skipped } : {}),
      replayed: result.replayed,
      cursor: store.messageCursor(message.id) ?? store.cursor(),
      url: threadUrl(context.baseUrl(), message.thread_id),
      // A reply into a thread the person started that this agent may name (approval "inbox-agent-names-own-thread").
      // `named_thread` is the name set, or null while the thread stays unnamed (`naming_refused` says why a name was refused).
      ...(result.naming ? { named_thread: result.naming.status === "named" ? result.naming.name : null } : {}),
      ...(result.naming?.status === "refused" ? { naming_refused: result.naming.code } : {}),
      ...(result.naming && result.naming.status !== "named" ? { name_this_thread: true } : {}),
      /** The thread's Priority after this send (inbox-mcp-priority.ts): absent when it passed no `priority`. */
      ...(listed.priority !== null ? { priority: listed.priority } : {}),
      /** Its item taken back, the thread stays in Priority: the person added it. */
      ...(listed.added ? { stays_added_by_person: true } : {}),
      /** The words themselves: Claude Code shows its model the structured result alone. */
      ...(notRanked ? { not_ranked: notRanked } : {}),
      /** Images the body shows that the window will not (missing, not an image, too large, hidden, remote). */
      ...(notShown.length > 0 ? { images_not_shown: notShown.slice(0, IMAGES_NOT_SHOWN_MAX) } : {}),
      ...(notShown.length > IMAGES_NOT_SHOWN_MAX ? { images_not_shown_more: notShown.length - IMAGES_NOT_SHOWN_MAX } : {}),
      ...(notPlayed.length > 0 ? { media_not_shown: notPlayed.slice(0, MEDIA_NOT_SHOWN_MAX) } : {}),
      ...(notPlayed.length > MEDIA_NOT_SHOWN_MAX ? { media_not_shown_more: notPlayed.length - MEDIA_NOT_SHOWN_MAX } : {}),
      /** Links in the body to a file that opens nothing: none where the window looks (`path`: the message's own folder), none attached in the thread. */
      ...(notFound.length > 0 ? { links_not_found: notFound.slice(0, LINKS_NOT_FOUND_MAX) } : {}),
      ...(notFound.length > LINKS_NOT_FOUND_MAX ? { links_not_found_more: notFound.length - LINKS_NOT_FOUND_MAX } : {}),
      /** Sounds and videos written inside a question (`question`: its key): the card shows them as text. */
      ...(questionMedia.length > 0 ? { question_media_not_shown: questionMedia.slice(0, SEND_WARNINGS_MAX) } : {}),
      ...(questionMedia.length > SEND_WARNINGS_MAX ? { question_media_not_shown_more: questionMedia.length - SEND_WARNINGS_MAX } : {}),
      /** Attached HTML pages whose own bytes are past what the page route keeps (`limit`; inbox-send-warnings.ts: a lower bound). */
      ...(bigPages.length > 0 ? { pages_not_shown: bigPages.slice(0, SEND_WARNINGS_MAX) } : {}),
      ...(bigPages.length > SEND_WARNINGS_MAX ? { pages_not_shown_more: bigPages.length - SEND_WARNINGS_MAX } : {}),
      /** Attached pictures the body does not show with `![alt](path)`, as written (a nudge; the message was sent). */
      ...(attachedOnly.length > 0 ? { attached_images_not_in_body: attachedOnly } : {}),
      /** Lines that start with a question directive and text after it, so they opened no block (a warning; the message was sent). */
      ...(openers.length > 0 ? { question_openers_with_text: openers.slice(0, QUESTION_OPENERS_WITH_TEXT_MAX) } : {}),
      ...(openers.length > QUESTION_OPENERS_WITH_TEXT_MAX ? { question_openers_with_text_more: openers.length - QUESTION_OPENERS_WITH_TEXT_MAX } : {}),
      /** Keys of the Stopped / Holds up questions with no `Stakes:` line (a nudge; the message was sent). */
      ...(noStakes.length > 0 ? { no_stakes: noStakes } : {}),
      /** Keys of the questions that marked their recommendation in a choice label, not a `Recommended:` line (a nudge; the message was sent). */
      ...(recommendedInLabel.length > 0 ? { recommended_in_label: recommendedInLabel } : {}),
      /** Questions to look at again (advice; the message was sent): `questions_to_check`, a pick-one block with no choices
       *  (`no_choices`, the directive as written); `recommended_unmatched`, a pick block whose `Recommended:` line names none
       *  of its choices (the line as read). Two lists, so an older `plannotator inbox call` reading the first prints it right. */
      ...questionsToCheckFields(toCheck),
      /** Its agents' questions that wait while it asked something without naming them (a nudge; the message was sent). */
      ...(notLinked.length > 0 ? { not_linked: notLinked.slice(0, NOT_LINKED_MAX) } : {}),
      ...(contextHint ? { thread_context_hint: contextHint } : {}),
      ...(notLinked.length > NOT_LINKED_MAX ? { not_linked_more: notLinked.length - NOT_LINKED_MAX } : {}),
      /** The sender's questions that stand for its agents' (`For:`): the person's answer goes to that agent; `as_text`, the choices that reach it as words. */
      ...(standsFor.length > 0 ? { stands_for: standsFor.map((one) => ({ question: `${message.id}/${one.key}`, for: one.question, ...(one.as_text.length > 0 ? { as_text: one.as_text } : {}) })) } : {}),
      ...(notFramed.length > 0 ? { prototypes_not_framed: notFramed } : {}),
    },
  };
}

/**
 * The one line a removed agent's post carries (approval "inbox-remove-agent-from-thread", the words approved): the
 * person removed it from the thread, so it is told nothing at the time; its own post lands and it stays out.
 */
export const INBOX_REMOVED_FROM_THREAD_TEXT = "You were removed from this thread. Your message is posted, but the person's replies come to you only if they write to you again.";

/**
 * That line, on a line of its own, on the sender's first post into a thread it is out of since the person removed it
 * (once per removal: its later posts there carry nothing); "" otherwise.
 */
export function removedFromThreadText(store: InboxStore, structured: Record<string, unknown>, session: string | undefined): string {
  const who = session?.trim();
  if (!who || structured.new_thread === true) return "";
  return store.firstPostSinceRemoval(String(structured.thread_id), who, String(structured.message_id)) ? `\n${INBOX_REMOVED_FROM_THREAD_TEXT}` : "";
}

/**
 * ", superseding 1 earlier question", ", superseding 1 earlier action item", or
 * ", superseding 2 earlier questions and 1 action item", from the superseded ids
 * (`<message id>/<key>`; an action item's key starts with `a-`). "" for none.
 */
export function supersededWords(ids: readonly string[]): string {
  const todos = ids.filter((id) => /\/a-[0-9a-f]/.test(id)).length;
  const questions = ids.length - todos;
  const parts = [
    questions > 0 ? `${questions} earlier question${questions === 1 ? "" : "s"}` : "",
    todos > 0 ? `${todos}${questions > 0 ? "" : " earlier"} action item${todos === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `, superseding ${parts.join(" and ")}` : "";
}

/** send_message's (and submit_guide's) one line about naming a thread the person started, or "". */
export function namingLine(naming: InboxSendResult["naming"] | null | undefined): string {
  if (!naming) return "";
  if (naming.status === "named") return ` Named this thread: ${naming.name}.`;
  if (naming.status === "refused" && naming.code === "thread_name_taken") {
    return ` The thread was not named: ${naming.reason} Pick another name and reply again with it in \`thread\`.`;
  }
  if (naming.status === "refused") return ` The thread was not named: ${naming.reason} Pass a valid \`thread\` (a few words) on a later reply to name it.`;
  return " This thread the person started still needs a name from you: pass `thread` (a few words saying what it is about) on a later reply to name it, once.";
}

/**
 * One thread in read_thread's list, as an agent reads it: what it needs to
 * pick a thread to read, not the window's row (whose `unread` and
 * section counters are the person's).
 */
export interface InboxAgentThreadRow {
  thread_id: string;
  subject: string | null;
  thread_name: string | null;
  /** The reader's steps there, done of total (approval "inbox-thread-steps"): only while the person has steps on. */
  steps?: { done: number; total: number };
  /** Where the thread sits in the person's list (`stopped`, `holding`, `waiting`, `new`, `sent`, `quiet`). */
  section: InboxListRow["section"];
  message_count: number;
  /**
   * Questions and action items in it still waiting on the person: `open`
   * (`actions` of them action items; absent from an older linked machine),
   * and `picked` (answered in the window, not sent yet); `prompt` is the
   * first open one's.
   */
  questions: { open: number; actions?: number; picked: number; prompt: string | null };
  last_author: InboxListRow["last_author"];
  last_at: string;
  /**
   * The person's last message in the thread (a reply, a New message), or null
   * when they wrote none. The Inbox's own notes (Mark read's set-aside note,
   * the reopened note, the 👍 note) are not the person's words and never count.
   */
  last_person_at: string | null;
  last_person_message_id: string | null;
  /**
   * The person wrote something in it for you that no agent has read yet: a
   * reply after the thread's agent-read mark (any agent's read_thread reads
   * it), a message addressed to you (`to`) not yet delivered (your wake
   * delivers it, or on Codex and Qwen your own read_thread), or a reply that
   * tags you or that you own with tags, until your own delivery or read. The
   * Inbox's own notes never count.
   */
  unread: boolean;
  /**
   * Only on a resolved (archived) thread: listed with include_resolved, or
   * listed anyway because an agent wrote in it after the archive.
   */
  resolved_at?: string;
  /** The reader is the coordinator whose chat this is: its connection reads it after a compaction (`inboxSessionThreadsText`). */
  you_coordinate?: true;
}

/**
 * Whether the person wrote in the thread for `caller` and no agent read it:
 * a reply after the thread's agent-read mark, a message addressed to the
 * caller (`to`) not yet delivered, or a reply with tags the caller has not
 * taken. The Inbox's 👍 notes are not in the thread.
 */
function personFacts(store: InboxStore, threadId: string, caller: string | null): { unread: boolean; last: InboxMessage | null } {
  const checked = store.message(threadId)?.agent_checked_seq ?? 0;
  let unread = false;
  let last: InboxMessage | null = null;
  for (const message of store.thread(threadId)?.messages ?? []) {
    if (!isPersonAuthor(message.author)) continue;
    // The Inbox's own notes are not the person's words. Their assistant's words passed on to this caller
    // (inbox-assistant-relay.ts) are unread for it until it took them, as a reply addressed to it is.
    if (isInboxNote(message)) {
      if (isInboxAssistantRelay(message) && caller && message.to?.session === caller && !message.delivery) unread = true;
      continue;
    }
    last = message;
    // A reply that tags agents is unread for each recipient until it took it, never by another agent's read:
    // its delivery (its own read records it for an owner no connection wakes), or `read_at` for such a tag.
    if (message.tags && message.tags.length > 0) {
      if (caller && store.isOwner(message, caller)) {
        if (!message.delivery) unread = true;
      } else if (caller && message.tags.some((t) => t.session === caller && !t.delivery && !t.read_at)) unread = true;
      continue;
    }
    if (message.to) {
      if (message.to.session === caller && !message.delivery) unread = true;
      continue;
    }
    // A plain reply: after the agent-read mark, not delivered (its recipient's read past a reply the mark
    // waits at, owed to another session, records its delivery), and one this caller's read settles. A reply
    // owed to another session is not the caller's to read: it would stay "unread" after every read it makes.
    if ((store.messageCursor(message.id) ?? 0) > checked && !message.delivery && store.readSettles(message, caller)) unread = true;
  }
  return { unread, last };
}

/** One row of read_thread's list as a line of text: every field the structured row holds. */
export function threadRowText(row: Omit<InboxAgentThreadRow, "unread"> & { unread?: boolean; tagged_you?: true; project?: string; machine?: { name: string } }): string {
  const parts = [`- ${row.thread_id}`];
  // A thread on a linked computer (inbox-mcp-far-find.ts).
  if (row.machine) parts.push(`on ${row.machine.name}`);
  if (row.project) parts.push(`in ${row.project}`);
  if (row.subject) parts.push(JSON.stringify(row.subject));
  if (row.thread_name) parts.push(`name ${JSON.stringify(row.thread_name)}`);
  parts.push(row.section, `${row.message_count} message${row.message_count === 1 ? "" : "s"}`);
  const { open, actions, picked, prompt } = row.questions;
  if (open + picked > 0) {
    parts.push(`${open > 0 && actions !== undefined ? openItemsLabel(open - actions, actions) : `${open} open`}${picked > 0 ? `, ${picked} picked not sent` : ""}${prompt ? `: ${JSON.stringify(clip(prompt, 100))}` : ""}`);
  }
  parts.push(`last ${row.last_author} ${shortTime(row.last_at)}`);
  if (row.last_person_message_id && row.last_person_at) parts.push(`person's last ${row.last_person_message_id} ${shortTime(row.last_person_at)}`);
  // A linked computer's row has none: read there with no session, it would not say what this agent has read.
  if (row.unread) parts.push("unread: the person wrote something you have not read");
  // The person tagged the reader in this thread (approval "inbox-tag-agents"), in any project.
  if (row.tagged_you) parts.push("the person tagged you here");
  if (row.steps) parts.push(`steps ${row.steps.done}/${row.steps.total}`);
  if (row.resolved_at) parts.push(`resolved ${shortTime(row.resolved_at)}`);
  return parts.join(" · ");
}

/** One line per question and action item a send asked, in their order in the message: its `<message id>/<key>` (what `supersedes` and `done` take) and its prompt, clipped. */
export function askedRefsText(messageId: string, asked: readonly { key: string; prompt: string }[]): string {
  return asked.map((item) => `\n- ${messageId}/${item.key}: ${JSON.stringify(clip(item.prompt, 80))}`).join("");
}

export function agentThreadRow(store: InboxStore, row: InboxListRow, caller: string | null): InboxAgentThreadRow {
  const person = personFacts(store, row.thread_id, caller);
  return {
    thread_id: row.thread_id,
    subject: row.subject,
    thread_name: row.thread_name,
    // The section without the person's unsent work: a reply draft (and comments not sent) never reach an agent.
    // Nor a guided review not answered: that floor is the person's list only, so an agent reads what it read before.
    section: inboxSectionOf({ ...row, unsent: null, guide_unanswered: false }),
    message_count: row.message_count,
    // Its own question whose alert still waits (do-it.ts) is open to the agent that asked it.
    questions: { open: row.questions.open + store.heldOpen(row.thread_id), actions: Math.min(row.questions.open, row.questions.actions ?? 0), picked: row.questions.picked, prompt: row.questions.prompt },
    last_author: row.last_author,
    last_at: row.last_at,
    last_person_at: person.last?.created_at ?? null,
    last_person_message_id: person.last?.id ?? null,
    unread: person.unread,
    ...(row.resolved_at ? { resolved_at: row.resolved_at } : {}),
  };
}

function offFor(context: Pick<InboxMcpContext, "sessionOff">, name: string, input: Record<string, unknown>): boolean {
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  return !!session && !!context.sessionOff && context.sessionOff(session) && inboxOffRefuses({ action: name });
}

export function createInboxMcpServer(context: InboxMcpContext): McpServer {
  const { store } = context;
  const clock = () => context.now?.() ?? Date.now();
  const server = new McpServer(
    { name: "plannotator-inbox", version: "1.0.0" },
    { instructions: inboxMcpInstructions(context.inboxReminder?.() ?? null, inboxMcpTierOf(context.mcpClient), context.words?.()),
      // It never says that its tools changed. Said otherwise (the library's default), Claude Code opens
      // `subscriptions/listen` at its start and waits about 27 seconds for it before its first message.
      capabilities: { tools: { listChanged: false } },
    },
  );
  // Every tool's result carries a Tidy waiting on an agent no connection wakes (MCP only), once, at its end, and, for an
  // agy CLI conversation nothing wakes yet, the command that links it, first (inbox-mcp-antigravity-link.ts).
  // Its input is read with the slips agents make mended first (`id` for thread_id, ...: inbox-mcp-mend.ts).
  const register = server.registerTool.bind(server) as (name: string, config: unknown, handler: (input: never, ctx: unknown) => Promise<ToolResult>) => unknown;
  server.registerTool = ((name: string, config: unknown, handler: (input: Record<string, unknown>, ctx: unknown) => Promise<ToolResult>) =>
    register(name, withMendedInput(name, config), async (input: Record<string, unknown>, ctx: unknown) =>
      offFor(context, name, input)
        ? { content: [{ type: "text", text: INBOX_OFF_TOOL_TEXT }], isError: true }
        : withAntigravityLink(context.antigravityLinkNeeded, name, withRulesChanged(context, await withTidy(context, await handler(input, ctx), input, ctx), input, !!callerSubagent(ctx)), input, ctx, INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT))) as unknown as typeof server.registerTool;

  const writingStyle = context.writingStyle?.() ?? "";
  server.registerTool(
    "send_message",
    {
      title: "Send a message to the person",
      description: SEND_MESSAGE_DESCRIPTION,
      // Named only when it is not the default sentence, which readers know by itself: a default install lists as before.
      ...(writingStyle && writingStyle !== INBOX_BRO_LINE ? { _meta: { [INBOX_WRITING_STYLE_META_KEY]: writingStyle } } : {}),
      inputSchema: z
        .object({
          // Code review on: one more sentence, the thread agent's `:::note` (context notes, approval "inbox-context-notes").
          // The person's writing style, when on, in the body's description too.
          body: z.string().min(1).describe(inboxBodyWithStyle(context.codeReviewOn?.() ? `${SEND_BODY_DESCRIPTION}\n\n${INBOX_NOTE_BLOCK_LINE}` : SEND_BODY_DESCRIPTION, writingStyle)),
          ...SEND_ROUTING_FIELDS,
          attachments: z
            .array(z.string())
            .optional()
            .describe(
              `Files to show the person beside your message, e.g. ["docs/plan.md", "proto/admin.html", "src/retry.mjs"]: absolute (anywhere you can read) or relative to project_path. ${INBOX_ATTACHMENTS_PICTURES_LINE} Any regular file, any size. Markdown, plain text, config and data files, Mermaid and Graphviz sources and HTML (its frames load from its folder; its images from anywhere on this computer, or the web) open in Plannotator's viewers; images (PNG, JPEG, GIF, WebP, SVG, AVIF, BMP, ICO) show below the message; videos (MP4, MOV, WebM) play beside it, and the person comments at moments (each comment comes back with its time and the paused frame's path); source code, scripts and other text open as code with line comments; PDFs and anything else are offered as a download. Folders and .env files are refused. The Inbox keeps the version you sent and shows the file as it is now, saying when it changed. When the person may have a file open, change it in small edits, one part at a time, instead of writing the whole file again. They see each change land where it is. The person's annotations, including comments on images and code lines, come back in their reply. Each attachment's kind in the result is markdown, text, html, mermaid, graphviz, code, image, video, pdf or file; treat any other as file. A markdown link to an attached file in the body, e.g. [the mock](proto/admin.html), opens it beside the thread; ${INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE}`,
            ),
          // One file the person approves (inbox-attachment-approval.ts): added to attachments when missing.
          approval: z.string().optional().describe(INBOX_APPROVAL_FIELD_DESCRIPTION),
          ...ARTIFACT_MARK_FIELDS,
          // Review (inbox-looks.ts): the pictures are what the person gets.
          ...(context.looksOn?.() ? { look: z.enum(INBOX_LOOK_WORDS).optional().describe(INBOX_LOOK_DESCRIPTION), look_name: z.string().optional().describe(INBOX_LOOK_NAME_DESCRIPTION) } : {}),
          answered_in_reply: z.array(z.object({ question: z.string(), reply: z.string().optional(), quote: z.string().optional() }).strict()).optional().describe(INBOX_ANSWERED_IN_REPLY_DESCRIPTION),
          // A thread's PRs (approval "inbox-pr-binding"): added to the thread the message lands in. Always on.
          pulls: PULLS_FIELD.optional(),
          // The Priority ranking: the agent ranks the thread, or takes its item back (inbox-mcp-priority.ts).
          priority: PRIORITY_ITEM_FIELD.optional(),
          // Thread steps (approval "inbox-thread-steps"): a message and its list together, for every agent (not while code review only).
          ...(context.stepsOn?.() ? { steps: STEPS_FIELD.optional() } : {}),
          // Branch reviews (inbox-mcp-branch.ts): the agent reports its branch ready for review, only while it is on.
          ...(context.branches?.on() ? { branch: BRANCH_FIELD.optional() } : {}),
          ...inboxField(context.severalInboxes?.(), INBOX_FIELD_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      guarded(async () => {
        if (input.reply_to) sendInbox(store, input.inbox, input.reply_to);
        // A thread on another computer: the send runs there, with every field, by that computer's rules (inbox-mcp-far-reply.ts).
        const farReply = input.reply_to && !store.message(ownMessageId(store, input.reply_to)) ? context.farReply : undefined;
        const wakesHere = farReply ? senderWakes(context, ctx, input) : null;
        const farSent = farReply ? await farReply(input, async () => replyNextStepText((await wakesHere) === true, input.agent_host, false, false, noticeMissed(context, null)), callerWorkingFolder(ctx), context.noLocalReads ? (context.inlineImageFiles ?? []) : undefined, (await within(wakesHere!, FAR_WAKES_WAIT_MS)) ?? undefined) : null;
        if (farSent) {
          // The long-message note (long-message.ts), when that computer's answer has not given it already.
          const farLong = farSent.structured.long_message !== true && farSent.structured.replayed !== true && isLongInboxMessage(input.body);
          const farText = `${farSent.text}${movedThreadText(store, farSent.structured, input.agent_session)}`;
          return farLong ? ok(`${farText}\n${INBOX_LONG_MESSAGE_TEXT}`, { ...farSent.structured, long_message: true }) : ok(farText, farSent.structured);
        }
        // The person's assistant into a thread another session owns: passed on to that owner as their reply is (inbox-assistant-relay.ts).
        const relay = assistantRelayTarget(store, context, input, (id) => ownMessageId(store, id));
        if (relay) {
          const passed = relayForPerson(store, { assistant: context.assistant!, inlineImageFiles: context.inlineImageFiles }, input, relay);
          return ok(passed.text, passed.structured);
        }
        // A list that does not read is refused before anything is sent, so a message never lands without its steps.
        const withSteps = (input as { steps?: unknown }).steps;
        const subagent = subagentCaller(context, ctx, input.agent_session);
        if (withSteps !== undefined) {
          if (!context.stepsOn?.()) throw new InboxError("steps_off", INBOX_STEPS_OFF_TEXT.replace(/^steps_off: /, ""));
          checkStepsInput(withSteps, stepsAgent(input, subagent));
        }
        // PRs that do not read are refused before anything is sent, so a message never lands without them.
        // A Forgejo link reads only once its project's host is looked up: such a list is checked with the project (below).
        const pullsLater = Array.isArray(input.pulls) && input.pulls.some(forgejoUrl);
        let pullRefs = input.pulls && !pullsLater ? checkPullRefs(input.pulls, "pulls") : [];
        const branchInput = (input as { branch?: unknown }).branch;
        const branchField = branchInput === undefined ? null : checkBranchSend(context, branchInput);
        let project = await sendProject(context, input);
        // A branch report: its own project and thread, and a head already reported sends nothing.
        let branchPlan: BranchSendPlan | null = null;
        if (branchField) {
          // The thread the agent's own reply_to or thread name points at: a first report never lands in another report's.
          const agentThread = input.reply_to ? (context.store.message(ownMessageId(context.store, input.reply_to))?.thread_id ?? null) : input.thread?.trim() ? context.store.threadRoutedBy(project.id, input.thread) : null;
          branchPlan = await planBranchSend(context, project, branchField, callerWorkingFolder(ctx), agentThread);
          if (branchPlan.step === "same") {
            const kept = branchPlan.existing!;
            return ok(inboxBranchSameLine(kept.branch, kept.head, kept.thread_id), { thread_id: kept.thread_id, message_id: kept.message_id, branch: kept.branch, head: kept.head, reported: false });
          }
          project = branchPlan.project;
        }
        if (pullRefs.length > 0 || pullsLater) pullRefs = await checkProjectPullRefs(context, input.pulls, "pulls", project.id);
        const wakes = await senderWakes(context, ctx, input);
        const { steps: _steps, pulls: _pulls, branch: _branch, key: _key, archive: _archive, ...message } = input as typeof input & { steps?: unknown; branch?: unknown };
        // A report goes in its branch's thread, or (detached) starts its own: the agent's reply_to and thread then go.
        const placed = branchPlan && (branchPlan.replyTo || branchPlan.detach) ? { reply_to: branchPlan.replyTo ?? undefined, thread: undefined } : {};
        // A subagent's words go in its session's thread, never in a new one of its own (inbox-subagents.md).
        const own = subagent?.thread && !branchPlan && !input.reply_to && !(input.thread?.trim() && context.store.threadRoutedBy(project.id, input.thread)) ? { reply_to: subagent.thread, thread: undefined } : {};
        // A report's own new thread with no subject (a detached reply, say) is titled with its branch.
        const startsThread = !!branchPlan && !branchPlan.replyTo && (branchPlan.detach || (!input.reply_to && !input.thread?.trim()));
        const titled = startsThread && !input.subject?.trim() ? { subject: branchPlan!.field.name } : {};
        // Asked already, or a merge of a look the person approved: not posted; the agent gets the answer (inbox-asked-before.ts).
        const target = { ...message, ...placed, ...own };
        const sentBefore = !!target.idempotency_key && !!context.store.agentMessageByKey(project.id, target.idempotency_key);
        const into = target.reply_to ? (context.store.message(ownMessageId(context.store, target.reply_to))?.thread_id ?? null) : target.thread?.trim() ? context.store.threadRoutedBy(project.id, target.thread) : null;
        const inbox = sentBefore ? undefined : sendInbox(store, input.inbox, into);
        if (context.askedBefore && !(target.supersedes && target.supersedes.length > 0) && !sentBefore) {
          const before = await context.askedBefore(into, target.body, callerWorkingFolder(ctx) ?? (target.project_path && isAbsolute(target.project_path) ? target.project_path : project.root));
          if (before) return ok(before.text, { thread_id: into, posted: false, asked_before: before.questions, kind: before.kind });
        }
        const sent = await sendAgentMessage(context, project, { ...message, ...placed, ...own, ...titled, inbox, working_folder: callerWorkingFolder(ctx), ...(subagent ? { subagent: { id: subagent.id, name: subagent.name } } : {}) }, undefined, wakes);
        // The report is kept once it is in its thread (a replay keeps the first one's record).
        let branchLine = "";
        if (branchPlan && context.branches && !sent.replayed) {
          const at = String(context.store.message(String(sent.structured.message_id))?.created_at ?? new Date().toISOString());
          const agent = { host: input.agent_host?.trim() || null, session: input.agent_session?.trim() || null, name: input.agent_name?.trim() || null };
          const report = branchReportOf(branchPlan, { thread_id: String(sent.structured.thread_id), message_id: String(sent.structured.message_id), at }, agent, context.branches.canonicalId(project.id));
          context.branches.recorded(report, branchPlan.reachable);
          branchLine = inboxBranchReportedLine(report.branch, report.head, branchPlan.step === "update");
        }
        // A replay (the same idempotency key) answers the first send and writes nothing: a list the session sent
        // since (the steps action) is never put back to this older one.
        const checklist = withSteps === undefined || sent.replayed
          ? undefined
          : store.setThreadSteps({ thread_id: String(sent.structured.thread_id), agent: stepsAgent(input, subagent), steps: withSteps }).record;
        const stepsLine = checklist === undefined ? "" : checklist?.steps.length ? ` Steps saved: ${stepsProgressText(checklist)}.${waitingAloneLine(store, checklist.thread_id, checklist.steps)}` : " Steps cleared.";
        // The PRs join the thread the message landed in; the sender is in it now. A refusal here (the thread's
        // 20) never undoes the send: the result says so. Not on a replay (the first answer stands).
        let pullsLine = "";
        if (pullRefs.length > 0 && !sent.replayed) {
          try {
            const change = await changePullsAsAgent(context, { thread_id: String(sent.structured.thread_id), add: pullRefs, remove: [], actor: pullsActor(input) });
            const done = pullsChangeText({ ...change, missing: [] });
            pullsLine = done ? ` PRs: ${done}` : "";
          } catch (error) {
            pullsLine = ` PRs not added (${error instanceof InboxError ? `${error.code}: ${error.message}` : String(error)})`;
          }
        }
        // Named a thread (reply_to, or a thread name) this session has not looked at for hours (or ever):
        // one line naming its subject. Not for a message that starts a new thread,
        // never on a replay (the first answer stands), and it never blocks the send.
        const named = !!input.reply_to?.trim() || !!input.thread?.trim();
        const stale = sent.replayed || !named ? null : staleThreadOf(store, String(sent.structured.message_id), input.agent_session, clock());
        const asked =
          (sent.questions > 0 ? ` asking ${sent.questions} question${sent.questions === 1 ? "" : "s"}` : "") +
          (sent.attachments > 0 ? ` with ${sent.attachments} attachment${sent.attachments === 1 ? "" : "s"}` : "") +
          (sent.actions > 0 ? `${sent.questions > 0 ? " and" : " with"} ${sent.actions} action item${sent.actions === 1 ? "" : "s"}` : "") +
          supersededWords(sent.structured.superseded as string[]) +
          (sent.done > 0 ? `, marking ${sent.done} action item${sent.done === 1 ? "" : "s"} done` : "") +
          (sent.answered > 0 ? `, marking ${sent.answered} question${sent.answered === 1 ? "" : "s"} answered in the person's reply` : "");
        // The picture-choices advice, on every send it holds for: it fires only when the choices are shown by pictures outside the question.
        const pictureChoices = choicesWithoutPicturesText(String(sent.structured.message_id), sent.choicesWithoutPictures);
        const toPicture = sent.replayed ? [] : sent.withoutPictures;
        // A question about how something looks is the person's to pick, even with a recommendation: never "do it yourself".
        const doIt = inboxDoItText(
          String(sent.structured.message_id),
          store.questionsOf(String(sent.structured.message_id)).filter((question) => !sent.aboutLooks.includes(question.key) && !toPicture.some((item) => item.question === question.key)),
        );
        // The hints after the sent line, in this order, each "" when it has nothing to say.
        // The ones that start with a space join the sent line; the question-opener warnings
        // follow them, each a line of its own (so no hint is glued onto a warning).
        const hints = [
          imagesNotShownText(sent.imagesNotShown),
          mediaNotShownText(sent.mediaNotShown),
          linksNotFoundText(sent.linksNotFound),
          questionMediaNotShownText(sent.questionMediaNotShown),
          pagesNotShownText(sent.pagesNotShown),
          unaskedFileQuestionsText(sent.unaskedFiles),
          attachedImagesNotInBodyText(sent.attachedImagesNotInBody.length),
          noStakesText(sent.noStakes),
          recommendedInLabelText(sent.recommendedInLabel),
          questionsToCheckText(String(sent.structured.message_id), sent.questionsToCheck),
          standsForText(sent.structured.stands_for as StandsForSent[] | undefined),
          sent.structured.thread_context_hint ? "\n" + sent.structured.thread_context_hint : "",
          notLinkedText(sent.structured.not_linked as StandInForgotten[] | undefined, Number(sent.structured.not_linked_more ?? 0)),
          pictureChoices,
          questionsWithoutPicturesText(String(sent.structured.message_id), toPicture),
          questionsPointingOutText(String(sent.structured.message_id), sent.replayed ? [] : sent.pointsOut),
          prototypesNotFramedText(sent.notFramed),
          // Near the top, as some agents read only the start of a result (do-it.ts). Not on a replay.
          sent.replayed || !doIt ? "" : `\n${doIt}`,
          questionOpenersWithTextText(sent.questionOpenersWithText),
          inboxSupersedeSkipsText(sent.structured.skipped as InboxSupersedeSkip[] | undefined),
          answeredMarksText(sent.structured.answered_in_reply_marks as { question: string; reply: string; quote: string }[] | undefined),
          answeredSkippedText(sent.structured.answered_in_reply_skipped as { question: string; reason: string }[] | undefined),
          removedFromThreadText(store, sent.structured, input.agent_session),
          movedThreadText(store, sent.structured, input.agent_session),
          // A newer version of a file the person approved before: this one waits for their yes.
          sent.replayed ? "" : approvalSendLine(store, String(sent.structured.message_id)),
        ];
        // A long message (long-message.ts): sent as written, and one line of advice for the next. Not on a replay.
        if (!sent.replayed && isLongInboxMessage(input.body)) {
          hints.push(`\n${INBOX_LONG_MESSAGE_TEXT}`);
          sent.structured.long_message = true;
        }
        if (stale) hints.push(`\n${staleThreadText(stale, shortTime)}`);
        const sentMessage = store.message(String(sent.structured.message_id));
        const marked = applySendArtifactMarks(context.artifactMarks, { thread_id: String(sent.structured.thread_id), session: input.agent_session?.trim() || null, files: [...(sentMessage?.attachments ?? []), ...(sentMessage?.inline_images ?? [])].map((a) => a.id) }, input, callerWorkingFolder(ctx) ?? input.project_path ?? project.root);
        if (marked.line) hints.push(marked.line);
        Object.assign(sent.structured, marked.structured);
        hints.push(askedRefsText(String(sent.structured.message_id), sent.asked));
        // The quiet hints (inbox-mcp-hints.ts): one kind at most, last and on lines of their own.
        // The project's host only for a body that may name a short `group/project!45`; what the Inbox knows of
        // the project's PRs (cached, no forge call) only for one that may name `#12`.
        const projectHost = /![1-9]/.test(input.body) ? await context.projectHost?.(project.id).catch(() => null) : null;
        let known: InboxKnownPulls | undefined;
        try {
          known = /#[1-9]/.test(input.body) ? (context.knownPulls?.(project.id) ?? undefined) : undefined;
        } catch {
          known = undefined;
        }
        const quiet = quietHint(store, {
          session: input.agent_session,
          threadId: String(sent.structured.thread_id),
          body: input.body,
          replayed: sent.replayed,
          projectHost,
          known,
          projectId: project.id,
          passed: pullRefs.map((ref) => ref.key),
        });
        if (quiet) {
          hints.push(`\n${quiet.line}`);
          sent.structured.hint = quiet.line;
        }
        // A number the Inbox does not know yet is looked up after this answer has gone (inbox-pull-lookups.ts); a PR
        // found so is named on this agent's next send here. Nothing of it can reach this send.
        if (known?.lookUp && !sent.replayed) {
          const lookUp = known.lookUp;
          const threadId = String(sent.structured.thread_id);
          const session = input.agent_session;
          const body = input.body;
          const passed = pullRefs.map((ref) => ref.key);
          setTimeout(() => {
            try {
              const refs = pullsToLookUp(store, { threadId, body, known, projectId: project.id, passed });
              if (refs.length > 0) lookUp(refs, (ref) => notePullFoundLater(store, threadId, session, ref));
            } catch {
              // Advice only: the message was sent.
            }
          }, 0);
        }
        const firstSend = sent.replayed ? inboxFirstSendText(input) : "";
        const result = ok(
          // The link ends its line: a terminal links up to the next space, so a `).` after it would be part of the link.
          `${sent.replayed ? "Already sent" : "Sent"} to the Plannotator Inbox${asked}, thread ${sent.structured.thread_id}: ${sent.structured.url}\n${firstSend ? `${firstSend}\n` : ""}${`${branchLine}${stepsLine}${pullsLine}${sent.priorityText}${namingLine(sent.naming)} ${subagent ? (context.subagentDirect?.(input.agent_session?.trim() ?? "") ? INBOX_SUBAGENT_DIRECT_TEXT : INBOX_SUBAGENT_REPLY_TEXT) : replyNextStepText(wakes, input.agent_host, await t3WokenOnlyWhileRunning(context, wakes, input), antigravityHandsOver(ctx, wakes, input, context.antigravityLinkNeeded), noticeMissed(context, String(sent.structured.message_id)))}${!subagent && input.agent_host?.trim() === "claude-code" ? inboxSubagentThreadText(String(sent.structured.thread_id)) : ""}`.trimStart()}${hints.join("")}`,
          stale ? { ...sent.structured, not_read_since: lastContactOf(stale) } : sent.structured,
        );
        if (checklist?.kept) store.acknowledgeStepCorrections(checklist.id, checklist.kept);
        return result;
      }),
  );

  server.registerTool(
    "read_thread",
    {
      title: "Read a thread, or list your threads",
      description: READ_THREAD_DESCRIPTION,
      inputSchema: z
        .object({
          thread_id: z.string().optional(),
          message_id: z.string().optional(),
          project_path: z.string().optional().describe(PROJECT_PATH_DESCRIPTION),
          asked_by: z.enum(["me", "anyone"]).optional().describe("Default \"me\" (threads you sent in) when your session is known; \"anyone\" lists every thread."),
          include_resolved: z.boolean().optional().describe("List archived threads too."),
          limit: z.number().int().min(1).max(100).optional().describe(`How many: a thread's messages in full (default ${INBOX_THREAD_WINDOW}), listed threads (20), search results (10, at most 50).`),
          expand: z.array(z.string()).optional().describe("Message ids of this thread to show in full."),
          before: z.union([z.string(), z.number().min(0)]).optional().describe("Only messages before this message id or cursor."),
          after: z.union([z.string(), z.number().min(0)]).optional().describe("Only messages after this message id or cursor (what is new)."),
          format: z.enum(["full"]).optional().describe("Every message as its full record (large)."),
          priority_list: z.boolean().optional().describe(INBOX_PRIORITY_LIST_DESCRIPTION),
          agent_session: z.string().optional().describe(AGENT_SESSION_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (asked, ctx) =>
      guarded(async () => {
        if ((asked as { priority_list?: boolean }).priority_list) return readPriorityList(context, asked.agent_session?.trim() || null);
        const input = {
          ...asked,
          message_id: ownMessageId(store, asked.message_id),
          before: ownMessageId(store, asked.before),
          after: ownMessageId(store, asked.after),
          ...(asked.expand ? { expand: asked.expand.map((id) => ownMessageId(store, id)) } : {}),
        };
        // A thread only a linked machine holds: read there, the same read (inbox-mcp-far-read.ts).
        /** The session that reads for itself: not its subagent, nor the assistant's run. */
        const readerThere = () => {
          const session = input.agent_session?.trim();
          return session && !subagentCaller(context, ctx, input.agent_session) && !context.quietReaders?.().has(session) ? session : null;
        };
        const wholeTo = (ids: readonly string[], answer: ToolResult): ToolResult => {
          const session = ids.length > 0 ? readerThere() : null;
          if (session) context.readWhole?.((ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta, session, ids, answer);
          return answer;
        };
        const far = await farThreadRead(context, input, wholeTo, (machine, ids) => {
          const session = readerThere();
          if (session) context.noteReadOnMachine?.(session, machine, ids);
        }, (threadId) => movedThreadLine(store, threadId, readerThere()));
        if (far) return far;
        const threadId = threadOf(store, input);
        if (threadId) {
          const naming = namingHint(store, threadId, input.agent_session?.trim() || null);
          const url = threadUrl(context.baseUrl(), threadId);
          const reader = input.agent_session?.trim() || null;
          // A session the person only tagged here reads as a guest: what the owner still waits for stays queued.
          // So does a script that names no session. A raw MCP client's read that names none settles only the
          // replies to messages sent without a session; any read settles only what is owed to its reader.
          // The Inbox assistant's run reads quieter still: nothing of the person's Inbox moves at all.
          // A subagent's read is not its session's: what the person wrote still reaches the session.
          const subagent = subagentCaller(context, ctx, input.agent_session);
          const quiet = subagent !== null || (reader !== null && context.quietReaders?.().has(reader) === true);
          const guest = quiet || store.isTaggedGuest(threadId, reader) || (reader === null && callerPeeks(ctx));
          const moved = [quiet ? null : movedThreadLine(store, threadId, reader)].filter((line) => line !== null);
          if (input.format === "full") {
            // Only what this reader is owed: a reply to another session waits for that one (markAgentChecked).
            if (!guest) store.markAgentChecked(threadId, undefined, undefined, reader);
            // What this read settles that the mark could not reach (an earlier reply still owed to another session).
            if (!guest) store.settleReadPast(threadId, reader);
            // The person's 👍 (settled acks) are read now too: the window says the agent saw it.
            if (!guest) store.markAcksSeen(threadId);
            // What this session was owed here and no wake is left to settle.
            if (reader && !quiet) store.recordOwnRead(threadId, reader);
            // This session has read the thread now (send_message's "not read since" line).
            if (!quiet) noteSessionRead(store, reader, threadId, clock());
            // The full records, as before the window (tests, scripts, a jq over the result).
            const records = store.agentThread(threadId, reader)!;
            if (!quiet) store.recordAgentRead([...records.messages.map((m) => m.id), ...repliesOfShownAnswers(store, records)], reader);
            // What was on screen, and where the person wrote it, read the same here as in the transcript: the line, not its parts.
            // A paired cloud agent: without a person's pictures read from this disk (inbox-agent-files.ts).
            // The person's assistant's passed-on words carry the windowed read's author, never counted as the person's.
            const thread = { ...records, messages: records.messages.map((m) => inboxFullReadAuthor(inboxFullReadLines(context.noLocalReads ? inboxCloudReadMessage(store.dir, m) : m))) };
            const replies = thread.messages.filter((m) => isPersonAuthor(m.author)).length;
            return ok(
              `Thread ${threadId}${thread.subject ? ` (${thread.subject})` : ""}: ${thread.messages.length} message${thread.messages.length === 1 ? "" : "s"}, ${replies} from the person${thread.resolved_at ? ", resolved" : ""}.${moved.map((line) => `\n${line}`).join("")}${naming?.line ?? ""}`,
              { thread, url, ...(naming?.structured ?? {}) },
            );
          }
          // Built first, so a refused read (a bad expand, before or after) marks nothing read.
          // Through the agent door each file is listed with its path here and the command that fetches its bytes.
          const filesOf = context.cloudAgent ? (message: InboxMessageWire) => inboxAgentFilesOf(store.dir, message, { cloud: !!context.noLocalReads }) : undefined;
          const { result, order, shown, readThrough, whole } = windowedThread(store, threadId, { ...input, caller: input.agent_session?.trim() || null, names: context.sessionName, filesOf }, url);
          if (!guest) {
            store.markAgentChecked(threadId, readThrough, undefined, reader);
            store.settleReadPast(threadId, reader, shown);
            store.markAcksSeen(threadId, shown);
          }
          if (!quiet) {
            // What this session was owed in the messages it was shown, and no wake is left to settle.
            if (reader) store.recordOwnRead(threadId, reader, shown, readThrough);
            // And each reply whose sent answers it showed, though that reply was not shown (inbox-mcp-read-answers.ts).
            store.recordAgentRead([...shown, ...repliesOfWindowAnswers(store, result)], reader);
            noteSessionRead(store, reader, threadId, clock());
          }
          // The thread's steps (approval "inbox-thread-steps"), the reader's own first: only while the person has steps on.
          const steps = context.stepsOn?.() ? threadStepsText(store, threadId, reader, context.sessionName, subagent ? `${reader}.${subagent.id}` : undefined) : [];
          const lists = steps.length > 0 ? { steps: store.threadSteps(threadId).map(({ agent, steps: list, updated_at }) => ({ agent, steps: list, updated_at })) } : {};
          // The thread's PRs (approval "inbox-pr-binding"), after its open questions: with who added each, and what was removed lately.
          const pulls = threadPullsText(context, threadId, reader);
          const prs = pulls.length > 0 ? { pulls: store.threadPulls(threadId).map(({ pull: _key, id: _id, ...rest }) => rest) } : {};
          // The files the person is asked to approve that wait, or whose approval is out of date (inbox-attachment-approval.ts).
          const approvals = approvalReadLines(store, threadId);
          return wholeTo([...whole], okComplete(windowedThreadText(result, order, naming?.line ?? "", [...moved, ...approvals, ...pulls, ...steps]), { ...result, ...(naming?.structured ?? {}), ...lists, ...prs }));
        }
        if (input.expand || input.before !== undefined || input.after !== undefined) {
          throw new InboxError("validation_error", "expand, before and after read one thread: pass thread_id (or message_id).");
        }
        if (!input.project_path) throw new InboxError("validation_error", "project_path: required to list threads (or pass thread_id).");
        const peek = callerPeeks(ctx);
        // A list never makes a project: it is scoped by the projects the folder names (findProjects,
        // as search: its project, plus the one an older Inbox kept for its worktree), looked up, never
        // made. A folder with neither has no threads of its own: a connection's own list for the
        // session's thread list (peek) lists nothing; an agent's list still shows the threads it was
        // tagged in. Without findProjects (or when its lookup refused the path), the resolving scope,
        // so a path that is not a folder is still a validation_error.
        const found = context.findProjects ? await context.findProjects(input.project_path).catch(() => null) : null;
        if (peek && (!found || found.projects.length === 0)) return okComplete("0 threads.", { project: null, threads: [], total: 0 });
        if (found?.unresolved) {
          throw new InboxError("project_unresolved", "git did not answer in time, so this folder's project is not known yet. Nothing was listed; try the same call again.");
        }
        const { project, projectIds } = found?.every
          ? { project: null, projectIds: null }
          : found
            ? { project: found.projects[0] ?? null, projectIds: new Set(found.projects.flatMap((p) => store.projectGroup(p.id))) }
            : await threadReadScope(context, input.project_path);
        const session = input.agent_session?.trim() || null;
        const askedBy = input.asked_by ?? (session ? "me" : "anyone");
        if (askedBy === "me" && !session) throw new InboxError("validation_error", "asked_by: \"me\" needs agent_session.");
        let threads = listScopedRows(store, projectIds, askedBy === "me" ? session : null);
        // Threads the person tagged this session in (approval "inbox-tag-agents") or addressed to it, in any
        // project, first: this list is the only way an agent no wake reached finds them, so `limit` never cuts them.
        const tagged = session ? new Set(store.taggedThreadsOf(session)) : new Set<string>();
        const owed = new Set([...tagged, ...(session ? store.addressedThreadsOf(session) : [])]);
        const owedRows = [...owed].flatMap((id) => store.listRow(id) ?? []).sort((a, b) => b.last_at.localeCompare(a.last_at));
        threads = [...owedRows, ...threads.filter((row) => !owed.has(row.thread_id))];
        // A thread an agent wrote in after its archive line still takes a reply: listed like an open one.
        if (!input.include_resolved) threads = threads.filter((t) => t.resolved_at === null || t.agent_after_archive === true);
        const limit = input.limit ?? 20;
        // Every agent's threads on the linked machines too (inbox-mcp-far-find.ts): never "me", since a session here
        // never sent in a thread there, and never for a connection's own list (peek). None linked: null.
        const farList =
          askedBy === "anyone" && !peek
            ? await farThreadsFor(context, { limit, include_resolved: input.include_resolved === true, all: found?.every === true, projectPath: input.project_path, projects: found?.projects ?? (project ? [project] : []) })
            : null;
        const total = threads.length + (farList?.total ?? 0);
        // One short row per thread: the window's row is the person's view (and its `ack` shows a 👍 before it settles).
        const local = threads.slice(0, limit).map((row) => {
          const steps = rowSteps(context, row.thread_id, session);
          return { ...agentThreadRow(store, row, session), ...(found?.every ? { project: row.project.name } : {}), ...(tagged.has(row.thread_id) ? { tagged_you: true as const } : {}), ...(steps ? { steps } : {}), ...(session && context.coordinates?.(row.thread_id, session) ? { you_coordinate: true as const } : {}) };
        });
        // The session saw these subjects (the check INBOX_REPLY_TO_CHECK asks for), unless a connection read them for it.
        if (!peek && !(session !== null && context.quietReaders?.().has(session))) for (const row of local) noteSessionRead(store, session, row.thread_id, clock());
        const rows = farList ? mergedThreadRows(local, (row) => owed.has(row.thread_id), farList.rows.map(({ project: where, ...row }) => (found?.every || where.toLowerCase() !== (project?.name ?? "").toLowerCase() ? { ...row, project: where } : row)), limit) : local;
        const head = `${total} thread${total === 1 ? "" : "s"}${project ? ` in ${project.name}` : ""}${total > limit ? `, showing ${limit}` : ""}.`;
        const farLines = farList?.lines.length ? `\n${farList.lines.join("\n")}` : "";
        // A folder that holds projects (a plain folder over a repo) lists nothing itself: name the projects below it, so the agent can ask for them.
        const inside = total === 0 ? await projectsInside(context, input.project_path, project, input.include_resolved === true) : [];
        const insideLine =
          inside.length > 0
            ? `Projects inside this folder: ${inside.map((p) => `${p.name} (${p.root}), ${p.threads} thread${p.threads === 1 ? "" : "s"}`).join("; ")}. Pass its project_path to list ${inside.length === 1 ? "them" : "one"}.`
            : "";
        return okComplete(`${rows.length > 0 ? `${head}\n${rows.map(threadRowText).join("\n")}` : insideLine ? `${head}\n${insideLine}` : head}${farLines}`, {
          project: project ? { id: project.id, name: project.name, root: project.root } : null,
          threads: rows,
          total,
          ...(inside.length > 0 ? { projects_inside: inside } : {}),
          ...(farList?.lines.length ? { not_listed: farList.lines } : {}),
        });
      }),
  );

  // The agents' read-only search over the ⌘K index (approval "inbox-agent-search"): packages/server/inbox-mcp-search.ts.
  registerInboxSearchTool(server, context);

  server.registerTool(
    "resolve_message",
    {
      title: "Move a thread to Done",
      description:
        RESOLVE_MESSAGE_DESCRIPTION,
      inputSchema: z
        .object({
          message_id: z.string().describe("Any message id in the thread, or the thread id."),
          resolved: z.boolean().optional().describe("Default true."),
          moved_to: z.string().optional().describe(INBOX_MOVED_TO_FIELD_DESCRIPTION),
          agent_session: z.string().optional().describe(RESOLVE_AGENT_SESSION_DESCRIPTION),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        // A thread only a linked machine holds: Done there, as this agent's (`rename_thread` goes the same way).
        if (!store.message(ownMessageId(store, input.message_id)) && input.moved_to === undefined && context.resolveOnMachine) {
          const resolved = input.resolved ?? true;
          const far = await context.resolveOnMachine(input.message_id, resolved, { session: input.agent_session ?? null, host: null });
          if (!far) throw new InboxError("message_not_found", `No message ${input.message_id}.`);
          if (far.held) return ok(far.held, { thread_id: input.message_id, machine: far.machine, held: far.held });
          if (far.done) return ok(far.done.text, { thread_id: input.message_id, machine: far.machine, done: far.done.moved });
          return ok(`Thread ${input.message_id} on ${far.name} is ${far.resolved_at ? "resolved" : "open"}.`, { thread_id: input.message_id, machine: far.machine, resolved_at: far.resolved_at });
        }
        const threadId = input.moved_to === undefined ? store.message(ownMessageId(store, input.message_id))?.thread_id : undefined;
        if (threadId) {
          const session = input.agent_session ?? null;
          const done = input.resolved === false ? agentNotDone(store, threadId) : agentDone(store, threadId, { session, host: null }, context.agentLive ?? (() => false));
          return ok(done.text, { thread: store.threadSummary(threadId), done: done.moved });
        }
        const movedTo = input.moved_to === undefined ? undefined : { to: input.moved_to, session: input.agent_session ?? null };
        // A thread on a linked computer: questions move only within this Inbox, said as send_message says where it is.
        const far = movedTo && !store.message(movedTo.to.trim()) ? (context.farThreadMachine?.(movedTo.to.trim()) ?? null) : null;
        if (far) throw new InboxError("thread_on_other_machine", `moved_to: ${farThreadWords(movedTo!.to.trim(), far)} Nothing was archived.`, { field: "moved_to" });
        const summary = store.resolveThread(ownMessageId(store, input.message_id), input.resolved ?? true, "agent", movedTo);
        const moved = summary.resolved_at ? store.message(summary.thread_id)?.moved_to : null;
        const where = moved ? `; its questions point to thread ${moved.thread_id}${moved.subject ? ` (${JSON.stringify(moved.subject)})` : ""}` : "";
        return ok(`Thread ${summary.thread_id} is ${summary.resolved_at ? "resolved" : "open"}${where}.`, { thread: summary });
      }),
  );

  // Snooze, when the person asks an agent to: packages/server/inbox-mcp-snooze.ts.
  registerInboxSnoozeTool(server, context);

  // Rename / subject update for agents: packages/server/inbox-mcp-rename.ts.
  registerInboxRenameTool(server, context);

  // "Don't ask again": the rule a person's reply asked for (packages/server/inbox-dont-ask.ts).
  registerInboxAddRuleTool(server, context);

  // A thread's PRs (approval "inbox-pr-binding"): packages/server/inbox-mcp-pulls.ts. Always served.
  registerInboxThreadPullsTool(server, context);

  // Guided reviews (step 5): packages/server/inbox-guides.ts.
  registerInboxGuideTools(server, context);

  // The Board's cards (approval "inbox-board"): packages/server/inbox-mcp-cards.ts. Held back in the code with
  // INBOX_CARD_ACTION_ON, and served only while the person has the Board on (the server is made per request).
  if (INBOX_CARD_ACTION_ON && (context.boardOn?.() ?? true)) registerInboxCardTool(server, context);
  // Thread steps (approval "inbox-thread-steps"): packages/server/inbox-mcp-steps.ts. Served to every agent (not while code review only).
  if (context.stepsOn?.()) registerInboxStepsTool(server, context, (ctx, session) => subagentCaller(context, ctx, session));
  // Routines: packages/server/inbox-mcp-scheduled.ts. Served only while the person has them on.
  if (context.scheduledOn?.()) registerInboxScheduledTool(server, context);
  // Local spaces (inbox-spaces.md): packages/server/inbox-mcp-spaces.ts. Served only while the experimental switch `spaces` is on.
  if (context.spacesOn?.()) (require("./inbox-mcp-spaces") as typeof import("./inbox-mcp-spaces")).registerInboxSpaceTools(server, context);
  // The guide `plannotator inbox --help` prints, for an agent with MCP alone: packages/server/inbox-mcp-help.ts.
  registerInboxHelpTool(server, context);

  return server;
}
