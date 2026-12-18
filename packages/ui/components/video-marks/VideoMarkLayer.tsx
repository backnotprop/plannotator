import type { InboxVideoMark } from '@plannotator/core/inbox-types';
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { bubbleAt, markOf, pathOf, type Point } from './geometry';

/** A comment's mark, as the layer draws it while the film plays. */
export interface MarkedMoment {
  id: string;
  /** Seconds from the start. */
  time: number;
  mark: InboxVideoMark;
  initial: string;
  label: string;
  active: boolean;
}

/** How long a mark shows from its moment, in seconds, and how early (a seek lands a hair before it). */
const SHOWN = 3;
const LEAD = 0.04;
/** A move under this many pixels is a click. */
const DRAG_PX = 4;
const DRAG_TOUCH_PX = 8;

const HALO = 'drop-shadow(0 0 1px rgb(0 0 0 / 0.45))';

/** The comment-add bubble, its hotspot on its tail. */
const CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-2 -2 20 20"><path d="M8 0C3.58 0 0 3.58 0 8c0 1.94.69 3.72 1.84 5.1L.22 14.72A.75.75 0 0 0 .75 16H8c4.42 0 8-3.58 8-8s-3.58-8-8-8Z" fill="#fff" stroke="#111" stroke-width="1.1" stroke-linejoin="round"/><path d="M8 4.75v6.5M4.75 8h6.5" stroke="#111" stroke-width="1.5" stroke-linecap="round"/></svg>',
)}") 2 21, crosshair`;

const percent = (n: number) => `${n * 100}%`;

function Line({ d, line }: { d?: string; line?: RefObject<SVGPathElement | null> }) {
  return (
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full overflow-visible text-primary" style={{ filter: HALO }} aria-hidden="true">
      <path ref={line} d={d} fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" data-video-mark-line="" />
    </svg>
  );
}

function Bubble({ mark, initial, active, label, onSelect }: { mark: InboxVideoMark; initial: string; active: boolean; label?: string; onSelect?: () => void }) {
  const { x, y } = bubbleAt(mark);
  const face = (
    <span className={`flex size-7 origin-bottom-left items-center justify-center rounded-full rounded-bl-none border-2 border-white bg-primary text-xs font-semibold leading-none text-primary-foreground shadow-md transition-transform duration-150 ease-out motion-reduce:transition-none ${active ? 'scale-[1.15]' : ''}`}>
      {initial}
    </span>
  );
  return (
    <div className="absolute -translate-y-full" style={{ left: percent(x), top: percent(y) }} data-video-mark-bubble="">
      {onSelect === undefined ? (
        <span className="pointer-events-none block">{face}</span>
      ) : (
        <button type="button" aria-label={label} className="pointer-events-auto block rounded-full rounded-bl-none outline-offset-2" onClick={onSelect}>
          {face}
        </button>
      )}
    </div>
  );
}

interface Stroke {
  id: number;
  from: Point;
  points: Point[];
  moved: boolean;
}

