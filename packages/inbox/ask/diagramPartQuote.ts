/**
 * The words a diagram's part is quoted with into a thread's reply (ask/diagramPartActions.tsx), and the line the
 * person sees for them. The shape lives in packages/core/inbox-diagram-part-quote.ts, which the "Not sent" list and
 * the phone read too; this is the window's door to it, given a part as the drawing names it.
 */
import { inboxDiagramPartQuote, inboxDiagramPartQuoteShown } from '@plannotator/core/inbox-diagram-part-quote';
import type { NativeDiagramPartScope } from '@plannotator/ui/components/diagram/NativeDiagramBlock';

/** The part first, so the agent's quote names it, then the drawing and where it came from. */
export function diagramPartQuote(scope: Pick<NativeDiagramPartScope, 'part' | 'title' | 'assetId'>, provenance: string): string {
  return inboxDiagramPartQuote(scope, provenance);
}

/** "Part · Drawing" for words `diagramPartQuote` wrote; null for any other words. */
export const diagramPartQuoteShown = inboxDiagramPartQuoteShown;
