/**
 * The message rail tip's who and claim (ticks-tip.ts): due a day after first use until shown once, never for someone
 * who hid the rail; the same page's retry is shown it again, any other page once stamped is not.
 */
import { describe, expect, test } from "bun:test";
import { ticksTipClaim, ticksTipDue, type TicksTipState } from "./ticks-tip";

const FIRST = "2026-11-01T09:00:00.000Z";
const DAY_LATER = "2026-11-02T09:00:01.000Z";
const SAME_DAY = "2026-11-01T20:00:00.000Z";
const state = (over: Partial<TicksTipState> = {}): TicksTipState => ({ hidden: false, firstUseAt: FIRST, tenure: true, saved: undefined, ...over });

describe("ticksTipDue", () => {
  test("a day after first use, never on the first day, and only once", () => {
    expect(ticksTipDue(state(), SAME_DAY)).toBe(false);
    expect(ticksTipDue(state(), DAY_LATER)).toBe(true);
    expect(ticksTipDue(state({ saved: { shownAt: DAY_LATER } }), DAY_LATER)).toBe(false);
    // First use not known yet (an empty store): not due, as the other tips.
    expect(ticksTipDue(state({ firstUseAt: null }), DAY_LATER)).toBe(false);
    // A dev build keeps no first use: no tenure.
    expect(ticksTipDue(state({ firstUseAt: null, tenure: false }), SAME_DAY)).toBe(true);
  });

  test("never for someone who already hid the rail", () => {
    expect(ticksTipDue(state({ hidden: true }), DAY_LATER)).toBe(false);
    expect(ticksTipClaim(state({ hidden: true }), "page-key-1", DAY_LATER)).toEqual({ show: false, save: null });
  });
});

describe("ticksTipClaim", () => {
  test("the first claim shows it and stamps it with the page's key; that page's retry is shown it again without a write", () => {
    const first = ticksTipClaim(state(), "page-key-1", DAY_LATER);
    expect(first).toEqual({ show: true, save: { shownAt: DAY_LATER, key: "page-key-1" } });
    const stamped = state({ saved: first.save! });
    expect(ticksTipClaim(stamped, "page-key-1", DAY_LATER)).toEqual({ show: true, save: null });
    // Another window, or the same one with no key: no.
    expect(ticksTipClaim(stamped, "page-key-2", DAY_LATER)).toEqual({ show: false, save: null });
    expect(ticksTipClaim(stamped, null, DAY_LATER)).toEqual({ show: false, save: null });
  });

  test("not due: nothing shown, nothing written", () => {
    expect(ticksTipClaim(state(), "page-key-1", SAME_DAY)).toEqual({ show: false, save: null });
  });
});
