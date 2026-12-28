import { useState } from 'react';
import { inboxPlanShownWords } from '@plannotator/core/inbox-actions';
import { firstWords } from '@plannotator/core/inbox-folding';
import { isInboxNote, type InboxMessageWire, type InboxReplyQuote, isPersonAuthor } from '@plannotator/core/inbox-types';
import { attachmentImageUrl } from '../attachments';
import { inboxMessageImageUrl, namedImageUrl, scaledImageUrl } from '../images';
import { fileNowSha } from '../data/artifactMarks';
import { quotedNoteOf, quoteLineText, REPLY_QUOTE_WORDS } from '../replyQuote';
import { whenTime } from '../format';
import type { SentAnswerGroup } from '../sentReply';
import { replyGroups } from '../replyGroups';
import { useFileAway } from '../data/artifactMarks';

type Original = { message: InboxMessageWire; text: string; picture?: string; file?: string; words?: string; note?: string };

/** A message as its one-line link: the selected or first words, else its picture, answer, question or file. */
export function originalOf(message: InboxMessageWire, answers: ReadonlyMap<string, SentAnswerGroup[]>, words?: string): Original {
  const own = inboxPlanShownWords(message).own_words;
  const text = words === undefined && own !== undefined ? firstWords(own) : quoteLineText(message, words);
  if (text) return { message, text, words };
  const inline = message.inline_images?.find(file => file.kind === 'image');
  const file = message.attachments?.find(file => file.kind === 'image');
  const picture = inline ? namedImageUrl(inboxMessageImageUrl(message.id, inline.ref), fileNowSha(inline.id, inline.sent_sha256), inline.id) : file ? attachmentImageUrl(file, 'sent') : undefined;
  const label = answers.get(message.id)?.[0]?.answers[0]?.answer || message.questions?.[0]?.prompt || message.attachments?.[0]?.name;
  return { message, picture, file: inline ? undefined : file?.id, text: picture ? 'Picture' : label || 'Message' };
}

/** Index the whole read, including the messages behind "Show earlier". Never resolve a quote by scanning a row's history. */
export function replyContexts(messages: readonly InboxMessageWire[], answers: ReadonlyMap<string, SentAnswerGroup[]>) {
  const groups = replyGroups(messages);
  const seen = new Map<string, InboxMessageWire>();
  const previews = new Map<string, Original[]>();
  let previous: InboxMessageWire | undefined;
  for (const reply of messages) {
    // A plain Send is addressed to an agent for routing. Only the person's explicit quote names an original.
    const person = isPersonAuthor(reply.author);
    const id = person ? reply.quote?.of : reply.reply_to;
    const source = id && seen.get(id);
    if (source && !isInboxNote(source) && source.thread_id === reply.thread_id && (person || isPersonAuthor(source.author))) {
      const group = groups.get(reply.id);
      const note = quotedNoteOf(messages, reply.quote);
      if (note) previews.set(reply.id, [{ message: source, text: `${note.label} · ${note.line}`, note: note.id }]);
      else if (group) previews.set(reply.id, group.map(m => originalOf(m, answers)));
      else if (source !== previous || reply.quote?.words) previews.set(reply.id, [originalOf(source, answers, reply.quote?.words)]);
    }
    seen.set(reply.id, reply);
    previous = reply;
  }
  return previews;
}

/**
 * `down`: the person's message links to the replies below it, the same line the other way round. The newest one's line
 * stays the same element as replies arrive: Safari could count a rebuilt line twice and move a reader below it by 36 px.
 */
export function ReplyContext({ originals, name, jump, down }: {
  originals: Original[];
  name: (message: InboxMessageWire) => string;
  jump: (quote: InboxReplyQuote) => void;
  down?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const newest = originals[originals.length - 1]!;
  const more = originals.length - 1;
  return (
    <div className={down ? 'ib-co-context ib-co-replies' : 'ib-co-context'}>
      {(open ? originals : [newest]).map(({ message, text, picture, file, words, note }) => (
        <div className="ib-co-original" key={message === newest.message ? 'newest' : message.id}>
          <button type="button" data-sent-quote={down ? undefined : message.id} data-reply-link={down ? message.id : undefined}
            aria-label={down
              ? `${REPLY_QUOTE_WORDS.replyLabel(name(message), whenTime(message.created_at))}. ${text}. ${REPLY_QUOTE_WORDS.goToReply}`
              : `${REPLY_QUOTE_WORDS.label(name(message), whenTime(message.created_at), words !== undefined)}. ${text}. ${REPLY_QUOTE_WORDS.goTo}`}
            onClick={event => {
              // Safari does not focus a tapped button. Give Back the same anchor on touch and keyboard.
              event.currentTarget.focus({ preventScroll: true });
              jump({ of: message.id, words, note });
            }}>
            {down && <i aria-hidden="true">{'\u21AA\uFE0E'}</i>}
            <Shown picture={picture} file={file} text={text} />
          </button>
          {message === newest.message && more > 0 && (
            <button type="button" aria-expanded={open}
              aria-label={open ? (down ? REPLY_QUOTE_WORDS.fewerReplies : 'Hide earlier messages') : down ? REPLY_QUOTE_WORDS.moreReplies(more) : `Show ${more} more delivered together`}
              onClick={() => setOpen(!open)}>
              {open ? 'Show less' : `and ${more} more`}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Its picture, unless that file is in the trash or removed: then its words, the thumbnail too small for its line. */
function Shown({ picture, file, text }: { picture?: string; file?: string; text: string }) {
  const away = useFileAway(file ?? '');
  return picture && !away ? <img src={scaledImageUrl(picture, 96)} alt="" loading="lazy" /> : <span dir="auto">{text}</span>;
}
