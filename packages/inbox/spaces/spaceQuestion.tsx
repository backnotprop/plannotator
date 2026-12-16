/**
 * An open question in a space's thread, answered where it is asked: the Inbox's own question card (QuestionBlock, as
 * Paper's "Question open" draws it: the choices, Recommended, Other…, a note, Accept recommended) given to
 * SpaceThread as the `open` part's `card`. The answer is the person's `question.answered` (a picked choice by its id,
 * Other's words and the note as its text), through the window's events route; the space's own event comes back and
 * the card gives way to the answered line.
 */
import { useMemo } from 'react';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '@plannotator/core/markdown-blocks';
import { QuestionBlock } from '@plannotator/ui/components/blocks/QuestionBlock';
import { useOtherFieldVoice } from '../components/FieldVoice';

export interface AskedQuestion {
  questionId: string;
  prompt: string;
  choices: readonly { id: string; label: string }[];
  pick?: string | undefined;
  why?: string | undefined;
}

/** One line of the card's source: no newline, and nothing that opens or closes a block. */
const line = (text: string) => text.replace(/\s+/g, ' ').replace(/^:::/, '').trim();

/** The `:::question` the card is drawn from (the card's own format, core/question-block.ts). */
export function questionSource(q: AskedQuestion): string {
  const pick = q.choices.find((c) => c.id === q.pick);
  return [
    ':::question',
    line(q.prompt),
    '',
    ...(q.why ? [line(q.why), ''] : []),
    ...q.choices.map((c) => `- [ ] ${line(c.label)}`),
    ...(pick ? ['', `Recommended: ${line(pick.label)}`] : []),
    ':::',
  ].join('\n');
}

/** The card's answer as the space's event; null when it says nothing. */
export function answeredEvent(q: AskedQuestion, answer: QuestionAnswer): { type: 'question.answered'; questionId: string; choiceId?: string; text?: string } | null {
  const picked = answer.selected[0];
  const choice = picked === undefined ? undefined : q.choices.find((c) => line(c.label) === picked);
  const text = [answer.other, answer.text, answer.note].map((part) => part?.trim()).filter(Boolean).join('\n\n');
  if (!choice && !text) return null;
  return { type: 'question.answered', questionId: q.questionId, ...(choice ? { choiceId: choice.id } : {}), ...(text ? { text } : {}) };
}

export function SpaceQuestionCard({ question, onAnswer }: { question: AskedQuestion; onAnswer: (event: NonNullable<ReturnType<typeof answeredEvent>>) => Promise<unknown> }) {
  const indexed = useMemo(() => indexQuestionBlocks(parseMarkdownToBlocks(questionSource(question)))[0], [question]);
  const voice = useOtherFieldVoice();
  if (!indexed) return null;
  return voice.wrap(
    <QuestionBlock
      blockId={indexed.blockId}
      indexed={indexed}
      total={1}
      saveLabel="Answer"
      onSaveAnswer={(_key, answer) => {
        const event = answer && answeredEvent(question, answer);
        return event ? onAnswer(event) : undefined;
      }}
    />,
  );
}
