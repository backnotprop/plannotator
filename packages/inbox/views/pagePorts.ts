/**
 * An agent's attached HTML page in the file pane (experimental `views`): the person's clicks in it reach the
 * message's thread as they do from an html block (data/actions/artifactAction.ts), and it draws the pictures attached
 * to the same message by name (data/actions/pageFiles.ts). Off, or a page the person sent: neither.
 */
import { useMemo } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { ArtifactActionHandler, PageFiles } from '@plannotator/ui/components/html-viewer/artifactPort';
import { postArtifactAction } from '../data/actions/artifactAction';
import { pageFilesOf } from '../data/actions/pageFiles';
import { useViewsOn } from './viewsOn';

export function useAttachmentPagePorts(
  attachment: Pick<InboxAttachmentState, 'message_id'>,
  attachments: readonly InboxAttachmentState[],
  fromPerson: boolean | undefined,
): { onArtifactAction?: ArtifactActionHandler; pageFiles?: PageFiles } {
  const on = useViewsOn() && fromPerson !== true;
  const messageId = attachment.message_id;
  // The message's attached files (not the pictures its words show), each version as it was sent.
  const key = attachments.filter((a) => a.message_id === messageId && a.ref === undefined).map((a) => a.id).join(',');
  const siblings = useMemo(() => attachments.filter((a) => a.message_id === messageId && a.ref === undefined), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => (on ? { onArtifactAction: (action) => postArtifactAction(messageId, action, 0), pageFiles: pageFilesOf(siblings) } : {}), [on, messageId, siblings]);
}
