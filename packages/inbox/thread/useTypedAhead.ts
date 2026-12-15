import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReplyText } from '@plannotator/ui/components/inbox-thread/field/replyText';
import { useReplyTextStore } from '@plannotator/ui/components/inbox-thread/field/replyText';
import { keepsReplyDraft } from '../machineDrafts';
import { landWordsInReplyDraft } from '../replyDraft';

/** The words after a Send that did not go: the ones it carried, then the ones typed since. */
const after = (kept: string, words: string) => (kept.trim() ? `${kept.trimEnd()}\n\n${words}` : words);

/**
 * What the person types while a Send is out. The reply box stays open and focused after Send, so the next message can
 * start before the last one went: its words are held here, apart from the ones the Send carries and the draft it
 * clears. The Send ends: they are the box's words (after the Send's own, if it did not go). The person leaves, or
 * closes the box: they join the thread's draft, which waits for the Send itself (`landWordsInReplyDraft`).
 */
export function useTypedAhead({ threadId, out, replyText, change }: {
  threadId: string;
  /** A Send of this thread carries the box's words now. */
  out: boolean;
  replyText: ReplyText;
  /** The box's words changed, as a key does it: shown and saved. */
  change: (text: string) => void;
}) {
  const next = useReplyTextStore();
  const changeNow = useRef(change);
  changeNow.current = change;
  /** The box's words as the Send ended, before the ones typed since: null until `ends`. */
  const kept = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (out) return;
    const words = next.get();
    const before = kept.current ?? replyText.get();
    kept.current = null;
    next.set('');
    if (words.trim()) changeNow.current(after(before, words));
  }, [out, next, replyText]);

  const leave = (drop = false) => {
    const words = next.get();
    next.set('');
    if (!drop && words.trim()) void landWordsInReplyDraft(threadId, words, undefined, keepsReplyDraft);
  };
  const leaveNow = useRef(leave);
  useEffect(() => {
    leaveNow.current = leave;
    return () => leaveNow.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the thread left, or the pane gone
  }, [threadId]);

  return {
    next,
    /** The Send has ended and the box is this thread's still: its words are in place before the field reads them again, so a caret or an accent being composed is not touched. */
    ends: (show: (text: string) => void) => {
      const words = next.get();
      if (!words.trim()) return;
      kept.current = replyText.get();
      show(after(kept.current, words));
    },
    leave,
  };
}
