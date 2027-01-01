import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { inboxHtmlBlocksOf } from '@plannotator/core/inbox-artifact-pins';
import { pageDrawnIds } from '../data/actions/pageFiles';
import { useViewsOn } from '../views/viewsOn';
import { ShortcutHint, useShortcutAria } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { inboxAttachmentKindLabel, inboxVideoMeta, isInboxAnnotatableAttachment, isInboxTimedKind, readInboxAttachmentKind, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { imageFitsWithin, inboxViewKind, readableVersion, WIDE_IMAGE_RATIO } from '../attachments';
import { useCodeFilesWarm } from '../fileStage';
import { useInboxFileSource } from '../fileSource';
import { drawnImageUrl, GALLERY_IMAGE_WIDTH, TILE_IMAGE_WIDTH, WIDE_GALLERY_IMAGE_WIDTH } from '../images';
import { formatBytes, plural, shortTime, whenTime } from '../format';
import { Icon, type IconName } from '../icons';
import { FileName } from './FileName';
import { TileMenu, type OpenInSurface } from './OpenIn';
import { Tip } from './Tip';
import { ReuseButton } from '../reuse';
import { useShownMedia } from '../data/machineBack';
import { fileMarkLine, markOfFile, useThreadMarks, type ThreadArtifactMark } from '../data/artifactMarks';
import { endAboveView, keepEnd, MarkLine, RemovedLine } from './FileAway';
import { smallMedia, useMediaLightbox, type MediaHost } from '../mediaLightbox';
import { forgetLocalPicture, localPictureOf } from '../thread/localPictures';
import { CardBuild, CardDots, CardWords, FileCardLive } from '../fileLive/fileCard';

/** The icon a tile (and the stepper's list) shows for a file of this kind. */
export function iconOf(attachment: InboxAttachmentState): IconName {
  if (inboxViewKind(attachment.kind, attachment.name) === 'excalidraw') return 'diagram';
  if (inboxViewKind(attachment.kind, attachment.name) === 'spreadsheet') return 'table';
  switch (readInboxAttachmentKind(attachment.kind)) {
    case 'html':
    case 'code':
      return 'code';
    case 'mermaid':
    case 'plannotator-diagram':
    case 'graphviz':
      return 'diagram';
    case 'image':
      return 'photo';
    case 'video':
      return 'film';
    case 'audio':
      return 'music';
    case 'file':
      return 'cube';
    default:
      return 'doc';
  }
}

/** "1280 × 800, 79 KB" for an image; "MP4 video · 7:41 · 461 MB · 1920 × 1080" for a video; "MP3 audio · 1:23 · 1.9 MB" for a recording; "PDF, 2.3 MB" otherwise. */
/** The line under a file's name as two parts: words, then its separator and size. A narrow tile cuts only the words. */
function sizeParts(attachment: InboxAttachmentState): { words: string; size: string } {
  const size = formatBytes(attachment.current?.size ?? attachment.size);
  const kind = readInboxAttachmentKind(attachment.kind);
  if (kind === 'image' && attachment.width && attachment.height) return { words: `${attachment.width} × ${attachment.height}`, size: `, ${size}` };
  // A drawing (`inboxViewKind`) is named as a diagram is.
  const drawing = inboxViewKind(attachment.kind, attachment.name) === 'excalidraw';
  return { words: inboxAttachmentKindLabel(drawing ? 'plannotator-diagram' : attachment.kind, attachment.name, attachment.media_type), size: `, ${size}` };
}

/**
 * A video's or a recording's line as whole parts, in the order a narrow tile
 * keeps them: `keep` loses its first part before its last (the kind, then the
 * length, never the size or the comment count) and `drop`, the frame, goes
 * before any of `keep` does. No part is ever cut.
 */
function timedParts(attachment: InboxAttachmentState, count: number): { keep: string[]; drop: string[] } {
  const frame = inboxVideoMeta({ width: attachment.width, height: attachment.height });
  return {
    keep: [inboxAttachmentKindLabel(attachment.kind, attachment.name, attachment.media_type), inboxVideoMeta({ duration_ms: attachment.duration_ms }), formatBytes(attachment.current?.size ?? attachment.size), count > 0 ? plural(count, 'comment') : ''].filter(Boolean),
    drop: [frame].filter(Boolean),
  };
}

export function sizeLine(attachment: InboxAttachmentState): string {
  if (isInboxTimedKind(attachment.kind)) {
    const { keep, drop } = timedParts(attachment, 0);
    return [...keep, ...drop].join(' · ');
  }
  const { words, size } = sizeParts(attachment);
  return `${words}${size}`;
}

/** The changed line a tile or caption shows, or null when the file on disk is what was sent. */
export function changedLine(attachment: InboxAttachmentState, short = false): string | null {
  if (attachment.kind === 'plannotator-diagram') return null;
  if (attachment.unavailable) {
    if (short) return attachment.unavailable.code === 'attachment_missing' ? 'No longer on disk' : 'Changed type';
    return attachment.unavailable.code === 'attachment_missing' ? 'No longer on disk; the sent version opens' : 'Changed type; the sent version opens';
  }
  if (attachment.changed_since_sent && attachment.current) {
    // Short (a tile, a caption, the step list): the time today, else the day, so the count beside it keeps its room.
    if (short) return `Changed ${shortTime(attachment.current.mtime)}`;
    return `${attachment.captured === 'on_open' ? 'Changed since you first opened it' : 'Changed since it was sent'}, edited ${whenTime(attachment.current.mtime)}`;
  }
  return null;
}

/** Whether the window opens this attachment in its pane (every viewer kind), or offers it as a download (a PDF, any other file, and a kind it does not know). */
export function opensInWindow(attachment: Pick<InboxAttachmentState, 'kind' | 'name'>): boolean {
  return isInboxAnnotatableAttachment(attachment.kind, attachment.name);
}

/**
 * The images of a message, shown in it like an email's: one justified row,
 * each image as wide as its shape asks, at most 240 px tall; a tall
 * screenshot shows its top, cropped with a fade. The frame and its caption
 * are one button that opens the image beside the thread. Images load only
 * from the attachment's own route (`<img src>`, so an SVG never runs). A
 * right-click on one opens its tile's menu (TileMenu: Download, Copy image,
 * the rest of the tile's list). In coordinator chat the picture replaces the tile and carries its ⋯ too.
 */
export function ImageGallery({
  images,
  replacesTile = false,
  annotationCounts,
  onOpen,
  openIn,
  onOpenAs,
  pinOf,
  marks = [],
}: {
  images: readonly InboxAttachmentState[];
  marks?: readonly ThreadArtifactMark[];
  replacesTile?: boolean;
  annotationCounts: ReadonlyMap<string, number>;
  onOpen: (attachment: InboxAttachmentState) => void;
  /** Where the window is, for the menu's Open in list (as the tiles'). */
  openIn?: OpenInSurface;
  onOpenAs?: (attachment: InboxAttachmentState, view: 'full' | 'side') => void;
  pinOf?: TilePinOf;
}) {
  if (images.length === 0) return null;
  return (
    <div className="ib-gallery" data-image-gallery="">
      {images.map((image, index) => (
        // A picture sent from this window keeps its `<img>` when the Inbox's message takes the drawn one's place (its id changes).
        <GalleryImage key={localPictureOf(image) ? `sent-${index}` : image.id} replacesTile={replacesTile} image={image} mark={markOfFile(marks, image.id)} count={annotationCounts.get(image.path) ?? 0} onOpen={onOpen} openIn={openIn} onOpenAs={onOpenAs} pin={pinOf?.(image)} />
      ))}
    </div>
  );
}

/** A file's pin (its thread and artifact key) for its menu's Pin / Unpin; absent (the tour): none. */
export type TilePinOf = (attachment: InboxAttachmentState) => { threadId: string; key: string };

/** Tall images are cropped to this width-to-height ratio in the row. */
const TALL_RATIO = 0.62;

/** A gated file's tile line, in place of its kind (the owner's words, 2026-12-09). */
export const APPROVAL_LINE: Record<NonNullable<InboxAttachmentState['approval']>, string> = {
  waiting: 'Needs your approval',
  approved: 'Approved',
  approved_earlier: 'Approved an earlier version',
};

/** Where a gated file stands on its tile, or null: not gated, or a Mark read set its wait aside (its kind line, then). */
export function approvalShown(attachment: InboxAttachmentState): NonNullable<InboxAttachmentState['approval']> | null {
  return attachment.approval && !attachment.approval_set_aside ? attachment.approval : null;
}

function GalleryImage({
  image,
  replacesTile,
  count,
  onOpen,
  openIn,
  onOpenAs,
  pin,
  mark,
}: {
  image: InboxAttachmentState;
  mark: ThreadArtifactMark | null;
  replacesTile: boolean;
  count: number;
  onOpen: (attachment: InboxAttachmentState) => void;
  openIn?: OpenInSurface;
  onOpenAs?: (attachment: InboxAttachmentState, view: 'full' | 'side') => void;
  pin?: { threadId: string; key: string };
}) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const local = localPictureOf(image);
  const width = natural?.width ?? image.width ?? local?.width ?? 4;
  const height = natural?.height ?? image.height ?? local?.height ?? 3;
  const ratio = width / height;
  const shown = Math.max(ratio, TALL_RATIO);
  const tall = ratio < TALL_RATIO;
  const wide = ratio > WIDE_IMAGE_RATIO;
  const source = useInboxFileSource();
  const src = source.imageUrl(image, readableVersion(image));
  // A frame is at most a few hundred pixels wide: a big screenshot loads as a smaller copy (images.ts). A very wide
  // one takes the message's whole width, so its copy is wider.
  const shownSrc = local?.url ?? drawnImageUrl(src, image.width, wide ? WIDE_GALLERY_IMAGE_WIDTH : GALLERY_IMAGE_WIDTH);
  const media = useShownMedia(image.id, shownSrc);
  const failed = media.failed;
  const changed = changedLine(image, true);
  // A changed image keeps its comment count beside the changed line.
  const detail = `${changed ?? sizeLine(image)}${count > 0 ? `, ${plural(count, 'comment')}` : ''}`;
  // A gated image says where it stands under its picture, as its tile does.
  const standing = approvalShown(image);
  const label = `View ${image.name}, ${inboxAttachmentKindLabel(image.kind, image.name, image.media_type)}${standing ? `, ${APPROVAL_LINE[standing]}` : ''}${changed ? `, ${changed.toLowerCase()}` : ''}${count > 0 ? `, ${plural(count, 'comment')}` : ''}`;
  // A very wide picture shows whole, as wide as the message and never past its own size; its height follows.
  const frame = wide
    ? { flex: `1 1 ${Math.max(width, 240)}px`, maxWidth: `min(100%, ${Math.max(width, 240)}px)` }
    : { flex: `${shown} 1 ${Math.round(shown * 160)}px`, maxWidth: `min(100%, ${Math.round(shown * 230)}px)` };
  // Removed: only where no tile says so (the coordinator's chat; AttachmentTiles leaves it out of the foot's gallery).
  if (mark?.removed_at) return <RemovedLine mark={mark} fileId={image.id} name={image.name} place="gallery" />;
  // In trash: the same box, no picture, the tile's own line.
  if (mark?.trashed_at) {
    return (
      <div className="ib-gal-w" style={frame} data-gallery-image={image.id} data-gallery-gone="">
        <div className="ib-gal-item ib-att-gone">
          <span className="ib-gal-frame ib-gal-gone" style={{ aspectRatio: String(shown) }}>
            <Icon name="photo" size={20} />
          </span>
          <span className="ib-gal-cap">
            <FileName name={image.name} className="ib-nm" />
            <MarkLine mark={mark} fileId={image.id} name={image.name} threadId={pin?.threadId} />
          </span>
        </div>
      </div>
    );
  }
  const item = (
    <button
      type="button"
      className="ib-gal-item"
      onClick={() => onOpen(image)}
      aria-label={label}
      data-gallery-image={image.id}
      data-attachment-id={replacesTile ? image.id : undefined}
      data-attachment-name={image.name}
    >
      <span className={`ib-gal-frame${tall ? ' ib-tall' : ''}${wide ? ' ib-wide' : ''}`} style={{ aspectRatio: String(shown) }} data-src={shownSrc}>
        {failed ? (
          <span className="ib-gal-fail">
            <Icon name="photo" size={20} />
            This image could not be shown
          </span>
        ) : (
          <img
            {...smallMedia(image.id)}
            src={shownSrc}
            alt=""
            // Already here: drawn with the words, not some frames after them.
            key={media.key}
            loading={local ? 'eager' : 'lazy'}
            decoding={local ? 'sync' : 'async'}
            draggable={false}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) setNatural({ width: img.naturalWidth, height: img.naturalHeight });
            }}
            onError={() => {
              if (!local) return media.onError();
              forgetLocalPicture(image);
              setNatural(null);
              redraw();
            }}
          />
        )}
        {count > 0 && <span className="ib-gal-count">{count}</span>}
      </span>
      <span className="ib-gal-cap">
        <FileName name={image.name} className="ib-nm" />
        {standing ? (
          <span className="ib-kd ib-apv" data-approval={standing}>
            {APPROVAL_LINE[standing]}
          </span>
        ) : (
          <span className={changed ? 'ib-ch' : 'ib-kd'}>{detail}</span>
        )}
      </span>
    </button>
  );
  // The add-to-reply button is the frame's sibling (a button in a button is invalid); the wrapper takes the frame's size.
  return (
    <TileMenu
      attachment={image}
      fileTile={replacesTile}
      surface={openIn}
      onOpenAs={onOpenAs ? (view) => onOpenAs(image, view) : undefined}
      pin={pin}
      render={(more, status) => (
        <div className={`ib-gal-w${count > 0 ? ' ib-gal-w-count' : ''}`} style={frame}>
          {item}
          {replacesTile && more}
          <ReuseButton file={image} surface="gallery" />
          {status}
        </div>
      )}
    />
  );
}

