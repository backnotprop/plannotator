/**
 * Plannotator Inbox: a plan one agent proposes in a message (the owner, 2026-12-10, "Yes, build it"; study
 * `.ops/keep/plan-card-20261210/STUDY.md`). The person sees it as a card in the look of the Swarm's plan and either
 * presses Start or sends it back with comments.
 *
 *   :::plan
 *   Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.
 *   1. Check the import window
 *      The ledger import ended by 03:40 on 29 of the last 30 nights.
 *      ```mermaid
 *      flowchart LR
 *        A[Ledger import] --> B[Backup 04:00]
 *      ```
 *   2. Move the cron entry in deploy/backup.cron to 04:00
 *   Full plan: backup-move-plan.md
 *   :::
 *
 * The first line that is not a step is the plan in one sentence (the summary). Each `1.` / `1)` line at the block's
 * own level starts a step: its words are the step's title; the lines indented under it, up to the next step, are its
 * detail (ordinary markdown: text, a fenced mermaid, html or code, a picture). One `Full plan: <file name>` line names
 * which of the message's attachments is the full plan. A block with no step is not a plan: it reads as its text.
 *
 * This grammar is the Inbox's only: plan review and annotate never read it (`:::plan` is not a question kind). The
 * block is found with core's directive scanner (`findDirectiveBlocks`), so a `:::plan` inside a code fence is code.
 * Nothing is stored for it at send: the card, the thread's state and the person's reply are all read from the body
 * and from the reply's `plan_result`.
 *
 * Pure: no I/O, no clock. Never throws on any input.
 */

import { isAgentAuthor, isPersonAuthor } from "./inbox-author";
import { findDirectiveBlocks } from "./question-block";
import { cutText } from "./text-cut";
import { readInboxPlanPreamble, type InboxPlanDecisionChange, type InboxPlanPreamble } from "./inbox-plan-decisions";

/** The directive an agent writes: `:::plan`. */
export const INBOX_PLAN_DIRECTIVE = "plan";

/** The most steps a plan's card draws, and the checklist's own most (core inbox-steps `INBOX_STEPS_MAX`). */
export const INBOX_PLAN_STEPS_MAX = 12;

/** The longest a step's title or the summary is, in characters, once read. */
export const INBOX_PLAN_LINE_MAX = 300;

/** One step: its title, plain, and the markdown under it (null when it has none). */
export interface InboxPlanStep {
  title: string;
  detail: string | null;
  /**
   * The phase caption drawn above this step (an unindented `### Groundwork` line before it). Not a step, not
   * numbered, never in the checklist Start writes. Absent when none.
   */
  caption?: string;
}

/** A title's `**bold**`, `__bold__`, `*em*` and `_em_` marks (the card draws them; the checklist drops them). */
export const INBOX_PLAN_EMPHASIS_RE = /(\*\*|__)(?=\S)(.+?)(?<=\S)\1|(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])|(?<![\w_])_(?=\S)([^_]+?)(?<=\S)_(?![\w_])/g;

/**
 * The checklist line Start writes for a step: its title's `code` and emphasis marks dropped (the checklist is plain
 * words), cut to the checklist's length at a word's end with "…" (mid-word only when one word is longer than the line).
 */
export function inboxPlanChecklistLine(title: string, max: number): string {
  const plain = title.replace(/`([^`]+)`/g, "$1").replace(INBOX_PLAN_EMPHASIS_RE, (_m, _mark, strong, em, under) => strong ?? em ?? under);
  if (plain.length <= max) return plain;
  const cut = cutText(plain, max);
  const head = cut.slice(0, -1);
  // Where the cut fell inside a word, it goes back to that word's start (the space before it dropped).
  if (/\S/.test(plain[head.length] ?? " ")) {
    const space = head.search(/\s\S*$/);
    if (space > 0) return `${head.slice(0, space).replace(/[\s,;:]+$/, "")}…`;
  }
  return `${head.trimEnd()}…`;
}

/** A step detail line that says the step needs the person: drawn as the amber "Needs you" (display only). */
export const INBOX_PLAN_NEEDS_YOU_RE = /^\s*needs you:\s*(.*)$/i;

/**
 * A message's `:::plan` block, read. Its goal, not-doing line and key decisions (inbox-plan-decisions.ts) are absent
 * when not written: a plan without them reads exactly as before they existed.
 */
export interface ParsedInboxPlan extends InboxPlanPreamble {
  /** The plan in one sentence; null when the block opens with its first step. */
  summary: string | null;
  steps: InboxPlanStep[];
  /** The attachment the `Full plan:` line names, as written (matched by name by the card). */
  full_plan: string | null;
  /** How many steps past the 12th the agent wrote (0 for none): the card says only the first 12 are steps. */
  over: number;
  /**
   * The block's words after its steps, as written (markdown), or null: the steps past the 12th, and a `### <phase>`
   * caption after the last step with the lines under it. The card draws them as text under the steps.
   */
  after: string | null;
  /** 1-based line of the opening `:::plan` in the body. */
  startLine: number;
}

