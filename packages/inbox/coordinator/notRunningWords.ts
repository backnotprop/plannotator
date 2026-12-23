/**
 * The words the window shows when a coordinator's own session is not running and urgent news waits that the Inbox
 * could not wake it for (docs/agent-guides/inbox-coordinator.md, packages/shared/inbox/coordinator-wake.ts). DRAFT:
 * awaiting the owner's approval (2026-12-05). What went wrong with a start (its cause, Try again, an agent that is
 * gone) is the run line's under the chat, never said twice here.
 */

/** The sidebar entry's status: the Tip and accessible name of its warning icon. */
export const COORDINATOR_NOT_RUNNING_NAV = 'Not running';
/** The first sentence of the line at the top of its chat. */
export const COORDINATOR_NOT_RUNNING = "This coordinator isn't running.";
/**
 * After the first sentence, for a coordinator whose agent the Inbox did not launch (a session already running, an
 * agent's own thread) and that ended: the Inbox cannot start it, the person can. DRAFT, awaiting the owner (2026-12-11).
 */
export const COORDINATOR_AGENT_ENDED = 'Its agent ended. Start that session again and it carries on here.';
/** The button that starts its session again, where the run line offers nothing (the person's Stop, a note not taken, it kept ending). */
export const COORDINATOR_RESTART = 'Restart';

/** How many held threads (and due reminders) need it: "2 threads need it." / "A reminder it set is due." */
export function coordinatorNotRunningNeeds(threads: number, reminders: number): string {
  const parts: string[] = [];
  if (threads > 0) parts.push(threads === 1 ? '1 thread needs it.' : `${threads} threads need it.`);
  if (reminders > 0) parts.push(reminders === 1 ? 'A reminder it set is due.' : `${reminders} reminders it set are due.`);
  return parts.join(' ');
}
