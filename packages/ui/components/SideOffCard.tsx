import React, { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { TOOLTIP_DELAY_MS } from './Tooltip';
import { REF_CARD_CLOSE_MS } from './RefHoverCard';

/**
 * The selection bar's Side while the host can't take a side question and offers a way to find out why
 * (`sideButton.off` with `sideButton.offAction`): the same dimmed button in the same place, whose hover card (ui's
 * Popover, opened on hover and kept on a press, as the review's semantic badge) says why and carries the host's one
 * action. The pointer can travel into the card; Enter or Space on Side opens it with focus on the action; Escape
 * closes it alone (Base UI keeps that Escape from the bar) and hands focus back to Side. Portaled into the bar
 * itself, so a press in the card is a press in the bar.
 */
export function SideOffCard({ icon, off, action }: { icon: React.ReactNode; off: string; action: { label: string; onPress: () => void } }) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={TOOLTIP_DELAY_MS}
        closeDelay={REF_CARD_CLOSE_MS}
        render={
          <button
            ref={setButton}
            type="button"
            aria-label={off}
            data-pn-touch-target="true"
            data-pn-touch-target-icon="true"
            data-annotation-side=""
            // As the off Side without a card (AnnotationToolbar): its mark gray and dimmed.
            className="p-1.5 rounded-md transition-colors text-foreground grayscale opacity-[0.55] cursor-default"
          />
        }
      >
        {icon}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={8}
        collisionPadding={8}
        container={button?.closest<HTMLElement>('.annotation-toolbar') ?? undefined}
        // As wide as its words: inside the bar the positioner would shrink to the bar's width, be centred at that width,
        // and the wider card would hang off its right side instead of sitting centred on Side.
        positionerClassName="w-max"
        initialFocus={(type) => type === 'keyboard'}
        aria-label={off}
        data-side-off-card=""
        className="flex items-center gap-2 pl-2.5 pr-1 py-1 text-xs w-max max-w-[min(320px,calc(100vw-1rem))]"
      >
        <span className="leading-snug">{off}</span>
        <button
          type="button"
          data-side-off-action=""
          onClick={() => {
            setOpen(false);
            action.onPress();
          }}
          // Hover and press as the Inbox's reaction card's filled pill (inbox.css .ib-react-done): its fill mixed toward the
          // text color, and a 0.97 press (none with reduced motion).
          className="shrink-0 px-2 py-0.5 rounded-md font-medium bg-muted hover:bg-[color-mix(in_oklch,var(--muted)_88%,var(--foreground))] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition-[background-color,transform] duration-100 ease-out"
        >
          {action.label}
        </button>
      </PopoverContent>
    </Popover>
  );
}
