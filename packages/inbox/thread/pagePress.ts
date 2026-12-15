/**
 * One press in an agent's page that answered its question (experimental `views`, server inbox-artifact-answers.ts)
 * writes two records: the "Sent from the page" row and the person's answer it sent. The window draws them as one:
 * the answer, with one quiet line that it was pressed in the page ("Sent from the page: Send 4 pictures", the list
 * row's own words, core artifact-action.ts). Display only: the store keeps both records and the agent's words as
 * they are. The row is drawn on its own again when anything differs: a press that answered nothing (its row says
 * why), an answer taken back, a row taken back, or an answer not in the thread read.
 */
import { artifactActionsPreview } from '@plannotator/core/artifact-action';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/** An answer the window draws with its page press: the press's line (window-only, never sent anywhere). */
type PressedAnswer = InboxMessageWire & { pressedInPage?: string };

/** The answer a page row's press sent, when the window draws the two as one; else null. */
function answerOf(row: InboxMessageWire, byId: ReadonlyMap<string, InboxMessageWire>): InboxMessageWire | null {
  const actions = row.page_actions?.actions;
  if (!actions || actions.length !== 1 || row.taken_back_at) return null;
  const answered = actions[0]!.answered;
  if (!answered || !('message' in answered) || answered.taken_back_at) return null;
  const reply = byId.get(answered.message);
  return reply && reply.author.kind === 'person' && !reply.taken_back_at && !reply.page_actions ? reply : null;
}

/** The thread without the page rows its answers draw, each such answer carrying its press's line. The same object when none. */
export function withPressesOnAnswers<T extends { messages: readonly InboxMessageWire[] }>(thread: T): T {
  if (!thread.messages.some((m) => m.page_actions)) return thread;
  const byId = new Map(thread.messages.map((m) => [m.id, m]));
  const folded = new Set<string>();
  const lines = new Map<string, string>();
  for (const m of thread.messages) {
    const reply = m.page_actions ? answerOf(m, byId) : null;
    if (!reply || lines.has(reply.id)) continue;
    folded.add(m.id);
    lines.set(reply.id, artifactActionsPreview(m.page_actions!.actions));
  }
  if (folded.size === 0) return thread;
  const messages = thread.messages.filter((m) => !folded.has(m.id)).map((m): PressedAnswer => (lines.has(m.id) ? { ...m, pressedInPage: lines.get(m.id)! } : m));
  return { ...thread, messages };
}

/** The quiet line of an answer pressed in the page ("Sent from the page: Send 4 pictures"), else null. */
export const pressedInPage = (message: InboxMessageWire): string | null => (message as PressedAnswer).pressedInPage ?? null;
