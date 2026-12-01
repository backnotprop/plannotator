/**
 * The New Inbox tip's rules (inboxes-tip.ts): due a day after first use, once; never once a second Inbox was ever made;
 * never once the card was opened first; a lost answer's retry from the same page is shown it again, no other page is.
 *
 * The failures this catches: the tip on a first-run day, a second time, or for someone who already has two Inboxes.
 */
import { describe, expect, test } from "bun:test";
import { inboxesTipClaim, inboxesTipDue, inboxesTipUsed, type InboxesTipState } from "./inboxes-tip";

const FIRST = "2026-11-28T09:00:00.000Z";
const LATER = "2026-11-30T09:00:00.000Z";
const SAME_DAY = "2026-11-28T15:00:00.000Z";
const fresh = (over: Partial<InboxesTipState> = {}): InboxesTipState => ({ hadAnother: false, firstUseAt: FIRST, tenure: true, saved: undefined, ...over });

describe("the New Inbox tip", () => {
  test("due a day after first use; not on the first day, nor before first use is known", () => {
    expect(inboxesTipDue(fresh(), LATER)).toBe(true);
    expect(inboxesTipDue(fresh(), SAME_DAY)).toBe(false);
    expect(inboxesTipDue(fresh({ firstUseAt: null }), LATER)).toBe(false);
    // A development build keeps no first use: no tenure.
    expect(inboxesTipDue(fresh({ firstUseAt: null, tenure: false }), SAME_DAY)).toBe(true);
  });

  test("never once a second Inbox was ever made", () => {
    expect(inboxesTipDue(fresh({ hadAnother: true }), LATER)).toBe(false);
    expect(inboxesTipClaim(fresh({ hadAnother: true }), "page-key-1", LATER)).toEqual({ show: false, save: null });
  });

  test("shown once: the claim stamps it; the same page's retry is shown it again, another page is not", () => {
    const first = inboxesTipClaim(fresh(), "page-key-1", LATER);
    expect(first.show).toBe(true);
    expect(first.save).toEqual({ shownAt: LATER, key: "page-key-1" });
    const stamped = fresh({ saved: first.save! });
    expect(inboxesTipDue(stamped, LATER)).toBe(false);
    expect(inboxesTipClaim(stamped, "page-key-1", LATER)).toEqual({ show: true, save: null });
    expect(inboxesTipClaim(stamped, "page-key-2", LATER)).toEqual({ show: false, save: null });
    expect(inboxesTipClaim(stamped, null, LATER)).toEqual({ show: false, save: null });
  });

  test("the card opened before the tip showed retires it, whatever the tenure; after it showed, nothing changes", () => {
    const used = inboxesTipUsed(fresh(), SAME_DAY);
    expect(used).toEqual({ shownAt: SAME_DAY, usedAt: SAME_DAY });
    expect(inboxesTipDue(fresh({ saved: used! }), LATER)).toBe(false);
    expect(inboxesTipUsed(fresh({ saved: { shownAt: LATER, key: "page-key-1" } }), LATER)).toBeNull();
  });
});
