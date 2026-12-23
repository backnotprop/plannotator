import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { BoardCard, type CardCommon } from './BoardCard';
import { useBoardLayout } from './boardColumns';
import { LanePickBox } from './cardPick';
import { stateRank } from './cardState';
import { LaneCount } from './LaneCount';
import { boardLanes, laneWindowStart, lanesThatFit } from './model';
import { laneEmptyLine } from './PhoneBoard';
import { StatusMark } from './StatusMark';
import { useCardDrag } from './useCardDrag';
import { Tip, isTextCut } from '../components/Tip';

/** A long column name cut in its heading (select mode's box takes room): the tooltip shows it whole. */
const nameCut = (trigger: Element) => isTextCut(trigger.querySelector('.ib-lane-l'));

/** The Board's lanes: the person's columns, in their order, each a drop target for a card dragged from another. */
export function Lanes({
  cards,
  onMove,
  open,
  ...common
}: CardCommon & { cards: readonly InboxCardWire[]; open: InboxCardWire | null; onMove: (card: InboxCardWire, lane: string) => void }) {
  const layout = useBoardLayout();
  const { dragging, zone, card: dragOf } = useCardDrag(onMove, layout);
  const scroller = useRef<HTMLDivElement>(null);
  const openLane = open ? (layout.laneOf(open)?.id ?? null) : null;
  const total = layout.columns.length;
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
      setFit(lanesThatFit(width, total));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [openLane, total]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!openLane || !el || fit === null) return;
    const index = layout.columns.findIndex((c) => c.id === openLane);
    if (index < 0) return;
    const start = laneWindowStart(index, fit, total);
    const lane = el.querySelectorAll<HTMLElement>('[data-lane]')[start];
    if (lane) el.scrollLeft = lane.offsetLeft - el.querySelector<HTMLElement>('[data-lane]')!.offsetLeft;
  }, [openLane, common.openId, fit]);
  const lanes = boardLanes(cards, common.now, layout, (card) => stateRank(common.stateOf(card)));
  return (
    <div
      className="ib-blanes"
      ref={scroller}
      data-dragging={dragging ? '' : undefined}
      data-fit={fit ?? undefined}
      style={fit ? ({ '--ib-lanes-fit': fit } as CSSProperties) : undefined}
    >
      {lanes.map((lane) => (
        <section key={lane.id} className="ib-lane" aria-labelledby={`ib-lane-${lane.id}`} data-lane={lane.id} data-counts-as={lane.id !== lane.column ? lane.column : undefined} {...zone(lane.id)}>
          <div className="ib-lane-top">
            <LanePickBox picks={common.picks} ids={lane.cards.map((card) => card.id)} label={lane.label} />
            <Tip content={lane.label} when={nameCut}>
              <h2 className="ib-lane-h" id={`ib-lane-${lane.id}`} tabIndex={-1}>
                <StatusMark column={lane.column} tone={lane.color} />
                <span className="ib-lane-l" dir="auto">
                  {lane.label}
                </span>
                <LaneCount lane={lane} stateOf={common.stateOf} />
              </h2>
            </Tip>
          </div>
          {lane.cards.length > 0 ? (
            <ul className="ib-lane-cards" aria-labelledby={`ib-lane-${lane.id}`}>
              {lane.cards.map((card) => (
                <BoardCard key={card.id} card={card} {...common} {...dragOf(card)} />
              ))}
            </ul>
          ) : (
            <p className="ib-lane-empty">{laneEmptyLine(lane, lanes)}</p>
          )}
        </section>
      ))}
    </div>
  );
}
