/**
 * A passed-up question or plan, drawn with the worker's own card in the coordinator's chat. Its answer is the person's
 * reply in the worker's thread carrying only this item, never the thread's other drafts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { inboxPlanStates, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { isInboxNote, type InboxMessageWire, type InboxQuestion, type InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { passedUpNow, questionParts } from '../../shared/inbox/coordinator-pass-up';
import { inboxApi, type ThreadModel } from '../api';
import { agentName, whenTime } from '../format';
import { HostMark } from '../icons';
import { titleOf } from '../components/rowParts';
import { useInboxQueryClient } from '../data/client';
import { putThread, readThread } from '../data/queries/thread';
import { useSittingThread } from '../decisions/sittingThread';
import { answerWords } from '../decisions/model';
import { MessageBody } from '../parts/MessageBody/MessageBody';
import { PlanCard } from '../plan/PlanCard';
import type { PlanDecisionSwitch, SharedPlanThread } from '../plan/planShare';
import { linkHandlers, useCoordinatorMarks } from './coordinatorFocus';
import type { CoordinatorLine } from './useCoordinatorLines';
import { PASSED_UP_READ_MS as READ_MS, type PassedUpItem } from './passedUpItems';

type Open = (thread: string) => void;

/** Read again when its row moves: it may have been answered in the thread. */
function useWorkerThread(threadId: string, lastAt: string | null) {
  const client = useInboxQueryClient();
  const sitting = useSittingThread(threadId);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const controller = new AbortController();
    readThread(threadId, READ_MS, controller.signal).then(
      (model) => !controller.signal.aborted && putThread(client, threadId, model),
      () => {},
    );
    return () => controller.abort();
  }, [client, threadId, lastAt]);
  return { ...sitting, client };
}

function questionAnswer(q: InboxQuestion): string {
  if (q.state === 'superseded') return 'Replaced';
  if (q.state === 'closed') return 'Closed';
  if (q.state === 'answered_in_reply') return 'Answered in a reply';
  return answerWords(q.answer);
}

function questionAt(q: InboxQuestion, thread: InboxThread): string | null {
  if (q.answered_in_reply) return q.answered_in_reply.at;
  const sent = q.sent_reply_id ? thread.messages.find((m) => m.id === q.sent_reply_id) : undefined;
  return sent?.created_at ?? q.picked_at ?? null;
}

/** The Start or Send back, or with `inWords` the person's first reply after the plan. */
function planReplyAt(thread: InboxThread, messageId: string, inWords: boolean): string | null {
  const at = thread.messages.findIndex((m) => m.id === messageId);
  const later = thread.messages.slice(at + 1).filter((m) => m.author.kind === 'person');
  return (inWords ? later.find((m) => !isInboxNote(m)) : later.find((m) => m.plan_result?.message_id === messageId))?.created_at ?? null;
}

function Who({ message, item, line, onOpen }: { message: InboxMessageWire; item: PassedUpItem; line: CoordinatorLine | null; onOpen: Open }) {
  const author = message.author;
  const name = agentName(author);
  const threadName = line ? titleOf(line.row) : null;
  return (
    <div className="ib-co-pu-who">
      <HostMark host={author.kind === 'agent' ? author.host : null} />
      <span dir="auto">
        {item.kind === 'plan' ? `${name}’s plan in ` : `${name} asks in `}
        <button type="button" className="ib-co-link" dir="auto" onClick={() => onOpen(item.thread_id)} {...linkHandlers(item.thread_id)}>
          {threadName ?? 'its thread'}
        </button>
      </span>
    </div>
  );
}

