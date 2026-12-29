/**
 * Code review in the Plannotator Inbox (approval "inbox-code-review-direction",
 * 2026-11-03; phase 1). Every word an agent can receive because of it lives
 * here, so one file holds the whole agent-facing surface:
 *
 * - the review skills the reply box's "/" list offers while the person has
 *   Settings → Capabilities → Code review on (`INBOX_REVIEW_SKILLS`), whose
 *   instructions go only with the reply that names one;
 * - submit_guide's `review` field (`INBOX_REVIEW_FIELD_DESCRIPTION`), served
 *   only while the switch is on;
 * - the words of the person's verdict reply (`inboxReviewVerdictWords`).
 *
 * With the switch off, or never set, none of these reach an agent.
 * Browser-safe, no dependencies outside core: the server and the window both read it.
 */

import { isAgentAuthor, isPersonAuthor } from './inbox-author';
import { checkShapeDrawnView, parseShapeCodeTarget, shapeHtmlDataCodes, SHAPE_LIMITS, type ShapeDrawnView } from './shape';

/** One built-in review skill: its name in the "/" list, the list's description, and the instructions it sends. */
export interface InboxReviewSkill {
  /** The name typed after `/`. Every name starts with `review-`. */
  name: string;
  /** The "/" list's one line. */
  description: string;
  /** The instructions, pasted into the reply that names the skill (never sent otherwise). */
  body: string;
  /**
   * Offered only in a thread where a review already happened: the person sent
   * a verdict, or comments on a review (`inboxThreadHadReview`). Elsewhere the
   * "/" list hides it and a typed name is plain text.
   */
  afterReview?: true;
}

/** A walkthrough's agent text (approval item 6): submit_guide's field while Code review is on, and its skill below. */
export const INBOX_WALKTHROUGH_FIELD_DESCRIPTION =
  'true sends a walkthrough of the code as it is now, not a change: no `patch`, each `diffs` entry names `file` and `lines` ("10-40, 80-95", or none for the whole file), and the Inbox reads them from the project. It takes no verdict.';

/** Shared tail of every skill: what to do when there is nothing to review, and the fallback for a session that started before the switch. */
const NO_CODE = 'If you changed no code for this thread, say so in one sentence instead.';
const OLD_SESSION = 'If submit_guide takes no `review` field in this session, send it without one.';

/**
 * /review-curate's line for a chapter's diagram (approval "guide-chapter-diagrams": diagrams go in chapters, not the
 * overview), at the end of its instructions. AGENT TEXT: these words await the owner's OK and a clean-room test.
 */
export const INBOX_REVIEW_CURATE_DRAWING_LINE = 'If a chapter is easier to see than to read (a flow across 3 or more steps, say), give that chapter one Mermaid diagram (`sections[].diagram`). The guide brief has the format.';

/** /review-recheck's line for a chapter's diagram, after "Give one chapter to each comment you acted on…". AGENT TEXT: awaits the owner's OK. */
export const INBOX_REVIEW_RECHECK_DRAWING_LINE = "If a chapter of the earlier review had a diagram and you changed what it shows, draw it again in the chapter of this review that covers that change (`sections[].diagram`).";

/**
 * Every review skill Plannotator knows, by name, as an agent reads it. A chapter's diagram is offered in Mermaid
 * (approval "guide-chapter-diagrams"), and no skill asks for an overview drawing.
 * `diagrams` false (Settings → Capabilities → Chapter diagrams off): the curate and recheck diagram lines are left
 * out, with the blank line before each, and nothing takes their place.
 */
