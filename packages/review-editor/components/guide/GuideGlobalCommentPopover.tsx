import React from 'react';
import { CommentPopover, restoreCommentDraft } from '@plannotator/ui/components/CommentPopover';
import type { ImageAttachment } from '@plannotator/ui/types';

/** The guide's global comment composer. A refused add (`false`) puts the words and pictures back as the draft, so the next open shows them. */
export function GuideGlobalCommentPopover({
  anchorEl,
  jobId,
  onAdd,
  onClose,
}: {
  anchorEl: HTMLElement;
  jobId: string;
  onAdd: (text: string, images?: ImageAttachment[]) => boolean | void;
  onClose: () => void;
}) {
  const draftKey = `review-guide-global:${jobId}`;
  return (
    <CommentPopover
      anchorEl={anchorEl}
      contextText=""
      isGlobal
      // The words typed survive a close (Escape, a click outside) until they are saved.
      draftKey={draftKey}
      onSubmit={(text, images) => {
        onClose();
        const trimmed = text.trim();
        if ((trimmed || images?.length) && onAdd(trimmed, images) === false) restoreCommentDraft(draftKey, text, images);
      }}
      onClose={onClose}
    />
  );
}
