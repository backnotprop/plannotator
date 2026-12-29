/**
 * Decision mode's projection (approval "inbox-decision-mode", experimental;
 * brief §7 and §10): every question and action item that waits on the person,
 * across threads, in the order the queue walks them. Pure: the store hands
 * in its records, nothing is read or written here, and no record of decision
 * mode's own exists. Picks and Sends go through the existing routes.
 *
 * The order (brief §7):
 *   - each agent session's decisions together, so its reply can go once the
 *     last of them is handled (one reply per session per thread);
 *   - inside a session, a thread at a time;
 *   - the most blocked session first: one with a Stopped question, then one
 *     holding up work, then the rest; ties by how many it stopped on, then
 *     by its oldest waiting decision;
 *   - inside a thread, Stopped first, then Holds up, then the thread's order.
 */

import { cutText, inboxUrgencyOf, type InboxUrgency } from "@plannotator/core/inbox-questions";
import type { InboxDecision } from "@plannotator/core/inbox-types";

/** A decision with the store's order facts: the message's seq and the question's position in it. */
export interface InboxDecisionCandidate {
  decision: InboxDecision;
  seq: number;
}

/** About how long a card's message excerpt is (brief §10: long bodies never ride the read). */
export const INBOX_DECISION_EXCERPT_CHARS = 280;

const BLOCK_START_RE = /^[ \t]*:::[ \t]*(?:question(?:-multi|-text)?|action)\b/m;

/**
 * The prose of a message body before its first question or action block, as
 * one line cut to about 280 characters; null when there is none. Images and
 * link targets are left out (the card draws pictures on their own).
 */
export function inboxDecisionExcerpt(body: string): string | null {
  const match = BLOCK_START_RE.exec(body);
  const prose = plainProse(match ? body.slice(0, match.index) : body);
  return prose ? cutAtBoundary(prose, INBOX_DECISION_EXCERPT_CHARS) : null;
}

const FENCE_LINE_RE = /^\s{0,3}(?:`{3,}|~{3,})/;
// No two `\s*` meet without a `|` between them: a long run of spaces backtracks once, not once per split.
const TABLE_RULE_RE = /^\s*(?:\|\s*)?:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*(?:\|\s*)?$/;
const ITEM_RE = /^(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/;

/**
 * Markdown as the plain words a person reads, on one line: no fence, heading, quote, list or table marks, no `**`,
 * `__`, `~~`, `*`, `_` or backticks (the words they wrap stay), a link as its text, a picture and a tag gone. List
 * items are joined with "; " when the item before ends without a stop, so a list reads as a list, not one run-on.
 */
function plainProse(markdown: string): string {
  let out = "";
  let lastWasItem = false;
  let lastWasHeading = false;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (FENCE_LINE_RE.test(raw) || TABLE_RULE_RE.test(raw)) continue;
    let line = raw.replace(/^\s*(?:>\s?)+/, "").trim();
    const heading = /^#{1,6}\s+/.test(line);
    line = line.replace(/^#{1,6}\s+/, "");
    const item = ITEM_RE.exec(line);
    if (item) line = line.slice(item[0].length);
    line = inlinePlain(tableCells(line.replace(/^\||\|$/g, "")));
    if (!line) continue;
    // A heading is set off from what follows it ("Preview cleanup: I checked…"), never run into it.
    const stopped = /[.!?;:,]$/.test(out);
    const joiner = !out ? "" : lastWasHeading && !stopped ? ": " : item && lastWasItem && !stopped ? "; " : " ";
    out += joiner + line;
    lastWasItem = !!item;
    lastWasHeading = heading;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** One line of markdown without its marks. */
function inlinePlain(line: string): string {
  return withoutLinks(withoutLinks(line, "![", () => " "), "[", (label) => label)
    .replace(/<\/?[A-Za-z][^<>]*>/g, " ")
    .replace(/`+/g, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*\n]*?\S)\*(?![\p{L}\p{N}*])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}_])/gu, "$1")
    .trim();
}

/** A table row's cells joined with " · ", each `|` with the spaces around it, without reading a run of spaces again at each of its spaces. */
function tableCells(line: string): string {
  if (!line.includes("|")) return line;
  const cells = line.split("|");
  return cells.map((cell, n) => (n === 0 ? cell.trimEnd() : n === cells.length - 1 ? cell.trimStart() : cell.trim())).join(" · ");
}

