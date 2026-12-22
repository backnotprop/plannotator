import type { RefObject } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentPaneHandle } from '../components/AttachmentPane';
import type { FileView } from '../fileView';
import type { MessageActs } from '../parts/messageActs';
import type { ThreadPaneProps } from './paneProps';

/** Give the dock a chance to show the name before leaving the current file. A newer
 * press may supersede this one, so only hand off the draft when navigation proceeds. */
export function messageFilePress(
  pane: RefObject<AttachmentPaneHandle | null>,
  file: ThreadPaneProps['file'],
  files: readonly InboxAttachmentState[],
  filePress: ThreadPaneProps['filePress'],
  onOpenNamedFile: ThreadPaneProps['onOpenNamedFile'],
) {
  function press(name: string | undefined, leave: boolean, open: () => void, view: FileView | null) {
    const show = () => {
      if (leave && pane.current) pane.current.leave(name ?? 'that file', open);
      else open();
    };
    if (filePress && name && view !== 'full') filePress(name, show);
    else show();
  }
  function pressAttachment(attachment: { id: string; name?: string }, view: FileView | null, open: () => void) {
    const name = attachment.name ?? files.find((a) => a.id === attachment.id)?.name;
    press(name, !!file && file.id !== attachment.id, open, view);
  }
  const openFileRef: MessageActs['openFileRef'] = (messageId, ref) => {
    const name = ref.path.split(/[\\/]/).pop() || ref.path;
    press(name, !!file, () => onOpenNamedFile?.({ ...ref, messageId }), null);
  };
  return { pressAttachment, openFileRef };
}
