import { useLayoutEffect, useState, type ReactElement, type RefObject } from 'react';
import { ContextMenu } from '@base-ui/react/context-menu';
import { Menu } from '@base-ui/react/menu';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';
import { usePhone } from '../phone';
import { STOP_COORDINATOR, stopCoordinator } from './stopCoordinator';
import { CHANGE_TOT, openTotPicker, pressedByFinger } from './totPick';

export const RENAME_COORDINATOR = 'Rename…';

interface ItemsProps {
  coordinator: InboxCoordinator;
  more: RefObject<HTMLButtonElement | null>;
  onRename?: () => void;
}

function CoordinatorNavItems({ coordinator, more, onRename }: ItemsProps) {
  return (
    <>
      {onRename && (
        <Menu.Item className="ib-pmi" label={RENAME_COORDINATOR} onClick={onRename} data-coordinator-rename="">
          <Icon name="pen" size={15} />
          {RENAME_COORDINATOR}
        </Menu.Item>
      )}
      <Menu.Item className="ib-pmi" label={CHANGE_TOT} onClick={(event) => openTotPicker(coordinator.thread_id, 'nav', more.current, pressedByFinger(event))} data-coordinator-tot="">
        <Icon name="user" size={15} />
        {CHANGE_TOT}
      </Menu.Item>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi" label={STOP_COORDINATOR} onClick={() => void stopCoordinator(coordinator, 'sidebar')} data-coordinator-stop="">
        <Icon name="stop" size={15} />
        {STOP_COORDINATOR}
      </Menu.Item>
    </>
  );
}

const usePortal = (more: RefObject<HTMLElement | null>) => {
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(more.current?.closest<HTMLElement>('.pn-inbox') ?? null), [more]);
  return portal;
};

export function CoordinatorNavMore({ coordinator, name, open, onOpenChange, more, onRename, toField }: ItemsProps & { name: string; open: boolean; onOpenChange: (open: boolean) => void; toField: RefObject<boolean> }) {
  const phone = usePhone();
  const portal = usePortal(more);
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Menu.Trigger ref={more} className="ib-pmore ib-co-more" aria-label={`${name} options`} data-coordinator-more={coordinator.id}>
        <Icon name="dots" size={16} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={name} data-coordinator-menu={coordinator.id} finalFocus={() => !toField.current}>
            <div className="ib-pm-title" dir="auto" aria-hidden="true">
              {name}
            </div>
            <CoordinatorNavItems coordinator={coordinator} more={more} onRename={onRename} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function CoordinatorNavContext({ coordinator, name, row, onOpenChange, more, onRename, toField }: ItemsProps & { name: string; row: ReactElement; onOpenChange: (open: boolean) => void; toField: RefObject<boolean> }) {
  const portal = usePortal(more);
  return (
    <ContextMenu.Root onOpenChange={onOpenChange}>
      <ContextMenu.Trigger render={row} />
      <ContextMenu.Portal container={portal ?? undefined}>
        <ContextMenu.Positioner className="ib-pm-pos">
          <ContextMenu.Popup className="ib-pm" aria-label={name} data-coordinator-menu={coordinator.id} data-coordinator-context="" finalFocus={() => (toField.current ? false : more.current)}>
            <CoordinatorNavItems coordinator={coordinator} more={more} onRename={onRename} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
