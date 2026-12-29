/**
 * Auto-save annotation drafts to the server.
 *
 * Stores full Annotation[] objects directly (preserving all fields
 * including `source`, `id`, offsets, and meta). On mount, checks for
 * an existing draft and exposes banner state for the UI to offer restoration.
 *
 * Direct edits persist alongside annotations: the host supplies a
 * `getEditedMarkdown` getter (the live editor buffer or last committed edit,
 * null when none) and calls `scheduleDraftSave()` on edit activity. The
 * getter is read at save time, not reactively, so per-keystroke saves don't
 * require pushing the full document through React state.
 *
 * Backward compatible: loads old tuple-serialized drafts via fromShareable().
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { SourceSaveCapability } from '@plannotator/core/source-save';
import type { Annotation, CodeAnnotation, ImageAttachment } from '../types';
import { fromShareable, parseShareableImages } from '../utils/sharing';
import type { ShareableAnnotation } from '../utils/sharing';
import { documentWithUnsaved, DraftRefusedError, keepingUnsaved, nextRetry, readUnsaved, RETRY_MS, unsavedDocumentName, type UnsavedDocument } from '../utils/unsavedDraft';

const DEBOUNCE_MS = 500;

/**
 * Transport for persisting annotation/edit drafts. The default reproduces
 * Plannotator's `/api/draft` server protocol verbatim. A host (e.g. Workspaces)
 * may override it to persist drafts through its own backend.
 *
 * CONTRACT — a host overriding this MUST preserve the 3-party generation
 * protocol or ghost drafts resurrect:
 *  - `save` must be best-effort on page close (the default uses `keepalive`
 *    with a retry-without-keepalive on failure, gated by a generation match).
 *  - `remove(generation)` is a generation-gated TOMBSTONE: the host's store
 *    must reject any later `save` whose `draftGeneration` is <= the deleted
 *    generation (delete-on-submit + tombstoning). The hook pre-increments
 *    `draftGeneration` and threads `getDraftGeneration()` out to the host,
 *    which sends it on approve/deny/feedback/exit so the server deletes the
 *    draft with the right generation. Drop this and a debounced save landing
 *    after submit re-creates a draft the server just deleted.
 *  - `load` returns the raw stored body (or null) plus the generation the
 *    store reports when there is NO draft (the default reads `draftGeneration`
 *    from the 204 `Plannotator-Draft-Generation` header) so the client can resume past a tombstone.
 *  - `save` MAY resolve `{ staleGeneration }` when the store refused the body
 *    as stale (the default reads it from a `409 { draftGeneration }` that is
 *    not marked `decided: true`, which
 *    annotate servers answer when the file's path copy was deleted or moved
 *    ahead by another session). The hook then raises its counter above that
 *    generation and saves again, once. Resolving nothing keeps the old
 *    behavior, so a host transport that never refuses needs no change.
 *  - `save` rejects when the store could not be reached: the hook sends the same body again every few seconds while it
 *    is still the latest. Reject with `DraftRefusedError` when sending it again cannot help.
 */
export interface DraftTransport {
  /** GET the draft. `data` is the raw stored body (null if none). `generation`
      is the store's reported generation when there is no draft (null otherwise). */
  load(): Promise<{ data: unknown | null; generation: number | null; key?: string | null }>;
  /** Persist the draft body. `keepalive` requests best-effort delivery on close.
      Resolves `{ staleGeneration }` when the store refused the body as stale. */
  save(body: object, opts: { keepalive: boolean }): Promise<void | DraftSaveRefused>;
  /** Generation-gated tombstone delete. */
  remove(generation: number, opts: { keepalive: boolean }): Promise<void>;
  /** The page moved onto another draft in place (`key`: DRAFT_KEY_HEADER's value for it, null when it has none). */
  adopt?(key: string | null): void;
}

/** A save the store refused as stale: the highest generation it knows. */
export interface DraftSaveRefused {
  staleGeneration: number;
}

