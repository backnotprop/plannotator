/**
 * The thread's Artifacts view (approval "inbox-thread-artifacts", 2026-10-23,
 * variant Swap): every file, image and guided review across the thread's
 * messages, as one grid, newest message first. It swaps in for the thread's
 * messages (the messages never change: it is a second view of the same
 * thread, not a filter). A tile opens exactly what its tile in the message
 * opens: the same viewer and view rule; PDFs and other files download; a
 * guided review opens its reader; a live html block of a message's text opens
 * its own page, big, with its own tools (htmlArtifactOpen.ts; it is not a
 * file). With a file open beside the thread, the
 * grid stays in the thread's column with that file's tile ringed.
 *
 * Previews load only once a tile is near the screen: an image's thumbnail,
 * a video's first frame and length, the first lines of a document or code
 * file, a diagram drawn small, an HTML page drawn small in a frame that runs
 * no script, a typed face for anything else, the guide's own face.
 *
 * Pins (approval "inbox-artifact-stars"; the word is Pin): a card's pin (on
 * hover, and always once pinned) marks it to come back to. The thread's pinned
 * artifacts come first, small ("Pinned N", the newest pin first), then
 * "Everything else"; with nothing pinned the grid is as it always was.
 */

import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useShortcutScope } from '../panes/scope';
import {
  formatInboxVideoTime,
  inboxAttachmentKindLabel,
  isInboxTimedKind,
  readInboxAttachmentKind,
  type InboxAttachmentState,
} from '@plannotator/core/inbox-types';
import { artifactKey, artifactsNewestFirst, htmlArtifactName, type Artifact, type FileArtifact, type GuideArtifact, type HtmlArtifact } from '../artifacts';
import { openHtmlArtifact } from '../htmlArtifactOpen';
// What an html block's tile opens, drawn by its thread (Thread.tsx reads it from here).
export { HtmlArtifactOpen } from './HtmlArtifactOpen';
import { readableVersion } from '../attachments';
import { artifactImageUrl } from '../images';
import { TooltipArmed } from '@plannotator/ui/components/Tooltip';
import { useGridSize } from './ArtifactSize';
import { ArtifactGrid, type ArtifactGridHandle } from './ArtifactGrid';
import { useInboxFileSource, type InboxFileSource } from '../fileSource';
import { formatBytes, formatCount, fullTime, plural } from '../format';
import { HostMark, Icon } from '../icons';
import { ArtifactDiagramFace } from './artifactDiagramFaceLazy';
import { opensInWindow, sizeLine } from './AttachmentTiles';
import { FileName } from './FileName';
import { ReuseButton } from '../reuse';
import { MiniArtifact } from './MiniArtifact';
import { typedIcon } from './typedIcon';
import { MiniMenus, TileMenu, type OpenInSurface } from './OpenIn';
import { Tip } from './Tip';
import { gridStep, isGridKey, type GridKey } from '../gridMove';
import { inboxArtifactsShortcuts } from '../shortcuts/grid.shortcuts';
import { threadPinnedKeys, useArtifactPins } from '../artifactPins';
import { useShownMedia } from '../data/machineBack';
import { markOfFile, useThreadMarks } from '../data/artifactMarks';
import { ARTIFACT_PIN_LOOK, ArtifactPinButton } from './ArtifactPinButton';
import { smallMedia, useMediaLightbox, type MediaHost } from '../mediaLightbox';
import { CardBuild, CardDots, CardWords, FileCardLive, newestCards, type FileCard } from '../fileLive/fileCard';
import { isComposingKey, keyTarget, modalOpen } from '../shortcuts/guards';

/** The words under a tile's name: "PNG image, 1280 × 800, 38.4 KB", "Code (.sql), 331 B", "WebM video · 0:03 · 48.2 KB". */
export function artifactDetail(artifact: Artifact): string {
  // An html block: an attached page's words ("HTML, 1.2 KB").
  if (artifact.type === 'html') return `HTML, ${formatBytes(artifact.size)}`;
  if (artifact.type === 'guide') {
    const { guide } = artifact;
    return `${guide.walkthrough ? 'Walkthrough' : 'Guided review'}, ${plural(guide.sections, 'section')}, ${plural(guide.files, 'file')}`;
  }
  const { attachment } = artifact;
  if (readInboxAttachmentKind(attachment.kind) === 'image') {
    const kind = inboxAttachmentKindLabel(attachment.kind, attachment.name, attachment.media_type);
    const size = formatBytes(attachment.current?.size ?? attachment.size);
    return attachment.width && attachment.height ? `${kind}, ${attachment.width} × ${attachment.height}, ${size}` : `${kind}, ${size}`;
  }
  return sizeLine(attachment);
}

