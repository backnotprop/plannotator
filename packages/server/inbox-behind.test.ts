/**
 * Fallen behind's server side: what the Inbox already keeps becomes the list, and Nudge sends each thread's live
 * session one note through Tidy's notes, checked again at the press. A stand-in store; no Inbox runs.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";
import { behindNudgeText } from "@plannotator/shared/inbox/behind";
import { INBOX_ANSWER_IN_THREAD, inboxWakeText } from "@plannotator/shared/inbox/connection";
import { createInboxBehind, tidyWakeBody, tidyWakeSubject } from "./inbox-behind";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const id = (n: number) => `msg_01JZ${String(n).padStart(22, "0")}`;

function row(n: number, over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id(n),
    subject: `Thread ${n}`,
    thread_name: null,
    created_at: ago(200),
    last_at: ago(100),
    last_agent_at: ago(100),
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: 0, holds_up: [], prompt: null },
    section: "quiet",
    ...over,
  } as unknown as InboxListRow;
}

type Signals = { conflict: boolean | null; pushedAt: string | null; changesRequestedAt: string | null };
type Read = { checks: "passing" | "failing" | "running" | null; review?: string | null; signals?: Signals | null; problem?: unknown } | undefined;

function world(rows: InboxListRow[], opts: { pulls?: InboxThreadPull[]; steps?: InboxSteps[]; ended?: Set<string>; resumes?: boolean; stepsOn?: boolean; busy?: Set<string>; idle?: number; read?: Read; notes?: InboxMessage[] } = {}) {
  const notes: InboxMessage[] = opts.notes ?? [];
  const store = {
    allSteps: () => opts.steps ?? [],
    allThreadPulls: () => opts.pulls ?? [],
    tidyNotes: () => notes,
    threadOwner: (thread: string) => ({ host: "pi", session: `s-${thread}` }),
    sendTidy: (input: { run: string; to: { host: string; session: string }; threadIds: readonly string[]; body: string; idempotency_key: string }) => {
      const note = { id: `msg_note${notes.length}`, thread_id: input.threadIds[0]!, body: input.body, to: input.to, idempotency_key: input.idempotency_key, created_at: new Date(NOW).toISOString(), tidy: { id: input.run, wake: true } } as unknown as InboxMessage;
      notes.push(note);
      return { notes: [note], replayed: false };
    },
  };
  const behind = createInboxBehind({
    store,
    rows: () => rows,
    stepsWaiting: () => false,
    stepsOn: () => opts.stepsOn ?? true,
    // The reader has a current answer by default: no checks reported, mergeable, last pushed when the agent last wrote.
    pullLive: () => ("read" in opts ? opts.read : { checks: null, review: null, signals: { conflict: false, pushedAt: ago(100), changesRequestedAt: null } }),
    isSessionLive: () => true,
    busy: (session) => opts.busy?.has(session) ?? false,
    idleSince: () => opts.idle ?? null,
    reachFor: () => (session) => (opts.ended?.has(session) ? null : "wakes"),
    resumes: () => opts.resumes ?? false,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    now: () => NOW,
  });
  return { behind, notes };
}

const pull = (thread: string, state: InboxThreadPull["state"], n = 212): InboxThreadPull =>
  ({ id: `${thread}:github.com/harbor/app#${n}`, project_id: "prj_x", thread_id: thread, pull: `github.com/harbor/app#${n}`, url: "", added_by: "agent", added_at: ago(150), state, title: "", base: null, head: null, read_at: null }) as unknown as InboxThreadPull;
const steps = (thread: string, done: number, total: number, at = ago(100)): InboxSteps =>
  ({ id: "stp_x", project_id: "prj_x", thread_id: thread, agent: { kind: "agent", host: "pi", session: `s-${thread}` }, updated_at: at, steps: Array.from({ length: total }, (_, i) => ({ step: `Step ${i}`, status: i < done ? "done" : "todo", note: null, at })) }) as unknown as InboxSteps;

describe("the list", () => {
  test("from stored PRs, checklists and the never-list", async () => {
    const rows = [
      row(1),
      row(2),
      row(3, { resolved_at: ago(50) }),
      row(4, { snoozed: { until: ago(-24), at: ago(10) } }),
      row(5, { questions: { open: 1, picked: 0, stopped: 0, holds_up: [], prompt: "Ship it?" } } as never),
      row(6),
    ];
    const { behind } = world(rows, {
      pulls: [pull(id(1), "draft"), pull(id(3), "draft"), pull(id(4), "draft"), pull(id(5), "open")],
      steps: [steps(id(2), 3, 6), steps(id(6), 4, 4)],
    });
    const res = await behind.route(new Request("http://127.0.0.1/api/inbox/behind"), new URL("http://127.0.0.1/api/inbox/behind"));
    const body = (await res!.json()) as { count: number; rows: { id: string; signal: { kind: string }; age: string }[] };
    expect(body.rows.map((r) => [r.id, r.signal.kind, r.age])).toEqual([
      [id(1), "pr", "4d"],
      [id(2), "steps", "4d"],
      [id(6), "done", "4d"],
    ]);
    expect(body.count).toBe(3);
  });

  test("another site's page cannot read it", async () => {
    const { behind } = world([row(1)]);
    const res = await behind.route(new Request("http://127.0.0.1:1/api/inbox/behind", { headers: { origin: "https://elsewhere.example", "sec-fetch-site": "cross-site" } }), new URL("http://127.0.0.1:1/api/inbox/behind"));
    expect(res!.status).toBe(403);
  });

  test("never a thread that waits on the person in any section: stopped on a permission prompt, holding, waiting, tagged", () => {
    const rows = (["stopped", "holding", "waiting", "tagged"] as const).map((section, i) => row(i + 1, { section }));
    const { behind } = world(rows, { pulls: rows.map((r) => pull(r.thread_id, "draft")) });
    expect(behind.answer().rows).toEqual([]);
  });

  test("never a session working now, nor one whose last turn ended under 2 hours ago", () => {
    const busy = world([row(1)], { pulls: [pull(id(1), "draft")], busy: new Set([`s-${id(1)}`]) });
    expect(busy.behind.answer().rows).toEqual([]);
    const justIdle = world([row(1)], { steps: [steps(id(1), 2, 7)], idle: NOW - 3_600_000 });
    expect(justIdle.behind.answer().rows).toEqual([]);
  });

  test("an open PR the reader has no current answer for is never listed: no read yet, or a failed read", () => {
    for (const read of [undefined, { checks: "failing" as const, problem: "signed_out" }]) {
      const { behind } = world([row(1)], { pulls: [pull(id(1), "open")], read });
      expect(behind.answer().rows).toEqual([]);
    }
  });

  test("a push counts as the agent moving: pushed an hour ago, a quiet checklist is not listed", () => {
    const read: Read = { checks: null, review: null, signals: { conflict: false, pushedAt: ago(1), changesRequestedAt: null } };
    expect(world([row(1)], { pulls: [pull(id(1), "draft")], steps: [steps(id(1), 2, 7)], read }).behind.answer().rows).toEqual([]);
  });

  test("the reader's facts reach the rule: a conflict, and changes requested only while the review still asks", () => {
    const conflict: Read = { checks: null, review: null, signals: { conflict: true, pushedAt: ago(5), changesRequestedAt: null } };
    expect(world([row(1, { last_agent_at: ago(5) })], { pulls: [pull(id(1), "open")], read: conflict }).behind.answer().rows[0]?.reason).toContain("conflict");
    const asks: Read = { checks: null, review: "changes_requested", signals: { conflict: false, pushedAt: ago(10), changesRequestedAt: ago(6) } };
    expect(world([row(1, { last_agent_at: ago(5) })], { pulls: [pull(id(1), "open")], read: asks }).behind.answer().rows[0]?.signal).toMatchObject({ why: "changes" });
    // Approved since: the old request is no reason.
    const approved: Read = { ...asks, review: "approved" };
    expect(world([row(1, { last_agent_at: ago(5) })], { pulls: [pull(id(1), "open")], read: approved }).behind.answer().rows).toEqual([]);
  });

  test("the list row says the agent's newest message is unread: finished work left open is not listed for it, an unfinished checklist still is", () => {
    const unread = { last_author: "agent", unseen: 1, section: "new" } as Partial<InboxListRow>;
    const rows = [row(1, unread), row(2, unread), row(3, { last_author: "agent", unseen: 0 } as Partial<InboxListRow>)];
    const { behind } = world(rows, { steps: [steps(id(1), 4, 4), steps(id(2), 2, 7), steps(id(3), 4, 4)] });
    expect(behind.answer().rows.map((r) => [r.id, r.signal.kind])).toEqual([
      [id(2), "steps"],
      [id(3), "done"],
    ]);
  });

  test("a checklist's nudges count from its last change: an agent that answers each nudge without changing it reaches Nudged 3×", () => {
    const nudge = (n: number, at: string) => ({ id: `msg_n${n}`, thread_id: id(1), created_at: at, tidy: { id: `ndg_${n}`, wake: true } }) as unknown as InboxMessage;
    const notes = [nudge(1, ago(30)), nudge(2, ago(20)), nudge(3, ago(5))];
    const { behind } = world([row(1, { last_at: ago(4), last_agent_at: ago(4) })], { steps: [steps(id(1), 2, 7, ago(48))], notes });
    expect(behind.answer().rows.map((r) => [r.action, r.nudged])).toEqual([["stuck", 3]]);
  });

  test("with the Checklist switch off, no checklist is a reason", () => {
    const { behind } = world([row(1), row(2)], { steps: [steps(id(1), 3, 6), steps(id(2), 4, 4)], stepsOn: false });
    expect(behind.answer().rows).toEqual([]);
  });

  test("an ended session the Inbox cannot bring back stays listed but holds no count, and a press sends nothing", () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")], ended: new Set([`s-${id(1)}`]), resumes: false });
    const answer = behind.answer();
    expect(answer.rows.map((r) => r.action)).toEqual(["none"]);
    expect(answer.count).toBe(0);
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k1" })).toEqual({ nudged: [], skipped: [id(1)] });
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k2", resume: true })).toEqual({ nudged: [], skipped: [id(1)] });
    expect(notes).toHaveLength(0);
  });
});

describe("Resume", () => {
  test("sends the ended session the same Inbox note a Nudge does (what its launch starts it again for), never a reply in the person's name", () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")], ended: new Set([`s-${id(1)}`]), resumes: true });
    const verdict = behind.answer().rows[0]!;
    expect(verdict.action).toBe("resume");
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "r1", resume: true })).toEqual({ nudged: [id(1)], skipped: [] });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.to).toEqual({ host: "pi", session: `s-${id(1)}` });
    expect(notes[0]!.tidy?.id.startsWith("ndg_")).toBe(true);
    expect(notes[0]!.reply_to ?? null).toBeNull();
    expect(notes[0]!.body).toBe(behindNudgeText(verdict.reason));
    // While it starts: Nudged, no second Resume.
    expect(behind.answer().rows[0]?.action).toBe("nudged");
  });

  test("a Nudge press never writes to an ended session (that would start a paid session): it is skipped and its row redraws as ended", async () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")], ended: new Set([`s-${id(1)}`]), resumes: true });
    const res = await behind.route(new Request("http://127.0.0.1/api/inbox/behind/nudge", { method: "POST", body: JSON.stringify({ threads: [id(1)], idempotency_key: "n1" }) }), new URL("http://127.0.0.1/api/inbox/behind/nudge"));
    const body = (await res!.json()) as { nudged: string[]; skipped: string[]; rows: { id: string; action: string; ended: boolean }[] };
    expect(body.nudged).toEqual([]);
    expect(body.skipped).toEqual([id(1)]);
    expect(body.rows).toEqual([expect.objectContaining({ id: id(1), action: "resume", ended: true })]);
    expect(notes).toHaveLength(0);
  });

  test("Nudge all with a stale list: the threads whose sessions ended since the read are skipped, the live ones nudged", () => {
    const ended = new Set<string>();
    const { behind, notes } = world([row(1), row(2), row(3)], { pulls: [pull(id(1), "draft"), pull(id(2), "draft"), pull(id(3), "draft")], ended, resumes: true });
    // The dialog read three live rows, all Nudge.
    const read = behind.answer().rows.map((r) => r.id);
    expect(behind.answer().rows.map((r) => r.action)).toEqual(["nudge", "nudge", "nudge"]);
    // Then two sessions ended (no store line moves the list), and the person pressed Nudge all on what was drawn.
    ended.add(`s-${id(1)}`);
    ended.add(`s-${id(3)}`);
    expect(behind.nudge({ threads: read, idempotency_key: "all" })).toEqual({ nudged: [id(2)], skipped: [id(1), id(3)] });
    expect(notes.map((n) => n.to?.session)).toEqual([`s-${id(2)}`]);
  });

  test("a Resume names exactly one thread, and reaches only a row that offers Resume", () => {
    const { behind, notes } = world([row(1), row(2)], { pulls: [pull(id(1), "draft"), pull(id(2), "draft")], ended: new Set([`s-${id(1)}`]), resumes: true });
    expect(() => behind.nudge({ threads: [id(1), id(2)], idempotency_key: "r", resume: true })).toThrow();
    // A live row is a Nudge, never a Resume.
    expect(behind.nudge({ threads: [id(2)], idempotency_key: "r2", resume: true })).toEqual({ nudged: [], skipped: [id(2)] });
    expect(notes).toHaveLength(0);
  });
});

describe("the wake's title", () => {
  const store = { threadShortName: (t: string) => (t === "named" ? "Harbor deploy window" : null), threadSubject: (t: string) => (t === "bare" ? null : "Fix the fern-api build") };
  test("a Nudge is titled with its thread; a Tidy and a Combine keep their own", () => {
    expect(tidyWakeSubject(store, { thread_id: "named", tidy: { id: "ndg_x", wake: true } })).toBe("Harbor deploy window");
    expect(tidyWakeSubject(store, { thread_id: "other", tidy: { id: "ndg_x", wake: true } })).toBe("Fix the fern-api build");
    expect(tidyWakeSubject(store, { thread_id: "named", tidy: { id: "tdy_x", wake: true } })).toBe("Tidy");
    expect(tidyWakeSubject(store, { thread_id: "named", tidy: { id: "cmb_x", wake: true } })).toBe("Combine");
  });

  test("a Nudge's wake says how to answer in its thread, right under the line with the note's id; a Tidy's does not, and the stored words stay", () => {
    const words = behindNudgeText("PR #212 has not moved for 4 days");
    const wake = (run: string) => inboxWakeText({ id: "msg_note1", subject: "Harbor deploy window", body: tidyWakeBody({ tidy: { id: run, wake: true } }, words), tidy: true }).split("\n");
    const nudge = wake("ndg_x");
    expect(nudge[0]).toBe("Plannotator Inbox: Harbor deploy window (msg_note1)");
    expect(nudge[1]).toBe(`${words} ${INBOX_ANSWER_IN_THREAD}`);
    expect(wake("tdy_x")[1]).toBe(words);
    expect(words).not.toContain(INBOX_ANSWER_IN_THREAD);
  });
});

describe("Nudge", () => {
  const post = (body: unknown) => new Request("http://127.0.0.1/api/inbox/behind/nudge", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const url = new URL("http://127.0.0.1/api/inbox/behind/nudge");

  test("sends each thread's session the reason, as a Tidy note with its own run; then it shows Nudged and leaves the count", async () => {
    const { behind, notes } = world([row(1), row(2)], { pulls: [pull(id(1), "draft")], steps: [steps(id(2), 3, 6)] });
    const res = await behind.route(post({ threads: [id(1), id(2)], idempotency_key: "all-1" }), url);
    const body = (await res!.json()) as { nudged: string[]; count: number; rows: { action: string }[] };
    expect(body.nudged).toEqual([id(1), id(2)]);
    // Each note carries its own thread's reason, to its own thread's session.
    expect(notes.map((n) => [n.thread_id, n.to?.session])).toEqual([
      [id(1), `s-${id(1)}`],
      [id(2), `s-${id(2)}`],
    ]);
    expect(notes[0]!.body).toContain("#212");
    expect(notes[1]!.body).toContain("3 of 6");
    expect(notes.every((n) => n.tidy?.id.startsWith("ndg_"))).toBe(true);
    expect(body.rows.map((r) => r.action)).toEqual(["nudged", "nudged"]);
    expect(body.count).toBe(0);
  });

  test("a replayed press writes nothing more", () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")] });
    behind.nudge({ threads: [id(1)], idempotency_key: "k" });
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k" })).toEqual({ nudged: [id(1)], skipped: [] });
    expect(notes).toHaveLength(1);
  });

  test("a thread no longer behind when pressed is skipped", () => {
    const rows = [row(1)];
    const { behind, notes } = world(rows, { pulls: [pull(id(1), "draft")] });
    rows[0] = row(1, { last_agent_at: ago(0.5) });
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k" })).toEqual({ nudged: [], skipped: [id(1)] });
    expect(notes).toHaveLength(0);
  });

  test("a thread nudged 3 times still takes the person's own press", () => {
    const old = [30, 20, 5].map((hours, i) => ({ id: `msg_old${i}`, thread_id: id(1), body: "", to: { host: "pi", session: `s-${id(1)}` }, idempotency_key: `old${i}:${id(1)}`, created_at: ago(hours), tidy: { id: `ndg_old${i}`, wake: true } }) as unknown as InboxMessage);
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")], notes: old });
    expect(behind.answer().rows[0]?.action).toBe("stuck");
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k" })).toEqual({ nudged: [id(1)], skipped: [] });
    expect(notes).toHaveLength(4);
  });

  test("a thread just nudged is not nudged again", () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")] });
    behind.nudge({ threads: [id(1)], idempotency_key: "a" });
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "b" })).toEqual({ nudged: [], skipped: [id(1)] });
    expect(notes).toHaveLength(1);
  });

  test("refuses a press with no key or no thread ids", () => {
    const { behind } = world([row(1)]);
    expect(() => behind.nudge({ threads: [id(1)] })).toThrow();
    expect(() => behind.nudge({ threads: ["nope"], idempotency_key: "k" })).toThrow();
  });
});
