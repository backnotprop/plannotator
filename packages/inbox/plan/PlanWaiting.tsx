/**
 * A plan that waits on the person (core `inboxPlanWaiting`: the newest plan, not started or sent back, no reply since)
 * where the thread says what waits: the foot's chip beside the open questions ("Plan waiting on you"), and a row in
 * Only questions (thread/QuestionsOnly.tsx) with an Open that takes the person to the card. Decision mode draws question
 * cards one at a time and does not take a plan: the chip and the row reach it.
 */
import { useMemo } from 'react';
import { inboxPlanWaiting, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { isInboxNote, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { PlanBookGlyph } from '../icons';

export const PLAN_WAITING_WORDS = 'Plan waiting on you';

/** The plan message that waits on the person, or null (the thread closed by an archive counts nothing, as its questions). */
export function usePlanWaiting(messages: readonly InboxMessageWire[], closed: boolean): InboxMessageWire | null {
  return useMemo(() => {
    if (closed) return null;
    const waiting = inboxPlanWaiting(messages, isInboxNote);
    return waiting ? (messages.find((m) => m.id === waiting.message_id) ?? null) : null;
  }, [messages, closed]);
}

/** After the thread moved to the plan's message: the card's state line takes focus and comes into view. */
export function focusPlanCard(messageId: string): void {
  const run = (tries: number) => {
    const target = document.querySelector<HTMLElement>(`[data-plan-card="${CSS.escape(messageId)}"] [data-plan-card-focus]`);
    if (target) {
      target.closest('[data-plan-card]')?.scrollIntoView?.({ block: 'start' });
      target.focus({ preventScroll: true });
    } else if (tries > 0) requestAnimationFrame(() => run(tries - 1));
  };
  requestAnimationFrame(() => run(6));
}

/** The foot's chip: "Plan waiting on you"; a press takes the person to the card. */
export function PlanWaitingChip({ messages, closed, onJump }: { messages: readonly InboxMessageWire[]; closed: boolean; onJump: (messageId: string) => void }) {
  const plan = usePlanWaiting(messages, closed);
  if (!plan) return null;
  return (
    <button
      type="button"
      className="ib-btn ib-oq-btn ib-pc-chip"
      data-plan-waiting={plan.id}
      onClick={() => {
        onJump(plan.id);
        focusPlanCard(plan.id);
      }}
    >
      <PlanBookGlyph size={15} />
      {/* A phone's foot keeps one row: "Plan" there, the whole words in its name. */}
      <span aria-hidden="true" className="ib-pc-chip-short">
        Plan
      </span>
      <span className="ib-pc-chip-long">{PLAN_WAITING_WORDS}</span>
    </button>
  );
}

/** Only questions' row for the plan: what it is, and Open (the view turns off, the thread lands on the card). */
export function PlanWaitingRow({ messages, onJump }: { messages: readonly InboxMessageWire[]; onJump: (messageId: string) => void }) {
  const plan = usePlanWaiting(messages, false);
  const summary = useMemo(() => {
    const parsed = plan ? parseInboxPlanBlock(plan.body) : null;
    return parsed ? (parsed.summary ?? parsed.steps[0]?.title ?? '') : '';
  }, [plan]);
  if (!plan) return null;
  return (
    <div className="ib-qo-file ib-pc-qo" data-qo-plan={plan.id}>
      <PlanBookGlyph size={16} />
      <span className="ib-pc-qo-w" dir="auto">
        <strong>{PLAN_WAITING_WORDS}</strong> {summary}
      </span>
      <button
        type="button"
        className="ib-btn ib-sm"
        onClick={() => {
          onJump(plan.id);
          focusPlanCard(plan.id);
        }}
      >
        Open
      </button>
    </div>
  );
}
