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
};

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
