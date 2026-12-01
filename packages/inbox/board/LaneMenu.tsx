import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { INBOX_TAG_SWATCHES, type InboxLane } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';

export interface LaneMenuProps {
  lane: InboxLane;
  index: number;
  count: number;
  /** The lane New cards start in. */
  isDefault: boolean;
  /** Whether the Board stays valid without this column (at least one other, and a Done one). */
  canDelete: boolean;
  onRename: () => void;
  onColor: (color: string | null) => void;
  onMove: (delta: -1 | 1) => void;
  onDefault: () => void;
  onDelete: () => void;
}

/**
 * A lane header's ⋯ menu (GitHub Projects' column menu): rename, colour, move left or right (the keyboard's and the
 * screen reader's way to reorder; a drag does the same), the column New cards start in, and Delete. Delete asks where
 * the cards go when there are any (`MoveCardsDialog`).
 */
export function LaneMenu(props: LaneMenuProps) {
  const { lane, index, count } = props;
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  return (
    <Menu.Root modal={false}>
      <Tip content="Column options">
        <Menu.Trigger ref={trigger} className="ib-iconbtn ib-lane-more" aria-label={`Options for ${lane.name}`} data-lane-menu={lane.id}>
          <Icon name="dots" size={15} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm" aria-label={`${lane.name} column`}>
            <Menu.Item className="ib-pmi" label="Rename" onClick={props.onRename} data-lane-action="rename">
              <Icon name="pen" size={15} />
              Rename
            </Menu.Item>
            <Menu.SubmenuRoot>
              <Menu.SubmenuTrigger className="ib-pmi" label="Color" data-lane-action="color">
                <span className="ib-lane-sw" style={lane.color ? { background: lane.color } : undefined} data-none={lane.color ? undefined : ''} aria-hidden="true" />
                Color
                <Icon name="chevR" size={14} className="ib-pmi-sub" />
              </Menu.SubmenuTrigger>
              <Menu.Portal container={portal ?? undefined}>
                <Menu.Positioner className="ib-pm-pos" side="right" align="start" sideOffset={4}>
                  <Menu.Popup className="ib-pm" aria-label="Column color">
                    <Menu.RadioGroup value={lane.color ?? ''} onValueChange={(value: string) => props.onColor(value === '' ? null : value)} aria-label="Color">
                      <Menu.RadioItem value="" closeOnClick className="ib-pmi" label="None" data-lane-color="">
                        <span className="ib-lane-sw" data-none="" aria-hidden="true" />
                        None
                        {!lane.color && <Icon name="check" size={15} className="ib-pmi-check" />}
                      </Menu.RadioItem>
                      {INBOX_TAG_SWATCHES.map((swatch) => (
                        <Menu.RadioItem key={swatch.hex} value={swatch.hex} closeOnClick className="ib-pmi" label={swatch.name} data-lane-color={swatch.hex}>
                          <span className="ib-lane-sw" style={{ background: swatch.hex }} aria-hidden="true" />
                          {swatch.name}
                          {lane.color === swatch.hex && <Icon name="check" size={15} className="ib-pmi-check" />}
                        </Menu.RadioItem>
                      ))}
                    </Menu.RadioGroup>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.SubmenuRoot>
            <Menu.Separator className="ib-pm-sep" />
            <Menu.Item className="ib-pmi" label="Move left" disabled={index === 0} onClick={() => props.onMove(-1)} data-lane-action="left">
              <Icon name="chevL" size={15} />
              Move left
            </Menu.Item>
            <Menu.Item className="ib-pmi" label="Move right" disabled={index === count - 1} onClick={() => props.onMove(1)} data-lane-action="right">
              <Icon name="chevR" size={15} />
              Move right
            </Menu.Item>
            {lane.kind !== 'done' && (
              <Menu.CheckboxItem className="ib-pmi" label="New cards start here" checked={props.isDefault} closeOnClick onCheckedChange={(on: boolean) => on && props.onDefault()} data-lane-action="default">
                <Icon name="plus" size={15} />
                New cards start here
                {props.isDefault && <Icon name="check" size={15} className="ib-pmi-check" />}
              </Menu.CheckboxItem>
            )}
            <Menu.Separator className="ib-pm-sep" />
            <Menu.Item className="ib-pmi" label="Delete column" disabled={!props.canDelete} onClick={props.onDelete} data-lane-action="delete">
              <Icon name="trash" size={15} />
              Delete column…
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
