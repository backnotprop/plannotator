/**
 * A question's before and after in the lightbox (the person, 2026-12-16): the review's views (Side by side, Swipe,
 * Onion skin) over the two pictures at one scale, in the view chosen last, there or here.
 *
 * Both are drawn in the zoom stage's overlay, over a blank picture as large as the two together, so every gesture of the
 * lightbox (wheel, pinch, drag, double click, Fit / Actual size) moves both at once. Side by side is two such stages that
 * follow each other.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LightboxImage, LightboxStageProps } from '@plannotator/ui/components/lightboxImages';
import { ImageZoomStage, type ImageZoomStageHandle } from '@plannotator/ui/components/ImageZoomStage';
import type { ZoomSize, ZoomViewport } from '@plannotator/ui/components/imageZoom';
import { sideBySideColumns, unionCanvas, type Size, type StageLayout } from '@plannotator/review-editor/components/image-diff/geometry';
import { useImageDiffSettings } from '@plannotator/review-editor/components/image-diff/imageDiffSettings';
import { SinglePane, StackedStage } from '@plannotator/review-editor/components/image-diff/ImageStage';
import { ImageViewMenu } from '@plannotator/review-editor/components/image-diff/ImageViewMenu';
import { ONION_SLIDER_CLASS } from '@plannotator/review-editor/components/image-diff/metaRow';

/** The room Fit leaves over the picture for its name, and under it for the onion skin's slider. */
const NAME_ROW = 28;
const SLIDER_ROW = 44;
/** Zoomed in, this near the line a drag moves the line; anywhere else it moves the pictures. */
const LINE_REACH = 24;

