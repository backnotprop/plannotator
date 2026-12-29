/**
 * The foot of an agent list: "+ New", then each kind of agent the list's computer can start, side by side. Each is one
 * option of the list around it, `index` on from `first`. Names go before anything is cut: see `FITS`.
 */
import { useLayoutEffect, useRef } from 'react';
import { HostMark, Icon } from '../icons';
import type { NewAgent } from '../thread/newAgents';

/** Tried in order until the line fits. The first kind keeps its name until nothing else is left to drop. */
const FITS = ['all', 'marks', 'names', 'least', 'only-marks'] as const;

export function StartKinds({ starts, first, listId, activeIndex, onPick }: {
  starts: readonly NewAgent[];
  first: number;
  listId: string;
  activeIndex: number | null;
  onPick: (index: number) => void;
}) {
  const line = useRef<HTMLDivElement | null>(null);
  const measured = useRef('');
  const words = starts[0]?.detail ?? '';
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const key = `${el.clientWidth}\n${words}\n${starts.map((s) => s.id).join('\n')}`;
    if (key === measured.current) return;
    measured.current = key;
    for (const fit of FITS) {
      el.dataset.fit = fit;
      if (el.scrollWidth <= el.clientWidth) break;
    }
  });
  return (
    <div ref={line} className="ib-at-kinds" data-start-kinds="">
      <span className="ib-at-new" aria-hidden="true"><Icon name="plus" size={14} /></span>
      <span className="ib-at-newword" aria-hidden="true">New</span>
      {starts.map((option, i) => (
        <div
          key={option.id}
          id={`${listId}-option-${first + i}`}
          role="option"
          aria-selected={activeIndex === first + i}
          aria-label={`${option.label} ${option.detail}`}
          title={`${option.label} ${option.detail}`}
          className="ib-tg-opt ib-at-kind"
          data-tag-option={option.id}
          data-tag-start=""
          // Before the field loses focus, or the blur would close the list.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(first + i);
          }}
        >
          <HostMark host={option.host} tip={false} />
          <span className="ib-at-kindname">{option.agent}</span>
        </div>
      ))}
      <span className="ib-tg-od ib-at-where" aria-hidden="true">{words}</span>
    </div>
  );
}
