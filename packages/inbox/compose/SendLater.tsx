/**
 * Send later in the reply box (docs/agent-guides/inbox-later.md). Nothing new on the box at rest: the + menu's
 * "Send later" (ReplyPlusMenu.tsx) and a press-and-hold or right-click on Send open the times (snooze's own menu and
 * picker). Once a time is picked Send says it ("Send · tomorrow 9:00 AM"), and one press on the time takes it back.
 *
 * `LATER_SEND_STYLE` B adds a small arrow joined to Send that opens the same times (Gmail's and Slack's way); a
 * coordinator's chat never gets the arrow (its box keeps its look).
 */
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { inboxLaterChoices, inboxLaterWhen } from '@plannotator/core/inbox-later';
import { SnoozeTimes, type SnoozeView } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { laterArm, laterDisarm, useLaterArmed } from '../data/later';
import { Icon } from '../icons';

/** A: the + menu and a hold on Send. B: the same, and an arrow joined to Send. (`ib-later-style` = B: pictures of B.) */
export const LATER_SEND_STYLE: 'A' | 'B' = typeof localStorage !== 'undefined' && localStorage.getItem('ib-later-style') === 'B' ? 'B' : 'A';

/** Which box this is: a thread's id, or `compose` (New message). Absent: no Send later. */
export const LaterBox = createContext<string | null>(null);
export const useLaterBox = () => useContext(LaterBox);

const HOLD_MS = 450;

/** Snooze's menu and picker, with Send later's times. */
export function LaterTimes({ view, onView, onBack, onPick, onClose }: { view: SnoozeView; onView: (view: SnoozeView) => void; onBack?: () => void; onPick: (at: string) => void; onClose: () => void }) {
  const choices = useMemo(() => inboxLaterChoices().map((choice) => ({ id: choice.id, label: choice.label, until: choice.at })), []);
  return <SnoozeTimes view={view} onView={onView} onBack={onBack} onPick={onPick} onClose={onClose} title="Send later" choices={choices} goWord="Send then" />;
}

/** The times on their own, opened by a hold or right-click on Send (or B's arrow), anchored to Send. */
function TimesMenu({ box, phone, open, setOpen, anchor, trigger }: { box: string; phone: boolean; open: boolean; setOpen: (open: boolean) => void; anchor: () => Element | null; trigger: ReactNode }) {
  const [view, setView] = useState<SnoozeView>('times');
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const here = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = here.current?.closest<HTMLElement>('.pn-inbox') ?? null;
    if (root !== portal) setPortal(root);
  });
  return (
    <span ref={here} className="ib-later-m">
      <Menu.Root open={open} onOpenChange={(next) => {
        setOpen(next);
        if (next) setView('times');
      }} modal={false}>
        {trigger}
        <Menu.Portal container={portal ?? undefined}>
          {phone && <Menu.Backdrop className="ib-pm-scrim" />}
          <Menu.Positioner className="ib-pm-pos" side="top" align="start" sideOffset={6} collisionPadding={8} anchor={anchor} data-phone={phone ? '' : undefined}>
            <Menu.Popup className="ib-pm" aria-label="Send later" data-later-menu="">
              <LaterTimes view={view} onView={setView} onPick={(at) => void laterArm(box, at)} onClose={() => setOpen(false)} />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </span>
  );
}

/** The box's part around Send (ReplyBoxParts `SendWrap`). */
export function LaterSendWrap({ send, phone, chat }: { send: ReactNode; phone: boolean; chat: boolean }) {
  const box = useLaterBox();
  if (!box) return <>{send}</>;
  return <LaterSend box={box} send={send} phone={phone} chat={chat} />;
}

export function LaterSend({ box, send, phone, chat, style = LATER_SEND_STYLE }: { box: string; send: ReactNode; phone: boolean; chat: boolean; style?: 'A' | 'B' }) {
  const armed = useLaterArmed(box);
  const [open, setOpen] = useState(false);
  const held = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({ timer: null, fired: false });
  const hold = useRef<HTMLSpanElement>(null);
  const stop = () => {
    if (held.current.timer) clearTimeout(held.current.timer);
    held.current.timer = null;
  };
  const anchor = () => hold.current?.querySelector('button') ?? hold.current;
  const arrow = style === 'B' && !chat;
  return (
    <span className="ib-later-send" data-later-armed={armed ? ('at' in armed ? '' : 'blocked') : undefined} data-later-style={arrow ? 'B' : undefined}>
      <span
        ref={hold}
        className="ib-later-hold"
        // Press and hold (a phone's long press too) opens the times; it never sends and never selects the word.
        onPointerDown={(event) => {
          held.current.fired = false;
          if (event.button !== 0) return;
          stop();
          held.current.timer = setTimeout(() => {
            held.current.fired = true;
            setOpen(true);
          }, HOLD_MS);
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onClickCapture={(event) => {
          if (!held.current.fired) return;
          held.current.fired = false;
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          stop();
          setOpen(true);
        }}
      >
        {send}
      </span>
      {armed && 'at' in armed && (
        <button type="button" className="ib-later-at" data-later-at="" aria-label={`Sends ${inboxLaterWhen(armed.at)}. Take the time back`} onClick={() => laterDisarm(box)}>
          <span className="ib-later-at-w">{inboxLaterWhen(armed.at)}</span>
          <Icon name="x" size={12} />
        </button>
      )}
      {armed && 'blocked' in armed && (
        <button type="button" className="ib-later-at ib-later-blocked" data-later-blocked="" onClick={() => laterDisarm(box)}>
          <span className="ib-later-at-w">{armed.blocked}</span>
          <Icon name="x" size={12} />
        </button>
      )}
      <TimesMenu
        box={box}
        phone={phone}
        open={open}
        setOpen={setOpen}
        anchor={anchor}
        trigger={
          arrow ? (
            <Menu.Trigger className="ib-later-arrow" aria-label="Send later" data-later-arrow="">
              <Icon name="chevD" size={14} />
            </Menu.Trigger>
          ) : null
        }
      />
    </span>
  );
}
