/**
 * Which comment drafts were sent, cleared or thrown away, by their mark's ids (`DraftMark`), for every tab of this
 * browser: a tab's words are kept twice (the file's draft, the closed box's), and a closed tab's copies may be with
 * another tab by the time one of them is sent. A copy is known by its id, never by its words,
 * and an id is of one text only: when it isn't certain that these very words were dealt with, they show.
 */
import { dropCommentDrafts, onCommentDraftSpent, readDraftId, type DraftMark } from '@plannotator/ui/utils/commentDraftStore';
import { localStore } from './pageAlive';

const KEY = 'plannotator-inbox-spent-drafts';
/** Longer than any draft is kept (tabKept.ts). */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MOST = 2_000;

/** A held comment's words as they go back in a box: what is typed over them there is not joined with them again. */
export const heldMark = (key: string): DraftMark => ({ ids: [`${HELD}${key}.0`], over: [] });
/** Its press is not the end of it: heldComments.ts says when it was sent. */
const HELD = 'held:';

/** By writing: the last change of it that was dealt with. Words typed after that are not. */
type Spent = Record<string, { change: number; at: number }>;
/** This page's own, also when storage refuses them. */
const here = new Map<string, number>();
let read: { raw: string | null; spent: Spent } = { raw: null, spent: {} };

function stored(): Spent {
  try {
    const raw = localStore()?.getItem(KEY) ?? null;
    if (raw !== read.raw) {
      const kept: unknown = JSON.parse(raw ?? '{}');
      read = { raw, spent: typeof kept === 'object' && kept !== null ? (kept as Spent) : {} };
    }
  } catch {
    // Refused, or not of this shape.
  }
  return read.spent;
}

const spentTo = (writing: string): number => Math.max(here.get(writing) ?? -1, Object.hasOwn(stored(), writing) ? stored()[writing]!.change : -1);

export const isSpentDraft = (mark: DraftMark | undefined): boolean =>
  !!mark && mark.ids.length > 0 && mark.ids.map(readDraftId).every(({ writing, change }) => change <= spentTo(writing));

onCommentDraftSpent((mark) => {
  const at = Date.now();
  const kept = new Map(Object.entries(stored()).filter(([, one]) => at - one.at < KEEP_MS));
  for (const { writing, change } of [...mark.ids, ...mark.over].map(readDraftId)) {
    if (writing.startsWith(HELD)) continue;
    const to = Math.max(change, spentTo(writing));
    here.set(writing, to);
    kept.delete(writing);
    kept.set(writing, { change: to, at });
  }
  try {
    localStore()?.setItem(KEY, JSON.stringify(Object.fromEntries([...kept].slice(-MOST))));
  } catch {
    // Full: this page still knows.
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) dropCommentDrafts(isSpentDraft);
  });
}
