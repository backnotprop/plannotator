/**
 * Which of a thread's messages the thread pane draws as a message a jump can land on (an article with
 * `data-message-article`, folded or open, maybe behind the middle fold, which a jump opens). The others are drawn as
 * something else or not at all (components/Thread.tsx's message loop):
 * - a launched session's permission prompt with no question left (its follow-up), and the reply that carried a
 *   prompt's answer (its card says it), while launching is on;
 * - a Tidy note, Ship's note and a coordinator's switch (one quiet line); the coordinator watch's note to its agent (nothing);
 * - the start of a coordinator with no goal (its first message stands there, coordinator/welcomeValue.ts);
 * - a routine's run (a divider, scheduled/RunDivider.tsx);
 * - in the Reviews view, what came before the first review (`hidden`).
 */
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { isInboxNoGoalStart, isInboxUndrawnNote, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { isSwitchNote } from './switchNotes';

/** A launched session's permission prompt, drawn as its card (with launching on). */
export const isPermissionPrompt = (message: InboxMessageWire, launchOn: boolean) => launchOn && message.author.kind === 'agent' && isInboxPermissionSession(message.author.session);

/** The replies that carried a permission prompt's answer: the thread does not draw them. */
export function permissionAnswerReplies(prompts: readonly InboxMessageWire[]): Set<string> {
  return new Set(prompts.flatMap((m) => (m.questions ?? []).map((q) => q.sent_reply_id).filter((id): id is string => !!id)));
}

/**
 * The coordinator watch's note to its own agent (server inbox-coordinator-watch.ts), and a switch to another agent that
 * did not move the chat (switchNotes.ts), and the Done list's reminder (server inbox-done-remind.ts): never drawn, counted, folded or
 * copied. The pane reads its thread without them (`withoutUndrawnNotes`), so the head's "N messages", the middle fold's
 * "N hidden" and Copy thread never see one. The store reads the list's row past the same notes.
 */
export const isUndrawnNote = (message: Pick<InboxMessageWire, 'coordinator_note' | 'handoff' | 'ship_note'>) => isInboxUndrawnNote(message);

/** The thread without the notes it never draws: the same object when it has none. */
export function withoutUndrawnNotes<T extends { messages: readonly InboxMessageWire[] }>(thread: T): T {
  return thread.messages.some(isUndrawnNote) ? { ...thread, messages: thread.messages.filter((m) => !isUndrawnNote(m)) } : thread;
}

/** The test for one message: true when the thread draws it as a message. */
export function drawnMessages(messages: readonly InboxMessageWire[], options: { launchOn: boolean; hidden: ReadonlySet<string> }): (message: InboxMessageWire) => boolean {
  const prompts = messages.filter((m) => isPermissionPrompt(m, options.launchOn));
  const answers = permissionAnswerReplies(prompts);
  return (message) => {
    if (options.hidden.has(message.id) || answers.has(message.id)) return false;
    if (isPermissionPrompt(message, options.launchOn)) return (message.questions?.length ?? 0) > 0;
    return !message.tidy && !message.ship_note && !message.scheduled_run && !isSwitchNote(message) && !isUndrawnNote(message) && !isInboxNoGoalStart(message);
  };
}
