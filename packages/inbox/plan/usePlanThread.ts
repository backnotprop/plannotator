/**
 * The thread pane's side of its plan cards (plan/PlanCard.tsx), kept out of components/Thread.tsx: what the pane
 * shares with the cards (planShare.ts), the plan that waits on the person (PlanWaiting.tsx), and how a card's press
 * rides the thread's Send.
 *
 * Start, Send back and Start anyway all go through the pane's one Send (`send`), as any Send does: an ended agent
 * session gets the same choice of where the reply goes, and the comments go where every comment goes. The Send makes
 * one reply per agent session, answering that session's newest message it touches, which may be a later message
 * than the plan ("also attached the mock"): the plan's answer rides the reply to the plan's session, naming the plan
 * (`plan: { outcome, message_id }`; the store reads that message, shared/inbox/plan-reply.ts).
 */
import { useEffect, useMemo, useReducer, useRef } from 'react';
import { useEndedSessions } from '../components/ReplyRoute';
import { inboxPlanStates, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { planCommentPlaces, planFiles } from '@plannotator/ui/components/plan-card/planModel';
import { planPressWord } from '@plannotator/ui/components/plan-card/planDecisionsModel';
import { planMarkNow } from './planSwitches';
import { isInboxNote, type InboxAnnotationRecord, type InboxAttachmentState, type InboxMessageWire, type InboxStepsWire } from '@plannotator/core/inbox-types';
import { sameSession, type SendTarget } from '../sendTargets';
import { usePlanShare, type PlanSendMark } from './planShare';

export { usePlanWaiting, PlanWaitingChip } from './PlanWaiting';
export { planHoldsFiles } from '@plannotator/ui/components/plan-card/planModel';
export type { PlanSendMark } from './planShare';

export interface PlanThreadInput {
  thread: { thread_id: string; messages: readonly InboxMessageWire[] };
  /** The reply's recipient list is open, and the person's own choice in it (a new value once they pick). */
  listOpen: boolean;
  picked: unknown;
  /** The ended session's route choice is open. */
  routeOpen: boolean;
  /** What the reply box holds now (its words and files): a press is held only while it is unchanged. */
  box: () => string;
  /** The pane is parked (kept, not shown): its reads wait. */
  parked: boolean;
  /** The agent the Inbox launched here, when a reply starts it again: stopped, it is not ended (Thread.tsx `resumingSession`). */
  resuming: string | null;
  files: readonly InboxAttachmentState[];
  records: readonly InboxAnnotationRecord[];
  steps: readonly InboxStepsWire[];
  /** The file open beside the thread (its tile's open look), or null. */
  openId: string | null;
  open: (file: InboxAttachmentState) => void;
  /** The thread's Send, carrying a card's answer. */
  send: (mark: PlanSendMark) => Promise<void>;
  /** Change something: the reply box on the plan's message. */
  change: (message: InboxMessageWire) => void;
}

export interface PlanThread {
  /**
   * The plan answer a Send carries: the card's press itself, or a press that Send continues. A press belongs to one
   * Send: every Send takes the held press (`hold`) and drops it unless it is that press's next step: the Send while
   * the recipient list it opened is open (words typed meanwhile go with it), or after that list closed by a pick with
   * the box as it was then, or the route choice's own Send (`routed`); and the plan still open.
   */
  markOf: (options: { plan?: PlanSendMark; routed?: boolean; endedChecked?: unknown }, pressed: () => void) => PlanSendMark | undefined;
  /** The press's Send stopped to show the list (or the route choice): the Send that follows that choice carries it. */
  hold: (mark: PlanSendMark | undefined, via: 'list' | 'route') => void;
  /**
   * The plan's agent session, when it has ended (in this window's read, or in `checked`, the read a Send waited for):
   * the Send that carries the press asks where it goes (when another agent can take it and the person has not aimed
   * the reply), and the reply to the plan goes to the one picked.
   */
  endedOf: (mark: PlanSendMark | undefined, checked?: ReadonlySet<string>) => { session: string } | null;
  /** An open plan's session not read yet: a Send carrying a press waits for `check`, as for every session it reaches. */
  unchecked: boolean;
  check: () => Promise<ReadonlySet<string>>;
  /** The box's Send, while the recipient list a press opened is its next step: the press's own label ("Start"). */
  sendWord: string | undefined;
}

type Held = { thread: string; mark: PlanSendMark; via: 'list' | 'route'; box: string; picked: unknown; byPick?: boolean };

export function usePlanThread(input: PlanThreadInput): PlanThread {
  const held = useRef<Held | undefined>(undefined);
  /**
   * A press on the box's Send or a card's button while the press's list is open: the list closes on that pointerdown
   * (ReplyRecipient.tsx), before the click, yet the click is the press's next Send, never a close with no pick.
   */
  const gesture = useRef(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!input.listOpen) return;
    gesture.current = false;
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // Only the held plan's own press buttons and the box's Send; never Change something or another card.
      const own = held.current ? `[data-plan-card="${held.current.mark.message_id}"] :is([data-plan-start],[data-plan-start-anyway],[data-plan-send-back])` : '';
      gesture.current = held.current?.via === 'list' && !!target?.closest(own ? `[data-reply-send], ${own}` : '[data-reply-send]');
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [input.listOpen]);
  // That pointer cancelled (a touch scroll that started on the button): no click comes, so the press it kept is dropped.
  useEffect(() => {
    const cancel = () => {
      if (!gesture.current) return;
      gesture.current = false;
      if (held.current?.via === 'list' && !held.current.byPick) held.current = undefined;
      redraw();
    };
    document.addEventListener('pointercancel', cancel, true);
    return () => document.removeEventListener('pointercancel', cancel, true);
  }, []);
  // The choice closed with no pick (Escape, a press outside it, Back): the press is dropped, never kept for a later
  // Send. Closed by a pick: the box as it is now (words typed while it was open) is the box the Send must carry, and
  // the box's Send is drawn again so it reads the press's label against that box.
  useEffect(() => {
    const kept = held.current;
    if (input.listOpen || kept?.via !== 'list') return;
    const byPick = kept.picked !== input.picked;
    held.current = !byPick && !gesture.current ? undefined : { ...kept, box: input.box(), byPick };
    if (held.current) redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.listOpen]);
  useEffect(() => {
    if (!input.routeOpen && held.current?.via === 'route') held.current = undefined;
  }, [input.routeOpen]);
  usePlanShare(input.thread.thread_id, {
    messages: input.thread.messages,
    files: input.files,
    records: input.records,
    steps: input.steps,
    openId: input.openId,
    open: input.open,
    start: (id, decisions) => input.send({ message_id: id, outcome: 'start', ...(decisions?.length ? { decisions } : {}) }),
    sendWith: (id, outcome, decisions) => input.send({ message_id: id, outcome, ...(decisions?.length ? { decisions } : {}) }),
    change: (message) => {
      held.current = undefined;
      input.change(message);
    },
  });
  const { thread } = input;
  // Each open plan's session that can be known to have ended (its message came through a waking connection,
  // ReplyRoute.tsx askerCanEnd), read as the route choice reads every session a Send reaches.
  const planSessions = useMemo(() => {
    const states = inboxPlanStates(thread.messages, isInboxNote);
    const open = thread.messages.filter((m) => m.wakes === true && m.author.kind === 'agent' && states.get(m.id)?.state === 'open');
    // A launched agent that stopped is not ended: the reply starts it again, as for every Send.
    return [...new Set(open.flatMap((m) => (m.author.kind === 'agent' && m.author.session && m.author.session !== input.resuming ? [m.author.session] : [])))];
  }, [thread.messages, input.resuming]);
  const planEnded = useEndedSessions(thread.thread_id, planSessions, input.parked);
  /** The held press, while the box's Send is its next step: its list open, or closed (by a pick) with the box unchanged. */
  const nextOf = (kept: Held | undefined) => (kept && kept.thread === thread.thread_id && kept.via === 'list' && (input.listOpen || kept.box === input.box()) ? kept.mark : undefined);
  // Drawn only while the list is open or closed by a pick (a close with none drops the press after this paint).
  const pending = input.listOpen || gesture.current || held.current?.picked !== input.picked ? nextOf(held.current) : undefined;
  return {
    markOf: (options, pressed) => {
      const kept = held.current;
      const again = input.listOpen || gesture.current;
      held.current = undefined;
      gesture.current = false;
      // The card's press (not the same Send again after its read of the ended sessions): it asks afresh, unless its
      // list is still open (or closed by this very press): then it goes on as a second Send does.
      if (options.plan && !options.endedChecked && !(again && kept?.via === 'list')) pressed();
      if (options.plan) return options.plan;
      const mark = options.routed ? (kept?.via === 'route' && kept.thread === thread.thread_id ? kept.mark : undefined) : nextOf(kept);
      // A held press goes with the card's switches as they are now, not as they were when its list opened.
      return mark && inboxPlanStates(thread.messages, isInboxNote).get(mark.message_id)?.state === 'open' ? planMarkNow(mark) : undefined;
    },
    hold: (mark, via) => {
      held.current = mark ? { thread: thread.thread_id, mark, via, box: input.box(), picked: input.picked } : undefined;
    },
    endedOf: (mark, checked) => {
      const author = planMessageOf(mark, thread.messages)?.author;
      return author?.kind === 'agent' && author.session && planSessions.includes(author.session) && (planEnded.ended.has(author.session) || !!checked?.has(author.session)) ? { session: author.session } : null;
    },
    unchecked: planEnded.unchecked,
    // Then a task's wait: the pane draws what the reads found (the asker's live read too) before the Send goes on.
    check: async () => {
      const found = await planEnded.check();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return found;
    },
    sendWord: pending ? planSendWord(planMarkNow(pending), thread.messages, input.files, input.records) : undefined,
  };
}

