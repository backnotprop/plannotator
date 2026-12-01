/**
 * The message rail tip's who and claim (ticks-tip.ts): due a day after first use until shown once, never for someone
 * who hid the rail; the same page's retry is shown it again, any other page once stamped is not.
 */
import { describe, expect, test } from "bun:test";
import { TICKS_TIP_HOLD_MS, ticksTipClaim, ticksTipDue, ticksTipOnHide, ticksTipSeen, type TicksTipState } from "./ticks-tip";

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

  test("a rail hidden before the tip ever showed, then shown again, never brings the tip", () => {
    // Hidden on the first day, before it was due: the mark is kept, and only it (no shownAt, which starts the gap).
    const mark = ticksTipOnHide(undefined, SAME_DAY);
    expect(mark).toEqual({ hiddenAt: SAME_DAY });
    expect(mark?.shownAt).toBeUndefined();
    // The rail is back (hidden: false) a day later: still not due, and the claim says no.
    expect(ticksTipDue(state({ saved: mark! }), DAY_LATER)).toBe(false);
    expect(ticksTipClaim(state({ saved: mark! }), "page-key-1", DAY_LATER)).toEqual({ show: false, save: null });
    // Hiding again, or hiding after the tip showed: nothing more to write.
    expect(ticksTipOnHide(mark!, DAY_LATER)).toBeNull();
    expect(ticksTipOnHide({ shownAt: DAY_LATER, key: "page-key-1" }, DAY_LATER)).toBeNull();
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

describe("shown means seen: hold, then seen", () => {
  const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

  test("a held claim the page never confirmed (the window reloaded for an update) leaves the tip owed", () => {
    const held = ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold");
    expect(held.show).toBe(true);
    expect(held.save?.shownAt).toBeUndefined();
    // The reload: no seen ever came. Still due, and the same tab's next claim (its kept key) is shown it again.
    const after = state({ saved: held.save! });
    expect(ticksTipDue(after, plus(DAY_LATER, 5_000))).toBe(true);
    expect(ticksTipClaim(after, "tab-key-1", plus(DAY_LATER, 5_000), "hold").show).toBe(true);
  });

  test("seen by the page that holds it: shown for good, for every page and key", () => {
    const held = state({ saved: ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save! });
    const seen = ticksTipSeen(held, "tab-key-1", plus(DAY_LATER, 2_500));
    expect(seen.seen).toBe(true);
    expect(seen.save?.shownAt).toBe(plus(DAY_LATER, 2_500));
    const done = state({ saved: seen.save! });
    expect(ticksTipDue(done, plus(DAY_LATER, 60_000))).toBe(false);
    expect(ticksTipClaim(done, "tab-key-1", plus(DAY_LATER, 60_000), "hold").show).toBe(false);
    expect(ticksTipClaim(done, "tab-key-2", plus(DAY_LATER, 60_000), "hold").show).toBe(false);
    // A seen sent again (a lost answer): yes, nothing written.
    expect(ticksTipSeen(done, "tab-key-1", plus(DAY_LATER, 3_000))).toEqual({ seen: true, save: null });
  });

  test("two windows: another window's claim or seen waits while the hold is live, and gets it once the hold lapsed", () => {
    const held = state({ saved: ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save! });
    expect(ticksTipClaim(held, "tab-key-2", plus(DAY_LATER, 10_000), "hold")).toEqual({ show: false, save: null });
    expect(ticksTipSeen(held, "tab-key-2", plus(DAY_LATER, 10_000))).toEqual({ seen: false, save: null });
    // An older page (no step) is refused too while the hold is live.
    expect(ticksTipClaim(held, "old-page-1", plus(DAY_LATER, 10_000))).toEqual({ show: false, save: null });
    // The holding tab crashed: past the hold, the other window is shown it.
    const later = plus(DAY_LATER, TICKS_TIP_HOLD_MS + 1);
    expect(ticksTipClaim(held, "tab-key-2", later, "hold")).toEqual({ show: true, save: { holds: 2, heldKey: "tab-key-2", heldAt: later } });
  });

  test("left unseen again and again: the third drawing ever is the last, the same tab or not, across reloads", () => {
    const one = ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold");
    expect(one.save).toEqual({ holds: 1, heldKey: "tab-key-1", heldAt: DAY_LATER });
    // The same tab (its kept key) draws it again on another thread or after a reload: a second drawing.
    const two = ticksTipClaim(state({ saved: one.save! }), "tab-key-1", plus(DAY_LATER, 70_000), "hold");
    expect(two.save?.holds).toBe(2);
    expect(two.save?.shownAt).toBeUndefined();
    // Another device, once the hold lapsed: the third, shown and final at its claim.
    const at = plus(DAY_LATER, 70_000 + TICKS_TIP_HOLD_MS + 1);
    const three = ticksTipClaim(state({ saved: two.save! }), "phone-key-2", at, "hold");
    expect(three).toEqual({ show: true, save: { holds: 3, shownAt: at, key: "phone-key-2" } });
    const done = state({ saved: three.save! });
    expect(ticksTipDue(done, plus(at, 1_000))).toBe(false);
    expect(ticksTipClaim(done, "tab-key-1", plus(at, TICKS_TIP_HOLD_MS + 1), "hold").show).toBe(false);
    // The third card itself stays up (its hold renewed on the person's return) and its seen writes nothing.
    expect(ticksTipClaim(done, "phone-key-2", plus(at, 5_000), "keep")).toEqual({ show: true, save: null });
    expect(ticksTipSeen(done, "phone-key-2", plus(at, 2_000))).toEqual({ seen: true, save: null });
  });

  test("renewing the hold of a card still up (`keep`) never counts as another drawing", () => {
    const held = ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save!;
    const kept = ticksTipClaim(state({ saved: held }), "tab-key-1", plus(DAY_LATER, 90_000), "keep");
    expect(kept).toEqual({ show: true, save: { holds: 1, heldKey: "tab-key-1", heldAt: plus(DAY_LATER, 90_000) } });
    // Another window's live hold refuses it.
    expect(ticksTipClaim(state({ saved: held }), "tab-key-2", plus(DAY_LATER, 10_000), "keep")).toEqual({ show: false, save: null });
  });

  test("`keep` renews only this page's own hold: never one it never took, even once that hold lapsed, nor with no hold at all", () => {
    const held = ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save!;
    expect(ticksTipClaim(state({ saved: held }), "tab-key-2", plus(DAY_LATER, TICKS_TIP_HOLD_MS + 1), "keep")).toEqual({ show: false, save: null });
    expect(ticksTipClaim(state(), "tab-key-2", DAY_LATER, "keep")).toEqual({ show: false, save: null });
  });

  test("the Sidebar tip's card held unseen in another window: no new drawing of this one (their gap has not started)", () => {
    const sidebarHeld = { holds: 1, heldKey: "side-key-9", heldAt: DAY_LATER };
    expect(ticksTipClaim(state({ other: sidebarHeld }), "tab-key-1", plus(DAY_LATER, 10_000), "hold")).toEqual({ show: false, save: null });
    expect(ticksTipClaim(state({ other: sidebarHeld }), "old-page-1", plus(DAY_LATER, 10_000))).toEqual({ show: false, save: null });
    // That hold lapsed (a closed tab): free again.
    expect(ticksTipClaim(state({ other: sidebarHeld }), "tab-key-1", plus(DAY_LATER, TICKS_TIP_HOLD_MS + 1), "hold").show).toBe(true);
  });

  test("a clock stepped back never stretches another window's hold", () => {
    const held = state({ saved: ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save! });
    // The server's clock stepped back an hour: the hold reads as lapsed, not as live for an hour and two minutes.
    const back = plus(DAY_LATER, -60 * 60 * 1000);
    expect(ticksTipClaim({ ...held, firstUseAt: "2026-10-01T09:00:00.000Z" }, "tab-key-2", back, "hold").show).toBe(true);
    expect(ticksTipSeen(held, "tab-key-2", back).seen).toBe(true);
  });

  test("an older page that sends no step keeps today's rule: stamped as shown at its claim", () => {
    expect(ticksTipClaim(state(), "old-page-1", DAY_LATER)).toEqual({ show: true, save: { shownAt: DAY_LATER, key: "old-page-1" } });
  });

  test("a rail hidden while the card waited unseen: final, the seen writes nothing", () => {
    const held = ticksTipClaim(state(), "tab-key-1", DAY_LATER, "hold").save!;
    const hid = ticksTipOnHide(held, plus(DAY_LATER, 1_000))!;
    expect(ticksTipDue(state({ saved: hid }), plus(DAY_LATER, 2_000))).toBe(false);
    expect(ticksTipSeen(state({ saved: hid }), "tab-key-1", plus(DAY_LATER, 2_000))).toEqual({ seen: false, save: null });
  });
});
