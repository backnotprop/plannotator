/**
 * Which threads of the Inbox list take a Nudge (grid-nudge-row.ts `rowNudgeOf`), with the list's picks, and the one
 * stretch rule it shares with Grid and the thread's computer (grid.ts `gridStretch`). What regresses if this fails: a
 * nudge sent to an agent that is gone, at work, or not known; to a thread that waits on the person or is archived; a
 * second nudge in the same quiet stretch; a nudge whose key differs from Grid's for the same stretch (two writes for
 * one stretch); a stretch read from the agent's last message alone (a step or a PR since makes the thread's computer
 * refuse it); "quiet for 1 min" said of a thread quiet for seconds, or a sentence from a clock read backwards; the list
 * offering a nudge to an older Inbox that refuses the list's mark; a linked computer's clock making the wrong stretch.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { gridNudgeKey } from "./grid-nudge-key";
import { rowNudgeOf, type RowNudgeFacts } from "./grid-nudge-row";
import { GRID_MIN, gridStretch } from "./grid";

const NOW = Date.parse("2026-12-01T18:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * GRID_MIN).toISOString();
const NUDGE = { to: "msg_last", seq: 41, agent: { host: "claude-code", session: "ses_tide" }, taken: 0, last: null, quiet_from: ago(95) };

function row(over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: "msg_haptics",
    thread_name: "Haptics on save",
    created_at: ago(300),
    last_agent_at: ago(120),
    resolved_at: null,
    section: "sent",
    waiting_since: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    grid_nudge: NUDGE,
    ...over,
  } as InboxListRow;
}
const facts = (over: Partial<RowNudgeFacts> = {}): RowNudgeFacts => ({ agent: { name: "tide-ios", live: true, working: false }, held: false, clock: 0, now: NOW, ...over });

describe("a list row's nudge", () => {
  test("goes to the agent its thread names, quiet from where the thread's computer says, as Grid's press", () => {
    // The agent last wrote 120 min ago, but the stretch the thread's computer read (a step since) began 95 min ago.
    const press = rowNudgeOf(row(), facts())!;
    expect(press).toEqual({ kind: "nudge", thread: "msg_haptics", to: "msg_last", seq: 41, quietFrom: NOW - 95 * GRID_MIN, turn: 0, taken: 0, agent: "tide-ios" });
    // Four hours quiet: the second three-hour turn, a new key.
    expect(rowNudgeOf(row({ grid_nudge: { ...NUDGE, quiet_from: ago(240) } }), facts())!.turn).toBe(1);
  });

  test("is skipped where there is no agent to wake, no message to reply to, the person is waited on, or it is archived", () => {
    const skipped: [string, InboxListRow, RowNudgeFacts][] = [
      ["no message to reply to", row({ grid_nudge: undefined }), facts()],
      ["no session for the reply", row({ grid_nudge: { ...NUDGE, agent: null } }), facts()],
      ["an older Inbox (no stretch: it refuses the list's mark)", row({ grid_nudge: { ...NUDGE, quiet_from: undefined } }), facts()],
      ["the agent not listed (its computer's agents not known)", row(), facts({ agent: null })],
      ["the agent gone", row(), facts({ agent: { name: "tide-ios", live: false, working: false } })],
      ["the agent at work", row(), facts({ agent: { name: "tide-ios", live: true, working: true } })],
      ["the thread's run working", row({ run: "working" }), facts()],
      ["a question open", row({ questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null } }), facts()],
      ["a plan waiting for Start", row({ plan_waiting: true }), facts()],
      ["waiting on the person", row({ waiting_since: ago(10) }), facts()],
      ["stopped on the person", row({ section: "stopped" }), facts()],
      ["holding up work", row({ section: "holding" }), facts()],
      ["archived", row({ resolved_at: ago(5) }), facts()],
      ["a nudge held for its computer", row(), facts({ held: true })],
    ];
    for (const [why, r, f] of skipped) expect([why, rowNudgeOf(r, f)]).toEqual([why, null]);
    // Back from the archive (an agent wrote after it): it takes one again.
    expect(rowNudgeOf(row({ resolved_at: ago(50), back_from_archive: true }), facts())).not.toBeNull();
  });

  test("says nothing untrue: under a minute quiet, or a stretch ahead of this clock, takes no nudge", () => {
    expect(rowNudgeOf(row({ grid_nudge: { ...NUDGE, quiet_from: new Date(NOW - 40_000).toISOString() } }), facts())).toBeNull();
    expect(rowNudgeOf(row({ grid_nudge: { ...NUDGE, quiet_from: new Date(NOW + 5 * GRID_MIN).toISOString() } }), facts())).toBeNull();
    expect(rowNudgeOf(row({ grid_nudge: { ...NUDGE, quiet_from: ago(1) } }), facts())).not.toBeNull();
  });

  test("is not sent twice in one quiet stretch, and goes again three quiet hours on or in a new stretch", () => {
    const nudged = (at: number, from = 95) => row({ grid_nudge: { ...NUDGE, quiet_from: ago(from), last: { at: ago(at), quiet_from: ago(from), answered_at: null } } });
    expect(rowNudgeOf(nudged(30), facts())).toBeNull();
    // Three hours since that nudge, still quiet: once more.
    expect(rowNudgeOf(nudged(185, 400), facts())).not.toBeNull();
    // The work moved after the nudge: a new stretch.
    expect(rowNudgeOf({ ...nudged(60), grid_nudge: { ...nudged(60).grid_nudge!, quiet_from: ago(20) } }, facts())).not.toBeNull();
  });

  test("a linked computer's times are read on this computer's clock; its key is on the thread's own clock, as Grid's", () => {
    const ahead = 30 * GRID_MIN;
    const thereFrom = new Date(NOW - 95 * GRID_MIN + ahead).toISOString();
    const press = rowNudgeOf(row({ grid_nudge: { ...NUDGE, quiet_from: thereFrom } }), facts({ clock: ahead }))!;
    expect(press.quietFrom).toBe(NOW - 95 * GRID_MIN);
    // Grid's key adds the clock back (gridNudge.ts sendGridNudge): one key for the same stretch however the window's clock runs.
    expect(gridNudgeKey({ thread: press.thread, quietFrom: press.quietFrom + ahead, turn: press.turn, taken: press.taken })).toBe(`grid-nudge-msg_haptics-${Date.parse(thereFrom)}-0-0`);
  });

  test("after a Take back the next press is a new write (its `taken`)", () => {
    expect(rowNudgeOf(row({ grid_nudge: { ...NUDGE, taken: 2 } }), facts())!.taken).toBe(2);
  });
});

describe("a thread's quiet stretch (gridStretch), one rule for Grid, the list and the thread's computer", () => {
  const base = { created_at: ago(300), last_agent_at: ago(120), sent: null, pulls: [], steps_at: null, nudge: null };
  test("moves with the agent's message, a step, the first PR put on, a check run on a PR in play, and the agent reading a reply", () => {
    expect(gridStretch(base, NOW).moved).toBe(NOW - 120 * GRID_MIN);
    expect(gridStretch({ ...base, steps_at: ago(60) }, NOW).moved).toBe(NOW - 60 * GRID_MIN);
    expect(gridStretch({ ...base, pulls: [{ added_at: ago(50), state: "open", checks_at: null }] }, NOW).moved).toBe(NOW - 50 * GRID_MIN);
    expect(gridStretch({ ...base, pulls: [{ added_at: ago(200), state: "open", checks_at: ago(30) }] }, NOW).moved).toBe(NOW - 30 * GRID_MIN);
    // A merged PR's checks are not movement.
    expect(gridStretch({ ...base, pulls: [{ added_at: ago(200), state: "merged", checks_at: ago(30) }] }, NOW).moved).toBe(NOW - 120 * GRID_MIN);
    expect(gridStretch({ ...base, sent: { at: ago(100), checked_at: ago(90) } }, NOW).moved).toBe(NOW - 90 * GRID_MIN);
  });

  test("a nudge's own delivery is not movement, and a plan no agent read is quiet from the plan", () => {
    const nudged = { ...base, sent: { at: ago(40), checked_at: ago(39) }, nudge: { at: ago(40), quiet_from: ago(120) } };
    expect(gridStretch(nudged, NOW).moved).toBe(NOW - 120 * GRID_MIN);
    const plan = { ...base, last_agent_at: null, sent: { at: ago(800), checked_at: null } };
    expect(gridStretch(plan, NOW).plan).toBe(NOW - 800 * GRID_MIN);
    expect(gridStretch(base, NOW).plan).toBeNull();
  });
});
