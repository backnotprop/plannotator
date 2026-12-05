import React from 'react';
import { useGuideHost, type GuideProseWhere } from './host';

/**
 * A block of the guide's prose, passed through the host's `renderProse` when
 * set; as drawn otherwise. `where: null`: words that are not the guide's
 * (the "Everything else" card's), always as drawn.
 */
export function GuideProse({ where, children }: { where: GuideProseWhere | null; children: React.ReactElement }) {
  const renderProse = useGuideHost().renderProse;
  return <>{(where && renderProse?.(children, where)) ?? children}</>;
}
