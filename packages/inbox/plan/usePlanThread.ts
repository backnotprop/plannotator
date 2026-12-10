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
import { useEffect, useMemo, useRef } from 'react';
import { useEndedSessions } from '../components/ReplyRoute';
import { inboxPlanStates } from '@plannotator/core/inbox-actions';
import { isInboxNote, type InboxAnnotationRecord, type InboxAttachmentState, type InboxMessageWire, type InboxStepsWire } from '@plannotator/core/inbox-types';
import { sameSession, type SendTarget } from '../sendTargets';
import { usePlanShare, type PlanSendMark } from './planShare';

export { usePlanWaiting, PlanWaitingChip } from './PlanWaiting';
export { planHoldsFiles } from './planModel';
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
   * Send: every Send takes the held press (`hold`) and drops it unless it is that press's next step: the Send after
   * the recipient list it opened (closed by a pick, or still open), or the route choice's own Send (`routed`), with
   * the box unchanged and the plan still open.
   */
  markOf: (options: { plan?: PlanSendMark; routed?: boolean; endedChecked?: unknown }, pressed: () => void) => PlanSendMark | undefined;
  /** The press's Send stopped to show the list (or the route choice): the Send that follows that choice carries it. */
  hold: (mark: PlanSendMark | undefined, via: 'list' | 'route') => void;
  /**
   * The plan's agent session, when it has ended: the Send that carries the press asks where it goes (when another
   * agent can take it and the person has not aimed the reply), and the reply to the plan goes to the one picked.
   */
  endedOf: (mark: PlanSendMark | undefined) => { session: string } | null;
}

type Held = { thread: string; mark: PlanSendMark; via: 'list' | 'route'; box: string; picked: unknown };

export function usePlanThread(input: PlanThreadInput): PlanThread {
  const held = useRef<Held | undefined>(undefined);
  // The choice closed with no pick (Escape, a press outside it, Back): the press is dropped, never kept for a later Send.
  useEffect(() => {
    if (!input.listOpen && held.current?.via === 'list' && held.current.picked === input.picked) held.current = undefined;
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
    start: (id) => input.send({ message_id: id, outcome: 'start' }),
    sendWith: (id, outcome) => input.send({ message_id: id, outcome }),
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
    return [...new Set(open.flatMap((m) => (m.author.kind === 'agent' && m.author.session ? [m.author.session] : [])))];
  }, [thread.messages]);
  const planEnded = useEndedSessions(thread.thread_id, planSessions, input.parked);
  return {
    markOf: (options, pressed) => {
      const kept = held.current;
      held.current = undefined;
      // The card's press (not the same Send again after its read of the ended sessions): it asks afresh.
      if (options.plan && !options.endedChecked) pressed();
      if (options.plan) return options.plan;
      if (!kept || kept.thread !== thread.thread_id || (kept.via === 'route') !== !!options.routed || kept.box !== input.box()) return undefined;
      return inboxPlanStates(thread.messages, isInboxNote).get(kept.mark.message_id)?.state === 'open' ? kept.mark : undefined;
    },
    hold: (mark, via) => {
      held.current = mark ? { thread: thread.thread_id, mark, via, box: input.box(), picked: input.picked } : undefined;
    },
    endedOf: (mark) => {
      const author = planMessageOf(mark, thread.messages)?.author;
      return author?.kind === 'agent' && author.session && planEnded.ended.has(author.session) ? { session: author.session } : null;
    },
  };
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
