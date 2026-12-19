// Plannotator Desktop's top strip (approval: the person, 2026-12-14, "the Codex way"): beside the window's buttons,
// the sidebar toggle, then Back and Forward at the sidebar's right edge. It follows the sidebar's animated width, so it
// moves with the sidebar; closed, the three sit together and the headers clear them (inbox.css "Desktop").

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { SidebarTrigger } from '@plannotator/ui/components/shell';
import { Tip } from '@plannotator/ui/components/inbox-thread/Tip';

/** The page is in Plannotator Desktop's window: its user agent carries `PlannotatorDesktop/<version>`. */
export const IN_DESKTOP = typeof navigator !== 'undefined' && /\bPlannotatorDesktop\//.test(navigator.userAgent);

interface NavigationLike extends EventTarget {
  canGoBack: boolean;
  canGoForward: boolean;
}

function useHistoryEdges() {
  const nav = (globalThis as { navigation?: NavigationLike }).navigation;
  const [edges, setEdges] = useState({ back: nav?.canGoBack ?? true, forward: nav?.canGoForward ?? true });
  useEffect(() => {
    if (!nav) return;
    const sync = () => setEdges({ back: nav.canGoBack, forward: nav.canGoForward });
    sync();
    nav.addEventListener('currententrychange', sync);
    return () => nav.removeEventListener('currententrychange', sync);
  }, [nav]);
  return edges;
}

const chevron = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** Back and Forward over the window's own history: the same entries the browser's buttons and the swipe walk. */
export function HistoryButtons({ tips = false }: { tips?: boolean }) {
  const edges = useHistoryEdges();
  const back = (
    <button type="button" className="ib-drail-btn" aria-label="Back" disabled={!edges.back} onClick={() => history.back()} data-history-back="">
      {chevron('m15 18-6-6 6-6')}
    </button>
  );
  const forward = (
    <button type="button" className="ib-drail-btn" aria-label="Forward" disabled={!edges.forward} onClick={() => history.forward()} data-history-forward="">
      {chevron('m9 18 6-6-6-6')}
    </button>
  );
  if (!tips) return <>{back}{forward}</>;
  // A disabled button takes no pointer: no tip on one.
  return (
    <>
      {edges.back ? <Tip content="Back">{back}</Tip> : back}
      {edges.forward ? <Tip content="Forward">{forward}</Tip> : forward}
    </>
  );
}

export function DesktopRail({ nav = true, tips = false }: { nav?: boolean; tips?: boolean }) {
  const rail = useRef<HTMLDivElement>(null);
  // The sidebar's allocated width (`.ib-sb-gap`, animated); 0 while closed.
  useLayoutEffect(() => {
    const gap = document.querySelector<HTMLElement>('.ib-sb-gap');
    const el = rail.current;
    if (!gap || !el) return;
    const follow = () => el.style.setProperty('--ib-drail-w', `${gap.getBoundingClientRect().width}px`);
    follow();
    const watch = new ResizeObserver(follow);
    watch.observe(gap);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={rail} className="ib-drail" data-desktop-rail="">
      <SidebarTrigger />
      {nav && <span className="ib-drail-sp" />}
      {nav && <HistoryButtons tips={tips} />}
    </div>
  );
}

/** Below this much room between a header's padding, its Search and New message move into its ⋯ menu. */
const FOLD_BELOW = 340;

/**
 * Desktop with the sidebar closed: the strip takes the header's first 180 px, so a narrow column (a thread open beside
 * the list in a small window) has no room for the title and every button. True while it has not.
 */
export function useDesktopHeadFold(sidebarClosed: boolean): [RefObject<HTMLDivElement | null>, boolean] {
  const head = useRef<HTMLDivElement>(null);
  const [fold, setFold] = useState(false);
  const active = IN_DESKTOP && sidebarClosed;
  useLayoutEffect(() => {
    const el = head.current;
    if (!active || !el) {
      setFold(false);
      return;
    }
    const measure = () => {
      const style = getComputedStyle(el);
      setFold(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) < FOLD_BELOW);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [active]);
  return [head, fold];
}
