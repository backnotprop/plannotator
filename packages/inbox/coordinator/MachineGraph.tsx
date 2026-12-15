import { useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { IconBranch } from '@pierre/icons';
import { BoatPlaceMark, ConductorPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import type { MachinePlace } from './machinePlaces';

function PlaceMark({ cloud }: Pick<MachinePlace, 'cloud'>) {
  if (cloud === 'boat') return <BoatPlaceMark />;
  if (cloud === 'conductor') return <ConductorPlaceMark />;
  return <Icon name={cloud ? 'cloud' : 'laptop'} size={18} />;
}

export function MachineGraph({ places, phone, onPick }: {
  places: MachinePlace[];
  phone: boolean;
  onPick: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = 'Where agents are running';
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal={phone}>
      <Tip content={label} side="bottom" when={() => !open}>
        <Popover.Trigger ref={trigger} className="ib-co-wide" aria-label={label}>
          <IconBranch size={16} />
        </Popover.Trigger>
      </Tip>
      <Popover.Portal container={trigger.current?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
        {phone && <Popover.Backdrop className="ib-oq-scrim" />}
        <Popover.Positioner className="ib-oq-pos" side="bottom" align="end" sideOffset={14} collisionPadding={12} data-phone={phone ? '' : undefined}>
          <Popover.Popup className="ib-co-graph" aria-label={label}>
            <div className="ib-co-tree">
              <span className="ib-co-you" aria-hidden="true"><Icon name="user" size={18} />You</span>
              <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
                {places.map(({ key }, i) => {
                  const y = 100 * (i + 0.5) / places.length;
                  return <path key={key} d={`M0 50 C28 50 56 ${y} 100 ${y}`} vectorEffect="non-scaling-stroke" />;
                })}
              </svg>
              <ul>
                {places.map(({ key, name, cloud, agents, needs }) => {
                  const help = needs.size ? `${needs.size} need${needs.size === 1 ? 's' : ''} you` : '';
                  return (
                    <li key={key}>
                      <button type="button" aria-label={`${name}, ${agents.size} agent${agents.size === 1 ? '' : 's'}${help ? ', ' + help : ''}`}
                        onClick={() => { onPick(key); setOpen(false); }}>
                        <PlaceMark cloud={cloud} />
                        <span><bdi title={name}>{name}</bdi>{help && <small>{help}</small>}</span>
                        <strong>{agents.size}</strong>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
