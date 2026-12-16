/**
 * A diagram's part in a thread (the owner, 2026-12-02: "The ask AI right on top of the card makes no sense when it's in
 * the thread"): no Ask AI and no second reply box on the drawing. The part's card offers the thread's own ways instead:
 * Reply, which quotes the part into the reply box as ↩ quotes words selected in a message, and, where the thread has
 * one, Side, which puts the part's title in the Side chat's box as the selection bar's Side does.
 */
import type { NativeDiagramBlockPartAction, NativeDiagramPartScope } from '@plannotator/ui/components/diagram/NativeDiagramBlock';
import { diagramPartQuote } from './diagramPartQuote';
import type { SideButton } from './sideButton';

export { diagramPartQuote };

/** Lucide's messages-square (ISC): ui's own Side glyph, for a thread whose agent has no mark. */
const SideBubbles = () => (
  <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
  </svg>
);

/**
 * ↩'s glyph (icons.tsx `reply`), drawn by itself: a drawing opened large portals out of the Inbox's styles (`.ib-ic`),
 * where the shared icon would fill solid.
 */
const ReplyGlyph = () => (
  <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
  </svg>
);

export interface DiagramPartRoutes {
  /** The thread's reply box (`useDiagramQuestionRoutes`'s `quote`): absent where a reply cannot quote this message. */
  quote?: (words: string) => void;
  /** The thread's Side: its box gets the words, quoted; `source` goes to the agent with the question. */
  side?: (words: string, source?: string) => void;
  sideButton?: SideButton;
}

/**
 * A thread's actions on a diagram's part; undefined when the thread offers none. `provenance`: where the drawing came
 * from ('' for a drawing in the quoted message itself, which the quote already names); `sideProvenance`: the same for
 * Side, whose chat does not name the message; given the part, as a message's source names the person's comments on
 * the part's words (`messageSideSource`).
 */
export function diagramPartActions(provenance: string, { quote, side, sideButton }: DiagramPartRoutes,
  sideProvenance: string | ((scope: NativeDiagramPartScope) => string) = provenance): NativeDiagramBlockPartAction[] | undefined {
  const actions: NativeDiagramBlockPartAction[] = [];
  // ↩'s own words: its tooltip and accessible name on every message (MessageHead), and the button that opens the box.
  if (quote) actions.push({ label: 'Reply', icon: <ReplyGlyph />, onPart: (scope) => quote(diagramPartQuote(scope, provenance)) });
  // Off (`sideButton.off`): no Side on a drawing's part; only the selection bar shows it, disabled.
  if (side && !sideButton?.off) {
    actions.push({
      label: sideButton?.label ?? 'Side chat', icon: sideButton?.icon ?? <SideBubbles />, iconOnly: true,
      // The chat window opens over the drawing (AskChat): the part's card, and a drawing opened large, stay under it.
      relatedSurface: '[data-chat-window]',
      onPart: (scope) => side(scope.part.title,
        [typeof sideProvenance === 'function' ? sideProvenance(scope) : sideProvenance, scope.detail].filter(Boolean).join('\n')),
    });
  }
  return actions.length ? actions : undefined;
}

/** Where an attached diagram file came from, as a question about it names it (`diagramFileAsk`). */
export function diagramFileProvenance(file: { path: string; id: string; message_id: string }, version: string): string {
  return [`Diagram file: ${file.path}`, `Attachment: ${file.id}`, `Message: ${file.message_id}`, `Version: ${version}`].join('\n');
}
