/**
 * A coordinator's sidebar entry's "…" (docs/agent-guides/inbox-coordinator.md, Sidebar): a project row's ⋯
 * (ProjectRow.tsx, inbox.css `.ib-pmore`), beside the entry and never inside it, named "<name> options". Its items:
 * Change Tot (the Tot picker on the entry's face, totPick.ts), Move to Inbox and Stop coordinator (stopCoordinator.ts), the page's own action. On a phone the menu is the bottom sheet titled by
 * the coordinator's name, as a project's. In the coordinator's chunk (CoordinatorParts.tsx).
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';
import { usePhone } from '../phone';
import { MoveToInboxItem, MoveToInboxList } from '../inboxes/MoveToInbox';
import { heldRow } from '../inboxes/useInboxes';
import { STOP_COORDINATOR, stopCoordinator } from './stopCoordinator';
import { CHANGE_TOT, openTotPicker, pressedByFinger } from './totPick';

export function CoordinatorNavMore({ coordinator, name, open, onOpenChange }: { coordinator: InboxCoordinator; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const phone = usePhone();
  const [moving, setMoving] = useState(false);
  const chat = [heldRow(coordinator.thread_id)];
  const more = useRef<HTMLButtonElement>(null);
  // The menu is drawn inside the window's root, so the window's styles (and theme) reach it.
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(more.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  return (
    <Menu.Root open={open} onOpenChange={(next) => (next || setMoving(false), onOpenChange(next))} modal={false}>
      <Menu.Trigger ref={more} className="ib-pmore ib-co-more" aria-label={`${name} options`} data-coordinator-more={coordinator.id}>
        <Icon name="dots" size={16} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={name} data-coordinator-menu={coordinator.id}>
            {/* The popup is named by the coordinator already (aria-label): the title is for the eye only, on a phone. */}
            <div className="ib-pm-title" dir="auto" aria-hidden="true">
              {name}
            </div>
            {moving ? <MoveToInboxList rows={chat} onBack={() => setMoving(false)} /> : <>
            <Menu.Item className="ib-pmi" label={CHANGE_TOT} onClick={(event) => openTotPicker(coordinator.thread_id, 'nav', more.current, pressedByFinger(event))} data-coordinator-tot="">
              <Icon name="user" size={15} />
              {CHANGE_TOT}
            </Menu.Item>
            <MoveToInboxItem rows={chat} onOpen={() => setMoving(true)} />
            <Menu.Item className="ib-pmi" label={STOP_COORDINATOR} onClick={() => void stopCoordinator(coordinator, 'sidebar')} data-coordinator-stop="">
              <Icon name="stop" size={15} />
              {STOP_COORDINATOR}
            </Menu.Item>
            </>}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
