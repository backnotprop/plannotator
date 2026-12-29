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

/** The same question asked while its answer is still on its way waits for that answer. */
function askOnce<T>(key: string, ask: () => Promise<T>): Promise<T> {
  const first = open.get(key) as Promise<T> | undefined;
  if (first) return first;
  const asked = ask();
  open.set(key, asked);
  const over = () => void open.delete(key);
  asked.then(over, over);
  return asked;
}

/**
 * `pollWhileShown` for a question about one thread (`what` names it), whose answer goes to `take`. A linked computer
 * that does not answer holds each one for 15 s, and the browser has six connections: so the same one is never on its
 * way twice, and none starts while that computer is known to be away, but one does the moment it is back. None is
 * ever ended (that computer's door ends each by itself). This computer's own are asked as ever.
 */
export function pollThread<T>(threadId: string, what: string, ask: () => Promise<T>, take: (answer: Promise<T>) => Promise<unknown>, everyMs: number): () => void {
  const machine = machineOf(threadId);
  if (!machine) return pollWhileShown(() => void take(ask()), everyMs);
  let stopped = false;
  let waiting = false;
  let again = false;
  const go = () => {
    if (stopped || waiting || machineAsleep(machine)) return;
    waiting = true;
    const over = () => {
      waiting = false;
      if (!again) return;
      again = false;
      if (tabShown()) go();
    };
    take(askOnce(`${threadId} ${what}`, ask)).then(over, over);
  };
  const poll = pollWhileShown(go, everyMs);
  const back = onMachineBack(machine, () => {
    again = waiting;
    if (tabShown()) go();
  });
  return () => {
    stopped = true;
    poll();
    back();
  };
}
