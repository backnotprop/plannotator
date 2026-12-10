/**
 * Two more readings of a question block's context, for the card's grouped layout (the owner's pick "A · Stakes,
 * then choices", 2026-12-09). Both are additive, like the scenario table: the lines stay in `context` (the stored
 * record, the wire, and every reader that does not draw them show them as text, as before); only the card that draws
 * them leaves them out of the context it renders (`contextWithoutDetails`, `contextWithoutWaits`).
 *
 * - `Details: <what it holds, in a few words>`, a line of its own at the block's own indent, the last thing before
 *   the choices: the summary is the line's words, the body every context line after it up to the first choice
 *   (markdown), or up to a line the card draws elsewhere (`Stopped:`, `Holds up:`, the scenario table). The card
 *   folds the body behind one line. Both must be non-empty; only the first `Details:` line counts; inside a code
 *   fence or a paragraph it is text.
 * - `Stopped: <why>` and `Holds up: <work>; <work>`: the Inbox's own lines, read as the Inbox reads them for its list
 *   (`waitsOf` in `inbox-questions.ts`: any line of the context, the first of each wins, a bare negative means none),
 *   except that a line inside a code fence is code. The card draws them as rows under the question.
 *
 * Pure and browser-safe.
 */

import { contextWithoutScenarioTable, type QuestionScenarioTable } from './question-scenarios';

/** `Details:` — a summary line and the folded body under it. */
export interface QuestionDetails {
  /** The words after `Details:`, as written (inline markdown). */
  summary: string;
  /** Every context line after it up to the choices, as written (markdown), blank lines at both ends dropped. */
  body: string;
}

/** `Stopped:` and `Holds up:`, as the card draws them. */
export interface QuestionWaits {
  /** Why the agent cannot go on. Absent with no line, or a bare negative (`Stopped: no`). */
  stopped?: string;
  /** The work that waits on the answer, in order; bare negatives dropped. Absent with none left. */
  holdsUp?: string[];
}

const DETAILS_RE = /^(?:[*_]{1,2})?details(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*(.*?)\s*$/i;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const STOPPED_RE = /^stopped\s*:\s*(.*)$/i;
const HOLDS_UP_RE = /^holds up\s*:\s*(.*)$/i;
// The same words `isNegativeWaitValue` (inbox-questions.ts) reads as "none"; a copy, so core's question parser does
// not import the Inbox's question module (which imports the parser).
const NEGATIVE_WAIT_RE = /^(?:no|none|n\/a|na|nothing|false|nil|null|[-–—]+)[\s.,;:!?\-–—]*$/i;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * Each line's index paired with whether it sits inside a code fence (the fence lines themselves count as inside).
 * Also read by the list's `waitsOf` (inbox-questions.ts), so the list and the card skip the same lines.
 */
export function fencedLines(lines: readonly string[]): boolean[] {
  const inside: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const open = line.match(FENCE_RE);
    if (fence) {
      inside.push(true);
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && line.trim() === open[1]) fence = null;
      continue;
    }
    if (open) {
      fence = open[1]!;
      inside.push(true);
      continue;
    }
    inside.push(false);
  }
  return inside;
}

// A line that starts a block of its own (a list item, a quote, a heading, a table row, a fence), not more of a paragraph.
const BLOCK_START_RE = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|>|#{1,6}\s|\||`{3,}|~{3,})/;

const summaryOf = (line: string): string | null => {
  const match = DETAILS_RE.exec(line.trim());
  return match ? (match[1] ?? '').replace(/(?:[*_]{1,2})$/, '').trim() : null;
};

/**
 * Whether line `i` is a line of its own: nothing of a paragraph right above it (a blank line or the start there), and
 * right below it a blank line, the end, or the start of a block (a list, a fence…). `Details:` inside prose is prose.
 */
function standsAlone(lines: readonly string[], i: number): boolean {
  const above = lines[i - 1];
  const below = lines[i + 1];
  return (above === undefined || above.trim() === '') && (below === undefined || below.trim() === '' || BLOCK_START_RE.test(below));
}

/** Where the first `Details:` line is (outside a fence, at `indent`, a line of its own), with its summary; null when there is none. */
function findDetailsLine(lines: readonly string[], indent: number): { at: number; summary: string } | null {
  const fenced = fencedLines(lines);
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i] || indentOf(lines[i]!) !== indent) continue;
    const summary = summaryOf(lines[i]!);
    if (summary !== null && standsAlone(lines, i)) return { at: i, summary };
  }
  return null;
}

/**
 * Where the body after the `Details:` line at `at` ends (exclusive): at the first line the card takes out of the
 * context and draws elsewhere (a `Stopped:` or `Holds up:` line outside a fence, or a line `stopAt` names, the
 * scenario table's first), else at the end. The body is then lines the card leaves in its context, unchanged.
 */
