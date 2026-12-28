/**
 * Reply with a quote, the window's side (approval "inbox-reply-quote", issue #3109). ↩ on an older message, or on
 * any message with words selected in it, puts one quiet line in the reply box naming that message (or those words);
 * the reply sends it as `quote` and the Inbox writes the lead the agent reads (@plannotator/core/inbox-reply-quote).
 * The sent reply shows the same line, and a press on it goes to the original.
 *
 * The person-facing words are all in REPLY_QUOTE_WORDS (not yet approved word for word: one place, one edit).
 */

import { agentWhenTime } from '@plannotator/core/inbox-format';
import { inboxPlanShownBody } from '@plannotator/core/inbox-actions';
import { inboxSideNotesOf, type InboxSideNote } from '@plannotator/core/inbox-folding';
import { inboxReplyQuoteExcerpt } from '@plannotator/core/inbox-reply-quote';
import type { InboxMessageWire, InboxReplyQuote } from '@plannotator/core/inbox-types';
import { diagramPartQuoteShown } from './ask/diagramPartQuote';

/** The person-facing words of the quote (tooltips and what a screen reader hears). */
export const REPLY_QUOTE_WORDS = {
  /** The × on the box's quote line. */
  remove: 'Remove quote',
  /** The sent reply's quote line. */
  goTo: 'Go to the message',
  /** What a screen reader hears for the quote: "Replying to Claude Code's message from 10:04 AM". */
  label: (who: string, time: string, words: boolean) => `Replying to ${words ? 'words in ' : ''}${who === 'You' ? 'your message' : `${who}'s message`}${time ? ` from ${time}` : ''}`,
  /** The same for a side note (parts/SideNoteLine.tsx): "Replying to the note “Heads up” from 10:04 AM". */
  noteLabel: (label: string, time: string) => `Replying to the note “${label}”${time ? ` from ${time}` : ''}`,
  goToNote: 'Go to the note',
  /** Said when the × takes the quote away. */
  removed: 'Quote removed.',
  /** The link under the person's message down to a reply. */
  goToReply: 'Go to the reply',
  /** What a screen reader hears for that link: "Claude Code's reply from 10:06 AM". */
  replyLabel: (who: string, time: string) => `${who}'s reply${time ? ` from ${time}` : ''}`,
  /** Several replies: the line shows the newest, and this opens the others. */
  moreReplies: (n: number) => `Show ${n} more ${n === 1 ? 'reply' : 'replies'}`,
  fewerReplies: 'Hide earlier replies',
} as const;

/** The most characters of selected words a quote keeps (the Inbox refuses more: INBOX_MESSAGE_COMMENT_QUOTE_MAX). */
const SELECTED_MAX = 20_000;

/**
 * The quote's text as its line shows it: a diagram's part as "Part · Drawing" (its words, ids and file, go to the
 * agent: ask/diagramPartQuote.ts), the selected words in quotes, else the message's first words.
 */
export function quoteLineText(message: Pick<InboxMessageWire, 'author' | 'body' | 'plan_result'>, words: string | undefined): string {
  const part = words === undefined ? null : diagramPartQuoteShown(words);
  if (part) return part;
  if (words !== undefined) return `“${words.replace(/\s+/g, ' ').trim()}”`;
  return inboxReplyQuoteExcerpt({ author: message.author, body: inboxPlanShownBody(message) });
}

/**
 * The words selected inside one message's body (`root`, the message's article), as shown on screen; null when the
 * selection is empty or reaches outside its text (the head row, another message).
 */
export function selectedWordsIn(root: Element | null): string | null {
  if (!root) return null;
  const selection = root.ownerDocument?.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const inside = (node: Node | null) => {
    const element = node instanceof Element ? node : (node?.parentElement ?? null);
    return !!element && root.contains(element) && !element.closest('[data-open-head], [data-fold-head], button, textarea, input');
  };
  if (!inside(selection.anchorNode) || !inside(selection.focusNode)) return null;
  const words = selection.toString().trim();
  if (words === '') return null;
  return words.length > SELECTED_MAX ? words.slice(0, SELECTED_MAX) : words;
}

/**
 * ↩ with nothing selected quotes the message only when an agent wrote after it: then the reply could be read as an
 * answer to that later message. The newest agent message, followed only by the person's own messages or the Inbox's
 * notes, is the one a plain reply answers anyway, so its ↩ is a plain Reply, as is ↩ on the person's newest message.
 */
