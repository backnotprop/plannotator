import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatInboxVideoStretch, inboxVideoMarkWords } from '@plannotator/core/inbox-attachments';
import { imageRegionFileName, imageRegionLocationLines, imageRegionTitle, isImagePin, parseImageRegion, type ImageRegion } from '@plannotator/core/image-region';
import { AnnotationType, type Annotation, type ImageAttachment } from '../types';
import type { MentionSource } from '../utils/mentions';
import { getIdentity } from '../utils/identity';
import { THUMBS_UP_LABEL } from '../utils/quickLabels';
import { hashDraftScope } from '../utils/draftScopeHash';
import { moveCommentBoxDraft } from '../utils/commentDraftStore';
import { keepMediaBoxPlace, mediaBoxPlace, type MediaBoxPlace } from '../utils/commentDraftShelf';
import { AnnotationPanel } from './AnnotationPanel';
import { CommentPopover, hasCommentDraft, type CommentAskAIHandler } from './CommentPopover';
import { LazyLoadNotice } from './LazyBlockBoundary';
import { ImagePeek, type ImagePeekHandle, type ImagePeekRow } from './ImagePeek';
import { ImageCommentTools, RegionBoxLayer, regionOf, type RegionBoxItem } from './ImageRegions';
import { FADES, MenuRow, MoreMenu, PILL, PILL_PRESS, round, ViewerIcon, Waiting } from './media-viewer/chrome';
import { useFilmComments, useFilmStage, type LightboxMoment } from './media-viewer/filmComments';
import type { FilmStageHandle } from './media-viewer/FilmStage';
import { keepTab } from './media-viewer/keepTab';
import { growFrom } from './media-viewer/openMotion';
import { SentComments, type SentComment } from './media-viewer/SentComments';
import { ImageZoomStage, type ImageZoomStageHandle, type WheelHintGate, type ZoomDraw, type ZoomMode } from './ImageZoomStage';
import { aroundPin, canPanToward, imageFitAxis, type NaturalBox, type ZoomSize, type ZoomViewport } from './imageZoom';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSwipeStep } from '../hooks/useSwipeStep';
import type { LightboxAction, LightboxFilm, LightboxImage } from './lightboxImages';
import { FilmIcon } from './video-timeline/icons';

export { collectDocumentImages, type LightboxImage } from './lightboxImages';

/**
 * Comments on part of an image (#2100, approval "image-region-comments",
 * variant C). Given, the viewer shows one Comment tool, and the count of the
 * comments there are, for each image that takes them (one with a `writtenSrc`
 * and `blockId`): with the tool on a click pins its spot and a drag draws a
 * box, the comment box opens beside it, Save adds an ordinary COMMENT carrying
 * `imageRegion`, and the count opens a drawer of the image's comments (a card
 * zooms to its place). Absent: the viewer is unchanged.
 */
export interface LightboxRegionComments {
  /** The document's annotations; the viewer shows the ones carrying `imageRegion`. */
  annotations: readonly Annotation[];
  /** Whether new boxes may be drawn (false on a read-only document: boxes and the drawer only). */
  canCreate: boolean;
  /** The host keeps it from here on, a failed save's too. */
  onAdd: (annotation: Annotation) => void;
  /** A comment at a moment of a film (an image with `film`). Additive: absent, films take none. */
  onAddMoment?: (moment: LightboxMoment) => void;
  onDelete?: (id: string) => void;
  onEdit?: (id: string, updates: Partial<Annotation>) => void;
  /** Open on this comment: its image, zoomed to its box, its card selected (a card picked in the document's panel). */
  focusId?: string | null;
  /** Ask AI from the comment box (the viewer closes once a question is taken, as the diagram popout does). */
  onAskAI?: CommentAskAIHandler;
  mentionSource?: MentionSource;
  /** Comments on a whole image (by its `writtenSrc`), listed and counted with those on its parts. Additive: absent, none. */
  wholeImage?: (writtenSrc: string) => readonly Annotation[];
  /** Whether this image (by its `writtenSrc`) takes new ones now. A box already open stays. Additive: absent, all do. */
  takes?: (writtenSrc: string) => boolean;
  /** The comments on it a reply already carried, in the version shown: quiet pins, read only. Additive: absent, none. */
  sent?: (writtenSrc: string) => readonly SentComment[];
  /** A line under the image about the comments (one waiting for another computer, or not saved). Additive: absent, none. */
  notice?: React.ReactNode;
  /** The host's foot under a comment's card in the drawer. Additive: absent, none. */
  cardFoot?: (id: string) => React.ReactNode;
}

/** The image a region draft is kept for: the host's own name for it, its src as written, or a hash of a data URL (which can be megabytes long). */
function imageRegionDraftScope({ draftScope, writtenSrc = '' }: LightboxImage): string {
  if (draftScope) return draftScope;
  return writtenSrc.startsWith('data:') ? `data:${hashDraftScope(writtenSrc)}` : writtenSrc;
}

/** The unsent words' key: a box keeps its own; the pins of an image share one, so they come back at the next pin wherever it lands. */
function regionDraftKey(scope: string, box: NaturalBox): string {
  return `${scope}:${isImagePin(box) ? 'pin' : `${box.x},${box.y},${box.w},${box.h}`}`;
}

/** Where the box open on an image or a film stands (`mediaBoxPlace`), and what a film's own draft is kept under. */
const boxScope = (image: LightboxImage) => `${image.film ? 'film-comment' : 'image-region'}:${imageRegionDraftScope(image)}`;

/** A film's picture for the list, from what is drawn already: the small one on the page, the open one, a frame of its strip. */
function filmThumb(film: LightboxFilm, open: HTMLVideoElement | null, held: HTMLCanvasElement | null): string | null {
  const small = film.from?.() ?? null;
  for (const from of [small, open, held]) {
    if (!(from instanceof HTMLVideoElement || from instanceof HTMLCanvasElement)) continue;
    const [width, height] = from instanceof HTMLVideoElement ? [from.readyState >= 2 ? from.videoWidth : 0, from.videoHeight] : [from.width, from.height];
    if (!width || !height) continue;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(320, width);
      canvas.height = Math.max(1, Math.round((canvas.width * height) / width));
      const context = canvas.getContext('2d');
      context?.drawImage(from, 0, 0, canvas.width, canvas.height);
      // Some of Safari's builds draw nothing of a film that is out of sight.
      if (context?.getImageData(0, 0, 1, 1).data[3]) return canvas.toDataURL('image/jpeg', 0.8);
    } catch {
      // Another origin's film gives no picture.
    }
  }
  return null;
}

/** What stands for a film with no picture: its type. */
const filmTile = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'video').toUpperCase();

function newRegionAnnotationId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTextField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}

/** Copy, cut, paste or select all in a text field: VS Code's panel has none of its own and does them from a listener on the window (apps/vscode-extension/src/cookie-proxy.ts). */
function isFieldClipboardKey({ key, metaKey, ctrlKey, altKey, shiftKey, target }: React.KeyboardEvent): boolean {
  return (metaKey || ctrlKey) && !altKey && !shiftKey && ['c', 'x', 'v', 'a'].includes(key.toLowerCase()) && isTextField(target);
}

/**
 * A last segment that is a content hash rather than a file name: `shot@3f9c…`
 * (a name, "@" and 16+ hex characters) or the hex run alone (with at least one
 * letter, so a long run of digits such as a timestamp still counts as a name),
 * either with an optional extension.
 */
const HASHED_SEGMENT = /^(?:[^@]*@[0-9a-f]{16,}|(?=[0-9]*[a-f])[0-9a-f]{16,})(?:\.[a-z0-9]{1,8})?$/i;

