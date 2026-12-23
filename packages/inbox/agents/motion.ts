import './faceSources';
import { useLayoutEffect, type RefObject } from 'react';
import { coverAgentMarks, watchMarkMotion } from '@plannotator/ui/components/agentFace/motion';

export * from '@plannotator/ui/components/agentFace/motion';

export function useCoveredMarks(ref: RefObject<HTMLElement | null>, covered: boolean, selector?: string) {
  useLayoutEffect(() => {
    if (!covered) return;
    const el = selector ? ref.current?.querySelector<HTMLElement>(selector) : ref.current;
    if (!el) return;
    coverAgentMarks(el, true);
    return () => coverAgentMarks(el, false);
  }, [ref, covered, selector]);
}

/** A CSS loop on the ring itself. Keep its phase across covers and tab changes. */
export function watchRing(el: HTMLSpanElement | SVGSVGElement | null) {
  if (!el) return;
  const stop = watchMarkMotion(el, off => { el.style.animationPlayState = off ? 'paused' : ''; });
  return () => {
    stop();
    el.style.animationPlayState = '';
  };
}
