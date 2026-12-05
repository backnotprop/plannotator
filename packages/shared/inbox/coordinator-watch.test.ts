/**
 * The coordinator watch's reading of a held thread (coordinator-watch.ts) and the words it hands the coordinator
 * (coordinator-watch-words.ts). What regresses if one fails: a coordinator woken for a state it was already told (or a
 * stopped or running agent), not woken for a new question or a new finished turn, nudged about a finished thread whose
 * agent only left the Agents list, its own tells counted as movement, or a note or recap that grows with its threads.
 * The clock is always given; never the real one.
 */
import { describe, expect, test } from "bun:test";
import type { InboxAgent, InboxListRow, InboxRun, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "./coordinator-types";
import type { CoordinatorThreadIn } from "./coordinator-view";
import { coordinatorMovedAt, coordinatorWatchNews, coordinatorWatchRead } from "./coordinator-watch";
import { COORDINATOR_RECAP_LINES, COORDINATOR_WATCH_NOTE_LINES, coordinatorRecap, coordinatorWatchLine, coordinatorWatchNote, type CoordinatorWatchThread } from "./coordinator-watch-words";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();
const AGENT = { kind: "agent", host: "codex", session: "ses_worker", name: "Codex" } as const;
const PERSON = { kind: "person" } as const;

type Msg = { id: string; seq: number; author: object; body: string; created_at: string; questions?: object[]; coordinator_note?: object };
const message = (id: string, seq: number, author: object, body: string, hoursAgo: number, extra: Partial<Msg> = {}): Msg => ({ id, seq, author, body, created_at: at(hoursAgo), ...extra });
const openQuestion = (messageId: string, state = "open") => ({ message_id: messageId, key: "q1", kind: "single", prompt: "Round half up or half even?", state, answer: null, revision: 0, sent_revision: 0, picked_at: null, sent_reply_id: null, superseded_by: null });
const threadOf = (messages: Msg[]): InboxThread => ({ thread_id: "msg_led", project: { name: "ledger" }, subject: null, thread_name: "Ledger rounding bug", messages: messages.map((m) => ({ thread_id: "msg_led", ...m })) }) as unknown as InboxThread;
const rowOf = (extra: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: "msg_led",
    project: { id: "prj_l", name: "ledger" },
    thread_name: "Ledger rounding bug",
    subject: null,
    created_at: at(40),
    last_at: at(1),
    last_agent_at: at(1),
    section: "quiet",
    waiting_since: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 },
    sent: null,
    session_ended: false,
    unseen: 0,
    ...extra,
  }) as unknown as InboxListRow;
const entry = (extra: Partial<InboxCoordinatorThread> = {}): InboxCoordinatorThread => ({ thread_id: "msg_led", how: "started", from_message_id: null, added_at: at(48), ...extra });
const agentIn = (state: "idle" | "working", live = true) => ({ id: "agt_1", session: "ses_worker", host: "codex", state, live, waiting: 0, started_at: at(40), last_seen_at: at(1), project: null }) as unknown as InboxAgent;
const run = (state: InboxRun["state"], extra: Partial<InboxRun> = {}) => ({ state, launch_id: "lch_1", agent: "codex", project: "ledger", folder: "/x", since: at(0.5), again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null, ...extra }) as InboxRun;

