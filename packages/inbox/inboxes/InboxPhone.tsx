/**
 * Multiple Inboxes on a phone (take B, B-12 to B-14): the list's title is the current Inbox's name, with its mark
 * before it and a chevron after; tapping the title raises the Inboxes as a bottom sheet with the desktop card's rows
 * (the product's BottomSheet). No header row is added. On a wider window none of this shows: the sidebar's header
 * block opens the card there (InboxSwitcher.tsx).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { BottomSheet } from '../components/BottomSheet';
import { Icon } from '../icons';
import { useSidebar } from '../shell/sidebar';
import { switchInbox } from './current';
import { inboxesCardOpened, useNewInboxOpener } from './newInbox';
import { InboxCardBody, InboxChevron, InboxMark, useInboxes, type InboxCardMode } from './InboxSwitcher';

/**
 * The list title is the Inbox's also on a wider window with the sidebar closed (its header block, the switcher, is
 * out of sight). Said by the title's mark, which is inside the sidebar's provider; read by the list's title.
 */
let deskClosed = false;
const deskListeners = new Set<() => void>();
const setDeskClosed = (next: boolean) => {
  if (next === deskClosed) return;
  deskClosed = next;
  for (const listener of deskListeners) listener();
};
const subscribeDesk = (listener: () => void) => {
  deskListeners.add(listener);
  return () => void deskListeners.delete(listener);
};
const deskSnapshot = () => deskClosed;

/** The list's name on a phone, or with the sidebar closed: the current Inbox's (once the list said which); else `fallback`. */
export function useInboxListTitle(fallback: string): string {
  const phone = useIsMobile();
  const closed = useSyncExternalStore(subscribeDesk, deskSnapshot, deskSnapshot);
  const { current, wire } = useInboxes();
  if (!(phone || closed) || !wire) return fallback;
  return wire.list.find((inbox) => inbox.id === current)?.name ?? fallback;
}

/** With the sidebar closed on a wider window: the chevron after the title's button (never inside it: a button in a button). */
function DeskTitle() {
  const here = useRef<HTMLSpanElement>(null);
  const [heading, setHeading] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHeading(here.current?.closest<HTMLElement>('h1') ?? null), []);
  useEffect(() => {
    setDeskClosed(true);
    return () => setDeskClosed(false);
  }, []);
  return (
    <span ref={here} className="ib-ibx-dtitle" data-ibx-desk-title="">
      {heading &&
        createPortal(
          // Drawn after the title's button, but React passes its clicks up through that button (a refresh): they stop here.
          <span className="ib-ibx-dwrap" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <InboxChevron />
          </span>,
          heading,
        )}
    </span>
  );
}

/**
 * The phone list title's mark and chevron (InboxList's `titleMark`), and the sheet the title opens. A tap on the
 * title opens the sheet instead of reading the list again (the title's other job; the list still reads itself).
 */
export function InboxPhoneTitle() {
  const sidebar = useSidebar();
  const phone = useIsMobile();
  const { wire } = useInboxes();
  // Not before the Inboxes are known (the first list read, or an older Inbox that sends none): a chevron then would
  // open an empty card, and the title keeps its ↻.
  if (!phone && !sidebar.isMobile && !sidebar.open) return wire ? <DeskTitle /> : null;
  return <PhoneTitle phone={phone} />;
}

function PhoneTitle({ phone }: { phone: boolean }) {
  const { current, wire } = useInboxes();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<InboxCardMode>('list');
  const here = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const known = wire !== null;
  // The "?" menu's New Inbox on a phone: this sheet, at New Inbox.
  useNewInboxOpener(
    phone && known ? 'phone' : null,
    () => {
      setMode('new');
      setOpen(true);
      inboxesCardOpened();
    },
    () => here.current,
  );
  useEffect(() => {
    if (!phone) return;
    const button = here.current?.closest<HTMLElement>('.ib-lhead-title');
    setHost(here.current?.closest<HTMLElement>('.pn-inbox') ?? null);
    if (!button) return;
    const tap = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
      inboxesCardOpened();
    };
    button.addEventListener('click', tap, true);
    button.setAttribute('aria-haspopup', 'dialog');
    return () => {
      button.removeEventListener('click', tap, true);
      button.removeAttribute('aria-haspopup');
    };
    // Again once the Inboxes are known: before that the title draws nothing here, so there is no button to find.
  }, [phone, known]);
  if (!phone || !wire) return null;
  const shown = wire.list.find((inbox) => inbox.id === current);
  const close = () => {
    setOpen(false);
    setMode('list');
  };
  return (
    <span ref={here} className="ib-ibx-ptitle" data-ibx-phone-title="">
      {shown && wire.list.length > 1 && <InboxMark inbox={shown} small />}
      <Icon name="chevD" size={16} className="ib-ibx-pchev" />
      {createPortal(
        // The sheet is drawn elsewhere, but React passes its clicks up through the title's button: they stop here.
        <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <BottomSheet open={open} onClose={close} title="Inboxes" host={host} attrs={{ 'data-ibx-sheet': '' }}>
            <div className="ib-menu ib-ibx-card ib-ibx-sheetbody">
              <InboxCardBody
                mode={mode}
                setMode={setMode}
                onPick={(id) => {
                  close();
                  switchInbox(id);
                }}
              />
            </div>
          </BottomSheet>
        </span>,
        host ?? document.body,
      )}
    </span>
  );
}
