/**
 * The coordinator's verbs that run threads (inbox-coordinator-run.ts), through its commands' route as the Inbox calls
 * it, over a real file store in a temp data dir; New message's start and the store's note are stand-ins that record
 * what they were handed. What regresses if one fails: a start that sets where it runs or its permission mode, starts
 * in a folder its agent does not trust, or passes the person's open-threads cap or the day's; an adopted thread counted
 * as a start; a tell that reads as the person's, goes to another session or comes faster than one a minute; an adopt
 * of a ghost, another computer's thread, a coordinator's chat or another coordinator's thread; a write to a thread
 * not on its own live list; any of it answering while off, through a device door or to a session not the chat's owner.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { isInboxNote } from "@plannotator/core/inbox-types";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { inboxWakeText } from "@plannotator/shared/inbox/connection";
import { createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { createCoordinatorRun, COORDINATOR_RUN_LIMITS } from "./inbox-coordinator-run";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-03T12:00:00Z");
const root = (id: string, extra: Partial<InboxMessage> = {}) => ({ id, thread_id: id, project_id: "prj_h", author: { kind: "person" }, body: "x", subject: null, thread_name: `Thread ${id}`, created_at: new Date(T0).toISOString(), ...extra }) as unknown as InboxMessage;

function setup(opts: { on?: boolean; untrusted?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-run-"));
  dirs.push(dir);
  const state = { on: opts.on ?? true, now: T0, n: 0 };
  const coordinators = createInboxCoordinators(dir);
  const mine = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
  const other = coordinators.make({ thread_id: "msg_chat2", name: null });
  coordinators.add(other.id, { thread_id: "msg_theirs", how: "adopted", from_message_id: null });
  const roots: Record<string, InboxMessage> = {
    msg_chat: root("msg_chat"),
    msg_chat2: root("msg_chat2"),
    msg_theirs: root("msg_theirs"),
    msg_flaky: root("msg_flaky", { thread_name: "Flaky checkout tests" }),
    msg_ghost: root("msg_ghost", { ghost_of: "msg_flaky" }),
  };
  const started: { body: Record<string, unknown>; note: unknown }[] = [];
  const told: { thread: string; input: Record<string, unknown> }[] = [];
  const owners: Record<string, { host: string; session: string }> = { msg_chat: { host: "claude-code", session: "ses_coord" }, msg_chat2: { host: "codex", session: "ses_coord2" }, msg_flaky: { host: "codex", session: "ses_flaky" } };
  const run = createCoordinatorRun({
    coordinators,
    root: (id) => roots[id] ?? null,
    threadOwner: (id) => owners[id] ?? null,
    projects: () => [{ id: "prj_l", name: "ledger", root: "/work/ledger" }, { id: "prj_h", name: "harbor", root: "/work/harbor" }],
    trusts: () => !opts.untrusted,
    home: "/home/charlie",
    start: async (body, note) => {
      started.push({ body, note });
      const id = `msg_new${++state.n}`;
      roots[id] = root(id);
      owners[id] = { host: "codex", session: `ses_new${state.n}` };
      return { thread_id: id, project: { name: "ledger" }, launch: { state: "starting" } };
    },
    tell: (thread, input) => {
      told.push({ thread, input });
      return { id: `msg_note${told.length}` } as InboxMessage;
    },
    newestChatMessage: () => "msg_said",
    nameOf: (c) => c.name ?? "Coordinator",
    now: () => state.now,
  });
  const route = createCoordinatorAgentRoute({
    on: () => state.on,
    coordinators,
    threadOwner: (id) => owners[id] ?? null,
    thread: () => null,
    threadOfMessage: () => null,
    list: () => ({ rows: [], agents: [] }),
    steps: () => null,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    run,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>, init: { session?: string; door?: boolean } = {}) => {
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method: "POST", headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: init.session ?? "ses_coord" }, ...body }) });
    const res = await route(req, new URL(req.url), init.door === true);
    return { status: res!.status, json: (await res!.json()) as Record<string, any> };
  };
  const start = (extra: Record<string, unknown> = {}) => call({ verb: "start", agent: "codex", project: "ledger", name: "Ledger rounding bug", body: "Refunds come out one cent off. Done means a PR with green checks.", ...extra });
  const me = () => coordinators.get(mine.id)!;
  return { state, coordinators, call, start, started, told, me };
}

describe("off, the door, and who may call", () => {
  test("off and a device door: the plain 404; a session that does not own the chat: 403; nothing started, told or held", async () => {
    const w = setup({ on: false });
    expect((await w.start()).status).toBe(404);
    w.state.on = true;
    expect((await w.start({}, )).status).toBe(200);
    for (const [body, init] of [[{ verb: "start", agent: "codex", project: "ledger", name: "n", body: "b" }, { door: true }], [{ verb: "tell", thread: "msg_new1", text: "hi" }, { session: "ses_flaky" }], [{ verb: "adopt", thread: "msg_flaky" }, { session: "ses_flaky" }]] as const) {
      const answer = await w.call(body, init);
      expect(answer.status).toBe("door" in init ? 404 : 403);
    }
    expect(w.started.length).toBe(1);
    expect(w.told).toEqual([]);
    expect(w.me().managed.map((m) => m.thread_id)).toEqual(["msg_new1"]);
  });
});

describe("start", () => {
  test("is New message's start with a new session: no place, mode or trust of its own; held as started, under its message, and marked as its", async () => {
    const w = setup();
    const answer = await w.start({ name: "  Ledger‮ rounding bug  " });
    expect(answer.status).toBe(200);
    const { body, note } = w.started[0]!;
    expect(body.to).toEqual({ launch: { agent: "codex", project_id: "prj_l" } });
    expect(body.thread_name).toBe("Ledger rounding bug");
    expect(note).toEqual({ coordinator: w.me().id, name: "Release week", host: "claude-code", kind: "start" });
    expect(w.me().managed[0]).toMatchObject({ thread_id: "msg_new1", how: "started", from_message_id: "msg_said" });
    expect(answer.json.json).toMatchObject({ thread: "msg_new1", agent: "codex", started_open: 1, started_limit: 4 });
    expect(w.me().activity?.at(-1)?.kind).toBe("started");
  });

  test("refused, with nothing started: an agent it cannot start, no or two places, a project not here, a folder its agent does not trust", async () => {
    const w = setup();
    expect((await w.start({ agent: "grok" })).status).toBe(422);
    expect((await w.start({ folder: "~/scratch" })).status).toBe(422);
    expect((await w.start({ project: undefined })).status).toBe(422);
    expect((await w.start({ project: "fern-api" })).json.code).toBe("project_not_found");
    const untrusted = setup({ untrusted: true });
    const refused = await untrusted.start();
    expect([refused.status, refused.json.code]).toEqual([409, "folder_untrusted"]);
    expect(w.started.length + untrusted.started.length).toBe(0);
  });

  test("the person's open cap holds; adopted threads do not count; done frees a place; 30 starts in 24 hours, then when it works again", async () => {
    const w = setup();
    w.coordinators.setSettings(w.me().id, { max_open: 2 });
    expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).status).toBe(200);
    expect((await w.start()).status).toBe(200);
    expect((await w.start({ name: "Second" })).status).toBe(200);
    const full = await w.start({ name: "Third" });
    expect([full.status, full.json.code]).toEqual([409, "starts_full"]);
    expect((await w.call({ verb: "done", thread: "msg_new1" })).status).toBe(200);
    expect((await w.start({ name: "Third" })).status).toBe(200);
    w.coordinators.setSettings(w.me().id, { max_open: 12 });
    for (let i = 3; i < COORDINATOR_RUN_LIMITS.starts_per_day; i++) {
      w.state.now += 1000;
      w.coordinators.done(w.me().id, `msg_new${i}`);
      expect((await w.start({ name: `Start ${i + 1}` })).status).toBe(200);
    }
    const day = await w.start({ name: "One more" });
    expect([day.status, day.json.code]).toEqual([429, "starts_today_full"]);
    expect(day.json.retry_after_s).toBeGreaterThan(23 * 3600);
    w.state.now = T0 + COORDINATOR_RUN_LIMITS.day_ms + 1;
    expect((await w.start({ name: "Next day" })).status).toBe(200);
  });
});

describe("tell", () => {
  test("a note to the thread's own session, marked as the coordinator's and not the person's; one a minute; only its own live threads", async () => {
    const w = setup();
    await w.start();
    expect((await w.call({ verb: "tell", thread: "msg_flaky", text: "Stop retrying." })).json.code).toBe("thread_not_managed");
    const told = await w.call({ verb: "tell", thread: "msg_new1", text: "Stop\u0007 retrying." });
    expect(told.status).toBe(200);
    expect(w.told[0]).toEqual({ thread: "msg_new1", input: { body: "Stop retrying.", to: { host: "codex", session: "ses_new1" }, coordinator_note: { coordinator: w.me().id, name: "Release week", host: "claude-code", kind: "tell" } } });
    const again = await w.call({ verb: "tell", thread: "msg_new1", text: "And another." });
    expect([again.status, again.json.code]).toEqual([429, "rate_limited"]);
    w.state.now += COORDINATOR_RUN_LIMITS.tell_ms;
    expect((await w.call({ verb: "tell", thread: "msg_new1", text: "x".repeat(9000) })).status).toBe(200);
    expect((w.told[1]!.input.body as string).length).toBe(COORDINATOR_RUN_LIMITS.body);
  });

  test("the agent reads a tell as the coordinator's and a start with the launched line: never as the person's own words", () => {
    const tell = coordinatorWakeOf({ coordinator_note: { kind: "tell" } }, "Stop retrying.", "Claude Code")!;
    const text = inboxWakeText({ type: "reply", id: "msg_note1", thread_id: "msg_flaky", reply_to: "msg_a", subject: "Flaky checkout tests", body: tell.body, moved: true, notice: tell.notice } as never);
    expect(text).toContain("from the person's coordinator (Claude Code), not the person");
    expect(text).toContain("Stop retrying.");
    const start = coordinatorWakeOf({ coordinator_note: { kind: "start" } }, "Fix the rounding.", "Claude Code")!;
    expect(start.notice.length).toBeLessThanOrEqual(300);
    expect(start.body).toMatch(/^You joined the person's Plannotator Inbox[\s\S]*Questions and decisions go to the person[\s\S]*\n\nFix the rounding\.$/);
    expect(coordinatorWakeOf({}, "x", "Claude Code")).toBeNull();
    // A tell is an Inbox note (not the person's reply or look); the first message of a started thread stays its root's message.
    expect(isInboxNote({ author: { kind: "person" }, coordinator_note: { kind: "tell" } })).toBe(true);
    expect(isInboxNote({ author: { kind: "person" }, coordinator_note: { kind: "start" } })).toBe(false);
  });
});

describe("adopt, release, done", () => {
  test("adopt holds a thread as adopted; refused for another computer's thread, a ghost, its own or another chat, another coordinator's thread", async () => {
    const w = setup();
    const adopted = await w.call({ verb: "adopt", thread: "msg_flaky" });
    expect([adopted.status, w.me().managed[0]?.how]).toEqual([200, "adopted"]);
    expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).json.text).toContain("already");
    for (const [thread, code] of [["msg_far", "thread_not_found"], ["msg_ghost", "ghost_thread"], ["msg_chat", "already_coordinator"], ["msg_chat2", "already_coordinator"], ["msg_theirs", "thread_held"]] as const) {
      expect((await w.call({ verb: "adopt", thread })).json.code).toBe(code);
    }
    expect(w.me().managed.length).toBe(1);
  });

  test("release and done only on its own live threads, and leave the thread and its agent alone", async () => {
    const w = setup();
    await w.call({ verb: "adopt", thread: "msg_flaky" });
    expect((await w.call({ verb: "release", thread: "msg_theirs" })).json.code).toBe("thread_not_managed");
    const released = await w.call({ verb: "release", thread: "msg_flaky" });
    expect([released.status, released.json.json.state]).toEqual([200, "released"]);
    expect(w.me().managed[0]!.released_at).toBeTruthy();
    expect((await w.call({ verb: "done", thread: "msg_flaky" })).json.code).toBe("thread_not_managed");
    expect(w.told.length + w.started.length).toBe(0);
  });
});
