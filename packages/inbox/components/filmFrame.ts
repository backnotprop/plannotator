import { useEffect, useRef, type RefObject } from 'react';
import { seekFilm, showsItsMoment } from '@plannotator/ui/components/video-timeline';
import { videoTimeOf } from '../attachments';

/** A frame grabbed for the comment being written: the JPEG and a local URL to show it. */
export interface Frame {
  blob: Blob;
  url: string;
}

export const frameOf = (blob: Blob | null): Frame | null => (blob ? { blob, url: URL.createObjectURL(blob) } : null);

/**
 * The frame a `<video>` shows now, as a JPEG at its own size, or null (no frame decoded yet, no canvas, or a frame the
 * browser will not hand over). The film comes from the Inbox's own origin, so the canvas is never tainted.
 */
export function captureVideoFrame(video: HTMLVideoElement | null, quality = 0.85): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight || !showsItsMoment(video)) return Promise.resolve(null);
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

/**
 * The film's frame at `time`, brought there first. Null when the seek has not landed in `wait` (a film served from
 * another computer can take a while): another moment's frame never goes as this one's.
 */
export async function frameAt(media: HTMLMediaElement | null, time: number, wait = 1000): Promise<Blob | null> {
  if (!media) return null;
  const there = () => !media.seeking && videoTimeOf(media.currentTime) === time;
  if (!there()) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        media.removeEventListener('seeked', landed);
        media.removeEventListener('error', done);
        resolve();
      };
      const landed = () => {
        if (there()) done();
      };
      const timer = setTimeout(done, wait);
      media.addEventListener('error', done);
      media.addEventListener('seeked', landed);
      seekFilm(media, time);
    });
  }
  return there() && media instanceof HTMLVideoElement ? captureVideoFrame(media) : null;
}

const STUCK_MS = 4000;

/**
 * A film held up for a while may be waiting for bytes of a file that was replaced or removed under it, which a browser
 * can wait on for good without an error: its size is asked for, and `gone` says it is another file now, or none. A slow
 * link's answers with the same size, and is left to finish.
 */
export function useStuckFilm(mediaRef: RefObject<HTMLMediaElement | null>, address: string, size: number, gone: () => void, mounted: unknown): void {
  const live = useRef({ size, gone });
  live.current = { size, gone };
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const held = () => media.seeking || (!media.paused && media.readyState < 3);
    const ask = async () => {
      if (!held()) return;
      const answer = await fetch(address, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' }).catch(() => null);
      if (over || !held()) return;
      void answer?.body?.cancel();
      const length = Number(/\/(\d+)$/.exec(answer?.headers.get('content-range') ?? '')?.[1] ?? NaN);
      if (answer && (answer.status === 404 || answer.status === 410 || (length > 0 && length !== live.current.size))) live.current.gone();
      else watch();
    };
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void ask(), STUCK_MS);
    };
    media.addEventListener('seeking', watch);
    media.addEventListener('waiting', watch);
    return () => {
      over = true;
      clearTimeout(timer);
      media.removeEventListener('seeking', watch);
      media.removeEventListener('waiting', watch);
    };
  }, [mediaRef, address, mounted]);
}
