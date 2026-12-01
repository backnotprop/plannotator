/**
 * To's spoken name (its button's aria-label): who the message goes to now, then what a press does. A new session's
 * button is the arrow beside its name field (StartName.tsx), which has its own name. Swarm's button for several agents
 * (swarm/useSwarmPicks.tsx) says each agent with the same words, so two sessions of one agent stay apart.
 */
import { hostLabel, type ComposeTarget } from './model';

/** A running session: "<agent>, <title>, in <project>, on <machine>" (the title and the machine only when there are). */
export const toSessionWords = (target: ComposeTarget, machineName: string | null): string =>
  `${hostLabel(target.host, target.runtime)}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${machineName ? `, on ${machineName}` : ''}`;

/** A session To starts at Send. */
export const toStartWords = (name: string): string => `a new ${name} session`;

export function composeToName(to: { target: ComposeTarget | null; machine: string | null; start: { name: string } | null; ended: { host: string } | null; loading: boolean }): string {
  const { target, machine, start, ended } = to;
  if (target) return `To: ${toSessionWords(target, machine)}. Change`;
  if (start) return `To: ${toStartWords(start.name)}. Change`;
  if (ended) return `To: ${hostLabel(ended.host)}, ended. Pick a session`;
  return to.loading ? 'To: looking for live agents' : 'To: choose an agent';
}
