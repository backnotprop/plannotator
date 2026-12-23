import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { imageRegionFileName, imageRegionLocationLines, imageRegionTitle, isImagePin, parseImageRegion, type ImageRegion } from '@plannotator/core/image-region';
import { AnnotationType, type Annotation, type ImageAttachment } from '../types';
import type { MentionSource } from '../utils/mentions';
import { getIdentity } from '../utils/identity';
import { THUMBS_UP_LABEL } from '../utils/quickLabels';
import { hashDraftScope } from '../utils/draftScopeHash';
import { AnnotationPanel } from './AnnotationPanel';
import { CommentPopover, restoreCommentDraft, type CommentAskAIHandler } from './CommentPopover';
import { ImagePeek, type ImagePeekHandle, type ImagePeekRow } from './ImagePeek';
import { ImageCommentTools, RegionBoxLayer, regionOf, type RegionBoxItem } from './ImageRegions';
import { ImageZoomStage, type ImageZoomStageHandle, type WheelHintGate, type ZoomDraw, type ZoomMode } from './ImageZoomStage';
import { aroundPin, canPanToward, type NaturalBox, type ZoomSize, type ZoomViewport } from './imageZoom';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSwipeStep } from '../hooks/useSwipeStep';
import type { LightboxImage } from './lightboxImages';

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
  /** Answering false (a host that saves it over the network): it was not kept, and its words come back in the comment box. */
  onAdd: (annotation: Annotation) => void | Promise<boolean>;
  onDelete?: (id: string) => void;
  onEdit?: (id: string, updates: Partial<Annotation>) => void;
  /** Open on this comment: its image, zoomed to its box, its card selected (a card picked in the document's panel). */
  focusId?: string | null;
  /** Ask AI from the comment box (the viewer closes once a question is taken, as the diagram popout does). */
  onAskAI?: CommentAskAIHandler;
  mentionSource?: MentionSource;
  /** Comments on a whole image (by its `writtenSrc`), listed and counted with those on its parts. Additive: absent, none. */
  wholeImage?: (writtenSrc: string) => readonly Annotation[];
  /** A line under the image about the comments (one waiting for another computer, or not saved). Additive: absent, none. */
  notice?: React.ReactNode;
}

/** The image a region draft is kept for: its src as written, or a hash of a data URL (which can be megabytes long). */
function imageRegionDraftScope(writtenSrc: string): string {
  return writtenSrc.startsWith('data:') ? `data:${hashDraftScope(writtenSrc)}` : writtenSrc;
}

/** The unsent words' key: a box keeps its own; the pins of an image share one, so they come back at the next pin wherever it lands. */
function regionDraftKey(scope: string, box: NaturalBox): string {
  return `image-region:${scope}:${isImagePin(box) ? 'pin' : `${box.x},${box.y},${box.w},${box.h}`}`;
}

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

/** The one-image overlay: the space between the picture and its caption, and the caption and the stage's foot. */
const CAPTION_GAP = 12;
/** The one-image overlay on a phone: the space Fit keeps above the close button at the foot. */
const CLOSE_ROW_GAP = 12;
/** The framed viewer's round control (Previous, Next); the one-image overlay's close button on a phone. */
const CIRCLE = 'flex h-11 w-11 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-sm hover:bg-muted disabled:opacity-40 aria-disabled:opacity-35';

const NO_ANNOTATIONS: readonly Annotation[] = [];

const ICON = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

