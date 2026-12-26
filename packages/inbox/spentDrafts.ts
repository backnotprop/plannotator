/**
 * Which comment drafts were sent, cleared or thrown away, by their mark's ids (`DraftMark`), for every tab of this
 * browser: a tab's words are kept twice (the file's draft, the closed box's), and a closed tab's copies may be with
 * another tab by the time one of them is sent. A copy is known by its id, never by its words.
 */
import { dropCommentDrafts, onCommentDraftSpent, type DraftMark } from '@plannotator/ui/utils/commentDraftStore';
import { localStore } from './pageAlive';

const KEY = 'plannotator-inbox-spent-drafts';
/** Longer than any draft is kept (tabKept.ts). */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MOST = 2_000;

/** This page's own, also when storage refuses them. */
const here = new Set<string>();
let read: { raw: string | null; at: Record<string, number> } = { raw: null, at: {} };

function stored(): Record<string, number> {
  try {
    const raw = localStore()?.getItem(KEY) ?? null;
    if (raw !== read.raw) {
      const kept: unknown = JSON.parse(raw ?? '{}');
      read = { raw, at: typeof kept === 'object' && kept !== null ? (kept as Record<string, number>) : {} };
    }
  } catch {
    // Refused, or not of this shape.
  }
  return read.at;
}

export const isSpentDraft = (mark: DraftMark | undefined): boolean => {
  if (!mark || mark.ids.length === 0) return false;
  const at = stored();
  return mark.ids.every((id) => here.has(id) || Object.hasOwn(at, id));
};

onCommentDraftSpent((mark) => {
  const now = Date.now();
  const ids = [...mark.ids, ...mark.over];
  for (const id of ids) here.add(id);
  try {
    const kept = Object.entries(stored()).filter(([, at]) => now - at < KEEP_MS);
    localStore()?.setItem(KEY, JSON.stringify(Object.fromEntries([...kept, ...ids.map((id) => [id, now] as const)].slice(-MOST))));
  } catch {
    // Full: this page still knows.
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) dropCommentDrafts(isSpentDraft);
  });
}
