/**
 * Which threads of the Inbox list take a Nudge (grid-nudge-row.ts `rowNudgeOf`), with the list's picks. What regresses
 * if this fails: a nudge sent to an agent that is gone, at work, or not known; to a thread that waits on the person; a
 * second nudge in the same quiet stretch (from the list after Grid, or twice from the list); a nudge whose key differs
 * from Grid's for the same stretch (two writes for one stretch); a linked computer's clock making the wrong stretch.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { gridNudgeKey } from "./grid-nudge-key";
import { rowNudgeOf, type RowNudgeFacts } from "./grid-nudge-row";
import { GRID_MIN } from "./grid";

const NOW = Date.parse("2026-12-01T18:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * GRID_MIN).toISOString();

function row(over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: "msg_haptics",
    thread_name: "Haptics on save",
    created_at: ago(300),
    last_agent_at: ago(95),
    section: "sent",
    waiting_since: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    grid_nudge: { to: "msg_last", seq: 41, agent: { host: "claude-code", session: "ses_tide" }, taken: 0, last: null },
    ...over,
  } as InboxListRow;
}
const facts = (over: Partial<RowNudgeFacts> = {}): RowNudgeFacts => ({ agent: { name: "tide-ios", live: true, working: false }, held: false, clock: 0, now: NOW, ...over });

describe("a list row's nudge", () => {
  test("goes to the agent its thread names, quiet since the agent last wrote, as Grid's press", () => {
    const press = rowNudgeOf(row(), facts())!;
    expect(press).toEqual({ kind: "nudge", thread: "msg_haptics", to: "msg_last", seq: 41, quietFrom: NOW - 95 * GRID_MIN, turn: 0, taken: 0, agent: "tide-ios" });
    // Four hours quiet: the second three-hour turn, a new key.
    expect(rowNudgeOf(row({ last_agent_at: ago(240) }), facts())!.turn).toBe(1);
  });

  test("is skipped where there is no agent to wake, no message to reply to, or the person is waited on", () => {
    const skipped: [string, InboxListRow, RowNudgeFacts][] = [
      ["no message to reply to", row({ grid_nudge: undefined }), facts()],
      ["no session for the reply", row({ grid_nudge: { to: "msg_last", seq: 41, agent: null, taken: 0, last: null } }), facts()],
      ["the agent not listed (its computer's agents not known)", row(), facts({ agent: null })],
      ["the agent gone", row(), facts({ agent: { name: "tide-ios", live: false, working: false } })],
      ["the agent at work", row(), facts({ agent: { name: "tide-ios", live: true, working: true } })],
      ["the thread's run working", row({ run: "working" }), facts()],
      ["a question open", row({ questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null } }), facts()],
      ["waiting on the person", row({ waiting_since: ago(10) }), facts()],
      ["stopped on the person", row({ section: "stopped" }), facts()],
      ["holding up work", row({ section: "holding" }), facts()],
      ["a nudge held for its computer", row(), facts({ held: true })],
    ];
    for (const [why, r, f] of skipped) expect([why, rowNudgeOf(r, f)]).toEqual([why, null]);
  });

  test("is not sent twice in one quiet stretch, and goes again three quiet hours on or after the agent wrote", () => {
    const nudged = (at: number) => row({ grid_nudge: { to: "msg_last", seq: 41, agent: { host: "claude-code", session: "ses_tide" }, taken: 0, last: { at: ago(at), quiet_from: ago(95), answered_at: null } } });
    expect(rowNudgeOf(nudged(30), facts())).toBeNull();
    // Three hours since that nudge, still quiet: once more.
    expect(rowNudgeOf({ ...nudged(185), last_agent_at: ago(400) }, facts())).not.toBeNull();
    // The agent wrote after the nudge: a new stretch.
    expect(rowNudgeOf({ ...nudged(60), last_agent_at: ago(20) }, facts())).not.toBeNull();
  });

  test("a linked computer's times are read on this computer's clock; its key is on the thread's own clock, as Grid's", () => {
    const ahead = 30 * GRID_MIN;
    const far = row({ last_agent_at: new Date(NOW - 95 * GRID_MIN + ahead).toISOString() });
    const press = rowNudgeOf(far, facts({ clock: ahead }))!;
    expect(press.quietFrom).toBe(NOW - 95 * GRID_MIN);
    // Grid's key adds the clock back (gridNudge.ts sendGridNudge): one key for the same stretch however the window's clock runs.
    expect(gridNudgeKey({ thread: press.thread, quietFrom: press.quietFrom + ahead, turn: press.turn, taken: press.taken })).toBe(`grid-nudge-msg_haptics-${Date.parse(far.last_agent_at!)}-0-0`);
  });

  test("after a Take back the next press is a new write (its `taken`)", () => {
    expect(rowNudgeOf(row({ grid_nudge: { to: "msg_last", seq: 41, agent: { host: "claude-code", session: "ses_tide" }, taken: 2, last: null } }), facts())!.taken).toBe(2);
  });
});
