import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn, type InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount, whenTime } from '../format';
import { BoardCard, type CardCommon } from './BoardCard';
import { OnceButton } from './OnceButton';
import { stateRank } from './cardState';
import { LaneCount } from './LaneCount';
import { StatusMark } from './StatusMark';
import { boardLanes, cardOwnerName, type BoardLane, type boardCounts } from './model';
import { useBoardLayout } from './boardColumns';
import type { InboxBoardColumnColour } from '@plannotator/core/inbox-types';

/** What an empty lane says (the lanes, and a phone's folds). */
export const LANE_EMPTY: Partial<Record<InboxCardColumn, string>> = {
  backlog: 'No ideas here. A card here is not sent to any agent.',
  todo: 'Nothing asked and waiting to start.',
  in_progress: 'No agent is working on anything.',
  in_review: 'Nothing waits on your review.',
  done: 'Nothing done in the last 7 days.',
};

/**
 * What an empty column says: its state's line while it is the only column of that state (a line about the state, true
 * of it); one of several says only that it is empty.
 */
export function laneEmptyLine(lane: Pick<BoardLane, 'column'>, lanes: readonly Pick<BoardLane, 'column'>[]): string {
  return lanes.filter((other) => other.column === lane.column).length === 1 ? (LANE_EMPTY[lane.column] ?? '') : 'Nothing here.';
}

/** The cancelled cards, each with Restore: the Cancelled page and a phone's Cancelled fold. */
export function DroppedList({ cards, onRestore, inProject = null }: { cards: readonly InboxCardWire[]; onRestore: (card: InboxCardWire) => unknown; inProject?: ReactNode }) {
  const id = useId();
  return (
    <section className="ib-blist" aria-labelledby={id} data-dropped-list="">
      <h2 id={id} className="ib-blist-h" tabIndex={-1}>
        Cancelled <span className="ib-lane-n">{formatCount(cards.length)}</span>
      </h2>
      {cards.length > 0 ? (
        <ul className="ib-drops">
          {cards.map((card) => {
            const by = card.dropped?.by.kind === 'agent' ? cardOwnerName({ ...card, agent: card.dropped.by }) : 'you';
            return (
              <li key={card.id} className="ib-drop" data-dropped-row={card.id}>
                <span className="ib-drop-t">
                  <span className="ib-drop-title" dir="auto">
                    {card.title}
                  </span>
                  <span className="ib-drop-meta" dir="auto">
                    {card.dropped ? `Cancelled ${whenTime(card.dropped.at)} by ${by}` : 'Cancelled'}
                    {card.dropped?.reason ? `: ${card.dropped.reason}` : ''}
                  </span>
                </span>
                <OnceButton className="ib-btn ib-sm" data-card-restore={card.id} onClick={() => onRestore(card)} aria-label={`Restore “${card.title}” to ${INBOX_CARD_COLUMN_LABELS[card.aside_from ?? 'backlog']}`}>
                  Restore
                </OnceButton>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ib-lane-empty">{inProject ? <>Nothing cancelled in {inProject}.</> : 'Nothing cancelled. A cancelled card is kept here and can be restored.'}</p>
      )}
    </section>
  );
}

/**
 * A phone: the lanes as one stacked list in column order, each foldable
 * (Done, its last seven days, and Cancelled folded at the end), Done ending
 * in "All done" when older cards are done. No drag: a card opens full
 * screen, where its column menu moves it.
 */
export function PhoneBoard({
  cards,
  counts,
  onRestore,
  ...common
}: CardCommon & { cards: readonly InboxCardWire[]; counts: ReturnType<typeof boardCounts>; onRestore: (card: InboxCardWire) => unknown }) {
  const layout = useBoardLayout();
  const lanes = boardLanes(cards, common.now, layout, (card) => stateRank(common.stateOf(card)));
  // Done's columns and Cancelled start folded.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set([...lanes.filter((lane) => lane.column === 'done').map((lane) => lane.id), 'dropped']));
  const [allDone, setAllDone] = useState(false);
  const toggle = (key: string) => {
    // Select mode: a fold closed takes its picks with it, so nothing hidden moves.
    const inFold = key === 'dropped' ? cards.filter((card) => card.column === 'dropped') : (lanes.find((lane) => lane.id === key)?.cards ?? []);
    if (!folded.has(key)) common.picks?.drop(inFold.map((card) => card.id));
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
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
  const done = cards.filter((c) => c.column === 'done');
  const stackRef = useRef<HTMLDivElement | null>(null);
  // "All done" leaves the page when tapped: focus goes to the first card it shows, never to the body.
  const [focusCard, setFocusCard] = useState<string | null>(null);
  useEffect(() => {
    if (!focusCard) return;
    setFocusCard(null);
    stackRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(focusCard)}"] [data-card-open]`)?.focus();
  }, [focusCard]);
  const firstDone = lanes.find((lane) => lane.column === 'done')?.id;
  const groups: { key: string; column: InboxCardColumn; tone?: InboxBoardColumnColour; label: string; count: ReactNode; body: ReactNode }[] = lanes.map((lane) => {
    const own = { key: lane.id, column: lane.column, tone: lane.color, label: lane.label };
    if (lane.id !== firstDone) return { ...own, count: <LaneCount lane={lane} stateOf={common.stateOf} />, body: list(lane.cards, laneEmptyLine(lane, lanes)) };
    // The first Done column ends in "All done": the older done cards show in it (they are in no lane).
    const placedElsewhere = new Set(lanes.filter((other) => other.column === 'done' && other.id !== lane.id).flatMap((other) => other.cards.map((card) => card.id)));
    const recent = new Set(lane.cards.map((card) => card.id));
    const older = done.filter((card) => !recent.has(card.id) && !placedElsewhere.has(card.id));
    const all = done.filter((card) => !placedElsewhere.has(card.id));
    const showAll = allDone && older.length > 0;
    return {
      ...own,
      count: <span className="ib-lane-n">{formatCount(showAll ? all.length : lane.cards.length)}</span>,
      body: (
        <>
          {showAll ? list(all, '') : list(lane.cards, laneEmptyLine(lane, lanes))}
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
    column: 'dropped',
    label: 'Cancelled',
    count: <span className="ib-lane-n">{formatCount(counts.dropped)}</span>,
    body: dropped.length > 0 ? <DroppedList cards={dropped} onRestore={onRestore} /> : <p className="ib-lane-empty">Nothing cancelled.</p>,
  });
  return (
    <div ref={stackRef} className="ib-bstack">
      {groups.map((group) => {
        const opened = !folded.has(group.key);
        const bodyId = `ib-bstack-${group.key}`;
        return (
          <section key={group.key} className="ib-bgroup" data-lane={group.key} aria-labelledby={`${bodyId}-h`}>
            <h2 className="ib-bgroup-h" id={`${bodyId}-h`}>
              <button type="button" aria-expanded={opened} aria-controls={bodyId} onClick={() => toggle(group.key)} data-fold-row="" data-board-fold={group.key}>
                <StatusMark column={group.column} tone={group.tone} />
                <span className="ib-lane-l" dir="auto">
                  {group.label}
                </span>
                {group.count}
                <FoldChev open={opened} />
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
