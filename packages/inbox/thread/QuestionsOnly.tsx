/**
 * Only the questions (thread/questionsOnlyModel.ts): one switch in the thread's bar, left of Artifacts (the owner's
 * pick, 2026-12-08), leaves its question cards, all together, in place of its messages. The cards are the thread's
 * own (each message's body drawn for one question, as decision mode draws it), so answering, a note, Other, Skip,
 * picture choices, Before/After and Try prototype work as in the message, and every pick is the same draft the
 * thread's Send takes. The thread's header, its reply box and its foot stay; the messages stay mounted behind it, so
 * turning it off puts the thread back where it was (keptScroll.ts).
 *
 * Not kept across threads (the pane is not remounted per thread: another thread turns it off), not a setting, no key
 * of its own. Every way into the thread goes through it while it is on (`intercept`, `land`, `leave`): a card the view
 * draws is ringed in the view; anything else turns the view off and lands in the thread.
 */
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { formatCount, fullTime, whenTime } from '../format';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { HeadMark } from '../parts/MessageHead';
import type { JumpTarget } from '../components/ReplacedQuestion';
import { placeOf, type OpenActionItem, type OpenQuestion, type OpenQuestionPlace } from '../openQuestions';
import type { ThreadSpeaker } from './speaker';
import { questionsOnlyModel, threadHasQuestions, type QuestionsExtra, type QuestionsOnlyGroup } from './questionsOnlyModel'; import { PlanWaitingRow, usePlanWaiting } from '../plan/PlanWaiting';
import './questionsOnly.css';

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

/** A question's card or an action item's row in the view. */
const cardSelector = (messageId: string, kind: 'question' | 'action', key: string) =>
  `[data-qo-message="${CSS.escape(messageId)}"] ${kind === 'action' ? `[data-action-card="${CSS.escape(key)}"]` : `[data-question-key="${CSS.escape(key)}"]`}`;

/** Into view, focused (`focus`: what names it, when asked), ringed. */
function bringIn(card: HTMLElement, focus: HTMLElement | null = null) {
  card.scrollIntoView?.({ block: 'center', behavior: 'auto' });
  const focused = focus ?? card;
  if (!focused.hasAttribute('tabindex')) focused.setAttribute('tabindex', '-1');
  focused.focus({ preventScroll: true });
  ring(card);
}

/** A landing on the thread (a notification, a search result, a link, decision mode's way back): ThreadPaneProps `landing`. */
export interface QuestionsOnlyLanding {
  messageId: string;
  questionKey: string | null;
  focus?: 'prompt';
}