/**
 * Default transport — Plannotator's `/api/draft` fetches, moved verbatim.
 * `save` rejects on failure (the keepalive retry stays in the hook so its
 * generation-match gate is preserved), and so does `remove`. What neither
 * could deliver stays in this browser (utils/unsavedDraft.ts).
 */
let draftKey: string | null = null;
const draftUrl = (query: Record<string, string> = {}) => {
  const params = new URLSearchParams({ ...(draftKey ? { key: draftKey.split('/')[0]! } : {}), ...query }).toString();
  return params ? `/api/draft?${params}` : '/api/draft';
};
const refuseFailed = async (res: Response) => {
  if (res.status >= 500) throw new Error('The draft was not saved');
  if (res.status !== 409) return null;
  const refusal = (await res.json().catch(() => null)) as (MissingDraftData & { decided?: boolean; code?: string }) | null;
  if (refusal?.code === 'draft_target_changed') throw new DraftRefusedError('This address holds another review now');
  return refusal;
};
const defaultDraftTransport: DraftTransport = keepingUnsaved({
  adopt(key) {
    draftKey = key;
  },
  async load() {
    const res = await fetch('/api/draft');
    const key = draftKeyOf(res);
    if (res.status === 204) return { data: null, generation: missingDraftGeneration(res), key };
    const data = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) return { data: null, generation: null };
    return { data, generation: null, key };
  },
  save(body, { keepalive }) {
    const payload = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json' };
    return fetch(draftUrl(), { method: 'POST', headers, body: payload, keepalive }).then(
      async (res): Promise<void | DraftSaveRefused> => {
        const data = await refuseFailed(res);
        // The review was decided: saving again would put back comments that
        // were just sent, so a decided refusal is never retried.
        if (data?.decided === true) return;
        const staleGeneration = readDraftGeneration(data?.draftGeneration);
        return staleGeneration !== null ? { staleGeneration } : undefined;
      },
    );
  },
  async remove(generation, { keepalive }) {
    await refuseFailed(await fetch(draftUrl({ generation: String(generation) }), { method: 'DELETE', keepalive }));
  },
});

let draftTransport: DraftTransport = defaultDraftTransport;

/** Read the active draft transport at call time (so a late override is honored). */
export function getDraftTransport(): DraftTransport {
  return draftTransport;
}

/** Override the draft transport. Call once at app startup. */
export function setDraftTransport(t: DraftTransport): void {
  draftTransport = t;
}

/** Reset to the default `/api/draft` transport. Mainly for tests. */
export function resetDraftTransport(): void {
  draftTransport = defaultDraftTransport;
  defaultDraftTransport.adopt?.(null);
}

type DraftSourceSaveCapability = Extract<SourceSaveCapability, { enabled: true }>;

export interface DraftEditedDocument {
  key: string;
  sourceSave: DraftSourceSaveCapability;
  sessionOpenText: string;
  diskBaseline: string;
  currentText: string;
  savedChange?: DraftSavedFileChange;
}

export interface DraftSavedFileChange {
  key: string;
  path: string;
  basename: string;
  beforeText: string;
  afterText: string;
  beforeHash?: string;
  afterHash?: string;
  sourceSave: DraftSourceSaveCapability;
}

/**
 * A linked document's saved comments, offered with the session draft. The
 * server writes this list (`documents` on GET /api/draft, plan review and
 * annotate sessions on a URL or the last message: packages/shared/annotate-draft.ts);
 * the hook never sends it. Each entry belongs to the document at `path`, not
 * to the session's root.
 */
export interface DraftDocumentCopy {
  path: string;
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
}

