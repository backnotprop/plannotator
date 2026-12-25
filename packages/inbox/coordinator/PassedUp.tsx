/**
 * A passed-up question or plan, drawn with the worker's own card in the coordinator's chat. A question's card is the
 * thread's, over that thread's own draft: its answer, note, files and the comments on it are the same here and there.
 * Its Send is the person's reply in the worker's thread with this item and its comments, never the thread's other drafts.
 */
import type { PrototypePress } from '../prototypes';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { inboxPlanStates, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import { isInboxNote, type InboxMessageWire, type InboxQuestion, type InboxThread, isPersonAuthor } from '@plannotator/core/inbox-types';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { passedUpNow, questionParts } from '../../shared/inbox/coordinator-pass-up';
import { inboxApi, type ThreadModel } from '../api';
import { CommentPictures } from '../commentPictures';
import { useOtherFieldVoice } from '../components/FieldVoice';
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { agentName, whenTime } from '../format';
import { HostMark } from '../icons';
import { titleOf } from '../components/rowParts';
import { useInboxQueryClient } from '../data/client';
import { isThreadStale, putSentAnswer, putThread, readThread, threadReadsOut } from '../data/queries/thread';
import { readWithRetries } from '../decisions/readRetry';
import type { HeldThread } from '../data/apply/record';
import { DecisionPrototype, useSittingThread } from '../decisions/sittingThread';
import { UPLOADING_LINE } from '../sendFailure';
import { usePassedUpComments } from './usePassedUpComments';
import { ThreadPermissionCard } from '../components/ThreadPermissionCard';
import { NOT_SENT, usePassedUpAnswersHere, type PassedUpSent } from './passedUpAnswers';
import { WorkerLinks } from './workerLinks';
import { optionSetAddress, optionSetId } from '../optionSets';
import { viewerOpenedOver } from '../app/decideViewer';
import { answerWords } from '../decisions/model';
import { MessageView } from '../parts/MessageView';
import { drawMessageBody } from '../parts/MessageBodyView';
import { QuestionGroupHead } from '../thread/QuestionGroupHead';
import { passedUpActs, passedUpBodyData, passedUpHeadData, type PassedUpWiring } from './passedUpBody';
import { drawMessageHead } from '../parts/MessageHead';
import { ClosedReplyButtons } from '../thread/ClosedReplyButtons';
import { OpenQuestionsButton } from '../components/OpenQuestions';
import { DraftFootNote, unsentWords } from '../components/DraftLabel';
import { AnnotationsList } from '../components/AnnotationsChip';
import type { CopyMenuHost } from '../components/CopyMenus';
import { threadOpenQuestions } from '../openQuestions';
import { threadLink } from '../rowMenu';
import { usePhone } from '../phone';
import type { Decide } from './WaitingCard';
import type { FileView } from '../fileView';
import { PlanCard } from '../plan/PlanCard';
import type { PlanDecisionSwitch, SharedPlanThread } from '../plan/planShare';
import { useCoordinatorMarks } from './coordinatorFocus';
import type { CoordinatorLine } from './useCoordinatorLines';
import { PASSED_UP_READ_MS as READ_MS, type PassedUpItem } from './passedUpItems';

type Open = (thread: string) => void;

/** The message an item stands for: a question's message, else the item's own. */
export const itemMessage = (item: PassedUpItem): string => (item.kind === 'question' ? questionParts(item.id)?.message : null) ?? item.id;

/** Items passed up from one message, in order: the first draws the message, with the rest as its siblings. */
export function byItemMessage<T extends PassedUpItem>(items: readonly T[]): { item: T; siblings: T[] }[] {
  const out = new Map<string, { item: T; siblings: T[] }>();
  for (const item of items) {
    const at = out.get(itemMessage(item));
    if (at && item.kind === 'question' && at.item.kind === 'question' && !item.permission && !at.item.permission) at.siblings.push(item);
    else if (!at) out.set(itemMessage(item), { item, siblings: [] });
    else out.set(item.id, { item, siblings: [] });
  }
  return [...out.values()];
}

/** The siblings' questions on the message, still waiting there. */
function siblingQuestions(message: InboxMessageWire, siblings: readonly PassedUpItem[], first: InboxQuestion): InboxQuestion[] {
  const keys = new Set(siblings.map((s) => questionParts(s.id)?.key));
  return (message.questions ?? []).filter((x) => x.key !== first.key && keys.has(x.key) && (x.state === 'open' || x.state === 'picked'));
}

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
    // A stale copy is read by the sitting's own reads (useSittingThread).
    const again = () => (isThreadStale(client, threadId) ? 'stop' : threadReadsOut(threadId) ? 'wait' : 'read');
    return readWithRetries(() => readThread(threadId, READ_MS), { onRead: (model) => putThread(client, threadId, model), onFailed: () => {} }, { tries: 3, waitMs: 1_500, again });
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
  const later = thread.messages.slice(at + 1).filter((m) => isPersonAuthor(m.author));
  return (inWords ? later.find((m) => !isInboxNote(m)) : later.find((m) => m.plan_result?.message_id === messageId))?.created_at ?? null;
}

