/**
 * The thread pane's way in from the header's ⋯ sheet, only while a phone's bar gave its header button away for room
 * (headFit.ts, step `pane`): the button is still there, hidden, and the item presses it, so the pane opens exactly as
 * from the bar (on the tab last used, focus on that tab). Read when the sheet opens, from the bar it was opened from.
 */
import type { RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ListCheckGlyph } from './ListCheckGlyph';

/** The bar's header button when the bar gave it away, else null. */
export function givenAwayPaneButton(head: Element | null | undefined): HTMLButtonElement | null {
  if (!head?.getAttribute('data-fit')?.split(' ').includes('pane')) return null;
  return head.querySelector<HTMLButtonElement>('[data-thread-pane-button]');
}

export function PaneMenuItem({ trigger }: { trigger: RefObject<HTMLElement | null> }) {
  const button = givenAwayPaneButton(trigger.current?.closest('.ib-phead'));
  if (!button) return null;
  return (
    <Menu.Item className="ib-pmi" label="Work and decisions" aria-label={button.getAttribute('aria-label') ?? undefined} onClick={() => button.click()} data-thread-pane-menu-item="">
      <ListCheckGlyph size={15} />
      Work and decisions
    </Menu.Item>
  );
}