function Folded({ message, item, answer, at, onOpen, foldRef }: { message: InboxMessageWire; item: PassedUpItem; answer: string; at: string | null; onOpen: Open; foldRef: { current: HTMLButtonElement | null } }) {
  return (
    <button type="button" ref={foldRef} className="ib-co-pu-fold" data-co-passed-up-fold={item.id} onClick={() => onOpen(item.thread_id)} {...linkHandlers(item.thread_id)}>
      <HostMark host={message.author.kind === 'agent' ? message.author.host : null} />
      <span className="ib-co-pu-q" dir="auto">
        {item.prompt}
      </span>
      <b className="ib-co-pu-a" dir="auto">
        {answer}
      </b>
      {at && <span className="ib-co-pu-at">{whenTime(at)}</span>}
      <span className="ib-co-pu-chev" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

function QuestionCard({ message, q, thread, line, onSent }: { message: InboxMessageWire; q: InboxQuestion; thread: InboxThread; line: CoordinatorLine | null; onSent: (read: ThreadModel | null) => void }) {
  // Picks stay local until Send: a saved draft would go with the thread's next Send.
  const [answer, setAnswer] = useState<QuestionAnswer | null>(q.state === 'picked' ? q.answer : null);
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'failed'>('idle');
  const sending = sendState === 'sending';
  const answers = useMemo(() => new Map(answer ? [[q.key, answer]] : []), [answer, q.key]);
  // One key per picked answer, so pressing Send again after a lost response replays the Send that landed.
  const key = useMemo(() => newUuid(), [answer]);
  const send = async () => {
    if (!answer || sending) return;
    setSendState('sending');
    try {
      const result = await inboxApi.reply(message.id, { idempotency_key: key, words: '', questions: [{ key: q.key, revision: q.revision, answer }], with_thread: true });
      setSendState('idle');
      onSent(result.thread_read ?? null);
    } catch {
      setSendState('failed');
      // The Send may have landed with only its response lost: read the thread again, and it folds if it did.
      onSent(null);
    }
  };
  const agent = agentName(message.author);
  return (
    <div className="ib-co-pu-card" data-co-passed-up-question={`${message.id}/${q.key}`}>
      <MessageBody
        message={message}
        onlyQuestion={q.key}
        projectRoot={thread.project.root}
        repo={thread.project.repo ?? null}
        readOnly={sending}
        answers={answers}
        onPick={(key, next) => key === q.key && setAnswer(next)}
        footerFor={() => null}
        onOpenAttachment={() => {}}
      />
      <div className="ib-co-pu-foot">
        <button type="button" className="ib-btn ib-pri" disabled={!answer || sending} onClick={() => void send()} data-co-passed-up-send="">
          Send
        </button>
        <span className="ib-co-pu-to" dir="auto">
          {sendState === 'failed' ? 'Couldn’t send. Try again.' : `Goes to ${agent}${line ? ` in ${titleOf(line.row)}` : ''}`}
        </span>
      </div>
    </div>
  );
}

function PlanItem({ message, thread, onOpen, onSent }: { message: InboxMessageWire; thread: InboxThread; onOpen: Open; onSent: (read: ThreadModel | null) => void }) {
  const plan = useMemo(() => parseInboxPlanBlock(message.body), [message.body]);
  const state = useMemo(() => inboxPlanStates(thread.messages, isInboxNote).get(message.id), [thread.messages, message.id]);
  const share = useMemo<SharedPlanThread>(() => {
    const answer = async (outcome: 'start' | 'send_back' | 'start_anyway', decisions?: PlanDecisionSwitch[]) => {
      const result = await inboxApi.reply(message.id, {
        idempotency_key: newUuid(),
        words: '',
        questions: [],
        plan: { outcome, message_id: message.id, ...(decisions && decisions.length > 0 ? { decisions } : {}) },
        with_thread: true,
      });
      onSent(result.thread_read ?? null);
    };
    return {
      messages: thread.messages,
      files: [],
      records: [],
      openId: null,
      open: () => onOpen(thread.thread_id),
      start: (_id, decisions) => answer('start', decisions),
      sendWith: (_id, outcome, decisions) => answer(outcome, decisions),
      change: () => onOpen(thread.thread_id),
    };
  }, [message.id, thread.messages, thread.thread_id, onOpen, onSent]);
  if (!plan || !state) return null;
  return (
    <div className="ib-co-pu-card ib-co-pu-plan" data-co-passed-up-plan={message.id}>
      <PlanCard message={message} plan={plan} state={state} share={share} live />
    </div>
  );
}

type View =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'gone' }
  | { kind: 'waiting'; thread: InboxThread; message: InboxMessageWire; q: InboxQuestion | null }
  | { kind: 'folded'; message: InboxMessageWire; answer: string; at: string | null };

function viewOf(item: PassedUpItem, thread: InboxThread | null, failed: boolean): View {
  if (!thread) return failed ? { kind: 'failed' } : { kind: 'loading' };
  const now = passedUpNow(item, thread);
  const parts = item.kind === 'question' ? questionParts(item.id) : null;
  const message = thread.messages.find((m) => m.id === (parts ? parts.message : item.id));
  const q = parts ? (message?.questions ?? []).find((x) => x.key === parts.key) ?? null : null;
  if (now.state === 'gone' || !message || (item.kind === 'question' && !q)) return { kind: 'gone' };
  if (now.state === 'waiting') return { kind: 'waiting', thread, message, q };
  if (q) return { kind: 'folded', message, answer: questionAnswer(q), at: questionAt(q, thread) };
  const plan = inboxPlanStates(thread.messages, isInboxNote).get(item.id);
  const inWords = plan?.state === 'open' && plan.replied;
  const answer = now.state === 'replaced' ? 'Replaced' : inWords ? 'Answered in a reply' : plan?.state === 'sent_back' ? 'Sent back' : 'Started';
  return { kind: 'folded', message, answer, at: planReplyAt(thread, item.id, inWords) };
}

export function PassedUpView({ item, line, onOpen }: { item: PassedUpItem; line: CoordinatorLine | null; onOpen: Open }) {
  const { held, failed, retry, client } = useWorkerThread(item.thread_id, line?.row.last_at ?? null);
  const marks = useCoordinatorMarks(item.thread_id);
  const view = viewOf(item, held?.thread ?? null, failed);
  const foldRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hadFocus = useRef(false);
  const folded = view.kind === 'folded';
  useEffect(() => {
    if (folded && hadFocus.current) foldRef.current?.focus();
    hadFocus.current = false;
  }, [folded]);
  // In "Only the questions" an answered card leaves the open part: focus stays in the view, not on the page. Before
  // the card's DOM goes (a layout cleanup), so it still knows where focus was.
  useLayoutEffect(() => () => {
    const box = boxRef.current;
    const view = box?.closest<HTMLElement>('[data-questions-only]');
    const at = document.activeElement;
    if (!view || !(!at || at === document.body || box!.contains(at))) return;
    if (!view.hasAttribute('tabindex')) view.setAttribute('tabindex', '-1');
    view.focus({ preventScroll: true });
  }, []);
  const onSent = (read: ThreadModel | null) => {
    // Disabling the pressed button for the send drops focus to the page: that counts as in the card.
    const at = document.activeElement;
    hadFocus.current = !at || at === document.body || !!boxRef.current?.contains(at);
    if (read) putThread(client, item.thread_id, read);
    else void readThread(item.thread_id, READ_MS).then((model) => putThread(client, item.thread_id, model), () => {});
  };
  switch (view.kind) {
    case 'gone':
      return null;
    case 'loading':
    case 'failed':
      return (
        <div className="ib-co-pu" data-co-passed-up={item.id}>
          <div className="ib-co-retry" role="status">
            {view.kind === 'failed' ? (
              <>
                Couldn’t load thread.{' '}
                <button type="button" className="ib-co-link" onClick={retry}>
                  Retry
                </button>
              </>
            ) : (
              'Loading…'
            )}
          </div>
        </div>
      );
    case 'folded':
      return (
        <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state="folded" {...marks}>
          <Folded message={view.message} item={item} answer={view.answer} at={view.at} onOpen={onOpen} foldRef={foldRef} />
        </div>
      );
    case 'waiting':
      return (
        <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state="waiting" {...marks}>
          <Who message={view.message} item={item} line={line} onOpen={onOpen} />
          {view.q ? <QuestionCard message={view.message} q={view.q} thread={view.thread} line={line} onSent={onSent} /> : <PlanItem message={view.message} thread={view.thread} onOpen={onOpen} onSent={onSent} />}
        </div>
      );
  }
}