/** Shows each mark from its moment for three seconds, following the film without a render per frame. */
function useShown(videoRef: RefObject<HTMLMediaElement | null>, marks: readonly MarkedMoment[]) {
  const groups = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    if (marks.length === 0) return undefined;
    let frame = 0;
    const tick = () => {
      const now = videoRef.current?.currentTime ?? 0;
      for (const each of marks) {
        const el = groups.current.get(each.id);
        const on = now >= each.time - LEAD && now < each.time + SHOWN;
        if (el !== undefined && el.hasAttribute('data-on') !== on) el.toggleAttribute('data-on', on);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [marks, videoRef]);
  return (id: string) => (el: HTMLDivElement | null) => {
    if (el === null) groups.current.delete(id);
    else groups.current.set(id, el);
  };
}

/**
 * The marks over a video (handbook decision 0046), filling the video's own box: in comment mode the pointer is the
 * comment bubble, a click drops a pin and a drag draws a freehand line; a comment's mark shows while the film is at
 * its moment, and its bubble opens the comment. Lay it over the `<video>` in a `relative` wrapper.
 */
export function VideoMarkLayer({
  videoRef,
  ratio,
  marks,
  draft,
  initial,
  commenting,
  controlsHeight = 0,
  onMark,
  onSelect,
}: {
  videoRef: RefObject<HTMLMediaElement | null>;
  /** The frame's width over its height: the box the marks are placed in, letterboxed as `object-fit: contain` does. */
  ratio: number;
  marks: readonly MarkedMoment[];
  /** The mark of the comment being written. */
  draft?: InboxVideoMark | null;
  initial: string;
  commenting: boolean;
  /** The player's own controls at the foot of the box: left to them while commenting. */
  controlsHeight?: number;
  onMark: (mark: InboxVideoMark) => void;
  onSelect: (id: string) => void;
}) {
  const attach = useShown(videoRef, marks);
  const frameRef = useRef<HTMLDivElement>(null);
  const pen = useRef<Stroke | null>(null);
  const line = useRef<SVGPathElement>(null);
  const [drawing, setDrawing] = useState(false);

  const pointOf = (event: PointerEvent, rect: DOMRect): Point => [
    Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  ];

  const drop = () => {
    pen.current = null;
    setDrawing(false);
  };

  return (
    <div className="pointer-events-none absolute inset-0" data-video-marks="">
      {commenting && (
        <div
          className="pointer-events-auto absolute inset-x-0 top-0 touch-none select-none"
          style={{ bottom: controlsHeight, cursor: CURSOR }}
          data-video-mark-surface=""
          // The comment box keeps its focus: words half written are not left for a press on the frame.
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            const rect = frameRef.current?.getBoundingClientRect();
            if (!rect || event.button !== 0) return;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const from = pointOf(event, rect);
            pen.current = { id: event.pointerId, from, points: [from], moved: false };
          }}
          onPointerMove={(event) => {
            const current = pen.current;
            const rect = frameRef.current?.getBoundingClientRect();
            if (current?.id !== event.pointerId || !rect) return;
            const to = pointOf(event, rect);
            current.points.push(to);
            if (!current.moved) {
              const far = Math.hypot((to[0] - current.from[0]) * rect.width, (to[1] - current.from[1]) * rect.height);
              if (far < (event.pointerType === 'touch' ? DRAG_TOUCH_PX : DRAG_PX)) return;
              current.moved = true;
              setDrawing(true);
            }
            line.current?.setAttribute('d', pathOf(current.points.flat()));
          }}
          onPointerUp={(event) => {
            const current = pen.current;
            const rect = frameRef.current?.getBoundingClientRect();
            if (current?.id !== event.pointerId || !rect) return;
            drop();
            onMark(markOf(current.from, current.moved ? current.points : undefined, rect));
          }}
          onPointerCancel={drop}
        />
      )}
      <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
        <div ref={frameRef} className="relative flex-none" style={{ width: `min(100cqw, calc(100cqh * ${ratio}))`, aspectRatio: ratio }}>
          {marks.map((each) => (
            <div
              key={each.id}
              ref={attach(each.id)}
              className="absolute inset-0 opacity-0 transition-opacity duration-200 ease-out motion-reduce:transition-none data-on:opacity-100 data-on:duration-150 [&:not([data-on])_button]:pointer-events-none"
              data-video-mark={each.id}
            >
              {each.mark.shape === 'path' && <Line d={pathOf(each.mark.points)} />}
              <Bubble mark={each.mark} initial={each.initial} active={each.active} label={each.label} onSelect={() => onSelect(each.id)} />
            </div>
          ))}
          {draft && !drawing && (
            <div className="absolute inset-0" data-video-mark-draft="">
              {draft.shape === 'path' && <Line d={pathOf(draft.points)} />}
              <Bubble mark={draft} initial={initial} active />
            </div>
          )}
          {drawing && <Line line={line} />}
        </div>
      </div>
    </div>
  );
}