function reviewSkillTexts(diagrams = true): Readonly<Record<string, InboxReviewSkill>> {
  return {
    'review-curate': {
      name: 'review-curate',
      description: 'A review of only the parts of the change that need you',
      body: [
        'Send the person a review of your code change for this thread, as a guided review they approve or send feedback on. By default it covers only the changes that need a person\'s judgment. If the person\'s words with this skill ask for something else (a full review, a focus, a part to leave out), do what they ask where it differs.',
        '',
        'By default, sort every changed file into two groups. Needs the person: logic, security, data, money, public interfaces, and anything you are unsure of. Safe to skim: renames, formatting, generated and lock files, and tests that only mirror the new code. Write chapters for the first group only, at most 6, the one you are least sure of first, and put the second group in `unplacedFiles`. In the overview, list the second group in one line per kind, with why it is safe. Start the message body with how many of the changed files need them. For a full review, every changed file goes in a chapter and `unplacedFiles` stays empty.',
        '',
        `Call get_guide_brief, then submit_guide with \`review: true\` and \`reply_to\` set to this reply. Do not change code while you write it. ${OLD_SESSION} ${NO_CODE}`,
        ...(diagrams ? ['', INBOX_REVIEW_CURATE_DRAWING_LINE] : []),
      ].join('\n'),
    },
    'review-walkthrough': {
      name: 'review-walkthrough',
      description: 'A walkthrough of how something works, from the code as it is',
      body: [
        'The person wants to understand how something works, not to judge a change. Send them a walkthrough of the code as it is now, in the order that explains it best, following their words.',
        '',
        'Call get_guide_brief for the guide\'s shape, then submit_guide with `walkthrough: true` and `reply_to` set to this reply, and no `patch`. In each chapter, `diffs` names a `file` and the `lines` to show (`"lines": "10-40, 80-95"`; leave it out only to show a short file whole), and its `summary` says what those lines do: this code is not new, so never "Adds". A file goes in one chapter. Do not change code.',
        '',
        'If they reply with more to look at, answer in this thread, with another walkthrough when showing code helps. If submit_guide takes no `walkthrough` field in this session, explain in a plain message instead.',
      ].join('\n'),
    },
    'review-recheck': {
      name: 'review-recheck',
      description: 'Only what changed since your last review',
      afterReview: true,
      body: [
        'The person reviewed your earlier review in this thread and sent a verdict or comments. Send a review of only what you changed since then: the diff from the code that review showed to the code now, not the diff against the base branch. If you cannot separate the two, send the whole diff and say in the body which chapters changed.',
        '',
        'Give one chapter to each comment you acted on, titled with the comment\'s file and line. In the message body, list each comment you did not act on, with why.',
        '',
        ...(diagrams ? [INBOX_REVIEW_RECHECK_DRAWING_LINE, ''] : []),
        `Call get_guide_brief, then submit_guide with \`review: true\` and \`reply_to\` set to this reply. Do not change code while you write it. ${OLD_SESSION} If you changed nothing since that review, say so in one sentence instead.`,
      ].join('\n'),
    },
    // Built, and not offered: the owner decides whether it ships (add its name to INBOX_REVIEW_SKILL_NAMES).
    'review-guide': {
      name: 'review-guide',
      description: 'A review of the whole change, the riskiest part first',
      body: [
        'Send the person a review of your code change for this thread, as a guided review they approve or send feedback on. Use the diff of this work: your uncommitted changes, or your branch against the branch it started from. Put the riskiest change in the first chapter. If the person\'s words with this skill name a focus, start there.',
        '',
        `Call get_guide_brief, then submit_guide with \`review: true\` and \`reply_to\` set to this reply. Do not change code while you write it. ${OLD_SESSION} ${NO_CODE}`,
      ].join('\n'),
    },
  };
}

/** Every review skill, as an agent reads it (chapter diagrams in Mermaid). Adding or removing one is one entry above. */
export const INBOX_REVIEW_SKILL_TEXTS: Readonly<Record<string, InboxReviewSkill>> = reviewSkillTexts();

/** The review skills the "/" list offers, in the list's order. One entry adds or removes a skill. */
export const INBOX_REVIEW_SKILL_NAMES: readonly string[] = ['review-curate', 'review-walkthrough', 'review-recheck'];

/** Every review skill with Chapter diagrams off (no diagram line). */
const INBOX_REVIEW_SKILL_TEXTS_NO_DIAGRAMS: Readonly<Record<string, InboxReviewSkill>> = reviewSkillTexts(false);

/**
 * The review skills' choice of text: Chapter diagrams (`diagrams`, on unless false: Settings → Capabilities →
 * Chapter diagrams, config.json `inboxChapterDiagrams`).
 */
export interface InboxReviewSkillOptions {
  diagrams?: boolean;
}

