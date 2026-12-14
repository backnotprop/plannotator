/**
 * A worker's question or plan the coordinator passed up to the person (`plannotator inbox coordinator pass-up`,
 * docs/agent-guides/inbox-coordinator.md), drawn in the coordinator's chat under the message it came with, as flags are
 * (CoordinatorChat.tsx). It is the worker's own card, read from the worker's thread:
 *
 * - a question: the thread's question card (`MessageBody` with `onlyQuestion`, as decision mode draws one), then Send;
 * - a plan: the thread's plan card (plan/PlanCard.tsx), with its Start and Change something.
 *
 * Its answer is the person's ordinary reply in the worker's thread, through the reply route, carrying only this one
 * item: the question with its answer (no draft saved first, no other pick, skip or action item of the thread), or the
 * plan's `plan: { outcome }`. Once it is answered, anywhere, it folds to one line; the line opens the worker's thread.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { inboxPlanStates, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { isInboxNote, type InboxMessageWire, type InboxQuestion, type InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { newUuid } from '@plannotator/ui/utils/uuid';
import type { InboxCoordinator, InboxCoordinatorPassedUp } from '../../shared/inbox/coordinator-types';
import { passedUpNow, questionParts, type PassedUpNow } from '../../shared/inbox/coordinator-pass-up';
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

type Open = (thread: string) => void;

/** One passed-up item of a thread it holds, with the thread and the chat message it belongs under. */
export type PassedUpItem = InboxCoordinatorPassedUp & { thread_id: string; from: string | null };

/** Every passed-up item of the threads it holds, as `flagsOf` reads the flags. */
export function passedUpOf(coordinator: InboxCoordinator): PassedUpItem[] {
  return coordinator.managed
    .filter((m) => !m.released_at)
    .flatMap((m) => (m.passed_up ?? []).map((p) => ({ ...p, thread_id: m.thread_id, from: p.from_message_id ?? m.from_message_id })));
}

/** How long one read of the worker's thread may take. */
const READ_MS = 10_000;

/** The worker's thread as the window holds it, read again when its row moves (a reply, an answer elsewhere). */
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

/** The answer a folded question shows, in bold. */
function questionAnswer(q: InboxQuestion): string {
  if (q.state === 'superseded') return 'Replaced';
  if (q.state === 'closed') return 'Closed';
  if (q.state === 'answered_in_reply') return 'Answered in a reply';
  return answerWords(q.answer);
}

/** When it was answered: the reply that carried it, else the pick. */
function questionAt(q: InboxQuestion, thread: InboxThread): string | null {
  if (q.answered_in_reply) return q.answered_in_reply.at;
  const sent = q.sent_reply_id ? thread.messages.find((m) => m.id === q.sent_reply_id) : undefined;
  return sent?.created_at ?? q.picked_at ?? null;
}

/** The reply that started or sent back the plan, and its time. */
function planReplyAt(thread: InboxThread, messageId: string): string | null {
  const at = thread.messages.findIndex((m) => m.id === messageId);
  return thread.messages.slice(at + 1).find((m) => m.author.kind === 'person' && m.plan_result?.message_id === messageId)?.created_at ?? null;
}

/** The line above the card: the agent's mark and name, then where it asks, the thread's name a link to it. */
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

/** Answered: one line (mark, what was asked, the answer in bold, the time); a press opens the worker's thread. */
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

/** The question's own card from the worker's message, and Send: the reply carries this question only. */
function QuestionCard({ message, q, thread, line, onSent }: { message: InboxMessageWire; q: InboxQuestion; thread: InboxThread; line: CoordinatorLine | null; onSent: (read: ThreadModel | null) => void }) {
  // The person's own pick saved in the thread (a draft) is where the card starts; picks here stay here until Send.
  const [answer, setAnswer] = useState<QuestionAnswer | null>(q.state === 'picked' ? q.answer : null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const answers = useMemo(() => new Map(answer ? [[q.key, answer]] : []), [answer, q.key]);
  const send = async () => {
    if (!answer || sending) return;
    setSending(true);
    setFailed(false);
    try {
      const result = await inboxApi.reply(message.id, { idempotency_key: newUuid(), words: '', questions: [{ key: q.key, revision: q.revision, answer }], with_thread: true });
      onSent(result.thread_read ?? null);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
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
          {failed ? 'Couldn’t send. Try again.' : `Goes to ${agent}${line ? ` in ${titleOf(line.row)}` : ''}`}
        </span>
      </div>
    </div>
  );
}

/** The plan's own card from the worker's message: Start and Start anyway answer it here; Change something opens its thread. */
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

/** One passed-up item: the worker's card while it waits on the person, one line once answered. */
export function PassedUpView({ item, line, onOpen }: { item: PassedUpItem; line: CoordinatorLine | null; onOpen: Open }) {
  const { held, failed, retry, client } = useWorkerThread(item.thread_id, line?.row.last_at ?? null);
  const marks = useCoordinatorMarks(item.thread_id);
  const thread = held?.thread ?? null;
  const now: PassedUpNow | null = thread ? passedUpNow(item, thread) : null;
  const messageId = item.kind === 'question' ? questionParts(item.id)?.message : item.id;
  const message = thread?.messages.find((m) => m.id === messageId) ?? null;
  const q = item.kind === 'question' && message ? (message.questions ?? []).find((x) => x.key === questionParts(item.id)?.key) : undefined;
  const foldRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  // Focus inside the card when it folds (its Send, its Start): it goes to the folded line, never to the page.
  const hadFocus = useRef(false);
  const folded = now !== null && now.state !== 'waiting';
  useEffect(() => {
    if (folded && hadFocus.current) foldRef.current?.focus();
    hadFocus.current = false;
  }, [folded]);
  const onSent = (read: ThreadModel | null) => {
    // In the card, or dropped to the page while its pressed button was disabled for the send.
    const at = document.activeElement;
    hadFocus.current = !at || at === document.body || !!boxRef.current?.contains(at);
    if (read) putThread(client, item.thread_id, read);
    else void readThread(item.thread_id, READ_MS).then((model) => putThread(client, item.thread_id, model), () => {});
  };
  if (!thread) {
    return (
      <div className="ib-co-pu" data-co-passed-up={item.id}>
        {failed ? (
          <div className="ib-co-retry" role="status">
            Couldn’t load thread.{' '}
            <button type="button" className="ib-co-link" onClick={retry}>
              Retry
            </button>
          </div>
        ) : (
          <div className="ib-co-retry" role="status">
            Loading…
          </div>
        )}
      </div>
    );
  }
  // Gone from the thread (taken back, deleted): nothing to show.
  if (!message || !now || now.state === 'gone') return null;
  if (folded) {
    const answer = item.kind === 'plan' ? (now.state === 'replaced' ? 'Replaced' : inboxPlanStates(thread.messages, isInboxNote).get(item.id)?.state === 'sent_back' ? 'Sent back' : 'Started') : q ? questionAnswer(q) : '';
    const at = item.kind === 'plan' ? planReplyAt(thread, item.id) : q ? questionAt(q, thread) : null;
    return (
      <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state={now.state} {...marks}>
        <Folded message={message} item={item} answer={answer} at={at} onOpen={onOpen} foldRef={foldRef} />
      </div>
    );
  }
  return (
    <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state="waiting" {...marks}>
      <Who message={message} item={item} line={line} onOpen={onOpen} />
      {item.kind === 'plan' ? <PlanItem message={message} thread={thread} onOpen={onOpen} onSent={onSent} /> : q ? <QuestionCard message={message} q={q} thread={thread} line={line} onSent={onSent} /> : null}
    </div>
  );
}
