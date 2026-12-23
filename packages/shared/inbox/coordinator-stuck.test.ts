/**
 * When a held thread is stuck (coordinator-stuck.ts), on the cases the person met on 2026-12-15: a count of eight stuck
 * agents with none of them stuck. What regresses if one fails: an agent that finished its turn and waits, or one in
 * Quiet, counted as stuck again; or one that failed, never started, hangs or said it is stuck left out of the count.
 */
import { describe, expect, test } from "bun:test";
import type { InboxAgent, InboxListRow, InboxRun, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "./coordinator-types";
import { coordinatorWatchRead } from "./coordinator-watch";
import { stateOf, stuckOf, stuckReadingOf, stuckThreadsOf, threadOf, workStateOf, type CoordinatorThreadIn } from "./coordinator-view";

const NOW = Date.parse("2026-12-15T21:30:00.000Z");
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

interface Case {
  /** Words in the thread, oldest first: who, hours ago, and (to the agent) whether it took them. */
  said?: ["agent" | "person" | "tell" | "failed turn" | "start note" | "to a reviewer", number, ("waits" | "read")?][];
  steps?: [done: number, total: number];
  pulls?: { state: string; checks?: string }[];
  agent?: Partial<InboxAgent> | null;
  run?: Partial<InboxRun> | null;
  row?: Partial<InboxListRow>;
  entry?: Partial<InboxCoordinatorThread>;
  more?: Partial<CoordinatorThreadIn>;
}

function held(c: Case): CoordinatorThreadIn {
  const said = c.said ?? [["person", 40], ["agent", 30]];
  const messages = said.map(([who, ago, waits], i) => {
    const agent = who === "agent" || who === "failed turn" || who === "start note";
    return {
      id: `msg_${i}`, thread_id: "msg_0", seq: i + 1, created_at: at(ago), body: "Words.",
      author: agent ? { kind: "agent", host: "codex", session: "ses_w" } : { kind: "person" },
      ...(who === "tell" ? { coordinator_note: { kind: "tell" } } : {}),
      ...(who === "failed turn" ? { launch_note: true, turn_error: true } : {}),
      ...(who === "start note" ? { launch_note: true } : {}),
      ...(who === "to a reviewer" ? { tags: [{ host: "codex", session: "ses_r" }] } : {}),
      // Read in the thread, with no delivery of its own: the first message keeps how far, and when.
      ...(i === 0 && said.some((one) => one[2] === "read") ? { agent_checked_seq: said.length, agent_checked_at: at(0) } : {}),
      ...(!agent && !waits ? { delivery: { state: "delivered", host: "codex", session: "ses_w", at: at(ago) } } : {}),
    };
  });
  const last = messages.findLast((m) => !("coordinator_note" in m));
  const items = (c.pulls ?? []).map((p, i) => ({ key: `gh:o/r#${i + 1}`, added_at: at(20), read_at: at(10), checks: null, review: null, ...p }));
  const row = {
    thread_id: "msg_0", thread_name: "Harbor docs", subject: null, project: { id: "prj_h", name: "harbor" }, created_at: at(40), last_at: at(1), section: "quiet", waiting_since: null, run: null,
    last_agent_at: messages.findLast((m) => m.author.kind === "agent")?.created_at ?? null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 },
    sent: last?.author.kind === "person" ? { at: last.created_at, checked_at: last.delivery?.at ?? null } : null,
    session_ended: false,
    ...(c.steps ? { steps_progress: { done: c.steps[0], total: c.steps[1], doing: null, at: at(30) } } : {}),
    ...(items.length ? { pulls: { count: items.length, headline: items[0], items } } : {}),
    ...c.row,
  } as unknown as InboxListRow;
  return {
    entry: { thread_id: "msg_0", how: "started", from_message_id: null, added_at: at(40), ...c.entry },
    thread: { thread_id: "msg_0", thread_name: "Harbor docs", messages } as unknown as InboxThread,
    row, owner: { host: "codex", session: "ses_w" }, agentHere: true, steps: null,
    agent: c.agent === null ? null : ({ id: "ses_w", session: "ses_w", host: "codex", state: "idle", live: true, last_seen_at: at(0), ...c.agent } as unknown as InboxAgent),
    run: (c.run ?? null) as InboxRun | null,
    stopped: c.run?.state === "stopped",
    failed: c.run?.state === "failed",
    ...c.more,
  };
}
const merged = { state: "merged" };
const RESTARTED = { state: "stopped", stopped_by_person: false } as const;

