import { useId } from 'react';
import { BEHIND_WORDS } from './behindWords';

/**
 * "Nudge on its own" (owner-approved 2026-11-30, design M1's switch, the owner's words for its line): a real switch at
 * the left of Fallen behind's foot, its label beside it and the one line under the label as its description. Flipping
 * it starts at once; there is no "are you sure".
 */
export function BehindAutoSwitch({ on, busy, onFlip }: { on: boolean; busy: boolean; onFlip: () => void }) {
  const id = useId();
  return (
    <div className="ib-fb-auto" data-fb-auto={on ? 'on' : 'off'}>
      <button
        type="button"
        role="switch"
        id={`${id}-sw`}
        className="ib-sw"
        aria-checked={on}
        aria-labelledby={`${id}-l`}
        aria-describedby={`${id}-d`}
        aria-busy={busy || undefined}
        onClick={() => !busy && onFlip()}
      />
      <span className="ib-fb-auto-t">
        <label id={`${id}-l`} htmlFor={`${id}-sw`} className="ib-fb-auto-l">
          {BEHIND_WORDS.autoLabel}
        </label>
        <span id={`${id}-d`} className="ib-fb-auto-d">
          {BEHIND_WORDS.autoLine}
        </span>
      </span>
    </div>
  );
}
