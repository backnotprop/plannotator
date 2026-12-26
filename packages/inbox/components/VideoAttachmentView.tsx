import { useMachineBacks, useOnMachineBack } from '../data/machineBack';
import { machineOf } from '../inboxUrl';
import { forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { formatInboxVideoStretch, formatInboxVideoTime, inboxVideoMarkOf, inboxVideoMeta, inboxVideoWhen, readInboxAttachmentKind, readInboxVideoEnd, readInboxVideoTime, type InboxAttachmentState, type InboxVideoMark } from '@plannotator/core/inbox-types';
import { paintVideoMark, VideoMarkLayer, type MarkedMoment } from '@plannotator/ui/components/video-marks';
import { filmTime, playStretch, seekFilm, VideoPlayer, type FilmComment } from '@plannotator/ui/components/video-timeline';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { getIdentity } from '@plannotator/ui/utils/identity';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import { frameNotKept, useInboxFileSource, type FileSuggestion } from '../fileSource';
import { compareVideoTimes, shownSha as bytesShown, videoCommentAnnotation, videoFrameName, videoTimeOf } from '../attachments';
import { formatBytes } from '../format';
import { Icon } from '../icons';
import { FileName } from './FileName';
import { Tip } from './Tip';
import { FullScreenCommentBin, FullScreenComposer, FullScreenComposerContext } from './FullScreenComposer';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey } from '@plannotator/ui/utils/commentSubmitKey';
import { inboxFileViewerShortcuts } from '../shortcuts/fileViewer.shortcuts';
import { bareKeyAllowed } from '../shortcuts/guards';
import { useShortcutAria, withShortcut } from '../shortcuts/hint';
import { useCommentFiles } from '../commentFiles';
import { fileDraftKey, keepRowWords, readRowWords, useRowDraft } from '../fileCommentDrafts';
import { heldRowStart, useHeldRow, type RowSave } from '../heldRowComment';
import { filesSent } from '../heldComments';
import { markImageComposer } from '../pageMarks';
import { FilmCards } from './FilmCards';
import { captureVideoFrame, frameAt, frameOf, type Frame, useStuckFilm } from './filmFrame';
import { RecordingStage } from './RecordingStage';
import { PlaybackSpeed, readPlaybackRate, writePlaybackRate } from './PlaybackSpeed';
import { InboxComposerField } from './ComposerField';
import { listenVideoStart } from './videoStart';

