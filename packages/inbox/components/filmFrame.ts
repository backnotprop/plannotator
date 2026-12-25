import { useEffect, useRef, type RefObject } from 'react';

export { captureVideoFrame, frameAt } from '@plannotator/ui/components/video-timeline';

/** A frame grabbed for the comment being written: the JPEG and a local URL to show it. */
export interface Frame {
  blob: Blob;
  url: string;
}

export const frameOf = (blob: Blob | null): Frame | null => (blob ? { blob, url: URL.createObjectURL(blob) } : null);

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
