/**
 * Pictures still uploading into question cards' answers (questionFiles.tsx), by thread. A Send waits for them: the
 * thread's says so as it does for the reply box's own files, decision mode's waits. A card that closes mid-upload (the
 * next card, another thread) hands its uploads here: each goes on and lands in its answer through the card shown for
 * that question then, else through the closed card's own `add`; one that fails is said with the reply box's words.
 */
import { createContext } from 'react';
import type { InboxUpload } from '@plannotator/core/inbox-types';
import type { QuestionAnswerFile } from '@plannotator/core/question-block';
import { commentImageOf } from './commentPictureFiles';
import { announce } from './panes/paneDrag';

/** The message whose cards these are (DontAskCards gives it): a card's question is `<message id>/<key>`. */
export const QuestionMessageContext = createContext<{ id: string; thread_id: string } | null>(null);

type Add = (file: QuestionAnswerFile) => void;

const shown = new Map<string, Add>();
const running = new Map<symbol, { thread: string; settled: Promise<unknown> }>();

/** The card shown for question `card` takes files that land after their own card closed. Returns its release. */
export function showQuestionCard(card: string, add: Add): () => void {
  shown.set(card, add);
  return () => {
    if (shown.get(card) === add) shown.delete(card);
  };
}

/** A Send in `thread` waits until `settled` settles. */
export function holdQuestionSend(thread: string, settled: Promise<unknown>): void {
  const token = Symbol(thread);
  running.set(token, { thread, settled });
  void settled.finally(() => running.delete(token));
}

const of = (thread?: string) => [...running.values()].filter((entry) => thread === undefined || entry.thread === thread);

export const questionUploading = (thread?: string): boolean => of(thread).length > 0;

/** Every card upload (of `thread`, else of any) settled and handed to its answer. */
export const questionUploadsSettled = async (thread?: string): Promise<void> => {
  while (questionUploading(thread)) await Promise.allSettled(of(thread).map((entry) => entry.settled));
};

/** A closed card's uploads still on their way: each lands in its answer once in. */
export function landQuestionUploads(card: string, thread: string, uploads: readonly Promise<InboxUpload | null>[], own: Add): void {
  for (const upload of uploads) {
    holdQuestionSend(thread, upload.then((done) => {
      if (done) (shown.get(card) ?? own)(commentImageOf(done));
      else announce('Not attached: the upload failed.');
    }));
  }
}