describe("waiting, not stuck: it finished its turn and said something", () => {
  const cases: [string, Case, string][] = [
    // Both stood under Stuck on 2026-12-16 at 12:48 AM.
    ["just written to and working on it, a check failed on one of its open PRs", { said: [["person", 5], ["agent", 0.2], ["person", 0.05]], agent: { state: "working" }, run: { state: "working", since: at(0.05) }, pulls: [{ state: "open", checks: "running" }, { state: "open", checks: "failing" }], steps: [0, 6] }, "in_review"],
    ["stopped after it answered the last words, its PRs a draft, an open one and merged ones", { said: [["person", 6], ["agent", 1.5], ["tell", 1.05], ["agent", 1]], run: RESTARTED, pulls: [{ state: "draft" }, { state: "open", checks: "passing" }, merged, merged] }, "working"],
    ["idle with a step open and everything merged", { steps: [3, 4], pulls: [merged, merged] }, "working"],
    ["idle, last word \"ready, waiting for the tag\"", { steps: [4, 5] }, "working"],
    ["the same for days", { said: [["person", 200], ["agent", 190]], steps: [4, 5] }, "working"],
    ["a background Codex session after an Inbox restart", { run: RESTARTED, steps: [4, 5] }, "working"],
    ["a terminal session closed after its report", { agent: { state: "ended", live: false }, row: { session_ended: true } }, "working"],
    ["its agent is not in the list", { agent: null }, "working"],
    ["its PR waits on a review, its session gone", { run: RESTARTED, pulls: [{ state: "open", checks: "passing" }] }, "in_review"],
    ["its PR's tests fail and it said so", { pulls: [{ state: "open", checks: "failing" }] }, "in_review"],
    ["its PR was closed", { pulls: [{ state: "closed" }] }, "working"],
    ["it took the last words and had nothing to say", { said: [["person", 40], ["agent", 30], ["tell", 5]], steps: [4, 5] }, "working"],
    ["thanked when all was done, then restarted", { said: [["person", 40], ["agent", 30], ["person", 5]], steps: [5, 5], run: RESTARTED }, "working"],
    ["thanked with steps left, nothing said, then restarted", { said: [["person", 40], ["agent", 30], ["tell", 5]], steps: [4, 5], run: RESTARTED }, "working"],
    ["thanked, nothing said, its terminal closed, its PR open", { said: [["person", 40], ["agent", 30], ["person", 5]], agent: { state: "ended", live: false }, pulls: [{ state: "open" }] }, "in_review"],
    ["it did the work and never wrote", { said: [["person", 40]], steps: [5, 5], pulls: [{ state: "open" }] }, "in_review"],
    ["the same, never marked as taken, its session gone", { said: [["person", 40, "waits"]], steps: [5, 5], pulls: [{ state: "open" }], run: RESTARTED }, "in_review"],
    ["it read a tell in the thread itself", { said: [["person", 40], ["agent", 30], ["tell", 5, "read"]] }, "working"],
    ["later words were for a reviewer only", { said: [["person", 40], ["agent", 30], ["to a reviewer", 5, "waits"]], run: RESTARTED }, "working"],
    ["it goes on by itself when its plan has room", { said: [["person", 40], ["agent", 30], ["person", 5]], run: RESTARTED, row: { plan_limit: { state: "waiting" } as InboxListRow["plan_limit"] } }, "working"],
  ];
  for (const [name, c, state] of cases) test(name, () => expect([stuckOf(held(c), NOW), stateOf(held(c), NOW)]).toEqual([null, state as never]));
});