/** The label of the card's button that made the press: "Start", "Start anyway", "Send back 2 comments", "Start with 1 change". */
function planSendWord(mark: PlanSendMark, messages: readonly InboxMessageWire[], files: readonly InboxAttachmentState[], records: readonly InboxAnnotationRecord[]): string {
  const changes = mark.decisions?.length ?? 0;
  if (mark.outcome !== 'send_back') return planPressWord(mark.outcome, 0, changes);
  const message = messages.find((m) => m.id === mark.message_id);
  const plan = message ? parseInboxPlanBlock(message.body) : null;
  const own = plan ? planFiles(plan, files.filter((f) => f.message_id === mark.message_id)).files : [];
  const total = plan ? planCommentPlaces({ messageId: mark.message_id, plan, fileIds: own.map((f) => f.id), records }).total : 0;
  return planPressWord('send_back', total, changes);
}

/** The plan message a Send's answer names, or null. */
export function planMessageOf(mark: PlanSendMark | undefined, messages: readonly InboxMessageWire[]): InboxMessageWire | null {
  return mark ? (messages.find((m) => m.id === mark.message_id) ?? null) : null;
}

/**
 * The key of the Send's reply that carries the plan's answer: the one to the plan's message or a later message of its
 * session (one reply per session), preferring the reply that goes to that session over words aimed elsewhere. Null
 * with no answer, or when no reply reaches the plan's session.
 */
export function planPartKey(parts: readonly { key: string; target: SendTarget; wordsTo?: unknown }[], mark: PlanSendMark | undefined, messages: readonly InboxMessageWire[]): string | null {
  const plan = planMessageOf(mark, messages);
  if (!plan) return null;
  const reaching = parts.filter((p) => p.target.message.id === plan.id || sameSession(p.target.message, plan));
  return (reaching.find((p) => !p.wordsTo) ?? reaching[0])?.key ?? null;
}
