import { inboxVideoWhen } from '@plannotator/core/inbox-attachments';
import { useEffect, useRef } from 'react';
import type { Annotation } from '../../types';
import { getImageSrc } from '../ImageThumbnail';
import { RegionThumb, regionOf } from '../ImageRegions';

/** A comment a reply already carried. */
export interface SentComment {
  annotation: Annotation;
  /** When it went, as the lists say it ("Today, 6:30 PM"). */
  when: string;
}

/** Under the comments still to send: those that went, each with its spot or moment. */
export function SentComments({ comments, selectedId, onPick, thumbSrc }: { comments: readonly SentComment[]; selectedId: string | null; onPick: (id: string) => void; thumbSrc: (id: string) => string | null }) {
  const picked = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    picked.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);
  return (
    <section className="pt-3" aria-label="Sent comments" data-sent-comments="">
      <h3 className="px-2 pb-1 text-[12px] text-muted-foreground">Sent</h3>
      {comments.map(({ annotation, when }) => {
        const region = regionOf(annotation);
        const moment = inboxVideoWhen(annotation);
        const frame = moment === null ? undefined : annotation.images?.[0];
        const src = region && thumbSrc(annotation.id);
        const on = annotation.id === selectedId;
        return (
          <button
            key={annotation.id}
            ref={on ? picked : undefined}
            type="button"
            aria-current={on || undefined}
            onClick={() => onPick(annotation.id)}
            className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring ${on ? 'bg-muted' : '[@media(hover:hover)]:hover:bg-muted/60'}`}
            data-sent-comment={annotation.id}
          >
            {(src || frame) && (
              <span className="flex h-10 w-16 flex-none items-center justify-center overflow-hidden rounded-[5px] bg-foreground/[0.06]">
                {src && <RegionThumb src={src} region={region} maxWidth={64} maxHeight={40} />}
                {frame && <img src={getImageSrc(frame.path)} alt="" className="size-full object-contain" onError={(event) => { event.currentTarget.hidden = true; }} />}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="line-clamp-4 break-words text-[13px] leading-snug text-foreground/80">{annotation.text || 'Drawing'}</span>
              <span className="mt-0.5 block text-[11.5px] tabular-nums text-muted-foreground">{moment === null ? '' : `${moment} · `}{when}</span>
            </span>
          </button>
        );
      })}
    </section>
  );
}
