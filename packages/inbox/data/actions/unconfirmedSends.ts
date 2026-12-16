/**
 * The Sends this page has no answer for yet. Apart from the Send itself (sendLanded.ts) so a reply draft's save can ask
 * which draft such a Send carries without loading the Inbox's Send.
 */
import { forgetWords, keepLate } from '../../replyWordsKept';
import type { SentContents } from '../../sendTargets';

export interface UnconfirmedSend {
  key: string;
  words: string;
  uploads: string[];
  comments: string[];
  picks: string[];
  at: number;
  /** The draft its words were saved as (`clear_draft`): a save of the same words names it (`sentDraftOf`). */
  draft?: string;
  /**
   * Given up with no answer (`InboxWriteTimeout`): the request may still be on its way (a slow Inbox, a phone's
   * connection sending it again after a network change), so the read back's "not there" is not the end. The window
   * keeps watching for it through an edit and when the thread is left (a thread read that shows it says it went), and
   * keeps this Send's keys with its words (`keys`, `contents`): Send again of the same words is that reply, never a
   * second, even after leaving and coming back.
   */
  late?: { keys: Map<string, string> | null; contents: Map<string, SentContents> | null };
}

/** The record as the browser keeps it (its maps as lists). */
const keptOf = (send: UnconfirmedSend) => ({ ...send, late: { keys: send.late?.keys ? [...send.late.keys] : null, contents: send.late?.contents ? [...send.late.contents] : null } });

/**
 * The Sends not confirmed, by thread. One given up with no answer (`late`) is kept in the browser too
 * (replyWordsKept.ts), so a reload between the timeout and Send again still sends that reply under its keys; set and
 * delete keep that copy in step. `clear` (tests: the next case) lets go of both.
 */
class Unconfirmed extends Map<string, UnconfirmedSend> {
  override set(threadId: string, send: UnconfirmedSend): this {
    super.set(threadId, send);
    if (send.late) keepLate(threadId, send.words, keptOf(send));
    else forgetWords(threadId, ':late');
    return this;
  }
  override delete(threadId: string): boolean {
    forgetWords(threadId, ':late');
    return super.delete(threadId);
  }
  override clear(): void {
    for (const threadId of this.keys()) forgetWords(threadId, ':late');
    super.clear();
  }
}
export const unconfirmed: Map<string, UnconfirmedSend> = new Unconfirmed();

/**
 * The draft a Send not confirmed carries, while `words` are still that Send's: a save of them (a file added beside) says
 * so (`sent_as`), so the Send landing later takes its words out of the draft and leaves the file.
 */
export function sentDraftOf(threadId: string, words: string): string | undefined {
  const send = unconfirmed.get(threadId);
  return send && send.words === words.trim() ? send.draft : undefined;
}