/** A fresh annotation id. */
function newId(): string {
  return typeof crypto.randomUUID === 'function' ? `ann-vid-${crypto.randomUUID()}` : `ann-vid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The moment the row names, from the film's events: a film says it at most eight times a second (its timeline moves by
 * itself), so a scrub never waits for this view to render. The last one always lands.
 */
function useFollow(set: (time: number) => void, everyTime: boolean) {
  const wait = useRef<{ timer?: ReturnType<typeof setTimeout>; next: number | null }>({ next: null });
  useEffect(() => () => clearTimeout(wait.current.timer), []);
  return (time: number) => {
    const now = wait.current;
    if (everyTime || now.timer === undefined) {
      set(time);
      if (everyTime) return;
      const again = () => {
        now.timer = now.next === null ? undefined : setTimeout(again, 120);
        if (now.next !== null) set(now.next);
        now.next = null;
      };
      now.timer = setTimeout(again, 120);
    } else now.next = time;
  };
}

export interface VideoAttachmentViewHandle {
  /** Go to a comment's moment, or play its stretch (a card or a time chip in the panel). */
  seekTo: (annotationId: string) => void;
  /** Whether an Escape from `target` leaves comment mode now (a comment field holding words keeps the key). */
  leavesComment: (target: Element | null) => boolean;
  leaveComment: () => void;
}

/** The comment row is not part of the film's full screen. */
const leaveFullScreen = () => {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
};

/** A comment being sent waits this long for each frame of it. */
const SENDING_FRAME_MS = 15_000;

const initialOf = (name: string) => (name.trim().at(0) ?? '?').toLocaleUpperCase();

/**
 * A video attachment in the pane (design record "inbox-video", approved
 * 2026-10-15): the film fit to the stage over its timeline (ui's `VideoPlayer`:
 * the controls, a ruler and a strip of its frames with each comment at its
 * moment), and a comment row with the moment, the paused frame and Comment.
 * Typing pauses the film and pins the moment; a click on the moment seeks back
 * to it. On Comment the frame is kept through the markups route and rides the
 * comment, so the agent can Read the moment it cannot watch. A film the browser
 * cannot play shows the Download card. The film streams by HTTP Range from the
 * attachment's `video` route; nothing is read whole.
 *
 * A comment on a stretch: Shift and a drag on the strip, or the handles beside
 * the pinned moment, give it an end (`inboxVideo.end`) and its last frame as
 * well. Opening one plays just that stretch.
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
 * On a phone the comments list under the timeline, and the row opens from
 * "Comment at 1:42" at the foot (the keyboard waits until the box is tapped).
 *
 * A recording (`audio`; the owner's ask, 2026-11-09) is the same view with a
 * player card in place of the film: play / pause, the waveform to scrub
 * (RecordingStage.tsx), the time, a rail, and the same comment row, panel and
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
  onSave: (annotation: Annotation, row?: RowSave) => Promise<boolean | 'not-saved'>;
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
  /** It can't play here. `row`: words were waiting in its comment row, which stays under the card. */
  const [failed, setFailed] = useState<'plain' | 'row' | null>(null);
  const [focused, setFocused] = useState(false);
  const [playing, setPlaying] = useState(false);
  const follow = useFollow(setCurrent, audio);
  /** The speed it plays at: the one picked earlier in this tab, else 1x. */
  const [rate, setRate] = useState(readPlaybackRate);
  // Words, the pinned moment, its frame and its mark the row held when this file last closed: back in it, and
  // read again as it closes.
  const waiting = useRowDraft(() => {
    const kept = files.kept();
    const late = files.flying();
    return readOnly || (sentWords.current === text && kept.length === 0 && late.length === 0) ? null : { kind: 'row', text, markup: null, time: pinned, end, mark, frame: frameRef.current?.blob ?? null, files: kept, late };
  });
  // A comment of this row on its way to another computer is back in it after a reload too (its frame rides the
  // comment as sent, and a press of exactly it sends that comment again).
  const file = fileDraftKey(attachment.id, version === 'sent' ? attachment.sent_sha256 : 'current');
  const [start] = useState(() => heldRowStart(file, waiting, annotations) ?? (readOnly ? null : heldRowStart(file, readRowWords(file), annotations)));
  const [text, setText] = useState(start?.text ?? '');
  const [pinned, setPinned] = useState<number | null>(start?.time ?? null);
  /** Where the stretch being commented on ends; null: a moment. */
  const [end, setEnd] = useState<number | null>(start?.end ?? null);
  const [frame, setFrame] = useState<Frame | null>(() => (start === waiting ? frameOf(waiting?.frame ?? null) : null));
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
  /** `held`: the moment (or stretch) and mark the row holds as it is pressed. */
  const sendRow = async (made: Annotation, held: { time: number; end: number | null; mark: InboxVideoMark | null }) => {
    sentWords.current = text;
    const { annotation, save } = heldRow.write(made, { text, markup: null, ...held, files: filesSent(files.kept(), made) });
    sentId.current = annotation.id;
    const back = files.sending(annotation.images);
    const ok = await onSave(annotation, save);
    if (!ok) {
      sentWords.current = null;
      back();
    } else if (textNow.current === text) keepRowWords(file, null);
    return ok;
  };
  const [saving, setSaving] = useState(false);
  /** A phone opens the row from "Comment at 1:42" (open already when it holds kept words). */
  const [composing, setComposing] = useState(start !== null);
  /** A film that failed after it had played (its file replaced or gone) is asked for afresh, back at its moment, once. */
  const [again, setAgain] = useState(0);
  const played = useRef(false);
  const backTo = useRef<number | null>(null);
  /** The film's last moment before an error, or the one asked for: after an error it may stand at 0 (WebKit). */
  const heardAt = useRef(0);
  const hear = (media: HTMLMediaElement) => {
    if (!media.error && media.readyState > 0) heardAt.current = filmTime(media);
    follow(media.currentTime);
  };
  const address = source.videoUrl(attachment, version);
  const mediaUrl = again === 0 ? address : `${address}${address.includes('?') ? '&' : '?'}again=${again}`;
  const back = useMachineBacks(machineOf(attachment.id));
  const loadedAt = useRef(back);
  const loadAgain = () => {
    loadedAt.current = back;
    backTo.current ??= videoRef.current && !videoRef.current.error ? filmTime(videoRef.current) : heardAt.current || current;
    played.current = false;
    setAgain((count) => count + 1);
  };
  useStuckFilm(videoRef, address, version === 'current' ? (attachment.current?.size ?? attachment.size) : attachment.size, loadAgain, failed);
  const sha = version === 'current' ? attachment.current?.sha256 : undefined;
  const shownSha = useRef(sha);
  useEffect(() => {
    const was = shownSha.current;
    shownSha.current = sha;
    if (!was || !sha || was === sha) return;
    setFailed(null);
    loadAgain();
    // Only as the file itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sha]);

  useOnMachineBack(machineOf(attachment.id), () => {
    if (!failed) return;
    setFailed(null);
    loadAgain();
  });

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
  const seek = useCallback((time: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    seekFilm(video, time);
    heardAt.current = time;
    setCurrent(time);
  }, []);
  const lastSelected = useRef<string | null>(null);
  /** A comment opened: its moment, or its stretch played once. */
  const open = useCallback((annotation: Annotation | undefined) => {
    const time = readInboxVideoTime(annotation);
    const until = readInboxVideoEnd(annotation);
    if (time === null) return;
    if (until === null || !videoRef.current) seek(time);
    else playStretch(videoRef.current, time, until);
  }, [seek]);
  const pick = (annotation: Annotation | undefined) => {
    if (!annotation) return;
    lastSelected.current = annotation.id;
    open(annotation);
    onMark(annotation.id);
  };

  // A comment selected elsewhere (the panel, the chip's list) brings the film to its moment.
  useEffect(() => {
    if (!selectedId || selectedId === lastSelected.current) return;
    lastSelected.current = selectedId;
    open(annotations.find((a) => a.id === selectedId));
  }, [selectedId, annotations, open]);

  // Kept words come back at their moment.
  useEffect(() => {
    if (start?.time != null) seek(start.time);
    // Once, as the row mounts with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A moment what opened it names (a thing to look at "at 0:42": videoStart.ts).
  useEffect(() => listenVideoStart(attachment.id, seek), [attachment.id, seek]);

  /** How often the moment moved (a mark placed, a stretch chosen): a frame still being grabbed for an earlier one is dropped. */
  const placed = useRef(0);
  /** The mark and the moment it was made on: a stretch that starts elsewhere takes it off, one back there brings it back. */
  const marked = useRef<{ mark: InboxVideoMark; time: number } | null>(null);

  /**
   * Pause and pin the moment the comment is about, and grab its frame. A moment pinned with no frame (brought back by
   * a reload) has its frame grabbed there now, the film brought back to it first.
   */
  const pin = useCallback(async (wait?: number): Promise<Frame | null> => {
    const video = videoRef.current;
    if (pinned !== null && (frameRef.current || audio)) return frameRef.current;
    video?.pause();
    const time = pinned ?? videoTimeOf(video?.currentTime ?? current);
    setPinned(time);
    setCurrent(time);
    // A recording has no frame: its comment carries the moment only.
    const turn = placed.current;
    const next = frameOf(await frameAt(video, time, wait));
    if (turn === placed.current) replaceFrame(next);
    return next;
  }, [pinned, current, replaceFrame, audio]);

  /** A click or a drag on the frame: the mark, at the moment the film shows now. One a comment. */
  const place = async (next: InboxVideoMark) => {
    const video = videoRef.current;
    if (!(video instanceof HTMLVideoElement)) return;
    video.pause();
    const time = videoTimeOf(video.currentTime);
    const turn = ++placed.current;
    setPinned(time);
    if (end !== null && end <= time) setEnd(null);
    setMark(next);
    marked.current = null;
    replaceFrame(null);
    const blob = video.seeking ? null : await captureVideoFrame(video);
    if (blob && turn === placed.current) replaceFrame(frameOf(blob));
  };

  /** The stretch drawn on the strip, or its handles moved (`until` null: back to a moment). The film goes to its start, whose frame rides the comment. */
  const choose = async (from: number, until: number | null, by: 'strip' | 'handle') => {
    const time = videoTimeOf(from);
    const turn = ++placed.current;
    if (mark && pinned !== null) marked.current = { mark, time: pinned };
    setMark(marked.current?.time === time ? marked.current.mark : null);
    setPinned(time);
    setEnd(until === null ? null : videoTimeOf(until));
    setCurrent(time);
    leaveFullScreen();
    if (!commenting) setCommenting('asked');
    if (phone && !fullComposer) setComposing(true);
    else if (by === 'strip') textRef.current?.focus({ preventScroll: true });
    if (time === pinned && frameRef.current) {
      seek(time);
      return;
    }
    // The frame before is another moment's: a Comment pressed now grabs this one's itself.
    replaceFrame(null);
    const next = frameOf(await frameAt(videoRef.current, time));
    if (turn === placed.current) replaceFrame(next);
    else if (next) URL.revokeObjectURL(next.url);
  };

  /**
   * The row starts over; its added files go too unless `keepFiles` (they did not ride the comment just saved): then
   * a phone's row stays open with them, as the row beside the thread does, so no file waits out of sight.
   */
  const reset = (keepFiles = false) => {
    placed.current += 1;
    marked.current = null;
    setText('');
    setPinned(null);
    setEnd(null);
    setMark(null);
    setCommenting(null);
    replaceFrame(null);
    if (keepFiles) return;
    setComposing(false);
    files.clear();
  };

  const enterComment = () => {
    leaveFullScreen();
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
      lastSelected.current = id;
      open(annotations.find((a) => a.id === id));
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
  const endNow = useRef(end);
  endNow.current = end;
  // Landed while the row held it: files that did not go with it (ready or still uploading) stay for the next comment.
  const heldRow = useHeldRow(file, annotations, () => ({ text: textNow.current, markup: null, time: pinnedNow.current, end: endNow.current, mark: markNow.current, files: files.kept() }), (sent) => {
    const keep = files.uploading || files.ready > sent.files.length;
    reset(keep);
    if (keep) files.forget(sent.files);
  });
  useEffect(() => {
    if (!readOnly && sentWords.current !== text) keepRowWords(file, { kind: 'row', sha: bytesShown(attachment, version), text, markup: null, time: pinned, end, mark, files: files.kept() });
    // `files.kept` reads what `files.ready` counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, readOnly, text, pinned, end, mark, files.ready]);
  useEffect(() => heldRow.typed({ text, markup: null, time: pinned, end, mark, files: files.kept() }));

  const shownTime = pinned ?? current;
  const when = formatInboxVideoStretch(shownTime, pinned === null ? null : end);
  const canSave = !saving && !files.uploading && (text.trim() !== '' || files.ready > 0);

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const time = pinned ?? videoTimeOf(videoRef.current?.currentTime ?? current);
    let image: ImageAttachment | null = null;
    let endImage: ImageAttachment | null = null;
    // A moment brought back by a reload has no frame yet: grabbed there now, as a comment at that moment carries one.
    // A press again of a held comment sends it as it was, its frames too: none is grabbed or kept for it.
    const replay = heldRow.replays({ text, markup: null, time, end, mark, files: files.kept() });
    const video = videoRef.current;
    // Reading a stretch's ends moves the film: it goes back to where the person had it.
    const from = replay || audio || end === null || !video ? null : { time: filmTime(video), playing: !video.paused };
    if (from) video?.pause();
    const still = replay ? null : (frame ?? (pinned !== null ? await pin(SENDING_FRAME_MS) : null));
    // A start that did not come in time says the end will not either.
    const last = from && still ? await frameAt(video, end!, SENDING_FRAME_MS) : null;
    if (from && video) {
      seekFilm(video, from.time);
      if (from.playing) void video.play().catch(() => {});
    }
    try {
      if (still) {
        const blob = mark ? await paintVideoMark(still.blob, mark, getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()) : still.blob;
        const kept = await source.keepMarkup(blob, attachment);
        image = { path: kept.path, name: `${videoFrameName(attachment.name, time)}${mark ? ', marked up' : ''}` };
      }
      if (last) endImage = { path: (await source.keepMarkup(last, attachment)).path, name: videoFrameName(attachment.name, end!) };
    } catch (cause) {
      // The comment still goes; only the frame is missing.
      onError(frameNotKept(cause));
    }
    const made = videoCommentAnnotation({ id: newId(), name: attachment.name, time, end, text: text.trim(), frame: image, endFrame: endImage, mark });
    const added = files.images();
    const sentFiles = files.kept();
    const ok = await sendRow(added.length > 0 ? { ...made, images: [...(made.images ?? []), ...added] } : made, { time, end, mark });
    setSaving(false);
    if (!ok) return;
    if (textNow.current === text && pinnedNow.current === pinned) return reset();
    // The next comment was begun while this one was kept: its words and moment stay.
    files.forget(sentFiles);
    if (textNow.current === text) setText('');
    if (pinnedNow.current !== pinned) return;
    setEnd(null);
    setMark(null);
    marked.current = null;
    placed.current += 1;
    replaceFrame(null);
    setPinned(videoTimeOf(videoRef.current ? filmTime(videoRef.current) : current));
  };

  const unplayable = failed && (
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
  if (failed === 'plain') return unplayable;

  // The moment: following the film, or pinned while a comment is written (then a click goes back to it, or plays its stretch).
  const chip =
    pinned !== null ? (
      <Tip content={end === null ? `The comment is pinned at ${when}; go back to it` : `The comment is on ${when}; play it`}>
        <button
          type="button"
          className="ib-vtime"
          onClick={() => (end !== null && videoRef.current ? playStretch(videoRef.current, pinned, end) : seek(pinned))}
          aria-label={end === null ? `Pinned at ${when}, go back to it` : `On ${when}, play it`}
          data-video-time=""
          data-pinned=""
        >
          {when}
        </button>
      </Tip>
    ) : (
      <span className="ib-vtime" data-video-time="">
        {when}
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
          placeholder={`Comment at ${when}…`}
          ariaLabel={`Comment on ${attachment.name} at ${when}`}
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
              setEnd(null);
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
    preload: 'metadata' as const,
    'aria-label': attachment.name,
    'data-video-player': '',
    onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => {
      const media = event.currentTarget;
      if (Number.isFinite(media.duration) && media.duration > 0) setDuration(media.duration);
      if (backTo.current === null) played.current = true;
      else seekFilm(media, Math.min(backTo.current, media.duration || 0));
      if (media instanceof HTMLVideoElement && media.videoWidth && media.videoHeight) setRatio(media.videoWidth / media.videoHeight);
    },
    onDurationChange: (event: SyntheticEvent<HTMLMediaElement>) => {
      const d = event.currentTarget.duration;
      if (Number.isFinite(d) && d > 0) setDuration(d);
    },
    onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => hear(event.currentTarget),
    // WebKit can go a second without a `timeupdate` while a film plays as it arrives.
    onProgress: (event: SyntheticEvent<HTMLMediaElement>) => hear(event.currentTarget),
    onWaiting: (event: SyntheticEvent<HTMLMediaElement>) => hear(event.currentTarget),
    onSeeking: (event: SyntheticEvent<HTMLMediaElement>) => hear(event.currentTarget),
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
    onSeeked: (event: SyntheticEvent<HTMLMediaElement>) => {
      const media = event.currentTarget;
      hear(media);
      if (backTo.current === null || Math.abs(media.currentTime - Math.min(backTo.current, media.duration)) > 0.5) return;
      backTo.current = null;
      played.current = true;
    },
    onError: (event: SyntheticEvent<HTMLMediaElement>) => {
      const code = event.currentTarget.error?.code;
      // Aborted by the person (code 1) is not a format problem.
      if (code === 1) return;
      if (played.current || loadedAt.current !== back) loadAgain();
      else setFailed(textNow.current.trim() !== '' || files.ready > 0 || files.uploading || mark ? 'row' : 'plain');
    },
  };

  const speed = <PlaybackSpeed rate={rate} onRate={pickRate} side={audio ? 'bottom' : 'top'} className={audio ? 'ib-speed-aud' : 'ib-speed-vid'} phone={phone} />;
  /** A press or a drag on the recording's bar: the moment moves there, and it plays on if it was playing. */
  const scrubTo = (time: number) => {
    if (videoRef.current) seekFilm(videoRef.current, time);
    heardAt.current = time;
    setCurrent(time);
  };
  const film: FilmComment[] = sorted.map((annotation) => ({
    id: annotation.id,
    time: readInboxVideoTime(annotation)!,
    end: readInboxVideoEnd(annotation),
    initial: initialOf(annotation.author ?? getIdentity()),
    label: `Go to the comment at ${inboxVideoWhen(annotation)}`,
    text: annotation.text,
    active: annotation.id === selectedId,
  }));

  const stageBody = audio ? (
    <RecordingStage
      attachment={attachment}
      mediaRef={videoRef as RefObject<HTMLAudioElement | null>}
      media={{ ...mediaProps, src: mediaUrl }}
      meta={meta}
      current={current}
      span={span}
      playing={playing}
      pinned={pinned}
      comments={sorted}
      selectedId={selectedId}
      phone={phone}
      speed={speed}
      onScrub={scrubTo}
      onFocusChange={setFocused}
      onOpen={pick}
    />
  ) : (
    <VideoPlayer
      videoRef={videoRef as RefObject<HTMLVideoElement | null>}
      src={mediaUrl}
      frameKey={`${attachment.id}:${version === 'sent' ? attachment.sent_sha256 : (attachment.current?.sha256 ?? 'current')}`}
      name={attachment.name}
      span={span}
      ratio={ratio}
      fit={phone ? 'flow' : 'fill'}
      tallest="56vh"
      touch={phone}
      film={{ ...mediaProps, className: 'ib-video', poster }}
      overlay={
        <VideoMarkLayer
          videoRef={videoRef}
          ratio={ratio}
          marks={marks}
          draft={mark}
          initial={initialOf(getIdentity())}
          commenting={commenting !== null}
          onMark={(next) => void place(next)}
          onSelect={(id) => pick(annotations.find((a) => a.id === id))}
        />
      }
      comments={film}
      onComment={(id) => pick(annotations.find((a) => a.id === id))}
      draft={pinned === null || readOnly ? null : { start: pinned, end }}
      onStretch={readOnly ? undefined : (from, until, by) => void choose(from, until, by)}
      speed={speed}
    />
  );

  return (
    <div className={`ib-vidview${phone ? ' ib-vidphone' : ''}${audio ? ' ib-audview' : ''}`} data-video-view={attachment.id} data-audio-view={audio ? attachment.id : undefined}>
      <div className={`ib-vidstage${audio ? ' ib-audstage' : ''}`} data-claims-arrows={focused ? 'true' : undefined}>
        {unplayable || stageBody}
        {phone && sorted.length > 0 && (
          <FilmCards comments={sorted} selectedId={selectedId} onOpen={pick} />
        )}
      </div>
      {composer}
      {phone && !readOnly && !composing && !fullComposer && !failed && (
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