/**
 * The files at the foot of a message (record 2.1): an image gallery first,
 * then a tile per file. A tile that opens in the window (documents, code,
 * images with their thumbnail) is one button; a PDF, any other file and a
 * kind this window does not know is one Download link. The changed line
 * replaces the kind when the file on disk is no longer what was sent.
 *
 * `placement="header"` is the same tiles a second time, in the band the
 * message header's count opens (design record "inbox-attachments-header",
 * variant Count): no heading and no gallery, only the tiles.
 */
export function AttachmentTiles({
  attachments,
  annotationCounts,
  onOpen,
  openId = null,
  placement = 'foot',
  openIn,
  onOpenAs,
  newestId = null,
  newestKeycap = true,
  pinOf,
  media,
  pageOf,
  followed,
}: {
  attachments: readonly InboxAttachmentState[];
  /** The files whose card here follows the disk (fileLive/fileCard.tsx `newestCards`); absent: none. */
  followed?: ReadonlySet<string>;
  annotationCounts: ReadonlyMap<string, number>;
  onOpen: (attachment: InboxAttachmentState) => void;
  /** The file open beside the thread: its tile is marked (`aria-current`, the highlight) and keeps its words; the thread does not scroll to it. */
  openId?: string | null;
  /** Where the tiles sit: at the foot of the message (with their heading and the image gallery), in the header's band, or in coordinator chat (the gallery replaces image tiles). */
  placement?: 'foot' | 'header' | 'coordinator';
  /** Where the window is: `apps` (this computer) puts the apps in each tile's ⋯; `tab` (the tailnet, a phone) a new tab and Copy path. */
  openIn?: OpenInSurface;
  /** The tile ⋯'s "Open side by side" / "Open full screen": this file in that view, the remembered choice unchanged. Absent on a phone or a stacked window. */
  onOpenAs?: (attachment: InboxAttachmentState, view: 'full' | 'side') => void;
  /** The file `O` opens (artifacts.ts `newestViewableFile`): its tile shows the O keycap and names the key. */
  newestId?: string | null;
  /** Whether that tile draws the O keycap. Off while a file is open: from the file O does nothing, and the tile still names the key. */
  newestKeycap?: boolean;
  pinOf?: TilePinOf;
  /**
   * The message whose own html blocks may draw these pictures by name (experimental `views`). The pictures its
   * blocks name in their text are drawn there, so at the foot they wait behind the attachments line, closed, and one
   * press lays them out; the rest stay as they are. Read from the text, so nothing moves once the page loads; a name
   * a page builds in script is not seen and its picture stays laid out.
   */
  pageOf?: { body?: string | null; author?: { kind: string } | null };
  /** Pictures and films open large first; absent: straight in the file viewer. */
  media?: MediaHost;
}) {
  const viewsOn = useViewsOn();
  // In trash, removed, or an older version of a file sent again (data/artifactMarks.ts).
  const marks = useThreadMarks(attachments[0] && pinOf ? pinOf(attachments[0]).threadId : null);
  const block = useRef<HTMLDivElement>(null);
  const removed = marks.filter((m) => m.removed_at).map((m) => m.key).join('\n');
  const held = useRef({ removed, end: null as number | null });
  // Noted before the commit that draws the new lines: the DOM is still the old one here.
  if (held.current.removed !== removed) held.current = { removed, end: endAboveView(block.current) };
  useLayoutEffect(() => {
    const { end } = held.current;
    held.current.end = null;
    if (end !== null && block.current) keepEnd(block.current, end);
  }, [removed]);
  const body = pageOf?.body, author = pageOf?.author?.kind;
  const drawn = useMemo(
    () => (viewsOn && placement === 'foot' && pageOf ? pageDrawnIds(inboxHtmlBlocksOf({ body, author: author ? { kind: author } : null }), attachments) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the message's text and author are what is read
    [viewsOn, placement, body, author, attachments],
  );
  const [drawnOpen, setDrawnOpen] = useState(false);
  const newestKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'openNewest' });
  const source = useInboxFileSource();
  useCodeFilesWarm(attachments);
  const lightbox = useMediaLightbox(attachments, media, onOpen);
  if (attachments.length === 0) return null;
  const header = placement === 'header';
  const coordinator = placement === 'coordinator';
  const allTiles = coordinator ? attachments.filter((a) => readInboxAttachmentKind(a.kind) !== 'image') : attachments;
  // Pictures the message's page draws: behind the line until it is opened.
  const folds = drawn !== null && drawn.size > 0;
  const shown = (a: InboxAttachmentState) => !folds || drawnOpen || !drawn.has(a.id) || approvalShown(a) === 'waiting';
  const tiles = allTiles.filter(shown);
  const tilePicture = (file: InboxAttachmentState) => localPictureOf(file)?.url ?? drawnImageUrl(source.imageUrl(file, readableVersion(file)), file.width, TILE_IMAGE_WIDTH);
  const images = header ? [] : attachments.filter((a) => readInboxAttachmentKind(a.kind) === 'image' && shown(a) && (coordinator || !markOfFile(marks, a.id)?.removed_at));
  return (
    <div ref={block} className={header ? 'ib-attachments ib-hatts-tiles' : 'ib-attachments'}>
      {!header && allTiles.length > 0 && (folds ? (
        <button type="button" className="ib-attach-h ib-attach-fold" data-fold-row="" data-page-drawn-fold="" aria-expanded={drawnOpen}
          aria-label={`${plural(attachments.length, 'attachment')}, ${drawn.size} shown in the page`} onClick={() => setDrawnOpen((was) => !was)}>
          <Icon name="clip" size={13} />
          {plural(attachments.length, 'attachment')}
          <FoldChev open={drawnOpen} />
        </button>
      ) : (
        <div className="ib-attach-h">
          <Icon name="clip" size={13} />
          {plural(attachments.length, 'attachment')}
        </div>
      ))}
      <ImageGallery images={images} marks={marks} replacesTile={coordinator} annotationCounts={annotationCounts} onOpen={lightbox.open} openIn={openIn} onOpenAs={onOpenAs} pinOf={pinOf} />
      {tiles.length > 0 && <div className="ib-atts ib-tiles">
        {tiles.map((sent, index) => <FileCardLive key={localPictureOf(sent) ? `sent-${index}` : sent.id} sent={sent} on={followed?.has(sent.id) ?? false} picture={tilePicture}>{(card) => {
          const { attachment } = card;
          const count = annotationCounts.get(attachment.path) ?? 0;
          // The tile says it short ("Changed 6:43 PM, 1.9 KB"), on one line, and keeps
          // the annotation count beside it; the whole sentence is its hover
          // text and what a screen reader hears.
          const sized = attachment.unavailable ? '' : sizeParts(attachment).size;
          const changedShort = changedLine(attachment, true);
          const changed = changedShort && `${changedShort}${sized}`;
          const changedLong = changedShort && `${changedLine(attachment)}${sized}`;
          const isImage = readInboxAttachmentKind(attachment.kind) === 'image';
          const local = localPictureOf(attachment);
          // A video or a recording: played, with comments at moments.
          const isVideo = isInboxTimedKind(attachment.kind);
          // A video's (and a recording's) caption keeps one separator throughout: "WebM video · 0:12 · 2 comments · 81.8 KB".
          const counted = count > 0 ? (isVideo ? ` · ${plural(count, 'comment')}` : `, ${plural(count, 'annotation')}`) : '';
          const timed = isVideo ? timedParts(attachment, count) : null;
          const mark = markOfFile(marks, attachment.id);
          const marked = fileMarkLine(mark, attachment.id);
          const detail = `${marked ?? changed ?? sizeLine(attachment)}${counted}`;
          const detailLong = `${marked ?? changedLong ?? sizeLine(attachment)}${counted}`;
          // The header's band shows the same tiles while the foot's are on the page: ids stay unique.
          const detailId = `ib-${header ? 'hatt' : 'att'}-detail-${attachment.id}`;
          const icon = isImage && !mark?.trashed_at && !mark?.removed_at ? (
            <span className="ib-fi ib-thumb" ref={card.box}>
              <img {...smallMedia(attachment.id)} src={tilePicture(attachment)} alt="" loading={local ? 'eager' : 'lazy'} decoding={local ? 'sync' : 'async'} draggable={false} data-small={imageFitsWithin(attachment, 30) ? '' : undefined} />
              <CardDots card={card} />
            </span>
          ) : (
            <span className="ib-fi" ref={card.box}>
              <Icon name={iconOf(attachment)} size={16} />
              <CardDots card={card} />
            </span>
          );
          const text = (
            <span className="ib-att-text">
              <FileName name={attachment.name} className="ib-nm" />
              {approvalShown(attachment) ? (
                // A file the agent asked to approve: where it stands takes the kind line's place (AttachmentApproval).
                <span className="ib-kd ib-apv" id={detailId} data-approval={attachment.approval}>
                  {APPROVAL_LINE[attachment.approval!]}
                </span>
              ) : marked ? (
                <span className="ib-kd" id={detailId} data-file-mark="">
                  {marked}
                </span>
              ) : changed ? (
                <Tip content={detailLong}>
                  <span className="ib-ch">
                    <span aria-hidden="true">{detail}</span>
                    <CardWords card={card} own={detail} />
                    <span className="ib-sr" id={detailId}>
                      {detailLong}
                    </span>
                  </span>
                </Tip>
              ) : timed ? (
                // The size and the count sit before the frame, so a narrow tile drops whole parts from the ends and cuts none (inbox.css, .ib-kd-timed).
                <span className="ib-kd ib-kd-split ib-kd-timed" id={detailId}>
                  <span className="ib-kd-keep">
                    {timed.keep.map((part, index) => (
                      <span key={index}>{index < timed.keep.length - 1 ? `${part} · ` : part}</span>
                    ))}
                  </span>
                  <span className="ib-kd-drop">
                    {timed.drop.map((part, index) => (
                      <span key={index}>{` · ${part}`}</span>
                    ))}
                  </span>
                  <CardWords card={card} own={detail} />
                </span>
              ) : (
                <span className="ib-kd ib-kd-split" id={detailId}>
                  <span className="ib-kd-w">{sizeParts(attachment).words}</span>
                  <span className="ib-kd-n">{sizeParts(attachment).size}</span>
                  {counted ? <span className="ib-kd-c">{counted}</span> : null}
                  <CardWords card={card} own={detail} />
                </span>
              )}
            </span>
          );
          // The ⋯ is the tile button's sibling (a button inside a button is invalid), in a wrapper the grid lays out.
          // It is on every tile, here, through the tailnet and on a phone, and always shown; its list leads with Add to
          // your reply and Download. A right-click anywhere on the tile opens the same list (TileMenu).
          const withMenu = (tile: React.ReactElement) => (
            <TileMenu
              key={local ? `sent-${index}` : attachment.id}
              attachment={attachment}
              surface={openIn}
              fileTile
              onOpenAs={onOpenAs && opensInWindow(attachment) ? (view) => onOpenAs(attachment, view) : undefined}
              pin={pinOf?.(attachment)}
              render={(more, status) =>
                more ? (
                  <div className="ib-att-w ib-att-w-more" data-open-in-tile={attachment.id}>
                    {tile}
                    {more}
                    {status}
                  </div>
                ) : (
                  tile
                )
              }
            />
          );
          if (mark?.removed_at) return <RemovedLine key={attachment.id} mark={mark} fileId={attachment.id} name={attachment.name} id={detailId} place="tile" />;
          // In trash: the line says so and Restore brings it back; the file opens again once restored.
          if (mark?.trashed_at && !mark.removed_at && pinOf) {
            const threadId = pinOf(attachment).threadId;
            return withMenu(
              <div className="ib-att-t ib-att-gone" key={attachment.id} data-attachment-id={attachment.id} data-attachment-name={attachment.name} data-attachment-kind={readInboxAttachmentKind(attachment.kind)}>
                {icon}
                <span className="ib-att-text">
                  <FileName name={attachment.name} className="ib-nm" />
                  <MarkLine mark={mark} fileId={attachment.id} name={attachment.name} threadId={threadId} id={detailId} />
                </span>
              </div>,
            );
          }
          if (!opensInWindow(attachment)) {
            // A download: the whole tile is the link, never a viewer on this origin.
            return withMenu(
              <a
                className="ib-att-t ib-dl"
                key={attachment.id}
                href={source.downloadUrl(attachment, readableVersion(attachment))}
                download={attachment.name}
                aria-label={`Download ${attachment.name}`}
                aria-describedby={detailId}
                data-attachment-id={attachment.id}
                data-attachment-name={attachment.name}
                data-attachment-kind={readInboxAttachmentKind(attachment.kind)}
              >
                {icon}
                {text}
                <span className="ib-open" aria-hidden="true">
                  Download
                </span>
                <CardBuild card={card} />
              </a>,
            );
          }
          // The whole tile is the one control (record 2.1): a click on the
          // icon, the name or the type line opens the file exactly as Open
          // does. "Open" stays as the visual cue inside it.
          const isOpen = attachment.id === openId;
          return withMenu(
            <button
              type="button"
              className={`ib-att-t${isOpen ? ' ib-open-beside' : ''}`}
              key={attachment.id}
              onClick={() => lightbox.open(attachment)}
              aria-label={`${isVideo ? 'Play' : 'Open'} ${attachment.name}`}
              aria-current={isOpen ? 'true' : undefined}
              aria-describedby={detailId}
              aria-keyshortcuts={attachment.id === newestId ? newestKeys : undefined}
              data-attachment-id={attachment.id}
              data-attachment-name={attachment.name}
              data-attachment-kind={readInboxAttachmentKind(attachment.kind)}
            >
              {icon}
              {text}
              {attachment.id === newestId && newestKeycap && <ShortcutHint scope={inboxThreadShortcuts} action="openNewest" className="ib-kbd ib-att-kbd" />}
              <span className="ib-open" aria-hidden="true">
                {isVideo ? 'Play' : 'Open'}
              </span>
              <CardBuild card={card} />
            </button>,
          );
        }}</FileCardLive>)}
      </div>}
      {lightbox.view}
    </div>
  );
}

