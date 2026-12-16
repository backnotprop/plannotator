/**
 * A question's before and after in the lightbox: the review's own views (Side by side, Swipe, Onion skin) over the two
 * pictures, at one scale, in the view the person chose last there or here.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LightboxImage } from '@plannotator/ui/components/ImageLightbox';
import { SIDE_BY_SIDE_GAP, sideBySideColumns, sideBySidePaneWidth, stageLayout, unionCanvas, type Size } from '@plannotator/review-editor/components/image-diff/geometry';
import { useImageDiffSettings } from '@plannotator/review-editor/components/image-diff/imageDiffSettings';
import { SinglePane, StackedStage } from '@plannotator/review-editor/components/image-diff/ImageStage';
import { ImageViewMenu } from '@plannotator/review-editor/components/image-diff/ImageViewMenu';
import { ONION_SLIDER_CLASS } from '@plannotator/review-editor/components/image-diff/metaRow';

const LABEL = 28;

function CompareStage({ before, after, actual, onScale }: { before: string; after: string; actual: boolean; onScale: (scale: number) => void }) {
  const { mode } = useImageDiffSettings();
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size | null>(null);
  const [sizes, setSizes] = useState<{ old?: Size; new?: Size }>({});
  const [position, setPosition] = useState(0.5);
  const [opacity, setOpacity] = useState(0.5);
  const [scroll, setScroll] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () => setRoom({ width: el.clientWidth, height: el.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    for (const [side, url] of [['old', before], ['new', after]] as const) {
      const img = new Image();
      img.onload = () => setSizes((s) => ({ ...s, [side]: { width: img.naturalWidth || 300, height: img.naturalHeight || 150 } }));
      img.src = url;
    }
  }, [before, after]);
  const ready = room && sizes.old && sizes.new ? { old: sizes.old, new: sizes.new } : null;
  const canvas = ready && unionCanvas(ready.old, ready.new);
  const columns = !!canvas && sideBySideColumns(canvas, room!.width);
  const side = mode === 'side';
  const rows = side && !columns ? 2 : 1;
  const foot = mode === 'onion' ? 40 : 0;
  const available = room && {
    width: side ? sideBySidePaneWidth(room.width, columns) : room.width,
    height: Math.max(80, (room.height - foot - (rows - 1) * SIDE_BY_SIDE_GAP) / rows - LABEL),
  };
  const layout = ready && stageLayout({ ...ready, available: available!, zoom: actual ? 'actual' : 'fit', dpr: window.devicePixelRatio || 1 });
  const scale = layout?.scale;
  useEffect(() => {
    if (scale) onScale(scale);
  }, [scale, onScale]);
  return (
    <div ref={ref} className="absolute inset-0 flex flex-col items-center justify-center" data-compare-pictures={mode}>
      {layout && side && (
        <div className={`flex max-w-full ${columns ? '' : 'flex-col'}`} style={{ gap: SIDE_BY_SIDE_GAP }}>
          {(['old', 'new'] as const).map((s) => (
            <div key={s} className="min-w-0">
              <SinglePane image={{ url: s === 'old' ? before : after, alt: s === 'old' ? 'Before' : 'After', size: layout[s]! }} side={s} layout={layout} box={layout[s]!} maxHeight={available!.height} maskColor="" label={s === 'old' ? 'Before' : 'After'} labelAbove onScrollPosition={(left, top) => setScroll({ left, top })} scrollTo={scroll} />
            </div>
          ))}
        </div>
      )}
      {layout && !side && (
        <div className="max-w-full">
          <StackedStage mode={mode} before={{ url: before, alt: 'Before', size: layout.old! }} after={{ url: after, alt: 'After', size: layout.new! }} layout={layout} maxHeight={available!.height} position={position} onPosition={setPosition} opacity={opacity} maskColor="" labelsAbove />
        </div>
      )}
      {layout && mode === 'onion' && (
        <label className="mt-3 flex items-center gap-3 text-[13px] text-muted-foreground">
          Before
          <input type="range" min={0} max={100} value={Math.round(opacity * 100)} onChange={(e) => setOpacity(Number(e.target.value) / 100)} aria-label="After opacity" data-onion-opacity="" className={ONION_SLIDER_CLASS} />
          After
        </label>
      )}
    </div>
  );
}

/** A pair as one of the lightbox's pictures: its stage, and the view menu in the header. */
export function pairOf(before: string, after: string, name: string, phone: boolean): Pick<LightboxImage, 'stage' | 'tools'> {
  return {
    stage: ({ actual, onScale }) => <CompareStage before={before} after={after} actual={actual} onScale={onScale} />,
    tools: <ImageViewMenu filePath={name} comparable differencesAvailable={false} viewsOnly touch={phone} className="h-9 !px-3 !text-[13.5px] bg-card" />,
  };
}
