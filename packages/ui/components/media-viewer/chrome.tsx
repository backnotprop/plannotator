import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useDismissablePopover } from '../../hooks/useDismissablePopover';
import type { LightboxAction } from '../lightboxImages';

/** The viewer stays dark in both themes: what is drawn on it takes these in place of the theme's own. */
export const ON_DARK = {
  '--foreground': '#f4f4f5',
  '--muted-foreground': 'rgb(255 255 255 / 0.62)',
  '--background': '#161618',
  '--popover': '#26262a',
  '--popover-foreground': '#f4f4f5',
  '--ring': 'rgb(255 255 255 / 0.7)',
  '--film-bar': 'rgb(30 30 33 / 0.96)',
} as CSSProperties;

/** Everything over the media goes while a film plays and nobody moves (`data-idle` on the viewer). */
export const FADES = 'transition-opacity duration-200 ease-out in-[[data-idle]]:pointer-events-none in-[[data-idle]]:opacity-0 in-[[data-idle]]:duration-300';

const PRESS = 'outline-none transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:ring-2 focus-visible:ring-white/70 active:scale-[0.97] motion-reduce:active:scale-100';
const FACE = 'bg-[rgb(38_38_42/0.92)] text-white/90 [@media(hover:hover)]:hover:bg-[rgb(58_58_63/0.96)] [@media(hover:hover)]:hover:text-white';

/** A round control of the viewer; `on` while what it opens or turns on is. */
export const round = (on = false) =>
  `relative flex h-10 min-w-10 flex-none items-center justify-center gap-1.5 rounded-full text-[13px] font-medium tabular-nums [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 ${PRESS} ${on ? 'bg-white text-black shadow-[0_0_0_1px_rgb(0_0_0/0.1),0_2px_10px_rgb(0_0_0/0.3)]' : FACE}`;

export const PILL = `flex h-10 min-w-0 items-center gap-2 rounded-full px-4 text-[14px] [@media(pointer:coarse)]:h-11 ${FACE}`;
export const PILL_PRESS = PRESS;

const STROKE = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
const LINES = {
  close: 'M6 18 18 6M6 6l12 12',
  previous: 'm15.75 19.5-7.5-7.5 7.5-7.5',
  next: 'm8.25 4.5 7.5 7.5-7.5 7.5',
  down: 'm19.5 8.25-7.5 7.5-7.5-7.5',
  check: 'm5 12.5 4.5 4.5L19 7.5',
} as const;

export function ViewerIcon({ name, size = 16 }: { name: keyof typeof LINES; size?: number }) {
  return (
    <svg {...STROKE} width={size} height={size}>
      <path d={LINES[name]} />
    </svg>
  );
}

/** The media is still on its way: seen only when that takes a while. */
export function Waiting() {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-100 transition-opacity delay-400 duration-200 starting:opacity-0 [:has(>[data-media-waiting]):has([data-lightbox-failed])>&]:hidden" role="status" aria-label="Loading" data-media-waiting="">
      <span className="size-8 animate-spin rounded-full border-2 border-white/85 border-r-white/25 bg-clip-padding drop-shadow-[0_0_2px_rgb(0_0_0/0.6)] motion-reduce:animate-pulse" />
    </span>
  );
}

const ITEM = 'flex h-9 w-full items-center gap-6 whitespace-nowrap rounded-lg px-3 text-left text-[13.5px] text-white/90 outline-none hover:bg-white/10 focus-visible:bg-white/10 [@media(pointer:coarse)]:h-11';

/** The viewer's ⋯: `children` are the rows of what is open, the host's own actions come after them. */
export function MoreMenu({ trigger, up = false, children, actions = [], className = '' }: {
  trigger: { className: string; icon: ReactNode };
  /** The list opens over its button (the film's bar). */
  up?: boolean;
  children?: (close: () => void) => ReactNode;
  actions?: readonly LightboxAction[];
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useDismissablePopover({ enabled: open, ref: root, onDismiss: close });
  return (
    <div ref={root} className={`relative flex-none ${className}`} data-lightbox-more="">
      <button
        ref={button}
        type="button"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        className={trigger.className}
        onClick={() => setOpen((was) => !was)}
      >
        {trigger.icon}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute right-0 z-40 min-w-48 rounded-xl bg-[#26262a] p-1 shadow-[0_12px_40px_rgb(0_0_0/0.5)] ring-1 ring-white/10 transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] starting:scale-95 starting:opacity-0 motion-reduce:starting:scale-100 ${up ? 'bottom-[calc(100%+10px)] origin-bottom-right' : 'top-[calc(100%+8px)] origin-top-right'}`}
          onKeyDown={(event) => {
            const way = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!way) return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
            items[(items.indexOf(document.activeElement as HTMLElement) + way + items.length) % items.length]?.focus();
          }}
        >
          {children?.(close)}
          {actions.map((action) =>
            action.href ? (
              <a key={action.label} role="menuitem" className={ITEM} href={action.href} download={action.download ?? ''} onClick={close}>
                {action.label}
              </a>
            ) : (
              <MenuRow key={action.label} onSelect={() => { close(); action.onSelect?.(); }} attributes={action.attributes}>
                {action.label}
              </MenuRow>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function MenuRow({ onSelect, checked, attributes, children }: { onSelect: () => void; checked?: boolean; attributes?: Record<`data-${string}`, string>; children: ReactNode }) {
  return (
    <button type="button" role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={checked} className={ITEM} onClick={onSelect} {...attributes}>
      <span className="flex-1">{children}</span>
      {checked && <ViewerIcon name="check" size={14} />}
    </button>
  );
}
