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
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { createInboxCoordinatorRoutes } from "./inbox-coordinator-routes";
import { summaryLinesShown } from "@plannotator/shared/inbox/coordinator-cleared";
import { createInboxCoordinators, INBOX_COORDINATORS_FILE } from "./inbox-coordinators";
import { tellCoordinatorMade, type CoordinatorMadeStore } from "./inbox-coordinator-made";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import type { CoordinatorNotRunning } from "@plannotator/shared/inbox/coordinator-wake";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { coordinatorPicturePath, dropCoordinatorPicture, keepCoordinatorPicture } from "./inbox-coordinator-picture";

const SESSION = "srv_test";
const HOST = "127.0.0.1:4100";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Root = CoordinatorChatRoot & { thread_name?: string | null; to?: { session: string } };
const ROOTS: Record<string, Root> = {
  msg_chat: { id: "msg_chat", thread_id: "msg_chat", started_by_person: true, launch: { id: "lch_1" }, thread_name: "Release week" },
  msg_chat2: { id: "msg_chat2", thread_id: "msg_chat2", started_by_person: true, launch: { id: "lch_2" } },
  msg_agent: { id: "msg_agent", thread_id: "msg_agent" },
  msg_typed: { id: "msg_typed", thread_id: "msg_typed", started_by_person: true },
  msg_addressed: { id: "msg_addressed", thread_id: "msg_addressed", to: { session: "ses_running" } },
  msg_dry: { id: "msg_dry", thread_id: "msg_dry" },
  msg_routine: { id: "msg_routine", thread_id: "msg_routine", scheduled_run: { run: 1 } },
  msg_ghost: { id: "msg_ghost", thread_id: "msg_ghost", ghost_of: "msg_agent" },
  msg_agent2: { id: "msg_agent2", thread_id: "msg_agent2" },
  msg_a: { id: "msg_a", thread_id: "msg_a" },
  msg_b: { id: "msg_b", thread_id: "msg_b" },
};
const PROJECTS = new Set(["prj_a", "prj_b"]);
// Each thread's owner (`store.threadOwner`): an agent's own thread, a thread the person sent to a session already
// running (`msg_typed`, no launch), a routine's run and a ghost; `msg_dry` and a launched chat still starting have none.
const OWNERS: Record<string, { host: string | null; session: string }> = {
  msg_agent: { host: "claude-code", session: "ses_agent" },
  // The same agent's second thread.
  msg_agent2: { host: "claude-code", session: "ses_agent" },
  msg_typed: { host: "claude-code", session: "ses_running" },
  msg_routine: { host: "claude-code", session: "ses_routine" },
  msg_ghost: { host: "claude-code", session: "ses_ghost" },
};

