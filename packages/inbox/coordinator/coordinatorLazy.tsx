/**
 * The coordinator's chunk (CoordinatorParts.tsx) through the window's lazy pattern (lazyParts.tsx `lazyPart`): asked
 * for only when the switch is on and a coordinator draws. A chunk that cannot arrive draws nothing beside the chat or in
 * the sidebar, and the next draw asks for it again.
 */
import { Suspense, type ReactNode } from 'react';
import { LazyBlockBoundary } from '@plannotator/ui/components/LazyBlockBoundary';
import { lazyPart } from '../lazyParts';

const parts = () => import('./CoordinatorParts');
export const CoordinatorNoticePart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorNotice })));
export const ReviewPart = lazyPart(() => parts().then(mod => ({ default: mod.ReviewWindow })));
export const CoordinatorFirstPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorFirst })));
export const CoordinatorSidePart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorSide })));
// The sidebar and list already requested the module. Resolve the chat exports in the
// same turn so its first render does not suspend each of the header and dock separately.
async function entries() {
  const mod = await parts();
  await Promise.all([CoordinatorHeadPart.preload(), CoordinatorSidePart.preload(), CoordinatorNoticePart.preload(), CoordinatorFirstPart.preload()]);
  return mod;
}
export const CoordinatorNavPart = lazyPart(() => entries().then((mod) => ({ default: mod.CoordinatorNavEntries })));
export const CoordinatorHeadPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorHead })));
export const TotMarkPart = lazyPart(() => entries().then((mod) => ({ default: mod.TotMark })));
export const CoordinatorPassedUpPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorPassedUp })));

/** Its boundary: `instead` (nothing, unless given) while the chunk arrives or if it cannot. */
export function CoordinatorBoundary({ children, retry, instead = null }: { children: ReactNode; retry: () => void; instead?: ReactNode }) {
  return (
    <LazyBlockBoundary
      fallback={() => {
        retry();
        return instead;
      }}
    >
      <Suspense fallback={instead}>{children}</Suspense>
    </LazyBlockBoundary>
  );
}
