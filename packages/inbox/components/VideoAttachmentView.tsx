import { forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type RefObject, type SyntheticEvent } from 'react';
import { formatInboxVideoTime, inboxAttachmentKindLabel, inboxVideoMarkOf, inboxVideoMeta, readInboxAttachmentKind, readInboxVideoTime, type InboxAttachmentState, type InboxVideoMark } from '@plannotator/core/inbox-types';
import { paintVideoMark, VideoMarkLayer, type MarkedMoment } from '@plannotator/ui/components/video-marks';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { getIdentity } from '@plannotator/ui/utils/identity';
import { getImageSrc } from '@plannotator/ui/components/ImageThumbnail';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import { InboxApiError } from '../api';
import { useInboxFileSource, type FileSuggestion } from '../fileSource';
import { compareVideoTimes, videoCommentAnnotation, videoFrameName, videoTimeOf } from '../attachments';
import { formatBytes, plural } from '../format';
import { Icon } from '../icons';
import { FileName } from './FileName';
import { Tip } from './Tip';
import { FullScreenCommentBin, FullScreenComposer, FullScreenComposerContext } from './FullScreenComposer';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey } from '@plannotator/ui/utils/commentSubmitKey';
import { markupOf } from '../markup';
import { inboxFileViewerShortcuts } from '../shortcuts/fileViewer.shortcuts';
import { bareKeyAllowed } from '../shortcuts/guards';
import { useShortcutAria, withShortcut } from '../shortcuts/hint';
import { useCommentFiles } from '../commentFiles';
import { fileDraftKey, useRowDraft } from '../fileCommentDrafts';
import { heldRowStart, useHeldRow, type RowSave } from '../heldRowComment';
import { filesSent } from '../heldComments';
import { markImageComposer } from '../pageMarks';
import { AudioScrub, useAudioPeaks } from './AudioPlayer';
import { PlaybackSpeed, readPlaybackRate, writePlaybackRate } from './PlaybackSpeed';
import { InboxComposerField } from './ComposerField';
import { listenVideoStart } from './videoStart';