/** The switch's state for one thread, and the ways into the thread that go through it. */
export function useQuestionsOnly(threadId: string, messages: readonly InboxMessageWire[], extra: QuestionsExtra | null = null) {
  const [onFor, setOnFor] = useState<string | null>(null);
  // Another thread in this pane: the view is off there, and still off on the way back (never kept across threads).
  const [shownFor, setShownFor] = useState(threadId);
  if (shownFor !== threadId) {
    setShownFor(threadId);
    setOnFor(null);
  }
  const offered = useMemo(() => threadHasQuestions(messages), [messages]) || (!!extra && extra.drawn + extra.done > 0);
  // On as drawn: a landing that turns it off must change what the pane draws, or the thread would wait on it forever.
  const on = onFor === threadId && offered;
  const onRef = useRef(on);
  onRef.current = on;
  const idRef = useRef(threadId);
  idRef.current = threadId;
  const viewRef = useRef<HTMLDivElement>(null);
  /** Off at once (`now`, flushSync, from an event): a jump right after lands in the messages, shown again with their scroll back. */
  const set = useCallback((next: boolean, now = true) => {
    onRef.current = next;
    if (next) setOnFor(idRef.current);
    else if (now) flushSync(() => setOnFor(null));
    else setOnFor(null);
  }, []);
  /**
   * A jump while the view is on (the foot's list, a card's "see the newer question"): a card the view draws is
   * brought into view here and ringed; anything else turns the view off and lands in the thread. False: not on.
   */
  const intercept = useCallback((target: JumpTarget, jump: (target: JumpTarget) => void): boolean => {
    if (!onRef.current) return false;
    const card = target.kind === 'message' ? null : viewRef.current?.querySelector<HTMLElement>(cardSelector(target.messageId, target.kind, target.key));
    if (card) {
      bringIn(card);
      return true;
    }
    set(false);
    jump(target);
    return true;
  }, [set]);
  /**
   * A landing while the view is on: on a question or an action item the view draws, its card in the view (its prompt
   * focused when asked); true. Anything else turns the view off and returns 'later': from the landing's effect, so not
   * flushSync, and the messages are still hidden until that commits; the thread lands when it runs again with `on`
   * false (then this returns false: the thread lands as it would). Off: false.
   */
  const land = useCallback((target: QuestionsOnlyLanding): boolean | 'later' => {
    if (!onRef.current) return false;
    const view = viewRef.current;
    const key = target.questionKey;
    const card = key ? view?.querySelector<HTMLElement>(cardSelector(target.messageId, 'question', key)) : null;
    const row = key && !card ? view?.querySelector<HTMLElement>(cardSelector(target.messageId, 'action', key)) : null;
    const found = card ?? row;
    if (!found) {
      set(false, false);
      return 'later';
    }
    const promptId = target.focus === 'prompt' ? card?.getAttribute('aria-labelledby') : null;
    const prompt = target.focus !== 'prompt' ? null : promptId ? card!.querySelector<HTMLElement>(`#${CSS.escape(promptId)}`) : row?.querySelector<HTMLElement>('[data-action-toggle]');
    bringIn(found, prompt ?? null);
    return true;
  }, [set]);
  /** A control that acts on the messages (the phone's new pill, O): the view goes off first, then it acts. */
  const leave = useCallback(<A extends unknown[]>(act: (...args: A) => void) => (...args: A) => {
    if (onRef.current) set(false);
    act(...args);
  }, [set]);
  /** The foot list's places while the view is on: where each open card sits in the view (it has no folds). */
  const measure = useCallback((questions: readonly OpenQuestion[], actions: readonly OpenActionItem[]): ReadonlyMap<string, OpenQuestionPlace> => {
    const view = viewRef.current;
    const box = view?.getBoundingClientRect() ?? { top: 0, bottom: 0 };
    const places = new Map<string, OpenQuestionPlace>();
    const placeIn = (item: { id: string; messageId: string; key: string }, kind: 'question' | 'action') =>
      places.set(item.id, placeOf(view?.querySelector<HTMLElement>(cardSelector(item.messageId, kind, item.key))?.getBoundingClientRect() ?? null, box));
    for (const q of questions) placeIn(q, 'question');
    for (const a of actions) placeIn(a, 'action');
    return places;
  }, []);
  /**
   * Whether the bar has the switch (`count`, the switch's: what waits): only while something waits (the owner,
   * 2026-12-08), or while the view is on, so answering the last one there never strands the person in it (the switch
   * stays, pressed, to turn it off; once off it is gone until something opens again).
   */
  const shown = (count: number) => on || (offered && count > 0);
  /** What the phone's bar is fitted for (headFit.ts): the switch there or not, pressed or not, and its count. */
  const sig = (count: number) => `${shown(count)}|${on}|${shown(count) ? count : 0}`;
  return { on, offered, shown, set, intercept, land, leave, measure, viewRef, sig, extra };
}
export type QuestionsOnlyState = ReturnType<typeof useQuestionsOnly>;

/**
 * The switch, in the thread's bar left of Artifacts: an icon toggle with the open count (`openCounts`, the foot
 * button's numbers). A phone's bar short of room gives it to the ⋯ sheet (headFit.ts `questions`,
 * thread/QuestionsOnlyMenuItem.tsx); it stays here, hidden, and the sheet's item presses it.
 */
