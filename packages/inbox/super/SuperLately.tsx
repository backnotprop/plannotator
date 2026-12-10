/**
 * An agent-curated super thread's settings: "Lately", today's counts as the server keeps them (brought to you, handled
 * quietly; curateApi.ts `curateCountsOf`). Counts only: no cost is known.
 */
import { useId } from 'react';
import { curateCountsOf } from './curateApi';
import { useSuperCounts } from './superStore';
import { SUPER_WORDS as W } from './words';

export function SuperLately({ id }: { id: string }) {
  const ids = useId();
  const counts = curateCountsOf(useSuperCounts(id));
  return (
    <>
      <span className="sp-rl" id={`${ids}-l`}>
        {W.lately}
      </span>
      <div className="sp-rv sp-lately" role="group" aria-labelledby={`${ids}-l`} data-super-lately="">
        <span className="sp-dim">{W.latelyTodayLabel}</span>
        <span>{W.latelyToday(counts.brought, counts.quiet)}</span>
      </div>
    </>
  );
}
