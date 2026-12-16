import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { cleanInline, replyWords } from '@plannotator/core/inbox-folding';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { whenTime } from '../format';
import { GoalResult, GoalPictures } from './GoalResult';

function goalWords(message: InboxMessageWire) {
  if (message.author.kind === 'person') return message.own_words ?? replyWords(withoutInboxActionsSection(message.body));
  return cleanInline(message.body.replace(/^:::(?:question[\w-]*|action)\b[^\n]*\n[\s\S]*?^:::[ \t]*$/gm, '').trim()).trim();
}

interface Props {
  goal: InboxCoordinatorAsk;
  chat: InboxThread;
  jump: (message: string) => void;
}

/**
 * What the person asked for and what was done, with its pictures, and nothing else (the person, 2026-12-15: "you asked
 * for this, here's what was done"; "I don't need to see the conversation and all that").
 */
export function GoalPage({ goal, chat, jump }: Props) {
  const asked = chat.messages.find(m => m.id === goal.message_id);
  const words = asked && goalWords(asked);
  const person = asked?.author.kind === 'person';
  return <div className="ib-goal" data-goal={goal.key}>
    <div className="ib-goal-page">
      <h2>{goal.name}</h2>
      <div className="ib-goal-state" data-state={goal.state}>{{ complete: 'Done', open: 'Open', 'in-progress': 'In progress' }[goal.state]}</div>
      {goal.result && <GoalResult result={goal.result} messages={chat.messages} previous={goal.state !== 'complete'} />}
      {asked ? <div className="ib-goal-turn" data-person={person || undefined}>
        <div><strong>{person ? 'You' : 'Coordinator'}</strong> <small>{whenTime(asked.created_at)}</small>
          <button className="ib-goal-link" data-goal-source={asked.id} onClick={() => jump(asked.id)}>Chat ↗</button></div>
        {words && <p dir="auto">{words}</p>}
        <GoalPictures message={asked} exclude={goal.result?.media} />
      </div> : <button className="ib-goal-link" onClick={() => jump(goal.message_id)}>Original message ↗</button>}
    </div>
  </div>;
}
