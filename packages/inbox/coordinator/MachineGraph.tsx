import { lazy, Suspense, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { IconBranch } from '@pierre/icons';
import { Tip } from '../components/Tip';
import type { MachinePlace } from './machinePlaces';

const CableTray = lazy(() => import('./CableTray'));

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
      {open && (
        <Suspense fallback={null}>
          <Popover.Portal container={trigger.current?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
            <CableTray places={places} phone={phone} onPick={(key) => { onPick(key); setOpen(false); }} />
          </Popover.Portal>
        </Suspense>
      )}
    </Popover.Root>
  );
}
