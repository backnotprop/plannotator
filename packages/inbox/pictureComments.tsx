/**
 * Comments on a picture in the lightbox (choicePictures.tsx `PicturesLightbox`): the file viewer's own held comments on
 * that picture's file (data/queries/files.ts), so one made in either shows in both and goes with the thread's next Send.
 */
import { useMemo, useState } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { LightboxRegionComments } from '@plannotator/ui/components/ImageLightbox';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { annotationOf, imageCommentAnnotation } from './attachments';
import { useHeldWrite } from './components/heldWrite';
import { shownThreadFiles, useThreadAttachments } from './data/queries/files';
import { farMachine } from './decisions/farThread';
import { machineOf } from './inboxUrl';

/** The file the Inbox kept of a picture that takes comments, and its thread. */
export interface PictureFile {
  id: string;
  name: string;
  /** The src the message wrote, for a picture its text shows. */
  ref?: string;
  threadId: string;
  /** The lightbox shows the version sent, not the file as it is now (a goal's result). */
  sent?: boolean;
}

/** What the lightbox knows the picture by: its file's id, then its name (which the cards show). */
export const pictureKey = (file: PictureFile): string => `${file.id}/${encodeURIComponent(file.name)}`;

const NONE: readonly InboxAnnotationRecord[] = [];

/** The version a comment is kept under, as the file viewer opens the file. */
function versionOf(file: PictureFile, now: InboxAttachmentState | undefined): string {
  if (!now) return 'current';
  return now.unavailable || (file.sent && now.changed_since_sent) ? now.sent_sha256 : 'current';
}

/** `files`: one thread's. */
export function usePictureComments(files: readonly PictureFile[]): LightboxRegionComments {
  const threadId = files[0]!.threadId;
  const { model: read, saveRecord, dropRecord, removeComment } = useThreadAttachments(threadId, null, 0);
  const [before] = useState(() => shownThreadFiles(threadId));
  const model = read ?? before;
  const records = model?.annotations ?? NONE;
  /** Comments on their way to the thread's computer: shown as made until it has them or refuses. */
  const [going, setGoing] = useState<readonly { annotation: Annotation; key: string }[]>([]);
  const [line, setLine] = useState<string | null>(null);
  const home = machineOf(threadId);
  const held = useHeldWrite(setLine, { machine: home ? farMachine(home) : null, thread: threadId, shown: [] });

  const places = useMemo(() => {
    const now = [...(model?.attachments ?? []), ...(model?.inline_images ?? [])];
    return files.map((file) => {
      const state = now.find((one) => one.id === file.id);
      return { file, key: pictureKey(file), state, version: versionOf(file, state) };
    });
  }, [files, model?.attachments, model?.inline_images]);

  const { annotations, wholes } = useMemo(() => {
    const annotations: Annotation[] = [];
    const wholes = new Map<string, Annotation[]>();
    for (const { key, state, version, file } of places) {
      const mine = records.filter((r) => (state ? r.path === state.path : r.attachment_id === file.id) && r.version === version).map(annotationOf);
      for (const one of [...mine, ...going.filter((g) => g.key === key && !mine.some((m) => m.id === g.annotation.id)).map((g) => g.annotation)]) {
        if (one.imageRegion) annotations.push({ ...one, imageRegion: { ...one.imageRegion, src: key } });
        else wholes.set(key, [...(wholes.get(key) ?? []), one]);
      }
    }
    return { annotations, wholes };
  }, [places, records, going]);

  const settled = (id: string) => setGoing((list) => list.filter((one) => one.annotation.id !== id));

  const add = async (drawn: Annotation): Promise<boolean> => {
    const place = places.find((one) => one.key === drawn.imageRegion?.src);
    if (!place || !drawn.imageRegion) return false;
    const { file, key, state, version } = place;
    const annotation: Annotation = {
      ...imageCommentAnnotation({ id: drawn.id, name: file.name, text: drawn.text ?? '', createdA: drawn.createdA }),
      ...(drawn.isQuickLabel ? { isQuickLabel: true } : {}),
      imageRegion: { ...drawn.imageRegion, src: file.ref ?? file.name },
    };
    setGoing((list) => [...list, { annotation, key }]);
    try {
      saveRecord((await inboxApi.saveAnnotation(file.id, version, annotation, { key: annotation.id, message: state?.message_id })).annotation);
      settled(annotation.id);
      setLine(null);
      return true;
    } catch (cause) {
      const waits = held.say(cause, 'The comment was not saved.', {
        delivered: (answer) => {
          const record = (answer as { annotation?: InboxAnnotationRecord } | undefined)?.annotation;
          if (record) saveRecord(record);
          settled(annotation.id);
        },
        lost: () => settled(annotation.id),
      });
      if (!waits) settled(annotation.id);
      return waits;
    }
  };

  const edit = async (id: string, updates: Partial<Annotation>) => {
    const record = records.find((r) => r.id === id);
    if (!record) return;
    const next = { ...annotationOf(record), ...updates };
    try {
      saveRecord((await inboxApi.saveAnnotation(record.attachment_id, record.version, next)).annotation);
      setLine(null);
    } catch (cause) {
      held.say(cause, 'The comment was not saved.', { delivered: () => saveRecord({ ...record, annotation: next as unknown as InboxAnnotationRecord['annotation'] }) });
    }
  };

  const remove = async (id: string) => {
    try {
      await removeComment(id);
      setLine(null);
    } catch (cause) {
      held.say(cause, 'The comment was not removed.', { delivered: () => dropRecord(id) });
    }
  };

  return {
    annotations,
    canCreate: true,
    onAdd: add,
    onEdit: (id, updates) => void edit(id, updates),
    onDelete: (id) => void remove(id),
    wholeImage: (key) => wholes.get(key) ?? NO_COMMENTS,
    notice: (
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-[4] flex justify-center px-4 max-md:bottom-20" data-picture-comment-line="">
        {held.view(line, (text) => (
          <span role="alert" className="rounded-md bg-popover px-3 py-1.5 text-[13px] text-destructive shadow-sm">{text}</span>
        ), 'rounded-md bg-popover px-3 py-1.5 text-[13px] text-popover-foreground shadow-sm')}
      </div>
    ),
  };
}

const NO_COMMENTS: readonly Annotation[] = [];
