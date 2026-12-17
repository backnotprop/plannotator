/**
 * The "straight into the list" tip (the owner, 2026-12-09: "next time it appears, we could have like a little driver.js
 * thing that says, hey, if you just want new messages to go into the list, turn on this setting. Otherwise ignored."):
 * the next time the "N new · Show" line appears while Settings' "Put new messages straight into the list" is off, a
 * small card hangs from the line, its caret at Show, with Turn on and Not now. The Inbox's one-time tips are what it
 * is (packages/shared/inbox/held-tip.ts, settings `reveal.held_tip`, the claim `POST /api/inbox/reveal`
 * `id: "held_tip"`): outside the line of one-time dialogs, keeping its gap both ways, once for the person.
 *
 *  - Due (the Inbox says so a day after first use, outside a dialog's gap, while the setting is off) and nothing else
 *    up (the Group tip's `busy`: another one-time dialog or tip, a menu or dialog open, something typed, the list
 *    covered or the page hidden), the line's appearance claims it after HELD_TIP_TIMES.afterMs; the claim stamps it.
 *  - Turn on saves the setting and does what Show does, so the held rows come in and the line goes (a failed save
 *    leaves the tip up). Not now closes it. The line going (Show, another list) takes it too. Every way out of a
 *    tip drawn is final: the claim stamped it. A claim whose answer could not be drawn is asked again (`spent`).
 *  - It never takes focus and covers only its own box; Tab reaches its buttons after the line's. Phones get it too:
 *    the line is the same there, and the card fits the list's width.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { claimRevealOnce } from '../reveal';
import { newUuid } from '../uuid';
import { saveStraightIn } from '../data/actions/straightIn';
import type { SettingsModel } from '../api';

/** The switch the tip offers, for App's list reads (one import there: App.tsx is at its size ceiling). */
export { straightInRead } from '../data/actions/straightIn';

export const HELD_TIP_WORDS = {
  text: 'Want new messages to just appear in the list?',
  turnOn: 'Turn on',
  notNow: 'Not now',
} as const;

/** ms. A test shrinks it (and puts it back). */
export const HELD_TIP_TIMES = {
  /** The line has been up this long before the tip is claimed: it lands after the line, not with it. */
  afterMs: 400,
};

/** The Inbox has the tip for this page. */
export function heldTipDue(settings: Pick<SettingsModel, 'reveal'> | null | undefined): boolean {
  return !!settings && settings.reveal?.held_tip === true;
}

/** What App hands the list's line (InboxList → HeldNoticeLine): absent, no tip. */
export interface HeldTipHost {
  /** The Inbox has it for this page, and nothing of this load rules it out (the tour, the first-run screen). */
  due: boolean;
  /** Something else is up (the Group tip's rule, bandTip.ts `useBandTipHost`). */
  busy: () => boolean;
  /** Spends the claim: true when the tip may show. */
  claim: () => Promise<boolean>;
  /** Turns the setting on (Turn on). */
  turnOn: () => Promise<unknown>;
}

/**
 * This page has shown it: never again on this load (the Inbox gives it once per person). Spent only once drawn: an
 * answer that lands while something else is up, or after its line went, leaves it for the line's next appearance, and
 * the claim then (the same `key`) is shown it again by the Inbox. `claiming`: one claim at a time.
 */
let spent = false;
let key: string | null = null;
let claiming: Promise<boolean> | null = null;

/** Tests: a fresh page. */
export function resetHeldTipForTests(): void {
  spent = false;
  key = null;
  claiming = null;
}

/** App's host: one per page, `busy` read as App last drew it. */
export function useHeldTipHost(due: boolean, busy: () => boolean): HeldTipHost {
  const latestBusy = useRef(busy);
  latestBusy.current = busy;
  return useMemo(
    () => ({
      due,
      busy: () => latestBusy.current(),
      claim: async () => {
        key ??= newUuid();
        return (await claimRevealOnce('held_tip', key)).show;
      },
      turnOn: () => saveStraightIn(true),
    }),
    [due],
  );
}

/** The list's notice with the tip's host on it (one object per change of either, so the list is not drawn again for nothing). */
export function useNoticeWithHeldTip<N extends object>(notice: N | null, host: HeldTipHost): (N & { tip: HeldTipHost }) | null {
  return useMemo(() => (notice ? { ...notice, tip: host } : null), [notice, host]);
}

/** The card, drawn inside the line's sticky box while the line is (HeldNoticeLine.tsx). `onShow`: the line's Show. */
export function HeldTip({ host, onShow }: { host: HeldTipHost; onShow: () => void }) {
  const [open, setOpen] = useState(false);
  const latest = useRef({ host, onShow });
  latest.current = { host, onShow };
  const live = useRef(false);
  const saving = useRef(false);
  useEffect(() => {
    live.current = true;
    if (!host.due || spent) return () => void (live.current = false);
    const timer = setTimeout(() => {
      if (spent || latest.current.host.busy()) return;
      claiming ??= latest.current.host.claim().finally(() => (claiming = null));
      claiming.then(
        (show) => {
          if (!show || spent || !live.current || latest.current.host.busy()) return;
          spent = true;
          setOpen(true);
        },
        () => {},
      );
    }, HELD_TIP_TIMES.afterMs);
    return () => {
      live.current = false;
      clearTimeout(timer);
    };
  }, [host.due]);
  if (!open) return null;
  // Turn on: once the setting is saved, the tip goes and Show brings the held rows in. A save that fails leaves the
  // tip up, so the person can press it again.
  const turnOn = () => {
    if (saving.current) return;
    saving.current = true;
    latest.current.host.turnOn().then(
      () => {
        saving.current = false;
        if (!live.current) return;
        setOpen(false);
        latest.current.onShow();
      },
      () => void (saving.current = false),
    );
  };
  return (
    <div className="ib-held-tip" role="group" aria-labelledby="ib-held-tip-text" data-held-tip="">
      <p id="ib-held-tip-text">{HELD_TIP_WORDS.text}</p>
      <span className="ib-held-tip-acts">
        <button type="button" className="ib-btn ib-ghost" data-held-tip-not-now="" onClick={() => setOpen(false)}>
          {HELD_TIP_WORDS.notNow}
        </button>
        <button type="button" className="ib-btn ib-ghost" data-held-tip-turn-on="" onClick={turnOn}>
          {HELD_TIP_WORDS.turnOn}
        </button>
      </span>
    </div>
  );
}
