/**
 * Side's Debug (sideDebug.ts) for the open thread: offered while Side is off and this computer can start the owner's
 * agent in the thread's folder (New message's launch block, read as the reply box's start row reads it). A press
 * starts the debug thread once and opens it: a second press, or one after it started, opens that same thread (one
 * Send per thread, its idempotency key kept for this page), and a press that failed sends the same Send again.
 */
import { useCallback, useMemo, useRef } from 'react';
import type { InboxAskReason } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi, type StartThreadInput } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { useReplyLaunchBlock } from '../data/replyLaunch';
import { errorToast } from '../toastError';
import { newUuid } from '../uuid';
import { SIDE_DEBUG_LABEL, sideDebugHelps, sideDebugInput, sideDebugStartOf } from './sideDebug';

/** What App hands Ask for Debug: the open thread's folder, this Inbox's version, and its toasts. */
export interface SideDebugFrom {
  project: { id: string; root: string } | null;
  version: string | null;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
}

/** Each thread's debug Send on this page: its input (a replay must be the same Send), whether one is out, its thread. */
const sends = new Map<string, { input: StartThreadInput; out: boolean; started: string | null }>();

export function useSideDebug(o: {
  from: SideDebugFrom | undefined;
  threadId: string | null;
  host: string | null;
  reason: InboxAskReason | undefined;
  /** `ask_possible` on the thread's Ask read. */
  askPossible: boolean | undefined;
  /** Side's off words; null while Side is on. */
  words: string | null;
  subject: string | null;
  openThread: (threadId: string) => void;
}): { label: string; onPress: () => void } | undefined {
  const active = !!o.from && !!o.words && sideDebugHelps(o.reason, o.askPossible) && !!o.threadId;
  const start = sideDebugStartOf(useReplyLaunchBlock(active, null), o.host, o.from?.project);
  const latest = useRef({ ...o, start });
  latest.current = { ...o, start };
  const onPress = useCallback(() => {
    const { threadId, host, reason, words, subject, from, start } = latest.current;
    if (!threadId || !host || !reason || !words || !from || !start) return;
    let send = sends.get(threadId);
    if (send?.started) return latest.current.openThread(send.started);
    if (send?.out) return;
    if (!send) {
      send = { input: sideDebugInput(start, { threadId, subject, agentName: start.name, host, reason, words, version: from.version }, newUuid()), out: false, started: null };
      sends.set(threadId, send);
    }
    const kept = send;
    kept.out = true;
    inboxApi.startThread(kept.input).then(
      (answer) => {
        kept.out = false;
        kept.started = answer.thread_id;
        latest.current.openThread(answer.thread_id);
      },
      (cause) => {
        kept.out = false;
        // An open debug thread for this one already has the name (started from another page): that thread opens.
        if (cause instanceof InboxApiError && cause.code === 'thread_name_taken' && cause.threadId) {
          kept.started = cause.threadId;
          return latest.current.openThread(cause.threadId);
        }
        latest.current.from?.showToast(errorToast(cause, `${start.name} didn't start. Try Debug again.`));
      },
    );
  }, []);
  const offered = active && !!start;
  return useMemo(() => (offered ? { label: SIDE_DEBUG_LABEL, onPress } : undefined), [offered, onPress]);
}
