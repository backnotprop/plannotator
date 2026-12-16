import {
  INBOX_CARD_LIVE_COLUMNS,
  INBOX_CARD_PRIORITIES,
  INBOX_CARD_PRIORITY_LABELS,
  inboxCardPriorityOf,
  inboxMarksHave,
  type InboxCardPriority,
  type InboxCardWire,
} from '@plannotator/core/inbox-types';
import type { MachinesModel } from '../machines';

export const NO_PRIORITY = 'none';

export type CardPriorityValue = InboxCardPriority | typeof NO_PRIORITY;

export function priorityLabel(priority: InboxCardPriority | null): string {
  return priority ? INBOX_CARD_PRIORITY_LABELS[priority] : 'No priority';
}

export function priorityChoices(): { value: CardPriorityValue; label: string }[] {
  return [...INBOX_CARD_PRIORITIES.map((value) => ({ value, label: priorityLabel(value) })), { value: NO_PRIORITY, label: priorityLabel(null) }];
}

export function priorityOfChoice(value: CardPriorityValue): InboxCardPriority | null {
  return value === NO_PRIORITY ? null : value;
}

export function priorityLabelPart(card: Pick<InboxCardWire, 'priority'>): string | null {
  const priority = inboxCardPriorityOf(card);
  return priority ? `${priorityLabel(priority)} priority` : null;
}

function priorityRank(card: Pick<InboxCardWire, 'priority'>): number {
  const priority = inboxCardPriorityOf(card);
  return priority ? INBOX_CARD_PRIORITIES.indexOf(priority) : INBOX_CARD_PRIORITIES.length;
}

export function byPriority(column: InboxCardWire['column'], a: Pick<InboxCardWire, 'priority'>, b: Pick<InboxCardWire, 'priority'>): number {
  return INBOX_CARD_LIVE_COLUMNS.includes(column) ? priorityRank(a) - priorityRank(b) : 0;
}

export function cardTakesPriority(card: Pick<InboxCardWire, 'machine'>, machines: MachinesModel | undefined): boolean {
  const machine = card.machine ?? null;
  return machine === null || (machines?.linked.some((m) => m.id === machine && inboxMarksHave(m.marks, 'card-priority')) ?? false);
}

export interface PriorityControl {
  takes: (card: InboxCardWire) => boolean;
  set: (card: InboxCardWire, priority: InboxCardPriority | null) => void;
}

export function priorityControl(
  machines: MachinesModel | undefined,
  onMove: (card: InboxCardWire, change: { op: 'priority'; priority: InboxCardPriority | null }) => Promise<InboxCardWire | 'held' | null>,
  onFailed: (card: InboxCardWire) => void,
): PriorityControl {
  return {
    takes: (card) => card.column !== 'dropped' && cardTakesPriority(card, machines),
    set: (card, priority) => void onMove(card, { op: 'priority', priority }).then((moved) => moved === null && onFailed(card)),
  };
}
