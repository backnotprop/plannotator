import { describe, expect, test } from "bun:test";
import { refreshTipClaim, refreshTipDue, refreshTipSeen, refreshTipUsed, type RefreshTipState } from "./refresh-tip";
import { SEEN_TIP_HOLD_MS } from "./seen-tip";

const AT = "2026-12-19T10:00:00.000Z";
const plus = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();
const fresh: RefreshTipState = { firstUseAt: plus(AT, -2 * 24 * 3600_000), tenure: true, saved: undefined };

describe("the Refresh tip", () => {
  test("shown once: seen stamps it, and it is never due or drawn again", () => {
    const held = refreshTipClaim(fresh, "tab-key-1", AT, "hold");
    expect(held.show).toBe(true);
    const seen = refreshTipSeen({ ...fresh, saved: held.save! }, "tab-key-1", plus(AT, 2000));
    expect(seen.seen).toBe(true);
    const after = { ...fresh, saved: seen.save! };
    expect(refreshTipDue(after, plus(AT, 5000))).toBe(false);
    expect(refreshTipClaim(after, "tab-key-2", plus(AT, 5000), "hold")).toEqual({ show: false, save: null });
  });

  test("never while another window holds the Sidebar tip or the rail pointer unseen", () => {
    const other = { holds: 1, heldKey: "other-tab-1", heldAt: AT };
    expect(refreshTipClaim({ ...fresh, other: [undefined, other] }, "tab-key-1", plus(AT, 1000), "hold")).toEqual({ show: false, save: null });
    expect(refreshTipClaim({ ...fresh, other: [other] }, "tab-key-1", plus(AT, SEEN_TIP_HOLD_MS + 1), "hold").show).toBe(true);
  });

  test("refreshed by the person first: not needed, never due, never drawn; once seen, a later refresh writes nothing", () => {
    const used = refreshTipUsed(undefined, AT)!;
    expect(used).toEqual({ refreshedAt: AT });
    expect(refreshTipDue({ ...fresh, saved: used }, plus(AT, 1000))).toBe(false);
    expect(refreshTipClaim({ ...fresh, saved: used }, "tab-key-1", plus(AT, 1000), "hold")).toEqual({ show: false, save: null });
    expect(refreshTipUsed({ shownAt: AT, key: "tab-key-1" }, plus(AT, 1000))).toBeNull();
  });
});
