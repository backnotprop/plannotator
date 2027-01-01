/** Where the Inboxes are opened from: the sidebar's header, the list's title (sidebar closed, or a phone), the ? menu. */
import { useRef, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { BottomSheet } from '../components/BottomSheet';
import { TaterMark } from '../components/TaterMark';
import { Icon } from '../icons';
import { useSidebar } from '../shell/sidebar';
import { IN_DESKTOP } from '../shell/WindowStrip';
import { InboxCardBody, InboxCardButton, requestNewInbox, useNewInboxOpener, useWhileOpen, type CardMode } from './InboxCard';
import { givenName } from './current';
import { useInboxes } from './useInboxes';

const Arrow = () => <Icon name="chevD" size={14} className="ib-ibx-arrow" />;

/** One Inbox: a + that shows on hover and focus, over the end of the name's line, so it takes no room at rest. */
export function NewInboxPlus() {
  const inboxes = useInboxes();
  if (inboxes?.list.length !== 1) return null;
  return (
    <span className="ib-ibx-plus-at">
      <InboxCardButton className="ib-head-act ib-ibx-plus" label="New Inbox" under=".ib-brand">
        <Icon name="plus" size={16} />
      </InboxCardButton>
    </span>
  );
}

/** One Inbox: the wordmark, until the person names it. The name is the button that opens its card; plain on a phone, and with the switch off. */
export function InboxOneName({ phone }: { phone: boolean }) {
  const inbox = useInboxes()?.current;
  const own = givenName(inbox);
  const word = own ?? (IN_DESKTOP ? 'Plannotator Desktop' : 'Plannotator');
  const text = <b className={IN_DESKTOP ? 'ib-brand-desk' : undefined} dir={own ? 'auto' : undefined}>{word}</b>;
  const name = inbox && !phone ? <InboxCardButton className="ib-ibx-one" label={`${word}, rename Inbox`} under=".ib-brand" only>{text}</InboxCardButton> : text;
  if (IN_DESKTOP) return name;
  return (
    <div className="ib-brand-name" data-own={own ? '' : undefined}>
      {name}
      {!own && <span className="ib-brand-word">Inbox</span>}
    </div>
  );
}

/** Without the logo, keep a standalone button even with one Inbox, where the card creates a second. */
export function InboxHeadSwitch({ compact = false }: { compact?: boolean }) {
  const inboxes = useInboxes();
  if (!inboxes) return null;
  const single = inboxes.list.length === 1;
  if (single && !compact) return null;
  const inbox = inboxes.current;
  return (
    <div className={compact ? 'ib-ibx-compact' : 'ib-ibx-at'}>
      <InboxCardButton className="ib-ibx-head" label={single ? 'New Inbox' : `${inbox.name}, switch Inbox`} under=".ib-brand">
        {!compact && <TaterMark />}
        {single && <Icon name="plus" size={16} />}
        <b dir="auto">{single ? 'New Inbox' : inbox.name}</b>
        {!single && <Arrow />}
      </InboxCardButton>
    </div>
  );
}

/** The whole list's title as the switcher, in the title's place; null: the title as it was. A phone's opens a sheet. */
export function useInboxTitle(whole: boolean): { title: ReactNode; sheet: ReactNode } {
  const inboxes = useInboxes();
  const { isMobile, open: docked } = useSidebar();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CardMode>('list');
  const here = useRef<HTMLSpanElement>(null);
  const several = useWhileOpen((inboxes?.list.length ?? 0) > 1, open);
  const show = (next: CardMode) => {
    setMode(next);
    setOpen(true);
  };
  useNewInboxOpener(() => {
    if (!isMobile || !here.current) return false;
    show('new');
    return true;
  });
  if (!inboxes || (!isMobile && docked)) return { title: null, sheet: null };
  const inbox = inboxes.current;
  const words = (
    <>
      <span className="ib-lhead-tt" dir="auto">
        {inbox.name}
      </span>
      <Arrow />
    </>
  );
  const label = `${inbox.name}, switch Inbox`;
  const switches = whole && inboxes.list.length > 1;
  return {
    title: switches && (
      <h1 className="ib-lhead-h">
        {isMobile ? (
          <button type="button" className="ib-lhead-title ib-ibx-title" data-long={inbox.name.length > 11 ? '' : undefined} aria-label={label} aria-haspopup="dialog" onClick={() => show('list')}>
            {words}
          </button>
        ) : (
          <InboxCardButton className="ib-lhead-title ib-ibx-title" label={label}>
            {words}
          </InboxCardButton>
        )}
      </h1>
    ),
    sheet: isMobile && (
      <span ref={here} hidden>
        <BottomSheet open={open} onClose={() => setOpen(false)} title={several ? 'Inboxes' : 'New Inbox'} host={here.current?.closest<HTMLElement>('.pn-inbox') ?? null} attrs={{ 'data-ibx-sheet': '' }}>
          <div className="ib-ibx-card" data-sheet="">
            <InboxCardBody mode={mode} setMode={setMode} onDone={() => setOpen(false)} sheet={{ open }} />
          </div>
        </BottomSheet>
      </span>
    ),
  };
}

/** The ? menu's New Inbox. `run`: the menu's own way to open something once it has closed. */
export function NewInboxHelpItem({ run }: { run: (open: () => void) => () => void }) {
  const { setOpenMobile } = useSidebar();
  if (!useInboxes()) return null;
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item
        className="ib-pmi"
        label="New Inbox"
        onClick={run(() => {
          setOpenMobile(false);
          requestNewInbox();
        })}
        data-help-item="new-inbox"
      >
        <Icon name="plus" />
        <span className="ib-pmi-l">New Inbox</span>
      </Menu.Item>
    </>
  );
}

export function InboxEmpty() {
  const inboxes = useInboxes();
  if (!inboxes || inboxes.list.length < 2) return null;
  return (
    <div className="ib-empty-list" data-inbox-empty="">
      <b dir="auto">Nothing in {inboxes.current.name} yet</b>
    </div>
  );
}
