/** A list's picture and film files in the large viewer: a message's files, the Artifacts view. The rest open as before. */
import { useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { readInboxAttachmentKind, type InboxAnnotationRecord, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { readableVersion } from './attachments';
import { AttachmentApproval } from './components/AttachmentApproval';
import { PicturesLightbox, pictureFile, pictureFilm, type LightboxPicture } from './choicePictures';
import { fileAwayOf } from './data/artifactMarks';
import { shownThreadFiles, useThreadAttachments } from './data/queries/files';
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

/** The bytes the viewer shows of a file. */
const shownSha = (file: InboxAttachmentState): string => (readableVersion(file) === 'sent' ? file.sent_sha256 : (file.current?.sha256 ?? file.sent_sha256));

/** `sha`: what is on screen, which is what the person decides on, also once the file is another. */
function Verdict({ file, sha, host }: { file: InboxAttachmentState; sha: string; host: MediaHost }) {
  const { model } = useThreadAttachments(host.threadId, null, 0);
  const files = model ?? shownThreadFiles(host.threadId);
  const records = useThreadComments(host.threadId, files?.annotations ?? NONE);
  const live = files?.attachments.find((one) => one.id === file.id) ?? file;
  const now = live.current && live.current.sha256 !== sha ? { ...live, current: { ...live.current, sha256: sha } } : live;
  return <AttachmentApproval thread={host.threadId} attachment={now} version={readableVersion(now)} view={null} records={records} projectRoot={host.projectRoot} readOnly={host.readOnly(now)} phone={useIsMobile()} />;
}

function pictureOf(file: InboxAttachmentState, host: MediaHost, source: InboxFileSource, over: boolean, open: () => void): LightboxPicture {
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
    file: host.readOnly(file) && !over ? undefined : { ...pictureFile({ id: file.id, name: file.name, ref: file.name }, host.threadId), sent: version === 'sent', sha: shownSha(file), readOnly: over },
    verdict: file.approval ? <Verdict key={file.id} file={file} sha={shownSha(file)} host={host} /> : undefined,
  };
}

const isMedia = (file: InboxAttachmentState) => {
  const kind = readInboxAttachmentKind(file.kind);
  return kind === 'image' || kind === 'video';
};

/** `open` takes a press on one of `files`; `onOpen` is the file viewer. `view` is drawn while one is open. */
export function useMediaLightbox(files: readonly InboxAttachmentState[], host: MediaHost | undefined, onOpen: (file: InboxAttachmentState) => void): { open: (file: InboxAttachmentState) => void; view: ReactNode } {
  const [opened, setOpened] = useState<InboxAttachmentState | null>(null);
  const source = useInboxFileSource();
  const media = useMemo(() => (opened && host ? files.filter((file) => isMedia(file) && !fileAwayOf(file.id)) : []), [files, host, opened]);
  const pictures = opened && host ? media.map((file) => pictureOf(file, host, source, media.every(host.readOnly), () => onOpen(file))) : [];
  const index = media.findIndex((file) => file.id === opened?.id);
  return {
    open: (file) => (host && isMedia(file) && !fileAwayOf(file.id) && files.some((one) => one.id === file.id) ? setOpened(file) : onOpen(file)),
    view:
      // It stays open when its file leaves the list (sent again, trashed): the viewer keeps what it showed.
      host && opened
        ? createPortal(
            <PicturesLightbox key={opened.id} pictures={pictures} index={index} onClose={() => setOpened(null)} />,
            document.querySelector('.pn-inbox') ?? document.body,
          )
        : null,
  };
}
