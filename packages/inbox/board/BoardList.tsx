import { useState } from 'react';
import type { InboxCardColumn, InboxCardWire } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { Icon } from '../icons';
import { ProjectTipText, Tip, isTextCut } from '../components/Tip';
import { CardMeta, CardStateLine, cardFacts, type CardCommon } from './BoardCard';
import { boardLanes } from './model';
import { useCardDrag } from './useCardDrag';

export interface BoardListProps extends CardCommon {
  cards: readonly InboxCardWire[];
  onMove: (card: InboxCardWire, column: InboxCardColumn) => void;
  nameOf: (card: InboxCardWire) => { name: string; root: string } | null;
  tagOf: (card: InboxCardWire) => string | null;
}

export function BoardList({ cards, onMove, nameOf, tagOf, ...common }: BoardListProps) {
  const [folded, setFolded] = useState<ReadonlySet<InboxCardColumn>>(() => new Set(['done']));
  const { dragging, zone, card: dragOf } = useCardDrag(onMove);
  const toggle = (column: InboxCardColumn) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  return (
    <div className="ib-blrows" data-board-list="" data-dragging={dragging ? '' : undefined}>
      {boardLanes(cards, common.now).map((lane) => {
        const opened = !folded.has(lane.column);
        const id = `ib-blgroup-${lane.column}`;
        const has = lane.cards.length > 0;
        return (
          <section key={lane.column} className="ib-blgroup" aria-labelledby={`${id}-h`} data-list-group={lane.column} {...zone(lane.column)}>
            <h2 className="ib-blgroup-h" id={`${id}-h`}>
              <button type="button" aria-expanded={has ? opened : undefined} aria-controls={has ? id : undefined} onClick={() => toggle(lane.column)} data-board-list-fold={lane.column}>
                <Icon name={opened && has ? 'chevD' : 'chevR'} size={14} />
                <span className="ib-lane-dot" data-col={lane.column} aria-hidden="true" />
                <span className="ib-lane-l">{lane.label}</span>
                <span className="ib-lane-n">{formatCount(lane.cards.length)}</span>
              </button>
            </h2>
            {has && (
              <ul id={id} className="ib-blgroup-rows" hidden={!opened}>
                {lane.cards.map((card) => (
                  <ListRow key={card.id} card={card} project={nameOf(card)} tag={tagOf(card)} {...common} {...dragOf(card)} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const titleCut = (trigger: Element) => isTextCut(trigger.closest('.ib-bc-main'));

function ListRow({
  card,
  project,
  tag,
  draggable,
  dragging,
  onDragStart,
  onDragEnd,
  ...common
}: CardCommon & {
  card: InboxCardWire;
  project: { name: string; root: string } | null;
  tag: string | null;
  draggable: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { openId, menuId, menuKeys, onOpen } = common;
  const { unread, sent, mark, label, hasLine } = cardFacts(card, common, project?.name ?? null);
  return (
    <li
      className="ib-bcard ib-brow"
      data-card-id={card.id}
      data-column={card.column}
      data-unread={unread ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-open={openId === card.id ? '' : undefined}
      data-menu={menuId === card.id ? '' : undefined}
      data-sent={sent ? '' : undefined}
      draggable={draggable}
      onClick={(event) => {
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
      <span className="ib-lane-dot" data-col={card.column} aria-hidden="true" />
      <button type="button" className="ib-bc-main" aria-label={label} aria-current={openId === card.id || undefined} aria-keyshortcuts={menuKeys} data-card-open="" onClick={() => onOpen(card)}>
        <Tip content={card.title} when={titleCut}>
          <span className="ib-bc-t" dir="auto">
            {card.title}
          </span>
        </Tip>
      </button>
      {hasLine && (
        <span className="ib-brow-state">
          <CardStateLine card={card} rowOf={common.rowOf} onOpenThread={common.onOpenThread} />
        </span>
      )}
      <span className="ib-brow-side">
        {tag && (
          <span className="ib-brow-tag" data-row-tag="">
            <Icon name="hash" size={12} />
            <bdi>{tag}</bdi>
          </span>
        )}
        {project && (
          <Tip content={project.root ? <ProjectTipText name={project.name} root={project.root} /> : project.name}>
            <bdi className="ib-brow-proj" data-row-project="">
              {project.name}
            </bdi>
          </Tip>
        )}
        <CardMeta card={card} mark={mark} now={common.now} />
      </span>
    </li>
  );
}
