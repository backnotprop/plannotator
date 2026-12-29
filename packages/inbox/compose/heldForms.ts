/**
 * A new thread's form that another thread took the pane from (draftThreads.ts). One rule says when it may go, and
 * composeAutosave.ts follows it: **a form that was left goes only when its words are saved or sent, nothing of it was
 * refused, and nothing is still coming in.** Until then it is held, off the page but whole: words, agent, files, and
 * the Send it can make again.
 *
 * What is held is on screen: a row among the unsent new threads (the list's Drafts view and the Drafts page), with why
 * it is held (`HeldWhy`). A click opens that same form (app/useDraftThreads.ts), never a copy of it.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { SERVER_SESSION_MISMATCH_CODE } from '@plannotator/core/server-session';
import { InboxApiError, type DraftView } from '../api';
import type { VoiceView } from '../voiceSession';
import type { ComposeFile } from './ComposeFiles';
import { DRAFT_TOO_LONG } from './model';

/** Why a form is held: its Send did not go, or something of it is not on the Inbox (yet). */
export interface HeldWhy {
  lead: 'Not sent' | 'Not saved' | 'Not saved yet';
  reason: string;
}

/** What can still be lost of a form that was left, each null while it cannot. */
export interface HeldFacts {
  /** What is still coming in. */
  coming: string | null;
  /** The last Send of these very words did not go, or its answer was lost: sent again, it must be that same Send. */
  unsent: string | null;
  /** The Inbox did not take the words. */
  unsaved: string | null;
  /** A file or dictated words that were still coming in never arrived. */
  lost: string | null;
}

/** The rule's answer: why the form stays, or null, and it goes. */
export function whyHeld({ coming, unsent, unsaved, lost }: HeldFacts): HeldWhy | null {
  if (coming !== null) return { lead: 'Not saved yet', reason: coming };
  if (unsent !== null) return { lead: 'Not sent', reason: unsent };
  const reason = unsaved ?? lost;
  return reason === null ? null : { lead: 'Not saved', reason };
}

/** The reason in one line, with what happened first unless the reason says it itself. */
export const heldWords = ({ lead, reason }: HeldWhy): string => (lead === 'Not sent' && /\b(not|nothing) (was )?sent\b/i.test(reason) ? reason : `${lead}. ${reason}`);

/**
 * How a write to the Inbox ended badly. `again`: it did not answer, or it is a restarted one this window has not taken
 * yet (sessionAdopt.ts), so the same write goes again; otherwise it refused these words.
 */
export function refusalOf(cause: unknown): { again: boolean; reason: string } {
  if (!(cause instanceof InboxApiError)) return { again: true, reason: 'The Inbox does not answer.' };
  if (cause.code === SERVER_SESSION_MISMATCH_CODE) return { again: true, reason: cause.message };
  return { again: false, reason: cause.code === 'validation_error' && cause.message.startsWith('body:') ? DRAFT_TOO_LONG : cause.message };
}

/** A Send that ended like this may have reached the Inbox all the same; otherwise the Inbox answered that it did not take it. */
export const mayHaveGone = (cause: unknown): boolean => !(cause instanceof InboxApiError) || cause.status === 0 || cause.status >= 500 || cause.code === SERVER_SESSION_MISMATCH_CODE;

/** What is still coming in: a file that uploads, or dictated words being written down. */
export const comingIn = (uploading: boolean, dictating: boolean): string | null => (uploading ? 'A file is still uploading.' : dictating ? 'What you dictated is still being written down.' : null);

/** What did not arrive: a file whose upload failed, or dictated words that could not be written down. */
export function lostOnTheWay(files: readonly ComposeFile[], voice: Pick<VoiceView, 'trouble'>): string | null {
  const file = files.find((one) => one.state === 'refused' && !one.gone);
  if (file) return `${file.name}: ${file.error ?? 'Not attached.'}`;
  // `notheard`: nothing was said, so nothing is lost.
  return voice.trouble && voice.trouble !== 'notheard' ? 'What you dictated was not written down.' : null;
}

/** A held form's row: its draft as it stands in the form, saved or not. */
export function heldRow(id: string, written: Record<string, unknown>, files: readonly ComposeFile[], saved: DraftView | null): DraftView {
  const now = new Date().toISOString();
  const { body, mentions, to, project, thread_name } = written as unknown as Pick<DraftView, 'body' | 'mentions' | 'to' | 'project' | 'thread_name'>;
  return { v: 1, id, created_at: saved?.created_at ?? now, updated_at: saved?.updated_at ?? now, body, mentions, to, project, thread_name, status: saved?.status ?? (to ? 'live' : 'none'), files: files.flatMap((file) => (file.upload ? [file.upload] : [])) as DraftView['files'] };
}

/** A held form's row in the drafts list. */
type Row = DraftView & { held: HeldWhy };
export const heldWhy = (draft: DraftView): HeldWhy | null => (draft as Partial<Row>).held ?? null;

let held: ReadonlyMap<string, Row> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => held;

/** A form is held, or, with no row, gone or open again. */
export function setHeldForm(id: string, row: DraftView | null, why: HeldWhy | null = null): void {
  if (!row && !held.has(id)) return;
  const next = new Map(held);
  if (row && why) next.set(id, { ...row, held: why });
  else next.delete(id);
  held = next;
  for (const listener of [...listeners]) listener();
}

/** The drafts as the person has them: the Inbox's, and the held forms' in their place or first. */
export function useDraftsWithHeld(drafts: DraftView[] | null): DraftView[] | null {
  const forms = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => {
    if (forms.size === 0) return drafts;
    const saved = new Set(drafts?.map((draft) => draft.id));
    return [...[...forms.values()].filter((row) => !saved.has(row.id)).reverse(), ...(drafts ?? []).map((draft) => forms.get(draft.id) ?? draft)];
  }, [drafts, forms]);
}
