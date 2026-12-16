/**
 * What a row of a thread's reply "to" list can do beyond being picked: Remove (removeAgent.ts) and Rename… on its ⋯
 * (recipientRename.tsx). One host for both, made per render, as the box takes them (`ReplyBoxRecipients`).
 */
import type { ReplyBoxRecipients } from '@plannotator/ui/components/inbox-thread/reply';
import { recipientRename, type RecipientRenameHost } from './recipientRename';
import { removeAgentAction, type RemoveAgentHost } from './removeAgent';

export function recipientRowActions(host: RemoveAgentHost & RecipientRenameHost): Pick<ReplyBoxRecipients, 'onRemove' | 'rename'> {
  return { onRemove: removeAgentAction(host), rename: recipientRename(host) };
}
