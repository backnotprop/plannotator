/**
 * Comments on a picture in the lightbox (choicePictures.tsx `PicturesLightbox`): the file viewer's own held comments on
 * that picture's file (data/queries/files.ts), so one made in either shows in both and goes with the thread's next Send.
 * Until the thread's computer has one, unsavedComments.ts keeps it.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { LightboxRegionComments } from '@plannotator/ui/components/ImageLightbox';
import type { SentComment } from '@plannotator/ui/components/media-viewer/SentComments';
import type { LightboxMoment } from '@plannotator/ui/components/media-viewer/filmComments';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { heldWords } from './api';
import { fileNowSha, useFilesNowVersion } from './data/artifactMarks';
import { annotationOf, imageCommentAnnotation, videoCommentAnnotation, videoFrameName } from './attachments';
import { replyWhen, sentOnVersion } from './earlierComments';
import { frameNotKept, INBOX_FILE_SOURCE } from './fileSource';
import { plural } from './format';
import { HeldLine, useHeldWrite } from './components/heldWrite';
import { shownThreadFiles, useThreadAttachments } from './data/queries/files';
import { farMachine } from './decisions/farThread';
import { machineOf } from './inboxUrl';
import { ALREADY_SENT, NOT_SAVED, editUnsaved, removeUnsaved, saveAgain, saveAsNew, saveComment, useThreadComments, waitingWords, type ShownComment } from './unsavedComments';

/** The file the Inbox kept of a picture that takes comments, and its thread. */
export interface PictureFile {
  id: string;
  name: string;
  /** The src the message wrote, for a picture its text shows. */
  ref?: string;
  threadId: string;
  /** The lightbox shows the version sent, not the file as it is now (a goal's result). */
  sent?: boolean;
  /** The bytes on screen, where the host names them: a comment stays on them when the file changes under it. */
  sha?: string;
  /** The version the agent sent. */
  sent_sha256?: string;
  /** Comments on it are over (an archived thread): what there is shows, nothing is added. */
  readOnly?: boolean;
}

/** What the lightbox knows the picture by: its file's id and bytes, then its name (which the cards show). */
export const pictureKey = (file: PictureFile): string => `${file.id}/${file.sha ? `${file.sha}/` : ''}${encodeURIComponent(file.name)}`;

const NONE: readonly InboxAnnotationRecord[] = [];

/** The version sent is on screen, and the file on disk is another by now. */
const movedOn = (file: PictureFile, now: InboxAttachmentState): boolean => file.sha === now.sent_sha256 && fileNowSha(file.id, now.sent_sha256) !== file.sha;

/** The version a comment is kept under, as the file viewer opens the file. */
function versionOf(file: PictureFile, now: InboxAttachmentState | undefined): string {
  if (!now) return 'current';
  return now.unavailable || (file.sent && now.changed_since_sent) || movedOn(file, now) ? now.sent_sha256 : 'current';
}

