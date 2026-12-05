/**
 * The thread pane's way in from the header's ⋯ sheet, only while a phone's bar gave its header button away for room
 * (headFit.ts, step `pane`): the button is still there, hidden, and the item presses it, so the pane opens exactly as
 * from the bar (on the tab last used, focus on that tab). Read once as the sheet opens, from the bar it was opened
 * from: a fit that changes while the sheet is open neither adds nor drops the item under the person's finger.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ListCheckGlyph } from './ListCheckGlyph';
import { useThreadPaneSwitch } from './threadPaneOn';

/** The bar's header button when the bar gave it away, else null. */
export function givenAwayPaneButton(head: Element | null | undefined): HTMLButtonElement | null {
  if (!head?.getAttribute('data-fit')?.split(' ').includes('pane')) return null;
  return head.querySelector<HTMLButtonElement>('[data-thread-pane-button]');
}

export function PaneMenuItem({ trigger }: { trigger: RefObject<HTMLElement | null> }) {
  // Experimental, off by default (threadPaneOn.ts): off, the bar is not even read.
  const switchOn = useThreadPaneSwitch();
  // The sheet's items mount as it opens: read the bar then, before paint, never while it is open.
  const [shown, setShown] = useState<{ label: string | undefined } | null>(null);
  useLayoutEffect(() => {
    const button = switchOn ? givenAwayPaneButton(trigger.current?.closest('.ib-phead')) : null;
    setShown(button ? { label: button.getAttribute('aria-label') ?? undefined } : null);
  }, [trigger, switchOn]);
  if (!shown) return null;
  return (
    <Menu.Item
      className="ib-pmi"
      label="Work and decisions"
      aria-label={shown.label}
      // The bar's button as it is now: pressed the same whether or not the bar still gives it away.
      onClick={() => trigger.current?.closest('.ib-phead')?.querySelector<HTMLButtonElement>('[data-thread-pane-button]')?.click()}
      data-thread-pane-menu-item=""
    >
      <ListCheckGlyph size={15} />
      Work and decisions
    </Menu.Item>
  );
}