/** The offered skills, in order, as an agent reads them (`{ diagrams: false }`: no diagram lines). */
export function inboxReviewSkills(options: InboxReviewSkillOptions = {}): readonly InboxReviewSkill[] {
  const texts = options.diagrams !== false ? INBOX_REVIEW_SKILL_TEXTS : INBOX_REVIEW_SKILL_TEXTS_NO_DIAGRAMS;
  return INBOX_REVIEW_SKILL_NAMES.map((name) => texts[name]!);
}

/** The offered skills, in order. */
export const INBOX_REVIEW_SKILLS: readonly InboxReviewSkill[] = inboxReviewSkills();

/** The skill catalog's root for a built-in skill (the "/" list's right column: "Plannotator"). */
export const INBOX_BUILTIN_SKILL_ROOT = 'plannotator';

/** A built-in review skill by name, or undefined (offered skills only); its instructions with diagram lines unless `diagrams` is false. */
export function inboxReviewSkill(name: string, options: InboxReviewSkillOptions = {}): InboxReviewSkill | undefined {
  return inboxReviewSkills(options).find((skill) => skill.name === name);
}

/** The heading the person's comments on a guided review's diff ride under in their reply (the window's `guideFeedback`). */
export const INBOX_GUIDE_FEEDBACK_TITLE = 'Feedback on the guided review';
/** The heading the window's Send opens the feedback on the thread's messages with (`# …`; packages/inbox attachments.ts). */
export const INBOX_MESSAGE_FEEDBACK_TITLE = 'Feedback on your messages';
/** The heading the window's Send opens the person's notes on their OWN earlier messages with (`# …`; after the one above). */
export const INBOX_OWN_MESSAGE_FEEDBACK_TITLE = 'Feedback on my messages';
/** The heading the window's Send opens the feedback on attached files with (`# …`). */
export const INBOX_ATTACHMENT_FEEDBACK_TITLE = 'Feedback on the attached files';
/** The heading the window's Send opens the comments on a question's running prototypes with (`# …`). */
export const INBOX_LIVE_SITE_FEEDBACK_TITLE = 'Feedback on your running app';
/** The heading the window's Send opens the person's notes on web pages they marked in Desktop's browser panel with (`# …`). */
export const INBOX_BROWSER_FEEDBACK_TITLE = 'Feedback on web pages';
/** The heading a pull request review's Send opens its diff comments with (`# Feedback on pull request #12`; packages/inbox pulls/model.ts). */
export const INBOX_PULL_FEEDBACK_TITLE_LINE = /^# Feedback on (?:pull|merge) request \S+$/;

/** The parts of a thread's message `inboxThreadHadReview` reads. */
export interface InboxReviewThreadMessage {
  id: string;
  author: { kind: string };
  reply_to?: string | null;
  body?: string;
  guide?: { review?: true } | null;
  review_verdict?: unknown;
  review_comments_of?: readonly string[];
}

/**
 * Whether a review already happened in a thread: the person sent a verdict
 * on a review, or a reply that carried their comments on a review's diff
 * (`review_comments_of`, marked by the store whichever message the reply
 * answers). `/review-recheck` is offered only then.
 */
export function inboxThreadHadReview(messages: readonly InboxReviewThreadMessage[]): boolean {
  const reviews = new Set(messages.filter((message) => message.guide?.review).map((message) => message.id));
  if (reviews.size === 0) return false;
  return messages.some(
    (message) =>
      isPersonAuthor(message.author) &&
      (!!message.review_verdict || (message.review_comments_of ?? []).some((id) => reviews.has(id))),
  );
}

/**
 * submit_guide's `review` field, served only while the person has Code review
 * on. A field description does not count toward Claude Code's 2,048 characters.
 */
export const INBOX_REVIEW_FIELD_DESCRIPTION =
  'true asks the person for a verdict on this change: they read your guide beside the full diff, comment on lines, then Approve or Send feedback. The verdict and their comments come back as their reply in this thread.';

/** How long an agent's review title may run in the person's verdict words, and a chapter title on the card. */
export const INBOX_REVIEW_TITLE_MAX = 120;

/**
 * An agent's title as one line of at most `max` characters (runs of
 * whitespace, newlines included, become one space; a longer one is cut with
 * "…"). The agent writes the title; the verdict words are the person's, so
 * the title can never add lines of its own to them.
 */
