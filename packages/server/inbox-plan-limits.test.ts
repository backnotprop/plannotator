import { describe, expect, test } from "bun:test";
import { claudePlanWindows, codexPlanWindows, createPlanLimits } from "./inbox-plan-limits";

const T0 = Date.parse("2026-12-15T12:00:00.000Z");
const iso = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const five = (used: number, minutes = 200) => ({ window: "five_hour" as const, used_percent: used, resets_at: iso(minutes) });

describe("how full a plan is", () => {
  test("Codex's update is read as sent: a window left out says nothing, another model's quota is not this plan's", () => {
    const resetsAt = (T0 + 60_000) / 1000;
    expect(codexPlanWindows({ rateLimits: { limitId: "codex", primary: { usedPercent: 82, windowDurationMins: 300, resetsAt }, secondary: null } })).toEqual([{ window: "five_hour", used_percent: 82, resets_at: iso(1) }]);
    expect(codexPlanWindows({ rateLimits: { limitId: null, secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: null } } })).toEqual([{ window: "week", used_percent: 20, resets_at: null }]);
    expect(codexPlanWindows({ rateLimits: { limitId: "codex_other", primary: { usedPercent: 99 } } })).toEqual([]);
    for (const value of [null, {}, { rateLimits: { primary: { usedPercent: "82" } } }]) expect(codexPlanWindows(value)).toEqual([]);
    expect(claudePlanWindows([{ window: "week", used_percent: 120, resets_at: "soon" }, { window: "opus", used_percent: 3 }, null])).toEqual([{ window: "week", used_percent: 100, resets_at: null }]);
    expect(claudePlanWindows("82")).toEqual([]);
  });

  test("after recovery, an earlier weekly warning cannot hide the next five-hour warning", () => {
    let at = T0;
    const limits = createPlanLimits({ now: () => at });
    limits.put("codex", null, [{ ...five(96), window: "week" }, five(100)]);
    at += 60000;
    const recovered = at;
    limits.put("codex", null, [five(0)]);
    expect(limits.near("codex:a", "codex", recovered)).toBeNull();
    at += 60000;
    limits.put("codex", null, [five(82)]);
    expect(limits.near("codex:a", "codex", recovered)).toMatchObject({ window: "five_hour", mark: 80, at: iso(2) });
  });

  test("a mark passed is said once, and a reset ends it", () => {
    let at = T0;
    const limits = createPlanLimits({ now: () => at });
    const crossed: boolean[] = [];
    limits.subscribe((change) => crossed.push(change.crossed));
    limits.put("codex", null, [five(79)]);
    expect(limits.near("codex:a", "codex")).toBeNull();
    limits.put("codex", null, [five(82)]);
    at += 60_000;
    limits.put("codex", null, [five(88)]);
    expect(limits.near("codex:a", "codex")).toMatchObject({ state: "near", mark: 80, used_percent: 88, window: "five_hour", back_at: iso(200), at: iso(0) });
    limits.put("codex", null, [five(96)]);
    expect(limits.near("codex:a", "codex")).toMatchObject({ mark: 95 });
    expect(crossed).toEqual([false, true, false, true]);
    // A reset by the button: a new window, read later.
    at += 60_000;
    limits.put("codex", null, [five(0, 302)]);
    expect(limits.near("codex:a", "codex")).toBeNull();
    // A reading older than what is known changes nothing.
    limits.put("codex", null, [five(99, 302)], T0);
    expect(limits.near("codex:a", "codex")).toBeNull();
  });

  test("two Claude accounts are never mixed, and a session at rest does not bring old figures back", () => {
    let at = T0;
    const limits = createPlanLimits({ now: () => at });
    limits.heard("claude-code:a", "claude", [five(50, 200)]);
    limits.heard("claude-code:b", "claude", [five(96, 90)]);
    limits.heard("claude-code:c", "claude", [five(40, 90)]);
    // The newest of one window counts for every session on it; the other account's window is its own.
    expect(limits.near("claude-code:b")).toBeNull();
    at += 60_000;
    limits.heard("claude-code:c", "claude", [five(97, 90)]);
    limits.heard("claude-code:b", "claude", [five(96, 90)]);
    expect(limits.near("claude-code:b")).toMatchObject({ plan: "claude", mark: 95, used_percent: 97 });
    expect(limits.near("claude-code:a")).toBeNull();
    expect(limits.near("claude-code:unknown")).toBeNull();
    // The window ended: nothing is near, whatever the sessions still repeat.
    at = T0 + 91 * 60_000;
    limits.heard("claude-code:c", "claude", [five(97, 90)]);
    expect(limits.near("claude-code:c")).toBeNull();
    expect(limits.anyNear()).toBe(false);
  });
});
