/**
 * A coordinator's pass (`plannotator inbox coordinator pass start | done`, inbox-coordinator-agent.ts), through its
 * commands' route over a real file store in a temp data dir. What regresses if one fails: the window saying
 * "checking" for a look that never began or ended long ago, "up to date" for a look that never ended, a pass counted
 * over threads it no longer holds, a pass marked by a session that is not the chat's agent (or while off), or no cap.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATOR_PASS_STALE_MS, coordinatorPassState } from "@plannotator/shared/inbox/coordinator-fields";
import { COORDINATOR_AGENT_RATES, createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-04T09:00:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-pass-"));
  dirs.push(dir);
  const state = { on: true, now: T0 };
  const coordinators = createInboxCoordinators(dir);
  const c = coordinators.make({ thread_id: "msg_chat", name: null });
  for (const thread of ["msg_harbor", "msg_fern", "msg_quill"]) coordinators.add(c.id, { thread_id: thread, how: "started", from_message_id: null });
  coordinators.done(c.id, "msg_quill");
  const route = createCoordinatorAgentRoute({
    on: () => state.on,
    coordinators,
    threadOwner: (id) => (id === "msg_chat" ? { host: "claude-code", session: "ses_coord" } : { host: "codex", session: "ses_worker" }),
    thread: () => null,
    threadOfMessage: () => null,
    list: () => ({ rows: [], agents: [] }),
    steps: () => null,
    projects: () => [],
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>, session = "ses_coord") => {
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method: "POST", headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session }, ...body }) });
    const res = await route(req, new URL(req.url), false);
    return { status: res!.status, json: (await res!.json()) as Record<string, any> };
  };
  const pass = () => coordinators.get(c.id)!.pass ?? null;
  return { state, coordinators, id: c.id, call, pass };
}

test("start counts the threads it holds live; done ends it; the window reads checking, then up to date", async () => {
  const w = setup();
  const started = await w.call({ verb: "pass", pass: "start" });
  expect(started.status).toBe(200);
  // msg_quill is done: two threads, not three.
  expect(started.json.json.pass).toEqual({ started_at: new Date(T0).toISOString(), threads: 2, ended_at: null });
  expect(coordinatorPassState(w.pass(), T0 + 60_000)).toEqual({ kind: "checking", threads: 2 });

  w.state.now = T0 + 3 * 60_000;
  const done = await w.call({ verb: "pass", pass: "done" });
  expect(done.status).toBe(200);
  expect(w.pass()!.ended_at).toBe(new Date(T0 + 3 * 60_000).toISOString());
  expect(coordinatorPassState(w.pass(), T0 + 7 * 60_000)).toEqual({ kind: "checked", at: T0 + 3 * 60_000 });

  // Done again, with none running: refused, and the last look's time stays.
  w.state.now = T0 + 10 * 60_000;
  expect(await w.call({ verb: "pass", pass: "done" })).toMatchObject({ status: 409, json: { code: "pass_not_running" } });
  expect(w.pass()!.ended_at).toBe(new Date(T0 + 3 * 60_000).toISOString());
});

test("a pass not done in time is not done later: it reads as the last look that ended, and done is refused", async () => {
  const w = setup();
  await w.call({ verb: "pass", pass: "start" });
  w.state.now = T0 + 60_000;
  await w.call({ verb: "pass", pass: "done" });
  w.state.now = T0 + 30 * 60_000;
  await w.call({ verb: "pass", pass: "start" });
  w.state.now += COORDINATOR_PASS_STALE_MS;
  const late = await w.call({ verb: "pass", pass: "done" });
  expect(late).toMatchObject({ status: 409, json: { code: "pass_not_running" } });
  expect(late.json.error).toContain("pass start");
  expect(w.pass()!.ended_at).toBeNull();
  // Never "checking" for it, never "up to date" now: the last look that ended, half an hour before.
  expect(coordinatorPassState(w.pass(), w.state.now)).toEqual({ kind: "checked", at: T0 + 60_000 });
});

test("only the chat's agent, only while on, only while the coordinator lives; a word other than start or done; the cap", async () => {
  const w = setup();
  expect((await w.call({ verb: "pass", pass: "start" }, "ses_worker")).status).toBe(403);
  w.state.on = false;
  expect((await w.call({ verb: "pass", pass: "start" })).status).toBe(404);
  w.state.on = true;
  expect(await w.call({ verb: "pass", pass: "begin" })).toMatchObject({ status: 422, json: { code: "validation_error" } });
  expect(await w.call({ verb: "pass" })).toMatchObject({ status: 422, json: { code: "validation_error" } });
  expect(w.pass()).toBeNull();
  for (let i = 0; i < COORDINATOR_AGENT_RATES.pass; i++) expect((await w.call({ verb: "pass", pass: "start" })).status).toBe(200);
  expect(await w.call({ verb: "pass", pass: "start" })).toMatchObject({ status: 429, json: { code: "rate_limited" } });
  w.coordinators.end(w.id);
  w.state.now += 61_000;
  expect(await w.call({ verb: "pass", pass: "done" })).toMatchObject({ status: 403, json: { code: "not_a_coordinator" } });
});