/** New format: full objects. */
interface DraftData {
  annotations: Annotation[];
  codeAnnotations?: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  /** Direct-edit document text. Present only when it differs from the
      as-submitted baseline ('' is a real value: a committed emptied doc). */
  editedMarkdown?: string;
  /** Source-backed direct edits for folder/single-file annotate sessions. */
  editedDocuments?: DraftEditedDocument[];
  /** Source-backed edits that were already saved to disk but not sent yet. */
  savedFileChanges?: DraftSavedFileChange[];
  /** Client-side generation used to ignore stale saves after a draft delete. */
  draftGeneration?: number;
  /** Server-written on load only: other documents' saved comments. */
  documents?: unknown;
  ts: number;
}

interface MissingDraftData {
  found?: false;
  draftGeneration?: number;
}

/** Old format: compact tuples (for backward compat on load). */
interface LegacyDraftData {
  a: ShareableAnnotation[];
  g?: unknown[];
  d?: (string | null)[];
  ts: number;
}

function isLegacyDraft(data: unknown): data is LegacyDraftData {
  return !!data && typeof data === 'object' && 'a' in data && Array.isArray((data as LegacyDraftData).a);
}

function parseDraftEditedDocument(value: unknown): DraftEditedDocument | null {
  if (!value || typeof value !== 'object') return null;
  const doc = value as Partial<DraftEditedDocument>;
  const sourceSave = doc.sourceSave as Partial<DraftSourceSaveCapability> | undefined;
  if (!(
    typeof doc.key === 'string' &&
    typeof doc.sessionOpenText === 'string' &&
    typeof doc.diskBaseline === 'string' &&
    typeof doc.currentText === 'string' &&
    isDraftSourceSaveCapability(sourceSave)
  )) {
    return null;
  }
  const savedChange = parseDraftSavedFileChange(doc.savedChange, sourceSave);
  return {
    key: doc.key,
    sourceSave,
    sessionOpenText: doc.sessionOpenText,
    diskBaseline: doc.diskBaseline,
    currentText: doc.currentText,
    ...(savedChange ? { savedChange } : {}),
  };
}

function isDraftSavedFileChange(value: unknown): value is DraftSavedFileChange {
  return parseDraftSavedFileChange(value) !== null;
}

function parseDraftSavedFileChange(
  value: unknown,
  fallbackSourceSave?: DraftSourceSaveCapability,
): DraftSavedFileChange | null {
  if (!value || typeof value !== 'object') return null;
  const change = value as Partial<DraftSavedFileChange>;
  if (!(
    typeof change.key === 'string' &&
    typeof change.path === 'string' &&
    typeof change.basename === 'string' &&
    typeof change.beforeText === 'string' &&
    typeof change.afterText === 'string' &&
    (change.beforeHash === undefined || typeof change.beforeHash === 'string') &&
    (change.afterHash === undefined || typeof change.afterHash === 'string')
  )) {
    return null;
  }
  const sourceSave = isDraftSourceSaveCapability(change.sourceSave)
    ? change.sourceSave
    : fallbackSourceSave;
  if (!sourceSave) return null;
  return {
    key: change.key,
    path: change.path,
    basename: change.basename,
    beforeText: change.beforeText,
    afterText: change.afterText,
    beforeHash: change.beforeHash,
    afterHash: change.afterHash,
    sourceSave,
  };
}

function isDraftSourceSaveCapability(value: unknown): value is DraftSourceSaveCapability {
  const sourceSave = value as Partial<DraftSourceSaveCapability> | undefined;
  return (
    !!sourceSave &&
    sourceSave.enabled === true &&
    typeof sourceSave.path === 'string' &&
    typeof sourceSave.basename === 'string' &&
    typeof sourceSave.hash === 'string' &&
    typeof sourceSave.mtimeMs === 'number' &&
    typeof sourceSave.size === 'number' &&
    typeof sourceSave.eol === 'string'
  );
}

