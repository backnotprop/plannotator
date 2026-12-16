import { useEffect, useMemo } from 'react';
import { forgePullRefText, forgePullUrl } from '@plannotator/core/forge-ref-card';
import { inboxThreadPullRefOfKey } from '@plannotator/core/inbox-types';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { statusLineOf } from '../../shared/inbox/coordinator';
import { titleOf } from '../components/rowParts';
import { useInboxQueryClient } from '../data/client';
import { useHeldThread, putThread, readThread } from '../data/queries/thread';
import { whenTime } from '../format';
import { Icon } from '../icons';
import type { WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { GoalResult, GoalPictures } from './GoalResult';
import { goalHistory, goalWords } from './goalHistory';

type Jump = (message: string) => void;
type Open = (target: WorkerTarget) => void;

function Files({ messages, jump }: { messages: readonly InboxMessageWire[]; jump: Jump }) {
  return messages.flatMap(m => (m.attachments ?? []).map(file =>
    <button className="ib-goal-link" key={file.id} onClick={() => jump(m.id)}>{file.name} ↗</button>));
}

/** Read only linked threads of the visible goal, through the same cache as the worker pane. */
function Worker({ line, active, open, shared }: { line: CoordinatorLine; active: boolean; open: Open; shared: boolean }) {
  const client = useInboxQueryClient();
  const held = useHeldThread(active ? line.id : null);
  useEffect(() => {
    if (!active || held) return;
    const controller = new AbortController();
    readThread(line.id, 10000, controller.signal).then(model => {
      if (!controller.signal.aborted) putThread(client, line.id, model);
    }, () => {});
    return () => controller.abort();
  }, [line.id, active, client, held]);
  const pulls = line.row.pulls;
  return <div className="ib-goal-worker">
    <button className="ib-goal-link" onClick={() => open({ id: line.id })}>{titleOf(line.row)} ↗</button>
    {shared && <small>Shared with other goals</small>}
    {statusLineOf(line.entry) && <p>{statusLineOf(line.entry)!.text}</p>}
    {(pulls?.items ?? (pulls ? [pulls.headline] : [])).map(p => {
      const ref = inboxThreadPullRefOfKey(p.key, '');
      return ref && <a className="ib-goal-link" key={p.key} href={forgePullUrl(ref)} target="_blank" rel="noreferrer">{forgePullRefText(ref)} · {p.state}</a>;
    })}
    <Files messages={held?.thread.messages ?? []} jump={messageId => open({ id: line.id, messageId })} />
  </div>;
}

interface Props {
  coordinator: InboxCoordinator;
  goal: InboxCoordinatorAsk;
  chat: InboxThread;
  lines: CoordinatorLines;
  active: boolean;
  jump: Jump;
  open: Open;
}

/**
 * What the person asked for, what was done, with its pictures, and the links to the work (the person, 2026-12-15: "you
 * asked for this, here's what was done"; "I don't need to see the conversation and all that"; "Goal pages should have
 * any relevant links").
 */
export function GoalPage({ coordinator, goal, chat, lines, active, jump, open }: Props) {
  const asked = chat.messages.find(m => m.id === goal.message_id);
  const words = asked && goalWords(asked);
  const person = asked?.author.kind === 'person';
  const history = useMemo(() => goalHistory(chat.messages, goal.message_id, goal.key), [chat.messages, goal.message_id, goal.key]);
  const workers = goal.threads ?? [];
  const hasWork = workers.length > 0 || history.some(m => m.attachments?.length);
  return <div className="ib-goal" data-goal={goal.key}>
    <div className="ib-goal-page">
      <h2>{goal.name}</h2>
      <div className="ib-goal-state" data-state={goal.state}>{goal.paused && goal.state !== 'complete' ? `Paused: ${goal.paused.why}` : { complete: 'Done', open: 'Open', 'in-progress': 'In progress' }[goal.state]}</div>
      {goal.result && <GoalResult result={goal.result} messages={chat.messages} previous={goal.state !== 'complete'} />}
      {asked ? <div className="ib-goal-turn" data-person={person || undefined}>
        <div><strong>{person ? 'You' : 'Coordinator'}</strong> <small>{whenTime(asked.created_at)}</small>
          <button className="ib-goal-link" data-goal-source={asked.id} onClick={() => jump(asked.id)}>Chat ↗</button></div>
        {words && <p dir="auto">{words}</p>}
        <GoalPictures message={asked} exclude={goal.result?.media} />
      </div> : <button className="ib-goal-link" onClick={() => jump(goal.message_id)}>Original message ↗</button>}
      {hasWork && <details className="ib-goal-work">
        <summary>
          The work {workers.length > 0 && <small>· {workers.length} {workers.length === 1 ? 'thread' : 'threads'}</small>}
          <Icon name="chevR" size={12} />
        </summary>
        <Files messages={history} jump={jump} />
        {workers.map(id => {
          const line = lines.byId.get(id);
          const shared = !!coordinator.asks?.some(g => g.key !== goal.key && g.threads?.includes(id));
          return line ? <Worker key={id} line={line} active={active} open={open} shared={shared} /> : <small key={id}>Thread unavailable</small>;
        })}
      </details>}
    </div>
  </div>;
}
