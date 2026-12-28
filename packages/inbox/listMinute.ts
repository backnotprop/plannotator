/**
 * The debug log's `list_minute`: one line for a minute in which threads were opened or the list refreshed, with how
 * long they took and how much of the list the page holds. It hears the marks perfMarks.ts makes, which exist only
 * while the debug log is on, so without it nothing runs.
 */
import { debugMemory, debugNote, openRoute } from './debugLog';
import { listRowOrder } from './listRows';

const MINUTE_MS = 60_000;

function spread(name: string, ms: number[]): Record<string, number | undefined> {
  const sorted = ms.toSorted((a, b) => a - b);
  const at = (share: number) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!) : undefined);
  return { [`${name}_p50`]: at(0.5), [`${name}_p90`]: at(0.9), [`${name}_max`]: at(1) };
}

/** Returns the stop. */
export function watchListMinute(): () => void {
  if (typeof PerformanceObserver === 'undefined') return () => {};
  let opens: number[] = [];
  let refreshes: number[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    timer = undefined;
    debugNote('list_minute', {
      ...openRoute(window.location.hash),
      rows: listRowOrder(document.querySelector('.ib-listcol .ib-lbody')).length,
      opens: opens.length,
      ...spread('open', opens),
      refreshes: refreshes.length,
      ...spread('refresh', refreshes),
      ...debugMemory(),
    });
    opens = [];
    refreshes = [];
  };
  const marks = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.name === 'pn:thread-open') opens.push(entry.duration);
      else if (entry.name === 'pn:refresh') refreshes.push(entry.duration);
      else continue;
      timer ??= setTimeout(write, MINUTE_MS);
    }
  });
  marks.observe({ type: 'measure' });
  return () => {
    marks.disconnect();
    clearTimeout(timer);
  };
}