/** A file that is not what was sent any more, in a tile's short words, or null. */
export function artifactChanged(attachment: InboxAttachmentState): { short: string; long: string } | null {
  if (attachment.kind === 'plannotator-diagram') return null;
  if (attachment.unavailable) {
    return attachment.unavailable.code === 'attachment_missing'
      ? { short: 'No longer on disk', long: 'no longer on disk, the sent version opens' }
      : { short: 'Changed type', long: 'changed type, the sent version opens' };
  }
  if (attachment.changed_since_sent && attachment.current) {
    return attachment.captured === 'on_open'
      ? { short: 'Changed since opened', long: 'changed since you first opened it' }
      : { short: 'Changed since sent', long: 'changed since it was sent' };
  }
  return null;
}

/**
 * A tile's accessible name: everything the tile shows, in one sentence.
 * "checkout-after.png, PNG image, 1280 × 800, 38.4 KB, from Claude Code at
 * 11:05 AM, shown in the message text, 1 comment".
 */
export function artifactLabel(artifact: Artifact, comments: number): string {
  const from = `from ${artifact.fromPerson ? 'you' : artifact.sender} at ${artifact.sentAt}`;
  if (artifact.type === 'html') return [htmlArtifactName(artifact), artifactDetail(artifact), from, 'shown in the message text'].join(', ');
  if (artifact.type === 'guide') {
    const { guide } = artifact;
    if (guide.walkthrough) return `Walkthrough: ${guide.title}, ${plural(guide.sections, 'section')}, ${plural(guide.files, 'file')}, ${from}`;
    return `Guided review: ${guide.title}, ${plural(guide.sections, 'section')}, ${plural(guide.files, 'file')}, ${formatCount(guide.additions)} lines added, ${formatCount(guide.deletions)} removed, ${from}`;
  }
  const { attachment } = artifact;
  const download = opensInWindow(attachment) ? '' : 'Download ';
  const changed = artifactChanged(attachment);
  return [
    `${download}${attachment.name}`,
    artifactDetail(artifact),
    from,
    artifact.inline ? 'shown in the message text' : null,
    changed ? changed.long : null,
    comments > 0 ? plural(comments, 'comment') : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Cards are windowed. Video metadata can still cost the whole file: only attach
 * a source once the preview is visible and the person has stopped scrolling. */
export function ArtifactVideo({ id, src, onError }: { id?: string; src: string; onError: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [load, setLoad] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || load) return;
    if (typeof IntersectionObserver === 'undefined') {
      setLoad(true);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const view = el.closest('.ib-artbody, .ib-wall');
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setLoad(true), 160);
    };
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      view?.removeEventListener('scroll', wait);
      if (entry?.isIntersecting) {
        view?.addEventListener('scroll', wait, { passive: true });
        wait();
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      view?.removeEventListener('scroll', wait);
    };
  }, [load]);
  return <video {...(id ? smallMedia(id) : {})} ref={ref} src={load ? src + '#t=0.001' : undefined} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" onError={onError} />;
}

/** Text previews are read up to this size; a larger file keeps its typed face. */
const PREVIEW_MAX_BYTES = 256 * 1024;
/** How many text previews the window keeps (the newest used; at most 256 KB each). */
const PREVIEW_CACHE_MAX = 48;
/** Reads kept by file version: the grid opens, closes and scrolls back without reading again. */
const previewCache = new Map<string, Promise<{ text: string; html: string | null }>>();

export function previewOf(source: InboxFileSource, attachment: InboxAttachmentState): Promise<{ text: string; html: string | null }> {
  const version = readableVersion(attachment);
  const key = `${attachment.id}:${version}:${version === 'current' ? (attachment.current?.sha256 ?? '') : attachment.sent_sha256}`;
  let cached = previewCache.get(key);
  if (cached) {
    // The most recently used stays: move it to the end.
    previewCache.delete(key);
    previewCache.set(key, cached);
    return cached;
  }
  cached = source.view(attachment, version).then((view) => ({ text: view.text, html: view.html ?? null }));
  // A failed read is not kept: the next time the grid shows it, it reads again.
  cached.catch(() => previewCache.delete(key));
  previewCache.set(key, cached);
  while (previewCache.size > PREVIEW_CACHE_MAX) previewCache.delete(previewCache.keys().next().value!);
  return cached;
}