/** The server's `documents` list: entries with a path and at least one comment or attachment. */
function parseDraftDocuments(value: unknown): DraftDocumentCopy[] {
  if (!Array.isArray(value)) return [];
  const documents: DraftDocumentCopy[] = [];
  for (const entry of value) {
    const doc = entry as Partial<DraftDocumentCopy> | null;
    if (!doc || typeof doc.path !== 'string' || doc.path.length === 0) continue;
    const annotations = Array.isArray(doc.annotations)
      ? doc.annotations.filter((a): a is Annotation => !!a && typeof a === 'object' && typeof (a as Annotation).id === 'string')
      : [];
    const globalAttachments = Array.isArray(doc.globalAttachments)
      ? doc.globalAttachments.filter((g): g is ImageAttachment => !!g && typeof g === 'object' && typeof (g as ImageAttachment).path === 'string')
      : [];
    if (annotations.length === 0 && globalAttachments.length === 0) continue;
    const unsaved = readUnsaved<UnsavedDocument>(unsavedDocumentName(doc.path));
    documents.push({ path: doc.path, ...(unsaved ? documentWithUnsaved({ annotations, globalAttachments }, unsaved) : { annotations, globalAttachments }) });
  }
  return documents;
}

const countDraftDocuments = (documents: DraftDocumentCopy[]): number =>
  documents.reduce((total, doc) => total + doc.annotations.length + doc.globalAttachments.length, 0);

export const DRAFT_GENERATION_HEADER = 'Plannotator-Draft-Generation';

export const DRAFT_KEY_HEADER = 'Plannotator-Draft-Key';
export const draftKeyOf = (res: Response): string | null => res.headers?.get(DRAFT_KEY_HEADER) ?? null;

