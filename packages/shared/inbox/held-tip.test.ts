/**
 * The "straight into the list" tip's rule (held-tip.ts). What can regress: the card shown twice (a second window, the
 * phone, a later day), shown to someone who already has the setting on, shown on the person's first day, a page that
 * lost the answer not shown it again on its retry, or nothing stamped when it shows.
 */
import { expect, test } from "bun:test";
import { heldTipClaim, heldTipDue, type HeldTipState } from "./held-tip";

const AT = "2026-12-09T14:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;
const state = (over: Partial<HeldTipState> = {}): HeldTipState => ({
  firstUseAt: new Date(Date.parse(AT) - 3 * DAY).toISOString(),
  tenure: true,
  straightIn: false,
  saved: undefined,
  ...over,
});

test("the first claim shows it and stamps it with the page's key; any later claim gets no, the same key's retry yes", () => {
  const first = heldTipClaim(state(), "page-key-1", AT);
  expect(first).toEqual({ show: true, save: { shownAt: AT, key: "page-key-1" } });
  const after = state({ saved: first.save! });
  expect(heldTipDue(after, AT)).toBe(false);
  expect(heldTipClaim(after, "page-key-2", AT)).toEqual({ show: false, save: null });
  expect(heldTipClaim(after, null, AT)).toEqual({ show: false, save: null });
  expect(heldTipClaim(after, "page-key-1", AT)).toEqual({ show: true, save: null });
});

test("never while the setting is on: nothing shown, nothing stamped", () => {
  expect(heldTipDue(state({ straightIn: true }), AT)).toBe(false);
  expect(heldTipClaim(state({ straightIn: true }), "page-key-1", AT)).toEqual({ show: false, save: null });
});

test("a release build waits a day after first use; a dev build keeps no tenure", () => {
  const today = new Date(Date.parse(AT) - 2 * 60 * 60 * 1000).toISOString();
  expect(heldTipDue(state({ firstUseAt: today }), AT)).toBe(false);
  expect(heldTipDue(state({ firstUseAt: null }), AT)).toBe(false);
  expect(heldTipClaim(state({ firstUseAt: today }), "page-key-1", AT)).toEqual({ show: false, save: null });
  expect(heldTipDue(state({ firstUseAt: null, tenure: false }), AT)).toBe(true);
});
