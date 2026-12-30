import { useState, type ReactNode } from 'react';
import { StatusMark } from './StatusMark';
import { PriorityMark } from './PriorityMark';
import type { InboxBoardColumnColour, InboxCardColumn, InboxCardWire } from '@plannotator/core/inbox-types';
import { useBoardLayout } from './boardColumns';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { Icon } from '../icons';
import { RowTip } from '../components/RowTip';
import { ProjectName } from '../components/ProjectName';
import { ProjectTipText, Tip, isTextCut } from '../components/Tip';
import { CardMeta, CardStateLine, cardFacts, type CardCommon } from './BoardCard';
import { boardLanes } from './model';
import { stateRank } from './cardState';
import { LaneCount } from './LaneCount';
import { useCardDrag } from './useCardDrag';
import { LanePickBox, cardPick } from './cardPick';
import type { BoardLayout } from './boardLayout';

export interface BoardListProps extends CardCommon {
  cards: readonly InboxCardWire[];
  /** A row dragged onto another group: the person's column. */
  onMove: (card: InboxCardWire, lane: string) => void;
}

export function BoardList({ cards, onMove, ...common }: BoardListProps) {
  const layout = useBoardLayout();
  // Done's groups start folded.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(layout.columns.filter((c) => c.counts_as === 'done').map((c) => c.id)));
  const { dragging, zone, card: dragOf } = useCardDrag(onMove, layout);
  // Select mode: a group folded away takes its picks with it, so nothing hidden moves; its box opens it.
  const toggle = (column: string, ids: readonly string[], open?: boolean) => {
    if (open === undefined && !folded.has(column)) common.picks?.drop(ids);
    setFolded((current) => {
      const next = new Set(current);
      if (open ?? next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  };
  return (
    <div className="ib-blrows" data-board-list="" data-dragging={dragging ? '' : undefined}>
      {boardLanes(cards, common.now, layout, (card) => stateRank(common.stateOf(card))).map((lane) => {
        const opened = !folded.has(lane.id);
        const id = `ib-blgroup-${lane.id}`;
        const has = lane.cards.length > 0;
        const ids = lane.cards.map((card) => card.id);
        return (
          <section key={lane.id} className="ib-blgroup" aria-labelledby={`${id}-h`} data-list-group={lane.id} {...zone(lane.id)}>
            {/* The group's box sits before its heading, never in it (the group is named by its heading alone); an
                empty group keeps the box's room, so every group's title lines up while selecting. */}
            <div className="ib-blgroup-top">
              {common.picks && (has ? <LanePickBox picks={common.picks} ids={ids} label={lane.label} onPick={() => toggle(lane.id, ids, true)} /> : <span className="ib-blane-box" data-board-lane-room="" />)}
            <h2 className="ib-blgroup-h" id={`${id}-h`}>
              {has ? (
                <button type="button" aria-expanded={opened} aria-controls={id} onClick={() => toggle(lane.id, ids)} data-board-list-fold={lane.id} data-fold-row="">
                  <GroupLabel column={lane.column} tone={lane.color} label={lane.label} count={<LaneCount lane={lane} stateOf={common.stateOf} />} />
                  <FoldChev open={opened} />
                </button>
              ) : (
                <span className="ib-blgroup-hs" data-board-list-empty={lane.id}>
                  <GroupLabel column={lane.column} tone={lane.color} label={lane.label} count={<LaneCount lane={lane} stateOf={common.stateOf} />} />
                </span>
              )}
            </h2>
            </div>
            {has && (
              <ul id={id} className="ib-blgroup-rows" hidden={!opened}>
                {lane.cards.map((card) => (
                  <ListRow key={card.id} card={card} {...common} {...dragOf(card)} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function GroupLabel({ column, tone, label, count }: { column: InboxCardColumn; tone: InboxBoardColumnColour; label: string; count: ReactNode }) {
  return (
    <>
      <StatusMark column={column} tone={tone} />
      <span className="ib-lane-l" dir="auto">
        {label}
      </span>
      {count}
    </>
  );
}

const titleCut = (trigger: Element) => isTextCut(trigger.closest('.ib-bc-main'));

function ListRow({
  card,
  draggable,
  dragging,
  onDragStart,
  onDragEnd,
  ...common
}: CardCommon & {
  card: InboxCardWire;
  draggable: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { openId, menuId, menuKeys, onOpen } = common;
  const project = common.projectOfCard(card);
  // The person's column: its name in the row's label, its colour on the row's mark (the group heading's).
  const lane = useBoardLayout().laneOf(card);
  const { unread, state, mark, label } = cardFacts(card, common, project?.name ?? null, lane?.name);
  const pick = cardPick(card, common.picks);
  return (
    <li
      className="ib-bcard ib-brow"
      data-card-id={card.id}
      data-column={card.column}
      data-unread={unread ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-open={openId === card.id ? '' : undefined}
      data-menu={menuId === card.id ? '' : undefined}
      data-picked={pick?.row['data-picked']}
      draggable={draggable && !pick}
      onMouseDown={pick?.row.onMouseDown}
      onClick={(event) => {
        if (pick) return pick.row.onClick(event);
        if ((event.target as Element).closest('button, a')) return;
        onOpen(card);
      }}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', card.title);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      {pick?.box}
      <PriorityMark card={card} slot />
      <StatusMark column={card.column} tone={lane?.color} />
      <button type="button" className="ib-bc-main" aria-label={label} aria-current={openId === card.id || undefined} aria-keyshortcuts={menuKeys} data-card-open="" {...pick?.main} onClick={pick ? undefined : () => onOpen(card)}>
        <RowTip lazy content={card.title} when={titleCut}>
          <span className="ib-bc-t" dir="auto">
            {card.title}
          </span>
        </RowTip>
      </button>
      {state && (
        <span className="ib-brow-state" inert={pick ? true : undefined}>
          <CardStateLine card={card} state={state} common={common} />
        </span>
      )}
      <span className="ib-brow-sp" />
      {project && (
        <RowTip lazy content={project.root ? <ProjectTipText name={project.name} root={project.root} /> : project.name}>
          <bdi className="ib-brow-proj" data-row-project="">
            <ProjectName name={project.name} />
          </bdi>
        </RowTip>
      )}
      <CardMeta card={card} state={state} mark={mark} now={common.now} priority={false} />
    </li>
  );
}

export function LayoutSwitch({ layout, onLayout, compact, labelledBy }: { layout: BoardLayout; onLayout: (layout: BoardLayout) => void; compact: boolean; labelledBy: string }) {
  return (
    <div className="ib-seg ib-seg-sm ib-blayout" role="group" aria-labelledby={labelledBy} data-compact={compact ? '' : undefined}>
      {(['list', 'board'] as const).map((l) => {
        const words = l === 'list' ? 'List' : 'Board';
        const button = (
          <button key={l} type="button" className="ib-seg-o" data-on={layout === l ? '' : undefined} aria-pressed={layout === l} aria-label={compact ? words : undefined} onClick={() => onLayout(l)} data-board-layout-pick={l}>
            {compact ? <Icon name={l === 'list' ? 'contents' : 'board'} size={15} /> : words}
          </button>
        );
        return compact ? (
          <Tip key={l} content={words}>
            {button}
          </Tip>
        ) : (
          button
        );
      })}
    </div>
  );
}
