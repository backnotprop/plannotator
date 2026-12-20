// Search and New message as icons: the list header's on a phone always, on a wider window only while the main sidebar
// is closed; the sidebar's heading row draws the same two (`inSidebar`). In Desktop, a header without room moves both
// into its ⋯ (useDesktopHeadFold).

import { Icon } from '../icons';
import { inboxSearchShortcuts } from '../search/searchShortcut';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { shortcutAria, useShortcutAria, withShortcut } from '../shortcuts/hint';
import { Tip } from '../components/Tip';

export function ListHeadSearchCompose({ phone, inSidebar = false, onSearch, onCompose }: { phone: boolean; inSidebar?: boolean; onSearch?: (opener: HTMLElement) => void; onCompose?: (opener: HTMLElement) => void }) {
  const searchKeys = useShortcutAria({ scope: inboxSearchShortcuts, action: 'openSearch' });
  const closedOnly = phone || inSidebar ? undefined : '';
  return (
    <>
      {onSearch && (
        <Tip content={withShortcut('Search', { scope: inboxSearchShortcuts, action: 'openSearch' })}>
          <button
            type="button"
            className={inSidebar ? 'ib-head-act' : 'ib-lhead-search'}
            data-open-search=""
            data-sidebar-closed={closedOnly}
            aria-label="Search"
            aria-haspopup="dialog"
            aria-keyshortcuts={searchKeys}
            onClick={(event) => onSearch(event.currentTarget)}
          >
            <Icon name="search" size={phone ? 20 : 16} />
          </button>
        </Tip>
      )}
      {onCompose && (
        <Tip content={withShortcut('New message', { scope: inboxAppShortcuts, action: 'compose' })}>
          <button
            type="button"
            className={inSidebar ? 'ib-head-act' : 'ib-lhead-compose'}
            data-open-compose=""
            data-sidebar-closed={closedOnly}
            aria-label="New message"
            aria-keyshortcuts={shortcutAria({ scope: inboxAppShortcuts, action: 'compose' })}
            aria-haspopup="dialog"
            onClick={(event) => onCompose(event.currentTarget)}
          >
            <Icon name="compose" size={phone ? 20 : 16} />
          </button>
        </Tip>
      )}
    </>
  );
}
