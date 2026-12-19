/** MessageBody's pictures (parts/MessageBody/MessageBody.tsx). */
import { ReviewCaptions, syncReviewCaptions } from './reviewCaptions';
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ImageResolver } from '@plannotator/ui/components/ImageResolverContext';
import { getImageSrc } from '@plannotator/ui/components/ImageThumbnail';
import type { InboxInlineImage } from '@plannotator/core/inbox-types';
import { inboxInlineMediaKind } from '@plannotator/core/inbox-inline-media';
import type { HtmlEmbedHost } from '@plannotator/ui/components/html-embed/HtmlEmbedBlock';
import { agentName } from '../../format';
import { CLOUD_MEDIA_NOT_SENT, cloudMediaNotSent, isCloudMediaSender, inboxMessageImageBase, inlineImageRefFromSrc, syncMessageImages, toggleMessageImage, MESSAGE_IMAGE_WIDTH, drawnImageUrl, namedImageUrl } from '../../images';
import type { RefObject } from 'react';
import type { MessageBodyProps } from './types';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { attachmentPictureUrl, cardPictures, choicePictures, type LightboxPicture, type LightboxPictures } from '../../choicePictures';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { inboxEmbedUrl } from '../../data/actions/embed';
import { htmlBlockPlace, postArtifactAction } from '../../data/actions/artifactAction';
import { pageFilesOf } from '../../data/actions/pageFiles';
import type { Block } from '@plannotator/ui/types';
import { useViewsOn } from '../../views/viewsOn';
import { fileNowSha, useFilesNowVersion } from '../../data/artifactMarks';
import type { OpenFileRefRef } from './useFileRefs';
import { mediaOpenTarget, syncMediaOpen } from './mediaOpen';

