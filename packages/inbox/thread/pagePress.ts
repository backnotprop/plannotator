/**
 * One press in an agent's page that answered its question (experimental `views`, server inbox-artifact-answers.ts)
 * writes two records: the "Sent from the page" row and the person's answer it sent, which carries the mark
 * `pressed_in_page` (the control's words and the row's id). The window draws them as one: the answer, with one quiet
 * line that it was pressed in the page ("Sent from the page: Send 4 pictures", core `artifactPageWords`). Display
 * only: the store keeps both records and the agent's words as they are. The row is drawn on its own again when it no
 * longer says it wrote this answer: a press that answered nothing (its row says why), an answer taken back, or a row
 * taken back.
 */
import { artifactPageWords } from '@plannotator/core/artifact-action';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { normalizeQuestionText } from '@plannotator/core/question-block';

/**
 * An answer the window draws with its page press: the press's line; a page whose press answered nothing: the
 * questions it named (their words or keys, '' for a press that named none it could read), so their cards open
 * (parts/MessageBody/pageQuestions.tsx). Window-only, never sent anywhere.
 */
type PressedAnswer = InboxMessageWire & { pressedInPage?: string; pageMissed?: ReadonlySet<string> };

/** The marked answer's row, when it still says it wrote that answer; else null. */
function rowOf(reply: InboxMessageWire, byId: ReadonlyMap<string, InboxMessageWire>): InboxMessageWire | null {
  const row = reply.pressed_in_page ? byId.get(reply.pressed_in_page.row) : undefined;
  const answered = row?.page_actions?.actions.length === 1 && !row.taken_back_at ? row.page_actions.actions[0]!.answered : undefined;
  return answered && 'message' in answered && answered.message === reply.id && !answered.taken_back_at ? row! : null;
}

/** The thread without the page rows its answers draw, each such answer carrying its press's line. The same object when none. */
export function withPressesOnAnswers<T extends { messages: readonly InboxMessageWire[] }>(thread: T): T {
  if (!thread.messages.some((m) => m.pressed_in_page || m.page_actions)) return thread;
  const missed = new Map<string, Set<string>>();
  for (const m of thread.messages) {
    if (!m.page_actions || !m.reply_to || m.taken_back_at) continue;
    for (const a of m.page_actions.actions) {
      if (!a.answered || !('missed' in a.answered)) continue;
      const named = a.answers && 'question' in a.answers ? a.answers.question : '';
      const set = missed.get(m.reply_to) ?? missed.set(m.reply_to, new Set()).get(m.reply_to)!;
      set.add(named.trim()).add(normalizeQuestionText(named));
    }
  }
  const byId = new Map(thread.messages.map((m) => [m.id, m]));
  const folded = new Set<string>();
  const lines = new Map<string, string>();
  for (const m of thread.messages) {
    if (!m.pressed_in_page || m.author.kind !== 'person' || m.taken_back_at) continue;
    const row = rowOf(m, byId);
    // The answer's own line, also when its row is not in this read; its row is not drawn beside it.
    if (row) folded.add(row.id);
    lines.set(m.id, artifactPageWords(m)!);
  }
  if (lines.size === 0 && missed.size === 0) return thread;
  const messages = thread.messages
    .filter((m) => !folded.has(m.id))
    .map((m): PressedAnswer => (lines.has(m.id) ? { ...m, pressedInPage: lines.get(m.id)! } : missed.has(m.id) ? { ...m, pageMissed: missed.get(m.id)! } : m));
  return { ...thread, messages };
}

/** What a press in this message's page named and could not answer (null: none). */
export const pageMissed = (message: InboxMessageWire): ReadonlySet<string> | null => (message as PressedAnswer).pageMissed ?? null;

/** The quiet line of an answer pressed in the page ("Sent from the page: Send 4 pictures"), else null. */
export const pressedInPage = (message: InboxMessageWire): string | null => (message as PressedAnswer).pressedInPage ?? null;