export function inboxReviewTitleLine(title: string, max = INBOX_REVIEW_TITLE_MAX): string {
  const line = title.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
}

/** The person's verdict on a review. */
export type InboxReviewVerdict = 'approved' | 'changes_requested';

/** What a person's verdict reply records (on the reply: `review_verdict`). */
export interface InboxReviewVerdictRecord {
  /** The review's message id. */
  of: string;
  verdict: InboxReviewVerdict;
  /** How many of the person's comments on the review rode the reply. */
  comments: number;
}

/**
 * The first words of the person's verdict reply, before their note and their
 * comments (which follow under "Feedback on the guided review", the review
 * app's export). The agent reads this; the window shows it as the reply.
 */
export function inboxReviewVerdictWords(verdict: InboxReviewVerdict, title: string, comments: number): string {
  const name = `"${inboxReviewTitleLine(title)}"`;
  if (verdict === 'approved') {
    return comments > 0
      ? `I approved your review ${name}, with ${comments === 1 ? 'a comment' : `${comments} comments`} below. Nothing in it blocks the change.`
      : `I approved your review ${name}.`;
  }
  return comments > 0
    ? `I reviewed ${name} and I am asking for changes: ${comments === 1 ? 'my comment is' : `my ${comments} comments are`} below.`
    : `I reviewed ${name} and I am asking for changes.`;
}

// ───────────────────────────── A file the agent asked to approve ─────────────────────────────
//
// send_message's `approval` names one file of its `attachments` (`InboxAttachment.needs_approval`). The person
// answers it in the file's header with the review's own control: Approve, or Send Feedback once they commented. The
// verdict is their reply (`attachment_verdict`), its words made here as a review's are.

/** What a person's verdict on a file records (on the reply: `attachment_verdict`), shaped like `review_verdict`. */
export interface InboxAttachmentVerdictRecord {
  /** The file's attachment id (on the message the reply answers). */
  attachment_id: string;
  /** The sha256 of the bytes the person read and answered. */
  sha256: string;
  verdict: InboxReviewVerdict;
  /** How many of the person's comments on the file rode the reply. */
  comments: number;
}

/** The window's reply field for a verdict on a file (the Inbox checks the bytes, then records `attachment_verdict`). */
export interface InboxAttachmentVerdictReply {
  /** The person's verdict on a file the agent asked to approve (its header's Approve / Send Feedback): the bytes they read. */
  attachment_verdict?: Pick<InboxAttachmentVerdictRecord, 'attachment_id' | 'sha256' | 'verdict'>;
}

/** A text file's view (`/view`) with the digest a verdict on the file names. */
export interface InboxAttachmentViewDigest {
  /** The digest of exactly these bytes (a verdict on the file names them). Absent from an older Inbox. */
  content_sha256?: string;
}

/**
 * The first words of the person's verdict on a file, before their note and their comments (which follow as a
 * reply's file comments do). The agent reads this; the window shows it as the reply.
 */
export function inboxAttachmentVerdictWords(verdict: InboxReviewVerdict, name: string, comments: number): string {
  const file = inboxReviewTitleLine(name);
  if (verdict === 'approved') {
    return comments > 0
      ? `I approved ${file}, with ${comments === 1 ? 'a comment' : `${comments} comments`} below. Nothing in it blocks the change.`
      : `I approved ${file}.`;
  }
  return comments > 0
    ? `I reviewed ${file} and I am asking for changes: ${comments === 1 ? 'my comment is' : `my ${comments} comments are`} below.`
    : `I reviewed ${file} and I am asking for changes.`;
}

/** The parts of a thread's message the approval rules read. */
export interface InboxApprovalThreadMessage {
  id: string;
  author: { kind: string };
  attachments?: readonly { id: string; path: string; name: string; needs_approval?: true }[] | null;
  attachment_verdict?: InboxAttachmentVerdictRecord;
  supersedes?: readonly string[];
}

/** One file an agent asked to approve, with the person's latest verdict on it and whether a newer version was sent since. */
export interface InboxApprovalFact {
  message_id: string;
  attachment_id: string;
  name: string;
  path: string;
  verdict: InboxAttachmentVerdictRecord | null;
  /** The agent sent the same file again with `approval` in a later message: this one no longer waits. */
  newer: boolean;
  /** The later message that took the request back: its `supersedes` names this file's message whole. */
  withdrawn_by: string | null;
}

