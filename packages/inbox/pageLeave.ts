/**
 * The page hiding or going: a closed tab, a reload, a phone switching apps. Words still waiting for their typing pause
 * are saved then with a keepalive request, so they outlive the page (the thread's answer cards, decision mode).
 */
import { useEffect, useRef } from 'react';

/** The tab turning hidden (a phone may end it there without another word), and shown again. Returns the way to stop. */
export function onTabHidden(hidden: () => void, shown: () => void): () => void {
  const tell = () => (document.visibilityState === 'hidden' ? hidden() : shown());
  document.addEventListener('visibilitychange', tell);
  return () => document.removeEventListener('visibilitychange', tell);
}

/** Runs `onLeave` each time the page hides or goes (`pagehide`, or the tab turning hidden). */
export function usePageLeave(onLeave: () => void): void {
  const latest = useRef(onLeave);
  latest.current = onLeave;
  useEffect(() => {
    const onHide = () => latest.current();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
}
