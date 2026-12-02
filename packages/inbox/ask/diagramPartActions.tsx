/**
 * A diagram's part in a thread (the owner, 2026-12-02: "The ask AI right on top of the card makes no sense when it's in
 * the thread"): no Ask AI and no second reply box on the drawing. The part's card offers the thread's own ways instead:
 * Reply, which quotes the part into the reply box as ↩ quotes words selected in a message, and, where the thread has
 * one, Side, which puts the part's title in the Side chat's box as the selection bar's Side does.
 */
import { INBOX_REPLY_QUOTE_WORDS_MAX } from '@plannotator/core/inbox-reply-quote';
import type { NativeDiagramBlockPartAction, NativeDiagramPartScope } from '@plannotator/ui/components/diagram/NativeDiagramBlock';
import { Icon } from '@plannotator/ui/components/inbox-thread/icons';
import type { SideButton } from './sideButton';

/** Lucide's messages-square (ISC): ui's own Side glyph, for a thread whose agent has no mark. */
const SideBubbles = () => (
  <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
  </svg>
);

const clip = (text: string) => text.slice(0, 160);

/**
 * The words a part is quoted with (the quote's `words`, which the agent reads under "Replying to these words in your
 * message"): the part first, so the reply box's quote line names it, then the drawing and where it came from.
 */
export function diagramPartQuote(scope: Pick<NativeDiagramPartScope, 'part' | 'title' | 'assetId'>, provenance: string): string {
  const { part } = scope;
  return [
    `${part.kind}: ${clip(part.title)} (${clip(part.id)})`,
    part.from && part.to && `Connection: ${clip(part.from)} → ${clip(part.to)}`,
    `Diagram: ${clip(scope.title)}`,
    scope.assetId && `Asset: ${clip(scope.assetId)}`,
    provenance,
  ].filter(Boolean).join('\n').slice(0, INBOX_REPLY_QUOTE_WORDS_MAX);
}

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
 * Side, whose chat does not name the message.
 */
export function diagramPartActions(provenance: string, { quote, side, sideButton }: DiagramPartRoutes, sideProvenance = provenance): NativeDiagramBlockPartAction[] | undefined {
  const actions: NativeDiagramBlockPartAction[] = [];
  // ↩'s own words: its tooltip and accessible name on every message (MessageHead), and the button that opens the box.
  if (quote) actions.push({ label: 'Reply', icon: <Icon name="reply" size={15} />, onPart: (scope) => quote(diagramPartQuote(scope, provenance)) });
  if (side) {
    actions.push({
      label: sideButton?.label ?? 'Side chat', icon: sideButton?.icon ?? <SideBubbles />, iconOnly: true,
      // The chat window opens over the drawing (AskChat): the part's card, and a drawing opened large, stay under it.
      relatedSurface: '[data-chat-window]',
      onPart: (scope) => side(scope.part.title, [sideProvenance, scope.detail].filter(Boolean).join('\n')),
    });
  }
  return actions.length ? actions : undefined;
}

/** Where an attached diagram file came from, as a question about it names it (`diagramFileAsk`). */
export function diagramFileProvenance(file: { path: string; id: string; message_id: string }, version: string): string {
  return [`Diagram file: ${file.path}`, `Attachment: ${file.id}`, `Message: ${file.message_id}`, `Version: ${version}`].join('\n');
}
