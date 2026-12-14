import { useEffect, useSyncExternalStore } from 'react';
import { INBOX_RUN_STEPS_KEPT, readInboxRunSteps, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';

const turns = new Map<string, InboxRunSteps>();
const read = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

export function mergeRunSteps(held: InboxRunSteps | undefined, next: InboxRunSteps): InboxRunSteps {
  if (!held || next.turn_at > held.turn_at) return next;
  if (next.turn_at < held.turn_at) return held;
  const byN = new Map(held.steps.map((step) => [step.n, step]));
  // An answer older than a frame already taken must not reopen a step or clear its failure.
  for (const step of next.steps) {
    const was = byN.get(step.n);
    byN.set(step.n, was ? { ...was, ...step, end: step.end ?? was.end, failed: step.failed || was.failed || undefined } : step);
  }
  const steps = [...byN.values()].sort((a, b) => a.n - b.n).slice(-INBOX_RUN_STEPS_KEPT);
  const ended = next.ended_at ?? held.ended_at;
  return {
    ...next,
    count: Math.max(held.count, next.count),
    heard_at: Math.max(held.heard_at, next.heard_at),
    steps,
    ...(ended !== undefined ? { ended_at: ended } : {}),
  };
}

export const runSteps = {
  take(next: InboxRunSteps): void {
    const merged = mergeRunSteps(turns.get(next.launch_id), next);
    if (merged === turns.get(next.launch_id)) return;
    turns.set(next.launch_id, merged);
    tell();
  },
  get(launchId: string): InboxRunSteps | null {
    return turns.get(launchId) ?? null;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  clear(): void {
    turns.clear();
    read.clear();
    ahead = null;
    tell();
  },
};

// The steps' times are the Inbox's and a phone's clock may be off: the least gap seen between a frame's
// arrival and its `heard_at` is the clocks' difference.
let ahead: number | null = null;

export const inboxNow = (): number => Date.now() - (ahead ?? 0);

export function takeRunStepsFrame(data: string, arrived = Date.now()): void {
  try {
    const steps = readInboxRunSteps(JSON.parse(data));
    if (!steps) return;
    ahead = Math.min(ahead ?? Infinity, arrived - steps.heard_at);
    runSteps.take(steps);
  } catch {
  }
}

function readSteps(launchId: string): void {
  read.add(launchId);
  void apiGet<{ steps: InboxRunSteps | null }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`))
    .then((answer) => {
      const steps = readInboxRunSteps(answer.steps);
      if (steps) runSteps.take(steps);
    })
    .catch(() => read.delete(launchId));
}

// Frames sent while the stream was away are lost: read again.
export function runStepsReconnected(): void {
  for (const launchId of [...read]) readSteps(launchId);
}

export function useRunSteps(launchId: string | null, machine: string | null): InboxRunSteps | null {
  const value = useSyncExternalStore(runSteps.subscribe, () => (launchId ? runSteps.get(launchId) : null), () => null);
  useEffect(() => {
    if (!launchId || machine || read.has(launchId)) return;
    readSteps(launchId);
  }, [launchId, machine]);
  return value;
}