describe("stuck: it should be going on and cannot without someone", () => {
  const working = (hoursAgo: number, extra: Partial<InboxRun> = {}): Case => ({ said: [["person", 40], ["agent", 30], ["tell", hoursAgo]], agent: { state: "working" }, run: { state: "working", since: at(hoursAgo), ...extra }, row: { run: "working" } });
  const cases: [string, Case, string | null][] = [
    ["it failed", { run: { state: "failed" } }, "Failed"],
    ["it failed with its PR open", { run: { state: "failed" }, pulls: [{ state: "open" }] }, "Failed"],
    ["started and never answered", { said: [["person", 4]], row: { created_at: at(4) } }, null],
    ["started, never taken", { said: [["person", 13, "waits"]], row: { created_at: at(13) } }, null],
    ["started, gone before its first word", { said: [["person", 1]], run: RESTARTED, row: { created_at: at(1) } }, "Stopped"],
    ["took its first words, then only the Inbox's own note in its name", { said: [["person", 5], ["start note", 5]], row: { created_at: at(5) } }, null],
    ["a tell it never took, after work without a word", { said: [["person", 40], ["tell", 5, "waits"]], steps: [2, 5] }, null],
    ["its turn failed, then a restart forgot the failure", { said: [["person", 40], ["agent", 30], ["person", 5], ["failed turn", 5]], run: RESTARTED }, "Stopped"],
    ["words it never took, its session gone", { said: [["person", 40], ["agent", 30], ["person", 1, "waits"]], agent: { state: "ended", live: false } }, "agent ended"],
    ["words it has not taken for hours", { said: [["person", 40], ["agent", 30], ["tell", 4, "waits"]] }, null],
    ["hung in the middle of a command: no output for hours", working(6, { last_output_at: at(4) }), null],
    ["hung with nothing open", working(2, { silent: true, silent_since: at(1) }), null],
    ["it said so itself", { row: { ship_it: { stuck: { at: at(1), text: "The deploy key expired." } } as InboxListRow["ship_it"] } }, "The deploy key expired."],
  ];
  for (const [name, c, why] of cases) test(name, () => expect([stuckOf(held(c), NOW), stateOf(held(c), NOW)]).toEqual([{ why }, "stuck"]));

  test("not yet: a long command still printing, a turn just begun in a quiet thread, a turn nobody can time, a start still young", () => {
    expect(stuckOf(held(working(6, { last_output_at: at(0.5) })), NOW)).toBeNull();
    expect(stuckOf(held(working(0.2)), NOW)).toBeNull();
    expect(stuckOf(held({ agent: { state: "working" } }), NOW)).toBeNull();
    expect(stuckOf(held({ said: [["person", 2]], row: { created_at: at(2) } }), NOW)).toBeNull();
    // Its host cannot tell what it writes.
    expect(stuckOf(held(working(6)), NOW)).toBeNull();
    // Busy in another of its threads: that turn says nothing of this one.
    expect(stuckOf(held({ ...working(6, { last_output_at: at(5) }), more: { agentHere: false } }), NOW)).toBeNull();
  });

  test("just after the Inbox started, a session not heard from yet is not called gone; the person's own Stop is", () => {
    const cut: Case = { said: [["person", 40], ["agent", 30], ["tell", 1, "waits"]], more: { reconnecting: true } };
    expect(stuckOf(held({ ...cut, run: RESTARTED }), NOW)).toBeNull();
    expect(stuckOf(held({ ...cut, run: { state: "stopped", stopped_by_person: true } }), NOW)).toEqual({ why: "Stopped" });
  });
});

test("marked done or archived, nobody waits on it: not stuck, whatever its session says", () => {
  const failed: Case = { run: { state: "failed" }, steps: [4, 5], pulls: [merged] };
  expect(stuckOf(held(failed), NOW)).toEqual({ why: "Failed" });
  expect(stuckOf(held({ ...failed, entry: { done_at: at(1) } }), NOW)).toBeNull();
  expect(stuckOf(held({ ...failed, row: { resolved_at: at(1) } }), NOW)).toBeNull();
});

test("the notices: an agent at rest with the last word is not told as stale; one whose last line is only the Inbox's note in its name, or that the list does not have, still is", () => {
  const told = (c: Case) => coordinatorWatchRead(held(c), null, NOW, false, NOW).state;
  expect(told({})).not.toBe("stale");
  expect(told({ said: [["person", 5], ["start note", 5]], row: { created_at: at(5) } })).toBe("stale");
  expect(told({ agent: null })).toBe("stale");
});

describe("Quiet", () => {
  test("one put in Quiet is in no other count, stuck or not; a question for the person still needs them, and one marked done stays done", () => {
    const quiet = { quiet_at: at(1) };
    expect(stateOf(held({ entry: quiet }), NOW)).toBe("quiet");
    const failed = held({ entry: quiet, run: { state: "failed" } });
    expect([stateOf(failed, NOW), workStateOf(failed, NOW)]).toEqual(["quiet", "stuck"]);
    expect(stateOf(held({ entry: quiet, row: { questions: { open: 1, actions: 0, prompt: null } } }), NOW)).toBe("needs_person");
    // A step left waiting does not: the coordinator who put it in Quiet looked.
    expect(stateOf(held({ entry: quiet, row: { steps_waiting: true } }), NOW)).toBe("quiet");
    expect(stateOf(held({ entry: { ...quiet, done_at: at(1) } }), NOW)).toBe("done");
  });
});