/** Every file of the thread an agent asked to approve, in thread order (`messages` in thread order). */
export function inboxApprovalFacts(messages: readonly InboxApprovalThreadMessage[]): InboxApprovalFact[] {
  const out: InboxApprovalFact[] = [];
  messages.forEach((message, index) => {
    if (!isAgentAuthor(message.author)) return;
    for (const file of message.attachments ?? []) {
      if (file.needs_approval !== true) continue;
      const later = messages.slice(index + 1);
      const verdicts = later.filter((m) => isPersonAuthor(m.author) && m.attachment_verdict?.attachment_id === file.id);
      out.push({
        message_id: message.id,
        attachment_id: file.id,
        name: file.name,
        path: file.path,
        verdict: verdicts.at(-1)?.attachment_verdict ?? null,
        newer: later.some((m) => m.author.kind === 'agent' && (m.attachments ?? []).some((a) => a.needs_approval === true && a.path === file.path)),
        withdrawn_by: later.find((m) => isAgentAuthor(m.author) && m.supersedes?.includes(message.id))?.id ?? null,
      });
    }
  });
  return out;
}

/** A file waits on the person: no verdict on it, no newer version sent, and not taken back. */
export function inboxApprovalWaits(fact: InboxApprovalFact): boolean {
  return fact.verdict === null && !fact.newer && fact.withdrawn_by === null;
}

/**
 * Where a file stands for the window (its tile and header). `currentSha`: the file's bytes now (null: unknown), so an
 * approved file that changed since reads "Approved an earlier version". A verdict of changes, or a version a newer one
 * replaced before any yes: nothing (the tile reads as any file's).
 */
export function inboxAttachmentApprovalOf(fact: InboxApprovalFact, currentSha: string | null): 'waiting' | 'approved' | 'approved_earlier' | undefined {
  if (inboxApprovalWaits(fact)) return 'waiting';
  if (fact.verdict?.verdict !== 'approved') return undefined;
  return fact.newer || (currentSha !== null && currentSha !== fact.verdict.sha256) ? 'approved_earlier' : 'approved';
}

/**
 * What the person reads when their verdict answers bytes that are no longer the file's: it changed since they opened
 * it, or the agent sent a newer version meanwhile (WORDS iii; the refusal is `attachment_version_changed`, 409).
 */
export const INBOX_APPROVAL_CHANGED_TEXT = 'The file changed since you opened it. Read this version, then approve.';

/** The send result's line when the agent sends a newer version of a file the person approved before. */
export function inboxApprovalEarlierSendLine(name: string): string {
  return `The person approved an earlier version of ${name}; this one waits for their yes.`;
}

/** The send result's line when the message took back what its `supersedes` named (`withdrawn_by`). */
export function inboxApprovalWithdrawnLine(name: string): string {
  return `${name} no longer waits for approval.`;
}

/** read_thread's line for a file that waits for approval, or one whose approval is out of date. */
export function inboxApprovalReadLine(name: string, state: 'waiting' | 'approved_earlier', messageId: string): string {
  return state === 'waiting' ? `${name} waits for approval (${messageId})` : `${name}: approved an earlier version`;
}

// ───────────────────────────── An older Inbox's Show me, as stored ─────────────────────────────
//
// An Inbox before this one could store an Ask turn that was a Show me (`kind: "show_me"`, `show_me`). It is gone; a
// conversation that holds one still reads, and the Ask window shows such a turn as the person asked it. Nothing
// makes one any more.

/** What an older Show me pointed at: a review, its file and lines (null: the Overview, the whole review), the round asked in, the person's words. */
export interface InboxShowMeTarget {
  /** The review's message id; null: a Show me from a board with no review behind it. */
  review: string | null;
  file: string | null;
  lines: [number, number] | null;
  round: number;
  words?: string;
  /** Show me on a part of a board: `file` and `lines` are null, and the part says where. */
  part?: InboxShowMePart;
}

