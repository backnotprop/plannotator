/**
 * A plan card's key decisions (plan/PlanDecisions.tsx), pure: the person's switches as changes, the foot's buttons for
 * every mix of comments and switches, and the words the foot and the decisions line say. Core reads the block and checks
 * the changes again at Send (core inbox-plan-decisions.ts).
 */
import { inboxPlanChecklistLine, inboxPlanDecisionPick, parseInboxPlanBlock, type InboxPlanDecision, type InboxPlanDecisionChange, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The person's switches on one plan: a decision's key → the turned-down choice they use instead. */
export type PlanSwitches = ReadonlyMap<number, string>;

export const NO_SWITCHES: PlanSwitches = new Map();

/** The switches that still name one of the plan's turned-down choices, as changes, in the plan's order. */
export function planChanges(decisions: readonly InboxPlanDecision[] | undefined, switches: PlanSwitches): InboxPlanDecisionChange[] {
  return (decisions ?? []).flatMap((d) => {
    const to = switches.get(d.key);
    return to !== undefined && d.options.some((o) => !o.chosen && o.label === to) ? [{ key: d.key, title: d.title, from: inboxPlanDecisionPick(d).label, to }] : [];
  });
}

/** Switches kept in a draft (`{"1":"Adaptive size per upload"}`), read back: only those still in the plan. */
export function readPlanSwitches(plan: ParsedInboxPlan, text: string | null): PlanSwitches {
  if (!text) return NO_SWITCHES;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return NO_SWITCHES;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NO_SWITCHES;
  const all = new Map(Object.entries(raw as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'string' ? [[Number(k), v] as const] : [])));
  return new Map(planChanges(plan.decisions, all).map((c) => [c.key, c.to]));
}

/** The draft's text for these switches; '' when none (the draft is then emptied). */
export const planSwitchesText = (switches: PlanSwitches): string => (switches.size === 0 ? '' : JSON.stringify(Object.fromEntries(switches)));

/** The switches a card shows: the person's draft while the plan waits; once answered, the ones the answer carried. */
export function planShownSwitches(state: InboxPlanState, draft: PlanSwitches): PlanSwitches {
  if (state.state === 'open') return draft;
  return new Map((state.result?.decisions ?? []).map((c) => [c.key, c.to]));
}

/** "3 key decisions", "3 key decisions · 1 changed". */
export function planDecisionsWords(count: number, changed: number): string {
  const n = `${count} key ${count === 1 ? 'decision' : 'decisions'}`;
  return changed > 0 ? `${n} · ${changed} changed` : n;
}

/** The foot's change line: "Chunk size: Adaptive size per upload · Old upload endpoint: Remove /upload now". */
export const planChangeWords = (changes: readonly Pick<InboxPlanDecisionChange, 'title' | 'to'>[]): string => changes.map((c) => `${c.title}: ${c.to}`).join(' · ');

/** A decision's title inside a sentence ("1 on chunk size"): its first letter small, unless it starts an acronym. */
export const planDecisionInLine = (title: string): string => (/^\p{Lu}\p{Ll}/u.test(title) ? `${title[0]!.toLowerCase()}${title.slice(1)}` : title);

/** What a foot button sends: an outcome of the plan reply, or Change something (the reply box). */
export type PlanFootAction = { kind: 'send'; outcome: 'start' | 'send_back' | 'start_anyway'; label: string } | { kind: 'change'; label: string };

/**
 * The foot's two buttons (quiet, then primary) while the plan waits, for every mix (core lead lines say the same):
 * - nothing waiting: Change something · Start
 * - switches only: Send back · Start with N changes (Start carries the switches)
 * - comments only: Start anyway · Send back N comments
 * - comments and switches: Start with N changes (Start anyway: the switches and the comments) · Send back N comments
 * Every button of a foot with switches carries them.
 */
export function planFootActions(comments: number, changes: number): { quiet: PlanFootAction; primary: PlanFootAction } {
  const startWith = `Start with ${plural(changes, 'change')}`;
  if (comments === 0 && changes === 0) return { quiet: { kind: 'change', label: 'Change something' }, primary: { kind: 'send', outcome: 'start', label: 'Start' } };
  if (comments === 0) return { quiet: { kind: 'send', outcome: 'send_back', label: 'Send back' }, primary: { kind: 'send', outcome: 'start', label: startWith } };
  const sendBack: PlanFootAction = { kind: 'send', outcome: 'send_back', label: `Send back ${plural(comments, 'comment')}` };
  if (changes === 0) return { quiet: { kind: 'send', outcome: 'start_anyway', label: 'Start anyway' }, primary: sendBack };
  return { quiet: { kind: 'send', outcome: 'start_anyway', label: startWith }, primary: sendBack };
}

/**
 * The line a comment on a key decision's words carries in the feedback the agent reads (attachments.ts
 * `messageFeedback`): `On key decision "Chunk size".` Null when the comment is not in a decision of the message's plan
 * (words in a step stay the step's, as the card counts them).
 */
export function planDecisionCommentLine(annotation: { originalText?: string }, body: string): string | null {
  const words = flatWords(annotation.originalText ?? '');
  if (words === '' || !body.includes(':::')) return null;
  const plan = parseInboxPlanBlock(body);
  if (!plan?.decisions) return null;
  if (plan.steps.some((s) => flatWords(`${inboxPlanChecklistLine(s.title, Number.MAX_SAFE_INTEGER)} ${s.detail ?? ''}`).includes(words))) return null;
  const decision = plan.decisions.find((d) => flatWords([d.title, ...d.options.flatMap((o) => [o.label, o.note ?? '']), d.why ?? '', d.cost ?? ''].join(' ')).includes(words));
  return decision ? `On key decision "${decision.title}".` : null;
}

const flatWords = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The label of the press a Send carries (the box's Send while the press's recipient list is its next step). */
export function planPressWord(outcome: 'start' | 'send_back' | 'start_anyway', comments: number, changes: number): string {
  if (outcome === 'send_back') return comments > 0 ? `Send back ${plural(comments, 'comment')}` : 'Send back';
  if (changes > 0) return `Start with ${plural(changes, 'change')}`;
  return outcome === 'start_anyway' ? 'Start anyway' : 'Start';
}
