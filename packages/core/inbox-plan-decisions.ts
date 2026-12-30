/**
 * Plannotator Inbox: a plan's goal and key decisions (core inbox-plan-block.ts; the owner's pick, 2026-12-10, "A · A
 * line above the steps"). Between the plan's one-sentence summary and its first step an agent may write:
 *
 *   Goal: A 2 GB upload over a flaky link finishes without starting again.
 *   Not doing: changing the storage bucket or the 5 GB size limit.
 *   Decision: Chunk size
 *     - [x] Fixed 8 MB chunks — every retry resends the same byte range
 *     - [ ] Adaptive size per upload — fewer requests on fast links, harder to resume
 *     Why: Resume only works if chunk edges stay put between tries.
 *     Cost: A fast link sends more requests than it needs.
 *
 * Each line is optional; a plan with none of them reads exactly as before. A decision is the agent's pick (exactly one
 * `[x]`) with the choices it turned down (`[ ]`), why, and what it costs. One with no `[x]` (or more than one) is not a
 * decision: it reads as its text. At most 7 decisions (`INBOX_PLAN_DECISIONS_MAX`); the rest read as their text under a
 * quiet note, as steps past the 12th do.
 *
 * The person may switch a decision to a choice the agent turned down; the change rides their Start or Send back as
 * `plan.decisions: [{ key, to }]`, checked here against the plan in that message (`inboxPlanDecisionChanges`).
 *
 * Pure: no I/O, no clock. Never throws on any input.
 */

/** The most key decisions a plan's card draws. */
export const INBOX_PLAN_DECISIONS_MAX = 7;

/** One choice of a decision: its words, the short note after its dash, and whether it is the agent's pick. */
export interface InboxPlanDecisionOption {
  label: string;
  note: string | null;
  chosen: boolean;
}

/** One key decision: `key` its place among the plan's decisions, from 1. */
export interface InboxPlanDecision {
  key: number;
  title: string;
  options: InboxPlanDecisionOption[];
  why: string | null;
  cost: string | null;
}

/** A decision the person switched: from the agent's pick to a choice it turned down (kept on `plan_result`). */
export interface InboxPlanDecisionChange {
  key: number;
  title: string;
  from: string;
  to: string;
}

/** What the lines between a plan's summary and its first step hold. Every field absent when not written. */
export interface InboxPlanPreamble {
  goal?: string;
  not_doing?: string;
  decisions?: InboxPlanDecision[];
  /** How many decisions past the 7th the agent wrote (absent for none). */
  decisions_over?: number;
  /** The decision blocks the card does not draw as decisions (no single `[x]`, or past the 7th), as written. */
  decisions_text?: string;
  /**
   * Every other line between the summary and the first step (a paragraph, the plan's own to-do list, a second `Goal:`),
   * as written and in order: the card draws it as the plan's text, so an agent's words are never dropped.
   */
  intro?: string;
}

const GOAL_RE = /^ ?goal\s*:\s*(\S.*)$/i;
const NOT_DOING_RE = /^ ?not doing\s*:\s*(\S.*)$/i;
const DECISION_RE = /^ ?decision\s*:\s*(\S.*)$/i;
// A decision's own lines, indented under it or not (agents often write column-0 markdown).
const OPTION_RE = /^\s*[-*+]\s+\[( |x|X)\]\s+(\S.*)$/;
const WHY_RE = /^\s*why\s*:\s*(\S.*)$/i;
const COST_RE = /^\s*cost\s*:\s*(\S.*)$/i;
const INDENTED_RE = /^\s+\S/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

/** A choice's words: its label, then after " — " (or " – ") its one-line note. A hyphen never splits: it may be the label's. */
function optionParts(text: string, plain: (line: string) => string): { label: string; note: string | null } {
  const at = text.search(/\s[—–]\s/);
  if (at < 0) return { label: plain(text), note: null };
  const note = plain(text.slice(at + 3));
  return { label: plain(text.slice(0, at)), note: note === "" ? null : note };
}

/**
 * The goal, the not-doing line and the decisions among the lines between a plan's summary and its first step (outside
 * a fence). `plain` reads a line's words as the plan reads a title. Lines that are none of these are the plan's own
 * text (`intro`), as written and in order; a fence there is text word for word.
 */
