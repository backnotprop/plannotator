/**
 * The coordinator's commands on the Inbox's side (inbox-coordinator-agent.ts), called as the Inbox calls them, over a
 * real file store in a temp data dir. What regresses if one fails: a command that answers while the switch is off, to
 * a phone or a linked computer, or through the cloud agents' door; a session that does not own a coordinator's chat
 * now (by `threadOwner`, never a stored id) reading or writing; a write to a thread or question not on the
 * coordinator's own live list; a count or rate limit coming back; text kept uncleaned or past its length.
 */
import { answeredLine } from "./inbox-coordinator-answer";
import type { GoalQuestionFact, GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { parseCoordinatorCommand } from "../../apps/hook/server/inbox-coordinator-command";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAgent, InboxListRow, InboxThread } from "@plannotator/core/inbox-types";
import { coordinatorThreadReader, createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { inboxAgentRouteAction } from "./inbox-agent-routes";
import { createInboxCoordinators, INBOX_COORDINATORS_FILE } from "./inbox-coordinators";
import { inboxDataDirs, inboxViewRefusal } from "./inbox-open-in";
import { checkInboxReadableFile } from "@plannotator/shared/inbox/attachments";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-03T12:00:00Z");
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(T0 - hoursAgo * H).toISOString();
const AGENT = { kind: "agent", host: "codex", session: "ses_worker", name: "Codex" };
const msg = (thread: string, id: string, seq: number, body: string, hoursAgo: number, questions?: object[]) => ({ id, thread_id: thread, seq, author: AGENT, body, created_at: at(hoursAgo), ...(questions ? { questions } : {}) });
const q = (messageId: string, key: string, state: string, prompt: string) => ({ message_id: messageId, key, state, prompt, answer: null, revision: 0, sent_revision: 0, picked_at: null, sent_reply_id: null, superseded_by: null });
const thread = (id: string, name: string, messages: object[]) => ({ thread_id: id, project: { name: "ledger" }, subject: null, thread_name: name, messages }) as unknown as InboxThread;
const THREADS: Record<string, InboxThread> = {
  msg_chat: thread("msg_chat", "Release week", [{ id: "msg_chat", thread_id: "msg_chat", seq: 1, author: { kind: "person" }, body: "Where are we?", created_at: at(20) }]),
  msg_led: thread("msg_led", "Ledger rounding bug", [msg("msg_led", "msg_led", 2, "Start.", 10), msg("msg_led", "msg_q", 3, "One question.", 2, [q("msg_q", "q-1", "open", "Round half up or half even?")])]),
  msg_fern: thread("msg_fern", "Retry policy", [msg("msg_fern", "msg_fern", 4, "Start.", 10), { ...msg("msg_fern", "msg_fq", 5, "Asked.", 5, [q("msg_fq", "q-2", "sent", "Retry on 429?")]), attachments: [{ id: "att_retry", name: "retry.png" }] }]),
  msg_done: thread("msg_done", "Docs links", [msg("msg_done", "msg_done", 6, "Done.", 30)]),
  msg_other: thread("msg_other", "Someone else's", [msg("msg_other", "msg_other", 7, "Mine.", 30), msg("msg_other", "msg_oq", 8, "Q", 3, [q("msg_oq", "q-3", "open", "Other?")])]),
};
const row = (id: string, extra: Partial<InboxListRow> = {}) =>
  ({ thread_id: id, project: { id: "prj_l", name: "ledger" }, thread_name: (THREADS[id] as { thread_name: string }).thread_name, subject: null, created_at: at(10), last_at: at(1), last_agent_at: at(1), section: "quiet", waiting_since: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 }, sent: null, unseen: 2, ...extra }) as unknown as InboxListRow;

