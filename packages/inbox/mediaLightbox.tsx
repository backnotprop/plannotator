/** A list's picture and film files in the large viewer: a message's files, the Artifacts view. The rest open as before. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { readInboxAttachmentKind, type InboxAnnotationRecord, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { readableVersion, shownSha } from './attachments';
import { AttachmentApproval } from './components/AttachmentApproval';
import { PicturesLightbox, pictureFile, pictureFilm, type LightboxPicture } from './choicePictures';
import { fileAwayOf } from './data/artifactMarks';
import { shownFilesChanged, shownThreadFiles, useThreadAttachments } from './data/queries/files';
import { createSignal, type Signal } from './signal';
import { useInboxFileSource, type InboxFileSource } from './fileSource';
import { useThreadComments } from './unsavedComments';

export interface MediaHost {
  threadId: string;
  projectRoot: string;
  /** Whether comments and decisions on this file are over (an archived thread, the person's own file). */
  readOnly: (file: InboxAttachmentState) => boolean;
}

/** The small picture of a file, where it stands on the page. */
export const smallMedia = (id: string) => ({ 'data-media-small': id });
const smallOf = (id: string) => () => [...document.querySelectorAll(`[data-media-small="${CSS.escape(id)}"]`)].find((el) => el.getClientRects().length > 0) ?? null;

const NONE: readonly InboxAnnotationRecord[] = [];

/** `sha`: what is on screen, which is what the person decides on, also once the file is another. */
function Verdict({ file, sha, host, waited, stale, onOpen }: { file: InboxAttachmentState; sha: string; host: MediaHost; waited: boolean; stale: Signal; onOpen: (file: InboxAttachmentState) => void }) {
  const { model } = useThreadAttachments(host.threadId, null, 0, stale);
  const files = model ?? shownThreadFiles(host.threadId);
  const records = useThreadComments(host.threadId, files?.annotations ?? NONE);
  const live = files?.attachments.find((one) => one.id === file.id) ?? file;
  const now = live.current && live.current.sha256 !== sha ? { ...live, current: { ...live.current, sha256: sha } } : live;
  return <AttachmentApproval files={files?.attachments} onOpenNewer={onOpen} waitedBefore={waited} thread={host.threadId} attachment={now} version={readableVersion(now)} view={null} records={records} projectRoot={host.projectRoot} readOnly={host.readOnly(now)} phone={useIsMobile()} />;
}

function pictureOf(file: InboxAttachmentState, host: MediaHost, source: InboxFileSource, over: boolean, waited: boolean, stale: Signal, open: () => void, openHere: (file: InboxAttachmentState) => void): LightboxPicture {
  const version = readableVersion(file);
  const film = readInboxAttachmentKind(file.kind) === 'video' ? pictureFilm(file, version) : undefined;
  return {
    id: file.id,
    name: file.name,
    src: film?.src ?? source.imageUrl(file, version),
    film,
    from: smallOf(file.id),
    size: !film && !file.changed_since_sent && file.width && file.height ? { width: file.width, height: file.height } : undefined,
    open,
    download: source.downloadUrl(file, version),
    file: host.readOnly(file) && !over ? undefined : { ...pictureFile({ id: file.id, name: file.name, ref: file.name, sent_sha256: file.sent_sha256 }, host.threadId), sent: version === 'sent', sha: shownSha(file, version), readOnly: over },
    verdict: file.approval || file.needs_approval ? (sent) => <Verdict key={file.id} file={file} sha={shownSha(file, sent ? 'sent' : version)} host={host} waited={waited} stale={stale} onOpen={openHere} /> : undefined,
  };
}

const standing = (file: InboxAttachmentState) => `${file.id} ${file.approval ?? ''} ${file.current?.sha256 ?? ''}`;
const quiet = () => () => {};

const isMedia = (file: InboxAttachmentState) => {
  const kind = readInboxAttachmentKind(file.kind);
  return kind === 'image' || kind === 'video';
};

/** `open` takes a press on one of `files`; `onOpen` is the file viewer. `view` is drawn while one is open. */
export function useMediaLightbox(files: readonly InboxAttachmentState[], host: MediaHost | undefined, onOpen: (file: InboxAttachmentState) => void): { open: (file: InboxAttachmentState) => void; view: ReactNode } {
  const [opened, setOpened] = useState<InboxAttachmentState | null>(null);
  const source = useInboxFileSource();
  /** A newer send of the open file, which this list (one message's files) may not have. */
  const [newer, setNewer] = useState<InboxAttachmentState | null>(null);
  const media = useMemo(() => {
    if (!opened || !host) return [];
    return (opened === newer && !files.some((file) => file.id === newer.id) ? [newer] : files).filter((file) => isMedia(file) && !fileAwayOf(file.id));
  }, [files, host, opened, newer]);
  /** The files that waited for a verdict while this is open. */
  const waited = useRef(new Set<string>()).current;
  for (const file of media) if (file.approval === 'waiting') waited.add(file.id);
  // The list hears of a message; the viewer holds its picture and the verdict on it while a comment is written.
  const [stale] = useState(createSignal);
  // `newer` is as it was pressed: where it stands now is the thread's to say.
  const newerNow = useSyncExternalStore(opened && opened === newer ? shownFilesChanged.subscribe : quiet, () => {
    const live = opened && opened === newer && host ? shownThreadFiles(host.threadId)?.attachments.find((file) => file.id === newer.id) : undefined;
    return live ? standing(live) : '';
  });
  const stands = [...media.map(standing), newerNow].join('\n').trim();
  const stood = useRef('');
  useEffect(() => {
    if (stood.current && stands) stale.emit();
    stood.current = stands;
  }, [stale, stands]);
  const openNewer = (file: InboxAttachmentState) => {
    setNewer(file);
    setOpened(file);
  };
  const pictures = opened && host ? media.map((file) => pictureOf(file, host, source, media.every(host.readOnly), waited.has(file.id), stale, () => onOpen(file), openNewer)) : [];
  const index = media.findIndex((file) => file.id === opened?.id);
  return {
    open: (file) => {
      if (!host || !isMedia(file) || fileAwayOf(file.id) || !files.some((one) => one.id === file.id)) return onOpen(file);
      waited.clear();
      setOpened(file);
    },
    view:
      // It stays open when its file leaves the list (sent again): the viewer keeps what it showed. One trashed or removed closes it (`isAway`).
      host && opened
        ? createPortal(
            <PicturesLightbox key={opened.id} pictures={pictures} index={index} onClose={() => setOpened(null)} />,
            document.querySelector('.pn-inbox') ?? document.body,
          )
        : null,
  };
}
