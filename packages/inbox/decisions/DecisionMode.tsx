/**
 * Decision mode (approval "inbox-decision-mode", direction A "Queue"; on unless Settings → Capabilities turns it off).
 *
 * One decision at a time in a large dialog over the dimmed Inbox, with the asking agent and a link to the thread in the header.
 * Each question is the thread's own card (DecisionCard.tsx). Its answer is the thread's draft, saved
 * through the existing picks route as the person answers (typed words after a pause, as in the thread).
 *
 * Nothing sends by itself (the owner, 2026-11-24), except a thread's only decision (the person, 2026-12-16: "if it's
 * just one question I'm answering in decision mode, it should automatically send"; singleDecision.ts): its pick sends,
 * the end screen says Sent, and the dialog closes. In the Inbox queue Send answers the visible card and advances.
 * Permission buttons send only their own request. In a thread the Send button sends other answers so far
 * through the existing reply route, one reply per agent session per thread (`sendTargetsOf`); what is not answered
 * stays open. Closing at any point keeps every answer as a draft on its card in the thread. After a Send the chip goes
 * Delivered, then Working, then Replied.
 *
 * Pictures open in the dialog's own viewer (ui ImageLightbox), and a question's prototypes in the thread's prototype
 * window, both over the dialog, so the person never leaves it. An attached file (not a picture) or a file the
 * message names opens beside the thread as from the thread's card: the dialog tucks into its pill meanwhile and comes
 * back on the same card once the file closes.
 *
 * Keys: 1–9 pick and Enter sends or accepts the recommended choice (decisionKeys.ts); Tab, Space, the arrows inside a
 * choice group, and Escape, which walks out one layer at a time (a field, the overview, then the dialog).
 */
import type { PrototypePress } from '../prototypes';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InboxDecision, InboxListRow, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { readInboxQuestionKind } from '@plannotator/core/inbox-types';
import { whenTime } from '@plannotator/core/inbox-format';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxApiError, InboxHeldError, inboxApi, type OutboxView } from '../api';
import { sendReadMs } from '../apiWrite';
import { awayThreadRead, farMachine, heldSendLine, outboxNotApplied, type HeldMark } from './farThread';
import { machineOf } from '../inboxUrl';
import { questionUploading } from '../questionUploads';
import { UPLOADING_LINE } from '../sendFailure';
import { replyKeysToRenew, type SendTarget, type SentContents } from '../sendTargets';
import { formatCount } from '../format';
import { HostMark, Icon } from '../icons';
import { outboxLine, outboxReadAskedAt } from '../machines';
import { prefersReducedMotion } from '../settle';
import { registerReloadFlush } from '../stalePage';
import { Tip } from '../components/Tip';
import { choicePictures, PicturesLightbox, type LightboxPictures } from '../choicePictures';
import { decidePicture, type DecidePicture } from '../app/decideViewer';
import { choiceSetOfPicture } from '../optionSets';
import { plainLabel } from '../folding';
import type { FileRef } from '../fileRefs';
import { usePickSave } from '../data/actions/picks';
import { useInboxQueryClient } from '../data/client';
import { changeThread, putThread, readThread } from '../data/queries/thread';
import { usePageLeave } from '../pageLeave';
import { createDecisionSaves, withPendingAnswers } from './saves';
import { QUESTION_CHANGED_WORDS, changedCard, changedLeft, questionChanged, sendFailure, sentRevisions, withThreadQuestions } from './questionChanged';
import { useReasonDrafts } from './reasonDrafts';
import { ReviewQuestionFoot } from './ReviewQuestionFoot';
import { ThreadPermissionCard } from '../components/ThreadPermissionCard';
import { DecisionCard, type CardBody } from './DecisionCard';
import { DecisionPrototype, useSittingThread } from './sittingThread';
import {
  afterSendOf,
  answerWords,
  emptyQueue,
  freshPicks,
  groupIds,
  groupKeyOf,
  groupKeys,
  groupSendTargets,
  headLine,
  isActionDecision,
  isPermissionDecision,
  isHandled,
  leftCount,
  markReplaced,
  mergeDecisions,
  nextId,
  placeAfter,
  previousId,
  putOff,
  replacementOf,
  sessionChips,
  sentAndNext,
  chipDomKey,
  type GroupSend,
  type QueueState,
  type SessionChip,
} from './model';
import { EndScreen, agentLabel, chipSend } from './EndScreen';
import { noteLeftBehind, watchCommentWrites } from '../commentSaves';
import { notSavedWithWhy, removedStillThere, saveFirst, unsavedOf, type ShownComment } from '../unsavedComments';
import { carriedComments, commentsWithQuestion, type CarriedComments } from '../coordinator/passedUpComments';
import { SENT_SHOWN_MS, noteOpenOn, singleOf } from './singleDecision';
import { skipCloses } from '../data/actions/picks';
import { pickKept } from '../data/actions/keptPicks';
import { newUuid } from '../uuid';
import { useOtherFieldVoice } from '../components/FieldVoice';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { useImeCancelHold } from '../shortcuts/imeCancelHold';
import { useDecisionKeys } from './decisionKeys';

/** The answer lands as a stamp before the card leaves (brief §7). */
const STAMP_MS = 350;

export interface DecisionModeProps {
  /** The dialog is on screen (false while tucked into the pill behind an open thread). */
  open: boolean;
  /** The latest projection (`GET /api/inbox/decisions`), null until read. */
  decisions: readonly InboxDecision[] | null;
  /** The projection could not be read (every try failed, `decisions` still null): said as a card's failed read is, with Try again. */
  readFailed?: boolean;
  onReadAgain?: () => void;
  /** The thread name while the card loads or the overview is open. */
  scope?: string | null;
  /** The list rows, by thread id: where a sent reply is (Delivered, Replied). */
  rows: ReadonlyMap<string, InboxListRow>;
  /** The writes held for linked computers, by key: a thread there gets its answers and Send through them (farThread.ts). */
  outbox?: ReadonlyMap<string, OutboxView>;
  /** Start on this decision. */
  start?: string | null;
  /** A new start: moves to `start` again. */
  startNonce?: number;
  /** A single worker card. Other questions and actions, even from the same author, stay in their drafts. */
  only?: string;
  /** From the Inbox list, the visible card is the entire reply. Advance after an explicit Send. */
  globalQueue?: boolean;
  /** Inside coordinator Review, the surrounding header stays available. */
  embedded?: { chat: string; later: () => void; source: (decision: InboxDecision, body: string, flush: () => void) => React.ReactNode };
  phone: boolean;
  /** Read the projection again now. */
  refresh: () => void;
  /** The event stream's question lines (a replaced question swaps on screen). */
  subscribeQuestions: (listener: (question: InboxQuestion) => void) => () => void;
  /**
   * Open the thread behind the dialog: decision mode tucks into a pill. A card's "Open the thread" names its question
   * (`<message id>`, `key`): the thread scrolls to that question's card and puts focus on its prompt; with no `key`
   * (the card's "N files in this message") it lands on the message itself. `file`: an attached file's id, or a file
   * the message names; the dialog comes back once it closes.
   */
  onTuck: (threadId: string, file?: string | (FileRef & { messageId: string }) | DecidePicture, question?: { messageId: string; key?: string }) => void;
  /** The sitting ends. */
  onClose: () => void;
  /** Tells the pill how many are left. */
  onLeft?: (left: number) => void;
  /**
   * Something went wrong while the dialog is closed or tucked away (a Send still on its way, an answer's save): the
   * window says so in its toast, the thread one press away.
   */
  onAway?: (notice: DecisionAwayNotice) => void;
  /** A sitting's one decision was sent and the dialog closed by itself: the window's toast offers Take back. */
  onSent?: (sent: DecisionSent) => void;
}

/** The reply that answered a sitting's one decision. */
export interface DecisionSent {
  replyId: string;
  decisionId: string;
  agent: string;
}

/** What the window tells about a sitting it no longer shows. */
export interface DecisionAwayNotice {
  /** `send`: a reply did not go (its answers are drafts in the thread); `save`: an answer; `reason`: a Can't do it's reason. */
  kind: 'send' | 'save' | 'reason';
  /** An answer of the thread is kept in this browser and saves at the next load. */
  kept?: boolean;
  threadId: string;
  /** The thread's subject, when known. */
  subject: string | null;
}

interface UndoEntry {
  id: string;
  kind: 'pick' | 'action' | 'later';
  before: QuestionAnswer | null;
  /** A Can't do it's reason: Undo puts it back under the card as its draft. */
  note?: string;
  /** When it was done (an action item's Done can be undone only inside its window). */
  at: number;
}

interface Banner {
  agent: string;
  withdrawn: boolean;
}

/** What one group's Send came to (`changed`: refused because a question changed after the window read it). */
type SendResult = 'sent' | 'draft' | 'failed' | 'changed';

/**
 * What a reply carries, for its key (`replyKeysToRenew`): each pick with its revision, so a changed answer (a new
 * pick is a new revision) takes a new key, and an unchanged retry replays the old one; and each action item whose
 * Done or Can't do it waits in the thread's draft, so one marked since takes a new key.
 */
