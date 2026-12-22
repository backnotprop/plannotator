/**
 * "A lot of threads?" (`deep_inbox`) by a clock the test moves. What regresses: the store's thread total (archived
 * ones included) gating it, so someone with few open threads gets it or someone with many never does; retiring 14
 * days after it was first armed, so someone who passes 100 open threads later never sees it; coming back once shown;
 * standing ahead for good and keeping the grill-me tip away. Who it is for (more than 100 open threads as the list
 * shows them) is the page's: packages/inbox/simpleIntro.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { revealAhead, revealMayClaim, revealWaitStarts, type RevealState } from "./reveals";

const DAY = 24 * 3_600_000;
const START = new Date("2026-12-01T15:00:00.000Z").getTime();
const at = (days: number) => new Date(START + days * DAY);

describe('"A lot of threads?": armed whatever the store holds, and it waits', () => {
  const state = (over: Partial<RevealState> = {}): RevealState => ({ release: true, firstUseAt: at(0).toISOString(), threads: 3, open: { deep_inbox: true }, waitingSince: {}, ...over });

  test("the store's total is no gate: a few threads or 3,000 archived, the page counts the open ones", () => {
    expect(revealMayClaim("deep_inbox", state({ threads: 3 }), at(0))).toBe(true);
    expect(revealMayClaim("deep_inbox", state({ threads: 3020 }), at(0))).toBe(true);
  });

  test("armed on day 0, still claimable on day 15, 60 and 400; spent once shown", () => {
    const waitingSince = Object.fromEntries(revealWaitStarts(state(), at(0)).map((id) => [id, at(0).toISOString()]));
    expect(waitingSince.deep_inbox).toBeDefined();
    for (const day of [15, 60, 400]) expect(revealMayClaim("deep_inbox", state({ waitingSince }), at(day))).toBe(true);
    // Shown (the server closes it with its `shownAt`): never again.
    expect(revealMayClaim("deep_inbox", state({ waitingSince, open: { deep_inbox: false } }), at(401))).toBe(false);
  });

  test("standing ahead for good, it never keeps the grill-me tip away", () => {
    const waitingSince = { snooze: at(0).toISOString(), deep_inbox: at(0).toISOString() };
    const s = state({ waitingSince, open: { deep_inbox: true, snooze: true, grill_me_tip: true } });
    expect(revealAhead(s, at(5))).toEqual(["deep_inbox"]);
    expect(revealMayClaim("grill_me_tip", s, at(5))).toBe(true);
  });
});
