/**
 * The words of a coordinator's presence (docs/agent-guides/inbox-coordinator.md), written by the Inbox from what it
 * counts, never by the coordinator: the greeting from how many of its threads need the person and how many are stuck,
 * and its state from its last pass (packages/shared/inbox/coordinator-fields.ts `coordinatorPassState`). Pure.
 */
import { gridRounded } from '../../shared/inbox/grid';
import type { coordinatorPassState } from '../../shared/inbox/coordinator-fields';

/** "2 things need you, and 1 is stuck.", "1 thing needs you.", "Nothing needs you, but 2 threads are stuck.", "Nothing needs you." */
export function presenceGreeting(needs: number, stuck: number): string {
  const you = needs === 1 ? '1 thing needs you' : `${needs} things need you`;
  if (needs > 0 && stuck > 0) return `${you}, and ${stuck} ${stuck === 1 ? 'is' : 'are'} stuck.`;
  if (needs > 0) return `${you}.`;
  if (stuck > 0) return `Nothing needs you, but ${stuck === 1 ? '1 thread is' : `${stuck} threads are`} stuck.`;
  return 'Nothing needs you.';
}

/** "checking 13 threads" while a pass runs; "up to date 4 min ago" (or "just now") once one ended. */
export function presenceStateWords(state: NonNullable<ReturnType<typeof coordinatorPassState>>, now: number): string {
  if (state.kind === 'checking') return `checking ${state.threads} ${state.threads === 1 ? 'thread' : 'threads'}`;
  const since = now - state.at;
  return since < 60_000 ? 'up to date just now' : `up to date ${gridRounded(since)} ago`;
}
