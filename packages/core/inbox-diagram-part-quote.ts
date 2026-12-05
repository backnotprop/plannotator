/**
 * A diagram's part quoted into a thread's reply (packages/inbox/ask/diagramPartActions.tsx's Reply): the words the
 * agent gets, and the line a person sees for them. Both are here, so the shape is one edit, and every surface that
 * shows a quote reads it the same way: the window's quote line (`quoteLineText`), the "Not sent" list
 * (packages/server/inbox-machine-drafts.ts) and the phone (ReplyQuoteRules.swift, held to vectors/quote.json).
 *
 * The words go to the agent whole, under the quote's lead: the part's kind, title and id, its ends, the drawing, its
 * asset and where the file came from. The person sees only what they pointed at: "Cart · harbor: how a checkout moves".
 */
import { INBOX_REPLY_QUOTE_WORDS_MAX } from './inbox-reply-quote';

/** The part and the drawing it is in, as the quote names them. */
export interface InboxDiagramPartQuoteScope {
  part: { kind: string; id: string; title: string; from?: string; to?: string };
  title: string;
  assetId?: string;
}

const clip = (text: string) => text.slice(0, 160);

/**
 * The part first, so the agent's quote names it, then the drawing and where it came from (`provenance`: '' or lines
 * that open with "Diagram file: "). The titles go as they are, line breaks and all.
 */
export function inboxDiagramPartQuote(scope: InboxDiagramPartQuoteScope, provenance: string): string {
  const { part } = scope;
  return [
    `${part.kind}: ${clip(part.title)} (${clip(part.id)})`,
    part.from && part.to && `Connection: ${clip(part.from)} → ${clip(part.to)}`,
    `Diagram: ${clip(scope.title)}`,
    scope.assetId && `Asset: ${clip(scope.assetId)}`,
    provenance,
  ].filter(Boolean).join('\n').slice(0, INBOX_REPLY_QUOTE_WORDS_MAX);
}

/**
 * The whole of what `inboxDiagramPartQuote` writes. A title may hold line breaks (and " · "): the part's title runs to
 * the last " (id)" line end before the drawing's line, the drawing's title to its asset or file line, or the end.
 */
const PART_QUOTE = /^(?:panel|section|group|link): ([\s\S]*) \([^\n]*\)\n(?:Connection: [^\n]*\n)?Diagram: ([\s\S]*?)(?:\nAsset: [^\n]*)?(?:\nDiagram file: [\s\S]*)?$/;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** "Part · Drawing" for words `inboxDiagramPartQuote` wrote, each title on one line; null for any other words. */
export function inboxDiagramPartQuoteShown(words: string): string | null {
  const match = PART_QUOTE.exec(words);
  if (!match) return null;
  const part = oneLine(match[1]!);
  const drawing = oneLine(match[2]!);
  if (!part) return drawing || null;
  return drawing ? `${part} · ${drawing}` : part;
}