function bodyEnd(lines: readonly string[], at: number, stopAt?: (line: string) => boolean): number {
  const fenced = fencedLines(lines);
  for (let i = at + 1; i < lines.length; i++) {
    if (fenced[i]) continue;
    const line = lines[i]!.trim();
    if (STOPPED_RE.test(line) || HOLDS_UP_RE.test(line) || stopAt?.(lines[i]!)) return i;
  }
  return lines.length;
}

const trimBlankLines = (lines: string[]): string[] => {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start++;
  while (end > start && lines[end - 1]!.trim() === '') end--;
  return lines.slice(start, end);
};

/**
 * The `Details:` fold of a block, given its context up to the first choice (`before`, as the parser builds context:
 * dedented by the indentation every line shares) and the block's own indent within it. Undefined when there is no
 * such line, or its summary or its body is empty. The body ends early at a line the card draws elsewhere (`bodyEnd`);
 * `stopAt` names one more such line (the scenario table's first).
 */
export function readQuestionDetails(before: string, indent = 0, stopAt?: (line: string) => boolean): QuestionDetails | undefined {
  const lines = before.split('\n');
  const found = findDetailsLine(lines, indent);
  if (!found || found.summary === '') return undefined;
  const body = trimBlankLines(lines.slice(found.at + 1, bodyEnd(lines, found.at, stopAt))).join('\n');
  if (body.trim() === '') return undefined;
  return { summary: found.summary, body };
}

/**
 * The context without the `Details:` line and its body (the card draws them as the fold): the first `Details:` line
 * outside a fence whose summary and following lines are exactly the ones read, so a `Details:` line elsewhere (nested
 * deeper, in prose) is left alone. Run it on the context as stored, before the card takes other lines out. A context
 * that no longer holds them as read (an edited record) comes back as it is. Like `contextWithoutScenarioTable`, what
 * stood before and after stays apart by one paragraph break.
 */
export function contextWithoutDetails(context: string, details: QuestionDetails): string {
  const lines = context.split('\n');
  const fenced = fencedLines(lines);
  const bodyLines = details.body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i] || summaryOf(lines[i]!) !== details.summary) continue;
    let start = i + 1;
    while (start < lines.length && lines[start]!.trim() === '') start++;
    const end = start + bodyLines.length;
    if (lines.slice(start, end).join('\n') !== details.body) continue;
    const before = trimBlankLines(lines.slice(0, i));
    const after = trimBlankLines(lines.slice(end));
    return [...before, ...(before.length && after.length ? [''] : []), ...after].join('\n');
  }
  return context;
}

/**
 * The context a grouped card draws as text: the stored context without the lines it draws elsewhere. Details first,
 * on the context as stored (its body is lines of that context, unchanged), then the scenario table, then the waits.
 */
export function contextTheCardDraws(
  context: string,
  parts: { details?: QuestionDetails; waits?: QuestionWaits; scenarios?: QuestionScenarioTable },
): string {
  let drawn = parts.details ? contextWithoutDetails(context, parts.details) : context;
  if (parts.scenarios) drawn = contextWithoutScenarioTable(drawn, parts.scenarios);
  if (parts.waits) drawn = contextWithoutWaits(drawn);
  return drawn;
}

/** The first `Stopped:` and `Holds up:` lines of a context outside a code fence (code is code), by index. */
function waitLines(lines: readonly string[]): { stopped: number; holdsUp: number } {
  let stopped = -1;
  let holdsUp = -1;
  const fenced = fencedLines(lines);
  lines.forEach((raw, i) => {
    if (fenced[i]) return;
    const line = raw.trim();
    if (stopped === -1 && STOPPED_RE.test(line)) stopped = i;
    else if (holdsUp === -1 && HOLDS_UP_RE.test(line)) holdsUp = i;
  });
  return { stopped, holdsUp };
}

/** `Stopped:` and `Holds up:` of a context, as the card draws them; undefined when neither says anything. */
export function readQuestionWaits(context: string): QuestionWaits | undefined {
  const lines = context.split('\n');
  const at = waitLines(lines);
  const why = at.stopped === -1 ? '' : (STOPPED_RE.exec(lines[at.stopped]!.trim())![1] ?? '').trim();
  const stopped = why !== '' && !NEGATIVE_WAIT_RE.test(why) ? why : undefined;
  const holdsUp = at.holdsUp === -1
    ? []
    : (HOLDS_UP_RE.exec(lines[at.holdsUp]!.trim())![1] ?? '')
      .split(';')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !NEGATIVE_WAIT_RE.test(name));
  if (!stopped && holdsUp.length === 0) return undefined;
  return { ...(stopped ? { stopped } : {}), ...(holdsUp.length > 0 ? { holdsUp } : {}) };
}

/** The context without its first `Stopped:` and `Holds up:` lines (the card draws them as rows), runs of blank lines made one. */
export function contextWithoutWaits(context: string): string {
  const lines = context.split('\n');
  const at = waitLines(lines);
  return lines
    .filter((_l, i) => i !== at.stopped && i !== at.holdsUp)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .trimEnd();
}
