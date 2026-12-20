/**
 * Settings → General → When an agent sends you something → "Put new messages straight into the list" (the owner,
 * 2026-12-09; config.json `inboxStraightIn`, off by default; data/actions/straightIn.ts). One ordinary switch row, the
 * Mark read warning's look, under it.
 */
import { useEffect, useState } from 'react';
import { saveStraightIn } from '../data/actions/straightIn';
import { Switch } from './SoundRow';

/** The switch's words. */
export const STRAIGHT_IN_LABEL = 'Put new messages straight into the list';
export const STRAIGHT_IN_DESC = 'Off: they wait behind Show, so the list doesn’t move while you read.';

/**
 * The switch shows the person's choice until the answer lands; a save that fails puts it back and says so (the split
 * view switch's rule, data/actions/settings.ts `useSplitViewSwitch`).
 */
export function useStraightInSwitch(saved: boolean): { on: boolean; failed: boolean; toggle: () => void } {
  const [asked, setAsked] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => setAsked(null), [saved]);
  const on = asked ?? saved;
  const toggle = () => {
    const next = !on;
    setAsked(next);
    setFailed(false);
    saveStraightIn(next).catch(() => {
      setAsked(null);
      setFailed(true);
    });
  };
  return { on, failed, toggle };
}

export function StraightInRow({ saved }: { saved: boolean }) {
  const { on, failed, toggle } = useStraightInSwitch(saved);
  return (
    <div className="ib-prow" data-settings-straight-in={on ? 'on' : 'off'}>
      <span className="ib-txt">
        <span className="ib-l" id="ib-straight-in-label">
          {STRAIGHT_IN_LABEL}
        </span>
        <span className="ib-desc" aria-live="polite">
          {failed ? 'Not saved. Try again.' : STRAIGHT_IN_DESC}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={on} labelledBy="ib-straight-in-label" onClick={toggle} />
      </span>
    </div>
  );
}
