// Search and New thread: icons in a phone's list header, a field and a button in a computer's window bar
// (shell/WindowStrip.tsx).

import { Icon } from '../icons';
import { inboxSearchShortcuts } from '../search/searchShortcut';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { hintText, shortcutAria, useShortcutAria, withShortcut } from '../shortcuts/hint';
import { Tip } from '../components/Tip';

export function ListHeadSearchCompose({ phone, onSearch, onCompose }: { phone: boolean; onSearch?: (opener: HTMLElement) => void; onCompose?: (opener: HTMLElement) => void }) {
  const searchKeys = useShortcutAria({ scope: inboxSearchShortcuts, action: 'openSearch' });
  return (
    <>
      {onSearch && (
        <Tip content={withShortcut('Search', { scope: inboxSearchShortcuts, action: 'openSearch' })}>
          <button
            type="button"
            className={phone ? 'ib-lhead-search' : 'ib-bar-search'}
            data-open-search=""
            aria-label="Search"
            aria-haspopup="dialog"
            aria-keyshortcuts={searchKeys}
            onClick={(event) => onSearch(event.currentTarget)}
          >
            <Icon name="search" size={phone ? 20 : 16} />
            {!phone && <><span className="ib-bar-w">Search</span><span className="ib-bar-keys" aria-hidden="true">{hintText({ scope: inboxSearchShortcuts, action: 'openSearch' })}</span></>}
          </button>
        </Tip>
      )}
      {onCompose && (
        <Tip content={withShortcut('New thread', { scope: inboxAppShortcuts, action: 'compose' })}>
          <button
            type="button"
            className={phone ? 'ib-lhead-compose' : 'ib-bar-new'}
            data-open-compose=""
            aria-label="New thread"
            aria-keyshortcuts={shortcutAria({ scope: inboxAppShortcuts, action: 'compose' })}
            aria-haspopup="dialog"
            onClick={(event) => onCompose(event.currentTarget)}
          >
            <Icon name="compose" size={phone ? 20 : 16} />
            {!phone && <span className="ib-bar-w">New thread</span>}
          </button>
        </Tip>
      )}
    </>
  );
}