export function arrowQuotesWhole(messages: readonly InboxMessageWire[], id: string): boolean {
  const at = messages.findIndex((m) => m.id === id);
  return at >= 0 && messages.slice(at + 1).some((m) => m.author.kind === 'agent');
}

/**
 * What ↩ on a message does to the reply box: the quote it leaves (undefined: the box's quote stays as it is) and the
 * agent session it aims the reply at (null: none). `words`: the words selected in that message, if any; `quoted`:
 * whether the box quotes a message now. With words, those words; else the whole message when an agent wrote after it
 * (`arrowQuotesWhole`); else a plain Reply, and a quote in the box is dropped. The phone keeps this rule too
 * (apps/mobile/contract/vectors/quote.json).
 */
export function arrowReply(
  messages: readonly InboxMessageWire[],
  message: InboxMessageWire,
  words: string | null,
  quoted: boolean,
): { quote: InboxReplyQuote | null | undefined; aim: string | null } {
  const quote = words ? { of: message.id, words } : arrowQuotesWhole(messages, message.id) ? { of: message.id } : quoted ? null : undefined;
  return { quote, aim: message.author.kind === 'agent' ? (message.author.session ?? null) : null };
}

/** The side note a quote names, when the thread holds it. */
export const quotedNoteOf = (messages: readonly InboxMessageWire[], quote: InboxReplyQuote | null | undefined): InboxSideNote | undefined =>
  quote?.note === undefined ? undefined : inboxSideNotesOf(messages).find((note) => note.id === quote.note);

/**
 * The quote the reply carries to the Inbox, with the quoted message's time on this computer's clock. The time goes
 * into the lead the agent reads ("Replying to your message from 8:22 PM"), so it is the agent's fixed en-US form
 * (`agentWhenTime`), never the person's locale.
 */
export function quoteToSend(quote: InboxReplyQuote | null, messages: readonly InboxMessageWire[], now: Date = new Date()): (InboxReplyQuote & { time?: string }) | undefined {
  if (!quote) return undefined;
  const message = messages.find((m) => m.id === quote.of);
  if (!message) return undefined;
  if (quote.note !== undefined) {
    const note = quotedNoteOf(messages, quote);
    const at = note && agentWhenTime(note.at, now);
    return note && { of: quote.of, note: note.id, ...(at ? { time: at } : {}) };
  }
  const at = agentWhenTime(message.created_at, now);
  return { of: quote.of, ...(quote.words !== undefined ? { words: quote.words } : {}), ...(at ? { time: at } : {}) };
}

/** The highlight's name in `CSS.highlights` (inbox.css styles `::highlight(ib-quote-words)`). */
export const QUOTE_HIGHLIGHT = 'ib-quote-words';

/**
 * Where `words` are in the text under `root`, matched without regard to spaces and line breaks (a selection across
 * paragraphs reads with line breaks the text nodes do not hold). Null when they are not there.
 */
export function quoteRangeIn(root: Element, words: string): Range | null {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('[data-open-head], [data-fold-head], script, style, textarea') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  // Every character that is not a space, with the text node and offset it came from.
  const chars: { node: Text; at: number }[] = [];
  let text = '';
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    for (let i = 0; i < node.data.length; i += 1) {
      if (/\s/.test(node.data[i]!)) continue;
      chars.push({ node, at: i });
      text += node.data[i];
    }
  }
  const wanted = words.replace(/\s+/g, '');
  if (wanted === '') return null;
  const start = text.indexOf(wanted);
  if (start < 0) return null;
  const first = chars[start]!;
  const last = chars[start + wanted.length - 1]!;
  const range = doc.createRange();
  range.setStart(first.node, first.at);
  range.setEnd(last.node, last.at + 1);
  return range;
}

/**
 * Tint the quoted words in the original for a moment (the CSS Custom Highlight API, so the message's DOM and the
 * comment highlights stay as they are). Where the API is missing nothing is painted; the jump still lands.
 */
export function flashQuoteWords(root: Element, words: string, ms = 1800): void {
  const css = (globalThis as { CSS?: { highlights?: { set(name: string, value: unknown): void; delete(name: string): void } } }).CSS;
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!css?.highlights || typeof Highlight !== 'function') return;
  const range = quoteRangeIn(root, words);
  if (!range) return;
  css.highlights.set(QUOTE_HIGHLIGHT, new Highlight(range));
  setTimeout(() => css.highlights?.delete(QUOTE_HIGHLIGHT), ms);
}
