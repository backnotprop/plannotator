import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { emptyAnswerFor } from './helpers';

/** Picking in a preview edits the same draft as the question card. Keep notes and any other multi-select picks. */
export function chooseOption(message: InboxMessageWire, q: InboxQuestion, answer: QuestionAnswer | undefined, label: string): QuestionAnswer {
  const base = answer ?? emptyAnswerFor(message, { key: q.key, prompt: q.prompt, question: q });
  const { other, skipped: _skipped, ...rest } = base;
  return q.kind === 'multi' ? { ...rest, ...(other ? { other } : {}), selected: [...new Set([...base.selected, label])] } : { ...rest, selected: [label] };
}
