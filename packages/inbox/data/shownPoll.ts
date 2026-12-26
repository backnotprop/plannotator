/**
 * A read that a pane repeats while someone can see it: the live sessions, who can be tagged, a waiting reply's
 * connection. Compose's sessions read this way already (compose/useComposeSessions.ts).
 *
 * The read runs now and every `everyMs` while the tab is shown. Nothing runs while the tab is hidden; the moment it is
 * shown again, it reads once and the count starts again from there. A pane kept off the page (`parked`, a free layout
 * too narrow for it) starts no poll at all: its effect starts one when it comes back, which reads once.
 */

import { machineOf } from '../inboxUrl';
import { machineAsleep } from './heard';
import { onMachineBack } from './machineBack';

/** The tab can be seen (true where there is no document). */
export const tabShown = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/** Runs `run` once, the moment the tab is shown again. Returns its stop. */
export function whenShown(run: () => void): () => void {
  const stop = () => document.removeEventListener('visibilitychange', shown);
  const shown = () => {
    if (!tabShown()) return;
    stop();
    run();
  };
  document.addEventListener('visibilitychange', shown);
  return stop;
}

/** Starts the poll; returns its stop. */
export function pollWhileShown(read: () => void, everyMs: number): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const start = () => {
    stop();
    read();
    timer = setInterval(read, everyMs);
  };
  if (tabShown()) start();
  if (typeof document === 'undefined') return stop;
  const visibility = () => {
    if (!tabShown()) stop();
    else if (timer === null) start();
  };
  document.addEventListener('visibilitychange', visibility);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', visibility);
  };
}

const open = new Map<string, Promise<unknown>>();

/**
 * `pollWhileShown` for a read of one thread (`what` names it). A linked computer that does not answer holds each read
 * for 15 s, and the browser has six connections, so none starts while that computer is known to be away: it is read
 * once the moment it is back. A read is never sent while the same one is still open. None is ever ended.
 */
export function pollThread(threadId: string, what: string, read: () => Promise<unknown>, everyMs: number): () => void {
  const machine = machineOf(threadId);
  const key = `${threadId} ${what}`;
  let stopped = false;
  let owed = true;
  let waiting = false;
  let mine: Promise<unknown> | undefined;
  const go = () => {
    if (stopped || machineAsleep(machine)) return;
    const first = open.get(key);
    if (first) {
      // What it brings may be from before, or for another pane.
      if ((owed || first !== mine) && !waiting) {
        waiting = true;
        void first.finally(() => {
          waiting = false;
          if (tabShown()) go();
        });
      }
      return;
    }
    owed = false;
    mine = read().catch(() => {}).finally(() => void open.delete(key));
    open.set(key, mine);
  };
  const poll = pollWhileShown(go, everyMs);
  const back = machine ? onMachineBack(machine, () => {
    owed = true;
    if (tabShown()) go();
  }) : null;
  return () => {
    stopped = true;
    poll();
    back?.();
  };
}