/** What an older Show me from a board was on: a part, words picked, a file's lines, or the whole board. */
export interface InboxShowMePart {
  /** The board it was pressed on. */
  board: string;
  /** What the person calls it: a part's heading, the words picked, or a file and its lines. */
  name: string;
  /** Its `data-code` value, when it has one. */
  code?: string;
  /** A box over several parts: their names, and `name` is "A part of the board". */
  parts?: string[];
  /** A box's picture, the box drawn on it: the file's full path, as the older Inbox kept it. */
  picture?: string;
}

/** "16–18" (an en dash), or "16" for one line. */
export function inboxReviewLines(lines: readonly [number, number]): string {
  return lines[0] === lines[1] ? String(lines[0]) : `${lines[0]}–${lines[1]}`;
}

/** A review's round in its thread: 1, plus every review message before it. */
export function inboxReviewRound(messages: readonly { id: string; guide?: { review?: true } | null }[], reviewId: string): number {
  let round = 1;
  for (const message of messages) {
    if (message.id === reviewId) return round;
    if (message.guide?.review) round += 1;
  }
  return round;
}

/**
 * Every `data-code` value in a drawing's HTML (the wide and the tall one), in
 * order, once each: read by the drawing rules' own tag and attribute tokenizer
 * (./shape), so a value unquoted, or after `/` or another attribute's closing quote, is read.
 */