// At the block's own level (one space at most): a numbered list indented under a step is that step's detail.
const STEP_RE = /^ ?(\d{1,3})[.)]\s+(\S.*)$/;
const FULL_PLAN_RE = /^ ?full plan\s*:\s*(.+?)\s*$/i;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
// A phase caption: a heading at the block's own level (no indent), e.g. `### Groundwork`.
const CAPTION_RE = /^#{1,6}\s+(\S.*)$/;

/** A line's words, plain: a heading mark and emphasis around the whole line dropped, spaces closed up. */
function plainLine(line: string): string {
  let text = line.trim().replace(/^#{1,6}\s+/, "");
  const emphasis = /^(\*\*|__|\*|_)(.+)\1$/.exec(text);
  if (emphasis) text = emphasis[2]!.trim();
  return cutText(text.replace(/\s+/g, " ").trim(), INBOX_PLAN_LINE_MAX);
}

/** A file name as written: backticks and a markdown link's brackets around it dropped. */
function fileName(value: string): string | null {
  let text = value.trim().replace(/^`(.+)`$/, "$1").trim();
  const link = /^\[([^\]]+)\]\([^)]*\)$/.exec(text);
  if (link) text = link[1]!.trim();
  return text === "" ? null : text;
}

/** Lines with the indentation they all share taken off (blank lines aside). */
function dedent(lines: readonly string[]): string[] {
  let shared: number | null = null;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indent = /^[ \t]*/.exec(line)![0].length;
    shared = shared === null ? indent : Math.min(shared, indent);
  }
  return shared ? lines.map((line) => line.slice(Math.min(shared!, /^[ \t]*/.exec(line)![0].length))) : [...lines];
}

/** One `:::plan` block's inner text, read; null when it holds no step. */
export function parseInboxPlanBlockInner(inner: string): Omit<ParsedInboxPlan, "startLine"> | null {
  if (typeof inner !== "string") return null;
  const lines = inner.replace(/\r\n?/g, "\n").split("\n");
  let summary: string | null = null;
  let fullPlan: string | null = null;
  const steps: { title: string; detail: string[]; caption?: string; raw: string[] }[] = [];
  let fence: string | null = null;
  // A phase caption waiting for the step it goes above: its words, its line, and where the lines under it start in
  // the step before (with no step after it, it and those lines are the block's closing words).
  let caption: { words: string; raw: string; from: number } | null = null;
  // The lines between the summary and the first step: the goal, the not-doing line, the key decisions and the plan's
  // own text (a fence there included, word for word).
  const preamble: string[] = [];
  for (const raw of lines) {
    const marker = FENCE_RE.exec(raw)?.[1] ?? null;
    const current = steps.at(-1);
    if (fence !== null) {
      // Inside a fence: the step's detail word for word; a `1.` or `Full plan:` there is code.
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && raw.trim().slice(marker.length).trim() === "") fence = null;
      if (current) current.detail.push(raw);
      else if (summary !== null) preamble.push(raw);
      continue;
    }
    if (marker) {
      fence = marker;
      if (current) current.detail.push(raw);
      else if (summary !== null) preamble.push(raw);
      continue;
    }
    const full = FULL_PLAN_RE.exec(raw);
    if (full && fullPlan === null) {
      fullPlan = fileName(full[1]!);
      continue;
    }
    // An unindented heading between steps is a phase caption; indented under a step, it stays that step's detail.
    const heading = CAPTION_RE.exec(raw);
    if (heading && (summary !== null || steps.length > 0)) {
      const words = plainLine(heading[1]!);
      if (words !== "") {
        caption = { words, raw, from: current?.detail.length ?? 0 };
        continue;
      }
    }
    const step = STEP_RE.exec(raw);
    if (step) {
      const title = plainLine(step[2]!);
      if (title !== "") {
        steps.push({ title, detail: [], raw: [...(caption ? [caption.raw] : []), raw], ...(caption !== null ? { caption: caption.words } : {}) });
        caption = null;
        continue;
      }
    }
    if (current) {
      current.detail.push(raw);
      continue;
    }
    if (summary === null && raw.trim() !== "") summary = plainLine(raw);
    else if (summary !== null) preamble.push(raw);
  }
  if (steps.length === 0) return null;
  // A caption no step followed: it and the lines under it close the block (never the last step's detail, never dropped).
  const closing = caption ? [caption.raw, ...steps.at(-1)!.detail.splice(caption.from)] : [];
  // The steps past the 12th stay as written, under the twelve the card numbers and Start writes.
  const past = steps.slice(INBOX_PLAN_STEPS_MAX).map((s) => [...s.raw, ...s.detail].join("\n").trim());
  const after = [...past, closing.join("\n").trim()].filter((part) => part !== "").join("\n\n");
  return {
    summary: summary === "" ? null : summary,
    steps: steps.slice(0, INBOX_PLAN_STEPS_MAX).map((s) => {
      const detail = dedent(s.detail).join("\n").replace(/\n{3,}/g, "\n\n").trim();
      return { title: s.title, detail: detail === "" ? null : detail, ...(s.caption ? { caption: s.caption } : {}) };
    }),
    full_plan: fullPlan,
    over: Math.max(0, steps.length - INBOX_PLAN_STEPS_MAX),
    after: after === "" ? null : after,
    ...readInboxPlanPreamble(preamble, plainLine),
  };
}

