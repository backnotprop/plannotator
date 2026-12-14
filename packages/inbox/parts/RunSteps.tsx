/**
 * The rolling lines under "<agent> is working" (owner, 2026-12-14, the prototype in the "Coordinator live streaming"
 * thread): the step the agent just finished, faded; the step it is on now, with its own clock; and a detail under
 * it (its thinking's words, a result, the lines changed). A new step rolls the lines up. They move only when the
 * agent does something, so lines that stand still are themselves the news; past INBOX_RUN_QUIET_MS with no sign of
 * the agent the detail says so. Pressing them opens every step the Inbox holds; the same list opens from the line
 * left when the turn is over ("Claude Code worked for 24 min · 47 steps").
 *
 * It only draws: RunLine.tsx reads the steps (data/runSteps.ts) and passes them in.
 */
import { useEffect, useId, useState } from 'react';
import { inboxNow } from '../data/runSteps';
import { inboxRunQuiet, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';

/** "12 s", "4 min", "1 h 5 min". */
export function stepTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** "47 steps", "1 step". */
export const stepCount = (n: number): string => `${n} ${n === 1 ? 'step' : 'steps'}`;

/** A clock for the step now running: once a second while the turn is open and the window is shown. */
function useSecondClock(on: boolean): void {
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

function StepList({ steps, now, id }: { steps: InboxRunSteps; now: number; id: string }) {
  const live = steps.ended_at === undefined;
  return (
    <ol className="ib-rs-list" id={id} data-run-steps-list="">
      {steps.count > steps.steps.length && <li className="ib-rs-more">{stepCount(steps.count - steps.steps.length)} before these</li>}
      {steps.steps.map((step, i) => {
        const current = live && i === steps.steps.length - 1 && step.end === undefined;
        return (
          <li key={step.n} data-failed={step.failed ? '' : undefined} data-current={current ? '' : undefined}>
            <span className="ib-rs-label">{step.label}</span>
            {step.detail && <span className="ib-rs-detail">{step.detail}</span>}
            <i>{current ? 'now' : stepTime((step.end ?? now) - step.at)}</i>
          </li>
        );
      })}
    </ol>
  );
}

/** The reel and its open list, under a working run line. */
export function RunStepsReel({ steps }: { steps: InboxRunSteps }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  // The clock only redraws once a second; the time itself is read now, so a frame that lands between ticks is current.
  useSecondClock(steps.ended_at === undefined);
  const now = inboxNow();
  const quiet = inboxRunQuiet(steps, now);
  const shown = steps.steps.slice(-3);
  const current: InboxRunStep | undefined = steps.steps[steps.steps.length - 1];
  const detail = quiet ? `No activity for ${stepTime(now - steps.heard_at)}` : current?.detail;
  if (!current) return null;
  return (
    <div className="ib-rs" data-run-steps="" data-quiet={quiet ? '' : undefined}>
      {!open && (
        <button type="button" className="ib-rs-reel" aria-expanded={false} aria-controls={listId} aria-label={`${current.label}. Show every step`} onClick={() => setOpen(true)} data-run-steps-reel="">
          {shown.map((step, i) => {
            const place = i - (shown.length - 1) + 1; // the newest is 1, the one before 0, the one before that -1 (leaving)
            const running = step === current && step.end === undefined;
            return (
              <span key={step.n} className="ib-rs-row" data-s={place} data-failed={step.failed ? '' : undefined}>
                <span className="ib-rs-label">{step.label}</span>
                {place >= 0 && <i>{stepTime((running ? now : (step.end ?? now)) - step.at)}</i>}
              </span>
            );
          })}
          {detail && (
            <span key={`d${current.n}${quiet ? 'q' : ''}`} className="ib-rs-row ib-rs-dt" data-s={2}>
              <span className="ib-rs-label">{detail}</span>
            </span>
          )}
        </button>
      )}
      {open && (
        <>
          <StepList steps={steps} now={now} id={listId} />
          <button type="button" className="ib-rs-close" aria-expanded={true} aria-controls={listId} onClick={() => setOpen(false)} data-run-steps-close="">
            Close steps
          </button>
        </>
      )}
    </div>
  );
}

/** The line left under the thread once the turn is over: "Claude Code worked for 24 min · 47 steps", and its steps. */
export function RunStepsDone({ steps, name }: { steps: InboxRunSteps; name: string }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (steps.ended_at === undefined || steps.count === 0) return null;
  return (
    <div className="ib-rs ib-rs-done" data-run-steps-done="">
      <button type="button" className="ib-rs-sum" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((was) => !was)}>
        {name} worked for {stepTime(steps.ended_at - steps.turn_at)} · {stepCount(steps.count)}
      </button>
      {open && <StepList steps={steps} now={steps.ended_at} id={listId} />}
    </div>
  );
}
