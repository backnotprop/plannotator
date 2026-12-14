/**
 * The steps of each launched agent's turn, for the rolling lines under "<agent> is working" (RunSteps.tsx).
 *
 * What it costs: a line on screen reads its launch's steps once (GET /api/inbox/launch/<id>/steps). After that the
 * Inbox's event stream sends `event: run-steps` while the agent works, at most four a second per launch, each with
 * the newest few steps; they are merged here, so nothing polls. Steps are never stored: an Inbox restart forgets them,
 * and a launch on a linked computer shows its line without steps.
 */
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

/** The newer of what the window holds and what just came: a later turn replaces it, the same turn adds to it. */
export function mergeRunSteps(held: InboxRunSteps | undefined, next: InboxRunSteps): InboxRunSteps {
  if (!held || next.turn_at > held.turn_at) return next;
  if (next.turn_at < held.turn_at) return held;
  const byN = new Map(held.steps.map((step) => [step.n, step]));
  for (const step of next.steps) byN.set(step.n, step);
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
  /** Tests: forget everything. */
  clear(): void {
    turns.clear();
    read.clear();
    ahead = null;
    tell();
  },
};

/**
 * How far this window's clock runs ahead of the Inbox's (ms): the steps' times are the Inbox's, and a phone's clock may
 * be off. A frame leaves the Inbox within a quarter second of its `heard_at`, so the least gap seen between a frame's
 * arrival and its `heard_at` is the clocks' difference (and a little travel). Zero before the first frame.
 */
let ahead: number | null = null;

/** Now on the Inbox's clock: what the steps' times are measured against. */
export const inboxNow = (): number => Date.now() - (ahead ?? 0);

/** `event: run-steps`: the frame's data into the store; a frame that is not usable is skipped. */
export function takeRunStepsFrame(data: string, arrived = Date.now()): void {
  try {
    const steps = readInboxRunSteps(JSON.parse(data));
    if (!steps) return;
    ahead = Math.min(ahead ?? Infinity, arrived - steps.heard_at);
    runSteps.take(steps);
  } catch {
  }
}

/** Reads a launch's steps from the Inbox (`GET /api/inbox/launch/:id/steps`) into the store. */
function readSteps(launchId: string): void {
  read.add(launchId);
  void apiGet<{ steps: InboxRunSteps | null }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`))
    .then((answer) => {
      const steps = readInboxRunSteps(answer.steps);
      if (steps) runSteps.take(steps);
    })
    .catch(() => read.delete(launchId));
}

/** The event stream connected again: frames sent while it was away are lost, so each launch read before is read again. */
export function runStepsReconnected(): void {
  for (const launchId of [...read]) readSteps(launchId);
}

/** A launch's steps as the window holds them; reads them once when a line first shows them. Null: none yet. */
export function useRunSteps(launchId: string | null, machine: string | null): InboxRunSteps | null {
  const value = useSyncExternalStore(runSteps.subscribe, () => (launchId ? runSteps.get(launchId) : null), () => null);
  useEffect(() => {
    // A linked computer's launch: its frames don't reach this window, so it shows the line without steps.
    if (!launchId || machine || read.has(launchId)) return;
    readSteps(launchId);
  }, [launchId, machine]);
  return value;
}
