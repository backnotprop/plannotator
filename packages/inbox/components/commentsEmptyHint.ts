import type { InboxAttachmentKind } from '@plannotator/core/inbox-types';

/**
 * The second line of an empty Comments column beside an open file: how to comment on what is shown.
 * Undefined keeps the panel's own words for a text document ("Select text to annotate").
 */
export function commentsEmptyHint(kind: InboxAttachmentKind, name: string, linkedPageOnTop: boolean): string | undefined {
  // A linked page takes no comments: the hint says where they can be written instead.
  if (linkedPageOnTop) return `Comment on ${name}, not on this page`;
  if (kind === 'image') return 'Comment below the image';
  if (kind === 'video' || kind === 'audio') return `Pause at a moment and comment below the ${kind === 'audio' ? 'player' : 'film'}`;
  if (kind === 'code') return 'Click a line to comment';
  if (kind === 'plannotator-diagram') return 'Click a part of the drawing to comment';
  return undefined;
}