function setup(start: { on?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-routes-"));
  roots.push(dir);
  // `live`: the chat's agent is live now; `failNote`: the note cannot be written.
  // `notRunning`: the watch's word for a coordinator whose session is not running; `restarts`: the Restarts it got.
  const state = { on: start.on ?? true, live: true, failNote: false, notRunning: null as CoordinatorNotRunning | null, restarts: [] as string[], restartFails: false, slowProjects: undefined as Promise<void> | undefined };
  const doors = new WeakSet<Request>();
  // A linked computer's requests through the door (a phone's are in `doors` alone), and what its window's mark says.
  const machines = new WeakMap<Request, { window: boolean }>();
  // Each linked computer's live coordinators, as the window's `machines=1` read gets them.
  const far: InboxCoordinator[][] = [];
  const farDetails: Record<string, Record<string, { text: string; at: string }>> = {};
  const coordinators = createInboxCoordinators(dir);
  // The Inbox's notes to a chat's agent, as the store would write them (its owner: the session the launch started).
  const tells: { threadId: string; input: Parameters<CoordinatorMadeStore["tellAsCoordinator"]>[1] }[] = [];
  // What each Save that changed the instructions told the chat's agent.
  const saves: (string | null)[] = [];
  const projects: unknown[] = [];
  const setups: InboxCoordinator[] = [];
  const notes: CoordinatorMadeStore = {
    threadOwner: (threadId) => ({ host: "codex", session: `ses_${threadId}` }),
    tellAsCoordinator: (threadId, input) => {
      if (state.failNote) throw new Error("disk full");
      tells.push({ threadId, input });
      return null;
    },
    look: () => null,
    chatLive: () => state.live,
  };
  const route = createInboxCoordinatorRoutes({
    on: () => state.on,
    coordinators,
    root: (threadId) => ROOTS[threadId] ?? null,
    owner: (threadId) => OWNERS[threadId] ?? null,
    knownAgent: (host) => ["claude-code", "codex", "pi", "opencode"].includes(host),
    projectExists: (id) => PROJECTS.has(id),
    fromDeviceDoor: (req) => doors.has(req),
    machineDoor: (req) => machines.get(req) ?? null,
    far: async () => far,
    farAskDetails: async (id) => farDetails[id] ?? {},
    holds: (threadId) => threadId in ROOTS,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }),
    serverSession: SESSION,
    onMade: (c) => tellCoordinatorMade(notes, c),
    onInstructions: (c) => {
      if (state.failNote) throw new Error("disk full");
      saves.push(c.instructions?.text ?? null);
    },
    onSetup: (c) => setups.push(c),
    onProjects: async (c) => {
      await state.slowProjects;
      projects.push(c.settings);
    },
    ticked: async () => ["prj_a", "prj_b"],
    projectOfFolder: async (folder) => {
      if (folder !== "~/code/notes") throw new InboxError("folder_missing", `${folder} isn't there. Pick another folder.`);
      return { id: "prj_b", folder: "/code/notes" };
    },
    picture: { keep: (id, bytes) => keepCoordinatorPicture(join(dir, "inbox"), id, bytes), drop: (id) => dropCoordinatorPicture(join(dir, "inbox"), id), path: (id) => coordinatorPicturePath(join(dir, "inbox"), id) },
    notRunning: () => state.notRunning,
    restart: async (c) => {
      if (state.restartFails) throw new InboxError("not_restarted", "It could not be started again.");
      state.restarts.push(c.id);
      state.notRunning = null;
    },
  });
  const call = async (path: string, init: { method?: string; body?: Record<string, unknown>; window?: boolean; door?: boolean; machine?: { window: boolean } } = {}) => {
    const window = init.window ?? true;
    const method = init.method ?? (init.body ? "POST" : "GET");
    const headers: Record<string, string> = { host: HOST, "content-type": "application/json" };
    if (window) {
      headers["sec-fetch-site"] = "same-origin";
      if (method !== "GET") headers.origin = `http://${HOST}`;
    }
    const body = init.body ? JSON.stringify(window ? { serverSession: SESSION, ...init.body } : init.body) : undefined;
    const req = new Request(`http://${HOST}${path}`, { method, headers, body });
    if (init.door || init.machine) doors.add(req);
    if (init.machine) machines.set(req, init.machine);
    const res = await route(req, path.split("?")[0]!);
    // Every answer is the Inbox's own JSON answer (its headers), the off 404 too.
    if (res) expect(res.headers.get("cache-control")).toBe("no-store");
    return res ? { status: res.status, json: (await res.json()) as Record<string, any> } : null;
  };
  return { dir, state, coordinators, route, setups, call, tells, saves, projects, far, farDetails, file: join(dir, "inbox", INBOX_COORDINATORS_FILE) };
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

describe("a linked computer's window (mark `coordinators`)", () => {
  const at = (id: string, action: string) => `/api/inbox/coordinators/${id}/${action}`;
  test("through its door: the live ones, and a press with its window's mark; never a make, a bare write, or a phone; the plain 404 while off", async () => {
    const { call, coordinators, state } = setup();
    const live = coordinators.make({ thread_id: "msg_chat", name: null });
    const ended = coordinators.make({ thread_id: "msg_chat2", name: null });
    coordinators.end(ended.id);
    const window = { window: false, machine: { window: true } };
    const bare = { window: false, machine: { window: false } };
    const read = await call("/api/inbox/coordinators", { window: false, machine: { window: false } });
    expect(read?.json.coordinators.map((c: InboxCoordinator) => [c.id, c.name])).toEqual([[live.id, "Release week"]]);
    expect((await call(at(live.id, "instructions"), { ...window, body: { instructions: "Propose first.", idempotency_key: "k1" } }))?.json.coordinator.instructions.text).toBe("Propose first.");
    expect(coordinators.get(live.id)?.instructions?.text).toBe("Propose first.");
    // Its Tot, picked in the linked computer's window, is kept here, on the coordinator's own computer.
    expect((await call(at(live.id, "tot"), { ...window, body: { tot: "artist" } }))?.json.coordinator.tot).toBe("artist");
    // A newer linked window can offer a Tot this owner does not have. The saved choice survives the refusal.
    expect(await call(at(live.id, "tot"), { ...window, body: { tot: "future-tot" } })).toMatchObject({ status: 422, json: { field: "tot" } });
    expect((await call("/api/inbox/coordinators", bare))?.json.coordinators[0].tot).toBe("artist");
    expect((await call(at(live.id, "tot"), { ...bare, body: { tot: "detective" } }))?.json.code).toBe("window_only");
    expect((await call(at(live.id, "instructions"), { ...bare, body: { instructions: "Mine" } }))?.json.code).toBe("window_only");
    expect((await call("/api/inbox/coordinators", { ...window, body: { thread_id: "msg_chat2" } }))?.status).toBe(404);
    // A phone: the plain 404, its read too.
    expect((await call("/api/inbox/coordinators", { window: false, door: true }))?.status).toBe(404);
    expect((await call(at(live.id, "end"), { body: {}, door: true }))?.status).toBe(404);
    state.on = false;
    expect((await call("/api/inbox/coordinators", { window: false, machine: { window: false } }))?.status).toBe(404);
    expect((await call(at(live.id, "end"), { ...window, body: {} }))?.status).toBe(404);
    expect(coordinators.get(live.id)?.ended_at ?? null).toBeNull();
  });

  test("the window's `machines=1` read adds each linked computer's, named by it; a door's read never carries them", async () => {
    const { call, coordinators, far } = setup();
    const own = coordinators.make({ thread_id: "msg_chat", name: null });
    const studio = "ibx_01JZSTVD10000000000000000S";
    const farOne = { id: "coo_01KBZ000000000000000000FAR", thread_id: "msg_far", name: "Docs", managed: [], created_at: "2026-12-14T09:00:00.000Z", machine: studio } as InboxCoordinator;
    // One whose chat this computer holds is passed over.
    far.push([farOne, { ...farOne, id: "coo_01KBZ000000000000000000HLD", thread_id: "msg_agent" }]);
    const merged = await call("/api/inbox/coordinators?machines=1");
    expect(merged?.json.coordinators.map((c: InboxCoordinator) => [c.id, c.machine ?? null])).toEqual([
      [own.id, null],
      [farOne.id, studio],
    ]);
    expect((await call("/api/inbox/coordinators"))?.json.coordinators.map((c: InboxCoordinator) => c.id)).toEqual([own.id]);
    expect((await call("/api/inbox/coordinators?machines=1", { window: false, machine: { window: true } }))?.json.coordinators.map((c: InboxCoordinator) => c.id)).toEqual([own.id]);
  });
});

