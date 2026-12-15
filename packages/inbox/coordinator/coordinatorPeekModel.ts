/**
 * What a Threads row's drop-down shows (docs/agent-guides/inbox-coordinator.md; the owner, 2026-12-14: "Its checklist
 * and any open question only"): its steps still to do, from the thread's own lists (`GET threads/:id/steps`), read
 * when it opens. Its open questions come from the worker's thread (CoordinatorWorker.tsx `WorkerHistory`). Pure: no
 * DOM, no fetch.
 */
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { shownStepLists } from '../steps/model';

const STEP_ORDER = ['doing', 'waiting', 'todo'] as const;

/** The steps still to do, from the newest list (the one the row's count reads): doing, then waiting, then todo. Done and dropped ones are not drawn. */
export function peekSteps(lists: readonly InboxStepsWire[]): { steps: InboxStep[]; presence: InboxStepsWire['presence'] | null } {
  const list = shownStepLists(lists)[0];
  if (!list) return { steps: [], presence: null };
  return { steps: STEP_ORDER.flatMap((status) => list.steps.filter((step) => step.status === status)), presence: list.presence };
}
