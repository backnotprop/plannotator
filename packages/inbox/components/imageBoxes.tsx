/**
 * The boxes a comment drew on a picture (approval "image-region-comments", variant C, in the Inbox's viewer): ui's
 * region layer, numbered per picture, the selected one ringed. Loaded the first time the Box tool is pressed or a
 * picture with a box opens (ImageAttachmentView.tsx).
 */
import type { Annotation } from '@plannotator/ui/types';
import { imageRegionNumbers, RegionBoxLayer, regionOf, type RegionBoxItem } from '@plannotator/ui/components/ImageRegions';
import type { NaturalBox } from '@plannotator/ui/components/ImageZoomStage';
import type { ZoomSize, ZoomViewport } from '@plannotator/ui/components/imageZoom';

export interface ImageBoxesProps {
  annotations: readonly Annotation[];
  view: { view: ZoomViewport; stage: ZoomSize; eased: boolean } | null;
  selectedId: string | null;
  draft: NaturalBox | null;
  pending: NaturalBox | null;
  drawing: boolean;
  onPick: (id: string) => void;
}

export default function ImageBoxes({ annotations, view, selectedId, draft, pending, drawing, onPick }: ImageBoxesProps) {
  // All of one picture, whatever src each was made under.
  const numbers = imageRegionNumbers(annotations.map((a) => (a.imageRegion ? { ...a, imageRegion: { ...a.imageRegion, src: 'picture' } } : a)));
  const regions: RegionBoxItem[] = annotations.flatMap((a) => {
    const region = regionOf(a);
    return region ? [{ id: a.id, n: numbers.get(a.id) ?? 0, box: region.box, text: a.text }] : [];
  });
  return (
    <RegionBoxLayer
      view={view?.view ?? null}
      stage={view?.stage ?? null}
      eased={view?.eased ?? false}
      regions={regions}
      selectedId={selectedId}
      draft={draft}
      pending={pending ? { box: pending, n: regions.length + 1 } : null}
      interactive={!drawing}
      onPick={onPick}
    />
  );
}
