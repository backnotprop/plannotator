/**
 * Comments on a picture in the lightbox (choicePictures.tsx `PicturesLightbox`): the file viewer's own held comments on
 * that picture's file (data/queries/files.ts), so one made in either shows in both and goes with the thread's next Send.
 * Until the thread's computer has one, unsavedComments.ts keeps it.
 */
import { useMemo, useState, type ReactNode } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { LightboxRegionComments } from '@plannotator/ui/components/ImageLightbox';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { heldWords } from './api';
import { annotationOf, imageCommentAnnotation } from './attachments';
import { HeldLine, useHeldWrite } from './components/heldWrite';
import { shownThreadFiles, useThreadAttachments } from './data/queries/files';
import { farMachine } from './decisions/farThread';
import { machineOf } from './inboxUrl';
import { NOT_SAVED, editUnsaved, removeUnsaved, saveAgain, saveAsNew, saveComment, useThreadComments, waitingWords, type ShownComment } from './unsavedComments';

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
  const { model: read, dropRecord, removeComment } = useThreadAttachments(threadId, null, 0);
  const [before] = useState(() => shownThreadFiles(threadId));
  const model = read ?? before;
  const records = useThreadComments(threadId, model?.annotations ?? NONE);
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

  const { annotations, wholes, waiting } = useMemo(() => {
    const annotations: Annotation[] = [];
    const wholes = new Map<string, Annotation[]>();
    const waiting = new Map<string, ShownComment>();
    for (const { key, state, version, file } of places) {
      for (const record of records) {
        if (!(state && record.path ? record.path === state.path : record.attachment_id === file.id) || record.version !== version) continue;
        const one = annotationOf(record);
        if (record.unsaved) waiting.set(record.id, record);
        if (one.imageRegion) annotations.push({ ...one, imageRegion: { ...one.imageRegion, src: key } });
        else wholes.set(key, [...(wholes.get(key) ?? []), one]);
      }
    }
    return { annotations, wholes, waiting };
  }, [places, records]);

  const placeOf = ({ file, state, version }: (typeof places)[number]) => ({ thread: threadId, attachment: file.id, version, path: state?.path ?? '', message: state?.message_id ?? '' });

  const add = (drawn: Annotation) => {
    const place = places.find((one) => one.key === drawn.imageRegion?.src);
    if (!place || !drawn.imageRegion) return;
    const { file } = place;
    setLine(null);
    saveComment(placeOf(place), {
      ...imageCommentAnnotation({ id: drawn.id, name: file.name, text: drawn.text ?? '', createdA: drawn.createdA }),
      ...(drawn.isQuickLabel ? { isQuickLabel: true } : {}),
      imageRegion: { ...drawn.imageRegion, src: file.ref ?? file.name },
    });
  };

  const edit = (id: string, updates: Partial<Annotation>) => {
    if (editUnsaved(id, updates)) return;
    const record = records.find((r) => r.id === id);
    if (!record) return;
    setLine(null);
    saveComment({ thread: threadId, attachment: record.attachment_id, version: record.version, path: record.path, message: record.message_id }, { ...annotationOf(record), ...updates }, true);
  };

  const remove = async (id: string) => {
    setLine(null);
    try {
      if ((await (removeUnsaved(id) ?? removeComment(id))) === false) setLine(NOT_REMOVED);
    } catch (cause) {
      held.say(cause, NOT_REMOVED, { delivered: () => dropRecord(id) });
    }
  };

  const failed = [...waiting.values()].filter((record) => record.unsaved === 'failed');
  const machine = home ? farMachine(home) : null;
  const pill = 'rounded-md bg-popover px-3 py-1.5 text-[13px] text-popover-foreground shadow-sm';

  return {
    annotations,
    canCreate: true,
    onAdd: add,
    onEdit: edit,
    onDelete: (id) => void remove(id),
    wholeImage: (key) => wholes.get(key) ?? NO_COMMENTS,
    cardFoot: (id) => unsavedFoot(records, id),
    notice: (
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-[4] flex justify-center px-4 max-md:bottom-20" data-picture-comment-line="">
        {held.view(line, (text) => <span role="alert" className="rounded-md bg-popover px-3 py-1.5 text-[13px] text-destructive shadow-sm">{text}</span>, pill)}
        {!line && failed.length > 0 && (
          <span role="alert" className={`${pill} pointer-events-auto flex items-center gap-2`}>
            {failed.length === 1 ? (failed[0]!.why ?? NOT_SAVED) : `${failed.length} comments were not saved.`}
            {failed.some((record) => !record.closed) ? <TryAgain onClick={() => failed.forEach((record) => !record.closed && saveAgain(record.id))} /> : <SaveAsNew onClick={() => failed.forEach((record) => saveAsNew(record.id))} />}
          </span>
        )}
        {!line && failed.length === 0 && [...waiting.values()].some((record) => record.unsaved === 'held') && (
          <div role="status" className={pill} data-held-line=""><HeldLine text={heldWords(machine)} machine={machine} /></div>
        )}
      </div>
    ),
  };
}

const NOT_REMOVED = 'The comment was not removed.';

const FOOT_ACTION = 'font-medium text-foreground underline-offset-2 hover:underline [@media(pointer:coarse)]:min-h-11';
function TryAgain({ onClick }: { onClick: () => void }) {
  return <button type="button" className={FOOT_ACTION} data-comment-try-again="" onClick={onClick}>Try again</button>;
}
function SaveAsNew({ onClick }: { onClick: () => void }) {
  return <button type="button" className={FOOT_ACTION} data-comment-save-as-new="" onClick={onClick}>Save as new</button>;
}

/** Under a comment's card: that it waits for the linked computer, or was not saved. */
export function unsavedFoot(records: readonly ShownComment[], id: string): ReactNode {
  const record = records.find((r) => r.id === id);
  if (record?.unsaved === 'held') return <span className="text-[12px] text-muted-foreground">{waitingWords(record)}</span>;
  if (record?.unsaved !== 'failed') return undefined;
  return (
    <span className="flex items-center gap-2 text-[12px] text-muted-foreground" data-comment-not-saved="" title={record.why}>
      {record.closed ? 'Already sent' : 'Not saved'}
      {record.closed ? <SaveAsNew onClick={() => saveAsNew(record.id)} /> : <TryAgain onClick={() => saveAgain(record.id)} />}
    </span>
  );
}

const NO_COMMENTS: readonly Annotation[] = [];
