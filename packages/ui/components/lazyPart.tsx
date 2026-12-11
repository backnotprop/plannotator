import React, { Suspense } from 'react';
import { LazyBlockBoundary } from './LazyBlockBoundary';

/**
 * A component that loads as its own chunk the first time it is drawn, with the
 * same name and props as the one it stands for. While the chunk loads it draws
 * `pending(props)` (nothing by default: the parts this is for open on a click,
 * or belong to a mode the page is switching into). When the chunk cannot load,
 * its `LazyBlockBoundary` draws `fallback(notice)` ("Couldn't load this view.
 * Reload") in its place and the rest of the page stays mounted.
 */
export function lazyPart<P extends object>(
  Lazy: React.ComponentType<P>,
  fallback: (notice: React.ReactNode, props: P) => React.ReactNode = floatingNotice,
  pending: (props: P) => React.ReactNode = () => null,
): React.FC<P> {
  return (props: P) => (
    <LazyBlockBoundary fallback={(notice) => fallback(notice, props)}>
      <Suspense fallback={pending(props)}>
        <Lazy {...props} />
      </Suspense>
    </LazyBlockBoundary>
  );
}

/** A popout, dialog or overlay that could not load: the notice at the foot of the window, where it is seen. */
export function floatingNotice(notice: React.ReactNode): React.ReactNode {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex justify-center">
      <div className="pointer-events-auto rounded-md bg-popover px-3 py-1.5 shadow-md">{notice}</div>
    </div>
  );
}

/** A part in the page's flow that could not load: the notice in its place. */
export function inlineNotice(notice: React.ReactNode): React.ReactNode {
  return <div className="px-4 py-2">{notice}</div>;
}