/**
 * A message body's plan: its first `:::plan` block with at least one step, or null. A body is read like a comment
 * (no frontmatter). A second plan block in the same message is text.
 */
export function parseInboxPlanBlock(markdown: string): ParsedInboxPlan | null {
  if (typeof markdown !== "string" || !/:::\s*plan/i.test(markdown)) return null;
  for (const block of findDirectiveBlocks(markdown, { frontmatter: false })) {
    if (block.directiveKind !== INBOX_PLAN_DIRECTIVE) continue;
    const parsed = parseInboxPlanBlockInner(block.inner);
    if (parsed) return { ...parsed, startLine: block.startLine };
  }
  return null;
}

// ─────────────────────────────── The person's answer ───────────────────────────────

/** What the person pressed on the card: Start, Send back (the comments), or Start anyway (the go-ahead and the comments). */
export type InboxPlanOutcome = "start" | "send_back" | "start_anyway";

export const INBOX_PLAN_OUTCOMES: readonly InboxPlanOutcome[] = ["start", "send_back", "start_anyway"];

/** Kept on the person's reply that answered a plan (additive: an older reader sees an ordinary reply). */
export interface InboxPlanResult {
  /** The agent message that holds the plan. */
  message_id: string;
  outcome: InboxPlanOutcome;
  /** The plan's version: its place among the plans that agent session sent in the thread, from 1. */
  version: number;
  /** How many of the person's comments the reply carried. */
  comments: number;
  /** Start only: the plan's steps became the agent's checklist (false when it already had another one). */
  checklist?: boolean;
  /**
   * The key decisions the person switched (inbox-plan-decisions.ts), on a Start, Start anyway or Send back; absent for
   * none (an older reader sees the reply as before).
   */
  decisions?: InboxPlanDecisionChange[];
  at: string;
}

/**
 * What the person did on a plan, in the person's words, for the places that say a reply in one line (the folded line,
 * the message rail's title; the list row puts "You " first): "Started the plan", "Started the plan with 2 comments",
 * "Sent the plan back with 3 comments". Never the lead line the agent reads. Null for a reply that answered no plan.
 */
