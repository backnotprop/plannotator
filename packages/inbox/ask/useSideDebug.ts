/**
 * Side's Debug (sideDebug.ts) for the open thread: offered while Side is off and this computer can start the owner's
 * agent in the thread's folder (New message's launch block). The block is read once per thread for the page, when the
 * dimmed Side first shows in the selection bar (`shown`), never before and never again. A press starts the debug
 * thread once and opens it: a second press, or one after it started, opens that same thread; its key is the thread's
 * (sideDebugInput), so a press from another page or after a reload opens the one this thread started.
 */
import { useCallback, useMemo, useReducer, useRef } from 'react';
import type { InboxAskReason, InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi, type StartThreadInput } from '../api';
import { machineOf } from '../inboxUrl';
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { SIDE_DEBUG_LABEL, sideDebugHelps, sideDebugInput, sideDebugStartOf } from './sideDebug';

/** What App hands Ask for Debug: the open thread's folder, this Inbox's version, and its toasts. */
export interface SideDebugFrom {
  project: { id: string; root: string } | null;
  version: string | null;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
}

/** Each thread's launch block on this page (null: read, starting agents is off), and the reads under way. */
const blocks = new Map<string, InboxComposeLaunch | null>();
const reading = new Set<string>();
/** Each thread's debug Send on this page: whether one is out, and the thread it started. */
const sends = new Map<string, { out: boolean; started: string | null }>();

/** Forget this page's reads and Sends (a test's fresh page). */
export function forgetSideDebug(): void {
  blocks.clear();
  reading.clear();
  sends.clear();
}

const codeOf = (cause: unknown) => (cause instanceof InboxApiError ? cause.code : null);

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
}): { shown?: () => void; action?: { label: string; onPress: () => void } } {
  const [, reread] = useReducer((n: number) => n + 1, 0);
  const active = !!o.from && !!o.words && sideDebugHelps(o.reason, o.askPossible) && !!o.threadId;
  const block = active ? blocks.get(o.threadId!) : undefined;
  const start = sideDebugStartOf(block, o.host, o.from?.project);
  const latest = useRef({ ...o, start });
  latest.current = { ...o, start };
  const shown = useCallback(() => {
    const threadId = latest.current.threadId;
    if (!threadId || blocks.has(threadId) || reading.has(threadId)) return;
    reading.add(threadId);
    // The thread's own computer: Debug starts the agent where the thread lives (a linked computer's, askMachine.ts).
    inboxApi.composeSessions(null, null, machineOf(threadId)).then(
      (model) => {
        reading.delete(threadId);
        blocks.set(threadId, model.launch ?? null);
        reread();
      },
      // Not kept: the next time Side shows reads again.
      () => reading.delete(threadId),
    );
  }, []);
  const onPress = useCallback(() => {
    const { threadId, host, reason, words, subject, from, start } = latest.current;
    if (!threadId || !host || !reason || !words || !from || !start) return;
    const send = sends.get(threadId) ?? { out: false, started: null };
    sends.set(threadId, send);
    if (send.started) return latest.current.openThread(send.started);
    if (send.out) return;
    send.out = true;
    const facts = { threadId, subject, agentName: start.name, host, reason, words, version: from.version };
    const post = (input: StartThreadInput) => inboxApi.startThread(input, machineOf(threadId));
    post(sideDebugInput(start, facts))
      // Another thread has the plain name (a same-subject thread's debug): this thread's own name, the same key.
      .catch((cause) => (codeOf(cause) === 'thread_name_taken' ? post(sideDebugInput(start, facts, true)) : Promise.reject(cause)))
      .then(
        (answer) => answer.thread_id,
        (cause) => {
          // This thread's debug exists and its words have changed since (another version, another reason): open it.
          if (codeOf(cause) === 'idempotency_key_reused' && (cause as InboxApiError).threadId) return (cause as InboxApiError).threadId!;
          throw cause;
        },
      )
      .then(
        (started) => {
          send.out = false;
          send.started = started;
          latest.current.openThread(started);
        },
        (cause) => {
          send.out = false;
          latest.current.from?.showToast(errorToast(cause, `${start.name} didn't start. Try Debug again.`));
        },
      );
  }, []);
  const offered = active && !!start;
  return useMemo(() => ({ ...(active ? { shown } : {}), ...(offered ? { action: { label: SIDE_DEBUG_LABEL, onPress } } : {}) }), [active, offered, shown, onPress]);
}
