/** A sent reply's Take back (`POST /api/inbox/messages/:id/take-back`): its answers are drafts again, unless its agent has it. */
import { inboxApi } from '../../api';

export const postTakeBack = (replyId: string) => inboxApi.takeBack(replyId);
