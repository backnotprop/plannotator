/**
 * Only the questions (the owner, 2026-12-08: "Within a thread. I need a way to filter down to all questions and hide
 * other text and display questions all together"): which cards the thread's questions view draws, and in what order.
 *
 * Read from what the thread already holds, never from the messages' text: the open ones are the foot's own lists
 * (`threadOpenQuestions`, `threadOpenActions`, with the picks still being saved), the rest are each message's question
 * and action records as the store sent them. A message's text is parsed only where a card of it is drawn.
 *
 * Open first, in thread order: every question, permission prompt and action item that waits on the person. Then the
 * rest, in thread order: answered, skipped, sent, replaced, or closed by an archive or a Mark read.
 */
import type { ReactNode } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { readInboxQuestionKind } from '@plannotator/core/inbox-types';
import type { OpenActionItem, OpenQuestion } from '../openQuestions';
import type { DraftAnswer } from '../components/ReplyAnswers';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import { hasPlanBlock } from '@plannotator/ui/components/plan-card/planModel';

/** One message's cards in one part of the view: its questions (keys, in its order), then its action items. */
export interface QuestionsOnlyGroup {
  messageId: string;
  questions: string[];
  actions: string[];
}

export interface QuestionsOnlyModel {
  /** What waits on the person, one group per message, in thread order. */
  open: QuestionsOnlyGroup[];
  /** Everything else that was ever asked, the same way. */
  done: QuestionsOnlyGroup[];
  openCount: number;
  doneCount: number;
}

/**
 * Cards the view draws beside the thread's own: a coordinator's chat draws the questions and plans it passed up to the
 * person (the person, 2026-12-14: "They should also show whenever I use the question filter"). `open` waits on the
 * person (the pane adds it to the switch's count); `drawn` is every card beside the open ones, one picked and not sent
 * yet too, so the view stays until it goes; `done` goes behind the fold.
 */
export interface QuestionsExtra {
  open: number;
  drawn: number;
  done: number;
  draw: (part: 'open' | 'done') => ReactNode;
  /** The person's picks on them, not sent yet: the reply box lists them and the thread's Send delivers them. */
  picks: readonly DraftAnswer[];
  sending: boolean;
  /** Sends them, each to the agent that asked; `left`: how many did not go (those stay picked), `held`: how many wait for a linked computer. */
  send: () => Promise<{ left: number; held: number; uploading?: true }>;
  /** Brings one's card into view; false when it is none of these. */
  jump: (id: string) => boolean;
}

/** Whether a thread holds anything the view would draw (the switch is offered only then). */
export function threadHasQuestions(messages: readonly InboxMessageWire[]): boolean {
  // A plan to start (plan/PlanWaiting.tsx) waits on the person as a question does.
  return messages.some((m) => m.author.kind === 'agent' && ((m.questions?.length ?? 0) > 0 || (m.actions?.length ?? 0) > 0 || (/:::\s*plan/i.test(m.body) && hasPlanBlock(m.body))));
}

function grouped(messages: readonly InboxMessageWire[], ids: ReadonlySet<string>, kindOf: ReadonlyMap<string, 'question' | 'action'>): QuestionsOnlyGroup[] {
  const out: QuestionsOnlyGroup[] = [];
  for (const m of messages) {
    let group: QuestionsOnlyGroup | null = null;
    for (const q of [...(m.questions ?? []), ...(m.actions ?? [])]) {
      const id = `${m.id}/${q.key}`;
      if (!ids.has(id)) continue;
      group ??= { messageId: m.id, questions: [], actions: [] };
      const list = kindOf.get(id) === 'action' ? group.actions : group.questions;
      if (!list.includes(q.key)) list.push(q.key);
    }
    if (group) out.push(group);
  }
  return out;
}

/**
 * The view's two parts. `open` is the foot's lists as drawn (so the view and the "N open questions" button always
 * agree); the rest is every other known record of an agent's message.
 */
export function questionsOnlyModel(
  messages: readonly InboxMessageWire[],
  open: { questions: readonly OpenQuestion[]; actions: readonly OpenActionItem[] },
  live: (message: InboxMessageWire) => boolean = () => true,
  /** Every question this view has drawn open, added to here: one skipped there keeps its card in place while its agent is not told. */
  drawn: Set<string> = new Set(),
): QuestionsOnlyModel {
  const kindOf = new Map<string, 'question' | 'action'>();
  const openIds = new Set<string>();
  for (const q of open.questions) {
    openIds.add(q.id);
    drawn.add(q.id);
    kindOf.set(q.id, 'question');
  }
  for (const a of open.actions) {
    openIds.add(a.id);
    kindOf.set(a.id, 'action');
  }
  const doneIds = new Set<string>();
  for (const m of messages) {
    if (m.author.kind !== 'agent') continue;
    for (const q of [...(m.questions ?? []), ...(m.actions ?? [])]) {
      const kind = readInboxQuestionKind(q.kind);
      if (kind === 'unknown') continue;
      const id = `${m.id}/${q.key}`;
      if (openIds.has(id)) continue;
      if (kind !== 'action' && drawn.has(id) && live(m) && inboxSkipUntold(q)) {
        openIds.add(id);
        kindOf.set(id, 'question');
        continue;
      }
      // An action item marked in the draft (Done, Can't do it) waits for the Send like a picked question: it stays
      // where it was marked, never jumps to the answered part under the person's hand.
      if (kind === 'action' && q.state === 'picked' && live(m)) {
        openIds.add(id);
        kindOf.set(id, 'action');
        continue;
      }
      doneIds.add(id);
      kindOf.set(id, kind === 'action' ? 'action' : 'question');
    }
  }
  return { open: grouped(messages, openIds, kindOf), done: grouped(messages, doneIds, kindOf), openCount: openIds.size, doneCount: doneIds.size };
}
