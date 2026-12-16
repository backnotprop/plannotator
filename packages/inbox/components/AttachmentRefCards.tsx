import { useMemo } from 'react';
import { useRefHoverCards } from '@plannotator/ui/components/RefHoverCard';

/**
 * Hover cards for the issue, PR and MR links in an open Markdown file (ui RefHoverCard, as in a message body):
 * a hover or focus opens the card, and with the Inbox's click to pin (configureUI `refCardClick`) a click pins it.
 * `root` is the file's scroller, known only after it mounts: a new element makes a new ref, so the listeners move to it.
 */
export function AttachmentRefCards({ root }: { root: HTMLElement | null }) {
  const rootRef = useMemo(() => ({ current: root }), [root]);
  return <>{useRefHoverCards(rootRef)}</>;
}
