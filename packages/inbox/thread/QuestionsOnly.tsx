/**
 * Only the questions (thread/questionsOnlyModel.ts): one switch on the thread leaves its question cards, all together, in
 * place of its messages. The cards are the thread's own (each message's body drawn for one question, as decision
 * mode draws it), so answering, a note, Other, Skip, picture choices, Before/After and Try prototype work as in the
 * message, and every pick is the same draft the thread's Send takes. The thread's header, its reply box and its foot
 * stay; the messages stay mounted behind it, so turning it off puts the thread back where it was (keptScroll.ts).
 *
 * Not kept across threads, not a setting, no key of its own.
 */
import { useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { formatCount, fullTime, whenTime } from '../format';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { HeadMark } from '../parts/MessageHead';
import type { JumpTarget } from '../components/ReplacedQuestion';
import type { OpenActionItem, OpenQuestion } from '../openQuestions';
import { questionsOnlyModel, threadHasQuestions, type QuestionsOnlyGroup } from './questionsOnlyModel';
import './questionsOnly.css';

/**
 * Where the switch sits (the owner picks; both drawn for him): 'head' beside Artifacts in the thread's bar, the
 * same kind of toggle as Artifacts (a view in the messages' place); 'foot' beside the "N open questions" button.
 */
export const QUESTIONS_SWITCH_AT: 'head' | 'foot' = 'head';

/** The ring a card gets when a jump lands on it (the thread's own, `.ib-q-target`). */
function ring(element: HTMLElement) {
  element.classList.remove('ib-q-target-out');
  element.classList.add('ib-q-target');
  setTimeout(() => {
    element.classList.add('ib-q-target-out');
    element.classList.remove('ib-q-target');
    setTimeout(() => element.classList.remove('ib-q-target-out'), 700);
  }, 1400);
}

const cardSelector = (target: Exclude<JumpTarget, { kind: 'message' }>) =>
  `[data-qo-message="${CSS.escape(target.messageId)}"] ${target.kind === 'action' ? `[data-action-card="${CSS.escape(target.key)}"]` : `[data-question-key="${CSS.escape(target.key)}"]`}`;

/** The switch's state for one thread, and the jumps that go through it. */
export function useQuestionsOnly(threadId: string, messages: readonly InboxMessageWire[]) {
  const [onFor, setOnFor] = useState<string | null>(null);
  const on = onFor === threadId;
  const onRef = useRef(on);
  onRef.current = on;
  const viewRef = useRef<HTMLDivElement>(null);
  const offered = useMemo(() => threadHasQuestions(messages), [messages]);
  // Off at once (flushSync): a jump right after lands in the messages, shown again with their scroll back.
  const set = useCallback((next: boolean) => {
    onRef.current = next;
    if (next) setOnFor(threadId);
    else flushSync(() => setOnFor(null));
  }, [threadId]);
  /**
   * A jump while the view is on (the foot's list, a card's "see the newer question"): a card the view draws is
   * brought into view here and ringed; anything else turns the view off and lands in the thread. False: not on.
   */
  const intercept = useCallback((target: JumpTarget, jump: (target: JumpTarget) => void): boolean => {
    if (!onRef.current) return false;
    const view = viewRef.current;
    const card = target.kind === 'message' ? null : view?.querySelector<HTMLElement>(cardSelector(target));
    if (card) {
      card.scrollIntoView?.({ block: 'center', behavior: 'auto' });
      if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
      card.focus({ preventScroll: true });
      ring(card);
      return true;
    }
    set(false);
    jump(target);
    return true;
  }, [set]);
  return { on: on && offered, offered, set, intercept, viewRef, sig: `${offered}|${on}` };
}
export type QuestionsOnlyState = ReturnType<typeof useQuestionsOnly>;

/** The switch: an icon toggle with the open count, in the bar (as Artifacts) or in the foot (beside the open questions). */
export function QuestionsOnlySwitch({ state, at, count }: { state: QuestionsOnlyState; at: 'head' | 'foot'; count: number }) {
  if (!state.offered || at !== QUESTIONS_SWITCH_AT) return null;
  const tip = state.on ? 'Back to the whole thread' : 'Only the questions: every question in this thread, without the messages around them';
  return (
    <Tip content={tip}>
      <button
        type="button"
        className={at === 'head' ? 'ib-iconbtn ib-artbtn ib-qo-switch' : 'ib-btn ib-qo-switch ib-qo-foot'}
        aria-pressed={state.on}
        aria-label={count > 0 ? `Only questions, ${formatCount(count)} open` : 'Only questions'}
        onClick={() => state.set(!state.on)}
        data-questions-only-switch={at}
      >
        <Icon name="questionBubble" size={at === 'head' ? 17 : 15} />
        {/* In the foot the "N open questions" button beside it already counts them. */}
        {count > 0 && at === 'head' && (
          <span className="ib-artbtn-n" aria-hidden="true">
            {formatCount(count)}
          </span>
        )}
      </button>
    </Tip>
  );
}

export interface QuestionsOnlyViewProps {
  state: QuestionsOnlyState;
  messages: readonly InboxMessageWire[];
  open: { questions: readonly OpenQuestion[]; actions: readonly OpenActionItem[] };
  live: (message: InboxMessageWire) => boolean;
  /** Who asked, as the thread names them. */
  nameOf: (message: InboxMessageWire) => string;
  /** One question's card, the thread's own (its message's body drawn for that question alone). */
  card: (message: InboxMessageWire, key: string) => ReactNode;
  /** A message drawn whole by its own card (a permission prompt), or null. */
  whole: (message: InboxMessageWire) => ReactNode | null;
  /** The message's action items (keys), its checklist. */
  actions: (message: InboxMessageWire, keys: readonly string[]) => ReactNode;
  /** A question held in an attached file: its card is in the file, opened on it. */
  inFile: (message: InboxMessageWire, key: string) => string | null;
  /** The thread's own jump: unfolds and rings the card in the thread. */
  jump: (target: JumpTarget) => void;
}

function Group({ group, props }: { group: QuestionsOnlyGroup; props: QuestionsOnlyViewProps }) {
  const message = props.messages.find((m) => m.id === group.messageId);
  if (!message) return null;
  const first: JumpTarget = group.questions[0]
    ? { kind: 'question', messageId: message.id, key: group.questions[0] }
    : group.actions[0]
      ? { kind: 'action', messageId: message.id, key: group.actions[0] }
      : { kind: 'message', messageId: message.id };
  const whole = props.whole(message);
  return (
    <article className="ib-qo-group" data-qo-message={message.id} aria-label={`${props.nameOf(message)}, ${whenTime(message.created_at)}`}>
      <div className="ib-qo-head">
        <HeadMark message={message} />
        <b className="ib-qo-nm" dir="auto">
          {props.nameOf(message)}
        </b>
        <Tip content={fullTime(message.created_at)}>
          <span className="ib-qo-tm">{whenTime(message.created_at)}</span>
        </Tip>
        <button
          type="button"
          className="ib-qo-jump"
          onClick={() => {
            props.state.set(false);
            props.jump(first);
          }}
          aria-label="Show in thread"
          data-qo-jump=""
        >
          <span className="ib-qo-jump-w">Show in thread</span>
          <Icon name="arrowUpRight" size={13} />
        </button>
      </div>
      <div className="ib-qo-cards">
        {whole ??
          group.questions.map((key) => {
            const file = props.inFile(message, key);
            return file ? (
              <div className="ib-qo-file" key={key} data-qo-file={key}>
                <span dir="auto">{message.questions?.find((q) => q.key === key)?.prompt}</span>
                <button type="button" className="ib-btn ib-sm" onClick={() => props.jump({ kind: 'question', messageId: message.id, key })}>
                  Answer in {file}
                </button>
              </div>
            ) : (
              <div className="ib-qo-card" key={key} data-qo-card={key}>
                {props.card(message, key)}
              </div>
            );
          })}
        {!whole && group.actions.length > 0 && <div className="ib-qo-card">{props.actions(message, group.actions)}</div>}
      </div>
    </article>
  );
}

/** The view, in the messages' place: what waits on the person, then the rest behind one fold. */
export function QuestionsOnlyView(props: QuestionsOnlyViewProps) {
  const { state, messages, open, live } = props;
  const [doneOpen, setDoneOpen] = useState(false);
  const openKey = `${open.questions.map((q) => q.id).join(',')}|${open.actions.map((a) => a.id).join(',')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const model = useMemo(() => questionsOnlyModel(messages, open, live), [messages, openKey]);
  return (
    <div className="ib-pbody ib-qo" ref={state.viewRef as RefObject<HTMLDivElement>} role="region" aria-label="Only the questions" data-questions-only="">
      {model.openCount === 0 && (
        <p className="ib-qo-empty" data-qo-empty="">
          <Icon name="checkCircle" size={18} />
          {model.doneCount === 0 ? 'No questions in this thread.' : 'Nothing waits on you in this thread.'}
        </p>
      )}
      {model.open.map((group) => (
        <Group key={`o-${group.messageId}`} group={group} props={props} />
      ))}
      {model.doneCount > 0 && (
        <div className="ib-mfold ib-qo-fold" data-qo-done-fold="">
          <button type="button" className="ib-mfold-b" aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)}>
            <span>
              <Icon name={doneOpen ? 'chevU' : 'chevD'} size={14} />
              {doneOpen ? 'Hide' : 'Show'} {formatCount(model.doneCount)} answered or closed
            </span>
          </button>
        </div>
      )}
      {doneOpen &&
        model.done.map((group) => (
          <Group key={`d-${group.messageId}`} group={group} props={props} />
        ))}
    </div>
  );
}
