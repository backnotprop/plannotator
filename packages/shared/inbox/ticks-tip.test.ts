/**
 * The message rail pointer's who and claim (ticks-tip.ts): due while the rail is off until shown once; the same page's
 * retry is shown it again, any other page once stamped is not.
 */
import { describe, expect, test } from "bun:test";
import { TICKS_TIP_HOLD_MS, ticksTipClaim, ticksTipDue, ticksTipSeen, type TicksTipState } from "./ticks-tip";

const AT = "2026-11-02T09:00:01.000Z";
const state = (over: Partial<TicksTipState> = {}): TicksTipState => ({ shown: false, saved: undefined, ...over });

describe("ticksTipDue", () => {
  test("while the rail is off, until shown once; never while the person has it on", () => {
    expect(ticksTipDue(state())).toBe(true);
    expect(ticksTipDue(state({ saved: { shownAt: AT } }))).toBe(false);
    expect(ticksTipDue(state({ shown: true }))).toBe(false);
    expect(ticksTipClaim(state({ shown: true }), "page-key-1", AT)).toEqual({ show: false, save: null });
  });
});

describe("ticksTipClaim", () => {
  test("the first claim shows it and stamps it with the page's key; that page's retry is shown it again without a write", () => {
    const first = ticksTipClaim(state(), "page-key-1", AT);
    expect(first).toEqual({ show: true, save: { shownAt: AT, key: "page-key-1" } });
    const stamped = state({ saved: first.save! });
    expect(ticksTipClaim(stamped, "page-key-1", AT)).toEqual({ show: true, save: null });
    // Another window, or the same one with no key: no.
    expect(ticksTipClaim(stamped, "page-key-2", AT)).toEqual({ show: false, save: null });
    expect(ticksTipClaim(stamped, null, AT)).toEqual({ show: false, save: null });
  });
});

describe("shown means seen: hold, then seen", () => {
  const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

  test("a held claim the page never confirmed (the window reloaded for an update) leaves the pointer owed", () => {
    const held = ticksTipClaim(state(), "tab-key-1", AT, "hold");
    expect(held.show).toBe(true);
    expect(held.save?.shownAt).toBeUndefined();
    // The reload: no seen ever came. Still due, and the same tab's next claim (its kept key) is shown it again.
    const after = state({ saved: held.save! });
    expect(ticksTipDue(after)).toBe(true);
    expect(ticksTipClaim(after, "tab-key-1", plus(AT, 5_000), "hold").show).toBe(true);
  });

  test("seen by the page that holds it: shown for good, for every page and key", () => {
    const held = state({ saved: ticksTipClaim(state(), "tab-key-1", AT, "hold").save! });
    const seen = ticksTipSeen(held, "tab-key-1", plus(AT, 2_500));
    expect(seen.seen).toBe(true);
    expect(seen.save?.shownAt).toBe(plus(AT, 2_500));
    const done = state({ saved: seen.save! });
    expect(ticksTipDue(done)).toBe(false);
    expect(ticksTipClaim(done, "tab-key-1", plus(AT, 60_000), "hold").show).toBe(false);
    expect(ticksTipClaim(done, "tab-key-2", plus(AT, 60_000), "hold").show).toBe(false);
    // A seen sent again (a lost answer): yes, nothing written.
    expect(ticksTipSeen(done, "tab-key-1", plus(AT, 3_000))).toEqual({ seen: true, save: null });
  });

  test("two windows: another window's claim or seen waits while the hold is live, and gets it once the hold lapsed", () => {
    const held = state({ saved: ticksTipClaim(state(), "tab-key-1", AT, "hold").save! });
    expect(ticksTipClaim(held, "tab-key-2", plus(AT, 10_000), "hold")).toEqual({ show: false, save: null });
    expect(ticksTipSeen(held, "tab-key-2", plus(AT, 10_000))).toEqual({ seen: false, save: null });
    // An older page (no step) is refused too while the hold is live.
    expect(ticksTipClaim(held, "old-page-1", plus(AT, 10_000))).toEqual({ show: false, save: null });
    // The holding tab crashed: past the hold, the other window is shown it.
    const later = plus(AT, TICKS_TIP_HOLD_MS + 1);
    expect(ticksTipClaim(held, "tab-key-2", later, "hold")).toEqual({ show: true, save: { holds: 2, heldKey: "tab-key-2", heldAt: later } });
  });

  test("left unseen again and again: the third drawing ever is the last, the same tab or not, across reloads", () => {
    const one = ticksTipClaim(state(), "tab-key-1", AT, "hold");
    expect(one.save).toEqual({ holds: 1, heldKey: "tab-key-1", heldAt: AT });
    const two = ticksTipClaim(state({ saved: one.save! }), "tab-key-1", plus(AT, 70_000), "hold");
    expect(two.save?.holds).toBe(2);
    expect(two.save?.shownAt).toBeUndefined();
    const at = plus(AT, 70_000 + TICKS_TIP_HOLD_MS + 1);
    const three = ticksTipClaim(state({ saved: two.save! }), "phone-key-2", at, "hold");
    expect(three).toEqual({ show: true, save: { holds: 3, shownAt: at, key: "phone-key-2" } });
    expect(ticksTipDue(state({ saved: three.save! }))).toBe(false);
  });

  test("renewing the hold of a card still up (`keep`) never counts as another drawing, and renews only this page's own hold", () => {
    const held = ticksTipClaim(state(), "tab-key-1", AT, "hold").save!;
    const kept = ticksTipClaim(state({ saved: held }), "tab-key-1", plus(AT, 90_000), "keep");
    expect(kept).toEqual({ show: true, save: { holds: 1, heldKey: "tab-key-1", heldAt: plus(AT, 90_000) } });
    expect(ticksTipClaim(state({ saved: held }), "tab-key-2", plus(AT, TICKS_TIP_HOLD_MS + 1), "keep")).toEqual({ show: false, save: null });
    expect(ticksTipClaim(state(), "tab-key-2", AT, "keep")).toEqual({ show: false, save: null });
  });

  test("the Sidebar tip's card held unseen in another window: no new drawing of this one (their gap has not started)", () => {
    const sidebarHeld = { holds: 1, heldKey: "side-key-9", heldAt: AT };
    expect(ticksTipClaim(state({ other: sidebarHeld }), "tab-key-1", plus(AT, 10_000), "hold")).toEqual({ show: false, save: null });
    // That hold lapsed (a closed tab): free again.
    expect(ticksTipClaim(state({ other: sidebarHeld }), "tab-key-1", plus(AT, TICKS_TIP_HOLD_MS + 1), "hold").show).toBe(true);
  });
});
