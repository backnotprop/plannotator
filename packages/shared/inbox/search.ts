/**
 * Plannotator Inbox search: an in-memory inverted index over the store,
 * built lazily on the first search in slices that yield, and kept current
 * from the store's lines. The design of record is the approved "inbox-search"
 * brief (owner approval 2026-10-13; not in this repo); what a build here
 * needs from it is in docs/agent-guides/inbox-notifications-and-agents.md
 * ("Search").
 *
 * What is indexed, one document each:
 *   thread    its subject (the current one, following a replaced question's
 *             subject) and thread name (title fields), its project's name
 *   message   an agent message's body as text (question blocks, images and
 *             link targets dropped; code kept as text), each question's
 *             prompt, context, choice labels and the person's answer, the
 *             agent's name; the person's own reply words (not the generated
 *             "Answered N questions." line, not the answers section); the
 *             Inbox's own notes (set aside, reopened) are not indexed
 *   file      an attachment's name (title) and the last two path segments
 *   guide     a guided review's title
 *   project   its name (title) and root
 *
 * Text rules (normalization, tokens, ranges, snippets) are
 * @plannotator/core/inbox-search, which the window shares.
 *
 * A query's terms must all match, the last one as a prefix. Words in double
 * quotes must stand together, in order, in one field (`parseInboxSearchQuery`):
 * the terms are intersected first, then each candidate's token sequence is
 * checked for the phrase. Ranking inside a
 * group: the match tier (the terms as a phrase, then every term as a whole
 * word, then the last as a prefix; inside a tier a match in title fields
 * first), then open before archived, then the project the person searches
 * from (ties only, never a filter), then the newest.
 */

