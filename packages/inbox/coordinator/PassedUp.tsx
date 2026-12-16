/**
 * A passed-up question or plan, drawn with the worker's own card in the coordinator's chat. Its answer is the person's
 * reply in the worker's thread carrying only this item, never the thread's other drafts.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { inboxPlanStates, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import { isInboxNote, type InboxMessageWire, type InboxQuestion, type InboxThread } from '@plannotator/core/inbox-types';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { passedUpNow, questionParts } from '../../shared/inbox/coordinator-pass-up';
import { inboxApi, type ThreadModel } from '../api';
import { linkedMachineFacts } from '../inboxUrl';
import { INBOX_PERMISSION_FULL } from '@plannotator/core/inbox-permission';
import { agentName, whenTime } from '../format';
import { HostMark } from '../icons';
import { titleOf } from '../components/rowParts';
import { useInboxQueryClient } from '../data/client';
import { putThread, readThread } from '../data/queries/thread';
import { readWithRetries } from '../decisions/readRetry';
import { useSittingThread } from '../decisions/sittingThread';
import { PermissionCard } from '../components/PermissionCard';
import { optionSetAddress, optionSetId } from '../optionSets';
import { WorkerLinks } from './workerLinks';
import { usePassedUpAnswersHere } from './passedUpAnswers';
import { answerWords } from '../decisions/model';
import { MessageBody } from '../parts/MessageBody/MessageBody';
import { PlanCard } from '../plan/PlanCard';
import type { PlanDecisionSwitch, SharedPlanThread } from '../plan/planShare';
import { linkHandlers, useCoordinatorMarks } from './coordinatorFocus';
import type { CoordinatorLine } from './useCoordinatorLines';
import { PASSED_UP_READ_MS as READ_MS, type PassedUpItem } from './passedUpItems';

type Open = (thread: string) => void;

/**
 * The worker's thread, whose own card is drawn. Read again when the Inbox says the item stands somewhere else than this
 * copy has it (answered in the thread, on another device, by the coordinator); from an older linked computer, which
 * does not say, when the thread's row moves.
 */
function useWorkerThread(item: PassedUpItem, lastAt: string | null) {
  const client = useInboxQueryClient();
  const threadId = item.thread_id;
  const sitting = useSittingThread(threadId);
  const thread = sitting.held?.thread ?? null;
  const moved = item.now ? `${item.now.state} ${item.now.revision ?? ''}` : (lastAt ?? '');
  const first = useRef(moved);
  const now = thread && item.now ? passedUpNow(item, thread) : null;
  const parts = item.kind === 'question' ? questionParts(item.id) : null;
  const q = parts ? thread?.messages.find((m) => m.id === parts.message)?.questions?.find((x) => x.key === parts.key) : undefined;
  // A Send leaves the revision a pick made, so the state is compared too; a copy newer than what was said is left alone.
  const saving = usePassedUpAnswersHere().saving(item.id);
  const behind = saving ? false : item.now
    ? !!now && (q && item.now.revision !== undefined && q.revision !== item.now.revision ? q.revision < item.now.revision : now.state !== item.now.state)
    : first.current !== moved;
  useEffect(() => {
    first.current = moved;
    if (!behind) return;
    return readWithRetries(() => readThread(threadId, READ_MS), { onRead: (model) => putThread(client, threadId, model), onFailed: () => {} }, { tries: 3, waitMs: 1_500 });
  }, [client, threadId, moved, behind]);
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
      <HostMark host={author.kind === 'agent' ? author.host : null} agent={author.kind === 'agent' ? author.session : null} />
      <span dir="auto">
        {item.kind === 'plan' ? `${name}’s plan in ` : `${name} asks in `}
        <button type="button" className="ib-co-link" dir="auto" onClick={() => onOpen(item.thread_id)} {...linkHandlers(item.thread_id)}>
          {threadName ?? 'its thread'}
        </button>
      </span>
    </div>
  );
}

