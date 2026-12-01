import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { type InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { LaneDot } from './LaneDot';
import { LaneMenu } from './LaneMenu';
import { AddColumn } from './AddColumn';
import { canRemoveLane, cleanLaneName, laneNameTaken } from './boardColumns';
import { type BoardColumnOps } from './useBoardColumns';
import { type BoardLane, laneOfCard, type BoardColumns, boardLanes, lanesThatFit, laneWindowStart } from './model';
import { BoardCard, DroppedList, laneEmpty, type CardCommon } from './BoardCard';
import { useBoardSelection } from './select/useBoardSelect';
import { LaneSelectAll } from './select/LaneSelectAll';
import { cardRows } from './cardRows';
import { PhoneTabs, MoveCardSheet, useActiveColumn, useCardHold, type PhoneTab } from './PhoneColumns';

export function Lanes({
  cards,
  board,
  ops,
  counts,
  onMove,
  onDelete,
  openLane,
  onList,
  cancelled,
  ...common
}: CardCommon & {
  /** A phone's columns: the way to the stacked list, and the Cancelled cards (a last panel, restorable). */
  onList?: () => void;
  cancelled?: { cards: readonly InboxCardWire[]; count: number; onRestore: (card: InboxCardWire) => unknown };
  cards: readonly InboxCardWire[];
  board: BoardColumns;
  ops: BoardColumnOps;
  /** Cards in each lane (Cancelled left out), by lane id. */
  counts: ReadonlyMap<string, number>;
  openLane: string | null;
  onMove: (card: InboxCardWire, lane: BoardLane) => void;
  onDelete: (id: string) => void;
}) {
  const select = useBoardSelection();
  const [dragging, setDragging] = useState<InboxCardWire | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** A column being dragged by its heading (to reorder), and the one it would go before. */
  const [laneDrag, setLaneDrag] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [laneError, setLaneError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lanes = boardLanes(cards, common.now, board);
  // A phone: the columns swipe one at a time under a strip of chips, and a held card opens its Move sheet.
  const phone = common.phone && onList !== undefined;
  const tabs: PhoneTab[] = [
    ...lanes.map((lane) => ({ id: lane.id, label: lane.label, count: lane.cards.length, column: lane.column, color: lane.color })),
    ...(cancelled ? [{ id: 'dropped', label: 'Cancelled', count: cancelled.count, column: 'dropped' as const, color: null }] : []),
  ];
  const [activeTab, goTab] = useActiveColumn(scroller, tabs.map((t) => t.id), phone);
  const [moving, setMoving] = useState<InboxCardWire | null>(null);
  useCardHold(scroller, phone, (id) => {
    const card = cards.find((c) => c.id === id);
    if (card && card.column !== 'dropped' && !select?.on) setMoving(card);
  });
  const [sheetHost, setSheetHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSheetHost(scroller.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  // With a card open the lanes narrow to as many whole lanes as fit (never a cut sliver of one),
  // the open card's lane among them: the window centres on it, held at the ends (the mock).
  const [fit, setFit] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!openLane || !el) {
      setFit(null);
      return;
    }
    const measure = () => {
      const style = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
      setFit(lanesThatFit(width, board.lanes.length));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [openLane, board.lanes.length]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!openLane || !el || fit === null) return;
    const index = board.lanes.findIndex((lane) => lane.id === openLane);
    if (index < 0) return;
    const start = laneWindowStart(index, fit, board.lanes.length);
    const lane = el.querySelectorAll<HTMLElement>('[data-lane]')[start];
    if (lane) el.scrollLeft = lane.offsetLeft - el.querySelector<HTMLElement>('[data-lane]')!.offsetLeft;
  }, [openLane, common.openId, fit]);
  const reorder = async (from: number, to: number) => {
    setLaneError(await ops.reorder(from, to));
  };
  const root = (
    <div
      className="ib-blanes"
      data-phone={phone ? '' : undefined}
      ref={scroller}
      data-dragging={dragging ? '' : undefined}
      data-fit={fit ?? undefined}
      style={fit ? ({ '--ib-lanes-fit': fit } as CSSProperties) : undefined}
    >
      {lanes.map((lane, index) => {
        const target = dragging !== null && (laneOfCard(dragging, board).id !== lane.id || select?.groupNeeds(dragging, lane.id) === true);
        const dragOver = (event: DragEvent) => {
          if (laneDrag !== null) {
            if (laneDrag === lane.id) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            if (over !== lane.id) setOver(lane.id);
            return;
          }
          if (!target) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          if (over !== lane.id) setOver(lane.id);
        };
        const config = board.lanes[index]!;
        // Each column makes room only for the rows its own cards use, so its cards match and leave no empty hole.
        const laneRows = cardRows(lane.cards, common.rowOf);
        return (
          <section
            key={lane.id}
            className="ib-lane"
            aria-labelledby={`ib-lane-${lane.id}`}
            data-lane={lane.id}
            data-lane-kind={lane.column}
            data-drop={target ? '' : undefined}
            data-over={(target || (laneDrag !== null && laneDrag !== lane.id)) && over === lane.id ? '' : undefined}
            data-lane-dragging={laneDrag === lane.id ? '' : undefined}
            onDragOver={dragOver}
            onDragEnter={dragOver}
            onDragLeave={(event) => {
              if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setOver((current) => (current === lane.id ? null : current));
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (laneDrag !== null) {
                const from = board.lanes.findIndex((l) => l.id === laneDrag);
                setLaneDrag(null);
                setOver(null);
                if (from >= 0 && from !== index) void reorder(from, index);
                return;
              }
              const card = dragging;
              setDragging(null);
              setOver(null);
              if (card && select?.dropGroup(card, lane)) return;
              if (card && laneOfCard(card, board).id !== lane.id) onMove(card, lane);
            }}
          >
            <h2
              className="ib-lane-h"
              id={`ib-lane-${lane.id}`}
              tabIndex={-1}
              draggable={renaming !== lane.id && !phone && !select?.on}
              onDragStart={(event) => {
                event.dataTransfer.setData('application/x-plannotator-lane', lane.id);
                event.dataTransfer.effectAllowed = 'move';
                setLaneDrag(lane.id);
              }}
              onDragEnd={() => {
                setLaneDrag(null);
                setOver(null);
              }}
            >
              <LaneSelectAll label={lane.label} ids={lane.cards.map((c) => c.id)} />
              <LaneDot column={lane.column} color={lane.color} />
              {renaming === lane.id ? (
                <LaneRename
                  name={lane.label}
                  taken={(name) => laneNameTaken(board.lanes, name, lane.id)}
                  onDone={async (name) => {
                    setRenaming(null);
                    if (name !== null && name !== lane.label) setLaneError(await ops.rename(lane.id, name));
                    requestAnimationFrame(() => document.getElementById(`ib-lane-${lane.id}`)?.focus());
                  }}
                />
              ) : (
                <span className="ib-lane-l" dir="auto" title={lane.label}>
                  {lane.label}
                </span>
              )}
              <span className="ib-lane-n">{formatCount(lane.cards.length)}</span>
              {renaming !== lane.id && (
                <LaneMenu
                  lane={config}
                  index={index}
                  count={board.lanes.length}
                  isDefault={board.default_lane === lane.id}
                  canDelete={canRemoveLane(board.lanes, lane.id)}
                  onRename={() => setRenaming(lane.id)}
                  onColor={(color) => void ops.color(lane.id, color).then(setLaneError)}
                  onMove={(delta) => void reorder(index, index + delta)}
                  onDefault={() => void ops.makeDefault(lane.id).then(setLaneError)}
                  onDelete={() => onDelete(lane.id)}
                />
              )}
            </h2>
            {lane.cards.length > 0 ? (
              <ul className="ib-lane-cards" aria-labelledby={`ib-lane-${lane.id}`}>
                {lane.cards.map((card) => (
                  <BoardCard
                    key={card.id}
                    card={card}
                    {...common}
                    columnIds={lane.cards.map((c) => c.id)}
                    rows={laneRows}
                    draggable
                    dragging={dragging?.id === card.id}
                    onDragStart={() => setDragging(card)}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
              </ul>
            ) : (
              <p className="ib-lane-empty">{laneEmpty(config)}</p>
            )}
          </section>
        );
      })}
      {phone && cancelled && (
        <section className="ib-lane" aria-labelledby="ib-lane-dropped" data-lane="dropped" data-lane-kind="dropped">
          <h2 className="ib-lane-h" id="ib-lane-dropped" tabIndex={-1}>
            <LaneDot column="dropped" color={null} />
            <span className="ib-lane-l">Cancelled</span>
            <span className="ib-lane-n">{formatCount(cancelled.count)}</span>
          </h2>
          {cancelled.cards.length > 0 ? <DroppedList cards={cancelled.cards} onRestore={cancelled.onRestore} /> : <p className="ib-lane-empty">Nothing cancelled. A cancelled card is kept here and can be restored.</p>}
        </section>
      )}
      {/* The default Board is exactly as it was (its five lanes fill the page); Add column joins the end once the person has set the columns up, and Edit columns always offers a new one. */}
      {board.rev > 0 && !phone && <AddColumn taken={(name) => laneNameTaken(board.lanes, name, null)} onAdd={(name) => ops.add(name)} />}
      {laneError && (
        <div className="ib-error ib-lane-err" role="alert" data-lane-error="">
          {laneError}
        </div>
      )}
    </div>
  );
  if (!phone) return root;
  return (
    <div className="ib-bphone" data-board-phone="">
      <PhoneTabs tabs={tabs} active={activeTab} onGo={goTab} onList={onList!} />
      {root}
      <MoveCardSheet
        card={moving}
        lanes={lanes}
        current={moving ? laneOfCard(moving, board).id : null}
        host={sheetHost}
        onClose={() => setMoving(null)}
        onPick={(lane) => {
          const card = moving;
          setMoving(null);
          if (card && laneOfCard(card, board).id !== lane.id) onMove(card, lane);
        }}
      />
    </div>
  );
}

/** A heading's name field while renaming: Enter or leaving keeps it, Escape does not. An empty or taken name is not kept. */
function LaneRename({ name, taken, onDone }: { name: string; taken: (name: string) => boolean; onDone: (name: string | null) => void }) {
  const [draft, setDraft] = useState(name);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const clean = cleanLaneName(draft);
    onDone(keep && clean && !taken(clean) ? clean : null);
  };
  return (
    <input
      ref={field}
      type="text"
      className="ib-inid-in ib-lane-rename"
      aria-label="Column name"
      maxLength={40}
      value={draft}
      dir="auto"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      data-lane-rename=""
    />
  );
}
