import { useLayoutEffect, useRef, useState } from 'react';
import { Cover } from './ReviewWall';
import type { Review } from './useReview';
import { Icon } from '../icons';

export function ReviewStrip({ review, step }: { review: Review; step: (delta: -1 | 1) => void }) {
  const { strip, select, current } = review;
  const index = current ? strip.indexOf(current) : -1;
  const row = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState([0, 12]);
  const pitch = 94;
  useLayoutEffect(() => {
    const node = row.current!;
    const measure = () => {
      const start = Math.floor(node.scrollLeft / pitch);
      setRange([Math.max(0, start - 1), start + Math.ceil(node.clientWidth / pitch) + 1]);
    };
    if (index * pitch < node.scrollLeft || (index + 1) * pitch > node.scrollLeft + node.clientWidth)
      node.scrollLeft = Math.max(0, (index + .5) * pitch - node.clientWidth / 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure);
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, [index]);
  return <nav className="ib-review-strip" aria-label="Review items">
    <button className="ib-iconbtn" type="button" aria-label="Previous item" disabled={index <= 0} onClick={() => step(-1)}><Icon name="chevL" /></button>
    <div ref={row}>
      <div style={{ width: pitch * strip.length }}>
        {strip.slice(range[0],range[1]).map((item,i) =>
          <button key={item.key} type="button" aria-current={current === item} title={item.title} aria-label={item.title}
            data-new={item.seen_at === null || undefined} style={{ left: (i + range[0]) * pitch + 4 }} onClick={() => select(item)}>
            <Cover item={item} size="mini" />
          </button>)}
      </div>
    </div>
    <button className="ib-iconbtn" type="button" aria-label="Next item" onClick={() => step(1)}><Icon name="chevR" /></button>
  </nav>;
}
