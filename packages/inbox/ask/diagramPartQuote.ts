/**
 * The words a diagram's part is quoted with into a thread's reply (ask/diagramPartActions.tsx), and the line the
 * person sees for them. The quote's `words` go to the agent whole, under "Replying to these words in your message":
 * the part's kind, title and id, its ends, the drawing, its asset and where the file came from. The person sees only
 * what they pointed at, "Cart · harbor: how a checkout moves" (`diagramPartQuoteShown`, read by `quoteLineText`, so
 * the reply box, a saved draft and the sent reply show the same line). Both are here: the shape is one edit.
 */
import { INBOX_REPLY_QUOTE_WORDS_MAX } from '@plannotator/core/inbox-reply-quote';
import type { NativeDiagramPartScope } from '@plannotator/ui/components/diagram/NativeDiagramBlock';

const clip = (text: string) => text.slice(0, 160);
const PART = /^(panel|section|group|link): (.+) \([^\n]*\)$/;
const DIAGRAM = 'Diagram: ';

/** The part first, so the agent's quote names it, then the drawing and where it came from. */
export function diagramPartQuote(scope: Pick<NativeDiagramPartScope, 'part' | 'title' | 'assetId'>, provenance: string): string {
  const { part } = scope;
  return [
    `${part.kind}: ${clip(part.title)} (${clip(part.id)})`,
    part.from && part.to && `Connection: ${clip(part.from)} → ${clip(part.to)}`,
    `${DIAGRAM}${clip(scope.title)}`,
    scope.assetId && `Asset: ${clip(scope.assetId)}`,
    provenance,
  ].filter(Boolean).join('\n').slice(0, INBOX_REPLY_QUOTE_WORDS_MAX);
}

/** "Part · Drawing" for words `diagramPartQuote` wrote; null for any other words. */
export function diagramPartQuoteShown(words: string): string | null {
  const lines = words.split('\n');
  const part = PART.exec(lines[0] ?? '');
  const diagram = lines.find((line) => line.startsWith(DIAGRAM));
  if (!part || !diagram) return null;
  const title = diagram.slice(DIAGRAM.length).trim();
  return title ? `${part[2]} · ${title}` : part[2]!;
}
