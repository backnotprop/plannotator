import { useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { ImageZoomStage, type FitAxis, type ImageZoomStageHandle, type NaturalBox, type WheelHintGate, type ZoomMode } from '@plannotator/ui/components/ImageZoomStage';
import { rememberViewerBox, useViewerCopy } from '../fittedImage';
import { canPanToward } from '@plannotator/ui/components/imageZoom';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { ImageAnnotator } from '@plannotator/ui/components/ImageAnnotator';
import { getImageSrc } from '@plannotator/ui/components/ImageThumbnail';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import { InboxApiError } from '../api';
import { imageCommentAnnotation, imageFitAxis, WIDE_IMAGE_RATIO } from '../attachments';
import { useInboxFileSource } from '../fileSource';
import { Icon } from '../icons';
import { useClearRows } from '../imageClear';
import { PHONE_QUERY, usePhone, useTouchPhone } from '../phone';
import { Tip } from './Tip';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { addedToComment, markupOf, markupWords, noteOnto } from '../markup';
import { DRAWING_SCREEN, KeptMarkup, markupAddedToast, OverWindow, type Notice } from './Markup';
import { FullScreenCommentBin, FullScreenComposer, FullScreenComposerContext } from './FullScreenComposer';
import { fileDraftKey, useRowDraft } from '../fileCommentDrafts';
import { heldRowStart, useHeldRow, type RowSave } from '../heldRowComment';
import { filesSent } from '../heldComments';
import { toastFloor } from '../toastFloor';
import { useCommentFiles } from '../commentFiles';
import { useAskAgain } from '../askAgain';
import { InboxComposerField } from './ComposerField';
import { isImagePin, parseImageRegion } from '@plannotator/core/image-region';
import type { ZoomSize, ZoomViewport } from '@plannotator/ui/components/imageZoom';
import { whenIdle } from '../fileStage';
import { lazyPart, usePartReady } from '../lazyParts';
import { CommentPinIcon } from '@plannotator/ui/components/CommentPinIcon';

/** The pins and boxes on the picture, fetched while idle once a picture shows, or on first use, and drawn at once when in. */
const Boxes = lazyPart(() => import('./imageBoxes'));

/** A fresh annotation id. */
function newId(): string {
  return typeof crypto.randomUUID === 'function' ? `ann-img-${crypto.randomUUID()}` : `ann-img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function stem(name: string): string {
  return name.replace(/\.[^.]+$/, '') || name;
}

/**
 * What a phone's swipe over the image asks it (the pane's `useFileSwipe`,
 * approval "inbox-image-swipe"): whether the image can still pan the way a
 * swipe goes (zoomed, or a panorama: it pans to its edge first, then the
 * next swipe that way steps), and whether a drag down may close it (at Fit,
 * at its top).
 */
export interface ImageSwipeEdges {
  /** 1: the finger moves left (the next file); -1: right. True while the image has more to show that way. */
  keeps(dir: 1 | -1): boolean;
  canDismiss(): boolean;
}

/** The scale beside Fit / Actual size: "37%", "250%". */
export function zoomPercent(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}

/**
 * An image attachment in the pane: the image on a quiet stage, and a comment
 * box under it. The stage is ui's `ImageZoomStage`, the lightbox's: Ctrl/⌘ +
 * wheel and a trackpad pinch zoom about the pointer, a plain wheel scrolls an
 * image larger than the stage (and zooms one that fits), a drag or one finger
 * pans, two fingers pinch, a double click toggles Fit and 2×, Fit to 800%.
 * The size bar shows the scale beside Fit / Actual size, which reset it.
 * Transforms only, so a gesture never lays anything out. "Mark up" opens
 * Plannotator's image annotator (pen, arrow, circle) over the whole window;
 * its ✓ (or Enter) adds the drawing to the reply at once, as its own comment
 * (approval "inbox-markup-flow"): the drawing stays laid over the image, the
 * window's toast says so with Undo, and the comment box keeps its picture
 * (click: draw again; ×: take it out) beside "Note (optional)", whose words go
 * onto that same comment, and Comment lit: pressed with no words it leaves the
 * comment as just the drawing and clears the box. Escape cancels a drawing. Selecting a comment with a
 * drawing lays the drawing over the image in the image's own transform, so it
 * stays aligned at any zoom. The image is drawn only by `<img src>` from the
 * attachment's route.
 *
 * The comment box is one floating row on the stage (in its own grid row, so
 * it never covers the image): the words, Mark up, Comment.
 *
 * The pane keys it by attachment, so the comment box is never carried to the
 * next file and every file opens at Fit, except one the reader set to Actual
 * size (the pane remembers that per file: `initialFit`, `onFitChange`; a
 * gesture's zoom is not remembered). A tall screenshot fits its width (read
 * from the top) and a panorama its height (read from the left); pinch out
 * shows the whole image. ← → and ] [ always step files, zoomed or not: the
 * focused stage takes only ↑ ↓, Page Up / Down, Home / End and Space to pan.
 * A horizontal swipe on the image shown at Fit steps (`onSwipe`), nowhere else;
 * on a phone in full screen the pane's follow swipe does instead, asking the
 * image whether it pans first (`edgesRef`) and hearing when it is shown
 * (`onShown`). On a phone standing up, Fit and the pan's limits work between
 * the floating bars and the option card (`useClearRows`), so the image is never
 * left under them; zoomed in it still slides under them.
 */
export function ImageAttachmentView({
  attachment,
  version,
  annotations,
  selectedId,
  readOnly,
  onSave,
  onError,
  initialFit,
  onFitChange,
  onSwipe,
  edgesRef,
  onShown,
  wheelHint,
  suggestion,
  onSelect,
  onRemove,
  onNotice,
}: {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  annotations: readonly Annotation[];
  selectedId: string | null;
  readOnly: boolean;
  /** `row`: a press of the row's own box (its comment may wait for another computer: heldRowComment.ts). */
  onSave: (annotation: Annotation, row?: RowSave) => Promise<boolean | 'not-saved'>;
  onError: (message: string) => void;
  /** Fit or Actual size when it opens (the pane's memory of this file). */
  initialFit?: 'fit' | 'actual';
  onFitChange?: (fit: 'fit' | 'actual') => void;
  /** A swipe across the fitted image: 1 next file, -1 previous (where the pane's follow swipe is off: not a phone in full screen). */
  onSwipe?: (dir: 1 | -1) => void;
  /** Filled with what the pane's follow swipe asks the image (`ImageSwipeEdges`); emptied when it goes. */
  edgesRef?: MutableRefObject<ImageSwipeEdges | null>;
  /** The image is on screen (loaded and laid out once), or could not be shown: a swipe's picture of it can go. */
  onShown?: () => void;
  /** The pane's "⌘ + scroll to zoom" gate, so the hint shows once per viewer open, not once per file (#2127). */
  wheelHint?: WheelHintGate;
  /** A suggested comment the box opens with (the tour's): kept with one press, or written over. */
  suggestion?: string;
  /** Select a comment (a drawing just added is selected, so it stays on the image). */
  onSelect?: (id: string | null) => void;
  /** Take a comment out of the reply (the drawing's × and the toast's Undo). */
  onRemove?: (id: string) => Promise<void> | void;
  /** The window's toast ("Markup added to your reply · Undo"). */
  onNotice?: Notice;
}) {
  /** Full screen's composer (the pane gives it there): the comment row goes inside it. */
  const composer = useContext(FullScreenComposerContext);
  const [mode, setMode] = useState<ZoomMode>(initialFit ?? 'fit');
  const [scale, setScale] = useState<number | null>(null);
  const enterSavesComment = useConfigValue('enterSavesComment');
  // The pane remembers Fit / Actual size per file: told after each change, never from inside a state update. A gesture's zoom counts as Fit.
  const fit: 'fit' | 'actual' = mode === 'actual' ? 'actual' : 'fit';
  const reportedFit = useRef(fit);
  const onFitChangeRef = useRef(onFitChange);
  onFitChangeRef.current = onFitChange;
  useEffect(() => {
    if (reportedFit.current === fit) return;
    reportedFit.current = fit;
    onFitChangeRef.current?.(fit);
  }, [fit]);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  // Words (and a drawing) the box held when this file last closed: back in it, and read again as it closes.
  const waiting = useRowDraft(() => {
    const files = commentFiles.kept();
    const late = commentFiles.flying();
    return readOnly || (sentWords.current === text && files.length === 0 && late.length === 0) ? null : { kind: 'row', text, markup, box: boxPending, files, late };
  }, (row) => {
    if (readOnly || saving || annotating || kept || boxPending || boxDraft || markup || text.trim() !== '' || commentFiles.uploading || commentFiles.kept().length > 0) return false;
    const now = heldRowStart(file, row, annotations);
    if (!now) return true;
    sentWords.current = null;
    setText(now.text);
    setMarkup(now.markup ?? null);
    if (row.box) {
      setBoxPending(row.box);
      setBoxing(true);
    }
    commentFiles.restore(now.files ?? [], []);
    return true;
  });
  // A comment of this row on its way to another computer is back in it after a reload too.
  const file = fileDraftKey(attachment.id, version === 'sent' ? attachment.sent_sha256 : 'current');
  const [start] = useState(() => heldRowStart(file, waiting, annotations));
  const [text, setText] = useState(start?.text ?? suggestion ?? '');
  const [markup, setMarkup] = useState<ImageAttachment | null>(start?.markup ?? null);
  /** The row's words as a save took them: the file closing before the save answers (and the row clears) keeps no draft of them. */
  const sentWords = useRef<string | null>(null);
  /** The id the last press sent (a press again of a held comment is that comment). */
  const sentId = useRef('');
  /** `drawn`: the drawing the row holds as it is pressed; undefined for a note onto a comment already listed. */
  const sendRow = async (made: Annotation, drawn?: ImageAttachment | null) => {
    sentWords.current = text;
    const { annotation, save } = drawn !== undefined ? heldRow.write(made, { text, markup: drawn, files: filesSent(commentFiles.kept(), made) }) : { annotation: made, save: undefined };
    sentId.current = annotation.id;
    const back = commentFiles.sending(annotation.images);
    const ok = await onSave(annotation, save);
    if (!ok) {
      sentWords.current = null;
      back();
    }
    return ok;
  };
  // The drawing the ✓ just added to the reply: its comment's id, for a note, a redraw or ×.
  const [kept, setKept] = useState<{ id: string; image: ImageAttachment } | null>(null);
  // One drawing per opening of the drawing screen: set as it opens, taken by the first ✓ or Enter. ui calls
  // onAccept once per press, each after its own encode, so a later press (even one landing after the first
  // drawing is in the reply) adds nothing.
  const acceptable = useRef(false);
  const [annotating, setAnnotating] = useState(false);
  useEffect(() => {
    if (annotating) acceptable.current = true;
  }, [annotating]);
  const [saving, setSaving] = useState(false);
  // The spot tool (approval "image-region-comments", the lightbox's Comment): a click pins a spot, a drag draws a box, and the comment goes there.
  const startBox = start && 'box' in start ? (start.box ?? null) : null;
  const [boxing, setBoxing] = useState(startBox !== null);
  const [boxDraft, setBoxDraft] = useState<NaturalBox | null>(null);
  const [boxPending, setBoxPending] = useState<NaturalBox | null>(startBox);
  const [boxView, setBoxView] = useState<{ view: ZoomViewport; stage: ZoomSize; eased: boolean } | null>(null);
  const boxed = annotations.some((a) => a.imageRegion != null);
  const boxesReady = usePartReady(Boxes, boxing || boxed);
  const spots = !readOnly && natural !== null;
  useEffect(() => (spots && !Boxes.isLoaded() ? whenIdle(() => void Boxes.preload().catch(() => {})) : undefined), [spots]);
  const boxingRef = useRef(boxing);
  boxingRef.current = boxing;
  // The stage's viewport, kept without a render until boxes are drawn (every pan and zoom reports one).
  const lastView = useRef<{ view: ZoomViewport; stage: ZoomSize; eased: boolean } | null>(null);
  const boxesOn = boxing || boxed;
  const boxesOnRef = useRef(boxesOn);
  boxesOnRef.current = boxesOn;
  useEffect(() => {
    if (boxesOn) setBoxView(lastView.current);
  }, [boxesOn]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const zoomRef = useRef<ImageZoomStageHandle>(null);
  const source = useInboxFileSource();
  const src = source.imageUrl(attachment, version);

  // Another version of the same file: fitted again.
  const shownVersion = useRef(version);
  useEffect(() => {
    if (shownVersion.current === version) return;
    shownVersion.current = version;
    setMode('fit');
    setScale(null);
    setNatural(null);
    setFailed(false);
  }, [version]);

  // A picture that could not arrive (the line was down, the Inbox stopped for a moment) is asked for again, and drawn
  // in place of the notice once it comes.
  useAskAgain(failed ? src : null, () => pictureArrives(src), () => setFailed(false));

  // The pane's follow swipe asks the image whether it pans first, and whether a drag down closes.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const naturalRef = useRef(natural);
  naturalRef.current = natural;
  useEffect(() => {
    if (!edgesRef) return;
    edgesRef.current = {
      keeps: (dir) => boxingRef.current || canPanToward(zoomRef.current?.visibleBox() ?? null, naturalRef.current?.width ?? 0, dir),
      canDismiss: () => {
        if (modeRef.current !== 'fit' || boxingRef.current) return false;
        // A tall screenshot fitted to its width reads from the top: a drag down further down it is a pan back up.
        const box = zoomRef.current?.visibleBox() ?? null;
        return box === null || box.y <= 1;
      },
    };
    return () => {
      edgesRef.current = null;
    };
  }, [edgesRef]);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  useEffect(() => {
    if (!natural && !failed) return;
    // A frame after the image is laid out at its Fit, so nothing shows between a swipe's picture and the image.
    const frame = requestAnimationFrame(() => onShownRef.current?.());
    return () => cancelAnimationFrame(frame);
  }, [natural, failed]);

  // Fit's axis (`imageFitAxis`, the swipe's neighbour picture's too): a panorama keeps a readable height from the left,
  // whole on a phone; a tall screenshot fits its width from the top.
  const phone = usePhone();
  // Pictures and files added to the comment (the reply box's paperclip, paste and drop): they go with its words.
  const textNow = useRef(text);
  textNow.current = text;
  const commentFiles = useCommentFiles({
    initial: start?.files,
    late: start && 'late' in start ? start.late : undefined,
    phone,
    inCard: composer !== null,
    field: () => textRef.current,
    text: { get value() { return textNow.current; }, set: setText },
  });
  const markupNow = useRef(markup);
  markupNow.current = markup;
  const heldRow = useHeldRow(
    file,
    annotations,
    () => ({ text: textNow.current, markup: markupNow.current, files: commentFiles.kept() }),
    (sent) => {
      setText('');
      setMarkup(null);
      // Files that did not go with it (ready or still uploading) stay for the next comment.
      commentFiles.forget(sent.files);
    },
  );
  useEffect(() => heldRow.typed({ text, markup, files: commentFiles.kept() }));
  const wide = natural !== null && natural.width > natural.height * WIDE_IMAGE_RATIO;
  const tall = natural !== null && natural.height > natural.width * 2;
  const fitAxis: FitAxis = natural ? imageFitAxis(natural, phone) : 'contain';
  // A touch phone draws on the picture full screen, zoomable, opening on the part the viewer showed.
  const touchPhone = useTouchPhone();
  const [drawFrom, setDrawFrom] = useState<NaturalBox | null>(null);
  useLayoutEffect(() => {
    setDrawFrom(annotating && touchPhone ? (zoomRef.current?.visibleBox() ?? null) : null);
  }, [annotating, touchPhone]);

  // The stage's own padding (28 px, 12 on a phone) is what Fit leaves around the image.
  const stageRef = useRef<HTMLDivElement>(null);
  const [pad, setPad] = useState<number | null>(null);
  const { probe: clearProbe, clear } = useClearRows();
  // Read again when the phone breakpoint is crossed (the padding changes with it).
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const read = () => {
      const value = parseFloat(getComputedStyle(stage).paddingTop);
      setPad(Number.isFinite(value) ? value : 0);
      // The box Fit draws in: the copy for it is chosen here, and the read-ahead chooses the same (fittedImage.ts).
      const inner = Number.isFinite(value) ? 2 * value : 0;
      rememberViewerBox({ width: stage.clientWidth - inner, height: stage.clientHeight - inner });
    };
    read();
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(PHONE_QUERY);
    query.addEventListener?.('change', read);
    return () => query.removeEventListener?.('change', read);
  }, []);
  // At Fit a copy about the drawn size while the recorded size holds; the original once a zoom needs it (fittedImage.ts).
  const drawn = useViewerCopy(src, attachment, version, pad !== null, natural !== null, phone);

  // Ctrl + wheel (a pinch) and Safari's gesture events over the size bar or the
  // chip must not zoom the page; the stage zooms the image from its own listeners.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };
    const onGesture = (event: Event) => event.preventDefault();
    stage.addEventListener('wheel', onWheel, { passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) stage.addEventListener(type, onGesture, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) stage.removeEventListener(type, onGesture);
    };
  }, []);

  // A horizontal swipe on the image at Fit: more than 60 px across, less than 40 px up or down (a panorama fitted to its height pans instead).
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const swipes = onSwipe !== undefined && mode === 'fit' && fitAxis !== 'height' && !boxing;
  // Escape lets go of the box being commented, then the tool, before the viewer's own Escape.
  useEffect(() => {
    if (!boxing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || (boxPending && text.trim())) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (boxPending) setBoxPending(null);
      else setBoxing(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [boxing, boxPending, text]);

  // A selected comment that carries a drawing shows the drawing over the image.
  const selected = selectedId ? annotations.find((a) => a.id === selectedId) : undefined;
  const selectedMarkup = markupOf(selected);
  // The kept drawing's comment as it reads now; gone once removed (the panel, Undo) or sent, and the box lets it go.
  const keptNow = kept ? annotations.find((a) => a.id === kept.id) ?? null : null;
  useEffect(() => {
    if (kept && !keptNow) setKept(null);
  }, [kept, keptNow]);
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => setShowOriginal(false), [selectedId]);
  const showingMarkup = selectedMarkup !== null && !showOriginal && !failed;
  const markupSrc = showingMarkup ? getImageSrc(selectedMarkup!.path) : null;

  const submit = async () => {
    const words = text.trim();
    if (saving || commentFiles.uploading) return;
    const added = commentFiles.images();
    // A note: onto the drawing the ✓ added, the same comment.
    if (kept && keptNow) {
      // Nothing to add: the ✓ already made the comment, just the drawing; the box is done with it.
      if (!words && !markup && added.length === 0) {
        setText('');
        setKept(null);
        return;
      }
      // (A redraw whose save failed waits as `markup`: it goes with the note.)
      setSaving(true);
      const images = markup ? [markup, ...addedToComment(keptNow)] : (keptNow.images ?? []);
      const ok = await sendRow({ ...keptNow, text: noteOnto(keptNow, words), ...(markup || added.length > 0 ? { images: [...images, ...added] } : {}) });
      setSaving(false);
      if (ok) {
        setText('');
        setMarkup(null);
        setKept(null);
        commentFiles.clear();
      }
      return;
    }
    if (!words && !markup && added.length === 0) return;
    setSaving(true);
    const region = boxPending && natural ? parseImageRegion({ v: 1, src: attachment.ref ?? attachment.name, sourceLine: null, box: boxPending, naturalWidth: natural.width, naturalHeight: natural.height }) : null;
    const annotation = {
      ...imageCommentAnnotation({ id: newId(), name: attachment.name, text: markupWords(words, markup !== null), markup }),
      ...(region ? { imageRegion: region } : {}),
    };
    const ok = await sendRow(added.length > 0 ? { ...annotation, images: [...(annotation.images ?? []), ...added] } : annotation, markup);
    setSaving(false);
    if (ok) {
      setText('');
      setMarkup(null);
      setBoxPending(null);
      commentFiles.clear();
    }
  };

  /** Take the added drawing out of the reply (its × or the toast's Undo). */
  const removeKept = (id: string) => {
    setKept((current) => (current?.id === id ? null : current));
    onSelect?.(null);
    void onRemove?.(id);
  };

  /**
   * The ✓: the drawing goes into the reply now, as its own comment (a redraw
   * replaces the picture of the comment already added). Words already typed go
   * with it; with none, the box offers a note for the same comment, and its lit
   * Comment finishes the comment as it is.
   */
  const addDrawing = async (image: ImageAttachment) => {
    const words = text.trim();
    // A redraw: the comment as it reads now, its picture replaced (and any words typed, as a note).
    const redraw = kept && keptNow ? keptNow : null;
    let id = redraw?.id ?? newId();
    // Pictures and files added in the box go with the words typed (with none, they wait for the note).
    const added = words && !commentFiles.uploading ? commentFiles.images() : [];
    const made = redraw ? { ...redraw, text: noteOnto(redraw, words), images: [image, ...addedToComment(redraw)] } : imageCommentAnnotation({ id, name: attachment.name, text: markupWords(words, true), markup: image });
    const ok = await sendRow(added.length > 0 ? { ...made, images: [...(made.images ?? []), ...added] } : made, redraw ? undefined : image);
    if (!ok) {
      // Not saved (the error shows): the drawing waits in the box for Comment, as before.
      setMarkup(image);
      return;
    }
    if (!redraw) id = sentId.current;
    setMarkup(null);
    setText('');
    if (added.length > 0) commentFiles.clear();
    setKept(words ? null : { id, image });
    onSelect?.(id);
    // A new comment says so, with Undo; a redraw only replaced the picture (Undo would take the whole comment).
    if (!redraw && ok === true) onNotice?.(markupAddedToast(() => removeKept(id)));
  };

  // The comment row: at the image's foot beside the thread, inside the full-screen composer's Comment tab in full screen.
  const commentCard = (
    <div className="ib-ccard" onPaste={commentFiles.onPaste} {...commentFiles.drop?.handlers}>
      {commentFiles.tiles}
      {commentFiles.dropTarget}
      {kept && <KeptMarkup image={kept.image} onRedraw={() => setAnnotating(true)} onRemove={() => removeKept(kept.id)} />}
      {markup && (
        <Tip content="Your marked-up copy rides this comment">
          <span className="ib-markup">
            <img src={getImageSrc(markup.path)} alt="Your marked-up copy" />
            <button type="button" onClick={() => setMarkup(null)} aria-label="Remove the marked-up copy">
              <Icon name="x" size={10} />
            </button>
          </span>
        </Tip>
      )}
      {/* The reply's field (`/` and `$` skills), at the row's one-line size (inbox.css `.ib-crowfield`). */}
      <div className="ib-fcomp-field ib-crowfield">
        <InboxComposerField
          textareaRef={textRef}
          rows={1}
          value={text}
          onChange={setText}
          placeholder={kept ? 'Note (optional)' : markup ? 'What should change?' : boxPending ? (isImagePin(boxPending) ? 'Comment on this spot…' : 'Comment on this box…') : 'Comment on this image…'}
          ariaLabel={kept ? `A note with your drawing on ${attachment.name}` : `Comment on ${attachment.name}`}
          destination="your comment"
          // An open skill list takes Escape first, even before a query is typed; the row's own Escape comes next.
          escapeClosesMenu
          onKeyDown={(event) => {
            if (isCommentSubmitKey(event, enterSavesComment)) {
              event.preventDefault();
              event.stopPropagation();
              void submit();
              return;
            }
            // Escape leaves the field first (approval "inbox-keyboard-shortcuts": one layer per Escape): focus goes
            // to the file's pane, the words stay; the next Escape is the pane's. Full screen's Escape ladder has
            // this rung already (AttachmentPane, "Left the comment box."); beside the thread it is this one.
            if (event.key === 'Escape' && !isImeCompositionKey(event) && !event.defaultPrevented) {
              const paneEl = event.currentTarget.closest<HTMLElement>('[data-attachment-pane]');
              if (!paneEl || paneEl.closest('[data-full-view]')) return;
              event.preventDefault();
              event.stopPropagation();
              paneEl.focus({ preventScroll: true });
            }
          }}
        />
      </div>
      <span className="ib-cbtns">
        <Tip content={`${markup || kept ? 'Redraw' : 'Mark up'}: draw on the image (pen, arrow, circle)`}>
          <button type="button" className="ib-btn ib-cbtn" onClick={() => setAnnotating(true)} disabled={failed} data-markup-open="" aria-label={markup || kept ? 'Redraw' : 'Mark up'}>
            <Icon name="pen" size={15} />
          </button>
        </Tip>
        <Tip content={boxing ? 'Click a spot, or drag over an area. Esc stops' : 'Comment on a spot or an area of the image'}>
          <button
            type="button"
            className="ib-btn ib-cbtn"
            aria-pressed={boxing}
            aria-label="Comment on a spot"
            disabled={failed || !natural}
            data-image-box=""
            onClick={() => {
              setBoxing((on) => !on);
              setBoxDraft(null);
              setBoxPending(null);
            }}
          >
            <CommentPinIcon />
          </button>
        </Tip>
      </span>
      {commentFiles.clip}
      <FullScreenCommentBin />
      <button
        type="button"
        className="ib-btn ib-pri ib-csave"
        onClick={() => void submit()}
        // A drawing the ✓ added lights it with no words: pressed, the comment is made with just the drawing.
        disabled={saving || commentFiles.uploading || (!kept && !text.trim() && !markup && commentFiles.ready === 0)}
        data-image-comment-save=""
      >
        Comment
      </button>
      {commentFiles.drop?.cover}
    </div>
  );

  return (
    <div className="ib-imgview" data-image-view={attachment.id}>
      <div
        className="ib-imgstage"
        ref={stageRef}
        data-fit={mode}
        data-tall={tall ? 'true' : 'false'}
        data-wide={wide ? 'true' : undefined}
        data-src={markupSrc ?? src}
        onKeyDown={(event) => {
          // The focused stage pans with the browser's scroll keys; ← → stay stepping.
          const zoom = zoomRef.current;
          if (!zoom?.element || event.target !== zoom.element) return;
          if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
          if (zoom.scrollKey(event.key, event.shiftKey, false)) event.preventDefault();
        }}
        onTouchStart={
          swipes
            ? (event) => {
                const touch = event.touches[0];
                swipeStart.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
              }
            : undefined
        }
        onTouchMove={
          swipes
            ? (event) => {
                // A second finger is a pinch, never a swipe.
                if (event.touches.length > 1) swipeStart.current = null;
              }
            : undefined
        }
        onTouchEnd={
          swipes
            ? (event) => {
                const start = swipeStart.current;
                swipeStart.current = null;
                const touch = event.changedTouches[0];
                if (!start || !touch || event.touches.length > 0) return;
                const dx = touch.clientX - start.x;
                const dy = touch.clientY - start.y;
                if (Math.abs(dx) > 60 && Math.abs(dy) < 40) onSwipe!(dx < 0 ? 1 : -1);
              }
            : undefined
        }
      >
        <div className="ib-imgclear" ref={clearProbe} aria-hidden="true" data-image-clear="" />
        {showingMarkup && (
          <div className="ib-imgshowing" data-showing-markup="">
            <Icon name="pen" size={13} />
            Your marked-up copy
            <button type="button" className="ib-vlink" onClick={() => setShowOriginal(true)}>
              Show the image
            </button>
          </div>
        )}
        <div className="ib-imgbar">
          {/* Both read-outs keep their room from the first frame (inbox.css), so the bar never moves when the size arrives. */}
          <span className="ib-imgsize" aria-hidden={natural ? undefined : true} data-image-size="">
            {natural ? `${natural.width} × ${natural.height}` : ''}
          </span>
          {natural && scale !== null ? (
            <span className="ib-imgsize ib-imgzoom" data-image-zoom="">
              <span className="sr-only">Zoom </span>
              {zoomPercent(scale)}
            </span>
          ) : (
            <span className="ib-imgsize ib-imgzoom" aria-hidden="true" />
          )}
          <Tip content={mode === 'fit' ? 'Show the image at its own size' : 'Fit the image to the pane'}>
            <button
              type="button"
              className="ib-btn ib-ghost ib-sm"
              onClick={() => setMode((v) => (v === 'fit' ? 'actual' : 'fit'))}
              disabled={!natural}
              aria-pressed={mode !== 'fit'}
              data-image-fit=""
            >
              <Icon name={mode === 'fit' ? 'expand' : 'collapse'} size={13} />
              {mode === 'fit' ? 'Actual size' : 'Fit'}
            </button>
          </Tip>
        </div>
        {failed ? (
          <div className="ib-error" role="alert" style={{ alignSelf: 'center' }}>
            This image could not be shown. Download it from the header to open it elsewhere.
          </div>
        ) : (
          pad !== null && (
            <ImageZoomStage
              ref={zoomRef}
              key={src}
              src={src}
              preview={drawn.preview}
              size={drawn.size}
              alt={attachment.name}
              label={`Image: ${attachment.name}`}
              mode={mode}
              onModeChange={setMode}
              onScaleChange={setScale}
              padding={pad}
              fitAxis={fitAxis}
              clear={clear}
              radius={4}
              className="ib-zoomstage"
              imageClassName="ib-zoomimg"
              stageAttributes={{ 'data-image-zoom-stage': mode }}
              wheelHint={wheelHint}
              onImageLoad={setNatural}
              onImageError={() => setFailed(true)}
              drawing={boxing}
              onDraw={
                boxing
                  ? (draw) => {
                      if (draw.phase === 'move') setBoxDraft(draw.box);
                      else {
                        setBoxDraft(null);
                        if (draw.phase === 'end' && draw.box) {
                          setBoxPending(draw.box);
                          onSelect?.(null);
                          requestAnimationFrame(() => textRef.current?.focus());
                        }
                      }
                    }
                  : undefined
              }
              onViewChange={(view, stage, eased) => {
                lastView.current = { view, stage, eased };
                if (boxesOnRef.current) setBoxView(lastView.current);
              }}
              overlay={
                markupSrc ? <img className="ib-zoommarkup" src={markupSrc} alt={`${attachment.name}, marked up`} draggable={false} data-markup-overlay="" /> : null
              }
            >
              {(boxing || boxed) && boxesReady && (
                <Boxes.Part annotations={annotations} view={boxView} selectedId={selectedId} draft={boxDraft} pending={boxPending} drawing={boxing} onPick={(id) => onSelect?.(id)} />
              )}
            </ImageZoomStage>
          )
        )}
      </div>
      {composer ? (
        <FullScreenComposer value={composer} noun="image" comment={readOnly ? null : <div className="ib-fcomp-comment" data-image-composer="">{commentCard}</div>} />
      ) : (
        !readOnly && (
          <div ref={toastFloor} className="ib-imgcompose" data-image-composer="">
            {commentCard}
          </div>
        )
      )}
      <OverWindow>
        <ImageAnnotator
          imageSrc={src}
          isOpen={annotating}
          escapeCancels={DRAWING_SCREEN.escapeCancels}
          hint={DRAWING_SCREEN.hint}
          zoomable={touchPhone || undefined}
          initialBox={drawFrom}
          onClose={() => {
            setAnnotating(false);
            requestAnimationFrame(() => textRef.current?.focus());
          }}
          onAccept={async (blob, hasDrawings) => {
            // Nothing drawn: nothing to keep; the comment box stays as it was.
            if (!hasDrawings || !acceptable.current) return;
            acceptable.current = false;
            try {
              const keptFile = await source.keepMarkup(blob, attachment);
              await addDrawing({ path: keptFile.path, name: `${stem(attachment.name)}, marked up` });
            } catch (cause) {
              onError(cause instanceof InboxApiError ? cause.message : 'The drawing was not kept.');
            }
          }}
        />
      </OverWindow>
    </div>
  );
}

/** Resolves once the picture at `src` has arrived (it is then in the browser's memory, so the stage draws it at once). */
function pictureArrives(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('The picture did not arrive.'));
    img.src = src;
  });
}