function Folded({ message, item, answer, at, skipped, onUndo, onOpen, foldRef }: { message: InboxMessageWire; item: PassedUpItem; answer: string; at: string | null; skipped: InboxQuestion | null; onUndo: () => void; onOpen: Open; foldRef: { current: HTMLButtonElement | null } }) {
  const here = usePassedUpAnswersHere();
  const fold = (
    <button type="button" ref={foldRef} className="ib-co-pu-fold" data-co-passed-up-fold={item.id} onClick={() => onOpen(item.thread_id)} {...linkHandlers(item.thread_id)}>
      <HostMark host={message.author.kind === 'agent' ? message.author.host : null} agent={message.author.kind === 'agent' ? message.author.session : null} />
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
  if (!skipped) return fold;
  return (
    <div className="ib-co-pu-skipped">
      {fold}
      <button type="button" className="ib-co-link" data-co-passed-up-undo="" onClick={() => (onUndo(), here.reopen(skipped))}>
        Undo
      </button>
    </div>
  );
}

function QuestionCard({ message, q, thread, line, onSent }: { message: InboxMessageWire; q: InboxQuestion; thread: InboxThread; line: CoordinatorLine | null; onSent: () => void }) {
  // Saved on the worker's question as it is made: a reload keeps it, another device shows it, and any Send takes it.
  const here = usePassedUpAnswersHere();
  const openWorker = useContext(WorkerLinks);
  const id = `${message.id}/${q.key}`;
  const answer = here.answerOf(id, q);
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'failed'>('idle');
  const sending = sendState === 'sending' || here.sending;
  const away = here.sentAway(id);
  const waits = here.lineOf(id);
  const answers = useMemo(() => new Map(answer ? [[q.key, answer]] : []), [answer, q.key]);
  const send = async () => {
    if (!answer || sending || away) return;
    onSent();
    setSendState('sending');
    const left = await here.send(q).then((sent) => sent.left, () => 1);
    setSendState(left > 0 ? 'failed' : 'idle');
  };
  const agent = agentName(message.author);
  // A picture, film or page the card names opens beside the chat, as its picture choices do.
  const openFile = openWorker ? (file: { id: string; name: string }) => void openWorker({ id: thread.thread_id, fileName: file.name, file: { id: file.id, version: 'current', focus: null, view: 'side' } }) : undefined;
  const threadFiles = useMemo(() => thread.messages.flatMap((m) => m.attachments ?? []), [thread.messages]);
  return (
    <div className="ib-co-pu-card" data-co-passed-up-question={id}>
      <MessageBody
        message={message}
        onlyQuestion={q.key}
        projectRoot={thread.project.root}
        repo={thread.project.repo ?? null}
        readOnly={sending || away}
        answers={answers}
        onPick={(key, next) => {
          if (key !== q.key) return;
          here.change(q, next);
        }}
        skipStays
        footerFor={() => null}
        onOpenOptionSet={openWorker ? (key, image, choice) => openWorker({
          id: thread.thread_id, fileName: image.name,
          file: { id: image.id, version: 'current', focus: null, view: 'side', set: optionSetAddress({ id: optionSetId(message.id, key) }, choice) },
        }) : undefined}
        threadAttachments={threadFiles}
        onOpenInlineImage={openFile}
        onOpenAttachment={(attachment) => openFile?.(attachment)}
      />
      <div className="ib-co-pu-foot">
        <button type="button" className="ib-btn ib-pri" disabled={!answer || sending || away} onClick={() => void send()} data-co-passed-up-send="">
          Send
        </button>
        <span className="ib-co-pu-to" dir="auto">
          {waits ?? (sendState === 'failed' ? 'Couldn’t send. Try again.' : `Goes to ${agent}${line ? ` in ${titleOf(line.row)}` : ''}`)}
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
  | { kind: 'folded'; message: InboxMessageWire; answer: string; at: string | null; /** Skipped on its card, its agent not told: Undo opens it again. */ skipped: InboxQuestion | null };

function viewOf(item: PassedUpItem, thread: InboxThread | null, failed: boolean): View {
  if (!thread) return failed ? { kind: 'failed' } : { kind: 'loading' };
  const now = passedUpNow(item, thread);
  const parts = item.kind === 'question' ? questionParts(item.id) : null;
  const message = thread.messages.find((m) => m.id === (parts ? parts.message : item.id));
  const q = parts ? (message?.questions ?? []).find((x) => x.key === parts.key) ?? null : null;
  if (now.state === 'gone' || !message || (item.kind === 'question' && !q)) return { kind: 'gone' };
  // The coordinator's confirmation can beat the worker read. A Send keeps the pick's revision.
  // Fold immediately, showing the old pick only if it is the one that went.
  if (now.state === 'waiting' && q && item.now?.state === 'answered' && item.now.revision !== undefined && item.now.revision >= q.revision) {
    const same = q.state === 'picked' && q.revision === item.now.revision;
    return { kind: 'folded', message, answer: same ? questionAnswer(q) : 'Answered', at: null, skipped: null };
  }
  if (now.state === 'waiting') return { kind: 'waiting', thread, message, q };
  if (q) return { kind: 'folded', message, answer: questionAnswer(q), at: questionAt(q, thread), skipped: inboxSkipUntold(q) ? q : null };
  const plan = inboxPlanStates(thread.messages, isInboxNote).get(item.id);
  const inWords = plan?.state === 'open' && plan.replied;
  const answer = now.state === 'replaced' ? 'Replaced' : inWords ? 'Answered in a reply' : plan?.state === 'sent_back' ? 'Sent back' : 'Started';
  return { kind: 'folded', message, answer, at: planReplyAt(thread, item.id, inWords), skipped: null };
}

/** A worker's permission prompt: the thread's own card, answered at its press. */
function PermissionItem({ message, machine, thread, onSent }: { message: InboxMessageWire; machine: string | null; thread: InboxThread; onSent: (read: ThreadModel | null) => void }) {
  const session = message.author.kind === 'agent' ? message.author.session : null;
  const fullUsed = thread.messages.some((m) => m.id !== message.id && m.author.kind === 'agent' && m.author.session === session && (m.questions ?? []).some((q) => q.state === 'sent' && !!q.answer?.selected.includes(INBOX_PERMISSION_FULL)));
  return (
    <PermissionCard message={message} time={whenTime(message.created_at)} run={null} phone={false} newest={false} arrived={false} followUp={null} terminal={null} fullUsed={fullUsed}
      machine={machine ? { id: machine, name: linkedMachineFacts(machine)?.name ?? 'the other computer' } : null} onChanged={() => onSent(null)} />
  );
}

export function PassedUpView({ item, line, onOpen }: { item: PassedUpItem; line: CoordinatorLine | null; onOpen: Open }) {
  const { held, failed, retry, client } = useWorkerThread(item, line?.row.last_at ?? null);
  const marks = useCoordinatorMarks(item.thread_id);
  const here = usePassedUpAnswersHere();
  const now = viewOf(item, held?.thread ?? null, failed);
  // Skipped on its card just now: the card stays, its note and Send in reach, until its agent is told.
  const view: View = now.kind === 'folded' && now.skipped && held && here.stays(item.id) ? { kind: 'waiting', thread: held.thread, message: now.message, q: now.skipped } : now;
  const foldRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hadFocus = useRef(false);
  const folded = view.kind === 'folded';
  useEffect(() => {
    if (hadFocus.current) (folded ? foldRef.current : boxRef.current?.querySelector<HTMLElement>('[data-question-control]'))?.focus();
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
  const noteFocus = () => {
    // Disabling the pressed button for the send drops focus to the page: that counts as in the card.
    const at = document.activeElement;
    hadFocus.current = !at || at === document.body || !!boxRef.current?.contains(at);
  };
  const onSent = (read: ThreadModel | null) => {
    noteFocus();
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
          <Folded message={view.message} item={item} answer={view.answer} at={view.at} skipped={view.skipped} onUndo={noteFocus} onOpen={onOpen} foldRef={foldRef} />
        </div>
      );
    case 'waiting':
      return (
        <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state="waiting" {...marks}>
          <Who message={view.message} item={item} line={line} onOpen={onOpen} />
          {item.permission ? <PermissionItem message={view.message} machine={item.machine} thread={view.thread} onSent={onSent} /> : view.q ? <QuestionCard message={view.message} q={view.q} thread={view.thread} line={line} onSent={noteFocus} /> : <PlanItem message={view.message} thread={view.thread} onOpen={onOpen} onSent={onSent} />}
        </div>
      );
  }
}
