/**
 * Move an agent to the person's boat account, Cancel the move, and Bring back (server inbox-cloud-move.ts): `POST
 * /api/inbox/cloud-moves/:session/move` (`{ thread_id }`), `…/move-cancel` and `…/bring-back`, on the agent's own machine
 * (a linked one through its door, mark `cloud-move`). The Agents list's next read shows where it is.
 */
import type { InboxAgentMoved } from '@plannotator/core/inbox-cloud-accounts';
import { apiPost } from '../../api';
import { inboxUrl } from '../../inboxUrl';

export type CloudMoveAction = 'move' | 'move-cancel' | 'bring-back';

export function postCloudMove(session: string, machine: string | null, action: CloudMoveAction, threadId?: string): Promise<{ session: string; moved: InboxAgentMoved | null }> {
  return apiPost(inboxUrl(`/cloud-moves/${encodeURIComponent(session)}/${action}`, undefined, machine), threadId ? { thread_id: threadId } : {});
}
