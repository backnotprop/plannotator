import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { namesList } from '@plannotator/ui/components/inbox-thread/reply';
import { HostMark, Icon } from '../icons';
import { whenTime } from '../format';
import type { TagOption } from '../tags';
import { isNewAgent, type NewAgent } from '../thread/newAgents';
import { RunLine } from './RunLine';

/** Under the box: what Send starts. "Starts Claude Code and Codex in ledger when you send". */
export function StartNote({ tagged }: { tagged: readonly TagOption[] }) {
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

/** Under a sent reply: each agent it started. Its start and a start that failed read as any launch's run line. */
export function StartedLines({ starts, machine, machineName, onChanged }: { starts: readonly InboxMessageWire[]; machine: string | null; machineName: string | null; onChanged: () => void }) {
  return (
    <ul className="ib-tg-dl" data-started-lines="">
      {starts.map((message) => {
        const run = message.start_run;
        if (run && !message.delivery && run.state !== 'working') {
          return (
            <li key={message.id} className="ib-tg-started" data-started-line={run.state}>
              <RunLine run={run} canOpen={false} machine={machine} machineName={machineName} onChanged={onChanged} />
            </li>
          );
        }
        const name = message.started_with!.label.replace(/^New /, '');
        return (
          <li key={message.id} data-started-line={message.delivery ? 'delivered' : 'started'} data-delivery={message.delivery ? 'delivered' : 'queued'}>
            <HostMark host={message.to?.host} agent={message.to?.session} />
            <span className="ib-dl-text">{message.delivery ? `Started ${name}, ${whenTime(message.delivery.at)}` : `${name} started; it gets this next`}</span>
          </li>
        );
      })}
    </ul>
  );
}
