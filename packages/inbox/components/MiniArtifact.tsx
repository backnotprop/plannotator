import { Fragment, useContext, useState } from 'react';
import { formatInboxVideoTime, readInboxAttachmentKind, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { readableVersion } from '../attachments';
import { useInboxFileSource, type InboxFileSource } from '../fileSource';
import { artifactImageUrl } from '../images';
import { Icon } from '../icons';
import { useShownMedia } from '../data/machineBack';
import { hasMachineMark, machineOf } from '../inboxUrl';
import { ReuseButton } from '../reuse';
import { ArtifactPinButton } from './ArtifactPinButton';
import { typedIcon } from './typedIcon';
import { GridMenuContext, TileMenu, type OpenInSurface } from './OpenIn';

function preview(source: InboxFileSource, file: InboxAttachmentState, video: boolean) {
  const url = source.imageUrl(file, readableVersion(file));
  if (!video) return artifactImageUrl(url, file.width, 'mini', file.id);
  if (source.posterUrl) return source.posterUrl(file) ?? undefined;
  if (!hasMachineMark(machineOf(file.id), 'artifact-previews') || !/\/attachments\/[^/]+\/image(?:\?|$)/.test(url)) return;
  return url + (url.includes('?') ? '&' : '?') + 'poster=1&w=128';
}

interface MiniProps {
  id: string;
  threadId?: string;
  name: string;
  label: string;
  file?: InboxAttachmentState | null;
  wall?: boolean;
  current?: boolean;
  defer: boolean;
  download?: boolean;
  openIn?: OpenInSurface;
  onOpen: () => void;
  onOpenAs?: (view: 'full' | 'side') => void;
}

/** Recycled cells keep the button, picture and name. Scope interaction state to
 * the file, so a menu never follows the slot to its next row. */
export function MiniArtifact({ id, threadId, name, label, file, wall, current, defer, download, openIn, onOpen, onOpenAs }: MiniProps) {
  const source = useInboxFileSource();
  const grid = useContext(GridMenuContext);
  const [armed, setArmed] = useState<string>();
  const target = file && grid?.target === file.id;
  const active = armed === id || target;
  const arm = () => setArmed(id);
  const kind = file && readInboxAttachmentKind(file.kind);
  const video = kind === 'video';
  const picture = !!file && (video || kind === 'image');
  const waiting = picture && defer && !active;
  const src = picture && !waiting ? preview(source, file, video) : undefined;
  const media = useShownMedia(file?.id, src);
  // A file with no picture, or a picture that failed: its type icon on the same 4:3 face, never a broken image.
  const drawn = picture && !(src && media.failed) && (waiting || !!src);
  const badge = video ? (file?.duration_ms ? '▶ ' + formatInboxVideoTime(file.duration_ms / 1000) : '▶')
    : kind === 'image' ? undefined : file?.name.split('.').pop()?.slice(0, 6).toUpperCase() || 'DOC';
  const common = {
    className: (wall ? 'ib-wall-tile' : 'ib-art-tile') + ' ib-art-mini' + (current ? ' ib-art-current' : ''),
    'aria-label': label,
    'aria-current': current ? 'true' as const : undefined,
    'data-grid-file': wall ? undefined : file?.id,
    'data-artifact-tile': wall ? undefined : id,
    'data-artifact-kind': kind ?? undefined,
    'data-badge': badge,
    onPointerEnter: defer ? undefined : arm,
    onPointerDown: arm,
    onFocus: arm,
  };
  const body = (
    <>
      {drawn ? (
        <img key={media.key} alt="" src={src} decoding="async" draggable={false} onError={media.onError} />
      ) : (
        <i data-mini-file=""><Icon name={kind ? typedIcon(kind, name) : 'doc'} size={22} /></i>
      )}
      <span dir="auto" data-wall-name={wall ? name : undefined}>{name}</span>
    </>
  );
  return (
    <>
      {download && file ? (
        <a {...common} download={name} href={source.downloadUrl(file, readableVersion(file))}>{body}</a>
      ) : (
        <button {...common} type="button" onClick={onOpen}>{body}</button>
      )}
      {active && threadId && <ArtifactPinButton key={id} threadId={threadId} artifactKey={id} name={name} surface={wall ? 'wall' : 'card'} />}
      {active && !wall && file && (
        <Fragment key={'file:' + file.id}>
          <ReuseButton file={file} surface="card" />
          <TileMenu attachment={file} surface={openIn} onOpenAs={download ? undefined : onOpenAs}
            grid={{ popup: target ? grid!.popup : null }} pin={threadId ? { threadId, key: id } : undefined}
            render={(more, status) => <>{more}{status}</>} />
        </Fragment>
      )}
    </>
  );
}
