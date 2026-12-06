/**
 * The `coordinator` switch's record in the window (docs/agent-guides/inbox-coordinator.md). Only while the switch is
 * on (`setCoordinatorSwitch`, from the settings): read from `GET /api/inbox/coordinators` when something first draws
 * it, again when the switch turns on, and on each `event: coordinators`. Off, nothing is requested. The route's 404
 * (off on the server) or 403 (a device door) still leave `on` false, and nothing coordinator-shaped draws. Writes are the person's (the window's routes); each answer replaces its
 * coordinator here at once.
 */
import { useSyncExternalStore } from 'react';
import type { InboxCoordinator, InboxCoordinatorSettings, InboxCoordinatorsWire } from '../../shared/inbox/coordinator-types';
import { get, post } from '../api';
import { InboxApiError } from '../apiError';
import { inboxUrl } from '../inboxUrl';
import { coordinatorEvents } from './coordinatorEvents';
// Type only: the clear rules load with the presence (PresenceLines.tsx hands them in), never with the window.
import type { clearedKey, withCleared } from '../../shared/inbox/coordinator-cleared';

/** The clear rules (coordinator-cleared.ts), from the lazy part that draws the lines. */
export interface ClearRules {
  withCleared: typeof withCleared;
  clearedKey: typeof clearedKey;
}

export interface CoordinatorsState {
  on: boolean;
  /** Every coordinator not ended, oldest first. */
  live: readonly InboxCoordinator[];
}

const OFF: CoordinatorsState = { on: false, live: [] };
let state: CoordinatorsState = OFF;
let all: InboxCoordinator[] = [];
const listeners = new Set<() => void>();
let started = false;
let reading: Promise<void> | null = null;
let again = false;

function publish(on: boolean, list: InboxCoordinator[]) {
  all = list;
  state = on ? { on: true, live: list.filter((c) => !c.ended_at) } : OFF;
  for (const listener of listeners) listener();
}

/** Reads the record again; a read asked for while one runs runs once more after it. */
export function readCoordinators(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    try {
      const wire = await get<InboxCoordinatorsWire>(inboxUrl('/coordinators'));
      // Turned off while the read ran: it stays off.
      if (switchOn) publish(true, wire.coordinators);
    } catch (error) {
      // Off (404), or not this computer's window (403): nothing draws. Any other failure keeps what was read.
      if (error instanceof InboxApiError && (error.status === 404 || error.status === 403)) publish(false, []);
    } finally {
      reading = null;
      if (again) {
        again = false;
        if (switchOn) void readCoordinators();
      }
    }
  })();
  return reading;
}

/**
 * Whether the switch is on, from the window's settings (`experimental.coordinator.on`, its Settings row; an older Inbox sent it only while on: the
 * settings answer and the `capabilities` frame). Off, nothing is asked: no read, no timer, the record is empty.
 */
let switchOn = false;
export function setCoordinatorSwitch(on: boolean): void {
  if (on === switchOn) return;
  switchOn = on;
  if (!on) {
    started = false;
    publish(false, []);
  } else if (listeners.size > 0) {
    started = true;
    void readCoordinators();
  }
}

coordinatorEvents.subscribe(() => {
  if (switchOn && started) void readCoordinators();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (switchOn && !started) {
    started = true;
    void readCoordinators();
  }
  return () => listeners.delete(listener);
}

export function useCoordinators(): CoordinatorsState {
  return useSyncExternalStore(subscribe, () => state, () => OFF);
}

/**
 * Only whether the record is on (read and the switch on), for a reader that takes the record when it chooses
 * (`coordinatorsNow`): the Inbox list's folds, which change only with the list's own rows, never under the pointer
 * on a coordinator's event. It starts the read as `useCoordinators` does.
 */
export function useCoordinatorsOn(): boolean {
  return useSyncExternalStore(subscribe, () => state.on, () => false);
}

/** The record as it is now (no subscription: `useCoordinatorsOn`). */
export const coordinatorsNow = (): CoordinatorsState => state;

/** The coordinator, not ended, whose chat is this thread. */
export const coordinatorOfChat = (list: CoordinatorsState, threadId: string | null | undefined): InboxCoordinator | null =>
  (threadId && list.live.find((c) => c.thread_id === threadId)) || null;

async function write(path: string, body: Record<string, unknown>): Promise<InboxCoordinator> {
  const answer = await post<{ coordinator: InboxCoordinator }>(inboxUrl(path), body);
  const next = all.some((c) => c.id === answer.coordinator.id) ? all.map((c) => (c.id === answer.coordinator.id ? answer.coordinator : c)) : [...all, answer.coordinator];
  publish(true, next);
  return answer.coordinator;
}

/** The person's writes. Each throws the route's `InboxApiError` on a refusal. */
export const coordinatorWrites = {
  make: (threadId: string) => write('/coordinators', { thread_id: threadId }),
  end: (id: string) => write(`/coordinators/${id}/end`, {}),
  instructions: (id: string, text: string | null) => write(`/coordinators/${id}/instructions`, { instructions: text }),
  settings: (id: string, patch: Partial<InboxCoordinatorSettings>) => write(`/coordinators/${id}/settings`, { settings: patch }),
  decide: (id: string, threadId: string, questionId: string, decision: 'dismissed' | 'kept') => write(`/coordinators/${id}/flags`, { thread_id: threadId, question_id: questionId, decision }),
  clear: (id: string, lines: readonly string[], rules: ClearRules) => clearLines(id, lines, rules),
  /** Its own session not running: start it again (the answer carries its state after, so the warning goes). */
  restart: (id: string) => write(`/coordinators/${id}/restart`, {}),
};

/**
 * Summary lines the person cleared: gone from the screen at once, then written. Refused, only this press's clears go
 * (the lines that were not cleared before it): another press meanwhile, or a read that came, keeps what it brought; the
 * refusal is thrown for the caller's toast.
 */
async function clearLines(id: string, lines: readonly string[], rules: ClearRules): Promise<InboxCoordinator> {
  const swap = (fn: (c: InboxCoordinator) => InboxCoordinator) => {
    if (state.on) publish(true, all.map((c) => (c.id === id ? fn(c) : c)));
  };
  const had = new Set((all.find((c) => c.id === id)?.cleared ?? []).map((c) => rules.clearedKey(c.text)));
  const added = new Set(lines.map(rules.clearedKey).filter((key): key is string => !!key && !had.has(key)));
  swap((c) => ({ ...c, cleared: rules.withCleared(c.cleared, lines, new Date().toISOString(), c.summary) }));
  try {
    return await write(`/coordinators/${id}/clear`, { lines });
  } catch (error) {
    swap((c) => ({ ...c, cleared: (c.cleared ?? []).filter((x) => !added.has(rules.clearedKey(x.text) ?? '')) }));
    throw error;
  }
}

/** Tests only: the record as a read would leave it, without a read. */
export function setCoordinatorsForTest(on: boolean, list: InboxCoordinator[]): void {
  started = true;
  switchOn = on;
  publish(on, list);
}

/** Tests only: the store as a fresh window has it (switch off, nothing read). */
export function resetCoordinatorsForTest(): void {
  started = false;
  switchOn = false;
  reading = null;
  again = false;
  publish(false, []);
}
