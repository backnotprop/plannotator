/**
 * `plannotator inbox questions|plans …` against a stand-in for the window's routes and the agent tool (no Inbox). What
 * can regress: a question of a linked computer left out or read from the wrong one; an agent replacing, withdrawing or
 * marking done what another agent asked; a replace that drops the person's pick because the command named the revision
 * for the agent; any verb that answers a question or starts a plan; a held write read as done; an error on stdout.
 */
import { describe, expect, test } from "bun:test";
import { summarizeInboxQuestions } from "@plannotator/core/inbox-questions";
import { runInboxCommand } from "./run";

const HERE = "ibx_here";
const FAR = "ibx_far1";
const MINE = { host: "codex", session: "ses-mine", name: "Codex" };
const OTHER = { host: "claude-code", session: "ses-other", name: "Claude Code" };

type Q = { key: string; kind?: "action"; prompt: string; state: string; revision?: number; answer?: Record<string, unknown> | null; picked_by?: { id: string; name: string | null } | null; stopped?: string; holds_up?: string[] };
type M = { id: string; author: typeof MINE; body?: string; questions?: Q[]; plan_result?: Record<string, unknown>; kind?: "person"; at?: string; reask?: string[]; to?: { host: string; session: string } };
type T = { id: string; name: string; machine: string; messages: M[]; plan_waiting?: boolean };

const question = (m: M, q: Q) => ({
  key: q.key,
  kind: q.kind ?? "single",
  prompt: q.prompt,
  context: null,
  choices: [{ label: "Yes", description: null, recommended: true, settled: false, image: { alt: "yes", src: "/tmp/yes.png" } }, { label: "No", description: null, recommended: false, settled: false }],
  recommendation: "Yes",
  state: q.state,
  answer: q.answer ?? null,
  revision: q.revision ?? 0,
  picked_by: q.picked_by ?? null,
  message_id: m.id,
  stopped: q.stopped ?? null,
  holds_up: q.holds_up ?? [],
  position: (m.questions ?? []).indexOf(q) + 1,
  superseded_by: null,
  orphaned: false,
});

function world(threads: T[], options: { by?: Record<string, string | true> | null; decide?: boolean; tool?: (args: Record<string, unknown>) => { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string } } = {}) {
  const posts: string[] = [];
  const calls: Record<string, unknown>[] = [];
  const wire = (t: T) => t.messages.map((m) => ({ ...m, body: m.body ?? "", author: m.kind === "person" ? { kind: "person" } : { kind: "agent", ...m.author }, created_at: m.at ?? "2026-12-16T10:00:00.000Z", questions: (m.questions ?? []).map((q) => question(m, q)) }));
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") posts.push(path);
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true }, { id: FAR, name: "Mini", self: false, state: "online" }] });
    if (path.startsWith("/api/inbox/threads?")) {
      const row = (t: T) => ({ thread_id: t.id, subject: t.name, thread_name: t.name, project: { id: "prj_1", name: "api" }, section: "waiting", unread: false, resolved_at: null, tags: [], questions: summarizeInboxQuestions(t.messages.flatMap((m) => (m.questions ?? []).map((q) => question(m, q))) as never), message_count: t.messages.length, last_at: "2026-12-16T10:00:00.000Z", machine: t.machine, ...(t.plan_waiting ? { plan_waiting: true } : {}) });
      return Response.json({ sections: [{ id: "waiting", threads: threads.map(row) }], tags: [] });
    }
    if (path === "/api/inbox/decisions?machines=1") {
      if (options.decide === false) return Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
      const decisions = threads.flatMap((t) => t.messages.flatMap((m) => (m.questions ?? []).filter((q) => q.state === "open" || q.state === "picked").map((q) => ({ id: `${m.id}/${q.key}`, question: question(m, q), message: { id: m.id, created_at: m.at ?? "2026-12-16T10:00:00.000Z", author: { kind: "agent", ...m.author }, excerpt: null }, thread: { id: t.id }, pictures: { inline: [], attachments: q.key === "q-mine" ? [{ name: "queue-chart.png" }] : [] }, ...(t.machine === FAR ? { machine: FAR } : {}) }))));
      return Response.json({ decisions });
    }
    const read = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?threads\/([^/?]+)$/.exec(path);
    const t = threads.find((x) => x.id === read?.[2] && x.machine === (read?.[1] ?? HERE));
    if (t) return Response.json({ thread: { thread_id: t.id, messages: wire(t) } });
    return Response.json({ error: "No such thread.", code: "thread_not_found" }, { status: 404 });
  };
  const run = async (noun: string, argv: string[], json = false) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, {
      json,
      self: "plannotator",
      route: async () => route,
      caller: () => ({ ok: true, by: options.by === undefined ? MINE : options.by }),
      tool: async (action, args, by) => {
        calls.push({ action, ...args, by });
        return options.tool?.(args) ?? { ok: true, result: { message_id: "msg_new", thread_id: "t", questions: [{ key: "q-new" }], superseded: args.supersedes ?? [] } };
      },
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
    });
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  return { run, posts, calls };
}