export function QuestionsOnlySwitch({ state, count }: { state: QuestionsOnlyState; count: number }) {
  if (!state.shown(count)) return null;
  const tip = state.on ? 'Back to the whole thread' : 'Only the questions: every question in this thread, without the messages around them';
  return (
    <Tip content={tip}>
      <button
        type="button"
        className="ib-iconbtn ib-artbtn ib-qo-switch"
        aria-pressed={state.on}
        aria-label={count > 0 ? `Only questions, ${formatCount(count)} open` : 'Only questions'}
        onClick={(event) => {
          if (!state.on || count > 0) return state.set(!state.on);
          // Off with nothing open: the switch leaves the bar, so focus goes to the bar's next control (or the one before).
          const bar = [...(event.currentTarget.closest('.ib-phead')?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])].filter((b) => b.getClientRects().length > 0 || b === event.currentTarget);
          const at = bar.indexOf(event.currentTarget);
          const next = bar[at + 1] ?? bar[at - 1] ?? null;
          state.set(false);
          next?.focus();
        }}
        data-questions-only-switch=""
      >
        <Icon name="questionBubble" size={17} />
        {count > 0 && (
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
  /** Who asked, by the thread's own rule (thread/speaker.ts): the head shows `shown`, a card is drawn for `name`. */
  speaker: (message: InboxMessageWire) => ThreadSpeaker;
  /** One question's card, the thread's own (its message's body drawn for that question alone). */
  card: (message: InboxMessageWire, key: string, name: string) => ReactNode;
  /** A message drawn whole by its own card (a permission prompt), or null. */
  whole: (message: InboxMessageWire) => ReactNode | null;
  /** The message's action items (its records, each once), its checklist. */
  actions: (message: InboxMessageWire, records: readonly InboxQuestion[], name: string) => ReactNode;
  /** The thread's files: a question held in one is answered there (its card is in the file, opened on it). */
  files: readonly { id: string; name: string }[];
  /** The thread's own jump: unfolds and rings the card in the thread. */
  jump: (target: JumpTarget) => void;
  /** Drawn after the cards: what the thread draws after its messages ("Sending…", held replies; thread/SendStrip.tsx). */
  tail?: ReactNode;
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
  const speaker = props.speaker(message);
  // A record can be listed as both a question and an action item: each once.
  const actionRecords = [...(message.questions ?? []), ...(message.actions ?? [])].filter((a, i, all) => group.actions.includes(a.key) && all.findIndex((b) => b.key === a.key) === i);
  return (
    <article className="ib-qo-group" data-qo-message={message.id} aria-label={`${speaker.shown}, ${whenTime(message.created_at)}`}>
      <div className="ib-qo-head">
        <HeadMark message={message} />
        <b className="ib-qo-nm" dir="auto" data-qo-name="">
          {speaker.shown}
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
            const asked = message.questions?.find((q) => q.key === key);
            const file = asked?.attachment ? (props.files.find((f) => f.id === asked.attachment!.id)?.name ?? null) : null;
            return file ? (
              <div className="ib-qo-file" key={key} data-qo-file={key}>
                <span dir="auto">{asked?.prompt}</span>
                <button type="button" className="ib-btn ib-sm" onClick={() => props.jump({ kind: 'question', messageId: message.id, key })}>
                  Answer in {file}
                </button>
              </div>
            ) : (
              <div className="ib-qo-card" key={key} data-qo-card={key}>
                {props.card(message, key, speaker.name)}
              </div>
            );
          })}
        {!whole && actionRecords.length > 0 && <div className="ib-qo-card">{props.actions(message, actionRecords, speaker.name)}</div>}
      </div>
    </article>
  );
}

/** The view, in the messages' place: what waits on the person, then the rest behind one fold. */
export function QuestionsOnlyView(props: QuestionsOnlyViewProps) {
  const { state, messages, open, live } = props;
  const [doneOpen, setDoneOpen] = useState(false);
  const openKey = `${open.questions.map((q) => q.id).join(',')}|${open.actions.map((a) => a.id).join(',')}`;
  const drawn = useRef(new Set<string>());
  for (const q of open.questions) drawn.current.add(q.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const model = useMemo(() => questionsOnlyModel(messages, open, live, drawn.current), [messages, openKey]), { extra } = state, doneCount = model.doneCount + (extra?.done ?? 0);
  const plan = usePlanWaiting(messages, false); // a plan waiting for Start: its row, and Open lands on the card (plan/PlanWaiting.tsx)
  return (
    <div className="ib-pbody ib-qo" ref={state.viewRef as RefObject<HTMLDivElement>} role="region" aria-label="Only the questions" data-questions-only="">
      {model.openCount === 0 && !plan && !extra?.drawn && (
        <p className="ib-qo-empty" data-qo-empty="">
          <Icon name="checkCircle" size={18} />
          {doneCount === 0 ? 'No questions in this thread.' : 'Nothing waits on you in this thread.'}
        </p>
      )}<PlanWaitingRow messages={messages} onJump={(messageId) => props.jump({ kind: 'message', messageId })} />
      {model.open.map((group) => (
        <Group key={`o-${group.messageId}`} group={group} props={props} />
      ))}{extra?.draw('open')}
      {doneCount > 0 && (
        <div className="ib-mfold ib-qo-fold" data-qo-done-fold="">
          <button type="button" className="ib-mfold-b" data-fold-row="" aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)}>
            <span>
              {doneOpen ? 'Hide' : 'Show'} {formatCount(doneCount)} answered or closed <FoldChev open={doneOpen} />
            </span>
          </button>
        </div>
      )}
      {doneOpen &&
        model.done.map((group) => (
          <Group key={`d-${group.messageId}`} group={group} props={props} />
        ))}{doneOpen && extra?.draw('done')}
      {props.tail}
    </div>
  );
}
