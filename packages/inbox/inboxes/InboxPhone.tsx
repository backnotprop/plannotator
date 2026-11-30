/**
 * Multiple Inboxes on a phone (take B, B-12 to B-14): the list's title is the current Inbox's name, with its mark
 * before it and a chevron after; tapping the title raises the Inboxes as a bottom sheet with the desktop card's rows
 * (the product's BottomSheet). No header row is added. On a wider window none of this shows: the sidebar's header
 * block opens the card there (InboxSwitcher.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { BottomSheet } from '../components/BottomSheet';
import { Icon } from '../icons';
import { switchInbox } from './current';
import { InboxCardBody, InboxMark, useInboxes, type InboxCardMode } from './InboxSwitcher';

/** The list's name on a phone: the current Inbox's (once the list said which); elsewhere `fallback`. */
export function useInboxListTitle(fallback: string): string {
  const phone = useIsMobile();
  const { current, wire } = useInboxes();
  if (!phone || !wire) return fallback;
  return wire.list.find((inbox) => inbox.id === current)?.name ?? fallback;
}

/**
 * The phone list title's mark and chevron (InboxList's `titleMark`), and the sheet the title opens. A tap on the
 * title opens the sheet instead of reading the list again (the title's other job; the list still reads itself).
 */
export function InboxPhoneTitle() {
  const phone = useIsMobile();
  const { current, wire } = useInboxes();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<InboxCardMode>('list');
  const here = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!phone) return;
    const button = here.current?.closest<HTMLElement>('.ib-lhead-title');
    setHost(here.current?.closest<HTMLElement>('.pn-inbox') ?? null);
    if (!button) return;
    const tap = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    };
    button.addEventListener('click', tap, true);
    button.setAttribute('aria-haspopup', 'dialog');
    return () => {
      button.removeEventListener('click', tap, true);
      button.removeAttribute('aria-haspopup');
    };
  }, [phone]);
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