describe("corrected by the coordinator (`correct`)", () => {
  const stuck: Case = { said: [["person", 40], ["agent", 30], ["tell", 4, "waits"]] };
  const landed: Case = { steps: [5, 5], pulls: [merged] };
  // Corrected 3 hours ago, held to why it read stuck then: words it has not taken, its session alive.
  const waiting = { corrected: { as: "waiting" as const, why: "Waits for Friday's release.", at: at(3), stuck: stuckReadingOf(held(stuck), NOW)!.key } };
  const working = { corrected: { as: "working" as const, at: at(0.5) } };

  test("waiting: read stuck, it stands under Working and leaves the stuck count; working: read merged, the same", () => {
    expect([stateOf(held(stuck), NOW), stateOf(held(landed), NOW)]).toEqual(["stuck", "merged"]);
    const t = held({ ...stuck, entry: waiting });
    expect(stateOf(t, NOW)).toBe("working");
    expect(stuckThreadsOf([t], NOW)).toEqual({});
    expect(threadOf(t, NOW).corrected).toEqual({ as: "waiting", why: "Waits for Friday's release.", at: at(3) });
    expect(stateOf(held({ ...landed, entry: working }), NOW)).toBe("working");
  });

  test("it ends by itself when its agent does something new: a message, a step, a PR", () => {
    const after = (c: Case) => stateOf(held({ ...c, entry: working }), NOW);
    expect(after({ ...landed, said: [["person", 40], ["agent", 0.2]] })).toBe("merged");
    expect(after({ ...landed, row: { steps_progress: { done: 5, total: 5, doing: null, at: at(0.1) } } as Partial<InboxListRow> })).toBe("merged");
    expect(after({ ...landed, pulls: [{ ...merged, added_at: at(0.1) } as never] })).toBe("merged");
    const t = held({ ...landed, said: [["person", 40], ["agent", 0.2]], entry: working });
    expect(threadOf(t, NOW).corrected).toBeUndefined();
  });

  test("never hides what needs the person or a real failure", () => {
    expect(stateOf(held({ run: { state: "failed" }, entry: waiting }), NOW)).toBe("stuck");
    expect(stateOf(held({ ...stuck, entry: waiting, row: { questions: { open: 1, actions: 0, prompt: null } } as Partial<InboxListRow> }), NOW)).toBe("needs_person");
    expect(stateOf(held({ ...landed, entry: working, row: { questions: { open: 1, actions: 1, prompt: null } } as Partial<InboxListRow> }), NOW)).toBe("needs_person");
    expect(stateOf(held({ ...landed, entry: { ...working, done_at: at(0.1) } }), NOW)).not.toBe("working");
  });

  test("a new problem after it ends it: the agent says it is stuck, a later turn hangs, new words its ended session cannot take", () => {
    const said = { ship_it: { at: at(20), agent: { host: "codex", session: "ses_w" }, instruction_id: "x", stuck: { at: at(1), text: "Cannot push: the deploy key expired." } } } as unknown as Partial<InboxListRow>;
    expect(stateOf(held({ ...stuck, row: said, entry: waiting }), NOW)).toBe("stuck");
    const hangs: Case = { said: [["person", 40], ["agent", 30], ["tell", 4, "read"]], agent: { state: "working" }, run: { state: "working", since: at(2), silent: true, silent_since: at(1) }, row: { run: "working" } as Partial<InboxListRow> };
    expect(stateOf(held({ ...hangs, entry: waiting }), NOW)).toBe("stuck");
    const ended: Case = { said: [["person", 40], ["agent", 30], ["tell", 4, "waits"], ["person", 2, "waits"]], agent: { state: "ended", live: false }, row: { session_ended: true } as Partial<InboxListRow> };
    expect(stateOf(held({ ...ended, entry: waiting }), NOW)).toBe("stuck");
    // The same reason as corrected, hours on: it still holds.
    expect(stateOf(held({ ...stuck, entry: waiting }), NOW + 5 * HOUR)).toBe("working");
  });

  test("what may not be corrected reads as a real problem; a start not taken, or words a live session has not taken yet, may", () => {
    const real = (c: Case) => stuckReadingOf(held(c), NOW)?.real;
    expect(real({ run: { state: "failed" } })).toBe(true);
    expect(real({ said: [["person", 40], ["agent", 30], ["tell", 6, "waits"]], agent: { state: "working" }, run: { state: "working", since: at(6), last_output_at: at(4) }, row: { run: "working" } as Partial<InboxListRow> })).toBe(true);
    expect(real({ row: { ship_it: { stuck: { at: at(1), text: "The deploy key expired." } } } as unknown as Partial<InboxListRow> })).toBe(true);
    expect(real({ said: [["person", 40], ["agent", 30], ["person", 1, "waits"]], agent: { state: "ended", live: false } })).toBe(true);
    expect(real(stuck)).toBe(false);
    expect(real({ said: [["person", 4]], row: { created_at: at(4) } as Partial<InboxListRow> })).toBe(false);
  });
});
