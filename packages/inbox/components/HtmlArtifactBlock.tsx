/** A thread's html block opened big (HtmlArtifactOpen.tsx): ui's HtmlEmbedBlock, loaded on the press that opens it. */
import { useMemo, useState } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { HtmlEmbedBlock, type HtmlEmbedHost, type HtmlEmbedOpen } from '@plannotator/ui/components/html-embed/HtmlEmbedBlock';
import type { Annotation, Block } from '@plannotator/ui/types';
import { inboxEmbedPageUrl, inboxEmbedUrl } from '../data/actions/embed';
import { agentName } from '../format';
import { useCommentPictures } from '../commentPictures';
import { closeHtmlArtifact } from '../htmlArtifactOpen';
import type { MessageActsRef } from '../parts/messageActs';

const OPEN: HtmlEmbedOpen = { onClose: closeHtmlArtifact };

export function HtmlArtifactBlock({ message, block, index, comments, acts }: { message: InboxMessageWire; block: Block; index: number; comments: readonly Annotation[] | null; acts: MessageActsRef }) {
  const pictures = useCommentPictures();
  // A marker's press shows its comment selected here (the comment list is under the popout).
  const [selected, setSelected] = useState<string | null>(null);
  const author = message.author.kind === 'agent' ? agentName(message.author) : undefined;
  const annotations = useMemo(() => (comments ?? []).filter((comment) => comment.htmlBlockAnchor != null), [comments]);
  const takes = comments !== null && index > 0;
  const host = useMemo<HtmlEmbedHost>(
    () => ({
      frameUrl: inboxEmbedUrl,
      author,
      annotate: takes
        ? {
            frameUrl: inboxEmbedPageUrl,
            indexOf: (b) => (b.id === block.id ? index : 0),
            annotations,
            onAdd: (annotation) => acts.current.saveMessageComment(message.id, annotation),
            selectedId: selected,
            onSelect: setSelected,
            onRestoreReport: (report) => acts.current.noteUnanchored(report),
            allowImages: pictures,
          }
        : undefined,
    }),
    [author, takes, block.id, index, annotations, acts, message.id, selected, pictures],
  );
  return <HtmlEmbedBlock block={block} host={host} open={OPEN} />;
}
