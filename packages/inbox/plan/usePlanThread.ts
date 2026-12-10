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
import { useRef } from 'react';
import { inboxPlanStates } from '@plannotator/core/inbox-actions';
import { isInboxNote, type InboxAnnotationRecord, type InboxAttachmentState, type InboxMessageWire, type InboxStepsWire } from '@plannotator/core/inbox-types';
import { sameSession, type SendTarget } from '../sendTargets';
import { usePlanShare, type PlanSendMark } from './planShare';

export { usePlanWaiting, PlanWaitingChip } from './PlanWaiting';
export { planHoldsFiles } from './planModel';
export type { PlanSendMark } from './planShare';

export interface PlanThreadInput {
  thread: { thread_id: string; messages: readonly InboxMessageWire[] };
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
   * The plan answer a Send carries: the card's press, and (the press opened the choice of where an ended session's
   * reply goes: the recipient pill's list, or the route choice) that press again on the Send that follows the choice,
   * while the plan is still open in this thread.
   */
  markOf: (options: { plan?: PlanSendMark }) => PlanSendMark | undefined;
}

export function usePlanThread(input: PlanThreadInput): PlanThread {
  const held = useRef<{ thread: string; mark: PlanSendMark } | undefined>(undefined);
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
  return {
    markOf: (options) => {
      if (options.plan) held.current = { thread: thread.thread_id, mark: options.plan };
      const kept = held.current;
      // The press stays for the Send that follows the choice it opened, until the plan is answered or replaced.
      if (kept && kept.thread === thread.thread_id && inboxPlanStates(thread.messages, isInboxNote).get(kept.mark.message_id)?.state === 'open') return kept.mark;
      held.current = undefined;
      return undefined;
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