import { type InboxScope } from "./inbox-set";
import { inboxAuthorShownName, inboxNoteAuthor, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import {
  inboxSearchMarksFound,
  inboxSearchPhraseOf,
  inboxSearchPhrasesHold,
  inboxSearchRanges,
  inboxSearchSnippet,
  parseInboxSearchQuery,
  type InboxSearchParsedQuery,
  scanInboxSearchTokens,
  tokenizeInboxSearchText,
  INBOX_SEARCH_BROWSE_LIMIT,
  INBOX_SEARCH_CAPS,
  INBOX_SEARCH_GROUPS,
  INBOX_SEARCH_LIMIT_MAX,
  INBOX_SEARCH_RECENT_THREADS,
  type InboxSearchAnswer,
  type InboxSearchFrom,
  type InboxSearchGroupId,
  type InboxSearchProjectRef,
  type InboxSearchQuery,
  type InboxSearchRow,
  type InboxSearchThreadRow,
} from "@plannotator/core/inbox-search";
import { findQuestionBlocks, QUESTION_ANSWERS_HEADING, type QuestionAnswer } from "@plannotator/core/question-block";
import { INBOX_STILL_OPEN_LINE } from "@plannotator/core/inbox-questions";
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import { withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { isInboxRunNote } from "@plannotator/core/inbox-run-note";
import {
  displayInboxSubject,
  inboxAgentName,
  inboxSectionWaitsOnPerson,
  isInboxNote,
  type InboxLine,
  type InboxListRow,
  type InboxMessage,
  type InboxProject,
  type InboxQuestion,
  type InboxQuestionRecord,
  type InboxSectionId,
} from "@plannotator/core/inbox-types";
import { inboxRowArchived } from "./list";
import { confirmedTop, topOf } from "./search-confirm";
import { canPrefixId, fnvString, ID_BUCKETS, ID_PREFIX_KEEP, ID_PREFIX_LENGTH, isIdLikeToken, Postings, Vocabulary } from "./search-vocabulary";
import type { InboxStore } from "./store";

// The wire (answers, rows, the query) is @plannotator/core/inbox-search's, so the window reads it without this package.
export {
  INBOX_SEARCH_BROWSE_LIMIT,
  INBOX_SEARCH_CAPS,
  INBOX_SEARCH_GROUPS,
  INBOX_SEARCH_LIMIT_MAX,
  INBOX_SEARCH_RECENT_THREADS,
  INBOX_SEARCH_SORTS,
  INBOX_SEARCH_STATUSES,
  type InboxSearchAnswer,
  type InboxSearchFileRow,
  type InboxSearchFrom,
  type InboxSearchGroupId,
  type InboxSearchMessageRow,
  type InboxSearchProjectRef,
  type InboxSearchProjectRow,
  type InboxSearchQuery,
  type InboxSearchRow,
  type InboxSearchSort,
  type InboxSearchStatus,
  type InboxSearchThreadRow,
} from "@plannotator/core/inbox-search";

// ─────────────────────────────── Text ───────────────────────────────

const ANSWERS_HEADING_LINE = new RegExp(`^#{1,6}\\s+${QUESTION_ANSWERS_HEADING}\\s*$`);

/** A line with something `plainInline` rewrites. */
const INLINE_MARKUP = /[[<*_~`|]/;

/*
 * Each pass below goes over the text once. A pattern that looks for its end again from every opening mark takes
 * seconds on a long run of them (a log's "[[[[…").
 */

/** `open`…`](target)` replaced by nothing, or by its label. */
function withoutTargets(text: string, open: "![" | "[", keepLabel: boolean): string {
  let out = "";
  let from = 0;
  for (let at = text.indexOf(open); at >= 0; ) {
    const label = text.indexOf("]", at + open.length);
    if (label < 0) break;
    if (text[label + 1] !== "(") {
      at = text.indexOf(open, label + 1);
      continue;
    }
    const target = text.indexOf(")", label + 2);
    if (target < 0) break;
    out += text.slice(from, at) + (keepLabel ? text.slice(at + open.length, label) : "");
    from = target + 1;
    at = text.indexOf(open, from);
  }
  return from === 0 ? text : out + text.slice(from);
}

/** `[[target]]` and `[[target|label]]` as their label, else their target. */
function wikiLinksAsText(text: string): string {
  const stop = /[\]|]/g;
  let out = "";
  let from = 0;
  for (let at = text.indexOf("[["); at >= 0; ) {
    stop.lastIndex = at + 2;
    const mid = stop.exec(text)?.index ?? -1;
    if (mid < 0) break;
    const end = text[mid] === "]" ? mid : text.indexOf("]", mid + 1);
    if (end < 0) break;
    if (text[end + 1] !== "]") {
      at = text.indexOf("[[", end + 1);
      continue;
    }
    out += text.slice(from, at) + text.slice(end === mid ? at + 2 : mid + 1, end);
    from = end + 2;
    at = text.indexOf("[[", from);
  }
  return from === 0 ? text : out + text.slice(from);
}

/** `<https://…>` and `<mailto:…>` out. */
function withoutAutolinks(text: string): string {
  const open = /<(?:https?|mailto):/g;
  const stop = /[>\s]/g;
  let out = "";
  let from = 0;
  for (let found = open.exec(text); found; found = open.exec(text)) {
    stop.lastIndex = open.lastIndex;
    const end = stop.exec(text)?.index ?? -1;
    if (end < 0) break;
    open.lastIndex = end + 1;
    if (text[end] !== ">") continue;
    out += text.slice(from, found.index);
    from = end + 1;
  }
  return from === 0 ? text : out + text.slice(from);
}

function withoutTags(text: string): string {
  const last = text.lastIndexOf(">") + 1;
  return last === 0 ? text : text.slice(0, last).replace(/<\/?[A-Za-z][^>]*>/g, "") + text.slice(last);
}

const EMPHASIS_MARKS = ["**", "__", "~~", "*"] as const;

/** Emphasis marks out, their words kept. A mark opens after no word character, `*` or `~`, and closes before a space, punctuation or the end. */
function withoutEmphasis(text: string): string {
  const open = /(?:^|[^\w*~])(?=[*_~])/g;
  // Each mark's next place that can close it: the same for every opening before it.
  const closes = EMPHASIS_MARKS.map(() => -1);
  const closeOf = (mark: number, min: number): number => {
    if (closes[mark]! >= min) return closes[mark]!;
    const word = EMPHASIS_MARKS[mark]!;
    let at = text.indexOf(word, min);
    while (at >= 0 && !(/\S/.test(text[at - 1]!) && /^$|[\s,;:!?)\]"'.]/.test(text.charAt(at + word.length)))) at = text.indexOf(word, at + 1);
    return (closes[mark] = at < 0 ? Infinity : at);
  };
  let out = "";
  let from = 0;
  for (let found = open.exec(text); found; found = open.exec(text)) {
    const at = found.index + found[0].length;
    // An empty match (the start of the text) does not move the search on by itself.
    open.lastIndex = Math.max(at, found.index + 1);
    for (let mark = 0; mark < EMPHASIS_MARKS.length; mark += 1) {
      const word = EMPHASIS_MARKS[mark]!;
      const start = at + word.length;
      if (!text.startsWith(word, at) || !/\S/.test(text.charAt(start))) continue;
      const close = closeOf(mark, start + 1);
      if (close === Infinity) continue;
      out += text.slice(from, at) + text.slice(start, close);
      from = open.lastIndex = close + word.length;
      break;
    }
  }
  return from === 0 ? text : out + text.slice(from);
}

/** Inline markdown as plain text: images out, link labels kept (targets dropped), tags and emphasis marks out, code kept. */
function plainInline(text: string): string {
  const linked = wikiLinksAsText(withoutTargets(withoutTargets(text, "![", false), "[", true));
  return withoutEmphasis(withoutTags(withoutAutolinks(linked))).replace(/`+/g, "");
}

/**
 * A message's markdown as the text search reads and snippets show: question
 * blocks out (their prompts, choices and answers are indexed on the
 * question), fences' markers out and their code kept, block marks out,
 * table pipes as spaces, link labels kept and targets dropped, images out.
 */
export function inboxSearchBodyText(markdown: string): string {
  const out: string[] = [];
  forEachInboxSearchBodyLine(markdown, (line) => out.push(line));
  return out.join("\n").trim();
}

/**
 * A message's markdown as an exact phrase reads it (`inboxSearchPhrasesHold`):
 * `inboxSearchBodyText`'s lines, a blank line before each line that starts a
 * block (`forEachInboxSearchBodyLine`'s `starts`), so a phrase never runs from
 * one paragraph, heading, list item, table row or fence into the next.
 */
export function inboxSearchBlockText(markdown: string): string {
  let out = "";
  forEachInboxSearchBodyLine(markdown, (line, starts) => {
    out += out ? (starts ? "\n\n" : "\n") + line : line;
  });
  return out;
}

/**
 * `inboxSearchBodyText`'s lines, one at a time (the index tokenizes them
 * without joining them). `starts`: the line begins a block (a paragraph): the
 * first line, a line after a blank line, a heading or table row (and the line
 * after one), a list item, a change into or out of a block quote, the first
 * line inside or after a fence, a line after a dropped one (a question block,
 * a rule, a line that held only an image). Lines joined by a single line
 * break inside a paragraph are one block, so a soft-wrapped sentence is one.
 */
export function forEachInboxSearchBodyLine(markdown: string, visit: (line: string, starts: boolean) => void): void {
  const skips = markdown.includes(":::question") ? findQuestionBlocks(markdown, { frontmatter: false }).map((b) => [b.startLine, b.endLine] as const) : [];
  // The blocks come in order, as the lines do: the first one that has not ended.
  let skip = 0;
  let fence: string | null = null;
  let lineNo = 0;
  // The next line visited begins a block; the last one visited was in a block quote.
  let pending = true;
  let quoted = false;
  for (let at = 0; at <= markdown.length; ) {
    let next = markdown.indexOf("\n", at);
    if (next < 0) next = markdown.length;
    let raw = markdown.slice(at, next);
    at = next + 1;
    lineNo += 1;
    if (raw.endsWith("\r")) raw = raw.slice(0, -1);
    while (skip < skips.length && skips[skip]![1] < lineNo) skip += 1;
    if (skip < skips.length && lineNo >= skips[skip]![0]) {
      pending = true;
      continue;
    }
    const line = raw.trim();
    if (fence !== null) {
      if (line.startsWith(fence)) {
        fence = null;
        pending = true;
      } else {
        visit(raw, pending);
        pending = line.length === 0;
      }
      continue;
    }
    if (line.length === 0) {
      pending = true;
      continue;
    }
    const first = line.charCodeAt(0);
    if (first === 0x60 || first === 0x7e) {
      const open = /^(`{3,}|~{3,})/.exec(line);
      if (open) {
        fence = open[1]!;
        pending = true;
        quoted = false;
        continue;
      }
    }
    // Most lines are prose: only a line that starts with a mark, or holds inline markup, is rewritten.
    const marked = first === 0x23 || first === 0x3e || first === 0x2d || first === 0x2a || first === 0x2b || first === 0x3a || first === 0x7c || first === 0x5f || (first >= 0x30 && first <= 0x39);
    if (marked && (/^:{3,}/.test(line) || /^[-*_]{3,}$/.test(line) || /^\|?\s*:?-{3,}/.test(line))) {
      pending = true;
      continue;
    }
    let starts = pending;
    let alone = false;
    let text = line;
    if (marked) {
      const heading = line.replace(/^#{1,6}\s+/, "");
      const unquoted = heading.replace(/^>\s?/, "");
      text = unquoted.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "");
      // A heading or a table row is a block of its own; a list item starts one.
      alone = heading !== line || first === 0x7c;
      if (alone || text !== unquoted) starts = true;
    }
    const inQuote = first === 0x3e;
    if (inQuote !== quoted) starts = true;
    quoted = inQuote;
    if (INLINE_MARKUP.test(text)) text = plainInline(text.replace(/\|/g, " "));
    visit(text, starts);
    // A line left with no words (it held only an image) ends its block, as a blank line does.
    pending = alone || text.trim().length === 0;
  }
}

/**
 * The person's own words in a reply: not the generated first line, not the
 * still-open line, not the answers section, and not the skills block the window pastes at the end (a
 * human-only skill's SKILL.md text, which the person did not write; the
 * `$name` they typed stays in their words, so the reply is still found by it).
 */
export function inboxSearchReplyText(body: string, message?: { reask?: readonly string[] | null }): string {
  return inboxSearchBodyText(replyWordsMarkdown(body, message));
}

/** The markdown of the person's words in a reply (`inboxSearchReplyText` reads it as body text; the index reads it line by line). */
function replyWordsMarkdown(body: string, message?: { reask?: readonly string[] | null }): string {
  // A Re-ask note carries no words of the person's: its body is the instructions the Inbox wrote for the agent.
  if ((message?.reask?.length ?? 0) > 0) return "";
  return replyWordsOf(withoutInboxSkillsBlock(body));
}

/** replyWordsMarkdown for a body whose skills block is already gone (a windowed long reply). */
function replyWordsOf(body: string): string {
  const lines = body.split(/\r?\n/);
  // The answers section, or the still-open line the store writes before it (folding.ts replyWords cuts the same).
  const at = lines.findIndex((line) => ANSWERS_HEADING_LINE.test(line.trim()) || INBOX_STILL_OPEN_LINE.test(line.trim()));
  const kept = (at >= 0 ? lines.slice(0, at) : lines).join("\n");
  return kept.replace(/^\s*(?:Answered \d+ questions?(?:, skipped \d+)?|Skipped \d+ questions?)\.\s*/, "");
}

function answerText(answer: QuestionAnswer | null): string {
  if (!answer || answer.skipped) return "";
  const parts = [...answer.selected];
  if (answer.other) parts.push(answer.other);
  if (answer.text) parts.push(answer.text);
  return parts.join(", ");
}

function fileFolder(path: string): string | null {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2]! : null;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase().slice(0, 8) : "file";
}

/** Marks as the wire carries them: [start, length]. */
function toMarks(ranges: readonly [number, number][]): [number, number][] {
  return ranges.map(([a, b]) => [a, b - a]);
}

// ─────────────────────────────── Index ───────────────────────────────

type DocType = "thread" | "message" | "file" | "guide" | "project";

interface Doc {
  key: string;
  type: DocType;
  /** The record's id (thread root, message, attachment, guide's message, project). */
  ref: string;
  threadId: string | null;
  projectId: string;
  at: number;
  /** Who wrote it, for From (a thread's comes from its facts). */
  from: InboxSearchFrom | null;
  /**
   * The token sequence as varints (token ids; 0 separates fields, so a phrase
   * never spans two). Title fields come first. Most ids are small, so most
   * tokens take one byte.
   */
  tokens: Uint8Array;
  /** Tokens in the sequence, separators included. */
  count: number;
  /** How many leading tokens are the title fields. */
  titleLen: number;
  /** What the fields were made from (their changeable parts): a re-index that changes nothing is skipped. */
  sig: string;
}

/** A growable byte buffer for varints. */
class Bytes {
  buf: Uint8Array;
  len = 0;
  constructor(size = 16) {
    this.buf = new Uint8Array(size);
  }
  push(value: number): void {
    if (this.len + 5 > this.buf.length) {
      const grown = new Uint8Array(Math.max(this.buf.length * 2, this.len + 16));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    let v = value;
    while (v >= 0x80) {
      this.buf[this.len++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buf[this.len++] = v;
  }
  /** The bytes, trimmed to what was written (a copy). */
  take(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

/** Facts of a thread that filters and ranking read, from its list row; cached until a line touches the thread. */
interface ThreadFacts {
  projectId: string;
  section: InboxSectionId;
  archived: boolean;
  lastAt: string;
  subject: string;
  threadName: string | null;
  agent: boolean;
  me: boolean;
}

/** A field: text, or a message body read line by line as `inboxSearchBodyText` reads it. */
type Field = string | { body: string };

interface FieldSet {
  title: Field[];
  other: Field[];
}

export interface InboxSearchIndexOptions {
  /** How long a build slice works before it yields (default 5 ms: the slice that ends with a long message, or a collection, still stays under the brief's 8 ms). */
  sliceMs?: number;
  /** Yield between slices (default setImmediate, else setTimeout 0). */
  yieldNow?: () => Promise<void>;
  now?: () => number;
}

const defaultYield = (): Promise<void> =>
  new Promise((resolve) => (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

/** What a build or a flush measured (the window never sees it; tests and the benchmark read it). */
export interface InboxSearchBuildStats {
  docs: number;
  threads: number;
  tokens: number;
  vocabulary: number;
  /** Shared ids in use by id-like tokens (hashes, ULIDs, timestamps; see search-vocabulary.ts). */
  idBuckets: number;
  /** The index's memory, roughly (`indexBytes`). */
  indexBytes: number;
  slices: number;
  longestSliceMs: number;
  /** Slices that ran past 8 ms (the brief's bound): a collection or a long message at the end of a slice. */
  slicesOver8Ms: number;
  totalMs: number;
}

export class InboxSearchIndex {
  private readonly store: InboxStore;
  private readonly sliceMs: number;
  private readonly yieldNow: () => Promise<void>;
  private readonly now: () => number;

  private docs: (Doc | null)[] = [];
  private byKey = new Map<string, number>();
  private dead = 0;
  /** Token ids (0 is the field separator; id-like tokens share buckets) and each id's documents in increasing order (a document number is never reused). See search-vocabulary.ts. */
  private vocab = new Vocabulary();
  private postings = new Postings();
  private facts = new Map<string, ThreadFacts>();
  /** Project names as indexed into thread documents, to notice a rename. */
  private projectNames = new Map<string, string>();

  private built = false;
  /** When a search last asked for the index (`dropIfIdle`). */
  private usedAt = 0;
  private building: Promise<void> | null = null;
  private generation = 0;
  private reloadsSeen = -1;
  private buildTotal = 0;
  private stats: InboxSearchBuildStats | null = null;

  private dirtyThreads = new Set<string>();
  private dirtyMessages = new Set<string>();
  private dirtyProjects = new Set<string>();
  private unsubscribe: (() => void) | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  // Query scratch, reused.
  private mark = new Int32Array(0);
  private epoch = 0;
  /**
   * Per id, the query terms it matches as bits (a query has at most 8 terms),
   * and `BUCKET_FLAG` kept on every id bucket: in a document's tokens a bucket
   * id is followed by the id's two hashes (`put`).
   */
  private termOf = new Uint16Array(0);
  /** Ids below this carry their `BUCKET_FLAG`. */
  private termFlagged = 0;
  private seq = new Bytes(4096);

  constructor(store: InboxStore, options: InboxSearchIndexOptions = {}) {
    this.store = store;
    this.sliceMs = options.sliceMs ?? 5;
    this.yieldNow = options.yieldNow ?? defaultYield;
    this.now = options.now ?? (() => performance.now());
  }

  /** Stop listening to the store. */
  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  /**
   * Let a built index go when no search asked for it for `idleMs` (the server: only when memory is short): its memory
   * is given back and it stops following the store; the next search builds it again from the store. True when it went.
   */
  dropIfIdle(idleMs: number): boolean {
    if (!this.built || this.building || this.now() - this.usedAt < idleMs) return false;
    this.dispose();
    this.built = false;
    this.generation += 1;
    this.resetIndex();
    this.dirtyThreads.clear();
    this.dirtyMessages.clear();
    this.dirtyProjects.clear();
    this.mark = new Int32Array(0);
    this.seq = new Bytes(4096);
    return true;
  }

  /** The index is built and current with the store's last re-read. */
  ready(): boolean {
    return this.built && this.reloadsSeen === this.store.reloadCount() && !this.tooManyDead();
  }

  /** Threads the index covers, or is building over. */
  threadCount(): number {
    return this.building ? this.buildTotal : this.store.threadIds("all").length;
  }

  lastBuildStats(): InboxSearchBuildStats | null {
    return this.stats;
  }

  /** Build (or rebuild after a re-read) unless current; one build at a time, every caller awaits it. */
  ensureBuilt(): Promise<void> {
    this.usedAt = this.now();
    if (this.ready()) return Promise.resolve();
    if (this.building) return this.building;
    const generation = ++this.generation;
    this.building = this.build(generation).finally(() => {
      if (this.generation === generation) this.building = null;
    });
    return this.building;
  }

  private tooManyDead(): boolean {
    return this.dead > 2000 && this.dead > this.byKey.size;
  }

  private listen(): void {
    if (this.unsubscribe) return;
    const lines = this.store.subscribe((line) => this.noteLine(line));
    // A reply draft writes no line but moves its thread's section (the status filter reads it).
    const drafts = this.store.onReplyDraftChange((threadId) => this.facts.delete(threadId));
    this.unsubscribe = () => {
      lines();
      drafts();
    };
  }

  /** A store line marks what it touches; the next search (or a short timer) re-indexes it. */
  private noteLine(line: InboxLine): void {
    switch (line.kind) {
      case "project":
        // A new project can change the others' names too ("api" becomes "work/api"): every label is read again.
        for (const project of this.store.allProjects()) this.dirtyProjects.add(project.id);
        break;
      case "message":
        this.dirtyMessages.add(line.record.id);
        this.dirtyThreads.add(line.record.thread_id);
        break;
      case "question": {
        this.dirtyMessages.add(line.record.message_id);
        const message = this.store.message(line.record.message_id);
        if (message) this.dirtyThreads.add(message.thread_id);
        break;
      }
      case "annotation":
        // Not indexed, but a comment waiting for a Send moves its thread's section (`unsent`).
        this.facts.delete(line.record.thread_id);
        return;
      case "card":
        return;
    }
    if (line.kind === "message" || line.kind === "question") {
      const threadId = line.kind === "message" ? line.record.thread_id : this.store.message(line.record.message_id)?.thread_id;
      if (threadId) this.facts.delete(threadId);
    }
    if (this.built && !this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.built && !this.building) this.flush();
      }, 50);
    }
  }

  private resetIndex(): void {
    this.docs = [];
    this.byKey = new Map();
    this.dead = 0;
    this.vocab = new Vocabulary();
    this.postings = new Postings();
    this.termOf = new Uint16Array(0);
    this.termFlagged = 0;
    this.facts = new Map();
    this.projectNames = new Map();
  }

  private async build(generation: number): Promise<void> {
    this.listen();
    const started = this.now();
    let sliceStart = started;
    let slices = 1;
    let longest = 0;
    let over = 0;
    const reloads = this.store.reloadCount();
    this.built = false;
    this.resetIndex();
    this.dirtyThreads.clear();
    this.dirtyMessages.clear();
    this.dirtyProjects.clear();
    const threadIds = this.store.threadIds("all");
    this.buildTotal = threadIds.length;
    const maybeYield = async (): Promise<boolean> => {
      const t = this.now();
      if (t - sliceStart < this.sliceMs) return true;
      longest = Math.max(longest, t - sliceStart);
      if (t - sliceStart > 8) over += 1;
      await this.yieldNow();
      slices += 1;
      sliceStart = this.now();
      // A re-read or a newer build while this one waited: this build is void.
      return this.generation === generation && this.store.reloadCount() === reloads;
    };
    for (const project of this.store.allProjects()) this.indexProject(project);
    for (const threadId of threadIds) {
      // Read without keeping the thread in memory (`peekThread`), so the build never empties the thread cache.
      const questions = new Map<string, InboxQuestionRecord>();
      const messages = this.store.peekThread(threadId, questions);
      // A slice ends between messages, so one thread of long messages never holds the server.
      const root = messages.find((message) => message.id === threadId);
      for (const message of messages) {
        this.indexMessage(message, root, questions);
        if (!(await maybeYield())) return;
      }
      this.indexThread(threadId, false, messages);
      if (!(await maybeYield())) return;
    }
    // Finish a growth of the word table still under way, then give back the arrays' growth slack, each step in a slice of its own.
    while (!this.vocab.settleGrowth(1 << 16)) {
      if (!(await maybeYield())) return;
    }
    for (const part of [this.vocab, this.postings]) {
      longest = Math.max(longest, this.now() - sliceStart);
      if (this.now() - sliceStart > 8) over += 1;
      await this.yieldNow();
      slices += 1;
      sliceStart = this.now();
      if (this.generation !== generation || this.store.reloadCount() !== reloads) return;
      part.compact();
    }
    longest = Math.max(longest, this.now() - sliceStart);
    if (this.now() - sliceStart > 8) over += 1;
    if (this.generation !== generation || this.store.reloadCount() !== reloads) return;
    this.reloadsSeen = reloads;
    this.built = true;
    // Lines that arrived while building touched records already read or not yet: re-index them now.
    this.flush();
    let tokens = 0;
    for (const doc of this.docs) if (doc) tokens += doc.count;
    this.stats = {
      docs: this.byKey.size,
      threads: threadIds.length,
      tokens,
      vocabulary: this.vocab.count(),
      idBuckets: this.vocab.bucketCount(),
      indexBytes: this.indexBytes(),
      slices,
      longestSliceMs: longest,
      slicesOver8Ms: over,
      totalMs: this.now() - started,
    };
  }

  /** Re-index what lines touched since the last flush. Runs before every search. */
  flush(): void {
    if (!this.built) return;
    for (const id of this.dirtyProjects) {
      const project = this.store.project(id);
      if (project) {
        const renamed = this.projectNames.has(id) && this.projectNames.get(id) !== project.name;
        this.indexProject(project);
        if (renamed) {
          const roots = this.store.projectRootIds(id);
          for (const threadId of this.store.threadIds("all")) if (roots.has(threadId) && this.store.message(threadId)?.project_id === id) this.dirtyThreads.add(threadId);
        }
      }
    }
    this.dirtyProjects.clear();
    for (const id of this.dirtyMessages) {
      const message = this.store.message(id);
      if (message) this.indexMessage(message);
    }
    this.dirtyMessages.clear();
    for (const threadId of this.dirtyThreads) {
      this.facts.delete(threadId);
      this.indexThread(threadId, false);
    }
    this.dirtyThreads.clear();
  }

  // ── documents ──

  private put(key: string, type: DocType, meta: { ref: string; threadId: string | null; projectId: string; at: string; from: InboxSearchFrom | null }, fields: FieldSet, sig: string): void {
    const existing = this.byKey.get(key);
    const at = Date.parse(meta.at) || 0;
    if (existing !== undefined) {
      const doc = this.docs[existing]!;
      if (doc.sig === sig) {
        doc.at = at;
        doc.from = meta.from;
        doc.projectId = meta.projectId;
        return;
      }
      this.remove(key);
    }
    const seq = this.seq;
    seq.len = 0;
    let count = 0;
    let lastWasToken = false;
    // The document's number, and each token's posting written the first time the token is seen in it (`Postings.add` skips the rest).
    const number = this.docs.length;
    const vocab = this.vocab;
    const postings = this.postings;
    const add = (id: number) => {
      seq.push(id);
      count += 1;
      lastWasToken = true;
      postings.add(id, number);
      if (vocab.lastWasId) {
        // An id: what confirms it, or a start of it, without the text (`ID_TAIL_*`). A number's bucket holds the low
        // bits of its hash and its tail the rest; an id with a letter keeps its first 12 characters, whole when it is
        // no longer, else with 21 bits of its whole hash.
        const keep = vocab.lastPrefixLength;
        const complete = keep > 0 && vocab.lastIdLength === keep;
        seq.push(keep | (complete ? ID_TAIL_COMPLETE : 0));
        if (keep === 0) seq.push(Math.floor(vocab.lastHash / ID_BUCKETS));
        else if (!complete) seq.push(vocab.lastHash >>> 11);
        for (let k = 0; k < keep; k++) seq.push(vocab.lastPrefix[k]!);
      }
    };
    const visit = (token: string) => add(vocab.idOfToken(token));
    let current = "";
    const visitSpan = (start: number, end: number, upper: boolean) => add(vocab.idOfSpan(current, start, end, upper));
    const scan = (text: string) => {
      current = text;
      scanInboxSearchTokens(text, visitSpan, visit);
    };
    const push = (fields: Field[]) => {
      for (const field of fields) {
        if (!field) continue;
        if (lastWasToken) {
          seq.push(0);
          count += 1;
          lastWasToken = false;
        }
        if (typeof field === "string") scan(field);
        else forEachInboxSearchBodyLine(field.body, scan);
      }
    };
    push(fields.title);
    const titleLen = count;
    push(fields.other);
    if (count === 0) return;
    const tokens = seq.take();
    this.docs.push({ key, type, ref: meta.ref, threadId: meta.threadId, projectId: meta.projectId, at, from: meta.from, tokens, count, titleLen, sig });
    this.byKey.set(key, number);
  }

  /** A token's documents (live or not), in increasing order. */
  private postingsOf(id: number): Int32Array {
    return this.postings.list(id);
  }

  /** What the index holds in memory, roughly (typed arrays' capacity, the token sequences, the per-document records). */
  indexBytes(): number {
    let docs = 0;
    for (const doc of this.docs) docs += doc ? 160 + doc.tokens.byteLength + doc.key.length * 2 + doc.sig.length * 2 : 8;
    return this.vocab.bytes() + this.postings.bytes() + this.termOf.byteLength + docs;
  }

  private remove(key: string): void {
    const number = this.byKey.get(key);
    if (number === undefined) return;
    this.docs[number] = null;
    this.byKey.delete(key);
    this.dead += 1;
  }

  private indexProject(project: InboxProject): void {
    this.projectNames.set(project.id, project.name);
    this.put(`p:${project.id}`, "project", { ref: project.id, threadId: null, projectId: project.id, at: project.created_at, from: null }, projectFields(project), `${project.name}\u0001${project.root}`);
  }

  /** A thread's own document; with `withMessages`, its messages' too. `messages`: the thread's, already read (the build). */
  private indexThread(threadId: string, withMessages: boolean, messages?: readonly InboxMessage[]): void {
    const root = messages?.find((message) => message.id === threadId) ?? this.store.message(threadId);
    // A ghost thread (Swarm, `ghost_of`) is reached only through its parent: never found by search.
    if (!root || root.thread_id !== threadId || root.taken_back_at || root.ghost_of) {
      this.remove(`t:${threadId}`);
      this.facts.delete(threadId);
      return;
    }
    if (withMessages) for (const id of this.store.threadMessageIds(threadId)) {
      const message = this.store.message(id);
      if (message) this.indexMessage(message);
    }
    const facts = this.factsOf(threadId, messages);
    const fields = this.threadFields(root);
    this.put(
      `t:${threadId}`,
      "thread",
      { ref: threadId, threadId, projectId: root.project_id, at: facts?.lastAt ?? root.created_at, from: null },
      fields,
      `${fields.title[0]}\u0001${fields.title[1]}\u0001${fields.other[0] ?? ""}`,
    );
  }

  // ── fields: what each document is made of, read by the index (`put`) and again from the store (`fieldsOf`) ──

  /** A thread: its current subject and its thread name as title fields; its project's name. */
  private threadFields(root: InboxMessage): { title: [string, string]; other: string[] } {
    const subject = this.factsOf(root.id)?.subject ?? displayInboxSubject(root.subject) ?? "";
    const project = this.store.project(root.project_id);
    return { title: [subject, root.thread_name ?? ""], other: project ? [project.name] : [] };
  }

  /** A message: the person's own reply words; or an agent's body, each question's texts, then the agent's name. */
  /** `root`: the thread's root, already read with the message (the build). */
  private messageFields(message: InboxMessage, root?: InboxMessage, peeked?: ReadonlyMap<string, InboxQuestionRecord>): FieldSet {
    if (isPersonAuthor(message.author)) {
      const noted = inboxNoteAuthor(message);
      return { title: [], other: [{ body: replyWordsMarkdown(message.body, message) }, ...(noted ? [noted.name] : [])] };
    }
    const questions = root ? this.store.questionsOfRead(message, root, peeked) : this.store.questionsOf(message.id);
    return { title: [], other: [{ body: message.body }, ...questions.flatMap(questionTexts), inboxAgentName(message.author)] };
  }

  /** The fields a document was indexed from, read again from the store (null: the record is gone). */
  private fieldsOf(doc: Doc): FieldSet | null {
    switch (doc.type) {
      case "thread": {
        const root = this.store.message(doc.ref);
        return root ? this.threadFields(root) : null;
      }
      case "message": {
        const message = this.store.message(doc.ref);
        return message ? this.messageFields(message) : null;
      }
      case "file": {
        const hit = this.store.attachment(doc.ref);
        return hit ? fileFields(hit.attachment) : null;
      }
      case "guide": {
        const guide = this.store.message(doc.ref)?.guide;
        return guide ? guideFields(guide) : null;
      }
      case "project": {
        const project = this.store.project(doc.ref);
        return project ? projectFields(project) : null;
      }
    }
  }

  private indexMessage(message: InboxMessage, root?: InboxMessage, peeked?: ReadonlyMap<string, InboxQuestionRecord>): void {
    const meta = { ref: message.id, threadId: message.thread_id, projectId: message.project_id, at: message.created_at };
    if (this.store.ghostParentOf(message.thread_id)) return this.remove(`m:${message.id}`);
    if (isPersonAuthor(message.author)) {
      if (isInboxNote(message) || isInboxRunNote(message)) return;
      if (message.taken_back_at) return this.remove(`m:${message.id}`);
      // A message's body never changes once stored: its length stands for it.
      this.put(`m:${message.id}`, "message", { ...meta, from: inboxNoteAuthor(message) ? "agent" : "me" }, this.messageFields(message, root, peeked), `${message.body.length}`);
      return;
    }
    const fields = this.messageFields(message, root, peeked);
    // After the body: each question's texts, then the agent's name.
    const questions = fields.other.slice(1, -1) as string[];
    const name = fields.other[fields.other.length - 1] as string;
    const sig = `${message.body.length}\u0001${name}\u0001${questions.join("\u0001")}`;
    const existing = this.byKey.get(`m:${message.id}`);
    if (existing === undefined || this.docs[existing]!.sig !== sig) {
      this.put(`m:${message.id}`, "message", { ...meta, from: "agent" }, fields, sig);
    } else {
      this.docs[existing]!.at = Date.parse(message.created_at) || 0;
    }
    for (const attachment of message.attachments ?? []) {
      const fields = fileFields(attachment);
      this.put(`f:${attachment.id}`, "file", { ...meta, ref: attachment.id, from: "agent" }, fields, `${attachment.name}\u0001${fields.other[0]}`);
    }
    if (message.guide) this.put(`g:${message.id}`, "guide", { ...meta, from: "agent" }, guideFields(message.guide), message.guide.title);
  }

  // ── facts ──

  private factsOf(threadId: string, messages?: readonly InboxMessage[]): ThreadFacts | null {
    const cached = this.facts.get(threadId);
    if (cached) return cached;
    const row: InboxListRow | null = this.store.listRow(threadId);
    if (!row) return null;
    let agent = false;
    let me = false;
    for (const message of messages ?? this.store.threadMessageIds(threadId).map((id) => this.store.message(id))) {
      if (!message) continue;
      if (message.author.kind === "agent" || inboxNoteAuthor(message)) agent = true;
      else if (!isInboxNote(message) && !isInboxRunNote(message)) me = true;
    }
    const facts: ThreadFacts = {
      projectId: row.project.id,
      section: row.section,
      archived: inboxRowArchived(row),
      lastAt: row.last_at,
      subject: row.subject ?? "",
      threadName: row.thread_name,
      agent,
      me,
    };
    this.facts.set(threadId, facts);
    return facts;
  }

  // ── query ──

  private nextEpoch(): number {
    if (this.mark.length < this.docs.length) {
      const grown = new Int32Array(Math.max(this.docs.length * 2, 1024));
      this.mark = grown;
      this.epoch = 0;
    }
    this.epoch += 1;
    if (this.epoch > 0x7ffffff0) {
      this.mark.fill(0);
      this.epoch = 1;
    }
    return this.epoch;
  }

  /** An id-like term matched by its whole value: its bucket and what each tail shape compares (null: no id has its bucket). */
  private wholeIdTerm(term: string, bit: number, last: boolean): WholeIdTerm | null {
    const hash = fnvString(term);
    const letter = /[a-z]/.test(term);
    const bucket = letter ? this.vocab.prefixBucketOf(fnvString(term.slice(0, ID_PREFIX_LENGTH))) : this.vocab.numberBucketOf(hash);
    if (bucket < 0) return null;
    return {
      bucket,
      high: Math.floor(hash / ID_BUCKETS),
      hashBits: hash >>> 11,
      chars: Uint8Array.from(term.slice(0, ID_PREFIX_KEEP), (c) => c.charCodeAt(0)),
      length: term.length,
      term,
      // A number, or an id longer than the 12 characters kept, is told apart by hash bits only.
      hashOnly: !letter || term.length > ID_PREFIX_KEEP,
      bit,
      last,
    };
  }

  /** `termOf` sized for every id, the bucket flag on the ids added since the last query. */
  private prepareTermOf(): Uint16Array {
    const size = this.vocab.size;
    if (this.termOf.length < size) {
      const grown = new Uint16Array(Math.max(Math.ceil(size * 1.25), 1024));
      grown.set(this.termOf);
      this.termOf = grown;
    }
    for (let id = this.termFlagged; id < size; id++) if (this.vocab.isBucket(id)) this.termOf[id] = BUCKET_FLAG;
    this.termFlagged = size;
    return this.termOf;
  }

  /**
   * Documents holding every term (the last as a prefix), with their tier and
   * whether the title fields hold them all. An id-like term is matched by its
   * whole value through its bucket, confirmed by the 32-bit hash kept beside
   * each occurrence; a last term that may start an id (`canPrefixId`, at least
   * 7 characters with a letter) also matches ids that start with it, compared
   * with the first 12 characters kept beside each id, and when it is longer
   * than 12, the rest is read from those documents' text. Without
   * `prefixLast` the last term is a whole word too; each of `phrases` (term
   * indexes, position by position) must stand in one field of the document.
   */
  private match(terms: readonly string[], prefixLast = true, phrases: readonly number[][] = []): { doc: number; tier: number; title: boolean }[] {
    const n = terms.length;
    const vocab = this.vocab;
    const exactIds: number[] = [];
    const ids: IdQuery = { whole: [], prefix: null, prefixBit: 0 };
    for (let i = 0; i < n - 1; i++) {
      const term = terms[i]!;
      if (isIdLikeToken(term)) {
        const spec = this.wholeIdTerm(term, 1 << i, false);
        if (!spec) return [];
        exactIds.push(spec.bucket);
        ids.whole.push(spec);
        continue;
      }
      const id = vocab.idOf(term);
      if (id < 0) return [];
      exactIds.push(id);
    }
    const last = terms[n - 1]!;
    const lastBit = 1 << (n - 1);
    const lastIdLike = isIdLikeToken(last);
    const lastExact = lastIdLike ? -1 : vocab.idOf(last);
    // The words the last term starts (only itself when it is a whole word), then the buckets that may hold it as an id.
    const prefix = prefixLast ? vocab.prefixIds(last) : lastExact >= 0 ? [lastExact] : [];
    const sources = [...prefix];
    if (lastIdLike) {
      const spec = this.wholeIdTerm(last, lastBit, prefixLast);
      if (spec) {
        sources.push(spec.bucket);
        ids.whole.push(spec);
      }
    }
    let prefixNeedsText = false;
    if (prefixLast && canPrefixId(last)) {
      const bucket = vocab.prefixBucketOf(fnvString(last.slice(0, ID_PREFIX_LENGTH)));
      if (bucket >= 0) {
        // An id-like last term with a letter is already there: its whole value and its starts share one bucket.
        if (!sources.includes(bucket)) sources.push(bucket);
        ids.prefix = Uint8Array.from(last.slice(0, ID_PREFIX_KEEP), (c) => c.charCodeAt(0));
        ids.prefixBit = lastBit;
        prefixNeedsText = last.length > ID_PREFIX_KEEP;
      }
    }
    if (sources.length === 0) return [];
    const withIds = ids.whole.length > 0 || ids.prefixBit !== 0;

    const termOf = this.prepareTermOf();
    const touched: number[] = [];
    const flag = (id: number, bit: number) => {
      if ((termOf[id]! & BUCKET_FLAG) !== 0) return;
      if (termOf[id] === 0) touched.push(id);
      termOf[id]! |= bit;
    };
    exactIds.forEach((id, i) => flag(id, 1 << i));
    for (const id of prefix) flag(id, lastBit);

    try {
      let candidates: Int32Array;
      const alive = (list: Int32Array) => {
        let k = 0;
        for (let i = 0; i < list.length; i++) if (this.docs[list[i]!] !== null) list[k++] = list[i]!;
        return list.subarray(0, k);
      };
      if (exactIds.length > 0) {
        const order = [...exactIds].sort((a, b) => this.postings.count(a) - this.postings.count(b));
        candidates = alive(this.postingsOf(order[0]!));
        for (const id of order.slice(1)) {
          const epoch = this.nextEpoch();
          const list = this.postingsOf(id);
          for (let i = 0; i < list.length; i++) this.mark[list[i]!] = epoch;
          let k = 0;
          for (let i = 0; i < candidates.length; i++) if (this.mark[candidates[i]!] === epoch) candidates[k++] = candidates[i]!;
          candidates = candidates.subarray(0, k);
          if (candidates.length === 0) return [];
        }
        // The last term: mark its documents, unless they far outnumber the candidates (then each is scanned below anyway).
        let sourcePostings = 0;
        for (const id of sources) sourcePostings += this.postings.count(id);
        if (sourcePostings <= candidates.length * 32) {
          const epoch = this.nextEpoch();
          for (const id of sources) {
            const list = this.postingsOf(id);
            for (let i = 0; i < list.length; i++) this.mark[list[i]!] = epoch;
          }
          let k = 0;
          for (let i = 0; i < candidates.length; i++) if (this.mark[candidates[i]!] === epoch) candidates[k++] = candidates[i]!;
          candidates = candidates.subarray(0, k);
        }
      } else {
        const epoch = this.nextEpoch();
        let total = 0;
        for (const id of sources) total += this.postings.count(id);
        const out = new Int32Array(total);
        let k = 0;
        for (const id of sources) {
          const list = this.postingsOf(id);
          for (let i = 0; i < list.length; i++) {
            const d = list[i]!;
            if (this.mark[d] === epoch || this.docs[d] === null) continue;
            this.mark[d] = epoch;
            out[k++] = d;
          }
        }
        candidates = out.subarray(0, k);
      }

      const all = (1 << n) - 1;
      const out: { doc: number; tier: number; title: boolean }[] = [];
      // One phrase of every term in order (`"file viewer"`): the scan's own phrase tier says it; else each phrase's bits.
      const wholePhrase = phrases.length === 1 && phrases[0]!.length === n && phrases[0]!.every((term, k) => term === k);
      const phraseBits = wholePhrase ? [] : phrases.map((at) => Uint16Array.from(at, (term) => 1 << term));
      // Per phrase, which of its positions the tokens just read end (`phrasesStand`), reset for each document.
      const phraseRuns = phraseBits.map((bits) => new Uint8Array(bits.length));
      let exactEpoch = -1;
      if (n === 1 && !withIds && phrases.length === 0 && lastExact >= 0) {
        // One word: whole when the exact token is in the document.
        exactEpoch = this.nextEpoch();
        const list = this.postingsOf(lastExact);
        for (let i = 0; i < list.length; i++) this.mark[list[i]!] = exactEpoch;
      }
      for (let c = 0; c < candidates.length; c++) {
        const d = candidates[c]!;
        const doc = this.docs[d]!;
        if (n === 1 && !withIds && phrases.length === 0) {
          // One word: every candidate holds it, and the title needs only the leading tokens.
          out.push({ doc: d, tier: exactEpoch >= 0 && this.mark[d] === exactEpoch ? 2 : 1, title: scanTitle(doc.tokens, doc.titleLen, termOf) });
          continue;
        }
        const found = scanDocument(doc.tokens, doc.titleLen, termOf, lastExact, lastBit, all, withIds ? ids : null);
        if (found < 0) continue;
        if (phrases.length > 0 && !(wholePhrase ? (found & 3) === 3 : phrasesStand(doc.tokens, termOf, withIds ? ids : null, phraseBits, phraseRuns))) continue;
        // The last term only as the start of an id, longer than the 12 characters kept: the text decides.
        if ((found & 8) !== 0 && prefixNeedsText && !this.textHasToken(doc, last, false)) continue;
        let tier = found & 3;
        // An id told apart by hash bits only matched them (a number, an id longer than 12 characters; rare unless it is
        // there): the text confirms the exact token. A last term whose whole value is not there may still start an id.
        const hashOnly = found >> 8;
        if (hashOnly !== 0) {
          let holds = true;
          for (const w of ids.whole) {
            if ((w.bit & hashOnly) === 0 || this.textHasToken(doc, w.term, true)) continue;
            if (w.last && canPrefixId(last) && this.textHasToken(doc, last, false)) {
              tier = 1;
              continue;
            }
            holds = false;
            break;
          }
          if (!holds) continue;
        }
        out.push({ doc: d, tier, title: (found & 4) !== 0 });
      }
      return out;
    } finally {
      for (const id of touched) termOf[id] = 0;
    }
  }

  /**
   * Whether the document's text holds the ASCII id `term` as a whole token
   * (`whole`), or a token starting with it: read only for a document whose
   * kept hash bits or characters already matched.
   */
  private textHasToken(doc: Doc, term: string, whole: boolean): boolean {
    const pattern = tokenPattern(term, whole);
    for (const text of this.docTexts(doc)) if (text && pattern.test(text)) return true;
    return false;
  }

  /** The texts a document was indexed from, read again from the store (`blocks`: each block of a body ended by a blank line, for an exact phrase). */
  private docTexts(doc: Doc, blocks = false): string[] {
    const fields = this.fieldsOf(doc);
    if (!fields) return [];
    const text = (field: Field) => (typeof field === "string" ? field : blocks ? inboxSearchBlockText(field.body) : inboxSearchBodyText(field.body));
    return [...fields.title.map(text), ...fields.other.map(text)];
  }

  /**
   * Answer a query. The index must be built (`ensureBuilt`); lines since the
   * last flush are re-indexed first.
   */
  /**
   * `reader` "agent" (the agents' search, here or from a linked computer): a person's reply whose action item marks
   * can still be taken back is read without its report (`heldBody`); it is found and shown by its words alone.
   */
  search(query: InboxSearchQuery, reader: "person" | "agent" = "person"): InboxSearchAnswer {
    const started = this.now();
    this.usedAt = started;
    this.flush();
    const q = query.q.trim();
    // Without a quote mark: the terms as always, the last a prefix, and `marks` the same array.
    const parsed = parseInboxSearchQuery(q);
    const terms = parsed.terms;
    const tags = query.tags?.length ? new Set(query.tags) : null;
    const filtered = Boolean(query.thread || query.project || query.status || query.from || tags);
    // The threads in any picked tag, read once per answer.
    const tagged = tags ? new Set([...this.store.allThreadTags()].filter(([, ids]) => ids.some((id) => tags.has(id))).map(([thread]) => thread)) : null;
    // The answer's `terms` are the marks: a phrase as one entry (`"file viewer"`), so every highlight marks it as one run.
    const base = { q, terms: parsed.marks, indexing: false, threads: this.threadCount(), ...(query.thread ? { thread: query.thread } : {}) };
    // Every folder, each read as the project it shows under: a combined project's hits name the group.
    const labels = new Map(this.store.allProjects().map((project) => [project.id, { id: this.store.canonicalProjectId(project.id), name: project.name }]));
    if (terms.length === 0 && !filtered) {
      return { ...base, took_ms: this.now() - started, totals: null, groups: null, recent: this.recentThreads(labels, query.inbox ?? "all") };
    }
    const groups: Record<InboxSearchGroupId, { doc: number; score: number }[]> = { threads: [], messages: [], files: [], projects: [] };

    // A snoozed thread stays in search, but it has left its section, so a Status never finds it. Read here, not in the
    // cached facts: a snooze writes no line, and it ends by the clock.
    const snoozed = query.status ? this.store.snoozedThreads() : null;
    const statusOk = (facts: ThreadFacts | null, threadId: string | null): boolean => {
      if (!query.status) return true;
      if (!facts) return false;
      if (query.status === "archived") return facts.archived;
      if (facts.archived || (threadId !== null && snoozed?.has(threadId))) return false;
      if (query.status === "waiting") return inboxSectionWaitsOnPerson(facts.section);
      return facts.section === query.status;
    };
    const fromOk = (doc: Doc, facts: ThreadFacts | null): boolean => {
      if (!query.from) return true;
      if (doc.type === "thread") return query.from === "me" ? !!facts?.me : !!facts?.agent;
      return doc.from === query.from;
    };
    const admit = (doc: Doc): { group: InboxSearchGroupId; facts: ThreadFacts | null } | null => {
      if (query.thread && (doc.type !== "message" || doc.threadId !== query.thread)) return null;
      if (query.inbox && doc.threadId && !this.store.inboxes.holds(query.inbox, doc.threadId)) return null;
      if (query.project && !this.store.sameProject(doc.projectId, query.project)) return null;
      // A combined project is found through the project it went into: only that one has a page.
      if (doc.type === "project" && this.store.canonicalProjectId(doc.ref) !== doc.ref) return null;
      let group: InboxSearchGroupId;
      switch (doc.type) {
        case "thread":
          group = "threads";
          break;
        case "message":
          group = "messages";
          break;
        case "file":
        case "guide":
          group = "files";
          break;
        case "project":
          // A project has no section, no author and no tag: any Status, From or Tag hides it.
          if (query.status || query.from || tags) return null;
          return { group: "projects", facts: null };
      }
      const facts = doc.threadId ? this.factsOf(doc.threadId) : null;
      if (doc.threadId && !facts) return null;
      if (!statusOk(facts, doc.threadId ?? null) || !fromOk(doc, facts)) return null;
      if (tagged && !(doc.threadId && tagged.has(doc.threadId))) return null;
      return { group, facts };
    };
    const score = (tier: number, title: boolean, archived: boolean, current: boolean, at: number): number =>
      ((((tier * 2 + (title ? 1 : 0)) * 2 + (archived ? 0 : 1)) * 2 + (current ? 1 : 0)) * 1e13) + Math.max(0, Math.min(at, 9.99e12));

    if (terms.length === 0 && !query.thread) {
      // Filters with no words: the matching threads, newest first.
      for (const [key, number] of this.byKey) {
        if (!key.startsWith("t:")) continue;
        const doc = this.docs[number]!;
        const admitted = admit(doc);
        if (!admitted) continue;
        groups.threads.push({ doc: number, score: doc.at });
      }
    } else if (terms.length > 0) {
      // Newest, for a project: its threads' latest message (a combined project's too), read once and only when a project
      // matched; a project with no thread keeps the time it was added.
      let projectLatest: Map<string, number> | null = null;
      const latestOf = (doc: Doc): number => {
        if (doc.type !== "project") return doc.at;
        if (!projectLatest) {
          projectLatest = new Map();
          for (const [key, number] of this.byKey) {
            if (!key.startsWith("t:")) continue;
            const thread = this.docs[number]!;
            const id = this.store.canonicalProjectId(thread.projectId);
            if (thread.at > (projectLatest.get(id) ?? -Infinity)) projectLatest.set(id, thread.at);
          }
        }
        return projectLatest.get(doc.ref) ?? doc.at;
      };
      for (const hit of this.match(terms, parsed.prefixLast, parsed.phrases)) {
        const doc = this.docs[hit.doc]!;
        const admitted = admit(doc);
        if (!admitted) continue;
        if (query.thread && !this.saysInThread(doc, parsed)) continue;
        const held = reader === "agent" && doc.type === "message" ? this.heldBody(doc.ref) : null;
        if (held !== null && inboxSearchMarksFound(replyWordsMarkdown(held), parsed.marks) < parsed.marks.length) continue;
        const archived = admitted.facts?.archived ?? false;
        // Newest: by the latest message alone (a thread's latest message, a message's own time, a project's latest
        // thread); best match ranks first.
        const ranked = query.sort === "newest" ? Math.max(0, latestOf(doc)) : score(hit.tier, hit.title, archived, !!query.current && this.store.sameProject(doc.projectId, query.current), doc.at);
        groups[admitted.group].push({ doc: hit.doc, score: ranked });
      }
    }
    const totals = {} as Record<InboxSearchGroupId, number>;
    const answer: Partial<Record<InboxSearchGroupId, InboxSearchRow[]>> = {};
    const scores: Partial<Record<InboxSearchGroupId, number[]>> = {};
    // An exact phrase: the index's candidates are confirmed in their text, best first, as far as the page and the count need.
    const confirm = !query.thread && terms.length > 0 && parsed.exact.length > 0;
    const holds = (doc: number) => inboxSearchPhrasesHold(this.docTexts(this.docs[doc]!, true), parsed.exact);
    for (const id of INBOX_SEARCH_GROUPS) {
      const list = groups[id];
      const shown = !(query.group && query.group !== id) && !(terms.length === 0 && id !== "threads");
      const limit = Math.min(INBOX_SEARCH_LIMIT_MAX, query.limit ?? (query.group ? INBOX_SEARCH_LIMIT_MAX : terms.length === 0 ? INBOX_SEARCH_BROWSE_LIMIT : INBOX_SEARCH_CAPS[id]));
      const offset = query.group ? Math.max(0, query.offset ?? 0) : 0;
      let top: { doc: number; score: number }[] | null = null;
      if (confirm) {
        const kept = confirmedTop(list, shown ? offset + limit : 0, holds);
        totals[id] = kept.total;
        top = kept.top;
      } else totals[id] = list.length;
      if (!shown) continue;
      const rows: InboxSearchRow[] = [];
      const ranks: number[] = [];
      for (const { doc, score } of (top ?? topOf(list, offset + limit)).slice(offset, offset + limit)) {
        const row = this.row(this.docs[doc]!, parsed.marks, labels, parsed.quoted ? terms : null, reader);
        if (!row) continue;
        rows.push({ ...row, score });
        ranks.push(score);
      }
      answer[id] = rows;
      scores[id] = ranks;
    }
    const hits = query.thread ? groups.messages.map(({ doc }) => this.docs[doc]!).sort((a, b) => a.at - b.at).map((doc) => doc.ref) : null;
    return { ...base, took_ms: this.now() - started, totals, groups: answer, recent: null, ...(query.scores ? { scores } : {}), ...(hits ? { hits } : {}) };
  }

  /** Whether the message itself, not only its author's name, holds the query. */
  private saysInThread(doc: Doc, parsed: InboxSearchParsedQuery): boolean {
    if (parsed.exact.length === 0) {
      const message = this.store.message(doc.ref);
      const author = message && (inboxNoteAuthor(message) ?? message.author);
      if (!author || isPersonAuthor(author)) return !!author;
      const last = parsed.terms.length - 1;
      const name = tokenizeInboxSearchText(inboxAgentName(author));
      if (!name.some(({ token }) => parsed.terms.some((term, i) => (parsed.prefixLast && i === last ? token.startsWith(term) : token === term)))) return true;
    }
    const fields = this.fieldsOf(doc)?.other ?? [];
    const said = doc.from === "agent" ? fields.slice(0, -1) : fields;
    const texts = said.map((field) => (typeof field === "string" ? field : inboxSearchBlockText(field.body)));
    return inboxSearchPhrasesHold(texts, parsed.exact) && this.holdsTerms(texts, parsed);
  }

  private holdsTerms(texts: readonly string[], { terms, prefixLast }: InboxSearchParsedQuery): boolean {
    const tokens = texts.flatMap((text) => tokenizeInboxSearchText(text).map(({ token }) => token));
    return terms.every((term, i) => tokens.some((token) => (prefixLast && i === terms.length - 1 ? token.startsWith(term) : token === term)));
  }

  /** The threads the person looked at last (`person_seen_seq`), newest look first. */
  private recentThreads(labels: Map<string, InboxSearchProjectRef>, inbox: InboxScope): InboxSearchThreadRow[] {
    const looked: { id: string; seq: number }[] = [];
    for (const id of this.store.threadIds(inbox)) {
      const seq = this.store.rootSeenSeq(id);
      if (seq !== null) looked.push({ id, seq });
    }
    looked.sort((a, b) => b.seq - a.seq);
    const out: InboxSearchThreadRow[] = [];
    for (const { id } of looked.slice(0, INBOX_SEARCH_RECENT_THREADS)) {
      const facts = this.factsOf(id);
      const root = this.store.message(id);
      if (!facts || !root) continue;
      out.push({
        type: "thread",
        id,
        thread_id: id,
        project: labels.get(facts.projectId) ?? { id: facts.projectId, name: "" },
        title: facts.subject || "(no subject)",
        title_marks: [],
        thread_name: facts.threadName,
        section: facts.section,
        archived: facts.archived,
        at: facts.lastAt,
      });
    }
    return out;
  }

  /** A result row as the window draws it, with marks only in the fields that matched. */
  private row(doc: Doc, terms: readonly string[], labels: Map<string, InboxSearchProjectRef>, quotedTerms: readonly string[] | null = null, reader: "person" | "agent" = "person"): InboxSearchRow | null {
    const project = labels.get(doc.projectId) ?? { id: doc.projectId, name: "" };
    const facts = doc.threadId ? this.factsOf(doc.threadId) : null;
    const where = { project, section: facts?.section ?? null, archived: facts?.archived ?? false };
    switch (doc.type) {
      case "thread": {
        if (!facts) return null;
        const title = facts.subject || "(no subject)";
        return { type: "thread", id: doc.ref, thread_id: doc.ref, ...where, title, title_marks: toMarks(inboxSearchRanges(title, terms)), thread_name: facts.threadName, at: facts.lastAt };
      }
      case "message": {
        const message = this.store.message(doc.ref);
        if (!message || !facts) return null;
        const held = reader === "agent" ? this.heldBody(message.id) : null;
        const noted = inboxNoteAuthor(message);
        const best = this.bestMessageText(held === null ? message : { ...message, body: held }, terms, quotedTerms);
        return {
          type: "message",
          id: message.id,
          thread_id: message.thread_id,
          ...where,
          author: noted ? { kind: "agent", name: noted.name, host: noted.host } : isAgentAuthor(message.author) ? { kind: "agent", name: inboxAgentName(message.author), host: message.author.host ?? null, session: message.author.session ?? undefined } : isPersonAuthor(message.author) ? { kind: "me", name: "You", host: null } : { kind: "agent", name: inboxAuthorShownName(message.author), host: null, unknown: true },
          title: facts.subject || "(no subject)",
          thread_name: facts.threadName,
          snippet: inboxSearchSnippet(best.text, inboxSearchRanges(best.text, terms)),
          question: best.question,
          at: message.created_at,
        };
      }
      case "file": {
        const hit = this.store.attachment(doc.ref);
        if (!hit || !facts) return null;
        const name = hit.attachment.name;
        return {
          type: "file",
          id: hit.attachment.id,
          thread_id: hit.message.thread_id,
          message_id: hit.message.id,
          ...where,
          name,
          name_marks: toMarks(inboxSearchRanges(name, terms)),
          folder: fileFolder(hit.attachment.path),
          kind: fileKind(hit.attachment.kind, name),
          title: facts.subject || "(no subject)",
          thread_name: facts.threadName,
          at: hit.message.created_at,
        };
      }
      case "guide": {
        const message = this.store.message(doc.ref);
        if (!message?.guide || !facts) return null;
        const name = message.guide.title;
        return {
          type: "guide",
          id: message.id,
          thread_id: message.thread_id,
          message_id: message.id,
          ...where,
          name,
          name_marks: toMarks(inboxSearchRanges(name, terms)),
          folder: null,
          kind: "guide",
          title: facts.subject || "(no subject)",
          thread_name: facts.threadName,
          at: message.created_at,
        };
      }
      case "project": {
        const record = this.store.project(doc.ref);
        if (!record) return null;
        return { type: "project", id: record.id, project, name: project.name, name_marks: toMarks(inboxSearchRanges(project.name, terms)), root: record.root, at: record.created_at };
      }
    }
  }

  /**
   * The text a message row shows: the field holding every term (the body,
   * else a question's prompt, its prompt with a choice or the answer, its
   * context), else the field holding the most of them. For a quoted query
   * (`quotedTerms`: the index's terms; `terms` are then the marks), a phrase
   * counts where its words stand together.
   */
  /**
   * A person's reply as an agent's search reads it while its action item marks can still be taken back: its words
   * alone (`InboxStore.heldReplyBody`), so a mark's note reads not sent yet, as a linked computer's read and an agent's
   * export show it. Null otherwise. The answers section is never indexed, so only a reply with a report differs: that
   * cheap check comes first.
   */
  private heldBody(id: string): string | null {
    const message = this.store.message(id);
    if (!message || !isPersonAuthor(message.author) || withoutInboxActionsSection(message.body) === message.body.trim()) return null;
    return this.store.heldReplyBody(id);
  }

  private bestMessageText(message: InboxMessage, terms: readonly string[], quotedTerms: readonly string[] | null = null): { text: string; question: { key: string; replaced: boolean } | null } {
    const candidates: { text: string; question: { key: string; replaced: boolean } | null }[] = [];
    const near = (body: string) => (quotedTerms ? nearFirstHit(body, quotedTerms, firstPhraseOf(terms)) : nearFirstHit(body, terms));
    // A quoted query reads a body by its blocks, so its marks never join two (a snippet folds the blank lines to a space).
    const bodyText = quotedTerms ? inboxSearchBlockText : inboxSearchBodyText;
    if (isPersonAuthor(message.author)) {
      // A Re-ask note's body is the Inbox's words, not the person's: nothing to draw a row from.
      if ((message.reask?.length ?? 0) === 0) candidates.push({ text: bodyText(replyWordsOf(near(withoutInboxSkillsBlock(message.body)))), question: null });
      const noted = inboxNoteAuthor(message);
      if (noted) candidates.push({ text: noted.name, question: null });
    } else {
      candidates.push({ text: bodyText(near(message.body)), question: null });
      for (const q of this.store.questionsOf(message.id)) {
        const ref = { key: q.key, replaced: q.state === "superseded" };
        const answer = answerText(q.answer);
        candidates.push({ text: q.prompt, question: ref });
        if (answer) candidates.push({ text: `${q.prompt} → ${answer}`, question: ref });
        if (q.answered_in_reply) candidates.push({ text: `${q.prompt} → ${q.answered_in_reply.quote}`, question: ref });
        for (const choice of q.choices) candidates.push({ text: `${q.prompt} → ${choice.label}`, question: ref });
        if (q.context) candidates.push({ text: q.context, question: ref });
      }
      candidates.push({ text: inboxAgentName(message.author), question: null });
    }
    let best = candidates[0]!;
    let bestCount = -1;
    for (const candidate of candidates) {
      if (!candidate.text) continue;
      if (quotedTerms) {
        const found = inboxSearchMarksFound(candidate.text, terms);
        if (found === terms.length) return candidate;
        if (found > bestCount) {
          best = candidate;
          bestCount = found;
        }
        continue;
      }
      const tokens = new Set(tokenizeInboxSearchText(candidate.text).map((t) => t.token));
      let count = 0;
      terms.forEach((term, i) => {
        if (tokens.has(term) || (i === terms.length - 1 && [...tokens].some((t) => t.startsWith(term)))) count += 1;
      });
      if (count === terms.length) return candidate;
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
    return best;
  }
}

/** `termOf`'s flag on an id bucket: its token is followed by the id's tail (`ID_TAIL_*`). */
const BUCKET_FLAG = 0x100;

/**
 * After an id bucket's token, the id's tail: a flags byte (the number of
 * characters kept, 0 to 12, plus `ID_TAIL_COMPLETE` when they are the whole
 * id), then for a number (none kept) the bits of its hash above its bucket's,
 * for an id longer than 12 characters the high 21 bits of its hash, both as
 * varints, then the characters.
 */
const ID_TAIL_KEPT = 0x0f;
const ID_TAIL_COMPLETE = 0x10;

/** A whole-value id term: its bucket, and what each tail shape compares. */
interface WholeIdTerm {
  bucket: number;
  /** The hash above its bucket's bits (a number's tail), and its high 21 bits (a longer id's). */
  high: number;
  hashBits: number;
  /** The term's first (up to 12) characters, and its length. */
  chars: Uint8Array;
  length: number;
  term: string;
  /** Matched by hash bits only (a number, an id longer than 12 characters): the text confirms it. */
  hashOnly: boolean;
  bit: number;
  last: boolean;
}

/** Whether `count` bytes at `at` equal `chars`' first `count`. */
function sameBytes(bytes: Uint8Array, at: number, chars: Uint8Array, count: number): boolean {
  for (let k = 0; k < count; k++) if (bytes[at + k] !== chars[k]) return false;
  return true;
}

/** A query's id-like terms (`match`). */
interface IdQuery {
  /** Whole values. */
  whole: WholeIdTerm[];
  /** The last term as the start of an id: its first (up to 12) characters and its bit (0: none). */
  prefix: Uint8Array | null;
  prefixBit: number;
}

/** What `readIdTail` found: the terms the id matched, and how. */
const tail = { bits: 0, wholeLast: false, prefix: false, hashOnly: 0 };

/**
 * Read an id's tail at `p` (`ID_TAIL_*`), compare it with the query's id
 * terms into `tail`, and return the position after it. Only bucket tokens
 * come here, so the scanners' loops stay as fast as for words.
 */
function readIdTail(bytes: Uint8Array, p: number, id: number, ids: IdQuery | null): number {
  const flags = bytes[p++]!;
  const kept = flags & ID_TAIL_KEPT;
  const complete = (flags & ID_TAIL_COMPLETE) !== 0;
  let high = -1;
  if (!complete) {
    high = bytes[p++]!;
    if (high & 0x80) {
      high &= 0x7f;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p++]!;
        high |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
    }
  }
  const at = p;
  tail.bits = 0;
  tail.wholeLast = false;
  tail.prefix = false;
  tail.hashOnly = 0;
  if (ids) {
    for (const w of ids.whole) {
      if (w.bucket !== id) continue;
      // A number by its hash; a short id by all its characters; a longer one by its first 12 and 21 bits of its hash.
      const same =
        kept === 0
          ? high === w.high
          : complete
            ? w.length === kept && sameBytes(bytes, at, w.chars, kept)
            : w.length > ID_PREFIX_KEEP && (high >>> 0) === w.hashBits && sameBytes(bytes, at, w.chars, ID_PREFIX_KEEP);
      if (!same) continue;
      tail.bits |= w.bit;
      if (w.hashOnly) tail.hashOnly |= w.bit;
      if (w.last) tail.wholeLast = true;
    }
    const prefix = ids.prefix;
    if (prefix !== null && kept >= prefix.length && sameBytes(bytes, at, prefix, prefix.length)) {
      tail.bits |= ids.prefixBit;
      tail.prefix = true;
    }
  }
  return at + kept;
}

/** Any of the first `titleLen` tokens is a word term (one word, no id terms). */
function scanTitle(bytes: Uint8Array, titleLen: number, termOf: Uint16Array): boolean {
  let p = 0;
  for (let t = 0; t < titleLen; t++) {
    let id = bytes[p++]!;
    if (id & 0x80) {
      id &= 0x7f;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p++]!;
        id |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
    }
    const m = termOf[id]!;
    if (m === 0) continue;
    if (m >= BUCKET_FLAG) p = readIdTail(bytes, p, id, null);
    else return true;
  }
  return false;
}

/**
 * One pass over a document's tokens for several terms. `termOf[id]` holds,
 * as bits, the terms a word matches (the last term's bit on every word it
 * prefixes); an id bucket's bits come from comparing the hash bits and the
 * first characters after it with the query's (`ids`, `readIdTail`). `run`
 * holds which prefixes of the query end at the current token, so a phrase is
 * found without looking ahead. Returns -1 when a term is missing, else the
 * tier (3 phrase, 2 every term whole, 1 the last as a prefix), plus 4 when
 * the title fields hold every term, plus 8 when the last term matched only as
 * the start of an id, plus the bits of the id terms matched by hash bits only
 * shifted left by 8 (the text confirms those).
 */
function scanDocument(bytes: Uint8Array, titleLen: number, termOf: Uint16Array, lastExact: number, lastBit: number, all: number, ids: IdQuery | null): number {
  const length = bytes.length;
  let seen = 0;
  let seenTitle = 0;
  let whole = false;
  let phrase = false;
  let lastOther = false;
  let lastAsIdPrefix = false;
  let hashOnly = 0;
  let run = 0;
  let p = 0;
  let t = 0;
  while (p < length) {
    let id = bytes[p++]!;
    if (id & 0x80) {
      id &= 0x7f;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p++]!;
        id |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
    }
    let m = termOf[id]!;
    if (m !== 0) {
      if (m >= BUCKET_FLAG) {
        p = readIdTail(bytes, p, id, ids);
        m = tail.bits;
        if (tail.wholeLast) {
          whole = true;
          lastOther = true;
        }
        if (tail.prefix) lastAsIdPrefix = true;
        hashOnly |= tail.hashOnly;
      } else {
        if (id === lastExact) whole = true;
        if ((m & lastBit) !== 0) lastOther = true;
      }
    }
    run = ((run << 1) | 1) & m;
    if (m !== 0) {
      seen |= m;
      if (t < titleLen) seenTitle |= m;
      if ((run & lastBit) !== 0 && lastBit > 1) phrase = true;
    }
    t++;
    if (phrase && whole && t >= titleLen && seen === all) break;
  }
  if (seen !== all) return -1;
  return (phrase ? 3 : whole ? 2 : 1) | (seenTitle === all ? 4 : 0) | (!lastOther && lastAsIdPrefix ? 8 : 0) | (hashOnly << 8);
}

/**
 * Whether every phrase (each position's term bit) stands somewhere in the
 * document's tokens, read once in order: `runs[p][k]` says the tokens just
 * read match phrase p's positions 0 to k, so memory is the phrases' length
 * whatever the document's. A field separator (no term bits) breaks a run.
 */
function phrasesStand(bytes: Uint8Array, termOf: Uint16Array, ids: IdQuery | null, phrases: readonly Uint16Array[], runs: readonly Uint8Array[]): boolean {
  for (const run of runs) run.fill(0);
  let left = phrases.length;
  const stood = new Uint8Array(phrases.length);
  const length = bytes.length;
  let p = 0;
  while (p < length) {
    let id = bytes[p++]!;
    if (id & 0x80) {
      id &= 0x7f;
      let shift = 7;
      let b: number;
      do {
        b = bytes[p++]!;
        id |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
    }
    let m = termOf[id]!;
    if (m >= BUCKET_FLAG) {
      p = readIdTail(bytes, p, id, ids);
      m = tail.bits;
    }
    for (let f = 0; f < phrases.length; f++) {
      if (stood[f]) continue;
      const phrase = phrases[f]!;
      const run = runs[f]!;
      const n = phrase.length;
      for (let k = n - 1; k > 0; k--) run[k] = run[k - 1]! && (m & phrase[k]!) !== 0 ? 1 : 0;
      run[0] = (m & phrase[0]!) !== 0 ? 1 : 0;
      if (run[n - 1]) {
        stood[f] = 1;
        if (--left === 0) return true;
      }
    }
  }
  return false;
}

/**
 * An ASCII term as a token in text, case-insensitive: a whole token
 * (`whole`), else a token's start. Tokens end at anything but an ASCII letter
 * or digit, as the tokenizer's ASCII scan does.
 */
function tokenPattern(term: string, whole: boolean): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}${whole ? "(?![A-Za-z0-9])" : ""}`, "i");
}

/** A body longer than this is read only around its first hit when a row is drawn. */
const ROW_TEXT_WINDOW_FROM = 64 * 1024;
const ROW_TEXT_WINDOW_SIDE = 4096;

/**
 * The part of a long message body a row needs: the whole lines about 4 KB
 * either side of the first place a term appears as a token (case-insensitive;
 * the last term as a token's start, so `re` centres on `retry`, not `there`),
 * so a row for a 2 MB log costs what one for a short message does. The whole
 * body when it is short, when a term is not plain ASCII (folding can match it
 * in ways a case-insensitive search cannot), or when no term is found as
 * written.
 */
function nearFirstHit(body: string, terms: readonly string[], phrase: { tokens: string[]; open: boolean } | null = null): string {
  if (body.length <= ROW_TEXT_WINDOW_FROM) return body;
  let first = -1;
  // A quoted phrase: where its words first stand together, so the row shows the phrase, not an earlier lone word.
  if (phrase && phrase.tokens.every((token) => /^[a-z0-9]+$/.test(token))) {
    first = body.search(new RegExp(`(?<![A-Za-z0-9])${phrase.tokens.join("[^A-Za-z0-9]+")}${phrase.open ? "" : "(?![A-Za-z0-9])"}`, "i"));
  }
  if (first < 0) {
    for (let i = 0; i < terms.length; i++) {
      const term = terms[i]!;
      if (!/^[\x20-\x7e]+$/.test(term)) return body;
      const at = body.search(tokenPattern(term, i < terms.length - 1));
      if (at >= 0 && (first < 0 || at < first)) first = at;
    }
  }
  if (first < 0) return body;
  const start = first <= ROW_TEXT_WINDOW_SIDE ? 0 : body.lastIndexOf("\n", first - ROW_TEXT_WINDOW_SIDE) + 1;
  const end = body.indexOf("\n", first + ROW_TEXT_WINDOW_SIDE);
  return body.slice(start, end < 0 ? body.length : end);
}

/** The first phrase of two words or more in a quoted query's marks (`"file viewer"`), or null. */
function firstPhraseOf(marks: readonly string[]): { tokens: string[]; open: boolean } | null {
  for (const mark of marks) {
    const phrase = inboxSearchPhraseOf(mark);
    if (phrase && phrase.tokens.length >= 2) return phrase;
  }
  return null;
}

function projectFields(project: InboxProject): FieldSet {
  return { title: [project.name], other: [project.root] };
}

/** An attachment: its name; the last two segments of its path. */
function fileFields(attachment: { name: string; path: string }): { title: string[]; other: [string] } {
  return { title: [attachment.name], other: [attachment.path.split(/[\\/]+/).slice(-2).join("/")] };
}

function guideFields(guide: { title: string }): FieldSet {
  return { title: [guide.title], other: [] };
}

function questionTexts(question: InboxQuestion): string[] {
  return [question.prompt, question.context ?? "", ...question.choices.map((c) => c.label), answerText(question.answer)].filter(Boolean);
}

/** The kind chip: the file's extension (`md`, `pdf`, `png`, `log`), else its kind. */
function fileKind(kind: string, name: string): string {
  const extension = extensionOf(name);
  if (extension !== "file") return extension;
  return kind === "markdown" ? "md" : kind;
}

/**
 * Project names as the person reads them: the store's names (`inboxProjectLabels`:
 * the folder's real name, with its parent folder when two match), never the slug.
 */
export function projectLabels(projects: readonly InboxProject[]): Map<string, InboxSearchProjectRef> {
  return new Map(projects.map((project) => [project.id, { id: project.id, name: project.name }]));
}
