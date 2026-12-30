/** Making and changing Inboxes (server inbox-inboxes.ts): each answer is the whole list, taken at once. */
import type { InboxBoxId, InboxDef } from '../../../shared/inbox/inbox-set';
import { post } from '../../api';
import { inboxUrl } from '../../inboxUrl';
import { showInbox, takeInboxes } from '../../inboxes/current';

const send = async <T extends { inboxes: InboxDef[] }>(rest: string, body: Record<string, unknown>): Promise<T> => {
  const answer = await post<T>(inboxUrl(`/inboxes${rest}`), body);
  takeInboxes(answer.inboxes);
  return answer;
};

export async function createInbox(name: string, colour: InboxDef['colour']): Promise<void> {
  const { id } = await send<{ id: InboxBoxId; inboxes: InboxDef[] }>('', { name, colour });
  showInbox(id);
}
export const changeInbox = (id: InboxBoxId, change: { name?: string; colour?: InboxDef['colour']; deleted?: boolean }) => send(`/${id}`, change);
