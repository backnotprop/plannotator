import { isAgentAuthor } from '@plannotator/core/inbox-types';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import { draftAnswerWords, type DraftAnswer } from '../components/ReplyAnswers';
import { whenTime } from '../format';
import { fileGroupName } from '../sentReply';

/**
 * The answers this reply carries, as the cards show them now: a saved pick, or one being saved (`pending`). The box
 * lists them live (ReplyAnswers); they never go into the words, where a summary written once would go stale as the
 * person picks on and reach the agent twice (the Send carries every answer under "Answers to your questions").
 * A coordinator's chat lists only its own: an answer to a question it passed up goes with that card's Send.
 */
export function draftAnswersOf(messages: readonly InboxMessageWire[], pending: ReadonlyMap<string, QuestionAnswer | null>, nameOf: (message: InboxMessageWire) => string): DraftAnswer[] {
  return messages.flatMap((m) =>
    !isAgentAuthor(m.author)
      ? []
      : (m.questions ?? []).flatMap((q) => {
          if (q.state !== 'open' && q.state !== 'picked') return [];
          const id = `${m.id}/${q.key}`;
          const answer = pending.has(id) ? pending.get(id)! : q.answer;
          // Of an open question whose record did not read, nothing says it was answered.
          if (!answer || isQuestionAnswerEmpty(answer) || (q.state === 'open' && answer.unread && answer === q.answer)) return [];
          const messageName = `${nameOf(m)}'s message, ${whenTime(m.created_at)}`;
          // A question inside an attached file (issue #2828): its own group, named by the file.
          return [{ id, messageId: m.id, key: q.key, number: q.position + 1, prompt: q.prompt, answer: draftAnswerWords(answer), messageName: q.attachment ? fileGroupName(q.attachment.name, messageName) : messageName, ...(q.attachment ? { fileId: q.attachment.id } : {}) }];
        }),
  );
}

/** A message's answers by question key, as its cards show them now: a pick being saved (`pending`) over the saved one. */
export function messageAnswersOf(message: InboxMessageWire, pending: ReadonlyMap<string, QuestionAnswer | null>): Map<string, QuestionAnswer> {
  const out = new Map<string, QuestionAnswer>();
  for (const q of message.questions ?? []) {
    const id = `${message.id}/${q.key}`;
    const answer = pending.has(id) ? pending.get(id)! : q.answer;
    if (answer) out.set(q.key, answer);
  }
  return out;
}
