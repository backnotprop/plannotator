/**
 * The head over a message's question cards drawn alone: its mark, who asked, when, and "Show in thread". The thread's
 * "Only the questions" (thread/QuestionsOnly.tsx) and a question passed up to a coordinator's chat (coordinator/PassedUp.tsx)
 * draw the same one.
 */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { fullTime, whenTime } from '../format';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { HeadMark } from '../parts/MessageHead';
import './questionsOnly.css';

export function QuestionGroupHead({ message, shown, onJump }: { message: InboxMessageWire; shown: string; onJump: () => void }) {
  return (
    <div className="ib-qo-head">
      <HeadMark message={message} />
      <b className="ib-qo-nm" dir="auto" data-qo-name="">
        {shown}
      </b>
      <Tip content={fullTime(message.created_at)}>
        <span className="ib-qo-tm">{whenTime(message.created_at)}</span>
      </Tip>
      <button type="button" className="ib-qo-jump" onClick={onJump} aria-label="Show in thread" data-qo-jump="">
        <span className="ib-qo-jump-w">Show in thread</span>
        <Icon name="arrowUpRight" size={13} />
      </button>
    </div>
  );
}