export function readInboxPlanPreamble(lines: readonly string[], plain: (line: string) => string): InboxPlanPreamble {
  let goal: string | null = null;
  let notDoing: string | null = null;
  type Block = { title: string; raw: string[]; options: InboxPlanDecisionOption[]; why: string | null; cost: string | null };
  const blocks: Block[] = [];
  const intro: string[] = [];
  let open: Block | null = null;
  // A blank line since the open decision's last line: an unindented choice, Why or Cost after it is the plan's own
  // (a to-do list of its own, say), never the decision's. An indented one still belongs to the decision.
  let gap = false;
  // A fence opened in the plan's own text: its lines are that text, word for word, up to its close.
  let fence: string | null = null;
  let introLast = false;
  for (const raw of lines) {
    const marker = FENCE_RE.exec(raw)?.[1] ?? null;
    if (fence !== null) {
      intro.push(raw);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && raw.trim().slice(marker.length).trim() === "") fence = null;
      continue;
    }
    const blank = raw.trim() === "";
    const wasIntro = introLast;
    introLast = false;
    if (open && (INDENTED_RE.test(raw) || blank || (!gap && (OPTION_RE.test(raw) || WHY_RE.test(raw) || COST_RE.test(raw))))) {
      gap = blank;
      open.raw.push(raw);
      const option = OPTION_RE.exec(raw);
      if (option) open.options.push({ ...optionParts(option[2]!, plain), chosen: option[1] !== " " });
      else if (WHY_RE.test(raw) && open.why === null) open.why = plain(WHY_RE.exec(raw)![1]!);
      else if (COST_RE.test(raw) && open.cost === null) open.cost = plain(COST_RE.exec(raw)![1]!);
      continue;
    }
    open = null;
    const decision = DECISION_RE.exec(raw);
    if (decision) {
      open = { title: plain(decision[1]!), raw: [raw], options: [], why: null, cost: null };
      gap = false;
      blocks.push(open);
      continue;
    }
    const goalLine = GOAL_RE.exec(raw);
    if (goalLine && goal === null) {
      goal = plain(goalLine[1]!);
      continue;
    }
    const notLine = NOT_DOING_RE.exec(raw);
    if (notLine && notDoing === null) {
      notDoing = plain(notLine[1]!);
      continue;
    }
    if (marker) fence = marker;
    // Text resumed after a goal or decision line reads as its own paragraph.
    if (intro.length > 0 && !wasIntro && !blank) intro.push("");
    intro.push(raw);
    introLast = true;
  }
  const introText = intro.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const valid = (b: Block) => b.title !== "" && b.options.filter((o) => o.chosen).length === 1 && b.options.every((o) => o.label !== "");
  const drawn = blocks.filter(valid).slice(0, INBOX_PLAN_DECISIONS_MAX);
  const over = Math.max(0, blocks.filter(valid).length - INBOX_PLAN_DECISIONS_MAX);
  const text = blocks
    .filter((b) => !drawn.includes(b))
    .map((b) => b.raw.join("\n").trim())
    .join("\n\n");
  return {
    ...(goal ? { goal } : {}),
    ...(notDoing ? { not_doing: notDoing } : {}),
    ...(drawn.length > 0 ? { decisions: drawn.map((b, i) => ({ key: i + 1, title: b.title, options: b.options, why: b.why, cost: b.cost })) } : {}),
    ...(over > 0 ? { decisions_over: over } : {}),
    ...(text !== "" ? { decisions_text: text } : {}),
    ...(introText !== "" ? { intro: introText } : {}),
  };
}

/** The agent's pick of a decision. */
export const inboxPlanDecisionPick = (decision: InboxPlanDecision): InboxPlanDecisionOption => decision.options.find((o) => o.chosen)!;

/**
 * `plan.decisions` from a Start or Send back, checked against the plan's own decisions: a list of `{ key, to }` (a
 * `title` or `from`, when sent, must be the plan's own), each naming one of the plan's decisions once and, as `to`, one
 * of the choices it turned down. An empty list or none is no change. `null` when any entry is wrong (nothing is sent).
 */
export function inboxPlanDecisionChanges(decisions: readonly InboxPlanDecision[] | undefined, raw: unknown): InboxPlanDecisionChange[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: InboxPlanDecisionChange[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const { key, to, title, from } = entry as Record<string, unknown>;
    const decision = (decisions ?? []).find((d) => d.key === key);
    if (!decision || typeof to !== "string" || out.some((c) => c.key === decision.key)) return null;
    const pick = inboxPlanDecisionPick(decision);
    const target = decision.options.find((o) => !o.chosen && o.label === to);
    if (!target) return null;
    if ((title !== undefined && title !== decision.title) || (from !== undefined && from !== pick.label)) return null;
    out.push({ key: decision.key, title: decision.title, from: pick.label, to: target.label });
  }
  return out.sort((a, b) => a.key - b.key);
}

/** The changes in one line, as the agent and the card's foot read them: "Chunk size → Adaptive size per upload; …". */
export function inboxPlanChangesLine(changes: readonly Pick<InboxPlanDecisionChange, "title" | "to">[]): string {
  return changes.map((c) => `${c.title} → ${c.to}`).join("; ");
}
