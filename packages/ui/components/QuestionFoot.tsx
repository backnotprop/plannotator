import { createContext, type ReactNode } from 'react';
import type { IndexedQuestion, QuestionAnswer, QuestionStatus } from '@plannotator/core/question-block';

/**
 * A host's own parts of a question card's heading and foot (ui seam; the Plannotator Inbox's "Enlarge" and "Don't ask
 * again"). Each is given
 * the question and the card's answer as drawn (the draft, in live mode) and returns null for nothing. No provider
 * (the default): the card draws exactly as before.
 * - `heading`: at the end of the heading, after the status (`layout: 'ledger'` only).
 * - `state`: how the card stands, in words above the question, in place of the status mark (`layout: 'ledger'` only).
 *   A `closed` one shrinks to its question and `said`, with an arrow at its right end that opens the rest.
 * - `start`: after Skip, in the foot row's left group. Drawn on a read-only card too (the row shows for it).
 * - `above`: right above the foot row (a host's inline field).
 * - `below`: right under the foot row (one quiet line).
 */
export interface QuestionCardState {
  word: string;
  /** When, and what is left to do, after the word. */
  time?: string;
  closed?: boolean;
  /** What a shrunken card says under its question: the answer, and the note given with it. */
  said?: string;
  note?: string;
  /** The answer is given and sent. */
  answered?: boolean;
}

export interface QuestionFootTools {
  state?: (question: IndexedQuestion, answer: QuestionAnswer | undefined, status: QuestionStatus) => QuestionCardState | null;
  heading?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
  start?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
  above?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
  below?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode;
}

export const QuestionFootContext = createContext<QuestionFootTools | null>(null);

export const QuestionFootProvider = QuestionFootContext.Provider;
