import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Popover } from '@base-ui/react/popover';
import { Icon } from '../icons';
import { FileName } from './FileName';
import { Tip } from './Tip';

/** Named paths and skills have source details but no attachment or version history. */
export function ReferenceHead({ name, from, full, inspect, close, slot, children }: {
  name: string;
  from: string;
  full: boolean;
  inspect?: boolean;
  slot?: HTMLDivElement | null;
  close: () => void;
  children?: ReactNode;
}) {
  if (slot !== undefined) return (
    <div className="ib-tab-file-head">
      {slot && createPortal(
        <div className="ib-file-actions">
          {children}
          {from && (
            <Popover.Root>
              <Popover.Trigger className="ib-fvb" aria-label="File details">
                <Icon name="info" size={16} />
              </Popover.Trigger>
              <Popover.Portal container={slot.closest<HTMLElement>('.pn-inbox') ?? undefined}>
                <Popover.Positioner align="end" sideOffset={6} className="z-50">
                  <Popover.Popup className="max-w-[17rem] break-words rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md"
                    aria-label="File details" data-header-from="">{from}</Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          )}
        </div>, slot)}
    </div>
  );
  return (
    <div className="ib-vhead">
      {inspect && <button type="button" className="ib-vlink" onClick={close}>Back to diagram</button>}
      {full && (
        <Tip content="Back to the thread">
          <button type="button" className="ib-iconbtn" onClick={close} aria-label="Back to the thread" data-ref-back="">
            <Icon name="chevL" />
          </button>
        </Tip>
      )}
      <span className="ib-fn" data-header-name=""><FileName name={name} /></span>
      {from && <span className="ib-from" data-header-from="">{from}</span>}
      <span className="ib-sp" />
      {children}
      {!full && !inspect && (
        <Tip content="Close">
          <button type="button" className="ib-iconbtn" onClick={close} aria-label={`Close ${name}`}>
            <Icon name="x" />
          </button>
        </Tip>
      )}
    </div>
  );
}
