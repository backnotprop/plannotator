/**
 * A before and after pair as one of the lightbox's pictures (ComparePictures.tsx). Its views are code review's image
 * comparison, so the module is fetched on first use, never on the window's first paint (tests/entry-assets.test.ts):
 * asked for as soon as a pair is opened, and drawn the moment it is in.
 */
import { Suspense } from 'react';
import type { LightboxImage } from '@plannotator/ui/components/lightboxImages';
import { lazyPart } from './lazyParts';

const Stage = lazyPart(() => import('./ComparePictures').then(({ CompareStage }) => ({ default: CompareStage })));
const Views = lazyPart(() => import('./ComparePictures').then(({ PairViews }) => ({ default: PairViews })));

/** The pair's stage, and the view menu in the header. */
export function pairOf(before: string, after: string, name: string, phone: boolean): Pick<LightboxImage, 'stage' | 'tools'> {
  void Stage.preload().catch(() => undefined);
  return {
    stage: (zoom) => (
      <Suspense fallback={null}>
        <Stage.Part before={before} after={after} name={name} zoom={zoom} />
      </Suspense>
    ),
    tools: (
      <Suspense fallback={null}>
        <Views.Part name={name} phone={phone} />
      </Suspense>
    ),
  };
}
