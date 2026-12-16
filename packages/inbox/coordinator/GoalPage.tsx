import { useEffect, useMemo, useRef } from 'react';
import { forgePullRefText, forgePullUrl } from '@plannotator/core/forge-ref-card';
import { inboxThreadPullRefOfKey } from '@plannotator/core/inbox-types';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { statusLineOf } from '../../shared/inbox/coordinator';
import { titleOf } from '../components/rowParts';
import { pickWords } from '../components/ReplacedQuestion';
import { useInboxQueryClient } from '../data/client';
import { useHeldThread, putThread, readThread } from '../data/queries/thread';
import { whenTime } from '../format';
import { Icon } from '../icons';
import { inboxMessageImageUrl } from '../images';
import type { WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { useAskDetails } from './askDetails';
import { GoalReply } from './GoalReply';
import { GoalRelease } from './GoalRelease';
import { GoalPicture, GoalResult, GoalPictures } from './GoalResult';
import { goalHistory, goalWords } from './goalHistory';

type Jump = (message: string) => void;
type Open = (target: WorkerTarget) => void;

function Decisions({ messages, jump }: { messages: readonly InboxMessageWire[]; jump: Jump }) {
  return messages.flatMap(message => (message.questions ?? []).map(q => {
    if (q.action_result?.staged || (!q.sent_reply_id && !q.action_result && !q.answered_in_reply)) return null;
    const result = q.action_result;
    const answer = result ? { done: 'Done', cant: 'Couldn’t do it', skip: 'Skipped' }[result.outcome]
      : q.answer ? pickWords(q.answer) : 'Answered in chat';
    return <div className="ib-goal-choice" key={message.id + '/' + q.key}>
      <button className="ib-goal-link" onClick={() => jump(message.id)}>{q.prompt} ↗</button>
      <div className="ib-goal-options">{q.choices.map(choice =>
        <div key={choice.label} data-picked={q.answer?.selected.includes(choice.label) || undefined}>
          {choice.label}
          {choice.image && <GoalPicture src={inboxMessageImageUrl(message.id, choice.image.src)} alt={choice.image.alt || choice.label} />}
        </div>)}</div>
      <button className="ib-goal-link" onClick={() => jump(q.sent_reply_id ?? q.answered_in_reply?.reply_id ?? result?.message_id ?? message.id)}>{answer} ↗</button>
      {(result?.note || q.answer?.note) && <p>{result?.note || q.answer?.note}</p>}
    </div>;
  }));
}

function WorkerDecisions({ id, open, active }: { id: string; open: Open; active: boolean }) {
  const held = useHeldThread(active ? id : null);
  return held && <Decisions messages={held.thread.messages} jump={messageId => open({ id, messageId })} />;
}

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
  const jump = (messageId: string) => open({ id: line.id, messageId });
  const pulls = line.row.pulls;
  const messages = held?.thread.messages ?? [];
  return <div className="ib-goal-worker">
    <button className="ib-goal-link" onClick={() => open({ id: line.id })}>{titleOf(line.row)} ↗</button>
    {shared && <small>Shared with other goals</small>}
    {statusLineOf(line.entry) && <p>{statusLineOf(line.entry)!.text}</p>}
    {(pulls?.items ?? (pulls ? [pulls.headline] : [])).map(p => {
      const ref = inboxThreadPullRefOfKey(p.key, '');
      return ref && <a className="ib-goal-link" key={p.key} href={forgePullUrl(ref)} target="_blank" rel="noreferrer">{forgePullRefText(ref)} · {p.state}</a>;
    })}
    <Files messages={messages} jump={jump} />
    {shared && <Decisions messages={messages} jump={jump} />}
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

export function GoalPage({ coordinator, goal, chat, lines, active, jump, open }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const { text } = useAskDetails(coordinator.id, goal, root);
  const history = useMemo(() => goalHistory(chat.messages, goal.message_id, goal.key), [chat.messages, goal.message_id, goal.key]);
  const turns = history.map(m => ({ message: m, words: goalWords(m) }));
  const shared = coordinator.asks?.some(g => g.key !== goal.key && g.message_id === goal.message_id);
  const workers = goal.threads ?? [];
  const sharedWorker = (id: string) => !!coordinator.asks?.some(g => g.key !== goal.key && g.threads?.includes(id));
  const source = turns.find(t => t.message.id === goal.message_id);
  const hasWork = workers.length > 0 || history.some(m => m.attachments?.length);
  return <div className="ib-goal-shell" data-goal={goal.key}>
    <div className="ib-goal" ref={root}>
      <div className="ib-goal-page">
        <h2>{goal.name}</h2>
        <div className="ib-goal-state" data-state={goal.state}>{goal.paused && goal.state !== 'complete' ? `Paused: ${goal.paused.why}` : { complete: 'Done', open: 'Open', 'in-progress': 'In progress' }[goal.state]}</div>
        {goal.result && <GoalResult result={goal.result} messages={chat.messages} previous={goal.state !== 'complete'} />}
        {workers.map(id => {
          const pulls = lines.byId.get(id)?.row.pulls;
          return pulls && <GoalRelease key={id} id={id} summary={pulls} active={active} />;
        })}
        {text && <details><summary>Goal details <Icon name="chevR" size={12} /></summary><p>{text}</p></details>}
        <h3>Conversation</h3>
        {shared && <small>Other goals started in this message too.</small>}
        {!source && <button className="ib-goal-link" onClick={() => jump(goal.message_id)}>Original message ↗</button>}
        {turns.map(({ message: m, words }) => {
          const person = m.author.kind === 'person';
          if (!words && m !== source?.message && !m.attachments?.length && !m.inline_images?.length) return null;
          return <div key={m.id} className="ib-goal-turn" data-person={person || undefined}>
            <div><strong>{person ? 'You' : 'Coordinator'}</strong> <small>{whenTime(m.created_at)}</small>
              <button className="ib-goal-link" data-goal-source={m.id} onClick={() => jump(m.id)}>Chat ↗</button></div>
            {words && <p dir="auto">{words}</p>}
            <GoalPictures message={m} exclude={goal.result?.media} />
          </div>;
        })}
        <div className="ib-goal-decisions"><h3>What you decided</h3><Decisions messages={history} jump={jump} />
          {workers.map(id => !sharedWorker(id) && lines.byId.has(id) && <WorkerDecisions key={id} id={id} open={open} active={active} />)}
        </div>
        {hasWork && <details className="ib-goal-work">
          <summary>
            The work {workers.length > 0 && <small>· {workers.length} {workers.length === 1 ? 'thread' : 'threads'}</small>}
            <Icon name="chevR" size={12} />
          </summary>
          <Files messages={history} jump={jump} />
          {workers.map(id => {
            const line = lines.byId.get(id);
            return line ? <Worker key={id} line={line} active={active} open={open} shared={sharedWorker(id)} /> : <small key={id}>Thread unavailable</small>;
          })}
        </details>}
      </div>
    </div>
    <GoalReply chat={chat} goal={goal} />
  </div>;
}
