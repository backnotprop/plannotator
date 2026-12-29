/**
 * The draft a page could not save, kept in this browser until the server has it: written before every save, dropped
 * when the save is answered. It goes by the draft it belongs to (the server's `Plannotator-Draft-Key`, `target/patch`),
 * never by the address alone, which another review may own by now. The generations decide on the way back: a kept draft
 * at or below what the server knows (saved since, sent, or dismissed) is dropped, never offered.
 */
import type { DraftTransport } from '../hooks/useAnnotationDraft';
import type { Annotation, ImageAttachment } from '../types';

const PREFIX = 'plannotator-draft-unsaved:';
const KEPT_MS = 14 * 24 * 60 * 60 * 1000;

interface Kept<T> {
  at: number;
  value: T;
}

const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function readUnsaved<T>(name: string): T | null {
  try {
    const kept = JSON.parse(storage()?.getItem(PREFIX + name) ?? 'null') as Kept<T> | null;
    return kept && Date.now() - kept.at < KEPT_MS ? kept.value : null;
  } catch {
    return null;
  }
}

export function dropUnsaved(name: string): void {
  try {
    storage()?.removeItem(PREFIX + name);
  } catch {}
}

export function keepUnsaved(name: string, value: unknown): void {
  const store = storage();
  try {
    store?.setItem(PREFIX + name, JSON.stringify({ at: Date.now(), value }));
  } catch {
    dropUnsaved(name);
  }
}

function dropOld(): void {
  const store = storage();
  if (!store) return;
  try {
    for (const key of Object.keys(store)) {
      if (key.startsWith(PREFIX) && readUnsaved(key.slice(PREFIX.length)) === null) store.removeItem(key);
    }
  } catch {}
}

/** The store answered and refused: saving the same draft again cannot help. */
export class DraftRefusedError extends Error {}

export const RETRY_MS = 3_000;
const RETRY_MOST_MS = 30_000;
export const nextRetry = (wait: number) => Math.min(wait * 2, RETRY_MOST_MS);

interface KeptDraft {
  patch: string;
  generation: number;
  /** Null: the draft was removed. */
  body: object | null;
}

const generationOf = (body: unknown): number | null => {
  const generation = (body as { draftGeneration?: unknown } | null)?.draftGeneration;
  return typeof generation === 'number' && Number.isInteger(generation) && generation >= 0 ? generation : null;
};

/** `inner`, with what it has not saved kept in the browser. Inert while the draft's key is not known. */
export function keepingUnsaved(inner: DraftTransport, key: string | null = null): DraftTransport {
  const parts = () => {
    if (!key) return null;
    const slash = key.indexOf('/');
    return { name: key.slice(0, slash), patch: key.slice(slash + 1) };
  };
  const adopt = (next: string | null) => {
    key = next;
    inner.adopt?.(next);
  };
  const keep = (generation: number | null, body: object | null) => {
    const at = parts();
    if (!at || generation === null) return () => {};
    keepUnsaved(at.name, { patch: at.patch, generation, body } satisfies KeptDraft);
    return () => {
      const kept = readUnsaved<KeptDraft>(at.name);
      if (kept && kept.generation <= generation) dropUnsaved(at.name);
    };
  };
  const load: DraftTransport['load'] = async () => {
    const found = await inner.load();
    if (found.key !== undefined) adopt(found.key);
    const at = parts();
    if (!at) return found;
    dropOld();
    const kept = readUnsaved<KeptDraft>(at.name);
    if (!kept) return found;
    if (kept.generation <= (generationOf(found.data) ?? found.generation ?? -1)) {
      dropUnsaved(at.name);
      return found;
    }
    const withKept = { data: { ...(found.data as object | null), ...kept.body }, generation: null, key: found.key };
    if (kept.body && kept.patch !== at.patch) return { ...withKept, data: { ...withKept.data, patchChanged: true } };
    try {
      if (kept.body) await inner.save(kept.body, { keepalive: false });
      else await inner.remove(kept.generation, { keepalive: false });
      dropUnsaved(at.name);
      return await inner.load();
    } catch {
      return kept.body ? withKept : found;
    }
  };
  return {
    load,
    adopt,
    async save(body, opts) {
      const saved = keep(generationOf(body), body);
      const answer = await inner.save(body, opts);
      saved();
      return answer;
    },
    async remove(generation, opts) {
      const removed = keep(generation, null);
      await inner.remove(generation, opts);
      removed();
    },
  };
}

export const unsavedDocumentName = (path: string) => `document:${path}`;

/** What a page could not save of a document (`had`: the ids the server held then). */
export interface UnsavedDocument {
  annotations: Annotation[];
  globalAttachments: ImageAttachment[];
  had: string[];
}

/**
 * The server's copy with the unsaved one over it. An item the server held then and no longer has was sent or removed
 * elsewhere since, so it stays gone; one the page had removed stays removed.
 */
export function documentWithUnsaved(saved: { annotations: unknown; globalAttachments: unknown }, unsaved: UnsavedDocument): Omit<UnsavedDocument, 'had'> {
  const had = new Set(unsaved.had);
  const over = <T,>(theirs: unknown, mine: T[], idOf: (item: T) => string): T[] => {
    const now = (Array.isArray(theirs) ? theirs : []) as T[];
    const held = new Set(now.map(idOf));
    const kept = new Set(mine.map(idOf));
    return [...mine.filter((item) => held.has(idOf(item)) || !had.has(idOf(item))), ...now.filter((item) => !kept.has(idOf(item)) && !had.has(idOf(item)))];
  };
  return {
    annotations: over(saved.annotations, unsaved.annotations, (a) => a.id),
    globalAttachments: over(saved.globalAttachments, unsaved.globalAttachments, (g) => g.path),
  };
}
