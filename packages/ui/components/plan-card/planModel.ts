/**
 * A plan card's words and counts (plan/PlanCard.tsx), pure: its state line, its files in order (the full plan first),
 * where the person's comments waiting for a Send sit ("2 on the full plan · 1 on step 3"), and which foot it shows.
 */
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { INBOX_PLAN_NEEDS_YOU_RE, inboxPlanChecklistLine, parseInboxPlanBlock, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import { INBOX_STEP_TEXT_MAX, type InboxStepStatus } from '@plannotator/core/inbox-types';
import { planDecisionInLine } from './planDecisionsModel';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A body that holds a plan the card draws (`:::plan` with at least one step). */
export const hasPlanBlock = (body: string): boolean => parseInboxPlanBlock(body) !== null;

/** A message whose files the plan card shows: its ordinary attachment row leaves them out (shown once). */
export const planHoldsFiles = (message: { author: { kind: string }; body: string }): boolean => message.author.kind === 'agent' && hasPlanBlock(message.body);

/** The band's state line. */
export function planStatusWords(state: InboxPlanState, whenTime: (iso: string) => string): string {
  if (state.state === 'started') return `Started ${whenTime(state.result!.at)}`;
  if (state.state === 'sent_back') return state.result!.comments > 0 ? `Sent back with ${plural(state.result!.comments, 'comment')}` : 'Sent back';
  if (state.state === 'superseded') return `Version ${state.version} · Replaced by a newer version`;
  const waiting = 'Waiting for you to start';
  return state.version > 1 ? `Version ${state.version} · ${waiting}` : waiting;
}

/** A replaced version's one line: "version 1 · sent back with 3 comments". */
export function planFoldWords(state: InboxPlanState): string {
  const result = state.result;
  const after = result?.outcome === 'send_back' ? (result.comments > 0 ? ` · sent back with ${plural(result.comments, 'comment')}` : ' · sent back') : '';
  return `version ${state.version}${after}`;
}

/** The base name of a path, for matching a `Full plan:` line written as a path. */
const baseName = (name: string) => name.split(/[\\/]/).pop()!.toLowerCase();

/** The message's files for the card: the full plan first, then the rest in the order they were attached. */
export function planFiles(plan: ParsedInboxPlan, files: readonly InboxAttachmentState[]): { files: InboxAttachmentState[]; fullId: string | null } {
  const wanted = plan.full_plan ? baseName(plan.full_plan) : null;
  const full = wanted ? (files.find((f) => f.name.toLowerCase() === wanted) ?? files.find((f) => baseName(f.path) === wanted) ?? null) : null;
  return { files: full ? [full, ...files.filter((f) => f !== full)] : [...files], fullId: full?.id ?? null };
}

/** Where the comments waiting for a Send sit on this plan. */
export interface PlanCommentPlaces {
  total: number;
  /** By file id. */
  files: Map<string, number>;
  /** By step, 0-based. */
  steps: number[];
  /** By key decision, 0-based (words in no step but in a decision). */
  decisions: number[];
  /** On the plan's other words (the summary, the goal, or words not found in a step or a decision). */
  other: number;
}

/** A decision's words as drawn, for finding which one a comment's words are in. */
const decisionText = (d: NonNullable<ParsedInboxPlan['decisions']>[number]) => [d.title, ...d.options.flatMap((o) => [o.label, o.note ?? '']), d.why ?? '', d.cost ?? ''].join(' ');

const flat = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The comments on the plan's message and its files that wait for a Send (not sent, not removed), by place. */
export function planCommentPlaces(input: { messageId: string; plan: ParsedInboxPlan; fileIds: readonly string[]; records: readonly InboxAnnotationRecord[] }): PlanCommentPlaces {
  const decisions = (input.plan.decisions ?? []).map((d) => flat(decisionText(d)));
  const out: PlanCommentPlaces = { total: 0, files: new Map(), steps: input.plan.steps.map(() => 0), decisions: decisions.map(() => 0), other: 0 };
  // The title as drawn (its code and emphasis marks are not in the words a selection takes).
  const steps = input.plan.steps.map((s) => flat(`${inboxPlanChecklistLine(s.title, Number.MAX_SAFE_INTEGER)} ${s.detail ?? ''}`));
  for (const record of input.records) {
    if (record.sent_reply_id !== null || record.removed_at !== null) continue;
    if (record.message && record.message_id === input.messageId) {
      const words = flat(String((record.annotation as { originalText?: unknown }).originalText ?? ''));
      const at = words === '' ? -1 : steps.findIndex((step) => step.includes(words));
      const inDecision = at >= 0 || words === '' ? -1 : decisions.findIndex((d) => d.includes(words));
      if (at >= 0) out.steps[at]! += 1;
      else if (inDecision >= 0) out.decisions[inDecision]! += 1;
      else out.other += 1;
      out.total += 1;
    } else if (input.fileIds.includes(record.attachment_id)) {
      out.files.set(record.attachment_id, (out.files.get(record.attachment_id) ?? 0) + 1);
      out.total += 1;
    }
  }
  return out;
}

/** The foot's left line while comments wait: "2 on the full plan · 1 on step 3 · 1 on import-times.png". */
export function planCommentWords(places: PlanCommentPlaces, fullId: string | null, nameOf: (id: string) => string, decisionTitles: readonly string[] = []): string {
  const parts: string[] = [];
  if (fullId && places.files.get(fullId)) parts.push(`${places.files.get(fullId)} on the full plan`);
  // The decisions sit above the steps on the card: their comments are named first, by the decision ("1 on chunk size").
  places.decisions.forEach((n, i) => n > 0 && parts.push(`${n} on ${planDecisionInLine(decisionTitles[i] ?? 'a key decision')}`));
  places.steps.forEach((n, i) => n > 0 && parts.push(`${n} on step ${i + 1}`));
  for (const [id, n] of places.files) if (id !== fullId) parts.push(`${n} on ${nameOf(id)}`);
  if (places.other > 0) parts.push(`${places.other} on the plan`);
  return parts.join(' · ');
}

/**
 * Which foot the card draws: the plan waiting with nothing on it (a), with comments (b), with key decisions switched
 * and no comment (`changed`), sent back (c), none once started (d) or replaced. Its buttons: planFootActions.
 */
export type PlanFoot = 'start' | 'send_back' | 'changed' | 'waiting_version' | null;

export function planFootOf(state: InboxPlanState, comments: number, live: boolean, replaced = false, changes = 0): PlanFoot {
  if (replaced) return null;
  if (state.state === 'sent_back') return 'waiting_version';
  if (state.state !== 'open' || !live) return null;
  return comments > 0 ? 'send_back' : changes > 0 ? 'changed' : 'start';
}

/** A thread checklist as the card's progress reads it (core inbox-steps `InboxSteps`). */
export interface PlanChecklistLike {
  agent: { host?: string | null; session?: string | null };
  steps: readonly { step: string; status: InboxStepStatus }[];
}

const sameStep = (a: string, b: string) => flat(a) === flat(b);

/**
 * After Start: each plan step's status in the plan author's checklist, by order, while that checklist still is the
 * plan's steps one to one (the titles as Start wrote them, `INBOX_STEP_TEXT_MAX`). Null once the agent changed it, or
 * with no checklist: no marks rather than wrong ones.
 */
export function planProgressOf(plan: ParsedInboxPlan, author: { host?: string | null; session?: string | null }, lists: readonly PlanChecklistLike[]): InboxStepStatus[] | null {
  const list = lists.find((l) => (l.agent.session ?? null) === (author.session ?? null) && (l.agent.host ?? null) === (author.host ?? null));
  if (!list || list.steps.length !== plan.steps.length) return null;
  if (!list.steps.every((s, i) => sameStep(s.step, inboxPlanChecklistLine(plan.steps[i]!.title, INBOX_STEP_TEXT_MAX)))) return null;
  return list.steps.map((s) => s.status);
}

/**
 * Whose checklist a started plan's progress reads: the session the person's Start went to (`to`, picked in the
 * recipient list when the plan's author had ended; the store writes the checklist there), else the plan's author.
 */
export function planCarrierOf(plan: { id: string; author: { kind: string; host?: string | null; session?: string | null } }, messages: readonly { author: { kind: string }; to?: { host?: string | null; session: string } | null; plan_result?: { message_id: string; outcome: string } | null }[]): { host?: string | null; session?: string | null } {
  const start = messages.find((m) => m.author.kind === 'person' && m.plan_result?.message_id === plan.id && m.plan_result.outcome !== 'send_back');
  if (start?.to && start.to.session !== plan.author.session) return start.to;
  return plan.author.kind === 'agent' ? plan.author : {};
}

/** The band's progress after Start: " · step 4 of 9" (the first step not done or dropped), " · done", or "" with no marks. */
export function planProgressWords(progress: readonly InboxStepStatus[] | null): string {
  if (!progress || progress.length === 0) return '';
  const at = progress.findIndex((s) => s !== 'done' && s !== 'dropped');
  return at < 0 ? ' · done' : ` · step ${at + 1} of ${progress.length}`;
}

/** A step's detail cut where `Needs you:` lines are (outside code fences): those draw as the amber "Needs you". */
export function planDetailParts(markdown: string): ({ kind: 'markdown'; text: string } | { kind: 'needs'; text: string })[] {
  const out: ({ kind: 'markdown'; text: string } | { kind: 'needs'; text: string })[] = [];
  let run: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (run.join('').trim() !== '') out.push({ kind: 'markdown', text: run.join('\n').trim() });
    run = [];
  };
  for (const line of markdown.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    if (fence !== null) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    } else if (marker) fence = marker;
    else {
      const needs = INBOX_PLAN_NEEDS_YOU_RE.exec(line);
      if (needs) {
        flush();
        out.push({ kind: 'needs', text: needs[1]!.trim() });
        continue;
      }
    }
    run.push(line);
  }
  flush();
  return out;
}

