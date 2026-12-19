/**
 * Periodic timers skip a turn while the loop is behind (inbox-perf.ts `periodicSection`). What regresses: a busy
 * computer starving the delivery timer (more than INBOX_TIMER_MAX_SKIPS skips in a row), a skip losing a change the
 * windows must hear of, or a change told twice.
 */
import { expect, test } from "bun:test";
import { INBOX_TIMER_LATE_MS, INBOX_TIMER_MAX_SKIPS, inboxTimerStats, periodicSection } from "./inbox-perf";

const EVERY = 1_000;

test("a late tick skips, never more than the most in a row, and the skips are counted", () => {
  let clock = 0;
  let runs = 0;
  const name = `timer:test-${crypto.randomUUID()}`;
  const tick = periodicSection(name, EVERY, () => void runs++, () => clock);
  clock += EVERY;
  tick();
  expect(runs).toBe(1);
  // Held loop: every tick arrives late.
  for (let i = 0; i < INBOX_TIMER_MAX_SKIPS; i++) {
    clock += EVERY + INBOX_TIMER_LATE_MS + 1;
    tick();
  }
  expect(runs).toBe(1);
  clock += EVERY + INBOX_TIMER_LATE_MS + 1;
  tick();
  expect(runs).toBe(2);
  // On time again: runs every tick.
  clock += EVERY;
  tick();
  expect(runs).toBe(3);
  expect(inboxTimerStats().find((one) => one.name === name)).toMatchObject({ runs: 3, skipped: INBOX_TIMER_MAX_SKIPS });
});

test("the delivery timer's signature compare under random lateness: every change is told once, within the most skips", () => {
  let clock = 0;
  let state = 0;
  let told = -1;
  const tells: number[] = [];
  // The delivery timer's shape (inbox.ts `deliveryWatch`): the state as it is now against the last told.
  const tick = periodicSection("timer:test-delivery", EVERY, () => {
    if (state === told) return;
    told = state;
    tells.push(state);
  }, () => clock);
  let seed = 7;
  const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
  let changedAt: number | null = null;
  let ticksSinceChange = 0;
  let worst = 0;
  for (let i = 0; i < 5_000; i++) {
    if (random() < 0.3) {
      state += 1;
      changedAt ??= i;
    }
    clock += EVERY + (random() < 0.6 ? INBOX_TIMER_LATE_MS + random() * 4_000 : random() * 50);
    tick();
    if (changedAt !== null) {
      ticksSinceChange = told === state ? 0 : ticksSinceChange + 1;
      worst = Math.max(worst, ticksSinceChange);
      if (told === state) changedAt = null;
    }
  }
  clock += EVERY;
  tick();
  expect(told).toBe(state);
  expect(new Set(tells).size).toBe(tells.length);
  expect(tells).toEqual([...tells].sort((a, b) => a - b));
  expect(worst).toBeLessThanOrEqual(INBOX_TIMER_MAX_SKIPS);
});
