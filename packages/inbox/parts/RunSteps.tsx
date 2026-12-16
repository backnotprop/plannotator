import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Icon } from '../icons';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { latestRunStep, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';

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

function Action({ step, current, now, reading }: { step: InboxRunStep; current: boolean; now: number; reading: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState<string>();
  const open = current || expanded;
  // When the reader is part way through a long reply, keep it unfolded as it moves into history.
  useLayoutEffect(() => {
    if (current && reading) setExpanded(true);
  }, [current, reading]);
  const title = step.description || step.label;
  const body = step.body || step.detail;
  const time = new Date(step.at).toLocaleTimeString();
  const duration = stepTime((step.end ?? now) - step.at);
  const heading = <>
    <span className="ib-rsl-label" dir="auto">{title}</span>
    {!current && body && <Icon name={open ? 'chevD' : 'chevR'} size={12} />}
    <i title={time}>{current ? `Since ${time}` : duration}</i>
  </>;
  return (
    <li data-failed={step.failed ? '' : undefined} data-current={current ? '' : undefined}>
      {current || !body ? <div className="ib-rsl-head">{heading}</div> : (
        <button type="button" className="ib-rsl-head" aria-expanded={open} onClick={() => setExpanded(!expanded)}>
          {heading}
        </button>
      )}
      {open && body && <div className="ib-rsl-content" data-command={step.description ? '' : undefined}>
        <div className="ib-rsl-detail" dir="auto">{body}</div>
        <button type="button" aria-label={copied === body ? 'Copied' : 'Copy step'}
          onClick={async () => setCopied(await copyTextToClipboard(body) ? body : undefined)}>
          <Icon name={copied === body ? 'check' : 'copy'} size={14} />
        </button>
      </div>}
      {open && step.description && step.detail && <div className="ib-rsl-result">{step.detail}</div>}
    </li>
  );
}

export function StepList({ steps, now, id }: { steps: InboxRunSteps; now: number; id: string }) {
  const latest = latestRunStep(steps.steps);
  const current = steps.ended_at === undefined && latest?.end === undefined ? latest : null;
  const rows = steps.steps.slice().reverse().filter(step => step !== current);
  if (current) rows.unshift(current);
  const list = useRef<HTMLOListElement>(null);
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  const [reading, setReading] = useState(false);
  const remember = () => {
    const el = list.current!;
    const row = el.scrollTop > 1 && Array.from(el.querySelectorAll('li')).find(child => child.offsetTop + child.clientHeight > el.scrollTop);
    anchor.current = row ? { row, top: row.offsetTop - el.scrollTop } : null;
    setReading(!!row);
  };
  useLayoutEffect(() => {
    const el = list.current!;
    const saved = anchor.current;
    if (saved && el.contains(saved.row)) el.scrollTop = saved.row.offsetTop - saved.top;
    else if (!saved) el.scrollTop = 0;
  }, [steps]);
  return (
    <ol ref={list} onScroll={remember} className="ib-rsl-list" id={id} data-run-steps-list="">
      {rows.map(step => <Action key={step.n} step={step} current={step === current} now={now} reading={reading} />)}
      {steps.count > steps.steps.length && <li className="ib-rsl-more">{stepCount(steps.count - steps.steps.length)} before these</li>}
    </ol>
  );
}

function StepsPopup({ anchorHidden, setOpen, chat, children }: { chat?: boolean; anchorHidden: boolean; setOpen: (open: boolean) => void; children: ReactNode }) {
  // Focus the popup itself. The first button may be several screens below the current step.
  const popup = useRef<HTMLDivElement>(null);
  // Base UI marks the anchor hidden once it is fully clipped by the message pane.
  // Returning focus then would pull the reader back to the line they scrolled past.
  useLayoutEffect(() => {
    if (anchorHidden) setOpen(false);
  }, [anchorHidden, setOpen]);
  return (
    <Popover.Popup className={chat ? 'ib-cw' : 'ib-rsl-pop'} aria-label="Steps" data-run-steps-pop="" ref={popup} initialFocus={popup} finalFocus={!anchorHidden}>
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
export function StepsPopover({ trigger, list, chat = false }: {
  /** A coordinator's chat: the plain-words panel (ChatWork.tsx). */
  chat?: boolean;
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
