/**
 * The `coordinator` switch's routes (inbox-coordinator-routes.ts), called as the Inbox calls them, over a real file
 * store in a temp data dir. What regresses if one fails: a route that answers while the switch is off or to a phone or
 * a linked computer (its door), an agent making or ending one without the person's window, a chat made of a thread
 * that is not this computer's person-started launched thread, two coordinators on one thread, or a file written while
 * off.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoordinatorChatRoot } from "@plannotator/shared/inbox/coordinator";
import { createInboxCoordinatorRoutes } from "./inbox-coordinator-routes";
import { createInboxCoordinators, INBOX_COORDINATORS_FILE } from "./inbox-coordinators";

const SESSION = "srv_test";
const HOST = "127.0.0.1:4100";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Root = CoordinatorChatRoot & { thread_name?: string | null };
const ROOTS: Record<string, Root> = {
  msg_chat: { id: "msg_chat", thread_id: "msg_chat", started_by_person: true, launch: { id: "lch_1" }, thread_name: "Release week" },
  msg_chat2: { id: "msg_chat2", thread_id: "msg_chat2", started_by_person: true, launch: { id: "lch_2" } },
  msg_agent: { id: "msg_agent", thread_id: "msg_agent" },
  msg_typed: { id: "msg_typed", thread_id: "msg_typed", started_by_person: true },
  msg_dry: { id: "msg_dry", thread_id: "msg_dry" },
  msg_a: { id: "msg_a", thread_id: "msg_a" },
  msg_b: { id: "msg_b", thread_id: "msg_b" },
};
const PROJECTS = new Set(["prj_a", "prj_b"]);

function setup(start: { on?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-routes-"));
  roots.push(dir);
  const state = { on: start.on ?? true };
  const doors = new WeakSet<Request>();
  const coordinators = createInboxCoordinators(dir);
  const route = createInboxCoordinatorRoutes({
    on: () => state.on,
    coordinators,
    root: (threadId) => ROOTS[threadId] ?? null,
    knownAgent: (host) => ["claude-code", "codex", "pi", "opencode"].includes(host),
    projectExists: (id) => PROJECTS.has(id),
    fromDeviceDoor: (req) => doors.has(req),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }),
    serverSession: SESSION,
  });
  const call = async (path: string, init: { method?: string; body?: Record<string, unknown>; window?: boolean; door?: boolean } = {}) => {
    const window = init.window ?? true;
    const method = init.method ?? (init.body ? "POST" : "GET");
    const headers: Record<string, string> = { host: HOST, "content-type": "application/json" };
    if (window) {
      headers["sec-fetch-site"] = "same-origin";
      if (method !== "GET") headers.origin = `http://${HOST}`;
    }
    const body = init.body ? JSON.stringify(window ? { serverSession: SESSION, ...init.body } : init.body) : undefined;
    const req = new Request(`http://${HOST}${path}`, { method, headers, body });
    if (init.door) doors.add(req);
    const res = await route(req, path);
    // Every answer is the Inbox's own JSON answer (its headers), the off 404 too.
    if (res) expect(res.headers.get("cache-control")).toBe("no-store");
    return res ? { status: res.status, json: (await res.json()) as Record<string, any> } : null;
  };
  return { dir, state, coordinators, call, file: join(dir, "inbox", INBOX_COORDINATORS_FILE) };
}

const END = "/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/end";

describe("off, and to a device door", () => {
  test("every route answers the plain 404 and nothing is written; a path that is not one of them is not taken", async () => {
    const { call, file, state } = setup({ on: false });
    for (const [path, init] of [
      ["/api/inbox/coordinators", {}],
      ["/api/inbox/coordinators", { body: { thread_id: "msg_chat" } }],
      [END, { body: {} }],
    ] as const) {
      expect(await call(path, init)).toEqual({ status: 404, json: { error: "Not found", code: "not_found" } });
      state.on = true;
      expect((await call(path, { ...init, door: true }))?.status).toBe(404);
      state.on = false;
    }
    expect(existsSync(file)).toBe(false);
    expect(await call("/api/inbox/coordinators/other")).toBeNull();
    expect(await call("/api/inbox/coordinatorsx")).toBeNull();
  });
});

describe("on", () => {
  test("make, list, end: the window's", async () => {
    const { call, file } = setup();
    expect((await call("/api/inbox/coordinators"))?.json).toEqual({ serverSession: SESSION, coordinators: [] });
    expect(existsSync(file)).toBe(false);

    const made = await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" } });
    expect(made?.status).toBe(200);
    expect(made?.json.coordinator).toMatchObject({ thread_id: "msg_chat", name: "Release week", managed: [] });
    const named = await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat2", name: "  Docs  " } });
    expect(named?.json.coordinator.name).toBe("Docs");
    expect(existsSync(file)).toBe(true);

    const list = await call("/api/inbox/coordinators");
    expect(list?.json.coordinators.map((c: { thread_id: string; name: string }) => [c.thread_id, c.name])).toEqual([
      ["msg_chat", "Release week"],
      ["msg_chat2", "Docs"],
    ]);

    const id = made!.json.coordinator.id as string;
    const ended = await call(`/api/inbox/coordinators/${id}/end`, { body: {} });
    expect(ended?.status).toBe(200);
    expect(ended?.json.coordinator.ended_at).toEqual(expect.any(String));
    // Ended ones are listed too; the chat may have a new one.
    expect((await call("/api/inbox/coordinators"))?.json.coordinators.length).toBe(2);
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" } }))?.status).toBe(200);
    expect((await call(END, { body: {} }))?.json.code).toBe("coordinator_not_found");
  });

  test("one coordinator per thread", async () => {
    const { call } = setup();
    const first = await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" } });
    const second = await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" } });
    expect(second?.status).toBe(409);
    expect(second?.json).toMatchObject({ code: "already_coordinator", coordinator_id: first?.json.coordinator.id });
    expect((await call("/api/inbox/coordinators"))?.json.coordinators.length).toBe(1);
  });

  test("the thread must be this computer's, started by the person with a launched agent", async () => {
    const { call, file } = setup();
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_far" } }))?.json.code).toBe("thread_not_found");
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_agent" } }))).toMatchObject({ status: 409, json: { code: "not_a_chat" } });
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_typed" } }))?.json.code).toBe("not_a_chat");
    for (const body of [{}, { thread_id: 5 }, { thread_id: "../x" }, { thread_id: "msg_chat", name: 3 }, { thread_id: "msg_chat", name: "x".repeat(81) }]) {
      expect((await call("/api/inbox/coordinators", { body }))?.status).toBe(422);
    }
    expect(existsSync(file)).toBe(false);
  });

  test("window only: an agent's call, another page's, or one with another run's serverSession is refused", async () => {
    const { call, file, coordinators } = setup();
    // An agent's bare call: no Origin, no window marks.
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" }, window: false }))?.json.code).toBe("window_only");
    expect((await call("/api/inbox/coordinators", { window: false }))?.status).toBe(403);
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat", serverSession: "srv_old" } }))?.json.code).toBe("window_only");
    expect(existsSync(file)).toBe(false);
    const made = coordinators.make({ thread_id: "msg_chat", name: null });
    expect((await call(`/api/inbox/coordinators/${made.id}/end`, { body: {}, window: false }))?.status).toBe(403);
    expect(coordinators.get(made.id)?.ended_at).toBeUndefined();
    expect((await call("/api/inbox/coordinators", { method: "DELETE" }))?.status).toBe(405);
  });
});

describe("the person's parts and the trial's dev route", () => {
  const made = (coordinators: ReturnType<typeof setup>["coordinators"]) => coordinators.make({ thread_id: "msg_chat", name: null }).id;
  const at = (id: string, action: string) => `/api/inbox/coordinators/${id}/${action}`;

  test("every write is the window's and is 404 while off or through a door", async () => {
    const { call, coordinators, state } = setup();
    const id = made(coordinators);
    const bodies: [string, Record<string, unknown>][] = [
      ["instructions", { instructions: "Mine" }],
      ["settings", { settings: { max_open: 2 } }],
      ["flags", { thread_id: "msg_x", question_id: "q1", decision: "kept" }],
      ["dev-set", { summary: "From an agent" }],
    ];
    for (const [action, body] of bodies) {
      expect((await call(at(id, action), { body, window: false }))?.json.code).toBe("window_only");
      expect((await call(at(id, action), { body, door: true }))?.status).toBe(404);
      state.on = false;
      expect((await call(at(id, action), { body }))?.status).toBe(404);
      state.on = true;
      expect((await call(at(id, action), { method: "GET" }))?.status).toBe(405);
    }
    const after = coordinators.get(id)!;
    expect([after.instructions, after.settings, after.summary]).toEqual([undefined, undefined, undefined]);
  });

  test("instructions: cleaned, kept across a new store, refused past the cap, cleared by null", async () => {
    const { call, coordinators, dir } = setup();
    const id = made(coordinators);
    const saved = await call(at(id, "instructions"), { body: { instructions: `  Propose first.\r\n\tAt most two.\u0007${String.fromCharCode(0x202e)}\n\n\n\nBilling: tell me.  ` } });
    expect(saved?.json.coordinator.instructions.text).toBe("Propose first.\n At most two.\n\nBilling: tell me.");
    expect(createInboxCoordinators(dir).get(id)?.instructions?.text).toBe("Propose first.\n At most two.\n\nBilling: tell me.");
    expect((await call(at(id, "instructions"), { body: { instructions: "x".repeat(4001) } }))).toMatchObject({ status: 422, json: { field: "instructions" } });
    expect((await call(at(id, "instructions"), { body: { instructions: 5 } }))?.status).toBe(422);
    expect(coordinators.get(id)?.instructions?.text).toBe("Propose first.\n At most two.\n\nBilling: tell me.");
    expect((await call(at(id, "instructions"), { body: { instructions: null } }))?.json.coordinator.instructions).toBeUndefined();
  });

  test("settings: each field checked, the rest kept, defaults until changed", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    const one = await call(at(id, "settings"), { body: { settings: { max_open: 2, before_start: "proposes" } } });
    expect(one?.json.coordinator.settings).toEqual({ starts_with: null, max_open: 2, before_start: "proposes", looks_after: "all" });
    const two = await call(at(id, "settings"), { body: { settings: { starts_with: "codex", looks_after: ["prj_a", "prj_a", " prj_b "] } } });
    expect(two?.json.coordinator.settings).toEqual({ starts_with: "codex", max_open: 2, before_start: "proposes", looks_after: ["prj_a", "prj_b"] });
    for (const settings of [
      { max_open: 0 },
      { max_open: 13 },
      { max_open: 2.5 },
      { before_start: "asks" },
      { starts_with: "Claude Code" },
      { starts_with: "x".repeat(41) },
      { looks_after: [] },
      { looks_after: Array.from({ length: 51 }, (_, i) => `prj_${i}`) },
      { looks_after: "some" },
      // Well formed, but not an agent the Inbox knows, or not one of its projects.
      { starts_with: "nobody" },
      { looks_after: ["prj_a", "prj_gone"] },
      { colour: "red" },
      null,
    ]) {
      expect((await call(at(id, "settings"), { body: { settings } }))?.status).toBe(422);
    }
    expect(coordinators.get(id)?.settings?.max_open).toBe(2);
    expect(coordinators.get(id)?.settings?.looks_after).toEqual(["prj_a", "prj_b"]);
  });

  test("the dev route adds only threads on this computer: one unknown thread refuses the whole add", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    const res = await call(at(id, "dev-set"), { body: { add: [{ thread_id: "msg_a" }, { thread_id: "msg_elsewhere" }] } });
    expect(res).toMatchObject({ status: 422, json: { code: "validation_error", field: "thread_id" } });
    expect(coordinators.get(id)?.managed).toEqual([]);
  });

  test("flags: the person dismisses or keeps what the coordinator flagged; an ended coordinator takes no writes", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    const set = await call(at(id, "dev-set"), {
      body: { add: [{ thread_id: "msg_dry", from_message_id: "msg_say" }], flags: [{ thread_id: "msg_dry", question_id: "msg_q1", why: "The run moved to Studio.", question: "Which Node version?" }] },
    });
    expect(set?.json.coordinator.managed[0].flagged[0]).toMatchObject({ question_id: "msg_q1", why: "The run moved to Studio.", question: "Which Node version?", decision: null });
    const kept = await call(at(id, "flags"), { body: { thread_id: "msg_dry", question_id: "msg_q1", decision: "kept" } });
    expect(kept?.json.coordinator.managed[0].flagged[0]).toMatchObject({ decision: "kept", decided_at: expect.any(String) });
    expect((await call(at(id, "flags"), { body: { thread_id: "msg_dry", question_id: "msg_q2", decision: "kept" } }))).toMatchObject({ status: 404, json: { code: "flag_not_found" } });
    expect((await call(at(id, "flags"), { body: { thread_id: "msg_dry", question_id: "msg_q1", decision: "later" } }))?.status).toBe(422);
    coordinators.end(id);
    expect((await call(at(id, "instructions"), { body: { instructions: "x" } }))).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
    expect((await call(at(id, "dev-set"), { body: { summary: "x" } }))?.json.code).toBe("coordinator_ended");
  });

  test("the dev route: the coordinator's parts, cleaned and capped; a thread it does not hold is refused", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    const res = await call(at(id, "dev-set"), {
      body: {
        add: [{ thread_id: "msg_a" }, { thread_id: "msg_b", how: "adopted" }],
        status_lines: [{ thread_id: "msg_a", text: `tests red\nsince 08:50\u0000 ${"x".repeat(200)}` }],
        summary: Array.from({ length: 12 }, (_, i) => `Line ${i}`).join("\n"),
        activity: Array.from({ length: 50 }, (_, i) => ({ kind: "status", thread_id: "msg_a", text: `Rewrote ${i}` })),
        point: "msg_b",
      },
    });
    for (let i = 50; i < 105; i++) coordinators.log(id, { kind: "status", thread_id: "msg_a", text: `Rewrote ${i}` });
    expect((await call(at(id, "dev-set"), { body: { activity: Array.from({ length: 51 }, () => ({ kind: "note", text: "x" })) } }))?.status).toBe(422);
    expect(res?.status).toBe(200);
    const c = { ...res?.json.coordinator, activity: coordinators.get(id)!.activity };
    expect(c.managed.map((m: { thread_id: string; how: string }) => [m.thread_id, m.how])).toEqual([["msg_a", "started"], ["msg_b", "adopted"]]);
    expect(c.managed[0].status_line.text.startsWith("tests red since 08:50 x")).toBe(true);
    expect(Array.from(c.managed[0].status_line.text as string).length).toBe(120);
    expect(c.summary.text.split("\n")).toHaveLength(8);
    expect(c.activity).toHaveLength(100);
    expect(c.activity[0].text).toBe("Rewrote 5");
    expect(c.pointed).toEqual({ thread_id: "msg_b", at: expect.any(String) });
    expect((await call(at(id, "dev-set"), { body: { status_lines: [{ thread_id: "msg_z", text: "x" }] } }))?.json.code).toBe("thread_not_held");
    expect((await call(at(id, "dev-set"), { body: { point: "msg_z" } }))?.status).toBe(409);
    expect((await call(at(id, "dev-set"), { body: { activity: [{ kind: "hack", text: "x" }] } }))?.status).toBe(422);
    expect((await call(at(id, "dev-set"), { body: { add: "msg_a" } }))?.status).toBe(422);
    // Its pass: begun with how many threads, then ended; a pass that is not one is refused.
    expect((await call(at(id, "dev-set"), { body: { pass: { threads: 13 } } }))?.json.coordinator.pass).toEqual({ started_at: expect.any(String), threads: 13, ended_at: null });
    expect((await call(at(id, "dev-set"), { body: { pass: "done" } }))?.json.coordinator.pass.ended_at).toEqual(expect.any(String));
    expect((await call(at(id, "dev-set"), { body: { pass: { threads: "all" } } }))?.status).toBe(422);
  });
});