/** A short type mark ("SQL", "MD", "PDF"): the extension, else the kind. */
export function typeMark(attachment: Pick<InboxAttachmentState, 'name' | 'kind'>): string {
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(attachment.name)?.[1];
  return (ext ?? readInboxAttachmentKind(attachment.kind)).toUpperCase().slice(0, 5);
}

export { typedIcon };

/** The first lines of a text file, as a document's face reads them: headings bold, nothing rendered. */
function TextLines({ text, code }: { text: string; code: boolean }) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).slice(0, 14).map((line) => (line.length > 160 ? `${line.slice(0, 160)}…` : line));
  if (code) return <code className="ib-art-code">{lines.join('\n')}</code>;
  return (
    <span className="ib-art-page">
      {lines
        .filter((line, i) => line.trim() !== '' || i === 0)
        .map((line, i) => {
          const heading = /^#{1,6}\s+(.*)$/.exec(line);
          return heading ? (
            <b key={i} dir="auto">
              {heading[1]}
            </b>
          ) : (
            <i key={i} dir="auto">
              {line.replace(/^\s*[-*+]\s+/, '· ')}
            </i>
          );
        })}
    </span>
  );
}

/** An HTML page drawn small: its own markup in a frame that runs no script and takes no pointer or focus. */
export function PageFrame({ html }: { html: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(0.2);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const width = el.getBoundingClientRect().width;
      if (width > 0) setScale(width / PAGE_WIDTH);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={box} className="ib-art-frame" aria-hidden="true" inert>
      <iframe title="" srcDoc={html} sandbox="" tabIndex={-1} loading="lazy" style={{ transform: `scale(${scale})` }} />
    </span>
  );
}
const PAGE_WIDTH = 1024;