const twoComputers = (): T[] => [
  { id: "msg_t1", name: "Retries", machine: HERE, messages: [{ id: "msg_t1", author: MINE, questions: [{ key: "q-mine", prompt: "Which queue?", state: "open" }, { key: "a-11112222", kind: "action", prompt: "Approve the deploy", state: "open" }, { key: "q-pick", prompt: "How many retries?", state: "picked", revision: 2, answer: { selected: ["Yes"] }, picked_by: { id: "p", name: null } }, { key: "q-gone", prompt: "Which region?", state: "superseded" }] }] },
  { id: "msg_o1", name: "Old", machine: HERE, messages: [{ id: "msg_o1", author: MINE }, { id: "msg_o2", author: MINE, questions: [{ key: "q-old", prompt: "Older ask", state: "sent", revision: 1, answer: { selected: ["Yes"] } }] }] },
  { id: "msg_t2", name: "Billing", machine: FAR, messages: [{ id: "msg_t2", author: OTHER, questions: [{ key: "q-other", prompt: "Ship billing?", state: "picked", revision: 2, answer: { selected: ["Yes"] }, picked_by: { id: "p", name: null } }] }, { id: "msg_m2", author: MINE, questions: [{ key: "q-done", prompt: "Old ask", state: "sent", revision: 1, answer: { selected: ["No"] } }] }] },
];

