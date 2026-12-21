import { inboxMarkHost } from '@plannotator/core/agents';
import { launchInnerWords } from '@plannotator/core/inbox-launch-choice';
import { inboxRunsInWords, type InboxAgent, type InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { GridAgentCloud } from '../../shared/inbox/grid';
import { whenTime } from '../format';
import { awayLine, isAway, type MachinesModel } from '../machines';
import { agentCloudOf, agentHostName, agentOwnName, agentStateWords, sessionModel } from './model';
import { placeLabel } from './places';
import { rexMarkWords, shownMarkOf } from './rexMark';

export interface AgentWho {
  host: string | null;
  name: string;
  label?: string | null;
  session?: string | null;
  key?: string;
  machine: string | null;
  computer?: string | null;
  away?: boolean;
  cloud?: GridAgentCloud;
  runsIn?: string;
  app?: string;
  project?: string | null;
}

export interface AgentCardFacts {
  mark: string | null;
  name: string;
  sub: string;
  state: string | null;
  tone: 'working' | 'waiting' | 'quiet' | 'away';
  rows: [string, string][];
}

const KEY_SPLIT = '\u0000';

function groupsOn(groups: readonly InboxAgentsGroup[], machine: string | null, self: string | null): readonly InboxAgentsGroup[] {
  const want = machine ?? self;
  const here = groups.filter((g) => (g.machine ?? self ?? null) === want);
  return here.length ? here : machine ? [] : groups.filter((g) => !g.machine);
}

export function findListedAgent(who: AgentWho, groups: readonly InboxAgentsGroup[] | null, self: string | null): InboxAgent | null {
  if (!groups) return null;
  if (who.key) {
    const at = who.key.indexOf(KEY_SPLIT);
    const machine = at > 0 ? who.key.slice(0, at) : who.machine;
    const id = at >= 0 ? who.key.slice(at + 1) : who.key;
    const found = groupsOn(groups, machine, self).flatMap((g) => g.agents).find((a) => a.id === id);
    if (found) return found;
  }
  const session = who.session;
  if (!session) return null;
  const all = groupsOn(groups, who.machine, self).flatMap((g) => [...g.agents, ...(g.past_cap ?? [])]);
  return all.find((a) => a.session === session) ?? all.find((a) => a.continues?.includes(session)) ?? null;
}

function kindOf(agent: InboxAgent | null, who: AgentWho): string {
  if (!agent) return agentHostName(who.app ?? who.host);
  const inner = launchInnerWords(agent.launch?.inner);
  const host = agentHostName(agent.host, agent.runtime);
  return inner ? `${agent.launch?.t3 ? 'T3 Code' : agent.launch?.orca ? 'Orca' : host} (${inner})` : host;
}

function runsWords(agent: InboxAgent | null, who: AgentWho, computerName: string | null): string | null {
  const cloud = agent ? agentCloudOf(agent) : (who.cloud ?? null);
  if (cloud === 'cloud') return 'In the cloud';
  if (cloud) return placeLabel(cloud);
  const app = agent?.runs_in && agent.runs_in.in !== 'cloud' ? inboxRunsInWords(agent.runs_in) : (who.runsIn ?? null);
  const computer = computerName ?? (agent ? 'this computer' : null);
  if (app) return computer ? `In ${app} on ${computer}` : `In ${app}`;
  return computer ? `On ${computer}` : null;
}

function stateOf(agent: InboxAgent, statusOn: boolean): { words: string; tone: AgentCardFacts['tone'] } {
  const mark = shownMarkOf(agent, statusOn);
  if (mark) return { words: rexMarkWords(mark), tone: mark.state === 'working' ? 'working' : mark.state === 'blocked' ? 'waiting' : 'quiet' };
  if (agent.launch?.run === 'stopped' || agent.launch?.run === 'failed') return { words: agent.launch.run === 'failed' ? 'Stopped on an error' : 'Stopped', tone: 'quiet' };
  const words = agentStateWords(agent);
  return { words, tone: agent.state === 'working' ? 'working' : agent.state === 'waiting' ? 'waiting' : 'quiet' };
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function agentCardFacts(who: AgentWho, agent: InboxAgent | null, machines: MachinesModel | null, statusOn = false, now: Date = new Date()): AgentCardFacts {
  const machine = (who.machine && machines?.linked.find((m) => m.id === who.machine)) || null;
  const name = (agent && agentOwnName(agent)) || who.label?.trim() || (agent ? agentHostName(agent.host, agent.runtime) : who.name);
  const kind = kindOf(agent, who);
  const project = agent?.project?.name ?? who.project ?? null;
  const sub = [kind !== name ? kind : null, project !== name ? project : null].filter(Boolean).join(' · ');
  const computer = machine?.name ?? who.computer ?? null;
  const away = machine ? (isAway(machine) ? awayLine(machine, now) : null) : who.away && computer ? `${computer} is asleep` : null;
  const state = away ? { words: away, tone: 'away' as const } : agent ? stateOf(agent, statusOn) : null;
  const rows: [string, string][] = [];
  const model = sessionModel(agent);
  if (model) rows.push(['Model', model]);
  if (agent?.live && agent.effort) rows.push(['Thinking', capital(agent.effort)]);
  const runs = runsWords(agent, who, computer);
  if (runs) rows.push(['Runs', runs]);
  if (agent?.started_at) rows.push(['Started', whenTime(agent.started_at, now)]);
  return { mark: agent ? (inboxMarkHost(agent.host, agent.runtime) ?? agent.host) : (who.app ?? who.host), name, sub, state: state?.words ?? null, tone: state?.tone ?? 'quiet', rows };
}

export function alsoWords(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const words = [...counts].map(([name, n]) => (n > 1 ? `${n} ${name}` : name));
  return `Also ${words.length < 2 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`}`;
}
