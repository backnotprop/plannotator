/**
 * Auto-save code review annotation drafts to the server.
 *
 * Similar to useAnnotationDraft but stores CodeAnnotation[] directly
 * (they're already compact — no tuple conversion needed).
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { CodeAnnotation, Annotation, CommentAnnotation } from '../types';
import { getDraftTransport, type DraftTransport } from './useAnnotationDraft';
import { flushBeforeReload } from '../utils/beforeReload';
import { DraftRefusedError, nextRetry, RETRY_MS } from '../utils/unsavedDraft';

const DEBOUNCE_MS = 500;
/** Bound on one read of a switched-onto target's draft (#1590). */
export const TARGET_LOAD_TIMEOUT_MS = 5000;

/** A target-bound transport refuses to write into a different review. The host
 * must refresh/adopt a target before saving can resume; retrying cannot fix it. */
export class DraftTargetChangedError extends DraftRefusedError {
  constructor() { super('Review draft target changed'); }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('draft load timed out')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

interface DraftData {
  codeAnnotations: CodeAnnotation[];
  contextNotes?: readonly CodeAnnotation[];
  descriptionAnnotations?: Annotation[];
  commentAnnotations?: CommentAnnotation[];
  viewedFiles?: string[];
  /**
   * Files the reviewer manually un-viewed, which auto-mark-viewed must never
   * re-check (the "come back to this" contract). Additive and optional: a
   * draft written before this field restores fine, and a draft carrying it is
   * ignored gracefully by an older build.
   *
   * Deliberately absent from `isEmpty` and from the engagement signal — a
   * session whose only state is suppression is still an empty draft and is
   * still cleared, keeping #948's clear-everything semantics untouched.
   */
  autoViewSuppressed?: string[];
  draftGeneration?: number;
  /**
   * Set by the review server (never by the client) when a draft is served
   * through its target key for a patch different from the one it was
   * saved on (#1590). The host re-checks line comments' anchors on restore.
   */
  patchChanged?: boolean;
  ts: number;
}

function readDraftGeneration(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function formatTimeAgo(ts: number): string {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days !== 1 ? 's' : ''} ago`;
}

interface CodeDraftBanner {
  count: number;
  viewedCount: number;
  timeAgo: string;
}

function readContextNotes(data: DraftData | null, enabled: boolean): CodeAnnotation[] {
  return enabled && Array.isArray(data?.contextNotes)
    ? data.contextNotes.filter(note => note?.role === 'context')
    : [];
}

function buildDraftBanner(data: DraftData | null, persistViewedFiles: boolean): CodeDraftBanner | null {
  if (!data) return null;
  const count = (Array.isArray(data.codeAnnotations) ? data.codeAnnotations.length : 0)
    + (Array.isArray(data.descriptionAnnotations) ? data.descriptionAnnotations.length : 0)
    + (Array.isArray(data.commentAnnotations) ? data.commentAnnotations.length : 0);
  const viewedCount = persistViewedFiles && Array.isArray(data.viewedFiles) ? data.viewedFiles.length : 0;
  return count || viewedCount ? { count, viewedCount, timeAgo: formatTimeAgo(data.ts || 0) } : null;
}

interface UseCodeAnnotationDraftOptions {
  /** Optional target-bound transport; the configured host transport is the default. */
  transport?: DraftTransport;
  annotations: CodeAnnotation[];
  /** Context notes for the active draft target. Pass an empty list to enable
   *  context recovery before the host has any live notes. */
  contextNotes?: readonly CodeAnnotation[];
  /** Receives saved context for the active target after its draft loads. */
  onRestoreContextNotes?: (notes: CodeAnnotation[], patchChanged: boolean) => void;
  descriptionAnnotations?: Annotation[];
  commentAnnotations?: CommentAnnotation[];
  viewedFiles: Set<string>;
  autoViewSuppressed?: Set<string>;
  isApiMode: boolean;
  submitted: boolean;
  /** Hosts with independent review-progress storage omit viewed state from drafts. */
  persistViewedFiles?: boolean;
  /** Receives the unsent items found on a target the session switched onto
   *  in place (#1590), already filtered to ids the session neither holds nor
   *  deleted. The host adds them to its state; autosave then saves the merge.
   *  Called synchronously before autosave resumes. */
  onDraftTargetMerge?: (items: CodeDraftMergeItems) => void;
  /** Bound on one read of a switched-onto target's draft. Default
   *  `TARGET_LOAD_TIMEOUT_MS`; exposed for tests. */
  targetLoadTimeoutMs?: number;
}

/** Items auto-merged from a switched-onto target's draft. */
export interface CodeDraftMergeItems {
  annotations: CodeAnnotation[];
  descriptionAnnotations: Annotation[];
  commentAnnotations: CommentAnnotation[];
  /** The server served the draft for a patch other than it was saved on. */
  patchChanged: boolean;
}

/** Draft state a review server reports after an in-place target switch
 *  (PR switch / PR diff-scope switch, #1590). */
export interface CodeDraftTargetState {
  found: boolean;
  draftGeneration: number | null;
  /** The new target's `Plannotator-Draft-Key` value, when it has one. */
  draftKey?: string;
}

interface UseCodeAnnotationDraftResult {
  /** Flush pending edits, then hold autosave until adoptDraftTarget resumes it. */
  flushBeforeSwitch: () => Promise<void>;
  /** Keep unsaved annotations in memory and offer an in-place refresh. */
  draftTargetChanged: boolean;
  draftBanner: CodeDraftBanner | null;
  /** `patchChanged` is true when the server served the draft for a patch other
   *  than the one it was saved on (the host re-checks line anchors). */
  restoreDraft: () => { annotations: CodeAnnotation[]; descriptionAnnotations: Annotation[]; commentAnnotations: CommentAnnotation[]; viewedFiles: string[]; autoViewSuppressed: string[]; patchChanged: boolean };
  getDraftGeneration: () => number;
  dismissDraft: () => void;
  /** Call with the server's `draftState` after an in-place target switch.
   *  Raises the generation counter to the new target's floor (so saves are
   *  not rejected against an old tombstone there) and, when that target holds
   *  a draft, loads it and hands its new items to `onDraftTargetMerge`. Until
   *  that one load settles (success, failure, or a newer switch) autosave does
   *  not write under the new target, so the switch cannot overwrite a draft
   *  it has not read yet; nothing else ever waits. */
  adoptDraftTarget: (state: CodeDraftTargetState | undefined, transport?: DraftTransport) => void;
}

export function useCodeAnnotationDraft({
  transport: transportOverride,
  annotations,
  contextNotes,
  onRestoreContextNotes,
  descriptionAnnotations = [],
  commentAnnotations = [],
  viewedFiles,
  autoViewSuppressed,
  isApiMode,
  submitted,
  onDraftTargetMerge,
  targetLoadTimeoutMs = TARGET_LOAD_TIMEOUT_MS,
  persistViewedFiles = true,
}: UseCodeAnnotationDraftOptions): UseCodeAnnotationDraftResult {
  const transport = transportOverride ?? getDraftTransport();
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const pendingSaveRef = useRef<(() => Promise<void>) | null>(null);
  const savingRef = useRef<Promise<void> | null>(null);
  const switchPausedRef = useRef(false);
  /** False once the host unmounted (a failed region's notice took its place, the page goes). */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [draftTargetChanged, setDraftTargetChanged] = useState(false);
  const targetChangedRef = useRef(false);
  const [draftBanner, setDraftBanner] = useState<CodeDraftBanner | null>(null);
  const draftDataRef = useRef<DraftData | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const submittedRef = useRef(submitted);
  submittedRef.current = submitted;
  const hasMountedRef = useRef(false);
  const draftGenerationRef = useRef(0);
  const persistViewedRef = useRef(persistViewedFiles);
  persistViewedRef.current = persistViewedFiles;
  // Distinguish clearing draft content from a fresh page with nothing to save.
  const hasHadAnnotationsRef = useRef(false);
  const hasHadContextRef = useRef(false);
  // In-place switch bookkeeping (#1590). Every adoptDraftTarget call starts a
  // new switch id; a load that resolves for an older id is ignored. While the
  // current switch's draft load is in flight, autosave skips writing (it
  // would overwrite a draft it has not merged yet) and remembers that it did,
  // so settling — success, failure, or supersede — always resumes saving.
  const switchSeqRef = useRef(0);
  const reportTargetChanged = (error: unknown, seq: number): boolean => {
    if (!(error instanceof DraftTargetChangedError)) return false;
    if (seq === switchSeqRef.current) {
      targetChangedRef.current = true;
      setDraftTargetChanged(true);
    }
    return true;
  };
  const awaitingTargetLoadRef = useRef(false);
  const skippedWhileAwaitingRef = useRef(false);
  // The switched-onto target's draft could not be read (both attempts failed
  // or timed out). Autosave then does not write under that target — it would
  // overwrite a draft nobody has seen — and instead retries the read on each
  // save attempt; a successful read (or the next switch) clears it.
  const targetUnreadableRef = useRef(false);
  // Kicks a read of the current target's draft; set by adoptDraftTarget.
  const retryTargetLoadRef = useRef<(() => void) | null>(null);
  const [saveNudge, setSaveNudge] = useState(0);
  const loadTimeoutRef = useRef(targetLoadTimeoutMs);
  loadTimeoutRef.current = targetLoadTimeoutMs;
  const onMergeRef = useRef(onDraftTargetMerge);
  onMergeRef.current = onDraftTargetMerge;
  const restoreContextRef = useRef(onRestoreContextNotes);
  restoreContextRef.current = onRestoreContextNotes;
  const latestRef = useRef({ annotations, descriptionAnnotations, commentAnnotations, contextNotes });
  latestRef.current = { annotations, descriptionAnnotations, commentAnnotations, contextNotes };
  const contextEnabled = contextNotes !== undefined;
  const waitingForRestore = contextEnabled && draftBanner !== null;
  function restoreSavedContext(data: DraftData | null): boolean {
    const notes = readContextNotes(data, latestRef.current.contextNotes !== undefined);
    if (!notes.length || !restoreContextRef.current) return false;
    hasHadContextRef.current = true;
    restoreContextRef.current(notes, data?.patchChanged === true);
    return true;
  }
  // Ids the reviewer removed during this session, so a later merge offer
  // (switching back onto a target saved before the removal) never brings a
  // deleted comment back. Re-adding an id (undo) clears it again.
  const removedIdsRef = useRef(new Set<string>());
  const seenIdsRef = useRef(new Set<string>());
  {
    const nowIds = new Set<string>([
      ...annotations.map((a) => a.id),
      ...descriptionAnnotations.map((a) => a.id),
      ...commentAnnotations.map((a) => a.id),
    ]);
    for (const id of seenIdsRef.current) if (!nowIds.has(id)) removedIdsRef.current.add(id);
    for (const id of nowIds) removedIdsRef.current.delete(id);
    seenIdsRef.current = nowIds;
  }

  // Load draft on mount
  useEffect(() => {
    if (!isApiMode) return;
    const seq = switchSeqRef.current;
    let cancelled = false;

    transportRef.current.load()
      .then(({ data, generation }) => {
        if (cancelled || seq !== switchSeqRef.current) return null;
        if (generation !== null) {
          draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
        }
        return data as DraftData | null;
      })
      .then((data: DraftData | null) => {
        if (cancelled || seq !== switchSeqRef.current) return;
        // Keep even a viewed-only draft while independent progress support is
        // unresolved; a failed/unsupported load may need to offer it later.
        draftDataRef.current = data;
        const generation = readDraftGeneration(data?.draftGeneration);
        if (generation !== null) {
          draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
        }
        const liveContext = latestRef.current.contextNotes;
        const recoveredContext = restoreSavedContext(data);
        hasMountedRef.current = true;
        setDraftBanner(buildDraftBanner(data, persistViewedRef.current));
        // Notes can arrive while the initial GET still holds autosave.
        if (liveContext?.length || recoveredContext) setSaveNudge(n => n + 1);
      })
      .catch((error) => {
        if (!cancelled && seq === switchSeqRef.current) {
          reportTargetChanged(error, seq);
          hasMountedRef.current = true;
        }
      });
    return () => { cancelled = true; };
  }, [isApiMode]);

  useEffect(() => {
    const data = draftDataRef.current;
    if (!data) return;
    setDraftBanner(buildDraftBanner(data, persistViewedFiles));
  }, [persistViewedFiles]);

  // Debounced auto-save on annotation/context/viewed changes.
  useEffect(() => {
    if (!isApiMode || submitted) return;
    if (!hasMountedRef.current) return;
    // Live notes can arrive before the reviewer accepts the saved draft.
    // Keep the existing draft on disk until that choice is made.
    if (waitingForRestore) return;

    // Viewed files can be seeded from a platform, and ordinary external
    // findings have their own lifecycle. Context is explicit draft content.
    const hasContext = (contextNotes?.length ?? 0) > 0;
    if (hasContext) hasHadContextRef.current = true;
    if (annotations.some((a) => !a.source) || descriptionAnnotations.length > 0 || commentAnnotations.length > 0) hasHadAnnotationsRef.current = true;

    const hadContext = hasHadContextRef.current;
    const isEmpty = !hasContext && annotations.length === 0 && descriptionAnnotations.length === 0 && commentAnnotations.length === 0 && (!persistViewedFiles || viewedFiles.size === 0);
    // Leave an unrestored draft alone while this page has never had content.
    if (isEmpty && !hasHadAnnotationsRef.current && !hadContext) return;

    if (timerRef.current) clearTimeout(timerRef.current);

    const seq = switchSeqRef.current;
    const persist = async () => {
      if (targetChangedRef.current) return;
      // The switched-onto target's draft is still loading: writing now would
      // overwrite it unread. Settling the load re-runs this effect.
      if (awaitingTargetLoadRef.current) {
        skippedWhileAwaitingRef.current = true;
        return;
      }
      if (targetUnreadableRef.current) {
        skippedWhileAwaitingRef.current = true;
        retryTargetLoadRef.current?.();
        return;
      }
      const draftGeneration = draftGenerationRef.current + 1;
      draftGenerationRef.current = draftGeneration;

      // Removing the last context note is a save to this target. A draft
      // DELETE can also clear other local drafts touched by this page.
      if (isEmpty && !hadContext) {
        // The user cleared everything (#948). Delete the draft with a generation
        // tombstone so it can't resurface on refresh and a late save can't revive
        // it. Mirrors useAnnotationDraft.persistNow — routed through the draft
        // transport seam so a host backend tombstones its own stored draft too.
        await transport.remove(draftGeneration, { keepalive: false });
        return;
      }

      const payload: DraftData = {
        codeAnnotations: annotations,
        ...(hadContext && { contextNotes: contextNotes ?? [] }),
        descriptionAnnotations,
        commentAnnotations,
        ...(persistViewedFiles ? { viewedFiles: [...viewedFiles] } : {}),
        ...(persistViewedFiles && autoViewSuppressed && autoViewSuppressed.size > 0
          ? { autoViewSuppressed: [...autoViewSuppressed] }
          : {}),
        draftGeneration,
        ts: Date.now(),
      };

      const send = async () => {
        await transport.save(payload, { keepalive: false });
        if (!hasContext && seq === switchSeqRef.current && draftGeneration === draftGenerationRef.current && !latestRef.current.contextNotes?.length) {
          hasHadContextRef.current = false;
        }
      };
      // The server is away: the same body again, until it is back or a newer save takes its place.
      const again = (wait: number) => (error: unknown) => {
        if (error instanceof DraftRefusedError) reportTargetChanged(error, seq);
        else {
          clearTimeout(retryRef.current);
          retryRef.current = setTimeout(() => {
            if (!mountedRef.current || submittedRef.current || switchPausedRef.current) return;
            if (seq === switchSeqRef.current && draftGeneration === draftGenerationRef.current) send().catch(again(nextRetry(wait)));
          }, wait);
        }
      };
      try { await send(); } catch (error) {
        again(RETRY_MS)(error);
        throw error;
      }
    };
    const save = async () => {
      try { await persist(); } catch (error) {
        reportTargetChanged(error, seq);
        throw error;
      }
    };
    pendingSaveRef.current = save;
    timerRef.current = setTimeout(() => {
      if (switchPausedRef.current) return;
      pendingSaveRef.current = null;
      savingRef.current = save();
      savingRef.current.catch(() => {});
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      const waiting = pendingSaveRef.current === save;
      pendingSaveRef.current = null;
      // The host unmounted with this save still waiting for the pause (a render error took the review's place):
      // send it now rather than drop it. A change of what is saved also runs this cleanup; it leaves the host mounted.
      if (waiting) queueMicrotask(() => {
        if (!mountedRef.current && !switchPausedRef.current) save().catch(() => {});
      });
    };
  }, [annotations, descriptionAnnotations, commentAnnotations, contextNotes, waitingForRestore, viewedFiles, autoViewSuppressed, isApiMode, submitted, saveNudge, persistViewedFiles, transport]);

  // A failure box's Reload (ui's RegionBoundary) sends the save waiting for the pause first.
  useEffect(() => flushBeforeReload(async () => {
    if (switchPausedRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    await savingRef.current?.catch(() => {});
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (pending) await pending().catch(() => {});
  }), []);

  const flushBeforeSwitch = useCallback(async () => {
    switchPausedRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    try {
      // Persistence is best-effort: a rejected earlier write must neither
      // block navigation nor skip a newer edit still waiting on debounce.
      await savingRef.current?.catch(() => {});
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      if (pending) await pending().catch(() => {});
    } finally {
      savingRef.current = null;
    }
  }, []);

  const restoreDraft = useCallback(() => {
    // Cancel any pending autosave so it can't fire with pre-restore state and
    // overwrite what we're about to restore.
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingSaveRef.current = null;
    const data = draftDataRef.current;
    setDraftBanner(null);
    draftDataRef.current = null;
    return {
      annotations: data?.codeAnnotations ?? [],
      descriptionAnnotations: data?.descriptionAnnotations ?? [],
      commentAnnotations: data?.commentAnnotations ?? [],
      patchChanged: data?.patchChanged === true,
      viewedFiles: persistViewedRef.current ? data?.viewedFiles ?? [] : [],
      autoViewSuppressed: persistViewedRef.current ? data?.autoViewSuppressed ?? [] : [],
    };
  }, []);

  const getDraftGeneration = useCallback(() => draftGenerationRef.current + 1, []);

  const dismissDraft = useCallback(() => {
    // Cancel any pending autosave so a late save can't revive the draft the user
    // just dismissed.
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingSaveRef.current = null;
    const deletedGeneration = draftGenerationRef.current + 1;
    draftGenerationRef.current = deletedGeneration;
    setDraftBanner(null);
    draftDataRef.current = null;
    const seq = switchSeqRef.current;
    transportRef.current.remove(deletedGeneration, { keepalive: false }).catch(error => {
      reportTargetChanged(error, seq);
    });
  }, []);

  // Unmount supersedes any in-flight target read, so a retry never fires
  // after the page (or a test host) is gone.
  useEffect(() => () => {
    switchSeqRef.current += 1;
    clearTimeout(retryRef.current);
  }, []);

  const adoptDraftTarget = useCallback((state: CodeDraftTargetState | undefined, nextTransport?: DraftTransport) => {
    if (!isApiMode) return;
    // undefined also resumes a FAILED switch, which has not repaired a
    // target mismatch. Only an applied server response may clear the notice.
    if (state) {
      targetChangedRef.current = false;
      setDraftTargetChanged(false);
    }
    if (switchPausedRef.current) {
      switchPausedRef.current = false;
      setSaveNudge(n => n + 1);
    }
    // A failed/superseded request did not adopt another target. Its current
    // draft may still be loading (or unreadable); retain that write protection.
    if (!state) return;
    if (latestRef.current.contextNotes !== undefined) {
      // A restore banner belongs to the target that offered it.
      draftDataRef.current = null;
      setDraftBanner(null);
      hasHadContextRef.current = false;
      hasHadAnnotationsRef.current = false;
    }
    // An applied switch supersedes the page-load read (its seq guard drops
    // the result), so it must open autosave itself. A failed/superseded
    // switch must not: the page-load read may still be in flight, and
    // saving before it settles could overwrite a draft the banner has not
    // offered yet.
    hasMountedRef.current = true;
    const targetTransport = nextTransport ?? transportRef.current;
    if (state.draftKey || !nextTransport) targetTransport.adopt?.(state.draftKey ?? null);
    // Every switch starts clean: a previous switch's load (if still in
    // flight) is superseded, an unreadable-target block is lifted, and any
    // write either of them held back resumes (under the new target).
    const seq = ++switchSeqRef.current;
    const resumeHeldWrite = () => {
      if (skippedWhileAwaitingRef.current) {
        skippedWhileAwaitingRef.current = false;
        setSaveNudge((n) => n + 1);
      }
    };
    awaitingTargetLoadRef.current = false;
    targetUnreadableRef.current = false;
    retryTargetLoadRef.current = null;
    const floor = readDraftGeneration(state.draftGeneration);
    if (floor !== null) draftGenerationRef.current = Math.max(draftGenerationRef.current, floor);
    if (!state.found) { resumeHeldWrite(); return; }

    const applyDraft = (data: unknown, generation: number | null) => {
      if (generation !== null) draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
      const draft = data as DraftData | null;
      if (!draft) return;
      const loadedGeneration = readDraftGeneration(draft.draftGeneration);
      if (loadedGeneration !== null) draftGenerationRef.current = Math.max(draftGenerationRef.current, loadedGeneration);
      // Only what the session neither holds nor deleted: the target may
      // carry this session's own blob from before a switch away and back.
      const current = latestRef.current;
      const skip = new Set<string>([
        ...current.annotations.map((a) => a.id),
        ...current.descriptionAnnotations.map((a) => a.id),
        ...current.commentAnnotations.map((a) => a.id),
        ...removedIdsRef.current,
      ]);
      const fresh = <T extends { id: string }>(items: T[] | undefined) =>
        (Array.isArray(items) ? items : []).filter((item) => !skip.has(item.id));
      if (restoreSavedContext(draft)) skippedWhileAwaitingRef.current = true;
      const items: CodeDraftMergeItems = {
        annotations: fresh(draft.codeAnnotations),
        descriptionAnnotations: fresh(draft.descriptionAnnotations),
        commentAnnotations: fresh(draft.commentAnnotations),
        patchChanged: draft.patchChanged === true,
      };
      if (items.annotations.length + items.descriptionAnnotations.length + items.commentAnnotations.length > 0) {
        onMergeRef.current?.(items);
      }
    };

    // One read = up to two attempts, each bounded by TARGET_LOAD_TIMEOUT_MS so
    // a hung GET takes the failure path instead of pausing autosave.
    const read = () => {
      if (switchSeqRef.current !== seq || awaitingTargetLoadRef.current) return;
      awaitingTargetLoadRef.current = true;
      const attempt = (remaining: number): void => {
        if (switchSeqRef.current !== seq) return; // superseded or unmounted
        withTimeout(targetTransport.load(), loadTimeoutRef.current)
          .then(({ data, generation }) => {
            if (switchSeqRef.current !== seq) return; // a newer switch owns the keys now
            // A debounced save armed before the read settled captured the
            // pre-merge state; drop it and save again from the merged render.
            if (timerRef.current) {
              clearTimeout(timerRef.current);
              timerRef.current = null;
              skippedWhileAwaitingRef.current = true;
            }
            applyDraft(data, generation);
            awaitingTargetLoadRef.current = false;
            targetUnreadableRef.current = false;
            resumeHeldWrite();
          })
          .catch((error) => {
            if (switchSeqRef.current !== seq) return;
            if (reportTargetChanged(error, seq)) {
              awaitingTargetLoadRef.current = false;
              return;
            }
            if (remaining > 0) { attempt(remaining - 1); return; }
            // Still unreadable: never overwrite it blind. Autosave keeps
            // running for the session and retries this read on its next
            // save attempt; the next switch lifts the block.
            awaitingTargetLoadRef.current = false;
            targetUnreadableRef.current = true;
          });
      };
      attempt(1);
    };
    retryTargetLoadRef.current = read;
    read();
  }, [isApiMode]);

  return { draftBanner, draftTargetChanged, restoreDraft, getDraftGeneration, dismissDraft, adoptDraftTarget, flushBeforeSwitch };
}
