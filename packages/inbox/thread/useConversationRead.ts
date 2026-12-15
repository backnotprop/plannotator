import { useMemo, useRef } from 'react';
import type { InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { keepSavedQuestions } from '../pickQueue';
import { withoutUndrawnNotes } from './drawnMessages';

export function useConversationRead(threadRead: InboxThread, workerDraft?: string) {
  /**
   * The questions this pane's own saves brought back (by `<message id>/<key>`), and how many saves landed. The thread
   * drawn is the one read, its questions never older than these: a read that left before the last keys were saved
   * and arrives after them no longer puts an older answer back in the field being typed in (pickQueue.ts).
   */
  const savedQuestions = useRef(new Map<string, InboxQuestion>());
  const savesLanded = useRef(0);
  const keptRead = useRef<{ read: InboxThread; saves: number; thread: InboxThread } | null>(null);
  if (keptRead.current?.read !== threadRead || keptRead.current.saves !== savesLanded.current) {
    keptRead.current = { read: threadRead, saves: savesLanded.current, thread: keepSavedQuestions(withoutUndrawnNotes(threadRead), savedQuestions.current) };
  }
  const thread = keptRead.current.thread;
  const rememberSaved = (questions: readonly InboxQuestion[]) => {
    for (const q of questions) savedQuestions.current.set(`${q.message_id}/${q.key}`, q);
    savesLanded.current += 1;
  };

  // Drafts, optimistic replies and late saves belong to this box. Message operations keep the actual thread id.
  const draftId = workerDraft ?? thread.thread_id;
  const boxThread = useMemo(() => thread.thread_id === draftId ? thread : { ...thread, thread_id: draftId }, [thread, draftId]);
  const boxThreadRef = useRef(boxThread);
  boxThreadRef.current = boxThread;
  return { thread, draftId, boxThread, boxThreadRef, rememberSaved, clearSaved: () => savedQuestions.current.clear() };
}
