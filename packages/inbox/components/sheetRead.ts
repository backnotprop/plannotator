/**
 * A spreadsheet attachment's bytes, read from the download route, and why it is offered as a download instead when it
 * is not shown (DownloadCard.tsx says it). The sheets themselves (SheetAttachment.tsx) load on first use
 * (lazyParts.tsx), so the window's entry carries only this.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { SheetViewerHandle, UnsentSheetComment } from '@plannotator/ui/components/sheet/SheetViewer';
import type { Annotation } from '@plannotator/ui/types';
import type { SheetFallbackReason } from '@plannotator/ui/components/sheet/sheetModel';
import { sheetsOn } from '@plannotator/ui/utils/sheet';
import { sheetViewReady } from '../lazyParts';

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
 * nothing is fetched. A failed read is `onError`'s. The open file changed on disk: its bytes stay until the new ones are in.
 */
export function useSheetAttachment(url: string | null, attachment: Pick<InboxAttachmentState, 'current'>, onError: (message: string) => void): SheetAttachment {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [refusal, setRefusal] = useState<SheetFallbackReason | null>(null);
  const drawnFrom = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (drawnFrom.current !== url || refusal !== null) setBytes(null);
    drawnFrom.current = url;
    setRefusal(null);
    if (url === null) return;
    if (!sheetsOn()) return setRefusal('no-reader');
    // The viewer's chunk arrives with the bytes, not after them.
    sheetViewReady();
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

/** A spreadsheet's unsent words whose cells went: listed with the comments; `reveal` runs when one more is added. */
export function useUnsentSheetComments(reveal: () => void) {
  const [unsent, setUnsent] = useState<readonly UnsentSheetComment[]>([]);
  const unsentRef = useRef(unsent);
  const onUnsent = (next: readonly UnsentSheetComment[]) => {
    const was = unsentRef.current;
    unsentRef.current = next;
    if (next.length > 0 || was.length > 0) setUnsent(next);
    if (next.length > was.length) reveal();
  };
  return { unsent, unsentRef, onUnsent };
}

/** Open a comment kept as the file closed on its cells again: `opened` once its box is open, `later` when the sheets are not drawn yet. */
export function reopenInSheet(viewer: SheetViewerHandle | null, annotation: Annotation, opened: () => void, later: () => void): void {
  const answer = viewer?.reopenComment(annotation) ?? 'not-drawn';
  if (answer === 'opened') opened();
  else if (answer === 'not-drawn') later();
}
