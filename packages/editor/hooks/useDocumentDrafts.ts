/**
 * Per-document draft copies for local-file, folder, URL and last-message
 * annotate sessions and for plan review (server:
 * packages/shared/annotate-draft.ts, `/api/draft/document`). In plan review
 * and the URL / last-message sessions the server also lists the copies, and a
 * recovered session draft carries them (`adoptRestoredCopies` below, #1545).
 *
 * The session draft (useAnnotationDraft) carries the session's ROOT document.
 * Every other document the reviewer comments on — a folder session's files, a
 * single-file session's linked documents — is saved under that file's path,
 * so the comments survive a crash and come back when the file is opened again
 * in any session, alone or in a folder, even after an agent edited it. Each
 * document's saved comments are merged in the first time it is opened in this
 * session (ids the session already holds are skipped) and re-anchor by text;
 * one whose text is gone gets the Unanchored chip and still exports.
 *
 * Every request names this page (`?client=<clientId>`), and so does the
 * decision (App). The server then clears only the copies this page read,
 * wrote or restored: a copy an earlier page wrote (a tab that was reloaded
 * or crashed) and this page never saw is not deleted by this page's send.
 *
 * Inert unless the server advertised `documentDrafts` on /api/plan.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import type { FeedbackDocuments } from '@plannotator/ui/hooks/useLinkedDoc';
import type { ViewerHandle } from '@plannotator/ui/components/Viewer';
import { documentDraftAdditions, planDocumentDraftWrites, savedIds, type DocumentDraftState } from '../documentDrafts';
import { documentWithUnsaved, dropUnsaved, keepUnsaved, nextRetry, readUnsaved, RETRY_MS, unsavedDocumentName, type UnsavedDocument } from '@plannotator/ui/utils/unsavedDraft';
import { annotationOwnsHighlight } from '@plannotator/ui/utils/annotationOwnsHighlight';

const DEBOUNCE_MS = 500;
const HIGHLIGHT_REAPPLY_DELAY = 100;

export interface UseDocumentDraftsOptions {
  enabled: boolean;
  /** This page load's id (`?client=`); the decision sends the same one. */
  clientId: string;
  /** A decision was sent (or is in flight): stop writing. */
  submitted: boolean;
  /** The open linked/folder document, or null while the root is open. */
  activePath: string | null;
  /** A single-file session's own file: saved by the session draft, never here. */
  rootPath: string | null;
  getFeedbackDocuments: () => FeedbackDocuments;
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
  setAnnotations: (annotations: Annotation[]) => void;
  setGlobalAttachments: (attachments: ImageAttachment[]) => void;
  updateStoredAnnotations: (filepath: string, update: (annotations: Annotation[]) => Annotation[]) => boolean;
  viewerRef: RefObject<ViewerHandle | null>;
  /** Called before saved comments are merged into the open document. */
  onBeforeMerge?: () => void;
  /** Saved comments were merged into a document. */
  onRestored?: (path: string, count: number) => void;
}

export interface UseDocumentDraftsResult {
  /**
   * Documents the server will not keep a path copy for: outside the session's
   * roots (an Obsidian vault document), a symlink alias of the session's own
   * file, or not a regular file. The host keeps their comments in the session
   * draft instead, so they stay crash-recoverable.
   */
  unbackedPaths: ReadonlySet<string>;
  /** Send a pending (debounced) write now, if there is one (see
      useAnnotationDraft's flushPendingSave). */
  flushPendingWrite: () => void;
  /**
   * The session draft brought these documents' copies back (Draft
   * Recovered). Each copy counts as read, exactly as the server holds it, so
   * opening the document does not merge it a second time and an unchanged
   * copy is not written back. Each is also read once more under this page's
   * id (the body is ignored), so this page's decision clears it.
   */
  adoptRestoredCopies: (documents: ReadonlyArray<DocumentDraftState & { path: string }>) => void;
  /**
   * The reviewer dismissed a recovered draft: clear these documents' copies
   * too, so they do not come back when a document is opened. A document this
   * page already read is left alone: its comments are on screen.
   */
  discardCopies: (paths: readonly string[]) => void;
}

