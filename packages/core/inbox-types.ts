/**
 * Plannotator Inbox: the browser-safe record and wire shapes.
 *
 * The Inbox is one long-lived local server (`plannotator inbox`) that holds
 * messages agents send and the person's answers. Its store is append-only
 * JSONL under `${dataDir}/inbox/` (packages/shared/inbox/), one full snapshot
 * per line; these are the shapes of those snapshots and of what the window's
 * API and the MCP tools answer with.
 *
 * Kept identical to Workspaces on the wire where the two overlap (the
 * `Question` shape, its derived `state`, `QuestionAnswer` v1, ISO-8601 UTC
 * times, snake_case fields), so a later sync is a mapping, not a migration.
 *
 * Browser-safe and dependency-free apart from core's own question model.
 */

import type { InboxAcpTableAgent } from "./inbox-acp-agents";
import type { InboxApprovalLinks } from "./inbox-approvals";
import type { InboxLooked, InboxLookSeen, InboxLookMark } from "./inbox-looks";
import type { InboxReviewAnchor, InboxReviewBatch, InboxReviewLive, InboxReviewResolved } from "./review-threads";
import type { QuestionAnswer, QuestionKind } from "./question-block";
import type { InboxAnnotationRecord, InboxAttachment, InboxAttachmentKind, InboxInlineImage, InboxLiveSiteRef } from "./inbox-attachments";
import type { InboxDeliverNowBy, InboxRowDelivery } from "./inbox-delivery";
import type { InboxAgentMove, InboxAgentMoved, InboxCloudProvider } from "./inbox-cloud-accounts";
import type { InboxSwarmRecord, InboxThreadSwarm } from "./inbox-swarm-types";
import type { InboxCard } from "./inbox-cards";
import type { InboxCloudWake } from "./inbox-cloud";
import { isInboxStartInOwn, type InboxOwnRunLink, type InboxStartInOwn } from "./inbox-own-start";
import type { InboxSteps } from "./inbox-steps";
import type { ArtifactAction } from "./artifact-action";
import type { InboxThreadPull, InboxThreadPullsSummary } from "./inbox-thread-pulls";
import type { InboxInitiative } from "./inbox-initiatives";
import type { InboxScheduledChange, InboxScheduledRun, InboxScheduledThread } from "./inbox-scheduled-types";
import type { InboxListRowSuper, InboxSuperEventMeta } from "./inbox-super-types";
import type { InboxPictureItPage } from "./picture-it-page";
import type { InboxAttachmentVerdictRecord, InboxReviewVerdictRecord } from "./inbox-review";
import type { InboxReviewSource } from "./inbox-reviews";
import type { InboxTidyMark } from "./inbox-tidy";
import type { InboxLaunchChoices } from "./inbox-launch-choice";
import type { InboxRowSnooze } from "./inbox-snooze";
import type { InboxRowDone } from "./inbox-done";
import type { InboxSentFrom } from "./inbox-sent-from";
import { INBOX_CODEX_QUEUE_MIN_VERSION } from "./inbox-codex";
import { INBOX_QWEN_WAKE_MIN_VERSION } from "./inbox-qwen";
import { INBOX_T3_HOST, isT3ThreadId, type InboxT3Status, type InboxT3WaitReason } from "./inbox-t3";

// The attachment shapes and file rules (step 2) live in their own module and
// reach the Inbox through this published entry, so core's export map is unchanged.
export * from "./inbox-author";
export * from "./inbox-attachments";
export * from "./inbox-super-types";
export * from "./inbox-open-in";
export * from "./inbox-file-missing-words";
export * from "./inbox-delivery";
export * from "./inbox-codex";
export * from "./inbox-qwen";
export * from "./inbox-muse";
export * from "./inbox-grok";
export * from "./inbox-acp-agents";
export * from "./inbox-vibe";
export * from "./inbox-t3";
export * from "./inbox-conductor";
export * from "./inbox-antigravity";
// The Board's cards (approval "inbox-board"), the same way.
export * from "./inbox-cards";
// The Board's columns as the person names them (window only; agents see the five states), the same way.
export * from "./inbox-board-columns";
// Thread steps (approval "inbox-thread-steps"), the same way.
export * from "./inbox-steps";
// The Board's initiatives (approval "board-initiatives"), the same way.
export * from "./inbox-initiatives";
export * from "./inbox-tag-colours";
// Removing an agent from a thread (approval "inbox-remove-agent-from-thread"), the same way.
export * from "./inbox-removed";
export * from "./inbox-words-target";
// The Done pile, the same way.
export * from "./inbox-done";
import type { InboxRemoval } from "./inbox-removed";
// The surface bridge's messages (the phone, PLAN step S1), the same way.
export * from "./inbox-surface-bridge";
// Tidy (the list header's and the Board's ⋮ menu), the same way.
export * from "./inbox-tidy";
// Where the person wrote a message (another device, the phone app, a linked computer), the same way.
export * from "./inbox-sent-from";
export * from "./inbox-combine";
// Pull requests (code review in the Inbox, phase 2), the same way.
export * from "./inbox-pulls";
export * from "./inbox-pull-risk";
// Reviews (approval "inbox-reviews-page"): the per-thread review index and whose move, the same way.
export * from "./inbox-reviews";
// Branch reviews (inbox-branch-reports.ts): an agent reports its branch ready for review.
export * from "./inbox-branch-reports";
// Reviews' "On this computer" (inbox-local-work.ts): local work in no pull request, and its diff.
export * from "./inbox-local-work";
// A thread's PRs (approval "inbox-pr-binding"), the same way.
export * from "./inbox-thread-pulls";
// Every word an agent reads about the list's rows ("tell your agent", Settings → Rows): one file, the owner's words.
export * from "./inbox-rows-words";

/** Every record and line carries this version. Fields are only ever added. */
export const INBOX_RECORD_VERSION = 1 as const;

// ─────────────────────────────── Ids ───────────────────────────────

// The id clock lives in ./ulid.
export { ulid } from "./ulid";
import { ulid } from "./ulid";

/** `upl`: a file the person uploaded for a message; `drf`: a draft of one (compose); `crd`: a Board card; `stp`: a session's steps in a thread; `ini`: a Board initiative; `lch`: a launch (an agent started from the Inbox); `sch`: a routine. */
export type InboxIdPrefix = "msg" | "prj" | "ses" | "dec" | "dev" | "upl" | "drf" | "crd" | "tdy" | "lch" | "ibx" | "stp" | "ini" | "cmb" | "sch" | "sev";

export function inboxId(prefix: InboxIdPrefix, now?: number): string {
  return `${prefix}_${ulid(now)}`;
}

const ID_RE: Record<InboxIdPrefix, RegExp> = {
  msg: /^msg_[0-9A-HJKMNP-TV-Z]{26}$/,
  prj: /^prj_[0-9A-HJKMNP-TV-Z]{26}$/,
  ses: /^ses_[0-9A-HJKMNP-TV-Z]{26}$/,
  dec: /^dec_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** A paired phone (adr/implementation/inbox-mobile.md, section 2). */
  dev: /^dev_[0-9A-HJKMNP-TV-Z]{26}$/,
  upl: /^upl_[0-9A-HJKMNP-TV-Z]{26}$/,
  drf: /^drf_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** A Board card (approval "inbox-board"). */
  crd: /^crd_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** One press of Tidy (packages/core/inbox-tidy.ts). */
  tdy: /^tdy_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** An agent the Inbox started (launch; packages/server/inbox-launch.ts). */
  lch: /^lch_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** An Inbox: the stable id other machines' links key on (packages/server/inbox-links.ts). */
  ibx: /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** One agent session's steps in one thread (packages/core/inbox-steps.ts). */
  stp: /^stp_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** One Combine of picked threads (packages/server/inbox-combine.ts). */
  cmb: /^cmb_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** A Board initiative (packages/core/inbox-initiatives.ts). */
  ini: /^ini_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** A routine or Super Thread (packages/server/inbox-scheduled.ts, inbox-super.ts). */
  sch: /^sch_[0-9A-HJKMNP-TV-Z]{26}$/,
  /** One Super Thread activity ledger record (packages/server/inbox-super-ledger.ts). */
  sev: /^sev_[0-9A-HJKMNP-TV-Z]{26}$/,
};

export function isInboxId(prefix: InboxIdPrefix, value: unknown): value is string {
  return typeof value === "string" && ID_RE[prefix].test(value);
}

// ─────────────────────────────── Thread names ───────────────────────────────

/** The longest `thread` name send_message takes, in characters. */
export const INBOX_THREAD_NAME_MAX = 120;

export const THREAD_NAME_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * Bidi controls (LRE..RLO, LRI..PDI, LRM, RLM, ALM) reorder the text around
 * them, so a name holding one can draw as another name in the list.
 */
export const THREAD_NAME_BIDI = /\p{Bidi_Control}/u;
/** Code points that draw as nothing (zero-width space and joiners, BOM, variation selectors...). */
const THREAD_NAME_INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * A `thread` name as sent: trimmed, 1..120 characters, no control characters
 * or line breaks, no bidi controls, and something visible in it (a name made
 * only of zero-width characters is empty).
 */
export function checkInboxThreadName(value: unknown): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: "must be a string." };
  const name = value.trim();
  const length = [...name].length;
  if (length === 0 || inboxThreadNameKey(name) === "") return { ok: false, message: "must not be empty." };
  if (length > INBOX_THREAD_NAME_MAX) return { ok: false, message: `at most ${INBOX_THREAD_NAME_MAX} characters.` };
  if (THREAD_NAME_CONTROL.test(name)) return { ok: false, message: "must not contain control characters or line breaks." };
  if (THREAD_NAME_BIDI.test(name)) return { ok: false, message: "must not contain bidirectional control characters." };
  return { ok: true, name };
}

/**
 * What two thread names are compared by: compatibility-normalized (NFKC, so
 * a full-width "\uff41\uff55\uff54\uff48" is "auth"), invisible code points dropped (a
 * zero-width space cannot make a second thread that looks like the first),
 * runs of whitespace as one space, case folded (upper then lower, so "\u00df" is
 * "ss"). "Auth refactor" and "auth  Refactor" are one thread. The stored
 * name keeps the first sender's spelling.
 */
export function inboxThreadNameKey(name: string): string {
  return name
    .normalize("NFKC")
    .replace(THREAD_NAME_INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .toLowerCase();
}

// ─────────────────────────────── Project names ───────────────────────────────

/** The longest name a person can give a project (Rename… in the project menu), in characters. */
export const INBOX_PROJECT_NAME_MAX = 64;

/**
 * A project's display name as the person typed it: trimmed, runs of
 * whitespace as one space, NFC, 1..64 characters, no control characters or
 * line breaks, no bidi controls, and something visible in it. The same rules
 * as a thread name, with a shorter cap: the name has to fit the sidebar.
 */
export function checkInboxProjectName(value: unknown): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: "must be a string or null." };
  if (THREAD_NAME_CONTROL.test(value.replace(/[\t\n\r]/g, " "))) return { ok: false, message: "must not contain control characters." };
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (name === "" || inboxThreadNameKey(name) === "") return { ok: false, message: "must not be empty." };
  if ([...name].length > INBOX_PROJECT_NAME_MAX) return { ok: false, message: `at most ${INBOX_PROJECT_NAME_MAX} characters.` };
  if (THREAD_NAME_BIDI.test(name)) return { ok: false, message: "must not contain bidirectional control characters." };
  return { ok: true, name };
}

/**
 * A project record's `display_name` when it can be shown: a non-empty
 * string, else null. A hand-edited file or another machine's list could
 * carry anything, and a label must always be a string.
 */
export function inboxProjectDisplayName(project: { display_name?: unknown }): string | null {
  const name = project.display_name;
  return typeof name === "string" && name !== "" ? name : null;
}

// ─────────────────────────────── Subjects ───────────────────────────────

/** A line break in any spelling: CR, LF, U+2028, U+2029. */
const SUBJECT_LINE_BREAK = /[\r\n\u2028\u2029]/;
/**
 * Text a model's malformed tool call can leak into a string argument: the
 * closing tag of the field, the next parameter, an invoke block, or an
 * `antml:`-prefixed tag. Narrow on purpose, so `a < b`, `Vec<T>` and `<div>`
 * in prose stay allowed.
 */
const SUBJECT_TOOL_MARKUP =
  /<\/subject\s*>|<\/parameter\s*>|<parameter\s+name\s*=|<invoke\s+name\s*=|<\/invoke\s*>|<\/?function_calls\s*>|<\/?antml:/i;

/**
 * A `subject` as an agent sends it (send_message, submit_guide): one line of
 * plain text. Empty (or only spaces) means none, as before; the value is
 * trimmed and otherwise kept. Refused, with one sentence the agent can act
 * on: leaked tool-call markup (`</subject>`, `<parameter name=…>`), a line
 * break, other control characters, bidi controls.
 */
export function checkInboxSubject(value: unknown): { ok: true; subject: string | null } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true, subject: null };
  if (typeof value !== "string") return { ok: false, message: "must be a string." };
  const subject = value.trim();
  if (subject === "") return { ok: true, subject: null };
  if (SUBJECT_TOOL_MARKUP.test(subject)) {
    return {
      ok: false,
      message:
        "contains tool-call text (such as </subject> or <parameter name=…>), so your call was malformed. Send again with the subject alone as its value and every other field as its own argument. If you meant to write that text, reword it without the angle brackets.",
    };
  }
  if (SUBJECT_LINE_BREAK.test(subject)) {
    return { ok: false, message: "must be one line; it contains a line break. Send a short one-line subject; put the rest in body." };
  }
  if (THREAD_NAME_CONTROL.test(subject)) return { ok: false, message: "must not contain control characters." };
  if (THREAD_NAME_BIDI.test(subject)) return { ok: false, message: "must not contain bidirectional control characters." };
  return { ok: true, subject };
}

/**
 * A stored subject as it is shown and served: its first line, cut where
 * leaked tool-call markup starts, without control or bidi characters,
 * trimmed; null when nothing is left. Subjects stored before the send-side
 * check (`checkInboxSubject`) can hold such text; the append-only store is
 * never rewritten, so every read goes through this instead.
 */
export function displayInboxSubject(subject: string | null | undefined): string | null {
  if (typeof subject !== "string") return null;
  let text = subject.split(SUBJECT_LINE_BREAK, 1)[0] ?? "";
  const markup = SUBJECT_TOOL_MARKUP.exec(text);
  if (markup) text = text.slice(0, markup.index);
  text = text
    .replace(new RegExp(THREAD_NAME_BIDI.source, "gu"), "")
    .replace(new RegExp(THREAD_NAME_CONTROL.source, "g"), " ")
    .trim();
  return text === "" ? null : text;
}

// ─────────────────────────────── Records ───────────────────────────────

/** One row of the window: the repository or folder an agent works in. */
export interface InboxProject {
  id: string;
  /** The folder name under `inbox/projects/`: `<name>-<6 hex of the root>`. */
  key: string;
  name: string;
  /** Absolute realpath of the repository root (git toplevel) or folder. */
  root: string;
  created_at: string;
  /**
   * The name the person gave the project (Rename… in the project menu),
   * shown as it is in place of its folder's name. Additive: absent until
   * someone renames, and absent again after Reset name. Id, key, `name` (the
   * slug) and root never change with it.
   */
  display_name?: string;
  /**
   * The project this one was combined into (approval "project-combine"). Every
   * reader shows this project's threads under the end of that chain; nothing of
   * this project moves, and an older reader ignores the field. A target that is
   * gone, or a loop, counts as not combined, so a project can only reappear.
   */
  merged_into?: string;
  /** The project this one's last undone combine went into: Tidy does not suggest the pair again. */
  separated_from?: string;
  /** Internal backing project (e.g. Super Threads without a bound repo): omitted from the sidebar Projects list. */
  hidden?: true;
}

/**
 * The repository a project's git `origin` names (#1840): its path on the
 * forge (`owner/repo`, or a GitLab `group/sub/project`) and the remote's host,
 * null when the host did not parse. The window links bare `#123` refs with it.
 */
export interface InboxProjectRepo {
  display: string;
  host: string | null;
}

/**
 * How long a resolved remote counts as fresh before a read refreshes it in the background
 * (packages/server/inbox-repos.ts). The window reads an open thread again once its last read is
 * older than this, so a changed `origin` reaches its links (packages/inbox/openThreadReads.ts).
 */
export const INBOX_REPO_TTL_MS = 5 * 60_000;

export type InboxAuthor =
  | { kind: "person" }
  | {
      kind: "agent";
      /** The agent host when known (`claude-code`, `codex`, ...). */
      host: string | null;
      /** The asking session: the stdio shim's own `ses_` id, or a host's session id. */
      session: string | null;
      /** A display name the agent gave itself. */
      name: string | null;
      /**
       * A session on another linked computer that wrote here (tagged into this thread from there): that computer's
       * Inbox id (`ibx_…`) and the name this computer knew it by when the message was written. Absent for this
       * computer's own sessions. `machine_project`: its project there, by name (that computer's list, which says it, goes with the link).
       */
      machine?: string;
      machine_name?: string;
      machine_project?: string;
      /**
       * The subagent of that session that wrote it (experimental switch `subagents`, inbox-subagents.md): `session` stays
       * the one that owns the thread and gets the reply.
       */
      subagent?: { id: string; name: string };
    };

/**
 * A saved reply's Resume that has not taken yet (starting, or it failed): the reply is still only saved for the ended
 * session, so it moves, is taken back and is drawn as the saved reply it was; a move or a take-back drops this launch.
 */
export function inboxSavedResume(launch: { adopted_session?: string; session_ref?: string | null } | null | undefined): boolean {
  return !!launch?.adopted_session && !launch.session_ref;
}

/**
 * The person's assistant's words passed on to a thread's owner (`coordinator_note.kind` `assistant`, server
 * inbox-assistant-relay.ts): an Inbox note, never the person's answer, that still shows its delivery like a reply.
 */
export function isInboxAssistantRelay(message: { author: { kind: string }; coordinator_note?: { kind: string } | null }): boolean {
  return message.author.kind === "person" && message.coordinator_note?.kind === "assistant";
}

/**
 * A reply that closes the question or settles the plan, but the person did not write it: no look, act or send of theirs.
 */
export function isInboxCoordinatorReply(message: { author: { kind: string }; coordinator_note?: { kind: string } | null }): boolean {
  return message.author.kind === "person" && (message.coordinator_note?.kind === "answer" || message.coordinator_note?.kind === "plan");
}

/** A coordinator's id starts `coo_`. Picks stored before pickers had an id have none. */
export function isInboxCoordinatorPick(picker: { id?: unknown } | null | undefined): boolean {
  return typeof picker?.id === "string" && picker.id.startsWith("coo_");
}

/** The root of a coordinator started with no goal (server inbox-compose.ts): the Inbox's words to its agent, never drawn. */
export function isInboxNoGoalStart(message: { reply_to?: string | null; author: { kind: string }; own_words?: string }): boolean {
  return !message.reply_to && message.author.kind === "person" && message.own_words === "";
}

type CoordinatorNoteMessage = { coordinator_note?: { kind: string } | null; ship_note?: { kind: string } | null; handoff?: { undone_at?: string | null } | null };

/** A switch of a coordinator's agent that moved nothing (yet): the new agent still starting, or the switch cancelled. */
export function isInboxUnsettledSwitch(message: CoordinatorNoteMessage): boolean {
  return message.coordinator_note?.kind === "switch" && (!message.handoff || !!message.handoff.undone_at);
}

/**
 * A note that no window draws: the one that wakes a coordinator (`watch`), a switch that moved nothing, or the Done
 * list's reminder to an agent (`ship_note` `done`).
 * The thread pane leaves it out, and the list reads past it: it never moves the row, nor ends a Mark read.
 */
export function isInboxUndrawnNote(message: CoordinatorNoteMessage): boolean {
  return message.coordinator_note?.kind === "watch" || message.ship_note?.kind === "done" || isInboxUnsettledSwitch(message);
}

/** The hosts whose names the Inbox knows, keyed by `author.host`. */
/**
 * One of the Inbox's own notes to the asking agent: Mark read's set-aside
 * note (`set_aside`), a late Undo's reopened note (`reopened`), or the note
 * that carries a 👍 Looks good to the agent (`ack_of`), or a Tidy note
 * (`tidy`), or a routine's skip line (`scheduled_run` with no `run`). They are stored as
 * the person's messages so they reach the agent like any reply, but they are
 * not the person's reply and not a look: the list's `sent`, `unseen`, the
 * look boundary and "came back" all read past them. So are the person's
 * assistant's words passed on to a thread's owner (`isInboxAssistantRelay`).
 */
export function isInboxNote(message: {
  author: { kind: string };
  set_aside?: readonly string[] | null;
  moved_note?: { thread_id: string } | null;
  reopened?: readonly string[] | null;
  not_marked?: readonly string[] | null;
  ack_of?: string | null;
  tidy?: InboxTidyMark | null;
  scheduled_run?: { run?: number } | null;
  ship_note?: { ship: string } | null;
  coordinator_note?: { kind: string } | null;
}): boolean {
  return (
    message.author.kind === "person" &&
    ((message.set_aside?.length ?? 0) > 0 ||
      !!message.ship_note ||
      message.coordinator_note?.kind === "tell" ||
      message.coordinator_note?.kind === "watch" ||
      message.coordinator_note?.kind === "switch" ||
      message.coordinator_note?.kind === "assistant" ||
      !!message.moved_note ||
      (!!message.scheduled_run && message.scheduled_run.run === undefined) ||
      (message.reopened?.length ?? 0) > 0 ||
      (message.not_marked?.length ?? 0) > 0 ||
      (typeof message.ack_of === "string" && message.ack_of !== "") ||
      (typeof message.tidy === "object" && message.tidy !== null))
  );
}

/**
 * The person answered in a thread at or after `since` (an ISO time, a checklist's last write): a message of theirs
 * (the Inbox's own notes read past), or a 👍 Looks good still standing on an agent's message (its `ack.at`). The
 * checklist's waiting rule (approval "inbox-checklist-spinners-2026-11-07": the amber pause "only while the thread
 * waits on the person") reads it, on the server (the row's `steps_waiting`) and in the window (the foot's button),
 * so the two agree. `messages` may be the store's or the wire's (a 👍 rides its agent message on both).
 */
export function inboxPersonAnsweredSince(messages: readonly InboxAnswerMessage[], since: string): boolean {
  return (inboxPersonAnsweredAt(messages) ?? Number.NEGATIVE_INFINITY) >= (Date.parse(since) || 0);
}

type InboxAnswerMessage = {
  author: { kind: string };
  created_at: string;
  ack?: { at: string } | null;
  set_aside?: readonly string[] | null;
  reopened?: readonly string[] | null;
  not_marked?: readonly string[] | null;
  ack_of?: string | null;
  tidy?: InboxTidyMark | null;
  coordinator_note?: { kind: string } | null;
};

/** The latest time (ms) `inboxPersonAnsweredSince` counts as the person's answer, or null. */
export function inboxPersonAnsweredAt(messages: readonly InboxAnswerMessage[]): number | null {
  let latest: number | null = null;
  for (const message of messages) {
    // A coordinator's answer to the thread's question counts: what the agent waited for has come. Its plan press does not.
    const at =
      message.author.kind === "person" && !isInboxNote(message) && message.coordinator_note?.kind !== "plan"
        ? Date.parse(message.created_at)
        : message.author.kind === "agent" && message.ack != null
          ? Date.parse(message.ack.at)
          : Number.NaN;
    if (!Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * The reply the Inbox writes for the person's Done / Can't do it on an action item
 * (`action_report`, approval "inbox-next-actions"), once its Undo window
 * passed. It is the person's reply for delivery (Sent, the wake, Send now),
 * but not a look: it is written by the Inbox seconds after the click, so an
 * agent message that landed meanwhile stays new.
 */
export function isInboxActionReport(message: { author: { kind: string }; action_report?: readonly string[] | null }): boolean {
  return message.author.kind === "person" && (message.action_report?.length ?? 0) > 0;
}

/**
 * A routine's run divider: the routine's prompt, written as the person's message when a run starts (`scheduled_run`
 * with its `run`; one with no `run` is the skip line, an `isInboxNote`). It is the person's message for delivery (Sent,
 * the wake, who started the thread), but not a look: the Inbox writes it on the routine's clock, so the result of an
 * earlier run the person has not opened stays new ("New when the run left agent words not looked at").
 */
export function isInboxRunDivider(message: { author: { kind: string }; scheduled_run?: { run?: number } | null }): boolean {
  return message.author.kind === "person" && !!message.scheduled_run && message.scheduled_run.run !== undefined;
}

/** A group in Settings -> Decision data's Who asks tables: an agent or a project. */
export interface DecisionGroup {
  id: string;
  label: string;
  /** The agent's host, for its mark. Agents only. */
  host?: string;
  answered: number;
  skipped: number;
  set_aside: number;
  replaced: number;
  offered: number;
  taken: number;
  median_wait_ms: number | null;
}

/** One of Decision data's trend lines: the last 30 days against the 30 before. */
export type DecisionTrend =
  | { key: "recommendations" | "skips"; direction: "up" | "down"; now: number; was: number }
  | { key: "waits"; direction: "up" | "down"; now_ms: number; was_ms: number };

/** `GET /api/inbox/decision-data`. */
export interface DecisionDataSummary {
  range: { since: number | null; until: number; earliest: number | null };
  counts: { answered: number; skipped: number; set_aside: number; replaced: number };
  settled_in_words: number;
  waiting: number;
  days: { day: string; answered: number; skipped: number; own_words: number }[];
  pace: { fast: { offered: number; taken: number }; slow: { offered: number; taken: number } };
  stopped_wait: { n: number; median_ms: number | null };
  recommendation: { offered: number; taken: number };
  projects: DecisionGroup[];
  agents: DecisionGroup[];
  history: { asked: number; answered: number; earliest: number | null };
  trends: DecisionTrend[];
  rate_min: number;
  median_min: number;
}

/** The markers around what an agent receives with a question asked from Decision data, each on its own line. */
export const INBOX_DECISION_ASK_OPEN = "<plannotator-decision-ask>";
export const INBOX_DECISION_ASK_CLOSE = "</plannotator-decision-ask>";

/**
 * What the agent receives after the person's words when they ask from Settings -> Decision data. The owner approved
 * these exact words (2026-11-05, `.product/approved/decision-data/ask-block.txt`), so they change only with the owner.
 * It goes out only with an Ask: no tool text, skill or `--help` carries it.
 */
export const INBOX_DECISION_ASK_BLOCK = [
  INBOX_DECISION_ASK_OPEN,
  "The person asked this from Decision data in the Inbox. Answer from what the Inbox has stored, in a reply to this thread:",
  "- Search with all_projects, more than once, with other words if the first find nothing. Then read each thread that matches: the answer alone does not say why.",
  "- Say what was asked, the choices, what they chose and when, their own words, and the reasoning in the thread. Give the thread's link.",
  "- A decision can be made in a plain reply, or changed later in the same thread or in another one. Give the newest and say what it changed from.",
  "- Say who decided: a recommendation they took, a choice they made, or something the agent did after they said nothing.",
  "- If it was asked but never decided, say that. If it is not stored, write \"I can't tell from what's stored\" and what you did find. A deleted thread cannot be read. Do not guess a reason.",
  "- If you can't tell which decision they mean, ask them. Do not pick one for them.",
  INBOX_DECISION_ASK_CLOSE,
].join("\n");

/**
 * The host a message the Inbox assistant could not place is addressed to (server inbox-assistant-wire.ts): no session
 * ever takes it, so it waits for the person, who sends it on with Send to another session.
 */
export const INBOX_ASSISTANT_WAITING_HOST = "inbox-assistant";

export const INBOX_HOST_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  claude: "Claude Code",
  pi: "Pi",
  // Not a host of its own: a Pi connection inside Oh My Pi (`INBOX_OH_MY_PI_RUNTIME`), and a session the Inbox starts there.
  "oh-my-pi": "Oh My Pi",
  opencode: "OpenCode",
  codex: "Codex",
  cursor: "Cursor",
  // Threads the Inbox's Grok Build runner wrote (0.28.34 to 0.28.36; removed) keep their author's name.
  grok: "Grok Build",
  qwen: "Qwen Code",
  dsh: "DeepSeek Harness",
  t3: "T3 Code",
  antigravity: "Antigravity",
  cline: "Cline",
  muse: "Muse Code",
  "mistral-vibe": "Vibe",
  openclaw: "OpenClaw",
  hermes: "Hermes Agent",
  amp: "Amp",
  orca: "Orca",
  conductor: "Conductor",
  cloud: "Cloud agent",
  "cloud-claude": "Claude Code routine",
  "cloud-claude-session": "Claude Code (Cloud)",
  "cloud-grok": "Grok Bot",
  "cloud-muse": "Muse by Meta",
  "cloud-hermes": "Hermes Agent server",
  "cloud-openclaw": "OpenClaw server",
  "cloud-dot": "ChatGPT dot",
  "cloud-devin": "Devin",
  "cloud-capy": "Capy",
  "cloud-manus": "Manus",
  kiro: "Kiro",
  copilot: "Copilot CLI",
  devin: "Devin CLI",
  droid: "Droid",
};

/**
 * The app a session runs in when it is not its host's own (`runtime` on a compose session, an agent and a thread's
 * live session; additive): Oh My Pi, which loads Plannotator's Pi extension, so its sessions poll as host `pi` and say
 * `plugin.host: "oh-my-pi"`. An older Inbox, or an extension older than that field, sends none: such a session is Pi.
 */
export const INBOX_OH_MY_PI_RUNTIME = "oh-my-pi";
export type InboxAgentRuntime = typeof INBOX_OH_MY_PI_RUNTIME;

/** A session's `runtime` from its host and the `plugin.host` its connection sent; undefined when it runs in its host's own app. */
export function inboxAgentRuntimeOf(host: string | null | undefined, pluginHost: unknown): InboxAgentRuntime | undefined {
  return host === "pi" && pluginHost === INBOX_OH_MY_PI_RUNTIME ? INBOX_OH_MY_PI_RUNTIME : undefined;
}

/**
 * The one place an agent's host (and the app it runs in, `runtime`) becomes the name the person sees: "Oh My Pi" for
 * a Pi session that runs in Oh My Pi, else INBOX_HOST_NAMES, else the host as it is. A `runtime` another machine sent
 * counts only as the one value it can be.
 */
export function inboxHostName(host: string, runtime?: unknown): string {
  const id = inboxAgentRuntimeOf(host, runtime) ?? host;
  // Not an agent (so not in INBOX_HOST_NAMES, every agent's name): the Inbox assistant's could-not-place threads.
  return INBOX_HOST_NAMES[id] ?? (id === INBOX_ASSISTANT_WAITING_HOST ? "Inbox assistant" : host);
}

/** An agent's own name that its host alone would not give ("Oh My Pi" on a `pi` session): the window shows that name. */
export function inboxRuntimeNamed(host: string | null | undefined, name: string | null | undefined): boolean {
  return host === "pi" && name === INBOX_HOST_NAMES[INBOX_OH_MY_PI_RUNTIME];
}

/** The name an agent's own connection gave (`agent_name`) when the app it runs in has a name of its own: Oh My Pi's "Pi" becomes "Oh My Pi". */
export function inboxRuntimeAgentName(host: unknown, name: unknown, runtime: InboxAgentRuntime | undefined): string | null {
  return runtime && host === "pi" && (name === undefined || name === null || name === INBOX_HOST_NAMES.pi) ? INBOX_HOST_NAMES[runtime]! : null;
}

/**
 * The agent hosts a person's reply wakes as a new turn by itself: Claude Code,
 * Pi, OpenCode 2, DeepSeek Harness and Cline (its plugin: CLI, hub, Kanban,
 * desktop app, VS Code's new bundle) through Plannotator's own connection
 * (OpenCode 1 has the tool but no wake), and Codex through MCP alone, where the Inbox puts the
 * reply into the Codex thread with `codex queue` (Codex CLI
 * INBOX_CODEX_QUEUE_MIN_VERSION or later; packages/server/inbox-codex-wake.ts),
 * and Qwen Code through MCP alone, where the Inbox sends the reply into the
 * running session over Qwen's cross-session messaging (Qwen Code
 * INBOX_QWEN_WAKE_MIN_VERSION or later, macOS and Linux;
 * packages/server/inbox-qwen-wake.ts), and a T3 Code thread through MCP
 * alone, where the Inbox sends the reply into the thread through T3's MCP API
 * (packages/server/inbox-t3-wake.ts), and an Antigravity conversation through
 * MCP alone, where the Inbox sends the reply in with Antigravity's own
 * `agentapi send-message` (packages/server/inbox-antigravity-wake.ts).
 * The one list: wording that names which agents a reply wakes reads it.
 */
export const INBOX_WAKING_HOSTS = ["claude-code", "pi", "opencode", "dsh", "cline", "openclaw", "hermes", "amp", "codex", "qwen", "t3", "antigravity"] as const;

/** Of INBOX_WAKING_HOSTS, the ones an MCP connection alone wakes (no Plannotator plugin): Codex, Qwen Code, T3 Code and Antigravity. */
export const INBOX_MCP_WAKING_HOSTS: readonly string[] = ["codex", "qwen", "t3", "antigravity"];

/** The first version of each agent MCP alone wakes that can be woken. */
export const INBOX_MCP_WAKE_MIN_VERSIONS: Readonly<Record<string, string>> = { codex: INBOX_CODEX_QUEUE_MIN_VERSION, qwen: INBOX_QWEN_WAKE_MIN_VERSION };

/**
 * Why an open thread's owner can't take an Ask AI question now (`ask_reason` on `GET …/ask`, beside `can_ask` false):
 * the Inbox has no live connection to its session, the session has ended, or it can't be asked from here (an agent
 * that never answers live, or a connected session that can't: no `ask` in its polls, or live on a linked computer).
 * Absent from an older Inbox.
 */
export type InboxAskReason = "not_connected" | "session_ended" | "agent_cannot_answer";
export interface InboxAskReasonField {
  ask_reason?: InboxAskReason;
  /** Whether the owner's kind of agent can answer Ask at all (the server's `hostAnswers`); absent from an older Inbox. */
  ask_possible?: boolean;
}

/** An agent's name in its thread (`InboxMessage.agent_names`). `was`: names it had there, which stay its own. */
export interface InboxAgentName {
  session: string;
  name: string;
  was?: string[];
}

/** How the person sees an agent: the name it gave, else its host's name, else "An agent". */
export function inboxAgentName(author: { kind: string; host?: string | null; name?: string | null } | null | undefined): string {
  if (!author || author.kind !== "agent") return "An agent";
  if (author.name) return author.name;
  if (author.host) return INBOX_HOST_NAMES[author.host] ?? author.host;
  return "An agent";
}

/**
 * What was on screen when the person sent a reply from full screen's floating box. Context for the agent, not a
 * choice: it never touches the words, and only the agent's read gets it (`inboxViewingLine`), never the thread.
 */
/**
 * What a reply sent from a thread's canvas carries for the agent: the canvas revision, whether the person sent a
 * drawing or picked part of the canvas to be worked on, and the text reading of those things (one line each).
 */
export interface InboxReplySketch {
  kind: 'sketch' | 'selection';
  rev: number;
  /** The things' ids in the reading. */
  things: string[];
  reading: string;
}

export interface InboxReplyViewing {
  /** The open file's name. */
  name: string;
  /** The message that carries the file. */
  message_id: string;
  /** That message's time, in the person's own time zone. */
  time?: string;
  /** A page the attached HTML page links to, when that page is the one on screen. */
  page?: string;
  /** They had the version sent open, and the file has changed since. */
  as_sent?: true;
}

/** Where an archived thread's questions went (`InboxMessage.moved_to`): the thread and its subject when they moved. */
export interface InboxMovedTo {
  thread_id: string;
  subject: string | null;
  /**
   * Served on a thread's root, never stored: `true` while that thread is still open (the archived foot links to
   * it). Absent when it is archived or gone: the foot then names `subject` without a link.
   */
  open?: true;
  /** Served with `open`: that thread's name now, as the list shows it (its thread name over its subject). */
  name?: string | null;
}

/** `InboxMessage.moved_note`: the thread the questions went to, and the question ids (`<message id>/<key>`) it named. */
export interface InboxMovedNote {
  thread_id: string;
  questions: string[];
}

/**
 * What a Combine left where it was (approval "inbox-combine-across-computers", the owner: "One quiet line on the
 * combined thread naming what stayed or was left out"): each picked thread on a linked computer that stayed open there
 * (its archive skipped there, as it had something newer, or taken back after a day), by that computer's name and the
 * thread's subject; and each file of the picks that was not copied in, by name.
 */
export interface InboxCombineLeft {
  open?: { machine: string; subject: string }[];
  files?: string[];
}

/** The window's one quiet line for it: "Still open on Mini: Refund totals · Not copied: plan.pdf". At most three names a part. */
export function inboxCombineLeftLine(left: InboxCombineLeft): string {
  const names = (all: readonly string[]) => (all.length <= 3 ? all.join(", ") : `${all.slice(0, 3).join(", ")} and ${all.length - 3} more`);
  const machines = [...new Set((left.open ?? []).map((o) => o.machine))];
  const parts = machines.map((machine) => `Still open on ${machine}: ${names((left.open ?? []).filter((o) => o.machine === machine).map((o) => o.subject))}`);
  if ((left.files?.length ?? 0) > 0) parts.push(`Not copied: ${names(left.files!)}`);
  return parts.join(" · ");
}

/** A video a message's body plays, by the source the body names it with, and its size in pixels as drawn. */
export interface InboxFilmSize {
  ref: string;
  width: number;
  height: number;
}

/** A message or reply. A thread is its root message's id. */
export interface InboxMessage {
  id: string;
  project_id: string;
  thread_id: string;
  reply_to: string | null;
  author: InboxAuthor;
  /** Set on a thread's root: the agent's subject, or one derived from the body. */
  subject: string | null;
  /** Markdown, as sent. */
  body: string;
  created_at: string;
  /** On a thread's root: when the thread was resolved, or null while open. */
  resolved_at: string | null;
  /**
   * On a resolved root: the thread an agent moved this thread's questions to when it archived it
   * (resolve_message's `moved_to`), with that thread's subject as it was then. The window's archived foot
   * links to it. Dropped by Unarchive. Absent otherwise and on older records. Additive.
   */
  moved_to?: InboxMovedTo | null;
  /**
   * On a root: each press of Remove on one of the thread's agents (approval "inbox-remove-agent-from-thread",
   * `inboxRemovedNow`): the agent is out of the thread until the person writes to it again. The Undo of a press
   * drops its entry. Absent on every other message and on older records. Additive.
   */
  removed?: InboxRemoval[] | null;
  /** On an agent's message: what it shows is what the person gets (send_message's `look`; inbox-looks.ts). Additive. */
  look?: InboxLookMark;
  /** On that message: the person said it looks good (Review). Null once taken back. Additive. */
  looked?: InboxLooked | null;
  /** Review: this version was on the person's screen (store `markLooksSeen`). The window's; a coordinator reads it with its `review` command. */
  look_seen?: InboxLookSeen | null;
  /** What `inbox approvals` added about this message, under a question's key or "" (core inbox-approvals.ts). Additive. */
  approvals?: Record<string, InboxApprovalLinks> | null;
  /**
   * On a root: the one name each agent of the thread has there, given once and never to another (shared/inbox/
   * agent-names.ts). Kept from the thread's second agent on; the window's read also has it worked out for an older
   * thread. Absent for a thread with one agent. Additive.
   */
  agent_names?: InboxAgentName[] | null;
  /** On a root: each finished move of one of the thread's agents to boat or back (`InboxAgentMove`). Additive. */
  moves?: InboxAgentMove[] | null;
  /** The sender's idempotency key, when one was given. */
  idempotency_key: string | null;
  /**
   * The `thread` name the agent sent this message with (send_message's
   * `thread`), else absent or null. On a root it is the thread's name: a
   * named thread is joined by name across sessions; an unnamed root only by
   * reply_to. Added after step 1: older records lack it.
   */
  thread_name?: string | null;
  /**
   * On a root: the event-log seq up to which the person has looked at the
   * thread (the window's "seen"). Agent messages after it are "New since you
   * looked". Absent until the first look.
   */
  person_seen_seq?: number | null;
  /**
   * On a root: the person's Mark read, the event-log seq when they pressed it
   * and when. While no message but a set-aside note (`set_aside`) came after
   * it, the thread sits in Quiet without being closed; any other message
   * (an agent's, or the person's own reply) ends it without a write. Null
   * after Undo. Absent on records older than Mark read.
   */
  person_read_seq?: number | null;
  person_read_at?: string | null;
  /** On a root marked read: `person_seen_seq` before the Mark read (which counts as a look), for its Undo. */
  person_seen_before_read?: number | null;
  /**
   * On a person's set-aside note: the questions (`<message id>/<key>`) a
   * Mark read told the asking agent not to wait on. Written once per
   * question, after the Undo window, as a reply to the message that asked.
   * Absent on every other message.
   */
  set_aside?: string[];
  /**
   * On Ship's note to the shipping agent (inbox-ship.ts): what the watch saw change on the pull request, or the stop
   * line. Stored as the person's message, addressed to that session, so it wakes it like any reply. `done`: the Done
   * list's reminder (server inbox-done-remind.ts), which starts no agent that stopped.
   */
  ship_note?: { ship: string; kind: "watch" | "stop" | "remind" | "done" };
  /**
   * On a root: Ship it (core inbox-ship-it.ts). The person sent `/ship` in the thread, or started it with `/ship` in
   * New message: the agent ships it, reminded until it says it shipped. Null once the person turned it off.
   * Absent otherwise.
   */
  ship_it?: InboxShipIt | null;
  /**
   * Written by a coordinator (experimental switch `coordinator`, this computer only), not by the person: the first
   * message of a thread it started (`start`, with a new agent), the first message of a new thread to an agent already
   * running (`send`, no launch), or its words into a thread it coordinates (`tell`, an Inbox note). Stored
   * as the person's message so it reaches the agent as any reply does; the window names `name` as its author, never
   * "You", and the agent's wake says it is the coordinator's, naming its agent from `host` (inbox.ts). `watch`: the
   * Inbox's own note in the coordinator's chat, to its agent, saying which of its threads changed (an Inbox note the
   * window does not draw; server inbox-coordinator-watch.ts).
   *
   * `assistant`: the person's paired assistant (a ChatGPT dot) passed the person's words on into a thread another
   * session owns (server inbox-assistant-relay.ts): an Inbox note to that owner, delivered and woken as a tell is;
   * `coordinator` is then the assistant's session, `name` its pairing's name and `host` its cloud host. Kept on this
   * field so a client that predates the kind still names it, never "You".
   *
   * `switch`: the person gave the coordinator's chat to another agent (server inbox-coordinator-switch.ts): the Inbox's
   * note that tells that agent to catch up, addressed to it (`to`), with the `launch` that starts it when it is a new
   * one. The chat moves by this message's `handoff`, which the store writes at once for an agent already running and,
   * for a new one, as it records the note delivered: until then the chat is still its former agent's.
   *
   * `made`: the first words of a coordinator's chat that another of the person's agents made for them (server
   * inbox-coordinator-manage.ts). `coordinator` is then that agent's session, `name` and `host` its own.
   *
   * `answer` and `plan`: the coordinator answered for the person through their own Send. Not an Inbox note, so it closes
   * the question and settles the plan; `isInboxCoordinatorReply` keeps it from reading as the person's.
   */
  coordinator_note?: {
    coordinator: string;
    name: string;
    host: string | null;
    kind: "start" | "send" | "tell" | "watch" | "assistant" | "switch" | "answer" | "plan" | "made";
    /** `answer`: the coordinator's `--why`, kept with the answer so its own decisions read with their reasons (coordinator-item-read.ts). Absent: none given, or an older Inbox. */
    why?: string;
    /**
     * Another agent wrote it by command (`plannotator inbox agents start|message`, `subagents message`; server
     * inbox-agent-command.ts), not a coordinator: `coordinator` is that agent's session, `name` its name. `start`, `send`
     * and `tell` only. The wake says it is another agent's, never the person's.
     */
    agent?: true;
  };
  /**
   * On an agent's message in a coordinator's chat written by a session that is not its agent while that agent runs
   * (stamped as it is written, server inbox-mcp.ts): words in the chat, never a claim on it. The thread's owner and the
   * person's next words pass over it (`inboxHolderOf`, `inboxWordsDefault`).
   */
  coordinator_guest?: true;
  /**
   * The person's own message, placed by the Inbox assistant (experimental switch `assistant`, server
   * inbox-assistant-router.ts): `placed` true, it went where the assistant chose, for `why`; false, the assistant could
   * not place it (`why` says what went wrong) and it waits for the person. The body is the person's, as they wrote it.
   */
  routed_by?: { why: string; placed: boolean };
  /**
   * On the Inbox's note to an agent whose questions another session moved
   * (resolve_message's `moved_to`, the owner 2026-11-21: "The Inbox tells it,
   * quietly"): the thread they went to and the questions it names. A person
   * note, a reply to that agent's asking message, delivered like a reply and
   * never listed in the thread (as the 👍's note). Absent otherwise.
   */
  moved_note?: InboxMovedNote | null;
  /** On a ghost thread's root (Swarm, inbox-swarm-types.ts): the thread it belongs to. Absent otherwise. */
  ghost_of?: string;
  /**
   * On a person's reopened note: the questions an Undo of Mark read opened
   * again after a set-aside note had named them. Absent on every other message.
   */
  reopened?: string[];
  /**
   * On a root: when Mark unread reopened questions the agent was told were set aside. Their reopened note is held
   * until the Undo window has passed (store `tellSetAside`), then names only those still open or picked; saved here
   * so a stop or an archive inside the window does not lose it. Dropped once nothing is owed. Absent otherwise.
   */
  reopen_held_at?: string;
  /**
   * On a person's note: the questions a linked computer's held message asked to mark answered in the
   * person's reply that could no longer be marked when it arrived. Absent on every other message.
   */
  not_marked?: string[];
  /**
   * On the note that carries a 👍 Looks good to the agent (amended
   * 2026-10-16): the agent message the person marked. Written once the
   * ack's Undo window passed (its body is `inboxAckLine`), as a reply to
   * that message, and delivered like any reply (the wake)
   * while the ack still names it (`InboxAck.note_id`). The
   * window and read_thread do not list it: the ack on the message says it.
   * Absent on every other message.
   */
  ack_of?: string;
  /**
   * With `ack_of`: the tray reaction the ack had when its Undo window closed
   * (approval "inbox-reaction-tray"), so the wake says the emoji the person
   * ended on (`inboxAckLine`); it never changes after that. Absent for
   * 👍 Looks good and on notes written before.
   */
  ack_reaction?: InboxReaction;
  /**
   * On the person's Re-ask note (approval "inbox-reask"): the open questions
   * (`<message id>/<key>`) it asked the agent to ask again, together in one
   * new message, with `Replaces:` lines for those still needed. It is the
   * person's reply (never an Inbox note): delivered like one, and while it is
   * the thread's last message the row sits in Sent. Picks the person had made
   * but not sent go with it as answers. Absent on every other message.
   */
  reask?: string[];
  /**
   * On a Tidy note (the person's Tidy, 2026-10-28): its run, and whether it
   * is the one note of its session that carries the wake (`wake`; the others
   * only show in their threads and are never delivered). An Inbox note: the
   * row never moves for it. Absent on every other message.
   */
  tidy?: InboxTidyMark;
  /**
   * On a root: the seq up to which the asking agent has read the person's
   * replies (a wake delivered one, or read_thread read the thread),
   * and when. A Sent row moves to Quiet once its reply is checked.
   */
  agent_checked_seq?: number | null;
  agent_checked_at?: string | null;
  /**
   * The host of the agent whose read moved `agent_checked_seq`, when it is known not to be the agent the reply was
   * for (another host's session, new to the thread, settled a reply no connection wakes). Absent otherwise, and on a
   * thread from before this was recorded: those keep "Delivered".
   */
  agent_checked_by?: string | null;
  /**
   * The files an agent attached (send_message's `attachments`), recorded at
   * send time and read only by their ids (see inbox-attachments.ts). Added in
   * step 2: older records lack it.
   */
  attachments?: InboxAttachment[];
  /**
   * On an agent's message: the images its body shows, captured as files of
   * the thread (`InboxInlineImage`), in the order the body shows them. Written
   * when the message lands, or, for a message sent before images were
   * captured, the first time its thread is read (each record then marked
   * `captured: "on_open"`). Present (possibly empty) once capture ran; absent
   * on a message whose body shows no local image, and on older records.
   * A read's capture adds the sounds and videos the body plays in place
   * (kind `video` / `audio`, `captured: "on_open"`), never the send's.
   */
  inline_images?: InboxInlineImage[];
  /**
   * On an agent's message: the frame size of each video its body plays, read as it was sent, so the video has its
   * place before the thread's first read captures it. Absent when none could be read, and on older messages.
   */
  film_sizes?: InboxFilmSize[];
  /**
   * On a Combine's new thread's first message (approval "inbox-combine-across-computers"): what of the picked threads
   * it does not hold, written by the Inbox as it learns it. Absent when everything came along.
   */
  combine_left?: InboxCombineLeft;
  /**
   * On an agent's message: the running apps its question choices name as
   * prototypes (`Prototype: http://localhost:…`), each checked and probed when
   * it was sent (packages/server/inbox-live.ts). Absent otherwise.
   */
  live_sites?: InboxLiveSiteRef[];
  picture_it?: InboxPictureItPage;
  /**
   * On a person's reply: it reached the asking agent's session as a turn
   * through an agent connection (the Claude Code mod), and when. Absent until
   * then; a reply the agent read through the MCP has none. "Replied" is not
   * stored: it is the asking session's next message in the thread. Added in
   * step 6: older records lack it.
   */
  delivery?: InboxDelivery | null;
  taken_back_at?: string | null;
  read_by_agent?: { session: string | null; at: string } | null;
  cloud_wake?: InboxCloudWake | null;
  /**
   * On a person's reply or message for a T3 Code thread: why the T3 wake
   * cannot put it in now (packages/server/inbox-t3-wake.ts). Absent while
   * nothing known holds it, and dropped when it is delivered.
   */
  t3_wait?: InboxT3WaitReason | null;
  /** T3 Code took it and holds it behind the thread's running turn: its agent does not have it yet. */
  t3_queued?: true | null;
  /** Taken out of T3's queue there: never sent again, its agent reads it with the thread. */
  t3_removed?: true | null;
  /**
   * On a person's reply or message not yet delivered: the person pressed
   * Send now in the Inbox, and when. The session's connection then delivers
   * it at once, into the running turn when one runs, instead of waiting for
   * the session to go idle (the bridge command's `now`). Absent otherwise
   * and on older records.
   */
  deliver_now_at?: string | null;
  /**
   * Who asked for `deliver_now_at`: the person (Send now) or the Inbox after
   * the item waited `INBOX_AUTO_SEND_AFTER_MS` on a busy session whose
   * connection can take it mid-turn (approval "inbox-busy-agent-reply").
   * Kept when a failed attempt clears `deliver_now_at`, so the Inbox never
   * tries by itself twice. Absent on older records (a person's Send now).
   */
  deliver_now_by?: InboxDeliverNowBy | null;
  /**
   * When it began to wait on its busy session, written with the Inbox's own
   * mark (`deliver_now_by: "auto"`), so "went into its turn by itself after
   * N min" stays true after delivery. Absent otherwise. Additive.
   */
  wait_started_at?: string | null;
  /**
   * Try again on a launched session's turn that ended in an error (`InboxRun.turn_error`): the session this message
   * goes to once more, though a read already settled it. It counts only while `delivery` is unset. Absent otherwise.
   * Additive.
   */
  sent_again_to?: string | null;
  /**
   * The person's reply in a coordinator's chat that only answers questions standing for its workers' (`InboxStandIn`):
   * the answers went to those agents, so it wakes nobody. The coordinator reads it in its chat and hears of the answers
   * with its next batch. Also the message that gave a Board card to an agent that never took it, once the card went to
   * another and the message can't leave its thread. Additive.
   */
  passed_on?: true;
  /** The person answered from a card, not the thread: the message they had seen last. Their look reaches it, not this reply. Additive. */
  read_to?: string;
  /**
   * The Inbox's note for a launched session's turn that ended in an error ("<Agent>'s turn ended with an error: …",
   * Claude Code, Codex and Pi): the window notifies for it ("<project>: <agent> couldn't answer"). Written only by
   * the Inbox itself, never by an agent's call. Absent otherwise. Additive.
   */
  turn_error?: true;
  /** On a launch note: work its agent did on a cloud machine is lost, stuck or not whole, so its coordinator hears of it. Additive. */
  machine_note?: true;
  /**
   * One of the Inbox's own notes from a launched session in its thread (`writeLaunchNote`: a failed turn, a dialog
   * answered Cancel, a session file gone), written only by the Inbox itself. The sound never rings for one, except a
   * failed turn's (`turn_error`), which notifies. Absent otherwise. Additive.
   */
  launch_note?: true;
  /**
   * A swarm's plan card (docs/agent-guides/inbox-swarm.md): the agent reply its first `swarm propose` wrote. Its body
   * is the plan as plain words, for any reader that does not know the card; the window draws the swarm's plan in its
   * place while Swarm is on. Written only by the Inbox itself. Absent otherwise. Additive.
   */
  swarm_plan?: true;
  /**
   * On the person's reply that answered an agent's `:::plan` block (core inbox-plan-block.ts): which plan, Start /
   * Send back / Start anyway, its version, how many comments went with it, and (Start) whether its steps became the
   * agent's checklist. The card's state is read from it. Written only by the store's Send. Absent otherwise. Additive.
   */
  plan_result?: {
    message_id: string;
    outcome: "start" | "send_back" | "start_anyway";
    version: number;
    comments: number;
    checklist?: boolean;
    /** The key decisions the person switched (core inbox-plan-decisions.ts); absent for none. */
    decisions?: { key: number; title: string; from: string; to: string }[];
    at: string;
  };
  /**
   * A guided review this message carries (submit_guide, PLAN step 5): the
   * snapshot is a content-addressed blob, `inbox/blobs/<sha256>`. Absent on
   * every other message and on records older than step 5.
   */
  guide?: InboxGuideRef | null;
  /**
   * On a message carrying a guide: the person's reviewed tick per section, as
   * the window's guide viewer last saved it (the record's 4.2, "kept with the
   * thread"). Absent until the first tick; the snapshot's own ticks apply then.
   */
  guide_reviewed?: boolean[] | null;
  /**
   * On a message carrying a review (`guide.review`): the files the person
   * ticked Viewed in the review, as the patch names them. Absent until the
   * first tick.
   */
  guide_viewed?: string[] | null;
  /**
   * On the person's reply that gave a verdict on a review (Approve or Send
   * feedback in the review's header): which review, the verdict, and how many
   * of their comments rode it. The review card shows it as its outcome.
   * Absent on every other message.
   */
  review_verdict?: InboxReviewVerdictRecord;
  /**
   * On the person's reply that gave a verdict on a file the agent asked to approve (Approve or Send Feedback in the
   * file's header): which file, the bytes answered, the verdict and how many comments rode it. Only the person's
   * window (or their phone, or a linked computer's window) writes it. Absent on every other message.
   */
  attachment_verdict?: InboxAttachmentVerdictRecord;
  /**
   * The reviews (message ids) whose diff comments this person's reply carried
   * (code review in the Inbox), whichever message the reply answers. Set by
   * the store at Send; the window reads it to tell a review happened.
   */
  review_comments_of?: string[];
  /**
   * On a person's reply that quotes a message of the thread (approval "inbox-reply-quote"): the message, and the
   * words selected in it (absent: the whole message). The store wrote the lead the agent reads at the start of the
   * person's words (`inboxReplyQuoteLead`); the window draws this as one quiet line over the reply instead. Absent
   * on every other message and on older records.
   */
  quote?: InboxReplyQuote;
  /** The coordinator goal this reply reopens. A single quoted message can start several goals. */
  goal_key?: string;
  /**
   * On a person's New message (plan step 8): the live agent session it is
   * addressed to. Such a message answers nothing (`reply_to` null) and is
   * delivered to that session as a turn, like a reply. Also on a person's
   * reply (`reply_to` set) when the session that asked had ended and the
   * person chose another live session to take it: that session alone is
   * handed it. Absent on every other message and on records older than step 8.
   */
  to?: InboxAddressee | null;
  /**
   * On an agent's message: the realpath of the `project_path` it was sent
   * from, when that is a folder inside the project other than its root.
   * Relative image paths in the body start there (#1813); absent, they start
   * at the project root. Added after step 8: older records lack it.
   */
  base_path?: string | null;
  /**
   * On an agent's message sent into a thread of another project (`reply_to`
   * from another folder): the project its `project_path` is in, by name
   * (approval "inbox-reply-recipient"). The window names the agent by it
   * ("in plannotator", "Claude Code (plannotator)") after its session ends.
   * Absent for a send from the thread's own project (or a project combined
   * with it), and on older records.
   */
  from_project?: { name: string; root: string; repo?: InboxProjectRepo | null } | null;
  /**
   * On an agent's message: it was sent through a connection that wakes its
   * session with the person's reply (the Claude Code mod, Pi, OpenCode 2;
   * `INBOX_WAKES_META_KEY`). Only such a session can be said to have ended
   * when it stops polling; an MCP-only agent or OpenCode 1 never polls, so
   * the window never calls it ended. Absent otherwise and on older records.
   */
  wakes?: boolean;
  /**
   * On an agent's message: the earlier questions it said it supersedes
   * (send_message's `supersedes`, as sent: `<message id>` for every open
   * question of that message, or `<message id>/<key>` for one). The question
   * records carry the result (`InboxQuestionRecord.superseded_by`); this is
   * what the agent asked for, so a retry with another list is refused. Absent
   * when it superseded nothing through the argument (a `Replaces:` line rides
   * the body). Added for replaced questions: older records lack it.
   */
  supersedes?: string[];
  /**
   * On an agent's message: the action items it said it saw done (send_message's
   * `done`, as sent: `<message id>` for every open action item of that message, or
   * `<message id>/<key>` for one). The action item records carry the result
   * (`action_result` with `by: "agent"`). Absent otherwise and on older records.
   */
  done?: string[];
  answered_in_reply?: InboxAnsweredInReplyRequest[];
  /**
   * On a person's reply that reports action items (Done, Can't do it): the action items
   * it reports (`<message id>/<key>`), sent once the Undo window passed.
   * Absent on every other message.
   */
  action_report?: string[];
  /**
   * On a person's message the Inbox wrote about a `:::run` the person ran or a `:::secret` they saved (the store's
   * `appendPersonNote`): true. Delivered like any reply, but the words are the Inbox's, so it is never the person's
   * "last sent" (inbox-last-sent.ts). Absent on every other message and on older records.
   */
  run_note?: true;
  /**
   * On a thread's root whose subject the agent did not give: the question
   * (`<message id>/<key>`) the subject was derived from, so the thread's
   * subject follows that question's `superseded_by` chain. Null when the
   * subject was the agent's own or came from the body's first line (it never
   * changes). Absent on records older than replaced questions: then a subject
   * equal to the root's first question's prompt counts as derived from it.
   */
  subject_question?: string | null;
  /**
   * On a thread's root the person wrote (compose: "send a new message to a
   * connected agent"): the thread was started by the person, addressed to
   * one live agent session (`to`). The
   * agent's answer lands in it by `reply_to`. Absent on every other message.
   */
  started_by_person?: true;
  /**
   * On the root of a thread the person started with compose's Board chip on
   * (approval "inbox-compose-board-chip", 2026-10-27): the person asked the
   * agent to track the work on the Board. The body stays as typed; what the
   * agent receives for this message (the delivered turn, read_thread)
   * carries `inboxBoardRequestBlock` after it. Absent on every
   * other message.
   */
  board_request?: true;
  /**
   * On the root of a thread the person started from Settings -> Decision data's Ask. The body stays as typed; what
   * the agent receives for this message (the delivered turn, read_thread) carries `INBOX_DECISION_ASK_BLOCK` after it.
   * Absent on every other message.
   */
  decision_ask?: true;
  /**
   * On the root of a thread the person started from Settings → Rows' ask box. The body stays as typed; what the agent
   * receives for this message carries `INBOX_ROWS_ASK_BLOCK` (inbox-rows-words.ts) after it. Absent on every other message.
   */
  rows_ask?: true;
  /** On a person's reply sent from full screen's floating box: the file on screen. Rendered for the agent at read time; the body never holds it. */
  viewing?: InboxReplyViewing;
  /** On a person's reply sent from the thread's canvas (prototype): what they drew or selected, as the agent reads it. The body never holds it. */
  sketch?: InboxReplySketch;
  /**
   * On a person's reply the store composed (`sendReply`): their own words as typed, apart from what the
   * Send added (the answers, the still-open line, the action items, the comments' feedback, a quote's lead). Stored
   * so the window draws the words without cutting the body; served on `GET /api/inbox/threads/:id` only, never in
   * what an agent reads (the body is what agents get, unchanged). Absent from older replies: the window cuts the body.
   * On a root, only "": a coordinator started with no goal, whose body is the Inbox's and is never drawn.
   */
  own_words?: string;
  /**
   * On a person's message written away from this computer (another device, the phone app, a linked computer), as the
   * server told it from the request (inbox-sent-from.ts). Rendered for the agent at read time; absent from this computer.
   */
  sent_from?: InboxSentFrom;
  /**
   * On the root of a thread the person started by launching an agent (To:
   * "New Claude Code session"), or on a person's reply sent to a new session in
   * place of one that ended (the reply box's "New Claude Code session" row).
   * Absent on every other message.
   */
  launch?: InboxLaunchRecord;
  /**
   * On the message that carries a reply's words to a new agent it started (`@New Claude Code` in the reply box): the
   * reply, the label its words name the agent by, and its row in the `@` list (`id`), which a draft tags it by. The
   * window draws it as that agent's line under the reply. `own`: no reply came with it (a swarm's Add an agent): it is
   * drawn as a message. `no_swarm`: the reply asked to make the thread a swarm and it was not made one, with why.
   */
  started_with?: { reply: string; label: string; id?: string; own?: true; no_swarm?: "too_few_agents" | "failed" };
  /** On the wire only: how a `started_with` agent's start stands. */
  start_run?: InboxRun | null;
  /** In the window only: the agents this reply started, off their `started_with` messages. `has`: it has the words. `kept`: its thread's computer keeps its name (`agent_names`). */
  started?: { label: string; host: string | null; session: string; has?: true; kept?: true }[];
  /** A routine's run divider or skip line (inbox-scheduled-types.ts). A divider also carries its run's `launch`. */
  scheduled_run?: InboxScheduledRun;
  /** An agent's `routine` change, posted as that agent in the thread it called from. */
  scheduled_change?: InboxScheduledChange;
  /** Surfaced event metadata from a Super Thread (inbox-super-types.ts). */
  super_event?: InboxSuperEventMeta;
  /**
   * On the root of a thread the person started: who gave it its name, the
   * thread chip (approval "inbox-agent-names-own-thread"). The person may name
   * it in compose; otherwise the first reply from a session that may name it
   * (`InboxStore.canNameThread`) carrying a valid `thread` names it, once, and
   * the root is written again with the name and this field. Absent while the
   * thread has no name, and on every other message. An agent never replaces a
   * name set here, except compose's suggestion (`kind: "auto"`), which the first
   * agent that may name the thread replaces. The person's "Rename thread…" writes the
   * root again with their name and `kind: "person"`, on any thread, an
   * agent's own too (`InboxStore.renameThread`).
   */
  named_by?: InboxThreadNamedBy;
  /**
   * On an agent's reply: the `thread` it carried, as given (trimmed), so a
   * retry with the same idempotency key and another `thread` is told apart.
   * Absent when it carried none, and on every other message.
   */
  reply_thread?: string;
  /**
   * On an agent's reply into a thread the person started that it could name:
   * what the naming came to (`InboxThreadNaming`), so a retry answers the
   * same. Absent everywhere else.
   */
  thread_naming?: InboxThreadNaming;
  /**
   * Its agent was told it could settle every question here itself (shared/inbox/do-it.ts): until then, or the agent's
   * next message, nothing alerts for this message and no count or queue holds it. Absent once let go, and everywhere else.
   */
  alert_held_until?: string;
  /** When a held message's alert was let go, and the store line that did it: that line counts as its first. */
  alerted?: { at: string; seq: number };
  /**
   * On an agent's message: the person's 👍 Looks good (design record
   * "inbox-acknowledge", approved 2026-10-15, amended 2026-10-16). The thread
   * is marked read; once the Undo window passes the Inbox sends it to the
   * agent (a note, `note_id`), delivered like a reply. Null after Undo.
   * Absent on every other message and on older records.
   */
  ack?: InboxAck | null;
  /**
   * On a person's reply: the agent sessions they tagged with `@` (approval
   * "inbox-tag-agents", Lines variant), in the order typed, never the session
   * the reply goes to anyway (its owner, `InboxStore.recipientOf`). ONE
   * message, handed to its owner and to every tagged session; each records
   * its own delivery in its entry, so each gets its own line and Send now.
   * A message with tags is settled for each recipient only by that
   * recipient's own delivery, or for one not woken its own read, never by
   * another agent's read. Absent on every other message and on older records.
   */
  tags?: InboxTag[];
  /**
   * The agent the message goes to anyway (on a hand-off, also the one it was taken from), when the person picked it
   * with `@` too: who that `@label` in the words means. Beside `tags`, never in them: each of those is handed the message, and nothing wakes or shows this one.
   */
  recipient_tag?: InboxRecipientTag;
  /**
   * On a person's reply that handed the thread to another session (the reply
   * box's "Hand off instead", approval "inbox-tag-handoff", option A2): the
   * reply's `to` is the new owner, and every later reply in the thread goes
   * to it. `from` is the session that owned the thread before (it gets a
   * notice: a tag with `handed_away`). Held for the Undo window: nobody is
   * handed the reply until `settled_at` is set. `undone_at`: the person took
   * the hand-off back inside that window; the reply then went as an Ask (a
   * tag) and no longer moves the thread. Absent on every other message.
   */
  handoff?: InboxHandoff | null;
  /**
   * A person's reply whose `to` took the place of a session that had ended (the recipient pill, or Send to another
   * session). Until an agent writes again the person's next reply follows its `to`. Set only by the server, which
   * checks the session really ended; a reply aimed elsewhere while the asker is live does not carry it.
   */
  took_over?: boolean;
  review_live?: InboxReviewLive;
  review_anchor?: InboxReviewAnchor;
  review_batch?: InboxReviewBatch;
  review_resolved?: InboxReviewResolved | null;
  /**
   * On a person's reply sent by pressing a skill emoji in the reaction tray (approval
   * "inbox-reactions-every-message"): the emoji and its skill, so the window reads the reply's words as
   * "🦃 /bro" (inbox-skill-reaction.ts). The reply's
   * body is what a typed `/<skill>` reply sends (the window composes it). Absent on every other message; agents
   * never see it (they read the body).
   */
  skill_reaction?: InboxSkillReaction;
  /**
   * On a person's reply written to one subagent of the session it goes to (experimental switch `subagents`,
   * inbox-subagents.md): the session's connection hands it to that subagent alone.
   */
  for_subagent?: { id: string; name: string };
  /**
   * "Sent from the page" (experimental `views`, #4904): the person's actions in the page of the agent message this
   * row answers (`reply_to`), in order, each the page's envelope (core artifact-action.ts) with when it came and the
   * html block pressed in (`block`: its place among the message's html blocks, from 1, when the window said). A burst
   * on one message is one row; it goes to the agent once the burst is quiet (`settled_at`). The body is what the agent
   * reads (written whole when it settles); the window draws the actions.
   */
  page_actions?: { actions: (ArtifactAction & { at: string; block?: number })[]; settled_at?: string };
  /**
   * On a person's reply sent by pressing Nudge on a stale line of Grid (approval "inbox-agent-grid", round 4): the
   * start of the quiet stretch it was sent in, so the window marks the reply "Nudge from Grid" and Grid keeps that
   * stretch on the line's bar. The body is the nudge's words. Absent on every other message; agents never see it (they
   * read the body).
   */
  nudge?: InboxGridNudge;
}

/** A Grid nudge's mark on its reply (`InboxMessage.nudge`): when the quiet stretch it was sent in began (ISO). */
export interface InboxGridNudge {
  quiet_from: string;
  /** Nudge on the Inbox list's picked threads (rowPicks.ts): the thread says "Nudge", not "Nudge from Grid". Absent from Grid. */
  from?: "list";
}

/**
 * What a list row carries for Nudge (`InboxListRow.grid_nudge`, approval "inbox-agent-grid", round 4; the list's picks
 * too), worked out on the thread's own computer (packages/server/inbox-grid-nudge.ts), on every list read whether or not
 * Grid is on. Absent on a thread with no message to reply to, on a row that cannot go stale, and from an older Inbox (no
 * Nudge there).
 */
export interface InboxGridNudgeRow {
  /** The message a nudge replies to: the one the person's typed words would answer (core `inboxWordsMessage`). */
  to: string;
  /** The thread's newest seq there, which the nudge carries as `seen_through_seq`. */
  seq: number;
  /** The session a reply to `to` reaches (`inboxWordsRecipient`): the agent Nudge names and wakes. Null when none is known. */
  agent: { host: string | null; session: string } | null;
  /** How many of the thread's nudges were taken back: each makes the next press a new write (its key, grid-nudge-key.ts). */
  taken: number;
  /** The latest nudge not taken back: its time, the quiet stretch it was sent in, and the agent's first message after it (null while unanswered). */
  last: { at: string; quiet_from: string; answered_at: string | null } | null;
  /**
   * Where the thread's quiet stretch began, on its own computer's clock (shared grid.ts `gridStretch`, Grid's own rule),
   * read at each list read: the Inbox list's Nudge is offered from it, says how long the thread has been quiet from it,
   * and keys its press by it. Also the mark that this computer takes a nudge `from: "list"`: absent from an older Inbox,
   * whose threads the list offers no Nudge.
   */
  quiet_from?: string;
}

/** A skill emoji's reply (`InboxMessage.skill_reaction`): one emoji (`isInboxReactionEmoji`) and a skill name (`isInboxReactionSkill`). */
export interface InboxSkillReaction {
  emoji: string;
  skill: string;
}

/** A hand-off a person's reply carries (`InboxMessage.handoff`). */
export interface InboxHandoff {
  /** The session that owned the thread before; null when there was none. */
  from: { host: string | null; session: string } | null;
  /**
   * A coordinator's switch only (`coordinator_note` `switch`): the session its new agent goes by now, when that is not
   * the message's `to`: its conversation went on under a new id, or the app that runs it (T3 Code) names it otherwise.
   */
  as?: { host: string | null; session: string };
  /** The readable label the person picked for the new owner ("Claude Code (herdr)"). */
  label?: string | null;
  at: string;
  /** The Undo window passed: the new owner and the former one are handed it. */
  settled_at?: string | null;
  /** Taken back inside the Undo window (the reply went as an Ask instead), or moved back to the former owner later. */
  undone_at?: string | null;
}

/**
 * One agent session a person's reply tags (`InboxMessage.tags`). The last
 * line of the message wins, as for every record: a delivery, a Send now and
 * a read are new snapshots of the whole message.
 */
export interface InboxTag {
  /** The connection's host (`claude-code`, `pi`); null for an MCP agent that never named one. */
  host: string | null;
  session: string;
  /** The name an MCP agent gave itself, for the person's view only; null otherwise. */
  name?: string | null;
  /**
   * The readable label the person picked, as it reads in their text after
   * `@` ("Pi", "Claude Code (another session)"): the sent message paints that
   * token and names the session's line with it. Absent from an older window.
   */
  label?: string | null;
  /**
   * Its connection wakes it (the Claude Code mod, Pi, OpenCode 2, with the
   * tag capability): the reply arrives as a turn. False: an agent that reads
   * the Inbox only (MCP, OpenCode 1); it sees the tag the next time it reads
   * the thread.
   */
  wakes: boolean;
  /** Its session had ended when the reply went (`wakes` false): it is handed the reply only if it comes back. */
  ended?: boolean;
  /** It reached the session (its connection delivered it). */
  delivery?: InboxDelivery | null;
  /** The person pressed Send now for this session (or the Inbox did, after the wait: `deliver_now_by`). */
  deliver_now_at?: string | null;
  /** Who asked for `deliver_now_at` (see `InboxMessage.deliver_now_by`). */
  deliver_now_by?: InboxDeliverNowBy | null;
  /** When it began to wait on that session (see `InboxMessage.wait_started_at`). */
  wait_started_at?: string | null;
  /** A session that is not woken read the thread with read_thread after the tag (its own read only). */
  read_at?: string | null;
  /** As the message's own (`InboxMessage`), for this session. */
  t3_queued?: true | null;
  t3_removed?: true | null;
  /**
   * "Add instead" (approval "inbox-tag-handoff", A2): the person added this
   * session to the thread. It works alongside the owner and stays a member
   * (the reply box offers it); a later reply reaches it only when the box
   * names it (through 0.29.3 the store tagged every later reply to it
   * again). Absent: an Ask, today's tag (this one message only).
   */
  joined?: boolean;
  /**
   * The former owner's notice on a hand-off reply (`InboxMessage.handoff`):
   * this session is told the thread moved and to stop work on it. Absent on
   * every other tag.
   */
  handed_away?: boolean;
  /**
   * A session on another linked computer (inbox-far-tags.ts): that computer's Inbox id. This computer pushes the
   * wake there, and takes that session's answer from there only. Absent for this computer's own sessions. `machine_project`: as an author's.
   */
  machine?: string;
  machine_project?: string;
  /** In a swarm's ghost thread: this member's own cloud wake (elsewhere a message has one, `InboxMessage.cloud_wake`). */
  cloud_wake?: InboxCloudWake | null;
}

/** `InboxMessage.recipient_tag`. */
export type InboxRecipientTag = Pick<InboxTag, "host" | "session"> & { label: string };

/** How many sessions one reply may tag: any number (through 0.28.61, at most 8, for no stated reason). Kept so an importer still builds. */
export const INBOX_TAGS_MAX = Number.POSITIVE_INFINITY;

/**
 * Who a person's last message went to, for the Sent row (`InboxListRow.sent.recipients`):
 * the owner first, then the tagged sessions in the order typed.
 */
export interface InboxSentRecipient {
  host: string | null;
  session: string;
  name?: string | null;
  owner: boolean;
  wakes: boolean;
  /** It reached the session; null while it waits. */
  delivered_at: string | null;
}

/**
 * Who a thread involves, for the overlapping marks on the row and the thread
 * head: the distinct agent sessions that wrote in it or were tagged in it,
 * the thread's first agent first. `name` is an MCP agent's own name.
 */
export interface InboxParticipant {
  host: string | null;
  session: string;
  name?: string | null;
}

/**
 * Who named a thread the person started (`InboxMessage.named_by`): the person
 * in compose (`thread_name` on the Send), compose's own suggestion the person
 * left as it was (`thread_name_auto: true`), or the agent whose reply named it,
 * or that renamed the thread with `rename_thread`.
 */
export type InboxThreadNamedBy =
  | { kind: "person"; at: string }
  /**
   * The name compose suggested from the message (`suggestPersonThreadName`)
   * and the person sent without editing it: shown like any name, but the
   * first agent that may name the thread (`InboxStore.canNameThread`) still
   * replaces it, once.
   */
  | { kind: "auto"; at: string }
  | {
      kind: "agent";
      host: string | null;
      session: string;
      /**
       * The reply that carried the name; for a `rename_thread` rename, the root's own id (never a reply's), which is
       * how a replay tells the two apart (`agentToolNamed`).
       */
      message_id: string;
      at: string;
    };

/**
 * What a reply's naming of a thread the person started came to (approval
 * "inbox-agent-names-own-thread"), kept on the reply so a retry answers the
 * same: `named` (the thread's `thread_name` is now `name`); `refused`, with a
 * code (`invalid_thread_name`, or `thread_name_taken` when another open
 * thread of the project already has the name) and one sentence saying why;
 * `unnamed` when the reply gave no `thread`.
 */
export type InboxThreadNaming =
  | { status: "named"; name: string }
  | { status: "refused"; code: "invalid_thread_name" | "thread_name_taken"; reason: string }
  | { status: "unnamed" };

/**
 * The one line an agent is handed while a thread the person started still
 * has no name an agent gave and that agent may name it: in `read_thread`
 * beside `name_this_thread: true`. The wake of the thread
 * (INBOX_NAME_THREAD_LINE in shared/inbox/connection.ts) carries the same ask.
 */
export const INBOX_NAME_THIS_THREAD_HINT =
  "Name this thread: pass `thread` (a few words saying what it is about) with your reply. The first name you give sets it, once.";

/** The one acknowledgment the window offers (plan review's 👍 says the same words). */
export const INBOX_ACK_LABEL = "Looks good";

/**
 * The person's 👍 on an agent message (`InboxMessage.ack`). The last line
 * wins, as for every record: settling and the agent's read are new snapshot
 * lines of the same message.
 */
export interface InboxAck {
  label: string;
  at: string;
  /**
   * The emoji the person reacted with from the 👍's tray (approval
   * "inbox-reaction-tray"): one of their saved emoji (with its name, when it
   * has one) or any emoji picked once. Absent or null: 👍 Looks good. It can
   * change only inside the Undo window; the agent gets the one the person
   * ended on (the note's `ack_reaction` and `inboxAckLine`), and read_thread
   * shows it (`ack.reaction`).
   */
  reaction?: InboxReaction | null;
  /** The Mark read this ack stands on (the root's `person_read_seq`): Move back on that read withdraws the ack. */
  read_seq: number | null;
  /**
   * A reaction on its own (approval "inbox-reactions-every-message"): on an agent message that is not the thread's
   * latest, or that the person wrote after (none while a question or action item in the thread waits). It made no
   * Mark read (`read_seq` null, `made_read` false), Move back never withdraws it, and it is sent when its Undo window
   * ends, unless the agent asked a question inside it (`not_sent: "wrote_again"`). Absent on a 👍 that stands on its
   * Mark read.
   */
  standalone?: boolean;
  /** This ack made that Mark read (the thread was not read before), so its Undo undoes the read too. */
  made_read?: boolean;
  /**
   * Set once the Undo window passed with the ack standing (the seq of that
   * line, and when): agents see it from then on (read_thread). Null before.
   */
  settled_seq?: number | null;
  settled_at?: string | null;
  /**
   * The note that carries this 👍 to the agent (`InboxMessage.ack_of`),
   * written when it settled. The note is delivered only while the ack still
   * names it, so a 👍 taken back before its delivery never arrives. Absent on
   * acks settled before the amendment (they were never sent).
   */
  note_id?: string | null;
  /**
   * Set when the Undo window ended but the 👍 could no longer go: the person
   * wrote back after the message (`replied`) or the agent wrote again
   * (`wrote_again`) inside the window, or (before `/ship`, kept as it was
   * stored) a Ship it reaction whose instruction went instead (`shipping`). No note is
   * written and no agent sees it; the window says it was not sent. Absent on
   * every other ack.
   */
  not_sent?: "replied" | "wrote_again" | "shipping" | null;
  /** When an agent read it (read_thread, or the wake delivered its note). Null until then. */
  seen_at?: string | null;
  /**
   * The window's thread only (`GET /api/inbox/threads/:id`): when the 👍
   * reached the agent (its note delivered as a turn, or an agent read it),
   * else null. Never stored.
   */
  delivered_at?: string | null;
  /**
   * The window's thread only: its note's `created_at`, `deliver_now_at` and
   * `deliver_now_by` (a 👍 that waited on a busy session goes into the
   * running turn by itself after `INBOX_AUTO_SEND_AFTER_MS`). Never stored.
   */
  note_at?: string | null;
  deliver_now_at?: string | null;
  deliver_now_by?: InboxDeliverNowBy | null;
  /** The note's `wait_started_at` and its delivery's `into_turn` (the window's thread only). */
  wait_started_at?: string | null;
  delivered_into_turn?: boolean | null;
}

/**
 * What superseded a question (`InboxQuestionRecord.superseded_by`): the
 * agent's later message, and the question in it that replaces this one, or
 * null when that message asks nothing in its place ("No longer applies").
 */
export interface InboxSupersededBy {
  message_id: string;
  key: string | null;
  /** The agent's few words on why (send_message's `reason`, `inboxTakeBackReason`). Absent: none given, or an older Inbox. */
  reason?: string;
}

export const INBOX_TAKE_BACK_REASON_MAX = 160;

/** A take-back's reason as it is kept: plain text on one line, trimmed, at most `INBOX_TAKE_BACK_REASON_MAX` characters. */
export function inboxTakeBackReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length === 0 ? null : chars.length > INBOX_TAKE_BACK_REASON_MAX ? `${chars.slice(0, INBOX_TAKE_BACK_REASON_MAX - 1).join("").trimEnd()}…` : line;
}

export interface InboxAnsweredInReply {
  reply_id: string;
  quote: string;
  message_id: string;
  at: string;
}

export interface InboxAnsweredInReplyRequest {
  question: string;
  reply?: string;
  quote?: string;
}

/** The agent session a person's New message is addressed to (`InboxMessage.to`). */
/**
 * Ship it on a thread (core inbox-ship-it.ts): when the person pressed it, who ships it (the session the instruction
 * went to: a new session's placeholder until it starts) and the message that carried it; `stuck` while the agent says
 * it needs the person; `shipped` once it said it shipped (the thread is archived then, and this stays as its trace).
 */
export interface InboxShipIt {
  at: string;
  agent: { host: string | null; session: string | null };
  instruction_id: string;
  stuck?: { at: string; text: string } | null;
  shipped?: { at: string; text: string } | null;
}

export interface InboxAddressee {
  /** The connection's host, e.g. `claude-code`. */
  host: string;
  session: string;
  /** A session on another linked computer (a hand-off to it): that computer's Inbox id. Absent for this computer's. */
  machine?: string;
}

/**
 * Launch (start an agent from compose): the agents the Inbox can start a
 * session of, one per line: Claude Code (`claude --bg`), Pi (`pi --mode rpc`, owned by the Inbox), Oh My Pi
 * (`omp --mode rpc`, owned by the Inbox; its sessions poll as host `pi`), Codex (`codex app-server`, owned by the
 * Inbox), OpenCode 2 (`opencode2 serve`, owned by the Inbox), Mistral Vibe (`vibe-acp`, owned by the Inbox),
 * Antigravity (`agy acp`, owned by the Inbox), Muse Code (`muse acp`, owned by the Inbox), Grok Build
 * (`grok agent stdio`, owned by the Inbox), and Kiro, Copilot CLI, Devin CLI and Droid
 * (inbox-acp-agents.ts, each owned by the Inbox over ACP). Each but Oh My Pi, Mistral Vibe,
 * Antigravity, Muse Code, Grok Build and the ACP table's can also start in
 * Rex or in T3 Code instead of in the background (Settings → Agents' "Start new agents in": `rex`, `t3`).
 */
export type InboxLaunchAgent =
  | "claude-code"
  | "pi"
  | "oh-my-pi"
  | "codex"
  | "opencode"
  | "mistral-vibe"
  | "antigravity"
  | "muse"
  | "grok"
  | InboxAcpTableAgent
  | "conductor";

/** One Codex usage limit (`account/rateLimits/read`): how much of it is used, its length, and when it resets. */
export interface InboxCodexLimit {
  used_percent: number;
  /** 300 is the 5-hour window, 10080 the weekly one; null when Codex does not say. */
  window_mins: number | null;
  /** ISO time, or null. */
  resets_at: string | null;
}

/**
 * Settings → Agents' Codex account line (`GET /api/inbox/codex/account`), read from Codex itself: signed in (with
 * ChatGPT, its plan as the person reads it and its limits when Codex gave them; an API key; or another provider),
 * signed out, no `codex` found, or not readable now. Never an email or an id.
 */
export type InboxCodexAccount =
  | { state: "signed_in"; kind: "chatgpt" | "api_key" | "other"; plan: string | null; limits: InboxCodexLimit[] | null; resets?: InboxLimitResets; waiting_agents?: number }
  | { state: "signed_out" }
  | { state: "missing" }
  | { state: "unknown" };

/** Limit resets the plan has banked for the person (Codex's `rateLimitResetCredits`). Absent: none reported. */
export interface InboxLimitResets {
  available: number;
  /** When the first of them expires (ISO); null when none does, or Codex does not say. */
  use_by: string | null;
}

/** Under this much used on every limit, a reset would be wasted: the button is off, and the Inbox refuses it too. */
export const INBOX_RESET_MIN_USED_PCT = 10;

/** Whether a reset would give anything back now: some limit, read and not reset since, has room to win. */
export const inboxResetWorthIt = (limits: readonly InboxCodexLimit[] | null, now: number): boolean =>
  (limits ?? []).some((limit) => limit.used_percent >= INBOX_RESET_MIN_USED_PCT && !(limit.resets_at !== null && Date.parse(limit.resets_at) <= now));

/**
 * What came of the person's press on a reset (`POST /api/inbox/accounts[/<machine>]/codex-reset`). Only `reset` and
 * `already_used` (an earlier press whose answer was lost) mean one was used. `changed`: what the window showed was no longer
 * true, so nothing was asked. `not_sure`: Codex did not answer; the next press asks for the same one again. `old`:
 * that Codex can't. A linked machine adds its read's words.
 */
export type InboxLimitResetOutcome = "reset" | "already_used" | "nothing_to_reset" | "none_left" | "changed" | "not_sure" | "old" | "failed" | "offline" | "needs_update" | "unreachable";
export interface InboxLimitReset {
  outcome: InboxLimitResetOutcome;
  /** The account as read after it; null when it could not be read again. */
  account: InboxCodexAccount | null;
}

/** One Codex account on a machine (inbox-codex-accounts.ts): Main, number 1, then those added there, with the folder `id` Remove takes. */
export interface InboxCodexAccountRow {
  number: number;
  name: string;
  id?: string;
  account: InboxCodexAccount;
}

/** `GET /api/inbox/accounts/codex`: Main, then those added. */
export interface InboxCodexAccountsRead {
  state: "accounts";
  accounts: InboxCodexAccountRow[];
}

/** `GET /api/inbox/accounts/<machine>/codex`: a linked machine's Codex accounts, or why there are none (as `InboxMachineAccountsRead`). */
export type InboxMachineCodexAccountsRead = InboxCodexAccountsRead | { state: "offline" } | { state: "needs_update" } | { state: "unreachable" };

/** A monthly spend limit, in dollars, that an OpenCode Console workspace sets (Zen's models are paid as used). Words: `inbox-opencode-budget.ts`. */
export interface InboxOpenCodeBudget {
  /** Everyone in the workspace spends against it; else it is this person's own. */
  shared: boolean;
  /** What it counts, when not everything: vendors or models by name, or a price. */
  covers: string | null;
  /** It limits each model by itself: `spent` is the most on one. */
  per_model: boolean;
  limit: number;
  spent: number;
  resets_at: string | null;
}

/** One window of OpenCode Go's allowance: `5h` (Go's rolling window), `week` or `month`. */
export interface InboxOpenCodeLimit {
  window: "5h" | "week" | "month";
  used_percent: number;
  /** Go refuses requests until this window resets. */
  limited: boolean;
  /** ISO time, or null. */
  resets_at: string | null;
}

/**
 * Settings → Agents' OpenCode usage line (`GET /api/inbox/opencode/usage`), read from OpenCode itself: signed in to
 * an OpenCode Console workspace (with Go's limits when the workspace has Go, else none), not signed in to one, no
 * OpenCode 2 found, or not readable now. `read_at` is when OpenCode answered. Never a workspace id, name or key.
 */
export type InboxOpenCodeUsage =
  | { state: "signed_in"; go: boolean; limits: InboxOpenCodeLimit[]; budgets: InboxOpenCodeBudget[]; read_at: string }
  | { state: "signed_out" }
  | { state: "missing" }
  | { state: "unknown" };

/** What a Pi session's model runs on: Pi's provider id, its name, and whether Pi is signed in to it (else a key). Words: `inbox-pi-plan.ts`. */
export interface InboxRunsOn {
  provider: string;
  name: string;
  signed_in: boolean;
}

/** `GET /api/inbox/accounts/<machine>/opencode`: a linked machine's, or why there is none (as `InboxMachineAccountsRead`). */
export type InboxMachineOpenCodeUsage = InboxOpenCodeUsage | { state: "offline" } | { state: "needs_update" } | { state: "unreachable" };

/** One limit of an Antigravity model group: a percentage used, or, where Antigravity counts instead, how many are `left`. */
export interface InboxAntigravityLimit {
  window: "5h" | "week" | "other";
  /** Antigravity's own name for it. */
  name: string | null;
  used_percent: number | null;
  left: number | null;
  /** ISO time, or null: none reported, or its window has not started. */
  resets_at: string | null;
}

/** The models that share limits, by Antigravity's own name ("Gemini models", "Claude and GPT models"). */
export interface InboxAntigravityGroup {
  name: string;
  limits: InboxAntigravityLimit[];
}

/**
 * Antigravity's plan usage (`GET /api/inbox/accounts/antigravity`), from its own `agy usage`. `read` with no groups: the
 * plan reports no limits. `old`: an `agy` from before that command. `signed_out`: no Google sign-in (an API key too).
 */
export type InboxAntigravityUsage = { state: "read"; groups: InboxAntigravityGroup[] } | { state: "signed_out" } | { state: "old" } | { state: "missing" } | { state: "unknown" };

/** `GET /api/inbox/accounts/<machine>/antigravity`: a linked machine's, or why there is none (as `InboxMachineAccountsRead`). */
export type InboxMachineAntigravityUsage = InboxAntigravityUsage | { state: "offline" } | { state: "needs_update" } | { state: "unreachable" };

/** Why a launch did not start (`InboxLaunchRecord.error`): `untrusted` folder, the CLI `missing`, or anything else. */
export interface InboxLaunchError {
  code: "untrusted" | "missing" | "failed";
  /** One sentence for the run line (screen 14). */
  text: string;
  at: string;
}

/**
 * On the root of a thread the person started by launching an agent: written
 * with the root, then once more when the host answers (`session_ref`, or
 * `error`). Live state is never stored; the server computes `InboxRun` on
 * read. Per-launch files live in `<dataDir>/inbox/launch/<id>/`.
 */
export interface InboxLaunchRecord {
  /** Only the owning Inbox requeues this delivery. Kept across Inbox restarts. */
  limit_pause?: InboxLimitPause;
  limit_resumed?: InboxLimitResumed;
  id: string;
  agent: InboxLaunchAgent;
  /** The host's own short id (`claude attach <ref>`); null until it started. */
  session_ref: string | null;
  /** The session it started as, which the root's `to` stops naming once the root moves. Absent until it started, and on an older launch (`inboxLaunchedSession`). */
  session?: string;
  /** The sessions this launch had before, oldest first, whose conversation was gone from this computer or its boat machine: `session` is a new one in their place. */
  lost_sessions?: string[];
  /** The folder it runs in: the project root, or the scratch folder the Inbox made (its real path). */
  folder: string;
  /**
   * More project folders the session may read and write besides `folder` (a coordinator's ticked projects), as real
   * paths. File access only: it still runs in `folder`, and nothing of theirs (hooks, settings, instructions) loads.
   * Read again at every start and restart: one added opens at the next. One taken out closes in Claude Code only; a
   * Codex or Antigravity session keeps a folder it started with.
   */
  also_folders?: string[];
  /** A new scratch folder (`<scratch root>/<slug>`): Delete purges and removes it. Never a project folder. */
  scratch: boolean;
  /**
   * A scratch folder's identity when the Inbox made it (`<dev>:<ino>`): Delete purges and removes the folder
   * only while the same folder is still there, never one made later at that path.
   */
  scratch_inode?: string;
  /**
   * Create a folder (approval "launch-create-clone", A13): the Send made this folder. It stays when the agent doesn't
   * start (the failed line says so, E8); a thread that was never written removes it again while it is empty.
   */
  made_folder?: true;
  /** With `made_folder`: the folder's identity when it was made (`<dev>:<ino>`), so only that folder is ever removed. */
  made_inode?: string;
  /** Clone from a git URL (approval "launch-create-clone"): the repo cloned into `folder` before the agent starts. */
  clone?: InboxLaunchClone;
  started_at: string;
  /** Started with Settings → Agents' full permissions (bypass mode): the thread's header says so. */
  full_permissions?: true;
  /**
   * Claude Code: the person's login shell exported CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS when this launch
   * last started or restarted, so the Claude Code mod may answer Claude's removal-check prompts itself
   * (apps/hook/hooks/mod/skip-rm-prompts.ts, which asks `skipRmPromptsRoute`). Kept here, never in a file the session can write.
   */
  skip_rm_prompts?: true;
  /** Started in the person's own Claude `permissions.defaultMode` (no `--permission-mode`). Neither this nor full: auto mode. */
  own_mode?: true;
  /**
   * The person recorded Claude Code's bypass consent when the launch was made: it starts with
   * `--allow-dangerously-skip-permissions`, and its card offers Full permissions. Absent (an older launch
   * too): no Full permissions.
   */
  bypass_available?: true;
  /** Fixed at Send, so Try again and every restart start the same. */
  model?: string;
  effort?: string;
  /** Started in T3 Code: the agent and model T3 runs its thread on (T3's own pick, not `model`). Absent otherwise. */
  inner?: InboxLaunchInner;
  /** OpenCode's own primary agent the session started as (build, plan, …); absent: its default. */
  primary_agent?: string;
  /**
   * The saved line's Resume (packages/server/inbox-resume-saved.ts): the ended session a saved reply answers, one the
   * person started outside the Inbox, resumed as itself. The start resumes this session (the host's `resume`), never
   * makes one. Until it took (`session_ref`), the reply is still the saved reply it was (`inboxSavedResume`).
   */
  adopted_session?: string;
  error?: InboxLaunchError | null;
  /**
   * The person pressed Stop: when. Kept so that after an Inbox restart the line still reads "You stopped" and nothing
   * but the person's own reply starts it again. Cleared once the session starts again. Absent on an older record: read
   * as not stopped by the person.
   */
  stopped_by_person_at?: string;
  /** A coordinator stopped it (and the person had not): when. Kept and cleared as `stopped_by_person_at` is. */
  stopped_by_coordinator_at?: string;
  /** With `stopped_by_coordinator_at`: a command stopped it (`plannotator inbox agents stop`), not a coordinator; the run line says so. */
  stopped_by_command?: true;
  /** With either Stop: the reply that waited when it was stopped, held for the person's next reply. */
  held_reply?: string;
  /** The ⋯ menu's Delete removed the session and its files; the thread stays, with no run line. */
  deleted_at?: string;
  /** Take back is stopping it (`callOffStarts`): it gets nothing and never starts again meanwhile. An Inbox that finds it at its start undoes it. */
  ending_at?: string;
  /** Take back could not stop it, or the Inbox ended first: its line under the reply offers Stop. */
  stop_failed?: true;
  /** Started from a linked machine's window (remote launch): which one. Where the click came from, never a credential. Absent: this computer. */
  from?: InboxLaunchFrom;
  /**
   * Settings → Agents' "Start new agents in" said Rex when it was made (fixed at Send): the agent runs in a tab of
   * Rex (superlogical.com/rex) instead of in the background, and Rex owns its process. `line`: where Rex put it
   * ("Rex · <session> / <tab>") once the tab was made; `unavailable`: Rex was not on this computer at the start, so it
   * started in the background as usual; `refused`: Rex answered the ask with an error (it made nothing), so it
   * started in the background as usual. Empty until the start.
   */
  rex?: InboxLaunchRex;
  /**
   * Settings → Agents' "Start new agents in" said T3 Code when it was made (fixed at Send): the agent runs as a thread
   * of T3 Code (t3.codes) instead of in the background, and T3 owns it (its turns, its prompts, its Stop). Empty from
   * Send on: it is a T3 Code start until it falls back. `unavailable`: T3 Code was not open on this computer at the
   * start, so it started in the background as usual; `refused`: T3 Code said no (no model for that agent, a refused
   * token or start), so it started in the background as usual.
   */
  t3?: InboxLaunchT3;
  /** Its process runs on a machine of the person's boat account (server inbox-launch-boat.ts); all else is as here. */
  boat?: true;
  /** With `boat`, started by a coordinator: the branch of its own it works on, which its commits come back as (server inbox-launch-boat-work.ts). */
  boat_branch?: string;
  /** With `boat_branch`: the commit it starts from, and that in words ("de890075f4, the newest origin/main"). */
  boat_from?: { commit: string; says: string };
  /**
   * Settings → Agents' "Start new agents in" said Orca when it was made (fixed at Send): the agent runs as a chat of
   * Orca (orca.dev) instead of in the background, and Orca owns it. Empty from Send on: it is an Orca start until it
   * falls back. `unavailable`: Orca was not open on this computer at the start; `refused`: Orca said no (with
   * `missing`: Orca's command is not on this computer, so Orca was never asked). Either way it started in the background
   * as usual.
   */
  orca?: InboxLaunchOrca;
}

/** `InboxLaunchRecord.orca`. */
export interface InboxLaunchOrca {
  unavailable?: true;
  refused?: true;
  missing?: true;
  /** The Orca workspace the person picked for this message (`to.launch.place`); absent: the folder's own workspace. */
  workspace?: string;
}

/** The launch runs (or starts) as an Orca chat: it asked for Orca and didn't fall back to the background. */
export function inboxLaunchInOrca(launch: Pick<InboxLaunchRecord, "orca">): boolean {
  return !!launch.orca && !launch.orca.unavailable && !launch.orca.refused;
}

/**
 * `InboxLaunchRecord.t3`. With `refused`, what T3 refused, for the run line: `why` "no_model" (no model for that agent),
 * "project" (it didn't add the folder); `declined`, the model it didn't take; `declined_effort`, the effort it didn't
 * take. Started (no `refused`) with either: T3 didn't take the person's model (or effort), so the thread runs on
 * T3's own.
 */
export interface InboxLaunchT3 {
  unavailable?: true;
  refused?: true;
  why?: "no_model" | "project";
  declined?: string;
  declined_effort?: string;
  /** A new T3 worktree from this branch, picked for this message (`to.launch.place`); absent: the project folder. */
  worktree?: string;
}

/** The launch runs (or starts) as a T3 Code thread: it asked for T3 Code and didn't fall back to the background. */
export function inboxLaunchInT3(launch: Pick<InboxLaunchRecord, "t3">): boolean {
  return !!launch.t3 && !launch.t3.unavailable && !launch.t3.refused;
}

/** `InboxLaunchRecord.rex`. `session` and `block`: the Rex session and the pane Rex made for it (Stop closes that pane). */
export interface InboxLaunchRex {
  line?: string;
  unavailable?: true;
  /**
   * With `unavailable`, why, where it is not "Rex's app isn't open here" (a Mac): `server`, Rex on that computer is a
   * server with no app (Linux, FreeBSD) and it did not answer; `shared`, the Rex server there is another account's
   * (a shared server named by `REX_SERVER`), where the Inbox reads but never starts an agent.
   */
  why?: "server" | "shared";
  refused?: true;
  session?: string;
  block?: string;
  /** Asked for at Send (`to.launch.place`): a new tab in this Rex session (`session:<uuid>`, the person's own too), or `new`, a new session. Absent: the Inbox's session for the project. */
  place?: string;
}

/** The launch runs in a Rex tab (it asked for Rex and Rex made the tab): Rex owns it, the Inbox never stops or removes it. */
export function inboxLaunchInRex(launch: Pick<InboxLaunchRecord, "rex" | "session_ref">): boolean {
  return !!launch.rex && !launch.rex.unavailable && !launch.rex.refused && !!launch.session_ref;
}

/**
 * A launch's clone (`InboxLaunchRecord.clone`): the repo, as the words name it and as git is given it, and where the
 * clone stands. Its percent is never stored (the run line reads it from the running clone).
 */
export interface InboxLaunchClone {
  /** What git is given (`parseInboxGitUrl`'s rebuilt URL): https or ssh, never a credential. */
  url: string;
  host: string;
  /** "acme/billing-api". */
  slug: string;
  /** `…/tree/<branch>`: cloned on that branch (decision 8a). */
  branch?: string;
  state: "cloning" | "done" | "failed" | "cancelled";
  /** `failed`: why, in the four the run line says (E4 sign-in, E5 no such repo, E6 network, else failed). */
  error?: "auth" | "not_found" | "network" | "failed";
  /** `failed` with `error: "failed"`: git's last words, for the line. */
  error_text?: string;
  /** E11: the folder the Send named was taken by then: that name, as the person knows it (`~/…`). */
  renamed_from?: string;
  /** After the clone, what the repo brings that needs the person's trust first (E10): "hooks", "MCP servers", "settings". */
  brings?: string[];
  /** `failed` or `cancelled`: when it ended. Only a reply written after it clones again (E7), never one the clone already had. */
  ended_at?: string;
}

/** What an agent started in T3 Code runs on there: T3's provider instance (`claudeAgent`), its model (`opus`) and the agent in words ("Claude Code"). */
export interface InboxLaunchInner {
  provider: string;
  model: string;
  agent: string;
}

/** The linked machine a launch was started from: its Inbox id (`ibx_…`) and its name as this Inbox knows it. */
export interface InboxLaunchFrom {
  machine: string;
  name: string;
}

/** The run line's state (`packages/core/inbox-run-line.ts`). Absent: no line (the agent is resting). */
export interface InboxLimitWait {
  id: string;
  host: "codex" | "claude-code";
  since: string;
  resets_at: string | null;
}
export interface InboxLimitResumed extends Pick<InboxLimitWait, "id" | "host"> {
  item?: string;
  retries?: number;
  at: string;
  wave: string;
  by?: "reset" | "time" | "unknown";
  login: string | null;
}
export interface InboxLimitPause extends InboxLimitWait {
  /** Automatic retries already taken for this delivery. */
  retries?: number;
  /** No safe automatic retry remains. Use the ordinary failed turn controls. */
  manual?: boolean;
  session: string;
  /** The exact delivered turn, oldest first. Never infer it from the latest reply. */
  items: { id: string; at: string }[];
  phase: "waiting" | "sending" | "cancelled";
  model?: string;
  sent_at?: string;
  login?: string;
  wave?: string;
  by?: "reset" | "time" | "unknown";
  window?: InboxPlanLimit["window"];
}
export type InboxRunState = "waiting_limit" | "starting" | "working" | "waiting_answer" | "waiting_terminal" | "stopped" | "failed" | "missing" | "cloning" | "clone_failed" | "clone_cancelled";

/**
 * Whether Stop is offered for a launch: it started (the host gave it a session) and it runs, at rest (no line) or
 * starting, working or at a prompt in Terminal. A prompt in the window has its own Stop on the permission card.
 * `rex`: it runs in Rex and the Inbox has no pane of it to close (`inboxLaunchRexUnstoppable`), so no Stop.
 * `t3`: it runs in T3 Code (`inboxLaunchInT3`), which has no Stop from outside, so no Stop.
 * `turnError`: its `failed` line is a turn that ended in an error (`InboxRun.turn_error`): its session is at rest, so
 * Stop is offered as at rest; a failed start has none.
 */
export function inboxLaunchStops(started: boolean, run: InboxRunState | null, rex = false, t3 = false, turnError = false): boolean {
  return !rex && !t3 && started && (run === null || run === "waiting_limit" || run === "working" || run === "waiting_terminal" || run === "starting" || (run === "failed" && turnError));
}

/** A launch in Rex the Inbox cannot stop: it never learned the pane Rex made for it (`InboxLaunchRex.block`). */
export function inboxLaunchRexUnstoppable(launch: Pick<InboxLaunchRecord, "rex" | "session_ref">): boolean {
  return inboxLaunchInRex(launch) && !launch.rex?.block;
}

/** A run line's launch runs as a T3 Code thread (`InboxRun.t3`, not one that started in the background instead). */
export function inboxRunInT3(run: Pick<InboxRun, "t3"> | null | undefined): boolean {
  return !!run?.t3 && !run.t3.unavailable && !run.t3.refused;
}

/** A run line's launch runs in a Rex tab (`InboxRun.rex`, not one that started in the background instead). */
export function inboxRunInRex(run: Pick<InboxRun, "rex"> | null | undefined): boolean {
  return !!run?.rex && !run.rex.unavailable && !run.rex.refused;
}

/** What a launched thread's run line shows (the thread route's `run`). */
/** A background job a launched agent at rest still waits on (`InboxListRow.waiting_on`). */
export interface InboxWaitingOn {
  /** The job's own description, or its command when it has none (one line, cut at INBOX_WAITING_WHAT_MAX). */
  what: string;
  /** When the Inbox first heard of the job (ISO). */
  since: string;
  /** How many other jobs it waits on besides this one. */
  more: number;
}

export interface InboxRun {
  limit_wait?: InboxLimitWait;
  waiting_agents?: number;
  limit_resumed?: InboxLimitResumed;
  state: InboxRunState;
  launch_id: string;
  agent: InboxLaunchAgent;
  /** The project's name (the line's "in <project>"). */
  project: string;
  folder: string;
  /** Since when: the start (starting), the turn (working), the prompt (waiting_answer, waiting_terminal), the stop. */
  since: string | null;
  /** `starting` after a reply's respawn ("Starting … again"). */
  again: boolean;
  /** `stopped`: the person pressed Stop (the line names the time). */
  stopped_by_person: boolean;
  /** `failed`: the cause in words; `stopped`: the host's note, when it has one (else null); `missing`: null. */
  cause: string | null;
  /** `failed` because the folder is not trusted: Open in Terminal runs plain `claude` there. */
  untrusted: boolean;
  /** `failed` because the session's last turn ended in an error (its note is in the thread): Try again sends the message again. */
  turn_error?: true;
  /** With `turn_error`: the turn stopped on a usage limit of this agent's plan, on the thread's machine, so a banked reset helps. Additive. */
  usage_limit?: "codex" | "claude-code";
  /** In place of `usage_limit`: the limit is the login's on boat. A window from before it never names an account of its computer's. */
  usage_limit_boat?: true;
  /** `failed` with nothing the Inbox can start again (an agent T3 Code runs, that never reached the Inbox): no Try again. */
  no_retry?: true;
  /** `stopped` in the background: a reply waits, as the Inbox just started and its old process may still run. Rex's is `rex.held`. Additive. */
  held?: "may_run";
  /** With `untrusted`: the folder is the home folder, which is never trusted (the how-to says to start inside it). */
  home_folder?: true;
  /** With `untrusted`: trust here would cover home (a repo rooted there) or the folder is `/`; the how-to says to start in a project with its own repo. Wins over `home_folder`, which home in such a repo carries too, for a window that predates this. */
  trust_covers_home?: true;
  /** With `untrusted`, for the machine's owner when the host can do it: Trust folder, and what would run once trusted. */
  trust?: { warning: string | null };
  /** `claude attach <ref>` from the folder, for Copy; null before the session exists. */
  attach_command: string | null;
  /** `working`: when the agent last wrote anything (null: nothing since its process started). Absent: its host can't tell. Additive. */
  last_output_at?: string | null;
  /** `working`: known silent: the host tells its output, no call is open, and nothing came for `INBOX_RUN_SILENT_AFTER_MS` or more. Additive. */
  silent?: true;
  /** `working`, in a session that works in other open threads too: the thread shows no working line, only its checklist. Additive. */
  quiet?: true;
  /** With `silent`: the moment the quiet began (the later of `last_output_at` and the turn's start), which the line counts N from. Additive. */
  silent_since?: string;
  /** `failed`, in a folder the Send made (Create a folder): that folder as the person knows it (`~/…`); the line says it was made and stays (E8). */
  made_folder?: string;
  /** A launch that clones first (E1-E11): the repo, the percent once git says one (after a few seconds), why it failed, and what it brings. */
  clone?: { url: string; host: string; slug: string; branch: string | null; pct: number | null; error: "auth" | "not_found" | "network" | "failed" | null; error_text: string | null; renamed_from: string | null; brings: string[] | null; folder_shown: string | null };
  /**
   * Started in Rex (`InboxLaunchRecord.rex`): `line` once Rex made its tab (null while asked); `unavailable`: Rex was not
   * here, so it started in the background; `refused`: Rex said no to the ask, so it started in the background;
   * `waiting`: `waiting_terminal` because its Rex pane says it waits on the person (OSC 7501 `blocked`), with the kind
   * when it said one. Absent: not a Rex start. Additive.
   */
  /**
   * `held`: a reply waits to start it again, as its old process may still run (`may_run`: the Inbox just started and
   * has not heard from it yet) or still does (`still_runs`: a process runs that session, in its tab or wherever it was resumed). `stops`: the Inbox knows its own
   * pane, so Stop closes it (or, run on in a pane the Inbox did not open, ends just its process).
   */
  rex?: { line: string | null; unavailable?: true; why?: "server" | "shared"; refused?: true; waiting?: "permission" | "question" | "auth" | "other"; held?: "may_run" | "still_runs"; stops?: true };
  /**
   * Started in T3 Code (`InboxLaunchRecord.t3`): `{}` while T3 Code is asked, `started` once it made the thread;
   * `unavailable`: T3 Code was not open here, so it started in the background; `refused`: T3 Code said no, so it started
   * in the background. Absent: not a T3 Code start. Additive.
   */
  t3?: { started?: true; unavailable?: true; refused?: true; why?: "no_model" | "project"; declined?: string; declined_effort?: string };
  /**
   * Started in Orca (`InboxLaunchRecord.orca`): `{}` while Orca is asked, `started` once it made the chat;
   * `unavailable` / `refused`: it started in the background instead (`missing` with `refused`: Orca's command is not on
   * this computer). Absent: not an Orca start. Additive.
   */
  orca?: { started?: true; unavailable?: true; refused?: true; missing?: true };
  /**
   * Started by the person's own start command (`to.launch.start_in: "own:<name>"`, server inbox-own-start.ts): `link`
   * says where it is, `stop_command` whether Stop runs one; `cause` (failed) is the command's last stderr line;
   * `launch_id` is the start's own id (`own_<16 hex>`), stopped through `/api/inbox/launch/own_<16 hex>/stop`. Additive.
   */
  own?: { name: string; link: InboxOwnRunLink; stop_command: boolean };
}

/** How a person's reply or New message reached an agent session (`InboxMessage.delivery`). */
export interface InboxDelivery {
  state: "delivered";
  /** Settled by a read of another agent (its host), not by the session named here (`InboxMessage.agent_checked_by`). */
  read_by?: string | null;
  /** The connection's host, e.g. `claude-code`. */
  host: string;
  /** The session it was delivered to (the asking message's `author.session`, or the message's `to.session`). */
  session: string;
  at: string;
  /**
   * Written for an item the Inbox marked to go in by itself (approval
   * "inbox-busy-agent-reply"): true when it went into a running turn, false
   * when its session went idle after the mark (the session's own Ask question
   * held the turn, so it went in when the turn ended). Absent otherwise.
   */
  into_turn?: boolean;
  /** How many messages went in as that one turn, this one among them (approval "inbox-send-all"). Absent: it went in alone. */
  together?: number;
}

// ─────────────────────────────── Guided reviews (step 5) ───────────────────────────────

/**
 * What a message keeps about the guided review it carries: the blob holding
 * the snapshot (Plannotator's portable format, `@plannotator/core/guide-format`,
 * exactly as validated) and the facts the card and the row draw.
 */
export interface InboxGuideRef {
  /** sha256 (hex) of the snapshot JSON, the blob's name under `inbox/blobs/`. */
  sha256: string;
  /**
   * sha256 (hex) of what the agent sent (the guide and the patch, or the
   * snapshot, as given). A retry with the same idempotency_key compares this:
   * the built snapshot carries the time it was built, so its own hash differs.
   */
  input_sha256: string;
  /** The snapshot JSON's size in bytes. */
  bytes: number;
  title: string;
  sections: number;
  /** Files in the patch. */
  files: number;
  additions: number;
  deletions: number;
  /**
   * The agent asked for a verdict (submit_guide `review: true`, only while
   * the person has Settings → Capabilities → Code review on): the window
   * draws a review card with Start review, and the person's Approve or Send
   * feedback comes back as their reply. Absent on every other guide.
   */
  review?: true;
  /** A review's chapter titles, in order (the card lists them). Only with `review`. */
  chapters?: string[];
  /**
   * A walkthrough: the code as it is, with nothing changed (submit_guide `walkthrough`, or any guide in a thread the
   * New review box started as one). Always with `review`; it takes no verdict, and its patch is context lines only.
   */
  walkthrough?: true;
  /**
   * A review's source (Reviews, approval "inbox-reviews-page"): the
   * snapshot's `source` (kind, repo, branch, head, PR) and `review` (base,
   * git ref), each one line. Only with `review`; absent on reviews sent
   * before it (the Reviews index reads those from the snapshot once).
   */
  source?: InboxReviewSource;
}

/** One choice as the wire serves it (Workspaces' `QuestionChoice`). */
export interface InboxQuestionChoice {
  label: string;
  description: string | null;
  recommended: boolean;
  settled: boolean;
  /**
   * A picture choice (`- [ ] Label — ![alt](path)`): the image, its src as
   * the body writes it (the message image route and the captured
   * `inline_images` take that same src). Present only on a picture choice;
   * absent from records written before picture choices.
   */
  image?: { alt: string; src: string };
  /**
   * Option lines (approval "inbox-question-tradeoffs"), each indented under a
   * `- [ ]` choice and read at send: `Pros:` and `Cons:` items (split on
   * `;`), and `Prototype:`, the page that shows this option as written (an
   * attached HTML file's path, or an `http://` address of an app running on
   * this computer, checked at send and kept in the message's `live_sites`).
   * Each is absent when the choice names none, and on older records.
   */
  pros?: string[];
  cons?: string[];
  prototype?: { target: string; label?: string };
  /** `For:` under the choice, when its question stands for another (`InboxQuestionContract.stands_for`): that question's choice, as written. */
  stands_for?: string;
}

/**
 * The optional contract lines of a question block (approval
 * "inbox-decision-mode", agent contract lines): read at send time, kept on
 * the record and served with the question. Each is present only when the
 * block carries it; absent from older records.
 */
export interface InboxQuestionContract {
  /** `Stakes:` — what the choice affects. */
  stakes?: string;
  /** `Shows:` — the one picture (`image`) or file (`link`) the decision is about, its src as written. */
  shows?: { kind: "image" | "link"; label: string; src: string };
  /**
   * Every `Shows:` line in order, the first being `shows`, each with its reason (`why`) and the moment it names in
   * seconds (`at`): the things to look at. Present only when it says more than `shows` (two or more, or a reason).
   */
  looks?: { kind: "image" | "link"; label: string; src: string; why?: string; at?: number }[];
  /** `Why:` — why the recommendation. */
  why?: string;
  /** `Reversible: no — <why>`: the answer cannot be taken back. Absent means reversible. */
  reversible?: { value: false; why: string | null };
  /** `Goal:` — what the person wants from this, one line. */
  goal?: string;
  /** `Assumes: a; b; c` — what the recommendation takes for granted (1 to 3 items). */
  assumes?: string[];
  /** `Prototype:` at the block's own indent: one page every option shows (approval "inbox-question-tradeoffs"), as written. */
  prototype?: { target: string; label?: string };
  /** `For:`, a coordinator's own question asked in place of a worker's: that question's id, as written. */
  stands_for?: string;
  /**
   * The scenario table (core `question-scenarios.ts`): scenarios as rows and the
   * choices it names as columns. Each column's `choice` is a choice's label;
   * `rows[].cells` follow `columns`. Absent when the block has none, and on
   * older records (an older reader ignores it).
   */
  scenarios?: InboxQuestionScenarios;
}

/** A question's scenario table as stored and served (inline markdown, as written). */
export interface InboxQuestionScenarios {
  columns: { choice: string; header: string }[];
  rows: { situation: string; cells: { verdict: string; detail?: string }[] }[];
}

/** The parsed facts of a question block, kept on its record. */
export interface InboxQuestionFacts extends InboxQuestionContract {
  context: string | null;
  choices: InboxQuestionChoice[];
  /** Plannotator's older names per choice (core `aliases`), in choice order; never served. */
  aliases: (string[] | null)[];
  recommendation: string | null;
  suggested_text: string | null;
  /** 1-based line of the prompt in the message body (the export's `(line N)`). */
  line: number;
}

export interface InboxPicker {
  id: string;
  name: string | null;
}

/**
 * Where a question inside an attached Markdown file sits (issue #2828): the
 * file the message attaches, and the question's key as that file's own cards
 * compute it (`findQuestionBlocks` over the sent text). The record's `key`
 * is unique among the message's questions (a body question keeps its key; a
 * file's question takes the next free `-N` when a body question or an
 * earlier file has it), and is the one a pick, a supersede and a reply name.
 * The record's `position` is its place among that file's questions (Q1 is
 * the file's first card), and `parsed.line` its prompt's line in the file.
 */
export interface InboxQuestionAttachment {
  /** The attachment's `att_` id on the same message. */
  id: string;
  /** The file's name, as the message's attachment record names it. */
  name: string;
  /** The question's key inside the file (what its card computes). */
  key: string;
}

/**
 * The stored question: one per question block of an agent's message.
 * Records written before Decisions were removed (2026-10) also carry
 * `decision_on_answer`, `decision_id`, `decision_recording` and
 * `decision_draft`; nothing reads them.
 */
export interface InboxQuestionRecord {
  /** `<message id>/<question key>`. */
  id: string;
  project_id: string;
  message_id: string;
  key: string;
  /**
   * The block's place among the message's blocks of its kind: questions are
   * numbered Q1, Q2… and action items (`kind: "action"`) A1, A2… separately.
   */
  position: number;
  /**
   * The question's kind, or `"action"` for an action item (an Inbox-only `:::action`
   * block: something only the person can go and do). Read it through
   * `readInboxQuestionKind`: a kind a reader does not know is not answerable.
   */
  kind: InboxQuestionKind;
  /** The question's prompt, or an action item's first line (what to do). */
  prompt: string;
  parsed: InboxQuestionFacts;
  stopped: string | null;
  holds_up: string[];
  asked_by_agent_id: string | null;
  answer: QuestionAnswer | null;
  revision: number;
  sent_revision: number;
  picked_by: InboxPicker | null;
  picked_at: string | null;
  sent_reply_id: string | null;
  /**
   * The agent superseded this question with a later message (send_message's
   * `supersedes`, or a `Replaces:` line in a newer block): it can no longer
   * be answered, and a pick saved on it is never sent. Absent or null while
   * it stands. Added for replaced questions: older records lack it.
   */
  superseded_by?: InboxSupersededBy | null;
  answered_in_reply?: InboxAnsweredInReply | null;
  /**
   * The person's Mark read closed this question unanswered: it reads as
   * `closed` with a skip for its answer. `previous`
   * is the question as it was (a saved pick included), which Undo puts back.
   * Absent or null while it stands. Added for Mark read: older records lack it.
   */
  set_aside?: InboxQuestionSetAside | null;
  /**
   * On an action item (`kind: "action"`): where to do it, the command to run, and
   * what the agent watches for. Absent on a question and on older records.
   */
  action?: InboxActionFacts | null;
  /**
   * On an action item: what came of it. The person's Done or Can't do it (`by:
   * "person"`), sent with their reply when `staged` (the window; approval
   * "inbox-action-items-in-reply"), else once the Undo window passes; then
   * `sent_revision === revision` and `sent_reply_id` names the reply. Or the
   * agent's own `done` (`by: "agent"`: it saw it happen; nothing is sent by
   * it), with the person's mark kept under `person` when it was waiting in
   * their draft (its note still goes with their Send). Null while the action
   * item is open, and after it is taken back.
   */
  action_result?: InboxActionResult | null;
  /**
   * A question asked inside a Markdown file the message attaches, not in its
   * body (issue #2828). Absent or null: a question of the body (every record
   * written before this field).
   */
  attachment?: InboxQuestionAttachment | null;
  /** The person's "Don't ask again" (`InboxDontAsk`). Absent or null: not ticked (every record written before it). */
  dont_ask?: InboxDontAsk | null;
  /** A coordinator's own question that stands for a worker's (`InboxStandIn`). Absent or null: an ordinary question. */
  stand_in?: InboxStandIn | null;
}

/**
 * A question in a coordinator's chat, asked in its own words in place of a worker's (docs/agent-guides/
 * inbox-coordinator.md): the person's answer goes to that worker's agent, and the two are answered as one.
 */
export interface InboxStandIn {
  /** The worker's question, `<message id>/<key>`, its thread, and the linked computer that thread is on. */
  question: string;
  thread_id: string;
  machine?: string;
  /**
   * The answer (this question's `revision`) that went to the worker: as the reply `reply` in its thread, or held for its
   * linked computer as the write `held`. `seen`: the worker's question was seen answered since. `skip`: a card's Skip,
   * which closes the question and wakes no one.
   */
  passed?: { revision: number; at: string; reply?: string; held?: string; skip?: true; seen?: true } | null;
  /** The worker's question ended some other way than through this card. */
  settled?: {
    state: "answered" | "replaced" | "closed";
    by?: "person" | "coordinator";
    at: string;
    /** Replaced or taken back there: the asking agent's name, and the few words it gave on why (`InboxSupersededBy.reason`). */
    closed_by?: string;
    reason?: string;
  } | null;
}

/**
 * A question's kind as the Inbox stores it: Plannotator's question kinds,
 * plus `"action"` for an action item (approval "inbox-next-actions").
 */
export type InboxQuestionKind = QuestionKind | "action";

/** The kinds this build knows, for `readInboxQuestionKind`. */
const INBOX_QUESTION_KINDS: readonly InboxQuestionKind[] = ["single", "multi", "text", "action"];

/**
 * A question record's kind, read fail-closed: a kind this build does not
 * know (a newer Inbox's) reads as `"unknown"`, which no reader may answer or
 * pick; draw it read-only.
 */
export function readInboxQuestionKind(value: unknown): InboxQuestionKind | "unknown" {
  return typeof value === "string" && (INBOX_QUESTION_KINDS as readonly string[]).includes(value) ? (value as InboxQuestionKind) : "unknown";
}

/** An action item: a question record of kind `"action"`. */
export function isInboxAction(question: { kind: unknown }): boolean {
  return readInboxQuestionKind(question.kind) === "action";
}

/** What an action item's block says besides what to do and why (`InboxQuestionRecord.action`). */
export interface InboxActionFacts {
  /** `Where:` in words (a place, or the link's name), or null. */
  where: string | null;
  /** `Where:`'s link, http(s) only, or null: the card's "Open" button. */
  where_url: string | null;
  /** `Run:`, a command for the person to copy, or null. */
  run: string | null;
  /** `Watching:`, what the agent watches to notice it done by itself, or null. */
  watching: string | null;
}

/** What came of an action item (`InboxQuestionRecord.action_result`). */
export interface InboxActionResult {
  /**
   * The person's mark: Done, Can't do it (with a reason), or Skip (they chose
   * not to do it; approval "action-item-skip", option A). A record stored
   * before Skip only ever holds "done" or "cant".
   */
  outcome: "done" | "cant" | "skip";
  /** The person's note with Done, or the reason with Can't do it; null for none (always for Skip). */
  note: string | null;
  at: string;
  by: "person" | "agent";
  /** With `by: "agent"`: the agent's message whose `done` named it. */
  message_id?: string | null;
  /**
   * The person's Done or Can't do it waits in their reply draft and goes with
   * their next Send, never on a timer (approval "inbox-action-items-in-reply").
   * Decision mode stages its marks too. Absent: marked through the timed path
   * (the phone door, an older window), sent once the Undo window passes.
   */
  staged?: boolean;
  /**
   * With `by: "agent"`: the person's staged mark the agent's `done` settled
   * (approval "inbox-action-items-in-reply", Q3). When it carries a note, the
   * note still goes with the person's next Send (`inboxActionInDraft`).
   */
  person?: { outcome: "done" | "cant" | "skip"; note: string | null; at: string } | null;
}

/** The person's mark on an action item (`InboxActionResult.outcome`). */
export type InboxActionOutcome = InboxActionResult["outcome"];

/**
 * An action item whose result waits in the person's reply draft (approval
 * "inbox-action-items-in-reply"): their staged Done or Can't do it, not sent;
 * or, once the agent saw it done itself, the note they wrote on it, not sent.
 * The Send carries it (`actions`), under "Action items you asked for".
 */
export function inboxActionInDraft(
  q: { kind: string; state: InboxQuestionState; action_result?: InboxActionResult | null; revision: number; sent_revision: number },
): boolean {
  const result = q.action_result;
  if (q.kind !== "action" || !result) return false;
  if (result.by === "person") return result.staged === true && q.state === "picked";
  const note = result.person?.note?.trim() ?? "";
  return note !== "" && q.state === "closed" && !(q.revision > 0 && q.sent_revision === q.revision);
}

/** The person's own mark on an action item in their draft or sent: their staged mark, or the one the agent's done settled. */
export function inboxActionPersonMark(result: InboxActionResult | null | undefined): { outcome: InboxActionOutcome; note: string | null; at: string } | null {
  if (!result) return null;
  if (result.by === "person") return { outcome: result.outcome, note: result.note, at: result.at };
  return result.person ?? null;
}

/** A question Mark read closed (`InboxQuestionRecord.set_aside`). */
export interface InboxQuestionSetAside {
  at: string;
  /**
   * The Mark read that closed it: the root's `person_read_seq` then. Undo
   * reopens only the questions its own Mark read closed (owner ruling
   * 2026-10-12); one an earlier Mark read closed stays closed. Absent on
   * records older than the ruling, which match by `at` (the Mark read's
   * `person_read_at`).
   */
  read_seq?: number;
  previous: Pick<InboxQuestionRecord, "answer" | "revision" | "sent_revision" | "picked_by" | "picked_at" | "action_result">;
}

/**
 * Derived, never stored. `superseded`: the agent replaced or withdrew the
 * question (`superseded_by`); it wins over `closed`, so a resolved thread's
 * card still says what replaced it. `closed`: the thread is archived, or the
 * person's Mark read closed the question (`set_aside_at`).
 */
export type InboxQuestionState = "open" | "picked" | "sent" | "closed" | "superseded" | "answered_in_reply";

/**
 * A question as the window and the agents read it: Workspaces' `Question`
 * exactly (`asked_by_checked_at` omitted, as Workspaces omits it outside its
 * two comment lists), plus the Inbox's `message_id`.
 */
export interface InboxQuestion extends InboxQuestionContract {
  key: string;
  position: number;
  /** `"action"` for an action item; read it with `readInboxQuestionKind` (fail-closed). */
  kind: InboxQuestionKind;
  prompt: string;
  context: string | null;
  choices: InboxQuestionChoice[];
  recommendation: string | null;
  suggested_text: string | null;
  stopped: string | null;
  holds_up: string[];
  asked_by_agent_id: string | null;
  orphaned: boolean;
  state: InboxQuestionState;
  answer: QuestionAnswer | null;
  revision: number;
  sent_revision: number;
  picked_by: InboxPicker | null;
  picked_at: string | null;
  sent_reply_id: string | null;
  message_id: string;
  /** What superseded it (`state: "superseded"`), or null. */
  superseded_by: InboxSupersededBy | null;
  answered_in_reply?: InboxAnsweredInReply | null;
  /**
   * When the person's Mark read closed it unanswered (`state: "closed"`,
   * answer a skip), or null. Absent from an older Inbox.
   */
  set_aside_at?: string | null;
  /** On an action item (`kind: "action"`): where, run and watching. Absent on a question and from an older Inbox. */
  action?: InboxActionFacts | null;
  /** On an action item: what came of it, or null while open. Absent on a question and from an older Inbox. */
  action_result?: InboxActionResult | null;
  /** A question inside an attached Markdown file (`InboxQuestionRecord.attachment`). Absent: a question of the body, or an older Inbox. */
  attachment?: InboxQuestionAttachment | null;
  /** The person's "Don't ask again" on this question (`InboxQuestionRecord.dont_ask`). Absent or null: not ticked. */
  dont_ask?: InboxDontAsk | null;
  /** `InboxQuestionRecord.stand_in`. Absent: an ordinary question, or an older Inbox. */
  stand_in?: InboxStandIn | null;
}

/**
 * "Don't ask again" on an answered question card: the person does not want to be asked this kind of question again.
 * `reply_id` is the person's reply (or note) that told the asking agent, null while the tick waits in the draft;
 * the agent's `add_rule` with that reply's id saves one rule, once. `rule` is the line added to the person's
 * "Rules for your agents" (by the agent, or written by the person), with the rule slots it went into, so Undo
 * takes it out of exactly those.
 */
export interface InboxDontAsk {
  at: string;
  reply_id: string | null;
  rule: { text: string; by: "agent" | "person"; at: string; slots: ("shared" | InboxPromptHost)[] } | null;
}

/**
 * Decision mode (approval "inbox-decision-mode"; on unless Settings →
 * Capabilities turns it off): one open or
 * picked question or action item, with what a card needs to be answered
 * without opening its thread. `GET /api/inbox/decisions` lists them; a
 * read-only projection over the store (no record of its own).
 */
export interface InboxDecision {
  /** One line for command approvals in the queue and its notices. Older Inboxes' excerpts may contain raw code. */
  command_preview?: string;
  /** `<message id>/<key>`. */
  id: string;
  /** The question as `GET /api/inbox/threads/:id` serves it (its `revision` is what a pick sends). */
  question: InboxQuestion;
  message: {
    id: string;
    created_at: string;
    author: InboxAuthor;
    /** The body's prose before its first block, cut to about 280 characters; null when there is none. */
    excerpt: string | null;
    repo?: InboxProjectRepo | null;
  };
  /**
   * Pictures and files the decision can show, as references only (bytes come
   * from the attachment and message-image routes): the message's captured
   * images whose `ref` the question names (its context, its choices), and the
   * message's attached files.
   */
  pictures: {
    inline: { attachment_id: string; ref: string; name: string; media_type: string | null; width: number | null; height: number | null }[];
    /** `paths` (additive): the file's real path, and the path it was named by when that was a link; a `Shows:` file is matched by them. */
    attachments: { attachment_id: string; name: string; kind: string; size: number; media_type: string | null; paths?: string[] }[];
  };
  /** `project.repo` (additive, the window's read): its git origin, as on a thread; refs in the card link into it. */
  thread: { id: string; subject: string | null; thread_name: string | null; project: { id: string; name: string; repo?: InboxProjectRepo | null }; section: InboxSectionId };
  /**
   * The agent session that asked: one reply per session per thread
   * (`key`: `s:<host>\u0000<session>`, or `m:<message id>` for a message with
   * no session, which is a reply of its own).
   */
  session: { key: string; host: string | null; session: string | null; name: string | null; wakes: boolean };
  /** The linked machine the thread lives on (`?machines=1`, inbox-decisions-merged.ts); absent for this Inbox's own. */
  machine?: string;
}

// The collapsed queue and its notices need no thread contents. An older linked computer's excerpt
// may contain the actual script, so never substitute it for the display line.
export function decisionQueueItem({ id, thread, command_preview }: InboxDecision) {
  return { id, thread: { id: thread.id }, ...(command_preview ? { command_preview } : {}) };
}

export interface InboxDecisionsModel {
  /** Snoozed workers included only for their coordinator disclosures. Keep them out of ordinary counts. */
  snoozed_workers?: string[];
  serverSession: string;
  cursor: number;
  /** In queue order: each session's decisions together, a thread at a time, the most blocked session first, Stopped first. */
  decisions: InboxDecision[];
  /**
   * Asked with `counts=1` and `thread=` (the window's read of the threads it draws): `decisions` holds those threads'
   * only, and this how many wait in every thread that has any, linked computers' included. Absent otherwise, and from
   * an older Inbox, which answers every decision.
   */
  counts?: Record<string, number>;
  /** A linked computer that is online did not answer in time: its part is what it last gave. Read again. */
  behind?: boolean;
}

/** Workspaces' `NotificationQuestionSummary`: a row's questions, summed. */
export interface InboxQuestionSummary {
  /** Open questions and action items together: an action item counts like a question for every list rule. */
  open: number;
  picked: number;
  stopped: boolean;
  holds_up: string[];
  prompt: string | null;
  /** How many of `open` are action items (`kind: "action"`): the row reads "1 action item". Absent from an older Inbox. */
  actions?: number;
  /** How many of `open` are files the agent asked to approve that wait: the row reads "1 file to approve". Absent: none. */
  approvals?: number;
  /**
   * Action items the person marked Done or Can't do it that wait in their
   * reply draft, the agent still stopped on them (approval
   * "inbox-action-items-in-reply", Q2): the row keeps its section by their
   * Stopped / Holds up (`stopped` and `holds_up` count them). Absent: none.
   */
  staged?: number;
}

export interface InboxMessageWire extends InboxMessage {
  /**
   * Omitted when the message asks no question (the Workspaces rule). The
   * server lists the message's action items (`kind: "action"`) here too, after its
   * questions; a reader that does not know `"action"` must not answer them.
   */
  questions?: InboxQuestion[];
  /**
   * Never sent by the server: the Inbox window moves a message's action items here
   * out of `questions` when it reads a thread (packages/inbox/actions.ts), so
   * nothing that picks and sends answers ever meets one.
   */
  actions?: InboxQuestion[];
  /**
   * The seq of the message's first line in the event log. Rides only on
   * `GET /api/inbox/threads/:id` (the window's thread), is never stored and
   * is not on the MCP tools: with the root's `person_seen_seq` it tells the
   * window which messages are new since the person's last look, read BEFORE
   * the window records the next look. Absent from an older Inbox.
   */
  seq?: number;
  /** A file of it waits for the person's approval, on `GET /api/inbox/threads/:id` only: it never opens folded. Absent from an older Inbox. */
  approval_waits?: true;
  /**
   * On a person's message, on `GET /api/inbox/threads/:id` only: the sessions whose Claude Code took it and never ran
   * it (not delivered, with Try again). Not while the thread's last message still waits for that session: that one's
   * line speaks for both. It never opens folded. Absent when none, and from an older Inbox.
   */
  no_turn?: string[];
  /** The same for the sessions whose connection took it and will never deliver it, under later messages: not delivered; it may move. */
  stuck?: string[];
  /**
   * On a person's reply, on `GET /api/inbox/threads/:id` only: how many of
   * the person's annotations (on attached files or a guided review's diffs)
   * that reply carried. Absent from an older Inbox.
   */
  sent_annotations?: number;
}

export interface InboxThreadSummary {
  thread_id: string;
  project_id: string;
  subject: string | null;
  author: InboxAuthor;
  created_at: string;
  last_at: string;
  last_author: InboxAuthor["kind"];
  message_count: number;
  resolved_at: string | null;
  questions: InboxQuestionSummary;
  /**
   * The last message is an agent's and the thread is open: it waits on the
   * person. The Inbox's own notes (`isInboxNote`) are read past, and it is
   * false while a Mark read stands (nothing waits on the person then).
   */
  waiting_on_person: boolean;
}

/**
 * The list's sections, in the approved order (Workspaces' inbox model). `tagged` ("Tagged you", the owner's ruling
 * for Spaces, 2026-11-25: fourth, after Waiting on you) is drawn only when a server sends it: the hosted Spaces
 * server, where one person tags another. This computer's Inbox has one person and never places a row there
 * (shared/inbox/list.ts `inboxSectionOf`).
 */
export type InboxSectionId = "stopped" | "holding" | "waiting" | "tagged" | "new" | "sent" | "quiet";

export const INBOX_SECTIONS: readonly { readonly id: InboxSectionId; readonly label: string }[] = [
  { id: "stopped", label: "Stopped on you" },
  { id: "holding", label: "Holding up work" },
  { id: "waiting", label: "Waiting on you" },
  { id: "tagged", label: "Tagged you" },
  { id: "new", label: "New since you looked" },
  // Sent waits on the agent, not on the person: below what is new to them.
  { id: "sent", label: "Sent" },
  { id: "quiet", label: "Quiet" },
];

/** The sections this computer's Inbox places rows in and sends, in order: every one but Tagged you (one person, no one to tag them). */
export const INBOX_LOCAL_SECTIONS: readonly { readonly id: Exclude<InboxSectionId, "tagged">; readonly label: string }[] = INBOX_SECTIONS.filter(
  (section): section is { readonly id: Exclude<InboxSectionId, "tagged">; readonly label: string } => section.id !== "tagged",
);

/** A section id this code does not know is a type error here; at run time (a newer server's id) it waits on no one. */
function unknownSection(id: never): false {
  void id;
  return false;
}

/**
 * The sections whose rows wait on the person: Stopped, Holding up work, Waiting on you, and Tagged you (the owner's
 * decision, 2026-11-25: "A · It counts"; a thread where someone tagged you counts like one waiting on you). Every
 * count and rule of what waits on the person reads this: the sidebar's Inbox, project, machine and tag counts, the
 * phone's badge, Mark read, the Agents view, the board, a pinned row's calm.
 */
export function inboxSectionWaitsOnPerson(id: InboxSectionId): boolean {
  switch (id) {
    case "stopped":
    case "holding":
    case "waiting":
    case "tagged":
      return true;
    case "new":
    case "sent":
    case "quiet":
      return false;
    default:
      return unknownSection(id);
  }
}

/** A list group (a section, Snoozed, Archived, or none) whose rows wait on the person (`inboxSectionWaitsOnPerson`). */
export function inboxGroupWaitsOnPerson(id: string | null | undefined): boolean {
  const section = INBOX_SECTIONS.find((s) => s.id === id);
  return section ? inboxSectionWaitsOnPerson(section.id) : false;
}

/** How far back the list's "Recent activity" view reaches (`acted_at`), in hours. */
export const INBOX_RECENT_ACTIVITY_HOURS = 8;
/** How long acted.json keeps a time: longer than the view shows, so the view's reach can change without losing the record. */
export const INBOX_ACTED_KEPT_DAYS = 30;

/** `InboxListRow.last_sent` (core inbox-last-sent.ts): when the person last sent something in the thread, and its line. */
export interface InboxRowLastSent {
  at: string;
  text: string;
}

/**
 * One row of the list: a thread (owner ruling 2026-10-07, "a row is a
 * thread"), with its project as a label and a filter, placed in its section.
 */
/**
 * The limit of the plan a thread's agent runs on (`InboxListRow.plan_limit`). `near`: it passed a mark. `waiting`: the
 * agent stopped on it. `went_on`: there was room again and it went on by itself.
 */
export interface InboxPlanLimit {
  state: "near" | "waiting" | "went_on";
  plan: "codex" | "claude";
  /** `InboxAccount.login`. Null: not known. */
  login: string | null;
  /** The login's on boat, not one of this computer's. */
  boat?: true;
  window: "five_hour" | "week" | "other" | null;
  /** It limits one model family alone. Absent: every model. */
  model?: string;
  used_percent: number | null;
  /** `near`: the mark it passed. */
  mark?: 80 | 95;
  /** When there is room again by time. Null: not known. */
  back_at: string | null;
  /** When this state began. */
  at: string;
  /** `went_on`: what gave the room. */
  by?: "reset" | "time" | "unknown";
  /** `went_on`: one value for all threads that went on together. */
  wave?: string;
}

export interface InboxListRow extends InboxThreadSummary {
  /** The limit its agent's plan is near or waits for. Absent: none known. Additive. */
  plan_limit?: InboxPlanLimit;
  project: { id: string; name: string };
  /**
   * The machine whose Inbox owns the thread (its stable `ibx_` id), on rows of
   * the merged view only (`GET /api/inbox/threads?machines=1`; linked
   * machines, packages/server/inbox-machines.ts). Absent on this Inbox's own list.
   */
  machine?: string;
  /** The thread's name (send_message's `thread`), or null for an unnamed thread. */
  thread_name: string | null;
  /**
   * The row's grey line (approval "inbox-row-latest-preview"): the thread's latest message as plain text, cut near
   * `INBOX_ROW_PREVIEW_MAX` characters (core inbox-row-preview.ts): the newest unread agent message while one is
   * unread, else the newest message, the person's own reply as "You: …". Null when there is nothing to show: an
   * unnamed thread whose latest message is its first (its title already says it), or a message with no words. Only
   * on the list model the window and the phone read (an agent's list row never carries it). Absent from an older
   * Inbox: the window then shows the subject under a named thread, as before.
   */
  latest_preview?: string | null;
  /**
   * The first line a shortened subject ("…") was made from, cut near `INBOX_ROW_SUBJECT_LINE_MAX`: what the row shows.
   * Only on a thread the person started and nobody named; absent when the subject is whole, and from an older Inbox.
   */
  subject_line?: string;
  /** Length in UTF-16 code units of a command at the start of latest_preview. Absent for ordinary messages. */
  latest_command?: number;
  section: InboxSectionId;
  /**
   * Ship it (core inbox-ship-it.ts): the root's record, on the window's and the phone's rows only. While it ships the
   * row sits in Quiet (an agent stopped or held on the person stays where it is); stuck, in Waiting on you. Absent
   * otherwise, and from an older Inbox.
   */
  ship_it?: InboxShipIt | null;
  /**
   * The session this thread would reach has ended, as the thread's own note and the delivery line know it (only a
   * host that can tell: a waking connection, not heard from past the grace). Never in Quiet. Absent otherwise.
   */
  session_ended?: boolean;
  /**
   * Moves when a decision of the thread moves, in anything its card shows; "" when none waits. A window reads
   * `/decisions` again only for this. Absent with no question, and from an older Inbox.
   */
  decide_key?: string;
  /**
   * Waiting on the person or new to them: drawn bold. Not for a row in New only
   * for the person's own unsent words or comments (`unsent`).
   */
  unread: boolean;
  /** No question is open, some are picked and not sent: it waits only for Send. */
  answered_not_sent: boolean;
  /**
   * What the person has not sent in this thread yet (approval "inbox-reply-drafts"):
   * words typed in the reply box (`reply_at`, when they were last saved; null
   * when none), picks saved and not sent, and comments (on attached files, the
   * guided review or the messages) waiting for a Send. Null when nothing is
   * unsent. A thread holding any of it never sits in Quiet unless it is
   * archived. Additive: absent from an older Inbox.
   */
  unsent?: InboxRowUnsent | null;
  /** When the oldest open question was asked, or null when none is open. */
  waiting_since: string | null;
  /**
   * When the person pinned the thread to the sidebar (approval
   * "inbox-pinned-threads"), or null. Only on the list model the window and
   * the phone read (`GET /api/inbox/threads`), never on anything an agent
   * reads. Additive: absent from an older Inbox.
   */
  pinned_at?: string | null;
  /**
   * When the person last did something in the thread (approval "inbox-recent-activity-filter"; the rule is shared's
   * inbox/acted.ts): sent something, picked, marked an action item, commented, saved a draft, played a film, or opened
   * it. The list filter's "Recent activity" keeps and sorts by it. Like `pinned_at`, only on the list model the window
   * and the phone read, never on anything an agent reads; absent when the person has done nothing there (or from an
   * older Inbox).
   */
  acted_at?: string;
  /**
   * The person's latest send in the thread (core inbox-last-sent.ts: their reply or New message, never the Inbox's
   * notes, an action item's report, a run divider or a reaction): when, and its line. The list's Last sent
   * view sorts by it and shows it. Like `acted_at`, only on the list model the window and the phone read, never on
   * anything an agent reads; absent when the person never sent anything there (or from an older Inbox).
   */
  last_sent?: InboxRowLastSent;
  /**
   * The live tags the thread is in (approval "inbox-thread-tags"), `ini_` ids, oldest tag first; absent when none.
   * Like `pinned_at`, only on the list model the window and the phone read, never on anything an agent reads.
   */
  tags?: string[];
  /**
   * The thread is snoozed (approval "inbox-snooze"; the rules are core's
   * inbox-snooze.ts), or null. Like `pinned_at`, only on the list model the
   * window and the phone read, never on anything an agent reads. Additive:
   * absent from an older Inbox.
   */
  snoozed?: InboxRowSnooze | null;
  /**
   * A mark an Inbox before 0.29.54 still sends; core's inbox-priority.ts drops it. Null on every row of this one: a
   * window or phone before 0.29.54 offers nothing of Priority on a row without the key.
   */
  priority?: InboxRowPriority | null;
  /** It has a place in the Priority ranking (`InboxRankedThread`). */
  ranked?: true;
  /**
   * The thread came back from a snooze at this time and has not been read
   * since: the row's small clock. Only on the list model, like `snoozed`.
   */
  snooze_back?: string | null;
  /**
   * A checklist in this thread has a step waiting on the person (approval
   * "inbox-checklist-spinners-2026-11-07", the calm row): the row's still
   * amber pause. Only while the person's Checklist switch is on, and only on
   * the list model the window and the phone read, never on anything an agent
   * reads. Absent otherwise, and from an older Inbox.
   */
  steps_waiting?: true;
  /** The thread's latest checklist while steps are left (a dropped one not counted): a row's "3 of 7". Absent when done, with the switch off, and from an older Inbox. */
  steps_count?: { done: number; total: number };
  /**
   * The thread's PRs (approval "inbox-pr-binding"): how many, and the one the
   * row's mark shows with its last known state. Only on this Inbox's own rows
   * of the list model the window reads; absent when the thread has none, and
   * from an older Inbox.
   */
  pulls?: InboxThreadPullsSummary;
  /**
   * Grid (approval "inbox-agent-grid"): the person's last look at this thread's line on Grid, kept on the thread's
   * own machine (server inbox-grid-seen.ts), so a look on a phone or a linked computer counts everywhere. `through`:
   * the line's last landing or drop (ms, that machine's clock) the look showed; `at`: when the look was (ms). Absent
   * until a line of it was shown, and from an older Inbox.
   */
  grid_seen?: { through: number; at: number };
  /**
   * Grid: the person hid this thread's line (server inbox-grid-hidden.ts), kept on the thread's own machine, so a hide
   * on a phone or a linked computer hides it everywhere. New messages do not bring it back; only Unhide does. The
   * thread stays in the Inbox as before. Absent when not hidden, and from an older Inbox.
   */
  grid_hidden?: true;
  /**
   * The thread's checklist as Grid reads it (approval "inbox-agent-grid": "checklist steps may show"): the latest
   * list's steps done and counted (a dropped step not counted), the step in progress, and when a step last changed.
   * Only while that machine's Checklist switch is on; a linked machine's rows carry their own. Absent otherwise.
   */
  steps_progress?: { done: number; total: number; doing: string | null; at: string };
  /** Nudge (approval "inbox-agent-grid", round 4; Grid's and the list's picks'), on every list read: `InboxGridNudgeRow`. */
  grid_nudge?: InboxGridNudgeRow;
  /**
   * The thread's open PRs that are not hidden (keys; the server's inbox-pull-hidden.ts): the row menu's and the picks'
   * "Hide pull request". Only on this Inbox's own rows of the list the window and the phone read; absent when none.
   * A thread whose open PRs are all hidden is left out of that list (it stays in search and in Reviews' Hidden).
   */
  hide_pulls?: string[];
  /**
   * The thread's work ended (core inbox-done.ts): every PR merged or closed, or every checklist step done;
   * how and when, or when the person moved it to Done. The window draws it in the Done list (`inboxRowInDone`). Only on
   * the list model the window and the phone read; absent otherwise, and from an older Inbox.
   */
  done?: InboxRowDone;

  /**
   * Agent messages after the person's last look (a reply of theirs counts as
   * a look; the Inbox's own notes, `isInboxNote`, do not).
   */
  unseen: number;
  /**
   * The person's reply is the last message, the Inbox's own notes read past:
   * when, and when the agent read it (null until it has).
   */
  sent: {
    at: string;
    checked_at: string | null;
    /**
     * It goes to a session whose connection delivers it as a turn by itself
     * (the asking message came through a waking connection, or the person
     * addressed it to a live session): "Queued for <agent>", not "Saved for".
     * Absent from an older Inbox.
     */
    wakes?: boolean;
    /**
     * Settled by a read of another agent than the one it was for: that agent's host ("Read by Claude Code, 6:25 PM").
     * Absent otherwise, and on a thread from before this was recorded.
     */
    read_by?: string;
    /**
     * When the reply tags agents (`InboxMessage.tags`): every session it goes
     * to, the owner first, each with its own delivery ("1 of 3 delivered").
     * `checked_at` is then set once every recipient a connection wakes has
     * it. Absent otherwise and from an older Inbox.
     */
    recipients?: InboxSentRecipient[];
  } | null;
  /**
   * When more than one agent session is in the thread (it wrote there or the
   * person tagged it): all of them, the thread's first agent first, for the
   * overlapping marks. Absent with one session and from an older Inbox, except in a thread a script's post started
   * (`inboxSessionlessSend`, no session of its own): there one session is listed too, so the row draws the session
   * that took it over, not the script.
   */
  participants?: InboxParticipant[];
  /**
   * When the latest agent message arrived (`last_at` also moves on the
   * person's messages and the Inbox's notes). The window's held list counts
   * agent activity by it. Absent from an older Inbox.
   */
  last_agent_at?: string | null;
  /**
   * Who wrote the latest agent message, when more than one agent is in the thread (`participants`): the window's
   * held line names the agent that wrote ("Codex replied in …"). Absent with one agent (that is the row's own agent),
   * unless its name is not its host's (`inboxRuntimeNamed`: "Oh My Pi" on a `pi` session), and from an older Inbox.
   * `session`: which of them, for the row's agents panel (window RowAgents.tsx); absent from an Inbox before 0.29.61.
   */
  last_agent?: { host: string | null; name?: string | null; session?: string };
  /** A message in the thread carries a guided review: the row's "Guided review" mark. */
  guide: boolean;
  /** The thread's latest guide is a walkthrough: the same mark says Walkthrough. */
  guide_walkthrough?: boolean;
  /**
   * The thread's latest guided review (an agent's message with `guide`: plain, review or walkthrough) has no answer
   * from the person: no reply or verdict after it, no Mark read after it, and the archive did not close it. It keeps
   * the row in New, not bold and counted nowhere, where it would otherwise be Quiet (shared/inbox/list.ts
   * `inboxSectionOf`), and Mark read is offered on it there (`guideHeldInNew` below). Absent
   * otherwise, and from an older Inbox.
   */
  guide_unanswered?: true;
  /**
   * An agent's `:::plan` waits on the person (core `inboxPlanWaiting`: the newest plan, not started or sent back,
   * no reply since): the row sits in Waiting on you as an open question would. Absent otherwise, and from an older Inbox.
   */
  plan_waiting?: true;
  /**
   * On a thread the person started (`started_by_person`): the agent session
   * it is addressed to now (the root's `to`, which "Send to another session"
   * may change), so the row draws that agent's mark and "To <agent>". Absent
   * on every other thread and from an older Inbox.
   */
  addressee?: InboxAddressee | null;
  /**
   * On a launched thread (the window's list only): the one muted word after
   * the agent's mark ("Starting", "Working"). Absent otherwise and from an
   * older Inbox.
   */
  run?: "starting" | "working" | "cloning" | null;
  /**
   * On a launched thread whose agent is at rest but still waits on background work it started (a background shell,
   * a Monitor, a background agent): the oldest such job, as the agent itself names it, and how many more. Only from
   * the agent's own record (inbox-waiting-jobs.ts), never guessed; gone the moment the job ends or a turn starts.
   * Absent otherwise, for an agent that can't tell (Pi), and from an older Inbox.
   */
  waiting_on?: InboxWaitingOn;
  /**
   * A routine's run is going in this thread (inbox-launch.ts `decorate`): the row is in New at least while it goes
   * (shared/inbox/list.ts `inboxSectionWhileRoutineRuns`), and a window brings it into its held list at once
   * (packages/inbox/held.ts `routineRunsEnter`). It counts nothing and notifies nothing. Absent otherwise and from an older Inbox.
   */
  scheduled_running?: true;
  /** Super Thread metadata for rows surfaced by an event-triggered or unified Super Thread (inbox-super-types.ts). */
  super?: InboxListRowSuper;
  /** The thread has a swarm, on or turned off (inbox-swarm-types.ts): the list filter's Swarm threads. Absent otherwise and from an older Inbox. */
  swarm?: true;
  /**
   * The window's own drawing (approval "inbox-multi-select"): the thread is in a Combine still waiting for its new
   * thread, so the row says "Combining…". No server sends it.
   */
  combining?: true;
  /**
   * When the person marked the thread read (Mark read), while it still holds:
   * no message but a set-aside note since. The row is Quiet. Null otherwise.
   * Absent from an older Inbox.
   */
  read_at?: string | null;
  /**
   * The person's 👍 on the latest agent message, while the Mark read it made
   * still holds (the row writes no word for it: the owner, 2026-12-16). Null
   * otherwise. Absent from an older Inbox.
   */
  ack?: { label: string; at: string } | null;
  /**
   * The thread is archived (resolved) and an agent wrote in it after the
   * archive line (a reply_to reply). Those later messages behave as an open
   * thread's (their questions live and answerable, a reply goes to them);
   * the thread stays resolved until the person acts. Derived from the log,
   * never stored. Absent from an older Inbox.
   */
  agent_after_archive?: boolean;
  /**
   * `agent_after_archive`, and something there still waits: an agent
   * message after the archive the person has not looked at, a live question
   * open or picked, or the person's reply after the archive the agent has not
   * read (not once a Mark read made after it stands: Mark read sends a
   * came-back thread back to the archive). The thread is back in the list,
   * placed as an open thread would be; once handled it returns to the archive
   * on its own. Derived. Absent from an older Inbox.
   */
  back_from_archive?: boolean;
  /**
   * The thread's last message (the Inbox's notes read past) is the person's
   * Re-ask note: the row sits in Sent until the agent asks again (owner's
   * rule, approval "inbox-reask"). Absent from an older Inbox.
   */
  reask_pending?: boolean;
  /**
   * Where the person's latest sent item in the thread is (approval
   * "inbox-row-delivery", "Ticks"): their reply or message when it is the
   * thread's last message (the Inbox's notes read past), else a 👍 Looks good
   * on the latest agent message once the Inbox sent it through. Computed with
   * the rule the thread's delivery line uses (`inboxDeliveryState`) from the
   * live sessions, so a row and its thread agree. Null when there is none (an
   * agent wrote last, a 👍 not sent). Absent from an older Inbox.
   */
  delivery?: InboxRowDelivery | null;
  /**
   * What the row's Stopped / Holds up badge holds (approval "inbox-row-badges",
   * hover card A): each open question or action item that stops the agent or
   * holds something up, in thread order, at most `INBOX_ROW_WAITS_MAX`, its
   * words capped (`INBOX_ROW_WAIT_TEXT_MAX`, `INBOX_ROW_WAIT_HOLDS_MAX`). Absent
   * when none does, and from an older Inbox (the card then lists
   * `questions.holds_up`). The window's list only: agents' rows never carry it.
   */
  waits?: InboxRowWait[];
  /**
   * Send later (core inbox-later.ts): a New message the person scheduled, listed as a row until its time. `thread_id`
   * is the record's `ltr_` id and no thread exists yet; the row's line is `inboxLaterLine` read in the reader's zone.
   * Only on the list model the window, the phone and a linked computer's window read. Absent on every real thread.
   */
  later?: InboxListRowLater;
}

/** `InboxListRow.later`: the scheduled New message the row stands for. */
export interface InboxListRowLater {
  id: string;
  send_at: string;
  state: "waiting" | "sending" | "failed";
  failed?: { reason: string; code: string; at: string };
  needs_ok?: true;
}

/** One question behind a row's badge (`InboxListRow.waits`). */
export interface InboxRowWait {
  message_id: string;
  key: string;
  /** Its place among its message's blocks of its kind: Q1 is 0 (A1 for an action item, `key` starts `a-`). */
  position: number;
  prompt: string;
  /** Its `Stopped:` line, or null. */
  stopped: string | null;
  /** Its `Holds up:` entries. */
  holds_up: string[];
}

/** At most this many questions on a row's `waits`. */
export const INBOX_ROW_WAITS_MAX = 8;
/** A wait's prompt and `Stopped:` line are cut to this many characters ("…"). */
export const INBOX_ROW_WAIT_TEXT_MAX = 200;
/** At most this many `Holds up:` entries per wait, each cut to `INBOX_ROW_WAIT_ENTRY_MAX`. */
export const INBOX_ROW_WAIT_HOLDS_MAX = 8;
export const INBOX_ROW_WAIT_ENTRY_MAX = 120;

/**
 * A group the list draws: a section, or the Snoozed band
 * under Quiet (`INBOX_SNOOZED_BAND`), or the Done list (`INBOX_DONE_BAND`). The server places no row in any of
 * them: the window draws them from the row. The window's Archived group under them all (approval
 * "inbox-archived-group") reads its own rows, never the list's. `landed`: a curated super thread's "Landed as they are". `waits`: under Priority, what waits on the person and is not in it.
 */
export type InboxListGroupId = InboxSectionId | "snoozed" | "shipping" | "done" | "archived" | "landed" | "waits";

/**
 * A list of groups that names every section: one that misses a section (a new id) is a type error naming it, so no
 * order list can leave a section out by accident. Returns the list as given.
 */
export function inboxEverySection<const L extends readonly InboxListGroupId[]>(
  list: L & ([Exclude<InboxSectionId, L[number]>] extends [never] ? unknown : { readonly missingSection: Exclude<InboxSectionId, L[number]> }),
): L {
  return list;
}

/** `InboxListRow.priority` as an Inbox before 0.29.54 sends it. */
export interface InboxRowPriority {
  person: boolean;
  at: string;
  ask: null;
}

/** A mark (`threads`) or a cleared ranking (`off`), one per thread, kept in `inbox/priority.json` outside the event log. */
export interface InboxPriorityEntry {
  thread_id: string;
  at: string;
  /** A mark an agent made by command: who. */
  by?: InboxLineBy;
  /** The person's own mark. */
  by_person?: true;
}

/**
 * What the priority route answers, and what its Undo writes back: when the person added the thread to Priority (`at`)
 * and when they took it out (`off_at`), as they were before the write; null: they did not.
 */
export interface InboxPriorityBefore {
  at: string | null;
  off_at: string | null;
}

export const INBOX_PRIORITY_URGENCIES = ["urgent", "high", "medium", "low"] as const;
export type InboxPriorityUrgency = (typeof INBOX_PRIORITY_URGENCIES)[number];

/** What an agent says when it puts a thread in the Priority ranking (docs/agent-guides/inbox-messages.md). */
export interface InboxPriorityItemInput {
  why?: string;
  urgency?: InboxPriorityUrgency;
  /** Threads (`msg_…`), decisions (`<message id>/<key>`), agents or pieces of work, by id or name. */
  blocks?: string[];
  blocked_by?: string[];
}

/** An agent's item in the Priority ranking, one per thread, kept on the thread's own computer. */
export interface InboxPriorityItem {
  thread_id: string;
  at: string;
  why: string;
  urgency: InboxPriorityUrgency;
  blocks: string[];
  blocked_by: string[];
  /** What it waits for: open questions (`<message id>/<key>`), or the agent's message when it asked none. */
  waits: string[];
  /** Who wrote it last. */
  by?: InboxLineBy;
  /** The session that put it here, once another re-ranked it: only that one takes it back. */
  owner?: string;
}

/** One place in the ranked list. `why` and `urgency` are null on a thread only the person added, and on a mark from a computer before 0.29.54. */
export interface InboxRankedThread {
  thread_id: string;
  name: string;
  project: string;
  since: string;
  why: string | null;
  urgency: InboxPriorityUrgency | null;
  blocks: string[];
  blocked_by: string[];
  by?: InboxLineBy;
  /** When the person added it. */
  added?: string;
}

export interface InboxListSection {
  id: InboxListGroupId;
  label: string;
  threads: InboxListRow[];
}

/** Something in the thread waits on the person: a question, or news they have not looked at. */
export function inboxRowWaitsOnPerson(row: Pick<InboxListRow, "section" | "unseen" | "answered_not_sent">): boolean {
  return inboxSectionWaitsOnPerson(row.section) || (row.section === "new" && (row.unseen > 0 || row.answered_not_sent));
}

/**
 * Mark read is offered on the thread (the list row's hover action, and each
 * thread a project's "Mark all as read" takes): something waits on the
 * person, and the thread is open or came back from the archive (Mark read
 * sends a came-back thread back to the archive). Never on a thread whose Mark
 * read still stands: unsent work can keep it in New ("inbox-reply-drafts"),
 * and marking it again then undoing would drop the earlier Mark read. A
 * standing Mark read that Mark unread took the look back from (`unseen`) does
 * take it: the store only gives the look back, and writes no new Mark read.
 */
export function inboxRowOffersMarkRead(
  row: Pick<InboxListRow, "section" | "unseen" | "answered_not_sent" | "resolved_at" | "back_from_archive"> & { read_at?: string | null },
): boolean {
  return (row.resolved_at === null || row.back_from_archive === true) && ((row.read_at ?? null) === null || row.unseen > 0) && inboxRowWaitsOnPerson(row);
}

/**
 * A thread the server keeps in New for a guided review the person has not answered (`guide_unanswered`, shared/inbox/
 * list.ts `inboxSectionOf`): not bold and counted nowhere, so `inboxRowWaitsOnPerson` leaves it out, but Mark read is
 * offered on it (the row menu, `E`, a phone's ⋯ sheet, and every Mark all as read: the list's, a group's and a
 * project's), as on a seen update held in New, and writes: it sends the thread to Quiet. Not an archived one, nor one
 * whose Mark read stands.
 */
export function guideHeldInNew(
  row: Pick<InboxListRow, "section" | "unseen" | "resolved_at" | "guide_unanswered"> & { read_at?: string | null },
): boolean {
  return row.guide_unanswered === true && row.section === "new" && row.unseen === 0 && row.resolved_at === null && (row.read_at ?? null) === null;
}

export interface InboxThread {
  thread_id: string;
  /**
   * `repo` rides only on `GET /api/inbox/threads/:id` and is never stored:
   * the project's `origin`, or null for a folder without one or until the
   * Inbox has resolved it. Absent from an older Inbox.
   * `repo_known` (additive, same read): the Inbox has resolved it, so a null
   * `repo` means the folder has no `origin`, not "not known yet". Absent
   * until then, and from an older Inbox (the window then reads the thread
   * again on each of its records, as before).
   */
  project: InboxProject & { repo?: InboxProjectRepo | null; repo_known?: true; root_shown?: string };
  /** The window's read only: the repo of its project, or of a project a message was written from, is not known yet (its folder has not answered). */
  repos_pending?: true;
  subject: string | null;
  /** The thread's name, or null for an unnamed thread. */
  thread_name: string | null;
  resolved_at: string | null;
  /** The window's read only: the Inbox the launched agent runs on can bring its window (Terminal, or Rex's app) to the front. */
  agent_opens?: true;
  /** The window's read only, with Swarm on (config `experimental.swarm`): the thread's swarm (inbox-swarm-types.ts). */
  swarm?: InboxThreadSwarm;
  /**
   * The window's read only (`GET /api/inbox/threads/:id`): the seq of the
   * archive line of a resolved thread, null for an open one. A message whose
   * `seq` is after it arrived after the archive and behaves as an open
   * thread's. Absent from an older Inbox and from the MCP tools.
   */
  archive_seq?: number | null;
  /**
   * The window's read only: every pull request the person handed to this thread is a teammate's (Pull requests'
   * Hand to an agent; the Inbox's own pull list said so when the owner was kept). Its reviews take no verdict:
   * the owner's direction, "a teammate's PR shows its diff with no verdict". Absent otherwise.
   */
  pull_theirs?: true;
  /** A New review on local changes started this thread: its first message is the box's words, not the person's own. */
  review_started?: true;
  /**
   * The window's read only: the pull requests the person handed to this thread (their list keys). With Code review on,
   * its review can be posted to one of them on GitHub/GitLab (`POST /api/inbox/pulls/review`). Absent when none.
   */
  pull_keys?: string[];
  /** The window's read only: an agent once added the thread to Priority by command (`InboxPriorityEntry.by`), and when. */
  priority_by?: { at: string; by: InboxLineBy };
  /** Opt-in first read only. Root at [0], then the suffix starting at zero-based
   * `start` in the full `total` messages. `gap` lets a background read keep
   * the same omission. A plain read restores the entire history. */
  message_window?: { start: number; total: number; gap?: string };
  /**
   * The window's read only, with the experimental switch `coordinator` on: the thread is a live coordinator's chat, so the
   * window draws it once the coordinators' record is in (coordinator/chatReady.ts). Absent otherwise and from an older Inbox.
   */
  coordinator_chat?: true;
  messages: InboxMessageWire[];
}

// ─────────────────────────────── Lines ───────────────────────────────

/**
 * `card`: a Board card (approval "inbox-board"); `steps`: one agent session's
 * steps in a thread (approval "inbox-thread-steps"); `initiative`: a Board
 * initiative (approval "board-initiatives"); `thread_pull`: one PR on one
 * thread (approval "inbox-pr-binding"); `scheduled`: a routine
 * (inbox-scheduled-types.ts). A reader that does not know a kind
 * skips its lines.
 */
export type InboxRecordKind = "project" | "message" | "question" | "annotation" | "card" | "steps" | "initiative" | "thread_pull" | "scheduled" | "swarm" | "artifact_mark";

/**
 * The agent that wrote a line for the person, from a command (`plannotator inbox projects rename`): its host, session
 * and name as it said them, and the computer the Inbox knows it ran on (`paired`: a paired cloud agent, on none of
 * them). Kept on the line only; nothing reads it back yet.
 */
export interface InboxLineBy {
  host?: string;
  session?: string;
  name?: string;
  computer?: string;
  paired?: true;
  /** A command from a shell no agent marks and no person types in (no terminal on its input): who ran it is not known. */
  terminal?: true;
}

/** One line of the store: a full snapshot of one record. */
export type InboxLine =
  | { v: 1; seq: number; at: string; kind: "project"; id: string; record: InboxProject; by?: InboxLineBy }
  | { v: 1; seq: number; at: string; kind: "message"; id: string; record: InboxMessage }
  | { v: 1; seq: number; at: string; kind: "question"; id: string; record: InboxQuestionRecord }
  | { v: 1; seq: number; at: string; kind: "annotation"; id: string; record: InboxAnnotationRecord }
  | { v: 1; seq: number; at: string; kind: "card"; id: string; record: InboxCard }
  | { v: 1; seq: number; at: string; kind: "steps"; id: string; record: InboxSteps }
  | { v: 1; seq: number; at: string; kind: "initiative"; id: string; record: InboxInitiative }
  | { v: 1; seq: number; at: string; kind: "thread_pull"; id: string; record: InboxThreadPull }
  | { v: 1; seq: number; at: string; kind: "scheduled"; id: string; record: InboxScheduledThread }
  | { v: 1; seq: number; at: string; kind: "swarm"; id: string; record: InboxSwarmRecord }
  | { v: 1; seq: number; at: string; kind: "artifact_mark"; id: string; record: import("./inbox-artifact-marks").InboxArtifactMarkRecord };

// ─────────────────────────────── Health ───────────────────────────────

export const INBOX_APP_ID = "plannotator-inbox";

export interface InboxHealth {
  ok: true;
  app: typeof INBOX_APP_ID;
  /** The running binary's version, or `dev` for a source run. */
  version: string;
  serverSession: string;
  pid: number;
  /**
   * The sidebar's update button (packages/server/inbox-updates.ts), or null.
   * `available` and `version` keep the older `{ available, version }` shape.
   */
  update: InboxUpdate | null;
  /** Whether a notification can reach the person now (additive; absent from an older Inbox). */
  notify_reach?: InboxNotifyReach;
  /**
   * Event streams open now, the windows' and the phone door's (additive). The
   * Inbox tabs of one browser origin share one stream (packages/inbox/sharedEvents.ts).
   */
  event_streams?: number;
  /**
   * This Inbox honours the peek mark on a read_thread list
   * (`INBOX_PEEK_META_KEY`): no project made for a folder it does not know,
   * the rows not counted as read (additive). A connection reads the session's
   * threads only from an Inbox that says so; an older one would make a
   * project for every folder that compacts or resumes.
   */
  peek?: true;
  /** This Inbox's stable id, which linked machines key on (additive; packages/server/inbox-links.ts). */
  inbox_id?: string;
  /** The earlier runs of this Inbox's data folder, newest first (additive; packages/shared/inbox/registry.ts `inboxSessionLineage`). */
  follows?: string[];
  /** The machine-link protocol this Inbox speaks (additive; absent: it cannot link). */
  machine_links?: number;
  /** Additive: this Inbox's door takes `update`, so a linked machine can update it. */
  machine_update?: number;
  /** Additive: the install script owns this copy, so it can update itself. */
  self_update?: boolean;
  /** Additive: a linked machine's Update ended with no error and no new binary: the version it was for. */
  update_no_change?: string | null;
  /** Remote launch: 1 while a linked machine may start agents here, 0 while launch is off. Absent from an older Inbox. */
  launch_from_machines?: number;
  /**
   * The store takes a Delete on an agent message's words (`type` "DELETION", approval "inbox-toolbar-delete"; 1).
   * Absent from an older Inbox, whose store refuses one (422): a linked machine's window says it needs an update.
   */
  message_deletions?: number;
  /**
   * The page honours `--pn-window-controls-width` and `-height` on `:root`, for
   * a desktop host that draws the window's buttons over it, and from 2 names
   * the line they go on in `--pn-window-controls-center-y` (additive; absent
   * from an older Inbox).
   */
  window_controls?: number;
  /**
   * The Inbox's own timers and named sections over the last few minutes (additive; packages/server/inbox-perf.ts
   * `inboxTimerStats`): how often each ran, their total and longest run in ms, the costliest first. Names only. Only
   * for a read that asks (`?timers=1`), never through a phone's or a linked machine's door.
   */
  timers?: { name: string; runs: number; ms: number; max_ms: number }[];
}

/** What an Inbox window reports about its browser's notification permission for its own origin. */
export type InboxWindowPermission = 'granted' | 'default' | 'denied' | 'unsupported' | 'unknown';

/**
 * Whether a browser notification can reach the person now
 * (packages/server/inbox-windows.ts): notifications come from an open Inbox
 * tab, so with none open, or none the browser lets notify, nothing reaches
 * them. `windows`: Inbox tabs holding an event stream; `allowed`: those whose
 * browser reported `granted`; `allowed_origins`: their addresses.
 */
export interface InboxNotifyReach {
  /** The Settings switch (config.json `inboxNotifications.enabled`). */
  enabled: boolean;
  windows: number;
  allowed: number;
  allowed_origins: string[];
}

/** The Inbox's update control: what the button says and does. */
export interface InboxUpdate {
  available: true;
  /**
   * `available`: a newer release exists, nothing installed yet. `updating`:
   * the install script runs. `ready`: a different binary is on disk (restart
   * to update). `failed`: an install the person started exited non-zero.
   */
  state: "available" | "updating" | "ready" | "failed";
  /** The version the button names. */
  version: string;
  /** The version this Inbox runs. */
  current: string;
  /** `script`: Update now runs the install script. `copy`: the binary is not the script's; the dialog shows the command. */
  action: "script" | "copy";
  releaseUrl: string;
  publishedAt?: string;
  /** Additive, `available` only: the release is downloaded and checked in the background, so Update now only installs it and restarts. */
  staged?: true;
}

export function isInboxHealth(value: unknown): value is InboxHealth {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.ok === true &&
    v.app === INBOX_APP_ID &&
    typeof v.version === "string" &&
    typeof v.serverSession === "string" &&
    typeof v.pid === "number"
  );
}

/**
 * The Inbox's sound (config.json `inboxSound`, through GET and POST
 * /api/inbox/settings): on unless turned off, one volume for every device.
 */
export interface InboxSoundSettings {
  enabled: boolean;
  /** 10 to 100; the slider has no 0, because the switch is how the sound goes off. */
  volume: number;
  /**
   * What rings it (the owner, 2026-11-18): `messages`, any new message from an agent (the default, also for
   * everyone who had the sound before and never chose); `asks`, only when an agent asks. Absent from an Inbox before it.
   */
  when?: InboxSoundWhen;
  /** The version the one-time "The Inbox can ring now" dialog was shown for (or a fresh install was marked with); null while never. */
  dialog_shown_for: string | null;
  /** The one-time dialog waits for a page on this computer to claim it (POST /api/inbox/sound/dialog). Absent from an Inbox before it. */
  dialog_due?: boolean;
}

/** What rings the sound: any new agent message, or only an agent asking. */
export type InboxSoundWhen = "messages" | "asks";
export const INBOX_SOUND_WHEN: readonly InboxSoundWhen[] = ["asks", "messages"];
export const INBOX_SOUND_DEFAULT_WHEN: InboxSoundWhen = "messages";

/** The choice as saved; anything else (nothing chosen yet, an unknown value) is the default. */
export function inboxSoundWhen(value: unknown): InboxSoundWhen {
  return value === "asks" || value === "messages" ? value : INBOX_SOUND_DEFAULT_WHEN;
}

export const INBOX_SOUND_DEFAULT_VOLUME = 60;
export const INBOX_SOUND_MIN_VOLUME = 10;
export const INBOX_SOUND_MAX_VOLUME = 100;

/** A volume the Inbox keeps: a whole number from 10 to 100. */
export function isInboxSoundVolume(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= INBOX_SOUND_MIN_VOLUME && value <= INBOX_SOUND_MAX_VOLUME;
}

/**
 * The onboarding tour (approval "inbox-onboarding-tour"; config.json
 * `inboxTour`, through GET and POST /api/inbox/settings `tour`), kept per
 * machine and written by the server only. `seen_at`: the tour was started;
 * `finished_at`: it reached the end; `skipped_at`: the person left it, or
 * chose "Connect my agents" on the entry screen. Once finished or skipped the
 * first-run screen no longer opens on the entry screen; a quiet "Take the
 * tour" link stays. `notify_again`: the tour ended with notifications not on,
 * so the person's first real thread offers them once more, inline.
 */
export interface InboxTourState {
  version: number;
  seen_at: string | null;
  finished_at: string | null;
  skipped_at: string | null;
  notify_again: boolean;
}

/** What POST /api/inbox/settings `tour` takes: each `true` stamps now; `notify_again` sets the flag. */
export interface InboxTourChange {
  seen?: boolean;
  finished?: boolean;
  skipped?: boolean;
  notify_again?: boolean;
}

/** The tour's content version: the fixture's `v`, recorded with each stamp. */
export const INBOX_TOUR_VERSION = 2;

/**
 * The Inbox window's text size (config.json `inboxTextSize`, through GET and
 * POST /api/inbox/settings `text_size`): the body size in px the whole type
 * ramp scales from (packages/inbox/inbox.css `--ib-type`). 14 is the window
 * as it has always been drawn.
 */
export const INBOX_TEXT_SIZES = [12, 13, 14, 15] as const;
export type InboxTextSize = (typeof INBOX_TEXT_SIZES)[number];
export const INBOX_TEXT_SIZE_DEFAULT: InboxTextSize = 14;

/** A text size the Inbox keeps: 12, 13, 14 or 15. */
export function isInboxTextSize(value: unknown): value is InboxTextSize {
  return typeof value === "number" && (INBOX_TEXT_SIZES as readonly number[]).includes(value);
}

/**
 * The Inbox window's font (config.json `inboxFont`, through GET and POST
 * /api/inbox/settings `font`): `''` is the theme's font (the window as it has
 * always been drawn), `serif`, `sans-serif` or `monospace` a generic stack, any
 * other value the family name of a font installed on the computer showing the
 * window. Only a name, never a URL or a stack: nothing is fetched for it.
 */
export const INBOX_FONT_MAX_LENGTH = 200;

/** A font as the Inbox keeps it (control characters dropped, trimmed, capped), or null when it is not a string. */
export function normalizeInboxFont(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.replace(INBOX_FONT_CONTROL_CHARS, "").trim().slice(0, INBOX_FONT_MAX_LENGTH).trim();
}

/** Control characters (C0, DEL, C1) and the Unicode line and paragraph separators (U+2028, U+2029). */
const INBOX_FONT_CONTROL_CHARS = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${String.fromCharCode(0x2028, 0x2029)}]`, "g");

/**
 * The person's reaction tray (approval "inbox-reaction-tray"): an emoji and
 * the name they gave it (optional). An ack's `reaction`, and each of the
 * saved emoji (config.json `inboxReactions`, through GET and POST
 * /api/inbox/settings `reactions`).
 */
export interface InboxReaction {
  emoji: string;
  /** The person's name for it ("Ship it"); absent when they gave none. */
  label?: string;
  /**
   * A saved emoji's skill (approval "inbox-reactions-every-message"): pressing it sends a reply of `/<skill>`
   * (the window composes it, as a typed `/<skill>` reply). Only on a saved emoji (`parseInboxSavedReactions`),
   * never on an ack's reaction (`parseInboxReaction` drops it). Absent: a plain reaction.
   */
  skill?: string;
}

/** The longest skill name a reaction carries, in characters. */
export const INBOX_REACTION_SKILL_MAX = 64;

/**
 * A skill name a reaction may carry: what the composer reads as a `/name` reference
 * (`[A-Za-z0-9][A-Za-z0-9._-]*`, packages/ui/utils/skillReferences.ts), at most INBOX_REACTION_SKILL_MAX characters,
 * and not ending in a dot (the composer reads a final dot as punctuation, so `/name.` would not name it).
 */
export function isInboxReactionSkill(value: unknown): value is string {
  return typeof value === "string" && value.length <= INBOX_REACTION_SKILL_MAX && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/.test(value);
}

/** How many emoji the tray saves: there is always one free + until this many are saved. */
export const INBOX_SAVED_REACTIONS_MAX = 5;
/** The longest name a saved emoji takes, in characters. */
export const INBOX_REACTION_LABEL_MAX = 24;

/**
 * One emoji, as the picker gives it: a single grapheme of at most 16 UTF-16
 * units that is pictographic (or a flag, or a keycap), with no
 * spaces or controls in it.
 */
export function isInboxReactionEmoji(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 16) return false;
  if (/[\s\p{Cc}]/u.test(value)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(value)) return false;
  const Segmenter = (Intl as { Segmenter?: new (locale?: string, options?: { granularity: "grapheme" }) => { segment(input: string): Iterable<unknown> } }).Segmenter;
  return Segmenter ? [...new Segmenter(undefined, { granularity: "grapheme" }).segment(value)].length === 1 : true;
}

/**
 * A reaction's name as kept: controls and line breaks made spaces, invisible format characters (bidi overrides,
 * zero-width spaces) taken out except the joiner emoji use, trimmed, at most INBOX_REACTION_LABEL_MAX characters.
 */
export function inboxReactionLabel(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/(?!‍)\p{Cf}/gu, "").trim();
  return [...text].slice(0, INBOX_REACTION_LABEL_MAX).join("").trim();
}

/**
 * A reaction from the wire, or null when it is not one (no emoji, or not an
 * emoji). A long name is cut to its limit, not refused. 👍 with no name is null
 * too: that is 👍 Looks good, the ack with no reaction. It never carries a `skill`
 * (a skill emoji sends a reply, not an ack).
 */
export function parseInboxReaction(value: unknown): InboxReaction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { emoji, label } = value as { emoji?: unknown; label?: unknown };
  if (!isInboxReactionEmoji(emoji)) return null;
  const name = inboxReactionLabel(label);
  if (!name && emoji === "👍") return null;
  return name ? { emoji, label: name } : { emoji };
}

/**
 * The saved emoji from config.json or the wire: up to INBOX_SAVED_REACTIONS_MAX,
 * in the order saved, each emoji once, each with its `skill` when it has one. Lenient: an entry that is not a
 * reaction is dropped, and a skill that is not a skill name is dropped from its entry. Null when `value` is not a list.
 */
export function parseInboxSavedReactions(value: unknown): InboxReaction[] | null {
  if (!Array.isArray(value)) return null;
  const out: InboxReaction[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { emoji, label, skill } = entry as { emoji?: unknown; label?: unknown; skill?: unknown };
    if (!isInboxReactionEmoji(emoji) || out.some((r) => r.emoji === emoji)) continue;
    const name = inboxReactionLabel(label);
    out.push({ emoji, ...(name ? { label: name } : {}), ...(isInboxReactionSkill(skill) ? { skill } : {}) });
    if (out.length === INBOX_SAVED_REACTIONS_MAX) break;
  }
  return out;
}

/**
 * One change to the saved emoji (POST /api/inbox/settings `reaction_change`), named by its emoji, not its place,
 * so the server applies it to the list as it is now: a change made in another window meanwhile is kept, not
 * written over. `add` saves an emoji at the end; `name` names one ('' takes the name away); `change` puts another
 * emoji in its place, keeping its name and skill; `skill` gives one a skill ('' takes the skill away); `remove`
 * takes it out. `name` keeps the skill, `skill` keeps the name. 👍 is never saved (it is the tray's first).
 */
export type InboxReactionChange =
  | { op: "add"; emoji: string }
  | { op: "name"; emoji: string; label: string }
  | { op: "change"; emoji: string; to: string }
  | { op: "skill"; emoji: string; skill: string }
  | { op: "remove"; emoji: string };

/** A change from the wire, or null when it is not one. A long name is cut, not refused. */
export function parseInboxReactionChange(value: unknown): InboxReactionChange | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { op, emoji, label, to, skill } = value as { op?: unknown; emoji?: unknown; label?: unknown; to?: unknown; skill?: unknown };
  if (!isInboxReactionEmoji(emoji) || emoji === "👍") return null;
  if (op === "add" || op === "remove") return { op, emoji };
  if (op === "name") return typeof label === "string" ? { op, emoji, label: inboxReactionLabel(label) } : null;
  if (op === "change") return isInboxReactionEmoji(to) && to !== "👍" ? { op, emoji, to } : null;
  if (op === "skill") return skill === "" || isInboxReactionSkill(skill) ? { op, emoji, skill: skill as string } : null;
  return null;
}

/** A saved emoji with only the parts it has: `{ emoji, label?, skill? }`. */
function savedReaction(emoji: string, label: string | undefined, skill: string | undefined): InboxReaction {
  return { emoji, ...(label ? { label } : {}), ...(skill ? { skill } : {}) };
}

/**
 * `list` with `change` applied: a copy that changes nothing when there is nothing to change (a name for an emoji
 * another window took out, an emoji saved already), or null when it adds to a full tray.
 */
export function applyInboxReactionChange(list: readonly InboxReaction[], change: InboxReactionChange): InboxReaction[] | null {
  const at = list.findIndex((r) => r.emoji === change.emoji);
  const was = list[at];
  switch (change.op) {
    case "add":
      if (was) return [...list];
      return list.length >= INBOX_SAVED_REACTIONS_MAX ? null : [...list, { emoji: change.emoji }];
    case "name": {
      if (!was) return [...list];
      const label = inboxReactionLabel(change.label);
      return list.map((r, i) => (i === at ? savedReaction(r.emoji, label, r.skill) : r));
    }
    case "change": {
      if (!was || change.to === change.emoji) return [...list];
      const moved = savedReaction(change.to, was.label, was.skill);
      return list.flatMap((r, i) => (i === at ? [moved] : r.emoji === change.to ? [] : [r]));
    }
    case "skill": {
      if (!was) return [...list];
      const skill = isInboxReactionSkill(change.skill) ? change.skill : undefined;
      return list.map((r, i) => (i === at ? savedReaction(r.emoji, r.label, skill) : r));
    }
    case "remove":
      return list.filter((_, i) => i !== at);
  }
}

/**
 * How the Inbox list's rows look (config.json `inboxRows`, through GET and
 * POST /api/inbox/settings `rows` and the windows' `event: rows`; approval
 * "inbox-customize-rows"): the names of the options that are on, every other
 * one off. The list's ⋮ menu has the first four, Settings → Rows has them all.
 * Kept for the person, not per browser (the owner, 2026-11-02: "Whatever they
 * set goes wherever they're using the app"). GET answers null until a window
 * first saves it.
 */
export const INBOX_ROWS_OPTIONS = [
  "highlight",
  "compact",
  "hideAgents",
  "smallNames",
  "hideProject",
  "hidePreview",
  "roomy",
  "unreadDot",
  "previewTwo",
  "relativeTime",
  "titleFirst",
  // Letter marks (approval "inbox-letter-marks", 2026-11-07), all off by default. Show → Letter marks is the pair
  // `marksThreads` / `marksProjects` (Off, Threads, Projects, Both). Look → Mark style is Avatar unless `markInline`
  // or `markDot` is on. Show's two picture switches: `repoLogo` (Logo from the repo) and `githubPictures`.
  "marksThreads",
  "marksProjects",
  "markInline",
  "markDot",
  "repoLogo",
  "githubPictures",
  // A notes-list look (the owner's picture, 2026-11-07; approval "inbox-customize-rows", addendum), all off by
  // default. `timeBelow`: Time position "Under the preview", the time on a line of its own at the left, under the
  // preview, on three-line and phone rows. `dividers`: a hairline between rows. `statusMark`: one mark at the row's
  // end, waiting on you or done, in place of the open counts (their words stay its name and tooltip).
  "timeBelow",
  "dividers",
  "statusMark",
  // Bold thread names (the owner, 2026-11-07: "we should have an option to bold the thread name"), off by default:
  // every thread name in bold, read or not.
  "boldNames",
  // Pull requests off (approval "inbox-rows-settings-page", 2026-11-10; the owner: "some people might wanna hide the
  // PRs"), off by default, so a look saved before it shows them as ever: no PR mark at any row's end. The thread's
  // own PR button stays. No rival.
  "hidePulls",
  // Agent icons "From the project name" (approval "inbox-generated-agent-icons", 2026-11-15), off by default: an agent
  // with no face picked for it shows its project's tile (its letters, its own mark on the corner) in rows, the Agents
  // list, threads and pickers. A face picked for one agent stays. Agent icons is one three-way choice: each agent's
  // own (neither), from the project name (this), or hidden (`hideAgents`, which wins).
  "agentProjectIcons",
  // "Computer names on projects" off (the owner, 2026-12-01: a setting, on by default), off by default, so a look saved
  // before it keeps every linked computer's name on its projects: a project on another computer reads bare unless
  // another project reads the same name (`projectMachineLabels`). No rival.
  "hideMachineNames",
  // What the agent is doing, on its rows (Working, Starting, Cloning, "Waiting on …", a routine's Running), off by
  // default and for every look saved before it: one agent can work in several threads at once. No rival.
  "agentDoing",
  // With the thread name first: the project's picture and name stand on the row, its agents in the picture's tooltip.
  // Off for every look saved before it, which keeps its agents' icons and session names. Goes with `titleFirst`.
  "projectPicture",
] as const;
export type InboxRowsOption = (typeof INBOX_ROWS_OPTIONS)[number];

/**
 * The options' rivals, never on together: Compact wins over Roomy, no preview over two lines, and Dot is Bold with
 * a dot (`unreadDot` brings `smallNames`). A look in any other shape is read as this one.
 *
 * Agent icons: hidden (`hideAgents`) wins over from the project name (`agentProjectIcons`).
 *
 * Letter marks: Inline wins over Dot. A mark style counts only while some marks show, and the picture switches only
 * while project marks show, so with marks off the look holds none of them (turned on again, marks start as Avatar).
 */
export function inboxRowsCanonical(rows: readonly InboxRowsOption[]): InboxRowsOption[] {
  const on = new Set(rows);
  if (on.has("compact")) on.delete("roomy");
  if (on.has("hidePreview")) on.delete("previewTwo");
  if (on.has("unreadDot")) on.add("smallNames");
  if (on.has("markInline")) on.delete("markDot");
  if (on.has("hideAgents")) on.delete("agentProjectIcons");
  if (!on.has("titleFirst")) on.delete("projectPicture");
  if (!on.has("marksThreads") && !on.has("marksProjects")) {
    on.delete("markInline");
    on.delete("markDot");
  }
  if (!on.has("marksProjects")) {
    on.delete("repoLogo");
    on.delete("githubPictures");
  }
  return INBOX_ROWS_OPTIONS.filter((name) => on.has(name));
}

/** A save's list (POST): every name known, in their order, each once, rivals settled; null otherwise (a `422`). */
export function inboxRowsList(value: unknown): InboxRowsOption[] | null {
  if (!Array.isArray(value) || value.some((name) => !(INBOX_ROWS_OPTIONS as readonly unknown[]).includes(name))) return null;
  return inboxRowsCanonical(value as InboxRowsOption[]);
}

/**
 * A kept list (config.json, a read, an event): the names this build knows, the others dropped (a newer build's
 * option after a downgrade, a typo), so a look is never read as "never saved". Null only for a non-list.
 */
export function inboxRowsRead(value: unknown): InboxRowsOption[] | null {
  if (!Array.isArray(value)) return null;
  return inboxRowsCanonical(INBOX_ROWS_OPTIONS.filter((name) => value.includes(name)));
}

/** The look for someone who chose none: the thread name first, smaller names (Settings → Rows' "Balanced"). */
export const INBOX_ROWS_DEFAULT: readonly InboxRowsOption[] = ["smallNames", "titleFirst", "projectPicture"];

/** The defaults before it, oldest first: a look saved while one was the default has its place here as `inboxRowsDefaults` (1 was never written). */
const INBOX_ROWS_OLD_DEFAULTS: readonly (readonly InboxRowsOption[])[] = [[], ["smallNames"]];

/** Which defaults a look is saved under (config.json `inboxRowsDefaults`). Every save writes it beside `inboxRows`. */
export const INBOX_ROWS_DEFAULTS_VERSION = INBOX_ROWS_OLD_DEFAULTS.length + 1;

/**
 * A kept look that is exactly the default it was saved under, since replaced: never a choice (a window saves the look
 * whenever it is touched). The same options saved under today's version are one, "Balanced" pressed now included.
 */
export function inboxRowsOldDefault(rows: readonly InboxRowsOption[] | null, savedUnder: unknown): boolean {
  const version = typeof savedUnder === "number" ? savedUnder : 1;
  return rows !== null && INBOX_ROWS_OLD_DEFAULTS[version - 1]?.join() === rows.join();
}

/** A kept look as the windows read it: an old default is today's, any other look is the person's own, as it is. */
export function inboxRowsSaved(rows: InboxRowsOption[] | null, savedUnder: unknown): InboxRowsOption[] | null {
  return inboxRowsOldDefault(rows, savedUnder) ? [...INBOX_ROWS_DEFAULT] : rows;
}

/**
 * The agents the Inbox connects itself to on `plannotator inbox` (the
 * approved "inbox-agent-awareness" design; packages/server/inbox-agents.ts).
 * Terminal agents and the Claude desktop app; editors keep their one-click
 * link or snippet in Settings and are never written to automatically.
 */
export type InboxAgentId =
  | "claude-code"
  | "codex"
  | "gemini"
  | "qwen"
  | "cursor"
  | "windsurf"
  | "amp"
  | "cline"
  | "kiro"
  | "pi"
  | "oh-my-pi"
  | "opencode"
  | "dsh"
  | "muse"
  | "openclaw"
  | "hermes"
  | "antigravity"
  | "claude-app";

export const INBOX_AGENT_IDS: readonly InboxAgentId[] = [
  "claude-code",
  "codex",
  "gemini",
  "qwen",
  "cursor",
  "windsurf",
  "amp",
  "cline",
  "kiro",
  "pi",
  "oh-my-pi",
  "opencode",
  "dsh",
  "muse",
  "openclaw",
  "hermes",
  "antigravity",
  "claude-app",
];

export const INBOX_AGENT_LABELS: Readonly<Record<InboxAgentId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  qwen: "Qwen Code",
  cursor: "Cursor",
  windsurf: "Windsurf / Devin",
  amp: "Amp",
  cline: "Cline",
  kiro: "Kiro",
  pi: "Pi",
  "oh-my-pi": "Oh My Pi",
  opencode: "OpenCode",
  dsh: "DeepSeek Harness",
  muse: "Muse Code",
  openclaw: "OpenClaw",
  hermes: "Hermes Agent",
  antigravity: "Antigravity",
  "claude-app": "Claude app",
};

/** "Codex", "Codex and Amp", "Codex, Amp and Pi". */
export function inboxAgentList(ids: readonly InboxAgentId[]): string {
  const names = ids.map((id) => INBOX_AGENT_LABELS[id]);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** An agent connected in another file than this Inbox's environment names (`InboxConnectReport.elsewhere`): where, and how the person moves it. */
export function inboxElsewhereText(moved: { agent: InboxAgentId; path: string | null; now: string | null }): string {
  const label = INBOX_AGENT_LABELS[moved.agent];
  const why = `${moved.agent === "qwen" ? "this Inbox has another QWEN_HOME, so it" : "this Inbox"} looks in ${moved.now ?? "another file"}`;
  return `${label} is connected in ${moved.path ?? "another file"}, but ${why}. Plannotator left both as they are; Settings → Agents shows it off here, and turning it on moves it.`;
}

/**
 * Settings' line for an Oh My Pi whose Plannotator extension is a local build (a `link:`, `file:`, path, git or
 * workspace spec in OMP's plugin manifest): the Inbox and the installers never install or upgrade over it.
 */
export const OMP_LOCAL_BUILD_REASON = "A local build is installed in Oh My Pi, left as is.";

export function inboxGrantText(grant: { agent: InboxAgentId; setting: string; undo: string }): string {
  return `Plannotator turned on ${INBOX_AGENT_LABELS[grant.agent]}'s ${grant.setting}, so your replies can start a turn in the session that asked. To turn it off: ${grant.undo}`;
}

/** What one `plannotator inbox` run did to the agents on this computer. */
export interface InboxConnectReport {
  at: string;
  /** The first run that connected anything on this computer; later runs say "new on this computer". */
  first: boolean;
  /** Skipped as a whole: `PLANNOTATOR_INBOX_CONNECT=0`, or a test sandbox whose home is the real one. */
  skipped?: "env" | "sandbox";
  /** Connected by this run. */
  added: InboxAgentId[];
  /** Whose entry Plannotator added earlier this run rewrote to its current command (the binary moved, another install). */
  updated?: InboxAgentId[];
  /** Already reached the Inbox before this run (found, or connected earlier). */
  already: InboxAgentId[];
  /** Could not be connected; nothing was changed. Tried again at the next run. */
  failed: { agent: InboxAgentId; reason: string; path: string | null }[];
  /** Have a `plannotator-inbox` entry that runs something else; left alone. */
  foreign: { agent: InboxAgentId; path: string | null }[];
  /** Found, but only a person can connect them (no CLI on PATH, a config file Plannotator does not edit). */
  manual: InboxAgentId[];
  /** Why each manual agent needs a person, said once per reason (the terminal prints these). */
  manual_why?: { agent: InboxAgentId; why: string }[];
  /**
   * Connected in another file than this run's environment names (`QWEN_HOME`
   * differs from when the entry was added): left where it is, said once;
   * turning the agent on in Settings → Agents moves it.
   */
  elsewhere?: { agent: InboxAgentId; path: string | null; now: string | null }[];
  /** Did not finish within the time limits; tried again at the next run. */
  unfinished: InboxAgentId[];
  /** Claude Code's plugin gives it the `plannotator_inbox` tool already. */
  claude_code: boolean;
  /**
   * Agents this run registered Plannotator with as a trusted sender, so the
   * person's replies go into their running sessions (Qwen Code:
   * packages/server/inbox-qwen-trust.ts). Absent from older Inboxes.
   */
  trusted?: InboxAgentId[];
  granted?: { agent: InboxAgentId; setting: string; undo: string }[];
  /** Why registering as a trusted sender failed this run, said once per reason. */
  trust_failed?: { agent: InboxAgentId; reason: string }[];
  /** Agents whose Plannotator extension this run started installing in the background (Oh My Pi): said in the terminal. */
  installing?: InboxAgentId[];
  /** Agents whose Plannotator extension the Inbox installed (Oh My Pi): open sessions load it after a restart. */
  installed?: InboxAgentId[];
}

/** After the Inbox installed an agent's extension: what loads it in open sessions. */
export function inboxInstalledText(agent: InboxAgentId): string {
  const label = INBOX_AGENT_LABELS[agent];
  return `Installed Plannotator's extension in ${label}. Type /restart in each open ${label} session to load it.`;
}

/** While the Inbox installs an agent's extension in the background. */
export function inboxInstallingText(agent: InboxAgentId): string {
  return `Installing Plannotator's extension in ${INBOX_AGENT_LABELS[agent]} in the background; the Inbox says when it is done.`;
}

/** The agents whose own instructions file can carry the Inbox note (packages/server/inbox-agent-notes.ts). */
export type InboxNoteAgentId = "claude-code" | "codex" | "opencode" | "pi" | "gemini" | "qwen" | "cursor";
export const INBOX_NOTE_AGENT_IDS: readonly InboxNoteAgentId[] = ["claude-code", "codex", "gemini", "qwen", "pi", "opencode", "cursor"];

/**
 * The agents whose note is written by itself, without asking (approval
 * "inbox-agent-note-auto", which superseded the one-time dialog): only agents
 * proven to load the file where Plannotator writes it (their own code, source
 * and docs, plus a live check). Qwen Code is not proven (likely only): its note
 * is still offered, and Cursor's is copied by hand.
 */
export const INBOX_NOTE_AUTO_AGENT_IDS: readonly InboxNoteAgentId[] = ["claude-code", "codex", "gemini", "pi", "opencode"];

/** A note Plannotator wrote by itself that the window has not said yet. `path` is shown with `~`. */
export interface InboxNoteAutoAdd {
  agent: InboxNoteAgentId;
  path: string;
}

/**
 * Where an agent's note would go and how it stands:
 *  - absent: no note; `create` says whether adding it creates the file.
 *  - added: the note Plannotator wrote is there, untouched.
 *  - edited: the note is there but the person changed it; Plannotator never updates it.
 *  - damaged: the markers are broken (one, several, or out of order); nothing is written.
 *  - refused: the file cannot be edited (not a regular file, over 1 MiB, not UTF-8, unreadable).
 *  - unavailable: no file to add to (OpenCode's AGENTS.md does not exist, and Plannotator never creates it).
 */
export interface InboxAgentNoteStatus {
  agent: InboxNoteAgentId;
  /** The file, `~` for the home folder. */
  path: string | null;
  /** The file is a link; `target` is where it leads (shown). */
  target: string | null;
  state: "absent" | "added" | "edited" | "damaged" | "refused" | "unavailable" | "manual";
  /** Adding it creates the file. */
  create: boolean;
  /** Plannotator created the file (removing the note deletes it when nothing else is left). */
  created: boolean;
  /** Why it is refused, damaged or unavailable. */
  reason: string | null;
  /** Other agents whose note lives in the same file (a link to one shared file): one section, kept while any of them has it on. */
  shared_with?: InboxNoteAgentId[];
}

/** One agent in `GET /api/inbox/agents` (Settings → Agents and the first-open card). */
export interface InboxAgentRow {
  id: InboxAgentId;
  label: string;
  /** Found on this computer (its command on PATH, its folder, Plannotator's plugin). */
  detected: boolean;
  reach: {
    kind: "tool" | "mcp" | "manual" | "none";
    on: boolean;
    state: "connected" | "off" | "removed" | "foreign" | "not_connected" | "manual" | "unreadable" | "elsewhere";
    path: string | null;
    /** PLANNOTATOR_INBOX_TOOL decides it. */
    locked: boolean;
    reason: string | null;
  };
  /**
   * Claude Code, Pi and OpenCode only: their `plannotator_inbox` tool switch (`inboxTool`), shown whether or not the agent was found.
   * `chosen_off`: config.json turns it off by name (not the host's default), so the first-run screen never offers turning it on.
   * `mod_off` (Claude Code): Plannotator's Claude Code mod does not run, so there is no tool whatever inboxTool says: turned off
   * (PLANNOTATOR_CLAUDE_MOD / claudeCodeMod; `reach.state` "off"), or the `claude` on PATH is older than CLAUDE_CODE_MOD_MIN_VERSION,
   * which has no hooks modules (`reach.state` "not_connected", `reach.reason` says so). Absent from an older Inbox for the second.
   */
  tool?: { on: boolean; locked: boolean; chosen_off?: boolean; mod_off?: boolean } | null;
  /** Claude Code, Pi and OpenCode only. `needs_tool`: the tool is off, so there is no reminder. */
  reminder: { on: boolean; locked: boolean; needs_tool: boolean } | null;
  note: InboxAgentNoteStatus | null;
  /**
   * Claude Code, Pi and OpenCode only: whether Plannotator's own plugin or
   * extension is installed (Claude Code's plugin enabled, Pi's settings
   * `packages`, OpenCode's global `plugin`/`plugins`). Absent from an older
   * Inbox; null for every other agent. `disabled` (Claude Code): installed and
   * turned off by name (`claude plugin disable`), the person's choice;
   * `managed`, turned off by managed (enterprise) settings.
   * `generation` (OpenCode): the version on PATH (`opencode2`: 2, `opencode`
   * alone: 1), for the plugin line that version reads.
   */
  plugin?: { installed: boolean; disabled?: boolean; managed?: boolean; generation?: "1" | "2" } | null;
  /**
   * An agent its MCP connection alone wakes (INBOX_MCP_WAKING_HOSTS: Codex,
   * Qwen Code), connected through MCP: whether this Inbox can wake it now
   * (Codex: a Codex CLI INBOX_CODEX_QUEUE_MIN_VERSION or later it can run;
   * Qwen Code: a trusted-sender token, not on Windows). Absent for every
   * other row and from an older Inbox.
   */
  wakes?: boolean;
}

/** One usage limit of a Claude account. A window it does not report is null, never 0. */
export interface InboxUsageWindow {
  pct: number;
  resetsAt: string | null;
  countdown: string | null;
  clock: string | null;
}

/** A limit on one model family; `name` is what the window calls it ("Fable"). */
export interface InboxScopedUsageWindow extends InboxUsageWindow {
  name: string;
}

export interface InboxAccountUsage {
  fiveHour: InboxUsageWindow | null;
  sevenDay: InboxUsageWindow | null;
  scoped: InboxScopedUsageWindow[];
}

/** One Claude account (inbox-claude-usage.ts; an older linked machine's claude-swap rows have the same names). Nothing else reaches the window. */
export interface InboxAccount {
  number: number;
  alias: string | null;
  /** Null for an API-key account: its placeholder address is never passed on. */
  email: string | null;
  organizationName: string | null;
  isOrganization: boolean;
  active: boolean;
  usageStatus: string | null;
  usageError: string | null;
  usageRetryAt: string | null;
  /** Null: no reading. */
  usage: InboxAccountUsage | null;
  /** How old the reading is: the age of the kept answer it came from. */
  usageAgeSeconds: number | null;
  /** The plan Claude Code reports (`max`, `pro`, …); absent from an older machine's claude-swap rows. */
  plan?: string | null;
  /** An account added here (folder-per-account read): its folder's id, which Remove takes. Absent on Main. */
  id?: string;
  /** A stand-in for the login, the same on every machine signed in to it (a short hash, never its address). Absent: not known, or no login. */
  login?: string;
}

/** Why a read of the accounts failed: a fixed code, never a tool's own words (an older linked machine's claude-swap read). */
export type InboxAccountsFailure = "timed_out" | "run_failed" | "bad_output" | "unknown_schema";

/** `GET /api/inbox/accounts` (Settings → Accounts). */
export type InboxAccountsRead =
  /** A linked machine on an older Plannotator whose Several accounts switch is off: nothing shows for it. */
  | { state: "off" }
  /** `tool: "claude"`: Claude Code is not on that machine's PATH. An older Plannotator's answer has no `tool` (its claude-swap was missing). */
  | { state: "not_installed"; tool?: "claude" }
  | { state: "failed"; reason: InboxAccountsFailure }
  | { state: "accounts"; accounts: InboxAccount[] };

/**
 * `GET /api/inbox/accounts/<machine>`: a linked machine's read, or why there is
 * none: `offline`, no answer at all; `needs_update`, a version apart;
 * `unreachable`, it answered something else (a 500, a refused token). None is
 * an error.
 */
export type InboxMachineAccountsRead = InboxAccountsRead | { state: "offline" } | { state: "needs_update" } | { state: "unreachable" };

/**
 * Whether Settings → Accounts switches logins. Off until switching is tried
 * with the owner on two real logins (approval "accounts-page", 2026-11-06):
 * while off, no row is a switch and the Inbox has no
 * `POST /api/inbox/accounts/switch` (404 `not_found`, nothing runs). The page
 * and the server both read this one constant; it is no setting.
 */
export const INBOX_ACCOUNT_SWITCHING: boolean = false;

/**
 * The window's switch (off, `INBOX_ACCOUNT_SWITCHING`): the account a person
 * picked, as the window showed it. Its server route went with claude-swap; what
 * follows is how that route matched. `number` is `cswap`'s on this machine; the address, organization
 * and alias are only matched against a new read before the switch, so a list
 * that changed since (`cswap swap`, `cswap remove`) switches nothing. An API
 * key has no address: its alias is what tells it from another.
 */
export interface InboxAccountSwitchTarget {
  number: number;
  email: string | null;
  organizationName: string | null;
  alias: string | null;
}

/**
 * Why a switch did not happen, or may not have: a read's failure, or
 * `changed`, the list no longer has that login under that number (nothing
 * ran); `renumbered`, it moved between that read and the switch, which went to
 * another login (the next read shows which); `busy`, another switch is going.
 * `timed_out` is the person's wait, not the run's: the switch goes on, and the
 * next read says how it ended.
 */
export type InboxAccountSwitchFailure = InboxAccountsFailure | "changed" | "renumbered" | "busy";

/** The switch's answer. No address and no `cswap` words: `number` is the account in use after it. */
export type InboxAccountSwitch = { state: "switched"; number: number } | { state: "failed"; reason: InboxAccountSwitchFailure } | { state: "not_installed" };

export interface InboxAgentsModel {
  agents: InboxAgentRow[];
  last_report: (InboxConnectReport & { seen?: boolean }) | null;
  connecting: boolean;
  /** PLANNOTATOR_INBOX_CONNECT turns the automatic step off. */
  connect_env_off: boolean;
  /** PLANNOTATOR_INBOX_TOOL's value when set. */
  tool_env: boolean | null;
  /** PLANNOTATOR_INBOX_NOTES=0: no note offer, and note rows only for a note already written (it can be turned off, not added). */
  notes_env_off?: boolean;
  /** The note question was answered at least once. */
  notes_offered: boolean;
  /** The agents the note question was asked about: each is asked once (absent from an Inbox of 0.28.18 or older, which asked once in all). */
  notes_asked?: InboxNoteAgentId[];
  /** The exact block a note writes, markers included (with the person's rules for all agents: Cursor's copy too). */
  note_text: string;
  /** An agent whose block differs (its own rules): that block. Absent from an older Inbox. */
  note_texts?: Partial<Record<InboxNoteAgentId, string>>;
  /** Notes Plannotator wrote by itself that the window has not said yet (one quiet line; POST /api/inbox/agents/seen clears it). Absent from older Inboxes. */
  notes_auto?: InboxNoteAutoAdd[];
  /** A switch's refusal, after POST /api/inbox/agents. */
  error?: string | null;
  /**
   * The open sessions of the three Plannotator hosts that poll the Inbox now
   * (packages/server/inbox-restart.ts), for Settings → Agents' "Open sessions"
   * row. Absent from an Inbox older than the field.
   */
  sessions?: Partial<Record<InboxToolHostId, InboxHostSessions>>;
  /** T3 Code when it is on this computer, else null. Absent from an Inbox older than the field: no T3 Code group. */
  t3?: InboxT3Status | null;
  /**
   * The one-time "Update Claude Code to use the Inbox" dialog (packages/shared/inbox/old-claude-code.ts): the version
   * of the `claude` this read found too old for Plannotator's mod (Claude Code's `reach.state` "not_connected"), while
   * the dialog was never shown on this computer and the Inbox has run its start grace (OLD_CLAUDE_CODE_GRACE_MS); else
   * null, and always null for a window on another device. Absent from an older Inbox.
   */
  old_claude_code?: { version: string } | null;
  /** While only the start grace keeps `old_claude_code` null: the ms until it ends (the page reads the agents again then); else null. */
  old_claude_code_in_ms?: number | null;
}

/** The hosts that connect through Plannotator's own plugin or extension. */
export type InboxToolHostId = "claude-code" | "pi" | "opencode" | "dsh" | "cline" | "openclaw" | "hermes" | "amp";

/**
 * The runtime a polling session runs in, as the window names its fix: Claude
 * Code, Pi, Oh My Pi (polls as host `pi`, says `plugin.host: "oh-my-pi"`), or
 * OpenCode 2 (host `opencode`; OpenCode 1 does not poll).
 */
export type InboxReloadRuntime = "claude-code" | "pi" | "oh-my-pi" | "opencode";

/**
 * A polling session runs an older Plannotator plugin than a restart would
 * load (`fix: "restart"`, Claude Code), or the installed plugin is itself
 * behind this Inbox's Plannotator, so a restart alone does not help (`fix:
 * "update_plugin"`). Pi, Oh My Pi and OpenCode 2 (packages/server/inbox-restart.ts):
 * `"reload"` when reloading the host loads newer code than the session runs
 * (`reload_command`: Pi `/reload`, Oh My Pi `/restart`, OpenCode 2
 * `opencode2 reload` or `opencode2 plugin update`), `"update_extension"` when
 * the package on disk is itself behind this Inbox (`update_command`, then
 * `reload_command`). `loaded` is the version the session runs (null when its
 * connection predates reporting it), `installed` what a restart loads (Pi with
 * an older connection: the Inbox's own version, which the extension should match).
 */
export interface InboxSessionOutdated {
  loaded: string | null;
  installed: string | null;
  fix: "restart" | "update_plugin" | "update_extension" | "reload";
  /** With `update_plugin` / `update_extension`: the command that updates the plugin itself. */
  update_command?: string;
  /** Which runtime the session runs in (absent from an older Inbox: Claude Code, or Pi for `update_extension`). */
  runtime?: InboxReloadRuntime;
  /** What loads the new code in that runtime: `/reload`, `/restart`, `opencode2 reload`. Absent for Claude Code (`/reload-plugins`). */
  reload_command?: string;
  /** Typed in the session (`/reload`, `/restart`) or run in a shell (`opencode2 reload`). */
  reload_where?: "session" | "shell";
  /** When the reload does not take: `opencode2 service restart`. */
  fallback_command?: string;
  /**
   * OpenCode 2: the config pins this exact spec (`@plannotator/opencode@0.28.20`), so
   * `opencode2 plugin update` does nothing: the person changes it to `pin_to`, then reloads.
   */
  pinned_spec?: string;
  pin_to?: string;
  /** OpenCode 2: `all` when the plugin's configured spec is unknown, so `opencode2 plugin update` names no target and updates every outdated plugin. */
  update_scope?: "all";
}

/**
 * The live sessions a reload brings up to date (for Claude Code, also after
 * a plugin update: `update_first`), per runtime: the sidebar's "Reload Claude Code N" ("Reload agents N" when more than one
 * runtime has some). Additive beside `restart_claude_code`.
 */
export interface InboxRestartAgents {
  total: number;
  runtimes: Partial<Record<InboxReloadRuntime, number>>;
  /**
   * Of the Claude Code ones, those whose plugin on disk is itself behind this
   * Inbox (`update_plugin`): the plugin update comes before `/reload-plugins`.
   * Additive; absent when none.
   */
  update_first?: number;
}

/** One open session as Settings → Agents lists it. */
export interface InboxOpenSession {
  session: string;
  /** The folder's name the session works in, or null when its connection does not say. */
  project: string | null;
  /** Its working folder as the window shows it (`~` for the home folder); null when unknown. */
  folder: string | null;
  started_at: string;
  busy: boolean | null;
  /** The plugin or extension version it loaded; null when it does not say. */
  plugin: string | null;
  outdated: InboxSessionOutdated | null;
  /** `cd <folder> && claude --resume <session>` (Claude Code, with a known folder); null otherwise. */
  restart_command: string | null;
  /** The runtime it runs in (Pi's group holds Oh My Pi sessions too). Absent from an older Inbox. */
  runtime?: InboxReloadRuntime;
}

export interface InboxHostSessions {
  running: number;
  /** Sessions with `outdated` set. */
  outdated: number;
  /** What a restart loads (Claude Code: the installed plugin's version); null when unknown. */
  installed: string | null;
  /** The command that updates the plugin itself, when the installed plugin is behind this Inbox (Claude Code). */
  update_command: string | null;
  sessions: InboxOpenSession[];
}

/** The hosts whose every request carries the `plannotator_inbox` tool in full once it is on (Claude Code defers it behind tool search). */
export type InboxToolCostHost = "pi" | "opencode" | "dsh" | "cline" | "openclaw" | "hermes" | "amp";

/**
 * What turning the Inbox tool on adds to every request on Pi and OpenCode 2,
 * measured on the real hosts: apps/pi-extension/inbox.test.ts and
 * apps/opencode-plugin/inbox-v2.test.ts read the request the host sends a
 * scripted model and fail when the tool's entry drifts more than 5% from
 * `bytes`. Tokens depend on the model's tokenizer: Claude's tokenizer counts
 * JSON and code higher than o200k_base (GPT-4o and later), so `tokens` is a
 * rounded, deliberately high estimate, stated as "roughly". The window states
 * both (`inboxToolCostText`: the first-run screen, Settings → Agents), as does
 * `plannotator inbox --help`. History on both hosts: 11,736 bytes (2,796
 * tokens with o200k_base) before the long field descriptions were shortened
 * (INBOX_AGENT_FIELD_DESCRIPTIONS); 7,058 bytes (1,661 with o200k_base) before
 * Decisions (list_decisions, record_decision) were removed; about 6,390 bytes
 * after (estimated from the generated entry, never re-measured); 7,328 bytes
 * (1,732 with o200k_base) measured on Pi with the read_thread window's fields
 * (`expand`, `before`, `after`, `format`) and the `search` action added. The
 * current value adds the Board's `card` action (approval "inbox-board"):
 * 8,503 bytes, 2,047 tokens with o200k_base, computed from the generated
 * entry in Pi's request shape (that computation gives 7,325 for the entry Pi
 * measured at 7,328); the Pi and OpenCode cost tests hold it to 5%. While the
 * card action is held back (INBOX_CARD_ACTION_ON false), the size without it.
 * Action items (approval "inbox-next-actions") then added the `:::action`
 * paragraph to `body` and the `done` field: +861 bytes and +221 tokens with
 * o200k_base on the generated entry in Pi's request shape (7,362 → 8,223
 * bytes, 1,744 → 1,965 tokens), so 8,189 bytes (1,953 tokens) without the
 * card action and 9,364 (2,268) with it, estimated, not re-measured on Pi.
 * Renaming "to-do" to "action item" (owner, #2059) moved the entry by 5 bytes
 * (8,228; 1,962 tokens), and "Action items you asked for" by 5 more (8,233;
 * 1,963 tokens): the stated cost stands. The question contract lines
 * (approval "inbox-decision-mode": `Stakes:`, `Shows:`, `Why:`,
 * `Reversible:`, picture choices) added one paragraph to `body`, measured on
 * Pi with the cost test (INBOX_TOOL_COST_DUMP): 8,248 → 8,701 bytes, 1,964 →
 * 2,086 tokens with o200k_base (+453 bytes, +122 tokens). So 8,701 bytes
 * without the card action and 9,817 with it (9,364 + 453, estimated).
 * The screenshot nudge in `attachments` ("For something visual, a screenshot
 * or image usually reads fastest…") added one sentence, measured on Pi with
 * the cost test: 8,701 → 8,841 bytes (+140; about +30 tokens, so the rounded
 * token figure stands). So 8,841 without the card action and 9,957 with it
 * (9,817 + 140, estimated).
 * The Board's step 2 switched the card action on (INBOX_CARD_ACTION_ON), with
 * its `ref` argument and the Backlog wording: measured on Pi with the cost
 * test, 10,131 bytes; tokens scaled from the last o200k_base count (2,086 for
 * 8,701 bytes, so about 2,430) and stated high, as always. The review then let
 * `column` take `asked` (the old name of backlog, listed in the schema and
 * its description): measured again, 10,171 bytes (+40).
 * Then the Board became something the person turns on (config.json
 * `inboxBoard`, off by default; approval "inbox-board" 2026-10-26): an Inbox
 * lists `card` only while it is on, so what a user gets by default is the
 * entry WITHOUT `card`, and that is the stated cost. With the Board on it is
 * the 10,171 bytes above.
 * The title rule (approval "inbox-board-amendments-2026-10-27": "2–5 words
 * naming the work, never a sentence", and link the thread where the person
 * decides) in the card description and its `title` and `thread_id`
 * arguments: measured on Pi with the cost test and the Board on, 10,171 →
 * 10,303 bytes (+132; about +35 tokens, so the rounded, high token figure
 * stands).
 * The reply_to check (INBOX_REPLY_TO_CHECK, the misfiled-thread AAR,
 * 2026-10-27) added one sentence to the agent tool's `reply_to`: measured on
 * Pi with the cost test, 8,841 → 8,964 bytes (+123; about +30 tokens, so the
 * rounded token figure stands). With the Board on 10,294 (10,171 + 123,
 * estimated).
 * Then the rules agents must get with no setup (the owner, 2026-10-27): the
 * wake note's "reply_to set to that reply id, never an id from memory",
 * read_thread's and search's leads (listing every thread, older messages),
 * `asked_by` and `include_resolved` described, and the Recommended: line in
 * `body`: measured on Pi, 9,227 bytes (+263, about +70 tokens). With the
 * Board on 10,557 (10,294 + 263, estimated).
 * Then the chat-or-Inbox rule in the lead (the owner, 2026-10-27), with the
 * wake note and get_guide_brief's lead shortened to fit: measured on Pi,
 * 9,283 bytes (+56); its one wording ("when the person writes in the chat",
 * "with a blocking question tool (AskUserQuestion or similar)"): 9,298 bytes
 * (+15). With the Board on 10,760 (the Board title rule's 10,303 + this
 * branch's 457, estimated).
 * Then the Board-off line (INBOX_TOOL_BOARD_OFF_NOTE, the owner's answer of
 * 2026-10-27: with the Board off, one short line that it exists and
 * `plannotator card --help`): measured on Pi, 9,416 bytes (+118; about +25
 * tokens, so the rounded, high token figure stands). With the Board on the
 * line is left out: 10,760 stands.
 * Then where refs link (INBOX_REF_LINK_RULE, 171 characters, on `body`):
 * 9,591 bytes (+175, about +40 tokens, estimated). With the Board on, the
 * card's `say` and `you` add a 36-character pointer each: 11,009 (+249,
 * estimated).
 * Then the follow-through rule in the lead (INBOX_FOLLOW_THROUGH_RULE, the
 * owner's sentence, 2026-10-27: 252 bytes in place of "No routine
 * progress.", 20), paid for in the description by shorter action leads
 * (send_message, wait_for_reply, resolve_message, read_thread, whose detail
 * moved to its `thread_id` field, get_guide_brief), the wake note's "A reply
 * arrives" and the lead's last sentence; "Pass an idempotency_key so a retry
 * never posts twice." moved from the server instructions into that field's
 * description. Measured on Pi over the ref-link figure: 9,733 bytes (+142,
 * 1.5%; about +35 tokens). The stated cost stands.
 * Then the fences that draw in `body` (approval "inbox-inline-html",
 * 2026-10-28: Mermaid and Graphviz diagrams, live HTML pages): one sentence,
 * measured on Pi with the ref rule in, 9,848 bytes (+257, about +65 tokens).
 * With the Board on 11,267 (11,009 + 258, estimated).
 * Then T3 Code's height rule in that sentence ("Let content set its
 * height: no vh units or height:100% on html or body"): measured on Pi, 9,920
 * bytes (+72, about +18 tokens, so the rounded token figure stands). With the
 * Board on 11,339 (11,267 + 72, estimated).
 * With the follow-through rule merged in as well: measured on Pi, 10,062
 * bytes (+142, about +35 tokens; the rounded token figure stands). With the
 * Board on 11,481 (11,339 + 142, estimated).
 * Then the work-stream rule in the lead (INBOX_THREAD_RULE, the owner's
 * sentence, 2026-10-29: 61 characters), paid for by the lead's ", without
 * blocking this session" and get_guide_brief's shorter lead: measured on Pi,
 * 10,071 bytes (+9; the rounded token figure stands). With the Board on
 * 11,490 (11,481 + 9, estimated).
 * Then `project_path`'s description says it defaults to the folder the
 * session started in (INBOX_AGENT_PROJECT_PATH_DESCRIPTION): about +86
 * bytes (0.9%, estimated, inside the 5% drift test); the stated cost stands.
 * Then the action item's command sentence (each command in its own fenced
 * block, so it gets a copy button; `Run:` left out of the short list):
 * measured on Pi, 10,303 bytes (both changes; tokens estimated at about
 * 4 bytes each). With the Board on 11,722 (11,490 + 232, estimated).
 * Then wait_for_reply removed (its action, lead, `timeout_seconds` and
 * `cursor` fields): 461 bytes off the entry as the tool builds it, so 9,842
 * (estimated, about 115 tokens fewer), and 11,261 with the Board on.
 * Measured again before the next change (the generated entry plus Pi's fixed
 * 45-byte wrapper, which the cost test matches exactly): main was 9,946
 * bytes, not the 9,842 estimated above.
 * Then pictures inline (the owner, 2026-11-02: INBOX_PICTURES_RULE on
 * `body`, the attachments line, the lead's "with its pictures inline"):
 * measured on Pi with the cost test, 10,096 bytes (+150; tokens scaled from
 * 2,650 and stated high). With the Board on, measured the same way from a
 * real Inbox's Board-on tool list: 11,514 bytes.
 * Board columns v2 (the card action's `column` lists the v2 ids, the
 * hand-over rule and the automatic ship; Done in place of Shipped, and the
 * ship line saying the agent ships on a merge it sees, review of #2522):
 * the Board-on entry before this change 11,318 → 11,260 bytes, 2,733 →
 * 2,719 o200k tokens (-58 bytes, -14 tokens); Board off unchanged. On top of
 * the pictures rule, measured again the same way: 11,468 → 11,410 bytes
 * (-58, -14 tokens), so 11,456 with Pi's wrapper (checked within 5% by
 * inbox-board-switch.test.ts).
 * Agents and initiatives (the card action's `initiative` field, carrying
 * INBOX_CARD_INITIATIVE_RULE; approval "board-initiatives"): measured on Pi
 * with the cost test, main 11,581 → 12,005 bytes (+424); the description
 * stays 1,940 characters; Board off unchanged. Tokens scaled at about 4
 * bytes a token for the added prose (+137 from the stated 11,456), so 3,273.
 * With the op `initiative_delete` (its name in the enum, +20 bytes): 12,025
 * bytes, tokens scaled the same way (+5), so 3,278. The sentence on clearing
 * out is not in the tool: `plannotator card --help` and a per-call nudge.
 * The `snooze_thread` action (its name in `action`, its tag on `thread_id` and
 * its `until` field; no line in the description): 10,095 → 10,248 bytes with
 * Pi's wrapper, measured from the entry, not on real Pi (+153; tokens estimated
 * at +40, so 2,790). Board on, measured the same way from a real tools/list:
 * 11,779 bytes (tokens estimated at the old ratio, 3,224). Most of that gap from
 * 11,456 is older than this action.
 * Both landed together (snooze_thread above, 11,779 bytes, plus the +444 of initiatives above): 12,223 bytes,
 * tokens +142, so 3,366; the board-switch test checks the bytes within 5%.
 * The `supersedes` field's example (`e.g. ["msg_…/q-…"]`, after a session's
 * unquoted ids broke its calls): +48 bytes measured from the entry, about +13
 * tokens, Board on or off; inside the 5%, so the constants stay.
 * The ref rule names the coordinator case (INBOX_REF_LINK_RULE, 171 → 441
 * characters: where the session started, a word before `#N`, every mention,
 * relaying another agent's report): about +270 bytes on `body`, about +70
 * tokens, estimated, not measured on Pi; 2.6%, inside the 5%, so the
 * constants stay.
 * A thread's PRs (approval "inbox-pr-binding": the `thread_pulls` action, its
 * `add` and `remove` fields, send_message's `pulls`, "its PRs" in read_thread's
 * `thread_id`; no line in the description, which stays 1,938 characters):
 * +932 bytes for the action and the field, measured on Pi's request shape from
 * a scratch Inbox's tools/list, with and without them. The entry measured the
 * same way, with Pi's wrapper: 11,293 bytes (tokens +255 at the entry's ratio,
 * plus the supersedes example's 13, so 3,058). Board on: 13,268 bytes, 3,634
 * tokens the same way. Measured before the ref rule above landed with it (about
 * +270 bytes more, 2.4%), inside the 5%, so the constants stay.
 */
/*
 * Option lines (INBOX_OPTION_LINES_RULE on send_message's `body`, approval
 * "inbox-question-tradeoffs"; draft words): +452 bytes on the agent tool's
 * entry, measured with the default tool list (about +120 tokens, estimated);
 * added here, on top of the PRs' numbers (merge of both).
 */
/*
 * Picture choices and delegated options (INBOX_PICTURES_RULE's new words,
 * INBOX_DELEGATED_OPTIONS_RULE on `body`, INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE on
 * `attachments`; the owner approved them 2026-11-11): +613 bytes on the entry
 * as the tool builds it from the default tool list (12,003 → 12,616), so 12,661
 * with Pi's 45-byte wrapper; Board on 13,720 + 613. Tokens scaled at the
 * entry's bytes per token (about 3.7), not counted on Pi.
 */
/*
 * Thread priority (send_message's boolean `priority`; no line in the description,
 * which stays 1,944 characters): +348 bytes on the entry as the tool builds it from the default tool list (12,661 →
 * 13,009, the field removed and kept), Board on the same +348. Tokens scaled at the entry's bytes per token (3.7),
 * +94, not counted on Pi.
 */
/*
 * The owner's lessons for agents (2026-11-15: INBOX_SHOWING_RULE, INBOX_REREAD_RULE, INBOX_ASK_RECOGNISE_RULE, the
 * prototype, mock and thread sentences on send_message's fields; no line in the description, which stays 1,944
 * characters): the entry as the tool builds it from the default tool list, with Pi's wrapper, 13,084 → 13,869 bytes
 * (+785), Board on the same +785. Tokens scaled at the entry's bytes per token (3.7), +212, not counted on Pi.
 */
/*
 * Showing a proposed change (INBOX_CHANGE_RULE on send_message's `body`, approval "before-after", 2026-11-18; no line
 * in the description): +653 bytes, measured on the real Pi and OpenCode 2 requests in CI (13,869 → 14,522). Board on
 * measured by inbox-board-switch.test.ts's request shape at 16,451 (it had drifted about 330 bytes before this).
 * Tokens scaled at the entry's bytes per token (3.7), not counted on Pi.
 */
/* Skip on action items (the action guide's sentence, and the connection's short `body` wording, 2026-11-19): +162 bytes, estimated (not measured), inside the 5%; the constants stay. */
/*
 * Closing out threads whose questions moved (resolve_message's `moved_to` and its filled `agent_session`,
 * INBOX_MOVED_TO_RULE on `supersedes`, 4 characters on the resolve_message line, which makes the description 1,948):
 * +525 bytes on the entry as the tool builds it from the default tool list (14,696 → 15,221), Board on the same +525.
 * Estimated, not measured on Pi; added here so the skip sentence's 162 and this stay inside the 5%. Tokens scaled at
 * the entry's bytes per token (3.7), +142. The `moved_to` field's next draft words: +24 more (15,221 → 15,245 on the
 * same build), +6 tokens, Board on the same. The rule's last sentence (pass the answers on, 2026-11-21): +80 more
 * (15,245 → 15,325), +22 tokens; the description stays 1,948 (2,039 with steps and the Board on).
 * Ship's `ship` field on `thread_pulls` (approval "inbox-ship-mode", its shorter draft words): CI measured the entry on
 * Pi at 16,318 bytes with the longer draft (7.7% over 15,151; main alone was 3.6% over by then); the shorter words take
 * 131 bytes off. Re-measured on the entry as the tool builds it from the default tool list (Pi's request shape), with
 * main as of 2026-11-24: 16,141 bytes; tokens scaled at the entry's bytes per token (3.7), 4,342. Board on: the
 * `card` action's measured share (1,929 bytes) on top, 18,070, tokens scaled at its own ratio, 4,932.
 * The `ship` field's words out of the schema (the owner: ship starts only from the window, so the ship instruction and
 * `--help` teach the field; it keeps its shape and carries only the "(thread_pulls)" tag every field gets): the entry
 * as the tool builds it from the default tool list (Pi's request shape), 16,141 → 15,890 bytes (−251). Not measured on
 * the real Pi (that test starts an Inbox and Pi; CI runs it). Board on the same −251, 17,819. Tokens scaled at each
 * entry's own bytes per token, −68: 4,275 and 4,864.
 * The `routine` action's line out of the description (INBOX_AGENT_ACTIONS_NO_LINE, the owner 2026-11-24): `routine`
 * is listed only while Routines are on, so the default entry and the Board's are unchanged by it (re-measured the same
 * way before the `ship` change, 16,141 bytes either way); with the Board, the Checklist and Routines on it took
 * 20,601 → 20,439 bytes and the description 2,200 → 2,039 characters.
 * Thread steps for every agent (the owner, 2026-12-04: the checklist is on for everybody; the person's switch only
 * hides it in the window): the `steps` action and send_message's `steps` field are in every entry now. Re-measured on
 * the entry as the tool builds it from a real Inbox's tool list (Pi's request shape, the tool list made in process and
 * checked byte-equal to the bundled default list before the change), with main as of 2026-12-04: 16,490 bytes without
 * steps, 17,391 with them (+901, the approved text on the field, its line on when to start one, and a short action
 * line); Board on 18,465 → 19,366. The description stays under Claude Code's 2,048 characters: 2,037, 2,039 with the
 * Board. Tokens scaled at each entry's own bytes per token as stated before (3.72 and 3.66): 4,679 and 5,287. Not
 * measured on the real Pi (that test starts an Inbox and Pi; CI runs it).
 * The `Goal:` / `Assumes:` and `Details:` sentences and the new `Shows:` clause on send_message's body (owner-approved
 * words, 2026-12-09, PR #4835): re-measured on the entry as the tool builds it from the bundled default list (Pi's
 * request shape), 18,316 bytes (the branch had drifted to 17,707; the words are +609: Goal/Assumes +258, Details +301,
 * Shows +50), description unchanged at 2,037 characters. The Board entry is not measured here (it needs a live Inbox):
 * the same +925 on 19,366, 20,291. Tokens scaled as before (3.72, 3.66).
 * The plan card sentence, the Don't-ask-again `add_rule` action and the `approval` field (2026-12-10): CI measured
 * the entry on the real Pi at 19,281 bytes (5.3% over 18,316). The Board entry is not measured (it needs a live
 * Inbox): the same +965 on 20,291, 21,256. Tokens scaled at each entry's own bytes per token as before (3.72, 3.66),
 * rounded to the nearest 10: 5,180 and 5,810.
 * What to decide and what to ask, reworded, and the `Decided:` line (2026-12-15), with what main had added since:
 * measured on the entry a running Inbox builds, 20,378 bytes, 22,353 with the Board on; not measured on the real Pi.
 * Tokens scaled as before: 5,480 and 6,110.
 * A picked question is replaced only on purpose (#5618, 2026-12-16): send_message's `supersedes` field says so. Measured
 * on the entry a running Inbox builds (the steps test's way), 21,422 bytes; main had drifted to 21,196 since the last
 * measure, the sentence is +226. The Board entry is not measured: the same +1,044 on 22,353, 23,397. Tokens scaled as
 * before (3.72, 3.66), rounded to the nearest 10: 5,760 and 6,390.
 */
// 2026-12-17: one body text on every host (INBOX_BODY_GUIDE); bytes measured in the tests, tokens scaled from them.
// 2026-12-18: the body's `Shows:` and name-the-subject sentences, +284 bytes as JSON on both; tokens scaled (3.72, 3.66).
// 2026-12-19: send_message's `reason`, measured at 18,428 bytes in the steps test; the Board entry the same +878; tokens scaled (3.72, 3.66).
// 2026-12-22: the Priority ranking's words, measured in the steps and Board tests; tokens scaled (3.72, 3.66).
// 2026-12-25: a shorter card guide, measured in the steps and Board tests; tokens scaled (3.72, 3.66).
const INBOX_TOOL_COST_NOW = { bytes: 18259, tokens: 4910 };
/** The entry with the Board on (the `card` action listed): for the switch's words, measured on Pi. */
export const INBOX_TOOL_COST_WITH_BOARD = { bytes: 20171, tokens: 5510 } as const;
export const INBOX_TOOL_COST: Readonly<Record<InboxToolCostHost, { bytes: number; tokens: number }>> = {
  pi: INBOX_TOOL_COST_NOW,
  opencode: INBOX_TOOL_COST_NOW,
  // DeepSeek Harness sends the same JSON Schema with every request; not measured on a real DSH (tests never run
  // it), so Pi's measurement stands in until one is.
  dsh: INBOX_TOOL_COST_NOW,
  // Cline sends every tool's JSON Schema with each request too; not measured on a real Cline, so Pi's stands in.
  cline: INBOX_TOOL_COST_NOW,
  openclaw: INBOX_TOOL_COST_NOW,
  hermes: INBOX_TOOL_COST_NOW,
  amp: INBOX_TOOL_COST_NOW,
};

/** "about 9 KB, roughly 2,500 tokens" for a host's measured cost. */
export function inboxToolCostText(host: InboxToolCostHost): string {
  const cost = INBOX_TOOL_COST[host];
  return `about ${Math.round(cost.bytes / 1000)} KB, roughly ${cost.tokens.toLocaleString("en-US")} tokens`;
}

/** "Codex, Gemini CLI and Pi" for note agents. */
export function inboxNoteAgentList(ids: readonly InboxNoteAgentId[]): string {
  return inboxAgentList(ids);
}

// ─────────────── Compose: a new thread the person starts with a live agent ───────────────

/** The most one uploaded file may hold (decision 1a: under the Inbox's 128 MiB request bound). The window names it too. */
export const INBOX_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;

/** The longest draft body (compose drafts and reply drafts), in characters: the window says so before the server refuses one. */
export const INBOX_DRAFT_BODY_MAX = 1_000_000;

/**
 * A file the person uploaded from the window for a thread they start, not
 * sent yet (`POST /api/inbox/uploads`). At send it becomes an
 * `InboxAttachment`; a draft names it by `upload_id`.
 */
export interface InboxUpload {
  upload_id: string;
  name: string;
  size: number;
  kind: InboxAttachmentKind;
  sha256: string;
  created_at: string;
  media_type?: string;
  width?: number;
  height?: number;
  /** The film or recording's length, when its metadata can be read. */
  duration_ms?: number;
  /** The listing's stat name for a big changed file this was added from, so the button knows its tile after a reload. */
  shown_sha256?: string;
}

/** The session a draft was written for, with enough to name it after it has ended. */
export interface InboxDraftTo {
  host: string;
  session: string;
  project_root: string | null;
  project_name: string | null;
  started_at: string | null;
}

/**
 * A message the person started and did not send (`inbox/drafts/<id>.json`):
 * never in the event log, so never seen by agents, phones or search. A draft
 * never sends itself and is never re-addressed on its own.
 */
/** What a list row says is not sent yet (`InboxListRow.unsent`). */
export interface InboxRowUnsent {
  /** When the reply box's words were last saved, or null when the thread holds no reply draft. */
  reply_at: string | null;
  /** Picks saved and not sent. */
  picks: number;
  /** Comments (on attached files, the guided review, the messages) waiting for a Send. */
  comments: number;
  /** Action items marked Done waiting in the reply draft ("Draft · 1 done"; approval "inbox-action-items-in-reply"). Absent: none. */
  done?: number;
  /** Action items marked Can't do it waiting in the reply draft ("Draft · 1 can't do"). Absent: none. */
  cant?: number;
  /** Action items skipped waiting in the reply draft ("Draft · 1 skipped"; approval "action-item-skip"). Absent: none. */
  skipped?: number;
}

/**
 * Archived: resolved, and not come back. Not shown in the window's list;
 * Settings lists it. A thread an agent wrote in after the archive is back in
 * the list while something there waits, and returns here once handled. One
 * rule for the server's list (shared/inbox/list.ts re-exports it) and the
 * window (a list row's count, a pinned row).
 */
export function inboxRowArchived(row: Pick<InboxListRow, "resolved_at" | "back_from_archive">): boolean {
  return row.resolved_at !== null && row.back_from_archive !== true;
}

/** The thread holds something the person has not sent: reply words, picks or comments. */
export function inboxHasUnsent(unsent: InboxRowUnsent | null | undefined): boolean {
  return !!unsent && (unsent.reply_at !== null || unsent.picks > 0 || unsent.comments > 0 || (unsent.done ?? 0) > 0 || (unsent.cant ?? 0) > 0 || (unsent.skipped ?? 0) > 0);
}

/** What every message the person has not sent yet holds: a reply (`InboxReplyDraft`) and a new message (`InboxDraft`). */
export interface InboxUnsentWords {
  v: 1;
  body: string;
  created_at: string;
  updated_at: string;
  /**
   * The threads mentioned in the words (approval "inbox-drag-threads"), each where its label stands in `body`, kept
   * with the words so any window or device that opens the draft has them. Absent: none, or an older Inbox's draft.
   */
  mentions?: InboxReplyMention[];
}

/**
 * The words the person typed in a thread's reply box and did not send
 * (approval "inbox-reply-drafts"): one per thread, kept outside the event log
 * (`inbox/reply-drafts/<thread id>.json`), so agents, the MCP, phones' event
 * stream and search never see it.
 */
export interface InboxReplyDraft extends InboxUnsentWords {
  thread_id: string;
  /**
   * Long pastes kept as files beside the words (approval "inbox-paste-attachment"), each an upload not sent
   * yet with where it goes back in `body`. Absent: none (and on a draft an older Inbox wrote).
   */
  files?: InboxDraftFile[];
  /**
   * Who the reply goes to, as the person chose it in the reply box's recipient pill (approval
   * "inbox-reply-recipient"): session ids, the first the one whose message the words answer, the rest
   * sent as tags. Absent: not chosen (the thread's last writer), and on a draft an older Inbox wrote.
   */
  recipients?: string[];
  /** The message the reply quotes (approval "inbox-reply-quote"), kept with the words. Absent: none. */
  quote?: InboxReplyQuote;
  /** The agents tagged with `@` in the words (approval "inbox-tag-agents"), each while its `@label` stands in `body`. Absent: none. */
  tags?: InboxReplyDraftTag[];
}

/** An agent a reply draft tags: its session, and the label its `@` token shows in the words. */
export interface InboxReplyDraftTag {
  session: string;
  label: string;
}

/**
 * A thread mentioned in a reply box (approval "inbox-drag-threads"): a token in the words, carried as an id and a
 * range, never recovered from the words. `label` stands in the draft's words at `at`; an edit inside it ends the
 * mention (the words stay as plain words).
 */
export interface InboxReplyMention {
  /** The mentioned thread (its root message id). */
  thread_id: string;
  /** Its title when it was mentioned: one line, capped (`inboxThreadMentionTitle`). */
  title: string;
  /** What the box shows: the title, with ` · project` when that differs from the reply's project. */
  label: string;
  /** Where `label` starts in the words (UTF-16 offset). */
  at: number;
  /** Its project's name, when known. */
  project?: string;
  /** It was archived when mentioned (read_thread still reads it). */
  archived?: boolean;
  /** The Inbox that holds it (`ibx_…`), when the window knew. Absent: the window's own Inbox. */
  machine?: string;
}

/** The quote a person's reply carries (approval "inbox-reply-quote"): a message of the thread and, when the person selected some, its words. */
export interface InboxReplyQuote {
  /** The quoted message's id. */
  of: string;
  /** The words selected in it, as shown on screen. Absent: the message as a whole. */
  words?: string;
}

/** How many sessions a reply draft names as its recipients: the one it answers and as many tags as a reply takes (any number). */
export const INBOX_REPLY_DRAFT_RECIPIENTS_MAX = INBOX_TAGS_MAX + 1;

/** A session id as a tag (and a reply draft's recipient) names it. */
export const INBOX_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** Whether a reply draft's recipient (an id with no host) can name this session: an id of that shape, or a T3 Code thread's own id. */
export function isInboxRecipientSessionId(value: unknown): value is string {
  return (typeof value === "string" && INBOX_SESSION_ID_PATTERN.test(value)) || isT3ThreadId(value);
}

/** Whether a tag of this host can name this session: a T3 Code thread's own id under `t3` only, an id of that shape under any other. */
export function isInboxTagSessionId(host: unknown, session: unknown): session is string {
  return host === INBOX_T3_HOST ? isT3ThreadId(session) : typeof session === "string" && INBOX_SESSION_ID_PATTERN.test(session);
}

/**
 * A long paste that became a file (approval "inbox-paste-attachment"): where Put back returns its text in the
 * draft's words. `at` is an offset into the words as saved, `lead` what goes before it (the thread-name chip's
 * space), `preview` the tile's name line (the paste's first words). The text itself is the upload's bytes.
 */
export interface InboxDraftPasted {
  at: number;
  lead?: string;
  preview: string;
}

/** A draft's file: an upload not sent yet, and, for a long paste, where it goes back. */
export type InboxDraftFile = InboxUpload & { pasted?: InboxDraftPasted };

/** The longest pasted-text preview a draft keeps, and the longest `lead`. */
export const INBOX_DRAFT_PASTED_PREVIEW_MAX = 200;
export const INBOX_DRAFT_PASTED_LEAD_MAX = 2;

/**
 * The marks a person sets on an agent or a thread that a linked machine may send to this Inbox, the one that owns it
 * (approval "inbox-linked-marks"). The list says them (`marks`), so a linked machine offers a mark on this Inbox's
 * rows only once this Inbox takes it; an older Inbox says none. `cards`: its Board's cards are read through its door
 * and changed there, so a linked machine's Board lists them. `pulls`: its PR board is read through its door, and a
 * PR it lists is closed, reopened or merged there, with its own gh / glab. `file-refs`: a file its agents' messages
 * name is read through its door, and attached to that message there when the person comments on it. `tidy` and
 * `combine` (approval "inbox-multi-select"): a linked machine's window asks this Inbox's sessions to tidy or combine
 * this Inbox's threads, through its door. `pulls-looked` (approval "inbox-pr-dashboard"): the PR page's look at a PR
 * it lists is kept there ("Changed since you looked"). `project-tags`: its projects take tags from a linked machine's
 * window (`projects/:id/tags`, by the tag's name), kept there. `agent-read`: a linked machine's agents read this
 * Inbox's threads and fetch their files through its door (`agent-read`, `agent-file`; inbox-far-read.ts in the server).
 * `agent-search`: they search and list this Inbox's threads too (`agent-search`, `agent-threads`; inbox-far-find.ts).
 * `combine-across` (approval "inbox-combine-across-computers"): a Combine here takes picked threads of a linked
 * machine too (read there, archived there through the outbox), so a linked machine's window offers this Inbox's
 * agents for picks on both. `remove-agent` (approval "inbox-remove-agent-from-thread"): an agent of one of its threads
 * is removed there and put back with Undo (`threads/:id/remove-agent`), so a linked machine's list offers Remove.
 * `artifact-pins` (approval "inbox-artifact-stars"): its threads' artifacts are pinned from
 * a linked machine's window and kept here (`POST artifact-pins` through its door); its list carries its pins to a
 * linked machine (`artifact_pins`), and its Artifacts wall is read through its door (`GET artifacts`).
 * `routines`: its routines are listed, made, changed and run from a linked machine's window through its door
 * (`scheduled…`; inbox-scheduled-machines.ts in the server). `capabilities`: its Settings → Capabilities switches are
 * read and turned from there (`capabilities`; core inbox-capability-switches.ts). `capability-note`: a switch an agent
 * there turns carries `capability_note` (the agent's name), and this Inbox posts its own line for it
 * (inbox-capability-note.ts in the server). `capability-set`: its Capabilities switches are one set with a linked
 * machine's, the newer flip winning on both (its list's `capability_set`; inbox-capability-set.ts in the server); an
 * Inbox without it keeps its own, and `capabilities` and `capability-note` stay for such an older machine's window.
 * `ships` (approval "inbox-ship-mode"): its ships are read, started and stopped through its door (`ships`, `ships/log`,
 * `ships/stop`), so a linked machine's Reviews draws them and offers its agents in Ship's list.
 * `link-through`: its list names the computers it is linked to (`link_through`), and its door brokers, makes the
 * link code for, and takes, a link between two computers linked to one (core inbox-link-through.ts).
 * `linked-reads`: its door serves a linked machine's window a thread's steps, a guided review's whole files, image
 * sides, package changes and Viewed ticks, a referenced file's hover text and file check, and a search with a Tag
 * filter (by any machine's id of the tag), so that window shows them on this Inbox's threads as on its own.
 * `reply-drafts`: a reply draft of one of its threads is kept there, written from a linked machine's window through
 * its door (`threads/:id/draft`, `threads/:id/draft/delete`), and its stream says when one changes (`drafts=1`), so
 * every window of either machine shows the same draft.
 * `decisions`: decision mode works on its threads from a linked machine's window: its door gives the decisions waiting
 * there (`GET decisions`; inbox-decisions-merged.ts in the server). A Can't do it's reason stays the window's own
 * Inbox's comment draft, named by that machine (no door route). A machine without it is never asked: its threads offer no "Decide these N".
 * `canvas`: its door answers a linked machine's reads of its threads' canvases (`threads/:id/canvas`, its files,
 * `canvases`; inbox-canvas.ts in the server). Not yet its writes: a window offers no pen on its threads until then.
 * `thread-name`: its threads are renamed from a linked machine's window (`threads/:id/name`), so that window offers
 * Rename… on them.
 * `unread-ends-read`: its `threads/:id/mark-unread` ends a Mark read too (the owner, 2026-12-01) and takes `undo` and
 * `look_only`. To a machine without it a window sends `unread` first, then `mark-unread`, and undoes with a look and
 * a Mark read (packages/inbox/undoMarkUnread.ts).
 * `agent-rename`: its `threads/:id/name` also takes an agent's `rename_thread` from a linked machine (`agent`, and
 * `subject` with or without `name`). An agent's rename of a thread on a machine without it is refused, nothing sent.
 * `card-create`: its door takes `POST cards`, a New card for one of its agents. A window offers that machine's agents
 * in New card only with it.
 * `card-take`: a card goes from a machine to one of another's agents and back (`route`, `POST cards` with `moved_from`,
 * `cards/:id/moved`). A window offers another machine's agents for a card only when both have it.
 * `cards-move`: its door takes `cards/move`, select mode's bulk move (every one or none). To a machine without it the
 * Board sends each card's own `cards/:id` move, which its outbox holds while it sleeps (packages/inbox/board/bulkMove.ts).
 * `plan-decisions`: its reply route takes a plan card's switched key decisions (`plan.decisions`). A press carrying a
 * switch to a machine without it is refused here, nothing sent (server inbox-plan-decisions-far.ts).
 * `coordinators`: its door answers its live coordinators (`GET coordinators`) and takes the window's presses on them
 * (`coordinators/:id/<action>`), and its stream says `coordinators` when they change (server inbox-coordinators-far.ts).
 * `cloud-move`: its door takes Move to boat, Cancel and Bring back on its agents (`cloud-moves/:session/<action>`, server
 * inbox-cloud-move.ts).
 * `run-steps`: its door answers a launched agent's steps in its turn (`launch/:id/steps`) and takes which of its launches
 * a linked machine's windows show (`launch/steps-watch`); its stream then sends `run-steps` frames for those launches
 * alone (server inbox-machine-run-steps.ts). A window shows a linked machine's rolling lines only with it.
 * `rules`: the person's rules for agents are one list with it (its list's `rules`; server inbox-rules-shared.ts), and
 * its door takes "Don't ask again" on its threads' cards (`messages/:id/questions/:key/dont-ask`). A machine without it
 * shows none on its threads.
 * `cloud-linked`: its door says which of boat and Conductor are linked there (`cloud-accounts/linked`, server
 * inbox-cloud-accounts.ts), for its coordinator's page.
 * `side-chat`: its door answers a linked machine's window the side chat of its threads (`threads/:id/ask`, its chats,
 * and Ask AI's session routes under `ask/ai/`), and its stream says `ask` when one changes (server inbox-machine-ask.ts).
 * A window offers Side on a linked machine's thread only with it.
 * `super`: its door answers its super threads while its switch is on (`super…`, server inbox-super-door.ts), for the
 * sidebar group's merged read (inbox-super-machines.ts).
 * `priority-items`: it keeps agents' items of the Priority ranking for its threads (`threads/:id/priority` with `item`,
 * an agent's answer with `priority_item`) and lists them (`agent-threads?priority=1`). An older one would take an
 * agent's item as the person's own Priority, so it is sent none.
 * `ranking`: its list says the Priority ranking of its threads (`ranking`); a re-rank there keeps
 * what it leaves out, and an agent's `off` leaves another's item.
 * `priority-add`: it keeps the person's own adds to Priority (`threads/:id/priority` with `priority: true`). One before
 * it pins the thread, or does nothing.
 * `subagents`: its door answers a linked machine's window a thread's Claude Code subagents (`threads/:id/subagents`),
 * and its stream says `subagents` when a thread's moved (docs/agent-guides/inbox-subagents.md). While its own switch is
 * off the door answers 404 and nothing is said.
 * `subagents-placed`: its door answers that read for every ordinary thread, switch or not, and places each subagent only
 * on evidence (`placed`). A window asks a linked machine for its subagents only with it; an older one is asked nothing.
 * `looks`: its door answers Review's items and takes Looks good on them (server inbox-looks.ts, docs/agent-guides/inbox-review.md).
 * `comment-was`: a comment's save or removal sent again by itself says which save it was made over (`was`), and is
 * refused (`annotation_changed`) when the comment changed since. A window compares by itself first for one without it.
 * `take-back-asks`: asked whether a reply can be taken back from its agent there, it answers by its connections' claims
 * too, and hands the reply to that agent again when it was not taken back after all (server inbox-far-take-back.ts).
 * `wakes-together`: it takes the older replies that wait with the newest one's wake (`earlier` on `far-wake`), in one
 * write, so an agent is never handed the old words alone (server inbox-far-wakes.ts).
 * `project-writes`: its projects take Rename…, Combine, a picture and Delete from a linked machine's window
 * (`projects/:id/name`, `combine`, `picture`, `delete`), so that window offers them on its projects.
 * `command-by`: it records who made a change by command (`by`: an agent, or `terminal` when that cannot be told) on a
 * thread's removal and Priority add, and refuses a command's rename whose name it saw (`was`) is no longer the name, or
 * whose new name another project has by then. A command refuses to write as an agent to a computer without it.
 * `agent-command`: it takes another agent's start or message by command (`messages` and `threads/:id/tell` with `by`)
 * and marks it as that agent's, never the person's. An older one would store it as the person's, so a command refuses it.
 * `pulls-by`: it records a command's Add PR or Remove on a thread (`threads/:id/pulls` with `by`) as that agent's, never
 * the person's. An older one would store it as the person's, so a command refuses it.
 * `into-turn`: it takes `handed` on `far-delivered`: a reply is in its agent's running turn, not read yet. For an older
 * one the agent's computer says Delivered at once, or the reply could be taken back there and still be read.
 * `done-marks`: it takes Done and Not done on its threads (server inbox-done-route.ts).
 * `agent-done`: an agent's `resolve_message` from a linked machine moves its thread to Done (`threads/:id/agent-done`, server inbox-agent-done.ts).
 * `reply-starts`: it starts the new agents a reply names (`starts`). An older one would drop them without a word.
 * `swarm-starts`: it starts new agents as members of a swarm: `starts` on a new thread, `launch` on `swarm/add`, `swarm`
 * on a reply. An older one refuses the first two and drops the third.
 */
export const INBOX_LINKED_MARKS = ["star", "priority", "agent-face", "agent-name", "take-back", "tags", "cards", "pulls", "tag-colours", "file-refs", "tidy", "combine", "pulls-looked", "branches", "project-tags", "agent-read", "agent-search", "combine-across", "remove-agent", "artifact-pins", "routines", "capabilities", "capability-note", "ships", "tag-across", "capability-set", "link-through", "linked-reads", "reply-drafts", "decisions", "decided", "answered-in-reply", "canvas", "thread-name", "unread-ends-read", "card-priority", "agent-rename", "cards-move", "plan-decisions", "coordinators", "cloud-move", "run-steps", "rules", "cloud-linked", "side-chat", "artifact-thumbnails", "artifact-previews", "super", "subagents", "subagents-placed", "looks", "looks-seen", "approvals", "project-writes", "command-by", "agent-command", "pulls-by", "send-later", "reply-starts", "swarm-starts", "artifact-marks", "priority-items", "ranking", "priority-add", "card-create", "card-take", "comment-was", "into-turn", "take-back-asks", "wakes-together", "done-marks", "agent-done"] as const;
export type InboxLinkedMark = (typeof INBOX_LINKED_MARKS)[number];
/** The mark of an Inbox whose door serves a linked machine's window its reads (`linked-reads` above). */
export const INBOX_LINKED_READS_MARK: InboxLinkedMark = "linked-reads";
/** The mark of an Inbox that keeps the person's rules as one list and takes "Don't ask again" from a linked window (`rules` above). */
export const INBOX_RULES_MARK: InboxLinkedMark = "rules";
/** The mark of an Inbox whose door serves a linked machine's window its launched agents' steps (`run-steps` above). */
export const INBOX_RUN_STEPS_MARK: InboxLinkedMark = "run-steps";
/** The mark of an Inbox whose door serves a linked machine's window the side chat of its threads (`side-chat` above). */
export const INBOX_SIDE_CHAT_MARK: InboxLinkedMark = "side-chat";
/** The mark of an Inbox whose door serves a linked machine's window a thread's subagents (`subagents` above). */
export const INBOX_SUBAGENTS_MARK: InboxLinkedMark = "subagents";
/** The mark of an Inbox that places a thread's subagents on evidence and answers their read for everyone (`subagents-placed` above). */
export const INBOX_SUBAGENTS_PLACED_MARK: InboxLinkedMark = "subagents-placed";
/** The mark of an Inbox that takes "in the running turn, not read yet" from an agent's computer (`into-turn` above). */
export const INBOX_INTO_TURN_MARK: InboxLinkedMark = "into-turn";
/** Whether a linked machine's list marks say it takes `mark` (none known: it does not). */
export const inboxMarksHave = (marks: readonly string[] | null | undefined, mark: InboxLinkedMark): boolean => marks?.includes(mark) === true;

/**
 * A thread pinned to the window's sidebar (approval "inbox-pinned-threads"):
 * window furniture only. Kept in `inbox/pins.json`, in pin order, outside the
 * event log, so agents, the MCP, search and the phone's event stream never
 * see it. A pin changes nothing about the thread: not its section, routing,
 * questions or delivery.
 */
export interface InboxPin {
  thread_id: string;
  pinned_at: string;
}

/** A row on the Drafts page's "Replies not sent" (`GET /api/inbox/drafts` `replies`). */
export interface InboxReplyDraftRow extends InboxListRow {
  /** The reply draft's first words (whitespace folded, at most 160 characters), or null when only picks or comments wait. */
  reply_preview: string | null;
}

export interface InboxDraft extends InboxUnsentWords {
  id: string;
  to: InboxDraftTo | null;
  /** The project it was written in (the chosen session's, or the one open in the list). */
  project: { id: string | null; root: string; name: string } | null;
  files: InboxDraftFile[];
  /**
   * The thread's name the person typed in compose (the chip), as typed.
   * Absent while the chip follows the message (compose's suggestion, worked
   * out again from the body when the draft opens).
   */
  thread_name?: string;
  /**
   * The Board card it was started for (the opened card's Create thread): the
   * Send that sends the draft links the new thread to this card. Absent for
   * any other draft.
   */
  card?: { id: string; title: string };
  /**
   * The pull requests it was started for (Pull requests' Launch an agent): the Send hands them to the new thread.
   * `projects`: the projects of their repository (To offers only those); `ask_line`: the hand-off's guided-review
   * line as it was offered, so a Send whose words no longer hold it is kept as a custom curation.
   */
  pulls?: { keys: string[]; projects: string[]; ask_line: string };
  /** Compose's Board chip was on (approval "inbox-compose-board-chip"): the Send asks the agent to track the work on the Board. */
  board_request?: true;
  /** A draft saved with the old Ship it chip on (before `/ship`): it opens with `/ship` at the head of its words. */
  ship_it?: true;
  /**
   * New coordinator's Coordinator chip was pressed (experimental switch `coordinator`): reopened while the switch is on,
   * it is New coordinator again; off, a plain draft that keeps the field. A reader that does not know it passes it by.
   */
  coordinator?: true;
  /** A coordinator has no thread until its first goal. Keep an unfinished welcome with that goal. */
  coordinator_welcome?: {
    folded?: true;
    workers?: { machine: string; agent: string }[];
    cloud?: { providers: ("boat" | "conductor")[]; rule: string };
    instructions?: string;
  };
  /**
   * Where a new session would start, when the person picked a folder that is no project yet (approval
   * "launch-create-clone", D8/D9): the agent, the machine (null: this computer), the folder as `~/…`, its name, and
   * `create` when the Send makes it. Reopened, the pick comes back, checked again (a folder there by now is no longer made).
   */
  start?: InboxDraftStart;
  /** New message's "Starts in", when the person changed it for this message (it never writes Settings). */
  start_in?: InboxStartIn | typeof INBOX_START_IN_CLAUDE_CLOUD;
  /** With `start_in: "claude-cloud"`: the pairing picked (its `cloud.…` session). */
  pairing?: string;
  /** And the worktree picked for its branch, when not the project's own folder. */
  checkout?: string;
  /** With a runtime `start_in`: the place in it the person picked for this message (approval "starts-in-places"). */
  start_place?: InboxDraftStartPlace;
  /**
   * The Send of exactly these words: its `idempotency_key`, and who To named (`to`). Sent again after a lost answer and
   * a reload, it is the same message. Listed without it once that Send ended unsent, and not listed once it went.
   */
  send?: InboxDraftSend;
}

/** The Send a draft's words go with (`InboxDraft.send`). */
export interface InboxDraftSend {
  key: string;
  to: string;
}

/** A draft's folder pick (`InboxDraft.start`). */
export interface InboxDraftStart {
  agent: string;
  machine: string | null;
  folder: string;
  name: string;
  create?: true;
  /** Clone from a git URL: the repo the Send clones into `folder` (D8, D9). */
  clone?: { url: string; branch?: string };
}

/** A draft's chip: its chosen session is live, has ended, or none was chosen. */
export type InboxDraftStatus = "live" | "ended" | "none";

/** One live session as compose lists it (`GET /api/inbox/sessions`). */
export interface InboxComposeSession {
  /** A coordinator launched this session. New message offers it only in search. */
  coordinator_started?: true;
  /** Not connected: the Inbox started it, and a message wakes or starts it. Additive. */
  started?: true;
  session: string;
  host: string;
  started_at: string;
  last_seen_at: string;
  busy: boolean | null;
  idle_since: string | null;
  /** The thread it last wrote in, or null when it has not written in the Inbox. */
  last_thread: { id: string; subject: string | null; at: string } | null;
  /** Where it works, when that is another folder of a combined project than the group's `root`. */
  root?: string;
  /** Its title as its host keeps it (a poll's `label`, cleaned): the To picker's name for it, display only. Absent when it has none. Additive. */
  label?: string;
  /** The app it runs in when not its host's own (`INBOX_OH_MY_PI_RUNTIME`): its name is that app's (`inboxHostName`). Additive. */
  runtime?: InboxAgentRuntime;
  /** Where it lives, as Rex confirmed it for this answer (`InboxAgentPlace`, never with `show`). Additive. */
  place?: InboxAgentPlace;
  /** The linked git worktree of its project's repository it works in, by its folder's name ("fix-a"). Absent in the main checkout. Additive. */
  worktree?: string;
  inbox_off?: true;
  /** A message goes into the turn it is in now (a Codex the Inbox runs), not after it. Additive. */
  reads_now?: true;
}

/**
 * Where an agent lives, as this computer's Rex last confirmed it (packages/server/inbox-rex.ts): one quiet line,
 * "Rex · <session> / <tab>" in Rex's own names as of that read. `show`: Show in Rex is offered to the window asking: a
 * Rex app that can go to the pane for it is attached to that Rex (this computer's own app for this computer's own
 * window; an app attached from another computer for the tailnet's or a linked machine's) and has not failed a Show
 * since. Additive: absent from an older Inbox, and for an agent whose place Rex does not confirm.
 */
export interface InboxAgentPlace {
  kind: "rex";
  line: string;
  show?: true;
}

/** The longest place line kept from another machine's list. */
const INBOX_AGENT_PLACE_LINE_MAX = 200;

/** A place as an Inbox sent it: its line, and `show` only when `show` is allowed and it is exactly `true`. */
export function inboxAgentPlaceChecked(value: unknown, options: { show: boolean }): InboxAgentPlace | undefined {
  if (!value || typeof value !== "object") return undefined;
  const place = value as Record<string, unknown>;
  if (place.kind !== "rex" || typeof place.line !== "string") return undefined;
  const line = place.line.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, " ").trim().slice(0, INBOX_AGENT_PLACE_LINE_MAX);
  return line ? { kind: "rex", line, ...(options.show && place.show === true ? { show: true as const } : {}) } : undefined;
}

/**
 * What an agent's session runs in (packages/server/inbox-runs-in.ts): a terminal app or host that keeps it, the
 * Inbox's own background, or the cloud. `app`: a plain terminal's own name (`TERM_PROGRAM`). Read by a coordinator's
 * commands, and sent with every listed agent: an agent's tooltip and a coordinator's Threads panel say it.
 */
export interface InboxRunsIn {
  in: "rex" | "herdr" | "t3" | "orca" | "conductor" | "terminal" | "background" | "cloud";
  app?: string;
}

const RUNS_IN_WORDS: Record<InboxRunsIn["in"], string> = { rex: "Rex", herdr: "Herdr", t3: "T3 Code", orca: "Orca", conductor: "Conductor", terminal: "a terminal", background: "the background", cloud: "the cloud" };
/** Terminals by the name they give themselves, when it is not how people write it. */
const TERMINAL_NAMES: Record<string, string> = { Apple_Terminal: "Terminal", "iTerm.app": "iTerm", ghostty: "Ghostty", vscode: "VS Code", WarpTerminal: "Warp" };

/** "Rex", "a terminal (Ghostty)": after "runs in". */
export function inboxRunsInWords(runs: InboxRunsIn): string {
  const app = runs.in === "terminal" && runs.app ? (Object.hasOwn(TERMINAL_NAMES, runs.app) ? TERMINAL_NAMES[runs.app]! : runs.app) : null;
  return app ? `${RUNS_IN_WORDS.terminal} (${app})` : RUNS_IN_WORDS[runs.in];
}

/** What another machine's Inbox said an agent runs in: one this Inbox knows, with a plain app name; else undefined. */
export function inboxRunsInChecked(value: unknown): InboxRunsIn | undefined {
  const runs = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (!runs || typeof runs.in !== "string" || !Object.hasOwn(RUNS_IN_WORDS, runs.in)) return undefined;
  return { in: runs.in as InboxRunsIn["in"], ...(typeof runs.app === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(runs.app) ? { app: runs.app } : {}) };
}

/** Live sessions grouped by the project they work in; `id` null for a folder the Inbox has not seen yet. */
export interface InboxComposeProject {
  project: { id: string | null; name: string; root: string };
  sessions: InboxComposeSession[];
}

/**
 * What is known of an agent in the cloud from messages that came anyway; nobody was asked for it
 * (packages/server/inbox-cloud-facts.ts).
 */
export interface InboxCloudFacts {
  /** Its machine. `reckoned`: asleep by the clock, as the time it stays up was over; boat doesn't say when it happens. */
  machine?: { state: "awake" | "asleep" | "waking" | "gone"; since: string; reckoned?: true };
  /** What its machine has cost since `since` (boat: this calendar month, UTC), as of `at`. Known once someone looked. */
  cost?: { dollars: number; since: string; at: string };
  /**
   * How busy its machine was at `at`, in percent, and the programs that used it most, by name alone (a command line may
   * hold a secret). Known for a while after someone asked about this one agent.
   */
  load?: { at: string; cpu: number; memory: number; memory_mb?: number; disk?: number; disk_gb?: number; programs: { name: string; cpu: number; memory_mb: number }[] };
  /** How much its conversation holds, and how much it can (null: not said), as of `at`. */
  conversation?: { tokens: number; window: number | null; at: string };
  /** Its commits that came into the person's folder. */
  work?: { commits: number; last_at: string };
  /** Work of its that is not there: still on its machine, waiting to go into the folder, or kept beside the person's own. */
  not_here?: ("machine" | "waits" | "beside")[];
}

/**
 * One agent of a machine, as the list model names it for the sidebar's Agents section (`GET /api/inbox/threads`'
 * `agents`; packages/server/inbox-agents-list.ts) and the list's Agents view. An agent is a live session, a session
 * that owns a thread waiting on the person (ended or not), a session that ended in the last seven days
 * (`INBOX_AGENTS_ENDED_DAYS`), or a session the Inbox launched (a stopped one is idle).
 */
export interface InboxAgent {
  /** Stable while the agent lasts: the launch id for a session the Inbox launched, else the session id. */
  id: string;
  /** The session it runs as now (a launch's placeholder `launch:<id>` until it started). */
  session: string;
  /**
   * The session ids its conversation had before (a poll's `continues`, nearest first; additive, absent when none):
   * the host gave the conversation a new session id. One of them that still polls is listed as its own agent too.
   */
  continues?: string[];
  /**
   * Set when the Inbox launched it: the launch's id and its thread; whether the host started it (`started`), its
   * run line's state (`run`, null: no line) and the name of the scratch folder its Delete removes (`scratch`, null in
   * a project), absent from an older Inbox. `adopted`: the Inbox only resumed it (the saved line's Resume), a session
   * it did not start: no Delete for it, as for an agent it did not launch. `turn_error`: its `failed` line is a turn
   * that ended in an error, not a failed start (its session runs on: Stop as at rest).
   * `stopped`: who stopped its session; absent for one whose `run` only reads stopped (idle since an Inbox restart, or
   * maybe still running). Additive.
   */
  launch?: { id: string; thread_id: string; started?: boolean; run?: InboxRunState | null; turn_error?: true; stopped?: 'you' | 'other'; scratch?: string | null; inner?: InboxLaunchInner; rex?: true; t3?: true; orca?: true; adopted?: true };
  /** `claude-code`, `codex`, `pi`, ... (`InboxAuthor.host`); null when nothing said. */
  host: string | null;
  /** The app it runs in when not its host's own (`INBOX_OH_MY_PI_RUNTIME`): its name is that app's (`inboxHostName`). Additive. */
  runtime?: InboxAgentRuntime;
  /** Its title as its connection last said it (the To picker's name). Absent when none. */
  label?: string;
  /**
   * A cloud session under an environment pairing (inbox-cloud.ts `claude-environment`): the environment it calls
   * through (the pairing's session id and name) and the repository and branch it said it works on. Additive.
   */
  cloud_session?: InboxAgentCloudSession;
  /**
   * The title its host generated for the session (Claude Code's own session title; INBOX_TITLE_POLL_FIELD), the
   * last one its connection read. Its name when it has no `label`. Absent when none. Additive.
   */
  title?: string;
  /**
   * The thread it got first (the first message it wrote, or a person's to it; a launch's own thread), with that
   * thread's name: its name when it has neither `label` nor `title`. The same thread however many it writes in
   * later. Absent when none is known. Additive.
   */
  first_thread?: { id: string; name: string };
  /** The project it works in (`id` null for a folder the Inbox has no project for); null when it never said where. */
  project: { id: string | null; name: string } | null;
  /**
   * `waiting`: it owns `waiting` threads in Stopped on you, Holding up work or Waiting on you (whatever else it does);
   * else `working` (a turn runs, or a launch is starting), `idle` (live, or a launch that is stopped), `ended`.
   */
  state: "waiting" | "working" | "idle" | "ended";
  inbox_off?: true;
  /** How many of its threads wait on the person (0 when none). */
  waiting: number;
  /** Its session is live now (polls, or a launch that a reply starts again); false for an ended one. */
  live: boolean;
  /** When it started; null when this Inbox never heard it start (it only owns a waiting thread). */
  started_at: string | null;
  /** When this Inbox last heard from it (a poll, a state change, an Inbox tool call, its latest message); null when never. */
  last_seen_at: string | null;
  model?: string;
  effort?: string;
  context?: number;
  /** Pi: what its model runs on, as its latest poll said (live only). Absent: not said. Additive. */
  runs_on?: InboxRunsOn;
  /**
   * It runs in T3 Code, on this agent now, as T3 says (live only): `agent` is its id here (`claude-code`, `codex`, …),
   * null for one this Inbox has none for. Its model, effort and context are in their own fields. Additive.
   */
  in_t3?: { agent: string | null; name: string };
  /** Where it lives (`InboxAgentPlace`): a Rex pane Rex confirmed for this read. Absent when none. Additive. */
  place?: InboxAgentPlace;
  /** What it runs in now (`InboxRunsIn`), for its tooltip and Conductor's badge. Absent: not known, or not running. Additive. */
  runs_in?: InboxRunsIn;
  /**
   * It runs on a machine of the person's boat account (`InboxLaunchRecord.boat`): boat's badge on its icon, and that
   * machine's own place in the machine graph. `machine`: boat's id for it; null while it is being made. Additive.
   */
  boat?: { machine: string | null };
  /** What is known of it in the cloud without asking it (`InboxCloudFacts`). On a coordinator's and a linked machine's reads of one thread only. Additive. */
  cloud?: InboxCloudFacts;
  /** Moved to the person's boat account, or on its way there or back (`InboxAgentMoved`). Absent: here. Additive. */
  moved?: InboxAgentMoved;
  /**
   * What that confirmed Rex pane says the agent is doing (OSC 7501's root record, state and kind only), when it says
   * more than the Inbox knows: `blocked` (`state` then `waiting`), `done` or `error` (`state` idle). This
   * computer's own window only. Additive.
   */
  rex_status?: { state: "blocked" | "done" | "error"; kind?: "permission" | "question" | "auth" };
  /**
   * The status mark on its icon (the owner's "jelly" marks): only for a session the Inbox started in Rex while
   * "Start new agents in" is Rex, as its pane's status record said at a read of the last few seconds (none when stale
   * or missing: today's icon). This computer's own window only. Additive.
   */
  rex_mark?: InboxRexMark;
  /**
   * The status mark for any agent (owner, 2026-11-18, "steps 1 and 2 together"), from what this Inbox knows of it
   * (packages/server/inbox-agent-mark.ts): it waits on the person in its terminal (its connection said so: `blocked`
   * with `permission` or `question`, `where: "terminal"`), a thread of it waits on the person here (`blocked`,
   * `where: "inbox"`), a turn runs (`working`), or it is at rest on a host that reports turns (`idle`). Never `done`,
   * never from silence; none for an ended agent or a host that reports nothing about turns. Always sent; a window
   * draws it only while the person's "Agent status" setting is on (`InboxAgentsGroup.status_marks`), and a fresh
   * `rex_mark` wins over it. Additive.
   */
  status_mark?: InboxAgentMark;
  /**
   * Live, and its host reports nothing about its turns (Codex, Qwen Code, T3 Code, Antigravity, an MCP-only agent):
   * neither working nor idle is known, so the window says neither. Absent otherwise. Additive.
   */
  turns_unknown?: true;
}

/**
 * An agent's status mark from what the Inbox knows (`InboxAgent.status_mark`): the jelly marks' states it can claim.
 * No idle (owner ruling, 2026-11-18): an agent at rest draws no mark.
 */
export interface InboxAgentMark {
  state: "working" | "blocked";
  /** For `blocked` in its terminal: a permission prompt or a question. */
  kind?: "permission" | "question";
  /** For `blocked`: where it waits on the person, here in the Inbox (a thread) or in its own terminal. */
  where?: "inbox" | "terminal";
}

/** A status mark as another machine or Inbox sent it: null unless it is one this Inbox knows. */
export function inboxAgentMarkChecked(value: unknown): InboxAgentMark | null {
  const mark = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const state = mark?.state;
  if (state !== "working" && state !== "blocked") return null;
  if (state !== "blocked") return { state };
  if (mark!.where === "terminal" && (mark!.kind === "permission" || mark!.kind === "question")) return { state, kind: mark!.kind, where: "terminal" };
  return mark!.where === "inbox" ? { state, where: "inbox" } : null;
}

/** A Rex pane's status as a mark: OSC 7501's state, and for `blocked` its kind. */
export interface InboxRexMark {
  state: "idle" | "working" | "done" | "blocked" | "error";
  kind?: "permission" | "question" | "auth";
}

/** A mark as another machine or Inbox sent it: null unless it is one this Inbox knows. */
export function inboxRexMarkChecked(value: unknown): InboxRexMark | null {
  const mark = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const state = mark?.state;
  if (state !== "idle" && state !== "working" && state !== "done" && state !== "blocked" && state !== "error") return null;
  const kind = state === "blocked" && (mark!.kind === "permission" || mark!.kind === "question" || mark!.kind === "auth") ? mark!.kind : null;
  return { state, ...(kind ? { kind } : {}) };
}

/** The most agents a list names per machine; `total` says how many there are past that. */
export const INBOX_AGENTS_LISTED_MAX = 40;

export interface InboxAgentCloudSession {
  environment: { id: string; name: string };
  repo?: string;
  branch?: string;
  /** Its page on claude.ai (`inboxCloudSessionUrl`). Additive. */
  url?: string;
}

/** A cloud session's facts as another Inbox sent them: only well-formed strings, cut to the lengths a label takes. */
export function inboxAgentCloudSessionChecked(value: unknown): InboxAgentCloudSession | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const env = raw.environment && typeof raw.environment === "object" ? (raw.environment as Record<string, unknown>) : null;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const id = text(env?.id, 64);
  const name = text(env?.name, 60);
  if (!id || !name) return null;
  const repo = text(raw.repo, 120);
  const branch = text(raw.branch, 200);
  const url = typeof raw.url === "string" && /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]{1,128}$/.test(raw.url) ? raw.url : null;
  return { environment: { id, name }, ...(repo ? { repo } : {}), ...(branch ? { branch } : {}), ...(url ? { url } : {}) };
}

/**
 * An agent as another machine (or an older or newer Inbox) sent it, with its names checked: a `label`, `title` or
 * `first_thread` that is not text is dropped, the rest of the agent kept.
 */
export function inboxAgentNamesChecked(agent: InboxAgent, options: { show: boolean } = { show: false }): InboxAgent {
  const { label, title, first_thread, place, rex_status, rex_mark, status_mark, turns_unknown, cloud_session, ...rest } = agent as InboxAgent & Record<string, unknown>;
  const cloud = inboxAgentCloudSessionChecked(cloud_session);
  const mark = inboxRexMarkChecked(rex_mark);
  const statusMark = inboxAgentMarkChecked(status_mark);
  const thread = first_thread as unknown as Record<string, unknown> | null | undefined;
  const where = inboxAgentPlaceChecked(place, options);
  const status = rex_status && typeof rex_status === "object" ? (rex_status as Record<string, unknown>) : null;
  const statusState = status && (status.state === "blocked" || status.state === "done" || status.state === "error") ? status.state : null;
  const statusKind = statusState === "blocked" && (status!.kind === "permission" || status!.kind === "question" || status!.kind === "auth") ? status!.kind : null;
  return {
    ...rest,
    ...(where ? { place: where } : {}),
    ...(statusState ? { rex_status: { state: statusState, ...(statusKind ? { kind: statusKind } : {}) } } : {}),
    ...(mark ? { rex_mark: mark } : {}),
    ...(statusMark ? { status_mark: statusMark } : {}),
    ...(turns_unknown === true ? { turns_unknown: true as const } : {}),
    ...(typeof label === "string" ? { label } : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(cloud ? { cloud_session: cloud } : {}),
    ...(thread && typeof thread === "object" && typeof thread.id === "string" && typeof thread.name === "string" ? { first_thread: { id: thread.id, name: thread.name } } : {}),
  } as InboxAgent;
}

/** A cloud launch keeps its badge even when stopped. Add Conductor cloud launches here when their records land. */
export function inboxAgentLaunchCloud(agent: Pick<InboxAgent, "boat">): InboxCloudProvider | null {
  return agent.boat ? "boat" : null;
}

/** One cloud badge, including a moved agent until it gets back. */
export function inboxAgentCloudProvider(agent: Pick<InboxAgent, "boat" | "moved">): InboxCloudProvider | null {
  const { moved } = agent;
  return inboxAgentLaunchCloud(agent) ?? (moved?.state === "there" || moved?.state === "back" ? moved.to : null);
}

export type InboxAgentBadge = InboxCloudProvider | "conductor-app";

/** A cloud launch or move takes precedence over what the session reports about its app. */
export function inboxAgentBadge(agent: Pick<InboxAgent, "boat" | "moved" | "runs_in">): InboxAgentBadge | null {
  return inboxAgentCloudProvider(agent) ?? (agent.runs_in?.in === "conductor" ? "conductor-app" : null);
}

/**
 * One machine's agents on the list model (`agents`, one group per machine), in a fixed order: the newest first seen
 * first, an agent keeping its place whatever it does. At most `INBOX_AGENTS_LISTED_MAX`; past that, the ones waiting
 * on the person stay listed.
 */
export interface InboxAgentsGroup {
  /** The machine (its `ibx_` id), on the merged view (`machines=1`) only. */
  machine?: string;
  agents: InboxAgent[];
  /** Every agent of the machine, those past the cap included. */
  total: number;
  /** How many of `total` ended today (each `ended`). */
  ended_today: number;
  /** A linked machine's, on the merged view: another number once its live sessions may have moved. Additive. */
  sessions_rev?: number;
  /**
   * A linked machine's faces and given names for its agents, as kept there (`inbox/agent-faces.json`; approval
   * "inbox-linked-marks"): in that machine's group on the merged view, and in its own group when a linked machine reads
   * its list. Absent from an older Inbox. `faces_rev` is that file's `rev`.
   */
  faces?: Record<string, InboxAgentFaceEntry>;
  faces_rev?: number;
  /**
   * The machine keeps a tile choice (`InboxAgentFaceEntry.tile`; approval "inbox-generated-agent-icons"). Absent from
   * an Inbox from before tiles: the window then draws and offers that machine's agents what it can keep (no tile).
   */
  face_tiles?: true;
  /**
   * The person's "Agent status" setting is on (config.json `inboxAgentStatus`; off by default): the windows draw every
   * agent's `status_mark`. On this Inbox's own group only; absent when off, and from an older Inbox. Additive.
   */
  status_marks?: true;
  /**
  /** This machine offers Move to boat: its boat account is linked (and `INBOX_CLOUD_MOVE_OFFERED`). Additive. */
  boat?: true;
  /**
   * The agents past the cap that a coordinator works with: its chat's and its threads'. Only while the `coordinator`
   * switch is on, in the list this Inbox's own windows and a linked computer read (never a phone's), for what draws a
   * coordinator (agentsList.ts `withPastCap`); never among the sidebar's 40. Absent when none. Additive.
   */
  past_cap?: InboxAgent[];
  /**
   * The ids its agents on boat past the cap are known by (session, earlier sessions, `launch:<id>`): all that boat's
   * badge on an icon needs, in every window and on a phone, without their records. Absent when none. Additive.
   */
  boats?: string[];
  /** Other place badges past the cap, keyed by badge. Boat retains its original field for older readers. */
  places?: { "conductor-app"?: string[]; conductor?: string[] };
  /**
   * The sessions of its unfinished Board cards' agents that this machine knows ended. A card's agent that is in neither
   * this nor `agents` may still work (heard only through tool calls): nothing is said of it. Absent when none. Additive.
   */
  cards_ended?: string[];
}

export function inboxCardsEndedChecked({ cards_ended: raw }: { cards_ended?: unknown }): Pick<InboxAgentsGroup, "cards_ended"> {
  const ids = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id !== "" && id.length <= 200) : [];
  return ids.length ? { cards_ended: ids } : {};
}

/** Only session and launch ids, including those from an older linked machine that only sends boat ids. */
export function inboxBadgeIdsChecked(group: Pick<InboxAgentsGroup, "boats" | "places">): Pick<InboxAgentsGroup, "boats" | "places"> {
  const ids = (raw: unknown) => Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id !== "" && id.length <= 200) : [];
  const boats = ids(group.boats);
  const places: NonNullable<InboxAgentsGroup["places"]> = {};
  for (const badge of ["conductor-app", "conductor"] as const) {
    const checked = ids(group.places?.[badge]);
    if (checked.length) places[badge] = checked;
  }
  return { ...(boats.length ? { boats } : {}), ...(Object.keys(places).length ? { places } : {}) };
}

/** A press of Trust and start, on `POST /api/inbox/messages`'s `to.launch.trust`: what the person was offered. The press is the consent. */
export interface InboxLaunchTrust {
  /** The folder the trust lands on. */
  folder: string;
  /** Its reading as the window had it: `[]` when none was read yet, so a folder with any fact answers `trust_warning_changed`. */
  facts: string[];
}

/**
 * A folder compose would Trust and start. Every entry has `folder`, the one the trust lands on (a repository's root, a
 * scratch root), which can differ from the folder picked. Only the folder picked in To has `facts`, the short lines the
 * details show (none: a clean folder, no circle), and `warns`: a fact beyond "the whole repository" (the warning colour).
 */
export interface InboxLaunchUntrusted {
  folder: string;
  facts?: string[];
  warns?: boolean;
}

/**
 * Why an agent can't start on a machine: its CLI is not there (`missing`), older than launch needs (`too_old`),
 * Plannotator's plugin is not on (`plugin_off`) or its Inbox tool is off (`tool_off`), or it is not signed in
 * (`signed_out`). `unknown`: the check itself failed.
 */
export type InboxLaunchNotReady = "missing" | "too_old" | "plugin_off" | "tool_off" | "signed_out" | "unknown";

/**
 * Additive, on a `too_old` entry of `not_ready` (approval "new-message-holds-old-claude-code", 2026-11-30): the agent's
 * CLI is too old for the plugin that carries its messages, so a session started now would never answer. New message
 * still offers it in To, and holds Start with these facts: `version`, what its `--version` said; `needs`, the version
 * that makes Start work (the higher of CLAUDE_CODE_MOD_MIN_VERSION and launch's own floor); `plannotator`, the release this Inbox runs. Only Claude Code, with
 * Plannotator's plugin, its mod and its Inbox tool on; an older window says the entry's `too_old` words.
 */
export interface InboxLaunchHeld {
  version: string;
  needs: string;
  plannotator: string;
}

/**
 * Compose's launch block (`GET /api/inbox/sessions` `launch`, only while
 * `inboxLaunch.enabled`, on unless false): the agents To offers to start (only those
 * available: no grey rows), and the projects the folder menu lists, the most
 * recently active first, each with whether its folder is still there.
 */
export interface InboxComposeLaunch {
  /**
   * `scratch_trusted: false`: the agent does not trust the scratch root yet. `untrusted`: only for the owner's window,
   * the folders the agent does not trust and the owner can trust from here, by project id, the scratch root under
   * `INBOX_SCRATCH_PICK`. No entry for a trusted folder, the home folder, the root or a folder above home.
   * `adopts` (additive): it resumes a session this Inbox never started, so a reply to one that ended offers Resume.
   */
  agents: { agent: InboxLaunchAgent; name: string; scratch_trusted?: boolean; untrusted?: Record<string, InboxLaunchUntrusted>; choices?: InboxLaunchChoices; adopts?: true }[];
  /** The kind the person started last on this machine, from New message or a reply. Absent: none yet, or an older Inbox. */
  last_agent?: InboxLaunchAgent;
  /** `slow`: the project is on a network drive that isn't answering now (approval "inbox-launch-any-folder"). */
  projects: { id: string; name: string; root: string; exists: boolean; slow?: true }[];
  /**
   * Additive (remote launch): the agents this machine has a host for but can't start now, and why, so a linked
   * machine's window can say so with this machine's name (`inboxLaunchNotReadyWords`). `over_ssh`: this Inbox was
   * started over SSH, which is why Claude Code reads as signed out (macOS keeps its login locked for SSH).
   */
  not_ready?: { agent: InboxLaunchAgent; name: string; code: InboxLaunchNotReady; over_ssh?: true; held?: InboxLaunchHeld }[];
  /** The folder menu's "New scratch folder": the root new scratch folders go in (Settings → Agents). Absent from an older Inbox. */
  scratch?: { root: string };
  /**
   * Clone from a git URL (approval "launch-create-clone"): where a clone goes on this machine with no other choice
   * (its real path): the folder last cloned into here, else where most of its projects live, else home. Absent from an older Inbox.
   */
  clone?: { into: string };
  /**
   * The drives mounted besides the machine's own disk (approval "inbox-launch-any-folder"): the folder menu's drive
   * rows and the folder browser's places. `network`: a network drive. Absent from an older Inbox (home only there).
   */
  drives?: { path: string; name: string; network?: true; shortcut?: false }[];
  /** macOS: this machine's own window may offer "Choose in Finder…". Absent elsewhere and from an older Inbox. */
  finder?: true;
  /** New message's "Starts in" (approval "new-message-starts-in"): where a new session can start on this machine. Absent from an older Inbox. */
  start_in?: InboxComposeStartIn;
}

/**
 * Where a new agent starts: Settings → Agents' "Start new agents in" (config.json `inboxLaunch.startIn`), or New
 * message's "Starts in" for one message (`POST /api/inbox/messages` `to.launch.start_in`; a draft's `start_in`).
 * `inbox`: in the background.
 */
export type InboxStartIn = "inbox" | InboxStartInPlace | "boat" | InboxStartInOwn;
export type InboxStartInPlace = "orca" | "rex" | "t3";
export type { InboxStartInOwn } from "./inbox-own-start";
// The own start commands' names, limits and words, through this module (no export of their own in core's map).
export {
  isInboxStartInOwn,
  inboxOwnStartName,
  inboxOwnStartNameOk,
  inboxOwnRunWords,
  inboxOwnStopTip,
  inboxOwnStartNothing,
  INBOX_OWN_STARTS_MAX,
  INBOX_OWN_START_NAME_MAX,
  INBOX_OWN_START_ARGS_MAX,
  INBOX_OWN_START_ARG_MAX,
  INBOX_OWN_START_TIMEOUT_MS,
  type InboxOwnRunLink,
} from "./inbox-own-start";
/** The agents that can run on a boat machine (server inbox-launch-boat.ts). */
export const INBOX_BOAT_AGENTS: readonly InboxLaunchAgent[] = ["claude-code", "codex"];
/** The places besides the background, in the order New message lists them: a new runtime is one more entry here. */
export const INBOX_START_IN_PLACES: readonly InboxStartInPlace[] = ["orca", "rex", "t3"];
/** `own:<name>`: an entry of config.json's `inboxStarts` (inbox-own-start.ts), never Settings → Agents' setting. */
export const isInboxStartIn = (value: unknown): value is InboxStartIn => value === "inbox" || value === "boat" || (INBOX_START_IN_PLACES as readonly unknown[]).includes(value) || isInboxStartInOwn(value);

/**
 * `InboxComposeLaunch.start_in`: the machine's own choice in Settings → Agents (`default`), and each place with the
 * agents that can start there and whether it is on the machine now (`here`: Rex's app attached as its last read
 * said, T3 Code's `t3` or Orca's command found; nothing is run or opened to know it). `here: null`: not known yet
 * (Rex not read since the Inbox started); New message treats it as there, as a Send to the setting would try it.
 */
export interface InboxComposeStartIn {
  default: InboxStartIn;
  places: { id: InboxStartInPlace; agents: InboxLaunchAgent[]; here: boolean | null }[];
  /** This Inbox lists each runtime's own places when asked (`GET /api/inbox/launch/places`). Absent from an older Inbox: New message offers only the default place. */
  lists?: true;
  /** config.json's `inboxStarts` (issue #4209): the person's own start commands, by name, for any agent. Absent: none. */
  own?: { id: InboxStartInOwn; name: string }[];
  /**
   * `boat`: a machine of the person's boat account (server inbox-launch-boat.ts), offered only while that computer has
   * boat linked, for `agents` (`INBOX_BOAT_AGENTS`). `only`: of those, the ones that can't start on that computer itself
   * (not installed or not signed in there): they start on boat, and nowhere else. Absent: boat isn't linked there (or
   * an older Inbox).
   */
  boat?: { agents: InboxLaunchAgent[]; only?: InboxLaunchAgent[] };
  /** Claude cloud (`INBOX_START_IN_CLAUDE_CLOUD`). Absent: that computer never starts one (Windows, an older Inbox). */
  claude_cloud?: InboxComposeClaudeCloud;
}

/**
 * New thread's "Claude cloud": a session on claude.ai for a project's checkout, through a pairing
 * (`to.launch.start_in: "claude-cloud"` with `pairing`). Only ever a pick for one message, so not an `InboxStartIn`.
 */
export const INBOX_START_IN_CLAUDE_CLOUD = "claude-cloud" as const;
export interface InboxComposeClaudeCloud {
  agents: InboxLaunchAgent[];
  ready: boolean;
  /** With `ready` false: why. */
  blocked?: string;
  /** `connected`: a session has called in through it, so its setup is proven. */
  pairings: { session: string; name: string; connected: boolean }[];
}

/**
 * A repository a Claude cloud session can start from (`GET /api/inbox/launch/cloud-repos`). `repo`: `owner/name` of its
 * `origin`, or the project's name without one. `uploads`: Claude starts from a copy of the folder, not from GitHub:
 * `origin` is not on github.com, or the last start here was one. `checkouts`: the branches its folders have checked out.
 */
export interface InboxCloudRepo {
  repo: string;
  github: boolean;
  uploads?: true;
  checkouts: InboxCloudRepoCheckout[];
}
/** `folder`: a worktree (`to.launch.checkout`); absent, the project's own folder. `branch` null: at `commit`, on no branch. */
export interface InboxCloudRepoCheckout {
  project_id: string;
  folder?: string;
  branch: string | null;
  commit?: string;
}

/**
 * Where in the chosen runtime one new session starts (approval "starts-in-places"), for one message only
 * (`to.launch.place`, beside `to.launch.start_in`; a draft's `start_place`). Absent: the runtime's default place (the
 * folder's Orca workspace, a new tab in the Inbox's Rex session, a new T3 thread in the project folder).
 * `orca_workspace`: an Orca workspace's id; `rex_session`: a Rex session's id (`session:<uuid>`), the person's own
 * too; `rex_new_session`: a new Rex session; `t3_worktree`: a new T3 worktree from that branch.
 */
export type InboxStartPlace = { orca_workspace: string } | { rex_session: string } | { rex_new_session: true } | { t3_worktree: { base: string } };

/** One place `GET /api/inbox/launch/places` lists. `whose` (Rex): the Inbox made that session, or it is the person's. `default`: the runtime's default place for this project. */
export interface InboxStartPlaceItem {
  place: InboxStartPlace;
  name: string;
  sub?: string;
  whose?: "inbox" | "yours";
  default?: true;
}

/** `GET /api/inbox/launch/places`: a runtime's places for one project, read when asked. `unavailable`: they could not be read in time (the default place still stands). */
export interface InboxStartPlaces {
  start_in: InboxStartInPlace;
  places: InboxStartPlaceItem[];
  unavailable?: true;
}

/** A draft's place pick (`InboxDraft.start_place`): the place and the words the button shows for it. */
export interface InboxDraftStartPlace {
  place: InboxStartPlace;
  name: string;
}

/**
 * The first Plannotator release whose Claude Code mod reports `plugin` on its
 * bridge poll (packages/server/inbox-restart.ts). A new mod ALWAYS sends the
 * field (version or root null when it could not read them), so a poll without
 * it means a mod older than this. Must merge before the version bump to it.
 */
export const INBOX_PLUGIN_REPORTS_LOADED_SINCE = "0.28.24";

/**
 * The first Plannotator release whose Claude Code mod has Send now (#1968).
 * A session that loaded this or newer already has Send now, so a missing Send
 * now there has another cause (its own Ask question holds the turn, the engine
 * refused a row) and the reply line never blames the plugin for it.
 */
export const INBOX_SEND_NOW_SINCE = "0.28.24";

/**
 * Whether a session that loaded `version` (null: unknown, an older mod)
 * predates Send now. A version that is not a plain release (a development
 * build) is taken as having it.
 */
export function inboxLoadedPredatesSendNow(version: string | null | undefined): boolean {
  if (version === null || version === undefined || version === "") return true;
  const parts = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!parts) return false;
  const min = INBOX_SEND_NOW_SINCE.split(".").map(Number);
  const have = parts.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== min[i]!) return have[i]! < min[i]!;
  }
  return false;
}

/**
 * The oldest Claude Code engine the mod offers Send now on (a copy of the
 * mod's `SESSION_APPEND_MIN_ENGINE`, apps/hook/hooks/mod/inbox.ts; the mod's
 * send-now-engine test keeps them equal). The restart line under a reply uses
 * it only to stay quiet where a restart would not bring Send now (an engine
 * too old for it); the window never says so (owner, 2026-10-19).
 */
export const INBOX_SEND_NOW_MIN_ENGINE = "2.1.301";

/** Whether a reported engine version is too old for Send now; false when it is unknown or unreadable. */
export function inboxEngineTooOldForSendNow(version: string | null | undefined): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(typeof version === "string" ? version.trim() : "");
  if (!parts) return false;
  const min = INBOX_SEND_NOW_MIN_ENGINE.split(".").map(Number);
  const have = parts.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== min[i]!) return have[i]! < min[i]!;
  }
  return false;
}

/**
 * The oldest Claude Code that loads Plannotator's mod, and so has the
 * `plannotator_inbox` tool and the reply wake: the first with hooks modules
 * (below it there are none). The mod's one `tool.run` hook, which
 * 2.1.287-2.1.325 refuse a whole module for (#3915), lives in the companion
 * plugin `plannotator-run`, so the main module loads from here; see "Version
 * skew" in docs/agent-guides/claude-code-mod.md. Lower than launch's own floor
 * (CLAUDE_LAUNCH_MIN_VERSION, 2.1.314). The one copy in code: Settings →
 * Agents and the first-run screen read it.
 */
export const CLAUDE_CODE_MOD_MIN_VERSION = "2.1.287";

/**
 * Whether a Claude Code version (a `claude --version` line such as
 * `2.1.280 (Claude Code)`) is older than CLAUDE_CODE_MOD_MIN_VERSION; false
 * when it is unknown or unreadable, so only a version known to be too old counts.
 * The version must be followed by ` (Claude Code)`, as every Claude Code prints it: another
 * program named `claude` printing a bare `0.4.2` is unknown, not an old Claude Code.
 */
export function claudeCodeTooOldForMod(version: string | null | undefined): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)\S*\s+\(Claude Code\)/.exec(typeof version === "string" ? version.trim() : "");
  if (!parts) return false;
  const min = CLAUDE_CODE_MOD_MIN_VERSION.split(".").map(Number);
  const have = parts.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== min[i]!) return have[i]! < min[i]!;
  }
  return false;
}

/**
 * Settings → Prompts (approval "inbox-prompts-page", #2194): what Plannotator
 * tells agents, as `GET /api/inbox/settings` carries it in `prompts`.
 */
/**
 * What an MCP client keeps of the Inbox's server instructions, from its `initialize` `clientInfo`:
 * Claude Code before 2.1.296 (or a client that does not say who it is) 2,048 characters, Claude Code
 * 2.1.296 and later 4,096, any other client no known cut (packages/server/inbox-mcp-instructions.ts).
 */
export type InboxMcpTier = "claude_code_old" | "claude_code" | "other";

export const INBOX_PROMPT_HOSTS = ["claude-code", "pi", "opencode"] as const;
export type InboxPromptHost = (typeof INBOX_PROMPT_HOSTS)[number];

/** One of the plan, review and annotate prompts (config.json `prompts.<group>.<name>`), read-only in the window. */
export interface InboxPromptItem {
  /** `prompts.<group>.<name>`, the config.json key. */
  key: string;
  group: "plan" | "review" | "annotate";
  /** The group's heading: Plan, Code review, Annotate. */
  group_label: string;
  label: string;
  /** Plannotator's own text. */
  default: string;
  /** The text in effect for an agent without its own: config.json's, else the default. */
  text: string;
  /** config.json sets this prompt (the shared text, or one agent's own). */
  custom: boolean;
  /** The agents config.json gives their own text for this prompt (`prompts.<group>.runtimes.<agent>.<name>`). */
  runtimes: string[];
  /** A fact about the default, shown while it is in effect ("OpenCode has a shorter default."). */
  note: string | null;
}

export interface InboxPromptsSettings {
  /** The Inbox reminder at session start (config.json `prompts.inbox`). */
  reminder: {
    /** `prompts.inbox.reminder`: the person's shared text, or null (the default). */
    shared: string | null;
    /** `prompts.inbox.runtimes.<agent>.reminder`: an agent's own text (it wins), or null. */
    runtimes: Record<InboxPromptHost, string | null>;
    /** The built-in lines: for hosts whose reply comes back by itself, and for those without it (OpenCode 1). */
    defaults: { wake: string; no_wake: string };
    /** The most characters a custom reminder may hold; a longer one is refused. */
    max: number;
    /** Whether each agent gets a reminder at all (`inboxReminder`, with the Inbox tool). */
    on: Record<InboxPromptHost, boolean>;
    /**
     * Whether each agent's reply comes back by itself, so its default is `defaults.wake`;
     * false: the no-wake default (OpenCode 1). Absent from an older Inbox: all true.
     */
    wakes?: Record<InboxPromptHost, boolean>;
    /**
     * Text config.json holds that is over `max` and so is ignored (the agent gets the
     * next text in line): its length, else null. Absent from an older Inbox.
     */
    over?: { shared: number | null; runtimes: Record<InboxPromptHost, number | null> };
  };
  /** The plan, review and annotate prompts, in the order the page lists them. */
  others: InboxPromptItem[];
  /**
   * Guided Review standing instructions (`${dataDir}/guide-instructions.md`, the file the review UI's
   * guide launch and VS Code edit too): added after the built-in method in every guide's brief.
   * `text` null: none (Default). Absent from an older Inbox.
   */
  guide?: { text: string | null; max: number };
  rules?: {
    shared: string | null;
    runtimes: Record<InboxPromptHost, string | null>;
    /**
     * The rules an agent saved through `add_rule` (or in answer to the person's "Don't ask again"), one per rule
     * still in the lists, oldest first; a rule the person typed has none. Synced with the rules across linked
     * machines. Absent from an older Inbox.
     */
    saved_by?: InboxRuleSavedBy[];
    /**
     * The agents found here that do not get their rules (Settings says "Not sent to …"), under the box
     * they come from (`slot`): `none`, no note in its instructions (for Claude Code, Pi and OpenCode:
     * and its reminder off); `edited`, a note the person edited (left as it is); `stale`, a note
     * Plannotator could not bring up to date. `fix`: Settings → Agents can put it right. Agents
     * nothing true can be said about are left out (Cursor's copy by hand, an agent the person said no
     * to), and an agent connected through MCP while the MCP instructions carry the shared rules (they fit
     * its room). Absent from an older Inbox, or when the Inbox could not tell.
     */
    unsent?: InboxRulesUnsent[];
    /**
     * Agents that reach the Inbox over MCP (T3 Code, Codex, any MCP client): they get the shared
     * ("All agents") rules and reminder in the MCP server's instructions, sized to what each kind of
     * client keeps (`InboxMcpTier`). `reminder_dropped`: the tiers the shared reminder is set and left
     * out for, tightest first. Absent from an older Inbox.
     */
    mcp?: { reminder_dropped: InboxMcpTier[] };
  };
  /**
   * How agents write to you (config.json `inboxWritingStyle`): `text` the text in effect ('' off), `own` whether the
   * person chose it (false: the default, never changed), `default` Plannotator's sentence, `max` the cap. Absent from
   * an older Inbox.
   */
  writing_style?: { text: string; own: boolean; default: string; max: number };
}

/** Who saved a rule: the rule's text as the lists hold it, the saving session, its agent host, and when (ISO). */
export interface InboxRuleSavedBy {
  text: string;
  session: string;
  host: string | null;
  at: string;
}

export interface InboxRulesUnsent {
  agent: InboxNoteAgentId;
  slot: "shared" | InboxPromptHost;
  why: "none" | "edited" | "stale";
  fix: boolean;
}

/**
 * `POST /api/inbox/settings` `{ prompts: { inbox?: …, guide? } }`, at least one: a string sets the
 * text, null (or blank) deletes the key (`guide`: the file).
 */
export interface InboxPromptsChange {
  inbox?: {
    reminder?: string | null;
    rules?: string | null;
    runtimes?: Partial<Record<InboxPromptHost, { reminder?: string | null; rules?: string | null }>>;
    /** One rule (Settings' remove), taken out of every slot that holds it, as the slots are when the change lands. */
    remove_rule?: string;
    /** Undo an agent rule removal without writing back a stale list of other rules. */
    restore_rule?: InboxRuleSavedBy & { slots: ("shared" | InboxPromptHost)[] };
    /**
     * One rule reworded by the person (a coordinator's page), in every slot that holds `from` when the change lands;
     * who saved it (`saved_by`) stays. Nothing changes when `from` is gone.
     */
    replace_rule?: { from: string; to: string };
  };
  guide?: string | null;
  /** How agents write to you: a string sets it ('' or blank: off), null goes back to the default. */
  writing_style?: string | null;
}

/** Who turns a voice clip into text: Codex's ChatGPT login, an OpenAI API key, or the person's own server. */
export type InboxVoiceEngine = "codex" | "api" | "server";

/** Where the API key comes from. A page never gets the key: the last 4 of a saved one at most. */
export interface InboxVoiceKeyState {
  source: "saved" | "env" | null;
  last4: string | null;
}

export type InboxLinearKeyState = InboxVoiceKeyState;

/**
 * Settings → Accounts → Plannotator (`GET /api/inbox/account`): this computer's sign-in to a Plannotator account.
 * Never the key. `relay_needs_sign_in`: the relay refused a cloud agent for want of this computer's pass. `note`: what
 * the last sign-out disconnected. `relay_conflict`: the words for a mailbox tied to another account (a claim's 409).
 * `off`: signing in is off and this computer is not signed in: no row (the POST routes are absent then, 404).
 */
export type InboxAccountView =
  | { state: "off" }
  | { state: "signed_out"; error: string | null; relay_needs_sign_in: boolean; note?: string }
  | { state: "signing_in"; flow: "browser"; error: null }
  | { state: "signing_in"; flow: "code"; user_code: string; verification_uri: string; verification_uri_complete: string; error: null }
  | { state: "signed_in"; name: string; email: string; computer: string; error: string | null; relay_conflict?: string };

/** Settings → Voice (`GET /api/inbox/settings` `voice`). */
export interface InboxVoiceSettings {
  on: boolean;
  phones_only: boolean;
  engine: InboxVoiceEngine;
  key: InboxVoiceKeyState;
  /** This computer's name, for a page over the tailnet; null on the computer itself. */
  computer: string | null;
  /** The one-time announcement may still show here (`POST /api/inbox/voice/intro` claims it). */
  intro_due: boolean;
  /**
   * The own server (`engine: "server"`), when its address is saved and usable: the name the page says it by (its host,
   * or for a loopback address "127.0.0.1:8000 on this computer", or the computer's name over the tailnet).
   */
  api_server?: string;
  /** The own server is plain http to another computer: the page says the recordings go unencrypted. */
  server_unencrypted?: boolean;
  /** The own server's address as saved, for its field. */
  server_address?: string;
  /** The own server's key, apart from `key` (OpenAI's): only the last 4. */
  server_key?: InboxVoiceKeyState;
  /** A saved address voice can't use (written by hand in config.json): the own server is off until it is fixed, never OpenAI instead. */
  api_address_invalid?: boolean;
}

/**
 * Whether voice can work here (`GET /api/inbox/voice/status`). `off`: nothing was asked. `ready`: Codex has a ChatGPT
 * login, or a key is there. `missing`, `signedout`, `apikey`, `other`: what Codex says of itself. `nokey`: the API
 * engine has no key. `unknown`: Codex did not answer.
 */
export interface InboxVoiceStatus {
  state: "off" | "ready" | "missing" | "signedout" | "apikey" | "other" | "nokey" | "unknown";
  plan: string | null;
}

/**
 * Every `code` a `POST /api/inbox/voice/transcribe` failure can carry: why a clip came back with no words. The server
 * sends only these; a page must still take a code it does not know (a newer Inbox may add one) as a generic failure.
 */
export const INBOX_VOICE_FAILURES = [
  "voice_off",
  "voice_not_ready",
  "voice_bad_clip",
  "voice_expired",
  "voice_refused",
  "voice_key_refused",
  "voice_unreachable",
  "voice_codex_failed",
  "voice_empty",
] as const;

/** Why a clip came back with no words: one of `INBOX_VOICE_FAILURES`. */
export type InboxVoiceFailure = (typeof INBOX_VOICE_FAILURES)[number];

/** The largest clip the Inbox takes: a 2:00 clip at 24 kHz, 16-bit mono is 5.76 MB. */
export const INBOX_VOICE_MAX_CLIP_BYTES = 6 * 1024 * 1024;

/**
 * `GET /api/inbox/activity` (Settings → Activity): each thread's messages counted by
 * hour over `[from, to)`. One entry per thread with a message in that span, in
 * the order the threads began. `hours` is flat pairs `[hour, count, …]`, the
 * hour counted from `from` (so an hour boundary is wherever `from` is: the
 * window sends its own local midnight). Read from this Inbox's store only.
 */
export interface InboxActivityThread {
  thread_id: string;
  /** The thread's name, else its subject, else null. */
  name: string | null;
  project_id: string;
  /** The thread's first and last message, over its whole life. */
  started_at: string;
  last_at: string;
  /** Messages over its whole life. */
  total: number;
  /** `[hour, count, hour, count, …]` in hour order, only the hours in the span with a message. */
  hours: number[];
}

export interface InboxActivityModel {
  from: string;
  to: string;
  /** The hours the span holds (`ceil((to - from) / 1 h)`). */
  hour_count: number;
  /** The project asked for (combined projects count as one), or null for every project. */
  project_id: string | null;
  threads: InboxActivityThread[];
}

/** The longest span `GET /api/inbox/activity` answers. */
export const INBOX_ACTIVITY_MAX_DAYS = 400;

/* ---------- Agent faces ---------- */

/**
 * The face each agent's icon shows (the sidebar's Agents picker, approval "inbox-agent-icon-motion"), saved by the
 * Inbox so every window, the phone's and the iPad's too, draws the same face for the same agent everywhere. An entry
 * is keyed by the agent's id as the list names it (`InboxAgent.id`) and says every session id that agent was or is
 * (`sessions`), so a row, which knows only the sessions that wrote in it, finds the face by any of them. Kept in
 * `inbox/agent-faces.json` (packages/shared/inbox/agent-faces.ts), outside the event log and config.json. Here and
 * not in a core file of its own: a new core export waits for a core release (packages/ui's package smoke).
 */

/** The Glass colours, round the hue wheel: Black and Yellow keep the ids they were stored under (`glass`, `yellow`). */
export const INBOX_GLASS_FACES = ["glass", "glass-red", "glass-orange", "yellow", "glass-green", "glass-teal", "glass-blue", "glass-purple", "glass-pink", "glass-ice"] as const;
export type InboxGlassFace = (typeof INBOX_GLASS_FACES)[number];
/** `agent`: the agent's own mark (never stored); then the Glass colours, Transparent and Face (`totman`). */
export type InboxBuiltInFace = "agent" | InboxGlassFace | "transparent" | "totman";
/**
 * A picture the person uploaded ("Your own…" in the picker): `own:` and the SHA-256 of its bytes, in lowercase hex.
 * The file is the Inbox's (`inbox/agent-icons/<hash>.<ext>`, packages/server/inbox-agent-icons.ts); a window without
 * it (another machine, a removed picture) draws the agent's own mark. An older Plannotator, whose faces are the
 * closed built-in list, drops these entries when it reads the file: the file stays `v: 1` so it never refuses it.
 */
export type InboxOwnFace = `own:${string}`;
/**
 * An icon from a set ("Sets" in the picker): `set:<set>/<icon>`, a built-in set's (packages/inbox/assets/icon-sets)
 * or one the person fetched into the data folder (`inbox/icon-sets/<set>/`, packages/server/inbox-icon-sets.ts).
 * Its own id, not a copy into the uploads, so it never counts against INBOX_AGENT_ICONS_KEPT. A window that cannot
 * load it (a set this machine lacks, an icon a later curation dropped) draws the agent's own mark; an older
 * Plannotator drops these entries when it reads the file, as it does `own:` ones, and the file stays `v: 1`.
 */
export type InboxSetFace = `set:${string}/${string}`;
/**
 * Another host's mark: `mark:<host>`, the host as `InboxAuthor.host` names it (`mark:codex`), for an agent whose own
 * host is an app that runs another's sessions (an Orca chat running Codex draws Codex's mark). Set through
 * `POST /api/inbox/agent-faces`; the picker offers none. A host this window has no mark for draws the neutral mark;
 * an older Plannotator drops these entries when it reads the file, as it does `own:` ones, and the file stays `v: 1`.
 */
export type InboxMarkFace = `mark:${string}`;
export type InboxAgentFace = InboxBuiltInFace | InboxOwnFace | InboxSetFace | InboxMarkFace;
/**
 * A tile choice beside the face `agent` (approval "inbox-generated-agent-icons"; an entry's `tile`): `project`, a solid
 * tile with its project's letters and the agent's own mark on its corner ("From the project name" in the picker), and
 * `mark`, the agent's own mark picked by hand while Settings → Rows' Agent icons is "From the project name"
 * (`agentProjectIcons`), so an agent can keep its own mark there. Never a `face`: an entry keeps `face: "agent"` and
 * the tile in its own field, so a Plannotator from before tiles (0.28.66 and older) reads the entry as the own mark and
 * keeps its given name; it drops the tile (and an entry with neither a face nor a name), and the file stays `v: 1`.
 */
export type InboxAgentTile = "project" | "mark";
export const INBOX_AGENT_TILES: readonly InboxAgentTile[] = ["project", "mark"];
export const isInboxAgentTile = (value: unknown): value is InboxAgentTile => value === "project" || value === "mark";

/** Every built-in face, in the picker's order. */
export const INBOX_AGENT_FACES: readonly InboxBuiltInFace[] = ["agent", ...INBOX_GLASS_FACES, "transparent", "totman"];

/** An uploaded picture's face id: `own:` and 64 lowercase hex digits. */
export const INBOX_OWN_FACE = /^own:[0-9a-f]{64}$/;
export const isInboxOwnFace = (value: unknown): value is InboxOwnFace => typeof value === "string" && INBOX_OWN_FACE.test(value);
/** The picture's hash (its file's name) of an `own:` face. */
export const inboxOwnFaceHash = (face: InboxOwnFace): string => face.slice(4);

/** A set icon's face id: `set:`, the set's id, `/`, the icon's id (lowercase letters, digits and dashes). */
export const INBOX_SET_FACE = /^set:([a-z0-9][a-z0-9-]{0,39})\/([a-z0-9][a-z0-9-]{0,79})$/;
export const isInboxSetFace = (value: unknown): value is InboxSetFace => typeof value === "string" && INBOX_SET_FACE.test(value);
/** A set face's set and icon ids. */
export function inboxSetFaceParts(face: InboxSetFace): { set: string; icon: string } {
  const match = INBOX_SET_FACE.exec(face);
  return { set: match?.[1] ?? "", icon: match?.[2] ?? "" };
}

/** Another host's mark as a face id: `mark:` and the host's id (lowercase letters, digits and dashes). */
export const INBOX_MARK_FACE = /^mark:([a-z0-9][a-z0-9-]{0,39})$/;
export const isInboxMarkFace = (value: unknown): value is InboxMarkFace => typeof value === "string" && INBOX_MARK_FACE.test(value);
/** The host whose mark a `mark:` face draws. */
export const inboxMarkFaceHost = (face: InboxMarkFace): string => face.slice(5);

export const isInboxAgentFace = (value: unknown): value is InboxAgentFace =>
  typeof value === "string" && ((INBOX_AGENT_FACES as readonly string[]).includes(value) || INBOX_OWN_FACE.test(value) || INBOX_SET_FACE.test(value) || INBOX_MARK_FACE.test(value));

/**
 * A set of icons for agents ("Sets" in the face picker), as `GET /api/inbox/icon-sets` lists it: a built-in one
 * (embedded in the binary), or a fetchable one (described by a small remote manifest, downloaded on one click into the
 * data folder by the person's own Inbox, then served like the built-in ones).
 */
export interface InboxIconSet {
  id: string;
  name: string;
  count: number;
  kind: "built-in" | "fetchable";
  /** Pixel art: drawn with nearest-neighbour scaling at whole multiples of `size` (its native px) only. */
  pixelated?: boolean;
  size?: number;
  /** One colour: drawn in the theme's text colour (as a mask), not as a picture. */
  mono?: boolean;
  /** Drawn this much larger inside its tile (the edges cut): for pictures with wide empty margins (1 to 3). */
  zoom?: number;
  /** The credit its licence asks for, and whether the Inbox serves a credits file for it (`?credits=1`). */
  credit?: string;
  credits?: boolean;
  licence?: string;
  /** A fetchable set's download: none yet, under way, done, or stopped short (`have` of `count` kept). */
  get?: { state: "none" | "getting" | "done" | "failed"; have: number; /** Failed because the link was down (not an icon or the set missing, or the size cap). */ unreachable?: true };
}

/** One icon of a set: its id (the face's `set:<set>/<id>`), its number in the grid, its name and extra search words. */
export interface InboxIconSetIcon {
  id: string;
  n: number;
  name: string;
  words?: string[];
}

/** `GET /api/inbox/icon-sets/<set>`: the set and its icons; for a fetchable set, `have` lists the icons kept so far. */
export interface InboxIconSetListing extends InboxIconSet {
  icons: InboxIconSetIcon[];
  have?: string[];
}

/** The most agents a person's faces are kept for: the latest choice last, the oldest forgotten past this. */
export const INBOX_AGENT_FACES_KEPT = 200;
/** The most session ids one agent's entry keeps (the newest linked last). */
export const INBOX_AGENT_FACE_SESSIONS_MAX = 16;
/** The longest agent or session id an entry takes. */
export const INBOX_AGENT_FACE_ID_MAX = 200;

/** One agent's face, and the name the person gave it. */
export interface InboxAgentFaceEntry {
  /** `agent` (its own mark) only beside a `name` or a `tile`: an entry is kept for a face, a tile, a name, or a mix. */
  face: InboxAgentFace;
  /** A tile choice (`InboxAgentTile`), only beside `face: "agent"`. Absent: none. An older Plannotator passes over it. */
  tile?: InboxAgentTile;
  /** Every session id this agent was or is (never its key itself), oldest first. */
  sessions: string[];
  /**
   * The name the person gave it (Rename… on its sidebar row): the window's name for it everywhere, over its own
   * title. Display only: never sent to an agent. Absent: none given. An older Plannotator drops an entry that has a
   * name and no face when it reads the file, and keeps the face of one with both.
   */
  name?: string;
}

/** The longest name an agent can be given, in characters (code points), as a project's. */
export const INBOX_AGENT_NAME_MAX = INBOX_PROJECT_NAME_MAX;

/** A given name as an entry keeps it, by a project name's rules (`checkInboxProjectName`); null for none or a refused one. */
export function cleanInboxAgentName(value: unknown): string | null {
  const checked = checkInboxProjectName(value);
  return checked.ok ? checked.name : null;
}

/** One uploaded picture the Inbox keeps ("Your own…"): its hash, its type (sniffed from the bytes), when it was added (ms). */
export interface InboxAgentIcon {
  id: string;
  type: string;
  at: number;
}

/**
 * `GET /api/inbox/agent-faces`, a write's answer and `event: agent-faces`. `rev` counts the saves (an upload or a
 * removal counts as one). `icons`: the uploaded pictures, newest first; absent from an Inbox before uploads.
 */
export interface InboxAgentFacesWire {
  faces: Record<string, InboxAgentFaceEntry>;
  rev: number;
  icons?: InboxAgentIcon[];
}

/** The most uploaded pictures kept: past it, the oldest one no agent shows goes. */
export const INBOX_AGENT_ICONS_KEPT = 60;

/** The uploaded pictures as a wire names them: well-formed entries only, at most the cap. */
export function readInboxAgentIcons(value: unknown): InboxAgentIcon[] {
  const out: InboxAgentIcon[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const icon = raw as Partial<InboxAgentIcon> | null;
    if (!icon || typeof icon.id !== "string" || !/^[0-9a-f]{64}$/.test(icon.id) || typeof icon.type !== "string" || typeof icon.at !== "number") continue;
    if (!out.some((kept) => kept.id === icon.id)) out.push({ id: icon.id, type: icon.type, at: icon.at });
  }
  return out.slice(0, INBOX_AGENT_ICONS_KEPT * 2);
}

/**
 * `POST /api/inbox/agent-faces`: one agent's face (`agent`: forget it), one agent's given name (null: back to its own),
 * or this browser's faces from before (`adopt`).
 */
export type InboxAgentFaceChange =
  | { agent: string; sessions?: string[]; face: InboxAgentFace; tile?: InboxAgentTile }
  | { agent: string; sessions?: string[]; name: string | null }
  | { adopt: Record<string, InboxAgentFace> };

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= INBOX_AGENT_FACE_ID_MAX && value.trim() === value;

/** A list of session ids as an entry keeps it: ids only, no repeat, never `key`, at most the newest MAX. */
export function cleanInboxFaceSessions(value: unknown, key: string): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(value) ? value : []) if (isId(item) && item !== key && !out.includes(item)) out.push(item);
  return out.slice(-INBOX_AGENT_FACE_SESSIONS_MAX);
}

/** A faces map as read from a file, a write's answer or an event: entries that do not parse are dropped. */
export function readInboxAgentFaces(value: unknown): Record<string, InboxAgentFaceEntry> {
  const out = Object.create(null) as Record<string, InboxAgentFaceEntry>;
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const entry = raw as { face?: unknown; tile?: unknown; sessions?: unknown; name?: unknown } | null;
    if (!isId(key) || !entry || typeof entry !== "object" || !isInboxAgentFace(entry.face)) continue;
    const name = cleanInboxAgentName(entry.name);
    const tile = entry.face === "agent" && isInboxAgentTile(entry.tile) ? entry.tile : null;
    if (entry.face === "agent" && !name && !tile) continue;
    out[key] = { face: entry.face, ...(tile ? { tile } : {}), sessions: cleanInboxFaceSessions(entry.sessions, key), ...(name ? { name } : {}) };
  }
  return out;
}

/** Whether `id` is a key or session an agent face entry may name. */
export const isInboxAgentFaceId = isId;

// Settings → Capabilities' switches, for a linked computer's window and `plannotator inbox capability`. Exported here,
// not as a subpath of its own: a new subpath needs a core release before the UI package publishes.
export * from "./inbox-capability-switches";
