import React, { useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { Tooltip, TOOLTIP_DELAY_MS } from './Tooltip';
import { REF_CARD_CLOSE_MS } from './RefHoverCard';
import { getComponentTooltips, tooltipContainerOf } from './HostTitle';
import { noHover } from '../utils/textCut';

/**
 * The selection bar's Side while the host can't take a side question (`sideButton.off`): the button stays in its
 * place, the same size, its mark gray and dimmed, named by why. Without the host's action it is inert
 * (`aria-disabled`, still focusable) with the reason as its tooltip. With `action` (`sideButton.offAction`, the Inbox's
 * Debug) its hover card (ui's Popover, opened on hover and kept on a press, as the review's semantic badge) says why
 * and carries that one action. The pointer can travel into the card; Enter or Space on Side opens it with focus on the
 * action; Escape closes it alone (Base UI keeps that Escape from the bar) and hands focus back to Side. Portaled into
 * the bar itself, so a press in the card is a press in the bar. One element either way: an action that arrives while
 * the bar is up keeps Side's focus and an open tooltip. `onShown`: called when the bar shows it.
 */
export function SideOffCard({ icon, off, action, onShown }: { icon: React.ReactNode; off: string; action?: { label: string; onPress: () => void }; onShown?: () => void }) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [tipIn, setTipIn] = useState<HTMLElement | null>(null);
  const hasAction = useRef(false);
  hasAction.current = !!action;
  const tooltips = getComponentTooltips();
  useEffect(() => onShown?.(), [onShown]);
  const trigger = (
    <PopoverTrigger
      openOnHover
      delay={TOOLTIP_DELAY_MS}
      closeDelay={REF_CARD_CLOSE_MS}
      aria-label={off}
      render={
        <button
          ref={setButton}
          type="button"
          aria-disabled={action ? undefined : 'true'}
          title={tooltips || action ? undefined : off}
          data-pn-touch-target="true"
          data-pn-touch-target-icon="true"
          data-annotation-side=""
          className="p-1.5 rounded-md transition-colors text-foreground grayscale opacity-[0.55] cursor-default"
        />
      }
    >
      {icon}
    </PopoverTrigger>
  );
  return (
    <Popover open={open && !!action} onOpenChange={(next) => setOpen(next && hasAction.current)}>
      {tooltips ? (
        // The reason as a tooltip until there is a card to show it.
        <Tooltip
          content={off}
          wide
          escapePassesThrough
          container={tipIn}
          shouldOpen={(at) => {
            if (hasAction.current || noHover()) return false;
            setTipIn(tooltipContainerOf(at));
            return true;
          }}
        >
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}
      {action && (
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
            // Enter held on Side opens the card with focus here: its repeats must not press Debug.
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
            }}
            onClick={() => {
              setOpen(false);
              action.onPress();
            }}
            // Hover and press as the Inbox's reaction card's filled pill (inbox.css .ib-react-done): its fill mixed toward the
            // text color, and a 0.97 press (none with reduced motion).
            className="shrink-0 px-2 py-0.5 rounded-md font-medium bg-muted hover:bg-[color-mix(in_var(--pn-mix,oklab),var(--muted)_88%,var(--foreground))] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition-[background-color,transform] duration-100 ease-out"
          >
            {action.label}
          </button>
        </PopoverContent>
      )}
    </Popover>
  );
}
