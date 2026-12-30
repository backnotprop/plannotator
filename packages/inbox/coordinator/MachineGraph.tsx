import { lazy, Suspense, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { IconBranch } from '@pierre/icons';
import { Tip } from '../components/Tip';
import type { MachinePlace } from './machinePlaces';

const CableTray = lazy(() => import('./CableTray'));

/** The panel's one sign of a chosen place is this button, lit: no words, chip or caption beside the threads. */
export function MachineGraph({ places, chosen, phone, onPick }: {
  places: MachinePlace[];
  /** The place whose threads alone are listed. */
  chosen?: MachinePlace;
  phone: boolean;
  /** A place's key, again to let it go; null for all threads. */
  onPick: (key: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Where agents are running${chosen ? `, showing ${chosen.name}` : ''}`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal={phone}>
      <Tip content={label} side="bottom" when={() => !open}>
        <Popover.Trigger ref={trigger} className="ib-co-wide" aria-label={label} data-on={chosen ? '' : undefined}>
          <IconBranch size={16} />
        </Popover.Trigger>
      </Tip>
      {open && (
        <Suspense fallback={null}>
          <Popover.Portal container={trigger.current?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
            <CableTray places={places} chosen={chosen?.key} phone={phone} onPick={(key) => { onPick(key); setOpen(false); }} />
          </Popover.Portal>
        </Suspense>
      )}
    </Popover.Root>
  );
}
