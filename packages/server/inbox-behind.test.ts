/**
 * Fallen behind's server side: what the Inbox already keeps becomes the list, and Nudge sends each thread's live
 * session one note through Tidy's notes, checked again at the press. A stand-in store; no Inbox runs.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";
import { createInboxBehind } from "./inbox-behind";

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

function world(rows: InboxListRow[], opts: { pulls?: InboxThreadPull[]; steps?: InboxSteps[]; ended?: Set<string>; resumes?: boolean } = {}) {
  const notes: InboxMessage[] = [];
  const store = {
    message: (m: string) => notes.find((n) => n.id === m) ?? null,
    threadMessageIds: () => [],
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
    pullLive: () => null,
    isSessionLive: () => true,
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

  test("an ended session offers Resume with the message a reply answers, and is never nudged", async () => {
    const { behind, notes } = world([row(1)], { pulls: [pull(id(1), "draft")], ended: new Set([`s-${id(1)}`]), resumes: true });
    expect(behind.answer().rows[0]?.action).toBe("resume");
    expect(behind.nudge({ threads: [id(1)], idempotency_key: "k1" })).toEqual({ nudged: [], skipped: [id(1)] });
    expect(notes).toHaveLength(0);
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
    expect(notes.map((n) => [n.thread_id, n.to?.session, n.body])).toEqual([
      [id(1), `s-${id(1)}`, "This thread looks unfinished: PR #212 has not moved for 4 days. Pick it up, or say here where it stands."],
      [id(2), `s-${id(2)}`, "This thread looks unfinished: its checklist is at 3 of 6. Pick it up, or say here where it stands."],
    ]);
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
