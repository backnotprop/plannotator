import type { GridAgentCloud } from '../../shared/inbox/grid';
import type { CoordinatorLine } from './useCoordinatorLines';

export interface MachinePlace {
  key: string;
  name: string;
  cloud?: GridAgentCloud;
  offline: boolean;
  threads: Set<string>;
  agents: Set<string>;
  needs: Set<string>;
}

const serviceNames = { boat: 'boat', conductor: 'Conductor', cloud: 'Cloud' };
const order = (place: MachinePlace) => place.cloud ? 2 : place.key === 'local' ? 0 : 1;

/** Count an agent once even when several of its threads ask for attention. Keep all those rows for the drill-down. */
export function machinePlaces(lines: readonly CoordinatorLine[]): MachinePlace[] {
  const places = new Map<string, MachinePlace>();
  for (const { id, thread, place, machine, machineId, machineAway } of lines) {
    const { agent, agentState, agentLive, session_ended } = thread;
    if (!agent || session_ended || agentState === 'ended' || place.group === 'done' || place.group === 'merged') continue;
    if (!agentLive && agentState !== 'working' && agentState !== 'idle') continue;

    // The Conductor desktop app stays on its computer. Only a cloud move changes the place.
    const cloud = agent.cloud;
    const key = cloud ?? (machineId || machine ? `machine:${machineId ?? machine}` : 'local');
    let node = places.get(key);
    if (!node) {
      const name = cloud ? serviceNames[cloud] : machine ?? (machineId ? 'Another computer' : 'This computer');
      node = { key, name, cloud, offline: !cloud && !!machineAway, threads: new Set(), agents: new Set(), needs: new Set() };
      places.set(key, node);
    }
    node.threads.add(id);
    node.agents.add(agent.key);
    if (place.group === 'needs_you') node.needs.add(agent.key);
  }
  return [...places.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
