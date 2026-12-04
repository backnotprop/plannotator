import React from 'react';
import { useGuideHost, type GuideProseWhere } from './host';

/** A block of the guide's prose, passed through the host's `renderProse` when set; as drawn otherwise. */
export function GuideProse({ where, children }: { where: GuideProseWhere; children: React.ReactElement }) {
  return <>{useGuideHost().renderProse?.(children, where) ?? children}</>;
}
