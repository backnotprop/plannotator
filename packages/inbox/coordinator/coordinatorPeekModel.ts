/**
 * What a Threads row's drop-down draws from the thread's checklist (docs/agent-guides/inbox-coordinator.md): the steps
 * still to do, from the thread's own lists (`GET threads/:id/steps`), read when it opens. Pure: no DOM, no fetch.
 * Beside them the drop-down shows only the thread's open questions and Open thread (the person's pick, 2026-12-14).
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