const blank = ({ width, height }: Size) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)}`;
const NAME = 'pointer-events-none absolute left-0 top-0 z-[1] rounded bg-background/85 px-1 text-xs leading-5 text-muted-foreground';

/** Both pictures' own sizes, or that one does not load. */
function useSizes(before: string, after: string): { old: Size; new: Size } | 'failed' | null {
  const [sizes, setSizes] = useState<{ old: Size; new: Size } | 'failed' | null>(null);
  useEffect(() => {
    let here = true;
    const read = (url: string) =>
      new Promise<Size>((done, failed) => {
        const img = new Image();
        img.onload = () => done({ width: img.naturalWidth || 300, height: img.naturalHeight || 150 });
        img.onerror = failed;
        img.src = url;
      });
    setSizes(null);
    Promise.all([read(before), read(after)]).then(([old, next]) => here && setSizes({ old, new: next }), () => here && setSizes('failed'));
    return () => void (here = false);
  }, [before, after]);
  return sizes;
}

type Placed = { view: ZoomViewport; stage: ZoomSize; eased: boolean };
const moveTo = (el: HTMLElement | null, x: number, y: number, eased: boolean) => {
  if (!el) return;
  el.style.transition = eased ? 'transform 180ms cubic-bezier(0.2, 0, 0, 1)' : 'none';
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
};

function CompareStage({ before, after, name, zoom }: { before: string; after: string; name: string; zoom: LightboxStageProps }) {
  const { mode } = useImageDiffSettings();
  const sizes = useSizes(before, after);
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [position, setPosition] = useState(0.5);
  const [opacity, setOpacity] = useState(0.5);
  const first = useRef<ImageZoomStageHandle | null>(null);
  const second = useRef<ImageZoomStageHandle | null>(null);
  const placed = useRef<Placed | null>(null);
  const floats = { left: useRef<HTMLSpanElement>(null), right: useRef<HTMLSpanElement>(null), slider: useRef<HTMLLabelElement>(null), old: useRef<HTMLSpanElement>(null), new: useRef<HTMLSpanElement>(null) };
  const fingers = useRef(new Set<number>());
  const line = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = area.current!;
    const read = () => setWidth(el.clientWidth);
    read();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  const both = sizes && sizes !== 'failed' ? sizes : null;
  const canvas = both && unionCanvas(both.old, both.new);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  /** The names and the slider stay with the pictures, and on screen when those are larger than it. */
  const floatTo = useCallback(({ view, stage, eased }: Placed) => {
    const size = canvasRef.current;
    if (!size) return;
    const x = Math.max(0, view.x);
    const y = Math.max(0, view.y + NAME_ROW - 24);
    const right = Math.min(stage.width, view.x + size.width * view.scale);
    moveTo(floats.left.current, x, y, eased);
    moveTo(floats.right.current, right - (floats.right.current?.offsetWidth ?? 0), y, eased);
    const slider = floats.slider.current;
    moveTo(slider, (stage.width - (slider?.offsetWidth ?? 0)) / 2, Math.min(stage.height, view.y + size.height * view.scale) + NAME_ROW + 10, eased);
    area.current?.style.setProperty('--compare-scale', String(view.scale));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Another view draws other names: they take their place at once.
  useLayoutEffect(() => {
    if (placed.current) floatTo({ ...placed.current, eased: false });
  }, [mode, floatTo]);

  if (sizes === 'failed') return <p className="absolute inset-0 m-0 flex items-center justify-center text-sm text-muted-foreground" data-compare-failed="">This image could not be loaded.</p>;
  const layout: StageLayout | null = both && { scale: 1, stage: canvas!, old: both.old, new: both.new, offsetX: 0, pixelated: false };
  const picture = (side: 'old' | 'new') => ({ url: side === 'old' ? before : after, alt: '', size: both![side] });
  const fit = zoom.mode === 'fit';
  const stage = (overlay: React.ReactNode, label: string, children: React.ReactNode, more: Partial<React.ComponentProps<typeof ImageZoomStage>> & { ref: React.Ref<ImageZoomStageHandle> }) => (
    <ImageZoomStage
      src={blank(canvas!)}
      alt=""
      label={label}
      mode={zoom.mode}
      onModeChange={zoom.onModeChange}
      clear={{ top: NAME_ROW, bottom: mode === 'onion' ? SLIDER_ROW : 0 }}
      className="absolute inset-0"
      overlay={overlay}
      wheelHint={zoom.wheelHint}
      {...more}
    >
      {children}
    </ImageZoomStage>
  );
  const lead = (handle: ImageZoomStageHandle | null) => {
    first.current = handle;
    zoom.stageRef.current = handle;
  };

  const lineAt = (clientX: number) => {
    const rect = area.current?.querySelector('[data-image-stage]')?.getBoundingClientRect();
    return rect && rect.width > 0 ? { share: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)), away: Math.abs(clientX - (rect.left + position * rect.width)) } : null;
  };
  /** At Fit a drag anywhere moves the line, as in the review; zoomed in only one on the line, the others move the pictures. */
  const swipeHandlers = mode !== 'swipe' ? {} : {
    onPointerDownCapture: (event: React.PointerEvent) => {
      fingers.current.add(event.pointerId);
      const at = lineAt(event.clientX);
      // A second finger is a pinch, the stage's.
      if (fingers.current.size > 1 || !at || (event.pointerType === 'mouse' && event.button !== 0)) return void (line.current = null);
      if (!fit && at.away > LINE_REACH) return;
      line.current = event.pointerId;
      setPosition(at.share);
      if (fit) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMoveCapture: (event: React.PointerEvent) => {
      if (line.current !== event.pointerId) return;
      const at = lineAt(event.clientX);
      if (at) setPosition(at.share);
    },
    onPointerUpCapture: (event: React.PointerEvent) => {
      fingers.current.delete(event.pointerId);
      line.current = null;
    },
    onPointerCancelCapture: (event: React.PointerEvent) => {
      fingers.current.delete(event.pointerId);
      line.current = null;
    },
  };

  const columns = !!canvas && sideBySideColumns(canvas, width);
  return (
    <div
      ref={area}
      className="absolute inset-0"
      data-compare-pictures={mode}
      data-compare-fit={fit ? '' : undefined}
      // A finger on the swipe view moves its line or the pictures, never the page.
      data-claims-arrows={mode === 'swipe' ? 'true' : undefined}
      {...swipeHandlers}
    >
      <style href="plannotator-compare-pictures" precedence="default">{`