export function useDocumentDrafts(options: UseDocumentDraftsOptions): UseDocumentDraftsResult {
  const { enabled, clientId, submitted, activePath, rootPath, getFeedbackDocuments } = options;
  const client = `client=${encodeURIComponent(clientId)}`;
  const clientRef = useRef(client);
  clientRef.current = client;
  const latest = useRef(options);
  latest.current = options;

  /** Documents whose saved copy was read (found or not). */
  const loadedRef = useRef(new Set<string>());
  const inFlightRef = useRef(new Set<string>());
  /** What the server holds for each document, as last sent by this page. */
  const lastSentRef = useRef(new Map<string, string>());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writingRef = useRef(false);
  const rerunRef = useRef(false);
  const retryWaitRef = useRef(RETRY_MS);
  const keptRef = useRef(new Set<string>());
  /** The server refused a write because the review is decided. */
  const closedRef = useRef(false);

  const [unbackedPaths, setUnbackedPaths] = useState<ReadonlySet<string>>(() => new Set());

  const canWrite = enabled && !submitted;
  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;

  const mergeSaved = useCallback((path: string, saved: { annotations: unknown; globalAttachments: unknown }) => {
    const current = latest.current;
    if (current.activePath === path) {
      const additions = documentDraftAdditions(
        { annotations: current.annotations, globalAttachments: current.globalAttachments },
        saved,
      );
      const count = additions.annotations.length + additions.globalAttachments.length;
      if (count === 0) return;
      current.onBeforeMerge?.();
      const merged = [...current.annotations, ...additions.annotations];
      current.setAnnotations(merged);
      if (additions.globalAttachments.length > 0) {
        current.setGlobalAttachments([...current.globalAttachments, ...additions.globalAttachments]);
      }
      setTimeout(() => {
        current.viewerRef.current?.clearAllHighlights();
        current.viewerRef.current?.applySharedAnnotations(merged.filter(annotationOwnsHighlight));
      }, HIGHLIGHT_REAPPLY_DELAY);
      current.onRestored?.(path, count);
      return;
    }
    // The reviewer moved on before the copy arrived: merge into the stored
    // document instead (attachments of a stored document are not editable
    // from here, so only comments merge on this path).
    let added = 0;
    current.updateStoredAnnotations(path, (held) => {
      const additions = documentDraftAdditions({ annotations: held, globalAttachments: [] }, saved);
      added = additions.annotations.length;
      return added > 0 ? [...held, ...additions.annotations] : held;
    });
    if (added > 0) current.onRestored?.(path, added);
  }, []);

  // Read a document's saved copy the first time it is opened.
  useEffect(() => {
    if (!enabled || !activePath) return;
    if (rootPath && activePath === rootPath) return;
    if (loadedRef.current.has(activePath) || inFlightRef.current.has(activePath)) return;
    const path = activePath;
    inFlightRef.current.add(path);
    fetch(`/api/draft/document?path=${encodeURIComponent(path)}&${client}`)
      .then(async (res) => {
        if (res.status === 404) {
          loadedRef.current.add(path);
          return;
        }
        if (res.status === 400 || res.status === 403) {
          // Never loaded, so never written here: the session draft carries it.
          setUnbackedPaths((prev) => (prev.has(path) ? prev : new Set([...prev, path])));
          return;
        }
        if (!res.ok) return; // retried the next time the document opens
        const body = (await res.json().catch(() => null)) as { found?: unknown; annotations?: unknown; globalAttachments?: unknown } | null;
        if (!body) return;
        loadedRef.current.add(path);
        const unsaved = readUnsaved<UnsavedDocument>(unsavedDocumentName(path));
        // This page holds it from here: its decision clears it, whether or not the server turns out to have it all.
        if (unsaved) keptRef.current.add(path);
        // No copy (`found: false`; an older server answers 404, above).
        if (body.found === false) {
          if (unsaved) mergeSaved(path, documentWithUnsaved({ annotations: [], globalAttachments: [] }, unsaved));
          return;
        }
        // The copy is what the server holds now: sending it back unchanged is
        // pointless, and anything the merge adds still differs from it.
        lastSentRef.current.set(path, JSON.stringify([
          Array.isArray(body.annotations) ? body.annotations : [],
          Array.isArray(body.globalAttachments) ? body.globalAttachments : [],
        ]));
        const saved = { annotations: body.annotations, globalAttachments: body.globalAttachments };
        mergeSaved(path, unsaved ? documentWithUnsaved(saved, unsaved) : saved);
      })
      .catch(() => {})
      .finally(() => {
        inFlightRef.current.delete(path);
      });
  }, [enabled, activePath, rootPath, mergeSaved, client]);

  const writeNow = useCallback((keepalive: boolean) => {
    if (!canWriteRef.current || closedRef.current) return;
    if (writingRef.current) {
      rerunRef.current = true;
      return;
    }
    const current = latest.current;
    const { documents } = current.getFeedbackDocuments();
    const states = new Map<string, DocumentDraftState>();
    for (const [path, state] of documents) {
      states.set(path, { annotations: state.annotations, globalAttachments: state.globalAttachments });
    }
    const { writes, sent } = planDocumentDraftWrites({
      documents: states,
      lastSent: lastSentRef.current,
      loaded: loadedRef.current,
      rootPath: current.rootPath,
    });
    if (writes.length === 0) return;
    writingRef.current = true;
    for (const { path } of writes) keptRef.current.add(path);
    for (const { path, ...state } of writes) keepUnsaved(unsavedDocumentName(path), { ...state, had: savedIds(lastSentRef.current.get(path)) } satisfies UnsavedDocument);
    const dropKept = () => writes.forEach(({ path }) => dropUnsaved(unsavedDocumentName(path)));
    const retry = () => {
      const wait = retryWaitRef.current;
      retryWaitRef.current = nextRetry(wait);
      timerRef.current ??= setTimeout(() => {
        timerRef.current = null;
        writeNow(false);
      }, wait);
    };
    fetch(`/api/draft/document?${clientRef.current}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documents: writes }),
      keepalive,
    })
      .then((res) => {
        if (res.ok) {
          lastSentRef.current = sent;
          retryWaitRef.current = RETRY_MS;
          dropKept();
        } else if (res.status === 409) {
          closedRef.current = true;
          dropKept();
        } else if (res.status >= 500) retry();
      })
      .catch(retry)
      .finally(() => {
        writingRef.current = false;
        if (rerunRef.current) {
          rerunRef.current = false;
          writeNow(false);
        }
      });
  }, []);

  // What was sent with a decision never comes back from this browser; a decision that fails writes (and keeps) it again.
  useEffect(() => {
    if (submitted) for (const path of keptRef.current) dropUnsaved(unsavedDocumentName(path));
  }, [submitted]);

  // Debounced write whenever any document's comments change.
  useEffect(() => {
    if (!canWrite) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      writeNow(false);
    }, DEBOUNCE_MS);
  }, [canWrite, getFeedbackDocuments, writeNow]);

  // Flush a pending write when the page is hidden or closed.
  useEffect(() => {
    const flush = () => {
      if (timerRef.current === null) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      writeNow(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [writeNow]);

  const flushPendingWrite = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    writeNow(false);
  }, [writeNow]);

  const adoptRestoredCopies = useCallback((documents: ReadonlyArray<DocumentDraftState & { path: string }>) => {
    for (const doc of documents) {
      loadedRef.current.add(doc.path);
      // With an unsaved copy over it, it is not what the server holds: the next write sends it.
      if (readUnsaved(unsavedDocumentName(doc.path))) keptRef.current.add(doc.path);
      else lastSentRef.current.set(doc.path, JSON.stringify([doc.annotations, doc.globalAttachments]));
      // The session draft's load names no page: read the copy under this
      // page's id so this page's decision clears it.
      fetch(`/api/draft/document?path=${encodeURIComponent(doc.path)}&${clientRef.current}`).catch(() => {});
    }
  }, []);

  const discardCopies = useCallback((paths: readonly string[]) => {
    if (!canWriteRef.current || closedRef.current) return;
    const unread = paths.filter((path) => !loadedRef.current.has(path) && !inFlightRef.current.has(path));
    if (unread.length === 0) return;
    for (const path of unread) dropUnsaved(unsavedDocumentName(path));
    fetch(`/api/draft/document?${clientRef.current}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documents: unread.map((path) => ({ path, annotations: [], globalAttachments: [] })) }),
    }).catch(() => {});
  }, []);

  return { unbackedPaths, flushPendingWrite, adoptRestoredCopies, discardCopies };
}
