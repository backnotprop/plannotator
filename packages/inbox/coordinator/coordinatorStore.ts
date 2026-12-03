/**
 * The `coordinator` switch's record in the window (docs/agent-guides/inbox-coordinator.md). Read from
 * `GET /api/inbox/coordinators` when something first draws it, and again on each `event: coordinators` or
 * `capabilities` frame. The route answers 404 while the switch is off (and through a device door): then `on` is false
 * and nothing coordinator-shaped draws. Writes are the person's (the window's routes); each answer replaces its
 * coordinator here at once.
 */
import { useSyncExternalStore } from 'react';
import type { InboxCoordinator, InboxCoordinatorSettings, InboxCoordinatorsWire } from '../../shared/inbox/coordinator-types';
import { get, post } from '../api';
import { InboxApiError } from '../apiError';
import { inboxUrl } from '../inboxUrl';
import { coordinatorEvents } from './coordinatorEvents';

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
      publish(true, wire.coordinators);
    } catch (error) {
      // Off (404), or not this computer's window (403): nothing draws. Any other failure keeps what was read.
      if (error instanceof InboxApiError && (error.status === 404 || error.status === 403)) publish(false, []);
    } finally {
      reading = null;
      if (again) {
        again = false;
        void readCoordinators();
      }
    }
  })();
  return reading;
}

coordinatorEvents.subscribe(() => {
  if (started) void readCoordinators();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    void readCoordinators();
  }
  return () => listeners.delete(listener);
}

export function useCoordinators(): CoordinatorsState {
  return useSyncExternalStore(subscribe, () => state, () => OFF);
}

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
};

/** Tests only: the record as a read would leave it, without a read. */
export function setCoordinatorsForTest(on: boolean, list: InboxCoordinator[]): void {
  started = true;
  publish(on, list);
}
