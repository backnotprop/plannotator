import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { namesList } from '@plannotator/ui/components/inbox-thread/reply';
import { HostMark, Icon } from '../icons';
import { whenTime } from '../format';
import type { TagMode } from '../api';
import type { TagOption } from '../tags';
import type { SwarmAddLink } from '../swarm/MakeSwarm';
import { isNewAgent, type NewAgent } from '../thread/newAgents';
import { RunLine } from './RunLine';
import { TagModeNote } from './TagPicker';

/** Under the box: what Send does with the agents the words name, then the ones it starts. */
export function ReplyTagNote({ id, tagged, mode, onMode, focusField, swarm }: { id: string; tagged: readonly TagOption[]; mode: TagMode; onMode: (mode: TagMode) => void; focusField: () => void; swarm: SwarmAddLink | undefined }) {
  // The link pressed is gone once the line switches: focus goes back to the field, so Mod+Enter still sends.
  const switchTo = (next: TagMode) => {
    onMode(next);
    focusField();
  };
  return (
    <div id={id}>
      <TagModeNote tagged={tagged.filter((t) => !isNewAgent(t))} mode={mode} swarm={swarm} onMode={switchTo} />
      <StartNote tagged={tagged} />
    </div>
  );
}

/** Under the box: what Send starts. "Starts Claude Code and Codex in ledger when you send". */
function StartNote({ tagged }: { tagged: readonly TagOption[] }) {
  const starts = tagged.filter(isNewAgent);
  if (starts.length === 0) return null;
  const folders = new Map<string, NewAgent[]>();
  for (const one of starts) folders.set(one.start.folder.name, [...(folders.get(one.start.folder.name) ?? []), one]);
  const parts = [...folders].map(([folder, list]) => {
    const count = new Map<string, number>();
    for (const one of list) count.set(one.agent, (count.get(one.agent) ?? 0) + 1);
    return { folder, names: namesList([...count].map(([name, n]) => (n > 1 ? `${n} ${name}` : name))) };
  });
  return (
    <p className="ib-tg-mode" data-tag-starts="">
      <Icon name="plus" size={14} />
      <span aria-live="polite">
        Starts{' '}
        {parts.map(({ folder, names }, i) => (
          <span key={folder}>
            {i > 0 && ', '}
            <b>{names}</b> in <bdi>{folder}</bdi>
          </span>
        ))}{' '}
        {starts[0]!.start.asleep ? "when its computer is back" : 'when you send'}
      </span>
    </p>
  );
}

/** Under a sent reply (`of`): each agent it started, while it is the last message or one still waits. Its start and a start that failed read as any launch's run line. */
export function StartedLines({ of, starts: all, last, machine, machineName, onChanged }: { of: string; starts: ReadonlyMap<string, readonly InboxMessageWire[]>; last: boolean; machine: string | null; machineName: string | null; onChanged: () => void }) {
  const starts = all.get(of);
  if (!starts || !(last || starts.some((m) => !m.delivery))) return null;
  return (
    <ul className="ib-tg-dl" data-started-lines="">
      {starts.map((message) => {
        const run = message.start_run;
        const name = message.started_with!.label.replace(/^New /, '');
        const ending = !message.delivery && !!message.launch?.ending_at;
        if (run && !ending && !message.delivery && (run.state !== 'working' || message.launch?.stop_failed)) {
          return (
            <li key={message.id} className="ib-tg-started" data-started-line={run.state}>
              <RunLine run={run} agentName={name} canOpen={false} stoppable={message.launch?.stop_failed} machine={machine} machineName={machineName} onChanged={onChanged} />
            </li>
          );
        }
        const off = !message.delivery && !!message.launch?.deleted_at;
        return (
          <li key={message.id} data-started-line={message.delivery ? 'delivered' : 'started'} data-delivery={message.delivery ? 'delivered' : 'queued'}>
            <HostMark host={message.to?.host} agent={message.to?.session} />
            <span className="ib-dl-text">{message.delivery ? `Started ${name}, ${whenTime(message.delivery.at)}` : ending ? `Stopping ${name}…` : off ? `${name} was stopped before it got this` : `${name} started; it gets this next`}</span>
          </li>
        );
      })}
    </ul>
  );
}