export function missingDraftGeneration(res: Response): number | null {
  const header = res.headers.get(DRAFT_GENERATION_HEADER);
  return header === null || header === '' ? null : readDraftGeneration(Number(header));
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

interface UseAnnotationDraftOptions {
  annotations: Annotation[];
  codeAnnotations?: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  /** Current direct-edit text (live buffer or last commit), or null when the
      document matches the as-submitted baseline. Read at save time. */
  getEditedMarkdown?: () => string | null;
  /** Current dirty source-backed documents. Read at save time. */
  getEditedDocuments?: () => DraftEditedDocument[];
  /** Current saved source-backed edits. Read at save time. */
  getSavedFileChanges?: () => DraftSavedFileChange[];
  isApiMode: boolean;
  isSharedSession: boolean;
  submitted: boolean;
}

interface RestoredDraft {
  annotations: Annotation[];
  codeAnnotations: CodeAnnotation[];
  globalAttachments: ImageAttachment[];
  editedMarkdown: string | null;
  editedDocuments: DraftEditedDocument[];
  savedFileChanges: DraftSavedFileChange[];
  /** Other documents' saved comments, each for the document at its path.
      `annotations` / `globalAttachments` above are the root document's. */
  documents: DraftDocumentCopy[];
}

/** What the Draft Recovered banner says it found. */
export interface DraftBanner {
  count: number;
  timeAgo: string;
  hasEdits: boolean;
  /** How many other documents hold comments (absent: the root's alone). */
  documents?: number;
  /** How many of `count` are on those other documents. */
  documentComments?: number;
}

interface UseAnnotationDraftResult {
  /** `count` includes the other documents' comments; `documents` is how many
      other documents hold some and `documentComments` how many of `count`
      they hold (both absent when the draft is the root's alone). */
  draftBanner: DraftBanner | null;
  restoreDraft: () => RestoredDraft;
  /** Debounced save trigger for changes the reactive deps can't see
      (editor keystrokes, edit commit/discard). Stable identity. */
  scheduleDraftSave: () => void;
  scheduleDraftSaveAfterSubmitFailure: () => void;
  getDraftGeneration: () => number;
  /** Discard the offered draft. Returns the other documents' comments that
      were offered with it (empty for a root-only draft), so the host can
      discard their copies too. */
  dismissDraft: () => DraftDocumentCopy[];
  /** Send a pending (debounced) save now, if there is one. For a session
      that ends WITHOUT a decision body (the agent closed it): the comment
      typed just before must still reach the kept draft. */
  flushPendingSave: () => void;
  /** True once the saved draft has been looked up (found or not), so a
      caller can wait for `draftBanner` to be final. Stays false outside API
      mode and in a shared session, where no draft is looked up. */
  draftChecked: boolean;
}

export function useAnnotationDraft({
  annotations,
  codeAnnotations = [],
  globalAttachments,
  getEditedMarkdown,
  getEditedDocuments,
  getSavedFileChanges,
  isApiMode,
  isSharedSession,
  submitted,
}: UseAnnotationDraftOptions): UseAnnotationDraftResult {
  const [draftBanner, setDraftBanner] = useState<DraftBanner | null>(null);
  const [draftChecked, setDraftChecked] = useState(false);
  const draftDataRef = useRef<RestoredDraft | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasMountedRef = useRef(false);
  const draftGenerationRef = useRef(0);

  // Latest-values ref so the stable scheduleDraftSave reads current data when
  // the debounce fires, without re-creating callbacks per keystroke.
  const latestRef = useRef({ annotations, codeAnnotations, globalAttachments, getEditedMarkdown, getEditedDocuments, getSavedFileChanges });
  latestRef.current = { annotations, codeAnnotations, globalAttachments, getEditedMarkdown, getEditedDocuments, getSavedFileChanges };
  const canPersist = isApiMode && !isSharedSession && !submitted;
  const canPersistRef = useRef(canPersist);
  canPersistRef.current = canPersist;

  // Load draft on mount
  useEffect(() => {
    if (!isApiMode || isSharedSession) return;

    getDraftTransport().load()
      .then(({ data, generation }) => {
        if (generation !== null) {
          draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
        }
        return data as DraftData | LegacyDraftData | null;
      })
      .then((data: DraftData | LegacyDraftData | null) => {
        if (!data) {
          hasMountedRef.current = true;
          return;
        }

        let restoredAnnotations: Annotation[];
        let restoredCodeAnnotations: CodeAnnotation[] = [];
        let restoredGlobal: ImageAttachment[];

        if (isLegacyDraft(data)) {
          // Old tuple format — deserialize via fromShareable
          restoredAnnotations = data.a.length > 0 ? fromShareable(data.a, data.d) : [];
          restoredGlobal = data.g ? (parseShareableImages(data.g as Parameters<typeof parseShareableImages>[0]) ?? []) : [];
        } else if (Array.isArray(data.annotations)) {
          // New direct-object format
          const generation = readDraftGeneration(data.draftGeneration);
          if (generation !== null) {
            draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
          }
          restoredAnnotations = data.annotations;
          restoredCodeAnnotations = Array.isArray(data.codeAnnotations) ? data.codeAnnotations : [];
          restoredGlobal = Array.isArray(data.globalAttachments) ? data.globalAttachments : [];
        } else if (Array.isArray((data as DraftData).codeAnnotations) && (data as DraftData).codeAnnotations!.length > 0) {
          const generation = readDraftGeneration((data as DraftData).draftGeneration);
          if (generation !== null) {
            draftGenerationRef.current = Math.max(draftGenerationRef.current, generation);
          }
          restoredAnnotations = [];
          restoredCodeAnnotations = (data as DraftData).codeAnnotations!;
          restoredGlobal = Array.isArray((data as DraftData).globalAttachments) ? (data as DraftData).globalAttachments : [];
        } else {
          hasMountedRef.current = true;
          return;
        }

        const restoredEdited =
          !isLegacyDraft(data) && typeof (data as DraftData).editedMarkdown === 'string'
            ? (data as DraftData).editedMarkdown!
            : null;
        const restoredEditedDocuments =
          !isLegacyDraft(data) && Array.isArray((data as DraftData).editedDocuments)
            ? (data as DraftData).editedDocuments!
                .map(parseDraftEditedDocument)
                .filter((doc): doc is DraftEditedDocument => doc !== null)
            : [];
        const restoredSavedFileChanges =
          !isLegacyDraft(data) && Array.isArray((data as DraftData).savedFileChanges)
            ? (data as DraftData).savedFileChanges!.filter(isDraftSavedFileChange)
            : [];
        const restoredDocuments = !isLegacyDraft(data) ? parseDraftDocuments((data as DraftData).documents) : [];

        const totalCount =
          restoredAnnotations.length + restoredCodeAnnotations.length + restoredGlobal.length + countDraftDocuments(restoredDocuments);
        if (totalCount > 0 || restoredEdited !== null || restoredEditedDocuments.length > 0 || restoredSavedFileChanges.length > 0) {
          draftDataRef.current = {
            annotations: restoredAnnotations,
            codeAnnotations: restoredCodeAnnotations,
            globalAttachments: restoredGlobal,
            editedMarkdown: restoredEdited,
            editedDocuments: restoredEditedDocuments,
            savedFileChanges: restoredSavedFileChanges,
            documents: restoredDocuments,
          };
          setDraftBanner({
            count: totalCount,
            timeAgo: formatTimeAgo(data.ts || 0),
            hasEdits: restoredEdited !== null || restoredEditedDocuments.length > 0 || restoredSavedFileChanges.length > 0,
            ...(restoredDocuments.length > 0
              ? { documents: restoredDocuments.length, documentComments: countDraftDocuments(restoredDocuments) }
              : {}),
          });
        }
        hasMountedRef.current = true;
      })
      .catch(() => {
        hasMountedRef.current = true;
      })
      .finally(() => setDraftChecked(true));
  }, [isApiMode, isSharedSession]);

  const persistNow = useCallback((keepalive: boolean, retried = false) => {
    // Re-check: the session may have been submitted while the debounce was
    // pending — a save landing after submit would resurrect a draft the
    // server just deleted, ghosting it into the next session for this plan.
    if (!canPersistRef.current) return;
    const { annotations, codeAnnotations, globalAttachments, getEditedMarkdown, getEditedDocuments, getSavedFileChanges } = latestRef.current;
    const editedMarkdown = getEditedMarkdown?.() ?? null;
    const editedDocuments = getEditedDocuments?.() ?? [];
    const savedFileChanges = getSavedFileChanges?.() ?? [];

    if (annotations.length === 0 && codeAnnotations.length === 0 && globalAttachments.length === 0 && editedMarkdown === null && editedDocuments.length === 0 && savedFileChanges.length === 0) {
      // An offer the person has not answered (Draft Recovered: Restore or
      // Dismiss) holds their words: an empty page must not delete it. The
      // page re-sets its empty annotations after a file changed on disk, and
      // this DELETE used to take the offered draft before any answer.
      if (draftDataRef.current) return;
      // Everything was cleared (last annotation removed, edits discarded).
      // A stale draft left on disk would offer back content the user
      // explicitly threw away.
      const deletedGeneration = draftGenerationRef.current + 1;
      draftGenerationRef.current = deletedGeneration;
      getDraftTransport().remove(deletedGeneration, { keepalive }).catch(() => {});
      return;
    }

    const draftGeneration = draftGenerationRef.current + 1;
    draftGenerationRef.current = draftGeneration;
    const payload: DraftData = {
      annotations,
      codeAnnotations,
      globalAttachments,
      ...(editedMarkdown !== null ? { editedMarkdown } : {}),
      ...(editedDocuments.length > 0 ? { editedDocuments } : {}),
      ...(savedFileChanges.length > 0 ? { savedFileChanges } : {}),
      draftGeneration,
      ts: Date.now(),
    };

    // The transport moves the POST behind the seam; the keepalive retry-on-failure
    // gate stays in the hook verbatim so a host transport that resolves/rejects on
    // failure still won't resurrect a superseded save.
    // A refused (stale) save means the store moved past this tab's counter:
    // another session on the same file decided or saved ahead of it. Adopt
    // the store's generation and save again, so the reviewer's comments are
    // not silently left unsaved. Only while this is still the latest save,
    // and only once per save.
    const retryIfRefused = (result: void | DraftSaveRefused) => {
      if (!result || retried) return;
      if (!canPersistRef.current || draftGenerationRef.current !== draftGeneration) return;
      draftGenerationRef.current = Math.max(draftGenerationRef.current, result.staleGeneration);
      persistNowRef.current(false, true);
    };

    const isLatest = () => canPersistRef.current && draftGenerationRef.current === draftGeneration;
    const send = (closing: boolean, wait: number) => {
      getDraftTransport().save(payload, { keepalive: closing }).then(retryIfRefused, (error) => {
        if (!isLatest() || error instanceof DraftRefusedError) return;
        // Chromium caps keepalive bodies (~64KB); retry without it. Completes
        // fine when the page was only backgrounded, best-effort on close.
        if (closing) return send(false, wait);
        // The server is away: the same body again, until it is back or a newer save takes its place.
        clearTimeout(retryRef.current);
        retryRef.current = setTimeout(() => {
          if (isLatest()) send(false, nextRetry(wait));
        }, wait);
      });
    };
    send(keepalive, RETRY_MS);
  }, []);
  const persistNowRef = useRef(persistNow);
  persistNowRef.current = persistNow;

  const scheduleDraftSave = useCallback(() => {
    if (!canPersistRef.current || !hasMountedRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      persistNow(false);
    }, DEBOUNCE_MS);
  }, [persistNow]);

  const scheduleDraftSaveAfterSubmitFailure = useCallback(() => {
    setTimeout(() => {
      scheduleDraftSave();
    }, 0);
  }, [scheduleDraftSave]);

  const getDraftGeneration = useCallback(() => draftGenerationRef.current + 1, []);

  const flushPendingSave = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    persistNow(false);
  }, [persistNow]);

  // Flush a pending save when the page is backgrounded or closed — otherwise
  // the last debounce window of typing is lost on tab close, and reopening
  // the (still-running) session would restore a draft missing those
  // keystrokes. Only fires when a save is actually pending.
  useEffect(() => {
    const flush = () => {
      if (timerRef.current === null) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      persistNow(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [persistNow]);

  // Debounced auto-save on content changes. The submitted/isSubmitting gate is
  // read inside the effect, but it is deliberately not a trigger: when a submit
  // attempt finishes and flips the gate back open, we should not recreate a
  // draft that was just deleted unless the user actually changes feedback again.
  useEffect(() => {
    if (!isApiMode || isSharedSession || submitted) return;
    if (!hasMountedRef.current) return;
    scheduleDraftSave();
  }, [annotations, codeAnnotations, globalAttachments, isApiMode, isSharedSession, scheduleDraftSave]);

  // Clear any pending save on unmount.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      clearTimeout(retryRef.current);
    };
  }, []);

  const restoreDraft = useCallback((): RestoredDraft => {
    const data = draftDataRef.current;
    setDraftBanner(null);
    draftDataRef.current = null;

    if (!data) return { annotations: [], codeAnnotations: [], globalAttachments: [], editedMarkdown: null, editedDocuments: [], savedFileChanges: [], documents: [] };

    return data;
  }, []);

  const dismissDraft = useCallback((): DraftDocumentCopy[] => {
    const offeredDocuments = draftDataRef.current?.documents ?? [];
    const deletedGeneration = draftGenerationRef.current + 1;
    draftGenerationRef.current = deletedGeneration;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setDraftBanner(null);
    draftDataRef.current = null;

    getDraftTransport().remove(deletedGeneration, { keepalive: false }).catch(() => {});
    return offeredDocuments;
  }, []);

  return { draftBanner, restoreDraft, scheduleDraftSave, scheduleDraftSaveAfterSubmitFailure, getDraftGeneration, dismissDraft, flushPendingSave, draftChecked };
}