[data-compare-pictures] [data-image-viewport] { overflow: visible; padding: 0 !important; max-width: none; }
[data-compare-pictures=swipe][data-compare-fit] [data-compare-stage] { cursor: ew-resize !important; }
[data-compare-pictures] [data-swipe-divider] > div:first-child { transform: scaleX(calc(1 / var(--compare-scale, 1))); }
[data-compare-pictures] [data-swipe-divider] > div:nth-child(2) { transform: translateY(-50%) scale(calc(1 / var(--compare-scale, 1))); }
`}</style>
      {layout && mode === 'side' && (
        <div className={`absolute inset-0 flex ${columns ? '' : 'flex-col'} gap-4`} data-compare-columns={columns ? '' : undefined}>
          {(['old', 'new'] as const).map((side) => (
            <div key={side} className="relative min-h-0 min-w-0 flex-1" data-compare-side={side}>
              {stage(
                <SinglePane image={picture(side)} side={side} layout={layout} box={both![side]} maxHeight={Number.POSITIVE_INFINITY} maskColor="" />,
                `${side === 'old' ? 'Now' : 'After'}: ${name}`,
                <span ref={floats[side]} className={NAME}>{side === 'old' ? 'Now' : 'After'}</span>,
                {
                  ref: side === 'old' ? lead : second,
                  stageAttributes: { 'data-compare-stage': side },
                  onViewChange: (view, _size, eased) => {
                    moveTo(floats[side].current, Math.max(0, view.x), Math.max(0, view.y + NAME_ROW - 24), eased);
                    (side === 'old' ? second : first).current?.follow(view, eased);
                  },
                  ...(side === 'old' ? { onScaleChange: zoom.onScaleChange, onImageLoad: zoom.onImageLoad } : {}),
                },
              )}
            </div>
          ))}
        </div>
      )}
      {layout && mode !== 'side' && stage(
        <StackedStage mode={mode} before={picture('old')} after={picture('new')} layout={layout} maxHeight={Number.POSITIVE_INFINITY} position={position} onPosition={setPosition} opacity={opacity} maskColor="" labels={false} />,
        `Now and after: ${name}`,
        <>
          {mode === 'swipe' && <span ref={floats.left} className={NAME}>Now</span>}
          {mode === 'swipe' && <span ref={floats.right} className={NAME}>After</span>}
          {mode === 'onion' && (
            <label ref={floats.slider} className="absolute left-0 top-0 z-[1] flex items-center gap-3 rounded bg-background/85 px-2 py-1 text-[13px] text-muted-foreground" onPointerDown={(event) => event.stopPropagation()}>
              Now
              <input type="range" min={0} max={100} value={Math.round(opacity * 100)} onChange={(event) => setOpacity(Number(event.target.value) / 100)} aria-label="After opacity" data-onion-opacity="" className={ONION_SLIDER_CLASS} />
              After
            </label>
          )}
        </>,
        {
          ref: lead,
          stageAttributes: { 'data-compare-stage': 'both' },
          onScaleChange: zoom.onScaleChange,
          onImageLoad: zoom.onImageLoad,
          onViewChange: (view, size, eased) => {
            placed.current = { view, stage: size, eased };
            floatTo(placed.current);
          },
        },
      )}
    </div>
  );
}

/** The view menu. In Decide the lightbox stands in a modal dialog, and so must the menu. */
function PairViews({ name, phone }: { name: string; phone: boolean }) {
  const [home, setHome] = useState<HTMLElement | null>(null);
  return (
    <span ref={(el) => setHome(el?.closest<HTMLElement>('dialog') ?? null)} className="contents">
      <ImageViewMenu filePath={name} comparable differencesAvailable={false} viewsOnly container={home} touch={phone} className="h-9 !px-3 !text-[13.5px] bg-card" />
    </span>
  );
}

/** A pair as one of the lightbox's pictures: its stage, and the view menu in the header. */
export function pairOf(before: string, after: string, name: string, phone: boolean): Pick<LightboxImage, 'stage' | 'tools'> {
  return {
    stage: (zoom) => <CompareStage before={before} after={after} name={name} zoom={zoom} />,
    tools: <PairViews name={name} phone={phone} />,
  };
}