describe("questions and plans by command", () => {
  test("list reads every computer's waiting questions as Decide does, and narrows to the caller's own and to action items", async () => {
    const w = world(twoComputers());
    const all = JSON.parse((await w.run("questions", ["list"], true)).stdout);
    expect(all.questions.map((q: { id: string; computer: string | null }) => [q.id, q.computer])).toEqual([["msg_t1/q-mine", "Studio"], ["msg_t1/a-11112222", "Studio"], ["msg_t1/q-pick", "Studio"], ["msg_t2/q-other", "Mini"]]);
    // What only Decide knows (a picture attached to the message) is there: the list reads Decide while it is on.
    expect(all.questions[0].pictures).toContain("queue-chart.png");
    expect(all.questions[3]).toMatchObject({ state: "picked", answer: { picked: ["Yes"] }, picked_by: "the person", pictures: ["/tmp/yes.png"] });
    const mine = JSON.parse((await w.run("questions", ["list", "--mine", "--actions"], true)).stdout);
    expect(mine.questions.map((q: { id: string }) => q.id)).toEqual(["msg_t1/a-11112222"]);
    // Decide turned off: the same, read from the threads whose row counts a question open or picked (Billing holds only a pick).
    const off = world(twoComputers(), { decide: false });
    const read = JSON.parse((await off.run("questions", ["list"], true)).stdout);
    expect(read.questions.map((q: { id: string }) => q.id).sort()).toEqual(all.questions.map((q: { id: string }) => q.id).sort());
    expect(read.questions[0].pictures).not.toContain("queue-chart.png");
    expect(w.posts).toEqual([]);
  });

  test("show finds an answered question in a linked computer's thread, with the answer and the ref that replaces it on purpose", async () => {
    const w = world(twoComputers());
    // Its thread still waits on the person (another question there), so it is found by its id alone.
    const shown = JSON.parse((await w.run("questions", ["show", "msg_m2/q-done"], true)).stdout);
    expect(shown.question).toMatchObject({ id: "msg_m2/q-done", ref: "msg_m2/q-done@1", state: "sent", answer: { picked: ["No"] }, computer: "Mini", asked_by: { session: "ses-mine" } });
    // A thread where nothing waits any more: named with --thread.
    const lost = await w.run("questions", ["show", "msg_o2/q-old"]);
    expect([lost.code, lost.stdout]).toEqual([1, ""]);
    expect(lost.stderr).toStartWith("question_not_found:");
    expect((await w.run("questions", ["show", "msg_o2/q-old", "--thread", "Old"])).stdout).toContain("Answer: Yes");
  });

  test("an agent changes only what its own session asked; the ref goes as typed, so a pick is replaced only on purpose", async () => {
    const w = world(twoComputers());
    const other = await w.run("questions", ["withdraw", "msg_t2/q-other", "No longer needed"]);
    expect([other.code, other.stdout]).toEqual([1, ""]);
    expect(other.stderr).toStartWith("not_yours:");
    const shell = world(twoComputers(), { by: { terminal: true } });
    expect((await shell.run("questions", ["withdraw", "msg_t1/q-mine", "Moot"])).stderr).toStartWith("session_unknown:");
    expect((await shell.run("questions", ["ask", "Retries", "Which?", "A", "B"])).stderr).toStartWith("who_unknown:");
    expect((await shell.run("plans", ["list", "--mine"])).stderr).toStartWith("session_unknown:");
    expect((await w.run("questions", ["done", "msg_t1/q-mine"])).stderr).toStartWith("not_an_action:");
    expect([...w.calls, ...shell.calls]).toEqual([]);

    await w.run("questions", ["replace", "msg_t1/q-mine", "Which queue now?", "Jobs", "Retries"]);
    await w.run("questions", ["replace", "msg_t1/q-mine@0", "Which queue now?", "Jobs", "Retries"]);
    expect(w.calls.map((c) => c.supersedes)).toEqual([["msg_t1/q-mine"], ["msg_t1/q-mine@0"]]);
    expect(w.calls[0]).toMatchObject({ action: "send_message", reply_to: "msg_t1", by: MINE });
    expect(String(w.calls[0]!.body)).toContain("- [ ] Retries");
    const done = await w.run("questions", ["done", "msg_t1/a-11112222", "The deploy is Ready."], true);
    expect(JSON.parse(done.stdout)).toMatchObject({ ok: true });
    expect(w.calls.at(-1)).toMatchObject({ done: ["msg_t1/a-11112222"], body: "The deploy is Ready." });
  });

  test("a question the person picked is withdrawn or replaced only when named with its revision: a plain id is refused, the pick kept", async () => {
    const w = world(twoComputers());
    for (const argv of [["withdraw", "msg_t1/q-pick", "Moot"], ["replace", "msg_t1/q-pick", "How many now?", "3", "5"]]) {
      const r = await w.run("questions", argv);
      expect([r.code, r.stdout]).toEqual([1, ""]);
      expect(r.stderr).toStartWith("picked:");
      expect(r.stderr).toContain("msg_t1/q-pick@2");
    }
    expect(w.calls).toEqual([]);
    await w.run("questions", ["withdraw", "msg_t1/q-pick@2", "Moot"]);
    expect(w.calls.map((c) => c.supersedes)).toEqual([["msg_t1/q-pick@2"]]);
  });

  test("withdrawing what is withdrawn already changes nothing, says so, and writes nothing in the thread", async () => {
    const w = world(twoComputers());
    const r = JSON.parse((await w.run("questions", ["withdraw", "msg_t1/q-gone", "Moot"], true)).stdout);
    expect(r).toMatchObject({ ok: true, changed: false });
    expect((await w.run("questions", ["withdraw", "msg_t1/q-gone", "Moot"])).stdout).not.toContain("Withdrew");
    expect(w.calls).toEqual([]);
  });

  test("own is the host and session that asked, or the session a Re-ask handed the question to", async () => {
    const handed: T[] = [
      { id: "msg_h1", name: "Handed", machine: HERE, messages: [{ id: "msg_h1", author: OTHER, questions: [{ key: "q-h", prompt: "Keep it?", state: "open" }] }, { id: "msg_h2", author: MINE, kind: "person", reask: ["msg_h1/q-h"], to: { host: MINE.host, session: MINE.session } }] },
      ...twoComputers(),
    ];
    const w = world(handed);
    expect((await w.run("questions", ["withdraw", "msg_h1/q-h", "Moot"])).code).toBe(0);
    expect(w.calls).toHaveLength(1);
    const sameIdOtherHost = world(twoComputers(), { by: { host: "claude-code", session: MINE.session, name: "Claude Code" } });
    expect((await sameIdOtherHost.run("questions", ["withdraw", "msg_t1/q-mine", "Moot"])).stderr).toStartWith("not_yours:");
    expect(sameIdOtherHost.calls).toEqual([]);
  });

  test("pages follow a mark, so questions withdrawn between two pages skip nothing and repeat nothing; --sort blocking puts what stops an agent first", async () => {
    const asks: Q[] = ["a", "b", "c", "d", "e", "f"].map((k) => ({ key: `q-${k}`, prompt: `Ask ${k}?`, state: "open" }));
    const threads: T[] = [{ id: "msg_p", name: "Paged", machine: HERE, messages: asks.map((q, i) => ({ id: `msg_p${i}`, author: MINE, at: `2026-12-16T10:0${i}:00.000Z`, questions: [q] })) }];
    const w = world(threads);
    const first = JSON.parse((await w.run("questions", ["list", "--limit", "3"], true)).stdout);
    expect(first.questions.map((q: { id: string }) => q.id)).toEqual(["msg_p0/q-a", "msg_p1/q-b", "msg_p2/q-c"]);
    asks[0]!.state = "superseded";
    asks[1]!.state = "superseded";
    const second = JSON.parse((await w.run("questions", ["list", "--limit", "3", "--after", first.next], true)).stdout);
    expect(second.questions.map((q: { id: string }) => q.id)).toEqual(["msg_p3/q-d", "msg_p4/q-e", "msg_p5/q-f"]);
    asks[4]!.stopped = "Cannot ship without it.";
    asks[5]!.holds_up = ["the release"];
    const blocking = await w.run("questions", ["list", "--sort", "blocking"]);
    expect(blocking.stdout.split("\n").slice(1, 3).map((l) => l.split(" ")[0])).toEqual(["msg_p4/q-e", "msg_p5/q-f"]);
    expect(JSON.parse((await w.run("questions", ["list", "--sort", "blocking"], true)).stdout).questions[0]).toMatchObject({ stopped: "Cannot ship without it." });
  });

  test("a thread counts what is open: open questions, open action items and the person's unsent picks apart; show expands one message whole", async () => {
    const long = `${"The retries go to the jobs queue. ".repeat(6)}\nSecond line.`;
    const threads = twoComputers();
    threads[0]!.messages.push({ id: "msg_long", author: MINE, body: long });
    const w = world(threads);
    const listed = await w.run("threads", ["list"]);
    const retries = listed.stdout.split("\n").find((l) => l.startsWith("msg_t1"))!;
    expect(retries).toContain("1 open question, 1 open action item, 1 picked");
    expect(JSON.parse((await w.run("threads", ["show", "msg_t1"], true)).stdout).thread).toMatchObject({ questions: 1, action_items: 1, picked: 1 });
    expect((await w.run("threads", ["show", "msg_t1"])).stdout).toContain("--expand msg_long");
    // Whole, each line behind the gutter that keeps a message from printing a header of its own.
    expect((await w.run("threads", ["show", "msg_t1", "--expand", "msg_long"])).stdout).toContain(long.split("\n").map((l) => `  │ ${l}`).join("\n"));
  });

  test("a Replaces: line in --body that names a picked question, the caller's own or another agent's, is refused and nothing is sent", async () => {
    const w = world(twoComputers());
    const theirs = await w.run("questions", ["ask", "Billing", "--body", ":::question\nCSV or JSON?\nReplaces: msg_t2/q-other\n- [ ] CSV\n- [ ] JSON\n:::"]);
    const own = await w.run("questions", ["replace", "msg_t1/q-mine", "--body", ":::question\nHow many now?\nReplaces: msg_t1/q-pick\n- [ ] 3\n- [ ] 5\n:::"]);
    for (const r of [theirs, own]) {
      expect([r.code, r.stdout]).toEqual([1, ""]);
      expect(r.stderr).toStartWith("picked:");
    }
    expect(own.stderr).toContain("msg_t1/q-pick@2");
    expect(w.calls).toEqual([]);
  });

  test("--sort blocking pages say when a question asked since the first page sorts before the mark; a mark from another order is refused", async () => {
    const asks: Q[] = ["a", "b", "c"].map((k) => ({ key: `q-${k}`, prompt: `Ask ${k}?`, state: "open" }));
    const threads: T[] = [{ id: "msg_s", name: "Sorted", machine: HERE, messages: asks.map((q, i) => ({ id: `msg_s${i}`, author: MINE, at: `2026-12-16T10:0${i}:00.000Z`, questions: [q] })) }];
    const w = world(threads);
    const first = JSON.parse((await w.run("questions", ["list", "--sort", "blocking", "--limit", "2"], true)).stdout);
    threads[0]!.messages.push({ id: "msg_s9", author: MINE, at: "2099-01-01T00:00:00.000Z", questions: [{ key: "q-z", prompt: "Stops it?", state: "open", stopped: "Cannot go on." }] });
    const last = await w.run("questions", ["list", "--sort", "blocking", "--after", first.next]);
    expect(last.stdout).toContain("1 asked since your first page");
    expect(last.stdout).not.toContain("msg_s9/q-z");
    const other = await w.run("questions", ["list", "--after", first.next]);
    expect([other.code, other.stdout]).toEqual([1, ""]);
    expect(other.stderr).toStartWith("usage:");
  });

  test("no verb answers a question, reopens one or starts a plan, for anyone: nothing is sent", async () => {
    const w = world(twoComputers(), { by: OTHER });
    for (const [noun, argv] of [["questions", ["answer", "msg_t1/q-mine", "Yes"]], ["questions", ["pick", "msg_t1/q-mine", "Yes"]], ["questions", ["reopen", "msg_m2/q-done"]], ["plans", ["start", "msg_t1"]], ["plans", ["send-back", "msg_t1"]]] as const) {
      const r = await w.run(noun, [...argv]);
      expect([r.code, r.stdout]).toEqual([2, ""]);
    }
    expect([w.posts, w.calls]).toEqual([[], []]);
  });

  test("a linked computer that is away keeps the write and it reads as waiting; an older one's refusal reads as one", async () => {
    const away = world(twoComputers(), { tool: () => ({ ok: true, result: { thread_id: "msg_t2", held: true, machine: FAR } }) });
    const held = JSON.parse((await away.run("questions", ["ask", "Billing", "Which format first?", "CSV", "JSON"], true)).stdout);
    expect(held).toMatchObject({ waiting_for: "Mini" });
    expect(held.ok).toBeUndefined();
    const older = world(twoComputers(), { tool: () => ({ ok: false, code: "thread_on_other_machine", message: "Mini runs an older Plannotator." }) });
    const refused = await older.run("questions", ["ask", "Billing", "Which?", "A", "B"]);
    expect([refused.code, refused.stdout]).toEqual([1, ""]);
    expect(refused.stderr).toStartWith("thread_on_other_machine:");
  });

  test("plans list what waits on the person, and show a plan's steps and the person's verdict", async () => {
    const plan = ":::plan\nMove retries to their own queue.\n1. Add the queue\n2. Move the worker\n:::";
    const threads: T[] = [
      { id: "msg_p1", name: "Queue", machine: FAR, plan_waiting: true, messages: [{ id: "msg_p1", author: MINE, body: plan }] },
      { id: "msg_p2", name: "Done", machine: HERE, messages: [{ id: "msg_p2", author: MINE, body: plan }, { id: "msg_r2", author: MINE, kind: "person", plan_result: { message_id: "msg_p2", outcome: "send_back", version: 1, comments: 2, at: "2026-12-16T11:00:00.000Z" } }] },
    ];
    const w = world(threads);
    const waiting = JSON.parse((await w.run("plans", ["list"], true)).stdout);
    expect(waiting.plans.map((p: { id: string; state: string; computer: string | null }) => [p.id, p.state, p.computer])).toEqual([["msg_p1", "open", "Mini"]]);
    const shown = JSON.parse((await w.run("plans", ["show", "msg_p2"], true)).stdout);
    expect(shown.plan).toMatchObject({ state: "sent_back", verdict: { outcome: "send_back", comments: 2 }, steps: ["Add the queue", "Move the worker"] });
  });
});
