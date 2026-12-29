/**
 * A Send that stopped at a comment that is not saved opens the list of comments at that comment, where its row says why
 * and has Try again, Edit and Remove. Most people press Send with a key and never look at the line under the reply
 * (#6576). The list opens once the Send has ended and the reply box is back: the box coming back closes any open list.
 */
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useNotSavedLine, type ShownComment } from '../unsavedComments';

interface StopAtCommentInput {
  threadId: string;
  /** A Send of this thread is still on its way, or its words are still off the screen. */
  busy: boolean;
  /** The thread's comments, and the line under the reply: it says which comment and why until that comment is saved or removed. */
  records: readonly ShownComment[];
  setLine: Dispatch<SetStateAction<string | null>>;
  /** Opens the list at a comment: in full screen's card (`card`), else in the reply box or the foot. */
  open: (id: string, card: boolean) => void;
}

/** What a stopped Send calls: the thread it was for, the comment it stopped at, and whether full screen's card sent it. */
export function useStopAtComment({ threadId, busy, records, setLine, open }: StopAtCommentInput): (thread: string, comment: string, card: boolean) => void {
  const say = useNotSavedLine(records, setLine);
  const [stopped, setStopped] = useState<{ thread: string; comment: string; card: boolean } | null>(null);
  useEffect(() => {
    if (!stopped || busy) return;
    setStopped(null);
    const at = stopped.thread === threadId ? records.find((record) => record.id === stopped.comment && record.unsaved === 'failed') : undefined;
    if (!at) return;
    say(at);
    open(at.id, stopped.card);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per stopped Send, as it ends
  }, [stopped, busy]);
  return (thread, comment, card) => setStopped({ thread, comment, card });
}
