import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { ReplyInput } from '../data/actions/send';
import type { SendDrawn } from '../data/actions/sendDraw';

/** Only this press, never a copy of the conversation. Each entry has its own
 * storage key so one window completing a write cannot erase another's reply. */
export interface KeptReply {
  at: number;
  preview: Pick<SendDrawn, 'key' | 'words' | 'message' | 'answers'>;
  writing: string[];
  picks: [string, QuestionAnswer | null][];
  requests: { messageId: string; input: ReplyInput }[];
  /** Files whose upload had not finished: their bytes live in the page alone, so a page that went took them along. */
  waiting?: string[];
  prepared?: boolean;
  sent?: number;
}

const prefix = (thread: string) => 'plannotator-inbox-queued-reply:' + thread + ':';
let last = 0;
export const pressOrder = () => last = Math.max(Date.now(), last + 1);

/** Synchronous, before clearing the editor, including when the page is closing. */
export function keepReply(reply: KeptReply): boolean {
  try {
    const { message, key } = reply.preview;
    localStorage.setItem(prefix(message.thread_id) + key, JSON.stringify(reply));
    return true;
  } catch {
    return false;
  }
}

export function forgetReply(thread: string, key: string) {
  try { localStorage.removeItem(prefix(thread) + key); } catch { /* Reconcile against the owning Inbox on the next visit. */ }
}

export function keptReplies(thread: string): KeptReply[] {
  const replies: KeptReply[] = [];
  const start = prefix(thread);
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(start)) continue;
      try {
        const reply: KeptReply = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (reply.preview.message.thread_id !== thread || key !== start + reply.preview.key ||
            !Array.isArray(reply.picks) || !Array.isArray(reply.writing) || !Array.isArray(reply.requests) ||
            reply.requests.at(-1)?.input.idempotency_key !== reply.preview.key) continue;
        replies.push(reply);
      } catch { /* A damaged entry must not hide the others. */ }
    }
  } catch { /* Storage unavailable. A new press will keep the draft open. */ }
  return replies.sort((a, b) => a.at - b.at);
}
