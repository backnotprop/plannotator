/**
 * The Sidebar tip's rule on the Inbox (sidebar-tip.ts), with no Inbox. What regresses: it shown to someone who already customized the sidebar (also after they set it back to the default); it shown
 * on the person's first day; a second window or the phone shown it after the stamp; the claiming page's retry after a
 * lost answer losing it, or writing again.
 */
import { describe, expect, test } from "bun:test";
import { SEEN_TIP_HOLD_MS } from "./seen-tip";
import { sidebarTipClaim, sidebarTipDue, sidebarTipSeen, type SidebarTipState } from "./sidebar-tip";

const AT = "2026-11-09T10:00:00.000Z";
const TWO_DAYS_BEFORE = "2026-11-07T10:00:00.000Z";
const fresh: SidebarTipState = { customized: false, firstUseAt: TWO_DAYS_BEFORE, tenure: true, saved: undefined };

describe("sidebarTipDue", () => {
  test("a day or more after first use, the sidebar never customized, never shown", () => {
    expect(sidebarTipDue(fresh, AT)).toBe(true);
    expect(sidebarTipDue({ ...fresh, firstUseAt: "2026-11-08T10:00:00.000Z" }, AT)).toBe(true);
  });
  test("never once the sidebar was customized, never once shown", () => {
    expect(sidebarTipDue({ ...fresh, customized: true }, AT)).toBe(false);
    expect(sidebarTipDue({ ...fresh, saved: { shownAt: AT } }, AT)).toBe(false);
    // A key alone (no stamp) is not a show.
    expect(sidebarTipDue({ ...fresh, saved: { key: "page-key-1" } }, AT)).toBe(true);
  });
  test("never on the first day, nor before first use is known; a dev build keeps no first use and asks for none", () => {
    expect(sidebarTipDue({ ...fresh, firstUseAt: "2026-11-08T10:00:01.000Z" }, AT)).toBe(false);
    expect(sidebarTipDue({ ...fresh, firstUseAt: null }, AT)).toBe(false);
    expect(sidebarTipDue({ ...fresh, firstUseAt: "not a time" }, AT)).toBe(false);
    expect(sidebarTipDue({ ...fresh, firstUseAt: null, tenure: false }, AT)).toBe(true);
  });
});

describe("sidebarTipClaim", () => {
  test("the first claim shows it and stamps it with the page's key", () => {
    expect(sidebarTipClaim(fresh, "page-key-1", AT)).toEqual({ show: true, save: { shownAt: AT, key: "page-key-1" } });
    expect(sidebarTipClaim(fresh, null, AT)).toEqual({ show: true, save: { shownAt: AT } });
  });
  test("once stamped: the same key is shown it again with no write; any other claim gets no", () => {
    const stamped: SidebarTipState = { ...fresh, saved: { shownAt: AT, key: "page-key-1" } };
    expect(sidebarTipClaim(stamped, "page-key-1", "2026-11-09T10:00:02.000Z")).toEqual({ show: true, save: null });
    expect(sidebarTipClaim(stamped, "phone-key-2", AT)).toEqual({ show: false, save: null });
    expect(sidebarTipClaim(stamped, null, AT)).toEqual({ show: false, save: null });
  });
  test("customized between the settings read and the claim: no show and no stamp, for the retry too", () => {
    expect(sidebarTipClaim({ ...fresh, customized: true }, "page-key-1", AT)).toEqual({ show: false, save: null });
    expect(sidebarTipClaim({ ...fresh, customized: true, saved: { shownAt: AT, key: "page-key-1" } }, "page-key-1", AT)).toEqual({ show: false, save: null });
  });
  test("a first-day claim is refused unstamped", () => {
    expect(sidebarTipClaim({ ...fresh, firstUseAt: AT }, "page-key-1", AT)).toEqual({ show: false, save: null });
  });
});

