import { describe, expect, test } from "bun:test";
import type { InboxPlanLimit } from "@plannotator/core/inbox-types";
import { addItemLines, applyItemLine, findItems, noItems, stateItemLine, type CoordinatorItems } from "./coordinator-items";
import { itemLine } from "./coordinator-item-words";
import { coordinatorLimitNews } from "./coordinator-limits";
import type { CoordinatorThreadIn } from "./coordinator-view";

// Local time, as the lines say it.
const NOW = new Date(2026, 11, 15, 13, 0).getTime();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const limit = (over: Partial<InboxPlanLimit> = {}): InboxPlanLimit => ({ state: "near", plan: "codex", login: null, window: "five_hour", used_percent: 82, mark: 80, back_at: iso(140), at: iso(0), ...over });
const waiting = (over: Partial<InboxPlanLimit> = {}) => limit({ state: "waiting", used_percent: 100, mark: undefined, ...over });
const agent = (id: number, plan_limit?: InboxPlanLimit, over: { machine?: string; session?: string } = {}) =>
  ({ entry: { thread_id: `msg_${id}`, done_at: null, ...(over.machine ? { machine: over.machine } : {}) }, row: { plan_limit }, owner: { host: "codex", session: over.session ?? `codex:${id}` } }) as unknown as CoordinatorThreadIn;
const many = (n: number, plan_limit?: InboxPlanLimit, from = 0) => Array.from({ length: n }, (_, i) => agent(from + i, plan_limit));

/** One look, kept as the watch keeps it; answers the lines of what is new. */
function look(box: CoordinatorItems, threads: CoordinatorThreadIn[], now = NOW, tell = true): string[] {
  const news = coordinatorLimitNews(threads, findItems(box, {}), now, { told: (item) => item.state !== "new", nameOf: (machine) => (machine === "ibx_b" ? "Studio" : null) });
  const added = addItemLines(box, news.add);
  for (const line of added) applyItemLine(box, line);
  const over = stateItemLine(box, news.settled, "handled", now);
  if (over) applyItemLine(box, over);
  const fresh = findItems(box, { state: "new" });
  const lines = fresh.map((item) => itemLine(item, now).replace(/^i\d+ /, ""));
  const seen = tell && stateItemLine(box, fresh.map((i) => i.n), "seen", now);
  if (seen) applyItemLine(box, seen);
  return lines;
}

