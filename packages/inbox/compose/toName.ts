/**
 * To's spoken name (its button's aria-label): who the message goes to now, then what a press does. A new session's
 * button is the arrow beside its name field (StartName.tsx), which has its own name. Swarm's button for several agents
 * (swarm/useSwarmPicks.tsx) says each agent with the same words, so two sessions of one agent stay apart.
 */
import { hostLabel, type ComposeTarget } from './model';
import { isCloudTarget } from './sessionNames';

/** A running session: "<agent>, <title>, in <project>, on <machine>" (the title and the machine only when there are). */
export const toSessionWords = (target: ComposeTarget, machineName: string | null): string =>
  `${hostLabel(target.host, target.runtime)}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${machineName ? `, on ${machineName}` : ''}`;

/**
 * A running session named first, as To draws it (sessionNames.tsx): "<name>, <agent> in <project>, on <machine>"; a
 * cloud agent "<name>, cloud agent". No name: `toSessionWords`. `apart` (sessionApart.ts) after the project: "in harbor, fix-a".
 */
export const toNamedWords = (target: ComposeTarget, name: string | null, machineName: string | null, apart?: string | null): string =>
  !name ? toSessionWords(target, machineName) : isCloudTarget(target) ? `${name}, cloud agent` : `${name}, ${hostLabel(target.host, target.runtime)} in ${target.project.name}${apart ? `, ${apart}` : ''}${machineName ? `, on ${machineName}` : ''}`;

/** A session To starts at Send. */
export const toStartWords = (name: string): string => `a new ${name} session`;

/** `name`: the session's name To shows (sessionNames.tsx), so what is said is what is seen. */
export function composeToName(to: { target: ComposeTarget | null; name?: string | null; apart?: string | null; machine: string | null; start: { name: string } | null; ended: { host: string } | null; loading: boolean }): string {
  const { target, machine, start, ended } = to;
  if (target) return `To: ${toNamedWords(target, to.name ?? null, machine, to.apart)}. Change`;
  if (start) return `To: ${toStartWords(start.name)}. Change`;
  if (ended) return `To: ${hostLabel(ended.host)}, ended. Pick a session`;
  return to.loading ? 'To: looking for live agents' : 'To: choose an agent';
}
