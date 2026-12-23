/**
 * The review page's file rail, one piece for a PR's review (PullReview.tsx) and this computer's work (LocalReview.tsx),
 * so the two cannot drift apart: the rail itself (`nav.ib-rrail`, "Changed files"), its drag handle (180 to 480 px,
 * arrows 16 px, a double click back to 280), the width kept for both pages, and the `--ib-rail-w` the page's grid and
 * the handle read. What the rail holds stays each page's own (a PR's stack, scope rows, viewed marks; a plain tree).
 */
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { RailWidthHandle, useRailWidth } from './RailWidthHandle';

export interface ReviewRailWidth {
  width: number;
  setWidth: (next: number) => void;
  /** Goes on the page (`.ib-prreview`): its grid's first column and the handle's place. */
  style: CSSProperties;
}

/** The rail's kept width, for the page that draws a ReviewRail. */
export function useReviewRail(): ReviewRailWidth {
  const [width, setWidth] = useRailWidth();
  return { width, setWidth, style: { '--ib-rail-w': `${width}px` } as CSSProperties };
}

export interface ReviewRailProps extends Omit<HTMLAttributes<HTMLElement>, 'className' | 'children'> {
  rail: ReviewRailWidth;
  /** False while the rail is not beside the diff (a phone's sheet, a page too narrow): no handle. */
  resizable: boolean;
  navRef?: Ref<HTMLElement>;
  children: ReactNode;
}

export function ReviewRail({ rail, resizable, navRef, children, ...nav }: ReviewRailProps) {
  return (
    <>
      <nav className="ib-rrail" ref={navRef} aria-label="Changed files" {...nav}>
        {children}
      </nav>
      {resizable && <RailWidthHandle width={rail.width} onWidth={rail.setWidth} />}
    </>
  );
}