/** A fresh annotation id. */
function newId(): string {
  return typeof crypto.randomUUID === 'function' ? `ann-vid-${crypto.randomUUID()}` : `ann-vid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The frame a `<video>` shows now, as a JPEG at its own size, or null (no
 * frame decoded yet, no canvas, or a frame the browser will not hand over).
 * The film comes from the Inbox's own origin, so the canvas is never tainted.
 */
export function captureVideoFrame(video: HTMLVideoElement | null, quality = 0.85): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight) return Promise.resolve(null);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(null);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return Promise.resolve(null);
  }
}

export interface VideoAttachmentViewHandle {
  /** Seek to a comment's moment and pause there (a card or a time chip in the panel). */
  seekTo: (annotationId: string) => void;
  /** Whether an Escape from `target` leaves comment mode now (a comment field holding words keeps the key). */
  leavesComment: (target: Element | null) => boolean;
  leaveComment: () => void;
}

/** The height of the browser's own controls at the foot of a film: left to them in comment mode. */
const CONTROLS_HEIGHT = 72;

const initialOf = (name: string) => (name.trim().at(0) ?? '?').toLocaleUpperCase();

/** A frame grabbed for the comment being written: the JPEG and a local URL to show it. */
interface Frame {
  blob: Blob;
  url: string;
}

/**
 * A video attachment in the pane (design record "inbox-video", approved
 * 2026-10-15): the native `<video controls>` fit to the stage, a rail under
 * it with one dot per comment (a click seeks there), and a comment row with
 * the moment, the paused frame and Comment. Typing pauses the film and pins the
 * moment; a click on the moment seeks back to it. On Comment the frame is kept
 * through the markups route and rides the comment, so the agent can Read the
 * moment it cannot watch. A film the browser cannot play shows the Download
 * card. The film streams by HTTP Range from the attachment's `video` route;
 * nothing is read whole.
 *
 * Comment mode (handbook decision 0046, Spaces' behaviour): the row's comment
 * button or C turns it on, as typing a comment does. The film pauses, the
 * pointer over the frame is the comment bubble, a click pins and a drag draws a
 * freehand line (ui's `VideoMarkLayer`); one mark a comment, and its moment is
 * the frame shown when it was placed. The mark is stored as
 * `inboxVideo.mark` and drawn on the frame the agent gets. A comment's mark
 * shows for three seconds from its moment as the film plays, and its bubble
 * opens the comment. Escape with an empty box, Cancel or the button turns it
 * off; so does sending.
 *
 * On a phone the comments list under the rail, and the row opens from
 * "Comment at 1:42" at the foot (the keyboard waits until the box is tapped).
 *
 * A recording (`audio`; the owner's ask, 2026-11-09) is the same view with a
 * player card in place of the film: play / pause, the waveform to scrub
 * (AudioPlayer.tsx), the time, and the same rail, comment row, panel and
 * contract. It has no frame, so no comment mode; its comments carry only the
 * moment.
 */
export const VideoAttachmentView = forwardRef<VideoAttachmentViewHandle, {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  annotations: readonly Annotation[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onMark?: (id: string) => void;
  readOnly: boolean;
  /** `row`: a press of the row's own box (its comment may wait for another computer: heldRowComment.ts). */
  onSave: (annotation: Annotation, row?: RowSave) => Promise<boolean>;
  onError: (message: string) => void;
  phone?: boolean;
  /** A still to show before it plays; absent: the film's first frame. */
  poster?: string;
  /**
   * A suggested comment (the tour's): the first pause fills the box with it and pins that moment and its
   * frame, as typing does; the person keeps it with one press, or writes over it.
   */
  suggestion?: FileSuggestion;
}>(function VideoAttachmentView({ attachment, version, annotations, selectedId, onSelect, onMark = onSelect, readOnly, onSave, onError, phone, poster, suggestion }, ref) {
  /** Full screen's composer (the pane gives it there): the comment row goes inside it. */
  const fullComposer = useContext(FullScreenComposerContext);
  const source = useInboxFileSource();
  const suggested = useRef(false);
  /** A recording: the player card instead of the film, and no frame to grab or draw on. */
  const audio = readInboxAttachmentKind(attachment.kind) === 'audio';
  const videoRef = useRef<HTMLMediaElement | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [duration, setDuration] = useState<number | null>(attachment.duration_ms ? attachment.duration_ms / 1000 : null);
  const enterSavesComment = useConfigValue('enterSavesComment');
  const [current, setCurrent] = useState(0);
  const [ratio, setRatio] = useState(attachment.width && attachment.height ? attachment.width / attachment.height : 16 / 9);
  const [failed, setFailed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [playing, setPlaying] = useState(false);
  /** The speed it plays at: the one picked earlier in this tab, else 1x. */
  const [rate, setRate] = useState(readPlaybackRate);
  // Words, the pinned moment, its frame and its mark the row held when this file last closed: back in it, and
  // read again as it closes.
  const waiting = useRowDraft(() => {
    const kept = files.kept();
    const late = files.flying();
    return readOnly || (sentWords.current === text && kept.length === 0 && late.length === 0) ? null : { kind: 'row', text, markup: null, time: pinned, mark, frame: frameRef.current?.blob ?? null, files: kept, late };
  });
  // A comment of this row on its way to another computer is back in it after a reload too (its frame rides the
  // comment as sent, and a press of exactly it sends that comment again).
  const file = fileDraftKey(attachment.id, version === 'sent' ? attachment.sent_sha256 : 'current');
  const [start] = useState(() => heldRowStart(file, waiting, annotations));
  const [text, setText] = useState(start?.text ?? '');
  const [pinned, setPinned] = useState<number | null>(start?.time ?? null);
  const [frame, setFrame] = useState<Frame | null>(() => (start === waiting && waiting?.frame ? { blob: waiting.frame, url: URL.createObjectURL(waiting.frame) } : null));
  const [mark, setMark] = useState<InboxVideoMark | null>(start?.mark ?? null);
  /** Comment mode: asked for (the button, C) or come with the words being typed; off otherwise. */
  const [commenting, setCommenting] = useState<'asked' | 'typed' | null>(null);
  // Pictures and files added to the comment (the reply box's paperclip, paste and drop): they go with its words.
  const textNow = useRef(text);
  textNow.current = text;
  const files = useCommentFiles({
    initial: start?.files,
    late: start && 'late' in start ? start.late : undefined,
    phone,
    inCard: fullComposer !== null,
    field: () => textRef.current,
    text: { get value() { return textNow.current; }, set: setText },
  });
  /** The row's words as a save took them: the file closing before the save answers (and the row clears) keeps no draft of them. */
  const sentWords = useRef<string | null>(null);
  /** The id the last press sent (a press again of a held comment is that comment). */
  const sentId = useRef('');
  /** `held`: the moment and mark the row holds as it is pressed. */
  const sendRow = async (made: Annotation, held: { time: number; mark: InboxVideoMark | null }) => {
    sentWords.current = text;
    const { annotation, save } = heldRow.write(made, { text, markup: null, ...held, files: filesSent(files.kept(), made) });
    sentId.current = annotation.id;
    const back = files.sending(annotation.images);
    const ok = await onSave(annotation, save);
    if (!ok) {
      sentWords.current = null;
      back();
    }
    return ok;
  };
  const [saving, setSaving] = useState(false);
  /** A phone opens the row from "Comment at 1:42" (open already when it holds kept words). */
  const [composing, setComposing] = useState(start !== null);
  // The `#t` fragment asks for the first frame, a free poster (a recording has none).
  const mediaUrl = source.videoUrl(attachment, version);
  const src = audio ? mediaUrl : `${mediaUrl}#t=0.001`;
  // A recording's waveform: its peaks once decoded (a small file), else the plain bar.
  const peaks = useAudioPeaks(audio ? mediaUrl : '', audio ? (attachment.current?.size ?? attachment.size) : Number.POSITIVE_INFINITY);

  // A frame's local URL is let go once it is replaced or the view goes.
  const frameRef = useRef<Frame | null>(null);
  frameRef.current = frame;
  useEffect(() => () => {
    if (frameRef.current) URL.revokeObjectURL(frameRef.current.url);
  }, []);
  const replaceFrame = useCallback((next: Frame | null) => {
    setFrame((previous) => {
      if (previous && previous !== next) URL.revokeObjectURL(previous.url);
      return next;
    });
  }, []);

  // The speed holds through a new source too (the default is what a load resets to).
  useEffect(() => {
    const media = videoRef.current;
    if (!media) return;
    media.defaultPlaybackRate = rate;
    media.playbackRate = rate;
  }, [rate, failed]);
  const pickRate = (next: number) => {
    setRate(next);
    writePlaybackRate(next);
  };

  const sorted = useMemo(() => [...annotations].filter((a) => readInboxVideoTime(a) !== null).sort(compareVideoTimes), [annotations]);
  const span = duration && Number.isFinite(duration) && duration > 0 ? duration : null;
  const marks: MarkedMoment[] = sorted.flatMap((annotation) => {
    const placedMark = inboxVideoMarkOf(annotation);
    const time = readInboxVideoTime(annotation)!;
    const name = annotation.author ?? getIdentity();
    return placedMark ? [{ id: annotation.id, time, mark: placedMark, initial: initialOf(name), label: `Your comment at ${formatInboxVideoTime(time)}`, active: annotation.id === selectedId }] : [];
  });
  const at = (time: number) => `${Math.min(100, Math.max(0, (time / span!) * 100))}%`;

  const seek = useCallback((time: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    try {
      video.currentTime = time;
    } catch {
      // Not seekable yet: the metadata is still loading.
    }
    setCurrent(time);
  }, []);

  // A comment selected elsewhere (the panel, the chip's list) brings the film to its moment.
  const lastSelected = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId || selectedId === lastSelected.current) return;
    lastSelected.current = selectedId;
    const time = readInboxVideoTime(annotations.find((a) => a.id === selectedId));
    if (time !== null) seek(time);
  }, [selectedId, annotations, seek]);

  // Kept words come back at their moment.
  useEffect(() => {
    if (start?.time != null) seek(start.time);
    // Once, as the row mounts with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A moment what opened it names (a thing to look at "at 0:42": videoStart.ts).
  useEffect(() => listenVideoStart(attachment.id, seek), [attachment.id, seek]);

  /**
   * Pause and pin the moment the comment is about, and grab its frame. A moment pinned with no frame (brought back by
   * a reload) has its frame grabbed there now, the film brought back to it first.
   */
  const pin = useCallback(async (): Promise<Frame | null> => {
    const video = videoRef.current;
    if (pinned !== null && (frameRef.current || audio)) return frameRef.current;
    video?.pause();
    const time = pinned ?? videoTimeOf(video?.currentTime ?? current);
    if (video && videoTimeOf(video.currentTime) !== time) {
      await new Promise<void>((done) => {
        video.addEventListener('seeked', () => done(), { once: true });
        setTimeout(done, 1000);
        seek(time);
      });
    }
    setPinned(time);
    // A recording has no frame: its comment carries the moment only. Nor has a film the seek has not brought back to
    // the moment yet (served from another computer, it can take longer): another moment's frame never goes as this one's.
    const there = video !== null && !video.seeking && videoTimeOf(video.currentTime) === time;
    const blob = audio || !there ? null : await captureVideoFrame(video as HTMLVideoElement);
    const next = blob ? { blob, url: URL.createObjectURL(blob) } : null;
    replaceFrame(next);
    return next;
  }, [pinned, current, replaceFrame, audio, seek]);

  /** How many marks were placed: a frame still being grabbed for an earlier one is dropped. */
  const placed = useRef(0);

  /** A click or a drag on the frame: the mark, at the moment the film shows now. One a comment. */
  const place = async (next: InboxVideoMark) => {
    const video = videoRef.current;
    if (!(video instanceof HTMLVideoElement)) return;
    video.pause();
    const time = videoTimeOf(video.currentTime);
    const turn = ++placed.current;
    setPinned(time);
    setMark(next);
    replaceFrame(null);
    const blob = video.seeking ? null : await captureVideoFrame(video);
    if (blob && turn === placed.current) replaceFrame({ blob, url: URL.createObjectURL(blob) });
  };

  /**
   * The row starts over; its added files go too unless `keepFiles` (they did not ride the comment just saved): then
   * a phone's row stays open with them, as the row beside the thread does, so no file waits out of sight.
   */
  const reset = (keepFiles = false) => {
    placed.current += 1;
    setText('');
    setPinned(null);
    setMark(null);
    setCommenting(null);
    replaceFrame(null);
    if (keepFiles) return;
    setComposing(false);
    files.clear();
  };

  const enterComment = () => {
    videoRef.current?.pause();
    if (pinned === null) void pin();
    else seek(pinned);
    setCommenting('asked');
    // A phone's keyboard waits until the box is tapped.
    if (phone) setComposing(true);
    else requestAnimationFrame(() => textRef.current?.focus({ preventScroll: true }));
  };
  /** Back to playing on a click. Words and their mark stay in the box; an empty box lets go of its moment. */
  const leaveComment = () => {
    setCommenting(null);
    textRef.current?.blur();
    if (textNow.current.trim() === '' && files.ready === 0 && !files.uploading) reset();
  };
  const toggleComment = () => (commenting ? leaveComment() : enterComment());

  const leavesComment = (target: Element | null) => {
    if (!commenting) return false;
    const field = !!target && (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || (target as HTMLElement).isContentEditable);
    return !field || (target === textRef.current && textNow.current.trim() === '');
  };

  useImperativeHandle(ref, () => ({
    seekTo: (id) => {
      const time = readInboxVideoTime(annotations.find((a) => a.id === id));
      if (time !== null) seek(time);
    },
    leavesComment,
    leaveComment,
  }));

  const markable = !audio && !readOnly && !failed;
  const commentKeys = useShortcutAria({ scope: inboxFileViewerShortcuts, action: 'commentVideo' });
  // On the document, so it has the key before the window's C (New message), which stands down once it is used.
  useShortcutScope({
    scope: inboxFileViewerShortcuts,
    target: 'document',
    handlers: {
      commentVideo: {
        // Only while the film is on screen.
        when: (event) => markable && bareKeyAllowed(event) && (videoRef.current?.getClientRects().length ?? 0) > 0,
        handle: toggleComment,
      },
    },
  });

  const markNow = useRef(mark);
  markNow.current = mark;
  const pinnedNow = useRef(pinned);
  pinnedNow.current = pinned;
  // Landed while the row held it: files that did not go with it (ready or still uploading) stay for the next comment.
  const heldRow = useHeldRow(file, annotations, () => ({ text: textNow.current, markup: null, time: pinnedNow.current, mark: markNow.current, files: files.kept() }), (sent) => {
    const keep = files.uploading || files.ready > sent.files.length;
    reset(keep);
    if (keep) files.forget(sent.files);
  });
  useEffect(() => heldRow.typed({ text, markup: null, time: pinned, mark, files: files.kept() }));

  const shownTime = pinned ?? current;
  const canSave = !saving && !files.uploading && (text.trim() !== '' || files.ready > 0);

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const time = pinned ?? videoTimeOf(videoRef.current?.currentTime ?? current);
    let image: ImageAttachment | null = null;
    // A moment brought back by a reload has no frame yet: grabbed there now, as a comment at that moment carries one.
    // A press again of a held comment sends it as it was, its frame too: none is grabbed or kept for it.
    const replay = heldRow.replays({ text, markup: null, time, mark, files: files.kept() });
    const still = replay ? null : (frame ?? (pinned !== null ? await pin() : null));
    if (still) {
      try {
        const blob = mark ? await paintVideoMark(still.blob, mark, getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()) : still.blob;
        const kept = await source.keepMarkup(blob, attachment);
        image = { path: kept.path, name: `${videoFrameName(attachment.name, time)}${mark ? ', marked up' : ''}` };
      } catch (cause) {
        // The comment still goes; only the frame is missing.
        onError(cause instanceof InboxApiError ? `The frame was not kept: ${cause.message}` : 'The frame was not kept; the comment was saved without it.');
      }
    }
    const made = videoCommentAnnotation({ id: newId(), name: attachment.name, time, text: text.trim(), frame: image, mark });
    const added = files.images();
    const ok = await sendRow(added.length > 0 ? { ...made, images: [...(made.images ?? []), ...added] } : made, { time, mark });
    setSaving(false);
    if (ok) reset();
  };

  if (failed) {
    return (
      <div className="ib-docscroll" data-download-card="" data-video-unplayable="">
        <div className="ib-att-t ib-dlcard">
          <span className="ib-fi">
            <Icon name={audio ? 'music' : 'film'} size={18} />
          </span>
          <span className="ib-att-text">
            <FileName name={attachment.name} className="ib-nm" wrap />
            <span className="ib-kd">
              {formatBytes(attachment.current?.size ?? attachment.size)}. This {audio ? 'recording' : 'video'}&rsquo;s format can&rsquo;t play here; download it to open it.
            </span>
          </span>
          {source.writes && (
            <a className="ib-btn ib-pri" href={source.downloadUrl(attachment, version)} download={attachment.name}>
              <Icon name="download" size={14} />
              Download
            </a>
          )}
        </div>
      </div>
    );
  }

  // The moment: following the film, or pinned while a comment is written (then a click goes back to it).
  const chip =
    pinned !== null ? (
      <Tip content={`The comment is pinned at ${formatInboxVideoTime(pinned)}; go back to it`}>
        <button
          type="button"
          className="ib-vtime"
          onClick={() => seek(pinned)}
          aria-label={`Pinned at ${formatInboxVideoTime(pinned)}, go back to it`}
          data-video-time=""
          data-pinned=""
        >
          {formatInboxVideoTime(pinned)}
        </button>
      </Tip>
    ) : (
      <span className="ib-vtime" data-video-time="">
        {formatInboxVideoTime(current)}
      </span>
    );

  // The comment row: under the film beside the thread (a phone opens it from "Comment at"), inside the
  // full-screen composer's Comment tab in full screen.
  const commentCard = (
    <div className="ib-ccard" onPaste={files.onPaste} {...files.drop?.handlers}>
      {files.tiles}
      {files.dropTarget}
      {chip}
      {frame && (
        // `ib-markup` on a marked frame: the pane (unsavedComposers) knows a mark not yet commented.
        <Tip content={mark ? `Your mark at ${formatInboxVideoTime(shownTime)} rides this comment` : `The frame at ${formatInboxVideoTime(shownTime)} rides this comment`}>
          <span className={`ib-vframe${mark ? ' ib-markup' : ''}`} data-video-frame="">
            <img src={frame.url} alt="" />
            {mark && (
              <span className="ib-vpen" aria-hidden="true">
                <Icon name="pen" size={9} />
              </span>
            )}
          </span>
        </Tip>
      )}
      {/* The reply's field (`/` and `$` skills), at the row's one-line size (inbox.css `.ib-crowfield`). */}
      <div className="ib-fcomp-field ib-crowfield">
        <InboxComposerField
          textareaRef={textRef}
          rows={1}
          value={text}
          placeholder={`Comment at ${formatInboxVideoTime(shownTime)}…`}
          ariaLabel={`Comment on ${attachment.name} at ${formatInboxVideoTime(shownTime)}`}
          destination="your comment"
          // An open skill list takes Escape first, even before a query is typed; the pane's Escape comes next.
          escapeClosesMenu
          onChange={(value) => {
            setText(value);
            // Typing pauses the film, pins the moment and is comment mode; clearing the words lets the moment follow
            // the film again, unless comment mode was asked for or a mark is placed (a phone's row opened from
            // "Comment at" keeps its moment until Cancel; full screen's composer has no Cancel).
            if (value.trim() !== '') {
              if (pinned === null) void pin();
              if (markable && !commenting) setCommenting('typed');
            } else if (commenting !== 'asked' && !mark && (!phone || fullComposer)) {
              setPinned(null);
              setCommenting(null);
              replaceFrame(null);
            }
          }}
          onFocus={() => {
            // A phone in full screen's composer: a tap in the comment field is "Comment at" (that button is gone
            // there), so the film pauses and comment mode starts as the field takes focus, not at the first keystroke.
            if (phone && fullComposer && pinned === null) {
              void pin();
              // As typing: cleared words let go of the moment again (this composer has no Cancel).
              if (markable) setCommenting('typed');
            }
          }}
          onKeyDown={(event) => {
            if (isCommentSubmitKey(event, enterSavesComment)) {
              event.preventDefault();
              event.stopPropagation();
              void submit();
            }
          }}
        />
      </div>
      {markable && (
        <Tip content={withShortcut('Comment on the video: click to pin, drag to draw', { scope: inboxFileViewerShortcuts, action: 'commentVideo' })}>
          <button type="button" className="ib-btn ib-cbtn" onClick={toggleComment} data-video-comment-mode="" aria-pressed={commenting !== null} aria-label="Comment on the video" aria-keyshortcuts={commentKeys}>
            <Icon name="comment" size={15} />
          </button>
        </Tip>
      )}
      {files.clip}
      {phone && !fullComposer && (
        <button type="button" className="ib-btn ib-ccancel" onClick={() => reset()} data-video-cancel="">
          Cancel
        </button>
      )}
      <FullScreenCommentBin />
      <button type="button" className="ib-btn ib-pri ib-csave" onClick={() => void submit()} disabled={!canSave} data-video-comment-save="">
        Comment
      </button>
      {files.drop?.cover}
    </div>
  );
  const composer = fullComposer ? (
    <FullScreenComposer
      value={fullComposer}
      noun={audio ? 'recording' : 'video'}
      comment={
        readOnly ? null : (
          <div className="ib-fcomp-comment" data-video-composer="" data-image-composer="">
            {commentCard}
          </div>
        )
      }
    />
  ) : (
    !readOnly &&
    (!phone || composing) && (
      <div ref={markImageComposer} className="ib-imgcompose ib-vidcompose" data-video-composer="" data-image-composer="">
        {commentCard}
      </div>
    )
  );

  // A recording's length is the one its header gave, else the one the player learned.
  const meta = inboxVideoMeta(attachment) || (audio && span !== null ? formatInboxVideoTime(span) : '');

  // The film's and the recording's events alike: the length, the moment, the suggestion on the first pause, a format
  // that can't play.
  const mediaProps = {
    src,
    preload: 'metadata',
    'aria-label': attachment.name,
    'data-video-player': '',
    onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => {
      const media = event.currentTarget;
      if (Number.isFinite(media.duration) && media.duration > 0) setDuration(media.duration);
      if (media instanceof HTMLVideoElement && media.videoWidth && media.videoHeight) setRatio(media.videoWidth / media.videoHeight);
    },
    onDurationChange: (event: SyntheticEvent<HTMLMediaElement>) => {
      const d = event.currentTarget.duration;
      if (Number.isFinite(d) && d > 0) setDuration(d);
    },
    onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => setCurrent(event.currentTarget.currentTime),
    onPlay: () => setPlaying(true),
    onPause: () => {
      setPlaying(false);
      // The first pause, with nothing written yet: the suggestion fills the box, and the moment pins.
      // A phone shows the row only from "Comment at", or in full screen's composer (always there).
      if (!suggestion || suggested.current || readOnly || text.trim() !== '' || (phone && !fullComposer)) return;
      suggested.current = true;
      setText(suggestion.comment);
      void pin();
    },
    onEnded: () => setPlaying(false),
    // A speed picked in the browser's own player menu shows on the button, and holds for the next file.
    onRateChange: (event: SyntheticEvent<HTMLMediaElement>) => {
      const next = event.currentTarget.playbackRate;
      if (next !== rate && Number.isFinite(next) && next > 0) pickRate(next);
    },
    onSeeked: (event: SyntheticEvent<HTMLMediaElement>) => setCurrent(event.currentTarget.currentTime),
    onError: (event: SyntheticEvent<HTMLMediaElement>) => {
      const code = event.currentTarget.error?.code;
      // Aborted by the person (code 1) is not a format problem.
      if (code !== 1) setFailed(true);
    },
  };

  // The film's speed: in a line the Inbox draws, never over the browser's own controls (each browser lays those out its
  // own way, and moves and hides them). The recording's sits in its own player row below.
  const filmSpeed = !audio && <PlaybackSpeed rate={rate} onRate={pickRate} side="top" className="ib-speed-vid" phone={phone} />;
  const phoneMeta = phone && (
    <div className="ib-vmeta" data-video-meta="">
      <span>{meta}</span>
      <span className="ib-sp" />
      <span>{plural(sorted.length, 'comment')}</span>
      {filmSpeed}
    </div>
  );

  // One dot per comment at its moment (a click seeks there and selects it), the comment being written, the playhead.
  const rail = (
    <div className="ib-vrail" role="group" aria-label="Comments on the timeline" data-video-rail="">
      {span !== null &&
        sorted.map((annotation) => {
          const time = readInboxVideoTime(annotation)!;
          return (
            <Tip key={annotation.id} content={`${formatInboxVideoTime(time)}: ${annotation.text ?? ''}`}>
              <button
                type="button"
                className={`ib-vdot${annotation.id === selectedId ? ' ib-on' : ''}`}
                style={{ left: at(time) }}
                onClick={() => {
                  seek(time);
                  onMark(annotation.id);
                }}
                aria-label={`Go to the comment at ${formatInboxVideoTime(time)}`}
                data-video-dot={annotation.id}
              />
            </Tip>
          );
        })}
      {span !== null && pinned !== null && <span className="ib-vdot ib-draft" style={{ left: at(pinned) }} aria-hidden="true" data-video-draft-dot="" />}
      {span !== null && !audio && <span className="ib-vplay" style={{ left: at(current) }} aria-hidden="true" />}
    </div>
  );

  /** Play or pause the recording (its own button: the `<audio>` has no controls of its own). */
  const togglePlay = () => {
    const media = videoRef.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => {});
    else media.pause();
  };

  /** A press or a drag on the recording's bar: the moment moves there, and it plays on if it was playing. */
  const scrubTo = (time: number) => {
    const media = videoRef.current;
    if (!media) return;
    try {
      media.currentTime = time;
    } catch {
      // Not seekable yet: the metadata is still loading.
    }
    setCurrent(time);
  };

  const stageBody = audio ? (
    <div className="ib-audbox" data-audio-player="">
      <audio ref={videoRef as RefObject<HTMLAudioElement>} {...mediaProps} />
      {/* Its name (a phone in full screen shows no header), and its type and length (a phone's length is in the line under the bar). */}
      <div className="ib-audtop">
        <span className="ib-audic" aria-hidden="true">
          <Icon name="music" size={16} />
        </span>
        <span className="ib-audnm">
          <FileName name={attachment.name} />
        </span>
        <span className="ib-audmeta">{[inboxAttachmentKindLabel(attachment.kind, attachment.name, attachment.media_type), phone ? '' : meta].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="ib-audrow">
        <button type="button" className="ib-audplay" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} data-audio-play={playing ? 'playing' : 'paused'}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <div className="ib-audtrack">
          <AudioScrub name={attachment.name} peaks={peaks} current={current} span={span} onSeek={scrubTo} onFocusChange={setFocused}>
            {span !== null && <span className="ib-vplay" style={{ left: at(current) }} aria-hidden="true" />}
          </AudioScrub>
          {rail}
        </div>
        <span className="ib-audtime" data-video-time-now="">
          {formatInboxVideoTime(current)}
          {span !== null && <span className="ib-mut"> / {formatInboxVideoTime(span)}</span>}
        </span>
        <PlaybackSpeed rate={rate} onRate={pickRate} side="bottom" className="ib-speed-aud" phone={phone} />
      </div>
      {phoneMeta}
    </div>
  ) : (
    <div className="ib-vidbox" style={{ '--ib-ar': String(ratio) } as CSSProperties}>
      <div className="relative">
        <video
          ref={videoRef as RefObject<HTMLVideoElement>}
          className="ib-video"
          {...mediaProps}
          controls
          poster={poster}
          playsInline
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        <VideoMarkLayer
          videoRef={videoRef}
          ratio={ratio}
          marks={marks}
          draft={mark}
          initial={initialOf(getIdentity())}
          commenting={commenting !== null}
          controlsHeight={CONTROLS_HEIGHT}
          onMark={(next) => void place(next)}
          onSelect={(id) => {
            seek(readInboxVideoTime(annotations.find((a) => a.id === id)) ?? current);
            onMark(id);
          }}
        />
      </div>
      {phoneMeta}
      {phone ? (
        rail
      ) : (
        // The line under the film: its comments' rail, and the speed at its right end.
        <div className="ib-vidunder" data-video-foot="">
          {rail}
          {filmSpeed}
        </div>
      )}
    </div>
  );

  return (
    <div className={`ib-vidview${phone ? ' ib-vidphone' : ''}${audio ? ' ib-audview' : ''}`} data-video-view={attachment.id} data-audio-view={audio ? attachment.id : undefined}>
      <div className={`ib-vidstage${audio ? ' ib-audstage' : ''}`} data-claims-arrows={focused ? 'true' : undefined}>
        {stageBody}
        {phone && sorted.length > 0 && (
          <div className="ib-vlist" data-video-list="">
            <div className="ib-vlbl">Comments</div>
            {sorted.map((annotation) => {
              const time = readInboxVideoTime(annotation)!;
              const image = markupOf(annotation);
              return (
                <button
                  key={annotation.id}
                  type="button"
                  className={`ib-vcard${annotation.id === selectedId ? ' ib-on' : ''}`}
                  onClick={() => {
                    seek(time);
                    onMark(annotation.id);
                  }}
                  data-video-card={annotation.id}
                >
                  <span className="ib-vtop">
                    <span className="ib-vtime">{formatInboxVideoTime(time)}</span>
                    {image && (
                      <span className="ib-vframe">
                        <img src={getImageSrc(image.path)} alt="" />
                        {/marked up$/.test(image.name) && (
                          <span className="ib-vpen" aria-hidden="true">
                            <Icon name="pen" size={9} />
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                  <span className="ib-vtext">{annotation.text}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {composer}
      {phone && !readOnly && !composing && !fullComposer && (
        <div className="ib-vbar" data-file-foot="">
          <button
            type="button"
            className="ib-btn ib-pri ib-vbig"
            onClick={() => {
              if (suggestion && !suggested.current && text.trim() === '') {
                suggested.current = true;
                setText(suggestion.comment);
              }
              if (markable) enterComment();
              else {
                setComposing(true);
                void pin();
                requestAnimationFrame(() => textRef.current?.focus());
              }
            }}
            data-video-compose=""
          >
            Comment at {formatInboxVideoTime(current)}
          </button>
        </div>
      )}
    </div>
  );
});
