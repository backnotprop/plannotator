import type { InboxViewKind } from '../attachments';

/**
 * The second line of an empty Comments column beside an open file: how to comment on what is shown.
 * Undefined keeps the panel's own words for a text document ("Select text to annotate").
 */
export function commentsEmptyHint(kind: InboxViewKind, name: string, linkedPageOnTop: boolean): string | undefined {
  // A linked page takes no comments: the hint says where they can be written instead.
  if (linkedPageOnTop) return `Comment on ${name}, not on this page`;
  if (kind === 'image') return 'Comment below the image';
  if (kind === 'video' || kind === 'audio') return `Pause at a moment and comment below the ${kind === 'audio' ? 'player' : 'film'}`;
  if (kind === 'code') return 'Click a line to comment';
  if (kind === 'plannotator-diagram' || kind === 'excalidraw') return 'Click a part of the drawing to comment';
  if (kind === 'spreadsheet') return 'Select cells to comment';
  return undefined;
}