/**
 * Overlay for viewing one image enlarged. Shared by the markdown Viewer
 * (clicking an image in a document) and the raw-HTML surface (a link to a
 * local image inside the annotated page).
 *
 * The image is only ever shown through `<img src>`, so an SVG runs no script
 * and cannot reach the page.
 *
 * It is modal for the keyboard. Its keydown listener runs on the CAPTURE phase
 * at the window and stops every key there, so nothing behind it reacts:
 * Escape closes the lightbox before the HTML surface's Esc ladder sees it,
 * and Mod+Enter cannot submit a decision behind it. Focus moves to the
 * overlay when it opens, which also pulls focus out of an HTML page's iframe
 * (whose keys the parent would otherwise never see), and goes back to where
 * it was when it closes.
 *
 * With `images` (two or more) it is the light version of the Inbox's one
 * viewer: full screen, `2 of 4 · in “Options”`, ← → (and `]` `[`) through the
 * document's images, stopping at the ends, Actual size, and the same peek
 * from the pill under the image. No pen, no comments: there the person
 * annotates the document itself. Without `images` it is the single image
 * overlay on a dark veil: Escape, a click beside the image, a drag down (with
 * `swipe`) closes it, and so does its Close button (first in the tab order).
 * On a computer the button is the framed viewer's square × at the top right,
 * out of the picture's way: the picture and the caption stay where they were.
 * On a phone (under 768 px, `useIsMobile`) it is the framed viewer's round
 * control at the foot, where a thumb reaches it (Fit keeps the picture above
 * it), and the caption sits just under the picture.
 *
 * Both zoom (#2067, `ImageZoomStage`): Ctrl/⌘ + wheel and a trackpad pinch
 * zoom about the pointer, a plain wheel scrolls an image larger than the
 * screen and zooms one that fits, drag (or one finger) pans, two fingers
 * pinch, a double click toggles Fit and 2×, Fit to 800%. The stepping header
 * shows the scale beside Fit / Actual size, which resets it. No keys were
 * added: the focused stage takes the browser's own scroll keys, as the
 * scroller it replaced did. Stepping to another image starts at Fit.
 */