function held(messages: Msg[], more: Partial<CoordinatorThreadIn> = {}, row: Partial<InboxListRow> = {}): CoordinatorThreadIn {
  return { entry: entry(), thread: threadOf(messages), row: rowOf(row), owner: { host: "codex", session: "ses_worker" }, agent: agentIn("idle"), agentHere: true, steps: null, ...more };
}
/** Asking the person: the questions in `ids` (oldest first; the first one answered when `firstAnswered`). */
const asking = (ids: string[] = ["msg_q"], firstAnswered = false) =>
  held(
    [message("msg_led", 1, PERSON, "Fix it.", 5), ...ids.map((id, i) => message(id, i + 2, AGENT, "Which rounding?", 1, { questions: [openQuestion(id, firstAnswered && i === 0 ? "sent" : "open")] }))],
    {},
    { waiting_since: at(1), questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Round half up or half even?", actions: 0 } as unknown as InboxListRow["questions"] },
  );

describe("what a held thread is now", () => {
  test("each state the watch tells, and the ones it never does", () => {
    const needs = coordinatorWatchRead(asking(), null, NOW);
    expect([needs.state, needs.key, needs.change]).toEqual(["needs_person", "msg_q/q1", { kind: "needs_person", asks: "Round half up or half even?" }]);

    const failed = coordinatorWatchRead(held([message("msg_led", 1, PERSON, "Fix it.", 1)]), run("failed", { cause: "codex is not signed in" }), NOW);
    expect([failed.state, failed.change]).toEqual(["failed", { kind: "failed", why: "codex is not signed in" }]);

    const finished = coordinatorWatchRead(held([message("msg_led", 1, PERSON, "Fix it.", 2), message("msg_done", 2, AGENT, "PR #96 is up.", 1)]), null, NOW);
    expect([finished.state, finished.key]).toEqual(["finished", "msg_done"]);
    // A launched session whose process ended after its turn is finished too.
    expect(coordinatorWatchRead(held([message("msg_done", 2, AGENT, "Done.", 1)], { agent: agentIn("idle", false) }), null, NOW).state).toBe("finished");

    // Working now, or still starting: not news. Stopped (by the person or the coordinator): not news either.
    expect(coordinatorWatchRead(held([message("msg_led", 1, PERSON, "Fix it.", 1)], { agent: agentIn("working") }), null, NOW).state).toBe("running");
    expect(coordinatorWatchRead(held([message("msg_led", 1, PERSON, "Fix it.", 0.1)]), run("starting"), NOW).state).toBe("running");
    expect(coordinatorWatchRead(held([message("msg_done", 2, AGENT, "Done.", 1)], { stopped: true }), run("stopped"), NOW).state).toBe("stopped");
  });

  test("three quiet hours: stale while it works, measured on the given clock; a finished thread is not stale", () => {
    const working = (hoursAgo: number) => held([message("msg_led", 1, PERSON, "Fix it.", hoursAgo)], { entry: entry({ added_at: at(hoursAgo) }), agent: agentIn("working") }, { last_agent_at: at(hoursAgo) });
    expect(coordinatorWatchRead(working(2.9), null, NOW).state).toBe("running");
    const stale = coordinatorWatchRead(working(3), null, NOW);
    expect([stale.state, stale.change]).toEqual(["stale", { kind: "stale", hours: 3 }]);
    expect(coordinatorWatchRead(held([message("msg_done", 2, AGENT, "Done.", 5)], {}, { last_agent_at: at(5) }), null, NOW).state).toBe("finished");
  });

  test("a coordinator's own words in a thread are not movement", () => {
    const quiet = held([message("msg_led", 1, PERSON, "Fix it.", 4)], { entry: entry({ added_at: at(4) }) }, { last_agent_at: at(4) });
    const told = held([message("msg_led", 1, PERSON, "Fix it.", 4), message("msg_tell", 2, PERSON, "Where does it stand?", 0.2, { coordinator_note: { coordinator: "coo_x", name: "Release desk", host: "claude-code", kind: "tell" } })], { entry: entry({ added_at: at(4) }) }, { last_agent_at: at(4) });
    expect(coordinatorMovedAt(told)).toBe(coordinatorMovedAt(quiet));
  });
});

describe("news: each state told once", () => {
  const needs = coordinatorWatchRead(asking(["msg_q1", "msg_q2"]), null, NOW);
  test("never told: news; told this state for the same reason: not; a new question: news again; an older one answered: not", () => {
    expect(coordinatorWatchNews(needs, null)).toBe(true);
    const told = { state: "needs_person", key: needs.key, at: at(0.5) };
    expect(coordinatorWatchNews(needs, told)).toBe(false);
    expect(coordinatorWatchNews(coordinatorWatchRead(asking(["msg_q1", "msg_q2", "msg_q3"]), null, NOW), told)).toBe(true);
    expect(coordinatorWatchNews(coordinatorWatchRead(asking(["msg_q1", "msg_q2"], true), null, NOW), told)).toBe(false);
    // Running or stopped are never news, whatever was told before.
    expect(coordinatorWatchNews(coordinatorWatchRead(held([], { stopped: true }), run("stopped"), NOW), { state: "needs_person", key: "x", at: at(1) })).toBe(false);
  });

  test("a finished thread that has not moved since is not stale news when its agent leaves the Agents list", () => {
    const gone = held([message("msg_done", 2, AGENT, "Done.", 5)], { agent: null, owner: null, entry: entry({ added_at: at(6) }) }, { last_agent_at: at(5) });
    const read = coordinatorWatchRead(gone, null, NOW);
    expect(read.state).toBe("stale");
    expect(coordinatorWatchNews(read, { state: "finished", key: "msg_done", at: at(4.9) })).toBe(false);
    // Told finished before its last movement: that quiet is news.
    expect(coordinatorWatchNews(read, { state: "finished", key: "msg_old", at: at(5.5) })).toBe(true);
  });
});

describe("the words stay bounded", () => {
  const thread = (i: number): CoordinatorWatchThread => ({ id: `msg_${i}`, name: `Thread ${i} ${"x".repeat(200)}`, agent: "Codex", project: "ledger", steps: { done: 2, total: 5 } });

  test("a note names at most its cap of threads, then where the rest are; a long name or question is cut", () => {
    const lines = Array.from({ length: 14 }, (_, i) => coordinatorWatchLine(thread(i), { kind: "needs_person", asks: "q".repeat(500) }));
    for (const line of lines) expect(line.length).toBeLessThan(360);
    const note = coordinatorWatchNote(lines).split("\n");
    expect(note.filter((l) => l.startsWith("Needs the person:"))).toHaveLength(COORDINATOR_WATCH_NOTE_LINES);
    expect(note.some((l) => l.includes("4 more") && l.includes("plannotator inbox coordinator list"))).toBe(true);
    // Every line names its thread's id, so the coordinator can act without a list call.
    expect(lines[3]).toContain("msg_3");
  });

  test("the recap counts every thread and lists at most its cap of the ones that moved, newest first", () => {
    const threads = Array.from({ length: 12 }, (_, i) => ({ thread: thread(i), state: (i < 2 ? "needs_person" : "working") as "needs_person" | "working", moved_at: NOW - i * H }));
    const recap = coordinatorRecap({ threads, started: { open: 3, limit: 4 }, since: { at: NOW - 10.5 * H, mine: true } }).split("\n");
    expect(recap[0]).toContain("2 need the person");
    expect(recap[0]).toContain("10 working");
    expect(recap[0]).toContain("3 of 4");
    const listed = recap.filter((l) => /^\[msg_\d+ /.test(l));
    expect(listed).toHaveLength(COORDINATOR_RECAP_LINES);
    expect(listed[0]).toContain("msg_0");
    // 11 moved since (msg_0 to msg_10), 8 shown.
    expect(recap.at(-1)).toContain("3 more");
    // Nothing moved since its last message: the counts alone.
    expect(coordinatorRecap({ threads, started: { open: 3, limit: 4 }, since: { at: NOW, mine: true } }).split("\n")).toHaveLength(1);
  });
});