/** `file`: changes the coordinator as the file holds it, read again by a store started after (an earlier build's file). */
function setup(start: { agents?: number; on?: boolean; chat?: InboxThread; cloud?: () => Promise<string[]>; file?: (raw: Record<string, unknown>) => void; goalFacts?: (threadId: string) => GoalThreadFact | null; goalQuestion?: (id: string) => GoalQuestionFact | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-agent-"));
  roots.push(dir);
  const state = { on: start.on ?? true, now: T0, owner: "ses_coord", stopped: new Set<string>(), marks: [] as string[], rows: {} as Record<string, Partial<InboxListRow>>, agent: {} as Partial<InboxAgent> };
  let coordinators = createInboxCoordinators(dir);
  const c = coordinators.make({ thread_id: "msg_chat", name: null });
  coordinators.add(c.id, { thread_id: "msg_led", how: "started", from_message_id: null });
  coordinators.add(c.id, { thread_id: "msg_fern", how: "adopted", from_message_id: null });
  coordinators.add(c.id, { thread_id: "msg_done", how: "started", from_message_id: null });
  coordinators.done(c.id, "msg_done");
  if (start.file) {
    const file = join(dir, "inbox", INBOX_COORDINATORS_FILE);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { coordinators: Record<string, unknown>[] };
    start.file(raw.coordinators[0]!);
    writeFileSync(file, JSON.stringify(raw));
    coordinators = createInboxCoordinators(dir);
  }
  const route = createCoordinatorAgentRoute({
    on: () => state.on,
    ...(start.goalFacts ? { goalFacts: () => start.goalFacts! } : {}),
    ...(start.goalQuestion ? { goalQuestion: (_c: unknown, id: string) => start.goalQuestion!(id), readGoalQuestion: async (_c: unknown, id: string) => start.goalQuestion!(id) } : {}),
    coordinators,
    arrived: (session) => void state.marks.push(session),
    continues: (session) => (session === "ses_worker_again" ? ["ses_worker"] : []),
    acted: (id) => void state.marks.push(id),
    threadOwner: (id) => (id === "msg_chat" ? { host: "claude-code", session: state.owner } : THREADS[id] ? { host: "codex", session: "ses_worker" } : null),
    thread: (id) => id === "msg_chat" && start.chat ? start.chat : THREADS[id] ?? null,
    threadOfMessage: (id) => [...(start.chat ? [start.chat] : []), ...Object.values(THREADS)].find((t) => t.messages.some((m) => m.id === id))?.thread_id ?? null,
    list: () => ({ rows: [row("msg_led", { questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Round half up or half even?", actions: 0 }, section: "waiting", ...state.rows.msg_led }), row("msg_fern", state.rows.msg_fern), row("msg_done", state.rows.msg_done)], agents: [{ id: "agt_w", session: "ses_worker", host: "codex", state: "idle", live: true, waiting: 1, started_at: at(10), last_seen_at: at(1), project: null, ...state.agent } as unknown as InboxAgent] }),
    steps: () => null,
    ...(start.cloud ? { cloud: start.cloud, cloudWaitMs: 50, computerLoad: async () => ({ memory_free_percent: 40, memory_pressure: null, swap_used_gb: null, processor: null }) } : {}),
    ...(start.agents ? { run: async (ask: { verb: string }) => ({ text: ask.verb === "agents" ? `ses_x1 · Codex\n${start.agents} more: plannotator inbox coordinator agents --after ses_x1` : "", json: {} }) } : {}),
    projects: () => [{ id: "prj_h", name: "harbor" }, { id: "prj_l", name: "ledger" }],
    stopped: (id) => state.stopped.has(id),
    fileHere: async (path) => {
      const file = await checkInboxReadableFile([path], inboxViewRefusal(inboxDataDirs(join(dir, "inbox"), dir)));
      return "code" in file ? file.code : "ok";
    },
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>, init: { session?: string; door?: boolean; origin?: string; method?: string } = {}) => {
    const headers: Record<string, string> = { host: "127.0.0.1:4100", "content-type": "application/json", ...(init.origin ? { origin: init.origin, "sec-fetch-site": "cross-site" } : {}) };
    const method = init.method ?? "POST";
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method, headers, ...(method === "POST" ? { body: JSON.stringify({ by: { host: "claude-code", session: init.session ?? "ses_coord" }, ...body }) } : {}) });
    const res = await route(req, new URL(req.url), init.door === true);
    return res ? { status: res.status, json: (await res.json()) as Record<string, any> } : null;
  };
  return { state, coordinators, id: c.id, call, dir };
}

describe("who may call", () => {
  test("off, a device door: the plain 404; another site's page: 403; GET: 405; nothing written", async () => {
    const { call, state, coordinators, id } = setup({ on: false });
    const write = { verb: "status", thread: "msg_led", line: "x" };
    expect(await call(write)).toEqual({ status: 404, json: { error: "Not found", code: "not_found" } });
    state.on = true;
    expect(await call(write, { door: true })).toEqual({ status: 404, json: { error: "Not found", code: "not_found" } });
    expect((await call(write, { origin: "https://evil.example" }))?.status).toBe(403);
    expect((await call({}, { method: "GET" }))?.status).toBe(405);
    expect(coordinators.get(id)!.managed[0]!.status_line).toBeUndefined();
  });

  test("the cloud agents' door does not carry the route", async () => {
    const handle = async () => new Response("{}");
    await expect(inboxAgentRouteAction(handle, { host: "claude-code", session: "ses_coord" }, "route", { method: "POST", path: INBOX_COORDINATOR_AGENT_ROUTE, body: { verb: "list" } })).rejects.toThrow(/method, path/);
  });

  test("only the session that owns the chat now: another session, a former owner, an ended coordinator are refused", async () => {
    const { call, state, coordinators, id } = setup();
    expect(await call({ verb: "list" }, { session: "ses_worker" })).toMatchObject({ status: 403, json: { code: "not_a_coordinator" } });
    expect((await call({ verb: "list" }))?.status).toBe(200);
    // The chat passed to another session (a hand-off): the old one is refused, the new one answered.
    state.owner = "ses_next";
    expect((await call({ verb: "status", thread: "msg_led", line: "x" }))?.json.code).toBe("not_a_coordinator");
    expect((await call({ verb: "list" }, { session: "ses_next" }))?.status).toBe(200);
    coordinators.end(id);
    expect((await call({ verb: "list" }, { session: "ses_next" }))?.json.code).toBe("not_a_coordinator");
  });

  test("bad asks: 422 with the field", async () => {
    const { call } = setup();
    for (const [body, field] of [
      [{ verb: "handover" }, "verb"],
      [{ verb: "start" }, "name"],
      [{ verb: "list", extra: 1 }, "extra"],
      [{ verb: "status", thread: "msg_led" }, "line"],
      [{ verb: "show", thread: "../x" }, "thread"],
      [{ verb: "list", state: "shipping" }, "state"],
      [{ verb: "summary" }, "text"],
      [{ verb: "flag", question: "msg_q/q-1", why: "x" }, "verb"],
    ] as const) {
      expect(await call(body as Record<string, unknown>)).toMatchObject({ status: 422, json: { code: "validation_error", field } });
    }
    const res = await call({ verb: "list" }, { session: "" });
    expect(res?.json.field).toBe("by.session");
  });
});

describe("from outside, by name", () => {
  const anyone = { by: undefined };

  test("a shell with no session reads them all and any one; the coordinator does not notice", async () => {
    const { call, coordinators, id, state } = setup();
    coordinators.setAsk(id, { key: "mac", state: "complete", message_id: "msg_chat", name: "Test on a Mac" });
    const before = JSON.stringify(coordinators.get(id));
    const all = await call({ verb: "coordinators", state: "done", ...anyone });
    expect(all!.json.json.coordinators).toMatchObject([
      { id, name: "Release week", computer: null, threads: { needs_person: 1, working: 1, stuck: 0, done: 1 }, goals: { open: 0, complete: 1 }, matching: [{ id: "msg_done", state: "done", name: "Docs links" }] },
    ]);
    for (const of of [id, "release WEEK"]) {
      expect((await call({ verb: "list", of, ...anyone }))!.json.json.threads).toHaveLength(2);
      expect((await call({ verb: "coordinators", of, ...anyone }))!.json.json).toMatchObject({ id, settings: { starts_with_now: "claude-code" }, goals_left: [] });
    }
    // One shape for a thread, whichever command gives it.
    const listed = (await call({ verb: "list", of: id, ...anyone }))!.json.json.threads[0];
    const shown = (await call({ verb: "show", of: id, thread: "msg_led", ...anyone }))!.json.json;
    const person = (await call({ verb: "person", of: id, thread: "msg_led", ...anyone }))!.json.json;
    for (const key of ["id", "name", "state", "how", "project", "prs", "questions", "last_activity", "line"]) {
      expect(shown[key]).toEqual(listed[key]);
      expect(person[key]).toEqual(listed[key]);
    }
    expect(shown.agent).toMatchObject(listed.agent);
    expect(state.marks).toEqual([]);
    expect(JSON.stringify(coordinators.get(id))).toBe(before);
  });

  test("another agent acts as the coordinator does, and the activity names it; what the coordinator says itself stays its own", async () => {
    const { call, coordinators, id, state } = setup();
    const by = { by: { host: "codex", session: "ses_outside", name: "Codex" } };
    expect((await call({ verb: "quiet", thread: "msg_led", of: id, ...by }))!.status).toBe(200);
    expect((await call({ verb: "ask", key: "mac", from: "msg_chat", name: "Test on a Mac", state: "open", of: id, ...by }))!.json.json).toMatchObject({ key: "mac", state: "open" });
    expect(coordinators.get(id)!.activity!.slice(-2)).toMatchObject([{ thread_id: "msg_led", by: "Codex" }, { kind: "note", text: expect.stringContaining("mac"), by: "Codex" }]);
    // Not at work because of it, and its own lines carry no name.
    expect(state.marks).toEqual([]);
    expect((await call({ verb: "status", thread: "msg_led", line: "fixing", of: id }))!.status).toBe(200);
    expect(coordinators.get(id)!.activity!.at(-1)!.by).toBeUndefined();

    for (const body of [{ verb: "status", thread: "msg_led", line: "x" }, { verb: "summary", text: "x" }, { verb: "pass", pass: "start" }, { verb: "inbox", op: "brief" }]) expect((await call({ ...body, of: id, ...by }))!.json.code).toBe("only_itself");
    expect((await call({ verb: "quiet", thread: "msg_fern", of: id, ...anyone }))!).toMatchObject({ status: 403, json: { code: "session_unknown" } });
    expect((await call({ verb: "quiet", thread: "msg_other", of: id, ...by }))!.json.code).toBe("thread_not_managed");
    coordinators.end(id);
    expect((await call({ verb: "quiet", thread: "msg_fern", of: id, ...by }))!.json.code).toBe("coordinator_ended");
  });

  test("the reason in an answer's activity is kept whole, and what another command only found is not the asking agent's", async () => {
    const { coordinators, id } = setup();
    const why = "r".repeat(280);
    coordinators.log(id, { kind: "answered", thread_id: "msg_led", text: answeredLine("q ".repeat(200), "s".repeat(400), why) });
    expect(coordinators.get(id)!.activity!.at(-1)!.text.endsWith(why)).toBe(true);
    await coordinators.actAs(id, "Codex", async () => {
      coordinators.asItself(() => coordinators.log(id, { kind: "started", thread_id: "msg_led", text: "Found" }));
      coordinators.log(id, { kind: "note", thread_id: null, text: "Asked" });
    });
    expect(coordinators.get(id)!.activity!.slice(-2).map((a) => a.by)).toEqual([undefined, "Codex"]);
  });

  test("the activity says which of a host's sessions it was", async () => {
    const { call, coordinators, id, state } = setup();
    state.agent = { title: "Fix the links" };
    await call({ verb: "quiet", thread: "msg_fern", of: id, by: { host: "codex", session: "ses_worker", name: "Codex" } });
    expect(coordinators.get(id)!.activity!.at(-1)!.by).toBe('Codex, "Fix the links"');
  });

  test("an answer for the person says where they decided it, and is never the asking agent's own", async () => {
    const { call, id, state } = setup();
    const answer = { verb: "answer", question: "msg_q/q-1", pick: ["Half even"], of: id };
    expect((await call(answer, { session: "ses_outside" }))!.json).toMatchObject({ code: "validation_error", field: "why" });
    expect((await call({ ...answer, why: "They said so." }, { session: "ses_worker" }))!.json.code).toBe("own_question");
    // The same conversation under a new session id, and a message this computer has not read: never let through.
    expect((await call({ ...answer, why: "They said so." }, { session: "ses_worker_again" }))!.json.code).toBe("own_question");
    expect((await call({ ...answer, question: "msg_unread/q-1", why: "They said so." }, { session: "ses_outside" }))!.json.code).toBe("question_not_found");
    expect(state.marks).not.toContain(id);
  });

  test("a thread's state is the same in list, show and the counts when its agent last wrote in one that is done", async () => {
    const { call, id, state } = setup();
    state.rows = { msg_fern: { last_at: at(9 * 24), last_agent_at: at(9 * 24) }, msg_led: { last_agent_at: at(10 * 24) }, msg_done: { last_agent_at: at(0.1) } };
    state.agent = { state: "working" };
    const states = async () => {
      const listed = (await call({ verb: "list" }))!.json.json.threads as { id: string; state: string }[];
      const counted = (await call({ verb: "coordinators" }))!.json.json.coordinators[0].threads;
      const shown = await Promise.all(["msg_led", "msg_fern"].map(async (thread) => (await call({ verb: "show", thread }))!.json.json.state));
      return { listed: listed.map((t) => t.state), shown, counted };
    };
    const { listed, shown, counted } = await states();
    expect(shown).toEqual(["needs_person", "working"]);
    expect(listed).toEqual(shown);
    for (const one of new Set(shown)) expect(counted[one]).toBe(shown.filter((s) => s === one).length);
    expect((await call({ verb: "coordinators", of: id }))!.json.json.threads).toEqual(counted);
  });

  test("once the person ended it, its own former agent can read it by name and change nothing", async () => {
    const { call, coordinators, id, state } = setup();
    coordinators.end(id);
    const before = JSON.stringify(coordinators.get(id));
    expect((await call({ verb: "asks", of: id }))!.status).toBe(200);
    for (const body of [{ verb: "start", project: "ledger", name: "x", body: "y" }, { verb: "quiet", thread: "msg_led" }, { verb: "inbox", handled: true, all: true }]) expect((await call({ ...body, of: id }))!.json.code).toBe("coordinator_ended");
    expect(JSON.stringify(coordinators.get(id))).toBe(before);
    expect(state.marks).toEqual([]);
  });

  test("a long list names a next page its reader can run", async () => {
    const { call, id } = setup({ agents: 120 });
    const first = (await call({ verb: "agents", of: id, ...anyone }))!.json.text as string;
    const next = / more: plannotator inbox coordinator (.+)$/.exec(first)![1]!;
    const parsed = parseCoordinatorCommand(next.split(" "));
    expect(parsed.ok && parsed.call).toMatchObject({ verb: "agents", of: id, after: expect.any(String) });
  });

  test("a name nobody has, two with one name, one ended, and the switch off", async () => {
    const { call, coordinators, id, state } = setup();
    expect(await call({ verb: "list", of: "Nope", ...anyone })).toMatchObject({ status: 404, json: { code: "coordinator_not_found", error: expect.stringContaining("Release week") } });
    const second = coordinators.make({ thread_id: "msg_other", name: "Release week" });
    const two = await call({ verb: "list", of: "Release week", ...anyone });
    expect(two!.json.code).toBe("several_coordinators");
    for (const one of [id, second.id]) expect(two!.json.error).toContain(one);
    coordinators.end(second.id);
    expect((await call({ verb: "coordinators", ...anyone }))!.json.json.coordinators).toHaveLength(1);
    expect((await call({ verb: "coordinators", all: true, ...anyone }))!.json.json.coordinators).toHaveLength(2);
    expect((await call({ verb: "asks", of: second.id, ...anyone }))!.status).toBe(200);
    state.on = false;
    expect((await call({ verb: "coordinators", ...anyone }))!.status).toBe(404);
  });
});

describe("long lists", () => {
  /** 400 more held threads, the last one with an open question. */
  const many = () => {
    const ids = Array.from({ length: 400 }, (_, i) => `msg_n${i}`);
    for (const [i, id] of ids.entries()) THREADS[id] = thread(id, `Batch job ${i}`, [msg(id, id, 100 + i, "Start.", 10), ...(i === 399 ? [msg(id, `${id}q`, 900, "Asked.", 2, [q(`${id}q`, "q-n", "open", "Drop the old table?")])] : [])]);
    const world = setup();
    for (const id of ids) world.coordinators.add(world.id, { thread_id: id, how: "started", from_message_id: null });
    return { ...world, done: () => ids.forEach((id) => delete THREADS[id]) };
  };
  /** Reads a list to its end by the command each page names, as the agent would type it. */
  const readAll = async (call: ReturnType<typeof setup>["call"], argv: string[]) => {
    const pages: string[] = [];
    for (let next: string[] | null = argv; next; ) {
      const parsed = parseCoordinatorCommand(next);
      if (!parsed.ok) throw new Error(parsed.error);
      const answered = await call({ ...parsed.call });
      expect(answered?.status).toBe(200);
      pages.push(answered!.json.text as string);
      next = / more: plannotator inbox coordinator (.+)$/.exec(pages.at(-1)!)?.[1]?.split(" ").map((word) => word.replace(/^'|'$/g, "")) ?? null;
      if (pages.length > 60) throw new Error("no end");
    }
    return pages;
  };

  test("list and person: counts and what needs someone first, then every thread once, a short page at a time", async () => {
    const { call, done } = many();
    try {
      for (const [argv, rowOf] of [[["list"], /^(msg_\w+) · /gm], [["person"], /^(msg_\w+) · /gm], [["list", "--text", "batch"], /^(msg_\w+) · /gm]] as const) {
        const pages = await readAll(call, [...argv]);
        expect(pages.length).toBeGreaterThan(3);
        for (const page of pages) expect(page.length).toBeLessThan(10_000);
        const ids = pages.flatMap((page) => [...page.matchAll(rowOf)].map((m) => m[1]!));
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toHaveLength(argv.length > 1 ? 400 : 402);
        // The question among them is on the first page, though its thread came last.
        expect(pages[0]).toContain("Drop the old table?");
      }
      expect((await call({ verb: "list" }))!.json.text).toStartWith("402 threads: ");
      // A script gets it whole.
      expect((await call({ verb: "list" }))!.json.json.threads).toHaveLength(402);
      expect((await call({ verb: "list", after: "msg_done" }))!).toMatchObject({ status: 404, json: { code: "not_in_list" } });
    } finally {
      done();
    }
  });

  test("asks: work still to do comes before what is complete, whatever the count, and one state can be read alone", async () => {
    const { call, coordinators, id } = setup();
    for (let i = 0; i < 120; i++) coordinators.setAsk(id, { key: `k${i}`, state: i % 40 === 39 ? "open" : "complete", message_id: "msg_chat", name: `Request ${i}` });
    const pages = await readAll(call, ["asks"]);
    expect(pages[0]!.split("\n").slice(0, 4)).toEqual(["120 asks: 117 complete, 3 open. Work still to do comes first.", "k39  open  msg_chat  Request 39", "k79  open  msg_chat  Request 79", "k119  open  msg_chat  Request 119"]);
    expect(pages.join("\n").match(/Request \d+/g)).toHaveLength(120);
    expect((await call({ verb: "asks", state: "open" }))!.json.text.split("\n")).toHaveLength(3);
  });
});

describe("see", () => {
  test("list: its live threads only, with state; --state filters", async () => {
    const { call } = setup();
    const list = await call({ verb: "list" });
    expect(list?.json.json.threads.map((t: { id: string; state: string; how: string }) => [t.id, t.state, t.how])).toEqual([
      ["msg_led", "needs_person", "started"],
      ["msg_fern", "working", "adopted"],
    ]);
    expect(list?.json.text).toContain("msg_led · needs_person · Ledger rounding bug");
    expect((await call({ verb: "list", state: "needs_person" }))?.json.json.threads.map((t: { id: string }) => t.id)).toEqual(["msg_led"]);
    expect((await call({ verb: "list", state: "merged" }))?.json).toMatchObject({ json: { threads: [] }, text: "No thread you coordinate is merged." });
    // No release fact is kept, so no thread can be shipped: the state is refused, not answered with an empty list.
    expect(await call({ verb: "list", state: "shipped" })).toMatchObject({ status: 422, json: { code: "validation_error", field: "state" } });
  });

  test("a stopped agent that had the last word waits: not stuck in list, stopped in agent; one stopped before it answered is stuck; a question still needs the person first", async () => {
    const { call, state } = setup();
    state.stopped.add("msg_fern");
    state.stopped.add("msg_led");
    const list = await call({ verb: "list" });
    expect(list?.json.json.threads.map((t: { id: string; state: string }) => [t.id, t.state])).toEqual([
      ["msg_led", "needs_person"],
      ["msg_fern", "working"],
    ]);
    const said = THREADS.msg_fern!;
    try {
      THREADS.msg_fern = { ...said, messages: [...said.messages, { ...said.messages[0]!, id: "msg_more", author: { kind: "person" }, body: "And the docs.", created_at: at(0) }] } as unknown as InboxThread;
      for (const verb of ["list", "coordinators"]) expect(JSON.stringify((await call({ verb, state: "stuck" }))!.json.json)).toContain('"id":"msg_fern"');
    } finally {
      THREADS.msg_fern = said;
    }
    expect((await call({ verb: "agent", thread: "msg_fern" }))?.json.json).toMatchObject({ doing: "stopped", blocked_on: null });
  });

  test("show, agent, person: its own threads; another thread only with show --any, read only", async () => {
    const { call } = setup();
    const shown = await call({ verb: "show", thread: "msg_led" });
    expect(shown?.json.json).toMatchObject({ id: "msg_led", state: "needs_person", questions: [{ id: "msg_q/q-1", state: "open", age: "2 h" }] });
    expect((await call({ verb: "agent", thread: "msg_led" }))?.json.json).toMatchObject({ host: "codex", session: "live", doing: "blocked", blocked_on: "the person's answer" });
    expect((await call({ verb: "person", thread: "msg_led" }))?.json.json).toMatchObject({ id: "msg_led", unseen: 2 });
    expect((await call({ verb: "person" }))?.json.json.threads).toHaveLength(2);
    for (const verb of ["show", "agent", "person"]) expect((await call({ verb, thread: "msg_other" }))?.json.code).toBe("thread_not_managed");
    // One it marked done can still be read, and not acted on.
    expect((await call({ verb: "show", thread: "msg_done" }))?.json.json).toMatchObject({ id: "msg_done", state: "done" });
    expect((await call({ verb: "agent", thread: "msg_done" }))?.json.code).toBe("thread_not_managed");
    expect((await call({ verb: "show", thread: "msg_other", any: true }))?.json.json).toMatchObject({ id: "msg_other", yours: false });
    expect((await call({ verb: "show", thread: "msg_far", any: true }))?.json.code).toBe("thread_not_found");
    expect((await call({ verb: "agent", thread: "msg_other", any: true }))?.json.code).toBe("thread_not_managed");
  });

  test("usage: the cloud accounts' lines come after this computer's; a read of them that fails or never ends says so and keeps the rest", async () => {
    const computer = "This computer · memory 40% free · processor load not read · 1 agent open: 0 working";
    const line = "boat (dana-reyes): 3 of 100 machines running, 103 starts left today.";
    const noReader = "No plan figures for Pi, Oh My Pi, Mistral Vibe: the Inbox can't read them.";
    const lines = async (cloud?: () => Promise<string[]>) => ((await setup({ cloud }).call({ verb: "usage" }))?.json.text as string).split("\n");
    expect(await lines(async () => [line])).toEqual([computer, line, "Plan usage not read: Claude Code, Codex, OpenCode, Antigravity.", noReader]);
    for (const broken of [async () => Promise.reject(new Error("down")), () => new Promise<string[]>(() => {})]) {
      expect((await lines(broken)).slice(0, 2)).toEqual([computer, "Cloud accounts: could not be read."]);
    }
    expect(await lines()).toEqual(["Plan usage not read: Claude Code, Codex, OpenCode, Antigravity.", noReader]);
  });

  test("person: the summary lines the person cleared, and when, newest first, so it does not write them back", async () => {
    const { call, coordinators, id } = setup();
    expect((await call({ verb: "person" }))?.json.json.cleared).toEqual([]);
    await call({ verb: "summary", text: "Merged: harbor docs links, #212\nStuck: ledger rounding, tests red" });
    coordinators.clearLines(id, ["Stuck: ledger rounding, tests red"], new Date("2026-12-03T09:00:00Z"));
    coordinators.clearLines(id, ["Merged: harbor docs links, #212"], new Date("2026-12-03T09:05:00Z"));
    const seen = await call({ verb: "person" });
    expect(seen?.json.json.cleared).toEqual([
      { text: "Merged: harbor docs links, #212", at: "2026-12-03T09:05:00.000Z" },
      { text: "Stuck: ledger rounding, tests red", at: "2026-12-03T09:00:00.000Z" },
    ]);
    // The plain output carries them too, with when.
    expect(seen?.json.text).toContain("2026-12-03T09:00:00.000Z");
    expect(seen?.json.text).toContain("Stuck: ledger rounding, tests red");
    // A rewrite that keeps a line keeps its clear; a line it dropped takes its clear with it (written again, it shows).
    await call({ verb: "summary", text: "Stuck: ledger rounding, tests red" });
    const after = await call({ verb: "person" });
    expect(after?.json.json.cleared).toEqual([{ text: "Stuck: ledger rounding, tests red", at: "2026-12-03T09:00:00.000Z" }]);
    expect(after?.json.text).not.toContain("Merged: harbor docs links, #212");
  });

  test("person with no thread: the person's instructions and settings, to this chat's own agent only", async () => {
    const { call, coordinators, id } = setup();
    const none = await call({ verb: "person" });
    expect(none?.json.json.instructions).toBeNull();
    expect(none?.json.json.settings).toEqual({ starts_with: null, starts_with_now: "claude-code", looks_after: "all", opens: [] });
    expect(none?.json.text).toContain("They gave you no instructions.");
    expect(none?.json.text).toContain("Their settings: start new threads with Claude Code · look after every project");

    coordinators.setInstructions(id, "Never merge without my yes.\nKeep at most two threads open on harbor.", new Date(T0 - 3 * H));
    coordinators.setSettings(id, { starts_with: "codex", looks_after: ["prj_h", "prj_gone"] });
    const seen = await call({ verb: "person" });
    expect(seen?.json.json).toMatchObject({ instructions: { text: "Never merge without my yes.\nKeep at most two threads open on harbor.", at: at(3) } });
    expect(seen?.json.json.settings).toEqual({ starts_with: "codex", starts_with_now: "codex", looks_after: ["prj_h", "prj_gone"], opens: [] });
    const lines = seen?.json.text.split("\n");
    expect(lines.slice(1, 5)).toEqual([
      "Their instructions for you (saved 3 h ago):",
      "  Never merge without my yes.",
      "  Keep at most two threads open on harbor.",
      // A project not on this computer: its id.
      "Their settings: start new threads with Codex · look after harbor, prj_gone",
    ]);
    // A thread's own person view, and any other session, never carry them.
    expect((await call({ verb: "person", thread: "msg_led" }))?.json.text).not.toContain("Never merge");
    const other = await call({ verb: "person" }, { session: "ses_worker" });
    expect(other).toMatchObject({ status: 403, json: { code: "not_a_coordinator" } });
    expect(JSON.stringify(other)).not.toContain("Never merge");
    // That session made a coordinator of its own chat: it reads its own, never the first one's.
    coordinators.make({ thread_id: "msg_other", name: null });
    const own = await call({ verb: "person" }, { session: "ses_worker" });
    expect(own?.json.json.instructions).toBeNull();
    expect(own?.json.text).not.toContain("Never merge");
  });

  test("person from an earlier build's file: its open limit is gone; instructions saved at a time no clock reads print without when", async () => {
    const { call } = setup({
      file: (c) => {
        c.instructions = { text: "Ask before you touch ledger.", at: "last Tuesday" };
        c.settings = { starts_with: "codex", max_open: 2, looks_after: ["prj_h", "prj_l"] };
      },
    });
    const seen = await call({ verb: "person" });
    expect(seen?.json.json.settings).toEqual({ starts_with: "codex", starts_with_now: "codex", looks_after: ["prj_h", "prj_l"], opens: [] });
    expect(seen?.json.text.split("\n").slice(1, 4)).toEqual(["Their instructions for you:", "  Ask before you touch ledger.", "Their settings: start new threads with Codex · look after harbor, ledger"]);
  });
});

describe("keep what the person sees true", () => {
  test("status: cleaned, cut at 120, logged; only its own live threads; no cap on how many", async () => {
    const { call, coordinators, id } = setup();
    const res = await call({ verb: "status", thread: "msg_led", line: `tests red\nsince 08:50\u0000 ${"x".repeat(200)}` });
    expect(res?.json.json.was).toBeNull();
    const line = coordinators.get(id)!.managed[0]!.status_line!.text;
    expect(line.startsWith("tests red since 08:50 x")).toBe(true);
    expect(Array.from(line).length).toBe(120);
    expect(coordinators.get(id)!.activity?.at(-1)).toMatchObject({ kind: "status", thread_id: "msg_led" });
    for (const thread of ["msg_other", "msg_done", "msg_far"]) expect((await call({ verb: "status", thread, line: "x" }))?.json.code).toBe("thread_not_managed");
    // Once 6 a minute per thread (429 rate_limited): 20 in the same instant all land.
    for (let i = 0; i < 20; i++) expect((await call({ verb: "status", thread: "msg_led", line: `waiting ${i}` }))?.status).toBe(200);
    expect((await call({ verb: "status", thread: "msg_led", line: "same minute" }))?.json.json).toEqual({ thread: "msg_led", line: "same minute", was: "waiting 19" });
  });

  test("summary: at most 8 lines; --clear clears", async () => {
    const { call, coordinators, id } = setup();
    const res = await call({ verb: "summary", text: Array.from({ length: 12 }, (_, i) => `Line ${i}`).join("\n") });
    expect(res?.json.json.lines).toBe(8);
    expect(coordinators.get(id)!.summary!.text.split("\n")).toHaveLength(8);
    expect((await call({ verb: "summary", clear: true }))?.json.json).toEqual({ lines: 0, at: null });
    expect(coordinators.get(id)!.summary).toBeUndefined();
  });

  test("summary preserves Markdown list markers and indentation through the command and store", async () => {
    const { call, coordinators, id } = setup();
    await call({ verb: "summary", text: "  **Release**\r\n1. Check builds\n  - Windows\n2. Publish\n-5 tests  " });
    expect(coordinators.get(id)!.summary!.text).toBe("**Release**\n1. Check builds\n  - Windows\n2. Publish\n-5 tests");
  });

  test("quieting and restoring workers in a burst leaves the last choice in effect", async () => {
    const { call } = setup();
    const thread = "msg_fern";
    for (let i = 0; i < 80; i++) {
      expect((await call({ verb: i % 2 ? "unquiet" : "quiet", thread }))?.status).toBe(200);
    }
    expect((await call({ verb: "show", thread }))?.json.json.quiet).toBeUndefined();
  });

  test("quiet and unquiet change the group without removing work or changing the work state", async () => {
    const { call, coordinators, id } = setup();
    const thread = "msg_fern";
    const show = async () => (await call({ verb: "show", thread }))!.json.json;
    const state = (await show()).state;
    expect((await call({ verb: "quiet", thread: "msg_other" }))?.json.code).toBe("thread_not_managed");
    expect((await call({ verb: "quiet", thread }))?.status).toBe(200);
    expect(await show()).toMatchObject({ state: "quiet", quiet: true });
    expect((await call({ verb: "list" }))!.json.json.threads).toContainEqual(expect.objectContaining({ id: thread, state: "quiet", quiet: true }));
    // In no other state's list or count.
    expect((await call({ verb: "list", state }))!.json.json.threads.map((t: { id: string }) => t.id)).not.toContain(thread);
    expect((await call({ verb: "list", state: "quiet" }))!.json.json.threads.map((t: { id: string }) => t.id)).toEqual([thread]);
    expect((await call({ verb: "coordinators" }))!.json.json.coordinators[0].threads).toMatchObject({ [state]: 0, quiet: 1 });
    expect((await call({ verb: "unquiet", thread }))?.status).toBe(200);
    expect(await show()).toMatchObject({ state });
    expect((await show()).quiet).toBeUndefined();
    coordinators.release(id, thread);
    expect((await call({ verb: "quiet", thread }))?.json.code).toBe("thread_not_managed");
  });

  test("correct: a thread read merged stands under Working with the coordinator's why, until its agent does something new; never over what needs the person", async () => {
    const { call, state, coordinators, id } = setup();
    const thread = "msg_fern";
    state.rows.msg_fern = { last_agent_at: at(5), pulls: { count: 1, headline: { key: "gh:o/r#5", state: "merged" }, items: [{ key: "gh:o/r#5", state: "merged", added_at: at(5), read_at: at(3), checks: null, review: null }] } } as unknown as Partial<InboxListRow>;
    const show = async () => (await call({ verb: "show", thread }))!.json;
    expect((await show()).json.state).toBe("merged");
    // Refused, with why: the wrong reading for this state; a question waiting on the person; flags that do not go together.
    expect((await call({ verb: "correct", thread, as: "waiting" }))!.json).toMatchObject({ code: "correction_refused" });
    expect((await call({ verb: "correct", thread: "msg_led", as: "working" }))!.json.error).toMatch(/needs the person/);
    expect((await call({ verb: "correct", thread, as: "done" }))!.status).toBe(422);
    expect((await call({ verb: "correct", thread, clear: true, why: "x" }))!.status).toBe(422);
    expect((await call({ verb: "correct", thread: "msg_other", as: "working" }))!.json.code).toBe("thread_not_managed");

    const res = await call({ verb: "correct", thread, as: "working", why: "Phase 2 of 3 is left." });
    expect(res!.json.json).toMatchObject({ thread, corrected: { as: "working", why: "Phase 2 of 3 is left." }, state: "working" });
    expect((await show()).json).toMatchObject({ state: "working", corrected: { as: "working", why: "Phase 2 of 3 is left." } });
    expect((await show()).text).toContain("working (corrected by you: Phase 2 of 3 is left.)");
    expect((await call({ verb: "list" }))!.json.text).toContain("working (corrected by you: Phase 2 of 3 is left.)");
    expect((await call({ verb: "list", state: "merged" }))!.json.json.threads).toEqual([]);

    // Its agent writes again: the Inbox's reading is back, and the correction says nothing more.
    state.rows.msg_fern = { ...state.rows.msg_fern, last_agent_at: new Date(T0 + 60_000).toISOString() };
    state.now = T0 + 2 * 60_000;
    expect((await show()).json.state).toBe("merged");
    expect((await show()).json.corrected).toBeUndefined();

    expect((await call({ verb: "correct", thread, clear: true }))!.json.json).toMatchObject({ thread, corrected: null, state: "merged" });
    expect(coordinators.get(id)!.managed.find((m) => m.thread_id === thread)!.corrected).toBeUndefined();
  });

  test("point: a thread on its own live list; any number a minute", async () => {
    const { call, coordinators, id } = setup();
    expect((await call({ verb: "point", thread: "msg_fern" }))?.json.json).toMatchObject({ thread: "msg_fern", pointed: true });
    expect(coordinators.get(id)!.pointed?.thread_id).toBe("msg_fern");
    expect((await call({ verb: "point", thread: "msg_other" }))?.json.code).toBe("thread_not_managed");
    // Once ten a minute (429 rate_limited).
    for (let i = 0; i < 20; i++) expect((await call({ verb: "point", thread: "msg_led" }))?.status).toBe(200);
    expect(coordinators.get(id)!.pointed?.thread_id).toBe("msg_led");
  });

  test("open: a held thread, a message's first attachment in the chat or a held thread, a file here; the record carries it", async () => {
    const chat = thread("msg_chat", "Release week", [
      { id: "msg_chat", thread_id: "msg_chat", seq: 1, author: { kind: "person" }, body: "Where are we?", created_at: at(20) },
      { id: "msg_pic", thread_id: "msg_chat", seq: 9, author: AGENT, body: "Here.", created_at: at(1), attachments: [{ id: "att_landing", name: "landing.png" }, { id: "att_b", name: "b.png" }] },
    ]);
    const was = THREADS.msg_chat!;
    THREADS.msg_chat = chat;
    try {
      const { call, coordinators, id, dir } = setup({ chat });
      const opened = () => coordinators.get(id)!.opened;

      expect((await call({ verb: "open", thread: "msg_fern" }))?.json).toMatchObject({ text: expect.stringMatching(/^Opened Retry policy in the tabs beside your chat\. It opens/), json: { what: { kind: "thread", thread_id: "msg_fern" }, name: "Retry policy" } });
      expect(opened()).toMatchObject({ what: { kind: "thread", thread_id: "msg_fern" }, at: new Date(T0).toISOString() });
      expect((await call({ verb: "open", thread: "msg_pic" }))?.json.json.what).toEqual({ kind: "file", thread_id: "msg_chat", attachment_id: "att_landing" });
      expect((await call({ verb: "open", thread: "msg_fq" }))?.json.json).toMatchObject({ what: { kind: "file", thread_id: "msg_fern", attachment_id: "att_retry" }, name: "retry.png" });

      const files = mkdtempSync(join(tmpdir(), "plannotator-coordinator-open-"));
      roots.push(files);
      const picture = join(files, "landing.png");
      writeFileSync(picture, "png");
      writeFileSync(join(files, ".env"), "TOKEN=1");
      expect((await call({ verb: "open", path: picture }))?.json).toMatchObject({ text: expect.stringMatching(/^Opened landing.png in the tabs beside your chat\. It opens/), json: { what: { kind: "path", path: picture, message_id: "msg_pic" } } });
      expect(opened()?.what).toEqual({ kind: "path", path: picture, message_id: "msg_pic" });

      expect(await call({ verb: "open", path: join(files, "gone.png") })).toMatchObject({ status: 404, json: { code: "file_not_found" } });
      expect(await call({ verb: "open", path: join(files, ".env") })).toMatchObject({ status: 403, json: { code: "file_refused" } });
      expect(await call({ verb: "open", path: join(dir, "inbox", INBOX_COORDINATORS_FILE) })).toMatchObject({ status: 403, json: { code: "file_refused" } });
      expect(await call({ verb: "open", path: files })).toMatchObject({ status: 404, json: { code: "file_not_found" } });
      expect(await call({ verb: "open", thread: "msg_other" })).toMatchObject({ status: 409, json: { code: "thread_not_managed" } });
      expect(await call({ verb: "open", thread: "msg_oq" })).toMatchObject({ status: 409, json: { code: "thread_not_managed" } });
      expect(await call({ verb: "open", thread: "msg_q" })).toMatchObject({ status: 409, json: { code: "no_attachments" } });
      expect(await call({ verb: "open", path: "design/landing.png" })).toMatchObject({ status: 422, json: { field: "path" } });
      expect(await call({ verb: "open" })).toMatchObject({ status: 422, json: { field: "thread" } });
      expect(opened()?.what.kind).toBe("path");
      // Kept as written, read back by a store started after.
      expect(createInboxCoordinators(dir).get(id)!.opened).toEqual(opened());
    } finally {
      THREADS.msg_chat = was;
    }
  });
});

describe("coordinator asks", () => {
  const create = { verb: "ask", key: "mac", from: "msg_chat", name: "Test on a Mac", state: "open" };

  describe("goals to check", () => {
    const merged = (id: string): GoalThreadFact | null => (id === "msg_led" ? { id, end: "merged", prs: ["#12"], moved: null } : id === "msg_fern" ? { id, end: null, prs: [], moved: T0 - H } : null);

    test("a goal whose threads all finished is named by asks --check and marked in asks, until it is kept with why", async () => {
      const { call, dir, id } = setup({ goalFacts: merged });
      await call({ ...create, state: "in-progress", threads: ["msg_led"] });
      await call({ ...create, key: "retry", name: "Retry on 429", threads: ["msg_fern"] });
      const check = (await call({ verb: "asks", check: true }))!.json;
      expect(check.json.check).toEqual([{ key: "mac", kind: "landed", detail: "its threads are finished: msg_led merged #12", times: 0 }]);
      expect(check.text).toContain('mac "Test on a Mac": its threads are finished: msg_led merged #12.');
      expect((await call({ verb: "asks" }))!.json.text).toContain("[check: landed]");
      expect((await call({ verb: "ask", key: "mac", keep: "Waits for the release." }))!.json.text).toContain('\n--keep is not shown on the Goal page. To set what the person sees: plannotator inbox coordinator ask mac --now "…"');
      expect((await call({ verb: "asks", check: true }))!.json.json.check).toEqual([]);
      expect((await call({ verb: "asks" }))!.json.text).not.toContain("[check");
      // Kept across a restart: the file holds it.
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.kept).toMatchObject([{ fact: "landed:msg_led", why: "Waits for the release." }]);
    });

    test("keep omits the --now reminder when the goal already has a --now line", async () => {
      const { call } = setup({ goalFacts: merged });
      await call({ ...create, state: "in-progress", threads: ["msg_led"], now: "Waiting for the next desktop build." });
      expect((await call({ verb: "ask", key: "mac", keep: "Waits for the release." }))!.json.text).not.toContain("--now");
    });

    test("keep --waits-on: kept across a restart, also when nothing is named; unknown or closed is refused and changes nothing", async () => {
      const goalQuestion = (id: string): GoalQuestionFact | null => (id === "msg_q/q-1" ? { open: true } : id === "msg_q/q-2" ? { open: false, ended: T0 } : null);
      const { call, dir, id, state } = setup({ goalQuestion });
      await call({ ...create, state: "in-progress" });
      const keep = (waits_on: string) => call({ verb: "ask", key: "mac", keep: "Asked which Mac.", waits_on });
      expect(await keep("msg_other/q-1")).toMatchObject({ status: 404, json: { code: "question_not_found" } });
      expect(await keep("msg_q/q-2")).toMatchObject({ status: 409, json: { code: "question_not_open" } });
      expect(await keep("msg_q")).toMatchObject({ status: 422, json: { field: "waits_on" } });
      expect(await call({ verb: "ask", key: "mac", state: "open", waits_on: "msg_q/q-1" })).toMatchObject({ status: 422, json: { field: "waits_on" } });
      const kept = () => createInboxCoordinators(dir).get(id)!.asks![0]!.kept;
      expect(kept()).toBeUndefined();
      expect(await keep("msg_q/q-1")).toMatchObject({ status: 200 });
      expect(kept()).toMatchObject([{ why: "Asked which Mac.", waits_on: "msg_q/q-1" }]);
      state.now = T0 + 72 * H;
      expect((await call({ verb: "asks", check: true }))!.json.json.check).toEqual([]);
    });

    test("the answer after completing a named goal no longer marks it to check", async () => {
      const { call } = setup({ goalFacts: merged });
      await call({ ...create, state: "in-progress", threads: ["msg_led"] });
      expect((await call({ verb: "ask", key: "mac", state: "complete", result: "Tested on macOS 15." }))!.json.text).not.toContain("[check");
    });

    test("a goal reopened after a completion by mistake drops the old result", async () => {
      const { call, dir, id } = setup();
      await call({ ...create, state: "complete", result: "Tested on macOS 15." });
      await call({ verb: "ask", key: "mac", state: "in-progress" });
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.result).toBeUndefined();
    });

    test("pause: kept with its why, never named to check, marked in asks; any --state resumes it; refused on a complete goal", async () => {
      const { call, coordinators, dir, id } = setup({ goalFacts: merged });
      await call({ ...create, state: "in-progress", threads: ["msg_led"] });
      const paused = (await call({ verb: "ask", key: "mac", pause: "Waits for team accounts." }))!;
      expect(paused.status).toBe(200);
      expect(paused.json.text).toContain("Paused mac: Waits for team accounts.");
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.paused).toEqual({ why: "Waits for team accounts.", at: new Date(T0).toISOString() });
      expect((await call({ verb: "asks", check: true }))!.json.json.check).toEqual([]);
      expect((await call({ verb: "asks" }))!.json.text).toContain("[paused]");
      expect(coordinators.get(id)!.activity!.at(-1)!.text).toBe('Paused "Test on a Mac": Waits for team accounts.');
      await call({ verb: "ask", key: "mac", state: "in-progress" });
      expect(coordinators.get(id)!.asks![0]!.paused).toBeUndefined();
      await call({ verb: "ask", key: "mac", state: "complete", result: "Tested on macOS 15." });
      expect(await call({ verb: "ask", key: "mac", pause: "Later." })).toMatchObject({ status: 409, json: { code: "goal_complete" } });
      expect(await call({ verb: "ask", key: "mac", pause: "  " })).toMatchObject({ status: 422, json: { field: "pause" } });
    });

    test("a goal remembers when it was completed, for the shipped ones' order; reopened, it forgets", async () => {
      const { call, state, coordinators, dir, id } = setup();
      await call({ ...create, state: "in-progress" });
      expect(coordinators.get(id)!.asks![0]!.completed_at).toBeUndefined();
      state.now = T0 + H;
      await call({ verb: "ask", key: "mac", state: "complete", result: "Tested on macOS 15." });
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.completed_at).toBe(new Date(T0 + H).toISOString());
      await call({ verb: "ask", key: "mac", state: "in-progress" });
      expect(coordinators.get(id)!.asks![0]!.completed_at).toBeUndefined();
    });

    test("into a complete goal is refused and nothing moves", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, state: "complete" });
      await call({ ...create, key: "mac2", name: "Test the Mac install", threads: ["msg_fern"] });
      expect(await call({ verb: "ask", key: "mac2", into: "mac" })).toMatchObject({ status: 409, json: { code: "goal_complete" } });
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["mac", "mac2"]);
    });

    test("unfold undoes the last fold in one command: both goals as they were, kept and named included", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"], details: "Wants: the Mac install." });
      await call({ ...create, key: "mac2", name: "Test the Mac install", state: "in-progress", threads: ["msg_led"], details: "Left: macOS 15." });
      coordinators.keepAsk(id, "mac2", { fact: "landed:msg_led", why: "until it ships", at: new Date(T0).toISOString() });
      const before = structuredClone(coordinators.get(id)!.asks);
      const detailsBefore = coordinators.askDetails(id, ["mac", "mac2"]);
      await call({ verb: "ask", key: "mac2", into: "mac" });
      const out = (await call({ verb: "ask", key: "mac", unfold: true }))!;
      expect(out.status).toBe(200);
      // In their order, as they were (ops, 2026-12-16: a, b, c came back as a, c, b).
      const plain = (asks: typeof before) => (asks ?? []).map(({ details_at: _d, ...a }) => a);
      expect(plain(coordinators.get(id)!.asks)).toEqual(plain(before));
      expect(Object.fromEntries(Object.entries(coordinators.askDetails(id, ["mac", "mac2"])).map(([k, v]) => [k, v.text]))).toEqual(Object.fromEntries(Object.entries(detailsBefore).map(([k, v]) => [k, v.text])));
      expect(coordinators.get(id)!.activity!.at(-1)!.text).toBe('Took "Test the Mac install" back out of "Test on a Mac"');
      expect(await call({ verb: "ask", key: "mac", unfold: true })).toMatchObject({ status: 409, json: { code: "nothing_to_unfold" } });
    });

    test("unfold puts the goal back in its place and keeps what changed after the fold: a later thread, later details", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"], details: "Wants: the Mac install." });
      await call({ ...create, key: "mac2", name: "Test the Mac install", state: "in-progress", threads: ["msg_led"], details: "Left: macOS 15." });
      await call({ ...create, key: "notes", name: "Release notes", details: "Wants: notes." });
      await call({ verb: "ask", key: "mac2", into: "mac" });
      // After the fold: another thread on it, and a line added to its description.
      await call({ verb: "ask", key: "mac", threads: ["msg_fern", "msg_led", "msg_done"] });
      const folded = coordinators.askDetails(id, ["mac"]).mac!.text;
      await call({ verb: "ask", key: "mac", details: `${folded}\nDecided: macOS 15 only.` });
      expect((await call({ verb: "ask", key: "mac", unfold: true }))!.status).toBe(200);
      const asks = coordinators.get(id)!.asks!;
      expect(asks.map((a) => a.key)).toEqual(["mac", "mac2", "notes"]);
      expect(asks.map((a) => a.threads ?? [])).toEqual([["msg_fern", "msg_done"], ["msg_led"], []]);
      const text = (key: string) => coordinators.askDetails(id, [key])[key]?.text;
      expect(text("mac")).toBe("Wants: the Mac install.\nDecided: macOS 15 only.");
      expect(text("mac2")).toBe("Left: macOS 15.");
      expect(text("notes")).toBe("Wants: notes.");
    });

    test("remove is refused on a goal that holds a fold, naming what is folded in; unfolded, it goes", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"] });
      await call({ ...create, key: "mac2", name: "Test the Mac install" });
      await call({ verb: "ask", key: "mac2", into: "mac" });
      const refused = (await call({ verb: "ask", key: "mac", remove: true }))!;
      expect(refused).toMatchObject({ status: 409, json: { code: "goal_holds_folds" } });
      expect(refused.json.error).toContain('"Test the Mac install"');
      expect(refused.json.error).toContain("ask mac --unfold");
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["mac"]);
      await call({ verb: "ask", key: "mac", unfold: true });
      expect((await call({ verb: "ask", key: "mac", remove: true }))!.status).toBe(200);
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["mac2"]);
    });

    test("folds undone in another order, or with the list changed between, put each goal back after its neighbour", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      for (const key of ["a", "b", "c", "d"]) await call({ ...create, key, name: `Goal ${key}` });
      await call({ verb: "ask", key: "b", into: "a" });
      await call({ verb: "ask", key: "d", into: "c" });
      await call({ verb: "ask", key: "a", unfold: true });
      await call({ verb: "ask", key: "c", unfold: true });
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["a", "b", "c", "d"]);
      // The other order, and a goal removed and one added between.
      await call({ verb: "ask", key: "b", into: "a" });
      await call({ verb: "ask", key: "d", into: "c" });
      await call({ ...create, key: "e", name: "Goal e" });
      await call({ verb: "ask", key: "c", unfold: true });
      await call({ verb: "ask", key: "a", unfold: true });
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["a", "b", "c", "d", "e"]);
      // The first goal folded away comes back first.
      await call({ verb: "ask", key: "a", into: "b" });
      await call({ verb: "ask", key: "b", unfold: true });
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["a", "b", "c", "d", "e"]);
    });

    test("every fold into one goal can be undone, however many: no silent limit", async () => {
      const { call, coordinators, dir, id } = setup({ goalFacts: merged });
      await call({ ...create, key: "hub", name: "Hub" });
      const keys = Array.from({ length: 12 }, (_, n) => `dup${n}`);
      for (const key of keys) {
        await call({ ...create, key, name: `Duplicate ${key}` });
        await call({ verb: "ask", key, into: "hub" });
      }
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.folded).toHaveLength(12);
      for (const _ of keys) expect((await call({ verb: "ask", key: "hub", unfold: true }))!.status).toBe(200);
      expect(coordinators.get(id)!.asks!.map((a) => a.key)).toEqual(["hub", ...keys]);
    });

    test("unfold after a restart: the place and what the fold added are read back from disk", async () => {
      const { call, dir, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"], details: "Wants: the Mac install." });
      await call({ ...create, key: "mac2", name: "Test the Mac install", threads: ["msg_led"], details: "Left: macOS 15." });
      await call({ ...create, key: "notes", name: "Release notes" });
      await call({ verb: "ask", key: "mac2", into: "mac" });
      const again = createInboxCoordinators(dir);
      expect(again.unfoldAsk(id, "mac")).not.toBeNull();
      expect(again.get(id)!.asks!.map((a) => a.key)).toEqual(["mac", "mac2", "notes"]);
      expect(again.askDetails(id, ["mac"]).mac!.text).toBe("Wants: the Mac install.");
    });

    test("unfold keeps a description rewritten after the fold as it is", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"], details: "Wants: the Mac install." });
      await call({ ...create, key: "mac2", name: "Test the Mac install", threads: ["msg_led"], details: "Left: macOS 15." });
      await call({ verb: "ask", key: "mac2", into: "mac" });
      await call({ verb: "ask", key: "mac", details: "Wants: the Mac install, on macOS 15 and 14." });
      await call({ verb: "ask", key: "mac", unfold: true });
      expect(coordinators.askDetails(id, ["mac"]).mac!.text).toBe("Wants: the Mac install, on macOS 15 and 14.");
      expect(coordinators.askDetails(id, ["mac2"]).mac2!.text).toBe("Left: macOS 15.");
    });

    test("a fold brings the goal's links and the messages its words come from; unfold gives both back, and keeps a link added since", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      const site = (page: string) => `https://example.com/${page}`;
      await call({ ...create, links: [site("both")] });
      await call({ ...create, key: "mac2", name: "Test the Mac install", details: `Left: macOS 15. [${create.from}]`, links: [site("both"), site("second")] });
      const goal = (key: string) => {
        const links = coordinators.get(id)!.asks!.find((a) => a.key === key)!.links?.map((link) => (link.kind === "url" ? link.url : link.kind));
        return { links, from: coordinators.askDetails(id, [key])[key]?.from?.map((one) => one.message_id) };
      };
      await call({ verb: "ask", key: "mac2", into: "mac" });
      expect(goal("mac")).toEqual({ links: [site("both"), site("second")], from: [create.from] });
      await call({ verb: "ask", key: "mac", links: [site("later")] });
      await call({ verb: "ask", key: "mac", unfold: true });
      expect(goal("mac")).toEqual({ links: [site("both"), site("later")], from: undefined });
      expect(goal("mac2")).toEqual({ links: [site("both"), site("second")], from: [create.from] });
    });

    test("unfold is refused while another goal took the folded goal's key", async () => {
      const { call } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"] });
      await call({ ...create, key: "mac2", name: "Test the Mac install" });
      await call({ verb: "ask", key: "mac2", into: "mac" });
      await call({ ...create, key: "mac2", name: "Something else" });
      expect(await call({ verb: "ask", key: "mac", unfold: true })).toMatchObject({ status: 409, json: { code: "key_taken" } });
    });

    test("keep with nothing named on the goal is refused and changes nothing", async () => {
      const { call, dir, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_fern"] });
      expect(await call({ verb: "ask", key: "mac", keep: "Because." })).toMatchObject({ status: 409, json: { code: "nothing_to_keep" } });
      expect(createInboxCoordinators(dir).get(id)!.asks![0]!.kept).toBeUndefined();
      expect((await call({ verb: "ask", key: "mac", keep: "Because.", state: "open" }))!.status).toBe(422);
    });

    test("into folds a duplicate into the other goal: its threads and description move, it leaves the list, and activity says so", async () => {
      const { call, coordinators, id } = setup({ goalFacts: merged });
      await call({ ...create, threads: ["msg_led"], details: "Wants: the Mac install." });
      await call({ ...create, key: "mac2", name: "Test the Mac install", threads: ["msg_fern"], details: "Left: macOS 15." });
      const out = (await call({ verb: "ask", key: "mac2", into: "mac" }))!;
      expect(out.status).toBe(200);
      expect(coordinators.get(id)!.asks!.map((a) => [a.key, a.threads])).toEqual([["mac", ["msg_led", "msg_fern"]]]);
      const details = coordinators.askDetails(id, ["mac", "mac2"]);
      expect(details.mac!.text).toContain("Wants: the Mac install.");
      expect(details.mac!.text).toContain("Left: macOS 15.");
      // The person's own words of the folded goal stay: its name and their message.
      expect(details.mac!.text.split("\n")).toContain('Folded in: "Test the Mac install". [msg_chat]');
      expect(details.mac!.text.split("\n")).toContain("Their words: Where are we? [msg_chat]");
      expect(details.mac2).toBeUndefined();
      expect(coordinators.get(id)!.activity!.at(-1)!.text).toBe('Merged "Test the Mac install" into "Test on a Mac"');
      expect(await call({ verb: "ask", key: "mac", into: "mac" })).toMatchObject({ status: 422 });
      expect(await call({ verb: "ask", key: "mac", into: "gone" })).toMatchObject({ status: 404, json: { code: "ask_not_found" } });
    });
  });

  test("multiple requests from one message persist independently across retries, updates and an agent switch", async () => {
    const { call, state, coordinators, dir, id } = setup();
    let updates = 0;
    const unsubscribe = coordinators.subscribe(() => updates++);
    expect((await call({ verb: "asks" }))!.json.json.asks).toEqual([]);
    expect((await call(create))!.status).toBe(200);
    await call(create);
    expect(updates).toBe(1);
    await call({ ...create, key: "notes", name: "Release\nnotes" });
    await call({ verb: "ask", key: "mac", state: "in-progress" });
    state.owner = "ses_new";
    expect((await call(create))!.status).toBe(403);
    await call({ verb: "ask", key: "mac", state: "complete" }, { session: state.owner });
    const read = (await call({ verb: "asks" }, { session: state.owner }))!.json.json.asks;
    expect(read).toMatchObject([
      { key: "mac", name: "Test on a Mac", message: { id: "msg_chat" }, state: "complete" },
      { key: "notes", name: "Release notes", message: { id: "msg_chat" }, state: "open" },
    ]);
    expect(createInboxCoordinators(dir).get(id)!.asks).toEqual([
      { key: "mac", name: "Test on a Mac", message_id: "msg_chat", state: "complete", completed_at: new Date(T0).toISOString() },
      { key: "notes", name: "Release notes", message_id: "msg_chat", state: "open" },
    ]);
    expect(updates).toBe(4);
    unsubscribe();
  });

  test("a released worker cannot replace an ask's current worker", async () => {
    const { call, coordinators, id, dir } = setup();
    expect((await call({ ...create, threads: ["msg_led"] }))!.status).toBe(200);
    expect(coordinators.release(id, "msg_fern")).not.toBeNull();
    const response = await call({ verb: "ask", key: "mac", threads: ["msg_fern"] });
    const saved = createInboxCoordinators(dir).get(id)!.asks![0]!;
    expect([response?.status, response?.json.code, saved.threads]).toEqual([409, "thread_not_managed", ["msg_led"]]);
  });

  test("a request names the held threads working on it: replaced on each write, kept across a restart, only threads it holds", async () => {
    const { call, coordinators, dir, id } = setup();
    expect((await call({ ...create, threads: ["msg_led"] }))!.status).toBe(200);
    // Linking alone keeps the state; the list given replaces the last.
    expect((await call({ verb: "ask", key: "mac", threads: ["msg_fern", "msg_led", "msg_fern"] }))!.json.json).toMatchObject({ state: "open", threads: [{ id: "msg_fern", name: "Retry policy" }, { id: "msg_led", name: "Ledger rounding bug" }] });
    expect((await call({ verb: "ask", key: "mac", state: "complete" }))!.json.json).toMatchObject({ state: "complete", threads: [{ id: "msg_fern" }, { id: "msg_led" }] });
    expect(await call({ verb: "ask", key: "mac", threads: ["msg_other"] })).toMatchObject({ status: 409, json: { code: "thread_not_managed" } });
    for (const threads of ["msg_led", ["two words"], [""]]) expect((await call({ verb: "ask", key: "mac", threads }))!.status).toBe(422);
    expect((await call({ verb: "asks" }))!.json.text).toBe("mac  complete  msg_chat  Test on a Mac  msg_fern msg_led");
    expect(createInboxCoordinators(dir).get(id)!.asks).toEqual([{ key: "mac", name: "Test on a Mac", message_id: "msg_chat", state: "complete", threads: ["msg_fern", "msg_led"], completed_at: new Date(T0).toISOString() }]);
    expect(coordinators.get(id)!.asks![0]!.threads).toEqual(["msg_fern", "msg_led"]);
    // None clears them, and only them: the state and the source stay.
    expect((await call({ verb: "ask", key: "mac", threads: [] }))!.status).toBe(200);
    expect(createInboxCoordinators(dir).get(id)!.asks).toEqual([{ key: "mac", name: "Test on a Mac", message_id: "msg_chat", state: "complete", completed_at: new Date(T0).toISOString() }]);
  });

  test("an ask still worked on without a description says so when it is logged or changed; one with it, or done, does not", async () => {
    const { call } = setup();
    const text = async (body: Record<string, unknown>) => (await call(body))!.json.text as string;
    expect(await text({ ...create })).toContain("ask mac --details -");
    expect(await text({ verb: "ask", key: "mac", state: "in-progress" })).toContain("no description yet");
    expect(await text({ verb: "ask", key: "mac", details: "Wants: a clean install." })).not.toContain("no description yet");
    expect(await text({ ...create, key: "done", state: "complete" })).not.toContain("no description yet");
  });

  test("--answer keeps the message that told the person, only an agent's and only while complete", async () => {
    const { call, dir, id } = setup({ chat: thread("msg_chat", "Chat", [THREADS.msg_chat!.messages[0]!, msg("msg_chat", "msg_told", 2, "Two are running.", 1)]) });
    const saved = () => createInboxCoordinators(dir).get(id)!.asks![0]!.answer;
    expect((await call({ ...create, state: "complete", result: "Two are running.", answer: "msg_told" }))!.status).toBe(200);
    expect(saved()).toEqual({ thread_id: "msg_chat", message_id: "msg_told" });
    // The person's own message never stands as the answer.
    expect(await call({ verb: "ask", key: "mac", answer: "msg_chat" })).toMatchObject({ status: 422, json: { field: "answer" } });
    expect(saved()).toEqual({ thread_id: "msg_chat", message_id: "msg_told" });
    await call({ verb: "ask", key: "mac", state: "in-progress" });
    expect(saved()).toBeUndefined();
    expect(await call({ verb: "ask", key: "mac", answer: "msg_told" })).toMatchObject({ status: 422, json: { field: "answer" } });
  });

  test("completing a goal with threads asks once for the message that told the person, unless the call names it or says there is none", async () => {
    const { call } = setup({ chat: thread("msg_chat", "Chat", [THREADS.msg_chat!.messages[0]!, msg("msg_chat", "msg_told", 2, "It installs.", 1)]) });
    const fix = (key: string) => `coordinator ask ${key} --answer <message>`;
    const finish = async (key: string, more: Record<string, unknown> = {}, threads: string[] = ["msg_led"]) => {
      await call({ ...create, key, threads });
      return (await call({ verb: "ask", key, state: "complete", result: "It installs.", ...more }))!.json.text as string;
    };
    expect(await finish("untold")).toContain(fix("untold"));
    // Said once: completing it again says nothing, and reopened it is asked for again.
    expect(await finish("untold")).toContain(fix("untold"));
    expect((await call({ verb: "ask", key: "untold", state: "complete", result: "It installs on a new Mac." }))!.json.text).not.toContain("--answer");
    // Logged complete in one call, it became complete there too.
    expect((await call({ ...create, key: "at-once", state: "complete", result: "It installs.", threads: ["msg_led"] }))!.json.text).toContain(fix("at-once"));
    expect(await finish("told", { answer: "msg_told" })).not.toContain("--answer");
    expect(await finish("nothing", { answer: "" })).not.toContain("--answer");
    expect(await finish("alone", {}, [])).not.toContain("--answer");
    // With no result either, both are asked for, the result first.
    const both = await finish("both", { result: undefined });
    expect(both.indexOf("ask both --state complete --result")).toBeGreaterThan(0);
    expect(both.indexOf(fix("both"))).toBeGreaterThan(both.indexOf("ask both --state complete --result"));
  });

  test("--show names a goal's pictures in order, at any state, and a bad one changes nothing", async () => {
    const files = [1, 2, 3].map(i => ({ id: "att_" + String(i).padStart(26, "0"), kind: i === 3 ? "video" : "image", name: `shot-${i}.png` }));
    const { call, dir, id } = setup({ chat: thread("msg_chat", "Chat", [
      THREADS.msg_chat!.messages[0]!, { ...msg("msg_chat", "msg_proof", 2, "New and old", 1), inline_images: files },
    ]) });
    const pictures = () => createInboxCoordinators(dir).get(id)!.asks![0]!.pictures;
    await call({ ...create, state: "in-progress", show: "msg_proof/1 A, your pick, msg_proof/3" });
    expect(pictures()).toEqual([
      { id: files[0]!.id, name: "A, your pick", kind: "image", thread_id: "msg_chat" } as never,
      { id: files[2]!.id, name: "After", kind: "video", thread_id: "msg_chat" } as never,
    ]);
    for (const show of ["msg_proof/4", "msg_gone/1", "msg_proof/1,msg_proof/1", "shot-1.png"]) expect(await call({ verb: "ask", key: "mac", show })).toMatchObject({ status: 422, json: { field: "show" } });
    expect(pictures()).toHaveLength(2);
    await call({ verb: "ask", key: "mac", show: "" });
    expect(pictures()).toBeUndefined();
    const finish = { ...create, state: "complete", result: "The installer opens cleanly." };
    expect((await call({ ...finish, show: "msg_proof/2,msg_proof/1" }))!.status).toBe(200);
    await call({ verb: "ask", key: "mac", details: "Verified." });
    expect((await call({ ...finish, result: "Bad", show: "msg_proof/4" }))!.status).not.toBe(200);
    const saved = () => createInboxCoordinators(dir).get(id)!.asks![0]!.result;
    expect(saved()).toEqual({ text: finish.result, media: [files[1]!.id, files[0]!.id] });
    await call({ ...finish, result: "No visual change." });
    expect(saved()).toEqual({ text: "No visual change.", media: [] });
    expect(pictures()).toBeUndefined();
  });

  describe("what belongs to a goal", () => {
    const att = (i: number) => "att_" + String(i).padStart(26, "0");
    const key = (n: number) => `github.com/acme/ledger#${n}`;
    const pulls = (...list: [number, string][]) => {
      const items = list.map(([n, state]) => ({ key: key(n), state, added_at: at(5), read_at: at(1), checks: null, review: null }));
      return { pulls: { count: items.length, headline: { key: items[0]!.key, state: items[0]!.state }, items } } as Partial<InboxListRow>;
    };
    /** One chat message of the person's, and a worker's thread with a picture in its text, then two pages. */
    const goal = () => {
      const was = THREADS.msg_led!;
      THREADS.msg_led = { ...was, messages: [...was.messages, {
        ...msg("msg_led", "msg_pages", 3, "Two pages", 9),
        inline_images: [{ id: att(1), kind: "image", name: "shot.png" }],
        attachments: [{ id: att(2), kind: "html", name: "sizes.html" }, { id: att(3), kind: "html", name: "study.html" }],
      } as unknown as InboxThread["messages"][number]] };
      const asked = { ...THREADS.msg_chat!.messages[0]!, body: "First, the sync.\n\nThen the grid:  it\u2019s like going through a folder. Some want mini, some want large." };
      const made = setup({ chat: thread("msg_chat", "Chat", [asked]) });
      made.state.rows.msg_led = pulls([12, "merged"], [14, "open"]);
      return { ...made, goals: () => createInboxCoordinators(made.dir).get(made.id)!.asks!, back: () => void (THREADS.msg_led = was) };
    };

    test("links of every kind are kept in order, renamed by a second one, taken off, and refused when there is nothing there", async () => {
      const { call, coordinators, id, goals, back } = goal();
      try {
        await call({ ...create, threads: ["msg_led"] });
        const links = ["msg_pages/2 Size comparison", "#12", "Acme/Ledger#99 The old one", "msg_pages What they found", "https://example.com/notes/"];
        expect((await call({ verb: "ask", key: "mac", links }))!.status).toBe(200);
        const page = { kind: "file", thread_id: "msg_led", message_id: "msg_pages", attachment_id: att(2), name: "Size comparison", page: true };
        expect(goals()[0]!.links).toEqual([
          page as never,
          { kind: "pull", pull: key(12), url: "https://github.com/acme/ledger/pull/12" },
          { kind: "pull", pull: key(99), url: "https://github.com/Acme/Ledger/pull/99", name: "The old one" },
          { kind: "message", thread_id: "msg_led", message_id: "msg_pages", name: "What they found" },
          { kind: "url", url: "https://example.com/notes/", name: "example.com/notes" },
        ]);
        // What `asks <key>` prints first on a link's line is what --unlink takes.
        const text = (await call({ verb: "asks", key: "mac" }))!.json.text as string;
        for (const line of ["msg_pages/2  Size comparison", "acme/ledger#12  merged", "msg_pages  What they found"]) expect(text).toContain(`\n  ${line}`);
        expect(text).toMatch(/cme\/.edger#99 {2}state not known/);
        await call({ verb: "ask", key: "mac", links: ["msg_pages/2 Sizes"], unlinks: ["#12", "acme/ledger#99", "msg_pages", "https://example.com/notes/"] });
        expect(goals()[0]!.links).toEqual([{ ...page, name: "Sizes" } as never]);
        // Other changes leave them alone; a caller holding the list cannot change the record through it.
        await call({ verb: "ask", key: "mac", state: "in-progress" });
        coordinators.get(id)!.asks![0]!.links!.length = 0;
        expect(coordinators.get(id)!.asks![0]!.links).toHaveLength(1);
        // One bad link keeps the good one beside it out too.
        for (const bad of ["msg_pages/4", "msg_gone/1", "msg_pages", "msg_led Its thread", "#77", "javascript:alert(1)", "https://me:pw@example.com/", "notes.html"]) {
          expect(await call({ verb: "ask", key: "mac", links: ["#14", bad] })).toMatchObject({ status: 422, json: { field: "link" } });
        }
        expect(await call({ verb: "ask", key: "mac", unlinks: ["#12"] })).toMatchObject({ status: 422, json: { field: "unlink" } });
        expect(goals()[0]!.links).toHaveLength(1);
        await call({ verb: "ask", key: "mac", unlinks: ["msg_pages"] });
        expect(goals()[0]).not.toHaveProperty("links");
      } finally {
        back();
      }
    });

    test("a quote is the person's own words, and where it stands goes when the goal is complete", async () => {
      const { call, goals, back } = goal();
      try {
        await call(create);
        expect((await call({ verb: "ask", key: "mac", quote: "the grid: it's like going through a folder. \u2026 some want large.", now: "Built, not out yet." }))!.status).toBe(200);
        expect(goals()[0]).toMatchObject({ quote: "the grid: it's like going through a folder. \u2026 some want large.", now: { text: "Built, not out yet.", at: expect.any(String) } });
        for (const quote of ["the grid is like a folder", "some want large \u2026 the grid", "\u2026"]) expect(await call({ verb: "ask", key: "mac", quote })).toMatchObject({ status: 422, json: { field: "quote" } });
        expect(await call({ verb: "ask", key: "mac", state: "complete", now: "Almost." })).toMatchObject({ status: 422, json: { field: "now" } });
        expect(goals()[0]!.state).toBe("open");
        await call({ verb: "ask", key: "mac", state: "complete", result: "The grid has three sizes." });
        expect(goals()[0]).not.toHaveProperty("now");
        expect(goals()[0]).toHaveProperty("quote");
        await call({ verb: "ask", key: "mac", quote: "" });
        expect(goals()[0]).not.toHaveProperty("quote");
      } finally {
        back();
      }
    });

    test("completing asks for the result once it is missing, and names what its threads made that no goal links", async () => {
      const { call, back } = goal();
      try {
        const text = async (body: Record<string, unknown>) => (await call(body))!.json.text as string;
        await call({ ...create, threads: ["msg_led"] });
        // Its thread works on this goal alone: the pull requests are its own already, the pages are still to choose.
        const alone = await text({ verb: "ask", key: "mac", state: "complete" });
        expect(alone).toContain("no result yet");
        expect(alone).not.toContain("acme/ledger#12");
        expect(alone).toContain("msg_pages/3 study.html");
        expect(await text({ verb: "asks", key: "mac" })).toContain("shown without a link:\n  acme/ledger#12  merged\n  acme/ledger#14  open");
        // Shared with another goal: they are nobody's until linked, and one linked to either is not offered again.
        await call({ ...create, key: "notes", name: "Notes", threads: ["msg_led"] });
        await call({ verb: "ask", key: "notes", links: ["#14", "msg_pages/2"] });
        expect(await text({ verb: "asks", key: "mac" })).not.toContain("acme/ledger#12");
        const shared = await text({ verb: "ask", key: "mac", state: "complete", result: "It installs." });
        expect(shared).toContain("acme/ledger#12");
        expect(shared).toContain("msg_pages/3 study.html");
        for (const gone of ["no result yet", "acme/ledger#14", "sizes.html", "shot.png"]) expect(shared).not.toContain(gone);
        await call({ verb: "ask", key: "mac", links: ["#12", "msg_pages/3"] });
        expect(await text({ verb: "ask", key: "mac", state: "complete" })).toBe("mac  complete  msg_chat  Test on a Mac  msg_led");
      } finally {
        back();
      }
    });
  });

  test("details name the messages they come from: read when written, kept once the thread is let go, and one that is not there is refused", async () => {
    const { call, coordinators, dir, id } = setup();
    const details = "You asked where it stands. [msg_chat]\nThe rule is open. [msg_led, msg_q]";
    expect((await call({ ...create, threads: ["msg_led"], details }))!.status).toBe(200);
    const from = coordinators.askDetails(id, ["mac"]).mac!.from!;
    expect(from.map((one) => [one.message_id, one.thread_id])).toEqual([["msg_chat", "msg_chat"], ["msg_led", "msg_led"], ["msg_q", "msg_led"]]);
    // The person's message has no writer's name; an agent's has its own.
    expect(from[0]!.who).toBeUndefined();
    expect(from[2]!.who).toBeTruthy();
    expect(createInboxCoordinators(dir).askDetails(id, ["mac"]).mac!.from).toEqual(from);
    const refused = (await call({ verb: "ask", key: "mac", details: "Made up. [msg_never]" }))!;
    expect([refused.status, JSON.stringify(refused.json)]).toEqual([422, expect.stringContaining("msg_never")]);
    expect(coordinators.askDetails(id, ["mac"]).mac!.text).toBe(details);
    coordinators.release(id, "msg_led");
    expect((await call({ verb: "ask", key: "mac", details: "The rule is settled. [msg_q]" }))!.status).toBe(200);
    expect(coordinators.askDetails(id, ["mac"]).mac!.from).toEqual([from[2]!]);
  });

  test("details: kept whole with the ask, replaced, left alone, cleared; the list only marks them, and asks <key> reads one in full", async () => {
    const { call, coordinators, dir, id, state } = setup();
    let updates = 0;
    coordinators.subscribe(() => updates++);
    // Long, with lines of its own: nothing is cut.
    const long = `Wants: "a Mac that never had it".\n\nDecided: ${"macOS 15 only. ".repeat(4000)}end`;
    const made = await call({ ...create, threads: ["msg_led"], details: `\u0007${long}\n` });
    expect(made!.json.json).toEqual({ key: "mac", name: "Test on a Mac", state: "open", result: null, answer: null, now: null, quote: null, links: [], pictures: [], details: { at: expect.any(String) }, threads: [{ id: "msg_led", name: "Ledger rounding bug" }], message: { id: "msg_chat" } });
    expect(updates).toBe(1);
    await call({ ...create, key: "plain", name: "No notes" });
    const list = (await call({ verb: "asks" }))!.json;
    expect(list.text).toBe("mac  open  msg_chat  Test on a Mac  msg_led  [details]\nplain  open  msg_chat  No notes");
    expect(JSON.stringify(list)).not.toContain("macOS 15");
    // Another change leaves them alone.
    await call({ verb: "ask", key: "mac", state: "in-progress" });
    const one = (await call({ verb: "asks", key: "mac" }))!.json;
    expect(one.json).toEqual({ key: "mac", name: "Test on a Mac", state: "in-progress", result: null, answer: null, now: null, quote: null, links: [], pictures: [], details: { text: long, at: made!.json.json.details.at }, threads: [{ id: "msg_led", name: "Ledger rounding bug" }], message: { id: "msg_chat", at: at(20), words: "Where are we?" } });
    for (const part of ["mac  in-progress  Test on a Mac", "Wants:", "msg_led  Ledger rounding bug", "The person's message (msg_chat, 20 h ago):\n  Where are we?"]) expect(one.text).toContain(part);
    // A new coordinator process, the Inbox restarted: still there.
    expect(createInboxCoordinators(dir).askDetails(id, ["mac", "plain"])).toEqual({ mac: one.json.details });
    // Replaced: told once, and its time moves, so a window reads it again. The same text again changes nothing.
    updates = 0;
    const again = await call({ verb: "ask", key: "mac", details: "Left: the dialog." });
    expect(again!.json.json.details.at > made!.json.json.details.at).toBe(true);
    await call({ verb: "ask", key: "mac", details: "Left: the dialog." });
    expect(updates).toBe(1);
    // Blank clears them, and only them.
    expect((await call({ verb: "ask", key: "mac", details: " " }))!.json.text).toBe("mac  in-progress  msg_chat  Test on a Mac  msg_led");
    expect((await call({ verb: "asks", key: "mac" }))!.json).toMatchObject({ json: { details: null }, text: expect.stringContaining("No details.") });
    // Removed with its ask: the same key used again for other work starts with none.
    await call({ verb: "ask", key: "mac", details: "Old work." });
    await call({ verb: "ask", key: "mac", remove: true });
    expect((await call(create))!.json.json.details).toBeNull();
    expect(await call({ verb: "asks", key: "gone" })).toMatchObject({ status: 404, json: { code: "ask_not_found" } });
    for (const body of [{ verb: "ask", key: "mac", remove: true, details: "x" }, { verb: "ask", key: "mac", details: 3 }, { verb: "asks", details: "x" }, { verb: "asks", key: "two words" }]) expect((await call(body))!.status).toBe(422);
    // A key is any word, one every object has too.
    await call({ ...create, key: "constructor" });
    expect((await call({ verb: "asks", key: "constructor" }))!.json.json.details).toBeNull();
    // Another session neither reads nor writes them.
    state.owner = "ses_new";
    expect((await call({ verb: "asks", key: "mac" }))!.status).toBe(403);
    expect((await call({ verb: "ask", key: "mac", details: "Mine." }))!.status).toBe(403);
  });

  test("ask --remove takes an entry that was never work off the list, tells the window at once, and keeps the others", async () => {
    const { call, coordinators, dir, id, state } = setup();
    await call(create);
    await call({ ...create, key: "count", name: "How many run right now" });
    let updates = 0;
    const unsubscribe = coordinators.subscribe(() => updates++);
    const removed = await call({ verb: "ask", key: "count", remove: true });
    expect([removed?.status, removed?.json.json, removed?.json.text]).toEqual([200, { removed: expect.objectContaining({ key: "count", name: "How many run right now", state: "open" }) }, "Removed count: How many run right now"]);
    // One save: the stream that carries asks to this window and to linked computers' windows fires once.
    expect(updates).toBe(1);
    expect(createInboxCoordinators(dir).get(id)!.asks).toEqual([{ key: "mac", name: "Test on a Mac", message_id: "msg_chat", state: "open" }]);
    // Gone is gone: a second remove names the key; nothing else changed.
    expect(await call({ verb: "ask", key: "count", remove: true })).toMatchObject({ status: 404, json: { code: "ask_not_found" } });
    expect(updates).toBe(1);
    // The key alone: no other ask field beside it, and no other verb takes it.
    for (const extra of [{ state: "complete" }, { name: "x" }, { from: "msg_chat" }, { threads: [] }]) expect((await call({ verb: "ask", key: "mac", remove: true, ...extra }))!.status).toBe(422);
    expect((await call({ verb: "asks", remove: true }))!.status).toBe(422);
    expect((await call({ verb: "ask", key: "mac", remove: "yes" }))!.status).toBe(422);
    // Only the chat's own agent: another session is refused and the ask stays.
    state.owner = "ses_new";
    expect((await call({ verb: "ask", key: "mac", remove: true }))!.status).toBe(403);
    expect((await call({ verb: "ask", key: "mac", remove: true }, { session: "ses_new" }))!.status).toBe(200);
    expect(createInboxCoordinators(dir).get(id)!.asks ?? []).toEqual([]);
    unsubscribe();
  });

  test("a request must link to the person's message in this chat and keep its source", async () => {
    const person = THREADS.msg_chat!.messages[0]!;
    const { call, coordinators, id } = setup({ chat: thread("msg_chat", "Chat", [
      { ...person, id: "msg_allowed" }, { ...person, id: "msg_run", scheduled_run: { run: 1 } },
      { ...msg("msg_chat", "msg_permission", 3, "Allow?", 1), author: { kind: "agent", session: "perm:agent" }, questions: [{ sent_reply_id: "msg_allowed" }] },
      person, { ...person, id: "msg_other_request" }, { ...person, id: "msg_note", ack_of: "msg_agent" },
      { ...person, id: "msg_auto", coordinator_note: { kind: "watch" } }, msg("msg_chat", "msg_agent", 4, "Reporting", 1),
    ]) });
    for (const from of ["msg_led", "msg_agent", "msg_note", "msg_auto", "msg_missing", "msg_allowed", "msg_run"]) {
      expect((await call({ ...create, from }))!.status).toBe(422);
    }
    for (const fields of [{ name: "\u0001" }, { key: "two words" }, { from: null }, { state: "working" }]) {
      expect((await call({ ...create, ...fields }))!.status).toBe(422);
    }
    expect((await call(create, { door: true }))!.status).toBe(404);
    expect((await call(create, { session: "ses_worker" }))!.status).toBe(403);
    expect(coordinators.get(id)!.asks).toBeUndefined();
    await call(create);
    expect((await call({ ...create, from: "msg_other_request", state: "complete" }))!.status).toBe(422);
    expect(coordinators.get(id)!.asks![0]).toMatchObject({ message_id: "msg_chat", state: "open" });
  });
});