/** The face of a file: what it is, at a glance. Also the Artifacts wall's (ArtifactsWall.tsx). */
function FileFace({ artifact }: { artifact: FileArtifact }) {
  const { attachment } = artifact;
  const size = useGridSize();
  const source = useInboxFileSource();
  const kind = readInboxAttachmentKind(attachment.kind);
  const version = readableVersion(attachment);
  const [preview, setPreview] = useState<{ text: string; html: string | null } | null>(null);
  const media = useShownMedia(attachment.id, attachment.id);
  const wantsText = kind === 'markdown' || kind === 'text' || kind === 'code' || kind === 'html' || kind === 'mermaid' || kind === 'graphviz';
  const small = (attachment.current?.size ?? attachment.size) <= PREVIEW_MAX_BYTES;
  useEffect(() => {
    if (!wantsText || !small || attachment.unavailable?.code === 'attachment_changed_type') return;
    let cancelled = false;
    previewOf(source, attachment).then(
      (next) => !cancelled && setPreview(next),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [wantsText, small, attachment, source]);
  const typed = (
    <span className="ib-art-typed">
      <Icon name={typedIcon(kind, attachment.name)} size={26} />
      <span>{typeMark(attachment)}</span>
    </span>
  );
  if (kind === 'image') {
    return (
      <span className="ib-art-prev ib-art-f-img" data-face="image">
        {!media.failed ? <img key={media.key} {...smallMedia(attachment.id)} src={artifactImageUrl(source.imageUrl(attachment, version), attachment.width, size, attachment.id)} alt="" loading="lazy" decoding="async" draggable={false} onError={media.onError} /> : typed}
      </span>
    );
  }
  if (kind === 'video') {
    return (
      <span className="ib-art-prev ib-art-f-img" data-face="video">
        {!media.failed ? (
          <ArtifactVideo key={media.key} id={attachment.id} src={source.videoUrl(attachment, version)} onError={media.onError} />
        ) : (
          typed
        )}
        <span className="ib-art-play" aria-hidden="true">
          <Icon name="play" size={16} />
        </span>
        {attachment.duration_ms ? <span className="ib-art-dur">{formatInboxVideoTime(attachment.duration_ms / 1000)}</span> : null}
      </span>
    );
  }
  if (kind === 'audio') {
    // A recording: its note and type, the play mark, and its length when the header gave one.
    return (
      <span className="ib-art-prev ib-art-f-audio" data-face="audio">
        {typed}
        <span className="ib-art-play" aria-hidden="true">
          <Icon name="play" size={16} />
        </span>
        {attachment.duration_ms ? <span className="ib-art-dur">{formatInboxVideoTime(attachment.duration_ms / 1000)}</span> : null}
      </span>
    );
  }
  if (kind === 'html') {
    return (
      <span className="ib-art-prev ib-art-f-page" data-face="html">
        {preview?.html ? <PageFrame html={preview.html} /> : typed}
        <span className="ib-art-ext">HTML</span>
      </span>
    );
  }
  if (kind === 'mermaid' || kind === 'graphviz') {
    return (
      <span className="ib-art-prev ib-art-f-diagram" data-face="diagram">
        {preview ? <ArtifactDiagramFace kind={kind} source={preview.text} fallback={typed} /> : typed}
        <span className="ib-art-ext">{typeMark(attachment)}</span>
      </span>
    );
  }
  if (kind === 'markdown' || kind === 'text' || kind === 'code') {
    return (
      <span className={`ib-art-prev ${kind === 'code' ? 'ib-art-f-code' : 'ib-art-f-doc'}`} data-face={kind === 'code' ? 'code' : 'text'}>
        {preview ? <TextLines text={preview.text} code={kind === 'code'} /> : typed}
        <span className="ib-art-ext">{typeMark(attachment)}</span>
      </span>
    );
  }
  // A PDF, any other file: a typed face.
  return (
    <span className="ib-art-prev ib-art-f-typed" data-face="typed">
      {typed}
    </span>
  );
}

/**
 * An html block's face: its page drawn small as an attached page's is (`PageFrame`: no script, nothing from the web),
 * only once the tile is near; until then, and on the Wall (no source there), the typed face of an HTML file. A
 * dns-prefetch hint is not covered by the policy, so the page is told first not to prefetch.
 */
const NO_PREFETCH = '<meta http-equiv="x-dns-prefetch-control" content="off">';
export function HtmlBlockFace({ source }: { source: string | null }) {
  return (
    <span className="ib-art-prev ib-art-f-page" data-face="html-block">
      {source !== null ? (
        <PageFrame html={`${NO_PREFETCH}${source}`} />
      ) : (
        <span className="ib-art-typed">
          <Icon name={typedIcon('html')} size={26} />
          <span>HTML</span>
        </span>
      )}
      <span className="ib-art-ext">HTML</span>
    </span>
  );
}

export function GuideFace({ artifact }: { artifact: GuideArtifact }) {
  const { guide } = artifact;
  return (
    <span className="ib-art-prev ib-art-f-guide" data-face="guide">
      <span className="ib-art-g-ic">
        <Icon name="book" size={20} />
      </span>
      <span className="ib-art-g-t">{guide.walkthrough ? 'Walkthrough' : 'Guided review'}</span>
      <span className="ib-art-g-bars" aria-hidden="true">
        <s style={{ width: '72%' }} />
        <s style={{ width: '48%' }} />
        <s style={{ width: '86%' }} />
      </span>
      {!guide.walkthrough && (
        <span className="ib-art-g-n">
          <span className="ib-add">+{formatCount(guide.additions)}</span> <span className="ib-del">-{formatCount(guide.deletions)}</span>
        </span>
      )}
    </span>
  );
}

const Tile = memo(function Tile({
  artifact,
  card,
  threadId,
  comments,
  current,
  openIn,
  onOpen,
  onOpenGuide,
  onOpenHtml,
  onOpenAs,
}: {
  artifact: Artifact;
  /** Its file while an agent works on it (fileLive/fileCard.tsx); absent on what is not a file. */
  card?: FileCard;
  /** The thread: its cards can be pinned. Absent (the tour): no pin. */
  threadId?: string;
  comments: number;
  current: boolean;
  openIn?: OpenInSurface;
  onOpen: (artifact: FileArtifact) => void;
  onOpenGuide: (artifact: GuideArtifact) => void;
  onOpenHtml: (artifact: HtmlArtifact) => void;
  onOpenAs?: (artifact: FileArtifact, view: 'full' | 'side') => void;
}) {
  const source = useInboxFileSource();
  const [showTips, setShowTips] = useState(false);
  const key = artifactKey(artifact);
  const label = artifactLabel(artifact, comments);
  const changed = artifact.type === 'file' ? artifactChanged(artifact.attachment) : null;
  const downloads = artifact.type === 'file' && !opensInWindow(artifact.attachment);
  const name = artifact.type === 'file' ? artifact.attachment.name : artifact.type === 'html' ? htmlArtifactName(artifact) : artifact.guide.title;
  const inText = (artifact.type === 'file' && artifact.inline) || artifact.type === 'html';
  const body = (
    <>
      <span className="ib-art-stage" ref={card?.box} data-video={artifact.type === 'file' && isInboxTimedKind(artifact.attachment.kind) ? '' : undefined}>
        {artifact.type === 'file' ? <FileFace artifact={artifact} /> : artifact.type === 'html' ? <HtmlBlockFace source={artifact.source} /> : <GuideFace artifact={artifact} />}
        {changed && <span className="ib-art-chg">{changed.short}</span>}
        {comments > 0 && (
          <span className="ib-art-cmt">
            <Icon name="comment" size={12} />
            {formatCount(comments)}
          </span>
        )}
      </span>
      <span className="ib-art-cap" onPointerEnter={() => setShowTips(true)}>
        <TooltipArmed.Provider value={showTips}>
          {artifact.type === 'file' ? (
            <FileName name={name} className="ib-art-nm" />
          ) : (
            <Tip content={name} cut>
              <span className="ib-art-nm" dir="auto">
                {name}
              </span>
            </Tip>
          )}
          <Tip content={artifactDetail(artifact)} cut>
            <span className="ib-art-kd">
              {artifactDetail(artifact)}
              {card && <CardWords card={card} own={artifactDetail(artifact)} />}
            </span>
          </Tip>
          <span className="ib-art-from">
            {artifact.fromPerson ? (
              <span className="ib-mk">
                <Icon name="reply" />
              </span>
            ) : (
              <HostMark host={artifact.host} agent={artifact.session} />
            )}
            <Tip content={fullTime(artifact.at)}>
              <span className="ib-art-when">
                <span className="ib-art-who">{artifact.sender} · </span>
                {artifact.sentAt}
                {inText ? ' · in text' : ''}
              </span>
            </Tip>
            {downloads && (
              <span className="ib-art-dl" aria-hidden="true">
                <Icon name="download" size={13} />
              </span>
            )}
          </span>
        </TooltipArmed.Provider>
        {card && <CardDots card={card} />}
      </span>
      {card && <CardBuild card={card} />}
    </>
  );
  const common = {
    className: `ib-art-tile${current ? ' ib-art-current' : ''}`,
    'aria-label': label,
    'aria-current': current ? ('true' as const) : undefined,
    'data-artifact-tile': key,
  };
  let tile: React.ReactElement;
  if (artifact.type === 'guide') {
    tile = (
      <button type="button" {...common} onClick={() => onOpenGuide(artifact)} data-artifact-kind="guide">
        {body}
      </button>
    );
  } else if (artifact.type === 'html') {
    // Not a file: the block's own page, big, with its own tools (htmlArtifactOpen.ts).
    tile = (
      <button type="button" {...common} onClick={() => onOpenHtml(artifact)} data-artifact-kind="html-block">
        {body}
      </button>
    );
  } else if (downloads) {
    tile = (
      <a {...common} href={source.downloadUrl(artifact.attachment, readableVersion(artifact.attachment))} download={artifact.attachment.name} data-artifact-kind={readInboxAttachmentKind(artifact.attachment.kind)}>
        {body}
      </a>
    );
  } else {
    tile = (
      <button type="button" {...common} onClick={() => onOpen(artifact)} data-artifact-kind={readInboxAttachmentKind(artifact.attachment.kind)}>
        {body}
      </button>
    );
  }
  if (artifact.type !== 'file') {
    return (
      <div className="ib-art-w">
        {tile}
        {threadId && <ArtifactPinButton threadId={threadId} artifactKey={key} name={name} surface="card" />}
      </div>
    );
  }
  return (
    <TileMenu
      deferMenu
      attachment={artifact.attachment}
      surface={openIn}
      onOpenAs={onOpenAs && !downloads ? (view) => onOpenAs(artifact, view) : undefined}
      pin={threadId ? { threadId, key } : undefined}
      render={(more, status) => (
        <div className={`ib-art-w${more ? ' ib-art-w-more' : ''}`}>
          {tile}
          {threadId && <ArtifactPinButton threadId={threadId} artifactKey={key} name={name} surface="card" />}
          <ReuseButton file={artifact.attachment} surface="card" />
          {more}
          {status}
        </div>
      )}
    />
  );
});

export interface ArtifactsViewProps {
  focusTile?: React.Ref<(key: string) => void>;
  /** The thread, for its pins. Absent (the tour's grid): no pins, no Pinned group. */
  threadId?: string;
  /** The thread's artifacts in thread order (artifacts.ts), or null while the thread's files load. */
  artifacts: readonly Artifact[] | null;
  /** Annotations waiting for a Send, by file path: a tile's comment count. */
  annotationCounts: ReadonlyMap<string, number>;
  /** The file open beside the thread: its tile is ringed (`aria-current`). */
  openId: string | null;
  onOpen: (artifact: FileArtifact) => void;
  onOpenGuide: (artifact: GuideArtifact) => void;
  /** An html block's tile. Absent: its thread draws the block big (htmlArtifactOpen.ts). */
  onOpenHtml?: (artifact: HtmlArtifact) => void;
  /** A tile's ⋯ "Open side by side" / "Open full screen" (absent on a phone or a stacked window). */
  onOpenAs?: (artifact: FileArtifact, view: 'full' | 'side') => void;
  openIn?: OpenInSurface;
  /** A phone: a tile has no "Open in". */
  phone?: boolean;
  /** Pictures and films open large first; absent: straight in the file viewer. */
  media?: MediaHost;
}

/** The grid itself, with its heading ("Artifacts") as the region's name and the focus target when it opens. */
export const ArtifactsView = forwardRef<HTMLHeadingElement, ArtifactsViewProps>(function ArtifactsView(
  { threadId, artifacts, annotationCounts, openId, focusTile, onOpen, onOpenGuide, onOpenHtml, onOpenAs, openIn, phone = false, media },
  headingRef,
) {
  const openHtml = onOpenHtml ?? ((artifact: HtmlArtifact) => threadId !== undefined && openHtmlArtifact(threadId, artifact.key));
  // Key artifacts after the pinned ones, archived ones last; trashed and removed ones only in Trash.
  const marks = useThreadMarks(threadId ?? null);
  const markOf = (artifact: Artifact) => markOfFile(marks, artifactKey(artifact));
  const all = useMemo(() => artifacts ? artifactsNewestFirst(artifacts) : [], [artifacts]);
  const ordered = all.filter((artifact) => !markOf(artifact)?.trashed_at && !markOf(artifact)?.removed_at);
  const count = ordered.length;
  // The thread's pinned artifacts first, the newest pin first; the rest in the grid's own order.
  const { pins } = useArtifactPins();
  const pinnedKeys = threadId ? threadPinnedKeys(pins, threadId) : [];
  const byKey = new Map(pinnedKeys.length ? ordered.map((artifact) => [artifactKey(artifact), artifact] as const) : []);
  const pinned = pinnedKeys.map((key) => byKey.get(key)).filter((artifact): artifact is Artifact => !!artifact);
  const pinnedSet = new Set(pinned);
  const unpinned = pinned.length > 0 ? ordered.filter((artifact) => !pinnedSet.has(artifact)) : ordered;
  const keyed = unpinned.filter((artifact) => markOf(artifact)?.key_set && !markOf(artifact)?.archived);
  const archivedOnes = unpinned.filter((artifact) => markOf(artifact)?.archived);
  const rest = unpinned.filter((artifact) => !keyed.includes(artifact) && !archivedOnes.includes(artifact));
  const [archivedOpen, setArchivedOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const pinsGrid = useRef<ArtifactGridHandle>(null);
  const restGrid = useRef<ArtifactGridHandle>(null);
  const focusAt = (index: number) => {
    if (index < 0 || index >= count) return;
    if (index < pinned.length) pinsGrid.current?.focus(index);
    else restGrid.current?.focus(index - pinned.length);
  };
  useImperativeHandle(focusTile, () => key => {
    const pin = pinned.findIndex(item => artifactKey(item) === key);
    if (pin >= 0) pinsGrid.current?.focus(pin);
    else restGrid.current?.focus(rest.findIndex(item => artifactKey(item) === key));
  });
  const isCurrent = (artifact: Artifact) => openId !== null && artifact.type === 'file' && (artifact.attachment.id === openId || artifact.alsoIds.includes(openId));
  // Arrow keys between the tiles (approval "inbox-keyboard-keys-2026-11-07", item 1; gridMove.ts), while a tile has
  // focus: ← → the tile before or after, ↑ ↓ the one above or below, Home End the first or last. Enter opens. From the
  // heading (where Shift+O lands), ↓ → Home go into the grid at its first tile and End at its last.
  const HEADING_ID = 'ib-art-h';
  const fromHeading = (event: KeyboardEvent) => event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End';
  const tileKey = {
    when: (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || modalOpen() || !isGridKey(event.key)) return false;
      const target = keyTarget(event);
      if (!target || !section.current?.contains(target)) return false;
      if (target.id === HEADING_ID) return fromHeading(event) && !!section.current.querySelector('[data-artifact-tile]');
      return target.matches('[data-artifact-tile]');
    },
    handle: (event: KeyboardEvent) => {
      const target = keyTarget(event);
      if (event.key === 'End') return focusAt(count - 1);
      if (target?.id === HEADING_ID || event.key === 'Home') return focusAt(0);
      const cell = target?.closest('li');
      const pin = !!cell?.closest('.ib-art-pinned');
      const index = Number(cell?.getAttribute('aria-posinset')) - 1;
      const offset = pin ? 0 : pinned.length;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') return focusAt(offset + index + (event.key === 'ArrowRight' ? 1 : -1));
      const columns = (pin ? pinsGrid : restGrid).current?.columns();
      if (columns) {
        const down = event.key === 'ArrowDown';
        const length = pin ? pinned.length : rest.length;
        const row = Math.floor(index / columns) + (down ? 1 : -1);
        if (row >= 0 && row * columns < length) return focusAt(offset + Math.min(length - 1, row * columns + index % columns));
        // Across different column widths use the nearest horizontal centre.
        const other = (pin ? restGrid : pinsGrid).current?.columns();
        if (!other || down !== pin) return;
        const column = Math.floor((index % columns + 0.5) * other / columns);
        return focusAt(pin ? pinned.length + Math.min(column, rest.length - 1) : Math.min(pinned.length - 1, Math.floor((pinned.length - 1) / other) * other + column));
      }
      // An unwindowed grid (no ResizeObserver) uses the tiles' own boxes.
      const tiles = [...(section.current?.querySelectorAll<HTMLElement>('[data-artifact-tile]') ?? [])];
      const from = tiles.indexOf(target as HTMLElement);
      const to = gridStep(tiles.map((tile) => tile.getBoundingClientRect()), from, event.key as GridKey);
      const next = to === null ? null : tiles[to];
      next?.focus({ preventScroll: true });
      next?.scrollIntoView?.({ block: 'nearest' });
    },
  };
  useShortcutScope({ scope: inboxArtifactsShortcuts, handlers: { move: tileKey, ends: tileKey } });
  const inOrder = [...pinned, ...keyed, ...rest, ...archivedOnes].filter((artifact): artifact is FileArtifact => artifact.type === 'file');
  const lightbox = useMediaLightbox(inOrder.map((artifact) => artifact.attachment), media, (file) => {
    const artifact = inOrder.find((one) => one.attachment.id === file.id);
    if (artifact) onOpen(artifact);
  });
  const gridSize = useGridSize(), mini = gridSize === 'mini', source = useInboxFileSource();
  const followed = useMemo(() => newestCards((artifacts ?? []).flatMap((each) => (each.type === 'file' ? [each.attachment] : []))), [artifacts]);
  const tileOf = (artifact: Artifact, defer: boolean) => {
    const current = isCurrent(artifact);
    const comments = artifact.type === 'file' ? (annotationCounts.get(artifact.attachment.path) ?? 0) : 0;
    if (mini) {
      const file = artifact.type === 'file' ? artifact.attachment : null;
      const name = artifact.type === 'file' ? artifact.attachment.name : artifact.type === 'html' ? htmlArtifactName(artifact) : artifact.guide.title;
      return <MiniArtifact id={artifactKey(artifact)} threadId={threadId} name={name} current={current} file={file} defer={defer}
        label={defer ? name : artifactLabel(artifact, comments)} download={!!file && !opensInWindow(file)} openIn={phone ? undefined : openIn}
        onOpen={() => artifact.type === 'file' ? lightbox.open(artifact.attachment) : artifact.type === 'guide' ? onOpenGuide(artifact) : openHtml(artifact)}
        onOpenAs={artifact.type === 'file' && onOpenAs ? view => onOpenAs(artifact, view) : undefined} />;
    }
    const tile = (shown: Artifact, card?: FileCard) => (
      <Tile
        key={artifactKey(shown)}
        artifact={shown}
        card={card}
        threadId={threadId}
        comments={comments}
        current={current}
        openIn={phone ? undefined : openIn}
        onOpen={(one) => lightbox.open(one.attachment)}
        onOpenGuide={onOpenGuide}
        onOpenHtml={openHtml}
        onOpenAs={onOpenAs}
      />
    );
    if (artifact.type !== 'file') return tile(artifact);
    return (
      <FileCardLive key={artifactKey(artifact)} sent={artifact.attachment} on={followed.has(artifact.attachment.id)} picture={(file) => artifactImageUrl(source.imageUrl(file, readableVersion(file)), file.width, gridSize, file.id)}>
        {(card) => tile(card.attachment === artifact.attachment ? artifact : { ...artifact, attachment: card.attachment }, card)}
      </FileCardLive>
    );
  };
  const grid = (items: Artifact[], pins: boolean) => (
    <ArtifactGrid ref={pins ? pinsGrid : restGrid} kind={pins ? 'pinned' : 'thread'} items={items} keyOf={artifactKey} render={tileOf}
      label={plural(items.length, pins ? 'pinned artifact' : 'artifact')} current={openId === null ? -1 : items.findIndex(isCurrent)} />
  );
  const content = (
    <section ref={section} className="ib-art" aria-labelledby="ib-art-h" data-artifacts-view="">
      {/* For a screen reader and for focus: the view's switch is what the eye reads. */}
      <h2 id="ib-art-h" ref={headingRef} className="ib-sr" tabIndex={-1}>
        Artifacts
      </h2>
      {artifacts === null ? (
        <p className="ib-art-load" aria-busy="true">
          Loading the artifacts…
        </p>
      ) : count === 0 ? (
        <div className="ib-art-empty" data-artifacts-empty="">
          <span className="ib-art-empty-ic">
            <Icon name="artifacts" size={28} />
          </span>
          <b>No artifacts in this thread yet</b>
          <span>Files, images and guided reviews an agent sends, and files you paste into a reply, show here.</span>
        </div>
      ) : pinned.length === 0 && keyed.length === 0 && archivedOnes.length === 0 ? (
        grid(ordered, false)
      ) : (
        <>
          {pinned.length > 0 && (
            <div className="ib-art-part" data-artifacts-group="pinned">
              <h3 className="ib-art-gh" data-look={ARTIFACT_PIN_LOOK}>
                <Icon name="pin" size={13} />
                Pinned
                <span className="ib-art-gh-n">{formatCount(pinned.length)}</span>
              </h3>
              {grid(pinned, true)}
            </div>
          )}
          {keyed.length > 0 && (
            <div className="ib-art-part" data-artifacts-group="key">
              <h3 className="ib-art-gh">Key artifacts</h3>
              <ArtifactGrid kind="thread" items={keyed} keyOf={artifactKey} render={tileOf} label={plural(keyed.length, 'key artifact')} current={-1} />
            </div>
          )}
          {rest.length > 0 && (
            <div className="ib-art-part" data-artifacts-group="rest">
              <h3 className="ib-art-gh">Everything else</h3>
              {grid(rest, false)}
            </div>
          )}
          {archivedOnes.length > 0 && (
            <div className="ib-art-part" data-artifacts-group="archived">
              <button type="button" className="ib-wall-line" aria-expanded={archivedOpen} onClick={() => setArchivedOpen(!archivedOpen)}>
                <span>Archived</span>
                <Icon name={archivedOpen ? 'chevD' : 'chevR'} size={14} />
              </button>
              {archivedOpen && <ArtifactGrid kind="thread" items={archivedOnes} keyOf={artifactKey} render={tileOf} label={plural(archivedOnes.length, 'artifact')} current={-1} />}
            </div>
          )}
        </>
      )}
      {lightbox.view}
    </section>
  );
  return <MiniMenus enabled={mini}>{content}</MiniMenus>;
});
