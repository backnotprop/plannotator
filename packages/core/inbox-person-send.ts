/** Apart from `inbox-last-sent.ts`, which draws a send's line: `inbox-types` reaches this one, and the share portal's first load with it. */
import { isPersonAuthor } from './inbox-author';
import { isInboxActionReport, isInboxCoordinatorReply, isInboxNote, isInboxRunDivider, type InboxMessage } from './inbox-types';

export type SendFields = Pick<
  InboxMessage,
  'author' | 'created_at' | 'body' | 'attachments' | 'reask' | 'skill_reaction' | 'set_aside' | 'moved_note' | 'reopened' | 'not_marked' | 'ack_of' | 'tidy' | 'scheduled_run' | 'ship_note' | 'action_report' | 'run_note' | 'plan_result' | 'coordinator_note'
>;

/** The message is a send of the person's (what is not one: `inbox-last-sent.ts`). */
export function isInboxPersonSend(message: SendFields): boolean {
  // Another agent's start by command (`coordinator_note.agent`) is that agent's, never the person's send.
  return isPersonAuthor(message.author) && !isInboxNote(message) && !isInboxActionReport(message) && !isInboxRunDivider(message) && !message.skill_reaction && !message.run_note && !isInboxCoordinatorReply(message) && !message.coordinator_note?.agent;
}