describe("a plan's limit in the coordinator's inbox", () => {
  test("one line for all agents on an account, once a mark, and again only after the window resets", () => {
    const box = noItems();
    // One agent with two threads is one agent.
    expect(look(box, [...many(13, limit()), agent(90, limit(), { session: "codex:0" })])).toEqual(["limit, 1 min ago: Codex limit, 5 hours: 82% used, back at 3:20 PM. 13 of your agents run on it."]);
    expect(look(box, many(14, limit({ used_percent: 90 })), NOW + 60_000)).toEqual([]);
    const near = limit({ mark: 95, used_percent: 96, at: iso(2) });
    expect(look(box, many(14, near), NOW + 120_000)).toHaveLength(1);
    // An Inbox that started again reads the same window's end some seconds apart.
    expect(look(box, many(14, { ...near, back_at: new Date(Date.parse(near.back_at!) + 4_000).toISOString() }), NOW + 180_000)).toEqual([]);
    expect(findItems(box, { state: "open" })).toHaveLength(1);
    // Its time came: nothing is left open, and the next window is told anew.
    expect(look(box, many(14), NOW + 141 * 60_000)).toEqual([]);
    expect(findItems(box, { state: "open" })).toEqual([]);
    expect(look(box, many(14, limit({ back_at: iso(440), at: iso(142) })), NOW + 142 * 60_000)).toHaveLength(1);
  });

  test("agents that stop one after another are one line with all of them, told once", () => {
    const box = noItems();
    look(box, many(13, limit({ mark: 95, used_percent: 97 })));
    look(box, [...many(2, waiting()), ...many(11, limit({ mark: 95 }), 2)], NOW, false);
    expect(look(box, [...many(9, waiting()), ...many(4, limit({ mark: 95 }), 9)])).toEqual(["limit, 1 min ago: Codex limit: reached, back at 3:20 PM. 9 of your agents stopped and wait for it; 4 still run."]);
    expect(look(box, [...many(10, waiting()), ...many(3, limit({ mark: 95 }), 10)])).toEqual([]);
  });

  test("that they go on is told when none waits any more, or after ten minutes with those that still do", () => {
    const went = limit({ state: "went_on", by: "reset", wave: "w1", at: iso(10), mark: undefined, used_percent: null, back_at: null });
    const box = noItems();
    look(box, many(13, waiting()));
    expect(look(box, [...many(5, went), ...many(8, waiting(), 5)], NOW + 11 * 60_000)).toEqual([]);
    expect(look(box, many(13, went), NOW + 12 * 60_000)).toEqual(["limit, 2 min ago: Codex limit: has room again after a reset: 13 of your agents went on by themselves."]);
    expect(look(box, many(13, went), NOW + 13 * 60_000)).toEqual([]);
    const late = noItems();
    look(late, many(13, waiting()));
    expect(look(late, [...many(12, went), agent(12, waiting())], NOW + 21 * 60_000)).toEqual(["limit, 11 min ago: Codex limit: has room again after a reset: 12 of your agents went on by themselves; 1 still waits."]);
  });

  test("a stop whose account, window and time are known only later is the same stop, told once, and over with it", () => {
    // As inbox-limit-waits.ts writes it: what the refusal said first, the rest once the usage was read.
    const at = iso(1);
    const first = waiting({ plan: "claude", window: null, back_at: null, used_percent: null, at });
    const read = { ...first, login: "a@example.com", window: "five_hour" as const, back_at: iso(140) };
    const went = limit({ plan: "claude", login: "a@example.com", state: "went_on", by: "time", wave: "w1", at: iso(141), mark: undefined, used_percent: null, window: null, back_at: null });
    const box = noItems();
    look(box, many(3, limit({ plan: "claude", mark: 95, used_percent: 96 })));
    expect(look(box, many(3, first), NOW + 2 * 60_000)).toEqual(["limit, 1 min ago: Claude limit: reached. 3 of your agents stopped and wait for it."]);
    expect(look(box, many(3, read), NOW + 4 * 60_000)).toEqual([]);
    expect(findItems(box, { state: "open" })).toHaveLength(1);
    expect(look(box, many(3, went), NOW + 142 * 60_000)).toEqual(["limit, 1 min ago: Claude limit: has room again: 3 of your agents went on by themselves."]);
    expect(findItems(box, { state: "open" })).toHaveLength(1);
    // Not shown yet when the time came to be known: the one line says it.
    const unread = noItems();
    look(unread, many(3, first), NOW + 2 * 60_000, false);
    expect(look(unread, many(3, read), NOW + 4 * 60_000)).toEqual(["limit, 3 min ago: Claude limit: reached, back at 3:20 PM. 3 of your agents stopped and wait for it."]);
    // They went on and stopped again before its time is known: a new stop.
    const again = noItems();
    look(again, many(3, first), NOW + 2 * 60_000);
    look(again, many(3, { ...went, at: iso(60) }), NOW + 61 * 60_000);
    expect(look(again, many(3, { ...first, at: iso(90) }), NOW + 91 * 60_000)).toEqual(["limit, 1 min ago: Claude limit: reached. 3 of your agents stopped and wait for it."]);
    // Another computer's account is another stop.
    expect(look(box, many(2, { ...first, at: iso(143) }).map((t) => ({ ...t, entry: { ...t.entry, machine: "ibx_b" } })), NOW + 144 * 60_000)).toHaveLength(1);
  });

  test("each account and each computer is its own line, named", () => {
    const lines = look(noItems(), [agent(1, limit()), agent(2, limit(), { machine: "ibx_b" }), agent(3, limit({ plan: "claude", window: "week", back_at: iso(3 * 1440) }))]);
    expect(lines.map((line) => line.split(": ").slice(1).join(": "))).toEqual([
      "Codex limit, 5 hours: 82% used, back at 3:20 PM. 1 of your agents runs on it.",
      "Codex limit on Studio, 5 hours: 82% used, back at 3:20 PM. 1 of your agents runs on it.",
      "Claude limit, week: 82% used, back Friday 1:00 PM. 1 of your agents runs on it.",
    ]);
  });
});
