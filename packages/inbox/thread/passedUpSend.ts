/**
 * The answers a thread's reply box lists and its Send carries: the thread's own picks, and in a coordinator's chat the
 * person's picks on the questions it passed up, which go to the agents that asked (coordinator/passedUpAnswers.ts).
 */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import { draftAnswerWords, type DraftAnswer } from '../components/ReplyAnswers';
import { sendErrors } from '../data/actions/sendLanded';
import { plural, whenTime } from '../format';
import { UPLOADING_LINE } from '../sendFailure';
import { fileGroupName } from '../sentReply';
import type { QuestionsExtra } from './questionsOnlyModel';

const NO_PICKS: readonly DraftAnswer[] = [];

export const passedUpHere = (extra: QuestionsExtra | null | undefined) => ({ passedPicks: extra?.picks ?? NO_PICKS, passedSending: extra?.sending === true });

/**
 * The answers this reply carries, as the cards show them now: a saved pick, or one being saved (`pending`). The box
 * lists them live (ReplyAnswers); they never go into the words, where a summary written once would go stale as the
 * person picks on and reach the agent twice (the Send carries every answer under "Answers to your questions").
 */
export function draftAnswersOf(messages: readonly InboxMessageWire[], pending: ReadonlyMap<string, QuestionAnswer | null>, nameOf: (message: InboxMessageWire) => string, passedPicks: readonly DraftAnswer[]): DraftAnswer[] {
  const own = messages.flatMap((m) =>
    m.author.kind !== 'agent'
      ? []
      : (m.questions ?? []).flatMap((q) => {
          if (q.state !== 'open' && q.state !== 'picked') return [];
          const id = `${m.id}/${q.key}`;
          const answer = pending.has(id) ? pending.get(id)! : q.answer;
          if (!answer || isQuestionAnswerEmpty(answer)) return [];
          const messageName = `${nameOf(m)}'s message, ${whenTime(m.created_at)}`;
          // A question inside an attached file (issue #2828): its own group, named by the file.
          return [{ id, messageId: m.id, key: q.key, number: q.position + 1, prompt: q.prompt, answer: draftAnswerWords(answer), messageName: q.attachment ? fileGroupName(q.attachment.name, messageName) : messageName, ...(q.attachment ? { fileId: q.attachment.id } : {}) }];
        }),
  );
  return passedPicks.length > 0 ? [...own, ...passedPicks] : own;
}

export interface PassedUpSendHost {
  /** The thread the Send was pressed in, and the one on screen now. */
  startedOn: string;
  onScreen: () => string;
  busy: { current: boolean };
  setError: (line: string | null) => void;
  announce: (words: string) => void;
  /** Whether the coordinator had a reply of its own at the press. */
  more: boolean;
  rest: () => Promise<void>;
  /** Everything went and nothing is left to send. */
  done: () => void;
}

/** The chat's Send, its picks on passed-up questions first. What did not go is said at the Send and stays picked. */
export async function sendPassedUp(extra: QuestionsExtra, host: PassedUpSendHost): Promise<void> {
  const answers = extra.picks.length;
  host.setError(null);
  host.busy.current = true;
  let sent: { left: number; held: number; uploading?: true };
  try {
    sent = await extra.send();
  } finally {
    host.busy.current = false;
  }
  const line = sent.uploading ? UPLOADING_LINE : sent.left > 0 ? `${plural(sent.left, 'answer')} ${sent.left === 1 ? 'wasn’t' : 'weren’t'} sent. Press Send to try again.` : null;
  if (host.onScreen() !== host.startedOn) {
    if (line) sendErrors.set(host.startedOn, line);
    return;
  }
  if (host.more && !sent.uploading) await host.rest();
  else if (!line) {
    host.done();
    if (sent.held === 0) host.announce(`Sent ${plural(answers, 'answer')}.`);
  }
  if (line) host.setError(line);
}
