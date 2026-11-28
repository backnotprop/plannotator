/**
 * To's spoken name in New message (its button's accessible name), and the words for one agent in it. Swarm's button
 * for several agents (swarm/useSwarmPicks.tsx) says each agent the same way, so two sessions of one agent stay apart.
 */
import { hostLabel, type ComposeTarget } from './model';

/** A running session: "<agent>, <title>, in <project>, on <machine>" (the title and the machine only when there are). */
export const toSessionWords = (target: ComposeTarget, machineName: string | null): string =>
  `${hostLabel(target.host, target.runtime)}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${machineName ? `, on ${machineName}` : ''}`;

/** A session To starts at Send. */
export const toStartWords = (name: string): string => `a new ${name} session`;

export function toNameOf(to: {
  target: ComposeTarget | null;
  targetMachineName: string | null;
  start: { name: string } | null;
  endedNote: { host: string } | null;
  loading: boolean;
}): string {
  if (to.target) return `To: ${toSessionWords(to.target, to.targetMachineName)}. Change`;
  if (to.start) return `To: ${toStartWords(to.start.name)}. Change`;
  if (to.endedNote) return `To: ${hostLabel(to.endedNote.host)}, ended. Pick a session`;
  return to.loading ? 'To: looking for live agents' : 'To: choose an agent';
}
