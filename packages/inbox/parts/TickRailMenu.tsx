/**
 * Hide and show the thread's message rail (thread/tickRailPref.ts). Two places, one choice for every thread:
 *
 *  - The rail's own right-click menu (`useTickRailMenu`, `TickRailMenu`): one item, Hide message rail. It opens on a
 *    right-click on a tick and from the keyboard on the platform's own keys (Shift+F10, the menu key) on a focused
 *    tick: no new shortcut. A touch never opens it, as no Inbox menu opens on a touch. Escape puts focus back on the
 *    tick; Hide puts it on the thread's ⋯, where Show is.
 *  - The thread's ⋯ menu (`TickRailMenuItem`, in components/CopyMenus.tsx `ThreadMore`): Hide message rail or Show
 *    message rail, on a thread whose rail has ticks to show, so the keyboard and the hidden rail both have a way.
 *
 * A right-click anywhere else in the thread keeps what it does today: a message's own menu, or the browser's.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { setTickRailShown, TICK_RAIL_WORDS, useThreadHasRail, useTickRailShown } from '../thread/tickRailPref';
import { closeTickRailTip } from '../thread/tickRailTip';

/** A touch (or a long press a tablet turns into `contextmenu`) never opens the menu. */
const TOUCH_WINDOW_MS = 1500;

type Anchor = { getBoundingClientRect: () => DOMRect };

export interface TickRailMenuState {
  open: { anchor: Anchor; opener: HTMLElement | null } | null;
  close: () => void;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onTouchStart: () => void;
  portal: HTMLElement | null;
}

/** The rail's `contextmenu` and where the menu opens. */
export function useTickRailMenu(nav: RefObject<HTMLElement | null>): TickRailMenuState {
  const [open, setOpen] = useState<TickRailMenuState['open']>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const touched = useRef(0);
  useLayoutEffect(() => setPortal(nav.current?.closest<HTMLElement>('.pn-inbox') ?? null));
  return {
    open,
    portal,
    close: () => setOpen(null),
    onTouchStart: () => {
      touched.current = Date.now();
    },
    onContextMenu: (event) => {
      if (event.defaultPrevented || Date.now() - touched.current < TOUCH_WINDOW_MS) return;
      event.preventDefault();
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
      const focused = document.activeElement instanceof HTMLElement && nav.current?.contains(document.activeElement) ? document.activeElement : null;
      // From the keyboard there is no pointer: the menu opens beside the focused tick.
      const keyboard = event.clientX === 0 && event.clientY === 0;
      const rect = keyboard ? (focused ?? target ?? nav.current)?.getBoundingClientRect() : null;
      const x = rect ? rect.left : event.clientX;
      const y = rect ? rect.top + rect.height / 2 : event.clientY;
      setOpen({ anchor: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }, opener: focused ?? target });
    },
  };
}

export function TickRailMenu({ menu, nav }: { menu: TickRailMenuState; nav: RefObject<HTMLElement | null> }) {
  const focusBack = () => (menu.open?.opener?.isConnected ? menu.open.opener : true);
  // Hide takes the rail (and this menu) away at once: focus goes to the thread's ⋯, where Show is, found before.
  const hide = () => {
    const more = nav.current?.closest('.ib-pane')?.querySelector<HTMLElement>('[data-thread-more]') ?? null;
    menu.close();
    setTickRailShown(false);
    requestAnimationFrame(() => more?.isConnected && more.focus({ preventScroll: true }));
  };
  return (
    <Menu.Root open={menu.open !== null} onOpenChange={(next) => !next && menu.close()} modal={false}>
      <Menu.Portal container={menu.portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" anchor={menu.open?.anchor} side="left" align="center" sideOffset={6}>
          <Menu.Popup className="ib-pm" aria-label="Message rail" data-thread-ticks-menu="" finalFocus={focusBack}>
            <Menu.Item
              className="ib-pmi"
              label={TICK_RAIL_WORDS.hide}
              onClick={hide}
              data-thread-ticks-hide=""
            >
              <Icon name="eyeOff" size={15} />
              {TICK_RAIL_WORDS.hide}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * The thread's ⋯ menu: Hide or Show, only on a thread whose rail has ticks to show (a computer, nothing beside it).
 * Drawn as the menu opens, by a click or the keyboard: the one-time pointer at ⋯ (thread/tickRailTip.ts) has done its work.
 */
export function TickRailMenuItem({ threadId }: { threadId: string }) {
  const has = useThreadHasRail(threadId);
  const shown = useTickRailShown();
  useEffect(closeTickRailTip, []);
  if (!has) return null;
  const label = shown ? TICK_RAIL_WORDS.hide : TICK_RAIL_WORDS.show;
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi" label={label} onClick={() => setTickRailShown(!shown)} data-thread-ticks-item={shown ? 'hide' : 'show'}>
        <Icon name={shown ? 'eyeOff' : 'eye'} size={15} />
        {label}
      </Menu.Item>
    </>
  );
}
