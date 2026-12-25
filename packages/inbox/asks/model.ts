/** What the thread's foot shows of its asks (docs/agent-guides/inbox-notifications-and-agents.md, "Asks"). Pure. */
import type { InboxAsk, InboxStepsWire } from '@plannotator/core/inbox-types';
import { plainLabel } from '../folding';
import type { OpenActionItem, OpenQuestion } from '../openQuestions';
import { stepsButtonList, stepsCount, stepsListWaits, stepsUnderWay, type StepsAnsweredSince } from '../steps/model';

export type FootTab = 'asks' | 'checklist' | 'questions';

/** A single ask is what the thread is about already: the panel starts at the second one. */
export const asksShown = (asks: readonly InboxAsk[]): boolean => asks.length > 1;

const RANK = { 'in-progress': 0, open: 1, complete: 2 } as const;

/** In hand first, then open, oldest first; the done ones last, the newest first. */
export function askOrder(asks: readonly InboxAsk[]): InboxAsk[] {
  return [...asks].sort((a, b) => RANK[a.state] - RANK[b.state] || (a.state === 'complete' ? b.updated_at.localeCompare(a.updated_at) : a.created_at.localeCompare(b.created_at)));
}

export const askCount = (asks: readonly InboxAsk[]): string => `${asks.filter((ask) => ask.state === 'complete').length}/${asks.length}`;

/** Unanswered: one picked in the draft is the draft's to count. */
export const waitingQuestions = (questions: readonly OpenQuestion[]): OpenQuestion[] => questions.filter((question) => !question.picked);

export interface FootLine {
  mark: 'waiting' | 'doing' | 'todo' | 'done';
  /** "4/6" */
  count: string | null;
  words: string;
  /** Others that wait too: "+1". */
  more: number;
  /** The tab it opens on. */
  tab: FootTab;
}

/** The closed foot: what waits on the person, else the ask in hand, else the checklist under way, else that all is done. */
export function footLineOf(input: { asks: readonly InboxAsk[]; lists: readonly InboxStepsWire[]; questions: readonly OpenQuestion[]; actions: readonly OpenActionItem[]; answeredSince?: StepsAnsweredSince }): FootLine {
  const { asks, lists } = input;
  const waiting = [...waitingQuestions(input.questions).map((q) => q.command ?? plainLabel(q.prompt)), ...input.actions.map((a) => plainLabel(a.prompt))];
  if (waiting[0]) return { mark: 'waiting', count: null, words: waiting[0], more: waiting.length - 1, tab: 'questions' };
  const held = lists.find((list) => stepsListWaits(list, input.answeredSince));
  if (held) return { mark: 'waiting', count: null, words: held.steps.find((step) => step.status === 'waiting')!.step, more: 0, tab: 'checklist' };
  const inHand = asks.filter((ask) => ask.state === 'in-progress').sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  const ask = inHand ?? askOrder(asks).find((one) => one.state === 'open');
  if (ask) return { mark: inHand ? 'doing' : 'todo', count: askCount(asks), words: ask.name, more: 0, tab: 'asks' };
  const list = stepsButtonList(lists.filter(stepsUnderWay), input.answeredSince);
  const step = list?.steps.find((one) => one.status === 'doing') ?? list?.steps.find((one) => one.status !== 'done' && one.status !== 'dropped');
  if (list && step) return { mark: step.status === 'doing' ? 'doing' : 'todo', count: stepsCount(list).text, words: step.step, more: 0, tab: 'checklist' };
  return { mark: 'done', count: null, words: asks.length === 2 ? 'Both asks done' : `All ${asks.length} asks done`, more: 0, tab: 'asks' };
}

/** What of the line the foot row's fit depends on. */
export const asksSig = (asks: readonly InboxAsk[]): string => asks.map((ask) => `${ask.key}:${ask.state}`).join();
