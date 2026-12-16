/**
 * The Work and decisions offer in the line (reveals.ts `thread_pane`; the owner asked for it, 2026-12-08).
 *
 * What regresses: offered before two days of use, to someone the server does not hold open (the switch set, or an
 * environment variable deciding it), or with its constant off; holding back the offers behind it although only the
 * page can see its moment (`ahead`), or going before an update-day dialog that stands before it; showing within 40
 * minutes of another dialog; never retiring when its moment never comes; its Not now not holding the next offer back
 * three days.
 */
import { describe, expect, test } from "bun:test";
import {
  INBOX_REVEALS,
  REVEAL_NOT_NOW_SPACING_MS,
  REVEAL_RETIRE_MS,
  REVEAL_SPACING_MS,
  THREAD_PANE_OFFER_SHOWN,
  revealAhead,
  revealMayClaim,
  revealNext,
  revealNotNowAllowed,
  revealsWithShown,
  revealWaitStarts,
  type RevealState,
} from "./reveals";

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const NOW = new Date("2026-12-08T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const state = (over: Partial<RevealState> = {}): RevealState => ({ release: true, firstUseAt: ago(3 * DAY), threads: 1, open: { thread_pane: true }, waitingSince: {}, ...over });

describe("who and when", () => {
  test("on in this release, after Priority, an `ahead` offer with two days' tenure", () => {
    expect(THREAD_PANE_OFFER_SHOWN).toBe(true);
    expect(INBOX_REVEALS.find((entry) => entry.id === "thread_pane")).toEqual({ id: "thread_pane", kind: "offer", tenureMs: 2 * DAY, minThreads: 0, ahead: true, enabled: true });
  });

  test("from two days of use, not before; only while the Inbox holds it open", () => {
    expect(revealNext(state({ firstUseAt: ago(2 * DAY - MINUTE) }), NOW)).toBeNull();
    expect(revealMayClaim("thread_pane", state({ firstUseAt: ago(2 * DAY - MINUTE) }), NOW)).toBe(false);
    expect(revealNext(state({ firstUseAt: null }), NOW)).toBeNull();
    expect(revealNext(state({ firstUseAt: ago(2 * DAY) }), NOW)).toBe("thread_pane");
    expect(revealNext(state({ open: { thread_pane: false } }), NOW)).toBeNull();
    expect(revealMayClaim("thread_pane", state({ open: {} }), NOW)).toBe(false);
  });

  test("its constant off: never next, ahead or claimed, and the offer behind it goes", () => {
    const off = revealsWithShown({ thread_pane: false });
    const s = state({ open: { thread_pane: true, agent_rules: true }, threads: 10 });
    expect(revealNext(s, NOW, off)).toBe("agent_rules");
    expect(revealAhead(s, NOW, off)).toEqual([]);
    expect(revealMayClaim("thread_pane", s, NOW, off)).toBe(false);
  });
});

describe("ahead: only the page sees its moment", () => {
  test("armed beside the offer that is next, never holding it back, and claimable at its own moment", () => {
    const s = state({ open: { thread_pane: true, agent_rules: true }, threads: 10 });
    expect(revealNext(s, NOW)).toBe("agent_rules");
    expect(revealAhead(s, NOW)).toEqual(["thread_pane"]);
    expect(revealMayClaim("thread_pane", s, NOW)).toBe(true);
    expect(revealMayClaim("agent_rules", s, NOW)).toBe(true);
    // An offer before it in the order (Snooze) is next; it is still armed beside it.
    const snooze = state({ open: { thread_pane: true, snooze: true } });
    expect(revealNext(snooze, NOW)).toBe("snooze");
    expect(revealAhead(snooze, NOW)).toEqual(["thread_pane"]);
  });

  test("never before an update-day dialog that stands before it in the line", () => {
    const s = state({ open: { thread_pane: true, sound: true } });
    expect(revealNext(s, NOW)).toBe("sound");
    expect(revealAhead(s, NOW)).toEqual([]);
    expect(revealMayClaim("thread_pane", s, NOW)).toBe(false);
  });

  test("the line's gap: not within 40 minutes of any other dialog", () => {
    for (const stamp of ["lastShownAt", "dayShownAt", "asideShownAt", "tipShownAt"] as const) {
      expect(revealMayClaim("thread_pane", state({ [stamp]: ago(REVEAL_SPACING_MS - MINUTE) }), NOW)).toBe(false);
      expect(revealMayClaim("thread_pane", state({ [stamp]: ago(REVEAL_SPACING_MS) }), NOW)).toBe(true);
    }
  });
});

describe("retirement", () => {
  test("its wait starts when first armed beside another offer, and 14 days on it retires without a word", () => {
    const s = state({ open: { thread_pane: true, agent_rules: true }, threads: 10 });
    expect(revealWaitStarts(s, NOW)).toEqual(["agent_rules", "thread_pane"]);
    const waited = (ms: number) => state({ open: { thread_pane: true, agent_rules: true }, threads: 10, waitingSince: { thread_pane: ago(ms) } });
    expect(revealAhead(waited(REVEAL_RETIRE_MS - MINUTE), NOW)).toEqual(["thread_pane"]);
    expect(revealAhead(waited(REVEAL_RETIRE_MS), NOW)).toEqual([]);
    expect(revealMayClaim("thread_pane", waited(REVEAL_RETIRE_MS), NOW)).toBe(false);
    // Alone in the line, retired, it is not next either.
    expect(revealNext(state({ waitingSince: { thread_pane: ago(REVEAL_RETIRE_MS) } }), NOW)).toBeNull();
  });

  test("the grill-me tip (`lastResort`) waits while it is armed, alone or beside another offer, and goes once it retires", () => {
    const tip = (over: Partial<RevealState>) => state({ ...over, open: { grill_me_tip: true, ...over.open } });
    expect(revealMayClaim("grill_me_tip", tip({ open: { thread_pane: false } }), NOW)).toBe(true);
    expect(revealMayClaim("grill_me_tip", tip({ open: { thread_pane: true } }), NOW)).toBe(false);
    // Beside an offer that has waited out its patience (which alone would let the tip pass it): armed ahead, it still holds the tip.
    const beside = (since: Partial<Record<"thread_pane" | "agent_rules", string>>) => tip({ open: { thread_pane: true, agent_rules: true }, threads: 10, waitingSince: { agent_rules: ago(4 * DAY), ...since } });
    expect(revealAhead(beside({}), NOW)).toEqual(["thread_pane"]);
    expect(revealMayClaim("grill_me_tip", beside({}), NOW)).toBe(false);
    expect(revealMayClaim("grill_me_tip", beside({ thread_pane: ago(REVEAL_RETIRE_MS - MINUTE) }), NOW)).toBe(false);
    // Retired 14 days after it was first armed: the tip goes.
    expect(revealMayClaim("grill_me_tip", beside({ thread_pane: ago(REVEAL_RETIRE_MS) }), NOW)).toBe(true);
    expect(revealMayClaim("grill_me_tip", tip({ open: { thread_pane: true }, waitingSince: { thread_pane: ago(REVEAL_RETIRE_MS) } }), NOW)).toBe(true);
  });
});

describe("Not now", () => {
  test("a Not now of it holds the next offer back three days, then the line goes on", () => {
    expect(revealNotNowAllowed("thread_pane")).toBe(true);
    const after = (ms: number) => state({ open: { thread_pane: false, agent_rules: true }, threads: 10, notNowAt: ago(ms), lastShownAt: ago(ms) });
    expect(revealNext(after(REVEAL_NOT_NOW_SPACING_MS - MINUTE), NOW)).toBeNull();
    expect(revealMayClaim("agent_rules", after(REVEAL_NOT_NOW_SPACING_MS - MINUTE), NOW)).toBe(false);
    expect(revealNext(after(REVEAL_NOT_NOW_SPACING_MS), NOW)).toBe("agent_rules");
  });
});
