/**
 * A spreadsheet attachment (`.xlsx`, `.xlsm`) in the file pane: the shared sheet viewer over its bytes
 * (@plannotator/ui components/sheet/SheetViewer.tsx, read in the worker configureUI.ts registers). Loaded on first
 * use (lazyParts.tsx); the bytes and the refusal sentence are sheetRead.ts's.
 */
import { forwardRef, useEffect } from 'react';
import { SheetViewer, type SheetViewerHandle, type UnsentSheetComment } from '@plannotator/ui/components/sheet/SheetViewer';
import type { SheetFallbackReason } from '@plannotator/ui/components/sheet/sheetModel';
import type { AnnotationRestoreReport } from '@plannotator/ui/hooks/useAnnotationHighlighter';
import type { Annotation } from '@plannotator/ui/types';
import type { MentionSource } from '@plannotator/ui/utils/mentions';
import { markSheetView } from '../pageMarks';

/** The sheet viewer's fallback: hands the reason up, so the pane shows its Download card in the viewer's place. */
function SheetRefused({ reason, onRefused }: { reason: SheetFallbackReason; onRefused: (reason: SheetFallbackReason) => void }) {
  useEffect(() => onRefused(reason), [reason, onRefused]);
  return null;
}

/**
 * The sheets in the pane, their comments the file's, written in the shared comment box (mentions, pictures, and words
 * kept as it closes, under `draftScope`); the reader's refusal goes to `onRefused`.
 */
const SheetAttachmentView = forwardRef<SheetViewerHandle, {
  bytes: ArrayBuffer;
  annotations: readonly Annotation[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Answers whether the comment was saved: false puts its words back in the box ('not-saved': the host keeps and shows it). */
  onAdd?: (annotation: Annotation) => Promise<boolean | 'not-saved'>;
  onRestoreReport: (report: AnnotationRestoreReport) => void;
  readOnly?: boolean;
  onRefused: (reason: SheetFallbackReason) => void;
  mentionSource?: MentionSource;
  allowImages?: boolean;
  draftScope: string;
  onReady?: () => void;
  onUnsent?: (unsent: readonly UnsentSheetComment[]) => void;
}>(function SheetAttachmentView(props, ref) {
  return (
    <div ref={markSheetView} className="ib-docscroll ib-sheetview" data-sheet-view="">
      <SheetViewer
        ref={ref}
        data={props.bytes}
        annotations={props.annotations}
        selectedAnnotationId={props.selectedId}
        onSelectAnnotation={props.onSelect}
        onAddAnnotation={props.readOnly ? undefined : props.onAdd}
        onRestoreReport={props.onRestoreReport}
        readOnly={props.readOnly}
        renderFallback={(reason) => <SheetRefused reason={reason} onRefused={props.onRefused} />}
        mentionSource={props.mentionSource}
        allowImages={props.allowImages}
        draftScope={props.draftScope}
        onReady={props.onReady}
        onUnsent={props.onUnsent}
      />
    </div>
  );
});

export default SheetAttachmentView;