function answersOf(target: SendTarget): string[] {
  return [
    ...target.questions.map((q) => `a:${q.message_id ?? target.message.id}/${q.key}@${q.revision}`),
    ...target.skip.map((q) => `s:${q.message_id ?? target.message.id}/${q.key}`),
    ...target.actions.map((a) => `x:${a.message_id ?? target.message.id}/${a.key}`),
  ];
}

/** The decision id of one of `answersOf`'s entries. */
function answerIdOf(entry: string): string {
  return entry.slice(2).replace(/@\d+$/, '');
}

/** A pick that answers a pick-one question at once (a choice, or Skip): the queue moves on when a click made it. */
function settlesAtOnce(decision: InboxDecision, before: QuestionAnswer | null, answer: QuestionAnswer | null): boolean {
  if (!answer) return false;
  if (answer.skipped) return !before?.skipped;
  if (readInboxQuestionKind(decision.question.kind) !== 'single' || answer.selected.length !== 1 || answer.other?.trim()) return false;
  return before?.selected[0] !== answer.selected[0] || !!before?.skipped;
}

export function DecisionMode(props: DecisionModeProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [queue, setQueue] = useState<QueueState>(() => ({ ...emptyQueue(), globalQueue: props.globalQueue }));
  const current = queue.current ? (queue.cache.get(queue.current) ?? null) : null;
  const sendKey = (decision: InboxDecision) => queue.globalQueue ? decision.id : groupKeyOf(decision);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const [sends, setSends] = useState<Map<string, GroupSend>>(new Map());
  const heldSince = useRef(new Map<string, number>());
  const sendsRef = useRef(sends);
  sendsRef.current = sends;
  /** The decisions each group's replies carried in this sitting (a follow-up answered later is not among them). */
  const [carried, setCarried] = useState<Map<string, Set<string>>>(new Map());
  /** Every decision a reply of this sitting carried. */
  const sentIds = useMemo(() => new Set([...carried.values()].flatMap((ids) => [...ids])), [carried]);
  const sentIdsRef = useRef(sentIds);
  sentIdsRef.current = sentIds;
  /** Sends on their way, by group: a second Send waits for the one on its way. */
  const inFlight = useRef(new Map<string, Promise<SendResult>>());
  /** The same groups as state, for what the render draws from them (the card's "Sending" lock, Undo, the Send button). */
  const [inFlightKeys, setInFlightKeys] = useState<ReadonlySet<string>>(() => new Set());
  /** Each reply's idempotency key and what it carried, by (group, message): a key is renewed when the answers change. */
  const sendKeys = useRef(new Map<string, string>());
  const sendContents = useRef(new Map<string, SentContents>());
  const rowsRef = useRef(props.rows);
  rowsRef.current = props.rows;
  const [undo, setUndo] = useState<UndoEntry[]>([]);
  const [stamp, setStamp] = useState<{ id: string; value: QuestionAnswer | 'done' | 'cant' } | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const pendingSwap = useRef<{ old: string; replacement: string } | null>(null);
  /** A replacement on its way: the sitting is not done while it is. */
  const [swapPending, setSwapPending] = useState(false);
  const [overview, setOverview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState<Map<string, boolean>>(new Map());
  const [lightbox, setLightbox] = useState<LightboxPictures | null>(null);
  /** The question whose prototypes are open over the dialog (`<message id>/<key>`). */
  const [proto, setProto] = useState<PrototypePress | null>(null);
  /** An action item's marks on their way, in order (a pick's answers go through `saves`). */
  const pickChain = useRef<Promise<void>>(Promise.resolve());
  /** Each decision's revision as the projection last said. */
  const revisions = useRef(new Map<string, number>());
  /** Action items whose mark is on its way to the server. */
  const pendingPicks = useRef(new Set<string>());
  const fieldOpenRef = useRef<(() => boolean) | null>(null);
  const escapedAt = useRef(0);
  const imeHold = useImeCancelHold();
  const reduced = prefersReducedMotion();
  const pickSave = usePickSave();
  const pickSaveRef = useRef(pickSave);
  pickSaveRef.current = pickSave;
  const client = useInboxQueryClient();
  const propsRef = useRef(props);
  propsRef.current = props;
  /** The dialog is gone (closed) or tucked into its pill: what goes wrong now is told by the window's toast. */
  const goneRef = useRef(false);
  const awayRef = useRef(!props.open);
  /** The sitting's one decision went: the end screen says Sent for a moment, then the dialog closes. */
  const [ended, setEnded] = useState(false);
  const sentOne = useRef<DecisionSent | null>(null);
  awayRef.current = goneRef.current || !props.open;

  // The sitting's thread, as the thread pane holds it: the card draws its message from there.
  const threadIdRef = useRef<string | null>(null);
  if (queue.globalQueue) threadIdRef.current = current?.thread.id ?? null;
  else if (props.decisions?.[0]) threadIdRef.current = props.decisions[0].thread.id;
  const sitting = useSittingThread(threadIdRef.current);
  const held = sitting.held;
  const heldRef = useRef(held);
  heldRef.current = held;
  const messageOf = (id: string): InboxMessageWire | undefined => held?.thread.messages.find((m) => m.id === id);
  /** How many answers' save failures the window's toast told: a Send that then sends nothing tells it only once. */
  const savesToldAway = useRef(0);
  /** The thread of the sitting, for the window's toast. */
  const away = (kind: DecisionAwayNotice['kind']) => {
    if (kind === 'save') savesToldAway.current += 1;
    const threadId = threadIdRef.current;
    if (threadId) propsRef.current.onAway?.({ kind, kept: !!heldRef.current?.thread.messages.some((m) => pickKept(m.id)), threadId, subject: heldRef.current?.thread.subject ?? propsRef.current.scope ?? null });
  };

  /** Answers given here and not yet saved (drawn at once; the saved copy replaces them). Kept when a save fails. */
  const [pending, setPending] = useState<ReadonlyMap<string, QuestionAnswer | null>>(new Map());
  // The thread's own save machinery (saves.ts): typed words after their pause, one save at a time, conflicts saved over.
  const [saves] = useState(() =>
    createDecisionSaves({
      pick: (save) => pickSaveRef.current.mutateAsync(save),
      threadOf: (id) => queueRef.current.cache.get(id)?.thread.id ?? threadIdRef.current ?? id.slice(0, id.indexOf('/')),
      known: (id) => {
        const slash = id.indexOf('/');
        const onThread = heldRef.current?.thread.messages.find((m) => m.id === id.slice(0, slash))?.questions?.find((q) => q.key === id.slice(slash + 1));
        return Math.max(revisions.current.get(id) ?? 0, queueRef.current.cache.get(id)?.question.revision ?? 0, onThread?.revision ?? 0);
      },
      onPending: (next) => {
        if (!goneRef.current) setPending(next);
      },
      onSaved: (id, questions) => {
        const saved = questions.find((q) => `${q.message_id}/${q.key}` === id);
        if (!saved) return;
        revisions.current.set(id, saved.revision);
        setQueue((current) => {
          const known = current.cache.get(id);
          return known ? { ...current, cache: new Map(current.cache).set(id, { ...known, question: saved }) } : current;
        });
      },
      onFailed: (id, message, refused) => {
        // A held pick refused there because the question changed: said plainly (heldPicks.ts), and Try again or Send
        // shows that card again before anything of its group is sent.
        if (questionChanged(refused)) refusedPicks.current.add(id);
        if (awayRef.current) away('save');
        else setError(message);
      },
      onChanged: () => propsRef.current.refresh(),
      // A thread on a linked computer that is away: the answer waits for it, and saying so goes once it applied there.
      onHeld: (_id, words) => sayHeld(words),
      outbox: () => propsRef.current.outbox?.values() ?? [],
      machine: farMachine,
    }),
  );
  /** Held picks refused on the linked computer because the question changed there (`<message id>/<key>`). */
  const refusedPicks = useRef(new Set<string>());
  /** What waits for a linked computer ("Waiting for Laptop: …"): a status, not an error; it goes once nothing waits. */
  const [heldNote, setHeldNote] = useState<string | null>(null);
  const sayHeld = (words: string) => {
    if (!awayRef.current) setHeldNote(words);
  };
  /** Action items' marks held for the linked computer, by outbox key: a Send made while it is away carries them. */
  const heldMarks = useRef(new Map<string, HeldMark>());
  /** An action item's mark: true when it is held for the linked computer the thread lives on (it settles later). */
  const markHeldAsSaved = async (held: HeldMark, write: Promise<unknown>): Promise<boolean> => {
    try {
      await write;
      return false;
    } catch (cause) {
      if (!(cause instanceof InboxHeldError)) throw cause;
      heldMarks.current.set(cause.outbox.key, held);
      sayHeld(cause.message);
      return true;
    }
  };
  // The outbox's frames settle held answers. A held mark delivered there: its reason's draft goes now (never before, so
  // a mark refused there keeps it). Refused or never applied: the card is open again with its reason, and says why.
  const settleHeldMarks = (entries: ReadonlyMap<string, OutboxView>) => {
    for (const [key, entry] of entries) {
      const held = heldMarks.current.get(key);
      if (!held || entry.state === 'queued' || entry.state === 'sending') continue;
      heldMarks.current.delete(key);
      const thread = queueRef.current.cache.get(held.id)?.thread.id;
      if (entry.state === 'delivered') {
        if (held.mark?.outcome === 'cant' && thread) reasons.clear(thread, held.id);
        continue;
      }
      if (held.mark) reopenAction(held.id);
      if (held.mark?.note && thread && !reasons.text(held.id)) reasons.type(thread, held.id, held.mark.note);
      setError(questionChanged(entry) ? QUESTION_CHANGED_WORDS : `Not saved. ${outboxLine(entry, farMachine(entry.machine))?.text ?? 'Not delivered.'}`);
      props.refresh();
    }
  };
  useEffect(() => {
    if (!props.outbox) return;
    saves.settleHeld(props.outbox.values());
    settleHeldMarks(props.outbox);
    // A Send held for that computer and refused there (or never sent): its chip says so with Try again, whatever the
    // notice does after, and its answers count as not sent again.
    for (const [group, state] of sendsRef.current) {
      const lost = state.kind === 'sent' ? state.held?.map((key) => props.outbox!.get(key)).find(outboxNotApplied) : undefined;
      if (!lost) continue;
      if (questionChanged(lost)) {
        setSend(group, { kind: 'failed', error: QUESTION_CHANGED_WORDS, changed: true });
        if (!awayRef.current) setError(QUESTION_CHANGED_WORDS);
      } else {
        setSend(group, { kind: 'failed', error: outboxLine(lost, farMachine(lost.machine))?.text ?? 'Not sent.' });
      }
      if (queueRef.current.globalQueue) {
        setQueue((q) => {
          const gone = new Map(q.gone);
          gone.delete(group);
          return { ...q, gone, current: q.current ?? group };
        });
        setError(questionChanged(lost) ? QUESTION_CHANGED_WORDS : outboxLine(lost, farMachine(lost.machine))?.text ?? 'Not sent.');
      }
      setCarried((current) => {
        const next = new Map(current);
        next.delete(group);
        return next;
      });
    }
    const machine = threadIdRef.current ? machineOf(threadIdRef.current) : null;
    const waiting = [...props.outbox.values()].some((entry) => entry.machine === machine && (entry.state === 'queued' || entry.state === 'sending'));
    if (!waiting) setHeldNote(null);
  }, [props.outbox, saves]);
  /** The reasons typed under "Can't do it…", drafts like every answer (reasonDrafts.ts). */
  const { reasons, texts: reasonTexts } = useReasonDrafts((message) => {
    if (awayRef.current) away('reason');
    else setError(message);
  });
  /** The answers not saved yet go into the held thread: the thread card shows the dialog's latest words at once. */
  const showPendingInThread = useCallback(() => {
    const pending = saves.pending();
    const threads = new Set([...pending.keys()].map((id) => queueRef.current.cache.get(id)?.thread.id));
    for (const id of threads) if (id) changeThread(client, id, (model) => withPendingAnswers(model, pending));
  }, [client, saves]);

  /** Typed words waiting for their pause are saved now (a click, Send, a move, the dialog closing). */
  const flushTyped = useCallback(() => {
    saves.flush();
    reasons.flush();
  }, [saves, reasons]);
  // The stale page notice's Reload (stalePage.ts) waits for every save; one not saved stops the reload (false).
  useEffect(
    () =>
      registerReloadFlush(async () => {
        const saved = await Promise.all([saves.settled(), reasons.settled()]);
        for (let seen = pickChain.current; ; seen = pickChain.current) {
          await seen;
          if (seen === pickChain.current) break;
        }
        return saved.every(Boolean);
      }),
    [saves, reasons],
  );
  // The page hiding or going (a reload, a closed tab, a phone switching apps): the words in their pause go now.
  usePageLeave(() => {
    saves.leave();
    reasons.leave();
  });
  // The dialog going (closed, or the window left decision mode): the words still waiting are saved, the thread card
  // shows what is still on its way, and an answer not saved goes again (a failure now is told by the window's toast).
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      awayRef.current = true;
      saves.flush();
      showPendingInThread();
      void saves.settled();
      void reasons.settled();
    };
  }, [saves, reasons, showPendingInThread]);

  // ── The dialog itself: a native modal <dialog>, shown while open. ──
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (props.open && !dialog.open) {
      try {
        if (props.embedded) dialog.show();
        else dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (!props.open && dialog.open) dialog.close();
  }, [props.open]);
  // Tucked into the pill, the words waiting are saved (the thread behind shows them as its draft, at once).
  useEffect(() => {
    if (props.open) return;
    flushTyped();
    showPendingInThread();
  }, [props.open, flushTyped, showPendingInThread]);

  // ── The projection folded in. ──
  useEffect(() => {
    if (!props.decisions) return;
    // The card on screen left the projection without the person's answer: ask its thread why
    // (the agent replaced it, or the thread was archived or answered elsewhere).
    const shown = queueRef.current.current;
    if (shown && !props.decisions.some((d) => d.id === shown) && !queueRef.current.gone.has(shown) && !isHandled(queueRef.current, shown)) void checkGone(shown);
    setQueue((current) => {
      // An answer not saved yet (on its way, or refused and kept) keeps its card as the person left it.
      let next = mergeDecisions(current, props.decisions!, sentIdsRef.current, new Set([...pendingPicks.current, ...saves.pending().keys()]));
      for (const d of props.decisions!) revisions.current.set(d.id, Math.max(revisions.current.get(d.id) ?? 0, d.question.revision));
      const nonce = props.startNonce ?? 0;
      if (props.start && appliedStart.current !== nonce && next.order.includes(props.start)) {
        appliedStart.current = nonce;
        return { ...next, current: props.start, later: new Set([...next.later].filter((l) => l !== props.start)) };
      }
      const swap = pendingSwap.current;
      if (swap && next.cache.has(swap.replacement)) {
        pendingSwap.current = null;
        swapDoneRef.current = true;
        next = placeAfter(next, swap.replacement, swap.old);
        if (next.current === swap.old || next.current === null || isHandled(next, next.current)) next = { ...next, current: swap.replacement };
      }
      return next;
    });
    if (swapDoneRef.current) {
      swapDoneRef.current = false;
      setSwapPending(false);
    }
  }, [props.decisions, props.start, props.startNonce]);
  const appliedStart = useRef<number | null>(null);
  const swapDoneRef = useRef(false);

  // A replacement on its way counts as one left (the pill and the end screen wait for it).
  useEffect(() => props.onLeft?.(leftCount(queue) + (swapPending ? 1 : 0)), [queue, swapPending, props.onLeft]);
  // A replacement that never comes (answered elsewhere, or not this session's): the queue goes on without it.
  useEffect(() => {
    if (!swapPending) return;
    const timer = setTimeout(() => {
      pendingSwap.current = null;
      setSwapPending(false);
    }, 8000);
    return () => clearTimeout(timer);
  }, [swapPending]);

  // ── A question the agent replaced while the queue held it. ──
  const onReplaced = useCallback(
    (question: InboxQuestion) => {
      if (question.state !== 'superseded') return;
      const id = `${question.message_id}/${question.key}`;
      const state = queueRef.current;
      if (!state.order.includes(id) || state.gone.get(id) === 'replaced') return;
      if (propsRef.current.only === id) {
        // A new question needs its own disclosure and answer.
        propsRef.current.onClose();
        return;
      }
      const replacement = replacementOf(question);
      const old = state.cache.get(id);
      setQueue((current) => markReplaced(current, question));
      if (state.current === id) {
        setBanner({ agent: old ? agentLabel(old) : 'The agent', withdrawn: replacement === null });
        if (replacement) {
          pendingSwap.current = { old: id, replacement };
          setSwapPending(true);
        } else setQueue((current) => ({ ...current, current: nextId(current, id) }));
      }
      props.refresh();
    },
    [props.refresh],
  );
  useEffect(() => props.subscribeQuestions(onReplaced), [props.subscribeQuestions, onReplaced]);

  /** Why the card on screen left: replaced (the banner and the swap), else it stays where it is. */
  const checkGone = async (id: string) => {
    const decision = queueRef.current.cache.get(id);
    if (!decision) return;
    try {
      const { thread } = await inboxApi.thread(decision.thread.id);
      const question = thread.messages.flatMap((m) => [...(m.questions ?? []), ...(m.actions ?? [])]).find((q) => `${q.message_id}/${q.key}` === id);
      if (question?.state === 'superseded') return onReplaced(question);
    } catch {
      // The thread is gone (deleted): the next card.
    }
    setQueue((current) => (current.current === id ? { ...current, current: nextId(current, id) } : current));
  };

  // ── Send: only when the person presses it. ──
  /** Whether a thread's reply goes from the thread: a reply draft, or comments waiting for the thread's Send. */
  const setSend = (key: string, value: GroupSend) => setSends((current) => new Map(current).set(key, value));

  /**
   * Send one group's reply: `sent` (or nothing was left to send), `draft` (the thread's reply goes from the
   * thread), or `failed`. A send already on its way is the one awaited.
   */
  const sendGroup = useCallback((key: string): Promise<SendResult> => {
    const running = inFlight.current.get(key);
    if (running) return running;
    const run = sendOnce(key);
    inFlight.current.set(key, run);
    setInFlightKeys((current) => new Set(current).add(key));
    void run.finally(() => {
      inFlight.current.delete(key);
      setInFlightKeys((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    });
    return run;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.refresh]);

  /** Why a comment stopped the Send just pressed. */
  const blockedWhy = useRef<string | null>(null);
  const sendOnce = async (key: string): Promise<SendResult> => {
    const state = queueRef.current;
    const only = state.globalQueue ? key : propsRef.current.only;
    const first = groupIds(state, key).map((id) => state.cache.get(id)).find((d): d is InboxDecision => d !== undefined);
    if (!first) return 'sent';
    const before = sendsRef.current.get(key) ?? { kind: 'waiting' as const };
    setSend(key, { kind: 'sending' });
    /** The replies of this group (one per message) that went, of how many. */
    let replies = { went: 0, of: 0 };
    try {
      await pickChain.current;
      // A thread whose reply goes from the thread (a reply draft, comments waiting): never from here. Both are
      // read fresh (the draft, and the thread's own row for its comments); a read that fails sends nothing.
      let draft: { draft: unknown };
      let model: Awaited<ReturnType<typeof inboxApi.thread>>;
      try {
        [draft, model] = await Promise.all([inboxApi.replyDraft(first.thread.id), inboxApi.thread(first.thread.id, sendReadMs())]);
      } catch (cause) {
        // Its linked computer away: sent from the thread as held here, and the reply waits for it (farThread.ts).
        const kept = awayThreadRead(cause, first.thread.id, heldRef.current, { picks: saves.heldPicks(), marks: [...heldMarks.current.values()] }, rowsRef.current.get(first.thread.id)?.unsent?.reply_at ?? null);
        if (!kept) {
          setSend(key, { kind: 'failed', error: "Couldn't check the thread for a draft reply, so nothing was sent." });
          return 'failed';
        }
        [draft, model] = kept;
      }
      const reply = draft.draft !== null && draft.draft !== undefined;
      // The thread's own row is the fresh count; an older Inbox without it falls back to the list's row.
      let comments = (model.row !== undefined ? model.row?.unsent?.comments : rowsRef.current.get(first.thread.id)?.unsent?.comments) ?? 0;
      const { thread } = model;
      const targets = groupSendTargets(thread, first.session.key, only);
      // The comments on these questions go with their answers, as the thread's Send takes them (passedUpComments.ts);
      // others waiting in the thread, or a reply's words, send from the thread.
      const none: CarriedComments = { records: [], input: {} };
      let carried: CarriedComments[] = targets.map(() => none);
      const goesWith = (target: SendTarget) => (records: readonly ShownComment[]) => target.questions.flatMap((q) => commentsWithQuestion(records, thread, target.message.id, q.key));
      const mine = (records: readonly ShownComment[]) => targets.flatMap((target) => [...goesWith(target)(records)]);
      const unsaved = mine(unsavedOf(first.thread.id)).length > 0;
      if (comments > 0 || unsaved) {
        const watch = watchCommentWrites();
        const blocked = await saveFirst(first.thread.id, mine);
        const writes = await watch.settled();
        watch.stop();
        if (blocked) {
          // The question it is on comes back, with the comment in its list.
          const on = targets.flatMap((target) => target.questions.map((q) => ({ id: `${target.message.id}/${q.key}`, has: commentsWithQuestion([blocked], thread, target.message.id, q.key).length > 0 }))).find((q) => q.has);
          if (on) setQueue((q) => (q.cache.has(on.id) ? { ...q, current: on.id } : q));
          blockedWhy.current = notSavedWithWhy(blocked);
          setSend(key, { kind: 'failed', error: notSavedWithWhy(blocked), why: notSavedWithWhy(blocked) });
          return 'failed';
        }
        // Those just saved are in the thread's count too.
        if (unsaved) comments = (await inboxApi.thread(first.thread.id, sendReadMs()).catch(() => null))?.row?.unsent?.comments ?? comments;
        carried = await Promise.all(targets.map((target) => carriedComments(thread, target.message.id, target.questions.map((q) => q.key), writes)));
      }
      if (comments > 0) comments -= await removedStillThere(first.thread.id);
      // Review sends only the visible question. Its chat draft remains in the mounted composer.
      if ((reply && first.thread.id !== propsRef.current.embedded?.chat) || comments > carried.reduce((n, c) => n + c.records.length, 0)) {
        setSend(key, { kind: 'draft' });
        return 'draft';
      }
      if (targets.length === 0) {
        // Sent from the thread meanwhile: nothing left here.
        setSend(key, before.kind === 'sent' ? before : { kind: 'waiting' });
        props.refresh();
        return 'sent';
      }
      let sentAt: string | null = null;
      /** Replies held for the linked computer the thread lives on, by outbox key: its chip says so until they land. */
      const held: string[] = [];
      replies = { went: 0, of: targets.length };
      for (const [at, target] of targets.entries()) {
        const keyId = `${key}\u0002${target.message.id}`;
        const contents: SentContents = { value: target.message.id, answers: answersOf(target) };
        const last = sendContents.current.get(keyId);
        // A replay of a key answers the reply it wrote: a changed answer (a new revision) takes a new key.
        // A reply held for another computer that surely never applied there (refused, cancelled, unlinked before it
        // went) takes a new key too, so Try again sends it; one that may have applied keeps its key.
        // The outbox as it is now (`sendGroup` keeps the first render's `sendOnce`, so never this render's props).
        const heldBefore = propsRef.current.outbox?.get(sendKeys.current.get(keyId) ?? '');
        const renew = !sendKeys.current.has(keyId) || outboxNotApplied(heldBefore) || (last !== undefined && replyKeysToRenew(new Map([[keyId, last]]), new Map([[keyId, contents]])).length > 0);
        if (renew) sendKeys.current.set(keyId, newUuid());
        sendContents.current.set(keyId, contents);
        noteLeftBehind(sendKeys.current.get(keyId)!, new Set(goesWith(target)(unsavedOf(first.thread.id)).map((record) => record.id)).size);
        const result = await inboxApi.reply(target.message.id, {
          idempotency_key: sendKeys.current.get(keyId)!,
          words: '',
          questions: target.questions,
          from_card: true,
          ...(target.skip.length > 0 ? { skip: target.skip } : {}),
          // The session's Done and Can't do it waiting in the thread's draft go with its answers, as picks do.
          ...(target.actions.length > 0 ? { actions: target.actions } : {}),
          ...carried[at]!.input,
        });
        const created = (result.reply as { created_at?: unknown } | null)?.created_at;
        if (typeof created === 'string') sentAt = created;
        const replyId = (result.reply as { id?: unknown } | null)?.id;
        if (typeof replyId === 'string' && !result.held) sentOne.current = { replyId, decisionId: first.id, agent: agentLabel(first) };
        if (result.held) {
          held.push(result.held.key);
          heldSince.current.set(result.held.key, performance.now());
        }
        // What this reply took, so a follow-up answered later is told apart from it.
        const ids = contents.answers.map(answerIdOf);
        setCarried((current) => new Map(current).set(key, new Set([...(current.get(key) ?? []), ...ids])));
        replies.went += 1;
      }
      setSend(key, { kind: 'sent', at: sentAt ?? new Date().toISOString(), ...(held.length > 0 ? { held } : {}) });
      if (!held.length) setSaid(`Sent ${agentLabel(first)} your answers.`);
      if (state.globalQueue) setQueue((q) => sentAndNext(q, key));
      props.refresh();
      return 'sent';
    } catch (cause) {
      // One reply went and another did not: the chip says how much went, never "Not sent". A question changed after
      // the window read it (another window answered it) and nothing went: said plainly; Try again shows it.
      const failure = sendFailure(cause, replies.went, replies.of);
      setSend(key, failure.send);
      props.refresh();
      return failure.result;
    }
  };

  /** The groups the Send button sends: each one with an answer no reply of this sitting carried yet. */
  const sendableKeys = groupKeys(queue).filter((key) => freshPicks(queue, key, carried.get(key)).length > 0);
  const answeredCount = sendableKeys.reduce((n, key) => n + freshPicks(queue, key, carried.get(key)).length, 0);
  const sendingAny = inFlightKeys.size > 0;
  // Only a successful press can finish the sitting. A refresh, an empty first read or a pick
  // reaching the end of the queue must never close it. Read the queue after React has applied
  // every group's carried answers (including the Inbox queue's sentAndNext).
  const [finishSend, setFinishSend] = useState(false);
  /** The answers a pressed Send is sending: the end screen keeps its words until they are out. */
  const [goingOut, setGoingOut] = useState<number | null>(null);
  useLayoutEffect(() => {
    // A full read omits delivered replies. Remember delivery even after the frame
    // disappears, but don't mistake a read from before Send for confirmation.
    const asked = props.outbox && outboxReadAskedAt(props.outbox);
    for (const [key, since] of heldSince.current) {
      const entry = props.outbox?.get(key);
      if (entry?.state === 'delivered' || (!entry && asked != null && asked > since)) heldSince.current.delete(key);
    }
    if (!finishSend) return;
    const waiting = [...sends.values()].some((s) => s.kind === 'sent' && s.held?.some((key) => heldSince.current.has(key)));
    if (waiting && !leftCount(queue) && props.open) return;
    setFinishSend(false);
    if (!props.open || swapPending || sendingAny || answeredCount || [...sends.values()].some((s) => s.kind === 'failed' || s.kind === 'draft')) return;
    // Review keeps its header up. The refreshed queue hands off to the next result.
    if (!leftCount(queue)) {
      if (!queue.globalQueue) setEnded(true);
      else if (!props.embedded) close();
    } else if (current && sentIds.has(current.id)) advance(current.id);
  }, [finishSend, sends, props.outbox, props.open, queue, swapPending, sendingAny, answeredCount, current, sentIds]);
  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => closeRef.current(), SENT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [ended]);
  /** An Other answer being dictated: Send waits for its words. */
  const otherVoice = useOtherFieldVoice();
  /**
   * Send these groups. Every answer on the cards is saved first (the thread's rounds, pickQueue.ts `forSend`): one that
   * cannot be saved sends nothing and says so, never a reply without an answer the person can see. Closed or tucked
   * away meanwhile, a failure is told by the window's toast.
   */
  const sendGroups = async (keys: readonly string[]) => {
    // An Other answer still being dictated: every way to send (Send, a strip's Try again) waits for its words.
    if (otherVoice.busyNow()) return;
    // A picture still uploading into one of these threads' cards: as the thread's Send, say so and send nothing yet.
    const state = queueRef.current;
    if (keys.some((key) => groupIds(state, key).some((id) => { const thread = state.cache.get(id)?.thread.id; return !!thread && questionUploading(thread); }))) {
      setError(UPLOADING_LINE);
      return;
    }
    setError(null);
    // A click can have a delayed move queued. Do not let it take the card away on failure.
    stopLanding();
    setStamp(null);
    const told = savesToldAway.current;
    const release = await saves.forSend();
    if (!release) {
      // Away, the answer's own save notice tells it (it is not a draft in the thread): once, said here if not yet.
      if (awayRef.current) {
        if (savesToldAway.current === told) away('save');
      } else setError('An answer was not saved, so nothing was sent.');
      return;
    }
    let results: SendResult[];
    setGoingOut(answeredCount);
    blockedWhy.current = null;
    try {
      results = await Promise.all(keys.map((key) => sendGroup(key)));
    } finally {
      release();
      setGoingOut(null);
    }
    const failed = results.filter((r) => r === 'failed' || r === 'changed').length;
    // A reply draft waiting in the thread (`draft`) sends from there: the chip says so, the toast once away.
    if (awayRef.current) {
      if (failed > 0 || results.includes('draft')) away('send');
    } else if (failed > 0 && !results.includes('failed')) setError(QUESTION_CHANGED_WORDS);
    else if (failed === 1 && blockedWhy.current) setError(blockedWhy.current);
    else if (failed > 0) setError(`${failed === 1 ? 'A reply was' : `${formatCount(failed)} replies were`} not sent. Your answers wait as drafts in the thread.`);
    else if (results.length && results.every((r) => r === 'sent')) setFinishSend(true);
    // A pointer pick can already have advanced to the draft summary before Send.
    if (failed && !awayRef.current && !queueRef.current.current) {
      const key = keys[results.findIndex((r) => r === 'failed' || r === 'changed')]!;
      const id = freshPicks(state, key, carried.get(key))[0];
      if (id) goTo(id);
    }
  };
  /**
   * A group whose send would carry an answer the person has not seen: its Send was refused because a question changed,
   * or a held pick of it was refused there for that. Try again and Send show that question again and send nothing of it.
   */
  const mustShow = (key: string): boolean => {
    const state = sendsRef.current.get(key);
    if (state?.kind === 'failed' && state.changed) return true;
    return groupIds(queueRef.current, key).some((id) => refusedPicks.current.has(id));
  };
  /** A chip's Try again: sends again, except after "This question changed", where it shows that question first. */
  const tryAgain = (key: string) => {
    if (mustShow(key)) void showChanged(key);
    else void sendGroups([key]);
  };
  /** Groups whose changed question is being read again (a second press waits for it). */
  const reading = useRef(new Set<string>());
  /**
   * Try again after "This question changed": nothing is sent. The thread is read again (this window's copy is stale),
   * and that question's card comes back with the answer the thread holds now; the person keeps it or picks another,
   * and only their Send sends. A read that fails changes nothing: the chip keeps its Try again.
   */
  const showChanged = async (key: string) => {
    const ids = groupIds(queueRef.current, key);
    const threadId = ids.length > 0 ? queueRef.current.cache.get(ids[0]!)?.thread.id : undefined;
    if (!threadId || reading.current.has(key)) return;
    reading.current.add(key);
    try {
      const model = await readThread(threadId, sendReadMs());
      putThread(client, threadId, model);
      const sent = sentRevisions([...sendContents.current].flatMap(([keyId, contents]) => (keyId.startsWith(`${key}\u0002`) ? contents.answers : [])));
      const id = changedCard(ids, refusedPicks.current, sent, model.thread) ?? ids[0]!;
      for (const m of model.thread.messages) {
        for (const q of m.questions ?? []) {
          const qid = `${m.id}/${q.key}`;
          revisions.current.set(qid, Math.max(revisions.current.get(qid) ?? 0, q.revision));
        }
      }
      const waiting = saves.pending();
      setQueue((current) => withThreadQuestions(current, model.thread, ids.filter((i) => !waiting.has(i))));
      // Only the card shown is seen: the group's other changed questions stay marked, so the next Send shows the next.
      // (A refused reply's own revisions count only while its chip says so: once a card was shown, the marks do.)
      const state = sendsRef.current.get(key);
      const left = changedLeft(ids, id, refusedPicks.current, state?.kind === 'failed' && state.changed ? sent : new Map(), model.thread);
      for (const i of ids) refusedPicks.current.delete(i);
      for (const i of left) refusedPicks.current.add(i);
      // A chip that failed is waiting again; any other keeps what it says.
      if (sendsRef.current.get(key)?.kind === 'failed') setSend(key, { kind: 'waiting' });
      setError(null);
      goTo(id);
      props.refresh();
    } catch {
      // Not read: nothing changes, and Try again stays.
    } finally {
      reading.current.delete(key);
    }
  };
  /**
   * The Send button: what is answered goes, one reply per agent; what is not stays open. A group that must show its
   * changed question first (`mustShow`) sends nothing: its card comes back, as Try again does, and the rest go.
   */
  const sendAnswered = async () => {
    const shown = sendableKeys.filter(mustShow);
    const rest = sendableKeys.filter((key) => !shown.includes(key));
    await Promise.all(shown.map((key) => showChanged(key)));
    if (rest.length > 0 || shown.length === 0) await sendGroups(rest);
  };

  // ── After a Send: is the agent working on it? (its connection, every 3 s while open) ──
  useEffect(() => {
    // The Inbox queue can span every agent. Do not poll each session after answering.
    if (!props.open || props.globalQueue) return;
    const watch = () => {
      for (const [key, state] of sendsRef.current) {
        if (state.kind !== 'sent') continue;
        const first = groupIds(queueRef.current, key).map((id) => queueRef.current.cache.get(id)).find(Boolean);
        if (!first || !first.session.session) continue;
        const row = props.rows.get(first.thread.id);
        if (afterSendOf(row, state.at, null) === 'replied') continue;
        void inboxApi
          .sessions(first.thread.id, first.session.session)
          .then((model) => setBusy((current) => new Map(current).set(key, model.asker?.connection?.busy === true)))
          .catch(() => {});
      }
    };
    watch();
    const timer = setInterval(watch, 3000);
    return () => clearInterval(timer);
  }, [props.open, props.rows, props.globalQueue]);

  // ── Moving through the queue. ──
  /** The next card after `from`: only while `from` is still on screen (the person may have gone elsewhere since). */
  const advance = (from: string) => {
    setQueue((current) => (current.current === from ? { ...current, current: nextId(current, from) } : current));
  };
  /** An answer's move to the next card, while its stamp shows. */
  const landing = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The person moved since (Undo, another card, the card open again): that answer's move never comes. */
  const stopLanding = () => {
    if (landing.current !== null) clearTimeout(landing.current);
    landing.current = null;
  };
  /** Move to another card: the words waiting are saved first. */
  const goTo = (id: string) => {
    stopLanding();
    flushTyped();
    setBanner(null);
    setStamp(null);
    setQueue((state) => ({ ...state, current: id }));
  };

  const land = (id: string, value: QuestionAnswer | 'done' | 'cant', words: string) => {
    setStamp({ id, value });
    setBanner(null);
    const left = leftCount(queueRef.current) - (isHandled(queueRef.current, id) ? 0 : 1);
    const only = singleOf(queueRef.current) === id;
    setSaid(only ? `Answered: ${words}.` : `Answered: ${words}. ${left === 0 ? 'Nothing left.' : `${formatCount(Math.max(0, left))} left.`} It waits as a draft until you send.`);
    stopLanding();
    landing.current = setTimeout(
      () => {
        landing.current = null;
        setStamp((current) => (current?.id === id ? null : current));
        // Another decision may have joined during the stamp: then it is a sitting like any other.
        if (only && singleOf(queueRef.current) === id) void sendSingle(id, value);
        else advance(id);
      },
      reduced ? 0 : STAMP_MS,
    );
  };

  /**
   * A sitting's one decision was answered: it goes by itself. With its note open the person may still be writing, so it
   * waits on its card for Send; Skip is the last press either way. A Skip with no note told no one, or (Stopped) told
   * its agent as it was saved: nothing to send, the dialog closes. One not saved, or held for another computer, stays.
   */
  const sendSingle = async (id: string, value: QuestionAnswer | 'done' | 'cant') => {
    const decision = queueRef.current.cache.get(id);
    if (!decision) return;
    const skip = typeof value === 'object' && value.skipped === true;
    if (!skip && noteOpenOn(dialogRef.current)) return;
    if (!skip || !skipCloses(decision.question, null, value)) return tryAgain(sendKey(decision));
    const release = await saves.forSend();
    release?.();
    if (release && saves.heldPicks().length === 0) closeRef.current();
  };

  /** The card is handled (or open again) now, as the person answered; the saved copy replaces it. */
  const drawAnswer = (id: string, answer: QuestionAnswer | null) => {
    setError(null);
    setQueue((current) => {
      const known = current.cache.get(id);
      if (!known) return current;
      const cache = new Map(current.cache).set(id, { ...known, question: { ...known.question, state: answer ? 'picked' : 'open', answer } });
      return { ...current, cache, later: answer ? new Set([...current.later].filter((l) => l !== id)) : current.later };
    });
  };

  /** A change on a question card (its draft): typed words wait for their pause, a click saves at once (saves.ts). */
  const changeAnswer = (decision: InboxDecision, key: string, answer: QuestionAnswer | null, pointer: boolean) => {
    const id = `${decision.message.id}/${key}`;
    if (id !== decision.id || sendingNow(decision)) return;
    const onThread = messageOf(decision.message.id)?.questions?.find((q) => q.key === key);
    const only = singleOf(queueRef.current) === id;
    const { before, typed } = saves.change(id, answer, onThread?.answer ?? decision.question.answer ?? null, onThread?.suggested_text ?? decision.question.suggested_text, (was) => only && skipCloses(decision.question, was, answer));
    // Answered again on its card: a refusal of its earlier pick no longer stands for it.
    refusedPicks.current.delete(id);
    drawAnswer(id, answer);
    if (typed) return;
    setUndo((stack) => [...stack, { id, kind: 'pick', before, at: Date.now() }]);
    // A pick-one choice or a Skip by a click or a tap answers the card: the next one rises, as before.
    if (!queue.globalQueue && (pointer || (only && answer?.skipped)) && settlesAtOnce(decision, before, answer)) land(id, answer!, answerWords(answer));
  };

  /** An action item's card open again (Undo, or its mark refused on the computer the thread lives on). */
  const reopenAction = (id: string) => {
    stopLanding();
    setQueue((current) => {
      const known = current.cache.get(id);
      if (!known) return current;
      const cache = new Map(current.cache).set(id, { ...known, question: { ...known.question, state: 'open', action_result: null } });
      const gone = new Map(current.gone);
      gone.delete(id);
      return { ...current, cache, gone, current: id };
    });
    setStamp(null);
  };

  /** An action item's Done or Can't do it: it waits in the thread's draft, as the thread's own checklist does. */
  const act = (id: string, mark: { outcome: 'done' | 'cant'; note?: string }) => {
    const decision = queueRef.current.cache.get(id);
    if (!decision) return;
    flushTyped();
    setUndo((stack) => [...stack, { id, kind: 'action', before: null, at: Date.now(), ...(mark.note ? { note: mark.note } : {}) }]);
    setQueue((current) => {
      const cache = new Map(current.cache);
      const action_result = { ...mark, note: mark.note ?? null, at: new Date().toISOString(), by: 'person' as const, staged: true };
      cache.set(id, { ...decision, question: { ...decision.question, state: 'picked', action_result } });
      return { ...current, cache, later: new Set([...current.later].filter((l) => l !== id)) };
    });
    pendingPicks.current.add(id);
    pickChain.current = pickChain.current.then(async () => {
      try {
        const held = await markHeldAsSaved({ id, mark }, inboxApi.markAction(decision.message.id, decision.question.key, mark, true));
        // The reason now waits as the mark's note: its own draft goes (Undo puts it back). That write failing is
        // never told and never stops a reload: the reason already went with the mark (it is tried again quietly).
        // Held for another computer, it goes once the mark lands there (settleHeldMarks).
        if (!held && mark.outcome === 'cant' && reasons.text(id)) reasons.clear(decision.thread.id, id);
      } catch (cause) {
        setError(cause instanceof InboxApiError ? cause.message : 'That was not saved.');
        props.refresh();
      } finally {
        pendingPicks.current.delete(id);
      }
    });
    if (!queue.globalQueue) land(id, mark.outcome, mark.outcome === 'done' ? 'Done' : "Can't do it");
  };

  const later = (id: string) => {
    flushTyped();
    setUndo((stack) => [...stack, { id, kind: 'later', before: null, at: Date.now() }]);
    setBanner(null);
    setQueue((current) => putOff(current, id));
    setSaid('Put off until the end.');
  };

  /** A group whose reply is on its way: its cards take no pick until it lands (a pick would race the Send). */
  const sendingNow = (decision: InboxDecision) => sendsRef.current.get(sendKey(decision))?.kind === 'sending' || inFlight.current.has(sendKey(decision));

  /** Whether the last step can still be undone: not once its reply went. */
  const canUndo = (entry: UndoEntry | undefined): boolean => {
    if (!entry) return false;
    const decision = queue.cache.get(entry.id);
    if (!decision) return false;
    if (sentIds.has(entry.id) || queue.gone.get(entry.id) === 'sent') return false;
    return !(sends.get(sendKey(decision))?.kind === 'sending' || inFlightKeys.has(sendKey(decision)));
  };

  const undoLast = () => {
    const entry = undo.at(-1);
    if (!canUndo(entry)) return;
    stopLanding();
    flushTyped();
    setUndo((stack) => stack.slice(0, -1));
    const decision = queueRef.current.cache.get(entry!.id)!;
    if (entry!.kind === 'action') {
      // The mark waits in the draft: taking it back is one more save.
      pickChain.current = pickChain.current.then(async () => {
        try {
          await markHeldAsSaved({ id: entry!.id, mark: null }, inboxApi.markAction(decision.message.id, decision.question.key, null, true));
          // A Can't do it taken back: its reason is the card's draft again, never lost with the mark.
          if (entry!.note && !reasons.text(entry!.id)) {
            reasons.type(decision.thread.id, entry!.id, entry!.note);
            reasons.flush();
          }
          reopenAction(entry!.id);
          setError(null);
          setSaid('Undone.');
        } catch (cause) {
          setError(cause instanceof InboxApiError ? `Not undone: ${cause.message}` : 'Not undone.');
          props.refresh();
        }
      });
      return;
    }
    if (entry!.kind === 'pick') {
      saves.put(entry!.id, entry!.before);
      drawAnswer(entry!.id, entry!.before);
    }
    if (entry!.kind === 'later') setQueue((current) => ({ ...current, later: new Set([...current.later].filter((l) => l !== entry!.id)) }));
    setStamp(null);
    setQueue((current) => ({ ...current, current: entry!.id }));
    setSaid('Undone.');
  };

  /** Close: nothing is asked and nothing is sent; every answer stays a draft on its card in the thread. */
  const close = () => {
    flushTyped();
    props.onClose();
    if (ended && sentOne.current && singleOf(queue)) props.onSent?.(sentOne.current);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  /** Escape: one layer at a time (focus in a field lets go of it first). */
  const escape = () => {
    if (lightbox || proto) return;
    if (fieldOpenRef.current?.()) return;
    if (overview) return setOverview(false);
    close();
  };
  useDecisionKeys(dialogRef, !!(lightbox || proto));

  const chips = useMemo(() => queue.globalQueue ? [] : sessionChips(queue), [queue]);
  const position = headLine(queue);
  const title = current?.thread.thread_name || current?.thread.subject || props.scope;
  const openLabel = title ? `Open the thread · ${title}` : 'Open the thread';
  const active = chips.find((chip) => chip.key === current?.session.key);
  const progress = chips.map((chip) => ({ chip, send: chipSend(chip, sends, props.rows, busy, queue, props.outbox) }));
  const prev = previousId(queue, queue.current);
  const next = current ? nextId(queue, current.id) : null;
  const after = queue.order.filter((id) => id !== queue.current && !isHandled(queue, id)).length;
  const undoable = canUndo(undo.at(-1));
  // A card whose answer a reply already took (Previous reaches it): read only.
  const sentAnswer = current && (sentIds.has(current.id) || queue.gone.get(current.id) === 'sent' || current.question.state === 'sent') ? current : null;
  const loaded = props.decisions !== null;
  // A replacement on its way is still a decision: the end screen waits for it.
  const done = ended || (loaded && queue.current === null && !swapPending);
  const sendingCard = current !== null && sentAnswer === null && (sends.get(sendKey(current))?.kind === 'sending' || inFlightKeys.has(sendKey(current)));
  // An action item's card shows: its reason saved earlier (this dialog, a dialog before, another window) comes back.
  const actionOnScreen = current && isActionDecision(current) ? current : null;
  const staged = queue.globalQueue && actionOnScreen?.question.state === 'picked' && !sentAnswer && !sendingCard ? actionOnScreen.question.action_result : null;
  const heldLine = queue.globalQueue
    ? [...new Set([...sends.values()].flatMap((s) => s.kind === 'sent' ? heldSendLine(s.held, props.outbox)?.text ?? [] : []))].join(' · ') || heldNote
    : heldNote;
  const queueSend = current && sends.get(current.id)?.kind === 'failed' && mustShow(current.id) ? 'Review changes' : after ? 'Send & next' : 'Send';
  useEffect(() => {
    if (actionOnScreen) reasons.load(actionOnScreen.thread.id, actionOnScreen.id);
    // Once per card shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionOnScreen?.id, reasons]);

  /** The card's message from the thread, with the thread's answers (its drafts) and the ones on their way. */
  const cardBody = (decision: InboxDecision): CardBody | null => {
    const message = messageOf(decision.message.id);
    if (!message || !held) return null;
    const answers = new Map<string, QuestionAnswer>();
    for (const q of message.questions ?? []) {
      const id = `${message.id}/${q.key}`;
      const answer = pending.has(id) ? pending.get(id)! : q.answer;
      if (answer) answers.set(q.key, answer);
    }
    const footerFor = (key: string): string | null => {
      const q = message.questions?.find((x) => x.key === key);
      if (q?.state === 'picked' && q.picked_at) return `Picked ${whenTime(q.picked_at)} · in your draft`;
      return null;
    };
    return { message, projectRoot: held.thread.project.root, repo: held.thread.project.repo ?? null, answers, footerFor, threadMessages: held.thread.messages, thread: held.thread };
  };

  // A permission is answered at its own press, independently of any drafts in this sitting.
  const permissionCard = (decision: InboxDecision) => {
    const message = messageOf(decision.message.id);
    if (!held || !message) return null;
    if (sentAnswer && message.questions?.[0]?.state !== 'sent') return <p className="ib-dm-sentline">Answered</p>;
    const sent = () => {
      const key = sendKey(decision);
      setCarried((all) => new Map(all).set(key, new Set([...(all.get(key) ?? []), decision.id])));
      setQueue((before) => sentAndNext(before, decision.id));
      setFinishSend(true);
      props.refresh();
      void readThread(decision.thread.id, sendReadMs()).then((model) => putThread(client, decision.thread.id, model), () => {});
    };
    return <ThreadPermissionCard attachCommand={held.attach_command} message={message} thread={held.thread} machine={decision.machine ?? null} onChanged={sent} />;
  };

  /** A captured picture: the thread's full screen viewer over the dialog (app/decideViewer.ts). */
  const openPicture = (decision: InboxDecision, fileId: string, set?: { messageId: string; key: string; choice: number } | string | null, focus: string | null = null) => {
    flushTyped();
    props.onTuck(decision.thread.id, decidePicture(fileId, set ?? choiceSetOfPicture(messageOf(decision.message.id) ? [messageOf(decision.message.id)!] : [], fileId), focus));
  };
  /** A picture choice's zoom: the viewer over that question's choices, on the one zoomed (the lightbox for one not captured). */
  const openOptionSet = (decision: InboxDecision, key: string, choice: number) => {
    const message = messageOf(decision.message.id);
    const q = message?.questions?.find((x) => x.key === key) ?? decision.question;
    const kept = message?.inline_images?.find((image) => image.ref === q.choices[choice]?.image?.src);
    if (kept) openPicture(decision, kept.id, { messageId: decision.message.id, key, choice });
    else setLightbox(choicePictures(message ?? decision.message, q.choices, choice, undefined, decision.thread.id));
  };

  return (
    <dialog
      ref={dialogRef}
      className="ib-dm"
      data-decision-mode=""
      data-decision-queue={queue.globalQueue ? '' : undefined}
      data-phone={props.phone ? '' : undefined}
      aria-labelledby={props.embedded ? undefined : 'ib-dm-title'}
      aria-label={props.embedded ? 'Question' : undefined}
      onCancel={(event) => {
        // The browser's own cancel (Escape, a phone's back): one layer, once (the keydown below may have taken it).
        event.preventDefault();
        if (!imeHold.held(event) && Date.now() - escapedAt.current > 100) escape();
      }}
      onKeyDownCapture={imeHold.onKeyDownCapture}
      onKeyDown={(event) => {
        // The prototype window and the viewer over the dialog take their own Escape.
        if (event.key !== 'Escape' || event.defaultPrevented || isImeCompositionKey(event) || proto || lightbox) return;
        event.preventDefault();
        event.stopPropagation();
        escapedAt.current = Date.now();
        escape();
      }}
    >
      {!props.embedded && <div className="ib-dm-head">
        <h1 id="ib-dm-title">Decide</h1>
        {current && !overview && !ended ? (
          <>
            <span className="ib-dm-agent">
              <HostMark host={current.session.host} agent={current.session.session} />
              <b>{active?.name ?? agentLabel(current)}</b>
            </span>
            <Tip content={openLabel}>
              <button type="button" className="ib-dm-open" aria-label={openLabel} data-decision-open-thread="" onClick={() => {
                flushTyped();
                props.onTuck(current.thread.id, undefined, { messageId: current.message.id, key: current.question.key });
              }}>
                <span className="ib-dm-scope" dir="auto" data-decision-scope="">{title || openLabel}</span>
                <Icon name="external" size={14} />
              </button>
            </Tip>
          </>
        ) : props.scope && <span className="ib-dm-scope" dir="auto" data-decision-scope="">{props.scope}</span>}
        <span className="ib-dm-headacts">
          {undoable && (
            <button type="button" className="ib-dm-lnk" aria-label="Undo" data-decision-undo="" onClick={undoLast}>
              <Icon name="reply" size={15} />
              {!props.phone && 'Undo'}
            </button>
          )}
          {!done && loaded && position && (
            <button type="button" className="ib-dm-lnk" aria-label={`All questions · ${position}`} aria-pressed={overview} data-decision-overview="" onClick={() => setOverview((v) => !v)}>
              <span className="ib-dm-count" data-decision-head="">{position}</span>
              {props.phone ? <Icon name="chevD" size={14} /> : 'All'}
            </button>
          )}
          <Tip content="Close">
            <button type="button" className="ib-dm-x" aria-label="Close decision mode" data-decision-close="" onClick={close}>
              <Icon name="x" size={18} />
            </button>
          </Tip>
        </span>
      </div>}
      {progress.map(({ chip, send }) => {
        if (send.kind === 'none' || (send.kind === 'words' && !send.held)) return null;
        return (
          <div key={chip.key} className="ib-dm-hold-l" data-decision-chip={chipDomKey(chip.key)} data-send={send.kind}>
            {chips.length > 1 && <b>{chip.name} · </b>}
            {send.kind === 'draft' ? (
              <span data-decision-draft="">
                This thread has a draft reply.{' '}
                <button type="button" className="ib-dm-lnk" onClick={() => {
                  const first = queue.cache.get(groupIds(queue, send.key)[0]!);
                  if (first) props.onTuck(first.thread.id);
                }}>Open the thread</button>
              </span>
            ) : send.kind === 'failed' ? (
              <span className="ib-dm-bad">
                {send.words} · <button type="button" className="ib-dm-lnk" onClick={() => tryAgain(send.key)}>Try again</button>
              </span>
            ) : <span role="status" data-decision-chip-state={send.text.toLowerCase()}>{send.text}</span>}
          </div>
        );
      })}
      {queue.globalQueue && current && sends.get(current.id)?.kind === 'draft' && (
        <div className="ib-dm-error" role="status">
          This thread has a draft reply.{' '}
          <button type="button" className="ib-dm-lnk" onClick={() => props.onTuck(current.thread.id)}>Send it from the thread</button>
        </div>
      )}
      {error && (
        <div className="ib-error ib-dm-error" role="alert">
          {error}
        </div>
      )}
      {/* What waits for a linked computer: a status (polite), drawn as the thread's held writes are. */}
      <div className="ib-dm-held" role="status" aria-live="polite" data-decision-held={heldLine ? '' : undefined}>
        {heldLine && (
          <span className="ib-delivered" data-delivery="queued">
            <span className="ib-dl-main">
              <Icon name="clock" size={14} />
              <span className="ib-dl-text">{heldLine}</span>
            </span>
          </span>
        )}
      </div>
      <div className="ib-dm-stage">
        {overview ? (
          <Overview
            queue={queue}
            onPick={(id) => {
              setOverview(false);
              goTo(id);
            }}
          />
        ) : done ? (
          <EndScreen queue={queue} sends={sends} rows={props.rows} busy={busy} outbox={props.outbox} unsent={goingOut ?? answeredCount} sent={ended} waiting={finishSend} onClose={close} />
        ) : current ? (
          <div className="ib-dm-deck" data-reduced={reduced ? '' : undefined}>
            {otherVoice.wrap(<DecisionCard
              key={current.id}
              reviewThread={props.embedded?.source(current, messageOf(current.message.id)?.body ?? '', flushTyped)}
              decision={current}
              body={isActionDecision(current) ? null : cardBody(current)}
              permission={isPermissionDecision(current) ? permissionCard(current) : null}
              readFailed={sitting.failed}
              onReadAgain={sitting.retry}
              stamp={stamp?.id === current.id ? stamp.value : null}
              sent={sentAnswer !== null}
              sending={sendingCard}
              staged={staged}
              fieldOpenRef={fieldOpenRef}
              banner={
                banner ? (
                  <div className="ib-dm-banner" role="status" data-decision-replaced="">
                    <Icon name="warn" size={16} />
                    <span>
                      <b>{banner.withdrawn ? `${banner.agent} withdrew the last question.` : `${banner.agent} replaced this question just now.`}</b> Your pick, if any, wasn&apos;t sent.
                    </span>
                  </div>
                ) : undefined
              }
              onPick={(key, answer, pointer) => changeAnswer(current, key, answer, pointer)}
              onAction={(mark) => act(current.id, mark)}
              reason={reasonTexts.get(current.id) ?? ''}
              onReason={(text) => reasons.type(current.thread.id, current.id, text)}
              onOpenThread={(fileId) => {
                flushTyped();
                props.onTuck(current.thread.id, fileId);
              }}
              onOpenMessage={() => {
                flushTyped();
                props.onTuck(current.thread.id, undefined, { messageId: current.message.id });
              }}
              onOpenFileRef={(ref) => {
                flushTyped();
                props.onTuck(current.thread.id, { ...ref, messageId: current.message.id });
              }}
              onImage={(pictures, index) => setLightbox({ pictures, index })}
              onPicture={(fileId, focus, set) => openPicture(current, fileId, set, focus ?? null)}
              onOptionSet={(key, choice) => openOptionSet(current, key, choice)}
              onTryPrototype={(key, question) => {
                flushTyped();
                setProto({ messageId: current.message.id, key, question });
              }}
            />)}
          </div>
        ) : props.readFailed ? (
          <div className="ib-dm-loading" role="alert" data-decision-read-failed="">
            Couldn&apos;t read the question.{' '}
            <button type="button" className="ib-dm-lnk" onClick={props.onReadAgain}>
              Try again
            </button>
          </div>
        ) : (
          <div className="ib-dm-loading">Reading what waits on you…</div>
        )}
      </div>
      {/* A permission has its own buttons. Keep Send for drafts of other questions. */}
      {props.embedded ? current && <ReviewQuestionFoot key={current.id} question={current.question} permission={isPermissionDecision(current)}
        staged={!!staged} changed={mustShow(current.id)} disabled={sendingAny || otherVoice.busy || !held || !!sentAnswer}
        change={answer => changeAnswer(current, current.question.key, answer, false)}
        later={() => after ? later(current.id) : props.embedded?.later()}
        send={() => {
          if (mustShow(current.id)) return tryAgain(current.id);
          void sendGroups([current.id]);
        }} /> : <div className="ib-dm-nav" data-decision-nav="">
        {current && !overview && !ended && (
          <>
            {position && (
              <>
                <button type="button" className="ib-dm-lnk" data-decision-previous="" aria-label={props.phone ? 'Previous' : undefined} disabled={prev === null} onClick={() => prev && goTo(prev)}>
                  <Icon name="back" size={15} />
                  {!props.phone && 'Previous'}
                </button>
                <button type="button" className="ib-dm-lnk" data-decision-next="" aria-label={props.phone ? 'Next' : undefined} disabled={next === null || next === current.id} onClick={() => next && goTo(next)}>
                  {!props.phone && 'Next'}
                  <Icon name="chevR" size={15} />
                </button>
              </>
            )}
            {!isHandled(queue, current.id) && (
              <button type="button" className="ib-dm-lnk" data-decision-later="" onClick={() => position ? later(current.id) : close()}>
                <Icon name="clock" size={15} />
                Later
              </button>
            )}
          </>
        )}
        <span className="ib-dm-navsp" />
        {chips.length > 1 && !overview && !done && <Strip progress={progress} />}
        <span className="ib-dm-navsp" />
        {!ended && (!queue.globalQueue || (current && !overview)) && (!current || !isPermissionDecision(current) || answeredCount > 0) && <button
          type="button"
          className="ib-btn ib-pri ib-dm-send"
          data-decision-send=""
          aria-busy={sendingAny}
          disabled={answeredCount === 0 || sendingAny || otherVoice.busy || !!(queue.globalQueue && !held)}
          aria-label={queue.globalQueue ? undefined : answeredCount === 0 ? 'Send: nothing answered yet' : `Send ${answeredCount === 1 ? '1 answer' : `${formatCount(answeredCount)} answers`}`}
          onClick={() => void sendAnswered()}
        >
          <Icon name="send" size={15} />
          {sendingAny ? 'Sending…' : queue.globalQueue ? queueSend : answeredCount === 0 ? 'Send' : `Send ${formatCount(answeredCount)}`}
        </button>}
      </div>}
      <div className="ib-sr" aria-live="polite" data-decision-live="">
        {said}
      </div>
      {proto &&
        dialogRef.current &&
        createPortal(
          <DecisionPrototype
            proto={proto}
            held={held}
            answers={(() => {
              const id = `${proto.messageId}/${proto.key}`;
              const q = messageOf(proto.messageId)?.questions?.find((x) => x.key === proto.key);
              return pending.has(id) ? (pending.get(id) ?? null) : (q?.answer ?? null);
            })()}
            onPick={(answer) => {
              const decision = queueRef.current.cache.get(`${proto.messageId}/${proto.key}`);
              if (decision) changeAnswer(decision, proto.key, answer, false);
            }}
            onClose={() => setProto(null)}
          />,
          dialogRef.current,
        )}
      {lightbox &&
        createPortal(
          <PicturesLightbox {...lightbox} onClose={() => setLightbox(null)} />,
          dialogRef.current ?? document.body,
        )}
    </dialog>
  );
}

/** Agent progress shares the navigation row. The header always names the current agent. */
function Strip({ progress }: { progress: { chip: SessionChip; send: ReturnType<typeof chipSend> }[] }) {
  return (
    <ol className="ib-dm-strip" aria-label="Agent progress" data-decision-strip="">
      {progress.map(({ chip, send }) => {
        const on = chip.dots.some((d) => d.state === 'current');
        const handled = chip.dots.filter((d) => d.state === 'done').length;
        const delivery = send.kind === 'words' ? ` · ${send.text}` : '';
        const label = `${chip.name}: ${formatCount(handled)} of ${formatCount(chip.dots.length)} answered${delivery}`;
        return (
          <Tip key={chip.key} content={label}>
            <li className="ib-dm-chip" data-on={on ? '' : undefined} aria-label={label} aria-current={on}>
              <HostMark host={chip.host} agent={chip.session} />
              <span className="ib-dm-dots" aria-hidden="true">
                {chip.dots.map((dot) => <i key={dot.id} data-state={dot.state} />)}
              </span>
            </li>
          </Tip>
        );
      })}
    </ol>
  );
}

/** The read-only overview ("All"): every decision of the sitting, by agent; a row jumps to its card. No bulk accept. */
function Overview({ queue, onPick }: { queue: QueueState; onPick: (id: string) => void }) {
  const chips = sessionChips(queue);
  return (
    <div className="ib-dm-all" data-decision-all="">
      {chips.map((chip) => (
        <section key={chip.key} className="ib-dm-allg" aria-label={`${chip.name} · ${chip.label}`}>
          <h2>
            <HostMark host={chip.host} agent={chip.session} />
            {chip.name} <span>· {chip.label}</span>
          </h2>
          <ul>
            {chip.dots.map((dot) => {
              const d = queue.cache.get(dot.id)!;
              const state = queue.gone.get(dot.id) === 'sent' || d.question.state === 'sent' ? 'Sent' : isHandled(queue, dot.id) ? answerWordsOf(d) : queue.later.has(dot.id) ? 'Later' : d.question.stopped !== null ? 'Stopped' : 'Open';
              return (
                <li key={dot.id}>
                  <button type="button" className="ib-dm-allrow" data-on={dot.state === 'current' ? '' : undefined} onClick={() => onPick(dot.id)}>
                    <span className="ib-dm-allp">{d.command_preview ? <code className="ib-mono">{d.command_preview}</code> : plainLabel(d.question.prompt)}</span>
                    <span className="ib-dm-alls">{state}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function answerWordsOf(decision: InboxDecision): string {
  if (isActionDecision(decision)) {
    const outcome = decision.question.action_result?.outcome;
    return outcome === 'cant' ? "Can't do it" : outcome === 'skip' ? 'Skipped' : 'Done';
  }
  return answerWords(decision.question.answer);
}
