import { inboxCommentPicture, inboxCommentPictureUploads, isInboxAttachmentId, readInboxAttachmentKind, type InboxAnnotationRecord, type InboxMessageWire, type InboxUpload } from '@plannotator/core/inbox-types';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import { attachmentUrl, inboxUrl, machineOf } from './inboxUrl';
import { attachedLines } from '@plannotator/ui/utils/attachedLines';

export function commentPictureUrl(path: string): string | null {
  const picture = inboxCommentPicture(path);
  return picture ? inboxUrl(`/uploads/${picture.upload_id}/image`, undefined, machineOf(picture.upload_id)) : null;
}

/** A picture in a question's answer: its pending upload's bytes, or once sent the reply's attachment it became. */
export function answerPictureUrl(path: string): string | null {
  const [id] = path.split('/');
  return id && isInboxAttachmentId(id) ? attachmentUrl(id, '/image') : commentPictureUrl(path);
}

export function commentPictureUploads(records: readonly InboxAnnotationRecord[]): string[] {
  return [...new Set(records.flatMap((record) => inboxCommentPictureUploads(record.annotation)))];
}

export function pictureFileNames(records: readonly InboxAnnotationRecord[]): string[] {
  return records.flatMap((record) => {
    const images = (record.annotation as { images?: unknown }).images;
    return Array.isArray(images) ? images.flatMap((image) => inboxCommentPicture((image as { path?: unknown })?.path)?.file ?? []) : [];
  });
}

export function withPictures(uploads: readonly string[], records: readonly InboxAnnotationRecord[]): string[] {
  return [...new Set([...uploads, ...commentPictureUploads(records)])];
}

/**
 * The uploads the answers a reply sends hold (a picture pasted into a question card's Other or note), for the
 * reply's `uploads`: each becomes one of its attachments, as a comment's pictures do.
 */
export function answerPictureUploads(target: { message: InboxMessageWire; questions: readonly { message_id?: string; key: string }[] }, messages: readonly InboxMessageWire[]): string[] {
  return target.questions.flatMap((entry) => {
    const message = messages.find((m) => m.id === (entry.message_id ?? target.message.id));
    const answer = message?.questions?.find((q) => q.key === entry.key)?.answer;
    return (answer?.images ?? []).flatMap((image) => inboxCommentPicture(image.path)?.upload_id ?? []);
  });
}

export function withPictureFiles<T extends { images?: ImageAttachment[] }>(annotation: T): T {
  if (!annotation.images?.some((image) => inboxCommentPicture(image.path))) return annotation;
  return { ...annotation, images: annotation.images.map((image) => ({ ...image, path: inboxCommentPicture(image.path)?.file ?? image.path })) };
}

export function pictureLines(annotation: Pick<Annotation, 'images'>): string {
  return attachedLines(withPictureFiles(annotation).images);
}

/** An upload added to a comment as its `images` entry (commentFiles.tsx): a picture by its name's stem, any other file by its whole name. */
export function commentImageOf(upload: Pick<InboxUpload, 'upload_id' | 'name' | 'kind'>): ImageAttachment {
  const path = `${upload.upload_id}/${upload.name}`;
  return readInboxAttachmentKind(upload.kind) === 'image' ? { path, name: upload.name.replace(/\.[^.]+$/, '') || upload.name } : { path, name: upload.name, kind: 'file' };
}
