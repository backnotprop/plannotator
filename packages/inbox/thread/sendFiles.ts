/**
 * The files a Send carries, taken from the box in the press: each is in the sent message at once, uploaded or not, and
 * its upload is waited for before the reply leaves.
 */
import { inboxAttachmentKind, type InboxAttachmentKind, type InboxUpload } from '@plannotator/core/inbox-types';
import { attachmentImageUrl } from '../attachments';
import type { ComposeFile, TakenFile } from '../compose/ComposeFiles';
import { keepLocalPicture, nameLocalPicture } from './localPictures';

export interface SendFiles {
  keys: ReadonlySet<string>;
  /** As the sent message shows them now: a file still uploading by what the box knows of it. */
  shown: InboxUpload[];
  /** The names of those still uploading at the press. */
  waiting: string[];
  /** Every upload, in the box's order, or the names of those that did not arrive. Called again, it uploads those again. */
  arrive: () => Promise<{ uploads: InboxUpload[] } | { failed: string[] }>;
}

/** Whether Send carries this tile: a refused one stays in the box with its reason. */
export const sendable = (file: ComposeFile): boolean => file.state !== 'refused';

const kindOf = (file: TakenFile): InboxAttachmentKind => {
  const type = /^(image|video|audio)\//.exec(file.type)?.[1];
  return file.picture ? 'image' : type ? (type as InboxAttachmentKind) : inboxAttachmentKind(file.name);
};

export function sendFilesOf(taken: readonly TakenFile[]): SendFiles {
  const shown = taken.map((file): InboxUpload => {
    const upload: InboxUpload = file.upload ?? {
      upload_id: file.key, name: file.name, size: file.size, kind: kindOf(file), sha256: '', created_at: new Date().toISOString(),
      ...(file.picture?.width ? { width: file.picture.width, height: file.picture.height } : {}),
    };
    if (file.picture) keepLocalPicture(file.key, file.picture);
    // A draft's picture, read back from the Inbox: the address it is drawn from already.
    else if (upload.kind === 'image' && file.upload) keepLocalPicture(file.key, { url: attachmentImageUrl({ id: upload.upload_id }), width: upload.width, height: upload.height });
    if (file.upload) nameLocalPicture(file.key, upload.upload_id, upload.sha256);
    return upload;
  });
  return {
    keys: new Set(taken.map((file) => file.key)),
    shown,
    waiting: taken.filter((file) => !file.upload).map((file) => file.name),
    arrive: async () => {
      const answers = await Promise.all(taken.map(async (file) => ({ file, upload: file.upload ?? (await file.arrive()) })));
      const failed = answers.filter(({ upload }) => upload === null).map(({ file }) => file.name);
      if (failed.length > 0) return { failed };
      const uploads = answers.flatMap(({ upload }) => (upload === null || upload === 'same' ? [] : [upload]));
      for (const { file, upload } of answers) if (upload && upload !== 'same') nameLocalPicture(file.key, upload.upload_id, upload.sha256);
      return { uploads };
    },
  };
}

/** Why a Send whose files did not all arrive stopped. */
export const filesNotSent = (names: readonly string[]): string => `Not sent: ${names.join(', ')} could not be uploaded.`;
