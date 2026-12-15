import './faceSources';
import { useLayoutEffect, type RefObject } from 'react';
import { coverAgentMarks } from '@plannotator/ui/components/agentFace/motion';

export * from '@plannotator/ui/components/agentFace/motion';

export function useCoveredMarks(ref: RefObject<HTMLElement | null>, covered: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!covered || !el) return;
    coverAgentMarks(el, true);
    return () => coverAgentMarks(el, false);
  }, [ref, covered]);
}
