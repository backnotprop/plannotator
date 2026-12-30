/**
 * A thread's facts a plan card needs (plan/PlanCard.tsx), shared from the thread pane as the swarm's are
 * (swarm/swarmThreadShare.ts): a message's body is drawn by a memoized view from its own data only
 * (parts/MessageView.tsx), so the thread's messages, its files, the person's comments and the Send reach the card
 * here, by the thread's id, and the card follows every read in place.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { InboxAnnotationRecord, InboxAttachmentState, InboxMessageWire, InboxStepsWire } from '@plannotator/core/inbox-types';

/** The thread's Send, from a plan card: the reply to the plan's session carries `plan: { outcome, message_id }`. */
export interface PlanSendMark {
  message_id: string;
  outcome: 'start' | 'send_back' | 'start_anyway';
  /** The key decisions the person switched (plan/PlanDecisions.tsx), as the store checks them; absent for none. */
  decisions?: PlanDecisionSwitch[];
}

/** One switched decision a press carries: its key and the choice used instead (`title` and `from` as the card read them). */
export interface PlanDecisionSwitch {
  key: number;
  title: string;
  from: string;
  to: string;
}

export interface SharedPlanThread {
  messages: readonly InboxMessageWire[];
  /** The thread's files (the tiles' state: versions, sizes). */
  files: readonly InboxAttachmentState[];
  /** The person's comments in the thread (on messages and files); the card counts the ones not sent. */
  records: readonly InboxAnnotationRecord[];
  /** The thread's checklists (the foot's steps button's), for each step's mark after Start. */
  steps?: readonly InboxStepsWire[];
  /** The file open beside the thread, for its tile's open look. */
  openId: string | null;
  /** Open a tile's file as any attachment opens (beside the thread; full screen with a back bar on a phone). */
  open: (file: InboxAttachmentState) => void;
  /** Start with no comments waiting: the thread's Send, the go-ahead on its reply to the plan's session. */
  start: (messageId: string, decisions?: PlanDecisionSwitch[]) => Promise<void>;
  /** Send back, or Start anyway: the thread's Send, carrying the comments, with the plan's answer on its reply. */
  sendWith: (messageId: string, outcome: 'send_back' | 'start_anyway', decisions?: PlanDecisionSwitch[]) => Promise<void>;
  /** Change something: the reply box on this message, focus in it. */
  change: (message: InboxMessageWire) => void;
}

const shared = new Map<string, SharedPlanThread>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function sharePlanThread(threadId: string, value: SharedPlanThread | null): void {
  if ((shared.get(threadId) ?? null) === value) return;
  if (value) shared.set(threadId, value);
  else shared.delete(threadId);
  for (const listener of listeners) listener();
}

/** The thread pane's side: shares each render's facts before paint, and takes them back when the thread goes. */
export function usePlanShare(threadId: string, value: SharedPlanThread): void {
  // Only a thread with a plan in it shares: no other thread pays for a card it does not have.
  const on = value.messages.some((m) => m.author.kind === 'agent' && /:::\s*plan/i.test(m.body));
  useLayoutEffect(() => {
    if (on) sharePlanThread(threadId, value);
  });
  useLayoutEffect(() => () => sharePlanThread(threadId, null), [threadId]);
}

/** What the thread pane shares of `threadId` for its plan cards, or null (a view with no pane: the card is read-only). */
export function useSharedPlanThread(threadId: string): SharedPlanThread | null {
  return useSyncExternalStore(subscribe, () => shared.get(threadId) ?? null, () => null);
}
