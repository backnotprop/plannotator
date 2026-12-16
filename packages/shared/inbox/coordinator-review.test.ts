/**
 * The cap on a coordinator's Review list, and when a thread counts as released (coordinator-review.ts).
 *
 * What regresses if this fails: work held for the person's yes falls off the list unsaid, because many small things were
 * left out after it; or a change merged since the last release counts as out, so nobody is told it was never seen.
 */
import { expect, test } from "bun:test";
import { boundedReview, COORDINATOR_REVIEW_MAX, lookRelease } from "./coordinator-review";

test("past the cap what was left out goes first, and what waits for a yes goes last", () => {
  const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString();
  const held = { item: "held/", version: "v", choice: "show" as const, why: "Asked.", at: at(0), holds: true as const };
  const shown = { item: "shown/", version: "v", choice: "show" as const, why: "New.", at: at(1) };
  const left = Array.from({ length: COORDINATOR_REVIEW_MAX }, (_, i) => ({ item: `l${i}/`, version: "v", choice: "leave" as const, why: "Small.", at: at(i + 2) }));
  const kept = boundedReview([held, shown, ...left]).map((r) => r.item);
  expect(kept).toHaveLength(COORDINATOR_REVIEW_MAX);
  expect(kept.slice(0, 3)).toEqual(["held/", "shown/", "l2/"]);
  // The one just made stays, also one left out behind a list full of shown things; a thread it let go gives way first.
  const full = Array.from({ length: COORDINATOR_REVIEW_MAX }, (_, i) => ({ ...shown, item: `s${i}/`, at: at(i) }));
  const now = { ...left[0]!, item: "now/", at: at(9999) };
  const after = boundedReview([...full, now], now.at, (thread) => thread !== "s7").map((r) => r.item);
  expect(after).toContain("now/");
  expect(after).toContain("s0/");
  expect(after).not.toContain("s7/");
});

test("a thread is out only when every merged pull request of it is", () => {
  expect(lookRelease(["v1.9.0", "v1.10.0"])).toBe("v1.10.0");
  expect(lookRelease(["v1.9.0", "next"])).toBe("next");
  for (const unknown of [["v1.9.0", null], [], undefined]) expect(lookRelease(unknown)).toBeNull();
});
