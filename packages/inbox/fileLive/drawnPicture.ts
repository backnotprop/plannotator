import { useEffect, useReducer, useRef } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';

/**
 * A picture's card is one version throughout: while the newer picture loads, its line, its menu (Add to your reply)
 * and its build stay on the one still drawn. `src`: the picture the card draws of the file; null: none.
 */
export function useDrawnPicture(file: InboxAttachmentState, saves: number, src: string | null): { attachment: InboxAttachmentState; saves: number } {
  const drawn = useRef({ file, saves, src });
  const loading = useRef(false);
  const [loads, loaded] = useReducer((n: number) => n + 1, 0);
  const was = drawn.current;
  const waits = src !== null && was.src !== null && was.src !== src && was.file.id === file.id;
  if (!waits) drawn.current = { file, saves, src };
  useEffect(() => {
    // One at a time, each drawn: saves faster than a slow line loads still show.
    if (!waits || loading.current) return;
    loading.current = true;
    const image = new Image();
    image.src = src;
    void image.decode().catch(() => {}).then(() => {
      loading.current = false;
      drawn.current = { file, saves, src };
      loaded();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waits, src, loads]);
  if (!waits) return { attachment: file, saves };
  return { attachment: { ...file, current: was.file.current, changed_since_sent: was.file.changed_since_sent }, saves: was.saves };
}
