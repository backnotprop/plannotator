import { createContext, type ReactNode } from 'react';
import type { IndexedQuestion, QuestionAnswer } from '@plannotator/core/question-block';

/**
 * A host's own parts of a question card's foot (ui seam; the Plannotator Inbox's "Don't ask again"). Each is given
 * the question and the card's answer as drawn (the draft, in live mode) and returns null for nothing. No provider
 * (the default): the card draws exactly as before.
 * - `start`: after Skip, in the foot row's left group. Drawn on a read-only card too (the row shows for it).
 * - `above`: right above the foot row (a host's inline field).
 * - `below`: right under the foot row (one quiet line).
 */
export interface QuestionFootTools {
  start?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
  above?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
  below?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
}

export const QuestionFootContext = createContext<QuestionFootTools | null>(null);

export const QuestionFootProvider = QuestionFootContext.Provider;