test("one owner read per held thread, with shared sessions active on every tie for newest", () => {
  const ids = ["msg_led", "msg_fern", "msg_done"];
  let reads = 0;
  const agent = { session: "new", continues: ["old"] } as InboxAgent;
  const read = coordinatorThreadReader({
    threadOwner: () => { reads++; return { host: "codex", session: "old" }; },
    thread: id => THREADS[id] ?? null,
    steps: () => null,
  }, {
    rows: ids.map((id, i) => row(id, { last_agent_at: at(i === 0 ? 2 : 1) })),
    agents: [agent, { session: "old" } as InboxAgent],
  }, ids);
  const threads = ids.map(thread_id => read({ thread_id, how: "adopted", added_at: at(3), from_message_id: null }));
  expect(threads.map(t => t.agentHere)).toEqual([false, true, true]);
  expect(threads.map(t => t.agent?.session)).toEqual(["new", "new", "new"]);
  expect(reads).toBe(ids.length);
});

test("a pass reads each held thread as a search of the whole list for it would", () => {
  // Few sessions, times and ids, so ties, resumed sessions, shared agents and missing rows all come up.
  let seed = 7;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  let shared = 0;
  for (let round = 0; round < 500; round++) {
    const ids = Array.from({ length: 1 + next(6) }, (_, i) => `msg_${i}`);
    const owners = new Map(ids.flatMap((id) => (next(5) ? [[id, { host: "codex", session: `s${next(3)}` }] as const] : [])));
    const rows = [...ids, "msg_0"].flatMap((id) => (next(6) ? [row("msg_led", { thread_id: id, last_agent_at: next(5) ? at(next(3)) : null })] : []));
    const agents = Array.from({ length: next(4) }, () => ({ session: `s${next(4)}`, ...(next(2) ? { continues: [`s${next(3)}`] } : {}) }) as InboxAgent);
    const managed = ids.filter(() => next(5) > 0);
    const deps = { threadOwner: (id: string) => owners.get(id) ?? null, thread: () => null, steps: () => null };
    const read = coordinatorThreadReader(deps, { rows, agents }, managed);
    const when = (id: string) => Date.parse(rows.find((r) => r.thread_id === id)?.last_agent_at ?? "") || 0;
    for (const id of ids) {
      const owner = owners.get(id) ?? null;
      const others = managed.filter((other) => other !== id && owner && owners.get(other)?.session === owner.session);
      if (others.length) shared++;
      const one = read({ thread_id: id, how: "adopted", added_at: at(3), from_message_id: null });
      expect(one.row).toBe(rows.find((r) => r.thread_id === id) ?? null);
      expect(one.owner).toEqual(owner);
      expect(one.agent).toBe(owner ? (agents.find((a) => a.session === owner.session || a.continues?.includes(owner.session)) ?? null) : null);
      expect(one.agentHere).toBe(!!owner && !others.some((other) => when(other) > when(id)));
    }
  }
  expect(shared).toBeGreaterThan(200);
});
