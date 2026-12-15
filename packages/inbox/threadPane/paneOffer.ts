/**
 * What the one-time offer of Work and decisions (useWorkDecisionsIntro.tsx) and the thread's pane
 * (useThreadSidePane.tsx) tell each other, with no prop through App or Thread:
 *  - the offer watches (`watchPaneFill`): while it does, each drawn thread says whether it would fill the pane: an agent
 *    step in progress, or a question or action item open for the person (`paneFillOf`); and whether the person is in
 *    the middle of answering there: a choice picked and not sent, or a permission prompt waiting (`paneHeldOf`, which
 *    holds the offer back). Not watched, nothing is read;
 *  - its "Turn it on" asks for the pane on the thread open when it is pressed (`askPaneOpen`): that thread's pane opens once the
 *    switch is on and its header button exists, as a press of that button would. The ask lapses after a few seconds,
 *    so a save that failed never opens a pane later.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { threadPaneWaiting, type ThreadPaneInput } from '@plannotator/shared/inbox/thread-pane';

/** How long "Turn it on"'s ask for the pane waits for the switch and the header button. */
export const PANE_OPEN_ASK_MS = 10_000;

let watching = 0;
const fills = new Map<string, { fill: boolean; held: boolean }>();
let ask: { threadId: string; at: number } | null = null;
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const useVersion = () => useSyncExternalStore(subscribe, () => version, () => 0);

/** The offer is armed on this page: drawn threads report whether they would fill the pane. */
export function useWatchPaneFill(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    watching += 1;
    changed();
    return () => {
      watching -= 1;
      if (watching === 0) fills.clear();
      changed();
    };
  }, [on]);
}

/** Whether the thread would fill the pane, as its drawn thread last said (false when not drawn or not watched). */
export function paneFillOf(threadId: string | null): boolean {
  return threadId !== null && fills.get(threadId)?.fill === true;
}

/** The person is mid-answer in the thread, as its drawn thread last said: a choice picked and not sent, a permission prompt. */
export function paneHeldOf(threadId: string | null): boolean {
  return threadId !== null && fills.get(threadId)?.held === true;
}

/** Re-render when what the drawn threads report changes. */
export function usePaneFillVersion(): number {
  return useVersion();
}

/**
 * The thread's own report (useThreadSidePane), read only while the offer watches: an agent step in progress (while
 * the window shows checklists), or a question or action item open for the person (a launched agent's permission
 * prompt apart, as the pane leaves it out).
 */
export function useReportPaneFill(threadId: string, messages: ThreadPaneInput['messages'], open: ThreadPaneInput['open'], checklist: ThreadPaneInput['checklist'], disabled = false): void {
  useVersion();
  const on = !disabled && watching > 0;
  // The thread's lists are new objects on each of its draws: read again then, only while the offer watches.
  const report = useMemo(() => {
    if (!on) return null;
    const doing = checklist.shown && checklist.lists.some((list) => list.steps.some((step) => step.status === 'doing'));
    const items = threadPaneWaiting(messages, open).items;
    return { fill: doing || items.some((item) => !item.permission), held: items.some((item) => item.draft || item.permission) };
  }, [on, messages, open, checklist]);
  const fill = report?.fill ?? null;
  const held = report?.held ?? null;
  useEffect(() => {
    if (fill === null || held === null) return;
    const was = fills.get(threadId);
    if (was?.fill === fill && was.held === held) return;
    fills.set(threadId, { fill, held });
    changed();
  }, [threadId, fill, held]);
  useEffect(
    () => () => {
      if (fills.delete(threadId)) changed();
    },
    [threadId],
  );
}

/** "Turn it on": open the pane on this thread as soon as it can be. */
export function askPaneOpen(threadId: string): void {
  ask = { threadId, at: Date.now() };
  changed();
}

/** The thread's pane: an ask for it is waiting (still fresh). */
export function usePaneOpenAsked(threadId: string): boolean {
  useVersion();
  return ask !== null && ask.threadId === threadId && Date.now() - ask.at < PANE_OPEN_ASK_MS;
}

/** The ask was answered: the pane opened. */
export function takePaneOpenAsk(): void {
  ask = null;
}
