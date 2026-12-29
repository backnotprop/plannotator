import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Annotation, Block } from '@plannotator/ui/types';
import type { ViewerHandle } from '@plannotator/ui/components/Viewer';
import { annotationOwnsHighlight } from '@plannotator/ui/utils/annotationOwnsHighlight';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from '../api';
import { attachmentBlocks } from '../attachments';
import type { InboxFileSource } from '../fileSource';
import { useLiveFile } from '../fileLive/useLiveFile';

const NONE: Block[] = [];
const viewKeyOf = (id: string, view: AttachmentView | null) => `${id}:${view?.version ?? ''}:${view?.attachment.current?.sha256 ?? ''}`;
const paintKeyOf = (id: string, view: AttachmentView) => `${id}\0${view.version}\0${view.content_sha256 ?? view.text.length}`;

/** A document's blocks and its Viewer's key. Newer text that went in as drawn (fileLive/keep.ts) keeps the key it has. */
export function useDrawnText(attachment: InboxAttachmentState, view: AttachmentView | null, kind: string, isCode: boolean, source: InboxFileSource) {
  const asDrawn = useRef<{ view: string; key: string; blocks: Block[] } | null>(null);
  const viewKey = viewKeyOf(attachment.id, view);
  const kept = asDrawn.current?.view === viewKey ? asDrawn.current : null;
  const blocks = useMemo(
    () => kept?.blocks ?? (view && !isCode ? (source.textBlocks ?? attachmentBlocks)(kind, view.text, attachment.name) : NONE),
    [view, kind, isCode, attachment.name, source, kept],
  );
  return { blocks, key: kept?.key ?? viewKey, asDrawn };
}

interface Live extends Omit<Parameters<typeof useLiveFile>[0], 'blocks' | 'show'> {
  drawn: ReturnType<typeof useDrawnText>;
  annotations: Annotation[];
  /** The stored highlights are painted here (not an HTML page's or a code file's). */
  paints: boolean;
  lost: ReadonlySet<string>;
  viewerRef: RefObject<ViewerHandle | null>;
  showNewer(view: AttachmentView): void;
  refreshRef: RefObject<(() => void) | null>;
}

/** The document as its file changes on disk, and its stored highlights painted once per read; a new comment paints itself. */
export function useDrawnLive({ drawn, annotations, paints, lost, viewerRef, showNewer, refreshRef, ...live }: Live) {
  const { attachment, view } = live;
  const painted = useRef<string | null>(null);
  const { refresh, layer } = useLiveFile({
    ...live, blocks: drawn.blocks,
    show: (next, blocks) => {
      // A comment that lost its place looks for it again in a document drawn anew.
      drawn.asDrawn.current = blocks && lost.size === 0 ? { view: viewKeyOf(attachment.id, next), key: drawn.key, blocks } : null;
      if (drawn.asDrawn.current) painted.current = paintKeyOf(attachment.id, next);
      showNewer(next);
    },
  });
  refreshRef.current = refresh;
  useEffect(() => {
    if (!view || !paints) return;
    const key = paintKeyOf(attachment.id, view);
    if (painted.current === key) return;
    painted.current = key;
    const id = requestAnimationFrame(() => viewerRef.current?.applySharedAnnotations(annotations.filter(annotationOwnsHighlight)));
    return () => cancelAnimationFrame(id);
  }, [view, attachment.kind, attachment.id, annotations]);
  return layer;
}