/**
 * Each `[label](target)` after `open` (`[` or `![`) as `to(label)`, as `/\[([^\]]*)\]\([^)]*\)/g` reads it: the label
 * ends at the first `]`, the target at the first `)`. Each `]` and `)` is looked for once, so a run of openers costs its length.
 */
function withoutLinks(text: string, open: string, to: (label: string) => string): string {
  // Openers only move right, so each mark's next place is found again only once an opener has passed it.
  const after = (mark: string) => {
    let at = -2;
    return (from: number) => (at === -1 || at >= from ? at : (at = text.indexOf(mark, from)));
  };
  const bracket = after("]");
  const paren = after(")");
  let out = "";
  let from = 0;
  for (let at = text.indexOf(open); at !== -1; ) {
    const close = bracket(at + open.length);
    if (close === -1) break;
    if (text[close + 1] === "(") {
      const end = paren(close + 2);
      if (end === -1) break;
      out += text.slice(from, at) + to(text.slice(at + open.length, close));
      from = end + 1;
      at = text.indexOf(open, from);
      continue;
    }
    at = text.indexOf(open, at + 1);
  }
  return out + text.slice(from);
}

/**
 * The text cut to `max` characters: at the last sentence end in its second half (no ellipsis: it reads whole), else at
 * the last space in its second half with an ellipsis, else inside a word (never splitting a character).
 */
function cutAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const sentence = Math.max(room.lastIndexOf(". "), room.lastIndexOf("! "), room.lastIndexOf("? "));
  if (sentence >= max / 2) return room.slice(0, sentence + 1);
  const space = room.lastIndexOf(" ");
  if (space >= max / 2) return `${room.slice(0, space).replace(/[\s,;:·-]+$/, "")}…`;
  return cutText(text, max);
}

/** The urgency of one decision (core's rule, shared with the list's sections). */
export function inboxDecisionUrgency(decision: InboxDecision): InboxUrgency {
  return inboxUrgencyOf(decision.question);
}

interface Group<T> {
  key: string;
  urgency: InboxUrgency;
  stopped: number;
  holding: number;
  firstSeq: number;
  items: T[];
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string, factsOf: (item: T) => { urgency: InboxUrgency; seq: number }): Group<T>[] {
  const groups = new Map<string, Group<T>>();
  for (const item of items) {
    const key = keyOf(item);
    const facts = factsOf(item);
    const group = groups.get(key) ?? { key, urgency: 2 as InboxUrgency, stopped: 0, holding: 0, firstSeq: Number.POSITIVE_INFINITY, items: [] };
    group.items.push(item);
    group.urgency = Math.min(group.urgency, facts.urgency) as InboxUrgency;
    if (facts.urgency === 0) group.stopped += 1;
    if (facts.urgency === 1) group.holding += 1;
    group.firstSeq = Math.min(group.firstSeq, facts.seq);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Most blocked first; then the oldest waiting; then the key, so the order is total. */
function byBlocked<T>(a: Group<T>, b: Group<T>): number {
  return a.urgency - b.urgency || b.stopped - a.stopped || b.holding - a.holding || a.firstSeq - b.firstSeq || a.key.localeCompare(b.key);
}

/** The queue's order (see the module comment). */
export function orderInboxDecisions(candidates: readonly InboxDecisionCandidate[]): InboxDecision[] {
  const facts = (c: InboxDecisionCandidate) => ({ urgency: inboxDecisionUrgency(c.decision), seq: c.seq });
  const sessions = groupBy(candidates, (c) => c.decision.session.key, facts).sort(byBlocked);
  const out: InboxDecision[] = [];
  for (const session of sessions) {
    const threads = groupBy(session.items, (c) => c.decision.thread.id, facts).sort(byBlocked);
    for (const thread of threads) {
      const items = [...thread.items].sort(
        (a, b) =>
          inboxDecisionUrgency(a.decision) - inboxDecisionUrgency(b.decision) ||
          a.seq - b.seq ||
          a.decision.question.position - b.decision.question.position ||
          a.decision.id.localeCompare(b.decision.id),
      );
      for (const item of items) out.push(item.decision);
    }
  }
  return out;
}

/** The send group of a decision: one reply per agent session per thread. */
export function inboxDecisionGroupKey(decision: Pick<InboxDecision, "session" | "thread">): string {
  return `${decision.session.key}\u0001${decision.thread.id}`;
}