describe("the asks' details a window reads", () => {
  const asksOf = (id: string, keys: string) => `/api/inbox/coordinators/${id}/asks?keys=${keys}`;
  test("the list marks them and never carries them, for hundreds of asks too; a read gives the asks it names", async () => {
    const { call, coordinators } = setup();
    const c = coordinators.make({ thread_id: "msg_chat", name: null });
    const long = "Wants it whole. ".repeat(250);
    for (let i = 0; i < 200; i++) coordinators.setAsk(c.id, { key: `a${i}`, state: "open", message_id: "msg_chat", name: `Ask ${i}` }, i === 2 ? undefined : `${i}: ${long}`);
    const list = JSON.stringify((await call("/api/inbox/coordinators"))!.json);
    expect(list).not.toContain("Wants it whole.");
    expect(list.length).toBeLessThan(40_000);
    const read = await call(asksOf(c.id, "a1,a2,a199,nope"));
    expect(Object.keys(read!.json.details)).toEqual(["a1", "a199"]);
    expect(read!.json.details.a1).toEqual({ text: `1: ${long}`.trim(), at: coordinators.get(c.id)!.asks![1]!.details_at });
    // A window draws a tooltip: far past one, it is cut there (the coordinator's own read never is).
    coordinators.setAsk(c.id, { key: "a1", state: "open", message_id: "msg_chat", name: "Ask 1" }, "x".repeat(100_000));
    expect((await call(asksOf(c.id, "a1")))!.json.details.a1.text.length).toBe(20_001);
    for (const keys of ["", "two%20words", Array.from({ length: 51 }, (_, i) => `a${i}`).join(",")]) expect((await call(asksOf(c.id, keys)))!.status).toBe(422);
  });

  test("the window's own read, or a linked computer's through the door; never an agent's call, a phone's, or while off", async () => {
    const { call, coordinators, state, farDetails } = setup();
    const c = coordinators.make({ thread_id: "msg_chat", name: null });
    coordinators.setAsk(c.id, { key: "mac", state: "open", message_id: "msg_chat", name: "Clean Mac" }, "Wants: a clean Mac.");
    expect((await call(asksOf(c.id, "mac"), { window: false }))!.json.code).toBe("window_only");
    expect((await call(asksOf(c.id, "mac"), { window: false, door: true }))!.status).toBe(404);
    expect((await call(asksOf(c.id, "mac"), { window: false, machine: { window: false } }))!.json.details.mac.text).toBe("Wants: a clean Mac.");
    // One that lives on a linked computer: read there, for this window; that computer's door never asks a third.
    const far = "coo_01KBZ000000000000000000FAR";
    farDetails[far] = { docs: { text: "Wants: the docs.", at: "2026-12-14T09:00:00.000Z" } };
    expect((await call(asksOf(far, "docs")))!.json.details).toEqual(farDetails[far]);
    expect((await call(asksOf(far, "docs"), { window: false, machine: { window: true } }))!.status).toBe(404);
    state.on = false;
    expect((await call(asksOf(c.id, "mac")))!.status).toBe(404);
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

  test("a thread the person sent to a running session, and an agent's own thread, become coordinators; the list names their agent", async () => {
    const { call, tells } = setup();
    expect(await call("/api/inbox/coordinators", { body: { thread_id: "msg_typed" } })).toMatchObject({ status: 200, json: { coordinator: { thread_id: "msg_typed", chat_agent: { session: "ses_running", host: "claude-code" } } } });
    expect(await call("/api/inbox/coordinators", { body: { thread_id: "msg_agent" } })).toMatchObject({ status: 200, json: { coordinator: { thread_id: "msg_agent" } } });
    // Each one's agent is told it is a coordinator now, the same note a launched one gets.
    expect(tells.map((t) => t.threadId)).toEqual(["msg_typed", "msg_agent"]);
    const listed = (await call("/api/inbox/coordinators"))?.json.coordinators as { thread_id: string; chat_agent?: { session: string } }[];
    expect(listed.map((c) => [c.thread_id, c.chat_agent?.session])).toEqual([
      ["msg_typed", "ses_running"],
      ["msg_agent", "ses_agent"],
    ]);
  });

  test("a session is one coordinator's agent at most: its second thread is refused as held, another session's thread is made", async () => {
    const { call } = setup();
    const first = await call("/api/inbox/coordinators", { body: { thread_id: "msg_agent" } });
    const second = await call("/api/inbox/coordinators", { body: { thread_id: "msg_agent2" } });
    expect(second).toMatchObject({ status: 409, json: { code: "thread_held", error: "Another coordinator holds that thread.", coordinator_id: first?.json.coordinator.id } });
    expect(await call("/api/inbox/coordinators", { body: { thread_id: "msg_typed" } })).toMatchObject({ status: 200, json: { coordinator: { thread_id: "msg_typed" } } });
    // Ended, its agent may be a new coordinator's.
    await call(`/api/inbox/coordinators/${first?.json.coordinator.id}/end`, { body: {} });
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_agent2" } }))?.status).toBe(200);
  });

  test("the thread must be this computer's, with an agent in it; never a routine's run or a ghost thread", async () => {
    const { call, file } = setup();
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_far" } }))?.json.code).toBe("thread_not_found");
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_dry" } }))).toMatchObject({ status: 409, json: { code: "not_a_chat", error: "Only a thread with an agent in it can be one." } });
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_routine" } }))).toMatchObject({ status: 409, json: { code: "not_a_chat", error: "A routine's run or a Swarm copy of a thread can't be one." } });
    expect((await call("/api/inbox/coordinators", { body: { thread_id: "msg_ghost" } }))?.json.code).toBe("not_a_chat");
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

describe("the chat's agent is told", () => {
  const MAKE = "/api/inbox/coordinators";
  test("a make tells the chat's own agent once, in the Inbox's note words, as a note it is woken by", async () => {
    const { call, tells } = setup();
    const made = await call(MAKE, { body: { thread_id: "msg_chat", name: "Release desk" } });
    expect(tells).toEqual([
      {
        threadId: "msg_chat",
        input: {
          body: COORDINATOR_MADE_NOTE,
          to: { host: "codex", session: "ses_msg_chat" },
          coordinator_note: { coordinator: made!.json.coordinator.id, name: "Release desk", host: "codex", kind: "watch" },
        },
      },
    ]);
  });

  test("making it again, or a retry of the same press, tells it nothing more", async () => {
    const { call, tells } = setup();
    await call(MAKE, { body: { thread_id: "msg_chat" } });
    expect((await call(MAKE, { body: { thread_id: "msg_chat" } }))?.json.code).toBe("already_coordinator");
    expect((await call(MAKE, { body: { thread_id: "msg_chat", name: "Again" } }))?.status).toBe(409);
    expect(tells.length).toBe(1);
  });

  test("nothing is told while the switch is off, through a door, to an agent's own call, or for a refused make", async () => {
    const { call, tells, state } = setup({ on: false });
    await call(MAKE, { body: { thread_id: "msg_chat" } });
    state.on = true;
    await call(MAKE, { body: { thread_id: "msg_chat" }, door: true });
    await call(MAKE, { body: { thread_id: "msg_chat" }, window: false });
    await call(MAKE, { body: { thread_id: "msg_dry" } });
    await call(MAKE, { body: { thread_id: "msg_routine" } });
    expect(tells).toEqual([]);
  });

  test("a chat whose agent is not live gets no note, which would start its session again; the make still stands", async () => {
    const { call, tells, state, coordinators } = setup();
    state.live = false;
    expect((await call(MAKE, { body: { thread_id: "msg_chat" } }))?.status).toBe(200);
    expect(tells).toEqual([]);
    expect(coordinators.list().map((c) => c.thread_id)).toEqual(["msg_chat"]);
  });

  test("a note that cannot be written leaves the make answered and saved, so the window does not retry it", async () => {
    const { call, state, coordinators } = setup();
    state.failNote = true;
    const made = await call(MAKE, { body: { thread_id: "msg_chat" } });
    expect(made?.status).toBe(200);
    expect(made?.json).toMatchObject({ ok: true, coordinator: { thread_id: "msg_chat" } });
    expect(coordinators.list().length).toBe(1);
  });
});

describe("the person's parts", () => {
  const made = (coordinators: ReturnType<typeof setup>["coordinators"]) => coordinators.make({ thread_id: "msg_chat", name: null }).id;
  const at = (id: string, action: string) => `/api/inbox/coordinators/${id}/${action}`;

  test("every write is the window's and is 404 while off or through a door", async () => {
    const { call, coordinators, state } = setup();
    const id = made(coordinators);
    const bodies: [string, Record<string, unknown>][] = [
      ["instructions", { instructions: "Mine" }],
      ["settings", { settings: { starts_with: "codex" } }],
      ["tot", { tot: "detective" }],
      ["clear", { lines: ["Merged: harbor docs links"] }],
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
    expect([after.instructions, after.settings, after.summary, after.cleared, after.tot]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("tot: the person's pick of the crew, kept across a new store and on every read; null goes back to the automatic one; anything else refused", async () => {
    const { call, coordinators, dir } = setup();
    const id = made(coordinators);
    expect((await call("/api/inbox/coordinators"))?.json.coordinators[0].tot).toBeUndefined();
    expect((await call(at(id, "tot"), { body: { tot: "night-owl" } }))?.json.coordinator.tot).toBe("night-owl");
    expect((await call("/api/inbox/coordinators"))?.json.coordinators[0].tot).toBe("night-owl");
    expect(createInboxCoordinators(dir).get(id)?.tot).toBe("night-owl");
    for (const tot of ["Night owl", "", 3, undefined, "../artist", "totman"]) {
      expect(await call(at(id, "tot"), { body: { tot } })).toMatchObject({ status: 422, json: { field: "tot" } });
    }
    expect(coordinators.get(id)?.tot).toBe("night-owl");
    expect((await call(at(id, "tot"), { body: { tot: null } }))?.json.coordinator.tot).toBeUndefined();
    expect(createInboxCoordinators(dir).get(id)?.tot).toBeUndefined();
    coordinators.end(id);
    expect(await call(at(id, "tot"), { body: { tot: "artist" } })).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
  });

  test("picture: a PNG, JPEG or WebP the window cropped is kept outside uploads, shown, and served as a picture only; SVG, GIF, too big and junk refused", async () => {
    const { call, coordinators, dir, route } = setup();
    const id = made(coordinators);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`;
    const read = async (path: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => (await route(new Request(`http://${HOST}${path}`, { headers: { host: HOST, ...headers } }), path.split("?")[0]!))!;
    expect(await call(at(id, "tot"), { body: { tot: "picture" } })).toMatchObject({ status: 422, json: { field: "tot" } });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
    for (const picture of [dataUrl("image/svg+xml", svg), dataUrl("image/png", svg), dataUrl("image/gif", gif), dataUrl("image/png", Buffer.concat([png, Buffer.alloc(200 * 1024)])), "data:text/html;base64,PGI+", "not a picture", 7]) {
      expect(await call(at(id, "picture"), { body: { picture } })).toMatchObject({ status: 422, json: { field: "picture" } });
    }
    expect(coordinators.get(id)?.picture).toBeUndefined();
    expect((await read(at(id, "picture"))).status).toBe(404);
    const kept = (await call(at(id, "picture"), { body: { picture: dataUrl("image/png", png) } }))!.json.coordinator;
    expect([kept.tot, kept.picture.type]).toEqual(["picture", "image/png"]);
    expect(existsSync(join(dir, "inbox", "coordinator-pictures", id))).toBe(true);
    expect(existsSync(join(dir, "inbox", "uploads"))).toBe(false);
    expect(createInboxCoordinators(dir).get(id)).toMatchObject({ tot: "picture", picture: { type: "image/png" } });
    const served = await read(`${at(id, "picture")}?v=${kept.picture.at}`);
    expect([served.status, served.headers.get("content-type"), served.headers.get("x-content-type-options")]).toEqual([200, "image/png", "nosniff"]);
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await served.arrayBuffer()).equals(png)).toBe(true);
    expect((await read(at(id, "picture"), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call(at(id, "tot"), { body: { tot: "artist" } }))?.json.coordinator).toMatchObject({ tot: "artist", picture: { type: "image/png" } });
    expect((await call(at(id, "tot"), { body: { tot: "picture" } }))?.json.coordinator.tot).toBe("picture");
    const gone = (await call(at(id, "picture"), { body: { picture: null } }))!.json.coordinator;
    expect([gone.tot, gone.picture]).toEqual([undefined, undefined]);
    expect(existsSync(join(dir, "inbox", "coordinator-pictures", id))).toBe(false);
    coordinators.end(id);
    expect(await call(at(id, "picture"), { body: { picture: dataUrl("image/png", png) } })).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
  });

  test("clear: the person's summary lines, from the window only; checked; kept, so the same words stay cleared; none for an ended one", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    coordinators.setSummary(id, "Merged: harbor docs links, #212\nStuck: ledger rounding\nquill-docs: draft ready");
    const one = await call(at(id, "clear"), { body: { lines: ["Stuck: ledger rounding"] } });
    expect(one?.status).toBe(200);
    expect(one?.json.coordinator.cleared).toEqual([{ text: "Stuck: ledger rounding", at: expect.any(String) }]);
    // The coordinator writes the same words again: still not drawn.
    coordinators.setSummary(id, "Stuck: ledger rounding\nMerged: harbor docs links, #212");
    expect(summaryLinesShown(coordinators.get(id)!.summary, coordinators.get(id)!.cleared)).toEqual(["Merged: harbor docs links, #212"]);
    for (const lines of [[], Array.from({ length: 9 }, (_, i) => `Line ${i}`), ["  "], [5], "Stuck", null, ["x".repeat(2401)]]) {
      expect((await call(at(id, "clear"), { body: { lines } }))).toMatchObject({ status: 422, json: { field: "lines" } });
    }
    // Another site's page, another run's serverSession: refused, nothing kept.
    expect((await call(at(id, "clear"), { body: { lines: ["Merged: harbor docs links, #212"] }, window: false }))?.json.code).toBe("window_only");
    expect(coordinators.get(id)!.cleared).toHaveLength(1);
    expect((await call("/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/clear", { body: { lines: ["x"] } }))?.json.code).toBe("coordinator_not_found");
    coordinators.end(id);
    expect((await call(at(id, "clear"), { body: { lines: ["Merged: harbor docs links, #212"] } }))).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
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

  test("instructions: the agent is told when the words changed, never for the same words or a refused Save; a note that fails leaves them saved", async () => {
    const { call, coordinators, saves, state } = setup();
    const { id } = coordinators.make({ thread_id: "msg_chat", name: null });
    const save = (instructions: string | null) => call(`/api/inbox/coordinators/${id}/instructions`, { body: { instructions } });
    await save("Be brief.");
    await save("  Be brief.  ");
    expect((await save("x".repeat(4001)))?.status).toBe(422);
    await save(null);
    expect(saves).toEqual(["Be brief.", null]);
    state.failNote = true;
    expect((await save("Propose first."))?.status).toBe(200);
    expect(coordinators.get(id)?.instructions?.text).toBe("Propose first.");
  });

  test("New coordinator's picker: the ticked projects only, or every project with the ticked ones' files open", async () => {
    for (const [looks_after, settings] of [
      ["ticked", { looks_after: ["prj_a", "prj_b"], opens: [] }],
      ["all", { looks_after: "all", opens: ["prj_a", "prj_b"] }],
      [undefined, { looks_after: "all", opens: [] }],
    ] as const) {
      const { call } = setup();
      const made = await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat", ...(looks_after ? { looks_after } : {}) } });
      const c = made?.json.coordinator;
      expect({ looks_after: "all", opens: [], ...c.settings }).toMatchObject(settings);
    }
    expect((await setup().call("/api/inbox/coordinators", { body: { thread_id: "msg_chat", looks_after: ["prj_a"] } }))?.status).toBe(422);
  });

  test("a Save that changes its projects is told once; one that leaves them as they were, or changes something else, is not", async () => {
    const { call, coordinators, projects } = setup();
    const id = made(coordinators);
    const save = (settings: Record<string, unknown>) => call(at(id, "settings"), { body: { settings } });
    await save({ starts_with: "codex" });
    await save({ looks_after: "all" });
    expect(projects).toEqual([]);
    await save({ looks_after: ["prj_a"] });
    await save({ looks_after: ["prj_a"] });
    await save({ looks_after: "all", opens: ["prj_a"] });
    expect(projects).toHaveLength(2);
  });

  test("a project deleted since it was ticked neither shows nor refuses the next press; one never ticked is still refused", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    coordinators.setSettings(id, { looks_after: ["prj_a", "prj_gone"] });
    expect((await call("/api/inbox/coordinators"))?.json.coordinators[0].settings.looks_after).toEqual(["prj_a"]);
    expect((await call(at(id, "settings"), { body: { settings: { looks_after: ["prj_a", "prj_gone", "prj_b"] } } }))?.json.coordinator.settings.looks_after).toEqual(["prj_a", "prj_b"]);
    expect(coordinators.get(id)!.settings!.looks_after).toEqual(["prj_a", "prj_b"]);
    expect((await call(at(id, "settings"), { body: { settings: { looks_after: ["prj_a", "prj_never"] } } }))?.status).toBe(422);
  });

  test("a Save that waits holds the next: neither answers with what the other replaced", async () => {
    const { call, coordinators, state } = setup();
    const id = made(coordinators);
    let go = () => {};
    state.slowProjects = new Promise<void>((resolve) => (go = resolve));
    const first = call(at(id, "settings"), { body: { settings: { looks_after: ["prj_a"] } } });
    const second = call(at(id, "settings"), { body: { settings: { starts_with: "codex" } } });
    await Bun.sleep(5);
    expect(coordinators.get(id)!.settings?.starts_with ?? null).toBeNull();
    go();
    expect((await first)?.json.coordinator.settings.looks_after).toEqual(["prj_a"]);
    expect((await second)?.json.coordinator.settings).toMatchObject({ looks_after: ["prj_a"], starts_with: "codex" });
  });

  test("a folder added joins what is ticked, with every project or a list; one that isn't there changes nothing", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    const add = (folder: string) => call(at(id, "settings"), { body: { settings: {}, add_folder: folder } });
    expect((await add("~/code/notes"))?.json.coordinator.settings).toMatchObject({ looks_after: "all", opens: ["prj_b"] });
    await call(at(id, "settings"), { body: { settings: { looks_after: ["prj_a"] } } });
    expect((await add("~/code/gone"))?.json.error).toContain("isn't there");
    expect((await add("~/code/notes"))?.json.coordinator.settings.looks_after).toEqual(["prj_a", "prj_b"]);
  });

  test("settings: each field checked, the rest kept, defaults until changed; an earlier window's open limit is taken and ignored", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    // An earlier window still sends max_open with the field it changed: the change is saved, the limit is not kept.
    const one = await call(at(id, "settings"), { body: { settings: { looks_after: ["prj_a"], max_open: 2 } } });
    expect(one?.status).toBe(200);
    expect(one?.json.coordinator.settings).toEqual({ starts_with: null, looks_after: ["prj_a"], opens: [] });
    const two = await call(at(id, "settings"), { body: { settings: { starts_with: "codex", looks_after: ["prj_a", "prj_a", " prj_b "] } } });
    expect(two?.json.coordinator.settings).toEqual({ starts_with: "codex", looks_after: ["prj_a", "prj_b"], opens: [] });
    // Its own picker alone, even a value it once refused: answered as saved, nothing changes.
    const old = await call(at(id, "settings"), { body: { settings: { max_open: 0 } } });
    expect([old?.status, old?.json.coordinator.settings]).toEqual([200, { starts_with: "codex", looks_after: ["prj_a", "prj_b"], opens: [] }]);
    for (const settings of [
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
    expect(coordinators.get(id)?.settings).toEqual({ starts_with: "codex", looks_after: ["prj_a", "prj_b"], opens: [] });
  });

  test("an ended coordinator takes no writes; the old flags route is gone", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    coordinators.end(id);
    expect((await call(at(id, "instructions"), { body: { instructions: "x" } }))).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
    expect(await call(at(id, "flags"), { body: { thread_id: "msg_dry", question_id: "msg_q1/q-9a1c", decision: "dismissed" } })).toBeNull();
  });

  test("the window's temporary dev route is gone: the coordinator writes through its own commands", async () => {
    const { call, coordinators } = setup();
    const id = made(coordinators);
    expect(await call(at(id, "dev-set"), { body: { summary: "x" } })).toBeNull();
  });
});

describe("a coordinator whose own session is not running (coordinator-wake.ts)", () => {
  const DOWN: CoordinatorNotRunning = { why: "stopped_by_you", threads: 2, reminders: 0, cause: null, agent: "claude-code" };

  test("the read says so for a live coordinator, and Restart (the window's press only) starts it and answers it running", async () => {
    const { call, coordinators, state } = setup();
    const id = coordinators.make({ thread_id: "msg_chat", name: null }).id;
    state.notRunning = DOWN;
    expect((await call("/api/inbox/coordinators"))!.json.coordinators[0].not_running).toEqual(DOWN);
    const path = `/api/inbox/coordinators/${id}/restart`;
    expect((await call(path, { body: {}, window: false }))!.status).toBe(403);
    expect(state.restarts).toEqual([]);
    const pressed = await call(path, { body: {} });
    expect(pressed!.status).toBe(200);
    expect(state.restarts).toEqual([id]);
    expect(pressed!.json.coordinator.not_running).toBeUndefined();
    state.restartFails = true;
    expect(await call(path, { body: {} })).toMatchObject({ status: 409, json: { code: "not_restarted" } });
    // Ended: never said, never restarted.
    coordinators.end(id);
    state.notRunning = DOWN;
    expect((await call("/api/inbox/coordinators"))!.json.coordinators[0].not_running).toBeUndefined();
    expect(await call(path, { body: {} })).toMatchObject({ status: 409, json: { code: "coordinator_ended" } });
  });

  test("every press's answer carries it as the read does, so the warning never goes until it is no longer true", async () => {
    const { call, coordinators, state } = setup();
    const id = coordinators.make({ thread_id: "msg_chat", name: null }).id;
    state.notRunning = DOWN;
    const instructions = await call(`/api/inbox/coordinators/${id}/instructions`, { body: { instructions: "Keep it short." } });
    expect(instructions!.json.coordinator.not_running).toEqual(DOWN);
    const settings = await call(`/api/inbox/coordinators/${id}/settings`, { body: { settings: { looks_after: "all" } } });
    expect(settings!.json.coordinator.not_running).toEqual(DOWN);
    const cleared = await call(`/api/inbox/coordinators/${id}/clear`, { body: { lines: ["Ledger is waiting on review."] } });
    expect(cleared!.json.coordinator.not_running).toEqual(DOWN);
  });

  test("off, and through a device door: Restart is the plain 404 and starts nothing", async () => {
    const { call, coordinators, state } = setup();
    const id = coordinators.make({ thread_id: "msg_chat", name: null }).id;
    const path = `/api/inbox/coordinators/${id}/restart`;
    expect((await call(path, { body: {}, door: true }))!.status).toBe(404);
    state.on = false;
    expect(await call(path, { body: {} })).toEqual({ status: 404, json: { error: "Not found", code: "not_found" } });
    expect(state.restarts).toEqual([]);
  });
});

describe("welcome answers share the coordinator's setup", () => {
  const worker = { machine: "ibx_01KBZ0000000000000000000AB", agent: "codex" };
  const cloud = { providers: ["boat", "conductor"], rule: "Only for long tests." };

  test("first Send to an addressed session exposes one complete record to the first wake", () => {
    const { route, coordinators, tells, dir } = setup();
    const seen: InboxCoordinator[] = [];
    coordinators.subscribe(() => seen.push(...coordinators.list()));
    const welcome = { workers: [worker], instructions: "  Reply in German.  ", cloud };
    const made = route.make({ thread_id: "msg_addressed", looks_after: "ticked", welcome }, ["prj_a"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ welcome: "done", instructions: { text: "Reply in German." }, settings: { workers: [worker], cloud, looks_after: ["prj_a"] } });
    expect(createInboxCoordinators(dir).get(made.id)).toEqual(seen[0]);
    expect(tells).toHaveLength(1);
  });

  test("a welcome cannot claim another coordinator's session, even before its owner reaches the store", () => {
    const { route, coordinators } = setup();
    route.make({ thread_id: "msg_typed" });
    expect(() => route.make({ thread_id: "msg_addressed", welcome: {} })).toThrow();
    expect(coordinators.list()).toHaveLength(1);
    const other = setup().route;
    other.make({ thread_id: "msg_addressed", welcome: {} });
    expect(() => other.make({ thread_id: "msg_typed", welcome: {} })).toThrow();
  });

  test("folding a promotion on its first goal adds no extra setup note", async () => {
    const { route, call, setups, tells, coordinators } = setup();
    const c = route.make({ thread_id: "msg_chat" });
    expect((await call(`/api/inbox/coordinators/${c.id}/settings`, { body: { settings: {}, welcome: "done" } }))?.status).toBe(200);
    expect(coordinators.get(c.id)?.welcome).toBe("done");
    expect(setups).toHaveLength(0);
    // Answered in the chat: the person's message follows the Save, and its wake carries the setup.
    const save = (extra: Record<string, unknown>) => call(`/api/inbox/coordinators/${c.id}/settings`, { body: { settings: {}, welcome: "done", ...extra } });
    await save({ instructions: "Check first.", with_message: true });
    expect(setups).toHaveLength(0);
    await save({ instructions: "Check twice." });
    expect(setups).toHaveLength(1);
    expect(tells).toHaveLength(1);
  });

  test("a promoted chat waits for the card, an older one does not, and a linked window can change both", async () => {
    const { call, coordinators, dir, setups, saves } = setup();
    const old = coordinators.make({ thread_id: "msg_chat2", name: null });
    const made = (await call("/api/inbox/coordinators", { body: { thread_id: "msg_chat" } }))!.json.coordinator;
    expect(createInboxCoordinators(dir).get(old.id)?.welcome).toBeUndefined();
    expect(made.welcome).toBe("pending");
    const window = { window: false, machine: { window: true } };
    const save = (id: string, body: Record<string, unknown>) => call(`/api/inbox/coordinators/${id}/settings`, { ...window, body });
    const body = { settings: { workers: [], cloud }, welcome: "done", instructions: "Check first." };
    const writes: InboxCoordinator[] = [];
    coordinators.subscribe(() => writes.push(coordinators.get(made.id)!));
    expect((await save(made.id, body))?.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ welcome: "done", settings: body.settings, instructions: { text: body.instructions } });
    expect(setups).toEqual(writes);
    expect(saves).toEqual([]);
    await save(made.id, body);
    expect(setups).toHaveLength(1);
    await save(made.id, { settings: { starts_with: "pi" } });
    expect(createInboxCoordinators(dir).get(made.id)?.settings?.workers).toEqual([]);
    await save(made.id, { settings: { workers: null, cloud: null }, instructions: null });
    const cleared = createInboxCoordinators(dir).get(made.id)!;
    expect(cleared.settings?.workers).toBeUndefined();
    expect(cleared.settings?.cloud).toBeUndefined();
    expect(cleared.instructions).toBeUndefined();
    expect(cleared.settings?.starts_with).toBe("pi");
    expect((await save(old.id, body))?.json.coordinator.welcome).toBe("done");
  });

  test("invalid answers neither create a partial setup nor fold a promotion", async () => {
    const { route, call, setups, coordinators } = setup();
    expect(() => route.make({ thread_id: "msg_chat", welcome: { workers: [worker], instructions: 3 } })).toThrow();
    expect(coordinators.list()).toHaveLength(0);
    const c = route.make({ thread_id: "msg_chat" });
    for (const rejected of [{ instructions: "x".repeat(4001) }, { welcome: "pending" }, { settings: { cloud: { providers: ["bogus"], rule: "" } } }]) {
      const body = { settings: { workers: [worker] }, instructions: "German", welcome: "done", ...rejected };
      expect((await call(`/api/inbox/coordinators/${c.id}/settings`, { body }))?.status).toBe(422);
    }
    expect(coordinators.get(c.id)).toEqual(c);
    expect(setups).toHaveLength(0);
  });
});
