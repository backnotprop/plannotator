import { useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { IconEllipsisSm, IconWarningOctogonFill } from '@pierre/icons';
import { INBOX_CARD_PRIORITIES, inboxCardPriorityOf, type InboxCardPriority, type InboxCardWire } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { usePortal } from './BoardFilter';
import { NO_PRIORITY, priorityChoices, priorityLabel, priorityOfChoice, type CardPriorityValue } from './cardPriority';

const BARS = [
  { x: 1.5, y: 9, h: 5 },
  { x: 6.5, y: 5.5, h: 8.5 },
  { x: 11.5, y: 2, h: 12 },
] as const;

export function PriorityGlyph({ priority, size = 14 }: { priority: InboxCardPriority | null; size?: number }) {
  if (priority === 'urgent') return <IconWarningOctogonFill size={size} />;
  if (priority === null) return <IconEllipsisSm size={size} />;
  const lit = INBOX_CARD_PRIORITIES.length - INBOX_CARD_PRIORITIES.indexOf(priority);
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
      {BARS.map((bar, index) => (
        <rect key={index} x={bar.x} y={bar.y} width={3} height={bar.h} rx={1} opacity={index < lit ? 1 : 0.28} />
      ))}
    </svg>
  );
}

export function PriorityMark({ card, slot = false }: { card: Pick<InboxCardWire, 'priority'>; slot?: boolean }) {
  const priority = inboxCardPriorityOf(card);
  if (!priority) return slot ? <span className="ib-prio" aria-hidden="true" /> : null;
  return (
    <Tip content={`${priorityLabel(priority)} priority`}>
      <span className="ib-prio" data-priority={priority} aria-hidden="true">
        <PriorityGlyph priority={priority} />
      </span>
    </Tip>
  );
}

export function PriorityItems({ card, onPick }: { card: Pick<InboxCardWire, 'priority'>; onPick: (priority: InboxCardPriority | null) => void }) {
  const raw = card.priority ?? null;
  const current: CardPriorityValue | '' = inboxCardPriorityOf(card) ?? (raw === null ? NO_PRIORITY : '');
  return (
    <Menu.RadioGroup value={current} onValueChange={(next: CardPriorityValue) => priorityOfChoice(next) !== raw && onPick(priorityOfChoice(next))} aria-label="Priority">
      {priorityChoices().map((choice) => (
        <Menu.RadioItem key={choice.value} value={choice.value} closeOnClick className="ib-pmi" label={choice.label} data-card-priority-option={choice.value}>
          <span className="ib-bflt-ico ib-prio" data-priority={choice.value} aria-hidden="true">
            <PriorityGlyph priority={priorityOfChoice(choice.value)} />
          </span>
          <span className="ib-pmi-l">{choice.label}</span>
          {current === choice.value && <Icon name="check" size={15} className="ib-pmi-check" />}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

export function CardPriorityMenu({ card, onPick }: { card: InboxCardWire; onPick: (priority: InboxCardPriority | null) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const portal = usePortal(trigger);
  const priority = inboxCardPriorityOf(card);
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger ref={trigger} className="ib-crdp-ini" data-card-priority={priority ?? NO_PRIORITY} aria-label={`Priority: ${priorityLabel(priority)}. Change`}>
        <span className="ib-prio" data-priority={priority ?? NO_PRIORITY} aria-hidden="true">
          <PriorityGlyph priority={priority} />
        </span>
        <span>{priorityLabel(priority)}</span>
        <Icon name="chevD" size={13} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm ib-bflt-menu" aria-label="Priority" data-card-priority-menu="">
            <PriorityItems card={card} onPick={onPick} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
