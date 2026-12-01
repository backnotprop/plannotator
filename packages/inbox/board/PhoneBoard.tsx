import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { Icon } from '../icons';
import { laneOfCard, type BoardColumns, boardCounts, boardLanes } from './model';
import { BoardCard, DroppedList, laneEmpty, type CardCommon } from './BoardCard';
import { PhoneAsBoard } from './PhoneColumns';

/**
 * A phone: the lanes as one stacked list in column order, each foldable
 * (Done, its last seven days, and Cancelled folded at the end), Done ending
 * in "All done" when older cards are done. No drag: a card opens full
 * screen, where its column menu moves it.
 */
export function PhoneBoard({
  cards,
  counts,
  board,
  onRestore,
  onColumns,
  ...common
}: CardCommon & { cards: readonly InboxCardWire[]; counts: ReturnType<typeof boardCounts>; board: BoardColumns; onRestore: (card: InboxCardWire) => unknown; onColumns: () => void }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set([...board.lanes.filter((l) => l.kind === 'done').map((l) => l.id), 'dropped']));
  const [allDone, setAllDone] = useState(false);
  const toggle = (key: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const list = (items: readonly InboxCardWire[], empty: string) =>
    items.length ? (
      <ul className="ib-lane-cards">
        {items.map((card) => (
          <BoardCard key={card.id} card={card} {...common} />
        ))}
      </ul>
    ) : (
      <p className="ib-lane-empty">{empty}</p>
    );
  const stackRef = useRef<HTMLDivElement | null>(null);
  // "All done" leaves the page when tapped: focus goes to the first card it shows, never to the body.
  const [focusCard, setFocusCard] = useState<string | null>(null);
  useEffect(() => {
    if (!focusCard) return;
    setFocusCard(null);
    stackRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(focusCard)}"] [data-card-open]`)?.focus();
  }, [focusCard]);
  const groups: { key: string; label: string; count: number; body: ReactNode }[] = boardLanes(cards, common.now, board).map((lane) => {
    const own = board.lanes.find((l) => l.id === lane.id)!;
    if (lane.column !== 'done') return { key: lane.id, label: lane.label, count: lane.cards.length, body: list(lane.cards, laneEmpty(own)) };
    // A Done column's last seven days, then "All done" for the older cards that are in it.
    const done = cards.filter((c) => c.column === 'done' && laneOfCard(c, board).id === lane.id);
    const recent = new Set(lane.cards.map((card) => card.id));
    const older = done.filter((card) => !recent.has(card.id));
    const showAll = allDone && older.length > 0;
    return {
      key: lane.id,
      label: lane.label,
      count: showAll ? done.length : lane.cards.length,
      body: (
        <>
          {showAll ? list(done, '') : list(lane.cards, laneEmpty(own))}
          {older.length > 0 && !showAll && (
            <button
              type="button"
              className="ib-lnk ib-bdoneall"
              data-board-done-all=""
              onClick={() => {
                setAllDone(true);
                setFocusCard(older[0]!.id);
              }}
            >
              All done ({formatCount(done.length)})
            </button>
          )}
        </>
      ),
    };
  });
  const dropped = cards.filter((c) => c.column === 'dropped');
  groups.push({
    key: 'dropped',
    label: 'Cancelled',
    count: counts.dropped,
    body: dropped.length > 0 ? <DroppedList cards={dropped} onRestore={onRestore} /> : <p className="ib-lane-empty">Nothing cancelled.</p>,
  });
  return (
    <div ref={stackRef} className="ib-bstack">
      <PhoneAsBoard onBoard={onColumns} />
      {groups.map((group) => {
        const opened = !folded.has(group.key);
        const bodyId = `ib-bstack-${group.key}`;
        return (
          <section key={group.key} className="ib-bgroup" data-lane={group.key} aria-labelledby={`${bodyId}-h`}>
            <h2 className="ib-bgroup-h" id={`${bodyId}-h`}>
              <button type="button" aria-expanded={opened} aria-controls={bodyId} onClick={() => toggle(group.key)} data-board-fold={group.key}>
                <span className="ib-lane-dot" data-col={group.key} aria-hidden="true" />
                <span className="ib-lane-l">{group.label}</span>
                <span className="ib-lane-n">{formatCount(group.count)}</span>
                <span className="ib-bsp" />
                <Icon name={opened ? 'chevU' : 'chevD'} size={16} />
              </button>
            </h2>
            <div id={bodyId} hidden={!opened}>
              {group.body}
            </div>
          </section>
        );
      })}
    </div>
  );
}
