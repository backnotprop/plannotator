import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArtifactSizes, useArtifactSize, type ArtifactSize } from '../components/ArtifactSize';
import { attachmentImageUrl } from '../attachments';
import { artifactImageUrl } from '../images';
import { Icon } from '../icons';
import { useShownMedia } from '../data/machineBack';
import { fileAwayOf, fileMarkLine, useMarksVersion } from '../data/artifactMarks';
import { useListPlace } from './listPlace';
import { VisibleRows } from './VisibleRows';

interface Tile {
  id: string;
  title: string;
  seen_at?: string | null;
  views: readonly { attachment_id: string; kind: string; side: string | null; width: number | null; height?: number | null }[];
}

export function Cover({ item, size }: { item: Tile; size: ArtifactSize }) {
  useMarksVersion();
  const all = item.views.filter(view => view.kind === 'image');
  const images = all.filter(view => !fileAwayOf(view.attachment_id));
  const cover = images.find(view => view.side === 'after') ?? images[0];
  const media = useShownMedia(cover?.attachment_id, cover?.attachment_id);
  const away = all[0] && !cover ? fileAwayOf(all[0].attachment_id) : null;
  if (away) return <span className="ib-att-mark" data-cover-away="">{fileMarkLine(away.mark, all[0]!.attachment_id)}</span>;
  if (!cover || media.failed) return <Icon name="doc" size={32} />;
  const before = images.find(view => view.side === 'before');
  const tall = (image: typeof cover) => !!image.width && !!image.height && image.height > image.width;
  const pair = before && before !== cover && tall(cover) && tall(before);
  return <>{(pair ? [before, cover] : [cover]).map(image =>
    <img key={`${image.attachment_id} ${media.key}`} alt="" loading="lazy" decoding="async" onError={media.onError}
      src={artifactImageUrl(attachmentImageUrl({ id: image.attachment_id }, 'sent'), image.width ?? undefined, size, image.attachment_id)} />)}</>;
}

const firstId = (row: readonly Tile[]) => row[0]!.id;

function Tiles({ items, columns, size, open }: { items: readonly Tile[]; columns: number; size: ArtifactSize; open: (id: string) => void }) {
  const rows = useMemo(() => {
    const result: Tile[][] = [];
    for (let i = 0; i < items.length; i += columns) result.push(items.slice(i, i + columns));
    return result;
  }, [items, columns]);
  return <ul>
    <VisibleRows key={columns} initialRows={3} items={rows} idOf={firstId}>
      {(row, place) => <li className="ib-review-row" ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {row.map(item => <button type="button" key={item.id} data-review-tile={item.id} onClick={() => open(item.id)}>
          <span data-new={item.seen_at === null || undefined}><Cover item={item} size={size} /></span>
          <b dir="auto">{item.title}</b>
        </button>)}
      </li>}
    </VisibleRows>
  </ul>;
}

/** A row is the unit the Threads panel measures. Reflow the rows when the pane or the artifact size changes. */
export function ReviewWall({ waiting, fresh, seen, other, markAll, open, place, questions = 0, decide }: {
  waiting: readonly Tile[];
  fresh: readonly Tile[];
  seen: readonly Tile[];
  other: readonly Tile[];
  markAll?: () => void;
  open: (id: string) => void;
  place?: { top: number; expanded: boolean };
  questions?: number;
  decide?: () => void;
}) {
  const sizes = useArtifactSize(true);
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState(place?.expanded ?? false);
  const scroller = useRef<HTMLDivElement>(null);
  useListPlace(scroller);
  useLayoutEffect(() => {
    if (!place || !width) return;
    const node = scroller.current!;
    node.scrollTop = place.top;
    return () => { place.top = node.scrollTop; };
  }, [place, width]);
  useLayoutEffect(() => {
    const node = grid.current!;
    const measure = () => { if (node.clientWidth) setWidth(node.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const columns = width < 560 ? { mini: 3, standard: 2, large: 1 }[sizes.size]
    : Math.max(1, Math.floor((width + 14) / { mini: 152, standard: 264, large: 390 }[sizes.size]));
  const tiles = (items: readonly Tile[]) => <Tiles items={items} columns={columns} size={sizes.size} open={open} />;
  return <section className="ib-review-wall" aria-label="Review wall">
    <div className="ib-co-scroll" ref={scroller}>
      <div className="ib-co-rows" ref={grid}>
        <div className="ib-review-size"><ArtifactSizes {...sizes} /></div>
        {!!(questions + waiting.length) && <h2>Waits for you <span>{questions + waiting.length}</span></h2>}
        {!!questions && <button type="button" className="ib-co-btn" onClick={decide}>{questions === 1 ? 'One question' : `${questions} questions`}</button>}
        {!!waiting.length && tiles(waiting)}
        {!!fresh.length && <>
          {markAll && <button type="button" className="ib-co-btn ib-review-mark" onClick={markAll}>Mark all as seen</button>}
          <h2>New <span>{fresh.length}</span></h2>{tiles(fresh)}
        </>}
        {!!seen.length && <div className="ib-review-seen"><h2>Seen <span>{seen.length}</span></h2>
          <Tiles items={seen} columns={Math.ceil(columns * 1.4)} size="mini" open={open} /></div>}
        {!!other.length && <><button type="button" className="ib-co-btn" aria-expanded={expanded} onClick={() => { if (place) place.expanded = !expanded; setExpanded(!expanded); }}>
          Not on the list <span>{other.length}</span><Icon name={expanded ? 'chevD' : 'chevR'} size={14} />
        </button>{expanded && tiles(other)}</>}
      </div>
    </div>
  </section>;
}
