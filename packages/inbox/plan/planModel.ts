/**
 * A plan card's words and counts (plan/PlanCard.tsx), pure: its state line, its files in order (the full plan first),
 * where the person's comments waiting for a Send sit ("2 on the full plan · 1 on step 3"), and which foot it shows.
 */
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { parseInboxPlanBlock, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A body that holds a plan the card draws (`:::plan` with at least one step). */
export const hasPlanBlock = (body: string): boolean => parseInboxPlanBlock(body) !== null;

/** A message whose files the plan card shows: its ordinary attachment row leaves them out (shown once). */
export const planHoldsFiles = (message: { author: { kind: string }; body: string }): boolean => message.author.kind === 'agent' && hasPlanBlock(message.body);

/** The band's state line. */
export function planStatusWords(state: InboxPlanState, whenTime: (iso: string) => string): string {
  if (state.state === 'started') return `Started ${whenTime(state.result!.at)}`;
  if (state.state === 'sent_back') return state.result!.comments > 0 ? `Sent back with ${plural(state.result!.comments, 'comment')}` : 'Sent back';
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
  /** On the plan's other words (the summary, or words not found in a step). */
  other: number;
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The comments on the plan's message and its files that wait for a Send (not sent, not removed), by place. */
export function planCommentPlaces(input: { messageId: string; plan: ParsedInboxPlan; fileIds: readonly string[]; records: readonly InboxAnnotationRecord[] }): PlanCommentPlaces {
  const out: PlanCommentPlaces = { total: 0, files: new Map(), steps: input.plan.steps.map(() => 0), other: 0 };
  const steps = input.plan.steps.map((s) => flat(`${s.title} ${s.detail ?? ''}`));
  for (const record of input.records) {
    if (record.sent_reply_id !== null || record.removed_at !== null) continue;
    if (record.message && record.message_id === input.messageId) {
      const words = flat(String((record.annotation as { originalText?: unknown }).originalText ?? ''));
      const at = words === '' ? -1 : steps.findIndex((step) => step.includes(words));
      if (at >= 0) out.steps[at]! += 1;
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
export function planCommentWords(places: PlanCommentPlaces, fullId: string | null, nameOf: (id: string) => string): string {
  const parts: string[] = [];
  if (fullId && places.files.get(fullId)) parts.push(`${places.files.get(fullId)} on the full plan`);
  places.steps.forEach((n, i) => n > 0 && parts.push(`${n} on step ${i + 1}`));
  for (const [id, n] of places.files) if (id !== fullId) parts.push(`${n} on ${nameOf(id)}`);
  if (places.other > 0) parts.push(`${places.other} on the plan`);
  return parts.join(' · ');
}

/** Which foot the card draws: the plan waiting with no comments (a), with comments (b), sent back (c), none once started (d) or replaced. */
export type PlanFoot = 'start' | 'send_back' | 'waiting_version' | null;

export function planFootOf(state: InboxPlanState, comments: number, live: boolean): PlanFoot {
  if (state.state === 'sent_back') return 'waiting_version';
  if (state.state !== 'open' || !live) return null;
  return comments > 0 ? 'send_back' : 'start';
}