/** `files`: one thread's. */
export function usePictureComments(files: readonly PictureFile[]): LightboxRegionComments {
  const threadId = files[0]!.threadId;
  const { model: read, dropRecord, removeComment } = useThreadAttachments(threadId, null, 0);
  const [before] = useState(() => shownThreadFiles(threadId));
  const model = read ?? before;
  const records = useThreadComments(threadId, model?.annotations ?? NONE);
  const [line, setLine] = useState<string | null>(null);
  const [frameLost, setFrameLost] = useState<string | null>(null);
  const home = machineOf(threadId);
  const held = useHeldWrite(setLine, { machine: home ? farMachine(home) : null, thread: threadId, shown: [] });

  // Any read of the thread's files tells, this one's own or not.
  const filesNow = useFilesNowVersion();
  const places = useMemo(() => {
    const now = [...(model?.attachments ?? []), ...(model?.inline_images ?? [])];
    return files.map((file) => {
      const state = now.find((one) => one.id === file.id);
      return { file, key: pictureKey(file), state, version: versionOf(file, state) };
    });
  }, [files, model?.attachments, model?.inline_images, filesNow]); // eslint-disable-line react-hooks/exhaustive-deps

  const { annotations, wholes, waiting } = useMemo(() => {
    const annotations: Annotation[] = [];
    const wholes = new Map<string, Annotation[]>();
    const waiting = new Map<string, ShownComment>();
    for (const { key, state, version, file } of places) {
      for (const record of records) {
        if (!(state && record.path ? record.path === state.path : record.attachment_id === file.id) || (record.version !== version && !(state && record.version === 'current' && movedOn(file, state)))) continue;
        const one = annotationOf(record);
        if (record.unsaved) waiting.set(record.id, record);
        if (one.imageRegion) annotations.push({ ...one, imageRegion: { ...one.imageRegion, src: key } });
        else wholes.set(key, [...(wholes.get(key) ?? []), one]);
      }
    }
    return { annotations, wholes, waiting };
  }, [places, records]);

  const sent = useMemo(() => {
    const now = new Date();
    const by = new Map<string, SentComment[]>();
    const earlier = (model?.earlier_annotations ?? []).slice().sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const { key, state, version } of places) {
      const shown = version === 'current' ? state?.current?.sha256 : version;
      if (!state || !shown) continue;
      by.set(key, earlier.filter((record) => sentOnVersion(record, state, shown)).map((record) => {
        const one = annotationOf(record);
        return { annotation: one.imageRegion ? { ...one, imageRegion: { ...one.imageRegion, src: key } } : one, when: replyWhen(record.updated_at, now) };
      }));
    }
    return by;
  }, [places, model?.earlier_annotations]);
  const readOnly = files[0]!.readOnly === true;

  const placeOf = ({ file, state, version }: (typeof places)[number]) => ({ thread: threadId, attachment: file.id, version, path: state?.path ?? '', message: state?.message_id ?? '' });

  const clearLines = () => {
    setLine(null);
    setFrameLost(null);
  };
  const add = (drawn: Annotation) => {
    const place = places.find((one) => one.key === drawn.imageRegion?.src);
    if (!place || !drawn.imageRegion) return;
    const { file } = place;
    clearLines();
    saveComment(placeOf(place), {
      ...imageCommentAnnotation({ id: drawn.id, name: file.name, text: drawn.text ?? '', createdA: drawn.createdA }),
      ...(drawn.isQuickLabel ? { isQuickLabel: true } : {}),
      imageRegion: { ...drawn.imageRegion, src: file.ref ?? file.name },
    });
  };

  const addMoment = (moment: LightboxMoment) => {
    const place = places.find((one) => one.key === moment.src);
    if (!place) return;
    const { file, state } = place;
    const { time, end, mark } = moment;
    clearLines();
    const endFrame = moment.endFrame();
    const color = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    const keep = async (blob: Blob, name: string) => ({ path: (await INBOX_FILE_SOURCE.keepMarkup(blob, state ?? ({ id: file.id } as InboxAttachmentState))).path, name });
    saveComment(
      placeOf(place),
      {
        ...videoCommentAnnotation({ id: moment.id, name: file.name, time, end, mark, text: moment.text }),
        ...(moment.attachments ? { images: moment.attachments } : {}),
        ...(moment.quick ? { isQuickLabel: true } : {}),
      },
      null,
      async () => {
        const start = async () => {
          const first = await moment.frame;
          const drawn = first && mark ? await (await import('@plannotator/ui/components/video-marks')).paintVideoMark(first, mark, color) : first;
          return drawn && keep(drawn, `${videoFrameName(file.name, time)}${mark ? ', marked up' : ''}`);
        };
        const finish = async () => {
          const last = await endFrame;
          return last && keep(last, videoFrameName(file.name, end!));
        };
        const frames = await Promise.allSettled([start(), finish()]);
        const kept = frames.flatMap((one) => (one.status === 'fulfilled' && one.value ? [one.value] : []));
        const lost = frames.find((one) => one.status === 'rejected');
        setFrameLost(lost ? frameNotKept(lost.reason) : null);
        // With none kept, a Try again of the comment tries for them again.
        if (lost && kept.length === 0) throw lost.reason;
        return kept;
      },
    );
  };

  const edit = (id: string, updates: Partial<Annotation>) => {
    if (editUnsaved(id, updates)) return;
    const record = records.find((r) => r.id === id);
    if (!record) return;
    clearLines();
    saveComment({ thread: threadId, attachment: record.attachment_id, version: record.version, path: record.path, message: record.message_id }, { ...annotationOf(record), ...updates }, record.updated_at);
  };

  const remove = async (id: string) => {
    clearLines();
    try {
      if ((await (removeUnsaved(id) ?? removeComment(id))) === false) setLine(NOT_REMOVED);
    } catch (cause) {
      held.say(cause, NOT_REMOVED, { delivered: () => dropRecord(id) });
    }
  };

  const sentFor = useCallback((key: string) => sent.get(key) ?? NO_SENT, [sent]);
  const rides = records.filter((record) => !record.unsaved && !record.sent_reply_id && (annotations.some((one) => one.id === record.id) || [...wholes.values()].some((some) => some.some((one) => one.id === record.id)))).length;
  const failed = [...waiting.values()].filter((record) => record.unsaved === 'failed');
  const machine = home ? farMachine(home) : null;
  const pill = 'rounded-md bg-popover px-3 py-1.5 text-[13px] text-popover-foreground shadow-sm';

  return {
    annotations,
    canCreate: !readOnly,
    onAdd: add,
    ...(readOnly ? {} : { onAddMoment: addMoment, onEdit: edit, onDelete: (id: string) => void remove(id) }),
    sent: sentFor,
    wholeImage: (key) => wholes.get(key) ?? NO_COMMENTS,
    cardFoot: (id) => unsavedFoot(records, id),
    notice: (
      <div className="flex justify-center" data-picture-comment-line="">
        {held.view(line, (text) => <span role="alert" className="rounded-md bg-popover px-3 py-1.5 text-[13px] text-destructive shadow-sm">{text}</span>, pill)}
        {!line && failed.length > 0 && (
          <span role="alert" className={`${pill} pointer-events-auto flex items-center gap-2`}>
            {failed.length === 1 ? (failed[0]!.closed ? ALREADY_SENT : (failed[0]!.why ?? NOT_SAVED)) : `${failed.length} comments were not saved.`}
            {failed.some((record) => !record.closed) ? <TryAgain onClick={() => failed.forEach((record) => !record.closed && saveAgain(record.id))} /> : <SaveAsNew onClick={() => failed.forEach((record) => saveAsNew(record.id))} />}
          </span>
        )}
        {!line && waiting.size === 0 && frameLost && <span role="alert" className="rounded-md bg-popover px-3 py-1.5 text-[13px] text-destructive shadow-sm">{frameLost}</span>}
        {!line && waiting.size === 0 && !frameLost && rides > 0 && (
          <span className="rounded-full bg-[rgb(38_38_42/0.92)] px-3 py-1 text-[12.5px] text-white/70 transition-opacity duration-200 in-[[data-idle]]:opacity-0" data-comments-ride="">{plural(rides, 'comment')} {rides === 1 ? 'goes' : 'go'} with your next reply</span>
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
const NO_SENT: readonly SentComment[] = [];
