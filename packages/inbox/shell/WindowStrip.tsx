// The bar across the top of the window on a computer: the sidebar button, Back and Forward at its left, Search
// and New thread at its right. Nothing in it moves when the sidebar or a thread opens. In a browser it holds the only
// sidebar button on a computer (a phone keeps the headers' own, PhoneSidebarTrigger); in Plannotator Desktop it is the
// window's title bar, and at a phone's width only its three buttons are drawn.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  const edges = useHistoryEdges();
  useSyncExternalStore(watchActs, () => actsSeen, () => 0);
  const acts = useSidebar().isMobile ? undefined : stripActs.at(-1)?.current;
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
    <div className="ib-drail" data-window-strip="" data-desktop-rail={desktop ? '' : undefined}>
      <span className="ib-drail-nav" data-peek-stays="">
        <SidebarTrigger />
        {desktop ? back : <Tip content="Back">{back}</Tip>}
        {desktop ? forward : <Tip content="Forward">{forward}</Tip>}
      </span>
      {acts && <ListHeadSearchCompose phone={false} onSearch={acts.onSearch && ((at) => stripActs.at(-1)?.current.onSearch?.(at))} onCompose={acts.onCompose && ((at) => stripActs.at(-1)?.current.onCompose?.(at))} />}
    </div>
  );
}

export type StripActs = { onSearch?: (opener: HTMLElement) => void; onCompose?: (opener: HTMLElement) => void };
const stripActs: { current: StripActs }[] = [];
const actsWatchers = new Set<() => void>();
let actsSeen = 0;
const watchActs = (onChange: () => void) => (actsWatchers.add(onChange), () => void actsWatchers.delete(onChange));
const actsChanged = () => { actsSeen += 1; for (const watcher of actsWatchers) watcher(); };

/** What the bar's Search and New thread do: the sidebar's own actions, given while it is mounted (open or closed). */
export function useStripActs(acts: StripActs): void {
  const held = useRef(acts);
  held.current = acts;
  const which = `${!!acts.onSearch}${!!acts.onCompose}`;
  useLayoutEffect(() => {
    stripActs.push(held);
    actsChanged();
    return () => {
      stripActs.splice(stripActs.indexOf(held), 1);
      actsChanged();
    };
  }, [which]);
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
