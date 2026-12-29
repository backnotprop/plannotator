// The window's top-left strip on a computer: the sidebar button, then Back and Forward at the sidebar's right edge. It
// follows the sidebar's animated width, so it moves with the sidebar; closed, the three sit together and the headers
// clear them (windowStrip.css). In a browser it is the only sidebar button on a computer (a phone keeps the headers'
// own, PhoneSidebarTrigger); in Plannotator Desktop it sits beside the window's buttons (the person, 2026-12-14).

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { SidebarTrigger, useSidebar } from '@plannotator/ui/components/shell';
import { Tip } from '@plannotator/ui/components/inbox-thread/Tip';
import { holdPageMark } from '@plannotator/ui/utils/pageMarks';
import { ListHeadSearchCompose } from '../parts/ListHeadSearchCompose';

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

/** `desktop`: drawn after the page (Blink reads app regions in layout order, so its buttons win over a header), no tips. */
export function WindowStrip({ desktop = false }: { desktop?: boolean }) {
  const rail = useRef<HTMLDivElement>(null);
  const edges = useHistoryEdges();
  useSyncExternalStore(watchActs, () => actsSeen, () => 0);
  const acts = useSidebar().open ? stripActs.at(-1)?.current : undefined;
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
  return (
    <div ref={rail} className="ib-drail" data-window-strip="" data-desktop-rail={desktop ? '' : undefined}>
      <SidebarTrigger />
      <span className="ib-drail-sp" />
      {acts && (
        <span className="ib-drail-acts">
          <ListHeadSearchCompose phone={false} inSidebar onSearch={acts.onSearch && ((at) => stripActs.at(-1)?.current.onSearch?.(at))} onCompose={acts.onCompose && ((at) => stripActs.at(-1)?.current.onCompose?.(at))} />
        </span>
      )}
      {desktop ? back : <Tip content="Back">{back}</Tip>}
      {desktop ? forward : <Tip content="Forward">{forward}</Tip>}
    </div>
  );
}

export type StripActs = { onSearch?: (opener: HTMLElement) => void; onCompose?: (opener: HTMLElement) => void };
const stripActs: { current: StripActs }[] = [];
const actsWatchers = new Set<() => void>();
let actsSeen = 0;
const watchActs = (onChange: () => void) => (actsWatchers.add(onChange), () => void actsWatchers.delete(onChange));
const actsChanged = () => { actsSeen += 1; for (const watcher of actsWatchers) watcher(); };

/** The sidebar's heading is hidden: its Search and New message sit on the strip's row while the sidebar is open. */
export function useStripActs(on: boolean, acts: StripActs): void {
  const held = useRef(acts);
  held.current = acts;
  const which = `${!!acts.onSearch}${!!acts.onCompose}`;
  useEffect(() => {
    if (!on) return undefined;
    stripActs.push(held);
    actsChanged();
    return () => {
      stripActs.splice(stripActs.indexOf(held), 1);
      actsChanged();
    };
  }, [on, which]);
}

/** A full-screen layer covers the window and the strip with it: the strip goes, so a host's drag band over it drags (Blink reads app regions in page order, not by z-index). Focus on the strip comes back to it when the layer closes. */
export function useCoversStrip(on: boolean): void {
  // Read while rendering, before a child's effect moves focus into what covers the strip.
  const heldAt = useRef<HTMLElement | null>(null);
  const wasOn = useRef(false);
  if (on && !wasOn.current && typeof document !== 'undefined') heldAt.current = document.activeElement?.closest<HTMLElement>('[data-window-strip] button') ?? null;
  wasOn.current = on;
  useLayoutEffect(() => {
    if (!on) return undefined;
    const held = heldAt.current;
    const release = holdPageMark(document.documentElement, 'data-ib-strip-covered');
    return () => {
      release();
      if (held) requestAnimationFrame(() => { if (held.isConnected && document.activeElement === document.body) held.focus(); });
    };
  }, [on]);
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
