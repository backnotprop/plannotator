/**
 * What the person wrote and attached in the ghost pane's box and has not sent (GhostBox.tsx), by thread: closing the
 * pane, a reload or a closed tab keeps it, as they keep a comment's words (tabKept.ts). An upload is swept a day after
 * it was made (packages/shared/inbox/uploads.ts `INBOX_UPLOAD_KEEP_MS`), so an older file comes back as a refused tile.
 */
import type { InboxDraftFile, InboxUpload } from '@plannotator/core/inbox-types';
import { onTakenOver, readKept, writeKept } from '../tabKept';

const STORED = 'plannotator-inbox-ghost-box:';
const UPLOAD_KEPT_MS = 24 * 60 * 60 * 1000;

export interface GhostDraft {
  text: string;
  files: InboxDraftFile[];
}

function parse(text: string | null): GhostDraft {
  try {
    const kept = JSON.parse(text ?? 'null') as Partial<GhostDraft> | null;
    return { text: typeof kept?.text === 'string' ? kept.text : '', files: Array.isArray(kept?.files) ? kept.files.filter((file) => typeof file?.upload_id === 'string') : [] };
  } catch {
    return { text: '', files: [] };
  }
}

const isEmpty = (draft: GhostDraft) => draft.text.trim() === '' && draft.files.length === 0;

export function readGhostDraft(threadId: string): GhostDraft {
  try {
    return parse(readKept(STORED + threadId));
  } catch {
    return { text: '', files: [] };
  }
}

export function keepGhostDraft(threadId: string, draft: GhostDraft): void {
  try {
    writeKept(STORED + threadId, isEmpty(draft) ? null : JSON.stringify(draft));
  } catch {
    // No storage here, or it is full: the open box still holds them.
  }
}

/** A file that finished uploading after its box closed. */
export function addToGhostDraft(threadId: string, upload: InboxUpload): void {
  const draft = readGhostDraft(threadId);
  if (!draft.files.some((file) => file.upload_id === upload.upload_id)) keepGhostDraft(threadId, { ...draft, files: [...draft.files, upload] });
}

/** Sent: the words go while they are still the ones sent, and the files sent. */
export function dropGhostDraftSent(threadId: string, text: string, uploads: readonly string[]): void {
  const draft = readGhostDraft(threadId);
  keepGhostDraft(threadId, { text: draft.text === text ? '' : draft.text, files: draft.files.filter((file) => !uploads.includes(file.upload_id)) });
}

export const uploadIsSwept = (file: InboxDraftFile, now = Date.now()): boolean => now - Date.parse(file.created_at) >= UPLOAD_KEPT_MS;

// An open box holds this page's own words: a closed tab's wait until it closes.
onTakenOver(STORED, (name, text) => {
  if (document.querySelector('[data-ghost-box]') || !isEmpty(parse(readKept(name)))) return false;
  writeKept(name, text);
  return true;
});