/** How many of these files changed since they were sent: the same truth as the tiles' changed line. */
export function changedCount(attachments: readonly InboxAttachmentState[]): number {
  return attachments.filter((attachment) => changedLine(attachment) !== null).length;
}

/**
 * The count in an agent message's "to you" line (design record
 * "inbox-attachments-header", variant Count, approved 2026-10-11): a quiet
 * disclosure, `3 attachments · 1 changed ⌄`, that opens the band of tiles
 * under the sender row. "· N changed" only when a file changed since it was
 * sent.
 */
export function AttachmentsCount({
  messageId,
  count,
  changed,
  open,
  controls,
  onToggle,
  onKeyDown,
}: {
  messageId: string;
  count: number;
  changed: number;
  open: boolean;
  /** The band's id (`aria-controls`). */
  controls: string;
  onToggle: () => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
}) {
  return (
    <>
      <span className="ib-to-sep" aria-hidden="true">
        ·
      </span>
      <button
        type="button"
        className="ib-hcount"
        data-fold-row=""
        data-header-files={messageId}
        aria-expanded={open}
        aria-controls={controls}
        aria-label={`${plural(count, 'attachment')}${changed > 0 ? `, ${changed} changed` : ''}`}
        onClick={onToggle}
        onKeyDown={onKeyDown}
      >
        <Icon name="clip" size={13} />
        <span>{plural(count, 'attachment')}</span>
        {changed > 0 && (
          <>
            <span className="ib-to-sep" aria-hidden="true">
              ·
            </span>
            <span className="ib-hflag">{changed} changed</span>
          </>
        )}
        <FoldChev open={open} />
      </button>
    </>
  );
}
