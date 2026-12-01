/**
 * A Nudge in its thread (Fallen behind): the Inbox's own note to the thread's agent, never a message from the person,
 * so one quiet line as a Tidy's is ("Nudge sent to Pi · 9:02 AM"), with the words the agent got under it.
 */
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { BEHIND_WORDS } from './behindWords';

export function NudgeNote({ agent, words, time, fullWhen }: { agent: string; words: string; time: string; fullWhen: string }) {
  return (
    <div className="ib-tidy-mark ib-fb-note" data-nudge-note="">
      <Icon name="brush" size={14} />
      <span>
        <span>
          {BEHIND_WORDS.sentTo(agent)}
          {' · '}
          <Tip content={fullWhen}>
            <span data-full-when="">{time}</span>
          </Tip>
        </span>
        <span className="ib-fb-note-words" data-nudge-words="">
          {words}
        </span>
      </span>
    </div>
  );
}
