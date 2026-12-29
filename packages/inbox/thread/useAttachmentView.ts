import { useCallback, useEffect, useRef, useState } from 'react';
import { isInboxTextKind, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { InboxApiError, type AttachmentView } from '../api';
import { inboxViewKind } from '../attachments';
import type { FileStage, StageVersion } from '../fileStage';
import { useUnanchoredSet } from '../unanchoredSet';
import { useAskAgain } from '../askAgain';

export function useAttachmentView(stage: FileStage, attachment: InboxAttachmentState, version: StageVersion) {
  // On a step React renders the new file before cleaning up the previous read. Never mount
  // a new viewer (and POST a whole HTML page) with the previous file's bytes.
  const readKey = [attachment.id, version, attachment.unavailable !== null, attachment.current?.sha256].join(':');
  const [loaded, setLoaded] = useState<{ key: string; view: AttachmentView } | null>(null);
  // A text on screen stays while its file changes on disk: newer text takes its place (fileLive), never an empty pane.
  const fileKey = [attachment.id, version, attachment.unavailable !== null].join(':');
  const kept = loaded !== null && loaded.key.startsWith(`${fileKey}:`) && version === 'current' && ['markdown', 'text', 'code'].includes(inboxViewKind(attachment.kind, attachment.name, loaded.view.text));
  const view = loaded && (loaded.key === readKey || kept) ? loaded.view : null;
  const keptRef = useRef(false);
  keptRef.current = kept;
  const refreshRef = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The text grew past what the window reads whole (413): the Download card instead.
  const [tooLarge, setTooLarge] = useState(false);
  const [unanchored, setUnanchored, reportUnanchored] = useUnanchoredSet();
  // The read got no answer (the line was down, the Inbox stopped for a moment): read again until it does.
  const [lost, setLost] = useState<string | null>(null);
  /** The error shown is a read's, not a comment's that was not saved. */
  const unread = useRef(false);
  // The current file cannot be read (gone, or no longer the file that was sent): the sent version opens.
  const currentUnavailable = attachment.unavailable !== null;
  const kind = inboxViewKind(attachment.kind, attachment.name, view?.text);
  const effectiveVersion = currentUnavailable || kind === 'plannotator-diagram' ? 'sent' : version;
  // Text kinds read through the view route; an image draws from its own route, a PDF or a file downloads.
  const readsText = isInboxTextKind(attachment.kind);

  /** A read failed: what the pane says, and whether it asks again. Null: answered. Newer text for a text on screen reports here too (fileLive). */
  const failed = (cause: unknown) => {
    if (cause === null) {
      if (unread.current) setError(null);
      unread.current = false;
      return setLost(null);
    }
    if (cause instanceof InboxApiError && cause.code === 'attachment_too_large') {
      setLoaded(null);
      setUnanchored(new Set());
      if (unread.current) setError(null);
      unread.current = false;
      return setTooLarge(true);
    }
    unread.current = true;
    setError(cause instanceof InboxApiError ? cause.message : 'The file could not be opened.');
    setLost(cause instanceof InboxApiError ? null : readKey);
  };

  useEffect(() => {
    if (keptRef.current && refreshRef.current) return refreshRef.current();
    let cancelled = false;
    const setView = (view: AttachmentView) => setLoaded({ key: readKey, view });
    unread.current = false;
    setLoaded(null);
    setTooLarge(false);
    setError(null);
    setLost(null);
    setUnanchored(new Set());
    // Kept or read ahead: drawn once the step's frame has painted (a long render never inside the click), then checked again in idle time.
    const kept = readsText ? stage.drawKept(attachment, effectiveVersion, setView) : null;
    if (kept) return kept;
    if (!readsText) return;
    stage
      .read(attachment, effectiveVersion)
      .then((next) => !cancelled && setView(next))
      .catch((cause) => !cancelled && failed(cause));
    return () => void (cancelled = true);
    // A changed file on disk (a new hash) reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, effectiveVersion, readsText, stage]);

  useAskAgain(lost === readKey ? readKey : null, () => stage.read(attachment, effectiveVersion), (next) => {
    // A text still on screen takes the newer one as it does any other: never under a comment being written.
    if (keptRef.current && refreshRef.current) {
      failed(null);
      return refreshRef.current();
    }
    setLoaded({ key: readKey, view: next });
    setError(null);
    setLost(null);
  });

  const showNewer = useCallback((next: AttachmentView) => {
    setLoaded({ key: readKey, view: next });
    setUnanchored(new Set());
  }, [readKey, setUnanchored]);

  return {
    showNewer, failed, refreshRef,
    view, kind, effectiveVersion, currentUnavailable, readsText,
    error, setError, tooLarge, setTooLarge, unanchored, setUnanchored, reportUnanchored,
  };
}
