import { useLayoutEffect, useMemo, useRef } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { settleDrafts } from '../boxDraftsReload';

/**
 * A half-written comment keeps the version it was written on: a file opened again after it changed on disk opens at the
 * version sent when the words are on that one. Any other version is gone, so they come back on the one shown.
 */
export function useDraftVersion(file: InboxAttachmentState, shown: 'current' | 'sent', key: string, open: { still: boolean; toSent: () => void }): { chose: () => void } {
  // While drawing, before the file's own row reads what waits for it; again once a pending file is read.
  const onSent = useMemo(() => !open.still && settleDrafts(file, shown), [key, file.current === null]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The person picked this version: it stays, whatever waits on the other. */
  const chosen = useRef(false);
  useLayoutEffect(() => {
    if (onSent && !chosen.current) open.toSent();
    chosen.current = false;
  }, [key, onSent]); // eslint-disable-line react-hooks/exhaustive-deps
  return { chose: () => void (chosen.current = true) };
}