/** The body's pictures: where they load from, their boxes, and what opens one (the viewer, or the lightbox). */
export function useBodyImages({
  message,
  blocks,
  imageBase,
  bodyRef,
  onOpenInlineImage,
  inlineRefOf,
  onImage,
  onOpenOptionSet,
  onOpenChoiceFile,
  onOpenUncapturedImage,
  onOpenPictures,
  openFileRefRef,
}: Pick<MessageBodyProps, 'message' | 'imageBase' | 'onOpenInlineImage' | 'inlineRefOf' | 'onImage' | 'onOpenOptionSet' | 'onOpenChoiceFile' | 'onOpenUncapturedImage' | 'onOpenPictures'> & { blocks: readonly Block[]; bodyRef: RefObject<HTMLDivElement | null>; openFileRefRef: OpenFileRefRef }) {
  // The body's images go through a host resolver that names the same URL ui's
  // default would (the window's resolver, `inboxImageSrcResolver`), only so ui
  // draws an image the Inbox refuses (403 image_hidden, 404) as its alt text in
  // a quiet chip instead of a broken-image icon: markdown images, `<img>` in
  // raw-HTML blocks and question cards' pictures alike. Remote, `data:` and
  // `blob:` sources keep their URL (HtmlBlock's default test: `https:host/a.png`
  // is remote too).
  const imageBaseDir = imageBase ?? inboxMessageImageBase(message.id);
  // ```html fences draw as live, sandboxed pages, ```svg as images (approval "inbox-inline-html").
  const embedAuthor = message.author.kind === 'agent' ? agentName(message.author) : undefined;
  // Experimental `views`: an agent's page sends the person's clicks to this message's thread (views/viewsOn.ts).
  // A press names its block by its place among the message's html blocks, from 1 (as a comment's anchor does).
  const viewsOn = useViewsOn() && message.author.kind === 'agent';
  const messageId = message.id;
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  // Its page draws the message's own pictures by name (data/actions/pageFiles.ts).
  const attachments = message.attachments;
  const htmlEmbeds = useMemo<HtmlEmbedHost>(
    () => ({
      frameUrl: inboxEmbedUrl,
      author: embedAuthor,
      ...(viewsOn ? { onArtifactAction: (action, _frame, block) => postArtifactAction(messageId, action, htmlBlockPlace(blocksRef.current, block)), pageFiles: pageFilesOf(attachments) } : {}),
    }),
    [embedAuthor, viewsOn, messageId, attachments],
  );
  // A captured picture wider than a message draws it is loaded as a smaller copy (`?w=`), laid out at its own
  // width: the browser decodes the copy, not a 3840-wide screenshot (a heavy thread's tab died of them). A click
  // still opens the original in the viewer.
  const widthsKey = (message.inline_images ?? []).map((image) => `${image.width ?? ''}:${image.sent_sha256}:${image.ref}`).join('\n');
  const widths = useMemo(() => new Map((message.inline_images ?? []).map((image) => [image.ref, image] as const)), [widthsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // A cloud agent's message names media it did not send: nothing is read for it, so no `<img>` asks for it.
  const sentKey = (message.inline_images ?? []).map((image) => image.ref).join('\n');
  const notSent = useMemo(() => {
    const kept = { author: message.author, coordinator_note: message.coordinator_note, inline_images: message.inline_images };
    return (src: string) => cloudMediaNotSent(kept, src);
  }, [isCloudMediaSender(message), sentKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const filesNow = useFilesNowVersion();
  const resolveImage = useCallback<ImageResolver>(
    (src) => {
      if (/^(https?:|data:|blob:)/i.test(src)) return { kind: 'src', src };
      if (notSent(src)) return CLOUD_MEDIA_NOT_SENT;
      const media = inboxInlineMediaKind(src);
      if (media) return { kind: 'src', src: getImageSrc(src, imageBaseDir), media };
      const { width, sent_sha256, id } = widths.get(src) ?? {};
      // The bytes it draws name its address (`namedImageUrl`): the sent ones, or the file's now once a read said it changed.
      const url = namedImageUrl(getImageSrc(src, imageBaseDir), fileNowSha(id, sent_sha256), id);
      const drawn = drawnImageUrl(url, width, MESSAGE_IMAGE_WIDTH);
      return drawn === url ? { kind: 'src', src: url } : { kind: 'src', src: drawn, width };
    },
    [imageBaseDir, widths, notSent, filesNow], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Images the body shows open in the thread's one viewer (approval "inbox-image-viewer"): a
  // click, or Enter / Space on one (every image the window loads from the message is a button).
  // Until the store has captured it (a later read of the thread does, in the background), the
  // plain lightbox shows it, so a click always opens something.
  const inlineRef = useRef<readonly InboxInlineImage[]>(message.inline_images ?? []);
  inlineRef.current = message.inline_images ?? [];
  const openImageRef = useRef(onOpenInlineImage);
  openImageRef.current = onOpenInlineImage;
  const [fallback, setFallback] = useState<{ src: string; alt: string } | null>(null);
  const uncapturedRef = useRef(onOpenUncapturedImage);
  uncapturedRef.current = onOpenUncapturedImage;
  const refOfRef = useRef(inlineRefOf);
  refOfRef.current = inlineRefOf;
  const refOf = useCallback((src: string) => (refOfRef.current ? refOfRef.current(src) : inlineImageRefFromSrc(src, message.id)), [message.id]);
  const imageOf = useCallback(
    (src: string | null) => {
      const ref = src ? refOf(src) : null;
      return ref === null ? null : (inlineRef.current.find((image) => image.ref === ref) ?? null);
    },
    [refOf],
  );
  // A computer opens a picture in the lightbox first, over its message's pictures or its card's (the person, 2026-12-19:
  // "nine times out of ten I just want to open in a lightbox"); each has Open in viewer. A phone keeps the viewer.
  const phone = useIsMobile();
  const [zoomed, setZoomed] = useState<LightboxPictures | null>(null);
  const showRef = useRef(onOpenPictures);
  showRef.current = onOpenPictures;
  const show = useCallback((set: LightboxPictures) => (showRef.current ? showRef.current(set) : setZoomed(set)), []);
  const viewOf = useCallback((image: InboxInlineImage | null) => (image && openImageRef.current ? () => openImageRef.current?.(image) : undefined), []);
  /** The message's own pictures, outside its question cards, in reading order, on the one opened. */
  const bodyPictures = useCallback(
    (src: string, alt: string): LightboxPictures => {
      const pictures: LightboxPicture[] = [];
      let index = -1;
      for (const img of bodyRef.current?.querySelectorAll<HTMLImageElement>('img') ?? []) {
        const at = img.getAttribute('src');
        if (!at || refOf(at) === null || img.hasAttribute('data-ib-broken') || img.closest('[data-question-key]')) continue;
        const kept = imageOf(at);
        if (kept && inboxInlineMediaKind(kept.ref)) continue;
        if (index < 0 && at === src) index = pictures.length;
        // The kept file, not the text's copy (a wide picture shows a smaller one there).
        pictures.push({ name: img.alt || kept?.name || 'Picture', alt: img.alt, src: kept ? attachmentPictureUrl(kept.id) : at, open: viewOf(kept) });
      }
      if (index >= 0) return { pictures, index };
      const kept = imageOf(src);
      return { pictures: [{ name: alt || kept?.name || 'Picture', alt, src: kept ? attachmentPictureUrl(kept.id) : src, open: viewOf(kept) }], index: 0 };
    },
    [imageOf, refOf, viewOf],
  );
  /** Open one of the body's images: a computer's lightbox; a phone's viewer for a captured file. False: not one of them. */
  const openImage = useCallback(
    (src: string | null, alt: string): boolean => {
      if (!src || refOf(src) === null) return false;
      // An image that failed to load (outside the project, gone) opens nothing: an empty lightbox helps no one.
      if ([...(bodyRef.current?.querySelectorAll<HTMLImageElement>('img[data-ib-broken]') ?? [])].some((img) => img.getAttribute('src') === src)) {
        // A file the message names opens beside the thread instead, which says why it is not here.
        const named = openFileRefRef.current ? refOf(src) : null;
        if (named) openFileRefRef.current?.({ path: named });
        return true;
      }
      const image = imageOf(src);
      if (!phone && !(image && inboxInlineMediaKind(image.ref) && openImageRef.current)) show(bodyPictures(src, alt));
      else if (image && openImageRef.current) openImageRef.current(image);
      // Not captured: the host's own viewer where it has one (a modal dialog's, which the page's lightbox would sit behind).
      else if (uncapturedRef.current) uncapturedRef.current(src, alt);
      else setFallback({ src, alt });
      return true;
    },
    [imageOf, refOf, phone, show, bodyPictures],
  );
  /** A picture choice's size, recorded when the message was sent, so its card is laid out before the picture loads. */
  const pictureSizeOf = useCallback((src: string) => {
    const image = imageOf(src);
    return image?.width && image.height ? { width: image.width, height: image.height } : null;
    // A new identity when the records change (an older message's pictures are captured on its first open).
  }, [imageOf, message.inline_images]);
  /** One of the body's pictures as a button that opens it (not a question card's, not one that failed). */
  const captions = useContext(ReviewCaptions);
  const markButton = useCallback(
    (img: HTMLImageElement) => {
      // A question card's picture (a picture choice, `Shows:`): the card makes it pick, or opens it with its own button.
      if (img.hasAttribute('data-question-picture')) return;
      const src = img.getAttribute('src');
      const ref = src ? refOf(src) : null;
      if (ref === null || img.hasAttribute('data-ib-broken')) return;
      const image = imageOf(src);
      const name = image?.name ?? ref.split(/[\\/]/).pop() ?? 'image';
      img.setAttribute('role', 'button');
      img.tabIndex = 0;
      img.setAttribute('aria-label', `Open ${name}${img.alt ? `, ${img.alt}` : ''}`);
      if (image) img.setAttribute('data-inline-image', image.id);
      else img.removeAttribute('data-inline-image');
      img.style.cursor = 'zoom-in';
    },
    [imageOf, refOf],
  );
  // Each picture's box, from its recorded size before it loads (no jump as the thread fills in), and the
  // "Show all" of a very long one. Before paint on every render; again when a picture loads, the body's
  // column changes width or the window changes height.
  const openPictures = useRef(new Set<string>());
  const fitImages = useCallback(() => {
    const body = bodyRef.current;
    if (body) syncMessageImages(body, (img) => imageOf(img.getAttribute('src')), openPictures.current);
    if (body && captions) syncReviewCaptions(body, captions, imageOf);
  }, [imageOf, captions]);
  useLayoutEffect(fitImages);
  // A sound or video the text plays: "Open" under it, into the viewer, once the Inbox keeps its file (mediaOpen.ts).
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body) syncMediaOpen(body, (src) => (openImageRef.current ? imageOf(src) : null));
  });
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onLoad = (event: Event) => {
      if (!(event.target instanceof HTMLImageElement)) return;
      // A picture that failed and loaded since (written after its message: PictureRetry) is a button again.
      if (event.target.hasAttribute('data-ib-broken')) {
        event.target.removeAttribute('data-ib-broken');
        markButton(event.target);
      }
      fitImages();
    };
    // Load does not bubble: a capture listener on the body hears every image in it.
    body.addEventListener('load', onLoad, true);
    const onMore = (event: MouseEvent) => {
      const media = mediaOpenTarget(event.target);
      if (media) {
        event.preventDefault();
        event.stopPropagation();
        const image = imageOf(media.getAttribute('src'));
        if (image) openImageRef.current?.(image);
        return;
      }
      const img = toggleMessageImage(event.target, openPictures.current);
      if (!img) return;
      event.preventDefault();
      event.stopPropagation();
      const closing = img.hasAttribute('data-ib-open');
      fitImages();
      // Closed from the bottom of a long picture: its top comes back into view rather than the thread jumping past it.
      if (closing) img.scrollIntoView?.({ block: 'nearest' });
    };
    body.addEventListener('click', onMore);
    window.addEventListener('resize', fitImages);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitImages);
    observer?.observe(body);
    return () => {
      body.removeEventListener('load', onLoad, true);
      body.removeEventListener('click', onMore);
      window.removeEventListener('resize', fitImages);
      observer?.disconnect();
    };
  }, [fitImages, markButton, imageOf]);
  const onImageRef = useRef(onImage);
  onImageRef.current = onImage;
  const onImageClick = useCallback((src: string, alt: string) => (onImageRef.current ? onImageRef.current(src, alt) : void openImage(src, alt)), [openImage]);
  const openSetRef = useRef(onOpenOptionSet);
  openSetRef.current = onOpenOptionSet;
  const openFileRef = useRef(onOpenChoiceFile);
  openFileRef.current = onOpenChoiceFile;
  const messageRef = useRef(message);
  messageRef.current = message;
  /** A picture choice in the file viewer, over its question's choices where the host has that. */
  const viewChoice = useCallback(
    (key: string, choice: number, kept: InboxInlineImage) => {
      if (openSetRef.current) return openSetRef.current(key, choice);
      if (openFileRef.current) return openFileRef.current(key, kept, choice);
      openImageRef.current?.(kept);
    },
    [],
  );
  const canView = () => !!(openSetRef.current || openFileRef.current || openImageRef.current);
  /** A picture choice's Open in viewer, on its tile's hover (a computer's). */
  const onViewChoice = useCallback(
    (key: string, index: number, src: string) => {
      const kept = imageOf(src);
      if (kept) viewChoice(key, index, kept);
    },
    [imageOf, viewChoice],
  );
  /** A picture choice's zoom: a computer's lightbox over its question's choices or its card's pictures; a phone's file viewer (a host's own `onImage` opens it its way). */
  const onZoomChoice = useCallback(
    (key: string, index: number, src: string, alt: string, card?: QuestionPictureSet) => {
      if (onImageRef.current) return onImageClick(src, alt);
      if (!phone) {
        if (card) return show(cardPictures(card, (url) => viewOf(imageOf(url))));
        const question = messageRef.current.questions?.find((q) => q.key === key);
        const set = question && choicePictures(messageRef.current, question.choices, index, canView() ? (choice, kept) => () => viewChoice(key, choice, kept) : undefined);
        return set ? show(set) : onImageClick(src, alt);
      }
      // A card's one picture (a place, a Now or After alone) is a captured file: the viewer. A Now and After pair compares in the lightbox.
      const single = card && !card.steps[card.index]?.before ? imageOf(card.steps[card.index]!.url) : null;
      if (single && openImageRef.current) return openImageRef.current(single);
      if (openSetRef.current) return openSetRef.current(key, index, card);
      if (card) return setZoomed(cardPictures(card));
      // An ordinary thread: the file viewer over the question's choices, as in v0.29.37.
      const image = openFileRef.current ? imageOf(src) : null;
      if (image) return openFileRef.current!(key, image, index);
      const question = messageRef.current.questions?.find((q) => q.key === key);
      const set = question && choicePictures(messageRef.current, question.choices, index);
      if (set) setZoomed(set);
      else onImageClick(src, alt);
    },
    [onImageClick, imageOf, phone, show, viewOf, viewChoice],
  );
  useEffect(() => {
    for (const img of bodyRef.current?.querySelectorAll<HTMLImageElement>('img') ?? []) markButton(img);
  });
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    // Markdown images reach openImage through Viewer's onImageClick; an image in a raw-HTML block has no handler of its own.
    const onClick = (event: MouseEvent) => {
      const img = event.target instanceof HTMLImageElement ? event.target : null;
      if (!img || img.classList.contains('cursor-zoom-in') || img.hasAttribute('data-question-picture')) return;
      if (openImage(img.getAttribute('src'), img.alt)) event.preventDefault();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const img = event.target instanceof HTMLImageElement ? event.target : null;
      if (img && !img.hasAttribute('data-question-picture') && openImage(img.getAttribute('src'), img.alt)) event.preventDefault();
    };
    body.addEventListener('click', onClick);
    body.addEventListener('keydown', onKey);
    // An image that fails to load is not a button (error does not bubble: a capture listener hears it).
    const onError = (event: Event) => {
      const img = event.target instanceof HTMLImageElement ? event.target : null;
      if (!img) return;
      img.setAttribute('data-ib-broken', '');
      img.removeAttribute('role');
      img.removeAttribute('tabindex');
      img.removeAttribute('aria-label');
      img.style.cursor = '';
    };
    body.addEventListener('error', onError, true);
    return () => {
      body.removeEventListener('click', onClick);
      body.removeEventListener('keydown', onKey);
      body.removeEventListener('error', onError, true);
    };
  }, [openImage]);
  return { imageBaseDir, htmlEmbeds, resolveImage, fallback, setFallback, zoomed, setZoomed, onImageClick, onZoomChoice, onViewChoice: phone ? undefined : onViewChoice, pictureSizeOf, refOf };
}
