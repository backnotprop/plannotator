import { useRef } from 'react';
import type { WhereRow } from '../decisions/WhereMenu';

export interface SittingRow extends WhereRow {
  kind: 'question' | 'look';
  done: boolean;
}

/**
 * Everything Review held since it opened, in the order it first came: questions, then results. A row that leaves the
 * live list (answered, shipped, sent back) stays, done, so the count and the checklist show the progress made.
 */
export function sittingRows(kept: Map<string, SittingRow>, live: readonly SittingRow[]): SittingRow[] {
  for (const row of live) kept.set(row.id, row);
  const here = new Set(live.map(row => row.id));
  const rows = [...kept.values()].map(row => here.has(row.id) ? row : { ...row, done: true });
  return [...rows.filter(row => row.kind === 'question'), ...rows.filter(row => row.kind === 'look')];
}

/** Starts again each time Review opens. */
export function useSitting(active: boolean, live: readonly SittingRow[]): SittingRow[] {
  const kept = useRef(new Map<string, SittingRow>());
  if (!active) {
    if (kept.current.size) kept.current = new Map();
    return [];
  }
  return sittingRows(kept.current, live);
}
