/**
 * What the Inbox last said of a picture as it is now: a HEAD of its image route answers with the bytes' sha256 (the
 * ETag) and their size (X-Image-Width, X-Image-Height). The window's own record of a file can be behind (it refreshes
 * on a thread record or focus), so the read-ahead (fileStage.ts) asks in idle time before it decodes a neighbour, and
 * the viewer asks again once a picture is shown (fittedImage.ts useViewerCopy). What they hear is noted here, and the
 * copy the viewer draws, its address (by hash) and the size it is laid out at all come from it (fittedImage.ts
 * viewerCopy): a step to a file that changed on disk draws the new file at its own size at once.
 */
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';

export interface PictureBytes {
  sha256: string;
  width: number;
  height: number;
}

type Recorded = Pick<InboxAttachmentState, 'id' | 'sent_sha256' | 'current' | 'width' | 'height'>;

/** Heard of the file as it is now, and the hash the window's record held when it was heard. */
const heard = new Map<string, PictureBytes & { record: string | null }>();
const HEARD_MAX = 500;

/** Notes what the Inbox said of a picture as it is now. */
export function hearPicture(attachment: Pick<Recorded, 'id' | 'current'>, bytes: PictureBytes): void {
  heard.delete(attachment.id);
  heard.set(attachment.id, { ...bytes, record: attachment.current?.sha256 ?? null });
  if (heard.size > HEARD_MAX) heard.delete(heard.keys().next().value!);
}

/** Forgets everything heard (tests). */
export function forgetPictures(): void {
  heard.clear();
}

/**
 * The bytes a version draws, and their size, when known: the version sent is what was recorded at send; the file as
 * it is now is what the Inbox said of it last, unless the window's record has moved on since (then the record's
 * hash), and the recorded size only while it is still the bytes sent. Null: the size is not known, so the original
 * draws at its own size.
 */
export function pictureNow(attachment: Recorded, version: 'current' | 'sent'): PictureBytes | null {
  const recorded = attachment.width && attachment.height ? { sha256: attachment.sent_sha256, width: attachment.width, height: attachment.height } : null;
  if (version === 'sent') return recorded;
  const record = attachment.current?.sha256 ?? null;
  const now = heard.get(attachment.id);
  // The record caught up with what was heard: from here on only that hash stands for it (a file gone A, B, then A
  // again must not draw B because B was heard while the record still said A).
  if (now && now.sha256 === record) now.record = record;
  if (now && (now.sha256 === record || now.record === record)) return { sha256: now.sha256, width: now.width, height: now.height };
  return record !== null && record === attachment.sent_sha256 ? recorded : null;
}

/** The sha256 an image route's ETag (`"<sha256>"`) names, or null. */
export function etagSha(etag: string | null): string | null {
  const sha = etag?.replace(/^W\//, '').replace(/"/g, '') ?? '';
  return sha === '' ? null : sha;
}

/**
 * Asks the Inbox (one HEAD of the original, never cached) what the file is now, and notes it. Null when it did not
 * answer with a hash; `size` false when it gave no size (the picture's own size is then not known before it loads).
 */
export async function askPicture(url: string, attachment: Pick<Recorded, 'id' | 'current'>, signal?: AbortSignal): Promise<{ sha256: string; size: boolean } | null> {
  if (typeof fetch !== 'function') return null;
  // Only a picture the Inbox serves can be asked about: a blob: or data: address (the tour's own pictures, a picture
  // not yet sent) is the bytes themselves, cannot change under the window, and a browser refuses a HEAD of it.
  if (/^(blob|data):/i.test(url)) return null;
  const answer = await fetch(url, { method: 'HEAD', cache: 'no-store', signal });
  const sha256 = answer.ok ? etagSha(answer.headers.get('etag')) : null;
  if (!sha256) return null;
  const width = Number(answer.headers.get('x-image-width'));
  const height = Number(answer.headers.get('x-image-height'));
  const size = width > 0 && height > 0;
  if (size) hearPicture(attachment, { sha256, width, height });
  return { sha256, size };
}
