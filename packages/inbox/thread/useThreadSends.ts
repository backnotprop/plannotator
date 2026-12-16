import { useEffect, useRef, useState, type RefObject } from 'react';
import { perfSendClear, perfSendPress } from '../perfMarks';
import { replyWaitsForFiles } from '../replyDraft';
import type { PickQueue } from '../pickQueue';
import { filesNotSent, type SendFiles } from './sendFiles';

const withOne = (all: ReadonlySet<string>, one: string): ReadonlySet<string> => (all.has(one) ? all : new Set([...all, one]));
const without = (all: ReadonlySet<string>, one: string): ReadonlySet<string> => (all.has(one) ? new Set([...all].filter((other) => other !== one)) : all);

/**
 * The threads a pane's Sends are out of, and those whose words left the box with it. More than one, when a Send waits
 * for its files after the person moved on: only then may another thread's Send go meanwhile (`blocked`).
 */
export function useThreadSends() {
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [wordsAway, setWordsAway] = useState<ReadonlySet<string>>(new Set());
  /** A Send of this pane is out, in whatever thread. */
  const anywhere = useRef(false);
  const filesComing = useRef(new Set<string>());
  const latest = useRef(0);
  return {
    sending, wordsAway, anywhere,
    blocked: () => anywhere.current && filesComing.current.size === 0,
    /** The press. Returns how that Send ends. */
    start: (thread: string) => {
      const mine = (latest.current += 1);
      anywhere.current = true;
      setSending((now) => withOne(now, thread));
      return () => {
        if (latest.current === mine) anywhere.current = false;
        setSending((now) => without(now, thread));
        setWordsAway((now) => without(now, thread));
      };
    },
    takeWords: (thread: string) => setWordsAway((now) => withOne(now, thread)),
    /**
     * The files still uploading at the press, then the pick saves held again for the Send (`release`), or the line of
     * a Send that cannot go. A page closing meanwhile would lose the files, so it asks.
     */
    waitForFiles: async (thread: string, files: SendFiles, picks: PickQueue): Promise<{ line: string } | { uploads: string[]; release: () => void }> => {
      filesComing.current.add(thread);
      const arriving = files.arrive();
      replyWaitsForFiles(arriving);
      const arrived = await arriving.finally(() => filesComing.current.delete(thread));
      if ('failed' in arrived) return { line: filesNotSent(arrived.failed) };
      const release = await picks.forSend();
      return release ? { uploads: arrived.uploads.map((file) => file.upload_id), release } : { line: 'The pick was not saved.' };
    },
  };
}

/** The debug log's two moments of a Send (perfMarks.ts): a press with no clear after it is a Send that never ended. */
export function useSendMarks(sending: boolean, thread: RefObject<{ thread_id: string }>) {
  useEffect(() => {
    if (!sending) return;
    const id = thread.current.thread_id;
    perfSendPress(id);
    return () => perfSendClear(id);
  }, [sending, thread]);
}

/** Back in full screen's card after a Send from it, once its field is drawn (a Send button that went disabled let focus go). */
export function focusCardAgain(sendingFromCard: RefObject<boolean>) {
  requestAnimationFrame(() => {
    sendingFromCard.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest('[data-fcomp]')) return;
    document.querySelector<HTMLElement>('[data-fcomp] [data-fcomp-body] > :not([hidden]) textarea, [data-fcomp-pill]')?.focus({ preventScroll: true });
  });
}
