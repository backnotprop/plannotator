/**
 * Two more readings of a question block's context, for the card's grouped layout (the owner's pick "A · Stakes,
 * then choices", 2026-12-09). Both are additive, like the scenario table: the lines stay in `context` (the stored
 * record, the wire, and every reader that does not draw them show them as text, as before); only the card that draws
 * them leaves them out of the context it renders (`contextWithoutDetails`, `contextWithoutWaits`).
 *
 * - `Details: <what it holds, in a few words>`, at the block's own indent, the last thing before the choices: the
 *   summary is the line's words, the body every context line after it up to the first choice (markdown). The card
 *   folds the body behind one line. Both must be non-empty; only the first `Details:` line counts; inside a code
 *   fence it is code.
 * - `Stopped: <why>` and `Holds up: <work>; <work>`: the Inbox's own lines, read exactly as the Inbox reads them for
 *   its list (`waitsOf` in `inbox-questions.ts`: any line of the context, the first of each wins, a bare negative
 *   means none). The card draws them as rows under the question.
 *
 * Pure and browser-safe.
 */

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

/** Each line's index paired with whether it sits inside a code fence (the fence lines themselves count as inside). */
function fencedLines(lines: readonly string[]): boolean[] {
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

/** Where the first `Details:` line is (outside a fence, at `indent`), with its summary; null when there is none. */
function findDetailsLine(lines: readonly string[], indent: number): { at: number; summary: string } | null {
  const fenced = fencedLines(lines);
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i] || indentOf(lines[i]!) !== indent) continue;
    const match = DETAILS_RE.exec(lines[i]!.trim());
    if (match) return { at: i, summary: (match[1] ?? '').replace(/(?:[*_]{1,2})$/, '').trim() };
  }
  return null;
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
 * such line, or its summary or its body is empty.
 */
export function readQuestionDetails(before: string, indent = 0): QuestionDetails | undefined {
  const lines = before.split('\n');
  const found = findDetailsLine(lines, indent);
  if (!found || found.summary === '') return undefined;
  const body = trimBlankLines(lines.slice(found.at + 1)).join('\n');
  if (body.trim() === '') return undefined;
  return { summary: found.summary, body };
}

/**
 * The context without the `Details:` line and its body (the card draws them as the fold). A context that no longer
 * holds them as read (an edited record) comes back as it is. Like `contextWithoutScenarioTable`, what stood before and
 * after stays apart by one paragraph break.
 */
export function contextWithoutDetails(context: string, details: QuestionDetails): string {
  const lines = context.split('\n');
  const fenced = fencedLines(lines);
  const bodyLines = details.body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    const match = DETAILS_RE.exec(lines[i]!.trim());
    if (!match) continue;
    let start = i + 1;
    while (start < lines.length && lines[start]!.trim() === '') start++;
    const end = start + bodyLines.length;
    if (lines.slice(start, end).join('\n') !== details.body) return context;
    const before = trimBlankLines(lines.slice(0, i));
    const after = trimBlankLines(lines.slice(end));
    return [...before, ...(before.length && after.length ? [''] : []), ...after].join('\n');
  }
  return context;
}

/** The first `Stopped:` and `Holds up:` lines of a context, by index, as the Inbox reads them. */
function waitLines(lines: readonly string[]): { stopped: number; holdsUp: number } {
  let stopped = -1;
  let holdsUp = -1;
  lines.forEach((raw, i) => {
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
