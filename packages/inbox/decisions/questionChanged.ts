/**
 * A Send refused because a question it answers changed after this window read it (`question_revision_conflict`):
 * another window, or the linked computer the thread lives on, answered it meanwhile. Decision mode says so in plain
 * words, never the refusal's key or revision (the owner, 2026-11-28: "Use the new line"), and its Try again sends
 * nothing (the owner: "Show the question again"): the thread is read again and that question's card comes back with
 * the answer the thread holds now, so the person keeps it or picks another, and only their Send sends.
 */
import type { InboxDecision, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import { InboxApiError } from '../apiError';
import type { GroupSend, QueueState } from './model';

/** The red line under the strip, for this refusal only (approved words); the thread card's toast too (heldPicks.ts). */
export const QUESTION_CHANGED_WORDS = 'Not sent. This question changed after you opened it.';

const CODE = 'question_revision_conflict';

/** Whether a refusal is this one, by its code: an answer the window got, or a held write's answer there (the outbox). */
export function questionChanged(refusal: unknown): boolean {
  if (refusal instanceof InboxApiError) return refusal.code === CODE;
  const entry = refusal as Partial<OutboxView> | null | undefined;
  if (!entry || typeof entry !== 'object' || entry.state !== 'refused') return false;
  const answer = entry.answer as { code?: unknown } | null | undefined;
  return !!answer && typeof answer === 'object' && answer.code === CODE;
}

/**
 * A group's Send that failed after `went` of its `of` replies. Refused because a question changed, with nothing of the
 * group sent: the approved line, and its Try again shows that question (`changed`). Any other failure, and this one
 * after a reply of the group went, is told as before: the chip says how much went (`sent` of `of`), never "Not sent".
 */
export function sendFailure(cause: unknown, went: number, of: number): { send: Extract<GroupSend, { kind: 'failed' }>; result: 'changed' | 'failed' } {
  if (went === 0 && questionChanged(cause)) return { send: { kind: 'failed', error: QUESTION_CHANGED_WORDS, changed: true }, result: 'changed' };
  const error = cause instanceof InboxApiError ? cause.message : 'The reply was not sent.';
  return { send: { kind: 'failed', error, ...(went > 0 ? { sent: went, of } : {}) }, result: 'failed' };
}

/** Each question a group's replies answered and the revision they named, from their contents (`a:<id>@<revision>`). */
export function sentRevisions(answers: Iterable<string>): Map<string, number> {
  const sent = new Map<string, number>();
  for (const entry of answers) {
    const match = /^a:(.+)@(\d+)$/.exec(entry);
    if (match) sent.set(match[1]!, Number(match[2]));
  }
  return sent;
}

function questionsOf(thread: InboxThread): Map<string, InboxQuestion> {
  return new Map(thread.messages.flatMap((m) => (m.questions ?? []).map((q) => [`${m.id}/${q.key}`, q] as const)));
}

/**
 * The card to show again, of the group's decisions `ids` (queue order): one whose held pick was refused there for
 * this (`refusedPicks`), else the first a reply answered whose revision the thread now holds is another, else the
 * first a reply answered.
 */
export function changedCard(ids: readonly string[], refusedPicks: ReadonlySet<string>, sent: ReadonlyMap<string, number>, thread: InboxThread): string | null {
  const now = questionsOf(thread);
  return ids.find((id) => refusedPicks.has(id)) ?? ids.find((id) => sent.has(id) && now.get(id)?.revision !== sent.get(id)) ?? ids.find((id) => sent.has(id)) ?? null;
}

/**
 * The group's other changed questions, still to show once `shown` has been: each whose held pick was refused there,
 * and each a refused reply answered (`sent`) at a revision the thread no longer holds. Each later Send or Try again
 * shows the next, and the group sends only when none is left.
 */
export function changedLeft(ids: readonly string[], shown: string, refusedPicks: ReadonlySet<string>, sent: ReadonlyMap<string, number>, thread: InboxThread): string[] {
  const now = questionsOf(thread);
  return ids.filter((id) => id !== shown && (refusedPicks.has(id) || (sent.has(id) && now.get(id)?.revision !== sent.get(id))));
}

/** The queue with these questions (`ids`) as the thread read now holds them: answer, state and revision. */
export function withThreadQuestions(state: QueueState, thread: InboxThread, ids: Iterable<string>): QueueState {
  const now = questionsOf(thread);
  let cache: Map<string, InboxDecision> | null = null;
  for (const id of ids) {
    const decision = state.cache.get(id);
    const question = now.get(id);
    if (!decision || !question || question.revision < decision.question.revision) continue;
    cache ??= new Map(state.cache);
    cache.set(id, { ...decision, question: { ...decision.question, ...question } });
  }
  return cache ? { ...state, cache } : state;
}
