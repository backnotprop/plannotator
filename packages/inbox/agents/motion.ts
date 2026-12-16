import './faceSources';
import { useLayoutEffect, type RefObject } from 'react';
import { coverAgentMarks } from '@plannotator/ui/components/agentFace/motion';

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