export function inboxPlanDidWords(message: { plan_result?: (Pick<InboxPlanResult, "outcome" | "comments"> & { decisions?: readonly unknown[] }) | null }): string | null {
  const result = message.plan_result;
  if (!result) return null;
  // Switched key decisions first ("Started the plan with 1 change and 2 comments").
  const changes = result.decisions?.length ?? 0;
  const n = [changes > 0 ? `${changes} change${changes === 1 ? "" : "s"}` : "", result.comments > 0 ? `${result.comments} comment${result.comments === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  if (result.outcome === "send_back") return n ? `Sent the plan back with ${n}` : "Sent the plan back";
  return n ? `Started the plan with ${n}` : "Started the plan";
}

/**
 * The person's own reply to a plan as their thread draws it: the lead line the store wrote first for the agent ("The
 * person approved your plan (message msg_…") replaced by what they did ("Started the plan"); the rest as written.
 * A body without that lead keeps all of its words, below what they did. The body itself, for any other message.
 */
export function inboxPlanShownBody(message: { body: string; plan_result?: Pick<InboxPlanResult, "outcome" | "comments"> | null }): string {
  const did = inboxPlanDidWords(message);
  if (!did) return message.body;
  // "started" opened a Start's lead until 2026-12-10.
  if (!/^The person (approved|started|sent) /.test(message.body)) return [did, message.body].filter(Boolean).join("\n\n");
  const end = message.body.indexOf("\n\n");
  return end < 0 ? did : `${did}\n\n${message.body.slice(end + 2)}`;
}

/**
 * The same for a reply the window draws by its own words (`own_words`, the person's words kept apart at send: empty
 * for a Start with nothing typed): what they did first, then what they typed. Unchanged without `plan_result`.
 */
export function inboxPlanShownWords<M extends { body: string; own_words?: string; plan_result?: Pick<InboxPlanResult, "outcome" | "comments"> | null }>(message: M): M {
  const did = inboxPlanDidWords(message);
  if (!did) return message;
  const own = typeof message.own_words === "string" ? { own_words: [did, message.own_words.trim()].filter((part) => part !== "").join("\n\n") } : {};
  return { ...message, body: inboxPlanShownBody(message), ...own };
}

/** A thread message as the plan's state reads it. */
export interface InboxPlanMessageLike {
  id: string;
  author: { kind: string; session?: string | null; host?: string | null };
  body: string;
  plan_result?: InboxPlanResult | null;
  /** The person's coordinator answered for them (`answer` / `plan`): not a reply of the person's to the plan. */
  coordinator_note?: { kind: string } | null;
}

export type InboxPlanStateName = "open" | "started" | "sent_back" | "superseded";

/** One plan message's place in its thread. */
export interface InboxPlanState {
  message_id: string;
  version: number;
  state: InboxPlanStateName;
  /** The person's reply that answered it, when one did. */
  result: InboxPlanResult | null;
  /** The person wrote in the thread after it (any reply): the agent owes the next word, not the person. */
  replied: boolean;
}

const sessionOf = (m: InboxPlanMessageLike): string => `${m.author.host ?? ""}\0${m.author.session ?? ""}`;

/**
 * Every plan of a thread, by message id: its version (the count of that agent session's plans up to it), and whether
 * it is open, started, sent back or replaced by a newer version. `isNote` reads the Inbox's own notes past (a Mark
 * read's note is not the person's reply). Messages in thread order.
 */
export function inboxPlanStates(
  messages: readonly InboxPlanMessageLike[],
  isNote: (m: InboxPlanMessageLike) => boolean = () => false,
): Map<string, InboxPlanState> {
  const out = new Map<string, InboxPlanState>();
  const versions = new Map<string, number>();
  const plans: { message: InboxPlanMessageLike; index: number }[] = [];
  messages.forEach((message, index) => {
    if (!isAgentAuthor(message.author) || !parseInboxPlanBlock(message.body)) return;
    const session = sessionOf(message);
    const version = (versions.get(session) ?? 0) + 1;
    versions.set(session, version);
    plans.push({ message, index });
    out.set(message.id, { message_id: message.id, version, state: "open", result: null, replied: false });
  });
  for (const { message, index } of plans) {
    const state = out.get(message.id)!;
    const later = messages.slice(index + 1);
    const result = later.find((m) => isPersonAuthor(m.author) && m.plan_result?.message_id === message.id)?.plan_result ?? null;
    const newer = plans.some((p) => p.index > index && sessionOf(p.message) === sessionOf(message));
    state.result = result;
    // The person's own reply since answers it in words; their coordinator's answer to a question does not (its plan
    // press is the result above).
    state.replied = later.some((m) => isPersonAuthor(m.author) && !isNote(m) && m.coordinator_note?.kind !== "answer" && m.coordinator_note?.kind !== "plan");
    state.state = result ? (result.outcome === "send_back" ? "sent_back" : "started") : newer ? "superseded" : "open";
  }
  return out;
}

/** The plan in a thread that waits on the person: open, the newest, and not answered by any reply since. Null when none. */
export function inboxPlanWaiting(
  messages: readonly InboxPlanMessageLike[],
  isNote?: (m: InboxPlanMessageLike) => boolean,
): InboxPlanState | null {
  if (!messages.some((m) => m.author.kind === "agent" && /:::\s*plan/i.test(m.body))) return null;
  let waiting: InboxPlanState | null = null;
  for (const state of inboxPlanStates(messages, isNote).values()) if (state.state === "open" && !state.replied) waiting = state;
  return waiting;
}
