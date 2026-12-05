/**
 * The words the window shows when a coordinator's own session is not running and urgent news waits that the Inbox
 * could not wake it for (docs/agent-guides/inbox-coordinator.md, packages/shared/inbox/coordinator-wake.ts). DRAFT:
 * awaiting the owner's approval (2026-12-05). The button reuses the run line's "Try again" for a start that failed.
 */

/** The sidebar entry's status, beside its warning icon. */
export const COORDINATOR_NOT_RUNNING_NAV = 'Not running';
/** The first sentence of the line at the top of its chat. */
export const COORDINATOR_NOT_RUNNING = "This coordinator isn't running, so nothing is watching its threads.";
/** The button that starts its session again (the run line's "Try again" when its start failed). */
export const COORDINATOR_RESTART = 'Restart';

/** How many held threads (and due reminders) need it: "2 threads need it." / "A reminder it set is due." */
export function coordinatorNotRunningNeeds(threads: number, reminders: number): string {
  const parts: string[] = [];
  if (threads > 0) parts.push(threads === 1 ? '1 thread needs it.' : `${threads} threads need it.`);
  if (reminders > 0) parts.push(reminders === 1 ? 'A reminder it set is due.' : `${reminders} reminders it set are due.`);
  return parts.join(' ');
}
