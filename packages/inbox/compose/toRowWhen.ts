/**
 * What a live session's row in New message's To list says after its agent and project, the same in the computer's
 * list (ToPicker.tsx) and a phone's bottom sheet (PhoneToSheet.tsx), so the two never say different things about the
 * same agent: where it lives (a Rex pane, as Rex names it now), else "working" while it takes a turn, else when it
 * started. A list in parts (more than one machine) says Working or Idle at each row's end instead (`busyWord`), so
 * there it is the time. A cloud agent: nothing.
 */
import { whenTime } from '../format';
import { isCloudTarget } from './sessionNames';
import type { ComposeTarget } from './model';

export type ToRowWhen = { kind: 'place' | 'working' | 'started'; words: string } | null;

export function toRowWhen(target: Pick<ComposeTarget, 'busy' | 'started_at' | 'place' | 'host' | 'session'>, parts: boolean): ToRowWhen {
  if (target.place) return { kind: 'place', words: target.place.line };
  if (isCloudTarget(target)) return null;
  if (target.busy && !parts) return { kind: 'working', words: 'working' };
  return target.started_at ? { kind: 'started', words: whenTime(target.started_at) } : null;
}

/** The same in a row's name: ", ledger-2" / ", working" / ", started 4:00 AM" ("" for none). */
export function toRowWhenSpoken(when: ToRowWhen): string {
  if (!when) return '';
  return when.kind === 'started' ? `, started ${when.words}` : `, ${when.words}`;
}
