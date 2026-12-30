/**
 * Grid's removal notice in the line (reveals.ts `GRID_REMOVAL_NOTICE`, held back by `GRID_REMOVAL_NOTICE_ON`). The
 * server marks it open while Grid is on and it was never shown (packages/server/inbox.ts `lineOffers.grid_notice`);
 * these cases hold the line's side: off, it is never next and never claimable, whoever has Grid on; on, it is next for
 * someone with Grid on, never for someone without, and once shown (no longer open) never again.
 */
import { describe, expect, test } from "bun:test";
import {
  GRID_REMOVAL_NOTICE,
  GRID_REMOVAL_NOTICE_ON,
  INBOX_REVEALS,
  revealAgainAt,
  revealMayClaim,
  revealNext,
  revealsWithGridNotice,
  REVEAL_SPACING_MS,
  type RevealState,
} from "./reveals";
// The Board's offer is off in the shipped line (`BOARD_ROUTINES_OFFERS_SHOWN`); the cases that use it as "another
// dialog" read the line as it was, with it shown.
import { AS_BEFORE } from "./reveals-as-before.fixtures";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-08T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
/** Day 4, six threads, nothing else due; `gridOn`: the server's "undecided" for the notice (Grid on, never shown). */
const state = (gridOn: boolean, over: Partial<RevealState> = {}): RevealState => ({ release: true, firstUseAt: ago(4 * DAY), threads: 6, open: { grid_notice: gridOn }, waitingSince: {}, ...over });

test("one switch: the shipped line carries the notice exactly as `GRID_REMOVAL_NOTICE_ON` says", () => {
  expect(INBOX_REVEALS.find((entry) => entry.id === "grid_notice")?.enabled).toBe(GRID_REMOVAL_NOTICE_ON);
  expect(revealsWithGridNotice(GRID_REMOVAL_NOTICE_ON)).toBe(INBOX_REVEALS);
});

describe("off", () => {
  const OFF = revealsWithGridNotice(false);
  test("never next and never claimable, even with Grid on, on day 0 or later; no date is waited for", () => {
    for (const s of [state(true), state(true, { firstUseAt: null, threads: 0 }), state(true, { firstUseAt: ago(40 * DAY), threads: 50 })]) {
      expect(revealNext(s, NOW, OFF)).toBeNull();
      expect(revealMayClaim("grid_notice", s, NOW, OFF)).toBe(false);
      expect(revealAgainAt(s, NOW, OFF)).toBeNull();
    }
  });

  test("it holds no other dialog back: the Board goes as if the notice did not exist", () => {
    const s = state(true, { open: { grid_notice: true, board: true } });
    const offAsBefore = revealsWithGridNotice(false, AS_BEFORE);
    expect(revealNext(s, NOW, offAsBefore)).toBe("board");
    expect(revealMayClaim("board", s, NOW, offAsBefore)).toBe(true);
  });
});

describe("on", () => {
  const ON = revealsWithGridNotice(true);
  test("next for someone with Grid on, from day 0, and claimable", () => {
    for (const s of [state(true), state(true, { firstUseAt: null, threads: 0 })]) {
      expect(revealNext(s, NOW, ON)).toBe("grid_notice");
      expect(revealMayClaim("grid_notice", s, NOW, ON)).toBe(true);
    }
  });

  test("never for someone with Grid off", () => {
    expect(revealNext(state(false), NOW, ON)).toBeNull();
    expect(revealMayClaim("grid_notice", state(false), NOW, ON)).toBe(false);
  });

  test("once: shown (no longer open), it is never next again, and the line goes on after its gap", () => {
    const shown = state(false, { open: { grid_notice: false, board: true }, lastShownAt: ago(REVEAL_SPACING_MS) });
    const onAsBefore = revealsWithGridNotice(true, AS_BEFORE);
    expect(revealNext(shown, NOW, onAsBefore)).toBe("board");
    expect(revealMayClaim("grid_notice", shown, NOW, onAsBefore)).toBe(false);
  });

  test("an update-day dialog: never retires, however long it waits", () => {
    const s = state(true, { waitingSince: { grid_notice: ago(60 * DAY) } });
    expect(GRID_REMOVAL_NOTICE.kind).toBe("update");
    expect(revealNext(s, NOW, ON)).toBe("grid_notice");
  });

  test("it keeps the line's gap after any other dialog", () => {
    expect(revealNext(state(true, { lastShownAt: ago(REVEAL_SPACING_MS - 1) }), NOW, ON)).toBeNull();
    expect(revealNext(state(true, { tipShownAt: ago(10 * 60_000) }), NOW, ON)).toBeNull();
  });
});
