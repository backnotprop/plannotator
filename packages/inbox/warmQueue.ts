/**
 * The window's warm-ups after the first list (firstListGate.tsx): one at a time, in order, and never while the person
 * waits on something.
 *
 * On a slow link every download shares the one link. Started all at once the moment the list was on screen, the
 * warm-ups fought each other and whatever the person did next: a guided review opened right after the first row took
 * seconds longer, a refresh took twice as long, and a thread's "Decide these N" came after its menu had opened. So:
 *
 * - Order (`WARM_ORDER`): the decisions read first (small, and a thread's "Decide these N" reads it), alone; then
 *   Tidy's plan; then the code, one chunk at a time: the review reader, search, post, the highlighter. Each starts only
 *   once the one before it finished or failed, and code only once the browser is idle.
 * - The person wins (`hold`): a load the person is waiting on (a guided review's reader, ⌘K, Post, a thread's or the
 *   list's read, a thread's decisions read) goes at once through its own path, and the queue starts nothing new until
 *   it is in. What is already downloading cannot be stopped; at most one warm-up is.
 * - A step the person's own load already did (`claim`) is not run again.
 *
 * Not React: the parts' on-demand loads (lazyParts.tsx) and the list and thread reads (data/queries/) report here
 * through `holdWarmups`, to the window that is mounted (`currentWarmQueue`). Outside InboxApp there is none.
 */

export type WarmStep = 'decisions' | 'tidy' | 'reader' | 'search' | 'post' | 'highlight';

export const WARM_ORDER: readonly WarmStep[] = ['decisions', 'tidy', 'reader', 'search', 'post', 'highlight'];

/** A data read the window draws from goes the moment it is its turn; the rest waits for an idle moment too. */
const AT_ONCE: ReadonlySet<WarmStep> = new Set(['decisions']);

/** Without idle callbacks (Safari): this long after the step before. */
const IDLE_FALLBACK_MS = 300;
const IDLE_TIMEOUT_MS = 3000;

export interface WarmQueue {
  /** The first list read was tried: the queue may start. */
  open: () => void;
  isOpen: () => boolean;
  /** Called on every change (open, a step started or ended, a hold came or went). */
  subscribe: (listener: () => void) => () => void;
  /** Puts `step` in the queue; `run` does it, settling when done. Returns the withdrawal (a running step then counts as ended). */
  offer: (step: WarmStep, run: () => Promise<unknown>) => () => void;
  /** The person's own load did `step`: it is not run. */
  claim: (step: WarmStep) => void;
  /** `step` ran, runs, or was claimed. */
  done: (step: WarmStep) => boolean;
  /** The step running now, if any. */
  running: () => WarmStep | null;
  /** A load the person waits on: nothing new starts until it settles. Returns `work`. */
  hold: <T>(work: Promise<T>) => Promise<T>;
}

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, IDLE_FALLBACK_MS);
  return () => clearTimeout(id);
}

export function createWarmQueue(opened = false): WarmQueue {
  let isOpen = opened;
  const listeners = new Set<() => void>();
  const offered = new Map<WarmStep, () => Promise<unknown>>();
  const finished = new Set<WarmStep>();
  let current: { step: WarmStep; token: object } | null = null;
  let holds = 0;
  let cancelWait: (() => void) | null = null;
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const stopWaiting = () => {
    cancelWait?.();
    cancelWait = null;
  };
  const next = (): WarmStep | undefined => WARM_ORDER.find((step) => offered.has(step) && !finished.has(step));
  const start = () => {
    cancelWait = null;
    const step = next();
    if (!isOpen || current || holds > 0 || !step) return;
    const run = offered.get(step)!;
    offered.delete(step);
    finished.add(step);
    const token = {};
    current = { step, token };
    let work: Promise<unknown>;
    try {
      work = Promise.resolve(run());
    } catch {
      work = Promise.resolve();
    }
    changed();
    const end = () => {
      if (current?.token !== token) return;
      current = null;
      changed();
      pump();
    };
    work.then(end, end);
  };
  const pump = () => {
    if (!isOpen || current || holds > 0 || cancelWait) return;
    const step = next();
    if (!step) return;
    if (AT_ONCE.has(step)) start();
    else cancelWait = whenIdle(start);
  };
  return {
    open: () => {
      if (isOpen) return;
      isOpen = true;
      changed();
      pump();
    },
    isOpen: () => isOpen,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    offer: (step, run) => {
      if (finished.has(step)) return () => {};
      offered.set(step, run);
      // A step ahead of the one waiting for idle goes first.
      stopWaiting();
      pump();
      return () => {
        if (offered.get(step) === run) offered.delete(step);
        if (current?.step === step) {
          current = null;
          changed();
        }
        stopWaiting();
        pump();
      };
    },
    claim: (step) => {
      if (finished.has(step)) return;
      finished.add(step);
      offered.delete(step);
    },
    done: (step) => finished.has(step),
    running: () => current?.step ?? null,
    hold: (work) => {
      holds += 1;
      // A step waiting for idle waits again once the person's load is in.
      stopWaiting();
      changed();
      const release = () => {
        holds -= 1;
        changed();
        pump();
      };
      work.then(release, release);
      return work;
    },
  };
}

let mounted: WarmQueue | null = null;

/** The mounted window's queue (firstListGate.tsx sets it while InboxApp is mounted). */
export function currentWarmQueue(): WarmQueue | null {
  return mounted;
}

export function setCurrentWarmQueue(queue: WarmQueue | null): void {
  mounted = queue;
}

/** A load the person waits on, in the mounted window: its warm-ups start nothing new until it settles. Returns `work`. */
export function holdWarmups<T>(work: Promise<T>): Promise<T> {
  return mounted ? mounted.hold(work) : work;
}
