/** Proposal B only (never merged): the reply box's + menu leads with Looks good and the person's saved emoji. */
import { Menu } from '@base-ui/react/menu';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { useSavedReactions } from '../reactions';
import { MenuEmojiRow } from './ReactStrip';
import type { MessageReactApi } from './messageReact';

export function QuickPlusItems({ message, api, phone }: { message: InboxMessageWire; api: MessageReactApi; phone: boolean }) {
  const saved = useSavedReactions();
  if (!api.plain()) return null;
  return (
    <>
      <Menu.Item className="ib-pmi" label="Looks good" data-reply-plus-item="looks-good" onClick={(e) => api.react(message, null, e.currentTarget.querySelector('.ib-react-e'))}>
        <span className="ib-react-e ib-quick-thumb" aria-hidden="true">👍</span>
        Looks good
      </Menu.Item>
      {saved.length > 0 && <MenuEmojiRow message={message} api={api} phone={phone} noThumb />}
      <Menu.Separator className="ib-pm-sep" />
    </>
  );
}