describe("shown means seen: hold, then seen", () => {
  const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
  const withSaved = (saved: SidebarTipState["saved"]): SidebarTipState => ({ ...fresh, saved });

  test("a held claim never seen (the window reloaded, the sidebar closed) leaves it owed; the same tab is shown it again", () => {
    const held = sidebarTipClaim(fresh, "tab-key-1", AT, "hold");
    expect(held).toEqual({ show: true, save: { holds: 1, heldKey: "tab-key-1", heldAt: AT } });
    expect(sidebarTipDue(withSaved(held.save!), plus(AT, 5_000))).toBe(true);
    expect(sidebarTipClaim(withSaved(held.save!), "tab-key-1", plus(AT, 5_000), "hold").show).toBe(true);
  });

  test("seen by the holding page: shown for good; a seen sent again writes nothing", () => {
    const held = withSaved(sidebarTipClaim(fresh, "tab-key-1", AT, "hold").save!);
    const seen = sidebarTipSeen(held, "tab-key-1", plus(AT, 2_500));
    expect(seen).toEqual({ seen: true, save: { holds: 1, shownAt: plus(AT, 2_500), key: "tab-key-1" } });
    const done = withSaved(seen.save!);
    expect(sidebarTipDue(done, plus(AT, 60_000))).toBe(false);
    expect(sidebarTipClaim(done, "tab-key-1", plus(AT, 60_000), "hold").show).toBe(false);
    expect(sidebarTipSeen(done, "tab-key-1", plus(AT, 3_000))).toEqual({ seen: true, save: null });
  });

  test("one window at a time: another window waits while the hold is live; a clock stepped back reads it as lapsed", () => {
    const held = withSaved(sidebarTipClaim(fresh, "tab-key-1", AT, "hold").save!);
    expect(sidebarTipClaim(held, "tab-key-2", plus(AT, 10_000), "hold")).toEqual({ show: false, save: null });
    expect(sidebarTipSeen(held, "tab-key-2", plus(AT, 10_000))).toEqual({ seen: false, save: null });
    expect(sidebarTipClaim(held, "old-page-1", plus(AT, 10_000))).toEqual({ show: false, save: null });
    expect(sidebarTipClaim(held, "tab-key-2", plus(AT, SEEN_TIP_HOLD_MS + 1), "hold").show).toBe(true);
    expect(sidebarTipClaim(held, "tab-key-2", plus(AT, -60 * 60 * 1000), "hold").show).toBe(true);
  });

  test("the message rail tip's card held unseen in another window: no new drawing of this one, until that hold lapses", () => {
    const railHeld = { holds: 1, heldKey: "rail-key-9", heldAt: AT };
    expect(sidebarTipClaim({ ...fresh, other: railHeld }, "tab-key-1", plus(AT, 10_000), "hold")).toEqual({ show: false, save: null });
    expect(sidebarTipClaim({ ...fresh, other: railHeld }, "tab-key-1", plus(AT, SEEN_TIP_HOLD_MS + 1), "hold").show).toBe(true);
  });

  test("left unseen three times: the third drawing is final at its claim", () => {
    let saved = sidebarTipClaim(fresh, "tab-key-1", AT, "hold").save!;
    saved = sidebarTipClaim(withSaved(saved), "tab-key-1", plus(AT, 60_000), "hold").save!;
    expect(saved.shownAt).toBeUndefined();
    const at = plus(AT, 120_000);
    const third = sidebarTipClaim(withSaved(saved), "tab-key-1", at, "hold");
    expect(third).toEqual({ show: true, save: { holds: 3, shownAt: at, key: "tab-key-1" } });
    expect(sidebarTipDue(withSaved(third.save!), plus(at, 1_000))).toBe(false);
  });

  test("an older page that sends no step keeps today's rule: stamped at its claim", () => {
    expect(sidebarTipClaim(fresh, "old-page-1", AT)).toEqual({ show: true, save: { shownAt: AT, key: "old-page-1" } });
  });
});
