import { formatInboxVideoTime, inboxVideoMarkOf, inboxVideoWhen, readInboxVideoEnd, readInboxVideoTime, type InboxVideoMark } from '@plannotator/core/inbox-attachments';
import { useEffect, useMemo, useState } from 'react';
import type { Annotation, ImageAttachment } from '../../types';
import { getImageSrc } from '../ImageThumbnail';
import { tellLazyFailure } from '../LazyBlockBoundary';
import type { MarkedMoment } from '../video-marks';
import type { FilmComment } from '../video-timeline';
import type { SentComment } from './SentComments';

/** A comment made on a film in the viewer: where, when, and the frames that show it. */
export interface LightboxMoment {
  /** The film's `writtenSrc`. */
  src: string;
  id: string;
  text: string;
  quick?: boolean;
  attachments?: ImageAttachment[];
  mentions?: readonly string[];
  /** Seconds from the start, and where its stretch ends. */
  time: number;
  end: number | null;
  /** The spot, or an area as its closed outline. */
  mark: InboxVideoMark | null;
  /** The frame it stands on, being read since the pin was placed; null when it could not be. */
  frame: Promise<Blob | null>;
  endFrame: () => Promise<Blob | null>;
}

type FilmModule = typeof import('./film');
let loaded: FilmModule | null = null;

/** The film's part of the viewer, fetched with the first film. One that cannot arrive says why, and is asked for again until it is here. */
export function useFilmStage(wanted: boolean): { part: FilmModule | null; failed: unknown } {
  const [module, setModule] = useState(loaded);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    if (!wanted || module) return undefined;
    let here = true;
    let wait = 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(timer);
      import('./film').then(
        (next) => {
          loaded = next;
          if (here) setModule(next);
        },
        (cause: unknown) => {
          if (!here) return;
          clearTimeout(timer);
          setFailed((before: unknown) => before ?? cause);
          tellLazyFailure(cause);
          timer = setTimeout(ask, wait);
          wait = Math.min(wait * 2, 30_000);
        },
      );
    };
    ask();
    window.addEventListener('online', ask);
    return () => {
      here = false;
      clearTimeout(timer);
      window.removeEventListener('online', ask);
    };
  }, [wanted, module]);
  return { part: module, failed: module ? null : failed };
}

const CARD_PARTS = () => ({ type: false, quote: false, images: false });

/** A film's comments in the order of its moments, each by its number there. */
export function useFilmComments(all: readonly Annotation[], selectedId: string | null, sent: readonly SentComment[]) {
  return useMemo(() => {
    const timed = all
      .flatMap((annotation) => {
        const time = readInboxVideoTime(annotation);
        return time === null ? [] : [{ annotation, time }];
      })
      .sort((a, b) => a.time - b.time || a.annotation.createdA - b.annotation.createdA);
    const comments: FilmComment[] = [];
    const marks: MarkedMoment[] = [];
    const numbers = new Map<string, number>();
    const sentTimes = new Map<string, number>();
    for (const { annotation, when } of sent) {
      const time = readInboxVideoTime(annotation);
      if (time === null) continue;
      const own = { id: annotation.id, time, initial: '', label: `Sent comment at ${inboxVideoWhen(annotation)}`, text: annotation.text, active: annotation.id === selectedId, sent: when };
      sentTimes.set(annotation.id, time);
      comments.push({ ...own, end: readInboxVideoEnd(annotation) });
      const mark = inboxVideoMarkOf(annotation);
      if (mark) marks.push({ ...own, mark });
    }
    timed.forEach(({ annotation, time }, i) => {
      const number = String(i + 1);
      const active = annotation.id === selectedId;
      const label = `Comment ${number} at ${inboxVideoWhen(annotation)}`;
      numbers.set(annotation.id, i + 1);
      comments.push({ id: annotation.id, time, end: readInboxVideoEnd(annotation), initial: number, label, text: annotation.text, active });
      const mark = inboxVideoMarkOf(annotation);
      if (mark) marks.push({ id: annotation.id, time, mark, initial: number, label, text: annotation.text, active });
    });
    return {
      comments,
      count: timed.length,
      marks,
      clock: formatInboxVideoTime,
      timeOf: (id: string) => timed.find((one) => one.annotation.id === id)?.time ?? sentTimes.get(id) ?? null,
      cardParts: CARD_PARTS,
      inOrder: (a: Annotation, b: Annotation) => (timed.findIndex((one) => one.annotation.id === a.id) - timed.findIndex((one) => one.annotation.id === b.id)),
      cardHeader: (go: (id: string) => void) => (annotation: Annotation) => {
        const when = inboxVideoWhen(annotation);
        if (when === null) return null;
        const frame = annotation.images?.[0];
        return (
          <span className="flex items-center gap-2.5" data-card-lead="" data-film-card={annotation.id}>
            {frame && <img src={getImageSrc(frame.path)} alt="" className="h-12 w-auto max-w-[86px] flex-none rounded-[5px] object-cover ring-1 ring-border/80" />}
            <button type="button" className="flex items-center gap-1.5 rounded-md text-[12.5px] font-medium tabular-nums text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Go to ${when}`} onClick={() => go(annotation.id)}>
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9.5px] font-bold text-primary-foreground" aria-hidden="true">{numbers.get(annotation.id)}</span>
              {when}
            </button>
          </span>
        );
      },
    };
  }, [all, selectedId, sent]);
}
