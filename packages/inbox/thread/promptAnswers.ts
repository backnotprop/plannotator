import { useMemo } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { isPermissionPrompt } from './drawnMessages';
import { launchedAtOf } from './switchNotes';

/** A permission prompt is drawn as its card: in a launched thread whose read carries a run line, or one its former agent asked in. */
export const promptsAsCards = ({ launchedAt, otherPrompts }: Pick<ReturnType<typeof launchedAtOf>, 'launchedAt' | 'otherPrompts'>, hasRun: boolean): boolean =>
  launchedAt.launch ? hasRun : otherPrompts.size > 0;

/**
 * A card's answer is picked, then sent by the card itself: until it went the prompt reads as still open, never as a pick
 * in the draft, so the foot, the reply box and a Send know nothing of it. The same object when no prompt has one.
 */
export function withoutPromptPicks(thread: InboxThread, hasRun: boolean): InboxThread {
  const picked = thread.messages.filter((m) => isPermissionPrompt(m, true) && m.questions?.some((q) => q.state === 'picked'));
  if (picked.length === 0 || !promptsAsCards(launchedAtOf(thread.messages), hasRun)) return thread;
  return { ...thread, messages: thread.messages.map((m) => (picked.includes(m) ? { ...m, questions: m.questions!.map((q) => (q.state === 'picked' ? { ...q, state: 'open', answer: null } : q)) } : m)) };
}

export const useWithoutPromptPicks = (thread: InboxThread, hasRun: boolean): InboxThread => useMemo(() => withoutPromptPicks(thread, hasRun), [thread, hasRun]);