function Folded({ message, item, answer, at, skipped, onUndo, onOpen, foldRef }: { message: InboxMessageWire; item: PassedUpItem; answer: string; at: string | null; skipped: InboxQuestion | null; onUndo: () => void; onOpen: Open; foldRef: { current: HTMLButtonElement | null } }) {
  const here = usePassedUpAnswersHere();
  const fold = (
    <button type="button" ref={foldRef} className="ib-co-pu-fold" data-co-passed-up-fold={item.id} onClick={() => onOpen(item.thread_id)}>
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

/** The thread's own message head (parts/MessageHead.tsx), over a passed-up item: its ↩ and links open the thread. */
function ThreadHead({ message, thread, threadName, onOpen }: { message: InboxMessageWire; thread: InboxThread; threadName: string; onOpen: Open }) {
  const phone = usePhone();
  const open = () => onOpen(thread.thread_id);
  const acts = useRef(passedUpActs({ change: () => {}, tryPrototype: open, openThread: open, comments: { annotations: [], onSave: async () => false } }));
  const copy = useRef<CopyMenuHost>({ thread, phone, linkOf: (messageId) => threadLink(thread.thread_id, null, window.location.origin, messageId) });
  copy.current = { thread, phone, linkOf: (messageId) => threadLink(thread.thread_id, null, window.location.origin, messageId) };
  return <MessageView data={passedUpHeadData({ message, threadName, phone, acts, copy })} draw={drawMessageHead} />;
}

/**
 * A passed-up question's message, drawn whole as its thread draws it, over that thread's draft, with the thread's own
 * foot under it: Send, Edit draft, the open questions and the draft's line. `questions`: those passed up from this
 * message (each drawn once, the message once); its Send sends each one answered, each to the agent that asked.
 */
function QuestionCard({ message, questions, held, onSent, onOpen, decide, alone }: { message: InboxMessageWire; questions: readonly InboxQuestion[]; held: HeldThread; onSent: () => void; onOpen: Open; decide?: Decide; alone: boolean }) {
  const thread = held.thread;
  const q = questions[0]!;
  const phone = usePhone();
  // Saved on the worker's question as it is made: a reload keeps it, another device shows it, and its Send takes it.
  const here = usePassedUpAnswersHere();
  const openWorker = useContext(WorkerLinks);
  const idOf = (x: InboxQuestion) => `${message.id}/${x.key}`;
  const answerOf = (x: InboxQuestion) => here.answerOf(idOf(x), x);
  const answered = questions.filter((x) => answerOf(x));
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'failed' | 'uploading'>('idle');
  const [whyLeft, setWhyLeft] = useState<string | null>(null);
  const sending = sendState === 'sending' || here.sending;
  const away = questions.every((x) => here.sentAway(idOf(x)));
  const waits = questions.map((x) => here.lineOf(idOf(x))).find(Boolean) ?? null;
  // A picture, film or page the card names opens as in its thread (fileView.ts: full screen with its Reply, unless the
  // person chose side by side), in that thread's own viewer: a comment there is the thread's.
  const openFile = openWorker ? (file: { id: string; name: string }, focus: string | null = null, view: FileView | null = null, set: string | null = null) => void openWorker({ id: thread.thread_id, fileName: file.name, file: { id: file.id, version: 'current', focus, view, set } }) : undefined;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const sendRef = useRef<HTMLButtonElement | null>(null);
  const comments = usePassedUpComments({ thread, message, q, also: questions.slice(1), card: cardRef, openFile: openFile && ((file, focus, set) => openFile(file, focus, set ? 'full' : null, set)) });
  const [trying, setTrying] = useState<PrototypePress | null>(null);
  // Words being said into one of its fields: Send waits for them.
  const voice = useOtherFieldVoice();
  const going = away ? 0 : comments.chip.records.length;
  const send = async () => {
    if ((answered.length === 0 && going === 0) || sending || away || voice.busyNow()) return;
    onSent();
    setSendState('sending');
    let state: 'idle' | 'failed' | 'uploading' = 'idle';
    let why: string | null = null;
    for (const x of answered.length > 0 ? answered : questions) {
      const sent = await here.send(x).catch((): PassedUpSent => ({ left: true }));
      why ??= sent.line ?? null;
      if (sent.uploading) state = 'uploading';
      else if (sent.left) state = 'failed';
    }
    setWhyLeft(why);
    setSendState(state);
  };
  // The thread's own parts draw it; what they call is the chat's wiring (passedUpBody.ts).
  const wire: PassedUpWiring = {
    change: (key, next) => {
      const x = message.questions?.find((one) => one.key === key);
      if (!x) return;
      setSendState((now) => (now === 'sending' ? now : 'idle'));
      here.change(x, next);
    },
    openFile: openFile ? (file, view) => openFile(file, null, view ?? null) : undefined,
    openChoice: openFile ? (messageId, key, image, choice) => (viewerOpenedOver(thread.thread_id), openFile({ id: image.id, name: image.name }, null, 'full', optionSetAddress({ id: optionSetId(messageId, key) }, choice))) : undefined,
    tryPrototype: (key, question) => setTrying({ messageId: message.id, key, question }),
    openThread: () => onOpen(thread.thread_id),
    comments: comments.body,
  };
  const acts = useRef(passedUpActs(wire));
  acts.current = passedUpActs(wire);
  const name = agentName(message.author);
  const data = passedUpBodyData({ thread, message, answerOf: (x) => (message.questions ?? []).some((one) => one.key === x.key) ? answerOf(x) : x.answer, readOnly: sending || away, name, comments: sending || away ? null : comments.body, acts, only: alone ? q.key : undefined });
  const said = sendState === 'uploading' ? UPLOADING_LINE : sendState !== 'failed' ? null : whyLeft === null ? NOT_SENT : comments.chip.records.some((record) => record.unsaved) ? whyLeft : null;
  // The thread's foot (components/Thread.tsx): its buttons, its open questions, its draft's line, here for this message.
  const picks = (message.questions ?? []).filter((x) => answerOf(x) && !answerOf(x)!.skipped).length;
  const skipped = (message.questions ?? []).filter((x) => answerOf(x)?.skipped).length;
  // While it goes the Send stays (busy), so focus stays on it until the card folds.
  const draft = !away && (answered.length > 0 || going > 0 || sendState === 'sending');
  const unsent = { reply: false, picks, comments: going, skipped };
  const noteId = `ib-co-pu-draft-${message.id}`;
  const open = threadOpenQuestions(thread.messages, () => true).questions;
  const first = open[0];
  const deciding = first && decide?.available(thread.thread_id, first.id) ? { count: open.length, onDecide: () => decide.open(thread.thread_id, first.id, cardRef.current ?? document.body) } : null;
  const list = comments.chip.list;
  // The thread's Send, named for the chat's own lookups (its tests, the questions view).
  useLayoutEffect(() => sendRef.current?.setAttribute('data-co-passed-up-send', ''));
  return (
    <div ref={cardRef} className="ib-co-pu-card" data-co-passed-up-question={idOf(q)}>
      <CommentPictures thread={thread.thread_id} records={comments.records}>
        {voice.wrap(<MessageView data={data} draw={drawMessageBody} />)}
      </CommentPictures>
      <div className="ib-co-pu-foot">
        <div className="ib-acts ib-footrow" data-foot-row="">
          <div className="ib-footbtns" data-foot-buttons="">
            <ClosedReplyButtons phone={phone} draft={draft} draftCount={picks + skipped + going} draftWords={unsentWords(unsent, false)} footStatusIds={noteId}
              openBox={() => onOpen(thread.thread_id)} busy={sending || away || voice.busy} onSend={() => void send()} sendRef={sendRef} />
            {open.length > 0 && (
              <OpenQuestionsButton questions={open} decide={deciding} phone={phone} measure={() => new Map()} rowForm={phone ? 'count' : 'short'}
                onPick={(oq) => {
                  const field = oq.messageId === message.id ? cardRef.current?.querySelector<HTMLElement>(`[data-question-key="${CSS.escape(oq.key)}"]`) : null;
                  if (field) field.scrollIntoView({ block: 'center' });
                  else onOpen(thread.thread_id);
                }} />
            )}
          </div>
          {draft && !phone && (
            <div className="ib-footstatus" data-foot-status="">
              <DraftFootNote id={noteId} unsent={unsent} onComments={() => comments.chip.onList(list ? null : { at: null })} commentsOpen={!!list} />
            </div>
          )}
        </div>
        {list && (
          <div className="ib-annat ib-annfoot">
            <div className="ib-annat-in">
              <AnnotationsList {...comments.chip} at={list.at} press={list.press} onClose={() => comments.chip.onList(null)} />
            </div>
          </div>
        )}
        {(waits ?? said ?? comments.line) && (
          <span className="ib-co-pu-to" dir="auto">
            {waits ?? said ?? comments.line}
          </span>
        )}
      </div>
      {trying && createPortal(
        <DecisionPrototype proto={trying} held={held} answers={answerOf(message.questions?.find((x) => x.key === trying.key) ?? q)} onPick={(next) => wire.change(trying.key, next)} onClose={() => setTrying(null)} />,
        cardRef.current?.closest('.pn-inbox') ?? document.body,
      )}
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
        from_card: true,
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
    <div className="ib-co-pu-card ib-pc-slot" data-co-passed-up-plan={message.id}>
      <PlanCard message={message} plan={plan} state={state} share={share} live />
    </div>
  );
}

type View =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'gone' }
  | { kind: 'waiting'; held: HeldThread; message: InboxMessageWire; q: InboxQuestion | null }
  | { kind: 'folded'; message: InboxMessageWire; answer: string; at: string | null; /** Skipped on its card, its agent not told: Undo opens it again. */ skipped: InboxQuestion | null };

function viewOf(item: PassedUpItem, held: HeldThread | null, failed: boolean): View {
  const thread = held?.thread;
  if (!held || !thread) return failed ? { kind: 'failed' } : { kind: 'loading' };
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
  if (now.state === 'waiting') return { kind: 'waiting', held, message, q };
  if (q) return { kind: 'folded', message, answer: questionAnswer(q), at: questionAt(q, thread), skipped: inboxSkipUntold(q) ? q : null };
  const plan = inboxPlanStates(thread.messages, isInboxNote).get(item.id);
  const inWords = plan?.state === 'open' && plan.replied;
  const answer = now.state === 'replaced' ? 'Replaced' : inWords ? 'Answered in a reply' : plan?.state === 'sent_back' ? 'Sent back' : 'Started';
  return { kind: 'folded', message, answer, at: planReplyAt(thread, item.id, inWords), skipped: null };
}

/** The coordinator's reason for passing it up: its own words, under its name and time, as any message of its own. */
function Why({ why, at, by }: { why: string; at: string; by?: string }) {
  return (
    <div className="ib-co-pu-said" data-co-pu-why="">
      {by && (
        <div className="ib-co-pu-by">
          <span className="ib-co-pu-by-n" dir="auto">{by}</span>
          <span className="ib-co-pu-by-t">{whenTime(at)}</span>
        </div>
      )}
      <p className="ib-co-pu-why" dir="auto">{why}</p>
    </div>
  );
}

/**
 * One passed-up item, or the first of those passed up from one message (`siblings`, the rest): its message is drawn
 * once, as its thread draws it.
 */
export function PassedUpView({ item, siblings = [], line, onOpen, decide, alone = false, by }: { item: PassedUpItem; siblings?: readonly PassedUpItem[]; line: CoordinatorLine | null; onOpen: Open; decide?: Decide; /** In the chat's "Only the questions": drawn alone, as the thread's own questions view draws a card. */ alone?: boolean; /** The coordinator's name: its reason for passing it up is its own message. */ by?: string }) {
  const { held, failed, retry, client } = useWorkerThread(item, line?.row.last_at ?? null);
  const marks = useCoordinatorMarks(item.thread_id);
  const now = viewOf(item, held, failed);
  // Skipped and its agent not told: the card stays, as in its thread (Unskip, a note, its Send).
  const view: View = now.kind === 'folded' && now.skipped && held ? { kind: 'waiting', held, message: now.message, q: now.skipped } : now;
  const foldRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hadFocus = useRef(false);
  const folded = view.kind === 'folded';
  const permission = (view.kind === 'waiting' || view.kind === 'folded') && view.message.author.kind === 'agent' && isInboxPermissionSession(view.message.author.session);
  useEffect(() => {
    if (hadFocus.current) (folded ? foldRef.current ?? boxRef.current?.querySelector<HTMLElement>('.pc-rec-line') : boxRef.current?.querySelector<HTMLElement>('[data-question-control]'))?.focus();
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
    if (read) putSentAnswer(client, item.thread_id, read);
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
    case 'folded': {
      // An answer can beat the read of the worker. Never draw its old live buttons in a folded row.
      const state = view.message.questions?.[0]?.state;
      return (
        <>
          <div ref={boxRef} className="ib-co-pu" data-co-passed-up={item.id} data-co-passed-up-state="folded" {...marks}>
            {permission && held && (state === 'sent' || state === 'closed' || state === 'superseded')
              ? <ThreadPermissionCard attachCommand={held?.attach_command} message={view.message} thread={held.thread} machine={item.machine} onChanged={() => onSent(null)} />
              : <Folded message={view.message} item={item} answer={permission ? 'Answered' : view.answer} at={view.at} skipped={view.skipped} onUndo={noteFocus} onOpen={onOpen} foldRef={foldRef} />}
          </div>
          {/* Answered: the next one passed up from its message draws the message now. */}
          {siblings[0] && <PassedUpView item={siblings[0]} siblings={siblings.slice(1)} line={line} onOpen={onOpen} decide={decide} alone={alone} by={by} />}
        </>
      );
    }
    case 'waiting':
      return (
        <div ref={boxRef} className={alone ? 'ib-co-pu ib-qo-group' : 'ib-co-pu ib-message'} data-co-passed-up={item.id} data-co-passed-up-state="waiting" data-author={alone ? undefined : 'agent'} {...marks}>
          {item.why && item.why !== item.prompt && <Why why={item.why} at={item.at} by={by} />}
          {alone ? (
            <QuestionGroupHead message={view.message} shown={`${agentName(view.message.author)} · ${line ? titleOf(line.row) : 'its thread'}`} onJump={() => onOpen(item.thread_id)} />
          ) : (
            <ThreadHead message={view.message} thread={view.held.thread} threadName={line ? titleOf(line.row) : 'its thread'} onOpen={onOpen} />
          )}
          <div className={alone ? 'ib-qo-cards' : 'ib-msg'}>
          {permission ? <ThreadPermissionCard attachCommand={held?.attach_command} message={view.message} machine={item.machine} thread={view.held.thread} onChanged={() => onSent(null)} /> : view.q ? <QuestionCard message={view.message} questions={[view.q, ...siblingQuestions(view.message, siblings, view.q)]} held={view.held} onSent={noteFocus} onOpen={onOpen} decide={decide} alone={alone} /> : <PlanItem message={view.message} thread={view.held.thread} onOpen={onOpen} onSent={onSent} />}
          </div>
        </div>
      );
  }
}
