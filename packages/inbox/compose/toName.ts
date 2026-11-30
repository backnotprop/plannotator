/**
 * To's spoken name (its button's aria-label): who the message goes to now, then what a press does. A new session's
 * button is the arrow beside its name field (StartName.tsx), which has its own name.
 */
import { hostLabel, type ComposeTarget } from './model';

export function composeToName(to: { target: ComposeTarget | null; machine: string | null; start: { name: string } | null; ended: { host: string } | null; loading: boolean }): string {
  const { target, machine, start, ended } = to;
  if (target) return `To: ${hostLabel(target.host, target.runtime)}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${machine ? `, on ${machine}` : ''}. Change`;
  if (start) return `To: a new ${start.name} session. Change`;
  if (ended) return `To: ${hostLabel(ended.host)}, ended. Pick a session`;
  return to.loading ? 'To: looking for live agents' : 'To: choose an agent';
}
