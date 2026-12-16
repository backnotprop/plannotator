/**
 * A spreadsheet attachment (`.xlsx`, `.xlsm`) in the file pane: its bytes from the download route, the shared sheet
 * viewer over them (@plannotator/ui components/sheet/SheetViewer.tsx, read in the worker configureUI.ts registers),
 * and why it is offered as a download instead when it is not shown (DownloadCard.tsx says it).
 */
import { forwardRef, useCallback, useEffect, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { SheetViewer, type SheetViewerHandle } from '@plannotator/ui/components/sheet/SheetViewer';
import type { SheetFallbackReason } from '@plannotator/ui/components/sheet/sheetModel';
import type { AnnotationRestoreReport } from '@plannotator/ui/hooks/useAnnotationHighlighter';
import type { Annotation } from '@plannotator/ui/types';
import type { MentionSource } from '@plannotator/ui/utils/mentions';
import { sheetsOn } from '@plannotator/ui/utils/sheet';
import { markSheetView } from '../pageMarks';

/** Why a spreadsheet is offered as a download, for its Download card. */
export function sheetRefusalSentence(reason: SheetFallbackReason): string {
  switch (reason) {
    case 'encrypted':
      return 'It is password-protected; download it to open it.';
    case 'too-big':
      return 'It is too large to show here; download it to open it.';
    case 'timeout':
      return 'It took too long to read here; download it to open it.';
    case 'no-reader':
      return 'Plannotator does not show this kind of file here; download it to open it.';
    default:
      return 'It could not be read as a workbook here; download it to open it.';
  }
}

export interface SheetAttachment {
  /** The file's bytes, once read; null while reading, and when refused. */
  bytes: ArrayBuffer | null;
  /** Why the file is a download instead (no reader, or the reader's own refusal). */
  refusal: SheetFallbackReason | null;
  refuse: (reason: SheetFallbackReason) => void;
}

/**
 * Read a spreadsheet's bytes from `url` (null: not a spreadsheet), whatever its size; with no reader registered
 * nothing is fetched. A failed read is `onError`'s.
 */
export function useSheetAttachment(url: string | null, attachment: Pick<InboxAttachmentState, 'current'>, onError: (message: string) => void): SheetAttachment {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [refusal, setRefusal] = useState<SheetFallbackReason | null>(null);
  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setRefusal(null);
    if (url === null) return;
    if (!sheetsOn()) return setRefusal('no-reader');
    fetch(url, { credentials: 'same-origin' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((next) => {
        if (!cancelled) setBytes(next);
      })
      .catch(() => {
        if (!cancelled) onError('The file could not be opened.');
      });
    return () => {
      cancelled = true;
    };
    // A changed file on disk (a new hash) reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, attachment.current?.sha256]);
  const refuse = useCallback((reason: SheetFallbackReason) => setRefusal(reason), []);
  return { bytes, refusal, refuse };
}

/** The sheet viewer's fallback: hands the reason up, so the pane shows its Download card in the viewer's place. */
function SheetRefused({ reason, onRefused }: { reason: SheetFallbackReason; onRefused: (reason: SheetFallbackReason) => void }) {
  useEffect(() => onRefused(reason), [reason, onRefused]);
  return null;
}

/**
 * The sheets in the pane, their comments the file's, written in the shared comment box (mentions, pictures, and words
 * kept as it closes, under `draftScope`); the reader's refusal goes to `onRefused`.
 */
export const SheetAttachmentView = forwardRef<SheetViewerHandle, {
  bytes: ArrayBuffer;
  annotations: readonly Annotation[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Answers whether the comment was saved: false puts its words back in the box. */
  onAdd?: (annotation: Annotation) => Promise<boolean>;
  onRestoreReport: (report: AnnotationRestoreReport) => void;
  readOnly?: boolean;
  onRefused: (reason: SheetFallbackReason) => void;
  mentionSource?: MentionSource;
  allowImages?: boolean;
  draftScope: string;
  onReady?: () => void;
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
      />
    </div>
  );
});
