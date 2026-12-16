import { createContext, type ComponentType, type MutableRefObject } from 'react';
import type { QuestionAnswerFile } from '@plannotator/core/question-block';

/** What a question card hands its host's files: the card's paste (true when the host took files) and drop. */
export interface QuestionFilesTake {
  paste: (event: React.ClipboardEvent<HTMLElement>) => boolean;
  drop: (files: FileList) => void;
}

/** The host's files row under one card: the answer's files, and the card's `add` / `remove` for them. */
export interface QuestionFilesProps {
  questionKey: string;
  files: readonly QuestionAnswerFile[];
  /** A file is uploaded: the card puts it in the answer. Null when the card is read-only. */
  add: ((file: QuestionAnswerFile) => void) | null;
  remove: ((path: string) => void) | null;
  /** Set by the host's row: the card sends it a paste or drop into its text fields. */
  take: MutableRefObject<QuestionFilesTake | null>;
}

/**
 * A host's files in a question's answer (the Plannotator Inbox: a picture pasted into Other or a note goes with
 * that answer). Absent, as in every other host: the card's fields paste and drop as plain text fields do.
 */
export const QuestionFilesContext = createContext<ComponentType<QuestionFilesProps> | null>(null);
