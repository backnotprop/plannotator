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
export const CoordinatorSidePart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorSide })));
export const CoordinatorInboxPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorInbox })));
export const CoordinatorNavPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorNavEntries })));
export const CoordinatorHeadPart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorHead })));
export const CoordinatorRunFacePart = lazyPart(() => parts().then((mod) => ({ default: mod.CoordinatorRunFace })));
export const TotMarkPart = lazyPart(() => parts().then((mod) => ({ default: mod.TotMark })));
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
