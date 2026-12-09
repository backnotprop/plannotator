import type { InboxAttachment, InboxInlineImage } from '@plannotator/core/inbox-attachments';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/**
 * The record of a file this thread's messages carry (attached, or an image their text shows), before the thread's
 * files are read: its kind already says which view it opens in (side or full screen).
 */
export function carriedFile(messages: readonly InboxMessageWire[], fileId: string): InboxAttachment | InboxInlineImage | null {
  for (const m of messages) {
    const found = m.attachments?.find((a) => a.id === fileId) ?? m.inline_images?.find((a) => a.id === fileId);
    if (found) return found;
  }
  return null;
}

/** The route's file is one this thread's messages carry. */
export function fileNamedIn(messages: readonly InboxMessageWire[], fileId: string): boolean {
  return carriedFile(messages, fileId) !== null;
}

/**
 * The file pane's box while the thread's files are still being read (a tile on the Artifacts page, a link, Back): the
 * route names the file, so the thread takes its column beside the file from the first frame and this holds the pane's
 * place, empty, until the pane itself comes, beside the thread or full screen as the pane will be. Without it the
 * thread drew full width, then jumped into its column when the files arrived (its message moved, its head wrapped onto
 * a second line, a question's picture tile was drawn again). The classes are the pane's own (AttachmentPane's
 * section), so the box is the same.
 */
export function FilePanePending({ full, phone }: { full: boolean; phone: boolean }) {
  return <div className={`ib-view ib-nopanel${full ? ' ib-full ib-fullview ib-wlayer' : ''}${phone ? ' ib-phone' : ''}`} aria-busy="true" data-file-pending="" />;
}