/** The plain file name a src as written names (`a.png` for `shots/a.png?v=2`), or '' when it names none. */
function writtenFileName(writtenSrc: string | undefined): string {
  const written = writtenSrc?.trim();
  if (!written || /^(?:data|blob):/i.test(written)) return '';
  // Only the path counts: `https://host/` names no file (not "host").
  const path = written.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  const name = imageRegionFileName(path).trim();
  // imageRegionFileName returns its input when it finds no segment ('/', '?x').
  return name && !/[\\/?#]/.test(name) ? name : '';
}

/**
 * What the viewer calls an image: its `name` when the host gave one, else the
 * file name its src AS WRITTEN names (`writtenSrc`, so a host that serves
 * pictures at content-hashed addresses still shows `a.png`), else the file
 * name the loaded src names (the `path` a host route carries,
 * `/api/image?path=…`, else the URL's last segment; a hashed segment yields to
 * the alt text when there is one), else the alt text.
 */
export function lightboxImageName(image: Pick<LightboxImage, 'src' | 'alt' | 'name' | 'writtenSrc'>): string {
  if (image.name) return image.name;
  const written = writtenFileName(image.writtenSrc);
  if (written) return written;
  try {
    const base = typeof window !== 'undefined' && /^https?:/.test(window.location.href) ? window.location.href : 'http://localhost/';
    const url = new URL(image.src, base);
    const named = url.searchParams.get('path') ?? (url.protocol === 'data:' || url.protocol === 'blob:' ? '' : url.pathname);
    const last = named.split(/[\\/]/).filter(Boolean).pop();
    if (last) {
      const decoded = decodeURIComponent(last);
      if (!(image.alt && HASHED_SEGMENT.test(decoded))) return decoded;
    }
  } catch {
    // Not a URL: fall back to the alt text.
  }
  return image.alt || 'Image';
}

const NO_ANNOTATIONS: readonly Annotation[] = [];
const NO_SENT: readonly SentComment[] = [];
const NO_ACTIONS: readonly LightboxAction[] = [];

/** Each image's own name in the list: the same picture twice is two. */
function keysOf(list: readonly LightboxImage[]): string[] {
  const times = new Map<string, number>();
  return list.map((image) => {
    const key = image.id ?? image.writtenSrc ?? image.src;
    const n = times.get(key) ?? 0;
    times.set(key, n + 1);
    return n ? `${key} ${n}` : key;
  });
}

/** The place an image that left the list had in it: after the nearest one before it that is still there. */
function gapOf(before: readonly string[], keys: readonly string[]): number {
  for (let i = before.length - 1; i >= 0; i--) {
    const at = keys.indexOf(before[i]!);
    if (at >= 0) return at + 1;
  }
  return 0;
}

/** The box inside a picture of another size, itself when it is in it. */
function boxWithin(box: NaturalBox, { width, height }: ZoomSize): NaturalBox {
  if (box.x + box.w <= width && box.y + box.h <= height) return box;
  const x = Math.min(box.x, width - 1);
  const y = Math.min(box.y, height - 1);
  return { x, y, w: Math.min(box.w, width - x), h: Math.min(box.h, height - y) };
}

const sameMedia = (a: LightboxImage, b: LightboxImage) => a.src === b.src && a.film?.key === b.film?.key && a.writtenSrc === b.writtenSrc;

/**
 * The one large viewer of a picture or a film (docs/agent-guides/guides-and-shared-ui.md, "The media viewer"): one, or
 * a set (`images`) stepped through with ← → and `[` `]`.
 *
 * An image is only ever shown through `<img src>`, so an SVG runs no script and cannot reach the page.
 *
 * It is modal for the keyboard: its keydown listener runs on the CAPTURE phase at the window and stops every key
 * there, so nothing behind it reacts (Escape closes it before the HTML surface's ladder sees it, and Mod+Enter cannot
 * submit a decision behind it). Focus moves to it as it opens, which also pulls focus out of an HTML page's iframe
 * (whose keys the parent would otherwise never see), and goes back to where it was when it closes.
 */
export const ImageLightbox: React.FC<{
  src: string;
  alt: string;
  onClose: () => void;
  /** The document's images in order; with two or more the lightbox steps through them. Additive: absent keeps the single image overlay. */
  images?: readonly LightboxImage[];
  /** Optional document-scoped preference for whole-picture fit, not a stored percentage. */
  wholeFitPreference?: { whole: boolean };
  /** Comments on part of an image (#2100). Additive: absent, no region tools. */
  regions?: LightboxRegionComments;
  /**
   * A touch screen's swipe through `images` (`useSwipeStep`, the Inbox
   * phone viewer's, approval "inbox-image-swipe"): the image follows the
   * finger and steps past a third of the width or on a flick, a zoomed image
   * pans to its edge first, and a drag down at Fit closes. Additive: absent,
   * no swipe.
   */
  swipe?: boolean;
  /** Whether C, [ and ] act now (the host's own setting); absent: they do. */
  singleKeys?: () => boolean;
  /**
   * Which of `images` opens first when more than one of them is `src` (one
   * picture shown for two choices): its place in `images`. Ignored unless that
   * image is `src`. Additive: absent, the first image that is `src` opens.
   */
  at?: number;
  /** A click beside the image closes a set too, as it closes one image. Additive: absent, only one image's. */
  closeBeside?: boolean;
  /**
   * An item nothing may be drawn of any more (its file was trashed or removed): the viewer closes when the one on
   * screen becomes so, once no comment is being written on it. Additive: absent, none does.
   */
  isAway?: (image: LightboxImage) => boolean;
}> = ({ src, alt, onClose, images, regions, swipe, at, closeBeside, singleKeys, isAway, wholeFitPreference }) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // The one open is followed by its key, never its place: the list can change under it. One that leaves the list stays
  // open as it was last seen, between its neighbours.
  const seen = useRef<{ image: LightboxImage; before: string[] } | null>(null);
  const list = images && images.length > 0 && (images.length > 1 || images[0]!.src === src || seen.current) ? images : undefined;
  const keys = useMemo(() => keysOf(list ?? []), [list]);
  const [openKey, setOpenKey] = useState<string | null>(() => {
    if (!list) return null;
    const focus = regions?.focusId ? regions.annotations.find((a) => a.id === regions.focusId) : undefined;
    const focusSrc = focus ? regionOf(focus)?.src : undefined;
    const byFocus = focusSrc ? list.findIndex((i) => i.writtenSrc === focusSrc) : -1;
    const named = at !== undefined && list[at]?.src === src ? at : -1;
    return keys[Math.max(0, byFocus >= 0 ? byFocus : named >= 0 ? named : list.findIndex((i) => i.src === src))]!;
  });
  const found = openKey === null ? -1 : keys.indexOf(openKey);
  const gone = found < 0 && seen.current !== null;
  const index = found >= 0 ? found : gone ? gapOf(seen.current!.before, keys) : 0;
  const following = gone ? index : index + 1;
  const stepping = !!list && (list.length > 1 || gone);
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [scale, setScale] = useState<number | null>(null);
  /** A very tall or very wide picture shown whole, by the zoom control, instead of the way it reads. */
  const [whole, setWhole] = useState(() => wholeFitPreference?.whole ?? false);
  const chooseWhole = (on: boolean) => {
    setWhole(on);
    if (wholeFitPreference) wholeFitPreference.whole = on;
  };
  const [peekOpen, setPeekOpen] = useState(false);
  const [endNote, setEndNote] = useState<string | null>(null);
  const [announced, setAnnounced] = useState('');
  const peekRef = useRef<ImagePeekHandle>(null);
  const stageRef = useRef<ImageZoomStageHandle>(null);
  // The "⌘ + scroll to zoom" hint shows once while the lightbox is open, whichever image a plain wheel first scrolls (#2127).
  const wheelHint = useRef<WheelHintGate>({ shown: false }).current;
  const refocusStage = useRef(false);
  const pillRef = useRef<HTMLButtonElement>(null);
  const endTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draft, setDraft] = useState<NaturalBox | null>(null);
  const [pending, setPending] = useState<NaturalBox | null>(null);
  const [moment, setMoment] = useState<Omit<LightboxMoment, 'src' | 'id' | 'text'> | null>(null);
  const hasPending = pending !== null || moment !== null;
  const live: LightboxImage = found >= 0 ? list![found]! : gone ? seen.current!.image : list ? list[0]! : { src, alt, section: null };
  // A comment being written stays on the version it was started on.
  const onStage = useRef(live);
  /** The ones saved here: while one is left its version stays until a step, also when the newer one is heard of only after the save. */
  const [stays, setStays] = useState<readonly string[]>([]);
  const newer = !sameMedia(live, onStage.current);
  const current = (hasPending || stays.length > 0) && newer ? onStage.current : live;
  onStage.current = current;
  if (found >= 0) seen.current = { image: current, before: keys.slice(0, found) };
  const away = !!isAway?.(current);
  const drawnHere = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!away) drawnHere.current = openKey;
    else if (!hasPending && drawnHere.current === openKey) onCloseRef.current();
  }, [away, hasPending, openKey]);
  const name = list ? lightboxImageName(current) : alt || lightboxImageName(current);
  const film = current.film;

  // --- Region comments (#2100) -------------------------------------------
  const phone = useIsMobile();
  const regionsOn = !!regions && !!current.writtenSrc && !!current.blockId && !current.stage;
  const filmId = film ? `${openKey} ${film.key ?? ''} ${film.src}` : null;
  /** The film that can't play here: no moment to comment on. */
  const [unplayable, setUnplayable] = useState<string | null>(null);
  const canDraw = regionsOn && regions!.canCreate && (filmId === null || filmId !== unplayable || hasPending) && (!film || !!regions!.onAddMoment) && (hasPending || regions!.takes?.(current.writtenSrc!) !== false);
  /** The Comment tool: on, a press comments; off, it moves the image. */
  const [commenting, setCommenting] = useState(false);
  const [pendingEl, setPendingEl] = useState<HTMLDivElement | null>(null);
  const { part: filmStage, failed: filmFailed } = useFilmStage(!!film);
  const filmRef = useRef<FilmStageHandle>(null);
  // Taken only while a box waits for its comment, and once per image (not on every zoom or pan).
  const boxKey = useMemo(() => (current.writtenSrc ? boxScope(current) : null), [current.writtenSrc, current.draftScope, !film]); // eslint-disable-line react-hooks/exhaustive-deps
  const [drawerOpen, setDrawerOpen] = useState(() => !!regions?.focusId);
  const [scope, setScope] = useState<'image' | 'all'>('image');
  const [selectedId, setSelectedId] = useState<string | null>(() => regions?.focusId ?? null);
  const [view, setView] = useState<{ view: ZoomViewport; stage: ZoomSize; eased: boolean } | null>(null);
  const [dims, setDims] = useState<ZoomSize | null>(null);
  /** A comment to zoom to once the image it is on has loaded (a card, or `focusId`). */
  const zoomOnLoad = useRef<string | null>(regions?.focusId ?? null);
  const countRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const drawerId = useId();

  const allRegions = useMemo(() => {
    const out: Array<{ ann: Annotation; region: ImageRegion }> = [];
    for (const ann of regions?.annotations ?? []) {
      const region = regionOf(ann);
      if (region) out.push({ ann, region });
    }
    return out.sort((a, b) => a.ann.createdA - b.ann.createdA);
  }, [regions?.annotations]);
  const here = useMemo(
    () => (regionsOn ? allRegions.filter((r) => r.region.src === current.writtenSrc) : []),
    [allRegions, current.writtenSrc, regionsOn],
  );
  // The images of this viewer whose src as written another image of the list shows, for "All" and its crops.
  const writtenToLoaded = useMemo(() => {
    const map = new Map<string, string>();
    for (const image of [...(list ?? []), current]) if (image.writtenSrc && !map.has(image.writtenSrc)) map.set(image.writtenSrc, image.src);
    return map;
  }, [list, current]);
  const wholeImage = regions?.wholeImage;
  const wholeHere = regionsOn && wholeImage ? wholeImage(current.writtenSrc!) : NO_ANNOTATIONS;
  const sentOn = regionsOn ? regions?.sent : undefined;
  const sentHere = useMemo(() => sentOn?.(current.writtenSrc!) ?? NO_SENT, [sentOn, current.writtenSrc]);
  const sentRegions = useMemo(
    () => (sentOn ? [...writtenToLoaded.keys()] : []).flatMap((written) =>
      sentOn!(written).flatMap(({ annotation, when }) => {
        const region = regionOf(annotation);
        return region ? [{ ann: annotation, region: { ...region, src: written }, when }] : [];
      })),
    [sentOn, writtenToLoaded],
  );
  const boxes = useMemo<RegionBoxItem[]>(() => [
    ...sentRegions.filter((r) => r.region.src === current.writtenSrc).map((r) => ({ id: r.ann.id, n: 0, box: r.region.box, text: r.ann.text, sent: r.when })),
    ...here.map((r, i) => ({ id: r.ann.id, n: i + 1, box: r.region.box, text: r.ann.text })),
  ], [here, sentRegions, current.writtenSrc]);
  const placed = useMemo(() => [...allRegions, ...sentRegions], [allRegions, sentRegions]);
  const filmed = useFilmComments(film ? wholeHere : NO_ANNOTATIONS, selectedId, film ? sentHere : NO_SENT);
  const elsewhere = regionsOn && [...writtenToLoaded.keys()].some((written) => written !== current.writtenSrc && (allRegions.some((r) => r.region.src === written) || (wholeImage?.(written).length ?? 0) > 0 || (sentOn?.(written).length ?? 0) > 0));
  const drawerAnnotations = useMemo(() => {
    const parts = (scope === 'image' ? here : allRegions.filter((r) => writtenToLoaded.has(r.region.src))).map((r) => r.ann);
    const wholes = !wholeImage ? [] : scope === 'image' ? wholeHere : [...writtenToLoaded.keys()].flatMap((written) => wholeImage(written));
    return [...wholes, ...parts];
  }, [allRegions, here, scope, wholeHere, wholeImage, writtenToLoaded]);
  const sentListed = useMemo(
    () => (scope === 'image' ? sentHere : [...writtenToLoaded.keys()].flatMap((written) => sentOn?.(written) ?? NO_SENT)),
    [scope, sentHere, sentOn, writtenToLoaded],
  );
  const thumbFor = useMemo(() => (written: string) => writtenToLoaded.get(written) ?? null, [writtenToLoaded]);

  const zoomToComment = (id: string, animate = true) => {
    const hit = placed.find((r) => r.ann.id === id && r.region.src === current.writtenSrc);
    if (hit) stageRef.current?.zoomTo(isImagePin(hit.region.box) ? aroundPin(hit.region.box, { width: hit.region.naturalWidth, height: hit.region.naturalHeight }) : hit.region.box, animate);
  };

  // Once an image has loaded, zoom to the comment that asked for it.
  useEffect(() => {
    if (!dims || !zoomOnLoad.current) return;
    const id = zoomOnLoad.current;
    if (!placed.some((r) => r.ann.id === id && r.region.src === current.writtenSrc)) return;
    zoomOnLoad.current = null;
    zoomToComment(id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dims, placed]);

  // A card picked in the document's panel while the viewer is open.
  const lastFocus = useRef(regions?.focusId ?? null);
  useEffect(() => {
    const focus = regions?.focusId ?? null;
    if (focus === lastFocus.current) return;
    lastFocus.current = focus;
    if (focus) pickComment(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regions?.focusId]);

  /** A card (or a box) was picked: select it, show its image, zoom to its box. */
  const pickComment = (id: string) => {
    const hit = placed.find((r) => r.ann.id === id);
    if (waitingComment()) return;
    setSelectedId(id);
    if (!hit) {
      const at = filmed.timeOf(id);
      if (at !== null) return filmRef.current?.goTo(at);
      // On another film or picture of the set, which it opens; a film goes to its moment once it is here.
      const target = list?.findIndex((i) => i.writtenSrc && i.writtenSrc !== current.writtenSrc && (wholeImage?.(i.writtenSrc).some((a) => a.id === id) || sentOn?.(i.writtenSrc).some((s) => s.annotation.id === id))) ?? -1;
      if (target >= 0) {
        zoomOnLoad.current = id;
        go(target);
      }
      return;
    }
    setPending(null);
    setDraft(null);
    if (hit.region.src === current.writtenSrc) {
      zoomToComment(id);
      return;
    }
    const target = list?.findIndex((i) => i.writtenSrc === hit.region.src) ?? -1;
    if (target < 0) return;
    zoomOnLoad.current = id;
    go(target);
  };

  // A phone: how much of the screen's foot the comment box (and the keyboard under it) takes.
  const [foot, setFoot] = useState(0);
  useLayoutEffect(() => {
    if (!phone || !pendingEl) {
      setFoot(0);
      return;
    }
    const measure = () => {
      const card = document.querySelector<HTMLElement>('[data-comment-popover]');
      const overlay = overlayRef.current;
      if (!card || !overlay) return;
      // Only a box docked at the foot takes room; the full-screen writer covers the image anyway.
      if (!card.hasAttribute('data-docked')) return setFoot(0);
      const { bottom, height } = overlay.getBoundingClientRect();
      // A box as tall as the screen covers the image whatever it does: the image keeps a strip.
      setFoot(Math.round(Math.max(0, Math.min(bottom - card.getBoundingClientRect().top, height - 240))));
    };
    let frame = requestAnimationFrame(function wait() {
      const card = document.querySelector<HTMLElement>('[data-comment-popover]');
      if (!card) {
        frame = requestAnimationFrame(wait);
        return;
      }
      observer?.observe(card);
      measure();
    });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    window.visualViewport?.addEventListener('resize', later);
    window.visualViewport?.addEventListener('scroll', later);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.visualViewport?.removeEventListener('resize', later);
      window.visualViewport?.removeEventListener('scroll', later);
    };
  }, [phone, pendingEl]);
  // A zoomed image keeps its place as that room shrinks: the spot being commented on is brought back into it.
  useEffect(() => {
    if (!foot || !pending || !view) return;
    const at = view.view.y + (pending.y + Math.min(pending.h, 1)) * view.view.scale;
    if (at > view.stage.height - 8) stageRef.current?.follow({ ...view.view, y: view.view.y - (at - view.stage.height / 2) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foot, view?.stage.height]);

  const onDraw = (event: ZoomDraw) => {
    // A box waiting for its comment keeps it: a new drag never throws away
    // words being written (Save, or close the comment box, first). A pin moves,
    // its words with it (one draft an image).
    if (pending && !(isImagePin(pending) && event.phase === 'end' && event.box && isImagePin(event.box))) return;
    if (event.phase === 'move') {
      setSelectedId(null);
      setPending(null);
      setDraft(event.box);
    } else if (event.phase === 'end' && event.box) {
      setDraft(null);
      setSelectedId(null);
      setPending(event.box);
      setAnnounced(isImagePin(event.box) ? 'Pinned. Write the comment.' : `Box drawn, ${event.box.w} by ${event.box.h} pixels. Write the comment.`);
    } else {
      setDraft(null);
    }
  };

  /** Keyboard: Enter with the Comment tool on comments on the part of the image on screen. */
  const boxFromScreen = () => {
    const box = stageRef.current?.visibleBox();
    if (!box) return;
    setSelectedId(null);
    setPending(box);
    setAnnounced(`Commenting on the part of the image on screen, ${box.w} by ${box.h} pixels.`);
  };

  const saveRegion = (text: string, attachments?: ImageAttachment[], mentions?: readonly string[], quick = false) => {
    if (!regions || !pending || !dims || !current.writtenSrc || !current.blockId) return;
    const region = parseImageRegion({
      v: 1,
      src: current.writtenSrc,
      sourceLine: current.line ?? null,
      box: pending,
      naturalWidth: dims.width,
      naturalHeight: dims.height,
    });
    if (!region) return;
    const n = here.length + 1;
    const annotation: Annotation = {
      id: newRegionAnnotationId(),
      blockId: current.blockId,
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text,
      originalText: current.writtenSrc,
      createdA: Date.now(),
      author: getIdentity(),
      ...(attachments && attachments.length > 0 ? { images: attachments } : {}),
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
      ...(quick ? { isQuickLabel: true } : {}),
      imageRegion: region,
    };
    regions.onAdd(annotation);
    setStays([...stays, annotation.id]);
    setPending(null);
    setAnnounced(`Comment ${n} saved.`);
  };

  const saveMoment = (text: string, attachments?: ImageAttachment[], mentions?: readonly string[], quick = false) => {
    if (!moment || !current.writtenSrc) return;
    const id = newRegionAnnotationId();
    regions?.onAddMoment?.({ ...moment, src: current.writtenSrc, id, text, ...(attachments?.length ? { attachments } : {}), ...(mentions?.length ? { mentions } : {}), ...(quick ? { quick } : {}) });
    setStays([...stays, id]);
    setMoment(null);
    setAnnounced(`Comment ${wholeHere.length + 1} saved.`);
  };
  /** The film stops where the comment is; its frame is read there and then. */
  const placeMoment = (at: { time?: number; end?: number | null; mark?: LightboxMoment['mark'] }) => {
    const video = filmRef.current?.video;
    if (!video || !filmStage || !film) return;
    video.pause();
    const time = filmStage.momentOf(at.time ?? video.currentTime);
    // A mark belongs to the frame it was made on.
    const mark = at.mark ?? (moment && moment.time === time ? moment.mark : null);
    const end = at.mark ? (moment?.end != null && moment.end > time ? moment.end : null) : at.end == null ? null : filmStage.momentOf(at.end);
    const same = moment?.time === time && moment.frame;
    const frame = same || filmStage.frameOf(video, film.src, time);
    setSelectedId(null);
    setMoment({ time, end, mark: mark ?? null, frame, endFrame: () => (end === null ? Promise.resolve(null) : filmStage.frameApart(film.src, end)) });
    setAnnounced('Pinned. Write the comment.');
  };

  // The box a closed or reloaded viewer left with words in it comes back where it stood.
  const restoredFor = useRef<string | null>(null);
  const ready = film ? !!filmStage : !!dims;
  useEffect(() => {
    if (!boxKey || !canDraw || !ready || restoredFor.current === boxKey) return;
    restoredFor.current = boxKey;
    const left = mediaBoxPlace(boxKey);
    if (!left || hasPending) return;
    const other = left.version !== undefined && left.version !== current.version;
    if ('box' in left && hasCommentDraft(regionDraftKey(boxKey, left.box))) {
      const box = other ? boxWithin(left.box, dims!) : left.box;
      if (box !== left.box) moveCommentBoxDraft(regionDraftKey(boxKey, left.box), regionDraftKey(boxKey, box));
      setPending(box);
    } else if ('time' in left && hasCommentDraft(boxKey)) {
      const place = (length = Infinity) => {
        const at = { ...left, time: Math.min(left.time, length), end: left.end !== null && left.end <= length ? left.end : null };
        filmRef.current?.goTo(at.time);
        placeMoment(at);
      };
      const video = filmRef.current?.video;
      if (!other || !video) place();
      else void filmStage!.lengthOf(video).then((length) => restoredFor.current === boxKey && filmRef.current?.video === video && place(length));
    } else return keepMediaBoxPlace(boxKey, null);
    setCommenting(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxKey, canDraw, ready]);
  // Kept while the box is open, not as it closes: a reload never tells.
  const stood = useRef<string | null>(null);
  useEffect(() => {
    const on = current.version ? { version: current.version } : {};
    const place: MediaBoxPlace | null = pending ? { box: pending, ...on } : moment ? { time: moment.time, end: moment.end, mark: moment.mark, ...on } : null;
    if (place && boxKey) keepMediaBoxPlace(boxKey, place);
    else if (stood.current) keepMediaBoxPlace(stood.current, null);
    stood.current = place && boxKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxKey, pending, moment]);

  const askAI: CommentAskAIHandler | undefined = regions?.onAskAI
    ? async (question, context) => {
        const accepted = await regions.onAskAI!(question, context);
        if (accepted !== false) onCloseRef.current();
        return accepted;
      }
    : undefined;

  const showNote = (note: string) => {
    setEndNote(note);
    setAnnounced(note);
    if (endTimer.current) clearTimeout(endTimer.current);
    endTimer.current = setTimeout(() => setEndNote(null), 1800);
  };
  /** A box waiting for its comment keeps the viewer on it: stepping away would throw the words away. */
  const waitingComment = () => {
    if (!hasPending) return false;
    showNote('Save or close the comment first');
    return true;
  };
  const step = (dir: 1 | -1) => {
    if (!stepping) return;
    const next = dir > 0 ? following : index - 1;
    if (next < 0 || next >= list!.length) {
      showNote(dir > 0 ? 'This is the last one' : 'This is the first one');
      return;
    }
    go(next);
  };
  const go = (next: number) => {
    if (waitingComment()) return;
    // The stage is keyed by image, so stepping remounts it: keep focus on it
    // when it had focus (its scroll keys, and Tab staying inside the dialog).
    refocusStage.current = !!stageRef.current?.element && document.activeElement === stageRef.current.element;
    setOpenKey(keys[next]!);
    setStays([]);
    setWhole(wholeFitPreference?.whole ?? false);
    setZoomMode('fit');
    setScale(null);
    setDims(null);
    setView(null);
    setDraft(null);
    setPending(null);
    setMoment(null);
    if (zoomOnLoad.current === null) setSelectedId(null);
    const image = list![next]!;
    setAnnounced(`${next + 1} of ${list!.length}, ${lightboxImageName(image)}${image.section ? `, in “${image.section}”` : ''}`);
  };
  useLayoutEffect(() => {
    if (!refocusStage.current) return;
    refocusStage.current = false;
    stageRef.current?.element?.focus({ preventScroll: true });
  }, [openKey]);
  const stepRef = useRef(step);
  stepRef.current = step;
  // A touch screen's swipe (`swipe`): heard on the image area, which stays put (so a finger that comes back while the
  // last step is still sliding is heard), and only the picture follows the finger (`swipeTrackRef`), not the comment
  // tool over it. The tool on, a comment being written, or the peek keep the touch. One image alone: a drag down still closes.
  const swipeAreaRef = useRef<HTMLDivElement>(null);
  const swipeTrackRef = useRef<HTMLDivElement>(null);
  /** The zoom stage, inside the track that follows the finger with `swipe`; without it, as before (no wrapper). */
  const tracked = (stage: React.ReactNode) =>
    swipe ? (
      <div ref={swipeTrackRef} className="absolute inset-0" data-lightbox-track="">
        {stage}
      </div>
    ) : (
      stage
    );
  const dimsRef = useRef(dims);
  dimsRef.current = dims;
  const zoomModeRef = useRef(zoomMode);
  zoomModeRef.current = zoomMode;
  useSwipeStep(swipeAreaRef, {
    enabled: !!swipe && !(canDraw && (commenting || hasPending)) && !peekOpen && !drawerOpen,
    // The viewer's film has no controls of its own under the finger; its bar has.
    frees: '[data-film-stage] video',
    owners: '[data-film-bar]',
    canStep: (dir) => stepping && (dir > 0 ? following < list!.length : index > 0),
    move: () => [swipeTrackRef.current],
    onStep: (dir) => stepRef.current(dir),
    wouldAsk: () => hasPending,
    keeps: (dir) => !stepping || canPanToward(stageRef.current?.visibleBox() ?? null, dimsRef.current?.width ?? 0, dir),
    dismiss: {
      can: () => {
        if (zoomModeRef.current !== 'fit') return false;
        const box = stageRef.current?.visibleBox() ?? null;
        return box === null || box.y <= 1;
      },
      onDismiss: () => onCloseRef.current(),
      onProgress: (share) => {
        const overlay = overlayRef.current;
        if (!overlay) return;
        const veil = `rgb(8 8 9 / ${((phone ? 0.98 : 0.94) * (1 - share)).toFixed(3)})`;
        overlay.style.backgroundColor = share > 0 ? veil : '';
      },
    },
  });
  const singleKeysRef = useRef(singleKeys);
  singleKeysRef.current = singleKeys;
  const steppingRef = useRef(stepping);
  steppingRef.current = stepping;
  const peekOpenRef = useRef(peekOpen);
  peekOpenRef.current = peekOpen;
  // The Escape ladder and Enter-to-comment read the region state through a ref
  // (the key listener is installed once).
  const dropPending = () => {
    setPending(null);
    setMoment(null);
  };
  const regionKeys = useRef({ film: !!film, pending: false, draft: false, commenting, drawerOpen, canDraw, boxFromScreen, setCommenting, setDrawerOpen, setPending: dropPending, setDraft });
  regionKeys.current = { film: !!film, pending: hasPending, draft: draft !== null, commenting, drawerOpen, canDraw, boxFromScreen, setCommenting, setDrawerOpen, setPending: dropPending, setDraft };

  useEffect(() => () => {
    if (endTimer.current) clearTimeout(endTimer.current);
  }, []);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    overlayRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  // Listening from the commit that shows it: a passive effect can run after the paint (the chunk's first
  // arrival), and an Escape in between closes what is under the picture.
  useLayoutEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // The peek owns the keys while it is open (it is inside this modal, so they reach it from here).
      if (peekOpenRef.current) {
        e.stopImmediatePropagation();
        if (peekRef.current?.handleKey({ key: e.key, isComposing: e.isComposing })) e.preventDefault();
        else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.preventDefault();
        return;
      }
      if (e.key === 'Tab') return keepTab(e, overlayRef.current);
      const target = e.target instanceof Element ? e.target : null;
      const r = regionKeys.current;
      // The comment box owns its keys (Escape closes it, Mod+Enter saves);
      // the overlay's React handler keeps them from the page behind.
      if (target?.closest('[data-comment-popover]')) return;
      // The tool's buttons take Enter and Space; a text field in the drawer
      // (a card's edit box) takes everything but Escape-less app keys, and
      // the drawer's cards take Enter / Space. Escape climbs the ladder below.
      const inOwnUi = target?.closest('[data-region-strip], [data-region-drawer]');
      if (inOwnUi && (isTextField(target) || (e.key !== 'Escape' && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))))) return;
      // An image's own menu, and the slider over two compared pictures, take their keys.
      const menu = overlayRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]');
      if (menu && e.key !== 'Escape') return;
      if (menu) {
        // Escape closes the menu, wherever focus is, and nothing else.
        e.preventDefault();
        e.stopImmediatePropagation();
        menu.click();
        menu.focus({ preventScroll: true });
        return;
      }
      if (target?.closest('[role="slider"], input[type="range"]') && /^(Arrow|Page|Home$|End$)/.test(e.key)) return;
      e.stopImmediatePropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
      }
      if (e.key === 'Escape') {
        // One thing per press: the box being drawn or the comment being
        // written, the drawer when focus is in it, the Comment tool, the
        // drawer, then the viewer.
        if (r.draft || r.pending) {
          r.setDraft(null);
          r.setPending();
          return;
        }
        if (r.drawerOpen && target?.closest('[data-region-drawer]')) {
          r.setDrawerOpen(false);
          countRef.current?.focus({ preventScroll: true });
          return;
        }
        if (r.commenting) {
          r.setCommenting(false);
          setAnnounced('Comment off.');
          return;
        }
        if (r.drawerOpen) {
          r.setDrawerOpen(false);
          return;
        }
        onCloseRef.current();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (/^[c[\]]$/i.test(e.key) && singleKeysRef.current?.() === false) return;
      if (r.film) {
        // Space and a film alone: its keys wherever focus is; in a set the arrows are the film's while focus is in it.
        const own = e.key === ' ' || !steppingRef.current || !!target?.closest('[data-film-stage]');
        if (own && filmRef.current?.key(e)) return e.preventDefault();
        if (e.key.toLowerCase() === 'c' && !e.shiftKey && r.canDraw) {
          e.preventDefault();
          return r.setCommenting((on) => !on);
        }
      }
      const stage = stageRef.current;
      // The Comment tool on, the stage focused: Enter comments on what is on screen.
      if (e.key === 'Enter' && r.canDraw && r.commenting && stage?.element && e.target === stage.element) {
        e.preventDefault();
        r.boxFromScreen();
        return;
      }
      // The focused stage takes the browser's scroll keys, as the scroller it
      // replaced did, and Page, Home and End wherever focus is; ← → stay stepping when there is more than one image.
      const scrolls = e.target === stage?.element || /^(Page|Home$|End$)/.test(e.key);
      if (stage?.element && scrolls && stage.scrollKey(e.key, e.shiftKey, !steppingRef.current)) {
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === ']') {
        e.preventDefault();
        stepRef.current(1);
      } else if (e.key === 'ArrowLeft' || e.key === '[') {
        e.preventDefault();
        stepRef.current(-1);
      } else if (e.key === 'ArrowDown' && e.target === pillRef.current) {
        e.preventDefault();
        setPeekOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  // Ctrl + wheel (a pinch in Chrome and Firefox) and Safari's gesture events
  // anywhere over the lightbox, the header and buttons included, must not
  // zoom the page behind it. The stage zooms the image from its own listeners.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    const onGesture = (e: Event) => e.preventDefault();
    overlay.addEventListener('wheel', onWheel, { passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) overlay.addEventListener(type, onGesture, { passive: false });
    return () => {
      overlay.removeEventListener('wheel', onWheel);
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) overlay.removeEventListener(type, onGesture);
    };
  }, []);

  const rows = useMemo<ImagePeekRow[]>(() => {
    if (!stepping || !peekOpen) return [];
    const out: ImagePeekRow[] = [];
    list!.forEach((image, i) => {
      const label = image.section ?? 'Document';
      let row = out.at(-1);
      if (!row || row.label !== label) {
        row = { key: `row-${i}`, label, items: [] };
        out.push(row);
      }
      const called = lightboxImageName(image);
      const { film: reel } = image;
      row.items.push({
        key: String(i),
        name: called,
        ...(reel ? { thumb: filmThumb(reel, reel.src === film?.src ? (filmRef.current?.video ?? null) : null, filmStage?.heldFrame(reel.key ?? reel.src) ?? null), tile: filmTile(called) } : { thumb: image.src }),
      });
    });
    return out;
    // The films' pictures as the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepping, list, peekOpen]);

  // The next and the previous are read once this one is drawn, so a step shows its picture at once.
  useEffect(() => {
    if (!list || !(dims || film)) return;
    for (const near of [list[following], list[index - 1]]) {
      if (!near || near.film || near.stage) continue;
      const image = new Image();
      image.decoding = 'async';
      image.src = near.src;
    }
  }, [dims, film, following, index, list]);
  // A comment picked while its film was not open yet.
  useEffect(() => {
    const at = zoomOnLoad.current && filmStage ? filmed.timeOf(zoomOnLoad.current) : null;
    if (at === null || !filmRef.current) return;
    zoomOnLoad.current = null;
    filmRef.current.goTo(at);
  }, [filmStage, filmed]);
  const preview = useMemo(() => {
    const small = current.from?.();
    if (!current.size || !(small instanceof HTMLImageElement) || !small.complete || !small.naturalWidth) return undefined;
    return { src: small.currentSrc || small.src, width: small.naturalWidth, size: current.size, ratio: Math.min(2, window.devicePixelRatio || 1) };
    // The small one as it was when this one opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.src]);

  const total = list?.length ?? 1;
  const first = index === 0;
  const last = following >= total;
  const place = gone ? null : `${index + 1} of ${total}`;
  const drawing = canDraw && commenting;
  const pendingNumber = here.length + 1;
  /** A phone's comment box docks at the foot, over the keyboard: the image has the room above it. */
  const docked = phone && hasPending;
  const tools = regionsOn ? (
    <ImageCommentTools
      on={drawing}
      onToggle={() => {
        const next = !commenting;
        setCommenting(next);
        setDraft(null);
        if (next) setSelectedId(null);
        if (film && next) filmRef.current?.video?.pause();
        setAnnounced(next ? 'Comment on: click to pin a comment, or drag to mark an area.' : 'Comment off.');
      }}
      canDraw={canDraw}
      count={here.length + wholeHere.length}
      sent={sentHere.length}
      elsewhere={elsewhere}
      drawerOpen={drawerOpen}
      onToggleDrawer={() => setDrawerOpen((v) => !v)}
      drawerId={drawerId}
      phone={phone}
      countRef={countRef}
    />
  ) : null;
  const drawer = regionsOn && drawerOpen ? (
    <aside
      ref={drawerRef}
      id={drawerId}
      data-region-drawer=""
      aria-label={film ? 'Comments on this video' : 'Comments on this image'}
      className={phone
        ? 'fixed inset-x-0 bottom-0 z-[205] flex h-[46vh] flex-col rounded-t-2xl border-t border-border bg-card text-foreground shadow-[0_-12px_40px_-16px_rgb(0_0_0/0.5)]'
        : 'flex w-[320px] flex-none flex-col border-l border-border/50 bg-card text-foreground'}
    >
      {phone && <div className="mx-auto mb-0.5 mt-2 h-[5px] w-9 flex-none rounded-full bg-border" aria-hidden="true" />}
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border/50 px-3">
        <h2 className="text-[13px] font-medium">Comments</h2>
        {(drawerAnnotations.length > 0 || sentListed.length === 0) && (
        <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary/10 px-1 font-mono text-[10px] font-medium tabular-nums text-primary">
          {drawerAnnotations.length}
        </span>
        )}
        {stepping && (
          <div role="group" aria-label="Show comments on" className="ml-auto flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5">
            {(['image', 'all'] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-region-scope={value}
                aria-pressed={scope === value}
                onClick={() => setScope(value)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${scope === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {value === 'image' ? 'This one' : 'All'}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          aria-label="Close comments"
          data-region-drawer-close=""
          onClick={() => {
            setDrawerOpen(false);
            countRef.current?.focus({ preventScroll: true });
          }}
          className={`${stepping ? '' : 'ml-auto '}flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground`}
        >
          <ViewerIcon name="close" size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <AnnotationPanel
          presentation="embedded"
          isOpen
          annotations={drawerAnnotations}
          blocks={[]}
          selectedId={selectedId}
          onSelect={pickComment}
          onDelete={(id) => {
            regions!.onDelete?.(id);
            setStays((left) => left.filter((one) => one !== id));
            if (id === selectedId) setSelectedId(null);
          }}
          onEdit={regions!.onEdit}
          renderCardFooter={regions!.cardFoot && ((annotation) => regions!.cardFoot!(annotation.id))}
          readOnly={!regions!.onDelete}
          renderCardHeader={film ? filmed.cardHeader(pickComment) : undefined}
          cardParts={film ? filmed.cardParts : undefined}
          compareAnnotations={film ? filmed.inOrder : undefined}
          imageRegionSrc={thumbFor}
          mentionSource={regions!.mentionSource}
          hideEmptyMessage={sentListed.length > 0}
          timelineFooter={sentListed.length > 0 ? <SentComments comments={sentListed} selectedId={selectedId} onPick={pickComment} thumbSrc={(id) => thumbFor(placed.find((r) => r.ann.id === id)?.region.src ?? '')} /> : undefined}
          emptyHint={canDraw ? 'Choose Comment, then click a spot or drag over an area' : 'No comments yet'}
        />
      </div>
    </aside>
  ) : null;

  const drawn = (area: HTMLElement | null) => area?.querySelector('[data-lightbox-image], [data-video-film]') ?? null;
  /** Grown once, out of what was pressed; a step draws the next one in place. */
  const grown = useRef(false);
  const grow = (large: Element | null) => {
    if (grown.current || !large) return;
    grown.current = true;
    if (swipeAreaRef.current) growFrom(swipeAreaRef.current, (film?.from ?? current.from)?.(), large.getBoundingClientRect());
  };
  useLayoutEffect(() => {
    if (dims && !film) grow(drawn(swipeAreaRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dims]);
  const leaving = useRef(false);
  /** × and a press beside the media: it goes back into the small one it came from. Escape closes at once. */
  const leave = () => {
    if (leaving.current) return;
    const area = swipeAreaRef.current;
    const large = drawn(area);
    const back = area && large && zoomMode === 'fit' && !hasPending ? growFrom(area, (film?.from ?? current.from)?.(), large.getBoundingClientRect(), true) : null;
    if (!back) return onClose();
    leaving.current = true;
    overlayRef.current?.setAttribute('data-leaving', '');
    back.onfinish = back.oncancel = () => onCloseRef.current();
  };
  const shape = current.size ?? dims;
  const reads = shape && !film && !current.stage ? imageFitAxis(shape, phone) : 'contain';
  const fitAxis = whole ? 'contain' : reads;
  const shownWhole = zoomMode === 'fit' && fitAxis === 'contain';
  const fitWhole = () => {
    chooseWhole(true);
    setZoomMode('fit');
  };
  const besideCloses = (!stepping || closeBeside) && !drawing && !hasPending;
  const Film = filmStage?.FilmStage;
  const menu = film ? null : (
    <MoreMenu trigger={{ className: round(), icon: <FilmIcon name="more" /> }} actions={current.actions}>
      {(close) => (
        <MenuRow attributes={{ 'data-lightbox-fit': '' }} onSelect={() => { close(); if (zoomMode === 'fit') setZoomMode('actual'); else fitWhole(); }}>
          {zoomMode === 'fit' ? 'Actual size' : 'Fit'}
        </MenuRow>
      )}
    </MoreMenu>
  );
  const title = (
    <>
      <span className="min-w-0 truncate" data-lightbox-name="">{name}</span>
      {stepping && place && <span className="flex-none whitespace-nowrap tabular-nums text-white/55" data-lightbox-count="">{place}</span>}
    </>
  );

  return (
    <div
      ref={overlayRef}
      data-pn-portal=""
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={stepping && place ? `${name}, ${film ? 'video' : 'image'} ${place}` : name}
      data-image-lightbox=""
      data-image-lightbox-stepping={stepping ? '' : undefined}
      data-lightbox-film={film ? '' : undefined}
      className={`fixed inset-0 z-[200] flex bg-[rgb(8_8_9/0.94)] max-md:bg-[rgb(8_8_9/0.98)] text-white outline-none transition-[opacity,background-color] duration-200 ease-out starting:opacity-0 data-leaving:bg-transparent ${phone && drawer && !docked ? 'pb-[46vh]' : ''}`}
      style={docked ? { paddingBottom: foot } : undefined}
      // Keys the capture listener let through (the comment box, the strip,
      // the drawer) still never reach the page behind.
      onKeyDown={(e) => {
        if (!isFieldClipboardKey(e)) e.stopPropagation();
      }}
    >
      <div className="relative min-w-0 flex-1 overflow-hidden">
        <div ref={swipeAreaRef} className="absolute inset-0" data-lightbox-swipe={swipe ? '' : undefined}>
          {tracked(film ? (
            Film && (
              <Film
                key={filmId}
                ref={filmRef}
                film={film}
                name={name}
                touch={phone}
                comments={filmed.comments}
                marks={filmed.marks}
                draft={moment && { start: moment.time, end: moment.end }}
                mark={moment?.mark ?? null}
                number={String(filmed.count + 1)}
                commenting={drawing}
                docked={docked}
                actions={current.actions ?? NO_ACTIONS}
                onMark={(mark) => placeMoment({ mark })}
                onHold={canDraw ? (time, mark) => {
                  filmRef.current?.goTo(time);
                  placeMoment({ time, mark });
                } : undefined}
                onComment={(id) => {
                  setDrawerOpen(true);
                  pickComment(id);
                }}
                onStretch={canDraw ? (start, end) => { placeMoment({ time: start, end }); setCommenting(true); } : undefined}
                onReady={(frame) => {
                  grow(frame);
                }}
                onFailed={() => setUnplayable(filmId)}
                onBack={() => setUnplayable(null)}
                onOutside={besideCloses ? leave : undefined}
                draftRef={setPendingEl as React.Ref<HTMLElement>}
              />
            )
          ) : current.stage ? (
            <div key={openKey} className={`absolute inset-x-3 md:inset-x-[5%] ${phone ? 'bottom-[calc(76px+env(safe-area-inset-bottom))] top-[calc(64px+env(safe-area-inset-top))]' : 'bottom-10 top-[72px]'}`}>
              {current.stage({ stageRef, mode: zoomMode, onModeChange: setZoomMode, onScaleChange: setScale, onImageLoad: setDims, wheelHint })}
            </div>
          ) : (
            <ImageZoomStage
              ref={stageRef}
              key={`${openKey} ${current.src}`}
              src={current.src}
              alt={current.alt}
              preview={preview}
              label={`Image: ${name}`}
              description={drawing ? 'Click to pin a comment, or drag to mark an area. Or frame the spot with Actual size and the scroll keys, then press Enter to comment on what is on screen.' : undefined}
              mode={zoomMode}
              onModeChange={setZoomMode}
              fitAxis={fitAxis}
              onScaleChange={setScale}
              onImageLoad={setDims}
              inset={phone ? undefined : { x: 0.88, y: 1 }}
              clear={phone ? { top: 64, bottom: docked ? 8 : 72 } : { top: 72, bottom: 40 }}
              // Not with the Comment tool on: a press there may start a box.
              onBackgroundTap={besideCloses ? leave : undefined}
              onViewChange={regionsOn ? (v, stage, eased) => setView({ view: v, stage, eased }) : undefined}
              drawing={drawing}
              onDraw={drawing ? onDraw : undefined}
              className="absolute inset-0"
              // What shows through a transparent picture, black ink and white alike.
              imageClassName="bg-[#97979c] shadow-[0_0_0_1px_rgb(255_255_255/0.1)]"
              radius={phone ? 0 : 14}
              stageAttributes={{ 'data-lightbox-stage': zoomMode, ...(regionsOn ? { 'data-region-tool-active': drawing ? 'comment' : 'move' } : {}) }}
              wheelHint={wheelHint}
            >
              {regionsOn && (
                <RegionBoxLayer
                  view={view?.view ?? null}
                  stage={view?.stage ?? null}
                  eased={view?.eased ?? false}
                  regions={boxes}
                  selectedId={selectedId}
                  draft={draft}
                  pending={pending ? { box: pending, n: pendingNumber } : null}
                  interactive={!drawing}
                  onPick={(id) => {
                    setDrawerOpen(true);
                    setSelectedId(id);
                  }}
                  pendingRef={setPendingEl}
                />
              )}
            </ImageZoomStage>
          ))}
        </div>

        {film && !Film && filmFailed ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="pointer-events-auto rounded-md bg-popover px-3 py-1.5 shadow-md">
              <LazyLoadNotice error={filmFailed} />
            </div>
          </div>
        ) : (film ? !Film : !dims && !current.stage) && <Waiting />}

        <div className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-2 px-3 pt-[calc(12px+env(safe-area-inset-top))] md:px-4 ${FADES}`} data-lightbox-top="">
          <div className="pointer-events-auto relative flex min-w-0 md:max-w-[42%]">
            {stepping ? (
              <button
                ref={pillRef}
                type="button"
                className={`${PILL} ${PILL_PRESS}`}
                aria-haspopup="grid"
                aria-expanded={peekOpen}
                aria-label={`${place ? `${place}, ` : ''}${name}${current.section ? `, in “${current.section}”` : ''}. Show all`}
                onClick={() => setPeekOpen((v) => !v)}
                data-peek-opener=""
                data-lightbox-pill=""
              >
                {title}
                <span className={`flex-none text-white/55 transition-transform duration-150 motion-reduce:transition-none ${peekOpen ? 'rotate-180' : ''}`}><ViewerIcon name="down" size={13} /></span>
              </button>
            ) : (
              <span className={`${PILL} pointer-events-none`}>{title}</span>
            )}
            {peekOpen && (
              <div className="absolute left-0 top-[calc(100%+8px)] z-10">
                <ImagePeek
                  ref={peekRef}
                  rows={rows}
                  current={gone ? null : String(index)}
                  label="Everything in this set"
                  onPick={(key) => {
                    setPeekOpen(false);
                    go(Number(key));
                    pillRef.current?.focus({ preventScroll: true });
                  }}
                  onClose={(reason) => {
                    setPeekOpen(false);
                    if (reason === 'key') pillRef.current?.focus({ preventScroll: true });
                  }}
                />
              </div>
            )}
          </div>
          <span className="flex-1" />
          <div className="pointer-events-auto flex flex-none items-center gap-2">
            {scale !== null && !film && (!shownWhole || reads !== 'contain') && (
              <button type="button" className={`${round()} px-3.5`} onClick={shownWhole ? () => chooseWhole(false) : fitWhole} aria-label={`Zoom ${Math.round(scale * 100)}%, ${shownWhole ? 'back to reading size' : 'fit the whole picture'}`} data-lightbox-zoom="">
                {Math.round(scale * 100)}%
              </button>
            )}
            {!phone && current.verdict && <span className="flex empty:hidden [&_button:first-child]:rounded-l-full [&_button:last-child]:rounded-r-full" data-lightbox-verdict="">{current.verdict}</span>}
            {!phone && tools}
            {current.tools}
            {menu}
            <button type="button" className={round()} onClick={leave} aria-label="Close" data-lightbox-close="">
              <ViewerIcon name="close" />
            </button>
          </div>
        </div>

        {stepping && !phone && (
          <>
            <button type="button" className={`${round()} !absolute left-3 top-1/2 z-10 -translate-y-1/2 aria-disabled:text-white/25 ${FADES}`} onClick={() => step(-1)} aria-label="Previous" aria-disabled={first || undefined} data-lightbox-prev="">
              <ViewerIcon name="previous" />
            </button>
            <button type="button" className={`${round()} !absolute right-3 top-1/2 z-10 -translate-y-1/2 aria-disabled:text-white/25 ${FADES}`} onClick={() => step(1)} aria-label="Next" aria-disabled={last || undefined} data-lightbox-next="">
              <ViewerIcon name="next" />
            </button>
          </>
        )}
        {phone && !docked && (tools || current.verdict) && (
          <div className={`pointer-events-none absolute inset-x-0 bottom-[calc(12px+env(safe-area-inset-bottom))] z-[3] flex items-center justify-center gap-2 ${FADES}`}>
            <span className="pointer-events-auto flex items-center gap-2">{current.verdict}{tools}</span>
          </div>
        )}
        <div className={`pointer-events-none absolute inset-x-0 z-[15] flex flex-col items-center gap-2 px-4 ${phone ? 'top-[calc(66px+env(safe-area-inset-top))]' : 'top-[60px] lg:top-3 lg:h-10 lg:justify-center'}`}>
          <span className={`rounded-full bg-[rgb(38_38_42/0.96)] px-3.5 py-1.5 text-[13px] text-white/85 transition-opacity duration-150 ${endNote ? 'opacity-100' : 'hidden opacity-0'}`} aria-hidden="true" data-lightbox-end-note="">
            {endNote}
          </span>
          {!docked && regions?.notice}
        </div>
      </div>
      {drawer}
      {moment && boxKey && pendingEl && canDraw && (
        <CommentPopover
          key="moment"
          anchorEl={pendingEl}
          contextText={name}
          headerText={`Comment ${filmed.comments.length + 1} at ${filmed.clock(moment.time)}${moment.end === null ? '' : ` to ${filmed.clock(moment.end)}`}`}
          isGlobal={false}
          placement="side"
          zIndex={210}
          allowImages={false}
          draftKey={boxKey}
          mentionSource={regions!.mentionSource}
          onAskAI={askAI}
          askAIContext={askAI ? { kind: 'selection', label: name, text: `Video at ${formatInboxVideoStretch(moment.time, moment.end)}${moment.mark ? `, ${inboxVideoMarkWords(moment.mark)}` : ''}` } : undefined}
          onSubmit={(text, attachments, mentions) => saveMoment(text, attachments, mentions)}
          onQuickLookGood={() => saveMoment(`${THUMBS_UP_LABEL.emoji} ${THUMBS_UP_LABEL.text}`, undefined, undefined, true)}
          onClose={() => setMoment(null)}
        />
      )}
      {regionsOn && pending && pendingEl && canDraw && (
        <CommentPopover
          key={`${pending.x},${pending.y},${pending.w},${pending.h}`}
          anchorEl={pendingEl}
          contextText={current.writtenSrc!}
          headerText={imageRegionTitle(pendingNumber, pending)}
          isGlobal={false}
          placement="side"
          zIndex={210}
          allowImages={false}
          // The words typed survive a close (Escape, X) and come back with the same box, or the next pin.
          draftKey={regionDraftKey(boxKey!, pending)}
          mentionSource={regions!.mentionSource}
          onAskAI={askAI}
          askAIContext={askAI ? {
            kind: 'selection',
            label: `${isImagePin(pending) ? 'Pin' : 'Region'} ${pendingNumber} of ${imageRegionFileName(current.writtenSrc!)}`,
            text: current.writtenSrc!,
            detail: imageRegionLocationLines({
              v: 1,
              src: current.writtenSrc!,
              sourceLine: current.line ?? null,
              box: pending,
              naturalWidth: dims?.width ?? pending.x + pending.w,
              naturalHeight: dims?.height ?? pending.y + pending.h,
            }),
            ...(current.line ? { lineStart: current.line, lineEnd: current.line } : {}),
          } : undefined}
          onSubmit={(text, attachments, mentions) => saveRegion(text, attachments, mentions)}
          onQuickLookGood={() => saveRegion(`${THUMBS_UP_LABEL.emoji} ${THUMBS_UP_LABEL.text}`, undefined, undefined, true)}
          onClose={() => setPending(null)}
        />
      )}
      <div className="sr-only" aria-live="polite" data-lightbox-live="">
        {announced}
      </div>
    </div>
  );
};
