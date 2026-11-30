/**
 * New Inbox in the "?" menu (the owner's pick, 2026-11-30): its own group after Feedback and Common questions. It opens
 * the Inboxes card that is on screen at New Inbox, its name field focused (newInbox.ts `requestNewInbox`: the sidebar
 * header's card, or with the sidebar closed the list title's, or a phone's sheet). Only once the Inboxes are known
 * (the feature's gate: an older Inbox sends none).
 */
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { useInboxes } from './InboxSwitcher';
import { requestNewInbox } from './newInbox';

/** `run`: HelpMenu's `fromHelp` (on a computer the card opens once the menu has closed, so focus is not taken back). */
export function NewInboxHelpItem({ run }: { run: (open: () => void) => () => void }) {
  const { wire } = useInboxes();
  if (!wire) return null;
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi" label="New Inbox" onClick={run(() => void requestNewInbox())} data-help-item="new-inbox">
        <Icon name="plus" />
        <span className="ib-pmi-l">New Inbox</span>
      </Menu.Item>
    </>
  );
}
