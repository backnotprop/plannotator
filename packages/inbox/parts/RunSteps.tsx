import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { inboxNow } from '../data/runSteps';
import type { InboxRunStep, InboxRunSteps } from '@plannotator/core/inbox-run-steps';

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
    setNow(Date.now());
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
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

function StepsPopup({ anchorHidden, setOpen, children }: { anchorHidden: boolean; setOpen: (open: boolean) => void; children: ReactNode }) {
  // Base UI marks the anchor hidden once it is fully clipped by the message pane.
  // Returning focus then would pull the reader back to the line they scrolled past.
  useLayoutEffect(() => {
    if (anchorHidden) setOpen(false);
  }, [anchorHidden, setOpen]);
  return (
    <Popover.Popup className="ib-rsl-pop" aria-label="Steps" data-run-steps-pop="" finalFocus={!anchorHidden}>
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
function StepsPopover({ trigger, list }: {
  trigger: (ref: React.RefObject<HTMLButtonElement | null>, open: boolean) => ReactNode;
  list: (id: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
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
          className="ib-rsl-pos" side="top" align="start" sideOffset={6} collisionPadding={12}
          render={(props, { anchorHidden }) => (
            <div {...props}>
              <StepsPopup anchorHidden={anchorHidden} setOpen={setOpen}>{list(listId)}</StepsPopup>
            </div>
          )}
        />
      </Popover.Portal>
    </Popover.Root>
  );
}

/** `machine`: the linked machine that keeps these steps (its clock times them); null for this Inbox's own. */
export function RunStepsReel({ steps, machine = null }: { steps: InboxRunSteps; machine?: string | null }) {
  // The clock only redraws once a second; the time itself is read now, so a frame that lands between ticks is current.
  useSecondClock(steps.ended_at === undefined);
  const now = inboxNow(machine);
  const current: InboxRunStep | undefined = steps.steps[steps.steps.length - 1];
  const detail = current?.detail;
  if (!current) return null;
  // The newest line is at the bottom, where the eye lands: the step now, or its detail under it. Older steps roll up
  // and fade above it; the fourth one up has left (kept a moment, unseen, so it rolls away instead of vanishing).
  const shown = steps.steps.slice(-4);
  const below = detail ? 1 : 0;
  const lines = Math.min(3, shown.length + below);
  return (
    <div className="ib-rsl" data-run-steps="">
      <StepsPopover
        trigger={(ref, open) => (
          <Popover.Trigger ref={ref} className="ib-rsl-reel" data-lines={lines} aria-label={`${current.label}. ${open ? 'Hide' : 'Show'} every step`} data-run-steps-reel="">
            {shown.map((step, i) => {
              const place = i - (shown.length - 1) + 1; // the newest is 1, the one before 0, then -1, -2
              const up = shown.length - 1 - i + below; // rows above the bottom one
              const running = step === current && step.end === undefined;
              return (
                <span key={step.n} className="ib-rsl-row" data-s={place} data-y={Math.min(up, 3)} data-failed={step.failed ? '' : undefined}>
                  <span className="ib-rsl-label">{step.label}</span>
                  {up < 3 && <i>{stepTime((running ? now : (step.end ?? now)) - step.at)}</i>}
                </span>
              );
            })}
            {detail && (
              <span key={`d${current.n}`} className="ib-rsl-row ib-rsl-dt" data-s={2} data-y={0}>
                <span className="ib-rsl-label">{detail}</span>
              </span>
            )}
          </Popover.Trigger>
        )}
        list={(id) => <StepList steps={steps} now={now} id={id} />}
      />
    </div>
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
