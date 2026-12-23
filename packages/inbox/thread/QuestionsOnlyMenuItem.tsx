/**
 * The questions view's switch from the header's ⋯ sheet, only while a phone's bar gave it away for room (headFit.ts,
 * step `questions`), as the thread pane's button goes (threadPane/PaneMenuItem.tsx): the switch is still in the bar,
 * hidden, and the item presses it. A checkbox item: checked while the view is on (the switch's `aria-pressed`), named
 * as the switch is ("Only questions, 2 open"). Read once as the sheet opens, from the bar it was opened from: a fit
 * that changes while the sheet is open neither adds nor drops the item under the person's finger.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';

const SWITCH = '[data-questions-only-switch]';

/** The bar's switch when the bar gave it away, else null. */
export function givenAwayQuestionsSwitch(head: Element | null | undefined): HTMLButtonElement | null {
  if (!head?.getAttribute('data-fit')?.split(' ').includes('questions')) return null;
  return head.querySelector<HTMLButtonElement>(SWITCH);
}

export function QuestionsOnlyMenuItem({ trigger }: { trigger: RefObject<HTMLElement | null> }) {
  // The sheet's items mount as it opens: read the bar then, before paint, never while it is open.
  const [shown, setShown] = useState<{ label: string | undefined; on: boolean } | null>(null);
  useLayoutEffect(() => {
    const button = givenAwayQuestionsSwitch(trigger.current?.closest('.ib-phead'));
    setShown(button ? { label: button.getAttribute('aria-label') ?? undefined, on: button.getAttribute('aria-pressed') === 'true' } : null);
  }, [trigger]);
  if (!shown) return null;
  return (
    <Menu.CheckboxItem
      className="ib-pmi"
      label="Only questions"
      aria-label={shown.label}
      checked={shown.on}
      // The sheet closes, as after "Work and decisions": the view (or the thread) is what the person asked to see.
      closeOnClick
      // The bar's switch as it is now: pressed the same whether or not the bar still gives it away.
      onCheckedChange={() => trigger.current?.closest('.ib-phead')?.querySelector<HTMLButtonElement>(SWITCH)?.click()}
      data-questions-only-menu-item=""
    >
      <Icon name="questionBubble" size={15} />
      Only questions
      {shown.on && <Icon name="check" size={15} className="ib-qo-mi-on" />}
    </Menu.CheckboxItem>
  );
}
