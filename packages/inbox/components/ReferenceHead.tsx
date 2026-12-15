import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@plannotator/ui/components/ui/dropdown-menu';
import { FileTools } from '../coordinator/fileTools';
import { Icon } from '../icons';
import { FileName } from './FileName';
import { Tip } from './Tip';

/** Named paths and skills have source details but no attachment or version history. */
export function ReferenceHead({ name, from, full, inspect, close, children }: {
  name: string;
  from: string;
  full: boolean;
  inspect?: boolean;
  close: () => void;
  children?: ReactNode;
}) {
  const slot = useContext(FileTools);
  if (slot !== undefined && !inspect) return (
    <div className="ib-tab-file-head">
      {slot && createPortal(
        <div className="ib-file-actions">
          {children}
          {from && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<button type="button" className="ib-fvb" aria-label="File details" />}>
                <Icon name="info" size={16} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-w-[17rem] break-words p-2 text-xs" data-header-from="">{from}</DropdownMenuContent>
            </DropdownMenu>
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
