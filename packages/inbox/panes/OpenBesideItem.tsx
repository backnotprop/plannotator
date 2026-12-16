import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { usePhone } from '../phone';
import { openOwnTab } from '../threadTab';
import { useBeside } from './beside';
import { readRoute } from '../app/route';
import { writeRoute } from '../app/writeRoute';

/** The browser blocked the new tab: the thread opens in this one, as a row's click would, rather than nothing. */
function openHere(threadId: string): void {
  const now = readRoute();
  writeRoute({ page: 'inbox', project: now.page === 'inbox' && !now.machine ? now.project : null, thread: threadId });
}

/**
 * The rows' menu's first group: "Open to the side", only where it is offered (beside.ts), and "Open in its own
 * tab", a new browser tab showing only that thread (threadTab.ts; not on a phone). The tab is named for the thread,
 * so asking again brings the same tab back.
 */
export function OpenBesideItem({ threadId }: { threadId: string }) {
  const beside = useBeside();
  const phone = usePhone();
  const side = beside?.offers(threadId) === true;
  if (!side && phone) return null;
  return (
    <>
      {side && (
        <Menu.Item className="ib-pmi" label="Open to the side" data-row-action="open-beside" onClick={() => beside!.open(threadId)}>
          <Icon name="sideBySide" size={15} />
          Open to the side
        </Menu.Item>
      )}
      {!phone && (
        <Menu.Item className="ib-pmi" label="Open in its own tab" data-row-action="open-own-tab" onClick={() => openOwnTab(threadId) || openHere(threadId)}>
          <Icon name="external" size={15} />
          Open in its own tab
        </Menu.Item>
      )}
      <Menu.Separator className="ib-pm-sep" />
    </>
  );
}
