import type { CoordinatorLine } from './useCoordinatorLines';

/** In the open details and the row’s accessible name: why it waits or is stuck, when its status line does not say it. */
export function reasonOf(line: CoordinatorLine): string | null {
  const why = line.place.group === 'needs_you' || line.place.group === 'stuck' ? line.place.why : null;
  return why !== (line.entry.status_line?.text ?? null) ? why : null;
}