/** How many lines a step's diagram or picture weighs when the card decides whether to fold (about its drawn height). */
const HEAVY_WEIGHT = 10;
/** The most steps a card draws fully open. */
export const PLAN_OPEN_STEPS_MAX = 6;
/** The most a card's details may weigh, in lines, and still be drawn fully open. */
export const PLAN_OPEN_WEIGHT_MAX = 30;

const FENCE_OPEN = /^\s*(`{3,}|~{3,})\s*(\w*)/;
const IMAGE_LINE = /^\s*!\[[^\]]*\]\([^)]*\)\s*$/;
const DRAWN_FENCE = new Set(['mermaid', 'dot', 'graphviz', 'html', 'svg']);

/** One step as a folded card draws it. */
export interface PlanStepFold {
  /** It has more than its first line: a chevron opens the rest. */
  foldable: boolean;
  /** The markdown a folded step shows under its title: its first detail line, or null (a step that opens on a fence). */
  firstLine: string | null;
}

/**
 * The card's folding rule. A plan folds when it has more than 6 steps, or when its details weigh more than 30 lines (each
 * non-empty detail line is 1; a fenced diagram or html block and a picture add 10, about their drawn height). Folded,
 * a step with more than one detail line, a fence, a table or a picture shows its title and first detail line and a
 * chevron; a step with one plain detail line (or none) is drawn whole and never gets a chevron. A plan that does not
 * fold is drawn fully open, with no chevrons and no Expand all.
 */
export function planFoldOf(plan: ParsedInboxPlan): { folds: boolean; steps: PlanStepFold[] } {
  let weight = 0;
  const steps = plan.steps.map((step): PlanStepFold => {
    const lines = (step.detail ?? '').split('\n').filter((line) => line.trim() !== '');
    weight += lines.length;
    for (const line of lines) {
      const fence = FENCE_OPEN.exec(line);
      if ((fence && DRAWN_FENCE.has(fence[2]!.toLowerCase())) || IMAGE_LINE.test(line)) weight += HEAVY_WEIGHT;
    }
    const first = lines[0] ?? null;
    const plainFirst = first !== null && !FENCE_OPEN.test(first) && !first.trim().startsWith('|') && !IMAGE_LINE.test(first) ? first : null;
    return { foldable: lines.length > 1 || (first !== null && plainFirst === null), firstLine: plainFirst };
  });
  return { folds: plan.steps.length > PLAN_OPEN_STEPS_MAX || weight > PLAN_OPEN_WEIGHT_MAX, steps };
}
