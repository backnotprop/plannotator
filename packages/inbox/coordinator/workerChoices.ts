import { inboxLaunchNotReadyWords } from '@plannotator/core/inbox-launch-ready';
import type { Computers } from './coordinatorComputers';
import type { WelcomeValue } from './welcomeValue';

type Computer = Computers[number];
type Connection = NonNullable<Computer['workers']>[number];
export type Picks = NonNullable<WelcomeValue['workers']>;
export type Worker = Picks[number] & {
  name: string;
  computer: string;
  problem?: { status: string; action: string; fix: string };
};

function problem(worker: Connection, computer: Computer): Worker['problem'] {
  const { name, code } = worker;
  const where = computer.name;
  if (computer.launchOff) {
    return { status: 'Starts disabled', action: 'Turn on', fix: `Turn on starting agents in Settings → Agents on ${where}.` };
  }
  if (worker.notStartable) {
    return { status: 'Can’t start', action: 'Details', fix: `The Inbox can’t start ${name} on ${where}. Start it there yourself or choose another agent.` };
  }
  if (!code) return;
  const words = inboxLaunchNotReadyWords({ agent: name, machine: where, overSsh: worker.over_ssh, code });
  switch (code) {
    case 'signed_out':
      return { status: 'Signed out', action: 'Sign in', fix: ((name === 'Codex' || name === 'Claude Code') && words.fix) || `Sign in to ${name} on ${where}.` };
    case 'too_old':
      return { status: 'Too old', action: 'Update', fix: words.fix! };
    case 'missing':
      return { status: 'Not installed', action: 'Install', fix: `Install ${name} on ${where}, then connect it to the Inbox.` };
    case 'plugin_off':
      return { status: 'Plugin off', action: 'Connect', fix: words.fix! };
    case 'tool_off':
      return { status: 'Tool off', action: 'Turn on', fix: `Enable the Plannotator Inbox tool for ${name} on ${where}.` };
    case 'unknown':
      return { status: 'Unavailable', action: 'Details', fix: `${words.line}. Check the connection in Settings → Agents.` };
  }
}

/** Each computer offers its own copy of a worker, even if the names are identical. */
export function workerChoices(computers: Computers, cloud: boolean): Worker[] {
  return computers.flatMap((computer) => (computer.away ? [] : computer.workers ?? [])
    .filter((worker) => worker.agent !== 'conductor' && (!worker.boatOnly || cloud))
    .map((worker) => ({
      agent: worker.agent,
      machine: computer.machine,
      name: worker.name,
      computer: computer.name,
      problem: problem(worker, computer),
    })));
}

export function workerKey({ agent, machine }: Picks[number]): string {
  return `${machine}/${agent}`;
}

const choice = ({ machine, agent }: Worker) => ({ machine, agent });

/** Keep saved choices on sleeping computers when changing one of the visible rows. */
export function pickedWorkers(ready: Worker[], workers?: Picks) {
  const picked = workers ?? ready.map(choice);
  const keys = new Set(picked.map(workerKey));
  const has = (worker: Worker) => keys.has(workerKey(worker));
  const count = ready.filter(has).length;
  return {
    has,
    count,
    all: ready.length > 0 && count === ready.length,
    toggle: (worker: Worker) => has(worker)
      ? picked.filter((item) => workerKey(item) !== workerKey(worker))
      : [...picked, choice(worker)],
    selectAll: () => [...picked, ...ready.filter((worker) => !has(worker)).map(choice)],
  };
}
