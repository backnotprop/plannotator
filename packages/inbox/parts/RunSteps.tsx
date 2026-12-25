import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import type { InboxRunSteps } from '@plannotator/core/inbox-run-steps';

export function stepTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

export const stepCount = (n: number): string => `${n} ${n === 1 ? 'step' : 'steps'}`;

export function useSecondClock(on: boolean): void {
  const [, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = setInterval(() => setNow(Date.now()), 1000);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      clearInterval(timer);
    };
  }, [on]);
}

export function StepList({ steps, now, id }: { steps: InboxRunSteps; now: number; id: string }) {
  const live = steps.ended_at === undefined;
  return (
    <ol className="ib-rsl-list" id={id} data-run-steps-list="">
      {steps.count > steps.steps.length && <li className="ib-rsl-more">{stepCount(steps.count - steps.steps.length)} before these</li>}
      {steps.steps.map((step, i) => {
        const current = live && i === steps.steps.length - 1 && step.end === undefined;
        return (
          <li key={step.n} data-failed={step.failed ? '' : undefined} data-current={current ? '' : undefined}>
            <span className="ib-rsl-label">{step.label}</span>
            {step.detail && <span className="ib-rsl-detail">{step.detail}</span>}
            <i>{current ? 'now' : stepTime((step.end ?? now) - step.at)}</i>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Inside an open chat panel: the panel grows up from its line, so a shrink would move every row above. While steps
 * stream in it keeps its tallest height; a press inside lets it fit again (the person folded something).
 */
export function KeepHeight({ firm = false }: { firm?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const hold = () => { el.style.minHeight = `min(${el.offsetHeight}px, var(--available-height, 80vh))`; };
    const fit = () => { el.style.minHeight = ''; };
    const observer = new ResizeObserver(hold);
    observer.observe(el);
    if (!firm) {
      el.addEventListener('pointerdown', fit);
      el.addEventListener('keydown', fit);
    }
    return () => {
      observer.disconnect();
      el.removeEventListener('pointerdown', fit);
      el.removeEventListener('keydown', fit);
      fit();
    };
  }, []);
  return <span ref={ref} hidden />;
}

function StepsPopup({ anchorHidden, setOpen, chat, children }: { chat?: boolean; anchorHidden: boolean; setOpen: (open: boolean) => void; children: ReactNode }) {
  // A chat's panel takes the focus itself, so no step in it looks chosen.
  const popup = useRef<HTMLDivElement>(null);
  // Base UI marks the anchor hidden once it is fully clipped by the message pane.
  // Returning focus then would pull the reader back to the line they scrolled past.
  useLayoutEffect(() => {
    if (anchorHidden) setOpen(false);
  }, [anchorHidden, setOpen]);
  return (
    <Popover.Popup className={chat ? 'ib-cwpop' : 'ib-rsl-pop'} aria-label="Steps" data-run-steps-pop="" ref={popup} initialFocus={chat ? popup : undefined} finalFocus={!anchorHidden}>
      {chat && <KeepHeight />}
      {children}
    </Popover.Popup>
  );
}

/**
 * Every step held, in a popover attached to the line that opened it (the owner, 2026-12-14: "Clicking it should
 * open it, and clicking it again should close it"). Drawn above the line where there is room, so nothing is added
 * below the messages and nothing needs scrolling to reach. The same line closes it, as do Escape and a click
 * outside (Base UI's Popover; focus goes back to the line). No keyboard shortcut.
 */
export function StepsPopover({ trigger, list, chat = false, open: held, onOpenChange }: {
  /** A coordinator's chat: the plain-words panel (ChatWork.tsx). */
  chat?: boolean;
  trigger: (ref: React.RefObject<HTMLButtonElement | null>, open: boolean) => ReactNode;
  list: (id: string) => ReactNode;
  /** Held by the caller, which keeps it open past the turn's end. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = held ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const listId = useId();
  const ref = useRef<HTMLButtonElement>(null);
  // Drawn inside the window's root, so its styles and theme reach it.
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(ref.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {trigger(ref, open)}
      <Popover.Portal container={portal ?? undefined}>
        <Popover.Positioner
          className={chat ? 'ib-cw-pos' : 'ib-rsl-pos'} side="top" align="start" alignOffset={chat ? -10 : 0} sideOffset={chat ? 8 : 6} collisionPadding={12}
          render={(props, { anchorHidden }) => (
            <div {...props}>
              <StepsPopup anchorHidden={anchorHidden} setOpen={setOpen} chat={chat}>{list(listId)}</StepsPopup>
            </div>
          )}
        />
      </Popover.Portal>
    </Popover.Root>
  );
}

export function RunStepsDone({ steps, name }: { steps: InboxRunSteps; name: string | null }) {
  if (steps.ended_at === undefined || steps.count === 0) return null;
  return (
    <div className="ib-rsl ib-rsl-done" data-run-steps-done="">
      <StepsPopover
        trigger={(ref) => (
          <Popover.Trigger ref={ref} className="ib-rsl-sum">
            {name ? `${name} worked for` : 'Worked for'} {stepTime(steps.ended_at! - steps.turn_at)} · {stepCount(steps.count)}
          </Popover.Trigger>
        )}
        list={(id) => <StepList steps={steps} now={steps.ended_at!} id={id} />}
      />
    </div>
  );
}