export function inboxDrawingCodes(view: { html: string; tall?: { html: string } }): string[] {
  const out: string[] = [];
  for (const html of [view.html, view.tall?.html ?? '']) {
    for (const raw of shapeHtmlDataCodes(html)) {
      const value = raw.trim();
      if (value && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

const DRAWN_KEYS = ['kind', 'title', 'source', 'css', 'width', 'height', 'tall'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A drawing as the agent sent it (a guide's html diagram), checked by the
 * drawing rules (./shape) plus one of the review's: a part's code must be a
 * file of the review's diff. Field names are the agent's (`source`, `tall.source`).
 * `title`: allowed (a drawing has one) unless `withTitle` is false (the guide's overview diagram).
 */
export function checkInboxDrawing(
  input: unknown,
  files: readonly string[],
  options: { withTitle?: boolean } = {},
): { ok: true; title?: string; view: ShapeDrawnView } | { ok: false; problems: string[] } {
  if (!isPlainObject(input)) return { ok: false, problems: ['drawing: must be a JSON object: { "kind": "html", "source", … }'] };
  const d = input;
  const withTitle = options.withTitle !== false;
  const keys = withTitle ? DRAWN_KEYS : DRAWN_KEYS.filter((key) => key !== 'title');
  const problems: string[] = [];
  for (const key of Object.keys(d)) if (!keys.includes(key)) problems.push(`${key}: is not a field of a drawing (${keys.join(', ')})`);
  if (d.kind !== 'html') problems.push('kind: must be "html"');
  let title: string | undefined;
  if (withTitle && d.title !== undefined) {
    if (typeof d.title !== 'string' || !d.title.trim()) problems.push('title: must be words');
    else if (d.title.length > SHAPE_LIMITS.title) problems.push(`title: is ${d.title.length} characters; at most ${SHAPE_LIMITS.title}`);
    else title = d.title.replace(/\s+/g, ' ').trim();
  }
  const tall = d.tall;
  const asView: Record<string, unknown> = { html: d.source };
  if (d.css !== undefined) asView.css = d.css;
  if (d.width !== undefined) asView.width = d.width;
  if (d.height !== undefined) asView.height = d.height;
  if (tall !== undefined) asView.tall = isPlainObject(tall) ? { html: tall.source, ...(tall.css !== undefined ? { css: tall.css } : {}) } : tall;
  const checked = checkShapeDrawnView(asView, '@');
  if ('errors' in checked) {
    for (const error of checked.errors) {
      problems.push(
        error
          .replace(/^@\.tall\.html/, 'tall.source')
          .replace(/^@\.html/, 'source')
          .replace(/^@: width and height/, 'width: width and height')
          .replace(/^@\./, '')
          .replace(/^@:/, 'drawing:')
          .replace(/must be an object with html/, 'must be an object with source'),
      );
    }
  }
  const view = 'value' in checked ? checked.value : null;
  // Every part's code, even when the rules found other problems: the agent hears them all at once.
  const sources = {
    html: typeof d.source === 'string' ? d.source : '',
    ...(isPlainObject(tall) && typeof tall.source === 'string' ? { tall: { html: tall.source } } : {}),
  };
  for (const value of inboxDrawingCodes(sources)) {
    const at = parseShapeCodeTarget(value);
    // The rules' own check names a code it cannot read (shapeHtmlProblems); one it can must be a file of the review.
    if (at && !files.includes(at.path)) problems.push(`data-code="${value.slice(0, 80)}": ${at.path} is not a file in this review`);
  }
  if (problems.length || !view) return { ok: false, problems: problems.length ? problems : ['source: is required'] };
  return { ok: true, ...(title ? { title } : {}), view };
}

/**
 * get_guide_brief's field doc for a chapter's diagram, served only while Code review is on (it replaces the overview
 * diagram's doc: approval "guide-chapter-diagrams"). It offers the Mermaid kind only.
 * AGENT TEXT: the rule's words are the owner's (clean-room verdict, "Candidate entry").
 */
export const INBOX_REVIEW_CHAPTER_DIAGRAM_DOC: string = [
  '- **sections[].diagram** (optional): one diagram at the top of a chapter, when a',
  '  picture explains that chapter better than words. A chapter whose code is a flow of',
  '  3 or more steps or outcomes (a request through middleware and a cache, a state',
  '  machine, a handshake) gets one. A rename, a config value or one small function gets',
  '  none. If a flow runs across several chapters, draw it once, in the chapter that holds',
  '  most of it. It sits above the chapter\'s code, full width and at most about 320px tall',
  '  (the person can expand it), so prefer a left-to-right flow (`flowchart LR`) and keep',
  '  it to a handful of boxes. Mermaid arrows such as `-->` are fine: the rule against',
  '  double hyphens is for prose.',
  '  Mermaid: { "kind": "mermaid", "source" }.',
].join('\n');

/**
 * Context notes (issue #2588, approval "inbox-context-notes"): get_guide_brief's rule for a guide's notes, served only
 * while Code review is on, after the overview's drawing. Wording awaits the owner's OK (AGENT-TEXT, writer 1).
 */
export const INBOX_REVIEW_NOTES_RULE =
  'Optional `diffs[].notes`: your notes on lines of the diff, `[{ lineStart, lineEnd, side?, text }]`. Line numbers come from the patch\'s hunk headers (`side: "old"` for removed lines), and a note must sit inside one hunk. Write a note only where a hunk needs its why, in one or two sentences: why the change is there and where that reason comes from (the PR description, a commit, a decision record, or your own reading). Notes are yours, not the person\'s comments: they are never counted, sent back to you or posted to a pull request.';

/** submit_guide's `guide` field: as always with Code review off; with it on, a diff reference names its `notes`. */
export const INBOX_GUIDE_FIELD_DESCRIPTION =
  'The guide: { title, intent, sections: [{ title, overview, diffs: [{ file, summary }] }], unplacedFiles?, review?: { gitRef, base }, source?, generator? } (get_guide_brief\'s output_schema), as an object or its JSON.';
export const INBOX_GUIDE_FIELD_DESCRIPTION_WITH_NOTES = INBOX_GUIDE_FIELD_DESCRIPTION.replace('overview, diffs: [{ file, summary }]', 'overview, diagram?, diffs: [{ file, summary, notes? }]');
/** The same with Chapter diagrams off (Settings → Capabilities): no `diagram?`, nothing in its place. */
export const INBOX_GUIDE_FIELD_DESCRIPTION_WITH_NOTES_NO_DIAGRAM = INBOX_GUIDE_FIELD_DESCRIPTION.replace('overview, diffs: [{ file, summary }]', 'overview, diffs: [{ file, summary, notes? }]');

/**
 * The thread agent's way to pin words to lines (writer 3): one sentence on send_message's `body`, served only while
 * Code review is on. An Ask's answer is never pinned by itself (the owner, 2026-11-07: it stays in the thread).
 */
export const INBOX_NOTE_BLOCK_LINE =
  'In a thread with a review, a `:::note path#L42-L48` … `:::` block pins its words to those lines of the newest review (` old` after the lines for removed lines): your note, not the person\'s comment. Pin a note only when your words are about those lines; answer the rest in the message.';
