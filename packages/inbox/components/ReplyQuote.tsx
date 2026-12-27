/**
 * Reply with a quote (approval "inbox-reply-quote"; replyQuote.ts): the quiet line naming the message a reply
 * answers. In the reply box (`ReplyQuoteLine`), above the words: ↩, the author's mark, "Claude Code · 10:04 AM", up
 * to two muted lines of the message (or the selected words, in quotes), and ×. A phone shows one line, the mark and
 * the words. On the sent reply (`SentQuoteLine`): the same line on one row, a button that goes to the original.
 * No bar, no well, no outline: muted text on the surface it sits on.
 */

import { useState } from 'react';
import type { QuotedNote } from '@plannotator/ui/components/inbox-thread/reply/types';
import { inboxAuthorShownName, inboxNoteAuthor, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { messageAuthorName } from '../scriptAuthor';
import { useSharedAuthorName } from '../thread/authorNameContext';
import { AuthorMark, Icon } from '../icons';
import { quoteLineText, REPLY_QUOTE_WORDS } from '../replyQuote';
import { Tip } from './Tip';

/** The author as the line names it; in a thread with more than one agent, as the thread does (thread/authorNames.tsx). */
function whoOf(message: InboxMessageWire): string {
  return message.author.kind === 'agent' ? messageAuthorName(message) : (inboxNoteAuthor(message)?.name ?? inboxAuthorShownName(message.author));
}

/**
 * An agent's mark at text size. The person's own mark is the reply arrow, which the line already starts with: none.
 * `tip` false: the line has its own tooltip (`SentQuoteLine`).
 */
function QuoteMark({ message, tip }: { message: InboxMessageWire; tip?: boolean }) {
  return message.author.kind === 'agent' ? <AuthorMark author={message.author} tip={tip} /> : null;
}

/** What the line names: the message and its words, or a side note (`note`), which is no agent's message. */
function useQuoted(message: InboxMessageWire | undefined, words: string | undefined, note: QuotedNote | undefined) {
  const shared = useSharedAuthorName();
  if (note) {
    const time = whenTime(note.at);
    return { who: note.label, time, text: note.line, label: REPLY_QUOTE_WORDS.noteLabel(note.label, time), goTo: REPLY_QUOTE_WORDS.goToNote };
  }
  if (!message) return null;
  const who = shared(message) ?? whoOf(message);
  const time = whenTime(message.created_at);
  return { who, time, text: quoteLineText(message, words), label: REPLY_QUOTE_WORDS.label(who, time, words !== undefined), goTo: REPLY_QUOTE_WORDS.goTo };
}

/** The reply box's quote line, with its ×. */
export function ReplyQuoteLine({ message, words, note, phone, onRemove }: { message: InboxMessageWire; words?: string; note?: QuotedNote; phone: boolean; onRemove: () => void }) {
  const { who, time, text, label } = useQuoted(message, words, note)!;
  const mark = note ? <Icon name="bulb" size={14} /> : <QuoteMark message={message} />;
  return (
    <div className="ib-rquote" role="group" aria-label={label} data-reply-quote={message.id} data-quote-words={words !== undefined ? '' : undefined}>
      <Icon name="reply" size={14} className="ib-rquote-ic" />
      <div className="ib-rquote-t" dir="auto">
        {phone ? (
          <span className="ib-rquote-one">
            {mark}
            <span className="ib-rquote-w">{text}</span>
          </span>
        ) : (
          <span className="ib-rquote-clip">
            <span className="ib-rquote-src">
              {mark}
              <span className="ib-rquote-nm">{who}</span>
              <span className="ib-rquote-tm">· {time}</span>
            </span>{' '}
            {text}
          </span>
        )}
      </div>
      <Tip content={REPLY_QUOTE_WORDS.remove}>
        <button type="button" className="ib-rquote-x" aria-label={REPLY_QUOTE_WORDS.remove} onClick={onRemove} data-reply-quote-remove="">
          <Icon name="x" size={phone ? 16 : 14} />
        </button>
      </Tip>
    </div>
  );
}

/** A sent reply's quote line: the original's mark, name, time and words; a press goes to it. Null when the original is not in the thread. */
export function SentQuoteLine({ message, words, note, phone, onJump }: { message: InboxMessageWire | undefined; words?: string; note?: QuotedNote; phone: boolean; onJump: () => void }) {
  const quoted = useQuoted(message, words, note);
  if (!message || !quoted) return null;
  const { who, time, text, label, goTo } = quoted;
  return (
    <Tip content={goTo}>
      <button type="button" className="ib-squote" onClick={onJump} aria-label={`${label}. ${goTo}`} data-sent-quote={message.id}>
        <Icon name="reply" size={14} className="ib-rquote-ic" />
        {note ? <Icon name="bulb" size={14} /> : <QuoteMark message={message} tip={false} />}
        {!phone && (
          <span className="ib-squote-src">
            <span className="ib-squote-nm">{who}</span>
            <span className="ib-rquote-tm">· {time}</span>
          </span>
        )}
        <span className="ib-squote-w" dir="auto">
          {text}
        </span>
      </button>
    </Tip>
  );
}

/**
 * An ordinary thread's link under the person's message down to the replies: the sent quote line with its arrow turned
 * round. Several replies: the newest, and "and N more" opens the others (the coordinator chat's own shape).
 */
export function ReplyLinks({ replies, phone, onJump }: { replies: InboxMessageWire[]; phone: boolean; onJump: (messageId: string) => void }) {
  const shared = useSharedAuthorName();
  const [open, setOpen] = useState(false);
  const newest = replies[replies.length - 1]!;
  const more = replies.length - 1;
  return (
    <div className="ib-sreplies">
      {(open ? replies : [newest]).map((message) => {
        const who = shared(message) ?? whoOf(message);
        const time = whenTime(message.created_at);
        return (
          <div className="ib-sreply" key={message.id}>
            <Tip content={REPLY_QUOTE_WORDS.goToReply}>
              <button type="button" className="ib-squote" data-reply-link={message.id} aria-label={`${REPLY_QUOTE_WORDS.replyLabel(who, time)}. ${REPLY_QUOTE_WORDS.goToReply}`}
                onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onJump(message.id); }}>
                <Icon name="reply" size={14} className="ib-rquote-ic ib-sreply-ic" />
                <QuoteMark message={message} tip={false} />
                {!phone && (
                  <span className="ib-squote-src">
                    <span className="ib-squote-nm">{who}</span>
                    <span className="ib-rquote-tm">· {time}</span>
                  </span>
                )}
                <span className="ib-squote-w" dir="auto">{quoteLineText(message, undefined)}</span>
              </button>
            </Tip>
            {message === newest && more > 0 && (
              <button type="button" className="ib-sreply-more" aria-expanded={open} aria-label={open ? REPLY_QUOTE_WORDS.fewerReplies : REPLY_QUOTE_WORDS.moreReplies(more)} onClick={() => setOpen(!open)}>
                {open ? 'Show less' : `and ${more} more`}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