export const ImageLightbox: React.FC<{
  src: string;
  alt: string;
  onClose: () => void;
  /** The document's images in order; with two or more the lightbox steps through them. Additive: absent keeps the single image overlay. */
  images?: readonly LightboxImage[];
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
  /**
   * Which of `images` opens first when more than one of them is `src` (one
   * picture shown for two choices): its place in `images`. Ignored unless that
   * image is `src`. Additive: absent, the first image that is `src` opens.
   */
  at?: number;
  /** The place in the set ("1 of 2") stands only under the image, with its name. Additive: absent, in the header too. */
  countUnder?: boolean;
  /** A click beside the image closes a set too, as it closes one image. Additive: absent, only one image's. */
  closeBeside?: boolean;
}> = ({ src, alt, onClose, images, regions, swipe, at, countUnder, closeBeside }) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // With region comments a single image still gets the framed viewer (its
  // header, the strip); without, it keeps the dark one-image overlay.
  const list = images && images.length > 0 && (images.length > 1 || images[0]!.src === src) ? images : undefined;
  const stepping = !!list && list.length > 1;
  const [index, setIndex] = useState(() => {
    if (!list) return 0;
    const focus = regions?.focusId ? regions.annotations.find((a) => a.id === regions.focusId) : undefined;
    const focusSrc = focus ? regionOf(focus)?.src : undefined;
    const byFocus = focusSrc ? list.findIndex((i) => i.writtenSrc === focusSrc) : -1;
    const named = at !== undefined && list[at]?.src === src ? at : -1;
    return Math.max(0, byFocus >= 0 ? byFocus : named >= 0 ? named : list.findIndex((i) => i.src === src));
  });
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [scale, setScale] = useState<number | null>(null);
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
  const current: LightboxImage = list ? list[index]! : { src, alt, section: null };
  const name = lightboxImageName(current);

  // --- Region comments (#2100) -------------------------------------------
  const phone = useIsMobile();
  const regionsOn = !!regions && !!current.writtenSrc && !!current.blockId && !current.stage;
  const framed = stepping || regionsOn || !!current.stage;
  const canDraw = regionsOn && regions!.canCreate;
  /** The Comment tool: on, a press comments; off, it moves the image. */
  const [commenting, setCommenting] = useState(false);
  const [draft, setDraft] = useState<NaturalBox | null>(null);
  const [pending, setPending] = useState<NaturalBox | null>(null);
  const [pendingEl, setPendingEl] = useState<HTMLDivElement | null>(null);
  // Taken only while a box waits for its comment, and once per image (not on every zoom or pan).
  const hasPending = pending !== null;
  // --- The one-image overlay's close button and caption ----------------
  const closeRef = useRef<HTMLButtonElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const captionHeight = useRef(0);
  const singleDims = useRef<ZoomSize | null>(null);
  /** On a phone the close button sits at the foot, in thumb reach: Fit keeps the picture above it (the stage's `clear`). */
  const [closeRow, setCloseRow] = useState(0);
  useLayoutEffect(() => {
    if (framed || !phone) {
      setCloseRow(0);
      return;
    }
    const measureRow = () => {
      const overlay = overlayRef.current;
      const button = closeRef.current;
      if (!overlay || !button) return;
      const row = Math.max(0, Math.round(overlay.getBoundingClientRect().bottom - button.getBoundingClientRect().top)) + CLOSE_ROW_GAP;
      setCloseRow(row);
      // Not placed under a picture yet (still loading, or it never loads): above the button, not behind it.
      const caption = captionRef.current;
      if (caption && caption.dataset.lightboxCaption !== 'under') caption.style.bottom = `${row}px`;
    };
    measureRow();
    window.addEventListener('resize', measureRow);
    return () => window.removeEventListener('resize', measureRow);
  }, [framed, phone]);
  /**
   * The caption sits just under the picture (a small one too, not at the
   * window's foot), and never lower than the stage's own foot: a picture
   * taller than the screen keeps it where it always was. Written to the
   * element, not to state, so a pan or a pinch lays nothing out; it moves
   * with the picture's own easing (none under reduced motion).
   */
  const placeCaption = (v: ZoomViewport, stage: ZoomSize, eased: boolean) => {
    const el = captionRef.current;
    const image = singleDims.current;
    if (!el || !image) return;
    if (!captionHeight.current) captionHeight.current = el.offsetHeight;
    const below = v.y + image.height * v.scale + CAPTION_GAP;
    const top = Math.max(0, Math.min(below, stage.height - captionHeight.current - CAPTION_GAP));
    el.style.transition = eased ? 'transform 180ms cubic-bezier(0.2, 0, 0, 1)' : 'none';
    el.style.top = '0px';
    el.style.bottom = 'auto';
    el.style.transform = `translateY(${Math.round(top)}px)`;
    el.dataset.lightboxCaption = 'under';
  };
  const regionDraftScope = useMemo(
    () => (hasPending && current.writtenSrc ? imageRegionDraftScope(current.writtenSrc) : null),
    [hasPending, current.writtenSrc],
  );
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
  const boxes = useMemo<RegionBoxItem[]>(() => here.map((r, i) => ({ id: r.ann.id, n: i + 1, box: r.region.box, text: r.ann.text })), [here]);
  // The images of this viewer whose src as written another image of the list shows, for "All" and its crops.
  const writtenToLoaded = useMemo(() => {
    const map = new Map<string, string>();
    for (const image of list ?? [current]) if (image.writtenSrc && !map.has(image.writtenSrc)) map.set(image.writtenSrc, image.src);
    return map;
  }, [list, current]);
  const wholeImage = regions?.wholeImage;
  const wholeHere = regionsOn && wholeImage ? wholeImage(current.writtenSrc!) : NO_ANNOTATIONS;
  const elsewhere = regionsOn && [...writtenToLoaded.keys()].some((written) => written !== current.writtenSrc && (allRegions.some((r) => r.region.src === written) || (wholeImage?.(written).length ?? 0) > 0));
  const drawerAnnotations = useMemo(() => {
    const parts = (scope === 'image' ? here : allRegions.filter((r) => writtenToLoaded.has(r.region.src))).map((r) => r.ann);
    const wholes = !wholeImage ? [] : scope === 'image' ? wholeHere : [...writtenToLoaded.keys()].flatMap((written) => wholeImage(written));
    return [...wholes, ...parts];
  }, [allRegions, here, scope, wholeHere, wholeImage, writtenToLoaded]);
  const thumbFor = useMemo(() => (written: string) => writtenToLoaded.get(written) ?? null, [writtenToLoaded]);

  const zoomToComment = (id: string, animate = true) => {
    const hit = here.find((r) => r.ann.id === id);
    if (hit) stageRef.current?.zoomTo(isImagePin(hit.region.box) ? aroundPin(hit.region.box, { width: hit.region.naturalWidth, height: hit.region.naturalHeight }) : hit.region.box, animate);
  };

  // Once an image has loaded, zoom to the comment that asked for it.
  useEffect(() => {
    if (!dims || !zoomOnLoad.current) return;
    const id = zoomOnLoad.current;
    if (!here.some((r) => r.ann.id === id)) return;
    zoomOnLoad.current = null;
    zoomToComment(id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dims, here]);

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
    const hit = allRegions.find((r) => r.ann.id === id);
    if (waitingComment()) return;
    setSelectedId(id);
    if (!hit) return;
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
    const box = pending;
    const draftKey = regionDraftKey(imageRegionDraftScope(current.writtenSrc), box);
    const at = index;
    const kept = regions.onAdd(annotation);
    if (kept) {
      void kept.then((ok) => {
        if (ok) return;
        restoreCommentDraft(draftKey, text, attachments);
        if (indexRef.current === at) setPending((now) => now ?? box);
      });
    }
    setPending(null);
    setAnnounced(`Comment ${n} saved.`);
  };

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
    if (!pending) return false;
    showNote('Save or close the comment first');
    return true;
  };
  const step = (dir: 1 | -1) => {
    if (!stepping) return;
    const next = index + dir;
    if (next < 0 || next >= list!.length) {
      showNote(dir > 0 ? 'Last image in this document' : 'First image in this document');
      return;
    }
    go(next);
  };
  const go = (next: number) => {
    if (waitingComment()) return;
    // The stage is keyed by image, so stepping remounts it: keep focus on it
    // when it had focus (its scroll keys, and Tab staying inside the dialog).
    refocusStage.current = !!stageRef.current?.element && document.activeElement === stageRef.current.element;
    setIndex(next);
    setZoomMode('fit');
    setScale(null);
    setDims(null);
    setView(null);
    setDraft(null);
    setPending(null);
    if (zoomOnLoad.current === null) setSelectedId(null);
    const image = list![next]!;
    setAnnounced(`${next + 1} of ${list!.length}, ${lightboxImageName(image)}${image.section ? `, in “${image.section}”` : ''}`);
  };
  useLayoutEffect(() => {
    if (!refocusStage.current) return;
    refocusStage.current = false;
    stageRef.current?.element?.focus({ preventScroll: true });
  }, [index]);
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
  useSwipeStep(framed ? swipeAreaRef : overlayRef, {
    enabled: !!swipe && !(canDraw && commenting) && !peekOpen && !drawerOpen,
    canStep: (dir) => stepping && index + dir >= 0 && index + dir < (list?.length ?? 0),
    move: () => [swipeTrackRef.current],
    onStep: (dir) => stepRef.current(dir),
    wouldAsk: () => pending !== null,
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
        // The framed viewer's page colour, or the one-image overlay's dark veil, fades with the drag.
        const veil = framed ? `color-mix(in oklch, var(--background) ${Math.round((1 - share) * 100)}%, transparent)` : `rgb(0 0 0 / ${(0.8 * (1 - share)).toFixed(3)})`;
        overlay.style.backgroundColor = share > 0 ? veil : '';
      },
    },
  });
  const indexRef = useRef(index);
  indexRef.current = index;
  const steppingRef = useRef(stepping);
  steppingRef.current = stepping;
  const peekOpenRef = useRef(peekOpen);
  peekOpenRef.current = peekOpen;
  // The Escape ladder and Enter-to-comment read the region state through a ref
  // (the key listener is installed once).
  const regionKeys = useRef({ pending: false, draft: false, commenting, drawerOpen, canDraw, boxFromScreen, setCommenting, setDrawerOpen, setPending, setDraft });
  regionKeys.current = { pending: pending !== null, draft: draft !== null, commenting, drawerOpen, canDraw, boxFromScreen, setCommenting, setDrawerOpen, setPending, setDraft };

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
      // Tab stays native: the overlay's own controls take it.
      if (e.key === 'Tab') return;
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
          r.setPending(null);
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
      const stage = stageRef.current;
      // The Comment tool on, the stage focused: Enter comments on what is on screen.
      if (e.key === 'Enter' && r.canDraw && r.commenting && stage?.element && e.target === stage.element) {
        e.preventDefault();
        r.boxFromScreen();
        return;
      }
      // The focused stage takes the browser's scroll keys, as the scroller it
      // replaced did; ← → stay stepping when there is more than one image.
      if (stage?.element && e.target === stage.element && stage.scrollKey(e.key, e.shiftKey, !steppingRef.current)) {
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
  }, [framed]);

  const rows = useMemo<ImagePeekRow[]>(() => {
    if (!stepping) return [];
    const out: ImagePeekRow[] = [];
    list!.forEach((image, i) => {
      const label = image.section ?? 'Document';
      let row = out.at(-1);
      if (!row || row.label !== label) {
        row = { key: `row-${i}`, label, items: [] };
        out.push(row);
      }
      row.items.push({ key: String(i), name: lightboxImageName(image), thumb: image.src });
    });
    return out;
  }, [stepping, list]);

  if (!framed) {
    return (
      <div
        ref={overlayRef}
        data-pn-portal=""
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={alt || 'Image'}
        data-image-lightbox=""
        className="fixed inset-0 z-[200] bg-black/80 text-white backdrop-blur-sm outline-none"
      >
        {/* First in the tab order. Phone: the round control at the foot, in thumb reach. Computer: the framed viewer's × at the top right, over a light picture too. */}
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close"
          data-lightbox-close=""
          className={
            phone
              ? `absolute bottom-[calc(16px+env(safe-area-inset-bottom))] left-1/2 z-10 -translate-x-1/2 ${CIRCLE}`
              : 'absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          }
        >
          <svg {...ICON}>
            <path d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
        {current.tools && !phone && <div className="absolute right-14 top-3 z-10 flex items-center gap-2">{current.tools}</div>}
        {tracked(
          <>
            <ImageZoomStage
              ref={stageRef}
              key={src}
              src={src}
              alt={alt}
              label={alt ? `Image: ${alt}` : 'Image'}
              mode={zoomMode}
              onModeChange={setZoomMode}
              inset={{ x: 0.9, y: 0.85 }}
              clear={phone && closeRow ? { top: 0, bottom: closeRow } : undefined}
              onBackgroundTap={onClose}
              onImageLoad={(size) => {
                singleDims.current = size;
              }}
              onViewChange={phone && alt ? placeCaption : undefined}
              className="absolute inset-0"
              imageClassName="shadow-2xl"
              radius={8}
              stageAttributes={{ 'data-lightbox-stage': zoomMode }}
              wheelHint={wheelHint}
            />
            {/* Phone: at the foot until the picture has loaded (and if it never does), then under it, moving with the picture. */}
            {phone && alt && (
              <div
                ref={captionRef}
                className="pointer-events-none absolute inset-x-0 bottom-[2.5vh] mx-auto max-w-[90vw] truncate text-center text-sm text-white/70"
                data-lightbox-caption="foot"
              >
                {alt}
              </div>
            )}
          </>,
        )}
        {!phone && alt && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[2.5vh] mx-auto max-w-[90vw] truncate text-center text-sm text-white/70">{alt}</div>
        )}
      </div>
    );
  }

  const total = list?.length ?? 1;
  const first = index === 0;
  const last = index === total - 1;
  const circle = CIRCLE;
  /** A pair on a phone takes the arrows' room: the pill under it steps too. */
  const wide = phone && !!current.stage;
  const drawing = canDraw && commenting;
  const pendingNumber = here.length + 1;
  /** A phone's comment box docks at the foot, over the keyboard: the image has the room above it. */
  const docked = phone && pending !== null;
  const tools = regionsOn ? (
    <ImageCommentTools
      on={drawing}
      onToggle={() => {
        const next = !commenting;
        setCommenting(next);
        setDraft(null);
        if (next) setSelectedId(null);
        setAnnounced(next ? 'Comment on: click the image to pin a comment, or drag to mark an area.' : 'Comment off.');
      }}
      canDraw={canDraw}
      count={here.length + wholeHere.length}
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
      aria-label="Comments on this image"
      className={phone
        ? 'fixed inset-x-0 bottom-0 z-[205] flex h-[46vh] flex-col rounded-t-2xl border-t border-border bg-card shadow-[0_-12px_40px_-16px_rgb(0_0_0/0.5)]'
        : 'flex w-[320px] flex-none flex-col border-l border-border/50 bg-card'}
    >
      {phone && <div className="mx-auto mb-0.5 mt-2 h-[5px] w-9 flex-none rounded-full bg-border" aria-hidden="true" />}
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border/50 px-3">
        <h2 className="text-[13px] font-medium">{phone ? 'Comments on this image' : 'Comments'}</h2>
        <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary/10 px-1 font-mono text-[10px] font-medium tabular-nums text-primary">
          {drawerAnnotations.length}
        </span>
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
                {value === 'image' ? 'This image' : 'All'}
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
          <svg {...ICON} width={14} height={14}>
            <path d="M6 18 18 6M6 6l12 12" />
          </svg>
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
            if (id === selectedId) setSelectedId(null);
          }}
          onEdit={regions!.onEdit}
          readOnly={!regions!.onDelete}
          imageRegionSrc={thumbFor}
          mentionSource={regions!.mentionSource}
          emptyHint={canDraw ? 'Choose Comment, then click a spot on the image or drag over an area' : 'No comments on this image'}
        />
      </div>
    </aside>
  ) : null;

  return (
    <div
      ref={overlayRef}
      data-pn-portal=""
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={stepping ? `${name}, image ${index + 1} of ${total}` : name}
      data-image-lightbox=""
      data-image-lightbox-stepping={stepping ? '' : undefined}
      // On a phone the drawer is a sheet over the lower part: the image sits above it.
      className={`fixed inset-0 z-[200] flex flex-col bg-background text-foreground outline-none ${phone && drawer && !docked ? 'pb-[46vh]' : ''}`}
      style={docked ? { paddingBottom: foot } : undefined}
      // Keys the capture listener let through (the comment box, the strip,
      // the drawer) still never reach the page behind.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className={`flex h-14 flex-none items-center ${wide ? 'gap-2 px-3' : 'gap-3 px-5'}`}>
        {stepping && countUnder ? null : stepping ? (
          <span className="whitespace-nowrap text-[15px] font-semibold tabular-nums" data-lightbox-count="">
            {index + 1} of {total}
          </span>
        ) : (
          <span className="min-w-0 truncate text-[15px] font-semibold" data-lightbox-name="">
            {name}
          </span>
        )}
        {current.section && (
          <span className="min-w-0 truncate text-[14px] text-muted-foreground" data-lightbox-section="">
            in “{current.section}”
          </span>
        )}
        <span className="flex-1" />
        {!phone && tools}
        {current.tools}
        {scale !== null && !wide && (
          <span className="text-[13px] tabular-nums text-muted-foreground" data-lightbox-zoom="">
            <span className="sr-only">Zoom </span>
            {Math.round(scale * 100)}%
          </span>
        )}
        <button
          type="button"
          className="h-9 whitespace-nowrap rounded-md border border-border bg-card px-3 text-[13.5px] hover:bg-muted"
          onClick={() => setZoomMode((m) => (m === 'fit' ? 'actual' : 'fit'))}
          aria-pressed={zoomMode !== 'fit'}
          data-lightbox-fit=""
        >
          {zoomMode === 'fit' ? 'Actual size' : 'Fit'}
        </button>
        <button type="button" className="flex h-9 w-9 flex-none items-center justify-center rounded-md border border-border bg-card hover:bg-muted" onClick={onClose} aria-label="Close" data-lightbox-close="">
          <svg {...ICON}>
            <path d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 items-center gap-3 px-4">
            {stepping && !wide && (
              <button type="button" className={circle} onClick={() => step(-1)} aria-label="Previous image" aria-disabled={first || undefined} data-lightbox-prev="">
                <svg {...ICON}>
                  <path d="m15.75 19.5-7.5-7.5 7.5-7.5" />
                </svg>
              </button>
            )}
            <div ref={swipeAreaRef} className="relative min-h-0 min-w-0 flex-1 self-stretch" data-lightbox-swipe={swipe ? '' : undefined}>
              {tracked(current.stage ? <div key={index} className="absolute inset-0">{current.stage({ stageRef, mode: zoomMode, onModeChange: setZoomMode, onScaleChange: setScale, onImageLoad: setDims, wheelHint })}</div> :
                <ImageZoomStage
                  ref={stageRef}
                  key={`${index}:${current.src}`}
                  src={current.src}
                  alt={current.alt}
                  label={`Image: ${name}`}
                  description={drawing ? 'Click to pin a comment, or drag to mark an area. Or frame the spot with Actual size and the scroll keys, then press Enter to comment on what is on screen.' : undefined}
                  mode={zoomMode}
                  onModeChange={setZoomMode}
                  onScaleChange={setScale}
                  onImageLoad={setDims}
                  // A single image keeps #2067's tap beside the image to close
                  // (its click swallowed so the page beneath never gets it), but
                  // not with the Comment tool on: a press there may start a box.
                  onBackgroundTap={(!stepping || closeBeside) && !drawing ? onClose : undefined}
                  onViewChange={regionsOn ? (v, stage, eased) => setView({ view: v, stage, eased }) : undefined}
                  drawing={drawing}
                  onDraw={drawing ? onDraw : undefined}
                  className="absolute inset-0"
                  imageClassName="shadow-xl"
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
              )}
              {phone && tools && !docked && (
                <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-[3] flex justify-center">{tools}</div>
              )}
              {regions?.notice}
            </div>
            {stepping && !wide && (
              <button type="button" className={circle} onClick={() => step(1)} aria-label="Next image" aria-disabled={last || undefined} data-lightbox-next="">
                <svg {...ICON}>
                  <path d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                </svg>
              </button>
            )}
          </div>
          <div className={`flex flex-none flex-col items-center gap-2 px-4 pb-4 pt-3 ${docked ? 'hidden' : ''}`}>
            {current.alt && <div className="max-w-[90vw] truncate text-[14px] font-medium">{current.alt}</div>}
            {stepping && (
              <div className="relative flex items-center gap-3">
                <span className="inline-flex items-center gap-px rounded-lg border border-border/70 bg-muted/40 p-0.5">
                  <button type="button" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted" onClick={() => step(-1)} aria-label="Previous image" tabIndex={-1}>
                    <svg {...ICON} width={14} height={14}>
                      <path d="m15.75 19.5-7.5-7.5 7.5-7.5" />
                    </svg>
                  </button>
                  <button
                    ref={pillRef}
                    type="button"
                    className="flex h-7 max-w-[60vw] items-center gap-1.5 rounded-md px-2 text-[13.5px] hover:bg-muted"
                    aria-haspopup="grid"
                    aria-expanded={peekOpen}
                    aria-label={`${index + 1} of ${total}, ${name}. Show every image in this document`}
                    onClick={() => setPeekOpen((v) => !v)}
                    data-peek-opener=""
                    data-lightbox-pill=""
                  >
                    <span className="flex-none whitespace-nowrap tabular-nums text-muted-foreground">
                      {index + 1} of {total}
                    </span>
                    <span className="text-muted-foreground" aria-hidden="true">
                      ·
                    </span>
                    <span className="truncate font-semibold">{name}</span>
                    <svg {...ICON} width={13} height={13} className={peekOpen ? 'rotate-180' : ''}>
                      <path d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                    </svg>
                  </button>
                  <button type="button" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted" onClick={() => step(1)} aria-label="Next image" tabIndex={-1}>
                    <svg {...ICON} width={14} height={14}>
                      <path d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                    </svg>
                  </button>
                </span>
                <span className={`whitespace-nowrap rounded-md bg-muted px-2 py-1 text-[12px] text-muted-foreground transition-opacity ${endNote ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true" data-lightbox-end-note="">
                  {endNote}
                </span>
                {peekOpen && (
                  <div className="absolute bottom-[calc(100%+8px)] left-1/2 z-10 -translate-x-1/2">
                    <ImagePeek
                      ref={peekRef}
                      rows={rows}
                      current={String(index)}
                      label="Images in this document"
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
            )}
          </div>
        </div>
        {drawer}
      </div>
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
          draftKey={regionDraftKey(regionDraftScope!, pending)}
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
