import React from 'react';
import { DiagramBlock, type DiagramBlockProps } from './DiagramBlock';

/**
 * A whole `.excalidraw` file drawn view-only: the canvas, the comment overlay
 * and the popout are `DiagramBlock`'s (one code path with Mermaid and
 * Graphviz). The drawing comes from the host's slot (`utils/excalidraw`); the
 * Viewer renders this block only once a host registered one.
 */
export const ExcalidrawBlock = React.memo(
  (props: DiagramBlockProps) => <DiagramBlock kind="excalidraw" {...props} />,
  (prev, next) =>
    prev.block.id === next.block.id &&
    prev.block.content === next.block.content &&
    prev.block.startLine === next.block.startLine &&
    prev.annotations === next.annotations &&
    prev.selectedAnnotationId === next.selectedAnnotationId &&
    prev.onSelectAnnotation === next.onSelectAnnotation &&
    prev.onAddAnnotation === next.onAddAnnotation &&
    prev.readOnly === next.readOnly &&
    prev.sourceOnError === next.sourceOnError &&
    prev.onRestoreReport === next.onRestoreReport &&
    prev.reopenComment === next.reopenComment &&
    prev.onComposerAnchor === next.onComposerAnchor,
);
