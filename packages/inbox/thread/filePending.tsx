import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/** The route's file is one this thread's messages carry (attached, or an image their text shows). */
export function fileNamedIn(messages: readonly InboxMessageWire[], fileId: string): boolean {
  return messages.some((m) => m.attachments?.some((a) => a.id === fileId) || m.inline_images?.some((a) => a.id === fileId));
}

/**
 * The file pane's box while the thread's files are still being read (a tile on the Artifacts page, a link, Back): the
 * route names the file, so the thread takes its column beside the file from the first frame and this holds the pane's
 * place, empty, until the pane itself comes. Without it the thread drew full width, then jumped into its column when
 * the files arrived (its message moved, its head wrapped onto a second line, a question's picture tile was drawn
 * again). The classes are the pane's own (AttachmentPane's section), so the box is the same.
 */
export function FilePanePending({ full, phone }: { full: boolean; phone: boolean }) {
  return <div className={`ib-view ib-nopanel${full ? ' ib-full ib-fullview ib-wlayer' : ''}${phone ? ' ib-phone' : ''}`} aria-busy="true" data-file-pending="" />;
}
