import { useMemo } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { newestViewableFile, type Artifact } from '../artifacts';
import { newestCards } from '../fileLive/fileCard';

/** The file O opens, and the card of each file that follows it on disk. */
export function useNewestFiles(attachments: readonly InboxAttachmentState[], artifacts: readonly Artifact[]) {
  const newestFile = useMemo(() => newestViewableFile(artifacts), [artifacts]);
  return { newestFile, newestFileId: newestFile?.attachment.id ?? null, followed: useMemo(() => newestCards(attachments), [attachments]) };
}
