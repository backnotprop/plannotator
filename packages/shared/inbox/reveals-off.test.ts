/**
 * The Board's and Routines' one-time offers are off (the owner, 2026-12-08: "Stop showing the intros; people turn them
 * on in Settings"), and Bro mode's (`BRO_OFFER_SHOWN`: the writing style replaced Bro mode, the same day). What
 * regresses: any of them coming back for someone who never decided, however long they have used the Inbox, however
 * many threads, reads and good days, whatever an older Inbox stamped (a wait, a claim); any one holding another dialog
 * back or moving its day; and any other dialog of the line changing its order, its moment, its patience, its
 * retirement or when the page asks again. The real queue must answer, for every state, exactly what the queue as it was
 * answers for the same state with those three offers already spent.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_REVEALS, revealAgainAt, revealAhead, revealAsideNow, revealMayClaim, revealNext, revealWaitStarts, type RevealId, type RevealState } from "./reveals";
import { AS_BEFORE } from "./reveals-as-before.fixtures";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = new Date("2026-12-08T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const OFF: RevealId[] = ["board", "routines", "bro"];
const ALL_OFF_OPEN = { board: true, routines: true, bro: true } as const;

/** Someone who never decided any: every condition that used to bring each offer (release, tenure, threads, heavy use, open). */
function undecided(over: Partial<RevealState> = {}): RevealState {
  return { release: true, firstUseAt: ago(10 * DAY), threads: 40, heavy: true, open: { ...ALL_OFF_OPEN }, waitingSince: {}, ...over };
}

describe("never offered to someone who never decided", () => {
  test("the conditions that brought each one: the queue as it was names it, the real queue never does", () => {
    for (const id of OFF) {
      for (const days of [2, 3, 4, 14, 60]) {
        for (const threads of [5, 8, 100]) {
          const state = undecided({ firstUseAt: ago(days * DAY), threads, open: { [id]: true } });
          // The queue as it was: these conditions bring the offer (Board: 3 days and 5 threads; Routines: 2 days;
          // Bro mode: 2 days and heavy use).
          if (id !== "board" || days >= 3) expect(revealNext(state, NOW, AS_BEFORE)).toBe(id);
          expect(revealNext(state, NOW)).toBeNull();
          expect(revealMayClaim(id, state, NOW)).toBe(false);
          expect(revealAhead(state, NOW)).toEqual([]);
          expect(revealWaitStarts(state, NOW)).toEqual([]);
          // No date can bring it: the page keeps no timer for it.
          expect(revealAgainAt(state, NOW)).toBeNull();
        }
      }
    }
  });

  test("an older Inbox's stamps (a wait past patience or retirement, a Not now long ago) bring none back", () => {
    for (const since of [ago(MINUTE), ago(3 * DAY), ago(13 * DAY), ago(30 * DAY)]) {
      const state = undecided({ waitingSince: { board: since, routines: since, bro: since }, notNowAt: ago(20 * DAY), lastShownAt: ago(5 * DAY), dayShownAt: ago(5 * DAY) });
      expect(revealNext(state, NOW)).toBeNull();
      for (const id of OFF) expect(revealMayClaim(id, state, NOW)).toBe(false);
    }
  });

  test("none holds the next dialog back: with all three open, the offer behind them goes at its moment", () => {
    // "Set the rules" comes after all three in the order; as it was, the first of them went instead.
    const rules = undecided({ open: { ...ALL_OFF_OPEN, agent_rules: true } });
    expect(revealNext(rules, NOW)).toBe("agent_rules");
    expect(revealNext(rules, NOW, AS_BEFORE)).toBe("board");
    // Bro mode alone open with "Set the rules": as it was Bro mode went first; now the rules do.
    const broAhead = undecided({ open: { bro: true, agent_rules: true } });
    expect(revealNext(broAhead, NOW, AS_BEFORE)).toBe("bro");
    expect(revealNext(broAhead, NOW)).toBe("agent_rules");
    // The grill-me tip goes only when the line has nothing else: the three open offers are not "something else".
    const tip = undecided({ open: { ...ALL_OFF_OPEN, grill_me_tip: true } });
    expect(revealMayClaim("grill_me_tip", tip, NOW)).toBe(true);
    expect(revealMayClaim("grill_me_tip", tip, NOW, AS_BEFORE)).toBe(false);
  });
});

/** A small seeded random source, so the sweep is the same on every run. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("every other dialog is unchanged", () => {
  test("for 4000 states of the line, the real queue answers what the queue as it was answers with the three offers spent", () => {
    const rnd = random(20261208);
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(rnd() * values.length)]!;
    const stamp = () => pick([null, ago(10 * MINUTE), ago(41 * MINUTE), ago(DAY), ago(2 * DAY), ago(5 * DAY)]);
    const ids = INBOX_REVEALS.map((entry) => entry.id);
    let named = 0;
    for (let i = 0; i < 4000; i++) {
      const open: RevealState["open"] = {};
      const waitingSince: RevealState["waitingSince"] = {};
      for (const id of ids) {
        if (rnd() < 0.4) open[id] = true;
        if (rnd() < 0.25) waitingSince[id] = pick([ago(MINUTE), ago(2 * DAY), ago(3 * DAY), ago(10 * DAY), ago(14 * DAY), ago(20 * DAY)]);
      }
      const state: RevealState = {
        release: rnd() < 0.95,
        firstUseAt: pick([null, ago(HOURS(2)), ago(DAY + MINUTE), ago(2 * DAY), ago(3 * DAY), ago(4 * DAY), ago(20 * DAY)]),
        lastShownAt: stamp(),
        dayShownAt: stamp(),
        asideShownAt: stamp(),
        tipShownAt: stamp(),
        notNowAt: pick([null, null, ago(DAY), ago(4 * DAY)]),
        heavy: rnd() < 0.5,
        threads: pick([0, 4, 5, 8, 10, 40]),
        open,
        waitingSince,
        launchDue: rnd() < 0.05,
      };
      const spent: RevealState = { ...state, open: { ...open, board: false, routines: false, bro: false } };
      const before = {
        next: revealNext(spent, NOW, AS_BEFORE),
        ahead: revealAhead(spent, NOW, AS_BEFORE),
        aside: revealAsideNow(spent, NOW, AS_BEFORE),
        starts: revealWaitStarts(spent, NOW, AS_BEFORE),
        again: revealAgainAt(spent, NOW, AS_BEFORE),
        claims: ids.filter((id) => revealMayClaim(id, spent, NOW, AS_BEFORE)),
      };
      const now = {
        next: revealNext(state, NOW),
        ahead: revealAhead(state, NOW),
        aside: revealAsideNow(state, NOW),
        starts: revealWaitStarts(state, NOW),
        again: revealAgainAt(state, NOW),
        claims: ids.filter((id) => revealMayClaim(id, state, NOW)),
      };
      expect(now).toEqual(before);
      if (before.next !== null) named++;
    }
    // The sweep reaches the line's real choices, not only empty answers.
    expect(named).toBeGreaterThan(400);
  });
});

function HOURS(n: number) {
  return n * 60 * MINUTE;
}
