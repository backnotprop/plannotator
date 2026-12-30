/** What regresses if one fails: the Goals list's order the person asked for (not started, paused, in progress, shipped; each newest first). */
import { describe, expect, test } from "bun:test";
import type { InboxCoordinatorAsk } from "../../shared/inbox/coordinator-types";
import { goalKind, goalOrder } from "./goalOrder";

const goal = (key: string, msg: string, over: Partial<InboxCoordinatorAsk> = {}): InboxCoordinatorAsk => ({ key, message_id: msg, name: key, state: "in-progress", ...over });
const at = (h: number) => new Date(Date.UTC(2026, 11, 16, h)).toISOString();

/** When each message was written: here the later letter is the older message, so its id never gives the order. */
const askedAt = (id: string) => at(24 - (id.charCodeAt(id.length - 1) - 64));

describe("goalOrder", () => {
  test("not started, paused, in progress, shipped at the bottom; each newest first (the person: paused or not started at the top)", () => {
    const goals = [
      goal("shipped-old", "msg_01A", { state: "complete", completed_at: at(1) }),
      goal("paused-old", "msg_01B", { paused: { why: "later", at: at(2) } }),
      goal("todo-old", "msg_01G", { state: "open" }),
      goal("doing-quiet", "msg_01D"),
      goal("shipped-new", "msg_01E", { state: "complete", completed_at: at(9) }),
      goal("paused-new", "msg_01F", { state: "open", paused: { why: "later", at: at(8) } }),
      goal("todo-new", "msg_01C", { state: "open" }),
      goal("doing-busy", "msg_01H"),
      goal("shipped-unknown", "msg_01I", { state: "complete" }),
    ];
    const active: Record<string, number> = { "doing-busy": Date.parse(at(5)), "doing-quiet": Date.parse(at(3)) };
    expect(goalOrder(goals, (g) => active[g.key] ?? null, askedAt).map((g) => g.key)).toEqual([
      "todo-new", "todo-old", "paused-new", "paused-old", "doing-busy", "doing-quiet", "shipped-new", "shipped-old", "shipped-unknown",
    ]);
  });

  test("an in-progress goal with no known activity counts from when it was asked", () => {
    const goals = [goal("older", "msg_01B"), goal("newer", "msg_01A"), goal("busy", "msg_00Z")];
    expect(goalOrder(goals, (g) => (g.key === "busy" ? Date.now() : null), askedAt).map((g) => g.key)).toEqual(["busy", "newer", "older"]);
  });

  test("the four kinds: a pause wins over open and in progress; complete is shipped", () => {
    expect([goal("a", "msg_1"), goal("b", "msg_2", { state: "open" }), goal("c", "msg_3", { paused: { why: "x", at: at(1) } }), goal("d", "msg_4", { state: "complete" })].map(goalKind)).toEqual(["doing", "todo", "paused", "done"]);
  });
});
